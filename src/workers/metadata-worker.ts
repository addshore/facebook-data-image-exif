import { restoreMetadata } from '../metadata'
type Job={id:number;bytes:Uint8Array;tags:Record<string,string|number>;path:string}
self.onmessage=async(event:MessageEvent<Job>)=>{
  const {id,bytes,tags,path}=event.data
  try {
    const restored=await restoreMetadata(bytes,tags,path)
    const result=new Uint8Array(restored)
    self.postMessage({id,bytes:result},[result.buffer])
  } catch (e) {
    self.postMessage({id,error:e instanceof Error?e.message:String(e)})
  }
}
