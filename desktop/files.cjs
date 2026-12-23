'use strict';
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const MAX_FILE_BYTES = 512 * 1024 * 1024;
const MAX_ENTRIES = 250_000;

function components(relative) {
  if (typeof relative !== 'string' || relative.length === 0) throw new Error('Invalid relative path');
  const parts = relative.split('/');
  for (const segment of parts) {
    // Portable names only; reject Windows drive letters, device aliases and ADS.
    if (!segment || segment === '.' || segment === '..' || /[\\\x00-\x1f<>:"|?*]/.test(segment)
      || /[. ]$/.test(segment) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(segment)) {
      throw new Error('Unsafe path');
    }
  }
  return parts;
}

function within(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

async function canonicalDirectory(folder) {
  // Canonicalize the native dialog path; refuse a selected symlink itself.
  const stat = await fs.lstat(folder);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Select a real directory');
  return fs.realpath(folder);
}

async function checkDirectory(root, directory) {
  if (!within(root, directory)) throw new Error('Directory outside selection');
  const s = await fs.lstat(directory);
  if (!s.isDirectory() || s.isSymbolicLink() || (await fs.realpath(directory)) !== directory) {
    throw new Error('Directory changed or is a symbolic link');
  }
}

async function fileWithin(root, relative, createDirs = false) {
  const parts = components(relative);
  let directory = root;
  await checkDirectory(root, directory);
  for (const part of parts.slice(0, -1)) {
    directory = path.join(directory, part);
    if (createDirs) {
      try { await fs.mkdir(directory); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    await checkDirectory(root, directory);
  }
  return path.join(directory, parts.at(-1));
}

async function openSource(root, relative) {
  const file = await fileWithin(root, relative);
  const before = await fs.lstat(file);
  if (!before.isFile() || before.isSymbolicLink() || (await fs.realpath(file)) !== file) throw new Error('Not a regular source file');
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const after = await handle.stat();
    if (!after.isFile() || after.ino !== before.ino || after.dev !== before.dev) throw new Error('Source file changed');
    return { handle, file, stat: after };
  } catch (error) { await handle.close(); throw error; }
}

async function listFiles(root, directory = root, entries = []) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const file = path.join(directory, entry.name);
    const relative = path.relative(root, file).split(path.sep).join('/');
    try { components(relative); } catch { continue; }
    if (entry.isDirectory()) {
      await checkDirectory(root, file);
      await listFiles(root, file, entries);
    } else if (entry.isFile()) {
      const stat = await fs.lstat(file);
      if (stat.isFile() && !stat.isSymbolicLink()) {
        if (entries.length >= MAX_ENTRIES) throw new Error('Selected folder has too many files');
        entries.push({ path: relative, size: stat.size });
      }
    }
  }
  return entries;
}

async function writeSafely(file, data, mode, originalMode = 0o600, beforeCommit = async () => {}) {
  const temporary = path.join(path.dirname(file), '.exif-write-' + randomUUID());
  let handle;
  try {
    handle = await fs.open(temporary, 'wx', originalMode & 0o777);
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await beforeCommit();
    if (mode === 'overwrite') {
      // The temporary file is on the same filesystem; rename is atomic.
      await fs.rename(temporary, file);
    } else {
      // link fails if another file (even a symlink) already exists. Filesystems
      // without hard-link support (e.g. removable FAT drives) use exclusive copy.
      try { await fs.link(temporary, file); }
      catch (error) {
        if (!['EPERM', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV'].includes(error.code)) throw error;
        await fs.copyFile(temporary, file, constants.COPYFILE_EXCL);
      }
    }
  } finally {
    if (handle) await handle.close().catch(() => {});
    await fs.unlink(temporary).catch(() => {});
  }
}

class SelectedFiles {
  #root = null;
  #output = null;
  #files = new Set();
  #generation = 0;

  async selectSource(folder) {
    // A new selection invalidates old renderer paths/destinations.
    const generation = ++this.#generation;
    this.#root = null;
    this.#output = null;
    this.#files = new Set();
    const root = await canonicalDirectory(folder);
    const files = await listFiles(root);
    if (generation !== this.#generation) throw new Error('Selection changed');
    this.#root = root;
    this.#files = new Set(files.map(({ path }) => path));
    return { rootName: path.basename(root), files };
  }

  async selectOutput(folder) {
    const root = this.#root;
    if (!root) throw new Error('Choose a source folder first');
    const output = await canonicalDirectory(folder);
    if (this.#root !== root) throw new Error('Selection changed');
    if (within(root, output) || within(output, root)) throw new Error('Output folder must be separate from the source folder');
    this.#output = output;
    return true;
  }

  #selection(relative) {
    components(relative);
    if (!this.#root || !this.#files.has(relative)) throw new Error('File is not in your selected folder');
    return { root: this.#root, output: this.#output, generation: this.#generation };
  }

  async readFile(relative) {
    const { root } = this.#selection(relative);
    const { handle, stat } = await openSource(root, relative);
    try {
      if (stat.size > MAX_FILE_BYTES) throw new Error('File is too large (512 MiB limit)');
      const bytes = await handle.readFile();
      if (bytes.byteLength > MAX_FILE_BYTES) throw new Error('File is too large (512 MiB limit)');
      return bytes;
    } finally { await handle.close(); }
  }

  async writeFile(relative, data, mode, expectedSha256) {
    if (!(data instanceof Uint8Array)) throw new Error('Expected binary data');
    if (data.byteLength > MAX_FILE_BYTES + 16 * 1024 * 1024) throw new Error('Output file exceeds size limit');
    if (!['copy', 'overwrite', 'backup'].includes(mode)) throw new Error('Choose an output mode');
    const modifiesSource = mode !== 'copy';
    if (modifiesSource && (typeof expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(expectedSha256))) {
      throw new Error('Source fingerprint required for changes to original files');
    }
    const { root, output, generation } = this.#selection(relative);
    const { handle, file, stat } = await openSource(root, relative);
    const sameFile = current => current.ino === stat.ino && current.dev === stat.dev
      && current.mtimeMs === stat.mtimeMs && current.ctimeMs === stat.ctimeMs && current.size === stat.size;
    function assertFingerprint(hash) {
      if (hash !== expectedSha256.toLowerCase()) throw new Error('Source file changed since it was read');
    }
    let original;
    try {
      if (stat.size > MAX_FILE_BYTES) throw new Error('File is too large (512 MiB limit)');
      if (mode === 'backup') {
        original = await handle.readFile();
        assertFingerprint(createHash('sha256').update(original).digest('hex'));
      }
      if (!sameFile(await handle.stat())) throw new Error('Source file changed while checking');
    } finally { await handle.close(); }
    const assertSelection = () => {
      if (generation !== this.#generation || (mode === 'copy' && output !== this.#output)) throw new Error('Selection changed');
    };
    assertSelection();

    if (mode === 'copy') {
      if (!output) throw new Error('Choose an output folder first');
      const destination = await fileWithin(output, relative, true);
      await writeSafely(destination, data, mode, stat.mode, assertSelection);
      return;
    }

    // Check the original bytes immediately before each commit, including
    // after backup creation, rather than relying on size/mtime alone.
    const verifySource = async () => {
      assertSelection();
      const current = await openSource(root, relative);
      try {
        if (!sameFile(current.stat)) throw new Error('Source file changed since it was read');
        const hash = createHash('sha256');
        for await (const chunk of current.handle.createReadStream({ autoClose: false })) hash.update(chunk);
        assertFingerprint(hash.digest('hex'));
        if (!sameFile(await current.handle.stat())) throw new Error('Source file changed while checking');
      } finally { await current.handle.close(); }
      const live = await openSource(root, relative);
      try { if (!sameFile(live.stat)) throw new Error('Source file changed while checking'); }
      finally { await live.handle.close(); }
      assertSelection();
    };
    if (mode === 'backup') {
      await writeSafely(file + '_original', original, 'copy', stat.mode, verifySource);
    }
    await writeSafely(file, data, 'overwrite', stat.mode, verifySource);
  }
}

module.exports = { SelectedFiles, components, within };
