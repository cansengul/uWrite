// Page formats, local persistence, settings UI, theme, and page colors.
import {animateTabPanel,initializeLiquidTabBar} from './tab-transitions.js';
import {getPageSizePoints,getTextStartPositionPx,getRightMarginPositionPx,getWritingGrid,PAGE_FORMATS,PAPER_MARGIN_STRIPE,PAPER_LAYOUT} from './page-model.js';
import {
  PEN_DEFAULTS,PEN_STORAGE_KEY,PEN_TYPES,PX_PER_MM,STROKE_DEFAULTS,STROKE_MM,
  getActivePen,getActiveWidthMm,getPenState,loadPenState,mmToStrokeFactor,
  penStateFromLegacy,savePenState,setPenState
} from './pens.js';

if (document.body) {
  for (const id of [
    'toolbar-adjust-panel', 'toolbar-paper-panel', 'custom-col-popup',
    'toolbar-document-panel', 'global-color-picker', 'toolbar-format-panel'
  ]) {
    const popover = document.getElementById(id);
    if (popover && popover.parentElement !== document.body) document.body.appendChild(popover);
  }
}

let _defaultFormatSaved = false; // becomes true once user clicks "Als Standard festlegen"
let currentPageFormat='gn-std', currentOrientation='portrait';
let _defaultPageFormat='gn-std';
let _fmtPendingKey='gn-std', _fmtPendingOri='portrait';
let _linOverride=false; // true once user manually picks a paper style via setLin()
let _appVersionLoaded=false;
let _formatTabsInitialized=false;
let _formatOptionsInitialized=false;

function setPaperStyleOverride(enabled){
  _linOverride=!!enabled;
}

async function loadAppVersion(){
  const versionLabel=document.getElementById('app-version');
  if(!versionLabel||_appVersionLoaded) return;
  try{
    const response=await fetch(new URL('../manifest.json',import.meta.url));
    if(!response.ok) throw new Error(`Manifest konnte nicht geladen werden (${response.status}).`);
    const manifest=await response.json();
    if(typeof manifest.version!=='string'||!manifest.version.trim()){
      throw new Error('Im Web-App-Manifest ist keine gültige Versionsnummer definiert.');
    }
    versionLabel.textContent=`uWrite v${manifest.version.trim()}`;
    _appVersionLoaded=true;
  }catch(error){
    versionLabel.textContent='Version nicht verfügbar';
    console.error('uWrite: App-Version konnte nicht geladen werden.',error);
  }
}

function openFormatPicker(){
  const panel=document.getElementById('toolbar-format-panel');
  const trigger=document.querySelector('.toolbar-format-trigger');
  if(!panel||!trigger) return;
  if(!panel.hidden){
    closeFormatPicker();
    return;
  }
  closePaperPicker();
  closeDocumentSettings();
  closeToolbarPopover();
  closeGlobalColorPicker();
  _fmtPendingKey=currentPageFormat;
  _fmtPendingOri=currentOrientation;
  if(_fmtPendingKey==='custom'){
    const cw=document.getElementById('fmt-custom-w');
    const ch=document.getElementById('fmt-custom-h');
    if(cw) cw.value=pxToPt(PAGE_W);
    if(ch) ch.value=pxToPt(PAGE_H);
  }
  updateFmtOriButtons();
  buildFmtGrid();
  initializeFormatPickerControls();
  panel.hidden=false;
  trigger.setAttribute('aria-expanded','true');
  positionToolbarPanel(panel,trigger);
  requestAnimationFrame(()=>{
    updateFormatOrientationIndicator(null,false);
    document.querySelector('#fmt-grid [aria-selected="true"]')?.focus({preventScroll:true});
  });
}

function closeFormatPicker(returnFocus=false){
  const panel=document.getElementById('toolbar-format-panel');
  const trigger=document.querySelector('.toolbar-format-trigger');
  if(!panel||panel.hidden) return;
  panel.hidden=true;
  trigger?.setAttribute('aria-expanded','false');
  if(returnFocus) trigger?.focus();
}

function togglePaperPicker(){
  const panel=document.getElementById('toolbar-paper-panel');
  const trigger=document.querySelector('.toolbar-paper-trigger');
  if(!panel||!trigger) return;
  if(!panel.hidden){
    closePaperPicker();
    return;
  }
  closeFormatPicker();
  closeDocumentSettings();
  closeToolbarPopover();
  closeGlobalColorPicker();
  panel.hidden=false;
  trigger.setAttribute('aria-expanded','true');
  positionToolbarPanel(panel,trigger);
}

function closePaperPicker(returnFocus=false){
  const panel=document.getElementById('toolbar-paper-panel');
  const trigger=document.querySelector('.toolbar-paper-trigger');
  if(!panel||panel.hidden) return;
  const customForm=document.getElementById('custom-col-popup');
  if(customForm) customForm.hidden=true;
  document.querySelector('.custom-col-add')?.setAttribute('aria-expanded','false');
  panel.hidden=true;
  trigger?.setAttribute('aria-expanded','false');
  if(returnFocus) trigger?.focus();
}

function positionToolbarPanel(panel,trigger){
  positionAnchoredToolbarPanel(panel,trigger,0.7,620);
}

function positionAnchoredToolbarPanel(panel,trigger,maxHeightRatio,maxHeightLimit){
  const anchor=trigger.getBoundingClientRect();
  const viewport=window.visualViewport;
  const viewportTop=viewport?.offsetTop||0;
  const viewportLeft=viewport?.offsetLeft||0;
  const viewportHeight=viewport?.height||window.innerHeight;
  const viewportWidth=viewport?.width||window.innerWidth;
  const viewportBottom=viewportTop+viewportHeight;
  const viewportRight=viewportLeft+viewportWidth;
  const margin=16,gap=8;
  const belowSpace=Math.max(0,viewportBottom-anchor.bottom-gap-margin);
  const aboveSpace=Math.max(0,anchor.top-viewportTop-gap-margin);
  const contentHeight=panel.scrollHeight;
  const placeBelow=belowSpace>=Math.min(contentHeight,280)||belowSpace>=aboveSpace;
  const availableSpace=placeBelow?belowSpace:aboveSpace;
  const maxHeight=Math.max(80,Math.min(availableSpace,viewportHeight*maxHeightRatio,maxHeightLimit));
  panel.style.maxHeight=`${maxHeight}px`;
  const popup={width:panel.offsetWidth,height:panel.offsetHeight};
  const top=placeBelow?anchor.bottom+gap:anchor.top-popup.height-gap;
  const left=anchor.left+(anchor.width-popup.width)/2;
  panel.style.top=Math.max(viewportTop+margin,Math.min(top,viewportBottom-popup.height-margin))+'px';
  panel.style.left=Math.max(viewportLeft+margin,Math.min(left,viewportRight-popup.width-margin))+'px';
}

function setFmtOri(ori){
  if(ori!=='portrait'&&ori!=='landscape') return;
  _fmtPendingOri=ori;
  updateFmtOriButtons();
  updateFormatOrientationIndicator(
    document.querySelector(`[data-format-orientation="${ori}"]`),
    true
  );
  buildFmtGrid();
}

function updateFmtOriButtons(){
  const port=document.getElementById('fmt-ori-port');
  const land=document.getElementById('fmt-ori-land');
  if(port){
    const selected=_fmtPendingOri==='portrait';
    port.setAttribute('aria-selected',String(selected));
    port.tabIndex=selected?0:-1;
  }
  if(land){
    const selected=_fmtPendingOri==='landscape';
    land.setAttribute('aria-selected',String(selected));
    land.tabIndex=selected?0:-1;
  }
}

function updateFormatOrientationIndicator(tab,animate=true){
  updateTabIndicator(
    document.querySelector('#toolbar-format-panel .fmt-orientation-tabs'),
    '[data-format-orientation]',
    tab,
    animate
  );
}

function initializeFormatPickerControls(){
  const tabs=document.querySelector('#toolbar-format-panel .fmt-orientation-tabs');
  if(!_formatTabsInitialized&&tabs){
    initializeTabNavigation({
      tabList:tabs,
      tabSelector:'[data-format-orientation]',
      getViewName:tab=>tab.dataset.formatOrientation,
      onSelect:orientation=>setFmtOri(orientation),
      updateIndicator:updateFormatOrientationIndicator
    });
    _formatTabsInitialized=true;
  }
  const options=document.getElementById('fmt-grid');
  if(!_formatOptionsInitialized&&options){
    options.addEventListener('click',event=>{
      if(!(event.target instanceof Element)) return;
      const defaultOption=event.target.closest('[data-format-default-key]');
      if(defaultOption){
        _fmtPendingKey=defaultOption.dataset.formatDefaultKey;
        confirmPageFormat(true);
        return;
      }
      const option=event.target.closest('[data-format-key]');
      if(option) selectFmtKey(option.dataset.formatKey);
    });
    options.addEventListener('keydown',event=>{
      if(!(event.target instanceof HTMLButtonElement)||!event.target.matches('[data-format-key]')) return;
      const optionButtons=Array.from(options.querySelectorAll('[data-format-key]'));
      const currentIndex=optionButtons.indexOf(event.target);
      let nextIndex=currentIndex;
      if(event.key==='ArrowDown') nextIndex=Math.min(optionButtons.length-1,currentIndex+1);
      else if(event.key==='ArrowUp') nextIndex=Math.max(0,currentIndex-1);
      else if(event.key==='Home') nextIndex=0;
      else if(event.key==='End') nextIndex=optionButtons.length-1;
      else if(event.key==='Escape'){
        closeFormatPicker(true);
        event.preventDefault();
        return;
      }else return;
      event.preventDefault();
      optionButtons[nextIndex]?.focus({preventScroll:true});
    });
    _formatOptionsInitialized=true;
  }
}

function buildFmtGrid(){
  const grid=document.getElementById('fmt-grid');
  if(!grid) return;
  grid.replaceChildren();
  PAGE_FORMATS.forEach(fmt=>{
    let dispWpt, dispHpt;
    if(fmt.key==='custom'){
      dispWpt=parseInt(document.getElementById('fmt-custom-w')?.value)||595;
      dispHpt=parseInt(document.getElementById('fmt-custom-h')?.value)||842;
    } else {
      const pt=getFmtPt(fmt,_fmtPendingOri);
      dispWpt=pt.w; dispHpt=pt.h;
    }
    const ratio=dispWpt/dispHpt;
    const TMAX=38;
    let tw,th;
    if(ratio>=1){tw=TMAX;th=Math.round(TMAX/ratio);}
    else{th=TMAX;tw=Math.round(TMAX*ratio);}
    tw=Math.max(tw,8); th=Math.max(th,8);
    const isSelected=_fmtPendingKey===fmt.key;
    const isDefault=_defaultPageFormat===fmt.key;
    const btn=document.createElement('button');
    btn.className='fmt-btn'+(isSelected?' on':'');
    btn.type='button';
    btn.setAttribute('role','option');
    btn.setAttribute('aria-selected',String(isSelected));
    btn.tabIndex=isSelected?0:-1;
    btn.dataset.formatKey=fmt.key;
    const preview=document.createElement('span');
    preview.className='fmt-thumb';
    preview.style.width=`${tw}px`;
    preview.style.height=`${th}px`;
    preview.setAttribute('aria-hidden','true');
    const text=document.createElement('span');
    text.className='fmt-option-copy';
    const name=document.createElement('span');
    name.className='fmt-name';
    name.textContent=fmt.name;
    const dimensions=document.createElement('span');
    dimensions.className='fmt-dim';
    dimensions.textContent=`${dispWpt} × ${dispHpt} pt`;
    text.append(name,dimensions);
    btn.append(preview,text);
    const row=document.createElement('div');
    row.className='fmt-option-row';
    row.appendChild(btn);
    const defaultButton=document.createElement('button');
    defaultButton.type='button';
    defaultButton.className='fmt-default-button'+(isDefault?' is-default':'');
    defaultButton.dataset.formatDefaultKey=fmt.key;
    defaultButton.setAttribute('aria-pressed',String(isDefault));
    defaultButton.setAttribute('aria-label',isDefault?`${fmt.name} ist als Standard festgelegt`:`${fmt.name} als Standard festlegen`);
    defaultButton.title=isDefault?`${fmt.name} ist als Standard festgelegt`:`${fmt.name} als Standard festlegen`;
    defaultButton.textContent='★';
    row.appendChild(defaultButton);
    grid.appendChild(row);
  });
  const customSec=document.getElementById('fmt-custom-sec');
  if(customSec) customSec.hidden=_fmtPendingKey!=='custom';
}

function selectFmtKey(key){
  _fmtPendingKey=key;
  buildFmtGrid();
  document.querySelector('#fmt-grid [aria-selected="true"]')?.focus({preventScroll:true});
  if(key!=='custom') confirmPageFormat(false);
  const panel=document.getElementById('toolbar-format-panel');
  const panelTrigger=document.querySelector('.toolbar-format-trigger');
  if(panel&&panelTrigger&&!panel.hidden) requestAnimationFrame(()=>positionToolbarPanel(panel,panelTrigger));
}

// The exact pixel line step is derived from the shared paper geometry.
let _snapLineHpx=0;
let _lineHeightManual=false;
// Format-specific margin defaults — updated by _snapTextToFormatGrid() on each format/style change
let _formatMarginDefaults={T:66,B:60,L:72,R:32};
// True only when the user manually moved a margin slider; gates cookie+Firebase persistence
let _marginOverride=false;

function _snapTextToFormatGrid({updateMargins=true}={}){
  const page=window.getDocumentPageDefinition?.(PAGE_W,PAGE_H,currentLin);
  const grid=getWritingGrid(page);
  if(!grid){
    _snapLineHpx=0;
    if(updateMargins){
      const marginL=page?getTextStartPositionPx(page):72;
      engine.cfg.marginL=marginL;
      engine.cfg.marginR=page?getRightMarginPositionPx(page):32;
      if(page?.templateKind==='blank'){
        engine.cfg.marginT=36;
      }
      const marginSlider=document.getElementById('marginL-sl');
      if(marginSlider){
        marginSlider.value=Math.round(marginL);
        syncPct(marginSlider);
        const label=document.getElementById('marginL-val');
        if(label) label.textContent=marginSlider.value;
      }
      const marginTSlider=document.getElementById('marginT-sl');
      if(marginTSlider){
        marginTSlider.value=Math.round(engine.cfg.marginT);
        syncPct(marginTSlider);
        const marginTLabel=document.getElementById('marginT-val');
        if(marginTLabel)marginTLabel.textContent=marginTSlider.value;
      }
      const marginRSlider=document.getElementById('marginR-sl');
      if(marginRSlider){
        marginRSlider.value=Math.round(engine.cfg.marginR);
        syncPct(marginRSlider);
        const marginRLabel=document.getElementById('marginR-val');
        if(marginRLabel)marginRLabel.textContent=marginRSlider.value;
      }
      _formatMarginDefaults={T:Math.round(engine.cfg.marginT),B:60,L:Math.round(marginL),R:Math.round(engine.cfg.marginR)};
      _marginOverride=false;
    }
    return;
  }

  const fontSize=parseInt(document.getElementById('fs-sl')?.value)||52;
  const capH=(N.BL-N.CAP)/N.H*fontSize;
  const scaleY=page.canvasHeight/page.heightPt;
  const pitchPx=grid.spacingPt*scaleY;
  // The paper grid defines each baseline step; glyph height must not skip rows.
  const lineH=pitchPx;
  _snapLineHpx=_lineHeightManual?0:lineH;
  engine.cfg.lineHeight=_lineHeightManual
    ?parseFloat(document.getElementById('lh-sl').value)
    :lineH/capH;

  const baselinePx=grid.firstBaselinePt*scaleY;
  if(updateMargins){
    engine.cfg.marginT=Math.max(0,baselinePx-capH);
    const lineCount=grid.rowCount;
    engine.cfg.marginB=Math.max(20,PAGE_H-engine.cfg.marginT-lineCount*lineH);
    const marginSlider=document.getElementById('marginL-sl');
    if(marginSlider) marginSlider.max=Math.max(220,Math.ceil(PAGE_W*0.8));
    engine.cfg.marginL=getTextStartPositionPx(page);
    engine.cfg.marginR=getRightMarginPositionPx(page);
  }

  if(!_lineHeightManual){
    const displayLH=parseFloat((lineH/capH).toFixed(2));
    const lhEl=document.getElementById('lh-sl');
    const lhVal=document.getElementById('lh-val');
    if(lhEl){lhEl.value=displayLH;syncPct(lhEl);}
    if(lhVal) lhVal.textContent=displayLH.toFixed(2);
  }
  if(updateMargins){
    function setMarginSlider(id,valId,value){
      const el=document.getElementById(id); if(!el) return;
      el.value=Math.round(value); syncPct(el);
      const label=document.getElementById(valId); if(label) label.textContent=el.value;
    }
    setMarginSlider('marginT-sl','marginT-val',engine.cfg.marginT);
    setMarginSlider('marginB-sl','marginB-val',engine.cfg.marginB);
    setMarginSlider('marginL-sl','marginL-val',engine.cfg.marginL);
    setMarginSlider('marginR-sl','marginR-val',engine.cfg.marginR);
    _formatMarginDefaults={
      T:Math.round(engine.cfg.marginT),
      B:Math.round(engine.cfg.marginB),
      L:Math.round(engine.cfg.marginL),
      R:Math.round(engine.cfg.marginR||32)
    };
    _marginOverride=false;
  }
}

function onLineHeightChange(value){
  const requested=parseFloat(value);
  if(!Number.isFinite(requested)){
    console.error('uWrite: Ungültiger Zeilenabstand.',value);
    return;
  }
  _lineHeightManual=true;
  _snapLineHpx=0;
  engine.cfg.lineHeight=requested;
  const label=document.getElementById('lh-val');
  if(label) label.textContent=requested.toFixed(2);
  schedRender();
}

function confirmPageFormat(setAsDefault=false){
  const fmt=PAGE_FORMATS.find(f=>f.key===_fmtPendingKey);
  if(!fmt) return;
  currentPageFormat=_fmtPendingKey;
  currentOrientation=_fmtPendingOri;
  if(_fmtPendingKey==='custom'){
    const cwPt=Math.max(50,Math.min(2400,parseInt(document.getElementById('fmt-custom-w')?.value)||595));
    const chPt=Math.max(50,Math.min(2400,parseInt(document.getElementById('fmt-custom-h')?.value)||842));
    const size=getPageSizePoints('custom',_fmtPendingOri,{width:cwPt,height:chPt});
    PAGE_W=ptToPx(size.width); PAGE_H=ptToPx(size.height);
  } else {
    const pt=getFmtPt(fmt,_fmtPendingOri);
    PAGE_W=ptToPx(pt.w); PAGE_H=ptToPx(pt.h);
  }
  // Apply format-linked line style only if the user hasn't manually chosen one
  if(fmt.linStyle && !_linOverride) currentLin=fmt.linStyle;
  const selectedPaperStyle=['gn-lined','gn-notepad','ruled'].includes(currentLin)?'gn-lined':currentLin;
  document.querySelectorAll('.paper-choice').forEach(button=>{
    button.setAttribute('aria-pressed',button.dataset.lin===selectedPaperStyle?'true':'false');
  });
  _applyPageDimensions();
  ensurePages(0);
  ensurePages(1);
  // Reset marginT to a clean default before snapping — avoids stale value from previous format
  engine.cfg.marginT=66;
  _snapTextToFormatGrid();
  window.refreshAutomaticPaperTemplate?.();
  schedRender();
  saveSettingsLocal();
  if(setAsDefault){
    _defaultFormatSaved=true;
    _defaultPageFormat=_fmtPendingKey;
    localStorage.setItem('mw-default-format',JSON.stringify({key:_defaultPageFormat,orientation:_fmtPendingOri}));
    _dirty.settings=true;
    scheduleSync();
  }
  closeFormatPicker();
  const oriLabel=_fmtPendingKey==='custom'?'':(currentOrientation==='portrait'?' · Hochformat':' · Querformat');
  showToast(setAsDefault?'Standard gespeichert: '+fmt.name+oriLabel+' ✓':'Format: '+fmt.name+oriLabel+' ✓');
  updateFmtToolbarLabel();
}

function _applyPageDimensions(){
  document.documentElement.style.setProperty('--page-w',PAGE_W+'px');
  document.documentElement.style.setProperty('--page-h',PAGE_H+'px');
  // Auto-fit zoom after a short layout tick so clientWidth is updated
  requestAnimationFrame(fitPageToView);
}

// ── ZOOM ──────────────────────────────────────────────────
let currentZoom=1.0;
function fitPageToView(){
  const scroll=document.getElementById('doc-scroll');
  if(!scroll) return;
  const avail=scroll.clientWidth;
  const needed=PAGE_W+56; // 28px padding each side
  const z=needed>avail?avail/needed:1.0;
  currentZoom=Math.round(Math.max(0.15,Math.min(4.0,z))*100)/100;
  _applyZoom();
}
function _applyZoom(){
  const inner=document.getElementById('doc-inner');
  if(inner) inner.style.zoom=currentZoom;
  const lbl=document.getElementById('zoom-lbl');
  if(lbl) lbl.textContent=Math.round(currentZoom*100)+'%';
}
function zoomIn(){currentZoom=Math.round(Math.min(4.0,currentZoom+0.1)*100)/100;_applyZoom();}
function zoomOut(){currentZoom=Math.round(Math.max(0.15,currentZoom-0.1)*100)/100;_applyZoom();}
function zoomFit(){fitPageToView();}

function updateFmtToolbarLabel(){
  const trigger=document.querySelector('.toolbar-format-trigger');
  if(!trigger) return;
  const fmt=PAGE_FORMATS.find(f=>f.key===currentPageFormat);
  const name=fmt?fmt.name:currentPageFormat;
  const ori=currentOrientation==='portrait'?'Hoch':'Quer';
  const label=currentPageFormat==='custom'?`Angepasst · ${pxToPt(PAGE_W)} × ${pxToPt(PAGE_H)} pt`:name+' · '+ori;
  trigger.setAttribute('aria-label',`Papierformat ändern: ${label}`);
  trigger.setAttribute('title',`Papierformat: ${label}`);
}

// ═══════════════════════════════════════════════════════════
// PAGE COLOR
// ═══════════════════════════════════════════════════════════
let currentPageStripe='';
function initSavedPageColor(){
  try{
    const saved=JSON.parse(localStorage.getItem('mw-page-color')||'null');
    if(saved?.hex) setPageColor(saved.hex,saved.fg||'#D0D2D3',saved.btnId||'',saved.stripe||'');
  }catch(e){}
}
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',initSavedPageColor,{once:true});
else initSavedPageColor();
function getStripeColor(){
  const color=currentPageStripe||PAPER_MARGIN_STRIPE.color;
  const h=color.replace('#','');
  const r=parseInt(h.slice(0,2),16),g=parseInt(h.slice(2,4),16),b=parseInt(h.slice(4,6),16);
  return`rgba(${r},${g},${b},${PAPER_MARGIN_STRIPE.opacity})`;
}
function setPageColor(hex,fg,btnId,stripe){
  document.documentElement.style.setProperty('--page-bg',hex);
  document.documentElement.style.setProperty('--page-fg',fg||'#D0D2D3');
  currentPageStripe=stripe||'';
  syncPageColorSwatches(hex,fg||'#D0D2D3',stripe||'');
  try{
    localStorage.setItem('mw-page-color',JSON.stringify({hex,fg:fg||'#D0D2D3',btnId,stripe:stripe||''}));
  }catch(e){}
  _dirty.settings=true;
  scheduleSync();
  pagesData.forEach(p=>drawLin(p.bgCtx,PAGE_W,PAGE_H,currentLin));
  saveSettingsLocal();
}

// ── CUSTOM PAGE COLORS ────────────────────────────────────
let customPageColors=[];
let editingCustomColorIndex=null;
try{customPageColors=JSON.parse(localStorage.getItem('mw-custom-colors')||'[]');}catch(e){}

function toggleCustomColPopup(forceOpen){
  const p=document.getElementById('custom-col-popup');
  const trigger=document.querySelector('.custom-col-add');
  if(!p) return;
  const open=typeof forceOpen==='boolean'?forceOpen:p.hidden;
  p.hidden=!open;
  trigger?.setAttribute('aria-expanded',String(open));
  if(open){
    editingCustomColorIndex=null;
    const save=document.querySelector('#custom-col-popup .custom-color-save');
    if(save) save.textContent=window.getAppLanguage?.()==='en'?'Save color':'Farbe speichern';
    const name=document.getElementById('custom-col-name');
    if(name) name.value='';
    [
      ['custom-col-picker','custom-col-hex','#E8E0D0'],
      ['custom-fg-picker','custom-fg-hex','#D0D2D3'],
      ['custom-stripe-picker','custom-stripe-hex','#D23C3C']
    ].forEach(([pickerId,hexId,color])=>{
      const picker=document.getElementById(pickerId);
      const hex=document.getElementById(hexId);
      if(picker) picker.value=color;
      if(hex){
        hex.value=color;
        hex.setAttribute('aria-invalid','false');
      }
    });
    requestAnimationFrame(()=>{
      positionCustomColPopup();
      name?.focus({preventScroll:true});
    });
  }else{
    editingCustomColorIndex=null;
  }
}
function positionCustomColPopup(){
  const popup=document.getElementById('custom-col-popup');
  const trigger=document.querySelector('.custom-col-add');
  if(!popup||popup.hidden||!trigger) return;
  const anchor=trigger.getBoundingClientRect();
  const bounds=popup.getBoundingClientRect();
  const margin=10,gap=8;
  const belowSpace=Math.max(0,window.innerHeight-anchor.bottom-gap-margin);
  const aboveSpace=Math.max(0,anchor.top-gap-margin);
  const placeBelow=belowSpace>=bounds.height||belowSpace>=aboveSpace;
  const top=placeBelow?anchor.bottom+gap:anchor.top-bounds.height-gap;
  const left=Math.max(margin,Math.min(anchor.left,window.innerWidth-bounds.width-margin));
  popup.style.top=Math.max(margin,Math.min(top,window.innerHeight-bounds.height-margin))+'px';
  popup.style.left=left+'px';
}
function confirmCustomColor(){
  const colorInputs=[
    ['custom-col-hex','Hintergrundfarbe'],
    ['custom-fg-hex','Vordergrundfarbe'],
    ['custom-stripe-hex','Akzentfarbe']
  ];
  const normalizedColors={};
  for(const [id,label] of colorInputs){
    const input=document.getElementById(id);
    const color=normalizeHexColor(input?.value||'');
    if(!color){
      input?.setAttribute('aria-invalid','true');
      showToast(`${label}: bitte einen gültigen Hex-Farbcode eingeben.`);
      input?.focus();
      return;
    }
    input.value=color;
    input.setAttribute('aria-invalid','false');
    normalizedColors[id]=color;
  }
  const hex=normalizedColors['custom-col-hex'];
  const fg=normalizedColors['custom-fg-hex'];
  const stripe=normalizedColors['custom-stripe-hex'];
  const name=(document.getElementById('custom-col-name')?.value.trim()||hex);
  const index=editingCustomColorIndex;
  const isEditing=Number.isInteger(index)&&!!customPageColors[index];
  const wasActive=isEditing&&document.querySelector('.pg-swatch.on')?.id===`pgc-custom-${index}`;
  if(isEditing) customPageColors[index]={hex,fg,stripe,name};
  else customPageColors.push({hex,fg,stripe,name});
  localStorage.setItem('mw-custom-colors',JSON.stringify(customPageColors));
  renderCustomColors();
  if(!isEditing||wasActive){
    const savedIndex=isEditing?index:customPageColors.length-1;
    setPageColor(hex,fg,`pgc-custom-${savedIndex}`,stripe);
  }else{
    _dirty.settings=true;
    scheduleSync();
  }
  toggleCustomColPopup(false);
}
function editCustomColor(idx){
  const color=customPageColors[idx];
  if(!color) return;
  toggleCustomColPopup(true);
  editingCustomColorIndex=idx;
  const fields=[
    ['custom-col-picker','custom-col-hex',color.hex||'#E8E0D0'],
    ['custom-fg-picker','custom-fg-hex',color.fg||'#D0D2D3'],
    ['custom-stripe-picker','custom-stripe-hex',color.stripe||'#D23C3C']
  ];
  for(const [pickerId,hexId,value] of fields){
    const picker=document.getElementById(pickerId);
    const hex=document.getElementById(hexId);
    if(picker) picker.value=value;
    if(hex){
      hex.value=value;
      hex.setAttribute('aria-invalid','false');
    }
  }
  const name=document.getElementById('custom-col-name');
  if(name) name.value=color.name||'';
  const save=document.querySelector('#custom-col-popup .custom-color-save');
  if(save) save.textContent=window.getAppLanguage?.()==='en'?'Save changes':'Änderungen speichern';
  requestAnimationFrame(()=>{
    positionCustomColPopup();
    name?.focus({preventScroll:true});
  });
}
function initCustomColorFields(){
  document.querySelectorAll('[data-color-hex-for]').forEach(hexInput=>{
    const colorInput=document.getElementById(hexInput.dataset.colorHexFor);
    if(!colorInput) return;
    hexInput.addEventListener('input',()=>{
      const color=normalizeHexColor(hexInput.value);
      const valid=!!color;
      hexInput.setAttribute('aria-invalid',String(!valid&&hexInput.value.length>0));
      if(valid) colorInput.value=color;
    });
    hexInput.addEventListener('blur',()=>{
      const color=normalizeHexColor(hexInput.value);
      if(color){
        hexInput.value=color;
        hexInput.setAttribute('aria-invalid','false');
        colorInput.value=color;
      }else if(hexInput.value){
        showToast('Bitte einen Hex-Farbcode wie #AABBCC eingeben.');
      }
    });
    colorInput.addEventListener('input',()=>{
      hexInput.value=colorInput.value.toUpperCase();
      hexInput.setAttribute('aria-invalid','false');
    });
  });
}
function removeCustomColor(idx){
  customPageColors.splice(idx,1);
  localStorage.setItem('mw-custom-colors',JSON.stringify(customPageColors));
  renderCustomColors();
  _dirty.settings=true; scheduleSync();
}
function renderCustomColors(){
  const row=document.getElementById('custom-col-row');
  if(row) row.replaceChildren();
  customPageColors.forEach((c,i)=>{
    if(row){
      const wrap=document.createElement('div');
      wrap.className='custom-color-swatch-wrap';
      const btn=document.createElement('button');
      btn.className='pg-swatch';
      btn.type='button';
      btn.id=`pgc-custom-${i}`;
      btn.dataset.hex=c.hex;
      btn.dataset.fg=c.fg||'#D0D2D3';
      btn.dataset.stripe=c.stripe||'';
      btn.title=`${c.name||c.hex} auswählen`;
      btn.setAttribute('aria-label',`${c.name||c.hex} auswählen`);
      btn.setAttribute('aria-pressed','false');
      btn.style.backgroundColor=c.hex;
      btn.onclick=()=>setPageColor(c.hex,c.fg||'#D0D2D3',btn.id,c.stripe||'');
      const actions=document.createElement('span');
      actions.className='custom-color-swatch-actions';
      const edit=document.createElement('button');
      edit.className='custom-color-swatch-action custom-color-swatch-edit';
      edit.type='button';
      edit.textContent='✎';
      edit.title=window.getAppLanguage?.()==='en'?`Edit ${c.name||c.hex}`:`${c.name||c.hex} bearbeiten`;
      edit.setAttribute('aria-label',edit.title);
      edit.onclick=()=>editCustomColor(i);
      const del=document.createElement('button');
      del.className='custom-color-swatch-action custom-color-swatch-delete';
      del.type='button';
      del.textContent='×';
      del.title=window.getAppLanguage?.()==='en'?`Remove ${c.name||c.hex}`:`${c.name||c.hex} entfernen`;
      del.setAttribute('aria-label',del.title);
      del.onclick=()=>removeCustomColor(i);
      actions.append(edit,del);
      wrap.append(btn,actions);
      row.appendChild(wrap);
    }
  });
  const activeHex=document.documentElement.style.getPropertyValue('--page-bg');
  const activeFg=document.documentElement.style.getPropertyValue('--page-fg');
  if(activeHex) syncPageColorSwatches(activeHex,activeFg||'#D0D2D3',currentPageStripe||'');
}
function syncPageColorSwatches(hex,fg,stripe){
  document.querySelectorAll('.pg-swatch').forEach(button=>{
    const selected=button.dataset.hex?.toUpperCase()===hex.toUpperCase()
      &&button.dataset.fg?.toUpperCase()===(fg||'#D0D2D3').toUpperCase()
      &&(button.dataset.stripe||'').toUpperCase()===(stripe||'').toUpperCase();
    button.classList.toggle('on',selected);
    button.setAttribute('aria-pressed',String(selected));
  });
}

// ═══════════════════════════════════════════════════════════
// EXPORT DROPDOWN
// ═══════════════════════════════════════════════════════════
function toggleExportMenu(e){
  e.stopPropagation();
  const menu = document.getElementById('exp-menu');
  if(!menu) return;
  const isOpen = menu.style.display === 'flex';
  closeUserMenu();
  if(isOpen){closeExportMenu();return;}
  {
    const fromMobileMenu=!!e.currentTarget.closest('.mobile-actions-menu');
    const wrap = document.getElementById('exp-wrap');
    const r = fromMobileMenu ? e.currentTarget.getBoundingClientRect() : (wrap ? wrap.getBoundingClientRect() : null);
    if(r){
      menu.style.position = 'fixed';
      menu.style.top  = (fromMobileMenu ? Math.max(58,r.top) : r.bottom + 6) + 'px';
      menu.style.right= (fromMobileMenu ? 12 : window.innerWidth - r.right) + 'px';
      menu.style.left = 'auto';
    }
    menu.style.display = 'flex';
    if(fromMobileMenu){
      const mobileActions=document.getElementById('mobile-actions');
      if(mobileActions) mobileActions.open=false;
    }
    if(window.lucide) lucide.createIcons();
  }
}
function closeExportMenu(){
  const m = document.getElementById('exp-menu');
  if(m) m.style.display = 'none';
  const mobileActions=document.getElementById('mobile-actions');
  if(mobileActions) mobileActions.open=false;
}

// ═══════════════════════════════════════════════════════════
// PERSISTENCE  (IndexedDB – local glyph storage)
// ═══════════════════════════════════════════════════════════
let db=null;
async function openDB(){
  if(db)return db;
  return new Promise((res,rej)=>{
    const req=indexedDB.open('Scriptura2',1);
    req.onupgradeneeded=e=>{
      const d=e.target.result;
      if(!d.objectStoreNames.contains('profiles'))
        d.createObjectStore('profiles',{keyPath:'name'});
    };
    req.onsuccess=e=>{db=e.target.result;res(db)};
    req.onerror=e=>rej(e.target.error);
  });
}
// ── MIGRATION CHECK ─────────────────────────────────────────
// Shows a one-time notice when glyphs were stored in the old format (v1).
// Old lowercase glyphs used bounding-box normalisation and will appear too
// tall with the new proportional scheme — the user needs to re-scan them.
let _migrationToastShown = false;
function _checkMigration(){
  if(!store._needsMigration || _migrationToastShown) return;
  const lowerKeys = Object.keys(store.g||{}).filter(k=>{
    const c=k.charCodeAt(0);
    return (c>=97&&c<=122)||'äöü'.includes(k); // a-z, äöü
  });
  if(!lowerKeys.length) return; // no lowercase stored, no issue
  _migrationToastShown = true;
  setTimeout(()=>{
    showToast('⚠️ Kleinbuchstaben bitte neu einscannen – das Format wurde verbessert.');
  }, 800);
}

async function saveProfile(){
  await openDB();
  const tx=db.transaction('profiles','readwrite');
  tx.objectStore('profiles').put({name:'default',g:store.toJSON(),ts:Date.now()});
  showToast('Profil gespeichert ✓');
}
async function loadProfile(){
  await openDB();
  const tx=db.transaction('profiles','readonly');
  const profile=await new Promise((resolve,reject)=>{
    const req=tx.objectStore('profiles').get('default');
    req.onsuccess=()=>resolve(req.result||null);
    req.onerror=()=>reject(req.error||new Error('Lokales Zeichenprofil konnte nicht gelesen werden.'));
    tx.onabort=()=>reject(tx.error||new Error('Laden des lokalen Zeichenprofils wurde abgebrochen.'));
  });
  if(!profile) return false;
  if(typeof profile.g!=='string') throw new Error('Das lokale Zeichenprofil hat ein ungültiges Format.');
  store.fromJSON(profile.g);
  _checkMigration();
  _reconcileCustomChars();
  buildGrid();refreshChar();updateProg();schedRender();
  return true;
}
async function persistProfile(){
  await openDB();
  const tx=db.transaction('profiles','readwrite');
  tx.objectStore('profiles').put({name:'default',g:store.toJSON(),ts:Date.now()});
  _dirty.glyphs = true;
  // Mark as pending upload so this survives a page reload before the scan modal is closed
  localStorage.setItem('mw-glyphs-dirty', '1');
  // Do NOT scheduleSync() here — glyphs are saved locally on every scan.
  // Cloud sync happens once when the scan modal is closed (bandwidth-friendly).
  updateGlyphLimitBar();
}

// ═══════════════════════════════════════════════════════════
// SETTINGS PERSISTENCE (Cookies)
// ═══════════════════════════════════════════════════════════
function saveSettings(){
  if(typeof window.syncCfg==='function')window.syncCfg();
  normalizeAllRangeControls();
  const pgcBtn=(document.querySelector('.pg-swatch.on')||{}).id||'pgc-white';
  const pgc=getComputedStyle(document.documentElement).getPropertyValue('--page-bg').trim()||'#FFFFFF';
  const s={
    ls:  document.getElementById('ls-sl').value,
    ws:  document.getElementById('ws-sl').value,
    lh:  document.getElementById('lh-sl').value,
    lhManual: _lineHeightManual,
    sw:  currentStrokeFactor(),
    fs:  document.getElementById('fs-sl').value,
    jit: document.getElementById('jit-sl').value,
    realisticHandwriting: parseFloat(document.getElementById('jit-sl').value)>0,
    ps:  document.getElementById('ps').value,
    ink: document.getElementById('ink-col').value,
    lin: currentLin,
    paperTemplateAuto: window.isPaperTemplateAuto?.() !== false,
    pgc: pgc,
    pgf: getComputedStyle(document.documentElement).getPropertyValue('--page-fg').trim()||'#D0D2D3',
    pgs: currentPageStripe||'',
    pgcBtn: pgcBtn,
    customColors: JSON.stringify(customPageColors),
    fmt: currentPageFormat,
    ori: currentOrientation,
    customW: PAGE_W,
    customH: PAGE_H,
    showRedMargin: window.showRedMargin !== false
  };
  // Only persist margin values when the user explicitly moved a slider
  if(_marginOverride){
    s.mT=document.getElementById('marginT-sl')?.value||'66';
    s.mB=document.getElementById('marginB-sl')?.value||'60';
    s.mL=document.getElementById('marginL-sl')?.value||'72';
    s.mR=document.getElementById('marginR-sl')?.value||'32';
  }
  const exp=new Date(Date.now()+365*24*60*60*1000).toUTCString();
  document.cookie='mw-settings='+encodeURIComponent(JSON.stringify(s))+';expires='+exp+';path=/;SameSite=Lax';
  _dirty.settings = true;
  scheduleSync();
}

let previewSettingsSaveTimer=null;
let previewStrokePresetDirty=false;
function schedulePreviewSettingsSave(strokePreset=false){
  if(strokePreset===true)previewStrokePresetDirty=true;
  clearTimeout(previewSettingsSaveTimer);
  previewSettingsSaveTimer=setTimeout(flushPreviewSettingsSave,200);
}

function flushPreviewSettingsSave(){
  if(previewSettingsSaveTimer===null)return;
  clearTimeout(previewSettingsSaveTimer);
  previewSettingsSaveTimer=null;
  if(previewStrokePresetDirty){
    previewStrokePresetDirty=false;
    persistActiveStrokePreset();
  }
  saveSettings();
}

window.addEventListener('pagehide',flushPreviewSettingsSave);
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='hidden')flushPreviewSettingsSave();
});

function saveSettingsLocal(){
  if(typeof window.syncCfg==='function')window.syncCfg();
  normalizeAllRangeControls();
  const pgcBtn=(document.querySelector('.pg-swatch.on')||{}).id||'pgc-white';
  const pgc=getComputedStyle(document.documentElement).getPropertyValue('--page-bg').trim()||'#FFFFFF';
  const s={
    ls:  document.getElementById('ls-sl').value,
    ws:  document.getElementById('ws-sl').value,
    lh:  document.getElementById('lh-sl').value,
    lhManual: _lineHeightManual,
    sw:  currentStrokeFactor(),
    fs:  document.getElementById('fs-sl').value,
    jit: document.getElementById('jit-sl').value,
    realisticHandwriting: parseFloat(document.getElementById('jit-sl').value)>0,
    ps:  document.getElementById('ps').value,
    ink: document.getElementById('ink-col').value,
    lin: currentLin,
    paperTemplateAuto: window.isPaperTemplateAuto?.() !== false,
    pgc: pgc,
    pgf: getComputedStyle(document.documentElement).getPropertyValue('--page-fg').trim()||'#D0D2D3',
    pgs: currentPageStripe||'',
    pgcBtn: pgcBtn,
    customColors: JSON.stringify(customPageColors),
    fmt: currentPageFormat,
    ori: currentOrientation,
    customW: PAGE_W,
    customH: PAGE_H,
    showRedMargin: window.showRedMargin !== false
  };
  if(_marginOverride){
    s.mT=document.getElementById('marginT-sl')?.value||'66';
    s.mB=document.getElementById('marginB-sl')?.value||'60';
    s.mL=document.getElementById('marginL-sl')?.value||'72';
    s.mR=document.getElementById('marginR-sl')?.value||'32';
  }
  const exp=new Date(Date.now()+365*24*60*60*1000).toUTCString();
  document.cookie='mw-settings='+encodeURIComponent(JSON.stringify(s))+';expires='+exp+';path=/;SameSite=Lax';
}

function loadSettings(){
  try{
    const savedDefault=JSON.parse(localStorage.getItem('mw-default-format')||'null');
    if(savedDefault && typeof savedDefault.key==='string'){
      _defaultPageFormat=savedDefault.key;
    }
  }catch{}
  const match=document.cookie.split(';').map(c=>c.trim()).find(c=>c.startsWith('mw-settings='));
  if(!match) return;
  try{
    const s=JSON.parse(decodeURIComponent(match.slice('mw-settings='.length)));
    _lineHeightManual=s.lhManual===true;
    function setEl(id,v){const el=document.getElementById(id);if(el){el.value=v;normalizeRangeControl(el);} }
    // Restore page format first so pages are rebuilt before lin/color redraw
    if(s.fmt){
      currentPageFormat=s.fmt;
      currentOrientation=s.ori||'portrait';
      if(s.fmt==='custom'){
        const widthPt=pxToPt(parseInt(s.customW)||794);
        const heightPt=pxToPt(parseInt(s.customH)||1123);
        const size=getPageSizePoints('custom',currentOrientation,{width:widthPt,height:heightPt});
        PAGE_W=ptToPx(size.width);
        PAGE_H=ptToPx(size.height);
      } else {
        const fmt=PAGE_FORMATS.find(f=>f.key===s.fmt);
        if(fmt){
          const pt=getFmtPt(fmt,s.ori||'portrait');
          PAGE_W=ptToPx(pt.w); PAGE_H=ptToPx(pt.h);
          // Pre-set currentLin so ensurePages draws pages with the correct rule style
          if(fmt.linStyle) currentLin=fmt.linStyle;
        }
      }
      // Also honour the saved lin if provided (takes priority over format default)
      if(s.lin) currentLin=s.lin;
      _applyPageDimensions();
      ensurePages(0);
      ensurePages(1);
      updateFmtToolbarLabel();
    }
    if(s.ls  != null){setEl('ls-sl',s.ls);  const lbl=document.getElementById('ls-val'); if(lbl)lbl.textContent=parseFloat(s.ls).toFixed(2);}
    if(s.ws  != null){setEl('ws-sl',s.ws);  const lbl=document.getElementById('ws-val'); if(lbl)lbl.textContent=parseFloat(s.ws).toFixed(1);}
    if(s.lh  != null){setEl('lh-sl',s.lh);  const lbl=document.getElementById('lh-val'); if(lbl)lbl.textContent=parseFloat(s.lh).toFixed(2);}
    if(s.fs  != null){setEl('fs-sl',s.fs);  const lbl=document.getElementById('fs-val'); if(lbl)lbl.textContent=s.fs;}
    const realisticEnabled=s.realisticHandwriting!=null
      ?!!s.realisticHandwriting
      :s.jit!=null?parseFloat(s.jit)>0:false;
    setEl('jit-sl',realisticEnabled?'1':'0');
    const realisticLabel=document.getElementById('jit-val');
    if(realisticLabel)realisticLabel.textContent=realisticEnabled?'1.0':'0.0';
    const realisticButton=document.getElementById('realwrite-toolbar-btn');
    if(realisticButton)realisticButton.classList.toggle('is-disabled',!realisticEnabled);
    const realisticSwitch=document.getElementById('realistic-write-toggle');
    if(realisticSwitch){
      realisticSwitch.checked=realisticEnabled;
      realisticSwitch.setAttribute('aria-checked',String(realisticEnabled));
    }
    if(s.ps  != null){setEl('ps',s.ps);     const lbl=document.getElementById('ps-val'); if(lbl)lbl.textContent=s.ps;}
    if(s.ink != null){const el=document.getElementById('ink-col');if(el)el.value=s.ink;syncToolbarSetting('ink-col');}
    // Keep the previous stroke width when migrating older settings.
    if(!localStorage.getItem(PEN_STORAGE_KEY)&&(s.sw!=null||s.swPresets)){
      setPenState(penStateFromLegacy(s));
      savePenState();
    }
    if(s.lin)  setLin(s.lin,!window.isPaperTemplateAuto?.());
    if(s.showRedMargin != null){
      window.showRedMargin=!!s.showRedMargin;
      const checkbox=document.getElementById('show-red-margin');
      if(checkbox){
        checkbox.checked=window.showRedMargin;
        checkbox.setAttribute('aria-checked',String(window.showRedMargin));
      }
      pagesData.forEach(p=>drawLin(p.bgCtx,PAGE_W,PAGE_H,currentLin));
    }
    _linOverride=!window.isPaperTemplateAuto?.();
    // Snap marginT (and lineHeight) to the ruling grid so text baselines sit on the
    // lines immediately on load — same as confirmPageFormat() does after a format change.
    engine.cfg.marginT=66;
    _snapTextToFormatGrid();
    // After snapping, restore manually-saved margins (if any) — they override format defaults
    if(s.mT != null){
      function _rstMrgSl(id,valId,v){
        const el=document.getElementById(id); if(!el) return;
        el.value=v; syncPct(el);
        const lbl=document.getElementById(valId); if(lbl) lbl.textContent=el.value;
      }
      _rstMrgSl('marginT-sl','marginT-val',parseInt(s.mT)||66);
      _rstMrgSl('marginB-sl','marginB-val',parseInt(s.mB)||60);
      _rstMrgSl('marginL-sl','marginL-val',parseInt(s.mL)||72);
      _rstMrgSl('marginR-sl','marginR-val',parseInt(s.mR)||32);
      _marginOverride=true; // mark so next save persists them
    }
    if(s.pgs !== undefined) currentPageStripe = s.pgs||'';
    if(s.pgc) setPageColor(s.pgc, s.pgf||'#D0D2D3', s.pgcBtn||'', s.pgs||'');
    if(s.customColors){try{customPageColors=JSON.parse(s.customColors);localStorage.setItem('mw-custom-colors',s.customColors);}catch(e){}}
    renderCustomColors();
    loadStrokePresets();
  }catch(e){}
}

// ═══════════════════════════════════════════════════════════
// LAYOUT RESET
// ═══════════════════════════════════════════════════════════
const LAYOUT_DEFAULTS={
  'ls-sl': {value:'0.70', label:'ls-val',  fmt:v=>parseFloat(v).toFixed(2)},
  'ws-sl': {value:'2.0',  label:'ws-val',  fmt:v=>parseFloat(v).toFixed(1)},
  'lh-sl': {value:'1.6',  label:'lh-val',  fmt:v=>parseFloat(v).toFixed(2)},
  'sw-sl': {get value(){return String(STROKE_DEFAULTS.presets[getPenState().stroke.active]);}, label:'sw-val',  fmt:v=>parseFloat(v).toFixed(2)},
  'fs-sl': {value:'32',   label:'fs-val',  fmt:v=>v},
  'jit-sl':{value:'0.0',  label:'jit-val', fmt:v=>parseFloat(v).toFixed(1)},
  'ink-col':{value:'#000000'}
};
const SLIDER_RANGES={
  'ls-sl':{min:.5,max:1.5,step:.05},
  'ws-sl':{min:.5,max:3,step:.1},
  'lh-sl':{min:1,max:2.5,step:.05},
  'sw-sl':{min:STROKE_MM.min,max:STROKE_MM.max,step:STROKE_MM.step},
  'fs-sl':{min:12,max:32,step:2},
  'jit-sl':{min:0,max:3,step:.1},
  'ps':{min:1,max:8,step:.5},
  'marginT-sl':{min:0,max:220,step:2},
  'marginB-sl':{min:0,max:220,step:2},
  'marginL-sl':{min:0,max:220,step:2},
  'marginR-sl':{min:0,max:120,step:2},
  'toolbar-sw-sl':{min:STROKE_MM.min,max:STROKE_MM.max,step:STROKE_MM.step},
  'toolbar-fs-sl':{min:12,max:32,step:2}
};

function enhancePopupSliders(root=document){
  const labels={
    'jit-sl':['Unordentlichkeit','Unordentlichkeit verringern','Unordentlichkeit erhöhen','Unordentlichkeit zurücksetzen'],
    'ls-sl':['Zeichenabstand','Zeichenabstand verkleinern','Zeichenabstand vergrößern','Zeichenabstand zurücksetzen'],
    'ws-sl':['Wortabstand','Wortabstand verkleinern','Wortabstand vergrößern','Wortabstand zurücksetzen'],
    'lh-sl':['Zeilenabstand','Zeilenabstand verkleinern','Zeilenabstand vergrößern','Zeilenabstand zurücksetzen'],
    'marginT-sl':['Oberer Rand','Oberen Rand verkleinern','Oberen Rand vergrößern','Oberen Rand zurücksetzen'],
    'marginB-sl':['Unterer Rand','Unteren Rand verkleinern','Unteren Rand vergrößern','Unteren Rand zurücksetzen'],
    'marginL-sl':['Linker Rand','Linken Rand verkleinern','Linken Rand vergrößern','Linken Rand zurücksetzen'],
    'marginR-sl':['Rechter Rand','Rechten Rand verkleinern','Rechten Rand vergrößern','Rechten Rand zurücksetzen']
  };
  root.querySelectorAll('#layout-extra input[type="range"], #fmt-custom-sec input[type="range"], [data-document-settings-view] input[type="range"]').forEach(el=>{
    if(el.dataset.enhanced==='true'||el.closest('.setting-state-controls')) return;
    el.dataset.enhanced='true';
    const track=el.closest('.srow-track')||document.createElement('div');
    if(!track.classList.contains('srow-track')){
      track.className='toolbar-stepper';
      el.insertAdjacentElement('beforebegin',track);
      track.appendChild(el);
    }else{
      track.classList.add('toolbar-stepper');
    }

    const controlLabels=labels[el.id]||['Wert','Wert verringern','Wert erhöhen','Standardwert wiederherstellen'];
    const findButton=(selector,text,label)=>{
      let button=track.querySelector(selector);
      if(!button){
        button=document.createElement('button');
        button.type='button';
        button.textContent=text;
        track.appendChild(button);
      }
      button.classList.remove('slider-step');
      button.classList.add('glass-step-button');
      button.dataset.sliderLabelDe=label;
      return button;
    };
    if(el.closest('[data-document-settings-view]')){
      track.querySelectorAll('[data-slider-minus],[data-slider-plus]').forEach(button=>button.remove());
    }else{
      const minus=findButton(`[data-slider-minus="${el.id}"]`,'−',controlLabels[1]);
      minus.dataset.sliderMinus=el.id;
      const plus=findButton(`[data-slider-plus="${el.id}"]`,'+',controlLabels[2]);
      plus.dataset.sliderPlus=el.id;
      track.insertBefore(minus,el);
      track.insertBefore(plus,el.nextSibling);
    }

    const reset=findButton(`[data-slider-reset="${el.id}"]`,'↺',controlLabels[3]);
    reset.classList.remove('glass-step-button');
    reset.classList.add('slider-rst');
    reset.dataset.sliderReset=el.id;
    track.appendChild(reset);
  });
  updatePopupSliderLabels();
  if(window.lucide) lucide.createIcons();
}
function updatePopupSliderLabels(){
  document.querySelectorAll('[data-slider-label-de]').forEach(button=>{
    const label=button.dataset.sliderLabelDe;
    const translated=window.translateAppText?window.translateAppText(label):label;
    button.setAttribute('aria-label',translated);
    button.title=translated;
  });
}
window.addEventListener('uwrite-language-change',updatePopupSliderLabels);
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',()=>enhancePopupSliders(),{once:true});
else enhancePopupSliders();

function normalizeRangeControl(el){
  if(!el||el.type!=='range')return;
  const range=SLIDER_RANGES[el.id];
  if(!range)return;
  el.min=String(range.min);
  el.max=String(range.max);
  el.step=String(range.step);
  const value=parseFloat(el.value);
  el.value=String(Number.isFinite(value)?Math.max(parseFloat(el.min),Math.min(parseFloat(el.max),value)):range.min);
  syncPct(el);
}

function normalizeAllRangeControls(){
  Object.keys(SLIDER_RANGES).forEach(id=>{
    normalizeRangeControl(document.getElementById(id));
  });
}

// Stroke widths (mm) and the three presets are shared by all pens.
function currentStrokeFactor(){
  return mmToStrokeFactor(parseFloat(document.getElementById('sw-sl').value)||getActiveWidthMm()).toFixed(3);
}

function showActivePenWidth(){
  const sw=document.getElementById('sw-sl');
  if(!sw)return;
  sw.value=getActiveWidthMm();
  syncPct(sw);
  const label=document.getElementById('sw-val');
  if(label)label.textContent=getActiveWidthMm().toFixed(2);
}

function syncPenUI(){
  const state=getPenState();
  const pen=getActivePen();
  document.querySelectorAll('[data-pen-button]').forEach(button=>{
    const active=button.dataset.penButton===state.type;
    button.classList.toggle('active',active);
    button.setAttribute('aria-selected',String(active));
    button.tabIndex=active?0:-1;
  });
  document.querySelectorAll('[data-pen-icon]').forEach(icon=>{
    icon.toggleAttribute('hidden',icon.dataset.penIcon!==state.type);
  });
  document.getElementById('toolbar-pen-settings')?.setAttribute('aria-labelledby','pen-tab-'+state.type);
  document.querySelectorAll('[data-pen-setting]').forEach(row=>{
    const key=row.dataset.penSetting;
    row.hidden=!(key in pen);
    if(row.hidden)return;
    const slider=row.querySelector('input');
    slider.value=String(Math.round(pen[key]*100));
    syncPct(slider);
    row.querySelector('output').textContent=slider.value+' %';
  });
  syncStrokePresetUI();
}

function selectPen(type){
  if(!PEN_TYPES.includes(type)||type===getPenState().type)return;
  flushPreviewSettingsSave();
  getPenState().type=type;
  savePenState();
  showActivePenWidth();
  syncPenUI();
  saveSettings();
  schedRender();
  requestAnimationFrame(positionToolbarPopover);
}

function resetPens(types){
  flushPreviewSettingsSave();
  const state={...getPenState()};
  for(const type of types)delete state[type];
  setPenState(state);
  savePenState();
  showActivePenWidth();
  syncPenUI();
}

function loadStrokePresets(){
  loadPenState();
  showActivePenWidth();
  syncPenUI();
}

function syncStrokePresetUI(){
  const stroke=getPenState().stroke;
  const liveWidth=parseFloat(document.getElementById('sw-sl')?.value);
  document.querySelectorAll('[data-stroke-preset]').forEach(button=>{
    const index=parseInt(button.dataset.strokePreset,10);
    const active=index===stroke.active;
    const width=active&&Number.isFinite(liveWidth)?liveWidth:stroke.presets[index];
    button.classList.toggle('active',active);
    button.setAttribute('aria-pressed',String(active));
    button.title=width.toFixed(2)+' mm';
    button.querySelector('line')?.setAttribute('stroke-width',(width*PX_PER_MM).toFixed(2));
  });
  document.querySelectorAll('[data-stroke-preview]').forEach(line=>{
    const index=parseInt(line.dataset.strokePreview,10);
    const width=index===stroke.active&&Number.isFinite(liveWidth)?liveWidth:stroke.presets[index];
    line.setAttribute('stroke-width',(width*PX_PER_MM).toFixed(2));
  });
}

function activateStrokePreset(index){
  if(!Number.isInteger(index)||index<0||index>2)return;
  const sw=document.getElementById('sw-sl');
  if(!sw)return;
  flushPreviewSettingsSave();
  getPenState().stroke.active=index;
  savePenState();
  showActivePenWidth();
  syncStrokePresetUI();
  sw.dispatchEvent(new Event('input',{bubbles:true}));
}

function persistActiveStrokePreset(){
  const sw=document.getElementById('sw-sl');
  if(!sw)return;
  const stroke=getPenState().stroke;
  stroke.presets[stroke.active]=parseFloat(sw.value)||stroke.presets[stroke.active];
  setPenState(getPenState());
  savePenState();
  syncStrokePresetUI();
}

function resetSlider(id){
  const d=LAYOUT_DEFAULTS[id]; if(!d) return;
  const el=document.getElementById(id); if(!el) return;
  if(el.type==='range'){
    normalizeRangeControl(el);
    el.value=d.value;
    normalizeRangeControl(el);
    el.dispatchEvent(new Event('input',{bubbles:true}));
    el.dispatchEvent(new Event('change',{bubbles:true}));
    if(id==='lh-sl'){
      _lineHeightManual=false;
      _snapTextToFormatGrid();
      schedRender();
    }
  }else{
    el.value=d.value;
    saveSettings(); schedRender();
  }
  if(d.label){const lbl=document.getElementById(d.label);if(lbl)lbl.textContent=d.fmt(d.value);}
}

function resetAllLayout(){
  resetPens(PEN_TYPES);
  Object.keys(LAYOUT_DEFAULTS).forEach(resetSlider);
  ['T','B','L','R'].forEach(axis=>{
    const sl=document.getElementById('margin'+axis+'-sl');
    const lab=document.getElementById('margin'+axis+'-val');
    const defaultValue=axis==='T'?66:axis==='B'?60:axis==='L'?72:32;
    if(sl){sl.value=defaultValue;normalizeRangeControl(sl);}
    if(lab)lab.textContent=defaultValue;
  });
  _marginOverride=false;
  _lineHeightManual=false;
  _snapTextToFormatGrid();
  if(typeof syncCfg==='function')syncCfg();
  normalizeAllRangeControls();
  saveSettings();
  schedRender();
}

// ── THEME ──
function updateThemeColor(theme){
  const isDark = theme === 'dark' ||
    (theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const color = isDark ? '#171E27' : '#EAF3F8';
  document.querySelectorAll('meta[name="theme-color"]').forEach(meta=>{
    if(meta.getAttribute('content')!==color) meta.setAttribute('content',color);
  });
  const appleStatus=document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
  const statusBarStyle=isDark?'black':'default';
  if(appleStatus&&appleStatus.getAttribute('content')!==statusBarStyle){
    appleStatus.setAttribute('content',statusBarStyle);
  }
}

function setTheme(t){
  document.documentElement.dataset.theme=t;
  updateThemeColor(t);
  localStorage.setItem('mw-theme',t);
  _dirty.prefs=true; scheduleSync();
  const active={background:'var(--accent-lt)',borderColor:'var(--accent)',color:'var(--accent)'};
  const reset={background:'',borderColor:'',color:''};
  ['light','dark','auto'].forEach(k=>{
    const btn=document.getElementById('theme-btn-'+k);
    if(!btn) return;
    Object.assign(btn.style, k===t ? active : reset);
  });
}
function initTheme(){
  const saved=localStorage.getItem('mw-theme')||'auto';
  setThemeQuiet(saved);
}

window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
  updateThemeColor(document.documentElement.dataset.theme || 'auto');
});
function setThemeQuiet(t){
  document.documentElement.dataset.theme=t;
  updateThemeColor(t);
  const active={background:'var(--accent-lt)',borderColor:'var(--accent)',color:'var(--accent)'};
  const reset={background:'',borderColor:'',color:''};
  ['light','dark','auto'].forEach(k=>{
    const btn=document.getElementById('theme-btn-'+k);
    if(!btn) return;
    Object.assign(btn.style, k===t ? active : reset);
  });
}
const systemColorScheme = window.matchMedia('(prefers-color-scheme: dark)');
if(systemColorScheme.addEventListener){
  systemColorScheme.addEventListener('change',()=>{
    if(document.documentElement.dataset.theme==='auto') updateThemeColor('auto');
  });
}else{
  systemColorScheme.addListener(()=>{
    if(document.documentElement.dataset.theme==='auto') updateThemeColor('auto');
  });
}

// ── SETTINGS MODAL ──
function showSettingsPage(page='home',animate=true){
  const pages={home:'Einstellungen',general:'Allgemein',updates:'Aktualisierung',pwa:'App installieren',document:'Dokument',account:'Konto',plans:'Tarife',transfer:'Übertragen',support:'Support'};
  if(!Object.prototype.hasOwnProperty.call(pages,page)) page='home';
  const inner=document.querySelector('#settings-modal .smodal-inner');
  if(inner){
    inner.classList.remove('settings-slide-forward','settings-slide-back');
    if(animate){
      void inner.offsetWidth;
      inner.classList.add(page==='home'?'settings-slide-back':'settings-slide-forward');
    }
  }
  const home=document.getElementById('settings-home');
  const title=document.querySelector('#settings-modal .smodal-title');
  const back=document.getElementById('settings-back');
  if(home) home.style.display=page==='home'?'flex':'none';
  document.querySelectorAll('#settings-modal .settings-category').forEach(section=>{
    section.style.display=section.dataset.settingsPage===page?'flex':'none';
  });
  document.querySelectorAll('#settings-modal .settings-divider').forEach(divider=>divider.style.display='none');
  const footer=document.querySelector('#settings-modal .settings-footer');
  if(footer) footer.style.display='block';
  if(title) title.textContent=window.translateAppText?.(pages[page])||pages[page];
  if(back) back.style.display=page==='home'?'none':'inline-flex';
  if(inner){
    inner.scrollTop=0;
    inner.classList.toggle('settings-fit-page',page==='home'||page==='general');
  }
  if(window.lucide) lucide.createIcons();
  if(page==='account') window.refreshUMateQuota?.();
  if(page==='plans'){
    const card=document.querySelector('.account-plan-card');
    const host=document.getElementById('settings-plan-card-host');
    if(card&&host&&card.parentElement!==host) host.appendChild(card);
  }else{
    const card=document.querySelector('.account-plan-card');
    const host=document.getElementById('settings-plan-card-host');
    if(card&&host&&card.parentElement!==host) host.appendChild(card);
  }
  if(page==='transfer') window.updateMagicWriteTransferSection?.();
  if(page==='updates') window.loadAppChangelog?.();
  if(page==='support'&&!document.getElementById('support-thread-user-view')?.hidden){
    const loadSupportThread=window.loadAccountSupportThread;
    if(typeof loadSupportThread==='function'){
      loadSupportThread().catch(error=>window.showToast?.(window.translateAppText?.(error.message)||error.message));
    }
  }
}

function openSettings(scrollToKonto){
  const modal = document.getElementById('settings-modal');
  if(!modal) return;
  loadAppVersion();
  modal.classList.add('open');
  showSettingsPage(scrollToKonto===true?'account':'home',false);
  setThemeQuiet(localStorage.getItem('mw-theme')||'auto');
  updateAccountSection(true);
  window.updateMagicWriteTransferSection?.();
  _updateFingerToggleUI();
  window.resumeAccountPasswordResetCooldown?.();
  if(window.lucide) lucide.createIcons();
}
function openPlans(){
  openSettings();
  showSettingsPage('plans',false);
}
function closeSettings(suppressTransferDismiss=false){
  window.pauseAccountPasswordResetCooldown?.();
  const transferSection=document.querySelector('[data-settings-page="transfer"]');
  if(!suppressTransferDismiss && transferSection && transferSection.style.display==='flex'){
    window.dismissMagicWriteTransferIntent?.();
  }
  document.getElementById('settings-modal').classList.remove('open');
  if(window._installPromptPending) setTimeout(()=>window.showInstallNudge?.(),0);
}

async function copySupportEmail(){
  try{
    if(navigator.clipboard?.writeText){
      await navigator.clipboard.writeText('support.uwrite@gmail.com');
    }else{
      const input=document.createElement('textarea');
      input.value='support.uwrite@gmail.com';
      input.style.position='fixed';
      input.style.opacity='0';
      document.body.appendChild(input);
      input.select();
      if(!document.execCommand('copy')) throw new Error('copy failed');
      input.remove();
    }
    showToast?.('Support-E-Mail-Adresse kopiert');
  }catch(error){
    try{
      const input=document.createElement('textarea');
      input.value='support.uwrite@gmail.com';
      input.style.position='fixed';
      input.style.opacity='0';
      document.body.appendChild(input);
      input.select();
      const copied=document.execCommand('copy');
      input.remove();
      if(!copied) throw new Error('copy failed');
      showToast?.('Support-E-Mail-Adresse kopiert');
    }catch(fallbackError){
      showToast?.('Adresse konnte nicht kopiert werden');
    }
  }
}

Object.assign(window,{
  openSettings,
  openPlans,
  closeSettings,
  showSettingsPage,
  copySupportEmail,
  setTheme,
  setThemeQuiet,
  setPageColor
});

// ═══════════════════════════════════════════════════════════
// TOAST
// ═══════════════════════════════════════════════════════════
let toastT=null;
function showToast(msg){
  const t=document.getElementById('toast');
  t.textContent=msg;t.classList.add('show');
  clearTimeout(toastT);toastT=setTimeout(()=>t.classList.remove('show'),3200);
}

// ═══════════════════════════════════════════════════════════
// SLIDER PROGRESS SYNC
// ═══════════════════════════════════════════════════════════
function syncPct(el){
  const min=parseFloat(el.min)||0;
  const max=parseFloat(el.max)||100;
  const val=parseFloat(el.value)||0;
  const pct=((val-min)/(max-min)*100).toFixed(2)+'%';
  el.style.setProperty('--pct',pct);
  el.classList.toggle('range-at-max',val>=max);
  const minus=document.querySelector(`[data-slider-minus="${el.id}"]`);
  const plus=document.querySelector(`[data-slider-plus="${el.id}"]`);
  if(minus) minus.disabled=val<=min;
  if(plus) plus.disabled=val>=max;
  if(el.id==='sw-sl'||el.id==='fs-sl') syncToolbarSetting(el.id);
}

function adjustRangeSlider(id,direction){
  const el=document.getElementById(id);
  if(!el||el.type!=='range'||!direction) return;
  const min=Number.isFinite(parseFloat(el.min))?parseFloat(el.min):0;
  const max=Number.isFinite(parseFloat(el.max))?parseFloat(el.max):100;
  const step=parseFloat(el.step)||1;
  const current=parseFloat(el.value)||min;
  const raw=current+Math.sign(Number(direction))*step;
  const snapped=min+Math.round((raw-min)/step)*step;
  const next=Math.max(min,Math.min(max,snapped));
  el.value=String(Number(next.toFixed(6)));
  syncPct(el);
  el.dispatchEvent(new Event('input',{bubbles:true}));
  el.dispatchEvent(new Event('change',{bubbles:true}));
}

document.addEventListener('click',event=>{
  const preset=event.target.closest('[data-stroke-preset]');
  if(preset){
    activateStrokePreset(parseInt(preset.dataset.strokePreset,10));
    return;
  }
  const minus=event.target.closest('[data-slider-minus]');
  if(minus){
    const sourceId=minus.dataset.sliderMinus;
    const source=sourceId==='toolbar-sw-sl'
      ? document.getElementById('sw-sl')
      : sourceId==='toolbar-fs-sl'?document.getElementById('fs-sl'):document.getElementById(sourceId);
    if(source) adjustRangeSlider(source.id,-1);
    return;
  }
  const plus=event.target.closest('[data-slider-plus]');
  if(plus){
    const sourceId=plus.dataset.sliderPlus;
    const source=sourceId==='toolbar-sw-sl'
      ? document.getElementById('sw-sl')
      : sourceId==='toolbar-fs-sl'?document.getElementById('fs-sl'):document.getElementById(sourceId);
    if(source) adjustRangeSlider(source.id,1);
    return;
  }
  const reset=event.target.closest('[data-slider-reset]');
  if(reset){
    resetRangeSlider(reset.dataset.sliderReset);
  }
});

function resetRangeSlider(id){
  const el=document.getElementById(id);
  if(!el||el.type!=='range') return;
  const margin=id.match(/^margin([TBLR])-sl$/);
  if(margin){
    el.dataset.resetting='true';
    try{
      resetMarginToFormatDefault(margin[1]);
      el.dispatchEvent(new Event('input',{bubbles:true}));
      el.dispatchEvent(new Event('change',{bubbles:true}));
    }finally{
      delete el.dataset.resetting;
    }
    return;
  }else if(LAYOUT_DEFAULTS[id]){
    resetSlider(id);
    return;
  }else{
    el.value=el.defaultValue;
  }
  el.dispatchEvent(new Event('input',{bubbles:true}));
  el.dispatchEvent(new Event('change',{bubbles:true}));
}

let _activeToolbarSetting=null;
let _activeToolbarTrigger=null;
let _activeColorInputId=null;
let _activeColorTrigger=null;
let _colorHue=0,_colorSaturation=0,_colorBrightness=1;
let _colorFieldPosition=null;
let _colorPickerChanged=false;
let _recentColors=[];
let _recentColorsLoaded=false;
const RECENT_COLORS_STORAGE_KEY='mw-recent-colors';
const MAX_RECENT_COLORS=12;
const STANDARD_COLORS=[
  '#000000','#434343','#666666','#999999','#CCCCCC',
  '#FFFFFF','#F4CCCC','#FCE5CD','#FFF2CC','#D9EAD3',
  '#D0E0E3','#CFE2F3','#D9D2E9','#EAD1DC','#EA9999',
  '#F9CB9C','#FFE599','#B6D7A8','#A2C4C9','#9FC5E8',
  '#B4A7D6','#D5A6BD','#E06666','#F6B26B','#FFD966',
  '#93C47D','#76A5AF','#6FA8DC','#8E7CC3','#C27BA0'
];

function syncToolbarSetting(sourceId){
  const source=document.getElementById(sourceId);
  if(!source) return;
  document.querySelectorAll('[data-toolbar-setting]').forEach(control=>{
    if(control.dataset.toolbarSetting!==sourceId) return;
    control.value=source.value;
    if(control.type==='range') syncPct(control);
  });
  syncColorTrigger('ink-col',document.getElementById('ink-col')?.value||'#000000');
  if(sourceId==='sw-sl') syncStrokePresetUI();
  const currentValue=document.getElementById('toolbar-adjust-value');
  if(currentValue&&_activeToolbarSetting===sourceId){
    currentValue.textContent=sourceId==='sw-sl'?parseFloat(source.value).toFixed(2)+' mm':source.value;
  }
}

function syncAllToolbarSettings(){
  document.querySelectorAll('[data-toolbar-setting]').forEach(control=>{
    syncToolbarSetting(control.dataset.toolbarSetting);
  });
}

const switchStates=new WeakMap();

function switchTravel(switchEl){
  return switchEl.clientWidth-24;
}

function setSwitch(switchEl,checked){
  const next=!!checked;
  let state=switchStates.get(switchEl);
  if(!state){
    state={checked:next,position:next?1:0,dragging:false,moved:false,suppressClick:false};
    switchStates.set(switchEl,state);
  }
  switchEl.checked=next;
  switchEl.setAttribute('aria-checked',String(next));
  switchEl.classList.toggle('on',next);
  state.checked=next;
  state.position=next?1:0;
  switchEl.style.removeProperty('--switch-drag-x');
}

function dispatchSwitchChange(switchEl,checked){
  setSwitch(switchEl,checked);
  switchEl.dispatchEvent(new CustomEvent('switchchange',{bubbles:true,detail:{checked}}));
}

function initializeSwitches(){
  const switches=Array.from(document.querySelectorAll('.switch-control'));
  switches.forEach(switchEl=>{
    setSwitch(switchEl,switchEl.getAttribute('aria-checked')==='true');
    const state=switchStates.get(switchEl);
    switchEl.addEventListener('pointerdown',event=>{
      if(event.isPrimary===false||(event.pointerType==='mouse'&&event.button!==0))return;
      state.dragging=true;
      state.moved=false;
      state.startX=event.clientX;
      state.startPosition=state.checked?1:0;
      state.position=state.startPosition;
      switchEl.classList.add('dragging');
      switchEl.style.setProperty('--switch-drag-x',`${state.position*switchTravel(switchEl)}px`);
      switchEl.setPointerCapture(event.pointerId);
    });
    switchEl.addEventListener('pointermove',event=>{
      if(!state.dragging)return;
      const dx=event.clientX-state.startX;
      state.moved=state.moved||Math.abs(dx)>3;
      state.position=Math.max(0,Math.min(1,state.startPosition+dx/switchTravel(switchEl)));
      switchEl.style.setProperty('--switch-drag-x',`${state.position*switchTravel(switchEl)}px`);
    });
    const finish=(event,cancelled)=>{
      if(!state.dragging)return;
      state.dragging=false;
      switchEl.classList.remove('dragging');
      switchEl.style.removeProperty('--switch-drag-x');
      if(cancelled){
        state.position=state.checked?1:0;
        return;
      }
      if(!state.moved)return;
      state.suppressClick=true;
      window.setTimeout(()=>{state.suppressClick=false;},0);
      dispatchSwitchChange(switchEl,state.position>=.5);
      event.preventDefault();
    };
    switchEl.addEventListener('pointerup',event=>finish(event,false));
    switchEl.addEventListener('pointercancel',event=>finish(event,true));
    switchEl.addEventListener('click',event=>{
      if(state.suppressClick){
        state.suppressClick=false;
        event.preventDefault();
        return;
      }
      dispatchSwitchChange(switchEl,!state.checked);
    });
  });
  const switchObserver=new MutationObserver(records=>{
    for(const record of records){
      const switchEl=record.target;
      const state=switchStates.get(switchEl);
      if(!state)continue;
      const checked=switchEl.getAttribute('aria-checked')==='true';
      switchEl.checked=checked;
      switchEl.classList.toggle('on',checked);
      if(state.checked===checked)continue;
      state.checked=checked;
      state.position=checked?1:0;
      switchEl.classList.remove('dragging');
      switchEl.style.removeProperty('--switch-drag-x');
    }
  });
  switches.forEach(switchEl=>switchObserver.observe(switchEl,{attributes:true,attributeFilter:['aria-checked']}));

  const red=document.getElementById('show-red-margin');
  if(red) red.addEventListener('switchchange',event=>setShowRedMargin(event.detail.checked));
  const realisticWrite=document.getElementById('realistic-write-toggle');
  if(realisticWrite) realisticWrite.addEventListener('switchchange',event=>{
    if(window.setRealisticHandwriting) window.setRealisticHandwriting(event.detail.checked);
  });
  const finger=document.getElementById('finger-toggle');
  if(finger) finger.addEventListener('switchchange',event=>setFingerDraw(event.detail.checked));
  const autoPaperTemplate=document.getElementById('auto-paper-template');
  if(autoPaperTemplate){
    autoPaperTemplate.addEventListener('switchchange',event=>{
      window.setPaperTemplateAuto?.(event.detail.checked);
    });
  }
  const paperTemplateInfo=document.querySelector('.paper-template-info');
  const paperTemplateTooltip=document.getElementById('auto-paper-template-tooltip');
  if(paperTemplateInfo&&paperTemplateTooltip){
    const toggleTooltip=()=> {
      const opening=paperTemplateTooltip.hidden;
      paperTemplateTooltip.hidden=!opening;
      paperTemplateInfo.setAttribute('aria-expanded',String(opening));
    };
    paperTemplateInfo.addEventListener('click',event=>{
      event.preventEventDefault?.();
      event.stopPropagation();
      toggleTooltip();
    });
    document.addEventListener('click',event=>{
      if(!paperTemplateInfo.contains(event.target)&&
         !paperTemplateTooltip.contains(event.target)){
        paperTemplateTooltip.hidden=true;
        paperTemplateInfo.setAttribute('aria-expanded','false');
      }
    });
  }
}

function initializeDocumentToolbarSettings(){
  const inspector=document.getElementById('panel-right');
  const controls=document.getElementById('toolbar-document-controls');
  if(!inspector||!controls) return;
  inspector.querySelectorAll('[data-document-settings-view]').forEach(section=>{
    const view=controls.querySelector(`#toolbar-document-view-${section.dataset.documentSettingsView}`);
    if(!view) throw new Error(`Missing document settings view: ${section.dataset.documentSettingsView}`);
    view.appendChild(section);
  });
  initializeDocumentSettingsTabs();
}

function syncColorTrigger(inputId,color){
  const trigger=Array.from(document.querySelectorAll('[data-color-picker-trigger]'))
    .find(button=>button.dataset.colorPickerTrigger===inputId);
  if(trigger) trigger.style.backgroundColor=color;
}

function hexToHsv(hex){
  const normalized=/^#[0-9a-f]{6}$/i.test(hex)?hex.slice(1):'1C1917';
  const r=parseInt(normalized.slice(0,2),16)/255;
  const g=parseInt(normalized.slice(2,4),16)/255;
  const b=parseInt(normalized.slice(4,6),16)/255;
  const max=Math.max(r,g,b),min=Math.min(r,g,b),delta=max-min;
  let hue=0;
  if(delta){
    if(max===r) hue=60*(((g-b)/delta)%6);
    else if(max===g) hue=60*((b-r)/delta+2);
    else hue=60*((r-g)/delta+4);
  }
  if(hue<0) hue+=360;
  return{hue,saturation:max?delta/max:0,brightness:max};
}

function hsvToRgb(hue,saturation,brightness){
  const chroma=brightness*saturation;
  const segment=hue/60;
  const x=chroma*(1-Math.abs(segment%2-1));
  const rgb=segment<1?[chroma,x,0]:segment<2?[x,chroma,0]:segment<3?[0,chroma,x]:segment<4?[0,x,chroma]:segment<5?[x,0,chroma]:[chroma,0,x];
  const match=brightness-chroma;
  return rgb.map(value=>value+match);
}

function hsvToHex(hue,saturation,brightness){
  return '#'+hsvToRgb(hue,saturation,brightness)
    .map(value=>Math.round(value*255).toString(16).padStart(2,'0')).join('');
}

function normalizeHexColor(value){
  if(typeof value!=='string') return null;
  const digits=value.trim().replace(/^#/,'');
  if(/^[0-9a-f]{3}$/i.test(digits)){
    return '#'+Array.from(digits,character=>character+character).join('').toUpperCase();
  }
  if(/^[0-9a-f]{6}$/i.test(digits)) return '#'+digits.toUpperCase();
  return null;
}

function getColorFieldMaxRadius(){
  return 0.5;
}

const COLOR_FIELD_TONE_POWER=1.12;

function colorFieldCoordinatesToHsv(x,y){
  return{
    saturation:Math.pow(x,COLOR_FIELD_TONE_POWER),
    brightness:1-Math.pow(y,COLOR_FIELD_TONE_POWER)
  };
}

function colorFieldHsvToCoordinates(saturation,brightness){
  const inversePower=1/COLOR_FIELD_TONE_POWER;
  return{
    x:Math.pow(saturation,inversePower),
    y:Math.pow(1-brightness,inversePower)
  };
}

function squareToColorFieldPosition(x,y,maxRadius=getColorFieldMaxRadius()){
  const squareX=x*2-1;
  const squareY=y*2-1;
  const diskX=squareX*Math.sqrt(Math.max(0,1-squareY*squareY/2));
  const diskY=squareY*Math.sqrt(Math.max(0,1-squareX*squareX/2));
  return{x:0.5+diskX*maxRadius,y:0.5+diskY*maxRadius};
}

function colorFieldPositionToSquare(x,y,maxRadius=getColorFieldMaxRadius()){
  const dx=x-0.5;
  const dy=y-0.5;
  const distance=Math.hypot(dx,dy);
  if(!distance) return{x:0.5,y:0.5};
  const radialScale=Math.min(1,maxRadius/distance)/maxRadius;
  const diskX=dx*radialScale;
  const diskY=dy*radialScale;
  const difference=diskX*diskX-diskY*diskY;
  const discriminant=Math.max(0,(2-difference)*(2-difference)-8*diskY*diskY);
  const squareY=Math.max(0,Math.min(1,((2-difference)-Math.sqrt(discriminant))/2));
  const squareX=Math.max(0,Math.min(1,squareY+difference));
  // Invert the smooth square-to-disk mapping using squared coordinates.
  return{
    x:0.5+Math.sign(diskX)*Math.sqrt(squareX)/2,
    y:0.5+Math.sign(diskY)*Math.sqrt(squareY)/2
  };
}

function constrainColorFieldPosition(x,y){
  const maxRadius=getColorFieldMaxRadius();
  let dx=x-0.5;
  let dy=y-0.5;
  const distance=Math.hypot(dx,dy);
  if(distance>maxRadius){
    const scale=maxRadius/distance;
    dx*=scale;
    dy*=scale;
  }
  return{x:0.5+dx,y:0.5+dy};
}

function findColorFieldPosition(hex){
  const hsv=hexToHsv(hex);
  const saturation=hsv.brightness===0?1:hsv.saturation;
  const coordinates=colorFieldHsvToCoordinates(saturation,hsv.brightness);
  return squareToColorFieldPosition(coordinates.x,coordinates.y);
}

let colorFieldGeometry=null;

function renderColorField(field,hue){
  const rect=field.getBoundingClientRect();
  const pixelRatio=Math.max(1.5,Math.min(2,window.devicePixelRatio||1));
  const width=Math.max(1,Math.round(rect.width*pixelRatio));
  const height=Math.max(1,Math.round(rect.height*pixelRatio));
  const hueKey=String(hue);
  if(field.width===width&&field.height===height&&field.dataset.renderedHue===hueKey) return;
  if(field.width!==width)field.width=width;
  if(field.height!==height)field.height=height;
  const context=field.getContext('2d',{alpha:true});
  if(!context) throw new Error('Canvas 2D context is unavailable for the color picker.');
  if(!colorFieldGeometry||colorFieldGeometry.width!==width||colorFieldGeometry.height!==height){
    const base=document.createElement('canvas');
    const mask=document.createElement('canvas');
    const tint=document.createElement('canvas');
    [base,mask,tint].forEach(canvas=>{canvas.width=width;canvas.height=height;});
    const baseContext=base.getContext('2d');
    const maskContext=mask.getContext('2d');
    const tintContext=tint.getContext('2d');
    if(!baseContext||!maskContext||!tintContext) throw new Error('Canvas 2D context is unavailable for the color picker.');
    const baseImage=baseContext.createImageData(width,height);
    const maskImage=maskContext.createImageData(width,height);
    const maxRadius=getColorFieldMaxRadius();
    for(let y=0;y<height;y++){
      const dy=(y+0.5)/height-0.5;
      for(let x=0;x<width;x++){
        const dx=(x+0.5)/width-0.5;
        if(Math.hypot(dx,dy)>0.5) continue;
        const square=colorFieldPositionToSquare(0.5+dx,0.5+dy,maxRadius);
        const {saturation,brightness}=colorFieldCoordinatesToHsv(square.x,square.y);
        const index=(y*width+x)*4;
        const value=Math.round(brightness*(1-saturation)*255);
        baseImage.data[index]=baseImage.data[index+1]=baseImage.data[index+2]=value;
        baseImage.data[index+3]=255;
        maskImage.data[index]=maskImage.data[index+1]=maskImage.data[index+2]=255;
        maskImage.data[index+3]=Math.round(brightness*saturation*255);
      }
    }
    baseContext.putImageData(baseImage,0,0);
    maskContext.putImageData(maskImage,0,0);
    colorFieldGeometry={width,height,base,mask,tint,tintContext};
  }
  const {base,mask,tint,tintContext}=colorFieldGeometry;
  const rgb=hsvToRgb(hue,1,1).map(value=>Math.round(value*255));
  tintContext.globalCompositeOperation='copy';
  tintContext.drawImage(mask,0,0);
  tintContext.globalCompositeOperation='source-in';
  tintContext.fillStyle=`rgb(${rgb.join(',')})`;
  tintContext.fillRect(0,0,width,height);
  context.globalCompositeOperation='copy';
  context.drawImage(base,0,0);
  context.globalCompositeOperation='lighter';
  context.drawImage(tint,0,0);
  context.globalCompositeOperation='source-over';
  field.dataset.renderedHue=hueKey;
}

function updateGlobalColorPicker(applyChange=true){
  const field=document.getElementById('global-color-field');
  const hueRing=document.getElementById('global-color-hue-ring');
  const english=window.getAppLanguage?.()==='en';
  const color=hsvToHex(_colorHue,_colorSaturation,_colorBrightness);
  if(field){
    renderColorField(field,_colorHue);
    if(!_colorFieldPosition) _colorFieldPosition=findColorFieldPosition(color);
    const {x,y}=_colorFieldPosition;
    const fieldWrap=field.closest('.global-color-field-wrap');
    fieldWrap?.style.setProperty('--color-cursor-x',(x*100)+'%');
    fieldWrap?.style.setProperty('--color-cursor-y',(y*100)+'%');
    field.setAttribute('aria-valuenow',String(Math.round(_colorSaturation*100)));
    field.setAttribute('aria-valuetext',english
      ? `${color.toUpperCase()}, saturation ${Math.round(_colorSaturation*100)}%, brightness ${Math.round(_colorBrightness*100)}%`
      : `${color.toUpperCase()}, Sättigung ${Math.round(_colorSaturation*100)}%, Helligkeit ${Math.round(_colorBrightness*100)}%`);
  }
  if(hueRing){
    const angle=(_colorHue-90)*Math.PI/180;
    hueRing.style.setProperty('--color-hue-cursor-x',(50+Math.cos(angle)*45)+'%');
    hueRing.style.setProperty('--color-hue-cursor-y',(50+Math.sin(angle)*45)+'%');
    hueRing.setAttribute('aria-valuenow',String(Math.round(_colorHue)));
    hueRing.setAttribute('aria-valuetext',`${color.toUpperCase()}, ${english?'hue':'Farbton'} ${Math.round(_colorHue)}°`);
  }
  const hexInput=document.getElementById('global-color-hex');
  if(hexInput){
    hexInput.placeholder=color.toUpperCase();
    if(document.activeElement!==hexInput){
      hexInput.value='';
      hexInput.setAttribute('aria-invalid','false');
    }
  }
  const input=_activeColorInputId&&document.getElementById(_activeColorInputId);
  if(!input) return;
  input.value=color;
  syncColorTrigger(_activeColorInputId,color);
  if(applyChange){
    _colorPickerChanged=true;
    input.dispatchEvent(new Event('input',{bubbles:true}));
  }
}

window.addEventListener('uwrite-language-change',()=>{
  const picker=document.getElementById('global-color-picker');
  if(picker&&!picker.hidden)updateGlobalColorPicker(false);
});

function getRecentColors(){
  if(_recentColorsLoaded) return _recentColors;
  _recentColorsLoaded=true;
  try{
    const stored=JSON.parse(localStorage.getItem(RECENT_COLORS_STORAGE_KEY)||'[]');
    if(Array.isArray(stored)){
      _recentColors=stored.filter(color=>typeof color==='string'&&/^#[0-9a-f]{6}$/i.test(color))
        .map(color=>color.toUpperCase()).slice(0,MAX_RECENT_COLORS);
    }
  }catch(error){
    console.warn('Unable to load recent color selections.',error);
  }
  return _recentColors;
}

function recordRecentColor(color){
  if(!/^#[0-9a-f]{6}$/i.test(color)) return;
  _recentColors=[color.toUpperCase(),...getRecentColors().filter(recent=>recent!==color.toUpperCase())]
    .slice(0,MAX_RECENT_COLORS);
  try{
    localStorage.setItem(RECENT_COLORS_STORAGE_KEY,JSON.stringify(_recentColors));
  }catch(error){
    console.error('Unable to save recent color selections.',error);
  }
}

function renderColorSwatches(containerId,colors){
  const container=document.getElementById(containerId);
  if(!container) return;
  container.replaceChildren();
  if(containerId==='global-color-standard-swatches'){
    const activeInput=_activeColorInputId&&document.getElementById(_activeColorInputId);
    const defaultColor=activeInput?.defaultValue;
    if(typeof defaultColor==='string'&&/^#[0-9a-f]{6}$/i.test(defaultColor)){
      const defaultOption=document.createElement('button');
      defaultOption.className='global-color-swatch global-color-default-option';
      defaultOption.type='button';
      defaultOption.style.setProperty('--default-color',defaultColor);
      defaultOption.dataset.colorValue=defaultColor;
      defaultOption.title='Standardfarbe';
      defaultOption.setAttribute('aria-label','Standardfarbe');
      defaultOption.setAttribute('aria-pressed',String(defaultColor.toUpperCase()===activeInput.value.toUpperCase()));
      defaultOption.textContent='Standardfarbe';
      container.appendChild(defaultOption);
    }
  }
  if(!colors.length){
    const emptyState=document.createElement('p');
    emptyState.className='global-color-empty';
    emptyState.textContent='Noch keine zuletzt verwendeten Farben';
    container.appendChild(emptyState);
    return;
  }
  const activeInput=_activeColorInputId&&document.getElementById(_activeColorInputId);
  const selectedColor=activeInput?.value.toUpperCase();
  colors.forEach(color=>{
    const swatch=document.createElement('button');
    swatch.className='global-color-swatch';
    swatch.type='button';
    swatch.style.backgroundColor=color;
    swatch.dataset.colorValue=color;
    swatch.title=color;
    swatch.setAttribute('aria-label',color);
    swatch.setAttribute('aria-pressed',String(color===selectedColor));
    container.appendChild(swatch);
  });
}

function updateTabIndicator(tabList,tabSelector,tab,animate=true){
  const activeTab=tab||tabList?.querySelector(`${tabSelector}[aria-selected="true"]`);
  if(!tabList||!activeTab) return;
  const listRect=tabList.getBoundingClientRect();
  const tabRect=activeTab.getBoundingClientRect();
  if(!animate) tabList.classList.add('is-positioning');
  tabList.style.setProperty('--color-tab-indicator-x',`${tabRect.left-listRect.left}px`);
  tabList.style.setProperty('--color-tab-indicator-width',`${tabRect.width}px`);
  if(!animate) requestAnimationFrame(()=>tabList.classList.remove('is-positioning'));
}

function updateColorTabIndicator(tab,animate=true){
  updateTabIndicator(
    document.querySelector('#global-color-picker .global-color-tabs'),
    '[data-color-view-tab]',
    tab,
    animate
  );
}

function updateDocumentTabIndicator(tab,animate=true){
  updateTabIndicator(
    document.querySelector('#toolbar-document-panel .toolbar-document-tabs'),
    '[data-document-view-tab]',
    tab,
    animate
  );
}

function initializeTabNavigation({tabList,tabSelector,getViewName,onSelect,updateIndicator}){
  if(!tabList) return;
  tabList.addEventListener('click',event=>{
    if(!(event.target instanceof Element)) return;
    const tab=event.target.closest(tabSelector);
    if(tab) onSelect(getViewName(tab));
  });
  tabList.addEventListener('keydown',event=>{
    if(!(event.target instanceof HTMLButtonElement)||!event.target.matches(tabSelector)) return;
    const tabs=Array.from(tabList.querySelectorAll(tabSelector));
    const currentIndex=tabs.indexOf(event.target);
    let nextIndex=currentIndex;
    if(event.key==='ArrowRight') nextIndex=(currentIndex+1)%tabs.length;
    else if(event.key==='ArrowLeft') nextIndex=(currentIndex-1+tabs.length)%tabs.length;
    else if(event.key==='Home') nextIndex=0;
    else if(event.key==='End') nextIndex=tabs.length-1;
    else return;
    event.preventDefault();
    const nextTab=tabs[nextIndex];
    nextTab.focus();
    onSelect(getViewName(nextTab),true);
  });
  initializeLiquidTabBar(tabList,{
    tabSelector,
    onSelect:tab=>onSelect(getViewName(tab))
  });
  updateIndicator(null,false);
}

function setDocumentSettingsView(viewName,focusTab=false){
  const panel=document.getElementById('toolbar-document-panel');
  if(!panel) return;
  const tab=panel.querySelector(`[data-document-view-tab="${viewName}"]`);
  const view=panel.querySelector(`[data-document-view-panel="${viewName}"]`);
  if(!tab||!view) return;
  const tabs=Array.from(panel.querySelectorAll('[data-document-view-tab]'));
  const previousTab=panel.querySelector('[data-document-view-tab][aria-selected="true"]');
  const previousIndex=tabs.indexOf(previousTab);
  const nextIndex=tabs.indexOf(tab);
  panel.querySelectorAll('[data-document-view-tab]').forEach(button=>{
    const selected=button===tab;
    button.setAttribute('aria-selected',String(selected));
    button.tabIndex=selected?0:-1;
  });
  panel.querySelectorAll('[data-document-view-panel]').forEach(viewPanel=>{
    viewPanel.hidden=viewPanel!==view;
  });
  panel.scrollTop=0;
  updateDocumentTabIndicator(tab);
  if(previousTab&&previousTab!==tab){
    animateTabPanel(view,nextIndex>previousIndex?'right':'left');
  }
  if(focusTab) tab.focus({preventScroll:true});
}

function initializeDocumentSettingsTabs(){
  const panel=document.getElementById('toolbar-document-panel');
  if(!panel) return;
  initializeTabNavigation({
    tabList:panel.querySelector('.toolbar-document-tabs'),
    tabSelector:'[data-document-view-tab]',
    getViewName:tab=>tab.dataset.documentViewTab,
    onSelect:viewName=>setDocumentSettingsView(viewName),
    updateIndicator:updateDocumentTabIndicator
  });
}

function setGlobalColorPickerView(viewName){
  const picker=document.getElementById('global-color-picker');
  if(!picker) return;
  const tab=picker.querySelector(`[data-color-view-tab="${viewName}"]`);
  const view=document.getElementById(`global-color-view-${viewName}`);
  if(!tab||!view) return;
  const tabs=Array.from(picker.querySelectorAll('[data-color-view-tab]'));
  const previousTab=picker.querySelector('[data-color-view-tab][aria-selected="true"]');
  const previousIndex=tabs.indexOf(previousTab);
  const nextIndex=tabs.indexOf(tab);
  if(_colorPickerChanged&&_activeColorInputId){
    const input=document.getElementById(_activeColorInputId);
    if(input) recordRecentColor(input.value);
    _colorPickerChanged=false;
  }
  tabs.forEach(button=>{
    const selected=button===tab;
    button.setAttribute('aria-selected',String(selected));
    button.tabIndex=selected?0:-1;
  });
  picker.querySelectorAll('.global-color-view').forEach(panel=>{
    panel.hidden=panel!==view;
  });
  updateColorTabIndicator(tab);
  if(previousTab&&previousTab!==tab){
    animateTabPanel(view,nextIndex>previousIndex?'right':'left');
  }
  if(viewName==='standard') renderColorSwatches('global-color-standard-swatches',STANDARD_COLORS);
  if(viewName==='recent') renderColorSwatches('global-color-recent-swatches',getRecentColors());
  if(viewName==='field') updateGlobalColorPicker(false);
}

function selectGlobalColor(color){
  const hsv=hexToHsv(color);
  _colorHue=hsv.hue;
  _colorSaturation=hsv.saturation;
  _colorBrightness=hsv.brightness;
  _colorFieldPosition=null;
  updateGlobalColorPicker();
  recordRecentColor(color);
  _colorPickerChanged=false;
  const activeTab=document.querySelector('#global-color-picker [data-color-view-tab][aria-selected="true"]');
  if(activeTab?.dataset.colorViewTab==='standard'){
    renderColorSwatches('global-color-standard-swatches',STANDARD_COLORS);
  }else if(activeTab?.dataset.colorViewTab==='recent'){
    renderColorSwatches('global-color-recent-swatches',getRecentColors());
  }
}

function applyGlobalHexInput(){
  const hexInput=document.getElementById('global-color-hex');
  const color=normalizeHexColor(hexInput?.value||'');
  if(!hexInput) return;
  hexInput.setAttribute('aria-invalid',String(!color));
  if(!color) return;
  const hsv=hexToHsv(color);
  _colorHue=hsv.hue;
  _colorSaturation=hsv.saturation;
  _colorBrightness=hsv.brightness;
  _colorFieldPosition=null;
  updateGlobalColorPicker();
}

function setColorFieldPosition(x,y){
  _colorFieldPosition=constrainColorFieldPosition(x,y);
  const square=colorFieldPositionToSquare(_colorFieldPosition.x,_colorFieldPosition.y);
  const color=colorFieldCoordinatesToHsv(square.x,square.y);
  _colorSaturation=color.saturation;
  _colorBrightness=color.brightness;
  updateGlobalColorPicker();
}

function updateColorFromField(event){
  const field=event.currentTarget;
  if(!(field instanceof HTMLElement)) return;
  const rect=field.getBoundingClientRect();
  if(!rect.width||!rect.height) return;
  const x=(event.clientX-rect.left)/rect.width;
  const y=(event.clientY-rect.top)/rect.height;
  setColorFieldPosition(x,y);
}

let hueRingDrag=null;
let huePickerFrame=null;

function flushHuePickerFrame(){
  if(huePickerFrame===null)return;
  cancelAnimationFrame(huePickerFrame);
  huePickerFrame=null;
  updateGlobalColorPicker();
}

function updateHueFromRing(event,geometry,dragging=false){
  const ring=event.currentTarget;
  if(!(ring instanceof HTMLElement)) return false;
  const rect=geometry?.rect||ring.getBoundingClientRect();
  if(!rect.width||!rect.height) return false;
  const dx=event.clientX-(rect.left+rect.width/2);
  const dy=event.clientY-(rect.top+rect.height/2);
  const outerRadius=Math.min(rect.width,rect.height)/2;
  const ringWidth=geometry?.ringWidth||parseFloat(getComputedStyle(ring).getPropertyValue('--color-hue-ring-width'))||15;
  const radius=Math.hypot(dx,dy);
  if(dragging ? radius<1 : radius<outerRadius-ringWidth||radius>outerRadius) return false;
  _colorHue=(Math.atan2(dy,dx)*180/Math.PI+450)%360;
  if(huePickerFrame===null){
    huePickerFrame=requestAnimationFrame(()=>{
      huePickerFrame=null;
      updateGlobalColorPicker();
    });
  }
  return true;
}

function positionGlobalColorPicker(){
  const picker=document.getElementById('global-color-picker');
  if(!picker||picker.hidden||!_activeColorTrigger) return;
  const anchor=_activeColorTrigger.getBoundingClientRect();
  const rect={width:picker.offsetWidth,height:picker.offsetHeight};
  const margin=10,gap=8;
  const below=anchor.bottom+gap;
  const top=below+rect.height<=window.innerHeight-margin?below:anchor.top-rect.height-gap;
  const left=anchor.left+(anchor.width-rect.width)/2;
  picker.style.top=Math.max(margin,Math.min(top,window.innerHeight-rect.height-margin))+'px';
  picker.style.left=Math.max(margin,Math.min(left,window.innerWidth-rect.width-margin))+'px';
}

function closeGlobalColorPicker(returnFocus=false){
  const picker=document.getElementById('global-color-picker');
  if(!picker||picker.hidden) return;
  flushHuePickerFrame();
  hueRingDrag=null;
  if(_colorPickerChanged&&_activeColorInputId){
    const input=document.getElementById(_activeColorInputId);
    if(input) recordRecentColor(input.value);
  }
  _colorPickerChanged=false;
  picker.hidden=true;
  if(_activeColorTrigger){
    _activeColorTrigger.setAttribute('aria-expanded','false');
    if(returnFocus) _activeColorTrigger.focus();
  }
  _activeColorInputId=null;
  _activeColorTrigger=null;
}

function openColorPicker(inputId,trigger){
  const picker=document.getElementById('global-color-picker');
  const input=document.getElementById(inputId);
  const colorTrigger=trigger||Array.from(document.querySelectorAll('[data-color-picker-trigger]'))
    .find(button=>button.dataset.colorPickerTrigger===inputId);
  if(!picker||!input||!colorTrigger) return;
  if(!picker.hidden&&_activeColorInputId===inputId){
    closeGlobalColorPicker();
    return;
  }
  closeToolbarPopover();
  closeGlobalColorPicker();
  _activeColorInputId=inputId;
  _activeColorTrigger=colorTrigger;
  colorTrigger.setAttribute('aria-expanded','true');
  const hexInput=document.getElementById('global-color-hex');
  if(hexInput){
    hexInput.value='';
    hexInput.setAttribute('aria-invalid','false');
  }
  const hsv=hexToHsv(input.value);
  _colorHue=hsv.hue;
  _colorSaturation=hsv.saturation;
  _colorBrightness=hsv.brightness;
  _colorFieldPosition=null;
  picker.hidden=false;
  updateGlobalColorPicker(false);
  const activeTab=picker.querySelector('[data-color-view-tab][aria-selected="true"]');
  if(activeTab?.dataset.colorViewTab==='standard') renderColorSwatches('global-color-standard-swatches',STANDARD_COLORS);
  if(activeTab?.dataset.colorViewTab==='recent') renderColorSwatches('global-color-recent-swatches',getRecentColors());
  positionGlobalColorPicker();
  requestAnimationFrame(()=>{
    updateColorTabIndicator(activeTab,false);
    const focusTarget=activeTab?.dataset.colorViewTab==='field'
      ? document.getElementById('global-color-field')
      : activeTab;
    focusTarget?.focus({preventScroll:true});
  });
}

function initGlobalColorPicker(){
  document.querySelectorAll('[data-color-picker-trigger]').forEach(trigger=>{
    const input=document.getElementById(trigger.dataset.colorPickerTrigger);
    if(input) trigger.style.backgroundColor=input.value;
  });
  const picker=document.getElementById('global-color-picker');
  const hexInput=document.getElementById('global-color-hex');
  hexInput?.addEventListener('input',applyGlobalHexInput);
  hexInput?.addEventListener('blur',()=>{
    const color=normalizeHexColor(hexInput.value);
    if(!color&&hexInput.value){
      showToast('Bitte einen Hex-Farbcode wie #AABBCC eingeben.');
    }
    hexInput.value='';
    hexInput.setAttribute('aria-invalid','false');
  });
  picker?.addEventListener('click',event=>{
    if(!(event.target instanceof Element)) return;
    const swatch=event.target.closest('.global-color-swatch');
    if(swatch) selectGlobalColor(swatch.dataset.colorValue);
  });
  const colorTabs=picker?.querySelector('.global-color-tabs');
  initializeTabNavigation({
    tabList:colorTabs,
    tabSelector:'[data-color-view-tab]',
    getViewName:tab=>tab.dataset.colorViewTab,
    onSelect:viewName=>setGlobalColorPickerView(viewName),
    updateIndicator:updateColorTabIndicator
  });
  const field=document.getElementById('global-color-field');
  if(field){
    field.addEventListener('pointerdown',event=>{
      if(event.button!==0||event.isPrimary===false) return;
      const rect=field.getBoundingClientRect();
      if(!rect.width||!rect.height) return;
      const x=(event.clientX-rect.left)/rect.width-0.5;
      const y=(event.clientY-rect.top)/rect.height-0.5;
      if(Math.hypot(x,y)>getColorFieldMaxRadius()) return;
      field.setPointerCapture(event.pointerId);
      updateColorFromField(event);
    });
    field.addEventListener('pointermove',event=>{
      if(field.hasPointerCapture(event.pointerId)) updateColorFromField(event);
    });
    field.addEventListener('keydown',event=>{
      const step=event.shiftKey?0.05:0.01;
      const position=_colorFieldPosition||findColorFieldPosition(hsvToHex(_colorHue,_colorSaturation,_colorBrightness));
      let x=position.x,y=position.y;
      if(event.key==='ArrowRight') x+=step;
      else if(event.key==='ArrowLeft') x-=step;
      else if(event.key==='ArrowDown') y+=step;
      else if(event.key==='ArrowUp') y-=step;
      else if(event.key==='Home'||event.key==='PageUp') {
        ({x,y}=squareToColorFieldPosition(0,0));
      }else if(event.key==='End') {
        ({x,y}=squareToColorFieldPosition(1,0));
      }else if(event.key==='PageDown') {
        ({x,y}=squareToColorFieldPosition(1,1));
      }
      else return;
      event.preventDefault();
      setColorFieldPosition(x,y);
    });
  }
  const hueRing=document.getElementById('global-color-hue-ring');
  if(hueRing){
    hueRing.addEventListener('pointerdown',event=>{
      if(event.target!==hueRing||event.button!==0||event.isPrimary===false) return;
      const geometry={
        rect:hueRing.getBoundingClientRect(),
        ringWidth:parseFloat(getComputedStyle(hueRing).getPropertyValue('--color-hue-ring-width'))||15
      };
      if(!updateHueFromRing(event,geometry)) return;
      hueRingDrag={pointerId:event.pointerId,...geometry};
      hueRing.setPointerCapture(event.pointerId);
    });
    hueRing.addEventListener('pointermove',event=>{
      if(hueRingDrag?.pointerId===event.pointerId) updateHueFromRing(event,hueRingDrag,true);
    });
    for(const name of ['pointerup','pointercancel','lostpointercapture']){
      hueRing.addEventListener(name,event=>{
        if(hueRingDrag?.pointerId!==event.pointerId)return;
        if(name==='pointerup')updateHueFromRing(event,hueRingDrag,true);
        hueRingDrag=null;
        flushHuePickerFrame();
      });
    }
    hueRing.addEventListener('keydown',event=>{
      if(event.target!==hueRing) return;
      const step=event.shiftKey?10:1;
      if(event.key==='ArrowDown') _colorHue=(_colorHue+step)%360;
      else if(event.key==='ArrowUp') _colorHue=(_colorHue-step+360)%360;
      else if(event.key==='Home') _colorHue=0;
      else if(event.key==='End') _colorHue=359;
      else return;
      event.preventDefault();
      updateGlobalColorPicker();
    });
  }
  document.addEventListener('pointerdown',event=>{
    const picker=document.getElementById('global-color-picker');
    if(!picker||picker.hidden||picker.contains(event.target)) return;
    if(event.target instanceof Element&&event.target.closest('[data-color-picker-trigger]')) return;
    closeGlobalColorPicker();
  });
  window.addEventListener('resize',()=>{
    if(picker&&!picker.hidden) updateGlobalColorPicker(false);
    positionGlobalColorPicker();
  });
  window.addEventListener('scroll',positionGlobalColorPicker,true);
}

function positionToolbarPopover(){
  const panel=document.getElementById('toolbar-adjust-panel');
  const trigger=_activeToolbarTrigger;
  if(!panel||!trigger||panel.hidden) return;
  const anchor=trigger.getBoundingClientRect();
  const popup={width:panel.offsetWidth,height:panel.offsetHeight};
  const margin=10;
  const gap=8;
  const below=anchor.bottom+gap;
  const top=below+popup.height<=window.innerHeight-margin?below:anchor.top-popup.height-gap;
  const left=anchor.left+(anchor.width-popup.width)/2;
  panel.style.top=Math.max(margin,Math.min(top,window.innerHeight-popup.height-margin))+'px';
  panel.style.left=Math.max(margin,Math.min(left,window.innerWidth-popup.width-margin))+'px';
}

function positionDocumentSettings(){
  const panel=document.getElementById('toolbar-document-panel');
  const trigger=document.querySelector('.toolbar-document-trigger');
  if(!panel||!trigger||panel.hidden) return;
  positionAnchoredToolbarPanel(panel,trigger,0.7,620);
}

function closeDocumentSettings(returnFocus=false){
  const panel=document.getElementById('toolbar-document-panel');
  const trigger=document.querySelector('.toolbar-document-trigger');
  if(!panel||panel.hidden) return;
  panel.hidden=true;
  trigger?.setAttribute('aria-expanded','false');
  if(returnFocus) trigger?.focus();
}

function toggleDocumentSettings(){
  const panel=document.getElementById('toolbar-document-panel');
  const trigger=document.querySelector('.toolbar-document-trigger');
  if(!panel||!trigger) return;
  if(!panel.hidden){
    closeDocumentSettings();
    return;
  }
  closePaperPicker();
  closeFormatPicker();
  closeToolbarPopover();
  closeGlobalColorPicker();
  panel.hidden=false;
  trigger.setAttribute('aria-expanded','true');
  positionDocumentSettings();
  requestAnimationFrame(()=>{
    updateDocumentTabIndicator(null,false);
  });
}

function closeToolbarPopover(returnFocus=false){
  const panel=document.getElementById('toolbar-adjust-panel');
  if(!panel||panel.hidden) return;
  panel.hidden=true;
  document.querySelectorAll('[data-toolbar-trigger]').forEach(trigger=>{
    trigger.setAttribute('aria-expanded','false');
  });
  if(returnFocus) _activeToolbarTrigger?.focus();
  _activeToolbarSetting=null;
  _activeToolbarTrigger=null;
}

function toggleToolbarPopover(settingId,anchor){
  const panel=document.getElementById('toolbar-adjust-panel');
  const trigger=anchor||document.querySelector(`[data-toolbar-trigger="${settingId}"]:not([data-pen-button])`);
  if(!panel||!trigger) return;
  closeGlobalColorPicker();
  if(!panel.hidden&&_activeToolbarTrigger===trigger){
    closeToolbarPopover();
    return;
  }
  const settings={
    'pen':{title:'Stift',control:'toolbar-pen-control'},
    'sw-sl':{title:'Strichstärke',control:'toolbar-stroke-control'},
    'fs-sl':{title:'Schriftgröße',control:'toolbar-size-control'},
    'realistic-write':{title:'Realistic Write',control:'toolbar-realistic-write-control'},
  };
  const setting=settings[settingId];
  if(!setting) return;
  _activeToolbarSetting=settingId;
  _activeToolbarTrigger=trigger;
  const title=setting.title;
  document.getElementById('toolbar-adjust-title').textContent=title;
  const earlyAccessBadge=document.getElementById('toolbar-adjust-early-access');
  if(earlyAccessBadge)earlyAccessBadge.hidden=settingId!=='realistic-write';
  document.getElementById('toolbar-adjust-value').hidden=settingId==='pen'||settingId==='realistic-write';
  const resetButton=document.querySelector('#toolbar-adjust-panel .toolbar-adjust-reset');
  if(resetButton) resetButton.hidden=settingId==='realistic-write';
  panel.setAttribute('aria-label',title);
  document.querySelectorAll('.toolbar-adjust-range').forEach(control=>{
    control.hidden=control.id!==setting.control;
  });
  document.querySelectorAll('[data-toolbar-trigger]').forEach(button=>{
    button.setAttribute('aria-expanded',String(button===trigger));
  });
  panel.hidden=false;
  if(settingId==='pen'||settingId==='sw-sl') syncPenUI();
  if(settingId==='sw-sl'||settingId==='fs-sl') syncToolbarSetting(settingId);
  positionToolbarPopover();
}

function resetToolbarSetting(){
  if(!_activeToolbarSetting) return;
  if(_activeToolbarSetting==='pen'){
    flushPreviewSettingsSave();
    const pen=getActivePen();
    const defaults=PEN_DEFAULTS[getPenState().type];
    for(const key of ['sharpness','pressure','stabilization']){
      if(key in pen)pen[key]=defaults[key];
    }
    savePenState();
    syncPenUI();
    saveSettings();
    schedRender();
    return;
  }
  resetSlider(_activeToolbarSetting);
}

document.addEventListener('input',event=>{
  const row=event.target.closest?.('[data-pen-setting]');
  if(!row) return;
  getActivePen()[row.dataset.penSetting]=Number(event.target.value)/100;
  row.querySelector('output').textContent=event.target.value+' %';
  savePenState();
  schedulePreviewSettingsSave();
  schedRender();
});

document.getElementById('toolbar-pen-tabs')?.addEventListener('keydown',event=>{
  const tab=event.target.closest('[data-pen-button]');
  if(!tab)return;
  const tabs=Array.from(document.querySelectorAll('#toolbar-pen-tabs [data-pen-button]'));
  const index=tabs.indexOf(tab);
  let next;
  if(event.key==='ArrowRight')next=(index+1)%tabs.length;
  else if(event.key==='ArrowLeft')next=(index-1+tabs.length)%tabs.length;
  else if(event.key==='Home')next=0;
  else if(event.key==='End')next=tabs.length-1;
  else return;
  event.preventDefault();
  selectPen(tabs[next].dataset.penButton);
  tabs[next].focus();
});

document.addEventListener('pointerdown',event=>{
  const popup=document.getElementById('custom-col-popup');
  if(!popup||popup.hidden||popup.contains(event.target)) return;
  if(event.target instanceof Element&&event.target.closest('.custom-col-add')) return;
  if(document.getElementById('global-color-picker')?.contains(event.target)) return;
  toggleCustomColPopup(false);
});
document.addEventListener('pointerdown',event=>{
  const panel=document.getElementById('toolbar-paper-panel');
  if(!panel||panel.hidden||panel.contains(event.target)) return;
  if(document.getElementById('custom-col-popup')?.contains(event.target)
    ||document.getElementById('global-color-picker')?.contains(event.target)) return;
  if(event.target instanceof Element&&event.target.closest('.toolbar-paper-trigger')) return;
  closePaperPicker();
});
document.addEventListener('pointerdown',event=>{
  const panel=document.getElementById('toolbar-format-panel');
  if(!panel||panel.hidden||panel.contains(event.target)) return;
  if(event.target instanceof Element&&event.target.closest('.toolbar-format-trigger')) return;
  closeFormatPicker();
});
document.addEventListener('pointerdown',event=>{
  const panel=document.getElementById('toolbar-adjust-panel');
  if(!panel||panel.hidden||panel.contains(event.target)) return;
  if(event.target instanceof Element&&event.target.closest('[data-toolbar-trigger]')) return;
  closeToolbarPopover();
});
document.addEventListener('pointerdown',event=>{
  const panel=document.getElementById('toolbar-document-panel');
  if(!panel||panel.hidden||panel.contains(event.target)) return;
  if(event.target instanceof Element&&event.target.closest('.toolbar-document-trigger')) return;
  closeDocumentSettings();
});
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'){
    closePaperPicker(true);
    closeFormatPicker(true);
    closeToolbarPopover(true);
    closeDocumentSettings(true);
    closeGlobalColorPicker(true);
  }
});
function repositionOpenToolbarPanels(){
  const paperPanel=document.getElementById('toolbar-paper-panel');
  const paperTrigger=document.querySelector('.toolbar-paper-trigger');
  if(paperPanel&&!paperPanel.hidden&&paperTrigger) positionToolbarPanel(paperPanel,paperTrigger);
  positionCustomColPopup();
  const formatPanel=document.getElementById('toolbar-format-panel');
  const formatTrigger=document.querySelector('.toolbar-format-trigger');
  if(formatPanel&&!formatPanel.hidden&&formatTrigger) positionToolbarPanel(formatPanel,formatTrigger);
  positionToolbarPopover();
  positionDocumentSettings();
}
window.addEventListener('resize',repositionOpenToolbarPanels);
window.visualViewport?.addEventListener('resize',repositionOpenToolbarPanels);
window.visualViewport?.addEventListener('scroll',repositionOpenToolbarPanels);
window.addEventListener('scroll',positionCustomColPopup,true);

document.addEventListener('input',e=>{
  const target=e.target;
  if(target instanceof HTMLInputElement&&target.dataset.toolbarSetting){
    const source=document.getElementById(target.dataset.toolbarSetting);
    if(source){
      source.value=target.value;
      source.dispatchEvent(new Event('input',{bubbles:true}));
    }
  }
  if(target instanceof HTMLInputElement&&target.type==='range') syncPct(target);
  const id=target.id;
  if(['ls-sl','ws-sl','lh-sl','sw-sl','fs-sl','jit-sl','ps'].includes(id)){
    schedulePreviewSettingsSave(id==='sw-sl');
  }
  if(target instanceof HTMLInputElement&&(target.type==='range'||id==='ink-col')) syncToolbarSetting(id);
});
document.addEventListener('change',e=>{
  if(e.target instanceof HTMLInputElement&&e.target.type==='range')flushPreviewSettingsSave();
});
initializeDocumentToolbarSettings();
syncAllToolbarSettings();
initializeSwitches();
renderCustomColors();
initGlobalColorPicker();
initCustomColorFields();

// ═══════════════════════════════════════════════════════════
// ███████████████████████████████████████████████████████████
// FIREBASE MODULE
// ███████████████████████████████████████████████████████████
function syncRightPanelState(collapsed){
  const p=document.getElementById('panel-right');
  const btn=document.getElementById('right-toggle');
  if(!p||!btn) return;
  if(document.getElementById('shell')?.classList.contains('setup-mode')) collapsed=false;
  p.classList.toggle('collapsed',collapsed);
  document.getElementById('shell-body')?.classList.toggle('right-panel-collapsed',collapsed);
  btn.innerHTML=collapsed
    ? '<i data-lucide="panel-right-open" aria-hidden="true"></i>'
    : '<i data-lucide="panel-right-close" aria-hidden="true"></i>';
  btn.setAttribute('aria-expanded',collapsed?'false':'true');
  btn.setAttribute('aria-label',collapsed?'Seitenleiste einblenden':'Seitenleiste ausblenden');
  btn.title=collapsed?'Seitenleiste einblenden':'Seitenleiste ausblenden';
  if(window.lucide) lucide.createIcons();
}

function toggleRightPanel(){
  const p=document.getElementById('panel-right');
  if(!p||document.getElementById('shell')?.classList.contains('setup-mode')) return;
  const collapsed=!p.classList.contains('collapsed');
  syncRightPanelState(collapsed);
  const preferenceKey=window.matchMedia('(max-width:760px)').matches?'mw-sidebar-collapsed-mobile':'mw-sidebar-collapsed';
  localStorage.setItem(preferenceKey,collapsed?'1':'0');
  const shell=document.getElementById('shell');
  const context=shell?.classList.contains('compose-mode')?'doc':(shell?.classList.contains('setup-mode')?'rec':null);
  if(context) localStorage.setItem('mw-sidebar-collapsed-'+context,collapsed?'1':'0');
}

function resetMarginToFormatDefault(axis){
  const values={T:66,B:60,L:72,R:32};
  const v=_formatMarginDefaults[axis]??values[axis];
  const sl=document.getElementById('margin'+axis+'-sl');
  const lab=document.getElementById('margin'+axis+'-val');
  if(!sl) return;
  sl.value=v; syncPct(sl);
  if(lab) lab.textContent=sl.value;
  _marginOverride=false;
  schedRender();
}

function toggleLayoutExpander(){
  const extra=document.getElementById('layout-extra');
  const icon=document.getElementById('layout-expander-icon');
  if(!extra) return;
  const isOpen=extra.style.display!=='none';
  extra.style.display=isOpen?'none':'flex';
  if(icon) icon.style.transform=isOpen?'':'rotate(180deg)';
  if(!isOpen&&window.lucide) lucide.createIcons();
}


export const publicApi = {
  _applyPageDimensions,
  _applyZoom,
  _checkMigration,
  _snapTextToFormatGrid,
  buildFmtGrid,
  closeExportMenu,
  closeFormatPicker,
  closeSettings,
  copySupportEmail,
  adjustRangeSlider,
  setSwitch,
  confirmCustomColor,
  confirmPageFormat,
  fitPageToView,
  getStripeColor,
  initTheme,
  loadProfile,
  loadSettings,
  loadStrokePresets,
  onLineHeightChange,
  openDB,
  openColorPicker,
  openFormatPicker,
  openSettings,
  persistProfile,
  removeCustomColor,
  renderCustomColors,
  resetAllLayout,
  resetMarginToFormatDefault,
  resetSlider,
  saveProfile,
  saveSettings,
  schedulePreviewSettingsSave,
  flushPreviewSettingsSave,
  saveSettingsLocal,
  selectFmtKey,
  selectPen,
  setFmtOri,
  setPageColor,
  setPaperStyleOverride,
  setTheme,
  setThemeQuiet,
  showToast,
  showSettingsPage,
  syncPct,
  syncRightPanelState,
  syncToolbarSetting,
  toggleToolbarPopover,
  togglePaperPicker,
  toggleDocumentSettings,
  resetToolbarSetting,
  toggleCustomColPopup,
  toggleExportMenu,
  toggleLayoutExpander,
  toggleRightPanel,
  updateFmtOriButtons,
  updateFmtToolbarLabel,
  zoomFit,
  zoomIn,
  zoomOut,
};
Object.defineProperty(window, '_defaultFormatSaved', { configurable: true, get: () => _defaultFormatSaved, set: value => { _defaultFormatSaved = value; } });
Object.defineProperty(window, '_defaultPageFormat', { configurable: true, get: () => _defaultPageFormat, set: value => { _defaultPageFormat = value; } });
Object.defineProperty(window, '_fmtPendingKey', { configurable: true, get: () => _fmtPendingKey, set: value => { _fmtPendingKey = value; } });
Object.defineProperty(window, '_fmtPendingOri', { configurable: true, get: () => _fmtPendingOri, set: value => { _fmtPendingOri = value; } });
Object.defineProperty(window, '_formatMarginDefaults', { configurable: true, get: () => _formatMarginDefaults, set: value => { _formatMarginDefaults = value; } });
Object.defineProperty(window, '_linOverride', { configurable: true, get: () => _linOverride, set: value => { _linOverride = value; } });
Object.defineProperty(window, '_marginOverride', { configurable: true, get: () => _marginOverride, set: value => { _marginOverride = value; } });
Object.defineProperty(window, '_migrationToastShown', { configurable: true, get: () => _migrationToastShown, set: value => { _migrationToastShown = value; } });
Object.defineProperty(window, '_snapLineHpx', { configurable: true, get: () => _snapLineHpx, set: value => { _snapLineHpx = value; } });
Object.defineProperty(window, '_lineHeightManual', { configurable: true, get: () => _lineHeightManual, set: value => { _lineHeightManual = value === true; } });
Object.defineProperty(window, 'currentOrientation', { configurable: true, get: () => currentOrientation, set: value => { currentOrientation = value; } });
Object.defineProperty(window, 'currentPageFormat', { configurable: true, get: () => currentPageFormat, set: value => { currentPageFormat = value; } });
Object.defineProperty(window, 'currentPageStripe', { configurable: true, get: () => currentPageStripe, set: value => { currentPageStripe = value; } });
Object.defineProperty(window, 'currentZoom', { configurable: true, get: () => currentZoom, set: value => { currentZoom = value; } });
Object.defineProperty(window, 'customPageColors', { configurable: true, get: () => customPageColors, set: value => { customPageColors = value; } });
Object.defineProperty(window, 'db', { configurable: true, get: () => db, set: value => { db = value; } });
Object.defineProperty(window, 'LAYOUT_DEFAULTS', { configurable: true, get: () => LAYOUT_DEFAULTS });
Object.defineProperty(window, 'PAGE_FORMATS', { configurable: true, get: () => PAGE_FORMATS });
Object.defineProperty(window, 'toastT', { configurable: true, get: () => toastT, set: value => { toastT = value; } });
