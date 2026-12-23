import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, writeFile, symlink, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
const require = createRequire(import.meta.url);
const desktop = require('../../desktop/files.cjs');
const nativeFs = require('node:fs/promises');

const { SelectedFiles, components } = desktop;
const roots: string[] = [];
async function fixture() {
  const base = await mkdtemp(join(tmpdir(), 'exif-desktop-'));
  roots.push(base);
  const source = join(base, 'source');
  const output = join(base, 'output');
  await mkdir(join(source, 'photos'), { recursive: true });
  await mkdir(output);
  await writeFile(join(source, 'photos', 'a.jpg'), 'old');
  await writeFile(join(base, 'outside'), 'secret');
  return { base, source, output, files: new SelectedFiles() };
}
afterEach(async () => { await Promise.all(roots.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const bytes = new TextEncoder().encode('new');
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
describe('desktop selected-file scope', () => {
  it('lists only relative regular files and reads known paths', async () => {
    const { source, files } = await fixture();
    const selection = await files.selectSource(source);
    expect(selection).toEqual({ rootName: 'source', files: [{ path: 'photos/a.jpg', size: 3 }] });
    expect(new TextDecoder().decode(await files.readFile('photos/a.jpg'))).toBe('old');
    await expect(files.readFile('../outside')).rejects.toThrow();
    await expect(files.readFile('photos/absent')).rejects.toThrow();
  });
  it.each(['../x', '/x', 'C:/x', 'x\\y', 'x//y', 'x/./y', 'x/..', 'x:ads', 'CON.txt', 'x.'])('rejects unsafe %s', relative => {
    expect(() => components(relative)).toThrow();
  });
  it('makes copies without changing or clobbering originals/destination files', async () => {
    const { source, output, files } = await fixture();
    await files.selectSource(source);
    await expect(files.selectOutput(source)).rejects.toThrow();
    await expect(files.selectOutput(join(source, 'photos'))).rejects.toThrow();
    await files.selectOutput(output);
    await files.writeFile('photos/a.jpg', bytes, 'copy');
    expect(await readFile(join(output, 'photos/a.jpg'), 'utf8')).toBe('new');
    expect(await readFile(join(source, 'photos/a.jpg'), 'utf8')).toBe('old');
    await expect(files.writeFile('photos/a.jpg', bytes, 'copy')).rejects.toThrow();
  });
  it('keeps a named backup and refuses to clobber it', async () => {
    const { source, files } = await fixture();
    await files.selectSource(source);
    await files.writeFile('photos/a.jpg', bytes, 'backup', sha('old'));
    expect(await readFile(join(source, 'photos/a.jpg_original'), 'utf8')).toBe('old');
    expect(await readFile(join(source, 'photos/a.jpg'), 'utf8')).toBe('new');
    await expect(files.writeFile('photos/a.jpg', new Uint8Array([1]), 'backup', sha('new'))).rejects.toThrow();
    expect(await readFile(join(source, 'photos/a.jpg'), 'utf8')).toBe('new');
    expect(await readFile(join(source, 'photos/a.jpg_original'), 'utf8')).toBe('old');
  });
  it('overwrites only an explicitly selected file', async () => {
    const { source, files } = await fixture();
    await files.selectSource(source);
    await files.writeFile('photos/a.jpg', bytes, 'overwrite', sha('old'));
    expect(await readFile(join(source, 'photos/a.jpg'), 'utf8')).toBe('new');
    await expect(files.writeFile('photos/new.jpg', bytes, 'overwrite', sha('old'))).rejects.toThrow();
  });
  it.each(['overwrite', 'backup'])('refuses stale fingerprints for %s without touching the source or backup', async mode => {
    const { source, files } = await fixture();
    await files.selectSource(source);
    await files.readFile('photos/a.jpg');
    await writeFile(join(source, 'photos/a.jpg'), 'external edit');
    await expect(files.writeFile('photos/a.jpg', bytes, mode, sha('old'))).rejects.toThrow('Source file changed');
    expect(await readFile(join(source, 'photos/a.jpg'), 'utf8')).toBe('external edit');
    await expect(readFile(join(source, 'photos/a.jpg_original'))).rejects.toThrow();
    await expect(files.writeFile('photos/a.jpg', bytes, mode)).rejects.toThrow('Source fingerprint required');
  });
  it('checks source again after backup creation and does not overwrite an external edit', async () => {
    const { source, files } = await fixture();
    // Native folder selection canonicalizes symlinked temp directories (e.g. macOS /var).
    const originalPath = await realpath(join(source, 'photos/a.jpg'));
    const backupPath = originalPath + '_original';
    await files.selectSource(source);
    const realLink = nativeFs.link;
    const spy = vi.spyOn(nativeFs, 'link').mockImplementation(async (from: unknown, to: unknown) => {
      await realLink(from, to);
      if (to === backupPath) await writeFile(originalPath, 'external edit');
    });
    try {
      await expect(files.writeFile('photos/a.jpg', bytes, 'backup', sha('old'))).rejects.toThrow('Source file changed');
      expect(await readFile(originalPath, 'utf8')).toBe('external edit');
      expect(await readFile(backupPath, 'utf8')).toBe('old');
    } finally { spy.mockRestore(); }
  });
  it('does not write before destination selection or accept an unknown mode', async () => {
    const { source, files } = await fixture();
    await files.selectSource(source);
    await expect(files.writeFile('photos/a.jpg', bytes, 'copy')).rejects.toThrow();
    await expect(files.writeFile('photos/a.jpg', 'wrong', 'overwrite')).rejects.toThrow();
    await expect(files.writeFile('photos/a.jpg', bytes, 'unknown')).rejects.toThrow();
    expect(await readFile(join(source, 'photos/a.jpg'), 'utf8')).toBe('old');
  });
  it('invalidates the output and manifest upon reselecting source', async () => {
    const { source, output, files } = await fixture();
    await files.selectSource(source);
    await files.selectOutput(output);
    await files.selectSource(output);
    await expect(files.readFile('photos/a.jpg')).rejects.toThrow();
  });
  it.skipIf(process.platform === 'win32')('does not traverse source or output symbolic links', async () => {
    const { source, output, base, files } = await fixture();
    await symlink(join(base, 'outside'), join(source, 'link'));
    await symlink(base, join(source, 'outside-directory'));
    const selection = await files.selectSource(source);
    expect(selection.files).toEqual([{ path: 'photos/a.jpg', size: 3 }]);
    await files.selectOutput(output);
    await symlink(base, join(output, 'photos'));
    await expect(files.writeFile('photos/a.jpg', bytes, 'copy')).rejects.toThrow();
    await rm(join(source, 'photos/a.jpg'));
    await symlink(join(base, 'outside'), join(source, 'photos/a.jpg'));
    await expect(files.readFile('photos/a.jpg')).rejects.toThrow();
    await expect(files.writeFile('photos/a.jpg', bytes, 'overwrite', sha('old'))).rejects.toThrow();
    expect(await readFile(join(base, 'outside'), 'utf8')).toBe('secret');
  });
});
