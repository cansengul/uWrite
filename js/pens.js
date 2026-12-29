// Pen models (ballpoint, fountain pen, brush pen) and their persisted settings.

const PX_PER_MM=96/25.4;
// The stroke factor used by the renderer: 1.0 equals 1.5 page pixels (about 0.4 mm).
const PX_PER_STROKE_FACTOR=1.5;
const STROKE_MM={min:0.1,max:2,step:0.05};
const STROKE_DEFAULTS={presets:[0.2,0.35,0.7],active:1};
const PEN_STORAGE_KEY='mw-pens';
const PEN_TYPES=['ballpoint','fountain','brush'];
const PEN_NAMES={ballpoint:'Kugelschreiber',fountain:'Füller',brush:'Pinselstift'};
const PEN_DEFAULTS={
  ballpoint:{stabilization:0.35},
  fountain:{sharpness:0.5,pressure:0.5,stabilization:0.35},
  brush:{pressure:0.7,stabilization:0.45}
};

const mmToStrokeFactor=mm=>mm*PX_PER_MM/PX_PER_STROKE_FACTOR;
const strokeFactorToMm=factor=>factor*PX_PER_STROKE_FACTOR/PX_PER_MM;

function clampWidthMm(value,fallback=STROKE_DEFAULTS.presets[STROKE_DEFAULTS.active]){
  const number=Number(value);
  if(!Number.isFinite(number)||number<=0)return fallback;
  const stepped=Math.round(number/STROKE_MM.step)*STROKE_MM.step;
  return Number(Math.max(STROKE_MM.min,Math.min(STROKE_MM.max,stepped)).toFixed(2));
}

function parseJson(value){
  if(typeof value!=='string')return value;
  try{return JSON.parse(value);}catch(_){return null;}
}

function normalizeIndex(value,fallback){
  const index=Number.parseInt(value,10);
  return index>=0&&index<3?index:fallback;
}

function normalizePenState(raw){
  const source=parseJson(raw)||{};
  const state={type:PEN_TYPES.includes(source.type)?source.type:'ballpoint'};
  // Preserve the currently selected pen's widths when migrating per-pen settings.
  const savedStroke=source.stroke||source[state.type]||{};
  state.stroke={
    presets:STROKE_DEFAULTS.presets.map((value,index)=>clampWidthMm(savedStroke.presets?.[index],value)),
    active:normalizeIndex(savedStroke.active,STROKE_DEFAULTS.active)
  };
  for(const type of PEN_TYPES){
    const defaults=PEN_DEFAULTS[type];
    const saved=source[type]||{};
    const pen={};
    for(const key of ['sharpness','pressure','stabilization']){
      if(!(key in defaults))continue;
      const number=Number(saved[key]??defaults[key]);
      pen[key]=Number.isFinite(number)?Math.max(0,Math.min(1,number)):defaults[key];
    }
    state[type]=pen;
  }
  return state;
}

// Converts the former single-pen settings from relative stroke factors.
function penStateFromLegacy({sw,swPresets,swActive}={},base){
  const state=normalizePenState(base);
  const factors=parseJson(swPresets);
  const stroke=state.stroke;
  stroke.active=normalizeIndex(swActive,stroke.active);
  if(Array.isArray(factors)&&factors.length===3){
    stroke.presets=stroke.presets.map((value,index)=>clampWidthMm(strokeFactorToMm(Number(factors[index])),value));
  }
  if(sw!=null)stroke.presets[stroke.active]=clampWidthMm(strokeFactorToMm(Number(sw)),stroke.presets[stroke.active]);
  return state;
}

let penState=normalizePenState();

const getPenState=()=>penState;
const getActivePen=()=>penState[penState.type];
const getActiveWidthMm=()=>penState.stroke.presets[penState.stroke.active];

function setPenState(raw){
  penState=normalizePenState(raw);
  return penState;
}

function savePenState(storage=globalThis.localStorage){
  storage?.setItem(PEN_STORAGE_KEY,JSON.stringify(penState));
}

function loadPenState(storage=globalThis.localStorage){
  const saved=storage?.getItem(PEN_STORAGE_KEY);
  if(saved)return setPenState(saved);
  const swPresets=storage?.getItem('mw-stroke-presets');
  return setPenState(swPresets
    ?penStateFromLegacy({swPresets,swActive:storage.getItem('mw-stroke-active')})
    :null);
}

// The part of the active pen that changes how ink looks (width is configured separately).
function getPenRenderConfig(){
  const pen=getActivePen();
  return{
    type:penState.type,
    pressure:pen.pressure??0,
    sharpness:pen.sharpness??0,
    stabilization:pen.stabilization
  };
}

export {
  PEN_DEFAULTS,
  PEN_NAMES,
  PEN_STORAGE_KEY,
  PEN_TYPES,
  PX_PER_MM,
  PX_PER_STROKE_FACTOR,
  STROKE_MM,
  STROKE_DEFAULTS,
  clampWidthMm,
  getActivePen,
  getActiveWidthMm,
  getPenRenderConfig,
  getPenState,
  loadPenState,
  mmToStrokeFactor,
  normalizePenState,
  penStateFromLegacy,
  savePenState,
  setPenState,
  strokeFactorToMm
};
