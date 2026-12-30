// Glyph geometry, storage model, recording, and rendering engine.
import {createExportFilename,tryShareBlob} from './export-share.js';
import {buildInkStroke,groupInkRuns,inkStrokeWidth,straightInkStroke,traceInkRun,transformInkStroke} from './ink.js';
import {PAPER_LAYOUT} from './page-model.js';
import {PX_PER_STROKE_FACTOR} from './pens.js';
import {layoutPaperMath,parsePaperMath} from './paper-math.js';
import {paginateSemanticLines,parseHandwritingBlocks} from './semantic-layout.js';

// ═══════════════════════════════════════════════════════════
// RNG
// ═══════════════════════════════════════════════════════════
class RNG {
  constructor(seed=42){this.s=(seed||1)>>>0}
  next(){let x=this.s;x^=x<<13;x^=x>>17;x^=x<<5;this.s=x>>>0;return(x>>>0)/0xFFFFFFFF}
  range(a,b){return a+this.next()*(b-a)}
  gauss(m=0,sd=1){
    const u1=Math.max(1e-10,this.next()),u2=this.next();
    return m+Math.sqrt(-2*Math.log(u1))*Math.cos(2*Math.PI*u2)*sd;
  }
}
const REALISTIC_VARIANT_COUNT=32;

// ═══════════════════════════════════════════════════════════
// NORMALIZER
// ═══════════════════════════════════════════════════════════
const N = {
  W:100, H:150, BL:108,
  CAP:22, XH:68, DESC:132,

  // ch: the character being recorded (optional). Used for descender-aware normalization.
  normalize(strokes, ch){
    const all=strokes.flat();
    if(!all.length) return strokes;
    let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
    for(const p of all){
      if(p.x<x0)x0=p.x; if(p.y<y0)y0=p.y;
      if(p.x>x1)x1=p.x; if(p.y>y1)y1=p.y;
    }
    const rw=x1-x0, rh=y1-y0;

    // ── Proportional y-mapping ──────────────────────────────────────────────
    // sy converts raw canvas pixels (canvas assumed 380px tall) to N-units.
    // Guide lines on the canvas are drawn at N.CAP/XH/BL/DESC * (h/N.H) pixels,
    // so multiplying by sy maps them back to exactly N.CAP / N.XH / N.BL / N.DESC.
    // This means: wherever you draw on the scan canvas is exactly where the glyph
    // renders in the line — baseline guide → baseline, descender zone → below baseline.
    const sy=this.H/380;

    // Tiny dot / very small mark: preserve drawn y-position, center x
    if(rw<14&&rh<14){
      const avgP=all.reduce((s,p)=>s+(p.p??0.5),0)/all.length;
      const avgY=all.reduce((s,p)=>s+p.y,0)/all.length;
      return strokes.map(()=>[
        {x:this.W/2, y:avgY*sy, p:avgP},
        {x:this.W/2, y:avgY*sy, p:avgP}
      ]);
    }

    // Very narrow glyphs (i, l, |, :, etc.): center x to suppress drawing-noise amplification
    if(rw<25){
      return strokes.map(s=>s.map(p=>({
        x:this.W/2, y:p.y*sy, p:p.p??0.5
      })));
    }

    // ── X-scale per character class ─────────────────────────────────────────
    // Y is always proportional. X is scaled so glyphs have natural widths.
    const isUpper = ch&&((ch>='A'&&ch<='Z')||'ÄÖÜ'.includes(ch));
    const isDigit = ch&&ch>='0'&&ch<='9';
    const isLower = ch&&((ch>='a'&&ch<='z')||'äöüß'.includes(ch));
    const isWide  = ch&&'mw'.includes(ch);

    let xFrac;
    if(isUpper||isDigit) xFrac=0.85;
    else if(isWide)      xFrac=0.72;
    else if(isLower)     xFrac=0.60;
    else                 xFrac=0.72; // punctuation, symbols, custom chars

    // Cap scX so inherently narrow glyphs (1, I, 7, …) aren't amplified.
    // A narrow "1" might be only 30 px wide; without the cap scX = 85/30 ≈ 2.8×
    // which turns the tiniest drawing tilt into an obvious skew.
    // sy × 2.5 allows up to 2.5× horizontal widening relative to natural proportions;
    // wide glyphs still use xFrac because that's smaller.
    const scX=Math.min((this.W*xFrac)/rw, sy*2.5);
    const sw=rw*scX;
    const ox=(this.W-sw)/2;

    return strokes.map(s=>s.map(p=>({
      x:(p.x-x0)*scX+ox,
      y:p.y*sy,  // proportional: scan position = render position
      p:p.p??0.5
    })));
  },
  advance(norm){
    const all=norm.flat();
    if(!all.length) return 60;
    const mx=Math.max(...all.map(p=>p.x));
    const mn=Math.min(...all.map(p=>p.x));
    return (mx-mn)+16;
  }
};

// ═══════════════════════════════════════════════════════════
// ZONE SCALE
// For lowercase letters the normalization now embeds the zone
// scaling into the x-coordinates, so rendering uses zs=1.0.
// Descenders (gjpqy) keep their old proportional path and zs.
// ═══════════════════════════════════════════════════════════
// All characters now use proportional y-normalization (scan position = render position),
// so no per-character scale adjustment is needed. Always return 1.0.
function getZoneScale(ch){ return 1.0; }

// x-scale factor used inside N.normalize() for non-descender lowercase letters.
// This makes the normalized x-coordinates already carry the zone width so that
// rendering with zs=1.0 produces the correct advance width.
function _getLowerXScale(ch){
  if('bdfhiklt'.includes(ch)||ch==='ß') return 0.75; // ascenders
  if('äöü'.includes(ch)) return 0.68;
  return 0.60; // regular x-height lowercase
}

// Parses a glyph JSON string that may be in the old format ({ch:variants})
// or the new versioned format ({_v:2, g:{ch:variants}}), and always returns
// the plain glyph object {ch:variants}. Used throughout the Firebase sync logic.
function _parseGlyphs(str){
  if(!str) return {};
  try{
    const d=JSON.parse(str);
    if(d&&typeof d==='object'&&d._v===2&&d.g) return d.g;
    return d||{};
  }catch(_){ return {}; }
}

// Returns a canonical JSON string of just the glyph data (no version wrapper)
// for equality comparisons between local and cloud.
function _glyphsJSON(){ return JSON.stringify(store.g||{}); }

// ═══════════════════════════════════════════════════════════
// GUIDE LINES
// ═══════════════════════════════════════════════════════════
function drawGuides(ctx, w, h){
  const sy = h / N.H;
  const guides = [
    { y: N.CAP  * sy, color:'rgba(0,122,255,0.60)',   dash:[5,4] },
    { y: N.XH   * sy, color:'rgba(52,199,89,0.65)',   dash:[4,3] },
    { y: N.BL   * sy, color:'rgba(255,59,48,0.70)',   dash:[]    },
    { y: N.DESC * sy, color:'rgba(175,82,222,0.45)',  dash:[3,5] },
  ];
  ctx.save();
  for(const g of guides){
    ctx.strokeStyle=g.color;ctx.lineWidth=1;ctx.setLineDash(g.dash);
    ctx.beginPath();ctx.moveTo(0,g.y);ctx.lineTo(w,g.y);ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();
}

// ═══════════════════════════════════════════════════════════
// GLYPH STORE
// ═══════════════════════════════════════════════════════════
const _MID_LINE_CHARS = '-–—+×÷=~·•';

class GlyphStore {
  constructor(){this.g={};this.revision=0}
  add(ch,strokes){
    const n=N.normalize(strokes,ch);
    if(!this.g[ch]) this.g[ch]=[];
    this.g[ch].push({strokes:n,aw:N.advance(n)});
    this.revision++;
  }
  get(ch){return this.g[ch]||null}
  has(ch){return !!(this.g[ch]&&this.g[ch].length)}
  count(){return Object.keys(this.g).length}
  del(ch,i){if(!this.g[ch])return;this.g[ch].splice(i,1);if(!this.g[ch].length)delete this.g[ch];this.revision++}
  toJSON(){return JSON.stringify({_v:2,g:this.g})}
  fromJSON(s){
    const d=JSON.parse(s);
    let incoming;
    if(d&&typeof d==='object'&&d._v===2){
      incoming=d.g||{};
      this._needsMigration=false;
    } else {
      // Legacy format (v1): glyph object stored directly.
      incoming=d||{};
      this._needsMigration=true;
    }
    // Merge strategy: never throw away local variants.
    // For each character keep whichever side has MORE variants.
    // This means Firebase / IndexedDB can never silently overwrite locally-added
    // variants that haven't been uploaded yet.
    const existing=this.g||{};
    const merged={};
    const allKeys=new Set([...Object.keys(incoming),...Object.keys(existing)]);
    for(const ch of allKeys){
      const inc=incoming[ch]||[];
      const loc=existing[ch]||[];
      merged[ch]=loc.length>=inc.length?loc:inc;
    }
    this.g=merged;
    this._migrateMidLine();
    this.revision++;
  }
  // One-time migration: mid-line chars that were stored with old bounding-box
  // normalization have all stroke y-values ≥ N.BL (≈108). Shift them to the
  // correct mid-line position (≈88 N-units) so existing glyphs render correctly
  // without requiring a re-scan.
  _migrateMidLine(){
    const target = (N.BL + N.XH) / 2; // 88 N-units
    for(const ch of _MID_LINE_CHARS){
      const variants = this.g[ch];
      if(!variants) continue;
      for(const v of variants){
        const allY = v.strokes.flat().map(p=>p.y);
        if(!allY.length) continue;
        const medY = allY.reduce((a,b)=>a+b,0)/allY.length;
        // Old normalization collapses the dash to y ≈ N.BL (108).
        // If median y is within 8 N-units of baseline, it's the old layout.
        if(medY >= N.BL - 8){
          const shift = target - N.BL; // -20
          v.strokes = v.strokes.map(s=>s.map(p=>({...p, y:p.y+shift})));
        }
      }
    }
  }
}

// ═══════════════════════════════════════════════════════════
// STROKE RECORDER
// ═══════════════════════════════════════════════════════════
class Recorder {
  constructor(id){
    this.cv=document.getElementById(id);
    this.ctx=this.cv.getContext('2d');
    this.strokes=[];this.cur=null;this.dn=false;
    this.cv.style.touchAction='none';
    this.cv.addEventListener('pointerdown',e=>this._dn(e));
    this.cv.addEventListener('pointermove',e=>this._mv(e));
    this.cv.addEventListener('pointerup',e=>this._up(e));
    this.cv.addEventListener('pointercancel',e=>this._up(e));
    drawGuides(this.ctx, this.cv.width, this.cv.height);
  }
  _pos(e){
    const r=this.cv.getBoundingClientRect();
    return{x:(e.clientX-r.left)*(this.cv.width/r.width),
           y:(e.clientY-r.top )*(this.cv.height/r.height),
           p:e.pressure>0?e.pressure:0.5};
  }
  _dn(e){
    if(e.pointerType==='touch' && !_allowFinger && (_hasPen || _fingerPrefSet)) return;
    e.preventDefault();this.dn=true;
    try{this.cv.setPointerCapture(e.pointerId);}catch(_){}
    const pw=parseFloat(document.getElementById('ps').value);
    this.ctx.strokeStyle='#000000';this.ctx.lineWidth=pw;
    this.ctx.lineJoin='round';this.ctx.lineCap='round';
    const p=this._pos(e);this.cur=[p];
    this.ctx.beginPath();this.ctx.moveTo(p.x,p.y);
    document.getElementById('rec-hint').classList.add('gone');
  }
  _mv(e){
    if(!this.dn)return;
    if(e.pointerType==='touch' && !_allowFinger && (_hasPen || _fingerPrefSet)) return;
    e.preventDefault();
    const p=this._pos(e);this.cur.push(p);
    const n=this.cur.length;
    if(n>=2){
      const a=this.cur[n-2],b=this.cur[n-1];
      const mx=(a.x+b.x)/2,my=(a.y+b.y)/2;
      const pw=parseFloat(document.getElementById('ps').value);
      this.ctx.lineWidth=0.8+b.p*pw;
      this.ctx.quadraticCurveTo(a.x,a.y,mx,my);
      this.ctx.stroke();this.ctx.beginPath();this.ctx.moveTo(mx,my);
    }
  }
  _up(e){
    if(!this.dn)return;this.dn=false;
    if(this.cur&&this.cur.length>=1)this.strokes.push([...this.cur]);
    this.cur=null;
  }
  getData(){return JSON.parse(JSON.stringify(this.strokes))}
  clear(){
    this.ctx.clearRect(0,0,this.cv.width,this.cv.height);
    drawGuides(this.ctx, this.cv.width, this.cv.height);
    this.strokes=[];
    document.getElementById('rec-hint').classList.remove('gone');
  }
}

// ═══════════════════════════════════════════════════════════
// RENDER ENGINE
// ═══════════════════════════════════════════════════════════
class RenderEngine {
  constructor(store){
    this.store=store;
    this.rng=new RNG(42);this.lastUsed={};
    this.wordMap=[];
    this.lastRenderSignature=null;
    this.lastRenderPages=[];
    this.lastInkLayoutSignature=null;
    this.layoutCache=null;
    this.advanceCache=new Map();
    this.advanceCacheFontSize=null;
    this.advanceCacheSpacing=null;
    this.advanceCacheRevision=null;
    this.glyphInkCache=new WeakMap();
    this.realisticVariantCache=new WeakMap();
    this.renderEpoch=0;
    this.cfg={
      fontSize:52,lineHeight:1.6,
      letterSpacing:0.70,wordSpacing:2.0,
      marginL:72,marginT:66,marginR:32,marginB:60,
      jitter:0,sideMarginVariation:0,inkColor:'#000000',conn:'none',strokeWidth:1.0,alignBaseline:false,
      pen:{type:'ballpoint',pressure:0,sharpness:0,stabilization:0.35}
    };
  }

  get sc(){return this.cfg.fontSize/N.H}

  calculateMaxFontSize(text='', page=null, linePitchPx=0){
    const normalizedText=String(text||'');
    let maxSpan=N.DESC-N.CAP;
    for(const ch of new Set(normalizedText)){
      const variants=this.store.get(ch);
      if(!variants) continue;
      for(const variant of variants){
        const points=(variant.strokes||[]).flat();
        if(!points.length) continue;
        const ys=points.map(point=>point.y);
        maxSpan=Math.max(maxSpan,Math.max(...ys)-Math.min(...ys));
      }
    }
    maxSpan=Math.max(1,maxSpan);
    if(!page) return 96;
    const formatScale=Math.max(.7,Math.min(1.15,(page.widthPt||455)/455));
    const base=PAPER_LAYOUT.fontMax[page.templateKind]||PAPER_LAYOUT.fontMax.blank;
    const glyphScale=Math.max(.85,Math.min(1.05,(N.DESC-N.CAP)/Math.max(N.DESC-N.CAP,maxSpan)));
    return Math.max(12,Math.min(96,Math.floor(base*formatScale*glyphScale)));
  }

  _adv(ch){
    if(this.advanceCacheFontSize!==this.cfg.fontSize||
       this.advanceCacheSpacing!==this.cfg.letterSpacing||
       this.advanceCacheRevision!==this.store.revision){
      this.advanceCache.clear();
      this.advanceCacheFontSize=this.cfg.fontSize;
      this.advanceCacheSpacing=this.cfg.letterSpacing;
      this.advanceCacheRevision=this.store.revision;
    }
    if(this.advanceCache.has(ch))return this.advanceCache.get(ch);
    const zs=getZoneScale(ch);
    const vs=this.store.get(ch);
    if(!vs){
      const advance=this.cfg.fontSize*0.65*zs;
      this.advanceCache.set(ch,advance);
      return advance;
    }
    const avg=vs.reduce((s,v)=>s+v.aw,0)/vs.length;
    let adv=avg*this.sc*this.cfg.letterSpacing*zs;
    // Floor: advance must cover the glyph's visual width regardless of letterSpacing.
    // For descenders (g,j,p,q,y) we use the full aw (avg) because their left margin (ox)
    // is small, so avg-16 can leave the cursor behind the rightmost stroke of the glyph,
    // causing it to visually overlap the character that follows (or precedes after jitter).
    const isDesc = ch && 'gjpqy'.includes(ch);
    const visualW = isDesc ? avg*this.sc*zs : (avg-16)*this.sc*zs;
    if(adv<visualW) adv=visualW;
    // Extra floor for narrow centered letters (i, l…): their stored aw≈16 after centering,
    // giving a visual width of 0. Use a fixed minimum that does NOT scale with letterSpacing.
    if('ijl!|'.includes(ch)) adv=Math.max(adv,this.cfg.fontSize*0.22);
    this.advanceCache.set(ch,adv);
    return adv;
  }

  _measureWord(w){let s=0;for(const c of w)s+=this._adv(c);return s}

  planMath(text){
    const capHeight=(N.BL-N.CAP)/N.H*this.cfg.fontSize;
    return parsePaperMath(text).map(block=>{
      if(block.type!=='math'||!block.expression)return block;
      return{
        ...block,
        layout:layoutPaperMath(block.expression,{
          lineHeight:capHeight,
          measureText:(value,scale)=>this._measureWord(value)*scale
        })
      };
    });
  }

  _pick(ch){
    const vs=this.store.get(ch);
    if(!vs)return null;
    if(vs.length===1){
      if(this.cfg.jitter<=0)return vs[0];
      let index=Math.min(REALISTIC_VARIANT_COUNT-1,Math.floor(this.rng.next()*REALISTIC_VARIANT_COUNT));
      if(index===this.lastUsed[ch])index=(index+1)%REALISTIC_VARIANT_COUNT;
      this.lastUsed[ch]=index;
      return this._realisticVariant(vs[0],index);
    }
    const last=this.lastUsed[ch]??-1;
    const wts=vs.map((_,i)=>i===last?0.04:Math.exp(-i*0.4));
    const tot=wts.reduce((a,b)=>a+b,0);
    let r=this.rng.next()*tot,acc=0;
    for(let i=0;i<vs.length;i++){acc+=wts[i];if(r<=acc){this.lastUsed[ch]=i;return vs[i];}}
    return vs[0];
  }

  _realisticVariant(glyph,index){
    const strength=Math.min(3,Math.max(0,this.cfg.jitter));
    let cached=this.realisticVariantCache.get(glyph);
    if(cached?.revision!==this.store.revision||cached.strength!==strength){
      cached={revision:this.store.revision,strength,variants:new Array(REALISTIC_VARIANT_COUNT)};
      this.realisticVariantCache.set(glyph,cached);
    }
    if(!cached.variants[index]){
      cached.variants[index]=this._createRealisticVariant(glyph,index,Math.min(1.5,Math.sqrt(strength)));
    }
    return cached.variants[index];
  }

  _createRealisticVariant(glyph,variantIndex,variationScale){
    let glyphSeed=2166136261;
    let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
    for(const stroke of glyph.strokes){
      glyphSeed=Math.imul(glyphSeed^stroke.length,16777619);
      for(const point of stroke){
        glyphSeed=Math.imul(glyphSeed^Math.round(point.x*16),16777619);
        glyphSeed=Math.imul(glyphSeed^Math.round(point.y*16),16777619);
        minX=Math.min(minX,point.x);
        minY=Math.min(minY,point.y);
        maxX=Math.max(maxX,point.x);
        maxY=Math.max(maxY,point.y);
      }
    }
    glyphSeed>>>=0;
    const shapeRng=new RNG(glyphSeed^Math.imul(variantIndex+1,83492791));
    const widthScale=1+shapeRng.range(-0.16,0.16)*variationScale;
    const heightScale=1+shapeRng.range(-0.10,0.10)*variationScale;
    const slant=shapeRng.range(-0.15,0.15)*variationScale;
    const glyphWidth=Number.isFinite(minX)?Math.max(1,maxX-minX):N.W;
    const glyphHeight=Number.isFinite(minY)?Math.max(1,maxY-minY):N.H;
    return {
      aw:glyph.aw,
      strokes:glyph.strokes.map((stroke,strokeIndex)=>{
        const rng=new RNG(
          glyphSeed^Math.imul(variantIndex+1,73856093)^Math.imul(strokeIndex+1,19349663)
        );
        const phaseX=rng.range(0,Math.PI*2);
        const phaseY=rng.range(0,Math.PI*2);
        const amplitudeX=rng.range(0.06,0.12)*glyphWidth*variationScale;
        const amplitudeY=rng.range(0.03,0.06)*glyphHeight*variationScale;
        const strokeSlant=rng.range(-0.035,0.035)*variationScale;
        return stroke.map((point,pointIndex)=>{
          const progress=stroke.length>1?pointIndex/(stroke.length-1):0;
          const envelope=Math.sin(progress*Math.PI);
          const waveX=Math.sin(progress*Math.PI*2+phaseX)*0.65
            +Math.sin(progress*Math.PI*4+phaseX*0.73)*0.35;
          const waveY=Math.sin(progress*Math.PI*2+phaseY)*0.65
            +Math.sin(progress*Math.PI*4+phaseY*0.67)*0.35;
          const yFromBaseline=point.y-N.BL;
          return {
            ...point,
            x:Math.max(0,Math.min(100,50+(point.x-50)*widthScale+yFromBaseline*(slant+strokeSlant)+amplitudeX*envelope*waveX)),
            y:N.BL+yFromBaseline*heightScale
              +amplitudeY*envelope*waveY*Math.min(1,Math.abs(yFromBaseline)/20)
          };
        });
      })
    };
  }

  _jit(){
    const m=this.cfg.jitter;
    return{
      rot: this.cfg.alignBaseline?0:this.rng.gauss(0,0.8)*(Math.PI/180)*m,
      sx:  1+this.rng.gauss(0,0.012)*m,
      sy:  1+this.rng.gauss(0,0.014)*m,
      dy:  this.cfg.alignBaseline?0:this.rng.gauss(0,1.4)*m,
      dx:  this.rng.gauss(0,0.4)*m
    };
  }

  _sideMarginOffsets(lineIndex){
    const strength=Number.isFinite(this.cfg.sideMarginVariation)
      ?Math.max(0,Math.min(1,this.cfg.sideMarginVariation))
      :0;
    if(!strength)return {left:0,right:0};
    const limit=Math.min(2.4,this.cfg.fontSize*0.045)*strength;
    const rng=new RNG(420+lineIndex*7919);
    return {
      left:Math.max(-this.cfg.marginL,(rng.next()*2-1)*limit),
      right:Math.max(-this.cfg.marginR,(rng.next()*2-1)*limit)
    };
  }

  _lines(text){
    const lines=[];
    let nextLineIndex=0;
    const capHeight=(N.BL-N.CAP)/N.H*this.cfg.fontSize;
    const lineHeight=capHeight*this.cfg.lineHeight;
    const createLine=(block,blockStart)=>{
      const offsets=this._sideMarginOffsets(nextLineIndex++);
      const marginLeft=Math.max(0,this.cfg.marginL+offsets.left+block.indent*this.cfg.fontSize*.9);
      const line=[];
      line.marginLeft=marginLeft;
      line.marginRight=Math.max(0,this.cfg.marginR+offsets.right);
      line.maxWidth=Math.max(1,PAGE_W-line.marginLeft-line.marginRight);
      line.blockId=block.blockId;
      line.kind=block.kind;
      line.blockStart=blockStart;
      line.keepWithNext=blockStart&&block.keepWithNext;
      line.spaceBefore=blockStart?block.spaceBefore:0;
      line.extraAscent=0;
      line.extraDescent=0;
      return line;
    };
    for(const block of parseHandwritingBlocks(text)){
      let line=createLine(block,true),lw=0;
      const appendText=source=>{
        const words=source.split(/( +)/g);
        for(const word of words){
          if(!word)continue;
          if(/^ +$/.test(word)){
            const width=this.cfg.fontSize*0.32*this.cfg.wordSpacing*word.length;
            line.push({t:'sp',w:width});
            lw+=width;
            continue;
          }
          const width=this._measureWord(word);
          if(lw+width>line.maxWidth&&line.length>0){
            lines.push(line);
            line=createLine(block,false);
            lw=0;
          }
          line.push({t:'w',s:word,w:width});
          lw+=width;
        }
      };
      if(block.kind==='blank'){
        lines.push(line);
        continue;
      }
      const mathBlocks=this.planMath(block.text);
      for(const mathBlock of mathBlocks){
        if(mathBlock.type==='text'){
          appendText(mathBlock.value);
          continue;
        }
        if(!mathBlock.expression||!mathBlock.layout){
          appendText(mathBlock.source);
          continue;
        }
        const width=mathBlock.layout.width;
        if(lw+width>line.maxWidth&&line.length>0){
          lines.push(line);
          line=createLine(block,false);
          lw=0;
        }
        line.extraAscent=Math.max(line.extraAscent,mathBlock.layout.ascent-capHeight);
        line.extraDescent=Math.max(line.extraDescent,mathBlock.layout.descent-(lineHeight-capHeight));
        line.layoutHeight=lineHeight+line.extraAscent+line.extraDescent;
        line.push({t:'math',layout:mathBlock.layout,w:width,source:mathBlock.source});
        lw+=width;
      }
      if(mathBlocks.length===1&&mathBlocks[0].type==='math'&&mathBlocks[0].display&&
          line.length===1&&line[0].t==='math'&&line[0].w<=line.maxWidth){
        line.marginLeft+=Math.max(0,(line.maxWidth-line[0].w)/2);
        line.maxWidth=line[0].w;
      }
      if(line.length)lines.push(line);
    }
    return lines;
  }

  render(text){
    for(const unused of this.renderSteps(text)){}
  }

  *renderSteps(text,{preview=false}={}){
    const signature=JSON.stringify([text,this.cfg,PAGE_W,PAGE_H,this.store.revision]);
    const samePages=pagesData.length===this.lastRenderPages.length&&
      pagesData.every((page,index)=>page===this.lastRenderPages[index]);
    if(signature===this.lastRenderSignature&&samePages)return;
    const {inkColor,...layoutCfg}=this.cfg;
    const inkLayoutSignature=JSON.stringify([text,layoutCfg,PAGE_W,PAGE_H,this.store.revision]);
    const {jitter,strokeWidth,pen,conn,alignBaseline,...geometryCfg}=layoutCfg;
    const layoutSignature=JSON.stringify([text,geometryCfg,PAGE_W,PAGE_H,this.store.revision]);
    if(text&&samePages&&this.lastInkLayoutSignature===inkLayoutSignature){
      for(const page of pagesData){
        const ctx=page.inkCtx;
        ctx.save();
        ctx.setTransform(1,0,0,1,0,0);
        ctx.globalAlpha=1;
        ctx.globalCompositeOperation='source-in';
        ctx.fillStyle=inkColor;
        ctx.fillRect(0,0,PAGE_W,PAGE_H);
        ctx.restore();
      }
      this.lastRenderSignature=signature;
      return;
    }
    this.lastRenderSignature=null;
    this.lastInkLayoutSignature=null;
    const wordMap=[];
    this.rng=new RNG(42);
    this.lastUsed={};
    const renderRng=this.rng;
    const renderLastUsed=this.lastUsed;
    const renderEpoch=this.renderEpoch;
    let work=0;

    if(!text){
      ensurePages(1);
      pagesData.forEach(p=>p.inkCtx.clearRect(0,0,PAGE_W,PAGE_H));
      this.wordMap=wordMap;
      this.lastRenderSignature=signature;
      this.lastRenderPages=pagesData.slice();
      return;
    }

    const capH=(N.BL-N.CAP)/N.H*this.cfg.fontSize;
    const lineH=capH*this.cfg.lineHeight;
    if(!this.layoutCache||this.layoutCache.signature!==layoutSignature){
      const lines=this._lines(text);
      const usableH=PAGE_H-this.cfg.marginT-this.cfg.marginB;
      this.layoutCache={
        signature:layoutSignature,
        pages:paginateSemanticLines(lines,{lineHeight:lineH,usableHeight:usableH})
      };
    }
    const layoutPages=this.layoutCache.pages;

    ensurePages(Math.max(1,layoutPages.length));
    if(!layoutPages.length)pagesData[0].inkCtx.clearRect(0,0,PAGE_W,PAGE_H);
    const previewCanvas=preview?document.createElement('canvas'):null;
    if(previewCanvas){
      previewCanvas.width=PAGE_W;
      previewCanvas.height=PAGE_H;
    }

    for(let pg=0;pg<layoutPages.length;pg++){
      const pageCtx=pagesData[pg].inkCtx;
      const ctx=previewCanvas?previewCanvas.getContext('2d'):pageCtx;
      ctx.clearRect(0,0,PAGE_W,PAGE_H);
      const pageLines=layoutPages[pg];

      for(let li=0;li<pageLines.length;li++){
        let curX=pageLines[li].marginLeft;
        const baseY=this.cfg.marginT+capH+pageLines[li].yOffset+(pageLines[li].extraAscent||0);

        let prevG=null;
        for(const tok of pageLines[li]){
          if(tok.t==='sp'){curX+=tok.w;prevG=null;continue;}
          if(tok.t==='math'){
            this._drawMathLayout(tok.layout,curX,baseY,ctx);
            wordMap.push({
              page:pg,
              x:curX,
              y:baseY-tok.layout.ascent,
              w:tok.w,
              h:tok.layout.ascent+tok.layout.descent,
              text:tok.source
            });
            curX+=tok.w;
            prevG=null;
            continue;
          }

          const wordX=curX;
          for(const ch of tok.s){
            const glyph=this._pick(ch);
            if(!glyph){
              curX+=this.cfg.fontSize*0.5*getZoneScale(ch);
            }else{
              const jit=this._jit();
              if(prevG&&this.cfg.conn==='cursive'){
                this._drawConn(prevG,glyph,curX,baseY,ctx,ch);
              }
              this._drawGlyph(glyph,curX,baseY,jit,ctx,ch);
              prevG={glyph,x:curX,baseY,ch};
              const adv=this._adv(ch);
              curX+=Math.max(adv*0.4,adv+jit.dx);
            }
            if(++work%16===0){
              yield;
              if(this.renderEpoch!==renderEpoch)return;
              this.rng=renderRng;
              this.lastUsed=renderLastUsed;
            }
          }

          wordMap.push({
            page:pg,
            x:wordX,y:baseY-this.cfg.fontSize*0.95,
            w:curX-wordX,h:this.cfg.fontSize*1.15,
            text:tok.s
          });
        }
      }
      if(previewCanvas){
        pageCtx.clearRect(0,0,PAGE_W,PAGE_H);
        pageCtx.drawImage(previewCanvas,0,0);
        yield {page:pg};
        if(this.renderEpoch!==renderEpoch)return;
        this.rng=renderRng;
        this.lastUsed=renderLastUsed;
      }
    }
    this.wordMap=wordMap;
    this.lastRenderSignature=signature;
    this.lastRenderPages=pagesData.slice();
    this.lastInkLayoutSignature=inkLayoutSignature;
  }

  invalidateRenderedInk(){
    this.renderEpoch++;
    this.lastRenderSignature=null;
    this.lastInkLayoutSignature=null;
  }

  _drawMathLayout(layout,originX,baseY,ctx){
    for(const placement of layout.placements){
      let x=originX+placement.x;
      const placementBaseY=baseY+placement.baseline;
      for(const ch of placement.text){
        const glyph=this._pick(ch);
        if(!glyph){
          x+=this._adv(ch)*placement.scale;
          continue;
        }
        const jitter=this._jit();
        ctx.save();
        ctx.translate(x,placementBaseY);
        ctx.scale(placement.scale,placement.scale);
        this._drawGlyph(glyph,0,0,jitter,ctx,ch);
        ctx.restore();
        const advance=this._adv(ch);
        x+=Math.max(advance*.4,advance+jitter.dx)*placement.scale;
      }
    }

    ctx.save();
    ctx.strokeStyle=this.cfg.inkColor;
    ctx.lineCap='round';
    for(const rule of layout.rules){
      ctx.beginPath();
      ctx.moveTo(originX+rule.x1,baseY+rule.y1);
      ctx.lineTo(originX+rule.x2,baseY+rule.y2);
      ctx.lineWidth=rule.width*this.cfg.strokeWidth;
      ctx.stroke();
    }
    ctx.restore();
  }

  renderInBox(text,ctx,box){
    if(!text||!ctx||!box?.width||!box?.height)return;
    this.invalidateRenderedInk();
    const lines=[];
    for(const paragraph of String(text).split(/\n/)){
      const words=paragraph.trim().split(/\s+/).filter(Boolean);
      if(!words.length){lines.push([]);continue;}
      let line=[],lineWidth=0;
      for(const word of words){
        const width=this._measureWord(word);
        const space=line.length?this.cfg.fontSize*.32*this.cfg.wordSpacing:0;
        if(line.length&&lineWidth+space+width>box.width){lines.push(line);line=[];lineWidth=0;}
        if(line.length)lineWidth+=this.cfg.fontSize*.32*this.cfg.wordSpacing;
        line.push({text:word,width:this._measureWord(word)});
        lineWidth+=width;
      }
      lines.push(line);
    }

    const capHeight=(N.BL-N.CAP)/N.H*this.cfg.fontSize;
    const lineHeight=capHeight*this.cfg.lineHeight;
    const verticalOffset=box.verticalAlign==='middle'
      ? Math.max(0,(box.height-lines.length*lineHeight)/2)
      : 0;
    const previousRng=this.rng;
    const previousLastUsed=this.lastUsed;
    const missing=[...new Set([...String(text)].filter(char=>!/\s/.test(char)&&!this.store.has(char)))];
    this.rng=new RNG(42);
    this.lastUsed={};

    ctx.save();
    try{
      ctx.beginPath();
      ctx.rect(box.x,box.y,box.width,box.height);
      ctx.clip();
      ctx.translate(box.x,box.y+verticalOffset);
      for(let lineIndex=0;lineIndex<lines.length;lineIndex++){
        let x=0;
        const baseY=capHeight+lineIndex*lineHeight;
        let previousGlyph=null;
        for(let wordIndex=0;wordIndex<lines[lineIndex].length;wordIndex++){
          if(wordIndex)x+=this.cfg.fontSize*.32*this.cfg.wordSpacing;
          for(const ch of lines[lineIndex][wordIndex].text){
            const glyph=this._pick(ch);
            if(!glyph){x+=this.cfg.fontSize*.5*getZoneScale(ch);continue;}
            const jitter=this._jit();
            if(previousGlyph&&this.cfg.conn==='cursive')this._drawConn(previousGlyph,glyph,x,baseY,ctx,ch);
            this._drawGlyph(glyph,x,baseY,jitter,ctx,ch);
            previousGlyph={glyph,x,baseY,ch};
            const advance=this._adv(ch);
            x+=Math.max(advance*.4,advance+jitter.dx);
          }
        }
      }
    } finally {
      ctx.restore();
      this.rng=previousRng;
      this.lastUsed=previousLastUsed;
    }
    return missing;
  }

  _drawGlyph(gd,px,baseY,jit,ctx,ch){
    const zs=ch?getZoneScale(ch):1.0;
    const sc=this.sc*zs;
    const glyphScreenW=gd.aw*sc;
    const pivotX=px+glyphScreenW/2;
    const pivotY=baseY;

    ctx.save();
    // No clipping: glyphs render exactly where drawn on the scan canvas.
    // Proportional y-mapping already places each character at its correct position.
    ctx.translate(pivotX+jit.dx, pivotY+jit.dy);
    ctx.rotate(jit.rot);
    ctx.scale(jit.sx, jit.sy);
    ctx.translate(-pivotX, -pivotY);

    ctx.strokeStyle=this.cfg.inkColor;
    ctx.fillStyle=this.cfg.inkColor;
    ctx.lineJoin='round';ctx.lineCap='round';
    ctx.translate(px,baseY-N.BL*sc);
    ctx.scale(sc,sc);

    for(const entry of this._glyphInk(gd,sc)){
      if(entry.ink.dot){
        const {x,y,d}=entry.ink.dot;
        ctx.beginPath();ctx.arc(x,y,d/2,0,Math.PI*2);ctx.fill();
        continue;
      }
      entry.runs??=groupInkRuns(entry.ink,0.06);
      for(const run of entry.runs){
        ctx.lineWidth=run.width;
        if(typeof Path2D!=='undefined'){
          if(!run.path){run.path=new Path2D();traceInkRun(run.path,run);}
          ctx.stroke(run.path);
        }else{
          ctx.beginPath();
          traceInkRun(ctx,run);
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  // Ink geometry of one glyph in glyph units, cached until the glyph or the pen changes.
  _glyphInk(gd,sc){
    const pen=this.cfg.pen;
    const width=PX_PER_STROKE_FACTOR*this.cfg.strokeWidth/sc;
    const key=[this.store.revision,width,pen.type,pen.pressure,pen.sharpness,pen.stabilization].join();
    let cached=this.glyphInkCache.get(gd);
    if(cached?.key!==key){
      const strokes=[];
      for(const points of gd.strokes){
        const ink=buildInkStroke(points,{width,pen});
        if(ink)strokes.push({points,ink});
      }
      cached={key,strokes};
      this.glyphInkCache.set(gd,cached);
    }
    return cached.strokes;
  }

  _drawConn(prev,curr,nextX,baseY,ctx,ch){
    const sc=this.sc*(ch?getZoneScale(ch):1.0);
    const prevSc=this.sc*(prev.ch?getZoneScale(prev.ch):1.0);
    const pg=prev.glyph;
    const ls=pg.strokes[pg.strokes.length-1];
    const le=ls[ls.length-1];
    const ex=prev.x+le.x*prevSc, ey=prev.baseY+(le.y-N.BL)*prevSc;
    const ns=curr.strokes[0];
    const ne=ns[0];
    const sx=nextX+ne.x*sc, sy=baseY+(ne.y-N.BL)*sc;
    const dx=(sx-ex)*0.38;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(ex,ey);
    ctx.bezierCurveTo(ex+dx,ey,sx-dx,sy,sx,sy);
    ctx.strokeStyle=this.cfg.inkColor;
    ctx.globalAlpha=0.4;
    ctx.lineWidth=0.65;
    ctx.lineCap='round';
    ctx.stroke();
    ctx.restore();
  }

  eraseAt(px,py,pageIdx){
    window.flushPendingPreviewNow?.();
    const hits=this.wordMap.filter(w=>
      w.page===pageIdx&&px>=w.x&&px<=w.x+w.w&&py>=w.y&&py<=w.y+w.h
    );
    for(const hit of hits){
      pagesData[pageIdx].inkCtx.clearRect(hit.x-2,hit.y-2,hit.w+4,hit.h+4);
      this.wordMap.splice(this.wordMap.indexOf(hit),1);
    }
    if(hits.length)this.invalidateRenderedInk();
    return hits.length>0;
  }

  // Adds one glyph to the export plan using the same ink geometry as the preview.
  _appendGlyphPlan(glyph,originX,baseY,jitter,scale,page,plan,ch){
    const sc=this.sc*getZoneScale(ch);
    const glyphScale=sc*scale;
    const pivotX=originX+glyph.aw*glyphScale/2;
    const pivotY=baseY;
    const cos=Math.cos(jitter.rot),sin=Math.sin(jitter.rot);
    const place=(x,y)=>{
      const dx=(originX+x*glyphScale-pivotX)*jitter.sx;
      const dy=(baseY+(y-N.BL)*glyphScale-pivotY)*jitter.sy;
      return[
        pivotX+(dx*cos-dy*sin)+jitter.dx*scale,
        pivotY+(dx*sin+dy*cos)+jitter.dy*scale
      ];
    };
    for(const {points,ink} of this._glyphInk(glyph,sc)){
      const placed=transformInkStroke(ink,place,glyphScale);
      const source=ink.dot?points.slice(0,1):points;
      plan.push({
        page,
        pts:source.map(point=>{
          const [x,y]=place(point.x,point.y);
          return{x,y,p:point.p??0.5};
        }),
        lw:inkStrokeWidth(placed),
        ink:placed
      });
    }
  }

  _appendMathLayoutPlan(layout,originX,baseY,page,plan){
    for(const placement of layout.placements){
      let x=originX+placement.x;
      const placementBaseY=baseY+placement.baseline;
      for(const ch of placement.text){
        const glyph=this._pick(ch);
        if(!glyph){
          x+=this._adv(ch)*placement.scale;
          continue;
        }

        const jitter=this._jit();
        this._appendGlyphPlan(glyph,x,placementBaseY,jitter,placement.scale,page,plan,ch);
        const advance=this._adv(ch);
        x+=Math.max(advance*0.4,advance+jitter.dx)*placement.scale;
      }
    }

    for(const rule of layout.rules){
      const from={x:originX+rule.x1,y:baseY+rule.y1,p:0.5};
      const to={x:originX+rule.x2,y:baseY+rule.y2,p:0.5};
      const width=rule.width*this.cfg.strokeWidth;
      plan.push({page,pts:[from,to],lw:width,ink:straightInkStroke(from,to,width)});
    }
  }

  computeStrokePlan(text){
    if(!text) return [];
    this.rng=new RNG(42);
    this.lastUsed={};

    const lines=this._lines(text);
    const capH=(N.BL-N.CAP)/N.H*this.cfg.fontSize;
    const lineH=capH*this.cfg.lineHeight;
    const usableH=PAGE_H-this.cfg.marginT-this.cfg.marginB;
    const layoutPages=paginateSemanticLines(lines,{lineHeight:lineH,usableHeight:usableH});

    const plan=[];

    for(let pg=0;pg<layoutPages.length;pg++){
      const pageLines=layoutPages[pg];
      for(let li=0;li<pageLines.length;li++){
        let curX=pageLines[li].marginLeft;
        const baseY=this.cfg.marginT+capH+pageLines[li].yOffset+(pageLines[li].extraAscent||0);

        for(const tok of pageLines[li]){
          if(tok.t==='sp'){curX+=tok.w;continue;}
          if(tok.t==='math'){
            this._appendMathLayoutPlan(tok.layout,curX,baseY,pg,plan);
            curX+=tok.w;
            continue;
          }
          for(const ch of tok.s){
            const glyph=this._pick(ch);
            if(!glyph){curX+=this.cfg.fontSize*0.5*getZoneScale(ch);continue;}

            const jit=this._jit();
            this._appendGlyphPlan(glyph,curX,baseY,jit,1,pg,plan,ch);
            const advance=this._adv(ch);
            curX+=Math.max(advance*0.4,advance+jit.dx);
          }
        }
      }
    }
    return plan;
  }
}

export { GlyphStore, Recorder, RenderEngine };

// ═══════════════════════════════════════════════════════════
// MARKDOWN STRIPPER
// ═══════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════
// PAGE FORMATS (GoodNotes-style)
// ═══════════════════════════════════════════════════════════
// pt↔px helpers (1 pt = 96/72 px)
function ptToPx(pt){return Math.round(pt*96/72);}
function pxToPt(px){return Math.round(px*72/96);}
// Returns {w,h} in pt for the given orientation.
// GoodNotes Standard has a unique landscape size, others just swap portrait dims.
function getFmtPt(fmt,orientation){
  if(orientation==='landscape'){
    return {w:fmt.landW??fmt.portH, h:fmt.landH??fmt.portW};
  }
  return {w:fmt.portW, h:fmt.portH};
}

// ── CATMULL-ROM SMOOTH PATH ─────────────────────────────────
// Draws a smooth cubic spline through all points (passes exactly through
// every control point) — produces visually smoother strokes than midpoint-
// quadratic curves, especially when recorded points are sparse.
function _drawCatmullRom(ctx,xs,ys){
  if(!xs.length) return;
  ctx.moveTo(xs[0],ys[0]);
  if(xs.length===2){ctx.lineTo(xs[1],ys[1]);return;}
  const t=0.5;
  for(let i=0;i<xs.length-1;i++){
    const i0=Math.max(0,i-1), i3=Math.min(xs.length-1,i+2);
    const cp1x=xs[i]+(xs[i+1]-xs[i0])*t/3;
    const cp1y=ys[i]+(ys[i+1]-ys[i0])*t/3;
    const cp2x=xs[i+1]-(xs[i3]-xs[i])*t/3;
    const cp2y=ys[i+1]-(ys[i3]-ys[i])*t/3;
    ctx.bezierCurveTo(cp1x,cp1y,cp2x,cp2y,xs[i+1],ys[i+1]);
  }
}

// portW/portH = portrait dimensions in pt
// landW/landH = landscape dimensions in pt (optional; defaults to portH×portW)
// ═══════════════════════════════════════════════════════════
// GLYPH EXPORT
// ═══════════════════════════════════════════════════════════
async function exportGlyphs(){
  const data=JSON.stringify({v:1,glyphs:store.toJSON()},null,2);
  const blob=new Blob([data],{type:'application/json'});
  const filename=createExportFilename('zeichen-backup','json');
  if(typeof navigator.share==='function'){
    const shared=await tryShareBlob(blob,filename,'application/json');
    if(shared==='shared'||shared==='cancelled'){
      if(shared==='shared') showToast('Zeichen exportiert');
      return;
    }
  }
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download=filename;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),60000);
  showToast('Zeichen exportiert');
}

// ═══════════════════════════════════════════════════════════
// GLYPH IMPORT  –  with preview modal
// ═══════════════════════════════════════════════════════════
let importPreviewData = null;

function importGlyphs(event){
  const file=event.target.files[0];
  if(!file) return;
  const reader=new FileReader();
  reader.onload=e=>{
    try{
      const parsed=JSON.parse(e.target.result);
      // parsed.glyphs is a JSON string (from exportGlyphs), or parsed itself is the object
      // Support both old ({ch:variants}) and new ({_v:2,g:{ch:variants}}) export formats
      const glyphsStr = parsed.glyphs != null
        ? (typeof parsed.glyphs === 'string' ? parsed.glyphs : JSON.stringify(parsed.glyphs))
        : JSON.stringify(parsed);
      const glyphsObj = _parseGlyphs(glyphsStr);
      showImportPreview(glyphsObj);
    }catch(err){
      showToast('Fehler beim Importieren – ungültige Datei');
    }
  };
  reader.readAsText(file);
  event.target.value='';
}

function showImportPreview(glyphsObj){
  importPreviewData = glyphsObj;
  const chars = Object.keys(glyphsObj);

  document.getElementById('import-found-count').textContent = chars.length;

  const grid = document.getElementById('import-preview-grid');
  grid.innerHTML = '';

  chars.forEach(ch => {
    const variants = glyphsObj[ch];
    const hasLocal = store.has(ch);
    const varCount = Array.isArray(variants) ? variants.length : 0;

    const item = document.createElement('label');
    item.className = 'import-item selected';
    item.title = `${ch} – ${varCount} Variante${varCount!==1?'n':''}`;

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'import-cb';
    cb.value = ch;
    cb.checked = true;
    cb.addEventListener('change', () => {
      item.classList.toggle('selected', cb.checked);
    });

    const chLabel = document.createElement('div');
    chLabel.className = 'import-item-ch';
    chLabel.textContent = ch;

    const countLabel = document.createElement('div');
    countLabel.className = 'import-item-count';
    countLabel.textContent = varCount + '×';

    item.appendChild(cb);
    item.appendChild(chLabel);
    item.appendChild(countLabel);

    if(hasLocal){
      const existsLabel = document.createElement('div');
      existsLabel.className = 'import-item-exists';
      existsLabel.textContent = 'vorh.';
      item.appendChild(existsLabel);
    }

    grid.appendChild(item);
  });

  closeSettings();
  document.getElementById('import-modal').classList.add('open');
  if(window.lucide) lucide.createIcons();
}

function selectAllImport(val){
  document.querySelectorAll('.import-cb').forEach(cb=>{
    cb.checked=val;
    cb.closest('.import-item').classList.toggle('selected',val);
  });
}

function selectNonExistingImport(){
  document.querySelectorAll('.import-cb').forEach(cb=>{
    const ch = cb.value;
    const isNew = !store.has(ch);
    cb.checked = isNew;
    cb.closest('.import-item').classList.toggle('selected', isNew);
  });
}

async function doImport(){
  const selected=[...document.querySelectorAll('.import-cb:checked')].map(cb=>cb.value);
  if(!selected.length){showToast('Keine Zeichen ausgewählt');return;}

  // Merge only selected chars into store
  const existingObj = JSON.parse(store.toJSON());
  // existingObj is {_v:2, g:{ch:variants}} — add imported chars inside .g
  if(!existingObj.g) existingObj.g = {};
  selected.forEach(ch=>{
    existingObj.g[ch] = importPreviewData[ch];
  });
  store.fromJSON(JSON.stringify(existingObj));

  await persistProfile();
  _reconcileCustomChars();
  buildGrid(); buildCustomGrid(); refreshChar(); updateProg(); schedRender();
  if(window.fbUser && window.fbDb){
    await window.scheduleManualSync?.(selected);
  }
  closeImportModal();
  window.maybeShowRealisticWritePrompt?.();
  showToast(`${selected.length} Zeichen importiert ✓`);
}

function closeImportModal(){
  document.getElementById('import-modal').classList.remove('open');
  importPreviewData=null;
}


export const publicApi = {
  GlyphStore,
  RNG,
  Recorder,
  RenderEngine,
  _drawCatmullRom,
  _getLowerXScale,
  _glyphsJSON,
  _parseGlyphs,
  closeImportModal,
  doImport,
  drawGuides,
  exportGlyphs,
  getFmtPt,
  getZoneScale,
  importGlyphs,
  ptToPx,
  pxToPt,
  selectAllImport,
  selectNonExistingImport,
  showImportPreview,
};
Object.defineProperty(window, '_MID_LINE_CHARS', { configurable: true, get: () => _MID_LINE_CHARS });
Object.defineProperty(window, 'importPreviewData', { configurable: true, get: () => importPreviewData, set: value => { importPreviewData = value; } });
Object.defineProperty(window, 'N', { configurable: true, get: () => N });
