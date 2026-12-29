const GLYPH_RECORD_VERSION = 1;
const GLYPH_RECORD_PREFIX = 'g1:';
const DELTA_GLYPH_RECORD_PREFIX = 'g2:';
const GLYPH_KEY_PATTERN = /^(?:[0-9a-f]{1,6})(?:_[0-9a-f]{1,6})*$/;
// Quantize below the visible rendering precision before delta encoding.
const GLYPH_DECIMAL_PLACES = 2;
const GLYPH_STORAGE_SCALE = 10 ** GLYPH_DECIMAL_PLACES;
const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const MAX_GLYPH_RECORD_LENGTH = 32_768;
const GLYPH_SIMPLIFY_TOLERANCE = 0.35;

function compactGlyphNumber(value){
  const rounded=Number(value.toFixed(GLYPH_DECIMAL_PLACES));
  return rounded===0?0:rounded;
}

function quantizeGlyphNumber(value){
  const quantized=Math.round(compactGlyphNumber(value)*GLYPH_STORAGE_SCALE);
  if(!Number.isSafeInteger(quantized)) throw new TypeError('Ein Zeichen-Wert liegt außerhalb des speicherbaren Bereichs.');
  return quantized;
}

function pointDistanceToSegment(point,start,end){
  const dx=end[0]-start[0];
  const dy=end[1]-start[1];
  const dp=(end[2]-start[2])*25;
  const px=point[0]-start[0];
  const py=point[1]-start[1];
  const pp=(point[2]-start[2])*25;
  if(dx===0&&dy===0){
    return Math.hypot(px,py,pp);
  }
  const t=Math.max(0,Math.min(1,(px*dx+py*dy+pp*dp)/(dx*dx+dy*dy+dp*dp)));
  return Math.hypot(px-t*dx,py-t*dy,pp-t*dp);
}

function simplifyStrokePoints(points){
  if(points.length<=2) return points;
  const keep=new Uint8Array(points.length);
  keep[0]=1;
  keep[points.length-1]=1;
  const stack=[[0,points.length-1]];
  while(stack.length){
    const [start,end]=stack.pop();
    let maxDistance=0;
    let split=-1;
    const startPoint=points[start];
    const endPoint=points[end];
    for(let index=start+1;index<end;index++){
      const distance=pointDistanceToSegment(points[index],startPoint,endPoint);
      if(distance>maxDistance){
        maxDistance=distance;
        split=index;
      }
    }
    if(split>=0&&maxDistance>GLYPH_SIMPLIFY_TOLERANCE){
      keep[split]=1;
      stack.push([start,split],[split,end]);
    }
  }
  return points.filter((_,index)=>keep[index]);
}

function writeUnsignedVarint(bytes,value){
  if(!Number.isSafeInteger(value)||value<0) throw new TypeError('Ein Zeichen-Wert kann nicht kompakt gespeichert werden.');
  while(value>=128){
    bytes.push((value%128)|128);
    value=Math.floor(value/128);
  }
  bytes.push(value);
}

function writeSignedVarint(bytes,value){
  const encoded=value>=0?value*2:-value*2-1;
  writeUnsignedVarint(bytes,encoded);
}

function readUnsignedVarint(bytes,state){
  let value=0;
  let factor=1;
  for(let index=0;index<8;index++){
    if(state.offset>=bytes.length) throw new TypeError('Der komprimierte Zeichen-Datensatz ist unvollständig.');
    const byte=bytes[state.offset++];
    value+=(byte&0x7f)*factor;
    if(!Number.isSafeInteger(value)) throw new TypeError('Der komprimierte Zeichen-Datensatz enthält einen ungültigen Wert.');
    if((byte&0x80)===0){
      if(index>0&&byte===0) throw new TypeError('Der komprimierte Zeichen-Datensatz enthält einen nicht kanonischen Wert.');
      return value;
    }
    factor*=128;
  }
  throw new TypeError('Der komprimierte Zeichen-Datensatz enthält einen zu großen Wert.');
}

function readSignedVarint(bytes,state){
  const value=readUnsignedVarint(bytes,state);
  return value%2===0?value/2:-(value+1)/2;
}

function encodeBase64Url(bytes){
  let encoded='';
  for(let index=0;index<bytes.length;index+=3){
    const first=bytes[index];
    const hasSecond=index+1<bytes.length;
    const hasThird=index+2<bytes.length;
    const second=hasSecond?bytes[index+1]:0;
    const third=hasThird?bytes[index+2]:0;
    encoded+=BASE64URL_ALPHABET[first>>2];
    encoded+=BASE64URL_ALPHABET[((first&3)<<4)|(second>>4)];
    if(hasSecond) encoded+=BASE64URL_ALPHABET[((second&15)<<2)|(third>>6)];
    if(hasThird) encoded+=BASE64URL_ALPHABET[third&63];
  }
  return encoded;
}

function decodeBase64Url(encoded){
  if(!/^[A-Za-z0-9_-]*$/.test(encoded)||encoded.length%4===1) {
    throw new TypeError('Der komprimierte Zeichen-Datensatz enthält ungültige Daten.');
  }
  const bytes=[];
  let buffer=0;
  let bits=0;
  for(const character of encoded){
    buffer=(buffer<<6)|BASE64URL_ALPHABET.indexOf(character);
    bits+=6;
    if(bits>=8){
      bits-=8;
      bytes.push((buffer>>bits)&0xff);
      buffer&=(1<<bits)-1;
    }
  }
  if(bits&&buffer!==0) throw new TypeError('Der komprimierte Zeichen-Datensatz ist nicht kanonisch.');
  return bytes;
}

function encodeDeltaGlyphVariants(packed){
  const bytes=[];
  writeUnsignedVarint(bytes,packed.length);
  for(const [advance,strokes] of packed){
    writeSignedVarint(bytes,quantizeGlyphNumber(advance));
    writeUnsignedVarint(bytes,strokes.length);
    for(const stroke of strokes){
      const simplifiedStroke=simplifyStrokePoints(stroke);
      writeUnsignedVarint(bytes,simplifiedStroke.length);
      let previous=[0,0,0];
      for(const point of simplifiedStroke){
        const current=point.map(quantizeGlyphNumber);
        for(let axis=0;axis<3;axis++) writeSignedVarint(bytes,current[axis]-previous[axis]);
        previous=current;
      }
    }
  }
  return encodeBase64Url(bytes);
}

function decodeDeltaGlyphVariants(encoded){
  const bytes=decodeBase64Url(encoded);
  const state={offset:0};
  const variantCount=readUnsignedVarint(bytes,state);
  if(variantCount>bytes.length) throw new TypeError('Der komprimierte Zeichen-Datensatz enthält zu viele Varianten.');
  const variants=[];
  for(let variantIndex=0;variantIndex<variantCount;variantIndex++){
    const advance=readSignedVarint(bytes,state)/GLYPH_STORAGE_SCALE;
    const strokeCount=readUnsignedVarint(bytes,state);
    if(strokeCount>bytes.length-state.offset) throw new TypeError('Der komprimierte Zeichen-Datensatz enthält zu viele Striche.');
    const strokes=[];
    for(let strokeIndex=0;strokeIndex<strokeCount;strokeIndex++){
      const pointCount=readUnsignedVarint(bytes,state);
      if(pointCount>Math.floor((bytes.length-state.offset)/3)) {
        throw new TypeError('Der komprimierte Zeichen-Datensatz enthält zu viele Punkte.');
      }
      const stroke=[];
      let previous=[0,0,0];
      for(let pointIndex=0;pointIndex<pointCount;pointIndex++){
        const current=previous.map((value,axis)=>value+readSignedVarint(bytes,state));
        if(!current.every(Number.isSafeInteger)) {
          throw new TypeError('Der komprimierte Zeichen-Datensatz enthält ungültige Koordinaten.');
        }
        stroke.push({
          x:current[0]/GLYPH_STORAGE_SCALE,
          y:current[1]/GLYPH_STORAGE_SCALE,
          p:current[2]/GLYPH_STORAGE_SCALE
        });
        previous=current;
      }
      strokes.push(stroke);
    }
    variants.push({aw:advance,strokes});
  }
  if(state.offset!==bytes.length) throw new TypeError('Der komprimierte Zeichen-Datensatz enthält überzählige Daten.');
  return variants;
}

export function encodeGlyphKey(character){
  if(typeof character!=='string'||!character.length) throw new TypeError('Ein Zeichen-Schlüssel darf nicht leer sein.');
  return Array.from(character,part=>part.codePointAt(0).toString(16)).join('_');
}

export function decodeGlyphKey(encoded){
  if(typeof encoded!=='string'||!GLYPH_KEY_PATTERN.test(encoded)) throw new TypeError('Der Firebase-Zeichen-Schlüssel ist ungültig.');
  const points=encoded.split('_').map(part=>parseInt(part,16));
  if(points.some(point=>point>0x10ffff||(point>=0xd800&&point<=0xdfff))) throw new TypeError('Der Firebase-Zeichen-Schlüssel enthält einen ungültigen Unicode-Codepunkt.');
  return String.fromCodePoint(...points);
}

export function encodeGlyphVariants(variants){
  if(!Array.isArray(variants)) throw new TypeError('Zeichen-Varianten müssen als Liste vorliegen.');
  const packed=variants.map(variant=>{
    if(!variant||!Number.isFinite(variant.aw)||!Array.isArray(variant.strokes)) throw new TypeError('Eine Zeichen-Variante ist ungültig.');
    const strokes=variant.strokes.map(stroke=>{
      if(!Array.isArray(stroke)) throw new TypeError('Ein Zeichen-Strich ist ungültig.');
      return stroke.map(point=>{
        if(!point||!Number.isFinite(point.x)||!Number.isFinite(point.y)||!Number.isFinite(point.p)) throw new TypeError('Ein Zeichen-Punkt ist ungültig.');
        return [
          compactGlyphNumber(point.x),
          compactGlyphNumber(point.y),
          compactGlyphNumber(point.p)
        ];
      });
    });
    return [compactGlyphNumber(variant.aw),strokes];
  });
  const jsonRecord=GLYPH_RECORD_PREFIX+JSON.stringify([GLYPH_RECORD_VERSION,packed]);
  const deltaRecord=DELTA_GLYPH_RECORD_PREFIX+encodeDeltaGlyphVariants(packed);
  return deltaRecord.length<jsonRecord.length?deltaRecord:jsonRecord;
}

export function decodeGlyphVariants(record){
  if(typeof record!=='string'||record.length>MAX_GLYPH_RECORD_LENGTH) {
    throw new TypeError('Das gespeicherte Zeichenformat wird nicht unterstützt.');
  }
  if(record.startsWith(DELTA_GLYPH_RECORD_PREFIX)) return decodeDeltaGlyphVariants(record.slice(DELTA_GLYPH_RECORD_PREFIX.length));
  if(!record.startsWith(GLYPH_RECORD_PREFIX)) throw new TypeError('Das gespeicherte Zeichenformat wird nicht unterstützt.');
  const [version,packed]=JSON.parse(record.slice(GLYPH_RECORD_PREFIX.length));
  if(version!==GLYPH_RECORD_VERSION||!Array.isArray(packed)) throw new TypeError('Die gespeicherte Zeichen-Version ist ungültig.');
  return packed.map(variant=>{
    if(!Array.isArray(variant)||variant.length!==2||!Number.isFinite(variant[0])||!Array.isArray(variant[1])) throw new TypeError('Eine gespeicherte Zeichen-Variante ist ungültig.');
    const strokes=variant[1].map(stroke=>{
      if(!Array.isArray(stroke)) throw new TypeError('Ein gespeicherter Zeichen-Strich ist ungültig.');
      return stroke.map(point=>{
        if(!Array.isArray(point)||point.length!==3||!point.every(Number.isFinite)) throw new TypeError('Ein gespeicherter Zeichen-Punkt ist ungültig.');
        return {x:point[0],y:point[1],p:point[2]};
      });
    });
    return {aw:variant[0],strokes};
  });
}
