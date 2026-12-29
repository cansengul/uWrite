import {createExportFilename,loadScriptOnce,tryShareBlob} from './export-share.js';
import {groupInkRuns,inkRunToQuadratics,transformInkStroke} from './ink.js';
import {createPaperPdf} from './page-model.js';

const JSZIP_URL='https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js';
const TPL_FORMAT='vuA(v)A(S(uu))A(S(uuuu))vA(f)';
const SCHEMA_VERSION=24;

let zipLibraryReady;

function concatBytes(parts){
  const result=new Uint8Array(parts.reduce((size,part)=>size+part.length,0));
  let offset=0;
  for(const part of parts){result.set(part,offset);offset+=part.length;}
  return result;
}

function writeVarint(value){
  let number=typeof value==='bigint'?value:BigInt(value);
  const bytes=[];
  do{
    const low=Number(number%128n);
    number/=128n;
    bytes.push(low|(number?0x80:0));
  }while(number);
  return Uint8Array.from(bytes);
}

function readVarint(bytes,start){
  let value=0,shift=0,offset=start;
  while(offset<bytes.length&&shift<64){
    const byte=bytes[offset++];
    value|=(byte&0x7f)<<shift;
    if(!(byte&0x80)) return {value:value>>>0,offset};
    shift+=7;
  }
  throw new Error('Ungültiger Protobuf-Längenwert.');
}

function encodeRawField(number,wire,value){
  const tag=writeVarint((number<<3)|wire);
  if(wire!==2) return concatBytes([tag,value]);
  return concatBytes([tag,writeVarint(value.length),value]);
}

function message(fields){
  return concatBytes(fields.map(([number,wire,value])=>encodeRawField(number,wire,value)));
}

function stringField(number,value){
  return [number,2,new TextEncoder().encode(String(value))];
}

function bytesField(number,value){
  return [number,2,value];
}

function intField(number,value){
  return [number,0,writeVarint(value)];
}

function floatField(number,value){
  const bytes=new Uint8Array(4);
  new DataView(bytes.buffer).setFloat32(0,value,true);
  return [number,5,bytes];
}

function doubleField(number,value){
  const bytes=new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0,value,true);
  return [number,1,bytes];
}

function nestedField(number,fields){
  return [number,2,message(fields)];
}

function delimited(records){
  return concatBytes(records.map(record=>concatBytes([writeVarint(record.length),record])));
}

function readRawMessage(bytes){
  const fields=[];
  let offset=0;
  while(offset<bytes.length){
    const start=offset;
    const tag=readVarint(bytes,offset);
    offset=tag.offset;
    const number=tag.value>>>3,wire=tag.value&7;
    if(!number) throw new Error('Ungültiges Protobuf-Feld.');
    let value=null;
    if(wire===0){
      offset=readVarint(bytes,offset).offset;
    }else if(wire===1){
      offset+=8;
    }else if(wire===2){
      const length=readVarint(bytes,offset);
      offset=length.offset;
      value=bytes.subarray(offset,offset+length.value);
      offset+=length.value;
    }else if(wire===5){
      offset+=4;
    }else{
      throw new Error('Nicht unterstützter Protobuf-Wire-Type '+wire+'.');
    }
    if(offset>bytes.length) throw new Error('Abgeschnittene Protobuf-Nachricht.');
    fields.push({number,wire,raw:bytes.subarray(start,offset),value});
  }
  return fields;
}

function readDelimitedBytes(bytes){
  const records=[];
  let offset=0;
  while(offset<bytes.length){
    const length=readVarint(bytes,offset);
    offset=length.offset;
    if(offset+length.value>bytes.length) throw new Error('Abgeschnittener Protobuf-Record.');
    records.push(bytes.subarray(offset,offset+length.value));
    offset+=length.value;
  }
  return records;
}

function field(fields,number){
  return fields.find(item=>item.number===number);
}

function rawString(fields,number){
  const item=field(fields,number);
  return item?.wire===2?new TextDecoder().decode(item.value):'';
}

function rawFloat(fields,number){
  const item=field(fields,number);
  if(item?.wire!==5) return 0;
  return new DataView(item.raw.buffer,item.raw.byteOffset+item.raw.length-4,4).getFloat32(0,true);
}

function rawIntegerValue(fields,number){
  const item=field(fields,number);
  if(item?.wire!==0) return 0;
  const tag=readVarint(item.raw,0);
  return readVarint(item.raw,tag.offset).value;
}

function randomUuid(){
  return crypto.randomUUID().toUpperCase();
}

function randomUint32(){
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

function randomUint64(){
  const words=crypto.getRandomValues(new Uint32Array(2));
  return ((BigInt(words[1])<<32n)|BigInt(words[0]))&((1n<<63n)-1n);
}

function randomStamp(counter=1){
  const fields=[];
  if(counter) fields.push(intField(1,counter));
  fields.push(intField(2,randomUint32()));
  return message(fields);
}

function lastWriterWins(value,counter=1){
  const fields=[];
  if(typeof value==='string') fields.push(stringField(1,value));
  else if(value===true) fields.push(intField(1,1));
  else if(typeof value==='number'&&value) fields.push(intField(1,value));
  fields.push(bytesField(2,randomStamp(counter)));
  return fields;
}

function point(x,y){
  const fields=[];
  if(x) fields.push(floatField(1,x));
  if(y) fields.push(floatField(2,y));
  return message(fields);
}

function colorMessage(color){
  const fields=[];
  for(const [index,value] of [color.r,color.g,color.b,color.a].entries()){
    if(value) fields.push(floatField(index+1,value));
  }
  return message(fields);
}

function tailFields(now,device,versionField=15,includeEmpty12=true){
  const fields=[
    doubleField(10,now),
    stringField(11,randomUuid()),
    intField(13,device),
    intField(14,Math.floor(now)),
    intField(versionField,SCHEMA_VERSION)
  ];
  if(includeEmpty12) fields.splice(2,0,bytesField(12,new Uint8Array(0)));
  return fields;
}

const ORDER_KEY_ALPHABET='!-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz~';

function keyBetween(previous){
  if(!previous) return '40';
  const digits=[...previous].map(character=>Math.max(0,ORDER_KEY_ALPHABET.indexOf(character)));
  for(let index=digits.length-1;index>=0;index--){
    if(digits[index]<ORDER_KEY_ALPHABET.length-1){
      return previous.slice(0,index)+ORDER_KEY_ALPHABET[digits[index]+1]+ORDER_KEY_ALPHABET[1].repeat(digits.length-index-1);
    }
  }
  return previous+ORDER_KEY_ALPHABET[Math.floor(ORDER_KEY_ALPHABET.length/2)];
}

function uuidPlus(value){
  const compact=value.replace(/-/g,'');
  const incremented=(BigInt('0x'+compact)+1n)&((1n<<128n)-1n);
  const hex=incremented.toString(16).padStart(32,'0').toUpperCase();
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

function makeDocumentEvent(documentId,title,orientation,folder,device,now){
  const fields=[
    stringField(1,documentId),
    nestedField(2,lastWriterWins(title,1)),
    nestedField(3,lastWriterWins(folder,1)),
    nestedField(6,lastWriterWins(orientation,1)),
    nestedField(7,lastWriterWins(folder,1)),
    stringField(9,'auto'),
    doubleField(10,now),
    stringField(11,randomUuid()),
    intField(13,device),
    intField(14,Math.floor(now)),
    bytesField(17,new Uint8Array(0)),
    bytesField(18,new Uint8Array(0)),
    nestedField(19,[bytesField(2,randomStamp(1))]),
    intField(20,SCHEMA_VERSION)
  ];
  return message([stringField(1,documentId),nestedField(30,fields)]);
}

function makeAttachmentEvents(attachmentId,documentId,pdf,device,now){
  const indexEntry=message([
    stringField(1,attachmentId),
    stringField(2,`attachments/${attachmentId}`)
  ]);
  const pageRange=message([intField(1,1),intField(2,1)]);
  const body=[
    stringField(1,attachmentId),
    stringField(2,attachmentId),
    intField(5,pdf.length),
    stringField(6,documentId),
    doubleField(10,now),
    stringField(11,randomUuid()),
    bytesField(12,pageRange),
    intField(14,device),
    intField(15,Math.floor(now)),
    intField(16,SCHEMA_VERSION)
  ];
  const attachmentEvent=message([stringField(1,attachmentId),nestedField(6,body)]);
  const searchBody=[
    stringField(2,documentId),
    stringField(3,attachmentId),
    doubleField(10,now),
    stringField(11,randomUuid()),
    intField(13,device),
    intField(14,Math.floor(now)),
    intField(15,SCHEMA_VERSION)
  ];
  const searchEvent=message([stringField(1,attachmentId),nestedField(105,searchBody)]);
  const searchIndexEntry=message([
    stringField(1,attachmentId),
    stringField(2,`search/${attachmentId}`),
    intField(3,1)
  ]);
  return {indexEntry,attachmentEvent,searchEvent,searchIndexEntry};
}

function makePaperLayerEvent(page,documentId,layerId,attachmentId,device,now){
  const lineSpacing=page.spacingPt||16;
  const width=page.widthUnits,height=page.heightUnits;
  const xMargin=44*width/(455.04*11/6);
  const yMargin=58.6667*height/(588.45*11/6);
  const area=message([
    nestedField(1,[
      bytesField(1,point(xMargin,yMargin)),
      bytesField(2,point(Math.max(0,width-2*xMargin),Math.max(0,height-2*yMargin)))
    ]),
    floatField(2,28.416668),
    floatField(3,0.9166667),
    intField(5,isDarkPaper(page.backgroundColor)?2:1)
  ]);
  const body=[
    stringField(1,documentId),
    stringField(2,layerId),
    stringField(4,attachmentId),
    intField(5,1),
    intField(6,1),
    doubleField(7,lineSpacing*11/6),
    bytesField(8,point(width,height)),
    doubleField(10,now),
    stringField(11,randomUuid()),
    nestedField(12,[doubleField(1,lineSpacing*11/6),bytesField(2,randomStamp(1))]),
    nestedField(13,lastWriterWins(true,1)),
    intField(15,device),
    intField(16,Math.floor(now)),
    nestedField(17,lastWriterWins(1,1)),
    bytesField(18,area),
    nestedField(19,[bytesField(2,randomStamp(1))]),
    intField(21,SCHEMA_VERSION)
  ];
  return message([stringField(1,layerId),nestedField(2,body)]);
}

function isDarkPaper(hex){
  const value=hex.replace('#','');
  const channels=[0,2,4].map(index=>parseInt(value.slice(index,index+2),16));
  return channels.reduce((sum,channel)=>sum+channel,0)/3<128;
}

function makePageEvent(pageId,documentId,layerId,key,device,now){
  const gray=colorMessage({r:0.8667,g:0.8667,b:0.8667,a:1});
  const white=colorMessage({r:1,g:1,b:1,a:1});
  const canvas=message([nestedField(2,[
    bytesField(1,gray),
    bytesField(2,white)
  ])]);
  const body=[
    stringField(1,documentId),
    stringField(2,pageId),
    nestedField(3,lastWriterWins(layerId,1)),
    nestedField(4,lastWriterWins(key,1)),
    ...tailFields(now,device),
    nestedField(17,[bytesField(1,canvas),bytesField(2,randomStamp(1))])
  ].sort((a,b)=>a[0]-b[0]);
  return message([stringField(1,pageId),nestedField(54,body)]);
}

function makeNotesEvents(notesId,documentId,device,now,version){
  const store=[
    intField(1,1),
    stringField(2,documentId),
    stringField(4,notesId),
    ...(version?[intField(5,version)]:[]),
    stringField(6,'auto'),
    ...tailFields(now,device,15,false)
  ].sort((a,b)=>a[0]-b[0]);
  const index=[
    stringField(1,documentId),
    stringField(2,notesId),
    doubleField(10,now),
    stringField(11,randomUuid()),
    ...(version?[intField(12,version)]:[]),
    stringField(13,'auto'),
    intField(14,1),
    stringField(15,randomUuid()),
    intField(17,device),
    intField(18,Math.floor(now)),
    intField(19,SCHEMA_VERSION)
  ];
  const updated=[
    stringField(1,notesId),
    ...tailFields(now,device,15,false),
    stringField(16,documentId)
  ].sort((a,b)=>a[0]-b[0]);
  return [
    message([stringField(1,notesId),nestedField(105,store)]),
    message([stringField(1,notesId),nestedField(104,index)]),
    message([stringField(1,notesId),nestedField(102,updated)])
  ];
}

function makePagingEvent(documentId,pageId,device,now){
  const body=[
    stringField(1,documentId),
    stringField(2,pageId),
    stringField(3,`PagingViewServiceUpdater:${randomUuid()}`),
    ...tailFields(now,device)
  ].sort((a,b)=>a[0]-b[0]);
  return message([stringField(1,documentId),nestedField(10,body)]);
}

function makeStrokeBlob(points,widthParam,controls){
  if(!points.length) throw new Error('Der Strich benötigt mindestens einen Punkt.');
  const pathPoints=points;
  const segments=[];
  for(let index=1;index<pathPoints.length;index++){
    const previous=pathPoints[index-1],current=pathPoints[index];
    const control=controls?.[index-1];
    segments.push([
      Math.fround(control?control.x:(previous.x+current.x)/2),
      Math.fround(control?control.y:(previous.y+current.y)/2),
      current.x,current.y
    ]);
  }
  const formatBytes=new TextEncoder().encode(TPL_FORMAT);
  const rawSize=6+4+2*pathPoints.length+4+8+4+16*segments.length+2+4;
  const totalSize=8+formatBytes.length+1+rawSize;
  const bytes=new Uint8Array(totalSize);
  const view=new DataView(bytes.buffer);
  bytes.set([0x74,0x70,0x6c,0x00]);
  view.setUint32(4,totalSize,true);
  bytes.set(formatBytes,8);
  let offset=9+formatBytes.length;
  view.setUint16(offset,2,true);
  view.setFloat32(offset+2,widthParam,true);
  offset+=6;
  view.setUint32(offset,pathPoints.length,true);
  offset+=4;
  for(let index=0;index<pathPoints.length;index++,offset+=2) view.setUint16(offset,index===0?0:1,true);
  view.setUint32(offset,1,true);
  offset+=4;
  view.setFloat32(offset,pathPoints[0].x,true);
  view.setFloat32(offset+4,pathPoints[0].y,true);
  offset+=8;
  view.setUint32(offset,segments.length,true);
  offset+=4;
  for(const segment of segments){
    for(const value of segment){
      view.setFloat32(offset,value,true);
      offset+=4;
    }
  }
  view.setUint16(offset,1,true);
  offset+=2;
  view.setUint32(offset,0,true);
  return appleLz4Encode(bytes);
}

function appleLz4Encode(raw){
  const blocks=[];
  const blockSize=65536;
  for(let offset=0;offset<raw.length;offset+=blockSize){
    const chunk=raw.subarray(offset,Math.min(offset+blockSize,raw.length));
    let remaining=chunk.length;
    const tokenBytes=[];
    if(remaining<15) tokenBytes.push(remaining<<4);
    else{
      tokenBytes.push(15<<4);
      remaining-=15;
      while(remaining>=255){tokenBytes.push(255);remaining-=255;}
      tokenBytes.push(remaining);
    }
    const packed=new Uint8Array(tokenBytes.length+chunk.length);
    packed.set(tokenBytes);
    packed.set(chunk,tokenBytes.length);
    const header=new Uint8Array(12);
    header.set([0x62,0x76,0x34,0x31]);
    const view=new DataView(header.buffer);
    view.setUint32(4,chunk.length,true);
    view.setUint32(8,packed.length,true);
    blocks.push(header,packed);
  }
  blocks.push(Uint8Array.from([0x62,0x76,0x34,0x24]));
  return concatBytes(blocks);
}

function makeStrokeRecords(strokes,device,sequence,color){
  const records=[];
  let nextSequence=sequence;
  for(const stroke of strokes){
    const itemId=randomUuid();
    const created=randomStamp(2);
    const body=[
      stringField(1,itemId),
      bytesField(2,makeStrokeBlob(stroke.points,stroke.widthParam,stroke.controls)),
      bytesField(4,colorMessage(color)),
      bytesField(6,new Uint8Array(0)),
      nestedField(7,[bytesField(1,randomStamp())]),
      bytesField(9,new Uint8Array(0)),
      bytesField(15,created),
      bytesField(20,new Uint8Array(0)),
      intField(21,SCHEMA_VERSION)
    ];
    const metadata=[
      stringField(1,itemId),
      bytesField(2,created),
      intField(8,device),
      intField(9,++nextSequence),
      intField(14,5381),
      intField(16,SCHEMA_VERSION)
    ];
    records.push(message(metadata),message([nestedField(7,body)]));
  }
  return {bytes:delimited(records),sequence:nextSequence};
}

function makeNoteIndexEntry(notesId){
  return message([stringField(1,notesId),stringField(2,`notes/${notesId}`)]);
}

function decodeLz4Block(source,expectedSize){
  const output=[];
  let offset=0;
  while(offset<source.length){
    const token=source[offset++];
    let literalLength=token>>4;
    if(literalLength===15){
      let extra;
      do{
        if(offset>=source.length) throw new Error('Ungültiger LZ4-Literalblock.');
        extra=source[offset++];
        literalLength+=extra;
      }while(extra===255);
    }
    if(offset+literalLength>source.length) throw new Error('Abgeschnittene LZ4-Literale.');
    for(let index=0;index<literalLength;index++) output.push(source[offset++]);
    if(offset===source.length) break;
    if(offset+2>source.length) throw new Error('Ungültiger LZ4-Offset.');
    const back=source[offset]|(source[offset+1]<<8);
    offset+=2;
    if(!back||back>output.length) throw new Error('Ungültiger LZ4-Offset.');
    let matchLength=token&15;
    if(matchLength===15){
      let extra;
      do{
        if(offset>=source.length) throw new Error('Ungültige LZ4-Matchlänge.');
        extra=source[offset++];
        matchLength+=extra;
      }while(extra===255);
    }
    matchLength+=4;
    for(let index=0;index<matchLength;index++) output.push(output[output.length-back]);
  }
  if(output.length!==expectedSize) throw new Error('Die LZ4-Größe stimmt nicht.');
  return Uint8Array.from(output);
}

function appleLz4Decode(bytes){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const blocks=[];
  let offset=0;
  while(offset+4<=bytes.length){
    const magic=String.fromCharCode(...bytes.subarray(offset,offset+4));
    if(magic==='bv4$') return concatBytes(blocks);
    if(magic==='bv4-'){
      const size=view.getUint32(offset+4,true);
      blocks.push(bytes.subarray(offset+8,offset+8+size));
      offset+=8+size;
      continue;
    }
    if(magic!=='bv41'||offset+12>bytes.length) throw new Error('Ungültiger Apple-LZ4-Container.');
    const rawSize=view.getUint32(offset+4,true);
    const packedSize=view.getUint32(offset+8,true);
    if(offset+12+packedSize>bytes.length) throw new Error('Abgeschnittener Apple-LZ4-Block.');
    blocks.push(decodeLz4Block(bytes.subarray(offset+12,offset+12+packedSize),rawSize));
    offset+=12+packedSize;
  }
  throw new Error('Apple-LZ4-Abschluss fehlt.');
}

function decodeStrokeBlob(bytes){
  const raw=appleLz4Decode(bytes);
  const view=new DataView(raw.buffer,raw.byteOffset,raw.byteLength);
  if(String.fromCharCode(raw[0],raw[1],raw[2])!=='tpl'||raw[3]!==0||view.getUint32(4,true)!==raw.length)
    throw new Error('Der Strich-Blob ist ungültig.');
  let offset=8;
  while(offset<raw.length&&raw[offset]!==0) offset++;
  if(new TextDecoder().decode(raw.subarray(8,offset))!==TPL_FORMAT)
    throw new Error('Das Strichschema ist unbekannt.');
  offset++;
  const width=view.getFloat32(offset+2,true);
  offset+=6;
  const count=view.getUint32(offset,true);
  offset+=4+2*count;
  const starts=view.getUint32(offset,true);
  offset+=4;
  const points=[];
  for(let index=0;index<starts;index++,offset+=8){
    points.push({x:view.getFloat32(offset,true),y:view.getFloat32(offset+4,true)});
  }
  const segments=view.getUint32(offset,true);
  offset+=4;
  for(let index=0;index<segments;index++,offset+=16){
    points.push({x:view.getFloat32(offset+8,true),y:view.getFloat32(offset+12,true)});
  }
  return {width,points};
}

function validateEntries(entries,pageDefinition,strokesByPage,color,documentId,attachmentId){
  const eventRecords=readDelimitedBytes(entries.get('index.events.pb'));
  const decodedEvents=eventRecords.map(record=>readRawMessage(record));
  const pageEvents=decodedEvents.filter(record=>field(record,54));
  if(pageEvents.length!==strokesByPage.length) throw new Error('Die Seitenanzahl im Goodnotes-Ereignisprotokoll stimmt nicht.');
  const noteIndex=readDelimitedBytes(entries.get('index.notes.pb')).map(record=>readRawMessage(record));
  if(noteIndex.length!==pageEvents.length) throw new Error('Der Seitenindex ist unvollständig.');
  const noteIds=new Set();
  const attachmentIndex=readDelimitedBytes(entries.get('index.attachments.pb')).map(record=>readRawMessage(record));
  const attachmentSearchIndex=readDelimitedBytes(entries.get('index.search.pb')).map(record=>readRawMessage(record));
  const documentEvents=decodedEvents.filter(record=>field(record,30));
  const paperEvents=decodedEvents.filter(record=>field(record,2));
  const attachmentEvents=decodedEvents.filter(record=>field(record,6));
  if(documentEvents.length!==1||rawString(documentEvents[0],1)!==documentId)
    throw new Error('Das Dokumentereignis fehlt oder enthält eine falsche Dokument-ID.');
  if(paperEvents.length!==strokesByPage.length)
    throw new Error('Die Papierereignisse stimmen nicht mit der Dokumentseitenzahl überein.');
  if(attachmentEvents.length!==1||attachmentIndex.length!==1||attachmentSearchIndex.length!==1)
    throw new Error('Der Papieranhang fehlt im Goodnotes-Index oder Ereignisprotokoll.');
  const attachmentEntry=attachmentIndex[0];
  if(rawString(attachmentEntry,1)!==attachmentId||rawString(attachmentEntry,2)!==`attachments/${attachmentId}`)
    throw new Error('Der Papieranhang ist falsch im Goodnotes-Index eingetragen.');
  const attachmentBody=readRawMessage(field(attachmentEvents[0],6).value);
  if(rawString(attachmentBody,1)!==attachmentId||rawString(attachmentBody,2)!==attachmentId||
     rawString(attachmentBody,6)!==documentId||!field(attachmentBody,12))
    throw new Error('Das Goodnotes-Papierereignis ist unvollständig.');
  const searchEntry=attachmentSearchIndex[0];
  if(rawString(searchEntry,1)!==attachmentId||rawString(searchEntry,2)!==`search/${attachmentId}`||
     rawIntegerValue(searchEntry,3)!==1)
    throw new Error('Der Papieranhang fehlt im Suchindex.');
  const paperPdf=entries.get(`attachments/${attachmentId}`);
  if(!paperPdf||new TextDecoder().decode(paperPdf.subarray(0,8))!=='%PDF-1.7')
    throw new Error('Das Goodnotes-Papier-PDF fehlt oder ist ungültig.');
  const paperHeader=new TextDecoder().decode(paperPdf.subarray(0,Math.min(paperPdf.length,1000)));
  const mediaBox=/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(paperHeader);
  if(!mediaBox||Math.abs(Number(mediaBox[1])-pageDefinition.widthPt)>0.001||
     Math.abs(Number(mediaBox[2])-pageDefinition.heightPt)>0.001)
    throw new Error('Die PDF-Seitengröße stimmt nicht mit der gemeinsamen Seitendefinition überein.');
  if(entries.get('schema.pb')?.length!==2||entries.get('schema.pb')[0]!==8||
     entries.get('schema.pb')[1]!==SCHEMA_VERSION||entries.get('document.info.pb')?.length!==0)
    throw new Error('Die Goodnotes-Metadaten oder Schema-Version sind ungültig.');
  for(let pageIndex=0;pageIndex<pageEvents.length;pageIndex++){
    const event=pageEvents[pageIndex];
    const pageId=rawString(event,1);
    const pageBody=readRawMessage(field(event,54).value);
    if(rawString(pageBody,2)!==pageId) throw new Error('Eine Goodnotes-Seiten-ID stimmt nicht überein.');
    const notesId=uuidPlus(pageId);
    if(noteIds.has(notesId)||rawString(noteIndex[pageIndex],1)!==notesId||
       rawString(noteIndex[pageIndex],2)!==`notes/${notesId}`)
      throw new Error('Die Handschriftseite fehlt oder ist doppelt im Seitenindex.');
    noteIds.add(notesId);
    const layerId=rawString(readRawMessage(field(pageBody,3).value),1);
    const paperEvent=paperEvents.find(record=>rawString(record,1)===layerId);
    if(!layerId||!paperEvent) throw new Error('Der Goodnotes-Papierlayer einer Seite fehlt.');
    const paperBody=readRawMessage(field(paperEvent,2).value);
    if(rawString(paperBody,1)!==documentId||rawString(paperBody,2)!==layerId||
       rawString(paperBody,4)!==attachmentId)
      throw new Error('Der Goodnotes-Papierlayer verweist auf falsche Dokument- oder Anhang-IDs.');
    const size=readRawMessage(field(paperBody,8).value);
    if(Math.abs(rawFloat(size,1)-pageDefinition.widthUnits)>0.001||
       Math.abs(rawFloat(size,2)-pageDefinition.heightUnits)>0.001)
      throw new Error('Die Seitengröße im Goodnotes-Ereignis stimmt nicht mit der Vorschau überein.');
    const records=readDelimitedBytes(entries.get(`notes/${notesId}`));
    if(records.length!==strokesByPage[pageIndex].length*2)
      throw new Error('Die Handschrift-Records stimmen nicht mit der Dokumentseite überein.');
    const itemIds=new Set();
    for(let index=0;index<records.length;index+=2){
      const meta=readRawMessage(records[index]);
      const payload=readRawMessage(records[index+1]);
      const itemId=rawString(meta,1);
      const strokeField=field(payload,7);
      if(!itemId||itemIds.has(itemId)||rawString(readRawMessage(strokeField.value),1)!==itemId)
        throw new Error('Ein Handschrift-Item ist fehlerhaft oder doppelt.');
      itemIds.add(itemId);
      const strokeBody=readRawMessage(strokeField.value);
      const storedColor=readRawMessage(field(strokeBody,4).value);
      for(const [number,channel] of [[1,color.r],[2,color.g],[3,color.b],[4,color.a]]){
        if(Math.abs(rawFloat(storedColor,number)-channel)>0.00001)
          throw new Error('Die exportierte Stiftfarbe stimmt nicht.');
      }
      const stroke=decodeStrokeBlob(field(strokeBody,2).value);
      if(!(stroke.width>0)||stroke.points.length!==strokesByPage[pageIndex][index/2].points.length)
        throw new Error('Strichstärke oder Punktanzahl ist ungültig.');
      if(stroke.points.some(point=>point.x<0||point.x>pageDefinition.widthUnits||point.y<0||point.y>pageDefinition.heightUnits))
        throw new Error('Ein Strich liegt außerhalb der Goodnotes-Seite.');
    }
  }
}

export async function createGoodnotesEntries({pageDefinition,strokesByPage,color,thumbnailBytes,title='uWrite-Dokument'}){
  if(!pageDefinition||!Array.isArray(strokesByPage)||!strokesByPage.length)
    throw new TypeError('Seitendefinition und mindestens eine Dokumentseite werden benötigt.');
  if(!(Number.isFinite(pageDefinition.widthPt)&&pageDefinition.widthPt>0&&
       Number.isFinite(pageDefinition.heightPt)&&pageDefinition.heightPt>0&&
       Number.isFinite(pageDefinition.widthUnits)&&pageDefinition.widthUnits>0&&
       Number.isFinite(pageDefinition.heightUnits)&&pageDefinition.heightUnits>0))
    throw new TypeError('Die Dokument-Seitendefinition enthält ungültige Abmessungen.');
  if(!color||![color.r,color.g,color.b,color.a].every(channel=>Number.isFinite(channel)&&channel>=0&&channel<=1))
    throw new TypeError('Die exportierte Stiftfarbe ist ungültig.');
  if(strokesByPage.some(strokes=>!Array.isArray(strokes)))
    throw new TypeError('Die Handschriftseiten müssen als Strichlisten vorliegen.');
  if(!(thumbnailBytes instanceof Uint8Array)||!thumbnailBytes.length)
    throw new TypeError('Für den Goodnotes-Export wird ein Seitenvorschaubild benötigt.');
  const documentId=randomUuid();
  const folderId=randomUuid();
  const attachmentId=randomUuid();
  const device=randomUint64();
  const now=Date.now();
  const paperPdf=new Uint8Array(await createPaperPdf(pageDefinition).arrayBuffer());
  const orientation=pageDefinition.widthPt<=pageDefinition.heightPt?'P':'L';
  const events=[makeDocumentEvent(documentId,title,orientation,folderId,device,now)];
  const attachment=makeAttachmentEvents(attachmentId,documentId,paperPdf,device,now);
  events.push(attachment.attachmentEvent,attachment.searchEvent);
  const noteEntries=[];
  const noteIndexes=[];
  let orderKey=null,sequence=0,firstPageId='';
  for(let pageIndex=0;pageIndex<strokesByPage.length;pageIndex++){
    const pageId=randomUuid();
    const notesId=uuidPlus(pageId);
    const layerId=randomUuid();
    orderKey=keyBetween(orderKey);
    if(!firstPageId) firstPageId=pageId;
    events.push(
      makePaperLayerEvent(pageDefinition,documentId,layerId,attachmentId,device,now),
      makePageEvent(pageId,documentId,layerId,orderKey,device,now)
    );
    const notesVersion=strokesByPage[pageIndex].length?randomUint64()||1n:0n;
    events.push(...makeNotesEvents(notesId,documentId,device,now,notesVersion));
    const noteRecords=makeStrokeRecords(strokesByPage[pageIndex],device,sequence,color);
    sequence=noteRecords.sequence;
    noteEntries.push([`notes/${notesId}`,noteRecords.bytes]);
    noteIndexes.push(makeNoteIndexEntry(notesId));
  }
  events.push(makePagingEvent(documentId,firstPageId,device,now));
  const indexSearch=delimited([attachment.searchIndexEntry]);
  const indexNotes=delimited(noteIndexes);
  const indexAttachments=delimited([attachment.indexEntry]);
  const eventBytes=delimited(events);
  const entries=new Map([
    ['document.info.pb',new Uint8Array(0)],
    ['index.search.pb',indexSearch],
    ['index.notes.pb',indexNotes],
    [`search/${attachmentId}`,Uint8Array.from([4,0x10,0x01,0x1a,0x00])],
    ...noteEntries,
    ['index.events.pb',eventBytes],
    ['thumbnail.jpg',thumbnailBytes],
    ['index.attachments.pb',indexAttachments],
    [`attachments/${attachmentId}`,paperPdf],
    ['schema.pb',Uint8Array.from([0x08,SCHEMA_VERSION])]
  ]);
  validateEntries(entries,pageDefinition,strokesByPage,color,documentId,attachmentId);
  return entries;
}

async function ensureZipLibrary(){
  if(!window.JSZip){
    if(!zipLibraryReady){
      zipLibraryReady=loadScriptOnce(JSZIP_URL).catch(error=>{
        zipLibraryReady=null;
        throw error;
      });
    }
    await zipLibraryReady;
  }
  if(!window.JSZip) throw new Error('Die ZIP-Bibliothek wurde nicht initialisiert.');
}

async function preloadExportLibraries(){
  await ensureZipLibrary();
}

function preparePageStrokes(plan,pageDefinition,pageCount){
  const strokesByPage=Array.from({length:pageCount},()=>[]);
  const unit=pageDefinition.widthUnits/pageDefinition.canvasWidth;
  const clampX=x=>Math.fround(Math.min(pageDefinition.widthUnits,Math.max(0,x)));
  const clampY=y=>Math.fround(Math.min(pageDefinition.heightUnits,Math.max(0,y)));
  const toPage=(x,y)=>[
    x/pageDefinition.canvasWidth*pageDefinition.widthUnits,
    y/pageDefinition.canvasHeight*pageDefinition.heightUnits
  ];
  const toPoint=point=>({x:clampX(point.x),y:clampY(point.y)});
  const toWidth=width=>Math.max(0.25,Math.fround(width));
  for(const stroke of plan){
    if(!Number.isInteger(stroke.page)||stroke.page<0||stroke.page>=pageCount)
      throw new Error('Der Stroke-Plan enthält eine ungültige Seitennummer.');
    if(!stroke.ink) continue;
    const ink=transformInkStroke(stroke.ink,toPage,unit);
    const items=[];
    if(ink.dot){
      // Goodnotes dots need a minimal segment to be painted.
      const {x,y,d}=ink.dot;
      items.push({points:[toPoint({x,y}),toPoint({x:x+0.05,y})],widthParam:toWidth(d)});
    }else{
      // Goodnotes has one width per stroke, so pressure changes become separate overlapping strokes.
      for(const run of groupInkRuns(ink,0.15)){
        const {points,controls}=inkRunToQuadratics(run,0.15);
        items.push({points:points.map(toPoint),controls:controls.map(toPoint),widthParam:toWidth(run.width)});
      }
    }
    for(const item of items){
      if([...item.points,...(item.controls||[])].some(point=>!Number.isFinite(point.x)||!Number.isFinite(point.y)))
        throw new Error('Der Stroke-Plan enthält ungültige Koordinaten.');
      strokesByPage[stroke.page].push(item);
    }
  }
  return strokesByPage;
}

function getInkColor(){
  const value=String(window.engine?.cfg?.inkColor||'#000000');
  const match=/^#?([0-9a-f]{6})$/i.exec(value);
  if(!match) throw new Error('Die aktuelle Stiftfarbe ist ungültig.');
  const hex=match[1];
  return {
    r:parseInt(hex.slice(0,2),16)/255,
    g:parseInt(hex.slice(2,4),16)/255,
    b:parseInt(hex.slice(4,6),16)/255,
    a:1
  };
}

async function makeThumbnail(pageIndex=0){
  const page=window.pagesData?.[pageIndex];
  if(!page?.bgCv||!page?.inkCv) throw new Error('Die Seitenvorschau ist nicht verfügbar.');
  const width=386;
  const height=Math.max(1,Math.round(width*page.bgCv.height/page.bgCv.width));
  const canvas=document.createElement('canvas');
  canvas.width=width;
  canvas.height=height;
  const context=canvas.getContext('2d');
  if(!context) throw new Error('Die Goodnotes-Vorschau konnte nicht gerendert werden.');
  context.drawImage(page.bgCv,0,0,width,height);
  context.drawImage(page.inkCv,0,0,width,height);
  const blob=await new Promise((resolve,reject)=>{
    canvas.toBlob(result=>result?resolve(result):reject(new Error('Die Goodnotes-Vorschau konnte nicht erstellt werden.')),'image/jpeg',0.9);
  });
  return new Uint8Array(await blob.arrayBuffer());
}

async function makeGoodnotesBlob(pageIndex=null){
  window.flushPendingPreviewNow?.();
  if(pageIndex!==null&&!window.pagesData?.[pageIndex])
    throw new Error('Seite für Goodnotes-Export nicht gefunden.');
  await ensureZipLibrary();
  window.flushPendingPreviewNow?.();
  if(typeof window.syncCfg==='function') window.syncCfg();
  const text=document.getElementById('txt')?.value||'';
  if(!text.trim()) throw new Error('Kein Text zum Exportieren.');
  const fullPlan=window.engine.computeStrokePlan(text);
  const plan=pageIndex===null?fullPlan:fullPlan.filter(stroke=>stroke.page===pageIndex).map(stroke=>({...stroke,page:0}));
  if(!plan.length) throw new Error('Keine exportierbaren Striche gefunden.');
  const pageDefinition=window.getDocumentPageDefinition?.();
  if(!pageDefinition) throw new Error('Die gemeinsame Dokument-Seitendefinition ist nicht verfügbar.');
  const pageCount=pageIndex!==null?1:Math.max(
    1,
    window.pagesData?.length||0,
    ...plan.map(stroke=>Number.isInteger(stroke.page)?stroke.page+1:0)
  );
  const strokesByPage=preparePageStrokes(plan,pageDefinition,pageCount);
  if(!strokesByPage.some(strokes=>strokes.length))
    throw new Error('Keine exportierbaren Striche gefunden.');
  const entries=await createGoodnotesEntries({
    pageDefinition,
    strokesByPage,
    color:getInkColor(),
    thumbnailBytes:await makeThumbnail(pageIndex===null?0:pageIndex),
    title:'uWrite-Dokument'
  });
  const output=new window.JSZip();
  for(const [name,data] of entries) output.file(name,data,{createFolders:false,unixPermissions:0o100644});
  const blob=await output.generateAsync({type:'blob',compression:'DEFLATE',platform:'UNIX'});
  const verification=await window.JSZip.loadAsync(blob);
  for(const [name,expected] of entries){
    const file=verification.file(name);
    if(!file) throw new Error('ZIP-Selbsttest fehlgeschlagen: '+name+' fehlt.');
    const actual=new Uint8Array(await file.async('uint8array'));
    if(actual.length!==expected.length||actual.some((byte,index)=>byte!==expected[index]))
      throw new Error('ZIP-Selbsttest fehlgeschlagen: '+name+' wurde verändert.');
  }
  if(Object.keys(verification.files).length!==entries.size)
    throw new Error('ZIP-Selbsttest fehlgeschlagen: Die Dateiliste ist unerwartet.');
  return blob;
}

async function exportGoodNotesInk(pageIndex=null){
  const hideLoading=window.showAppLoading?.();
  showToast('Erstelle Goodnotes-Datei…');
  try{
    const blob=await makeGoodnotesBlob(pageIndex);
    const filename=createExportFilename(pageIndex===null?'goodnotes':'goodnotes-seite-'+String(pageIndex+1).padStart(2,'0'),'goodnotes');
    hideLoading?.();
    const shareResult=await tryShareBlob(blob,filename,'application/zip');
    if(shareResult==='cancelled') return;
    if(shareResult==='shared'){
      showToast('Goodnotes-Datei exportiert ✓');
      return;
    }
    const anchor=document.createElement('a');
    anchor.href=URL.createObjectURL(blob);
    anchor.download=filename;
    anchor.click();
    setTimeout(()=>URL.revokeObjectURL(anchor.href),60000);
    showToast('Goodnotes-Datei exportiert ✓');
  }catch(error){
    console.error('uWrite Goodnotes-Export fehlgeschlagen:',error);
    showToast(error.message||'Goodnotes-Export fehlgeschlagen.');
  }finally{
    hideLoading?.();
  }
}

export {exportGoodNotesInk,preloadExportLibraries};
export const publicApi={exportGoodNotesInk,preloadExportLibraries};
