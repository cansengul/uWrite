// Character setup, custom glyphs, scanning workflows, and express scanning.
import { GlyphStore, Recorder, RenderEngine } from './glyph-engine.js';

// ── APPLE PENCIL DETECTION ──────────────────────────────────
// Once a pen is detected, finger-touches on draw surfaces are ignored unless _allowFinger is true.
let _hasPen = false;
let _allowFinger = localStorage.getItem('mw-allow-finger') === '1';
let _fingerPrefSet = localStorage.getItem('mw-finger-pref-set') === '1';

function _maybeTriggerFingerModal(){
  if(_fingerPrefSet) return;
  _fingerPrefSet = true;
  localStorage.setItem('mw-finger-pref-set','1');
  const m = document.getElementById('finger-modal');
  if(m){ m.classList.add('open'); if(window.lucide) lucide.createIcons(); }
}

function setFingerDraw(allow){
  _allowFinger = allow;
  localStorage.setItem('mw-allow-finger', allow ? '1' : '0');
  const m = document.getElementById('finger-modal');
  if(m) m.classList.remove('open');
  _updateFingerToggleUI();
  showToast(allow ? 'Finger-Zeichnen aktiviert ✓' : 'Nur Apple Pencil aktiv ✓');
}

function _updateFingerToggleUI(){
  const t = document.getElementById('finger-toggle');
  if(t){
    t.checked = _allowFinger;
    t.setAttribute('aria-checked',String(_allowFinger));
  }
}

_updateFingerToggleUI();

document.addEventListener('pointerdown', e => {
  if(e.pointerType === 'pen'){
    if(!_hasPen){ _hasPen = true; }
  }
}, { capture: true, passive: true });

const CHARS='ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÜabcdefghijklmnopqrstuvwxyzäöüß0123456789'.split('').concat([',','.',';',':','!','?','-','+','=','/','(',')','"',"'",'&','@','#','%','€','„','\u201C','\u2019']);
const store=new GlyphStore();
const recorder=new Recorder('rec-cv');
const engine=new RenderEngine(store);
const EMPTY_GLYPH_TUTORIAL_KEY='uwrite-empty-glyph-tutorial-dismissed';
const REALISTIC_WRITE_PROMPT_KEY='uwrite-realistic-write-prompt-dismissed';
let emptyGlyphTutorialTimer=null;
let realisticWritePromptTimer=null;

function realisticWritePromptKey(uid=window.fbUser?.uid){
  return `${REALISTIC_WRITE_PROMPT_KEY}:${uid||'local'}`;
}

function isRealisticWritePromptDismissed(uid=window.fbUser?.uid){
  const key=realisticWritePromptKey(uid);
  if(localStorage.getItem(key)==='1')return true;
  const localKey=realisticWritePromptKey('local');
  if(!uid||localStorage.getItem(localKey)!=='1')return false;
  localStorage.setItem(key,'1');
  localStorage.removeItem(localKey);
  _dirty.prefs=true;
  scheduleSync();
  return true;
}

function setRealisticWritePromptDismissed(dismissed,uid=window.fbUser?.uid){
  const key=realisticWritePromptKey(uid);
  if(dismissed)localStorage.setItem(key,'1');
  else localStorage.removeItem(key);
}

function saveRealisticWritePromptDecision(){
  const uid=window.fbUser?.uid;
  setRealisticWritePromptDismissed(true,uid);
  if(uid){
    _dirty.prefs=true;
    scheduleSync();
  }
}

function maybeShowRealisticWritePrompt(attempt=0){
  const needsVariants=Object.values(store.g||{}).some(variants=>
    Array.isArray(variants)&&variants.length>0&&variants.length<3
  );
  if(!needsVariants)return false;
  if(isRealisticWritePromptDismissed())return false;
  const slider=document.getElementById('jit-sl');
  if(parseFloat(slider?.value||'0')>0){
    saveRealisticWritePromptDecision();
    return false;
  }
  if(window.fbReady&&window.firebaseAuthStateResolved===false){
    if(attempt<60&&realisticWritePromptTimer===null){
      realisticWritePromptTimer=window.setTimeout(()=>{
        realisticWritePromptTimer=null;
        maybeShowRealisticWritePrompt(attempt+1);
      },1000);
    }
    return false;
  }
  const welcomeCompleted=['mw-tutorial-done','mw-tutorial-dismissed','mw-tutorial-declined']
    .some(key=>localStorage.getItem(key)==='1');
  if(!welcomeCompleted){
    if(attempt<60&&realisticWritePromptTimer===null){
      realisticWritePromptTimer=window.setTimeout(()=>{
        realisticWritePromptTimer=null;
        maybeShowRealisticWritePrompt(attempt+1);
      },1000);
    }
    return false;
  }
  const dialog=document.getElementById('realistic-write-prompt');
  if(!dialog||dialog.open)return false;
  const anotherModalOpen=[...document.querySelectorAll('dialog[open]')].some(openDialog=>openDialog!==dialog)
    ||['tutorial-modal','guided-tour','login-modal','merge-modal','verify-required-modal','pwa-install-modal'].some(id=>{
      const element=document.getElementById(id);
      return element&&(element.classList.contains('open')||(id==='guided-tour'&&!element.hidden));
    });
  if(anotherModalOpen){
    if(attempt<60&&realisticWritePromptTimer===null){
      realisticWritePromptTimer=window.setTimeout(()=>{
        realisticWritePromptTimer=null;
        maybeShowRealisticWritePrompt(attempt+1);
      },1000);
    }
    return false;
  }
  if(realisticWritePromptTimer!==null){
    clearTimeout(realisticWritePromptTimer);
    realisticWritePromptTimer=null;
  }
  dialog.showModal();
  if(window.lucide)lucide.createIcons();
  return true;
}

function chooseRealisticWrite(enabled){
  const dialog=document.getElementById('realistic-write-prompt');
  if(!dialog?.open)return;
  clearTimeout(realisticWritePromptTimer);
  realisticWritePromptTimer=null;
  if(typeof window.setRealisticHandwriting!=='function'){
    throw new Error('Realistic Write kann nicht umgeschaltet werden.');
  }
  window.setRealisticHandwriting(enabled);
  saveRealisticWritePromptDecision();
  dialog.close();
}

function scheduleRealisticWritePrompt(){
  window.setTimeout(maybeShowRealisticWritePrompt,250);
}

const realisticWritePromptDialog=document.getElementById('realistic-write-prompt');
realisticWritePromptDialog?.addEventListener('cancel',event=>{
  event.preventDefault();
  chooseRealisticWrite(false);
});
realisticWritePromptDialog?.addEventListener('click',event=>{
  if(event.target===realisticWritePromptDialog)chooseRealisticWrite(false);
});

function maybeShowEmptyGlyphTutorial(attempt=0){
  if(store.count()>0||localStorage.getItem(EMPTY_GLYPH_TUTORIAL_KEY)) return;
  const welcomeCompleted=['mw-tutorial-done','mw-tutorial-dismissed','mw-tutorial-declined']
    .some(key=>localStorage.getItem(key)==='1');
  if(!welcomeCompleted) return;
  const dialog=document.getElementById('empty-glyph-tutorial');
  if(!dialog||dialog.open) return;
  const welcomeOpen=['tutorial-modal','guided-tour','login-modal','merge-modal','verify-required-modal','pwa-install-modal','migration-reward-dialog'].some(id=>{
    const element=document.getElementById(id);
    return element&&(element.open||element.classList.contains('open')||(id==='guided-tour'&&!element.hidden));
  });
  if(welcomeOpen){
    if(attempt<60) emptyGlyphTutorialTimer=setTimeout(()=>maybeShowEmptyGlyphTutorial(attempt+1),1000);
    return;
  }
  dialog.showModal();
  if(window.lucide) lucide.createIcons();
}

function dismissEmptyGlyphTutorial(openSetup=false){
  localStorage.setItem(EMPTY_GLYPH_TUTORIAL_KEY,'1');
  clearTimeout(emptyGlyphTutorialTimer);
  const dialog=document.getElementById('empty-glyph-tutorial');
  if(dialog?.open) dialog.close();
  if(openSetup){
    window.switchTab?.('rec');
    setTimeout(()=>document.querySelector('.setup-scan-button')?.focus({preventScroll:true}),0);
  }
}

const emptyGlyphTutorialDialog=document.getElementById('empty-glyph-tutorial');
emptyGlyphTutorialDialog?.addEventListener('close',()=>{
  if(window._installPromptPending) window.setTimeout(()=>window.showInstallNudge?.(),0);
});
emptyGlyphTutorialDialog?.addEventListener('cancel',event=>{
  event.preventDefault();
  dismissEmptyGlyphTutorial();
});
emptyGlyphTutorialDialog?.addEventListener('click',event=>{
  if(event.target===emptyGlyphTutorialDialog) dismissEmptyGlyphTutorial();
});

let charIdx=0, renderPending=false;
let customChars=[], curCustomIdx=-1;
let scanQueue=[], scanQueueIdx=-1;

// ═══════════════════════════════════════════════════════════
// CUSTOM SYMBOLS
// ═══════════════════════════════════════════════════════════
function loadCustomChars(){
  try{const s=localStorage.getItem('mw-custom-chars');if(s)customChars=JSON.parse(s);}catch(e){}
  buildCustomGrid();
}
function saveCustomCharsStore(){
  localStorage.setItem('mw-custom-chars',JSON.stringify(customChars));
  window.dispatchEvent(new CustomEvent('uwrite-local-glyph-change'));
  _dirty.customChars = true;
  scheduleSync();
}
function addCustomChar(){
  const inp=document.getElementById('custom-input');
  const val=(inp.value||'').trim();
  if(!val){showToast('Bitte ein Symbol eingeben');return;}
  let graphCount=1;
  try{graphCount=[...new Intl.Segmenter().segment(val)].length;}
  catch(e){graphCount=[...val].length;}
  if(graphCount>1){
    showToast('Nur ein einzelnes Zeichen eingeben – keine Kombinationen (z.B. nicht „ab")');
    inp.value='';return;
  }
  const key=val;
  if(CHARS.includes(key)){showToast(`„${key}" ist bereits im Standard-Alphabet enthalten`);inp.value='';return;}
  if(customChars.includes(key)){showToast(`„${key}" ist bereits in Eigene Symbole vorhanden`);inp.value='';return;}
  customChars.push(key);
  saveCustomCharsStore();
  buildCustomGrid();
  inp.value='';
  selectCustomChar(customChars.length-1);
  showToast(`Eigenes Symbol „${key}" hinzugefügt`);
}
function deleteCustomChar(idx){
  const key=customChars[idx];
  const hadGlyph=Object.hasOwn(store.g,key);
  if(hadGlyph){delete store.g[key];store.revision++;}
  persistProfile();
  customChars.splice(idx,1);
  saveCustomCharsStore();
  if(hadGlyph) scheduleManualSync([key]);
  curCustomIdx=curCustomIdx>=customChars.length?customChars.length-1:curCustomIdx;
  buildCustomGrid();
  if(customChars.length>0&&curCustomIdx>=0) selectCustomChar(curCustomIdx);
  else{curCustomIdx=-1;if(charIdx<0)charIdx=0;refreshChar();}
}
function selectCustomChar(idx){
  curCustomIdx=idx;
  charIdx=-1;
  buildGrid();
  buildCustomGrid();
  refreshCustomChar();
}
function refreshCustomChar(){
  const key=customChars[curCustomIdx];
  if(key==null) return;
  document.getElementById('cur-char-disp').textContent=key;
  const vs=store.get(key);
  const row=document.getElementById('vt-row');
  const none=document.getElementById('no-var');
  row.innerHTML='';
  if(!vs||!vs.length){none.style.display='';document.getElementById('var-count').textContent='';return;}
  none.style.display='none';
  document.getElementById('var-count').textContent=`(${vs.length})`;
  vs.forEach((v,i)=>{
    const w=document.createElement('div');w.className='vthumb';
    const cv=document.createElement('canvas');cv.width=100;cv.height=100;
    drawPreview(cv,v);w.appendChild(cv);
    const db=document.createElement('button');db.className='vdel';db.textContent='×';
    db.onclick=()=>{store.del(key,i);refreshCustomChar();buildCustomGrid();persistProfile();};
    w.appendChild(db);row.appendChild(w);
  });
}
function buildCustomGrid(){
  const g=document.getElementById('custom-grid');
  const none=document.getElementById('no-custom');
  if(!g) return;
  g.innerHTML='';
  if(!customChars.length){none.style.display='';return;}
  none.style.display='none';
  customChars.forEach((ch,i)=>{
    const cell=document.createElement('div');
    cell.className='cc'+(i===curCustomIdx?' sel':'')+(store.has(ch)?' ok':'');
    cell.style.cssText='position:relative;font-size:15px;overflow:visible';
    cell.textContent=ch; cell.title=ch;
    cell.onclick=()=>selectCustomChar(i);
    const del=document.createElement('button');
    del.className='cc-del';del.textContent='×';del.title='Symbol löschen';
    del.onclick=e=>{e.stopPropagation();deleteCustomChar(i);};
    cell.appendChild(del);
    g.appendChild(cell);
  });
}

// ═══════════════════════════════════════════════════════════
// CHAR GRID
// ═══════════════════════════════════════════════════════════
function buildGrid(){
  const g=document.getElementById('cgrid');g.innerHTML='';
  CHARS.forEach((ch,i)=>{
    const d=document.createElement('div');
    d.className='cc'+(i===charIdx?' sel':'')+(store.has(ch)?' ok':'');
    d.textContent=ch;d.title=ch;
    d.onclick=()=>{charIdx=i;curCustomIdx=-1;buildCustomGrid();refreshChar()};
    g.appendChild(d);
  });
}

function refreshChar(){
  if(charIdx<0) return;
  const ch=CHARS[charIdx];
  document.getElementById('cur-char-disp').textContent=ch;
  document.querySelectorAll('.cc').forEach((c,i)=>{
    c.classList.toggle('sel',i===charIdx);
    c.classList.toggle('ok',store.has(CHARS[i]));
  });
  const vs=store.get(ch);
  const row=document.getElementById('vt-row');
  const none=document.getElementById('no-var');
  row.innerHTML='';
  if(!vs||!vs.length){none.style.display='';document.getElementById('var-count').textContent='';return;}
  none.style.display='none';
  document.getElementById('var-count').textContent=`(${vs.length})`;
  vs.forEach((v,i)=>{
    const w=document.createElement('div');w.className='vthumb';
    const cv=document.createElement('canvas');cv.width=100;cv.height=100;
    drawPreview(cv,v);w.appendChild(cv);
    const db=document.createElement('button');db.className='vdel';db.textContent='×';
    db.onclick=()=>{store.del(ch,i);buildGrid();persistProfile();refreshChar();updateProg();schedRender();scheduleManualSync([ch]);};
    w.appendChild(db);row.appendChild(w);
  });
  updateProg();
}

function drawPreview(cv,gd){
  const ctx=cv.getContext('2d');
  ctx.clearRect(0,0,cv.width,cv.height);
  const sc=Math.min(cv.width/N.W,cv.height/N.H)*0.88;
  const ox=(cv.width-N.W*sc)/2;
  const baseY=cv.height*0.78;
  ctx.strokeStyle='#000000';ctx.fillStyle='#000000';
  ctx.lineJoin='round';ctx.lineCap='round';
  for(const stroke of gd.strokes){
    if(!stroke.length)continue;
    const isDot=stroke.length===1||(stroke.length===2&&
      Math.abs(stroke[0].x-stroke[1].x)<0.5&&
      Math.abs(stroke[0].y-stroke[1].y)<0.5);
    if(isDot){
      const sx=ox+stroke[0].x*sc;
      const sy=baseY+(stroke[0].y-N.BL)*sc;
      ctx.beginPath();ctx.arc(sx,sy,Math.max(1.8*sc,1.2),0,Math.PI*2);ctx.fill();
      continue;
    }
    if(stroke.length<2)continue;
    const _pxs=stroke.map(p=>ox+p.x*sc);
    const _pys=stroke.map(p=>baseY+(p.y-N.BL)*sc);
    ctx.beginPath();
    _drawCatmullRom(ctx,_pxs,_pys);
    ctx.lineWidth=1.4;ctx.stroke();
  }
}

function updateProg(){
  const c=CHARS.filter(ch=>store.has(ch)).length,t=CHARS.length;
  document.getElementById('prog-fill').style.width=Math.min(c/t*100,100)+'%';
  document.getElementById('prog-cnt').textContent=c;
  const tot=document.getElementById('prog-total');
  if(tot) tot.textContent=t;
}

// Scan the store for keys not in CHARS and add them to customChars if missing.
// Called after any glyph load (local DB or cloud) so custom symbols always appear
// in the Eigene-Symbole grid even when the customChars list was not synced.
function _reconcileCustomChars(){
  let changed=false;
  Object.keys(store.g||{}).forEach(key=>{
    if(!CHARS.includes(key)&&!customChars.includes(key)){
      customChars.push(key);
      changed=true;
    }
  });
  if(changed){
    localStorage.setItem('mw-custom-chars',JSON.stringify(customChars));
    _dirty.customChars=true;
    buildCustomGrid();
  }
}

// ═══════════════════════════════════════════════════════════
// UNKNOWN CHAR DETECTION
// ═══════════════════════════════════════════════════════════
let unknownSymbolPref='ask';
let unknownModalActive=false;
let unknownCheckTimer=null;
let unknownPendingChars=[];

function loadUnknownPref(){
  const v=localStorage.getItem('mw-unknown-pref');
  if(v==='ignore'||v==='scan'||v==='ask') unknownSymbolPref=v;
  updateSettingsUnknownRadio();
}
function saveUnknownPref(){localStorage.setItem('mw-unknown-pref',unknownSymbolPref);}
function getUnknownPrefPendingKeys(uid){
  return [`mw-unknown-pref-pending:${uid}`, 'mw-unknown-pref-pending:local'];
}
function setUnknownPref(v){
  if(!['ask','ignore','scan'].includes(v)) return;
  unknownSymbolPref=v;
  saveUnknownPref();
  const uid=window.fbUser?.uid||'local';
  localStorage.setItem(`mw-unknown-pref-pending:${uid}`,JSON.stringify({
    value:v, revision:`${Date.now()}-${Math.random().toString(36).slice(2)}`
  }));
  updateSettingsUnknownRadio();
  if(v!=='ask') cancelUnknownCheck();
  _dirty.prefs=true;
  scheduleSync();
}
function updateSettingsUnknownRadio(){
  ['ask','ignore','scan'].forEach(v=>{
    const el=document.getElementById('unk-'+v);
    if(el) el.checked=(unknownSymbolPref===v);
  });
}

function getUnknownChars(text){
  const seen=new Set();const result=[];
  const visibleText=engine.planMath(text).map(block=>{
    if(block.type==='text')return block.value;
    if(block.layout)return block.layout.placements.map(placement=>placement.text).join('');
    return block.source;
  }).join('');
  for(const ch of visibleText){
    if(/[\s\n\r\t]/.test(ch)) continue;
    if(seen.has(ch)) continue;
    seen.add(ch);
    if(!store.has(ch)) result.push(ch);
  }
  return result;
}

function schedUnknownCheck(){
  clearTimeout(unknownCheckTimer);
  unknownCheckTimer=setTimeout(()=>{
    if(unknownModalActive) return;
    const text=document.getElementById('txt').value;
    if(!text) return;
    const unknowns=getUnknownChars(text);
    if(!unknowns.length) return;
    if(unknownSymbolPref==='ignore') return;
    if(unknownSymbolPref==='scan'){handleUnknownScan(unknowns);return;}
    showUnknownModal(unknowns);
  },900);
}

function cancelUnknownCheck(){
  clearTimeout(unknownCheckTimer);
  unknownCheckTimer=null;
  unknownPendingChars=[];
  unknownModalActive=false;
  document.getElementById('unknown-modal')?.classList.remove('open');
}

function showUnknownModal(unknowns){
  unknownPendingChars=unknowns;
  unknownModalActive=true;
  const list=document.getElementById('umodal-char-list');
  list.innerHTML='';
  unknowns.forEach(ch=>{
    const pill=document.createElement('div');
    pill.className='umodal-char-pill';
    pill.textContent=ch;
    list.appendChild(pill);
  });
  const unknownRemember=document.getElementById('unknown-remember');
  if(unknownRemember){
    window.setSwitch(unknownRemember,false);
  }
  document.getElementById('unknown-modal').classList.add('open');
}

function handleUnknown(action){
  const pendingChars=unknownPendingChars;
  const remember=document.getElementById('unknown-remember').getAttribute('aria-checked')==='true';
  if(remember) setUnknownPref(action);
  document.getElementById('unknown-modal').classList.remove('open');
  unknownModalActive=false;
  if(action==='scan') handleUnknownScan(pendingChars);
}

function handleUnknownScan(unknowns){
  let added=false;
  unknowns.forEach(ch=>{
    if(!customChars.includes(ch)&&!CHARS.includes(ch)){customChars.push(ch); added=true;}
  });
  if(added){saveCustomCharsStore();buildCustomGrid();}
  startScanQueue(unknowns);
}

function startScanQueue(chars){
  scanQueue=chars.filter(ch=>!store.has(ch));
  scanQueueIdx=0;
  if(!scanQueue.length){showToast('Alle Zeichen bereits eingescannt ✓');schedRender();return;}
  switchTab('rec');
  selectCharForScan(scanQueue[0]);
  showToast(`(1\u202f/\u202f${scanQueue.length}) „${scanQueue[0]}" – zeichnen, dann „Variante speichern"`);
}

function selectCharForScan(ch){
  const ci=CHARS.indexOf(ch);
  if(ci>=0){charIdx=ci;curCustomIdx=-1;buildGrid();buildCustomGrid();refreshChar();return;}
  const xi=customChars.indexOf(ch);
  if(xi>=0) selectCustomChar(xi);
}

function advanceScanQueue(){
  if(!scanQueue.length) return;
  scanQueueIdx++;
  while(scanQueueIdx<scanQueue.length&&store.has(scanQueue[scanQueueIdx])) scanQueueIdx++;
  if(scanQueueIdx>=scanQueue.length){
    scanQueue=[];scanQueueIdx=-1;
    showToast('Alle Zeichen eingescannt ✓');
    schedRender();
    scheduleRealisticWritePrompt();
    return;
  }
  const ch=scanQueue[scanQueueIdx];
  selectCharForScan(ch);
  showToast(`(${scanQueueIdx+1}\u202f/\u202f${scanQueue.length}) „${ch}" – jetzt zeichnen!`);
}

// ═══════════════════════════════════════════════════════════
// RECORDING ACTIONS
// ═══════════════════════════════════════════════════════════
async function saveStroke(){
  const sd=recorder.getData();
  if(!sd.length){showToast('Zuerst ein Zeichen zeichnen!');return;}
  const ch=curCustomIdx>=0?customChars[curCustomIdx]:CHARS[charIdx];
  if(!ch){showToast('Bitte zuerst ein Zeichen auswählen');return;}
  // Enforce storage limit (only when logged in — local storage is unlimited)
  if(fbUser && !store.has(ch) && (window.getCompressedGlyphDataSize?.(store.g)||0) >= MAX_GLYPH_BYTES * 0.97){
    document.getElementById('limit-modal').classList.add('open');
    if(window.lucide) lucide.createIcons();
    return;
  }
  store.add(ch,sd);
  const firstVariantAdded=store.get(ch).length===1;
  recorder.clear();
  if(curCustomIdx>=0){refreshCustomChar();buildCustomGrid();}else{refreshChar();}
  await persistProfile(); // await so IndexedDB write completes before any async code runs
  schedRender();
  await scheduleManualSync([ch]);
  const varCount = store.get(ch).length;
  if(scanQueue.length>0){
    // The first saved variant advances; additional variants are manual.
    if(firstVariantAdded){
      advanceScanQueue();
    } else {
      showToast(`„${ch}" – ${varCount} Varianten gespeichert (→ für nächstes Zeichen)`);
    }
  } else {
    showToast(`„${ch}" gespeichert – ${varCount} Variante${varCount>1?'n':''}`);
    scheduleRealisticWritePrompt();
  }
}
function clearRec(){recorder.clear()}
function nextChar(){
  if(scanQueue.length>0){advanceScanQueue();return;}
  charIdx=(charIdx+1)%CHARS.length;curCustomIdx=-1;buildCustomGrid();refreshChar();
}
function prevChar(){
  if(scanQueue.length>0){
    if(scanQueueIdx>0){
      scanQueueIdx--;
      const ch=scanQueue[scanQueueIdx];
      // Delete the most recently saved variant so the user can re-draw it
      if(store.has(ch)){
        const variants=store.get(ch);
        if(variants&&variants.length>0){
          store.del(ch,variants.length-1);
          persistProfile();
          buildGrid();updateProg();
        }
      }
      selectCharForScan(ch);
      showToast(`(${scanQueueIdx+1}\u202f/\u202f${scanQueue.length}) „${ch}" – zurück, bitte neu zeichnen`);
    }
    return;
  }
  charIdx=(charIdx-1+CHARS.length)%CHARS.length;curCustomIdx=-1;buildCustomGrid();refreshChar();
}

// ═══════════════════════════════════════════════════════════
// RENDER LOOP
// ═══════════════════════════════════════════════════════════
// EXPRESS-AUFNAHME
// ═══════════════════════════════════════════════════════════
let exCharIdx=0;
let exStrokes=[];
let exAutoTimer=null;
let exRafId=null;
let exCdStart=0;
let exDelay=800;
let exActive=false;
const exSessionVariants=new Map();

function openExpress(){
  exActive=true;exCharIdx=0;exStrokes=[];
  exSessionVariants.clear();
  document.getElementById('ex-modal').classList.add('open');
  exSetDelay(exDelay);
  exBuildDots();exRefreshChar();exUpdateProgress();
}

function closeExpress(){
  exActive=false;exCancelCd();
  closeExpressDelayMenu();
  document.getElementById('ex-modal').classList.remove('open');
  // Flush glyphs to cloud once after the scan session ends
  if(_dirty.glyphs) scheduleSync();
}

function exBuildDots(){
  const row=document.getElementById('ex-dot-row');
  row.innerHTML='';
  CHARS.forEach((ch,i)=>{
    const button=document.createElement('button');
    button.type='button';
    button.className='ex-dot';
    button.id=`exd${i}`;
    button.setAttribute('aria-label',`Zu ${ch} springen`);
    button.title=ch;
    button.textContent=ch;
    button.addEventListener('click',()=>exJumpTo(i));
    row.appendChild(button);
  });
}

function exJumpTo(i){exCancelCd();exStrokes=[];exCharIdx=i;exRefreshChar();exUpdateProgress();}

function exRefreshChar(){
  const ch=CHARS[exCharIdx];
  document.getElementById('ex-char-disp').textContent=ch;
  const cvLabel=document.getElementById('ex-cv');
  if(cvLabel) cvLabel.setAttribute('aria-label','Zeichenfläche für '+exCharLabel(ch));
  document.getElementById('ex-pos').textContent='Zeichen '+(exCharIdx+1)+' von '+CHARS.length;
  const navButtons=document.querySelectorAll('#ex-modal .express-nav-btn');
  if(navButtons[0]) navButtons[0].disabled=exCharIdx===0;

  const oldCv=document.getElementById('ex-cv');
  const newCv=oldCv.cloneNode(false);
  oldCv.parentNode.replaceChild(newCv,oldCv);
  const ctx=newCv.getContext('2d');
  ctx.clearRect(0,0,newCv.width,newCv.height);
  drawGuides(ctx, newCv.width, newCv.height);

  exStrokes=[];
  newCv.style.touchAction='none';

  let drawing=false, cur=null;

  const pos=e=>{
    const r=newCv.getBoundingClientRect();
    return{x:(e.clientX-r.left)*(newCv.width/r.width),
           y:(e.clientY-r.top)*(newCv.height/r.height),
           p:e.pressure>0?e.pressure:0.5};
  };

  newCv.addEventListener('pointerdown',e=>{
    e.preventDefault();
    if(e.pointerType === 'touch' && !_allowFinger && (_hasPen || _fingerPrefSet)) return;
    try{newCv.setPointerCapture(e.pointerId);}catch(_){}
    newCv.focus({preventScroll:true});
    exCancelCd();drawing=true;
    const p=pos(e); cur=[p];
    const pw=parseFloat(document.getElementById('ps').value)||2.5;
    const inkEl=document.getElementById('ink-col'); ctx.strokeStyle=inkEl?inkEl.value:'#000000';
    ctx.lineWidth=pw; ctx.lineJoin='round'; ctx.lineCap='round';
    ctx.beginPath(); ctx.moveTo(p.x,p.y);
  });

  newCv.addEventListener('pointermove',e=>{
    if(!drawing)return; e.preventDefault();
    if(e.pointerType === 'touch' && !_allowFinger && (_hasPen || _fingerPrefSet)) return;
    const p=pos(e); cur.push(p);
    const n=cur.length;
    if(n>=2){
      const a=cur[n-2],b=cur[n-1];
      const mx=(a.x+b.x)/2, my=(a.y+b.y)/2;
      const pw=parseFloat(document.getElementById('ps').value)||2.5;
      ctx.lineWidth=0.8+b.p*pw;
      ctx.quadraticCurveTo(a.x,a.y,mx,my);
      ctx.stroke(); ctx.beginPath(); ctx.moveTo(mx,my);
    }
  });

  const penUp=()=>{
    if(!drawing)return; drawing=false;
    if(cur&&cur.length>=1) exStrokes.push([...cur]);
    cur=null;
    if(exStrokes.length>0) exStartCd();
  };
  newCv.addEventListener('pointerup',penUp);
  newCv.addEventListener('pointercancel',penUp);
}

function exStartCd(){
  exCancelCd();
  exCdStart=performance.now();
  const bar=document.getElementById('ex-cd-bar');
  bar.style.opacity='1';
  const tick=now=>{
    const elapsed=now-exCdStart;
    const pct=Math.min(100,elapsed/exDelay*100);
    bar.style.strokeDashoffset=String(1000-(1000*pct/100));
    if(pct<100) exRafId=requestAnimationFrame(tick);
  };
  exRafId=requestAnimationFrame(tick);
  exAutoTimer=setTimeout(()=>{
    cancelAnimationFrame(exRafId);
    exAutoTimer=null;exRafId=null;
    exCommit();
  }, exDelay);
}

function exCancelCd(){
  clearTimeout(exAutoTimer);cancelAnimationFrame(exRafId);
  exAutoTimer=null;exRafId=null;
  const bar=document.getElementById('ex-cd-bar');
  if(bar){bar.style.strokeDashoffset='1000';bar.style.opacity='0';}
}

async function exCommit(){
  exCancelCd();
  if(exStrokes.length>0){
    const ch = CHARS[exCharIdx];
    // Enforce storage limit (only when logged in — local storage is unlimited)
    if(fbUser && !store.has(ch) && (window.getCompressedGlyphDataSize?.(store.g)||0) >= MAX_GLYPH_BYTES * 0.97){
      document.getElementById('limit-modal').classList.add('open');
      if(window.lucide) lucide.createIcons();
      exAdvance(); // skip this char instead of blocking the scan
      return;
    }
    const variants=store.get(ch);
    const previousIndex=variants?variants.indexOf(exSessionVariants.get(ch)):-1;
    store.add(ch, exStrokes);
    if(previousIndex>=0) store.del(ch,previousIndex);
    const updatedVariants=store.get(ch);
    exSessionVariants.set(ch,updatedVariants[updatedVariants.length-1]);
    await persistProfile();
    refreshChar(); updateProg(); schedRender();
    await scheduleManualSync([ch]);
  }
  exAdvance();
}

function exAdvance(){
  exStrokes=[];exCharIdx++;
  if(exCharIdx>=CHARS.length){ exDone(); return; }
  exRefreshChar();exUpdateProgress();
}

function exSaveNow(){ exCommit(); }

async function exSaveAndClose(){
  if(exStrokes.length>0) await exCommit();
  if(exActive)closeExpress();
  scheduleRealisticWritePrompt();
}

function exSkip(){
  exCancelCd();exStrokes=[];exCharIdx++;
  if(exCharIdx>=CHARS.length){ exDone(); return; }
  exRefreshChar();exUpdateProgress();
}

function exBack(){
  exCancelCd();exStrokes=[];
  if(exCharIdx>0) exCharIdx--;
  exRefreshChar();exUpdateProgress();
}

function exErase(){
  exCancelCd();exStrokes=[];
  const cv=document.getElementById('ex-cv');
  const ctx=cv.getContext('2d');
  ctx.clearRect(0,0,cv.width,cv.height);
  drawGuides(ctx, cv.width, cv.height);
}

function exDone(){
  buildGrid(); refreshChar(); updateProg(); schedRender();
  showToast('Express fertig! '+store.count()+' Zeichen im Profil.');
  closeExpress();
  scheduleRealisticWritePrompt();
}

function exUpdateProgress(){
  const done=CHARS.filter(ch=>store.has(ch)).length;
  document.getElementById('ex-prog-fill').style.width=((exCharIdx+1)/CHARS.length*100)+'%';
  document.getElementById('ex-prog-done').textContent=done+' von '+CHARS.length+' gespeichert';
  const progress=document.querySelector('#ex-modal .express-progress-track');
  if(progress){
    progress.setAttribute('aria-valuemax',String(CHARS.length));
    progress.setAttribute('aria-valuenow',String(exCharIdx+1));
  }
  CHARS.forEach((ch,i)=>{
    const d=document.getElementById('exd'+i);
    if(!d)return;
    d.classList.toggle('done', store.has(ch));
    d.classList.toggle('cur', i===exCharIdx);
    if(i===exCharIdx) d.setAttribute('aria-current','true');
    else d.removeAttribute('aria-current');
  });
  const row=document.getElementById('ex-dot-row');
  const current=document.getElementById('exd'+exCharIdx);
  if(row&&current){
    const rowRect=row.getBoundingClientRect();
    const currentRect=current.getBoundingClientRect();
    if(currentRect.top<rowRect.top) row.scrollTop+=currentRect.top-rowRect.top;
    else if(currentRect.bottom>rowRect.bottom) row.scrollTop+=currentRect.bottom-rowRect.bottom;
  }
}

function exSetDelay(ms){
  const delay=Number(ms);
  if(!Number.isFinite(delay)) return;
  exDelay=Math.max(0,Math.min(2400,delay));
  const trigger=document.getElementById('ex-delay-trigger');
  const selected=document.querySelector(`#ex-delay-options [data-delay="${exDelay}"]`);
  const value=document.getElementById('ex-delay-value');
  if(selected&&value) value.textContent=selected.querySelector('span').textContent;
  document.querySelectorAll('#ex-delay-options [role="option"]').forEach(option=>{
    option.setAttribute('aria-selected',String(option===selected));
  });
  if(exAutoTimer!==null&&exStrokes.length>0) exStartCd();
}

function closeExpressDelayMenu(returnFocus=false){
  const menu=document.getElementById('ex-delay-options');
  const trigger=document.getElementById('ex-delay-trigger');
  if(!menu||!trigger) return;
  menu.hidden=true;
  trigger.setAttribute('aria-expanded','false');
  if(returnFocus) trigger.focus();
}

const exDelayTrigger=document.getElementById('ex-delay-trigger');
const exDelayMenu=document.getElementById('ex-delay-options');
if(exDelayTrigger&&exDelayMenu){
  const openMenu=()=>{
    exDelayMenu.hidden=false;
    exDelayTrigger.setAttribute('aria-expanded','true');
    const selected=exDelayMenu.querySelector('[aria-selected="true"]');
    (selected||exDelayMenu.querySelector('[role="option"]'))?.focus();
  };
  exDelayTrigger.addEventListener('click',()=>{
    if(exDelayMenu.hidden) openMenu();
    else closeExpressDelayMenu();
  });
  exDelayTrigger.addEventListener('keydown',event=>{
    if((event.key==='ArrowDown'||event.key==='ArrowUp')&&exDelayMenu.hidden){
      event.preventDefault();
      openMenu();
    }
  });
  exDelayMenu.addEventListener('click',event=>{
    const option=event.target.closest('[role="option"]');
    if(!option) return;
    exSetDelay(option.dataset.delay);
    closeExpressDelayMenu(true);
  });
  exDelayMenu.addEventListener('keydown',event=>{
    const options=[...exDelayMenu.querySelectorAll('[role="option"]')];
    const index=options.indexOf(document.activeElement);
    let nextIndex=index;
    if(event.key==='ArrowDown') nextIndex=Math.min(options.length-1,index+1);
    else if(event.key==='ArrowUp') nextIndex=Math.max(0,index-1);
    else if(event.key==='Home') nextIndex=0;
    else if(event.key==='End') nextIndex=options.length-1;
    else if(event.key==='Escape'){
      event.preventDefault();
      closeExpressDelayMenu(true);
      return;
    }else if(event.key==='Enter'||event.key===' '){
      event.preventDefault();
      options[index]?.click();
      return;
    }else return;
    event.preventDefault();
    options[nextIndex]?.focus();
  });
  document.addEventListener('click',event=>{
    if(!event.target.closest('.express-delay-select')) closeExpressDelayMenu();
  });
}

function exCharLabel(ch){
  if(ch>='A'&&ch<='Z') return 'Großbuchstabe '+ch;
  if(ch>='a'&&ch<='z') return 'Kleinbuchstabe '+ch;
  if(ch>='0'&&ch<='9') return 'Ziffer '+ch;
  const m={',':'Komma','.':'Punkt','!':'Ausrufezeichen','?':'Fragezeichen'};
  return m[ch]||ch;
}

document.addEventListener('keydown',e=>{
  if(!exActive) return;
  if(e.target instanceof Element&&e.target.closest('input,textarea,select,button,[contenteditable="true"]')) return;
  if(e.key===' '){e.preventDefault(); exSaveNow();}
  else if(e.key==='Backspace'&&!e.target.closest('input,textarea')){e.preventDefault(); exBack();}
  else if(e.key==='Delete'){e.preventDefault(); exErase();}
});


export const publicApi = {
  _maybeTriggerFingerModal,
  _reconcileCustomChars,
  _updateFingerToggleUI,
  addCustomChar,
  advanceScanQueue,
  buildCustomGrid,
  cancelUnknownCheck,
  chooseRealisticWrite,
  buildGrid,
  clearRec,
  closeExpress,
  deleteCustomChar,
  drawPreview,
  exAdvance,
  exBack,
  exBuildDots,
  exCancelCd,
  exCharLabel,
  exCommit,
  exDone,
  exErase,
  exJumpTo,
  exRefreshChar,
  exSaveNow,
  exSaveAndClose,
  exSetDelay,
  exSkip,
  exStartCd,
  exUpdateProgress,
  getUnknownChars,
  getUnknownPrefPendingKeys,
  handleUnknown,
  handleUnknownScan,
  isRealisticWritePromptDismissed,
  loadCustomChars,
  maybeShowEmptyGlyphTutorial,
  maybeShowRealisticWritePrompt,
  setRealisticWritePromptDismissed,
  dismissEmptyGlyphTutorial,
  loadUnknownPref,
  nextChar,
  openExpress,
  prevChar,
  refreshChar,
  refreshCustomChar,
  saveCustomCharsStore,
  saveStroke,
  saveUnknownPref,
  schedUnknownCheck,
  selectCharForScan,
  selectCustomChar,
  setFingerDraw,
  setUnknownPref,
  showUnknownModal,
  startScanQueue,
  updateProg,
  updateSettingsUnknownRadio,
};
Object.defineProperty(window, '_allowFinger', { configurable: true, get: () => _allowFinger, set: value => { _allowFinger = value; } });
Object.defineProperty(window, '_fingerPrefSet', { configurable: true, get: () => _fingerPrefSet, set: value => { _fingerPrefSet = value; } });
Object.defineProperty(window, '_hasPen', { configurable: true, get: () => _hasPen, set: value => { _hasPen = value; } });
Object.defineProperty(window, 'charIdx', { configurable: true, get: () => charIdx, set: value => { charIdx = value; } });
Object.defineProperty(window, 'CHARS', { configurable: true, get: () => CHARS });
Object.defineProperty(window, 'curCustomIdx', { configurable: true, get: () => curCustomIdx, set: value => { curCustomIdx = value; } });
Object.defineProperty(window, 'customChars', { configurable: true, get: () => customChars, set: value => { customChars = value; } });
Object.defineProperty(window, 'engine', { configurable: true, get: () => engine });
Object.defineProperty(window, 'exActive', { configurable: true, get: () => exActive, set: value => { exActive = value; } });
Object.defineProperty(window, 'exAutoTimer', { configurable: true, get: () => exAutoTimer, set: value => { exAutoTimer = value; } });
Object.defineProperty(window, 'exCdStart', { configurable: true, get: () => exCdStart, set: value => { exCdStart = value; } });
Object.defineProperty(window, 'exCharIdx', { configurable: true, get: () => exCharIdx, set: value => { exCharIdx = value; } });
Object.defineProperty(window, 'exDelay', { configurable: true, get: () => exDelay, set: value => { exDelay = value; } });
Object.defineProperty(window, 'exRafId', { configurable: true, get: () => exRafId, set: value => { exRafId = value; } });
Object.defineProperty(window, 'exStrokes', { configurable: true, get: () => exStrokes, set: value => { exStrokes = value; } });
Object.defineProperty(window, 'recorder', { configurable: true, get: () => recorder });
Object.defineProperty(window, 'renderPending', { configurable: true, get: () => renderPending, set: value => { renderPending = value; } });
Object.defineProperty(window, 'scanQueue', { configurable: true, get: () => scanQueue, set: value => { scanQueue = value; } });
Object.defineProperty(window, 'scanQueueIdx', { configurable: true, get: () => scanQueueIdx, set: value => { scanQueueIdx = value; } });
Object.defineProperty(window, 'store', { configurable: true, get: () => store });
Object.defineProperty(window, 'unknownCheckTimer', { configurable: true, get: () => unknownCheckTimer, set: value => { unknownCheckTimer = value; } });
Object.defineProperty(window, 'unknownModalActive', { configurable: true, get: () => unknownModalActive, set: value => { unknownModalActive = value; } });
Object.defineProperty(window, 'unknownPendingChars', { configurable: true, get: () => unknownPendingChars, set: value => { unknownPendingChars = value; } });
Object.defineProperty(window, 'unknownSymbolPref', { configurable: true, get: () => unknownSymbolPref, set: value => { unknownSymbolPref = value; } });
