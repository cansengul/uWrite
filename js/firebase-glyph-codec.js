const GLYPH_RECORD_VERSION = 1;
const GLYPH_RECORD_PREFIX = 'g1:';
const GLYPH_KEY_PATTERN = /^(?:[0-9a-f]{1,6})(?:_[0-9a-f]{1,6})*$/;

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
        return [point.x,point.y,point.p];
      });
    });
    return [variant.aw,strokes];
  });
  return GLYPH_RECORD_PREFIX+JSON.stringify([GLYPH_RECORD_VERSION,packed]);
}

export function decodeGlyphVariants(record){
  if(typeof record!=='string'||!record.startsWith(GLYPH_RECORD_PREFIX)) throw new TypeError('Das gespeicherte Zeichenformat wird nicht unterstützt.');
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
