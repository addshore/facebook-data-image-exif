import {describe,expect,it} from 'vitest'
import {assertSafePath,fromZip,sha256} from '../../src/platform/files'
import {BlobWriter,ZipWriter,Uint8ArrayReader} from '@zip.js/zip.js'

async function zip(paths:string[]) {
  const writer=new ZipWriter(new BlobWriter('application/zip'),{useWebWorkers:false})
  for(const path of paths)await writer.add(path,new Uint8ArrayReader(new Uint8Array([1,2,3])))
  return new File([await writer.close()],'example.zip')
}
describe('export input safety',()=>{
  it.each(['../x.jpg','/x.jpg','foo//x.jpg','a\\x.jpg','CON.jpg','a. /x.jpg','a:b.jpg','a/./b.jpg'])('rejects %s',path=>expect(()=>assertSafePath(path)).toThrow())
  it('rejects case collision in a ZIP',async()=>expect(fromZip(await zip(['posts/a.jpg','posts/A.jpg']))).rejects.toThrow(/collide/))
  it('keeps modern archive roots and supports streamed ZIP reads',async()=>{
    const p=await fromZip(await zip(['your_facebook_activity/posts/a.jpg']))
    try{expect(p.files[0].path).toBe('your_facebook_activity/posts/a.jpg');expect(await p.files[0].read()).toEqual(new Uint8Array([1,2,3]))}finally{await p.close?.()}
  })
  it('recognizes and removes an arbitrary wrapper',async()=>{
    const p=await fromZip(await zip(['download/posts/a.jpg']))
    try{expect(p.files[0].path).toBe('posts/a.jpg')}finally{await p.close?.()}
  })
  it('cancels an archive scan before reading entries',async()=>{
    const c=new AbortController();c.abort()
    await expect(fromZip(await zip(['posts/a.jpg']),c.signal)).rejects.toMatchObject({name:'AbortError'})
  })
  it('hashes bytes using SHA-256',async()=>expect(await sha256(new TextEncoder().encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'))
})

import {openSink,type Source} from '../../src/platform/files'
class MemoryFile {
  kind='file'
  data:Uint8Array
  onWrite?:()=>void
  constructor(public name:string, data:Uint8Array){this.data=data}
  async getFile(){return new File([new Uint8Array(this.data)],this.name)}
  async createWritable(){
    let next=this.data
    return {
      write:async(bytes:Uint8Array)=>{next=bytes;this.onWrite?.()},
      close:async()=>{this.data=next},
      abort:async()=>{},
    }
  }
}
class MemoryDirectory {
  kind='directory'
  files=new Map<string,MemoryFile>()
  directories=new Map<string,MemoryDirectory>()
  constructor(public name:string){}
  async getDirectoryHandle(name:string,opts?:{create?:boolean}){
    const existing=this.directories.get(name);if(existing)return existing
    if(!opts?.create)throw new DOMException('Missing','NotFoundError')
    const dir=new MemoryDirectory(name);this.directories.set(name,dir);return dir
  }
  async getFileHandle(name:string,opts?:{create?:boolean}){
    const existing=this.files.get(name);if(existing)return existing
    if(!opts?.create)throw new DOMException('Missing','NotFoundError')
    const file=new MemoryFile(name,new Uint8Array());this.files.set(name,file);return file
  }
  async requestPermission(){return 'granted'}
  async isSameEntry(other:MemoryDirectory){return other===this}
  async resolve(other:MemoryDirectory){return other===this?[]:null}
}
describe('browser output filesystem',()=>{
  async function setup(){
    const dir=new MemoryDirectory('export'),original=new Uint8Array([1,2,3]),restored=new Uint8Array([4,5,6])
    const file=new MemoryFile('a.jpg',original);dir.files.set('a.jpg',file)
    const source={name:'export',kind:'directory',files:[],directory:dir} as unknown as Source
    const previous=Object.getOwnPropertyDescriptor(globalThis,'window')
    Object.defineProperty(globalThis,'window',{configurable:true,value:{}})
    return {dir,original,restored,file,source,expected:await sha256(original),cleanup:()=>previous?Object.defineProperty(globalThis,'window',previous):Reflect.deleteProperty(globalThis,'window')}
  }
  it('backs up original bytes before updating and refuses duplicate backup',async()=>{
    const s=await setup()
    try{
      const sink=(await openSink(s.source,'backup'))!
      await sink.write('a.jpg',s.restored,s.expected)
      expect(s.file.data).toEqual(s.restored)
      expect(s.dir.files.get('a.jpg_original')?.data).toEqual(s.original)
      await expect(sink.write('a.jpg',s.original,await sha256(s.restored))).rejects.toThrow(/exists/)
    } finally{s.cleanup()}
  })
  it('detects source changes before staged overwrite commits',async()=>{
    const s=await setup()
    try{
      const changed=new Uint8Array([7,8,9]);s.file.onWrite=()=>{s.file.data=changed}
      const sink=(await openSink(s.source,'overwrite'))!
      await expect(sink.write('a.jpg',s.restored,s.expected)).rejects.toThrow(/changed/)
      expect(s.file.data).toEqual(changed)
    } finally{s.cleanup()}
  })
  it('saves copies in a separate directory and refuses clobbering',async()=>{
    const s=await setup(),out=new MemoryDirectory('output')
    try{
      Object.defineProperty(globalThis,'window',{configurable:true,value:{showDirectoryPicker:async()=>out}})
      const sink=(await openSink(s.source,'copy'))!
      await sink.write('a.jpg',s.restored)
      expect(s.file.data).toEqual(s.original)
      expect(out.files.get('a.jpg')?.data).toEqual(s.restored)
      await expect(sink.write('a.jpg',s.original)).rejects.toThrow(/exists/)
    } finally{s.cleanup()}
  })
})
