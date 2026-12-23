/** Pure, offline Facebook export planner. The input adapter must provide regular files
 * relative to the selected export directory, excluding symlinks and junctions. */
export type InputFile = { path: string; size?: number; read: () => Promise<Uint8Array> }
export type MetadataTags = Record<string, string | number>
export type PlanEntry = {
  path: string
  tags: MetadataTags
  source: string
  warnings: string[]
  status: 'ready' | 'skipped' | 'error'
  reason?: string
}
export type Plan = { entries: PlanEntry[]; diagnostics: string[]; layouts: string[] }
export type PlanOptions = { signal?: AbortSignal; now?: Date; timeZone?: string; rootName?: string }
type Obj = Record<string, unknown>
type Scope = { prefix: string; kind: 'posts' | 'messages'; activity: string; unknownActivity: boolean }
type Source = { path: string; file: InputFile; scope: Scope; mode: 'album' | 'posts' | 'messages'; html: boolean }
type Photo = { data: Obj; messageTimestamp?: unknown; contextualTimestamp?: unknown }
const activities = ['your_activity_across_facebook', 'your_facebook_activity']
const activityPattern = '(?:your_activity_across_facebook|your_facebook_activity)'
const object = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value)
const has = (obj: Obj, key: string) => Object.prototype.hasOwnProperty.call(obj, key)
const abort = (signal?: AbortSignal) => {
  if (signal?.aborted) throw new DOMException('Planning cancelled', 'AbortError')
}
export function safePath(value: string): string {
  if (typeof value !== 'string') throw new Error('Missing media URI')
  const normalized = value.replace(/\\/g, '/')
  if (normalized.split('/').some(segment => !segment || segment === '.' || segment === '..' || /[:\x00-\x1f]/.test(segment)))
    throw new Error('Unsafe photo path: ' + value)
  return normalized
}
const descriptions = (scope: Scope) =>
  scope.prefix || scope.kind + ' (selected directory)'
function recognize(path: string, file: InputFile): Source | undefined {
  const posts = new RegExp('^(?:((' + activityPattern + ')/)?posts/)?(album/[^/]+|your_posts[^/]*|photos_and_videos[^/]*)\\.(json|html)$','i').exec(path)
  if (posts) {
    const prefix = path.slice(0, path.lastIndexOf(posts[3])).replace(/\/$/, '')
    return { path, file, scope: { prefix, kind: 'posts', activity: posts[2] || '', unknownActivity: !posts[2] },
      mode: posts[3].startsWith('album/') ? 'album' : 'posts', html: posts[4].toLowerCase() === 'html' }
  }
  const messages = new RegExp('^(?:((' + activityPattern + ')/)?messages/)?((?:inbox|archived_threads|filtered_threads|message_requests|spam)/[^/]+/message_[^/]+)\\.(json|html)$','i').exec(path)
  if (messages) {
    const prefix = path.slice(0, path.lastIndexOf(messages[3])).replace(/\/$/, '')
    return { path, file, scope: { prefix, kind: 'messages', activity: messages[2] || '', unknownActivity: !messages[2] },
      mode: 'messages', html: messages[4].toLowerCase() === 'html' }
  }
}
export function resolveMediaPath(uri: string, scope: Scope): string {
  const segments = safePath(uri).split('/')
  if (activities.includes(segments[0])) {
    const activity = segments.shift()
    if (!scope.unknownActivity && activity !== scope.activity) throw new Error('Photo path does not match the selected activity directory: ' + uri)
  }
  if (segments.shift() !== scope.kind || !segments.length) throw new Error('Photo path must start with ' + scope.kind + '/ or the selected activity directory: ' + uri)
  return [scope.prefix, ...segments].filter(Boolean).join('/')
}
const dateFormatters=new Map<string,Intl.DateTimeFormat>()
const offsetFormatters=new Map<string,Intl.DateTimeFormat>()
function cachedFormatter(cache:Map<string,Intl.DateTimeFormat>,timeZone:string|undefined,make:()=>Intl.DateTimeFormat) {
  const key=timeZone??Intl.DateTimeFormat().resolvedOptions().timeZone
  let formatter=cache.get(key)
  if (!formatter) {
    formatter=make()
    // Bound the cache even if callers experiment with arbitrary zone names.
    if(cache.size>=32) cache.delete(cache.keys().next().value!)
    cache.set(key,formatter)
  }
  return formatter
}
const formatter = (timeZone?: string) => cachedFormatter(dateFormatters,timeZone,()=>new Intl.DateTimeFormat('en-GB-u-ca-gregory-nu-latn', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  hourCycle: 'h23', timeZone,
}))
export function formatExifDate(date: Date, timeZone?: string): string {
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid date')
  const parts = Object.fromEntries(formatter(timeZone).formatToParts(date).map(p => [p.type,p.value]))
  if (Number(parts.year) > 9999 || date.getUTCFullYear() < 1) throw new Error('Date outside EXIF range')
  return parts.year.padStart(4,'0') + ':' + parts.month + ':' + parts.day + ' ' + parts.hour + ':' + parts.minute + ':' + parts.second
}
function parseTimestamp(value: unknown, name: string, milliseconds = false): Date {
  const numeric = typeof value === 'number' ? value : typeof value === 'string' && /^[+-]?\d+$/.test(value) ? Number(value) : NaN
  if (!Number.isSafeInteger(numeric)) throw new Error('Invalid Unix timestamp for ' + name)
  const date = new Date(numeric * (milliseconds ? 1 : 1000))
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid Unix timestamp for ' + name)
  return date
}
export function formatExifOffset(date: Date, timeZone?: string): string {
  const zone = cachedFormatter(offsetFormatters,timeZone,
    ()=>new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName:'longOffset' }))
    .formatToParts(date).find(part=>part.type==='timeZoneName')?.value
  if (zone==='GMT') return '+00:00'
  const match=/^GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(zone??'')
  if (!match) throw new Error('Unable to determine timezone offset')
  // EXIF's offset format is minute-resolution. Historic local times may have
  // odd seconds; round to the nearest minute rather than emit an invalid tag.
  const minutes=Number(match[2])*60+Number(match[3])+Math.round(Number(match[4]??0)/60)
  return match[1]+String(Math.floor(minutes/60)).padStart(2,'0')+':'+String(minutes%60).padStart(2,'0')
}
function timestampInfo(value: unknown, name: string, timeZone?: string, milliseconds = false): {date:string; offset:string} {
  try {
    const instant=parseTimestamp(value,name,milliseconds)
    return {date:formatExifDate(instant,timeZone),offset:formatExifOffset(instant,timeZone)}
  } catch { throw new Error('Invalid Unix timestamp for ' + name) }
}
export function formatTimestamp(value: unknown, name: string, timeZone?: string, milliseconds = false): string {
  return timestampInfo(value,name,timeZone,milliseconds).date
}
function takenInfo(metadata: Obj, data: Obj, timeZone?: string): {date:string;offset:string} | undefined {
  for (const key of ['taken_timestamp','modified_timestamp','creation_timestamp']) {
    if (has(metadata,key)) return timestampInfo(metadata[key],key,timeZone)
  }
  if (has(data,'creation_timestamp')) return timestampInfo(data.creation_timestamp,'creation_timestamp',timeZone)
}
export function takenTimestamp(metadata: Obj, data: Obj, timeZone?: string): string | undefined {
  return takenInfo(metadata,data,timeZone)?.date
}
function modifiedInfo(metadata:Obj,options:PlanOptions={}) {
  if (has(metadata,'modified_timestamp')) return timestampInfo(metadata.modified_timestamp,'modified_timestamp',options.timeZone)
  const now=options.now??new Date()
  return {date:formatExifDate(now,options.timeZone),offset:formatExifOffset(now,options.timeZone)}
}
export function modifiedTimestamp(metadata: Obj, options: PlanOptions = {}): string {
  return modifiedInfo(metadata,options).date
}
function positiveRational(value: unknown, label: string): string | number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value
  if (typeof value === 'string' && /^\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)?$/.test(value)) {
    const [n, d = '1'] = value.split('/')
    if (Number.isFinite(Number(n)) && Number.isFinite(Number(d)) && Number(d)>0) return value
  }
  throw new Error('Invalid ' + label)
}
function metadataTags(photo: Photo, options: PlanOptions): {tags: MetadataTags; warnings: string[]} | undefined {
  const data = photo.data, tags: MetadataTags = {}, warnings: string[] = []
  const media = data.media_metadata
  if (has(data,'media_metadata') && !object(media)) throw new Error('Invalid media_metadata')
  if (object(media) && has(media,'photo_metadata') && !object(media.photo_metadata)) throw new Error('Invalid photo_metadata')
  const metadata = object(media) && object(media.photo_metadata) ? media.photo_metadata :
    has(data,'creation_timestamp') ? data : undefined
  if (!metadata && photo.messageTimestamp === undefined && photo.contextualTimestamp === undefined) return
  const meta = metadata ?? {}
  let date = takenInfo(meta,data,options.timeZone)
  if (!date && photo.messageTimestamp !== undefined) {
    date = timestampInfo(photo.messageTimestamp,'timestamp_ms',options.timeZone,true)
    warnings.push('DateTimeOriginal inferred from Messenger message timestamp (not camera capture time).')
  } else if (!date && photo.contextualTimestamp !== undefined) {
    date = timestampInfo(photo.contextualTimestamp,'post timestamp',options.timeZone)
    warnings.push('DateTimeOriginal inferred from post timestamp (not camera capture time).')
  }
  if (date) { tags.DateTimeOriginal = date.date; tags.OffsetTimeOriginal=date.offset }
  else warnings.push('No capture or upload timestamp found.')
  const modified=modifiedInfo(meta,options)
  tags.ModifyDate = modified.date
  tags.OffsetTime = modified.offset
  if (!has(meta,'modified_timestamp')) warnings.push('ModifyDate uses the current date, matching the legacy tool.')
  if (metadata === data) warnings.push('Using Facebook upload metadata rather than embedded camera metadata.')
  for (const [key, tag] of [['camera_make','Make'],['camera_model','Model']]) {
    if (has(meta,key)) {
      if (typeof meta[key] !== 'string') throw new Error('Invalid ' + key)
      tags[tag] = meta[key]
    }
  }
  if (has(meta,'latitude') && has(meta,'longitude')) {
    const validCoordinate = (v:unknown) => typeof v==='number' || typeof v==='string' && /^[+-]?\d+(?:\.\d+)?$/.test(v) ? Number(v) : NaN
    const lat=validCoordinate(meta.latitude), lon=validCoordinate(meta.longitude)
    if (!Number.isFinite(lat) || Math.abs(lat)>90 || !Number.isFinite(lon) || Math.abs(lon)>180) throw new Error('Invalid GPS coordinates')
    tags.GPSLatitude = lat; tags.GPSLatitudeRef = lat<0?'S':'N'
    tags.GPSLongitude = lon; tags.GPSLongitudeRef = lon<0?'W':'E'
    if (has(meta,'altitude')) {
      const altitude=validCoordinate(meta.altitude)
      if (!Number.isFinite(altitude)) throw new Error('Invalid GPS altitude')
      tags.GPSAltitude=altitude; tags.GPSAltitudeRef=altitude<0?1:0
    } else warnings.push('GPS altitude absent; not inventing an elevation.')
  } else if (has(meta,'latitude') || has(meta,'longitude')) warnings.push('Incomplete GPS coordinates omitted.')
  for (const [key,tag] of [['exposure','ExposureTime'],['focal_length','FocalLength'],['iso_speed','ISO'],['f_stop','FNumber']]) {
    if (has(meta,key)) {
      const value=positiveRational(meta[key],key)
      tags[tag] = tag==='FNumber' || tag==='ISO' ? (typeof value==='number' ? value : value.includes('/') ? Number(value.split('/')[0])/Number(value.split('/')[1]) : Number(value)) : value
    }
  }
  return {tags,warnings}
}
function photos(data: unknown, mode: Source['mode']): Photo[] {
  if (mode==='album') {
    if (!object(data)) throw new Error('Album JSON must contain an object')
    if (!has(data,'photos')) return []
    if (!Array.isArray(data.photos)) throw new Error('Album photos must be an array')
    return data.photos.map(data=>({data:object(data)?data:{}}))
  }
  const results: Photo[]=[]
  if (mode==='messages') {
    if (!object(data) || !Array.isArray(data.messages)) throw new Error('Messenger JSON must contain messages')
    for (const message of data.messages) if (object(message)) {
      for (const category of ['photos','videos','gifs','audio_files','files']) {
        if (Array.isArray(message[category])) for (const item of message[category]) if(object(item)) results.push({data:item,messageTimestamp:message.timestamp_ms})
      }
    }
  } else {
    const visit = (value:unknown, parentTimestamp?:unknown) => {
      if (Array.isArray(value)) {for (const item of value) visit(item,parentTimestamp);return}
      if (!object(value)) return
      const timestamp=has(value,'timestamp')?value.timestamp:parentTimestamp
      if (has(value,'uri')) {results.push({data:value,contextualTimestamp:timestamp});return}
      for (const key of ['posts','photos','videos','media','attachments','data','your_posts','your_posts_v2','your_posts_1','your_posts_v3','photos_and_videos']) if (has(value,key)) visit(value[key],timestamp)
    }
    visit(data)
  }
  return results
}
export async function planExport(files: InputFile[], options: PlanOptions = {}): Promise<Plan> {
  const diagnostics: string[] = [], entries: PlanEntry[] = [], layouts: string[] = []
  const opts = {...options, now: options.now ?? new Date()}
  const indexed=new Map<string,InputFile>(), duplicatePaths=new Set<string>(), sources:Source[]=[]
  for (const file of files) {
    abort(options.signal)
    try {
      const path=safePath(file.path)
      if(indexed.has(path)) duplicatePaths.add(path)
      else indexed.set(path,file)
    } catch(error) {diagnostics.push(String(error))}
  }
  for (const [path,file] of indexed) {
    const source=recognize(path,file)
    if(source) {
      // The catalog is relative to its selected folder. If adapters expose its
      // name, distinguish a selected activity folder from a legacy export root.
      if (source.scope.unknownActivity && options.rootName) {
        if (activities.includes(options.rootName)) {
          source.scope.activity=options.rootName
          source.scope.unknownActivity=false
        } else if (options.rootName !== source.scope.kind) {
          source.scope.unknownActivity=false
        }
      }
      sources.push(source)
    }
  }
  const postScopes=[...new Set(sources.filter(s=>s.scope.kind==='posts').map(s=>s.scope.prefix))]
  const messengerScopes=[...new Set(sources.filter(s=>s.scope.kind==='messages').map(s=>s.scope.prefix))]
  if (postScopes.length>1) diagnostics.push('Multiple posts directories found. Select the intended posts directory directly.')
  if (messengerScopes.length>1) diagnostics.push('Multiple messages directories found. Select the intended messages directory directly.')
  if (sources.length===0) diagnostics.push('Cannot find supported Facebook JSON files. Select the extracted export, activity, posts or messages directory.')
  const seen=new Map<string,PlanEntry>()
  for (const source of sources.sort((a,b)=>a.mode==='album'&&b.mode!=='album'?-1:b.mode==='album'&&a.mode!=='album'?1:a.path.localeCompare(b.path))) {
    abort(options.signal)
    const label=descriptions(source.scope)+' / '+source.mode
    if(!layouts.includes(label)) layouts.push(label)
    if ((source.scope.kind==='posts'?postScopes:messengerScopes).length>1) continue
    if (duplicatePaths.has(source.path)) {diagnostics.push('Duplicate metadata file path: '+source.path); continue}
    if(source.html) {diagnostics.push('HTML export is unsupported. Request a JSON Facebook download: '+source.path);continue}
    try {
      const bytes=await source.file.read()
      abort(options.signal)
      const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
      const records=photos(data,source.mode)
      if (!records.length) diagnostics.push('No media records in '+source.path)
      for (const [i,record] of records.entries()) {
        // Yield occasionally so a large album does not monopolize the UI thread.
        if (i>0 && i%256===0) await new Promise(resolve=>setTimeout(resolve,0))
        abort(options.signal)
        const entry:PlanEntry={path:typeof record.data.uri==='string'?record.data.uri:'(missing URI)',tags:{},source:source.path,warnings:[],status:'error'}
        try {
          entry.path=resolveMediaPath(entry.path,source.scope)
          if(duplicatePaths.has(entry.path)) throw new Error('Ambiguous duplicate file path: '+entry.path)
          if(!indexed.has(entry.path)) throw new Error('Photo file does not exist in the expected location: '+entry.path)
          if(!/\.(jpe?g|png|webp|tiff?|heic|heif|avif|gif|bmp)$/i.test(entry.path)) {
            entry.status='skipped';entry.reason='Non-photo media is not supported.'
          } else {
            const result=metadataTags(record,opts)
            if(!result) {entry.status='skipped';entry.reason='No photo metadata found.'}
            else {entry.tags=result.tags;entry.warnings=result.warnings;entry.status='ready'}
          }
        } catch(error) {entry.reason=error instanceof Error?error.message:String(error)}
        const existing=seen.get(entry.path)
        if(existing && entry.status==='ready' && existing.status==='ready') {
          if(JSON.stringify(entry.tags)!==JSON.stringify(existing.tags)) existing.warnings.push('Conflicting duplicate metadata in '+entry.source+'; retained first record.')
          else existing.warnings.push('Duplicate metadata in '+entry.source+'; retained first record.')
          continue
        }
        if(existing && existing.status==='ready') {existing.warnings.push('Additional unusable metadata in '+entry.source+': '+entry.reason);continue}
        if(existing && entry.status==='ready') {
          entry.warnings.push('Usable replacement metadata for earlier record in '+existing.source)
          entries.splice(entries.indexOf(existing),1,entry)
        } else if(existing) {
          existing.warnings.push('Additional unusable metadata in '+entry.source+': '+entry.reason)
          continue
        } else entries.push(entry)
        seen.set(entry.path,entry)
      }
    } catch(error) {
      abort(options.signal)
      diagnostics.push(source.path+': '+(error instanceof Error?error.message:String(error)))
    }
  }
  return {entries, diagnostics, layouts}
}
