import { useEffect, useMemo, useRef, useState } from 'react'
import { planExport, type Plan, type PlanEntry } from '../core'
import { readMetadata, supportsMetadata } from '../metadata'
import { canChooseFolder, canCopyToFolder, canWriteOriginals, chooseSourceFolder, downloadBlob, fromFileSelection, fromZip, isDesktop, openSink, sha256, type OutputMode, type Source } from '../platform/files'
import { createMetadataWorker } from '../platform/worker'

type View = 'source' | 'review' | 'results'
type Result = {path:string;status:'restored'|'validated'|'failed'|'skipped';message:string}
const number = (n:number)=>n.toLocaleString()
const fail = (v:unknown)=>v instanceof Error?v.message:String(v)
const isAbort=(v:unknown)=>v instanceof DOMException && v.name==='AbortError'
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const prettyTag:Record<string,string> = {
  DateTimeOriginal:'Date taken', ModifyDate:'Date modified (EXIF)', OffsetTime:'Modified timezone offset', OffsetTimeOriginal:'Date taken timezone offset', Make:'Camera make', Model:'Camera model',
  GPSLatitude:'Latitude', GPSLongitude:'Longitude', GPSLatitudeRef:'Latitude direction', GPSLongitudeRef:'Longitude direction',
  GPSAltitude:'Altitude', GPSAltitudeRef:'Altitude reference', ExposureTime:'Exposure time', ISO:'ISO', FocalLength:'Focal length', FNumber:'Aperture',
}
const steps=[{id:'source',title:'Select export',desc:'Choose your Facebook files'},{id:'review',title:'Review changes',desc:'Check the restoration plan'},{id:'results',title:'Restore metadata',desc:'Save your restored photos'}] as const

function Icon({name,size=20}:{name:'camera'|'folder'|'zip'|'shield'|'check'|'arrow'|'file'|'download'|'close'|'info';size?:number}) {
  const paths={
    camera:<><rect x="3" y="6" width="18" height="14" rx="3"/><path d="M8 6l2-3h4l2 3"/><circle cx="12" cy="13" r="4"/></>,
    folder:<path d="M3 6a2 2 0 012-2h5l2 3h7a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2z"/>,
    zip:<><path d="M6 3h8l4 4v14H6zM14 3v5h4M11 5h2m-2 3h2m-2 3h2"/><rect x="10" y="14" width="4" height="4" rx="1"/></>,
    shield:<><path d="M12 3l8 3v6c0 5-5 8-8 9-3-1-8-4-8-9V6z"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/></>,
    check:<path d="M5 12l4 4L19 6"/>,
    arrow:<path d="M4 12h15m-6-6 6 6-6 6"/>,
    file:<><path d="M6 3h8l4 4v14H6zM14 3v5h4"/><path d="M9 13h6m-6 4h6"/></>,
    download:<><path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/></>,
    close:<path d="M6 6l12 12M18 6L6 18"/>,
    info:<><circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v1"/></>,
  }[name]
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths}</svg>
}
function Metric({label,value,variant}:{label:string;value:number;variant?:string}) {
  return <div className={'metric '+(variant??'')}><strong>{number(value)}</strong><span>{label}</span></div>
}
function supportedPlan(plan:Plan):Plan {
  return {...plan,entries:plan.entries.map(e=>e.status==='ready'&&!supportsMetadata(e.path)
    ? {...e,status:'skipped',reason:'This file format is not supported by the metadata writer yet.'} : e)}
}
function useMounted() {
  const alive=useRef(true)
  useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[])
  return alive
}

export function App() {
  const [source,setSource]=useState<Source>()
  const [plan,setPlan]=useState<Plan>()
  const [view,setView]=useState<View>('source')
  const [zone,setZone]=useState('local')
  const [customZone,setCustomZone]=useState('')
  const [appliedZone,setAppliedZone]=useState(timeZone)
  const [mode,setMode]=useState<OutputMode>('zip')
  const [overwrite,setOverwrite]=useState(false)
  const [busy,setBusy]=useState<'scan'|'run'|null>(null)
  const [notice,setNotice]=useState('')
  const [query,setQuery]=useState('')
  const [filter,setFilter]=useState<'all'|'ready'|'skipped'|'error'>('all')
  const [limit,setLimit]=useState(50)
  const [selected,setSelected]=useState<PlanEntry>()
  const [original,setOriginal]=useState<Record<string,string|number>>()
  const [previewStatus,setPreviewStatus]=useState('')
  const [progress,setProgress]=useState({done:0,total:0,path:''})
  const [results,setResults]=useState<Result[]>([])
  const [output,setOutput]=useState<Blob>()
  const [dry,setDry]=useState(false)
  const [cancelled,setCancelled]=useState(false)
  const [runProblem,setRunProblem]=useState<'partial'|'failed'|null>(null)
  const [debug,setDebug]=useState(false)
  const [advanced,setAdvanced]=useState(false)
  const [showFiles,setShowFiles]=useState(false)
  const chosen=useRef<Source | undefined>(undefined)
  const aborter=useRef<AbortController | undefined>(undefined)
  const nativeFolder=useRef<HTMLInputElement>(null)
  const zipInput=useRef<HTMLInputElement>(null)
  const alive=useMounted()
  const previewToken=useRef(0)
  useEffect(()=>{window.scrollTo(0,0)},[view])
  useEffect(()=>{if(!selected)return;const listener=(event:KeyboardEvent)=>{if(event.key==='Escape'){previewToken.current++;setSelected(undefined)}};window.addEventListener('keydown',listener);return()=>window.removeEventListener('keydown',listener)},[selected])
  const ready=useMemo(()=>plan?.entries.filter(e=>e.status==='ready')??[],[plan])
  const skipped=plan?.entries.filter(e=>e.status==='skipped').length??0
  const errors=plan?.entries.filter(e=>e.status==='error').length??0
  const visible=useMemo(()=>plan?.entries.filter(e=>(filter==='all'||e.status===filter)&&e.path.toLowerCase().includes(query.toLowerCase()))??[],[plan,filter,query])
  const restored=results.filter(r=>r.status==='restored'||r.status==='validated').length
  const failed=results.filter(r=>r.status==='failed').length
  const shownZone=zone==='local'?timeZone:zone==='custom'?customZone:'UTC'

  async function analyze(s:Source, z=shownZone) {
    const c=new AbortController();aborter.current=c;setBusy('scan');setNotice('');setPlan(undefined)
    setProgress({done:0,total:0,path:''});setResults([]);setOutput(undefined);setSelected(undefined)
    try {
      const p=supportedPlan(await planExport(s.files,{signal:c.signal,timeZone:z||undefined,rootName:s.rootName}))
      if (!alive.current||c.signal.aborted) return
      setPlan(p);setAppliedZone(z);setView('review');if(p.entries.some(e=>e.status==='error'))setShowFiles(true);setFilter('all');setQuery('');setLimit(50)
      if (!p.entries.length) setNotice('No media entries were found. Check that your Facebook export was requested in JSON format and contains the associated photos.')
    } catch(e) {
      if (!isAbort(e)) setNotice(fail(e))
    } finally {
      if (aborter.current===c) {aborter.current=undefined;setBusy(null)}
    }
  }

  async function load(factory:(signal:AbortSignal)=>Promise<Source|null>|Source) {
    const controller=new AbortController();aborter.current=controller
    setNotice('');setBusy('scan')
    try {
      const s=await factory(controller.signal)
      if (!s) return
      if(controller.signal.aborted){await s.close?.();return}
      await chosen.current?.close?.()
      chosen.current=s;setSource(s);setPlan(undefined);setView('source');setMode('zip');setOverwrite(false);setAdvanced(false);setShowFiles(false)
      await analyze(s)
    } catch(e) {if(!isAbort(e))setNotice(fail(e))}
    finally {if(aborter.current===controller){aborter.current=undefined;setBusy(null)}}
  }
  function reset() {
    aborter.current?.abort();void chosen.current?.close?.();chosen.current=undefined
    previewToken.current++
    setSource(undefined);setPlan(undefined);setView('source');setNotice('');setSelected(undefined);setResults([]);setOutput(undefined);setOverwrite(false)
    if (nativeFolder.current) nativeFolder.current.value=''
    if (zipInput.current) zipInput.current.value=''
  }
  async function inspect(entry:PlanEntry) {
    setSelected(entry);setOriginal(undefined);setPreviewStatus('Reading current metadata locally…')
    const token=++previewToken.current
    try {
      const f=source?.files.find(f=>f.path===entry.path)
      if(!f||!supportsMetadata(entry.path)) throw new Error('No readable image for this entry')
      const before=await readMetadata(await f.read(),entry.path)
      if(token===previewToken.current){setOriginal(before);setPreviewStatus('')}
    } catch(e) { if(token===previewToken.current)setPreviewStatus('Current metadata not available: '+fail(e)) }
  }
  async function run(dryRun:boolean) {
    if(!source||!plan||!ready.length||busy||shownZone!==appliedZone) return
    if(!dryRun&&mode==='overwrite'&&!overwrite) {setNotice('Confirm that you want to overwrite originals first.');return}
    setBusy('run');setNotice('');setOutput(undefined);setDry(dryRun);setCancelled(false);setRunProblem(null)
    setResults([]);setProgress({done:0,total:ready.length,path:''});setView('results')
    const c=new AbortController();aborter.current=c
    let sink:Awaited<ReturnType<typeof openSink>> | undefined
    let worker:ReturnType<typeof createMetadataWorker>|undefined
    const all:Result[]=plan.entries.filter(e=>e.status!=='ready').map(e=>({path:e.path,status:e.status==='error'?'failed':'skipped',message:e.reason||'Not processed'}))
    const inputByPath=new Map(source.files.map(f=>[f.path,f]))
    const cancelWorker=()=>worker?.close()
    let lastUiUpdate=0
    let finishedCount=0
    try {
      if(!dryRun) {
        sink=await openSink(source,mode)
        if(!sink){setView('review');return}
      }
      if (c.signal.aborted) {setCancelled(true);await sink?.abort();return}
      worker=createMetadataWorker();c.signal.addEventListener('abort',cancelWorker,{once:true})
      for(let i=0;i<ready.length;i++){
        if(c.signal.aborted)break
        const entry=ready[i]
        if(i===0||performance.now()-lastUiUpdate>150) setProgress({done:i,total:ready.length,path:entry.path})
        try {
          const f=inputByPath.get(entry.path)
          if(!f)throw new Error('Image not found in selected export')
          const bytes=await f.read()
          if(c.signal.aborted)break
          const expected=!dryRun&&(mode==='overwrite'||mode==='backup')?await sha256(bytes):undefined
          const corrected=await worker.restore(bytes,entry.tags,entry.path)
          if(c.signal.aborted)break
          if(!dryRun)await sink!.write(entry.path,corrected,expected)
          all.push({path:entry.path,status:dryRun?'validated':'restored',message:dryRun?'Metadata write validated in memory; no files changed.':'Metadata restored'})
        } catch(e) {
          if(c.signal.aborted)break
          all.push({path:entry.path,status:'failed',message:fail(e)})
          finishedCount=i+1
          if (String(fail(e)).includes('ZIP output exceeds')) {
            setNotice(fail(e));setRunProblem('partial');break
          }
        }
        finishedCount=i+1
        if(i===ready.length-1||performance.now()-lastUiUpdate>150){setResults([...all]);setProgress({done:i+1,total:ready.length,path:entry.path});lastUiUpdate=performance.now()}
      }
      if(c.signal.aborted)setCancelled(true)
      if(!dryRun&&sink){
        try {
          const blob=await sink.finish();sink=undefined
          if(blob&&all.some(r=>r.status==='restored'))setOutput(blob)
        } catch(e) {
          if(mode==='zip') for (const r of all) if(r.status==='restored') {
            r.status='failed';r.message='ZIP could not be finalized; no archive saved.'
          }
          throw e
        }
      }
    } catch(e) {
      if(c.signal.aborted||isAbort(e)) {setCancelled(true);setView('review')}
      else {setNotice(fail(e));setRunProblem('failed')}
      if(sink)await sink.abort().catch(()=>{})
    } finally {
      c.signal.removeEventListener('abort',cancelWorker);worker?.close()
      aborter.current=undefined;if(finishedCount<ready.length){
        const seen=new Set(all.map(r=>r.path))
        for(const entry of ready)if(!seen.has(entry.path))all.push({path:entry.path,status:'skipped',message:'Not processed (run stopped)'})
      }
      setResults([...all]);setBusy(null);setProgress(p=>({...p,done:finishedCount,path:''}))
    }
  }

  // File selection is intentionally local; the app has no fetch or upload path.
  function handleDrop(event:React.DragEvent) {
    event.preventDefault()
    if(busy)return
    const files=event.dataTransfer.files
    if(files.length===1&&files[0].name.toLowerCase().endsWith('.zip'))void load(signal=>fromZip(files[0],signal))
    else setNotice('For an extracted folder, use Select folder. You can also drop a single ZIP archive here.')
  }
  const currentStep=steps.findIndex(s=>s.id===view)
  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand"><span className="brand-icon"><Icon name="camera" size={27}/></span><div><span className="brand-name">Facebook Data Image EXIF</span><small>by Addshore</small></div></div>
        <div className="runtime-pill"><span className="status-dot"/>{isDesktop()?'Desktop · Offline':'Browser · Local only'}</div>
      </header>
      <div className="workspace">
        <aside className="sidebar">
          <div className="sidebar-title">YOUR WORKFLOW</div>
          <nav aria-label="Workflow steps" className="workflow">
            {steps.map((step,i)=><button key={step.id} className={'step '+(view===step.id?'active':'')} disabled={!!busy||i>0&&!plan||i===2&&!results.length&&!output} onClick={()=>setView(step.id)} aria-current={view===step.id?'step':undefined}><span className="step-index">{i<currentStep?<Icon name="check" size={17}/>:i+1}</span><span><b>{step.title}</b><small>{step.desc}</small></span></button>)}
          </nav>
          <div className="privacy-card"><span className="privacy-icon"><Icon name="shield" size={24}/></span><h3>Your photos stay yours.</h3><p>Everything happens on your device. No files or metadata are sent to a server.</p></div>
          <div className="sidebar-footer"><span>0.14 · development</span>{isDesktop()?<span>Open source · MIT</span>:<a href="https://github.com/addshore/facebook-data-image-exif" target="_blank" rel="noreferrer">Open source ↗</a>}</div>
        </aside>
        <main className="content">
          {notice&&<div className="notice" role="alert"><Icon name="info"/><span>{notice}</span><button aria-label="Dismiss message" onClick={()=>setNotice('')}><Icon name="close" size={16}/></button></div>}
          {view==='source'&&<section>
            <div className="eyebrow">STEP 01 / SELECT</div>
            <h1>Restore your photo metadata.</h1>
            <p className="lead">Restore dates and camera information embedded in your Facebook export, so your photos make sense outside Facebook again.</p>
            <div className={'drop-zone '+(busy?'working':'')} onDragOver={e=>e.preventDefault()} onDrop={handleDrop}>
              <div className="folder-art"><Icon name="folder" size={37}/><span className="folder-mini"><Icon name="check" size={14}/></span></div>
              <h2>{busy==='scan'?'Reading your export…':'Choose your Facebook export'}</h2>
              <p>{busy==='scan'?'Finding JSON metadata and matching photos.':'Select an extracted folder or drop a Facebook ZIP file here.'}</p>
              <div className="button-row">
                <button disabled={!!busy} className="primary" onClick={()=>canChooseFolder()?void load(signal=>chooseSourceFolder(signal)):nativeFolder.current?.click()}><Icon name="folder"/> Select folder</button>
                <button disabled={!!busy} className="secondary" onClick={()=>zipInput.current?.click()}><Icon name="zip"/> Choose ZIP</button>
              </div>
              {!isDesktop()&&canChooseFolder()&&<button className="small-link" disabled={!!busy} onClick={()=>nativeFolder.current?.click()}>Select folder (read-only fallback)</button>}
              {busy==='scan'&&<button className="small-link" onClick={()=>aborter.current?.abort()}>Cancel scan</button>}
              <input data-testid="folder-input" ref={nativeFolder} type="file" multiple {...{webkitdirectory:''}} hidden onChange={e=>{if(e.target.files?.length)void load(()=>fromFileSelection(e.target.files!))}}/>
              <input data-testid="zip-input" ref={zipInput} type="file" accept=".zip,application/zip" hidden onChange={e=>{const file=e.target.files?.[0];if(file)void load(signal=>fromZip(file,signal))}}/>
            </div>
            <div className="helper-grid">
              <article><Icon name="file" size={22}/><h3>Request JSON, not HTML</h3><p>When downloading your Facebook information, choose the JSON format and include photos and videos.</p></article>
              <article><Icon name="shield" size={22}/><h3>Never alter originals by default</h3><p>Create restored copies in a new folder or download an archive. You choose when to overwrite.</p></article>
            </div>
          </section>}
          {view==='review'&&plan&&source&&<section>
            <div className="eyebrow">STEP 02 / REVIEW</div>
            <div className="heading-row"><div><h1>Review your export.</h1><p className="lead">Confirm what can be restored before changing any files.</p></div><button className="secondary compact" disabled={!!busy} onClick={reset}>Change export</button></div>
            <div className="source-strip"><Icon name="folder"/><div><strong>{source.name}</strong><small>{number(source.files.length)} files selected · {plan.layouts.join(', ')||'Format not detected'}</small></div><span className="tag neutral">Local files</span></div>
            <div className="metrics"><Metric label="Ready to restore" value={ready.length} variant="success"/><Metric label="Skipped" value={skipped}/><Metric label="Needs attention" value={errors} variant={errors?'danger':''}/></div>
            {plan.diagnostics.length>0&&<details className="diagnostics"><summary>Export notes ({plan.diagnostics.length})</summary><ul>{plan.diagnostics.map((d,i)=><li key={i}>{d}</li>)}</ul></details>}
            <div className="settings-card" hidden={!advanced}>
              <div><h3>Photo date timezone</h3><p>Unix timestamps are converted to the selected timezone. The original Java tool used your local timezone. Planned timezone: {appliedZone}.</p></div>
              <div className="timezone-control"><label htmlFor="zone">Timezone</label><select id="zone" value={zone} onChange={e=>setZone(e.target.value)} disabled={!!busy}><option value="local">Local ({timeZone})</option><option value="UTC">UTC</option><option value="custom">Other (IANA)</option></select>{zone==='custom'&&<input aria-label="IANA timezone" placeholder="Europe/London" value={customZone} onChange={e=>setCustomZone(e.target.value)} disabled={!!busy}/>}<button disabled={!!busy||(zone==='custom'&&!customZone)} className="secondary compact" onClick={()=>{try{new Intl.DateTimeFormat('en',{timeZone:shownZone});void analyze(source,shownZone)}catch(e){setNotice('Invalid timezone: '+fail(e))}}}>Apply timezone</button></div>
            </div>
            <div className="table-card"><button type="button" className="disclosure" aria-expanded={showFiles} onClick={()=>setShowFiles(v=>!v)}>{showFiles?"▾":"▸"} View {number(plan.entries.length)} files and metadata</button>
              <div hidden={!showFiles}><div className="table-toolbar"><h3>Media in export <span>{number(plan.entries.length)}</span></h3><div className="filters"><input placeholder="Find a file…" aria-label="Find a file" value={query} onChange={e=>{setQuery(e.target.value);setLimit(50)}}/><select aria-label="Filter status" value={filter} onChange={e=>{setFilter(e.target.value as typeof filter);setLimit(50)}}><option value="all">All files</option><option value="ready">Ready</option><option value="skipped">Skipped</option><option value="error">Errors</option></select></div></div>
              <div className="table-scroll"><table><thead><tr><th>File / path</th><th>Date taken</th><th>Status</th><th><span className="sr-only">Details</span></th></tr></thead><tbody>{visible.slice(0,limit).map((e,i)=><tr key={e.path+':'+i}><td title={e.path}><strong>{e.path.split('/').pop()}</strong><small>{e.path}</small></td><td>{String(e.tags.DateTimeOriginal??'–')}</td><td><span className={'tag '+e.status}>{e.status==='error'?'Error':e.status==='ready'?'Ready':'Skipped'}</span>{e.reason&&<small>{e.reason}</small>}</td><td><button className="small-link" onClick={()=>void inspect(e)}>Details</button></td></tr>)}</tbody></table>{!visible.length&&<p className="empty">No matching media entries.</p>}</div>
              {visible.length>limit&&<button className="more" onClick={()=>setLimit(n=>n+100)}>Show more ({number(visible.length-limit)} remaining)</button>}
            </div></div>
            <div className="settings-card output-settings">
              <div><h3>Save restored photos</h3><p>By default, restored photos are saved as new copies.</p></div>
              <div className="output-options" role="radiogroup" aria-label="Output option">
                <label className={mode==='zip'?'chosen':''}><input type="radio" name="output" checked={mode==='zip'} onChange={()=>{setMode('zip');setOverwrite(false)}}/> <span><b>Download ZIP</b><small>New copies, up to 1 GiB</small></span></label>
                {canCopyToFolder(source)&&<label className={mode==='copy'?'chosen':''}><input type="radio" name="output" checked={mode==='copy'} onChange={()=>{setMode('copy');setOverwrite(false)}}/><span><b>Save to another folder</b><small>New copies, good for large exports</small></span></label>}
                {(advanced||mode==='backup'||mode==='overwrite')&&canWriteOriginals(source)&&<><label className={mode==='backup'?'chosen':''}><input type="radio" name="output" checked={mode==='backup'} onChange={()=>{setMode('backup');setOverwrite(false)}}/><span><b>Modify with backup</b><small>Save each original as _original</small></span></label><label className={mode==='overwrite'?'chosen':''}><input type="radio" name="output" checked={mode==='overwrite'} onChange={()=>setMode('overwrite')}/><span><b>Overwrite originals</b><small>Only if you have your own backup</small></span></label></>}
              </div>
              {mode==='overwrite'&&<label className="warning"><input type="checkbox" checked={overwrite} onChange={e=>setOverwrite(e.target.checked)}/> I understand that this replaces original files without a backup.</label>}
              <label className="checkbox" hidden={!advanced}><input type="checkbox" checked={debug} onChange={e=>setDebug(e.target.checked)}/> Include detailed per-file diagnostics</label>
            </div>
            <button className="small-link advanced-link" aria-expanded={advanced} onClick={()=>{setAdvanced(v=>!v);if(advanced){setZone(appliedZone===timeZone?"local":appliedZone==="UTC"?"UTC":"custom");if(appliedZone!==timeZone&&appliedZone!=="UTC")setCustomZone(appliedZone);}}}>{advanced?"▾ Hide advanced options":"▸ Advanced options"}</button>
            <div className="action-bar"><span><Icon name="shield" size={17}/> Review changes before running.</span><div className="button-row"><button className="secondary" disabled={!!busy||!ready.length||shownZone!==appliedZone} onClick={()=>void run(true)}>Dry run</button><button className="primary" disabled={!!busy||!ready.length||shownZone!==appliedZone||(mode==='overwrite'&&!overwrite)} onClick={()=>void run(false)}>Restore {number(ready.length)} photos <Icon name="arrow"/></button></div></div>
          </section>}
          {view==='results'&&<section>
            <div className="eyebrow">STEP 03 / RESTORE</div>
            <h1>{busy==='run'?(dry?'Validating your photos…':'Restoring your photos…'):cancelled?'Processing stopped.':runProblem==='failed'?'Restoration interrupted.':runProblem==='partial'?'Partial restoration.':dry?'Dry run complete.':'Restoration complete.'}</h1>
            <p className="lead">{dry?'Dry runs validate the metadata writer in memory without writing files.':busy==='run'?'Metadata is being restored locally, one file at a time.':'Your results are below. Review any failures before processing another export.'}</p>
            <div className="progress-card">
              <div className="progress-head"><strong>{number(progress.done)} / {number(progress.total)} selected photos</strong><span>{progress.total?Math.round(progress.done/progress.total*100):0}%</span></div>
              <progress aria-label="Processing progress" max={Math.max(1,progress.total)} value={progress.done}/><p title={progress.path}>{progress.path||(!busy?'Processing finished':'Preparing…')}</p>
              {busy==='run'&&<button className="secondary compact" onClick={()=>aborter.current?.abort()}>Cancel safely</button>}
            </div>
            <div className="metrics"><Metric label={dry?'Validated':'Restored'} value={restored} variant="success"/><Metric label="Skipped" value={results.filter(r=>r.status==='skipped').length}/><Metric label="Failed" value={failed} variant={failed?'danger':''}/></div>
            {!busy&&output&&<div className="download-card"><span className="folder-art small"><Icon name="download" size={28}/></span><div><h3>{cancelled||runProblem==='partial'?'Partial ZIP ready':'Your restored photos are ready'}</h3><p>Only restored copies are included. Original export remains untouched.</p></div><button className="primary" onClick={()=>downloadBlob(output,'facebook-restored-photos.zip')}>Download ZIP <Icon name="download"/></button></div>}
            {!busy&&!dry&&!output&&restored>0&&<div className="notice success"><Icon name="check"/>{number(restored)} restored photos saved to the selected location.</div>}
            <div className="table-card">
              <div className="table-toolbar"><h3>Processing report</h3><button className="secondary compact" disabled={!results.length} onClick={()=>downloadBlob(new Blob([JSON.stringify({dryRun:dry,cancelled,outcome:runProblem??'complete',results,diagnostics:plan?.diagnostics??[],...(debug?{plannedChanges:plan?.entries??[]}: {})},null,2)],{type:'application/json'}),'facebook-exif-report.json')}><Icon name="download" size={15}/> Download report</button></div>
              <div className="table-scroll report"><table><thead><tr><th>File</th><th>Result</th><th>Details</th></tr></thead><tbody>{results.slice(0,500).map((r,i)=><tr key={r.path+i}><td>{r.path}</td><td><span className={'tag '+(r.status==='failed'?'error':r.status==='skipped'?'skipped':'ready')}>{r.status}</span></td><td>{r.message}{debug&&plan?.entries.find(e=>e.path===r.path)?.warnings.map((w,j)=><small key={j}>{w}</small>)}</td></tr>)}</tbody></table>{!results.length&&<p className="empty">Waiting for results.</p>}{results.length>500&&<p className="empty">Showing the first 500 results. Download the report for the complete list.</p>}</div>
            </div>
            {!busy&&<div className="action-bar"><button className="secondary" onClick={()=>setView('review')}>Back to review</button><button className="primary" onClick={reset}>Start another export <Icon name="arrow"/></button></div>}
          </section>}
        </main>
      </div>
      {selected&&<div className="modal-shade" onClick={()=>{previewToken.current++;setSelected(undefined)}}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="details-title" onClick={e=>e.stopPropagation()}><div className="modal-header"><div><div className="eyebrow">METADATA PREVIEW</div><h2 id="details-title">{selected.path.split('/').pop()}</h2><p>{selected.path}</p></div><button className="icon-button" aria-label="Close details" onClick={()=>{previewToken.current++;setSelected(undefined)}}><Icon name="close"/></button></div><p className="preview-status">{previewStatus}</p><table><thead><tr><th>Tag</th><th>Current</th><th>Proposed</th></tr></thead><tbody>{Object.entries(selected.tags).map(([tag,value])=><tr key={tag}><td>{prettyTag[tag]||tag}</td><td>{original?String(original[tag]??'Not set'):'–'}</td><td className="proposed">{String(value)}</td></tr>)}</tbody></table>{!Object.keys(selected.tags).length&&<p>No metadata to restore.</p>}<p><b>Source:</b> {selected.source}</p>{selected.warnings.length>0&&<ul>{selected.warnings.map((w,i)=><li key={i}>{w}</li>)}</ul>}{selected.reason&&<p>{selected.reason}</p>}</section></div>}
    </div>
  )
}
