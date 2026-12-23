/**
 * Lossless JPEG, PNG and WebP EXIF editor. The old TIFF payload remains at its original
 * offsets; only replacement IFDs and values are appended. Unknown entries,
 * MakerNotes, thumbnails, ICC profiles, XMP and compressed image bytes survive.
 */
export type MetadataTags = Record<string, string | number>;
type Entry = { tag: number; bytes: Uint8Array };
type Directory = { entries: Entry[]; next: number };
type Field = { type: number; count: number; bytes: Uint8Array };

const signature = Uint8Array.of(69, 120, 105, 102, 0, 0);
const MAX_TIFF = 65533 - signature.length;
const TIFF_TYPES: Record<number, number> = {1:1,2:1,3:2,4:4,5:8,6:1,7:1,8:2,9:4,10:8,11:4,12:8,13:4};
function fail(message: string): never { throw new Error(message); }
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v,i) => v === b[i]);
const join = (...chunks: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(chunks.reduce((n,c) => n+c.length, 0));
  let offset=0;
  for (const c of chunks) { out.set(c,offset); offset+=c.length; }
  return out;
};
export function supportsMetadata(path: string): boolean {
  return /\.(?:jpg|jpeg|png|webp)$/i.test(path);
}
function jpegLayout(bytes: Uint8Array) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) fail("Not a JPEG image");
  let pos=2, insertion=2;
  let exif: {start:number;end:number;payload:Uint8Array}|undefined;
  let dimensions: {width:number;height:number;components:number}|undefined;
  while(pos < bytes.length) {
    const start=pos;
    if(bytes[pos++] !== 0xff) fail("Invalid JPEG marker");
    while(bytes[pos] === 0xff) pos++;
    const marker=bytes[pos++];
    if(marker===0xda) {
      if(!dimensions || pos+2 > bytes.length) fail("Invalid JPEG scan");
      const scanLength = bytes[pos]*256+bytes[pos+1];
      if(scanLength < 6 || pos+scanLength > bytes.length) fail("Truncated JPEG scan");
      // The actual entropy stream is intentionally never rewritten. Require an
      // EOI marker, but retain any existing trailing bytes after it.
      let eoi=false;
      for(let i=pos+scanLength;i+1<bytes.length;i++) if(bytes[i]===255 && bytes[i+1]===217) { eoi=true; break; }
      if(!eoi) fail("Truncated JPEG image");
      return {exif, insertion, scan:start, dimensions};
    }
    if(marker===0xd9 || marker===0xd8 || marker===0 || marker===undefined) fail("JPEG has no image scan");
    if(marker===0x01 || (marker>=0xd0 && marker<=0xd7)) fail("Unexpected JPEG standalone marker");
    if(pos+2>bytes.length) fail("Truncated JPEG marker");
    const length=bytes[pos]*256+bytes[pos+1], end=pos+length;
    if(length<2 || end>bytes.length) fail("Invalid JPEG segment size");
    const payload=bytes.subarray(pos+2,end);
    if(marker>=0xc0 && marker<=0xcf && ![0xc4,0xc8,0xcc].includes(marker)) {
      if(payload.length<6) fail("Invalid JPEG frame");
      dimensions={height:payload[1]*256+payload[2],width:payload[3]*256+payload[4],components:payload[5]};
      if(!dimensions.width || !dimensions.height || !dimensions.components) fail("Invalid JPEG dimensions");
    }
    if(marker===0xe0 && start===insertion) insertion=end;
    if(marker===0xe1 && same(payload.subarray(0,6),signature)) {
      if(exif) fail("Multiple EXIF APP1 segments cannot be safely edited");
      exif={start,end,payload:payload.subarray(6)};
    }
    pos=end;
  }
  return fail("JPEG has no image scan");
}

class TiffEditor {
  private buffer = new Uint8Array(MAX_TIFF);
  private view = new DataView(this.buffer.buffer);
  private size: number;
  private originalSize: number;
  private little: boolean;
  private first: number;
  constructor(original?:Uint8Array) {
    this.size=this.originalSize=original?.length??8;
    if(this.size<8 || this.size>MAX_TIFF) fail("Invalid EXIF TIFF size");
    if(original) this.buffer.set(original);
    else this.buffer.set([73,73,42,0,0,0,0,0]);
    this.little=this.buffer[0]===73&&this.buffer[1]===73;
    if(!this.little && !(this.buffer[0]===77&&this.buffer[1]===77)) fail("Invalid TIFF byte order");
    if(this.view.getUint16(2,this.little)!==42) fail("Unsupported TIFF format");
    this.first=this.view.getUint32(4,this.little);
    if(original && this.first<8) fail("Invalid TIFF root directory");
  }
  private number(size: 2|4, value:number):Uint8Array {
    const b=new Uint8Array(size), d=new DataView(b.buffer);
    if(size===2) d.setUint16(0,value,this.little); else d.setUint32(0,value,this.little);
    return b;
  }
  private append(bytes:Uint8Array):number {
    const offset=(this.size+1)&~1;
    if(offset+bytes.length>MAX_TIFF) fail("Updated EXIF would exceed JPEG APP1 capacity");
    this.buffer.set(bytes,offset); this.size=offset+bytes.length; return offset;
  }
  private read(offset:number):Directory {
    if(!offset) return {entries:[],next:0};
    if(offset<8 || offset+2>this.originalSize) fail("Invalid TIFF directory offset");
    const count=this.view.getUint16(offset,this.little);
    if(offset+2+count*12+4>this.originalSize) fail("Truncated TIFF directory");
    const entries:Entry[]=[]; const seen=new Set<number>();
    for(let i=0;i<count;i++) {
      const p=offset+2+i*12, tag=this.view.getUint16(p,this.little);
      if(seen.has(tag)) fail("Duplicate TIFF tag");
      seen.add(tag);
      const type=this.view.getUint16(p+2,this.little), num=this.view.getUint32(p+4,this.little);
      const width=TIFF_TYPES[type];
      if(width && num*width>4) {
        const value=this.view.getUint32(p+8,this.little);
        if(value<8 || value+num*width>this.originalSize) fail("Invalid TIFF tag value offset");
      }
      entries.push({tag, bytes:this.buffer.slice(p,p+12)});
    }
    const next=this.view.getUint32(offset+2+count*12,this.little);
    if(next && (next<8 || next+2>this.originalSize || next===offset)) fail("Invalid TIFF next directory");
    return {entries,next};
  }
  private pointer(dir:Directory,tag:number):number {
    const entry=dir.entries.find(e=>e.tag===tag);
    if(!entry) return 0;
    const view=new DataView(entry.bytes.buffer,entry.bytes.byteOffset,12);
    if(![4,13].includes(view.getUint16(2,this.little)) || view.getUint32(4,this.little)!==1) fail("Invalid TIFF directory pointer");
    const value=view.getUint32(8,this.little);
    if(value<8 || value===this.first) fail("Invalid TIFF child directory");
    return value;
  }
  private write(dir:Directory, updates: Map<number,Field>):number {
    const entries=dir.entries.filter(e=>!updates.has(e.tag));
    for(const [tag,field] of updates) {
      const bytes=new Uint8Array(12), view=new DataView(bytes.buffer);
      view.setUint16(0,tag,this.little); view.setUint16(2,field.type,this.little);
      view.setUint32(4,field.count,this.little);
      if(field.bytes.length<=4) bytes.set(field.bytes,8);
      else view.setUint32(8,this.append(field.bytes),this.little);
      entries.push({tag,bytes});
    }
    entries.sort((a,b)=>a.tag-b.tag);
    const result=join(this.number(2,entries.length),...entries.map(e=>e.bytes),this.number(4,dir.next));
    return this.append(result);
  }
  private ascii(value: string):Field {
    if(!value || /[^\x20-\x7e]/.test(value)) fail("EXIF text must contain printable ASCII");
    const bytes=Uint8Array.from([...value].map(c=>c.charCodeAt(0)).concat(0));
    return {type:2,count:bytes.length,bytes};
  }
  private short(value:number):Field {
    if(!Number.isInteger(value) || value<0 || value>65535) fail("Invalid EXIF short value");
    return {type:3,count:1,bytes:this.number(2,value)};
  }
  private long(value:number):Field { return {type:4,count:1,bytes:this.number(4,value)}; }
  private byte(...values:number[]):Field {return {type:1,count:values.length,bytes:Uint8Array.from(values)};}
  private rational(...values:number[]):Field {
    const bytes=join(...values.map(v=>{
      if(!Number.isFinite(v) || v<0 || v>0xffffffff) fail("Invalid unsigned EXIF rational");
      // Continued fractions retain common exposure ratios exactly (1/60,
      // 1/125, etc.) and keep both halves within TIFF unsigned 32-bit limits.
      // Stop once the approximation is at floating-point precision.
      let p0=0,p1=1,q0=1,q1=0,x=v;
      for(let i=0;i<64;i++) {
        const a=Math.floor(x), p=a*p1+p0, q=a*q1+q0;
        if(p>0xffffffff||q>0xffffffff) {
          const k=Math.min(p1?Math.floor((0xffffffff-p0)/p1):Infinity,
            q1?Math.floor((0xffffffff-q0)/q1):Infinity);
          if(k>0&&Number.isFinite(k)) {
            const candidateP=k*p1+p0,candidateQ=k*q1+q0;
            if(candidateQ>0&&Math.abs(candidateP/candidateQ-v)<Math.abs(p1/q1-v)) {
              p1=candidateP;q1=candidateQ;
            }
          }
          break;
        }
        p0=p1;p1=p;q0=q1;q1=q;
        if(Math.abs(p/q-v)<=1e-15*Math.max(1,v)||x===a) break;
        x=1/(x-a);
      }
      return join(this.number(4,p1),this.number(4,q1));
    }));
    return {type:5,count:values.length,bytes};
  }
  private date(value:string|number):Field {
    const s=String(value);
    const m=/^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(s);
    if(!m) return fail("Invalid EXIF date format");
    const [year,month,day,hour,minute,second]=m.slice(1).map(Number);
    const leap=year%4===0&&(year%100!==0||year%400===0);
    if(year<1||month<1||month>12||day<1||day>[31,leap?29:28,31,30,31,30,31,31,30,31,30,31][month-1]||hour>23||minute>59||second>59) fail("Invalid EXIF date");
    return this.ascii(s);
  }
  private offsetTime(value:string|number):Field {
    const s=String(value);
    const m=/^[+-](\d{2}):(\d{2})$/.exec(s);
    if(!m) return fail("Invalid EXIF time zone offset: expected ±HH:MM");
    const hours=Number(m[1]),minutes=Number(m[2]);
    if(hours>14||minutes>59||(hours===14&&minutes!==0)) fail("Invalid EXIF time zone offset");
    return this.ascii(s);
  }
  inspect():MetadataTags {
    const root=this.read(this.first);
    const exif=this.read(this.pointer(root,0x8769)), gps=this.read(this.pointer(root,0x8825));
    const value=(dir:Directory,tag:number):string|number|number[]|undefined => {
      const entry=dir.entries.find(e=>e.tag===tag);
      if(!entry) return undefined;
      const v=new DataView(entry.bytes.buffer,entry.bytes.byteOffset,12);
      const type=v.getUint16(2,this.little), count=v.getUint32(4,this.little);
      if(![1,2,3,4,5].includes(type)||count===0) return undefined;
      const width=TIFF_TYPES[type], size=width*count;
      const bytes=size<=4?entry.bytes.subarray(8,8+size):
        this.buffer.subarray(v.getUint32(8,this.little),v.getUint32(8,this.little)+size);
      const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
      if(type===2) {
        const zero=bytes.indexOf(0);
        return new TextDecoder().decode(bytes.subarray(0,zero===-1?bytes.length:zero));
      }
      // Only read small scalar and coordinate fields (never arbitrary arrays).
      if(count>3) return undefined;
      const values:number[]=[];
      for(let i=0;i<count;i++) {
        const p=i*width;
        const n=type===1?data.getUint8(p):type===3?data.getUint16(p,this.little):
          type===4?data.getUint32(p,this.little):data.getUint32(p,this.little)/data.getUint32(p+4,this.little);
        if(!Number.isFinite(n)) return undefined;
        values.push(n);
      }
      return values.length===1?values[0]:values;
    };
    const result:MetadataTags={};
    const lookup=(dir:Directory,tag:number,name:string)=>{
      const v=value(dir,tag);
      if(typeof v==="string"||typeof v==="number") result[name]=v;
    };
    lookup(root,0x010f,"Make"); lookup(root,0x0110,"Model");
    lookup(root,0x0112,"Orientation"); lookup(root,0x0131,"Software");
    lookup(root,0x0132,"ModifyDate"); lookup(exif,0x9003,"DateTimeOriginal");
    lookup(exif,0x9010,"OffsetTime"); lookup(exif,0x9011,"OffsetTimeOriginal");
    lookup(exif,0x9012,"OffsetTimeDigitized");
    lookup(exif,0x829a,"ExposureTime"); lookup(exif,0x829d,"FNumber");
    lookup(exif,0x8827,"ISO"); lookup(exif,0x920a,"FocalLength");
    const coord=(id:number,refId:number,name:string,negative:string)=>{
      const v=value(gps,id), ref=value(gps,refId);
      if(Array.isArray(v)&&v.length===3&&typeof ref==="string") {
        result[name]=(v[0]+v[1]/60+v[2]/3600)*(ref===negative?-1:1);
        result[name+"Ref"]=ref;
      }
    };
    coord(2,1,"GPSLatitude","S"); coord(4,3,"GPSLongitude","W");
    const altitude=value(gps,6), ref=value(gps,5);
    if(typeof altitude==="number") {
      result.GPSAltitude=altitude*(ref===1?-1:1);
      if(typeof ref==="number") result.GPSAltitudeRef=ref;
    }
    return result;
  }
  private unchanged(dir:Directory,tag:number,f:Field):boolean {
    const old=dir.entries.find(e=>e.tag===tag);
    if(!old) return false;
    const v=new DataView(old.bytes.buffer,old.bytes.byteOffset,12);
    if(v.getUint16(2,this.little)!==f.type || v.getUint32(4,this.little)!==f.count) return false;
    return same(f.bytes,f.bytes.length<=4?old.bytes.subarray(8,8+f.bytes.length):
      this.buffer.subarray(v.getUint32(8,this.little),v.getUint32(8,this.little)+f.bytes.length));
  }
  private removeUnchanged(dir:Directory,fields:Map<number,Field>) {
    for(const [tag,f] of fields) if(this.unchanged(dir,tag,f)) fields.delete(tag);
  }
  update(tags:MetadataTags, dimensions:{width:number;height:number;components:number}):Uint8Array {
    const root=this.read(this.first), rootFields=new Map<number,Field>(), exifFields=new Map<number,Field>(), gpsFields=new Map<number,Field>();
    const numeric=(value:string|number):number => {
      if(typeof value==="number") return value;
      const fraction=/^([+-]?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(value.trim());
      if(fraction) return Number(fraction[1])/Number(fraction[2]);
      if(!value.trim()) return fail("Empty numeric EXIF value");
      return Number(value);
    };
    const set=(name:string,fields:Map<number,Field>,tag:number,convert:(v:string|number)=>Field)=>{
      if(tags[name]!==undefined) fields.set(tag,convert(tags[name]));
    };
    set("Make",rootFields,0x010f,v=>this.ascii(String(v)));
    set("Model",rootFields,0x0110,v=>this.ascii(String(v)));
    set("ModifyDate",rootFields,0x0132,v=>this.date(v));
    set("DateTimeOriginal",exifFields,0x9003,v=>this.date(v));
    set("OffsetTime",exifFields,0x9010,v=>this.offsetTime(v));
    set("OffsetTimeOriginal",exifFields,0x9011,v=>this.offsetTime(v));
    // Replacing a date without a matching time zone means the new offset is
    // unknown. Never retain an unrelated old offset or change Digitized.
    const clearOffsets=new Set<number>();
    if(tags.ModifyDate!==undefined&&tags.OffsetTime===undefined) clearOffsets.add(0x9010);
    if(tags.DateTimeOriginal!==undefined&&tags.OffsetTimeOriginal===undefined) clearOffsets.add(0x9011);
    set("ExposureTime",exifFields,0x829a,v=>this.rational(numeric(v)));
    set("FNumber",exifFields,0x829d,v=>this.rational(numeric(v)));
    set("FocalLength",exifFields,0x920a,v=>this.rational(numeric(v)));
    set("ISO",exifFields,0x8827,v=>this.short(numeric(v)));
    const coordinate=(name:string,ref:string,id:number,refId:number,max:number,positive:string,negative:string)=>{
      if(tags[name]===undefined) {
        if(tags[ref]!==undefined) fail("GPS reference without coordinate");
        return;
      }
      const n=numeric(tags[name]); if(!Number.isFinite(n)||Math.abs(n)>max) fail("Invalid GPS coordinate");
      // The signed coordinates are authoritative, except for zero, whose
      // direction is immaterial but can legitimately be either reference.
      const expected=n<0?negative:positive, supplied=tags[ref]===undefined?expected:String(tags[ref]).toUpperCase();
      if((supplied!==positive&&supplied!==negative)||(n!==0&&supplied!==expected)) fail("GPS coordinate and reference conflict");
      const a=Math.abs(n), deg=Math.floor(a), minute=Math.floor((a-deg)*60), seconds=((a-deg)*60-minute)*60;
      gpsFields.set(refId,this.ascii(supplied)); gpsFields.set(id,this.rational(deg,minute,seconds));
    };
    coordinate("GPSLatitude","GPSLatitudeRef",2,1,90,"N","S");
    coordinate("GPSLongitude","GPSLongitudeRef",4,3,180,"E","W");
    if(tags.GPSAltitude!==undefined) {
      const n=numeric(tags.GPSAltitude);
      if(!Number.isFinite(n)) fail("Invalid GPS altitude");
      const expected=n<0?1:0, supplied=tags.GPSAltitudeRef===undefined?expected:numeric(tags.GPSAltitudeRef);
      if((supplied!==0&&supplied!==1)||(n!==0&&supplied!==expected)) fail("GPS altitude and reference conflict");
      gpsFields.set(5,this.byte(supplied)); gpsFields.set(6,this.rational(Math.abs(n)));
    } else if(tags.GPSAltitudeRef!==undefined) fail("GPS altitude reference without altitude");
    if(!rootFields.size&&!exifFields.size&&!gpsFields.size) return this.buffer.slice(0,this.originalSize);
    if(exifFields.size||clearOffsets.size) {
      const pointer=this.pointer(root,0x8769), child=this.read(pointer);
      const filtered=child.entries.filter(e=>!clearOffsets.has(e.tag));
      const removed=filtered.length!==child.entries.length;
      child.entries=filtered;
      if(!pointer&&exifFields.size) {
        // Required fields for a new ExifIFD; do not overwrite any existing
        // color-space information. Uncalibrated means no color space known.
        exifFields.set(0x9000,{type:7,count:4,bytes:Uint8Array.of(48,50,51,50)});
        exifFields.set(0x9101,{type:7,count:4,bytes:Uint8Array.of(0,0,0,0)});
        exifFields.set(0xa001,this.short(65535));
        exifFields.set(0xa002,this.long(dimensions.width));
        exifFields.set(0xa003,this.long(dimensions.height));
      }
      this.removeUnchanged(child,exifFields);
      if(exifFields.size||removed) rootFields.set(0x8769,this.long(this.write(child,exifFields)));
    }
    if(gpsFields.size) {
      const child=this.read(this.pointer(root,0x8825));
      if(!child.entries.some(e=>e.tag===0)) gpsFields.set(0,this.byte(2,3,0,0));
      this.removeUnchanged(child,gpsFields);
      if(gpsFields.size) rootFields.set(0x8825,this.long(this.write(child,gpsFields)));
    }
    this.removeUnchanged(root,rootFields);
    if(rootFields.size) this.view.setUint32(4,this.write(root,rootFields),this.little);
    return this.buffer.slice(0,this.size);
  }
}
const asciiBytes=(s:string)=>Uint8Array.from([...s].map(c=>c.charCodeAt(0)));
const be32=(n:number)=>Uint8Array.of(n>>>24,n>>>16,n>>>8,n);
const le32=(n:number)=>Uint8Array.of(n,n>>>8,n>>>16,n>>>24);
const text=(bytes:Uint8Array)=>String.fromCharCode(...bytes);
const CRC_TABLE=Uint32Array.from({length:256},(_,i)=>{
  let crc=i;
  for(let j=0;j<8;j++) crc=(crc>>>1)^((crc&1)?0xedb88320:0);
  return crc;
});
const crc32=(bytes:Uint8Array):number=>{
  let crc=0xffffffff;
  for(const b of bytes) crc=(crc>>>8)^CRC_TABLE[(crc^b)&255];
  return (crc^0xffffffff)>>>0;
};
type Layout={exif?:{start:number;end:number;payload:Uint8Array}; insertion:number;
  dimensions:{width:number;height:number;components:number}};
const pngSignature=Uint8Array.of(137,80,78,71,13,10,26,10);
function pngLayout(bytes:Uint8Array):Layout {
  if(!same(bytes.subarray(0,8),pngSignature)) fail("Not a PNG image");
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  let dimensions:Layout["dimensions"]|undefined, exif:Layout["exif"], insertion=-1, endSeen=false;
  for(let start=8;start<bytes.length;) {
    if(start+12>bytes.length) fail("Truncated PNG chunk");
    const length=view.getUint32(start), end=start+12+length;
    if(end>bytes.length) fail("Truncated PNG chunk");
    const type=text(bytes.subarray(start+4,start+8));
    if(!/^[A-Za-z]{4}$/.test(type)) fail("Invalid PNG chunk type");
    const payload=bytes.subarray(start+8,end-4);
    if(view.getUint32(end-4)!==crc32(bytes.subarray(start+4,end-4))) fail("Corrupt PNG chunk checksum");
    if(type==="IHDR") {
      if(start!==8||length!==13||dimensions) fail("Invalid PNG header");
      dimensions={width:view.getUint32(start+8),height:view.getUint32(start+12),components:payload[9]===0?1:3};
      if(!dimensions.width||!dimensions.height) fail("Invalid PNG dimensions");
    } else if(!dimensions) fail("PNG header missing");
    if(type==="IDAT"&&insertion===-1) insertion=start;
    if(type==="eXIf") {
      if(exif) fail("Multiple PNG EXIF chunks");
      exif={start,end,payload};
    }
    if(type==="IEND") {
      if(length!==0||end!==bytes.length) fail("Invalid PNG end chunk");
      endSeen=true;break;
    }
    start=end;
  }
  if(!dimensions||!endSeen||insertion===-1) fail("Incomplete PNG");
  return {exif,insertion,dimensions};
}
function pngChunk(type:string,payload:Uint8Array):Uint8Array {
  const body=join(asciiBytes(type),payload);
  return join(be32(payload.length),body,be32(crc32(body)));
}
type WebpLayout=Layout&{extension?:{start:number;end:number;payload:Uint8Array};featureFlags:number;prefixed:boolean;};
function webpLayout(bytes:Uint8Array):WebpLayout {
  if(bytes.length<12||text(bytes.subarray(0,4))!=="RIFF"||text(bytes.subarray(8,12))!=="WEBP") fail("Not a WebP image");
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  if(view.getUint32(4,true)!==bytes.length-8) fail("Invalid WebP container length");
  let dimensions:Layout["dimensions"]|undefined, exif:Layout["exif"], extension:WebpLayout["extension"];
  let insertion=bytes.length, featureFlags=0, imageSeen=false, prefixed=false;
  for(let start=12;start<bytes.length;) {
    if(start+8>bytes.length) fail("Truncated WebP chunk");
    const type=text(bytes.subarray(start,start+4)), length=view.getUint32(start+4,true);
    const end=start+8+length+(length%2);
    if(end>bytes.length) fail("Truncated WebP chunk");
    const payload=bytes.subarray(start+8,start+8+length);
    if(type==="VP8X") {
      if(start!==12||length!==10||extension) fail("Invalid extended WebP header");
      extension={start,end,payload};
      featureFlags=payload[0];
      dimensions={width:1+payload[4]+256*payload[5]+65536*payload[6],height:1+payload[7]+256*payload[8]+65536*payload[9],components:3};
    } else if(type==="VP8 ") {
      if(payload.length<10||payload[3]!==0x9d||payload[4]!==0x01||payload[5]!==0x2a) fail("Invalid WebP lossy image");
      imageSeen=true;
      if(!dimensions) dimensions={width:(payload[6]+256*payload[7])&0x3fff,height:(payload[8]+256*payload[9])&0x3fff,components:3};
    } else if(type==="VP8L") {
      if(payload.length<5||payload[0]!==0x2f) fail("Invalid WebP lossless image");
      imageSeen=true;
      if(!dimensions) {
        const n=view.getUint32(start+9,true);
        dimensions={width:(n&0x3fff)+1,height:((n>>>14)&0x3fff)+1,components:3};
        if(n&0x10000000) featureFlags|=0x10;
      }
    } else if(type==="ANMF") { if(!extension) fail("WebP animation lacks extended header"); imageSeen=true; featureFlags|=2; }
    else if(type==="ALPH") featureFlags|=0x10;
    else if(type==="ICCP") featureFlags|=0x20;
    else if(type==="XMP ") { featureFlags|=4; insertion=Math.min(insertion,start); }
    else if(type==="EXIF") {
      if(exif) fail("Multiple WebP EXIF chunks");
      prefixed=same(payload.subarray(0,6),signature);
      exif={start,end,payload:prefixed?payload.subarray(6):payload};
    }
    start=end;
  }
  if(!imageSeen||!dimensions||!dimensions.width||!dimensions.height) fail("Incomplete WebP image");
  if(insertion===12) fail("WebP metadata precedes image data");
  return {exif,insertion,dimensions,extension,featureFlags,prefixed};
}
function webpChunk(type:string,payload:Uint8Array):Uint8Array {
  return join(asciiBytes(type),le32(payload.length),payload,payload.length%2?Uint8Array.of(0):new Uint8Array());
}
function webpResult(bytes:Uint8Array,layout:WebpLayout,tiff:Uint8Array):Uint8Array {
  const {exif,insertion,extension,dimensions,featureFlags,prefixed}=layout;
  const exifChunk=webpChunk("EXIF",prefixed?join(signature,tiff):tiff);
  const start=exif?.start??insertion,end=exif?.end??insertion;
  const oldExtensionEnd=extension?.end??12;
  if(start<oldExtensionEnd) fail("WebP EXIF precedes image header");
  let vp8x:Uint8Array;
  if(extension) {vp8x=extension.payload.slice();vp8x[0]|=8;}
  else {
    const w=dimensions.width-1,h=dimensions.height-1;
    vp8x=Uint8Array.of(featureFlags|8,0,0,0,w,w>>>8,w>>>16,h,h>>>8,h>>>16);
  }
  const body=join(asciiBytes("WEBP"),webpChunk("VP8X",vp8x),
    bytes.subarray(oldExtensionEnd,start),exifChunk,bytes.subarray(end));
  return join(asciiBytes("RIFF"),le32(body.length),body);
}
function format(path:string):"jpeg"|"png"|"webp" {
  if(/\.jpe?g$/i.test(path)) return "jpeg";
  if(/\.png$/i.test(path)) return "png";
  if(/\.webp$/i.test(path)) return "webp";
  return fail("Unsupported image format: JPEG, PNG and WebP metadata only");
}
export async function restoreMetadata(bytes:Uint8Array,tags:MetadataTags,path:string):Promise<Uint8Array> {
  const type=format(path);
  const layout=type==="jpeg"?jpegLayout(bytes):type==="png"?pngLayout(bytes):webpLayout(bytes);
  const {exif,insertion,dimensions}=layout;
  const tiff=new TiffEditor(exif?.payload).update(tags,dimensions);
  if(!Object.keys(tags).length || (!exif&&tiff.length===8)) return bytes.slice();
  if(exif&&same(tiff,exif.payload)) return bytes.slice();
  if(type==="webp") return webpResult(bytes,layout as WebpLayout,tiff);
  const length=2+signature.length+tiff.length;
  const segment=type==="jpeg"?
    join(Uint8Array.of(0xff,0xe1,length>>>8,length&255),signature,tiff):pngChunk("eXIf",tiff);
  const start=exif?.start??insertion, end=exif?.end??insertion;
  return join(bytes.subarray(0,start),segment,bytes.subarray(end));
}
/** Read the fields this tool understands; other EXIF tags remain untouched. */
export async function readMetadata(bytes:Uint8Array,path:string):Promise<MetadataTags> {
  const type=format(path);
  const {exif}=type==="jpeg"?jpegLayout(bytes):type==="png"?pngLayout(bytes):webpLayout(bytes);
  return exif?new TiffEditor(exif.payload).inspect():{};
}
