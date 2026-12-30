// Page canvas management, rendering loop, navigation, and document exports.
import {createExportFilename,isMobileFileShareAvailable,loadScriptOnce,tryShareBlob,tryShareFiles} from './export-share.js';
import {exportGoodNotesInk as exportNativeGoodNotes} from './goodnotes-export.js';
import {inkToPdfContent,transformInkStroke} from './ink.js';
import {createPageDefinition,drawPaperBackground,getPaperGeometry,getTextStartPositionPx,getWritingGrid,PAPER_MARGIN_STRIPE,snapBaselineToWritingGrid} from './page-model.js';
import {recommendPaperTemplate} from './paper-template.js';
import {getPenRenderConfig,mmToStrokeFactor} from './pens.js';
import {animateWorkspaceTabIndicator,getWorkspaceTabIndicatorGeometry,initializeLiquidTabBar} from './tab-transitions.js';

const PDFLIB_URL='https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js';

// ═══════════════════════════════════════════════════════════
// PAGES / DOCUMENT CANVAS
// ═══════════════════════════════════════════════════════════
let PAGE_W=607, PAGE_H=784; // GoodNotes Standard portrait default (455×588pt @ 96dpi)
let pagesData=[], curPageIdx=0, currentLin='gn-lined';
let showRedMargin=true;
let realisticHandwriting=false;
const PAPER_TEMPLATE_MODE_KEY='mw-paper-template-mode';

function getPaperTemplateMode(){
  try{
    const saved=localStorage.getItem(PAPER_TEMPLATE_MODE_KEY);
    if(saved==='auto'||saved==='manual')return saved;
  }catch(error){
    console.error('uWrite: Paper-Vorlagenmodus konnte nicht gelesen werden.',error);
  }
  const savedSettings=document.cookie.split(';').map(cookie=>cookie.trim())
    .find(cookie=>cookie.startsWith('mw-settings='));
  if(!savedSettings)return 'auto';
  try{
    const settings=JSON.parse(decodeURIComponent(savedSettings.slice('mw-settings='.length)));
    if(typeof settings.paperTemplateAuto==='boolean')return settings.paperTemplateAuto?'auto':'manual';
  }catch(error){
    console.error('uWrite: Paper-Vorlagenmodus konnte nicht aus den Einstellungen gelesen werden.',error);
  }
  return 'manual';
}

let paperTemplateMode=getPaperTemplateMode();
persistPaperTemplateMode();

function getDocumentPageDefinition(canvasWidth=PAGE_W,canvasHeight=PAGE_H,paperStyle=currentLin){
  const format=window.currentPageFormat||'gn-std';
  const orientation=window.currentOrientation||'portrait';
  const formatInfo=(window.PAGE_FORMATS||[]).find(item=>item.key===format);
  let size;
  if(format==='custom'){
    size={width:pxToPt(canvasWidth),height:pxToPt(canvasHeight)};
  }else if(formatInfo){
    size=getFmtPt(formatInfo,orientation);
  }else{
    size={width:canvasWidth*72/96,height:canvasHeight*72/96};
  }
  const backgroundColor=getComputedStyle(document.documentElement).getPropertyValue('--page-bg').trim()||'#FFFFFF';
  const lineColor=getComputedStyle(document.documentElement).getPropertyValue('--page-fg').trim()||'#D0D2D3';
  const stripeColor=window.currentPageStripe||PAPER_MARGIN_STRIPE.color;
  return createPageDefinition({
    format,
    orientation,
    widthPt:size.w||size.width,
    heightPt:size.h||size.height,
    canvasWidth,
    canvasHeight,
    paperStyle,
    backgroundColor,
    lineColor,
    stripeColor,
    showRedMargin
  });
}

function ensurePages(n){
  const scroll=document.getElementById('doc-inner');
  let addedPages=false;
  while(pagesData.length<n){
    addedPages=true;
    const pg=pagesData.length;
    const lbl=document.createElement('div');lbl.className='page-label';lbl.textContent='Seite '+(pg+1);
    scroll.appendChild(lbl);

    const wrap=document.createElement('div');wrap.className='doc-wrap';
    const bgCv=document.createElement('canvas');bgCv.width=PAGE_W;bgCv.height=PAGE_H;
    const inkCv=document.createElement('canvas');inkCv.width=PAGE_W;inkCv.height=PAGE_H;
    const uiCv=document.createElement('canvas');uiCv.width=PAGE_W;uiCv.height=PAGE_H;
    wrap.appendChild(bgCv);wrap.appendChild(inkCv);wrap.appendChild(uiCv);
    const ov=document.createElement('details');ov.className='page-export-overlay';
    ov.innerHTML='<summary class="page-export-trigger" aria-label="Seite exportieren" title="Seite exportieren"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V3m-4 4 4-4 4 4"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg></summary><div class="page-export-menu"><button type="button"><img class="goodnotes-export-icon" src="./icons/goodnotes-app-icon.jpg" width="20" height="20" alt=""><span>GoodNotes</span></button><button type="button"><i data-lucide="file-text" aria-hidden="true"></i><span>PDF</span></button><button type="button"><i data-lucide="image" aria-hidden="true"></i><span>Bild</span></button></div>';
    const [gnBtn,pdfBtn,pngBtn]=ov.querySelectorAll('button');
    gnBtn.onclick=()=>{ov.open=false;runPageExport(()=>exportNativeGoodNotes(pg));};
    pdfBtn.onclick=()=>{ov.open=false;runPageExport(()=>exportPDF(pg));};
    pngBtn.onclick=()=>{ov.open=false;runPageExport(()=>exportPNG(pg));};
    ov.addEventListener('toggle',()=>{
      if(ov.open) document.querySelectorAll('.page-export-overlay[open]').forEach(other=>{
        if(other!==ov) other.open=false;
      });
    });
    wrap.appendChild(ov);
    scroll.appendChild(wrap);

    const bgCtx=bgCv.getContext('2d');
    const inkCtx=inkCv.getContext('2d');
    drawLin(bgCtx,PAGE_W,PAGE_H,currentLin);

    pagesData.push({wrap,bgCv,inkCv,uiCv,bgCtx,inkCtx,lbl});
  }
  if(addedPages&&window.lucide) lucide.createIcons();
  while(pagesData.length>n){
    const p=pagesData.pop();
    p.wrap.remove(); p.lbl.remove();
  }
  updatePageNav();
}

async function runPageExport(exportPage){
  try{
    await exportPage();
  }catch(error){
    console.error('uWrite: Seitenexport fehlgeschlagen.',error);
    showToast('Seitenexport fehlgeschlagen.');
  }
}

document.addEventListener('click',event=>{
  document.querySelectorAll('.page-export-overlay[open]').forEach(menu=>{
    if(!menu.contains(event.target)) menu.open=false;
  });
});
document.addEventListener('keydown',event=>{
  if(event.key!=='Escape') return;
  const modal=document.getElementById('page-export-modal');
  if(modal.classList.contains('open')){closePageExportModal();return;}
  const menu=document.querySelector('.page-export-overlay[open]');
  if(menu){menu.open=false;menu.querySelector('summary').focus();}
});

let paperBackgroundCache=null;
function drawLin(ctx,w,h,type){
  const page=getDocumentPageDefinition(w,h,type);
  const key=JSON.stringify(page);
  if(!paperBackgroundCache||paperBackgroundCache.key!==key){
    const canvas=document.createElement('canvas');
    canvas.width=w;canvas.height=h;
    drawPaperBackground(canvas.getContext('2d'),page);
    paperBackgroundCache={key,canvas};
  }
  ctx.save();
  ctx.setTransform(1,0,0,1,0,0);
  ctx.globalAlpha=1;
  ctx.globalCompositeOperation='source-over';
  ctx.drawImage(paperBackgroundCache.canvas,0,0);
  ctx.restore();
}

function persistPaperTemplateMode(){
  try{
    localStorage.setItem(PAPER_TEMPLATE_MODE_KEY,paperTemplateMode);
  }catch(error){
    console.error('uWrite: Paper-Vorlagenmodus konnte nicht gespeichert werden.',error);
  }
}

function updatePaperTemplateControls(){
  const control=document.getElementById('auto-paper-template');
  if(control){
    const enabled=paperTemplateMode==='auto';
    control.setAttribute('aria-checked',String(enabled));
    control.classList.toggle('on',enabled);
  }
}

function applyPaperStyle(t,{manual=true,persist=true,render=true}={}){
  currentLin=t;
  if(manual){
    paperTemplateMode='manual';
    persistPaperTemplateMode();
  }
  window.setPaperStyleOverride?.(manual);
  updatePaperTemplateControls();
  const selectedStyle=['gn-lined','gn-notepad','ruled'].includes(t)?'gn-lined':t;
  document.querySelectorAll('.paper-choice').forEach(button=>{
    const selected=button.dataset.lin===selectedStyle;
    button.setAttribute('aria-pressed',selected?'true':'false');
  });
  pagesData.forEach(p=>drawLin(p.bgCtx,PAGE_W,PAGE_H,t));
  const redOption=document.getElementById('red-margin-option');
  if(redOption) redOption.style.display=['gn-lined','gn-notepad','ruled'].includes(t)?'flex':'none';
  if(t==='gn-lined'||t==='gn-notepad'||t==='ruled'||t==='grid'||t==='dot'){
    engine.cfg.marginT=66;
    _snapTextToFormatGrid();
  } else {
    if(_snapLineHpx>0){
      const fontSize=parseInt(document.getElementById('fs-sl')?.value)||52;
      const capH=(N.BL-N.CAP)/N.H*fontSize;
      const bakedLH=_snapLineHpx/capH;
      if(bakedLH>=1.0){
        const lhEl=document.getElementById('lh-sl');
        const lhVal=document.getElementById('lh-val');
        if(lhEl){lhEl.value=bakedLH;syncPct(lhEl);}
        if(lhVal) lhVal.textContent=bakedLH.toFixed(1);
        engine.cfg.lineHeight=bakedLH;
      }
      _snapLineHpx=0;
    }
    _snapTextToFormatGrid();
  }
  if(persist)saveSettingsLocal();
  if(render)schedRender();
}

function setLin(t,manual=true){
  const wasAuto=paperTemplateMode==='auto';
  applyPaperStyle(t,{manual});
  if(manual&&wasAuto)saveSettings();
}

function applyAutomaticPaperTemplate(text){
  if(paperTemplateMode!=='auto')return false;
  const recommended=recommendPaperTemplate(text);
  if(recommended===currentLin)return false;
  applyPaperStyle(recommended,{manual:false,persist:true,render:false});
  return true;
}

function setPaperTemplateAuto(enabled,{persist=true,apply=true}={}){
  paperTemplateMode=enabled?'auto':'manual';
  persistPaperTemplateMode();
  window.setPaperStyleOverride?.(!enabled);
  updatePaperTemplateControls();
  if(apply&&enabled&&applyAutomaticPaperTemplate(document.getElementById('txt')?.value||'')){
    schedRender();
  }
  if(persist)saveSettings();
}

function isPaperTemplateAuto(){
  return paperTemplateMode==='auto';
}

function refreshAutomaticPaperTemplate(){
  return applyAutomaticPaperTemplate(document.getElementById('txt')?.value||'');
}

updatePaperTemplateControls();

function setShowRedMargin(enabled){
  showRedMargin=!!enabled;
  const checkbox=document.getElementById('show-red-margin');
  if(checkbox){
    checkbox.checked=showRedMargin;
    checkbox.setAttribute('aria-checked',String(showRedMargin));
  }
  pagesData.forEach(p=>drawLin(p.bgCtx,PAGE_W,PAGE_H,currentLin));
  engine.cfg.marginT=66;
  _snapTextToFormatGrid();
  saveSettings();
  schedRender();
}

function updatePageNav(){
  const currentPage=curPageIdx+1;
  const pageCount=pagesData.length;
  const label=document.getElementById('page-lbl');
  label.textContent=currentPage+' / '+pageCount;
  label.setAttribute('aria-label','Seite '+currentPage+' von '+pageCount);
}

function goPage(delta){
  const n=pagesData.length;
  curPageIdx=Math.max(0,Math.min(n-1,curPageIdx+delta));
  const p=pagesData[curPageIdx];
  if(p) p.wrap.scrollIntoView({behavior:'smooth',block:'nearest'});
  updatePageNav();
  localStorage.setItem('mw-page',String(curPageIdx));
}
function jumpToPage(idx){
  const n=pagesData.length;
  curPageIdx=Math.max(0,Math.min(n-1,idx));
  const p=pagesData[curPageIdx];
  if(p) p.wrap.scrollIntoView({behavior:'instant',block:'nearest'});
  updatePageNav();
}

// ═══════════════════════════════════════════════════════════
function syncCfg(){
  const page=getDocumentPageDefinition();
  const fsEl=document.getElementById('fs-sl');
  const fsToolbar=document.getElementById('toolbar-fs-sl');
  const requested=Math.max(12,Math.min(32,parseInt(fsEl?.value)||32));
  if(fsEl) fsEl.max='32';
  if(fsToolbar) fsToolbar.max='32';
  syncPct(fsEl);
  syncPct(fsToolbar);
  const fsLabel=document.getElementById('fs-val');
  if(fsLabel) fsLabel.textContent=String(requested);
  engine.cfg.fontSize=requested;
  engine.cfg.sideMarginVariation=['squared','dotted','blank'].includes(page.templateKind)?0.65:0;
  const grid=getWritingGrid(page);
  if(_snapLineHpx>0){
    const capH=(N.BL-N.CAP)/N.H*engine.cfg.fontSize;
    if(grid){
      _snapLineHpx=grid.spacingPt*page.canvasHeight/page.heightPt;
      engine.cfg.lineHeight=_snapLineHpx/capH;
    } else {
      _snapLineHpx=0;
      engine.cfg.lineHeight=parseFloat(document.getElementById('lh-sl').value);
    }
  } else {
    engine.cfg.lineHeight=parseFloat(document.getElementById('lh-sl').value);
  }
  engine.cfg.letterSpacing=parseFloat(document.getElementById('ls-sl').value);
  engine.cfg.wordSpacing =parseFloat(document.getElementById('ws-sl').value);
  engine.cfg.jitter      =parseFloat(document.getElementById('jit-sl').value);
  engine.cfg.inkColor    =document.getElementById('ink-col').value;
  engine.cfg.conn        ='none';
  engine.cfg.strokeWidth =mmToStrokeFactor(parseFloat(document.getElementById('sw-sl').value));
  engine.cfg.pen         =getPenRenderConfig();
  engine.cfg.alignBaseline=!!grid;
  const _mT=document.getElementById('marginT-sl'); if(_mT) engine.cfg.marginT=parseInt(_mT.value);
  const _mB=document.getElementById('marginB-sl'); if(_mB) engine.cfg.marginB=parseInt(_mB.value);
  const _mL=document.getElementById('marginL-sl');
  if(_mL){
    _mL.max=Math.max(220,Math.ceil(page.canvasWidth*0.8));
    let marginL=parseInt(_mL.value);
    const minimum=getTextStartPositionPx(page);
    if(marginL<minimum){
      marginL=Math.ceil(minimum);
      _mL.value=marginL;
      const label=document.getElementById('marginL-val');
      if(label) label.textContent=marginL;
      syncPct(_mL);
    }
    engine.cfg.marginL=marginL;
  }
  const _mR=document.getElementById('marginR-sl'); if(_mR) engine.cfg.marginR=parseInt(_mR.value);
  if(_snapLineHpx>0){
    if(grid){
      const capH=(N.BL-N.CAP)/N.H*engine.cfg.fontSize;
      const desiredBaselinePt=(engine.cfg.marginT+capH)*page.heightPt/page.canvasHeight;
      const baselinePt=snapBaselineToWritingGrid(page,desiredBaselinePt);
      engine.cfg.marginT=baselinePt*page.canvasHeight/page.heightPt-capH;
    }
  }
}

let textRenderTimer=null;
let textRenderMaxTimer=null;
let textHistoryAvailability={undo:false,redo:false};
let previewSliderPointer=null;
let lastPreviewRenderAt=-Infinity;
let previewRenderJob=null;
let previewFinalPending=false;
let previewRenderConfig=null;
let previewVisiblePageReady=false;
let previewFocusPage=0;
let previewRenderEpoch=0;
let previewRenderWidth=0,previewRenderHeight=0;
let previewRenderPages=[];

document.addEventListener('pointerdown',event=>{
  const target=event.target;
  if(event.isPrimary!==false&&(
    (target instanceof HTMLInputElement&&target.type==='range')||
    (target instanceof Element&&target.closest('#global-color-field, #global-color-hue-ring'))
  )){
    previewSliderPointer=event.pointerId;
  }
},true);
for(const name of ['pointerup','pointercancel']){
  window.addEventListener(name,event=>{
    if(event.pointerId===previewSliderPointer)previewSliderPointer=null;
  },true);
}
window.addEventListener('blur',()=>{previewSliderPointer=null;});

function schedRender(){
  clearTimeout(textRenderTimer);
  clearTimeout(textRenderMaxTimer);
  textRenderTimer=null;
  textRenderMaxTimer=null;
  if(previewSliderPointer!==null)previewFinalPending=true;
  renderPending=true;
}

function schedTextRender(){
  const text=document.getElementById('txt')?.value||'';
  const input=document.getElementById('txt');
  if(input?.dataset.umatePaperTransfer==='true'){
    applyAutomaticPaperTemplate(text);
    delete input.dataset.umatePaperTransfer;
  }
  if(text.length<180){schedRender();return}

  clearTimeout(textRenderTimer);
  const delay=Math.min(1500,Math.round(180+(text.length-180)*0.72));
  textRenderTimer=setTimeout(()=>{
    textRenderTimer=null;
    clearTimeout(textRenderMaxTimer);
    textRenderMaxTimer=null;
    renderPending=true;
  },delay);

  if(!textRenderMaxTimer){
    textRenderMaxTimer=setTimeout(()=>{
      textRenderMaxTimer=null;
      clearTimeout(textRenderTimer);
      textRenderTimer=null;
      renderPending=true;
    },1600);
  }
}

function flushTextRender(){
  clearTimeout(textRenderTimer);
  clearTimeout(textRenderMaxTimer);
  textRenderTimer=null;
  textRenderMaxTimer=null;
  renderPending=true;
}

function undoText(){
  applyTextHistoryCommand('undo');
}

function redoText(){
  applyTextHistoryCommand('redo');
}

function initializeTextHistoryButtons(){
  const textarea=document.getElementById('txt');
  if(!textarea||textarea.dataset.historyButtonsBound)return;
  textarea.dataset.historyButtonsBound='true';
  textarea.addEventListener('focus',()=>{
    if(!textarea.dataset.historyCommandActive)syncTextHistoryButtons();
  });
  textarea.addEventListener('input',syncTextHistoryButtons);
  document.addEventListener('selectionchange',()=>{
    if(document.activeElement===textarea)syncTextHistoryButtons();
  });
  syncTextHistoryButtons();
}

function syncTextHistoryButtons(){
  const textarea=document.getElementById('txt');
  if(textarea&&document.activeElement===textarea){
    textHistoryAvailability={
      undo:document.queryCommandEnabled('undo'),
      redo:document.queryCommandEnabled('redo')
    };
  }
  const undoButton=document.getElementById('toolbar-text-undo');
  const redoButton=document.getElementById('toolbar-text-redo');
  if(undoButton)undoButton.disabled=!textHistoryAvailability.undo;
  if(redoButton)redoButton.disabled=!textHistoryAvailability.redo;
}

function replaceTextWithUndo(value,{preserveFocus=false}={}){
  const textarea=document.getElementById('txt');
  if(!textarea)return false;
  const previousFocus=document.activeElement;
  const temporaryFocus=preserveFocus&&previousFocus!==textarea;
  const inputMode=textarea.getAttribute('inputmode');
  if(temporaryFocus){
    textarea.dataset.historyCommandActive='true';
    textarea.setAttribute('inputmode','none');
    textarea.readOnly=true;
  }
  try{
    textarea.focus({preventScroll:true});
    if(temporaryFocus)textarea.readOnly=false;
    if(document.activeElement===textarea){
      const selected=document.execCommand('selectAll');
      if(selected&&document.execCommand('insertText',false,value))return true;
    }
    textarea.value=value;
    textarea.dispatchEvent(new Event('input',{bubbles:true}));
    return false;
  }finally{
    if(temporaryFocus){
      textarea.readOnly=false;
      const target=previousFocus instanceof HTMLElement&&!previousFocus.matches(':disabled')
        ?previousFocus
        :document.querySelector('.doc-toolbar');
      target?.focus({preventScroll:true});
      if(inputMode===null)textarea.removeAttribute('inputmode');
      else textarea.setAttribute('inputmode',inputMode);
      delete textarea.dataset.historyCommandActive;
    }
  }
}

function applyTextHistoryCommand(command){
  if(!textHistoryAvailability[command])return;
  const textarea=document.getElementById('txt');
  if(!textarea)return;
  if(textarea.readOnly){
    console.error('uWrite: Textänderungen sind im schreibgeschützten Editor nicht möglich.');
    showToast('Textänderung konnte nicht ausgeführt werden.');
    return;
  }
  const start=textarea.selectionStart;
  const end=textarea.selectionEnd;
  const direction=textarea.selectionDirection;
  const previousValue=textarea.value;
  const previousFocus=document.activeElement;
  const temporaryFocus=previousFocus!==textarea;
  const inputMode=textarea.getAttribute('inputmode');
  if(temporaryFocus){
    textarea.dataset.historyCommandActive='true';
    textarea.readOnly=true;
    textarea.setAttribute('inputmode','none');
  }
  try{
    textarea.focus({preventScroll:true});
    textarea.readOnly=false;
    if(document.activeElement!==textarea){
      console.error('uWrite: Der Editor konnte für den Textbefehl nicht fokussiert werden.');
      showToast('Textänderung konnte nicht ausgeführt werden.');
      return;
    }
    textarea.setSelectionRange(start,end,direction);
    if(!document.execCommand(command)){
      console.error(`uWrite: Textbefehl ${command} konnte nicht ausgeführt werden.`);
      showToast('Textänderung konnte nicht ausgeführt werden.');
    }
    if(textarea.value!==previousValue){
      schedTextRender();
      flushTextRender();
    }
    syncTextHistoryButtons();
  }finally{
    if(temporaryFocus){
      textarea.readOnly=false;
      const target=previousFocus instanceof HTMLElement&&!previousFocus.matches(':disabled')
        ?previousFocus
        :document.querySelector('.doc-toolbar');
      target?.focus({preventScroll:true});
      if(inputMode===null)textarea.removeAttribute('inputmode');
      else textarea.setAttribute('inputmode',inputMode);
      delete textarea.dataset.historyCommandActive;
    }
  }
}

function toggleTextFullscreen(force){
  const bar=document.getElementById('text-bar');
  const textarea=document.getElementById('txt');
  if(!bar||!textarea)return;
  const fullscreen=force===undefined?!bar.classList.contains('is-fullscreen'):force;
  if(fullscreen)window.closeUMateTextToolDialog?.();
  bar.classList.toggle('is-fullscreen',fullscreen);
  if(fullscreen){
    bar.classList.remove('is-minimized');
    bar.classList.add('is-expanded');
  }
  const expandButton=document.getElementById('text-editor-fullscreen');
  const closeButton=document.getElementById('text-editor-close');
  if(expandButton){
    expandButton.hidden=fullscreen;
    expandButton.setAttribute('aria-expanded',String(fullscreen));
  }
  if(closeButton)closeButton.hidden=!fullscreen;
  if(fullscreen){
    bar.setAttribute('role','dialog');
    bar.setAttribute('aria-modal','true');
    bar.setAttribute('aria-label',window.translateAppText?.('Vollbild-Texteingabe')||'Vollbild-Texteingabe');
  }else{
    bar.removeAttribute('role');
    bar.removeAttribute('aria-modal');
    bar.removeAttribute('aria-label');
  }
  if(!bar.dataset.fullscreenFocusBound){
    bar.dataset.fullscreenFocusBound='true';
    bar.querySelector('.text-editor-actions')?.addEventListener('pointerdown',event=>{
      if(event.isPrimary!==false&&event.button===0)event.preventDefault();
    });
    bar.addEventListener('keydown',event=>{
      if(!bar.classList.contains('is-fullscreen')||event.key!=='Tab')return;
      const currentCloseButton=document.getElementById('text-editor-close');
      if(event.shiftKey&&document.activeElement===textarea){
        event.preventDefault();
        currentCloseButton?.focus({preventScroll:true});
      }else if(!event.shiftKey&&document.activeElement===currentCloseButton){
        event.preventDefault();
        textarea.focus({preventScroll:true});
      }
    });
  }
  requestAnimationFrame(()=>textarea.focus({preventScroll:true}));
}

function getVisiblePreviewPage(){
  const viewport=document.getElementById('doc-scroll');
  if(!viewport)return curPageIdx;
  const bounds=viewport.getBoundingClientRect();
  let visiblePage=curPageIdx, largestOverlap=0;
  pagesData.forEach((page,index)=>{
    const rect=page.wrap.getBoundingClientRect();
    const overlap=Math.min(bounds.bottom,rect.bottom)-Math.max(bounds.top,rect.top);
    if(overlap>largestOverlap){
      largestOverlap=overlap;
      visiblePage=index;
    }
  });
  return visiblePage;
}

function cancelStalePreview(){
  if(!previewRenderJob)return;
  if(previewRenderEpoch===engine.renderEpoch&&previewRenderWidth===PAGE_W&&previewRenderHeight===PAGE_H&&
     previewRenderPages.length===pagesData.length&&
     previewRenderPages.every((page,index)=>page===pagesData[index]))return;
  previewRenderJob.return();
  previewRenderJob=null;
  previewFinalPending=false;
}

function startRenderLoop(){
  function loop(now){
    requestAnimationFrame(loop);
    cancelStalePreview();
    if(renderPending||previewRenderJob){
      if(renderPending&&previewRenderJob&&
         (previewSliderPointer===null||previewVisiblePageReady)){
        previewRenderJob.return();
        previewRenderJob=null;
      }
      if(renderPending&&!previewRenderJob){
        if(previewSliderPointer!==null&&now-lastPreviewRenderAt<80)return;
        renderPending=false;
        syncCfg();
        previewFinalPending=true;
        previewRenderConfig={...engine.cfg};
        previewVisiblePageReady=false;
        previewFocusPage=getVisiblePreviewPage();
        previewRenderEpoch=engine.renderEpoch;
        previewRenderWidth=PAGE_W;
        previewRenderHeight=PAGE_H;
        previewRenderPages=pagesData.slice();
        previewRenderJob=engine.renderSteps(document.getElementById('txt').value,{preview:true});
        lastPreviewRenderAt=now;
      }
      if(previewRenderJob){
        const started=performance.now();
        let result;
        const currentConfig=engine.cfg;
        engine.cfg=previewRenderConfig;
        try{
          do{
            result=previewRenderJob.next();
            if(result.value&&Number.isInteger(result.value.page)&&
               result.value.page>=Math.min(previewFocusPage,pagesData.length-1)){
              previewVisiblePageReady=true;
            }
          }while(!result.done&&!(renderPending&&previewVisiblePageReady)&&performance.now()-started<6);
        }finally{
          engine.cfg=currentConfig;
          previewRenderPages=pagesData.slice();
        }
        if(result.done){
          previewRenderJob=null;
          if(!renderPending)previewFinalPending=false;
        }
      }
    }
  }
  requestAnimationFrame(loop);
}

function flushPendingPreviewNow(){
  cancelStalePreview();
  if(!previewRenderJob&&!previewFinalPending&&!renderPending&&!textRenderTimer&&!textRenderMaxTimer)return;
  if(previewRenderJob)previewRenderJob.return();
  previewRenderJob=null;
  previewFinalPending=false;
  renderPending=false;
  clearTimeout(textRenderTimer);
  clearTimeout(textRenderMaxTimer);
  textRenderTimer=null;
  textRenderMaxTimer=null;
  syncCfg();
  engine.render(document.getElementById('txt').value);
}

function onFsChange(v){
  const el=document.getElementById('fs-sl');
  const min=12,max=32;
  if(el){el.min=String(min);el.max=String(max);}
  const toolbar=document.getElementById('toolbar-fs-sl');
  if(toolbar){toolbar.min=String(min);toolbar.max=String(max);}
  const current=Math.max(12,Math.min(max,parseInt(v)||12));
  if(el) el.value=current;
  if(toolbar) toolbar.value=current;
  syncPct(el);syncPct(toolbar);
  document.getElementById('fs-val').textContent=current;
  if(_snapLineHpx>0) _snapTextToFormatGrid({updateMargins:false});
  schedRender();
}
function onJitChange(v){
  const enabled=parseFloat(v)>0;
  const slider=document.getElementById('jit-sl');
  if(slider)slider.value=enabled?'1':'0';
  const label=document.getElementById('jit-val');
  if(label)label.textContent=enabled?'1.0':'0.0';
  realisticHandwriting=enabled;
  document.getElementById('realwrite-toolbar-btn')?.classList.toggle('is-disabled',!enabled);
  const toggle=document.getElementById('realistic-write-toggle');
  if(toggle){
    toggle.checked=enabled;
    toggle.setAttribute('aria-checked',String(enabled));
  }
  schedRender();
}

function setRealisticHandwriting(enabled){
  realisticHandwriting=!!enabled;
  const slider=document.getElementById('jit-sl');
  const button=document.getElementById('realwrite-toolbar-btn');
  if(button){
    button.classList.toggle('is-disabled',!realisticHandwriting);
  }
  const switchEl=document.getElementById('realistic-write-toggle');
  if(switchEl){
    switchEl.checked=realisticHandwriting;
    switchEl.setAttribute('aria-checked',String(realisticHandwriting));
  }
  if(!slider)return;
  slider.value=realisticHandwriting?'1':'0';
  const label=document.getElementById('jit-val');
  if(label)label.textContent=realisticHandwriting?'1.0':'0.0';
  schedRender();
  saveSettings();
}

// ═══════════════════════════════════════════════════════════
// TABS
// ═══════════════════════════════════════════════════════════
const _docSidebarPreference=localStorage.getItem('mw-sidebar-collapsed-doc');
const _defaultSidebarPreference=localStorage.getItem(
  window.matchMedia('(max-width:760px)').matches?'mw-sidebar-collapsed-mobile':'mw-sidebar-collapsed'
);
let _rightPanelContextState={
  doc: (_docSidebarPreference===null?_defaultSidebarPreference:_docSidebarPreference)==='0',
  rec: localStorage.getItem('mw-sidebar-collapsed-rec')!=='1'
};
let _activeSidebarTab=null;
let _adminReturnTab=null;

function updateWorkspaceTabIndicator(animate=true){
  const tabs=document.querySelector('.htabs');
  const active=tabs?.querySelector('.htab.on');
  const indicator=tabs?.querySelector('.htab-indicator');
  if(!tabs||!active||!indicator) return;
  if(!animate&&indicator.__uwriteIndicatorFrame)return;
  animateWorkspaceTabIndicator(tabs,active,animate);
}

window.addEventListener('resize',()=>{
  updateWorkspaceTabIndicator(false);
  window.setTimeout(()=>updateWorkspaceTabIndicator(false),50);
  window.setTimeout(()=>updateWorkspaceTabIndicator(false),200);
});
window.addEventListener('uwrite-language-change',()=>{
  requestAnimationFrame(()=>{
    requestAnimationFrame(()=>updateWorkspaceTabIndicator(false));
  });
  window.setTimeout(()=>updateWorkspaceTabIndicator(false),50);
  window.setTimeout(()=>updateWorkspaceTabIndicator(false),200);
});
document.fonts?.ready.then(()=>updateWorkspaceTabIndicator(false));

function activateWorkspaceTab(tab){
  if(tab.id==='acct-admin-launcher'){
    if(document.getElementById('acct-admin-dashboard')?.hidden) window.toggleAdminDashboard?.();
    return;
  }
  window.switchTab?.(tab.id==='tab-doc'?'doc':'rec');
}

const workspaceTabs=document.querySelector('.htabs');
if(workspaceTabs){
  initializeLiquidTabBar(workspaceTabs,{
    tabSelector:'.htab',
    onSelect:activateWorkspaceTab
  });
  requestAnimationFrame(()=>updateWorkspaceTabIndicator(false));
  new ResizeObserver(()=>{
    updateWorkspaceTabIndicator(false);
  }).observe(workspaceTabs);
  const tabLabelObserver=new MutationObserver(()=>{
    requestAnimationFrame(()=>{
      updateWorkspaceTabIndicator(false);
    });
  });
  workspaceTabs.querySelectorAll('.htab-label').forEach(label=>{
    tabLabelObserver.observe(label,{childList:true,subtree:true,characterData:true});
  });
  workspaceTabs.querySelectorAll('.htab').forEach(tab=>{
    tabLabelObserver.observe(tab,{attributes:true,attributeFilter:['hidden','class','aria-selected']});
  });
  workspaceTabs.addEventListener('keydown',event=>{
    if(!(event.target instanceof HTMLButtonElement)||!event.target.matches('.htab'))return;
    const tabs=Array.from(workspaceTabs.querySelectorAll('.htab')).filter(tab=>!tab.hidden);
    const current=tabs.indexOf(event.target);
    let next=current;
    if(event.key==='ArrowRight')next=(current+1)%tabs.length;
    else if(event.key==='ArrowLeft')next=(current-1+tabs.length)%tabs.length;
    else if(event.key==='Home')next=0;
    else if(event.key==='End')next=tabs.length-1;
    else return;
    event.preventDefault();
    const tab=tabs[next];
    tab.focus();
    activateWorkspaceTab(tab);
  });
}

function setAdminWorkspaceActive(active,restoreWorkspace=true){
  const adminTab=document.getElementById('acct-admin-launcher');
  const shell=document.getElementById('shell');
  if(!adminTab||!shell)return;
  if(active){
    if(adminTab.classList.contains('on')){
      return;
    }
    _adminReturnTab=shell.classList.contains('setup-mode')?'rec':'doc';
    adminTab.classList.add('on');
    adminTab.setAttribute('aria-selected','true');
    adminTab.tabIndex=0;
    for(const tab of [document.getElementById('tab-rec'),document.getElementById('tab-doc')]){
      tab?.classList.remove('on');
      tab?.setAttribute('aria-selected','false');
      if(tab)tab.tabIndex=-1;
    }
    updateWorkspaceTabIndicator(true);
    return;
  }
  if(!adminTab.classList.contains('on'))return;
  adminTab.classList.remove('on');
  adminTab.setAttribute('aria-selected','false');
  adminTab.tabIndex=-1;
  const nextTab=restoreWorkspace?_adminReturnTab:null;
  _adminReturnTab=null;
  if(nextTab)switchTab(nextTab);
}

function switchTab(t){
  if(t==='admin'){
    if(document.getElementById('shell')?.classList.contains('umate-open')) window.closeUMate?.();
    const schnellscan=document.getElementById('schnellscan-btn');
    if(schnellscan) schnellscan.style.display='none';
    const mobileSchnellscan=document.getElementById('mobile-schnellscan-btn');
    if(mobileSchnellscan) mobileSchnellscan.style.display='none';
    setAdminWorkspaceActive(true);
    return;
  }
  if(t!=='doc'&&t!=='rec')return;
  const previousActiveTab=document.querySelector('.htabs .htab.on')?.id||null;
  if(document.getElementById('acct-admin-launcher')?.classList.contains('on')){
    window.closeAdminDashboard?.(false);
    setAdminWorkspaceActive(false,false);
  }
  const isDoc=t==='doc';
  const shell=document.getElementById('shell');
  if(!isDoc&&shell.classList.contains('umate-open')) window.closeUMate?.();
  const right=document.getElementById('panel-right');
  if(right&&_activeSidebarTab){
    _rightPanelContextState[_activeSidebarTab]=!right.classList.contains('collapsed');
  }

  shell.classList.toggle('compose-mode',isDoc);
  shell.classList.toggle('setup-mode',!isDoc);
  document.getElementById('tab-rec').classList.toggle('on',!isDoc);
  document.getElementById('tab-doc').classList.toggle('on',isDoc);
  document.getElementById('tab-rec').setAttribute('aria-selected',String(!isDoc));
  document.getElementById('tab-doc').setAttribute('aria-selected',String(isDoc));
  document.getElementById('tab-rec').tabIndex=isDoc?-1:0;
  document.getElementById('tab-doc').tabIndex=isDoc?0:-1;
  const recTab=document.getElementById('tab-rec');
  const docTab=document.getElementById('tab-doc');
  const targetTabId=t==='doc'?'tab-doc':'tab-rec';
  updateWorkspaceTabIndicator(previousActiveTab!==targetTabId);
  const ss=document.getElementById('schnellscan-btn');
  if(ss) ss.style.display=isDoc?'none':'';
  const mobileSs=document.getElementById('mobile-schnellscan-btn');
  if(mobileSs) mobileSs.style.display=isDoc?'none':'flex';

  _activeSidebarTab=t;
  if(right&&typeof syncRightPanelState==='function'){
    syncRightPanelState(isDoc?!_rightPanelContextState.doc:false);
  }
  localStorage.setItem('mw-tab',t);
}
window.setAdminWorkspaceActive=setAdminWorkspaceActive;

// ═══════════════════════════════════════════════════════════
async function exportPNG(pageIndex=null){
  flushPendingPreviewNow();
  if(pageIndex!==null&&!pagesData[pageIndex]){
    console.error('uWrite: Seite für Bild-Export nicht gefunden.',pageIndex);
    showToast('Seite für Bild-Export nicht gefunden.');
    return;
  }
  const pageIndices=pageIndex===null?pagesData.map((_,i)=>i):[pageIndex];
  const filenames=pageIndices.map(i=>createExportFilename('bild-seite-'+String(i+1).padStart(2,'0'),'png'));
  if(isMobileFileShareAvailable()&&pageIndices.length){
    try{
      const files=[];
      for(let i=0;i<pageIndices.length;i++){
        const scale=3;
        const canvas=document.createElement('canvas');
        canvas.width=PAGE_W*scale;canvas.height=PAGE_H*scale;
        const ctx=canvas.getContext('2d');
        ctx.fillStyle=getComputedStyle(document.documentElement).getPropertyValue('--page-bg').trim()||'#FFFFFF';
        ctx.fillRect(0,0,canvas.width,canvas.height);
        ctx.drawImage(pagesData[pageIndices[i]].bgCv,0,0,canvas.width,canvas.height);
        ctx.drawImage(pagesData[pageIndices[i]].inkCv,0,0,canvas.width,canvas.height);
        const file=_dataURLtoFile(canvas.toDataURL('image/png'),filenames[i]);
        if(!file) break;
        files.push(file);
      }
      if(files.length===pageIndices.length){
        const result=await tryShareFiles(files);
        if(result==='shared'){
          showToast('PNG exportiert ✓ ('+pageIndices.length+' Seite'+(pageIndices.length>1?'n':'')+')');
          return;
        }
        if(result==='cancelled') return;
      }
    }catch(error){
      console.error('uWrite: PNG-Dateien konnten nicht zum Teilen vorbereitet werden.',error);
    }
  }
  for(let i=0;i<pageIndices.length;i++){
    const sc=3;
    const oc=new OffscreenCanvas(PAGE_W*sc,PAGE_H*sc);
    const ctx=oc.getContext('2d');
    ctx.fillStyle=getComputedStyle(document.documentElement).getPropertyValue('--page-bg').trim()||'#FFFFFF';ctx.fillRect(0,0,PAGE_W*sc,PAGE_H*sc);
    ctx.drawImage(pagesData[pageIndices[i]].bgCv,0,0,PAGE_W*sc,PAGE_H*sc);
    ctx.drawImage(pagesData[pageIndices[i]].inkCv,0,0,PAGE_W*sc,PAGE_H*sc);
    const blob=await oc.convertToBlob({type:'image/png',quality:1});
    const a=document.createElement('a');
    a.href=URL.createObjectURL(blob);
    a.download=filenames[i];
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),60000);
    if(i<pageIndices.length-1) await new Promise(r=>setTimeout(r,300));
  }
  showToast('PNG exportiert ✓ ('+pageIndices.length+' Seite'+(pageIndices.length>1?'n':'')+')');
}

// ═══════════════════════════════════════════════════════════
// ── PER-PAGE TRANSPARENT PNG EXPORT ──────────────────────
// Convert a canvas data-URL to a File object synchronously (works inside dragstart).
function _dataURLtoFile(dataurl, filename){
  try{
    const arr=dataurl.split(',');
    const mime=arr[0].match(/:(.*?);/)[1];
    const bstr=atob(arr[1]);
    const n=bstr.length;
    const u8=new Uint8Array(n);
    for(let i=0;i<n;i++) u8[i]=bstr.charCodeAt(i);
    return new File([u8],filename,{type:mime});
  }catch(e){return null;}
}

async function exportPagePNG(pgIdx){
  flushPendingPreviewNow();
  if(!pagesData[pgIdx]) return;
  const filename=createExportFilename('handschrift-seite-'+String(pgIdx+1).padStart(2,'0'),'png');
  if(isMobileFileShareAvailable()){
    try{
      const scale=2;
      const canvas=document.createElement('canvas');
      canvas.width=PAGE_W*scale;canvas.height=PAGE_H*scale;
      canvas.getContext('2d').drawImage(pagesData[pgIdx].inkCv,0,0,canvas.width,canvas.height);
      const file=_dataURLtoFile(canvas.toDataURL('image/png'),filename);
      if(file){
        const result=await tryShareFiles([file]);
        if(result==='shared'){
          showToast('Transparentes PNG exportiert ✓');
          return;
        }
        if(result==='cancelled') return;
      }
    }catch(error){
      console.error('uWrite: PNG-Datei konnte nicht zum Teilen vorbereitet werden.',error);
    }
  }
  const sc=2;
  const oc=new OffscreenCanvas(PAGE_W*sc,PAGE_H*sc);
  const ctx=oc.getContext('2d');
  ctx.drawImage(pagesData[pgIdx].inkCv,0,0,PAGE_W*sc,PAGE_H*sc);
  const blob=await oc.convertToBlob({type:'image/png',quality:1});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);
  a.download=filename;a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),60000);
  showToast('Transparentes PNG exportiert ✓');
}

// ── SEITEN-EXPORT MODAL ───────
function openPageExportModal(){
  flushPendingPreviewNow();
  closeExportMenu();
  const grid=document.getElementById('pexp-grid');
  if(!grid) return;
  grid.innerHTML='';
  const maxSide=150;
  const scale=maxSide/Math.max(PAGE_W,PAGE_H);
  const tw=Math.round(PAGE_W*scale);
  const th=Math.round(PAGE_H*scale);

  pagesData.forEach((p,pg)=>{
    const wrap=document.createElement('div');
    wrap.className='pexp-thumb';
    const fname=createExportFilename('bild-seite-'+String(pg+1).padStart(2,'0'),'png');
    const exp=document.createElement('canvas');
    exp.width=PAGE_W*2; exp.height=PAGE_H*2;
    exp.getContext('2d').drawImage(p.inkCv,0,0,PAGE_W*2,PAGE_H*2);

    const thumb=document.createElement('img');
    thumb.width=tw; thumb.height=th;
    thumb.className='pexp-image';
    thumb.draggable=true;
    thumb.title='Bild ziehen';
    thumb.alt=`Seite ${pg+1}`;
    // Keep the data URL on the image for native iPadOS cross-app dragging.
    thumb.src=exp.toDataURL('image/png');
    let dragUrl;
    thumb.addEventListener('dragstart',event=>{
      if(!event.dataTransfer||!window.matchMedia('(pointer: fine)').matches) return;
      const file=_dataURLtoFile(thumb.src,fname);
      if(!file){console.error('uWrite: Das Bild konnte nicht zum Ziehen vorbereitet werden.');return;}
      try{
        event.dataTransfer.items.add(file);
        dragUrl=URL.createObjectURL(file);
        event.dataTransfer.setData('DownloadURL',`image/png:${fname}:${dragUrl}`);
        event.dataTransfer.effectAllowed='copy';
      }catch(error){
        console.error('uWrite: Die Datei konnte dem Ziehvorgang nicht hinzugefügt werden.',error);
      }
    });
    thumb.addEventListener('dragend',()=>{
      if(dragUrl){const url=dragUrl;dragUrl=null;setTimeout(()=>URL.revokeObjectURL(url),60000);}
    });

    const lbl=document.createElement('div');
    lbl.className='pexp-lbl';
    const ptW=Math.round(PAGE_W/96*72);
    const ptH=Math.round(PAGE_H/96*72);
    lbl.textContent=`Seite ${pg+1} · ${ptW}×${ptH} pt`;

    const download=document.createElement('button');
    download.type='button';
    download.className='pexp-download';
    download.textContent='PNG herunterladen';
    download.addEventListener('click',()=>runPageExport(()=>exportPagePNG(pg)));
    wrap.appendChild(thumb);
    wrap.appendChild(lbl);
    wrap.appendChild(download);
    grid.appendChild(wrap);
  });

  document.getElementById('page-export-modal').classList.add('open');
  if(typeof lucide!=='undefined') lucide.createIcons();
}
function closePageExportModal(){
  document.getElementById('page-export-modal').classList.remove('open');
}
// Close page export modal on backdrop click
document.getElementById('page-export-modal').addEventListener('click',e=>{
  if(e.target===document.getElementById('page-export-modal')) closePageExportModal();
});

// Writes the ink as real vector paths into the page content, so every viewer shows
// the same smooth strokes (viewers re-draw ink annotations from their raw points).
function addInkToPdfPage(pdfDoc,page,strokes,{scaleX,scaleY,pageHeight,hexColor}){
  if(!strokes.length) return;
  const hex=hexColor.replace('#','');
  const color=[0,2,4].map(index=>parseInt(hex.slice(index,index+2),16)/255);
  const inks=strokes.map(stroke=>transformInkStroke(
    stroke.ink,(x,y)=>[x*scaleX,pageHeight-y*scaleY],Math.sqrt(scaleX*scaleY)));
  const content=pdfDoc.context.flateStream(inkToPdfContent(inks,color));
  page.node.addContentStream(pdfDoc.context.register(content));
}

// ── SHARED: build GoodNotes transparent PDF bytes for one page ──
async function _buildGNPdfBytesForPage(pgIdx){
  flushPendingPreviewNow();
  if(!window.PDFLib) await loadScript(PDFLIB_URL);
  syncCfg();
  const text=document.getElementById('txt').value;
  if(!text) return null;
  const plan=engine.computeStrokePlan(text).filter(s=>s.page===pgIdx);
  if(!plan.length) return null;
  const {PDFDocument}=window.PDFLib;
  const pdfDoc=await PDFDocument.create();
  const fmtObj=PAGE_FORMATS.find(f=>f.key===currentPageFormat)||PAGE_FORMATS[0];
  const fmtPt=getFmtPt(fmtObj,currentOrientation);
  const PT_W=fmtPt.w, PT_H=fmtPt.h;
  const page=pdfDoc.addPage([PT_W,PT_H]);
  pdfDoc.setTitle('uWrite - GoodNotes Seite '+(pgIdx+1));
  pdfDoc.setAuthor('uWrite');
  pdfDoc.setCreator('uWrite');
  addInkToPdfPage(pdfDoc,page,plan,{scaleX:PT_W/PAGE_W,scaleY:PT_H/PAGE_H,pageHeight:PT_H,hexColor:engine.cfg.inkColor});
  return await pdfDoc.save();
}

// ── PER-PAGE GOODNOTES PDF DOWNLOAD ──────────────────────────
async function exportPageGoodNotesPDF(pgIdx){
  showToast('Erstelle GN PDF für Seite '+(pgIdx+1)+'…');
  const pdfBytes = await _buildGNPdfBytesForPage(pgIdx);
  if(!pdfBytes){showToast('Keine Zeichen auf Seite '+(pgIdx+1)+'.');return;}
  const filename=createExportFilename('goodnotes-seite-'+String(pgIdx+1).padStart(2,'0'),'pdf');
  const blob=new Blob([pdfBytes],{type:'application/pdf'});
  const shareResult=await tryShareBlob(blob,filename,'application/pdf');
  if(shareResult==='shared'){
    showToast('✓ GN PDF Seite '+(pgIdx+1)+' exportiert – In GoodNotes: + → Importieren → Datei');
    return;
  }
  if(shareResult==='cancelled') return;
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);
  a.download=filename;a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),60000);
  showToast('✓ GN PDF Seite '+(pgIdx+1)+' exportiert – In GoodNotes: + → Importieren → Datei');
}

// EXPORT – PDF
// ═══════════════════════════════════════════════════════════
async function exportPDF(pageIndex=null){
  return exportVectorPDF({kind:'document',pageIndex});
}

// ═══════════════════════════════════════════════════════════
// EXPORT – GoodNotes Ink-PDF
// ═══════════════════════════════════════════════════════════
async function exportGoodNotesInk(){
  return exportVectorPDF({kind:'goodnotes'});
}

async function exportVectorPDF({kind,pageIndex=null}){
  const isDocument=kind==='document';
  flushPendingPreviewNow();
  if(pageIndex!==null&&!pagesData[pageIndex]) throw new Error('Seite für PDF-Export nicht gefunden.');
  showToast(isDocument?'Erstelle PDF…':'Erstelle Ink-PDF…');
  if(!window.PDFLib){
    await loadScript(PDFLIB_URL);
  }

  syncCfg();
  const text=document.getElementById('txt').value;
  if(!text&&!isDocument){showToast('Kein Text zum Exportieren.');return;}

  const plan=engine.computeStrokePlan(text);
  if(!plan.length&&!isDocument){showToast('Keine Glyphen – bitte zuerst Zeichen aufnehmen.');return;}

  const {PDFDocument,rgb}=window.PDFLib;
  const pdfDoc=await PDFDocument.create();
  pdfDoc.setTitle(isDocument?'uWrite - Dokument':'uWrite - Handschrift');
  pdfDoc.setAuthor('uWrite');
  pdfDoc.setCreator('uWrite');

  const paper=getDocumentPageDefinition(PAGE_W,PAGE_H,currentLin);
  const PT_W=paper.widthPt, PT_H=paper.heightPt;
  const SX=PT_W/PAGE_W, SY=PT_H/PAGE_H;

  const pageCount=pageIndex!==null?1:isDocument
    ? Math.max(1,pagesData.length)
    : (plan.length?Math.max(...plan.map(s=>s.page))+1:1);
  const pdfPages=[];
  const paperGeometry=getPaperGeometry(paper);
  const pdfColor=value=>{
    const color=String(value).replace('#','');
    return rgb(
      parseInt(color.slice(0,2),16)/255,
      parseInt(color.slice(2,4),16)/255,
      parseInt(color.slice(4,6),16)/255
    );
  };
  for(let i=0;i<pageCount;i++){
    const page=pdfDoc.addPage([PT_W,PT_H]);
    page.drawRectangle({x:0,y:0,width:PT_W,height:PT_H,color:pdfColor(paper.backgroundColor)});
    for(const line of paperGeometry.lines){
      page.drawLine({
        start:{x:line.x1,y:PT_H-line.y1},
        end:{x:line.x2,y:PT_H-line.y2},
        thickness:line.widthPt,
        color:pdfColor(line.color),
        opacity:line.opacity
      });
    }
    for(const dot of paperGeometry.dots){
      page.drawEllipse({
        x:dot.x,
        y:PT_H-dot.y,
        xScale:dot.radiusPt,
        yScale:dot.radiusPt,
        color:pdfColor(dot.color),
        opacity:dot.opacity
      });
    }
    pdfPages.push(page);
  }

  pdfPages.forEach((page,pgIdx)=>{
    addInkToPdfPage(pdfDoc,page,plan.filter(stroke=>stroke.page===(pageIndex===null?pgIdx:pageIndex)),
      {scaleX:SX,scaleY:SY,pageHeight:PT_H,hexColor:engine.cfg.inkColor});
  });

  const pdfBytes=await pdfDoc.save();
  const blob=new Blob([pdfBytes],{type:'application/pdf'});
  const filename=createExportFilename(pageIndex!==null?'dokument-seite-'+String(pageIndex+1).padStart(2,'0'):isDocument?'dokument':'handschrift','pdf');
  const shareResult=await tryShareBlob(blob,filename,'application/pdf');
  if(shareResult==='shared'){
    showToast(isDocument
      ? 'PDF exportiert ✓ ('+pageCount+' Seite'+(pageCount>1?'n':'')+')'
      : '✓ Fertig – In GoodNotes: + → Importieren → Datei → diese PDF wählen');
    return;
  }
  if(shareResult==='cancelled') return;
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download=filename;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),60000);
  showToast(isDocument
    ? 'PDF exportiert ✓ ('+pageCount+' Seite'+(pageCount>1?'n':'')+')'
    : '✓ Fertig – In GoodNotes: + → Importieren → Datei → diese PDF wählen');
}

// Helper: load external script
function loadScript(src){
  return loadScriptOnce(src);
}

async function preloadExportLibraries(){
  if(!window.PDFLib) await loadScript(PDFLIB_URL);
}

// ═══════════════════════════════════════════════════════════
// DEMO TEXTS
// ═══════════════════════════════════════════════════════════
function loadDemo(t){
  const d={
    alpha:'ABCDEFGHIJKLM\nNOPQRSTUVWXYZ\nabcdefghijklm\nnopqrstuvwxyz\n0123456789',
    poem:document.documentElement.lang==='en'
      ?'Time is a curious thing.\nWhen you let life pass,\nit seems to have nothing\nto do with you.'
      :'Die Zeit die ist\nein sonderbar Ding.\nWenn man so hinlebt\ngeht sie einem nichts an.',
    addr:'Max Mustermann\nMusterstrasse 12\n12345 Musterstadt'
  };
  document.getElementById('txt').value=d[t];
  switchTab('doc');schedTextRender();
}

function clearDocumentContents(){
  if(typeof window.cancelUnknownCheck==='function') window.cancelUnknownCheck();
  document.getElementById('txt').value='';
  window.clearUMateTextVersions?.();
  localStorage.removeItem('mw-txt');
  localStorage.removeItem('mw-page');
  curPageIdx=0;
  schedTextRender();
}

function showConfirmationDialog({title, description, confirmLabel, confirmIcon='trash-2'}){
  const closeDelay=window.matchMedia('(prefers-reduced-motion: reduce)').matches?1:340;
  const dialog=document.getElementById('clear-doc-dialog');
  const titleElement=document.getElementById('clear-doc-title');
  const descriptionElement=document.getElementById('clear-doc-description');
  const confirmButton=document.getElementById('clear-doc-confirm');
  const cancelButton=document.getElementById('clear-doc-cancel');
  const dialogIcon=dialog?.querySelector('.glass-dialog-icon i');
  if(!dialog||typeof dialog.showModal!=='function'||!titleElement||!descriptionElement||!confirmButton||!cancelButton){
    console.error('uWrite: Das Bestätigungsfenster ist nicht verfügbar.');
    showToast('Bestätigungsfenster konnte nicht geöffnet werden.');
    return Promise.resolve(false);
  }
  if(dialog.open){
    console.error('uWrite: Ein Bestätigungsfenster ist bereits geöffnet.');
    return Promise.resolve(false);
  }

  titleElement.textContent=title;
  descriptionElement.textContent=description;
  confirmButton.replaceChildren();
  const icon=document.createElement('i');
  icon.setAttribute('data-lucide',confirmIcon);
  confirmButton.append(icon,document.createTextNode(confirmLabel));
  if(dialogIcon){
    dialogIcon.setAttribute('data-lucide',confirmIcon);
  }
  if(window.lucide) lucide.createIcons();

  return new Promise(resolve=>{
    let settled=false;
    const finish=(confirmed,alreadyClosed=false)=>{
      if(settled) return;
      settled=true;
      confirmButton.removeEventListener('click',onConfirm);
      cancelButton.removeEventListener('click',onCancel);
      dialog.removeEventListener('cancel',onEscape);
      dialog.removeEventListener('close',onClose);
      dialog.classList.remove('modal-opening');
      dialog.classList.add('modal-closing');
      window.setTimeout(()=>{
        if(!alreadyClosed&&dialog.open) dialog.close();
        dialog.classList.remove('modal-closing');
        resolve(confirmed);
      },closeDelay);
    };
    const onConfirm=()=>finish(true);
    const onCancel=()=>finish(false);
    const onEscape=event=>{event.preventDefault();finish(false);};
    const onClose=()=>finish(false,true);
    confirmButton.addEventListener('click',onConfirm);
    cancelButton.addEventListener('click',onCancel);
    dialog.addEventListener('cancel',onEscape);
    dialog.addEventListener('close',onClose);
    try{
      dialog.showModal();
      dialog.classList.add('modal-opening');
      requestAnimationFrame(()=>requestAnimationFrame(()=>dialog.classList.remove('modal-opening')));
    }catch(error){
      confirmButton.removeEventListener('click',onConfirm);
      cancelButton.removeEventListener('click',onCancel);
      dialog.removeEventListener('cancel',onEscape);
      dialog.removeEventListener('close',onClose);
      console.error('uWrite: Das Bestätigungsfenster konnte nicht geöffnet werden.',error);
      showToast('Bestätigungsfenster konnte nicht geöffnet werden.');
      resolve(false);
    }
  });
}

async function clearDoc(){
  const confirmed=await showConfirmationDialog({
    title:'Text löschen?',
    description:'Der eingegebene Text und die Handschrift auf diesem Gerät werden entfernt. Deine Zeichenbibliothek, Einstellungen, dein Konto und Clouddaten bleiben erhalten.',
    confirmLabel:'Text löschen'
  });
  if(!confirmed) return;
  confirmClearDoc();
}

function requestClearDoc(){return clearDoc();}

function confirmClearDoc(){
  clearDocumentContents();
  showToast('Seiten geleert');
}


export const publicApi = {
  _buildGNPdfBytesForPage,
  _dataURLtoFile,
  clearDoc,
  confirmClearDoc,
  showConfirmationDialog,
  closePageExportModal,
  drawLin,
  ensurePages,
  exportGoodNotesInk,
  exportPDF,
  exportPNG,
  exportPageGoodNotesPDF,
  exportPagePNG,
  getDocumentPageDefinition,
  flushPendingPreviewNow,
  flushTextRender,
  goPage,
  jumpToPage,
  loadDemo,
  loadScript,
  onFsChange,
  onJitChange,
  openPageExportModal,
  preloadExportLibraries,
  requestClearDoc,
  schedRender,
  schedTextRender,
  startRenderLoop,
  setLin,
  setPaperTemplateAuto,
  setShowRedMargin,
  setRealisticHandwriting,
  isPaperTemplateAuto,
  refreshAutomaticPaperTemplate,
  switchTab,
  toggleTextFullscreen,
  undoText,
  redoText,
  initializeTextHistoryButtons,
  replaceTextWithUndo,
  syncCfg,
  updatePageNav,
};
Object.defineProperty(window, 'PAGE_W', { configurable: true, get: () => PAGE_W, set: value => { PAGE_W = value; } });
Object.defineProperty(window, 'PAGE_H', { configurable: true, get: () => PAGE_H, set: value => { PAGE_H = value; } });
Object.defineProperty(window, 'showRedMargin', { configurable: true, get: () => showRedMargin, set: value => { showRedMargin=!!value; } });
Object.defineProperty(window, 'pagesData', { configurable: true, get: () => pagesData, set: value => { pagesData = value; } });
Object.defineProperty(window, 'curPageIdx', { configurable: true, get: () => curPageIdx, set: value => { curPageIdx = value; } });
Object.defineProperty(window, 'currentLin', { configurable: true, get: () => currentLin, set: value => { currentLin = value; } });
Object.assign(window,{ensurePages,jumpToPage,drawLin});
