import { BlobReader, BlobWriter, ZipReader, ZipWriter, Uint8ArrayReader, configure } from '@zip.js/zip.js'
import type { InputFile } from '../core'

configure({ useWebWorkers: false })
const MAX_FILE_BYTES = 512 * 1024 * 1024
const MAX_ENTRIES = 250_000
const MAX_ZIP_OUTPUT_BYTES = 1024 * 1024 * 1024

export type OutputMode = 'zip' | 'copy' | 'backup' | 'overwrite'
export type Source = {
  name: string
  rootName?: string
  files: InputFile[]
  kind: 'desktop' | 'directory' | 'files' | 'zip'
  directory?: DirectoryHandle
  close?: () => Promise<void>
}
export type Progress = { completed: number; total: number; path: string; status: 'restored' | 'error' }
export type Sink = {
  write(path: string, bytes: Uint8Array, expectedSha256?: string): Promise<void>
  finish(): Promise<Blob | undefined>
  abort(): Promise<void>
}
type DirectoryHandle = FileSystemDirectoryHandle & {
  values(): AsyncIterableIterator<FileSystemHandle>
}
type DirectoryPicker = (opts?: { mode?: 'read' | 'readwrite' }) => Promise<DirectoryHandle>
interface DesktopAPI {
  chooseFolder(): Promise<{ rootName: string; files: { path: string; size: number }[] } | null>
  readFile(path: string): Promise<Uint8Array>
  chooseOutputFolder(): Promise<boolean>
  writeFile(path: string, bytes: Uint8Array, mode: 'copy' | 'overwrite' | 'backup', expectedSha256?: string): Promise<void>
}
declare global { interface Window { desktop?: DesktopAPI } }

export function isDesktop() { return !!window.desktop }
function picker(): DirectoryPicker | undefined {
  return (window as Window & { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker?.bind(window)
}
export function canChooseFolder() { return !!window.desktop || !!picker() }
export function canWriteOriginals(source?: Source) { return source?.kind === 'desktop' || source?.kind === 'directory' }
export function canCopyToFolder(source?: Source) { return source?.kind === 'desktop' || (!isDesktop() && !!picker()) }

export function assertSafePath(path: string): string {
  if (!path || path.includes('\\') ||
      path.split('/').some(part => !part || part === '.' || part === '..' ||
        /[<>:"|?*\u0000-\u001f]/.test(part) || /[ .]$/.test(part) ||
        /^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(part))) {
    throw new Error('Unsafe or non-portable export path: ' + path)
  }
  return path
}
function validateCatalog(files: InputFile[]): InputFile[] {
  const keys=new Set<string>()
  for(const file of files) {
    const path=assertSafePath(file.path)
    const key=path.normalize('NFC').toLowerCase()
    if(keys.has(key)) throw new Error('Export contains paths that collide on case-insensitive filesystems: '+path)
    keys.add(key)
  }
  return files
}
export async function sha256(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))
  return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')
}
function handleSize(size: number) {
  if (!Number.isFinite(size) || size < 0 || size > MAX_FILE_BYTES) {
    throw new Error('File is too large for this processing engine (512 MiB limit)')
  }
}
function assertFileCount(count: number) {
  if (count > MAX_ENTRIES) throw new Error('Export has more than 250,000 files; split it into smaller exports')
}
async function readBlob(file: File): Promise<Uint8Array> {
  handleSize(file.size)
  return new Uint8Array(await file.arrayBuffer())
}

export async function chooseSourceFolder(signal?: AbortSignal): Promise<Source | null> {
  signal?.throwIfAborted()
  if (window.desktop) {
    const selected = await window.desktop.chooseFolder()
    signal?.throwIfAborted()
    if (!selected) return null
    assertFileCount(selected.files.length)
    return {
      name: selected.rootName, rootName: selected.rootName, kind: 'desktop',
      files: validateCatalog(selected.files.map(file => ({
        path: assertSafePath(file.path), size: file.size,
        read: async () => {
          handleSize(file.size)
          const bytes = await window.desktop!.readFile(file.path)
          handleSize(bytes.byteLength)
          return new Uint8Array(bytes)
        },
      }))),
    }
  }
  const pick = picker()
  if (!pick) return null
  const dir = await pick({mode:'read'})
  signal?.throwIfAborted()
  const files: InputFile[] = []
  const walk = async (handle: DirectoryHandle, prefix: string) => {
    for await (const child of handle.values()) {
      signal?.throwIfAborted()
      const path = assertSafePath(prefix + child.name)
      if (child.kind === 'directory') await walk(child as DirectoryHandle, path + '/')
      else {
        const fh = child as FileSystemFileHandle
        const file = await fh.getFile()
        files.push({path, size: file.size, read: async () => readBlob(await fh.getFile())})
        assertFileCount(files.length)
      }
    }
  }
  await walk(dir,'')
  return {name:dir.name, rootName:dir.name, kind:'directory', files:validateCatalog(files),directory:dir}
}

export function fromFileSelection(selection: FileList | readonly File[]): Source {
  const files = Array.from(selection)
  assertFileCount(files.length)
  const root = files[0]?.webkitRelativePath?.split('/')[0] || 'Selected files'
  return {
    name: root, rootName:root, kind:'files',
    files:validateCatalog(files.map(file => {
      const relative = file.webkitRelativePath
      const path = relative ? relative.split('/').slice(1).join('/') : file.name
      return {path:assertSafePath(path), size:file.size, read:() => readBlob(file)}
    })),
  }
}
export async function fromZip(file: File, signal?: AbortSignal): Promise<Source> {
  if (!file.name.toLowerCase().endsWith('.zip')) throw new Error('Choose a ZIP archive')
  const reader = new ZipReader(new BlobReader(file), { useWebWorkers: false })
  try {
    const entries = []
    for await (const entry of reader.getEntriesGenerator()) {
      signal?.throwIfAborted()
      entries.push(entry)
      assertFileCount(entries.length)
    }
    const files: InputFile[] = []
    const seen = new Set<string>()
    const archivePaths = entries.filter(e=>!e.directory).map(e=>assertSafePath(e.filename))
    const top = archivePaths[0]?.split('/')[0]
    const wrapper = !!top && archivePaths.every(p=>p.startsWith(top+'/')) &&
      !['posts','messages','your_facebook_activity','your_activity_across_facebook'].includes(top)
    for (const entry of entries) {
      if (entry.directory) continue
      const path = assertSafePath(wrapper ? entry.filename.slice(top!.length+1) : entry.filename)
      if (seen.has(path)) throw new Error('ZIP contains duplicate paths')
      seen.add(path)
      files.push({path, size:entry.uncompressedSize, read: async () => {
        handleSize(entry.uncompressedSize)
        const chunks: Uint8Array[] = []
        let total = 0
        await entry.getData(new WritableStream<Uint8Array>({
          write(chunk) {
            total += chunk.byteLength
            if (total > entry.uncompressedSize || total > MAX_FILE_BYTES) {
              throw new Error('ZIP entry exceeds its declared size or processing limit')
            }
            chunks.push(new Uint8Array(chunk))
          },
        }), {checkSignature:true, useWebWorkers:false})
        if (total !== entry.uncompressedSize) throw new Error('ZIP entry size mismatch')
        const bytes = new Uint8Array(total)
        let offset = 0
        for (const chunk of chunks) { bytes.set(chunk,offset);offset+=chunk.byteLength }
        return bytes
      }})
    }
    return {name:file.name,kind:'zip', files:validateCatalog(files),close:()=>reader.close()}
  } catch (error) {
    await reader.close()
    throw error
  }
}

async function getParent(dir: DirectoryHandle, path: string, create: boolean) {
  const segments = assertSafePath(path).split('/')
  const filename = segments.pop()!
  let current: FileSystemDirectoryHandle = dir
  for (const segment of segments) current = await current.getDirectoryHandle(segment, {create})
  return {dir:current, filename}
}
async function assertMissing(dir: FileSystemDirectoryHandle, name: string) {
  try {
    await dir.getFileHandle(name,{create:false})
    throw new Error('Output already exists; choose an empty destination')
  } catch (e) {
    if (!(e instanceof DOMException && e.name === 'NotFoundError')) throw e
  }
}
async function verifyOriginal(handle: FileSystemFileHandle, expected: string): Promise<Uint8Array> {
  const raw=await readBlob(await handle.getFile())
  if(await sha256(raw)!==expected)throw new Error('Source image changed since it was read; not overwriting it.')
  return raw
}
async function writeHandle(handle: FileSystemFileHandle, bytes: Uint8Array, expected?:string) {
  const writable = await handle.createWritable({keepExistingData:false})
  try {
    await writable.write(new Uint8Array(bytes))
    // Writable streams stage their bytes until close; recheck the original
    // just before committing the staged write.
    if(expected)await verifyOriginal(handle,expected)
    await writable.close()
  }
  catch (error) { await writable.abort().catch(()=>{}); throw error }
}
async function ensureSeparate(source: DirectoryHandle, output: DirectoryHandle) {
  if (await source.isSameEntry(output) || await source.resolve(output) !== null || await output.resolve(source) !== null) {
    throw new Error('Choose an output folder separate from the original export')
  }
}

export async function openSink(source: Source, mode: OutputMode): Promise<Sink | null> {
  if (mode === 'zip') {
    const writer = new ZipWriter(new BlobWriter('application/zip'), {useWebWorkers:false})
    let totalBytes = 0
    let finished = false
    return {
      write: async (path, bytes) => {
        assertSafePath(path)
        totalBytes += bytes.byteLength
        if (totalBytes > MAX_ZIP_OUTPUT_BYTES) throw new Error('ZIP output exceeds 1 GiB. Use the desktop app or write to an output folder.')
        await writer.add(path,new Uint8ArrayReader(bytes),{level:0})
      },
      finish: async () => { finished = true; return await writer.close() },
      abort: async () => { if (!finished) { finished=true; await writer.close().catch(()=>{}) } },
    }
  }
  if (source.kind === 'desktop') {
    if (!window.desktop) throw new Error('Desktop file interface unavailable')
    if (mode === 'copy' && !await window.desktop.chooseOutputFolder()) return null
    return {write:(path, bytes, expected)=>window.desktop!.writeFile(assertSafePath(path), bytes, mode, expected),finish:async()=>undefined,abort:async()=>{}}
  }
  let destination: DirectoryHandle | undefined
  if (mode === 'copy') {
    const pick=picker()
    if (!pick) throw new Error('Your browser cannot save to a folder. Download a ZIP instead.')
    destination=await pick({mode:'readwrite'})
    if (source.directory) await ensureSeparate(source.directory, destination)
  } else {
    destination=source.directory
    if (!destination) throw new Error('This source is read-only')
    const permissionHandle=destination as DirectoryHandle & {requestPermission?:(opts:{mode:'readwrite'})=>Promise<PermissionState>}
    if (permissionHandle.requestPermission && await permissionHandle.requestPermission({mode:'readwrite'}) !== 'granted') {
      throw new Error('Write access was not granted')
    }
  }
  const root=destination!
  return {
    write: async (path,bytes,expected)=>{
      const {dir,filename}=await getParent(root,path,mode==='copy')
      if (mode==='copy') {
        await assertMissing(dir,filename)
        await writeHandle(await dir.getFileHandle(filename,{create:true}),bytes)
      } else {
        const file=await dir.getFileHandle(filename)
        if(!expected)throw new Error('Source change check missing; refusing to overwrite')
        const raw=await verifyOriginal(file,expected)
        if (mode==='backup') {
          const backup=filename+'_original'
          await assertMissing(dir,backup)
          // The original stays untouched until the backup write successfully closes.
          await writeHandle(await dir.getFileHandle(backup,{create:true}),raw)
        }
        await writeHandle(file,bytes,expected)
      }
    },
    finish:async()=>undefined,
    abort:async()=>{},
  }
}

export function downloadBlob(blob: Blob, filename: string) {
  const url=URL.createObjectURL(blob)
  const anchor=document.createElement('a')
  anchor.href=url;anchor.download=filename
  document.body.append(anchor);anchor.click();anchor.remove()
  setTimeout(()=>URL.revokeObjectURL(url),60_000)
}
