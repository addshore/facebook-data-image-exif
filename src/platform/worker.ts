export function createMetadataWorker() {
  const worker=new Worker(new URL('../workers/metadata-worker.ts',import.meta.url),{type:'module'})
  let nextId=0
  let fatal:Error|undefined
  let pending: { id:number; resolve:(bytes:Uint8Array)=>void; reject:(error:Error)=>void; timer:ReturnType<typeof setTimeout> }|undefined
  function stop(error:Error) {
    fatal=error
    if(pending){clearTimeout(pending.timer);pending.reject(error);pending=undefined}
    worker.terminate()
  }
  worker.onmessage=event=>{
    if (!pending || event.data.id !== pending.id) return
    const p=pending;pending=undefined;clearTimeout(p.timer)
    if (event.data.error) p.reject(new Error(event.data.error))
    else p.resolve(new Uint8Array(event.data.bytes))
  }
  worker.onerror=event=>stop(new Error(event.message || 'Metadata worker failed'))
  worker.onmessageerror=()=>stop(new Error('Metadata worker returned an unreadable response'))
  return {
    restore(bytes:Uint8Array,tags:Record<string,string|number>,path:string) {
      if(fatal)return Promise.reject(fatal)
      if (pending) return Promise.reject(new Error('Only one metadata job may run at a time'))
      return new Promise<Uint8Array>((resolve,reject)=>{
        const id=++nextId
        const timer=setTimeout(()=>stop(new Error('Metadata worker timed out after two minutes')),120_000)
        pending={id,resolve,reject,timer}
        try {
          const copy=new Uint8Array(bytes)
          worker.postMessage({id,bytes:copy,tags,path},[copy.buffer])
        } catch(e) {stop(e instanceof Error?e:new Error(String(e)))}
      })
    },
    close() {stop(new Error('Cancelled'))},
  }
}
