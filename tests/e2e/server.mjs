import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve, extname, sep } from 'node:path'

const root=resolve('dist')
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.wasm':'application/wasm'}
const headerLines=(await readFile(resolve(root,'_headers'),'utf8')).split(/\r?\n/).filter(line=>line.startsWith('  ') && line.includes(':'))
const headers=Object.fromEntries(headerLines.map(line=>{const i=line.indexOf(':');return [line.slice(0,i).trim(),line.slice(i+1).trim()]}))
createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://127.0.0.1')
    const path=resolve(root,'.'+(url.pathname==='/'?'/index.html':decodeURIComponent(url.pathname)))
    if(!path.startsWith(root+sep)){res.writeHead(400).end();return}
    const file=await readFile(path)
    res.writeHead(200,{...headers,'Content-Type':types[extname(path)]||'application/octet-stream'})
    res.end(file)
  }catch{res.writeHead(404).end()}
}).listen(4173,'127.0.0.1')
