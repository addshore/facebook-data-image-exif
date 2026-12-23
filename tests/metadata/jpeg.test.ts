import { describe, expect, it } from 'vitest'
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { readMetadata, restoreMetadata, supportsMetadata } from '../../src/metadata/index'

const fixture = (name = 'a.jpg') => new Uint8Array(readFileSync(new URL('../../facebook-example/posts/second_album/'+name, import.meta.url)))
const tags = {
  DateTimeOriginal:'2015:07:21 10:17:37', ModifyDate:'2017:11:11 19:49:19',
  Make:'Huawei', Model:'Nexus 6P',
  GPSLatitude:29.925027777778, GPSLatitudeRef:'N', GPSLongitude:-90.088072222222, GPSLongitudeRef:'W',
  ExposureTime:'166/10000', FocalLength:'4670/1000', ISO:138, FNumber:2,
}
function segments(bytes:Uint8Array) {
  const result: {marker:number;payload:Uint8Array;start:number;end:number}[]=[]
  let p=2
  while(p<bytes.length) {
    const start=p
    if(bytes[p++]!==255) throw new Error('Invalid marker')
    while(bytes[p]===255) p++
    const marker=bytes[p++]
    if(marker===0xda) { result.push({marker,payload:bytes.slice(start),start,end:bytes.length}); break }
    const end=p+bytes[p]*256+bytes[p+1]
    result.push({marker,payload:bytes.slice(p+2,end),start,end})
    p=end
  }
  return result
}
const isExif = (s: ReturnType<typeof segments>[number]) => s.marker===0xe1 && String.fromCharCode(...s.payload.slice(0,6))==='Exif\0\0'
function otherBytes(bytes:Uint8Array) {
  return Buffer.concat(segments(bytes).filter(s=>!isExif(s)).map(s=>Buffer.from(bytes.subarray(s.start,s.end))))
}
const rawExif = (bytes:Uint8Array) => segments(bytes).find(isExif)!.payload.slice(6)
const addAt = (bytes:Uint8Array,at:number,extra:Uint8Array) => Uint8Array.from(Buffer.concat([bytes.subarray(0,at),extra,bytes.subarray(at)]))
const appSegment=(marker:number, payload:Uint8Array)=>Uint8Array.from(Buffer.concat([Uint8Array.of(255,marker,(payload.length+2)>>>8,(payload.length+2)&255),payload]))
const tiffEntry=(tag:number,type:number,count:number,value:number) => {
  const bytes=new Uint8Array(12), d=new DataView(bytes.buffer)
  d.setUint16(0,tag,true);d.setUint16(2,type,true);d.setUint32(4,count,true);d.setUint32(8,value,true)
  return bytes
}
function withCustomExif() {
  // Unknown maker-specific IFD0 tag and orientation, with an out-of-line value
  // whose offset must survive an edit. It also includes an unrelated ICC APP2.
  const source=fixture()
  const noExif=Uint8Array.from(Buffer.concat([source.slice(0,2),otherBytes(source)]))
  const tiff=Uint8Array.from(Buffer.concat([
    Uint8Array.of(73,73,42,0,8,0,0,0,2,0), tiffEntry(0x112,3,1,6),
    tiffEntry(0xcfff,7,6,38), Uint8Array.of(0,0,0,0),
    Uint8Array.of(183,182,181,180,179,178),
  ]))
  const exif=appSegment(0xe1,Uint8Array.from(Buffer.concat([Buffer.from('Exif\0\0'),tiff])))
  const icc=appSegment(0xe2,Uint8Array.from(Buffer.concat([Buffer.from('ICC_PROFILE\0'),Uint8Array.of(1,1,7,8,9)])))
  return addAt(noExif,2,Uint8Array.from(Buffer.concat([icc,exif])))
}
function rootEntry(bytes:Uint8Array,want:number) {
  const tiff=rawExif(bytes), v=new DataView(tiff.buffer,tiff.byteOffset,tiff.byteLength)
  const little=tiff[0]===73, offset=v.getUint32(4,little), count=v.getUint16(offset,little)
  for(let i=0;i<count;i++) {
    const pos=offset+2+12*i
    if(v.getUint16(pos,little)===want) return tiff.slice(pos,pos+12)
  }
  return undefined
}
describe('lossless JPEG EXIF metadata',()=>{
  it('recognizes only supported image file extensions',()=>{
    expect(supportsMetadata('photos/ABC.JPEG')).toBe(true)
    expect(supportsMetadata('photos/ABC.jpg')).toBe(true)
    expect(supportsMetadata('photos/ABC.png')).toBe(true)
    expect(supportsMetadata('photos/ABC.WebP')).toBe(true)
    expect(supportsMetadata('photos/ABC.gif')).toBe(false)
    expect(supportsMetadata('photos/ABC.jpg.exe')).toBe(false)
  })
  for(const name of ['a.jpg','b.jpg']) {
    it('preserves every non-EXIF byte and old TIFF offsets for '+name,async()=>{
      const image=fixture(name), original=image.slice(), output=await restoreMetadata(image,tags,name)
      expect(image).toEqual(original)
      expect(otherBytes(output)).toEqual(otherBytes(image))
      const oldTiff=rawExif(image), newTiff=rawExif(output)
      expect(newTiff.slice(0,4)).toEqual(oldTiff.slice(0,4))
      expect(newTiff.slice(8,oldTiff.length)).toEqual(oldTiff.slice(8))
      expect(rootEntry(output,0x112)).toEqual(rootEntry(image,0x112))
      expect(rootEntry(output,0x131)).toEqual(rootEntry(image,0x131))
      expect(await restoreMetadata(output,tags,name)).toEqual(output)
      const read=await readMetadata(output,name)
      expect(read.Make).toBe(tags.Make)
      expect(read.DateTimeOriginal).toBe(tags.DateTimeOriginal)
      expect(read.GPSLatitude).toBeCloseTo(tags.GPSLatitude,8)
      expect(read.GPSLongitude).toBeCloseTo(tags.GPSLongitude,8)
      expect(read.GPSAltitude).toBeUndefined()
    })
  }
  it('preserves orientation, unknown tag offset/value and ICC',async()=>{
    const image=withCustomExif(), output=await restoreMetadata(image,tags,'sample.jpg')
    expect(otherBytes(output)).toEqual(otherBytes(image))
    expect(rootEntry(output,0x112)).toEqual(rootEntry(image,0x112))
    expect(rootEntry(output,0xcfff)).toEqual(rootEntry(image,0xcfff))
    expect(rawExif(output).slice(38,44)).toEqual(rawExif(image).slice(38,44))
  })
  it('creates EXIF where previously absent, without changing other bytes',async()=>{
    const source=fixture(), image=Uint8Array.from(Buffer.concat([source.slice(0,2),otherBytes(source)]))
    const output=await restoreMetadata(image,tags,'test.jpg')
    expect(segments(output).filter(isExif)).toHaveLength(1)
    expect(otherBytes(output)).toEqual(otherBytes(image))
    expect(await restoreMetadata(image,{},'test.jpg')).toEqual(image)
  })
  it('rejects malformed or unsupported inputs without mutating them',async()=>{
    const input=fixture(), truncated=input.slice(0,-20), saved=truncated.slice()
    await expect(restoreMetadata(truncated,tags,'broken.jpg')).rejects.toThrow()
    expect(truncated).toEqual(saved)
    await expect(restoreMetadata(input,tags,'broken.png')).rejects.toThrow()
    await expect(restoreMetadata(Uint8Array.of(1,2,3),tags,'broken.jpg')).rejects.toThrow()
    await expect(restoreMetadata(input,{DateTimeOriginal:'2023:02:29 00:00:00'},'broken.jpg')).rejects.toThrow()
    await expect(restoreMetadata(input,{GPSLongitude:180.5},'broken.jpg')).rejects.toThrow()
    await expect(restoreMetadata(input,{GPSLatitude:-20,GPSLatitudeRef:'N'},'broken.jpg')).rejects.toThrow()
    await expect(restoreMetadata(input,{Make:'x'.repeat(65533)},'broken.jpg')).rejects.toThrow()
    // Corrupt root directory pointer.
    const corrupted=input.slice(), exif=segments(corrupted).find(isExif)!
    corrupted.fill(255,exif.start+4+6+4,exif.start+4+6+8)
    await expect(restoreMetadata(corrupted,tags,'broken.jpg')).rejects.toThrow()
  })
})
const tool=process.env.EXIFTOOL_PATH || 'exiftool'
const available=spawnSync(tool,['-ver']).status===0
describe.skipIf(!available)('independent ExifTool readback',()=>{
  for(const name of ['a.jpg','b.jpg']) it('restores real original fixture '+name,async()=>{
    const dir=mkdtempSync(join(tmpdir(),'exif-rewrite-'))
    try {
      const output=join(dir,'out.jpg')
      writeFileSync(output,await restoreMetadata(fixture(name),tags,name))
      const result=spawnSync(tool,['-j','-n',output],{encoding:'utf8'})
      expect(result.status).toBe(0)
      const [actual]=JSON.parse(result.stdout)
      for(const key of ['DateTimeOriginal','ModifyDate','Make','Model','ISO','FNumber'] as const) expect(actual[key]).toBe(tags[key])
      expect(actual.GPSLatitude).toBeCloseTo(tags.GPSLatitude,8)
      expect(actual.GPSLongitude).toBeCloseTo(tags.GPSLongitude,8)
      expect(actual.GPSAltitude).toBeUndefined()
      expect(actual.GPSLatitudeRef).toBe('N')
      expect(actual.GPSLongitudeRef).toBe('W')
      expect(actual.ExposureTime).toBeCloseTo(166/10000,8)
      expect(actual.FocalLength).toBeCloseTo(4.67,8)
      expect(actual.ImageWidth).toBe(name==='a.jpg'?600:400)
      if(name==='b.jpg') expect(actual.Software).toBe('Google')
      const second=join(dir,'altitude.jpg')
      writeFileSync(second,await restoreMetadata(fixture(name),{...tags,GPSAltitude:-12.3,GPSAltitudeRef:1},name))
      const [alt]=JSON.parse(spawnSync(tool,['-j','-n',second],{encoding:'utf8'}).stdout)
      expect(alt.GPSAltitude).toBeCloseTo(-12.3,8)
    } finally { rmSync(dir,{recursive:true,force:true}) }
  })
})

describe('EXIF time zone offsets',()=>{
  it('writes and reads explicit offsets, including UTC, and clears just the matching stale offset',async()=>{
    const dates={ModifyDate:'2020:04:01 03:04:05',DateTimeOriginal:'2020:03:01 03:04:05'}
    const first=await restoreMetadata(fixture(),{...dates,OffsetTime:'+05:30',OffsetTimeOriginal:'-03:30'},'a.jpg')
    expect(await readMetadata(first,'a.jpg')).toMatchObject({...dates,OffsetTime:'+05:30',OffsetTimeOriginal:'-03:30'})
    const second=await restoreMetadata(first,{DateTimeOriginal:'2020:03:01 04:04:05'},'a.jpg')
    expect(await readMetadata(second,'a.jpg')).toMatchObject({OffsetTime:'+05:30',DateTimeOriginal:'2020:03:01 04:04:05'})
    expect((await readMetadata(second,'a.jpg')).OffsetTimeOriginal).toBeUndefined()
    expect(await restoreMetadata(second,{DateTimeOriginal:'2020:03:01 04:04:05'},'a.jpg')).toEqual(second)
    const third=await restoreMetadata(second,{ModifyDate:'2020:04:01 04:04:05',OffsetTime:'+00:00'},'a.jpg')
    expect((await readMetadata(third,'a.jpg')).OffsetTime).toBe('+00:00')
    const fourth=await restoreMetadata(third,{ModifyDate:'2020:04:01 05:04:05'},'a.jpg')
    expect((await readMetadata(fourth,'a.jpg')).OffsetTime).toBeUndefined()
    expect(otherBytes(fourth)).toEqual(otherBytes(first))
  })
  it('validates explicit offsets',async()=>{
    for(const value of ['Z','1:00','+1:00','+24:00','+00:60','-14:01','+12:00x','00:00']) {
      await expect(restoreMetadata(fixture(),{OffsetTimeOriginal:value},'a.jpg')).rejects.toThrow(/time zone offset/)
    }
    for(const value of ['-14:00','+14:00','+00:00','+05:45']) {
      const result=await restoreMetadata(fixture(),{OffsetTimeOriginal:value},'a.jpg')
      expect((await readMetadata(result,'a.jpg')).OffsetTimeOriginal).toBe(value)
    }
  })
})
describe.skipIf(!available)('independent ExifTool time zone readback',()=>{
  it('preserves OffsetTimeDigitized when clearing stale original and modified offsets',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'exif-offset-'))
    try {
      const source=join(dir,'source.jpg'), replaced=join(dir,'replaced.jpg'), cleared=join(dir,'cleared.jpg')
      writeFileSync(source,fixture())
      const init=spawnSync(tool,['-overwrite_original','-DateTimeOriginal=2018:01:01 00:00:00','-ModifyDate=2018:01:01 00:00:00','-CreateDate=2018:01:01 00:00:00','-OffsetTime=+01:00','-OffsetTimeOriginal=+02:00','-OffsetTimeDigitized=+03:00',source],{encoding:'utf8'})
      expect(init.status).toBe(0)
      const before=new Uint8Array(readFileSync(source))
      expect(await readMetadata(before,'source.jpg')).toMatchObject({OffsetTime:'+01:00',OffsetTimeOriginal:'+02:00',OffsetTimeDigitized:'+03:00'})
      const changed=await restoreMetadata(before,{DateTimeOriginal:'2021:01:01 00:00:00',ModifyDate:'2021:01:02 00:00:00',OffsetTimeOriginal:'-03:30',OffsetTime:'+05:45'},'source.jpg')
      writeFileSync(replaced,changed)
      const [actual]=JSON.parse(spawnSync(tool,['-j','-n',replaced],{encoding:'utf8'}).stdout)
      expect(actual).toMatchObject({DateTimeOriginal:'2021:01:01 00:00:00',ModifyDate:'2021:01:02 00:00:00',OffsetTimeOriginal:'-03:30',OffsetTime:'+05:45',OffsetTimeDigitized:'+03:00'})
      writeFileSync(cleared,await restoreMetadata(changed,{DateTimeOriginal:'2021:02:01 00:00:00',ModifyDate:'2021:02:02 00:00:00'},'source.jpg'))
      const [after]=JSON.parse(spawnSync(tool,['-j','-n',cleared],{encoding:'utf8'}).stdout)
      expect(after.OffsetTimeOriginal).toBeUndefined()
      expect(after.OffsetTime).toBeUndefined()
      expect(after.OffsetTimeDigitized).toBe('+03:00')
      expect(after.CreateDate).toBe('2018:01:01 00:00:00')
      expect(otherBytes(new Uint8Array(readFileSync(cleared)))).toEqual(otherBytes(before))
    } finally { rmSync(dir,{recursive:true,force:true}) }
  })
})
