import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { formatTimestamp, modifiedTimestamp, planExport, safePath, takenTimestamp, type InputFile } from '../../src/core'
const utc = {timeZone:'UTC', now:new Date('2024-02-01T00:00:00Z')}
const base = '2024:01:01 00:00:00'
const json = (path:string, value:unknown):InputFile=>({path,read:async()=>new TextEncoder().encode(JSON.stringify(value))})
const media = (path:string):InputFile=>({path,read:vi.fn(async()=>new Uint8Array())})
const album=(path:string,uri:string,meta:unknown={taken_timestamp:1704067200})=>json(path,{name:'album',photos:[{uri,media_metadata:{photo_metadata:meta}}]})
describe('legacy PhotoTimestamps parity',()=>{
  it('accepts numbers and strings across metadata keys',()=>{
    for (const key of ['taken_timestamp','modified_timestamp','creation_timestamp']) for (const raw of [1704067200,'1704067200'])
      expect(takenTimestamp({[key]:raw},{},'UTC')).toBe(base)
  })
  it('accepts numbers and strings in upload timestamps',()=>{
    for(const raw of [1704067200,'1704067200']) expect(takenTimestamp({},{creation_timestamp:raw},'UTC')).toBe(base)
  })
  it('orders capture, modified, creation, upload fallback',()=>{
    const metadata={taken_timestamp:1704067200,modified_timestamp:1704153600,creation_timestamp:1704240000}
    expect(takenTimestamp(metadata,{creation_timestamp:1704326400},'UTC')).toBe(base)
    expect(takenTimestamp({modified_timestamp:1704153600,creation_timestamp:1704240000},{creation_timestamp:1704326400},'UTC')).toBe('2024:01:02 00:00:00')
    expect(takenTimestamp({creation_timestamp:1704240000},{creation_timestamp:1704326400},'UTC')).toBe('2024:01:03 00:00:00')
    expect(takenTimestamp({},{creation_timestamp:1704326400},'UTC')).toBe('2024:01:04 00:00:00')
  })
  it('accepts both modified timestamp representations',()=>{
    for(const raw of [1704067200,'1704067200']) expect(modifiedTimestamp({modified_timestamp:raw},utc)).toBe(base)
  })
  it('matches all four fixture timestamps',async()=>{
    const files=['posts/album/0.json','posts/album/1.json','posts/myalbum_1234/11113237987292.jpg','posts/myalbum_1234/88888888888888323.jpg','posts/second_album/a.jpg','posts/second_album/b.jpg'].map(path=>({path,read:async()=>readFileSync('facebook-example/'+path)}))
    const plan=await planExport(files,utc)
    expect(plan.entries.map(e=>e.tags.DateTimeOriginal)).toEqual(['2017:11:11 19:49:19','2015:07:17 15:49:18','2017:11:11 19:49:19','2015:07:21 04:57:27'])
    expect(plan.entries[0].tags).toMatchObject({DateTimeOriginal:'2017:11:11 19:49:19',ModifyDate:'2017:11:11 19:49:19',Make:'Huawei',Model:'Nexus 6P',ExposureTime:'166/10000',FocalLength:'4670/1000',FNumber:2,ISO:138,GPSLatitudeRef:'N',GPSLongitudeRef:'W'})
  })
  it('supports timestamps beyond 2038',()=>expect(formatTimestamp(2147483648,'taken_timestamp','UTC')).toBe('2038:01:19 03:14:08'))
  it('retains missing taken date as unknown',()=>expect(takenTimestamp({},{})).toBeUndefined())
  it('retains today fallback for modified timestamp',()=>expect(modifiedTimestamp({},utc)).toBe('2024:02:01 00:00:00'))
  it('rejects invalid timestamps',()=>{
    for(const value of [null,true,1.25,'not a date','9223372036854775807']) {
      expect(()=>takenTimestamp({taken_timestamp:value},{},'UTC')).toThrow('Invalid Unix timestamp')
      expect(()=>modifiedTimestamp({modified_timestamp:value},utc)).toThrow('Invalid Unix timestamp')
    }
  })
  it('uses explicit time zone including DST',()=>expect(formatTimestamp(1719835200,'taken_timestamp','Europe/London')).toBe('2024:07:01 13:00:00'))
})
describe('legacy ExportPaths parity',()=>{
  for(const prefix of ['','your_activity_across_facebook/','your_facebook_activity/']) {
    it('supports root layout '+(prefix||'legacy'),async()=>{
      const img=media(prefix+'posts/media/photo.jpg')
      for(const uri of ['posts/media/photo.jpg',prefix+'posts/media/photo.jpg',(prefix+'posts/media/photo.jpg').replaceAll('/','\\')]) {
        const plan=await planExport([album(prefix+'posts/album/0.json',uri),img],utc)
        expect(plan.entries[0]).toMatchObject({path:img.path,status:'ready'})
        expect(img.read).not.toHaveBeenCalled()
      }
    })
  }
  it('supports selected activity and posts folders',async()=>{
    for(const [albumPath,photoPath] of [['posts/album/0.json','posts/media/photo.jpg'],['album/0.json','media/photo.jpg']]) {
      expect((await planExport([album(albumPath,'posts/media/photo.jpg'),media(photoPath)],utc)).entries[0].status).toBe('ready')
    }
    expect((await planExport([album('album/0.json','your_facebook_activity/posts/media/photo.jpg'),media('media/photo.jpg')],utc)).entries[0].status).toBe('ready')
  })
  it('recognizes selected activity folder names and rejects wrong explicit prefixes',async()=>{
    const img=media('posts/media/photo.jpg')
    const modern=album('posts/album/0.json','your_facebook_activity/posts/media/photo.jpg')
    expect((await planExport([modern,img],{...utc,rootName:'your_facebook_activity'})).entries[0].status).toBe('ready')
    expect((await planExport([modern,img],{...utc,rootName:'your_activity_across_facebook'})).entries[0].status).toBe('error')
    expect((await planExport([modern,img],{...utc,rootName:'facebook-export'})).entries[0].status).toBe('error')
  })
  it('rejects two root layouts',async()=>{
    const plan=await planExport([album('posts/album/0.json','posts/media/photo.jpg'),album('your_facebook_activity/posts/album/0.json','posts/media/photo.jpg'),media('posts/media/photo.jpg')],utc)
    expect(plan.entries).toEqual([])
    expect(plan.diagnostics.join()).toContain('Multiple posts directories')
  })
  it('reports missing album and post metadata',async()=>expect((await planExport([media('posts/media/photo.jpg')],utc)).diagnostics.join()).toContain('Cannot find supported'))
  it('rejects wrong activity prefix in root exports',async()=>expect((await planExport([album('your_facebook_activity/posts/album/0.json','your_activity_across_facebook/posts/media/photo.jpg'),media('your_facebook_activity/posts/media/photo.jpg')],utc)).entries[0].reason).toContain('does not match'))
  it('rejects missing media',async()=>expect((await planExport([album('posts/album/0.json','posts/media/missing.jpg')],utc)).entries[0].reason).toContain('does not exist'))
  it('rejects absolute and traversal paths',async()=>{
    for (const uri of ['/posts/media/photo.jpg','C:/posts/media/photo.jpg','//host/share/photo.jpg','posts/../photo.jpg','posts/media/../photo.jpg','posts/media/photo.jpg:stream','posts//media/photo.jpg','media/photo.jpg','posts/media/\x00.jpg']) {
      expect((await planExport([album('posts/album/0.json',uri),media('posts/media/photo.jpg')],utc)).entries[0].status).toBe('error')
    }
  })
  it('rejects directory targets and never attempts missing/symlink targets',async()=>{
    const plan=await planExport([album('posts/album/0.json','posts/album')],utc)
    expect(plan.entries[0].status).toBe('error')
    // The adapter excludes symlinks before exposing its file catalog. No arbitrary path reads in the planner.
    expect((await planExport([album('posts/album/0.json','posts/escape.jpg')],utc)).entries[0].status).toBe('error')
  })
  it('rejects ambiguous duplicate file names',async()=>expect((await planExport([album('posts/album/0.json','posts/media/photo.jpg'),media('posts/media/photo.jpg'),media('posts\\media\\photo.jpg')],utc)).entries[0].reason).toContain('Ambiguous'))
})
describe('additional source layouts and robust planning',()=>{
  it('handles your_posts attachments and contextual dates',async()=>{
    const record=[{timestamp:1704067200,attachments:[{data:[{media:{uri:'posts/media/a.jpg'}}]}]}]
    const plan=await planExport([json('posts/your_posts_1.json',record),media('posts/media/a.jpg')],utc)
    expect(plan.entries[0]).toMatchObject({status:'ready',tags:{DateTimeOriginal:base}})
    expect(plan.entries[0].warnings.join()).toContain('inferred from post timestamp')
  })
  it('handles Messenger photos, timestamp_ms, and skips video',async()=>{
    const records={messages:[{timestamp_ms:1704067200000,photos:[{uri:'messages/inbox/chat/photos/a.jpg'}],videos:[{uri:'messages/inbox/chat/videos/b.mp4'}]}]}
    const plan=await planExport([json('messages/inbox/chat/message_1.json',records),media('messages/inbox/chat/photos/a.jpg'),media('messages/inbox/chat/videos/b.mp4')],utc)
    expect(plan.entries.map(e=>e.status)).toEqual(['ready','skipped'])
    expect(plan.entries[0].tags.DateTimeOriginal).toBe(base)
    expect(plan.entries[0].warnings.join()).toContain('Messenger')
  })
  it('warns about HTML and malformed metadata and continues',async()=>{
    const plan=await planExport([media('posts/album/a.html'),{path:'posts/album/b.json',read:async()=>new TextEncoder().encode('{')},album('posts/album/c.json','posts/media/photo.jpg'),media('posts/media/photo.jpg')],utc)
    expect(plan.entries[0].status).toBe('ready')
    expect(plan.diagnostics.join()).toContain('HTML export')
    expect(plan.diagnostics.join()).toContain('posts/album/b.json')
  })
  it('reports missing metadata and partial GPS',async()=>{
    const plan=await planExport([json('posts/album/0.json',{photos:[{uri:'posts/a.jpg'},{uri:'posts/b.jpg',media_metadata:{photo_metadata:{latitude:20}}}]}),media('posts/a.jpg'),media('posts/b.jpg')],utc)
    expect(plan.entries[0].status).toBe('skipped')
    expect(plan.entries[1].warnings.join()).toContain('Incomplete GPS')
  })
  it('deduplicates ready metadata and warns on conflicting records',async()=>{
    const plan=await planExport([album('posts/album/0.json','posts/a.jpg'),album('posts/album/1.json','posts/a.jpg',{taken_timestamp:1704153600}),media('posts/a.jpg')],utc)
    expect(plan.entries).toHaveLength(1);expect(plan.entries[0].tags.DateTimeOriginal).toBe(base)
    expect(plan.entries[0].warnings.join()).toContain('Conflicting duplicate')
  })
  it('checks cancellation while awaiting metadata read',async()=>{
    const controller=new AbortController()
    await expect(planExport([{path:'posts/album/0.json',read:async()=>{controller.abort();return new Uint8Array()}}],{...utc,signal:controller.signal})).rejects.toMatchObject({name:'AbortError'})
  })
  it('normalizes backslashes without ever decoding encoded traversal',()=>{
    expect(safePath('posts\\media\\a.jpg')).toBe('posts/media/a.jpg')
    expect(safePath('posts/%2e%2e/a.jpg')).toBe('posts/%2e%2e/a.jpg')
  })
})
describe('planner-to-writer integration',()=>{
  it('applies generated plans to all existing fixture JPEGs',async()=>{
    const {restoreMetadata,readMetadata} = await import('../../src/metadata')
    const paths=['posts/album/0.json','posts/album/1.json','posts/myalbum_1234/11113237987292.jpg','posts/myalbum_1234/88888888888888323.jpg','posts/second_album/a.jpg','posts/second_album/b.jpg']
    const plan=await planExport(paths.map(path=>({path,read:async()=>readFileSync('facebook-example/'+path)})),utc)
    expect(plan.entries).toHaveLength(4)
    for(const entry of plan.entries) {
      expect(entry.status).toBe('ready')
      const original=readFileSync('facebook-example/'+entry.path)
      const output=await restoreMetadata(original,entry.tags,entry.path)
      expect(output.length).toBeGreaterThan(0)
      expect(new TextDecoder().decode(output)).toContain(String(entry.tags.DateTimeOriginal))
      const actual=await readMetadata(output,entry.path)
      expect(actual.OffsetTimeOriginal).toBe(entry.tags.OffsetTimeOriginal)
      expect(actual.OffsetTime).toBe(entry.tags.OffsetTime)
    }
  })
})

describe('EXIF timezone offset parity with restored dates',()=>{
  const input=media('posts/a.jpg')
  it('writes GMT and BST offsets for the actual taken and modified instants',async()=>{
    const plan=await planExport([album('posts/album/0.json','posts/a.jpg',{
      taken_timestamp:1704067200,modified_timestamp:1719835200,
    }),input],{timeZone:'Europe/London'})
    expect(plan.entries[0].tags).toMatchObject({
      DateTimeOriginal:'2024:01:01 00:00:00',OffsetTimeOriginal:'+00:00',
      ModifyDate:'2024:07:01 13:00:00',OffsetTime:'+01:00',
    })
    expect(plan.entries[0].tags).not.toHaveProperty('OffsetTimeDigitized')
  })
  it('uses the actual fallback now offset, distinct from the capture instant',async()=>{
    const plan=await planExport([album('posts/album/0.json','posts/a.jpg',{
      taken_timestamp:'1719835200',
    }),input],{timeZone:'Europe/London',now:new Date('2024-01-01T00:00:00Z')})
    expect(plan.entries[0].tags).toMatchObject({
      DateTimeOriginal:'2024:07:01 13:00:00',OffsetTimeOriginal:'+01:00',
      ModifyDate:'2024:01:01 00:00:00',OffsetTime:'+00:00',
    })
  })
  it('handles non-whole-hour and negative offsets; UTC explicitly overrides old offsets',async()=>{
    for(const [timeZone,date,offset] of [
      ['Asia/Kathmandu','2024:01:01 05:45:00','+05:45'],
      ['America/New_York','2023:12:31 19:00:00','-05:00'],
      ['UTC','2024:01:01 00:00:00','+00:00'],
    ]) {
      const plan=await planExport([album('posts/album/0.json','posts/a.jpg',{
        taken_timestamp:1704067200,modified_timestamp:1704067200,
      }),input],{timeZone})
      expect(plan.entries[0].tags).toMatchObject({
        DateTimeOriginal:date,OffsetTimeOriginal:offset,ModifyDate:date,OffsetTime:offset,
      })
    }
  })
  it('omits original offset when capture/creation time is absent',async()=>{
    const plan=await planExport([album('posts/album/0.json','posts/a.jpg',{camera_make:'Canon'}),input],utc)
    expect(plan.entries[0].tags).not.toHaveProperty('OffsetTimeOriginal')
    expect(plan.entries[0].tags.OffsetTime).toBe('+00:00')
  })
})
