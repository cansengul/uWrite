import * as glyphEngine from './glyph-engine.js';
import * as settings from './settings.js';
import * as documentModule from './document.js';
import * as glyphInput from './glyph-input.js';
import * as firebaseSync from './firebase-sync.js';
import * as account from './account.js';
import * as accountPlans from './account-plans.js';
import * as goodnotesExport from './goodnotes-export.js';
import {initializeAppUpdates} from './app-updates.js';
import {isMobileFileShareAvailable,tryShareBlob} from './export-share.js';

Object.assign(window, glyphEngine.publicApi, settings.publicApi, documentModule.publicApi, glyphInput.publicApi, firebaseSync.publicApi, account.publicApi, accountPlans.publicApi, goodnotesExport.publicApi);
initializeAppUpdates();

const APP_BACKUP_VERSION=1;
const APP_BACKUP_LOCAL_PREFIXES=['mw-','uwrite-'];
const APP_BACKUP_EXCLUDED_KEYS=new Set([
  'mw-auth-profile',
  'uwrite-header-plan'
]);

function createAppBackup(){
  const localData={};
  for(let index=0;index<localStorage.length;index++){
    const key=localStorage.key(index);
    if(!key||APP_BACKUP_EXCLUDED_KEYS.has(key)) continue;
    if(!APP_BACKUP_LOCAL_PREFIXES.some(prefix=>key.startsWith(prefix))) continue;
    localData[key]=localStorage.getItem(key);
  }
  const settingsCookie=document.cookie.split(';').map(value=>value.trim())
    .find(value=>value.startsWith('mw-settings='));
  return {
    app:'uWrite',
    version:APP_BACKUP_VERSION,
    createdAt:new Date().toISOString(),
    localData,
    settingsCookie:settingsCookie||null
  };
}

async function exportAppBackup(){
  const backup=createAppBackup();
  const blob=new Blob([JSON.stringify(backup,null,2)],{type:'application/json'});
  const filename=`uWrite_Datenuebertragung_${new Date().toISOString().slice(0,10)}.json`;
  const shared=await tryShareBlob(blob,filename,'application/json');
  if(shared==='cancelled') return;
  if(shared==='shared'){
    showToast('Datenbackup zum Übertragen bereitgestellt');
    return;
  }
  const url=URL.createObjectURL(blob);
  const link=document.createElement('a');
  link.href=url;
  link.download=filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
  showToast('Datenbackup wurde heruntergeladen');
}

async function importAppBackup(event){
  const file=event?.target?.files?.[0];
  event?.target&& (event.target.value='');
  if(!file) return;
  try{
    const backup=JSON.parse(await file.text());
    if(backup?.app!=='uWrite'||backup?.version!==APP_BACKUP_VERSION||
       !backup?.localData||typeof backup.localData!=='object'){
      throw new Error('Ungültiges uWrite-Datenbackup.');
    }
    const keys=Object.keys(backup.localData);
    if(!keys.length&&!backup.settingsCookie){
      throw new Error('Das Backup enthält keine übertragbaren uWrite-Daten.');
    }
    const confirmed=window.confirm(
      'Das Backup enthält lokale uWrite-Daten. Bestehende lokale Daten in dieser App werden damit überschrieben. Fortfahren?'
    );
    if(!confirmed) return;
    for(const key of keys){
      if(!APP_BACKUP_LOCAL_PREFIXES.some(prefix=>key.startsWith(prefix))||
         APP_BACKUP_EXCLUDED_KEYS.has(key)) continue;
      const value=backup.localData[key];
      if(typeof value==='string') localStorage.setItem(key,value);
    }
    if(typeof backup.settingsCookie==='string'&&backup.settingsCookie.startsWith('mw-settings=')){
      document.cookie=backup.settingsCookie+';path=/;SameSite=Lax';
    }
    showToast('Daten übernommen. uWrite wird neu geladen…');
    setTimeout(()=>window.location.reload(),700);
  }catch(error){
    console.error('uWrite: Datenbackup konnte nicht importiert werden.',error);
    showToast(error?.message||'Datenbackup konnte nicht importiert werden.');
  }
}

window.exportAppBackup=exportAppBackup;
window.importAppBackup=importAppBackup;

const modalTransitionDelay=window.matchMedia('(prefers-reduced-motion: reduce)').matches?1:380;

if(isMobileFileShareAvailable()){
  Promise.all([
    documentModule.publicApi.preloadExportLibraries(),
    goodnotesExport.publicApi.preloadExportLibraries()
  ]).catch(error=>console.error('uWrite: Exportbibliotheken konnten nicht vorgeladen werden.',error));
}

let appLoadingCount = 0;
window.showAppLoading = function(){
  const indicator = document.getElementById('app-loading');
  if(!indicator) return () => {};
  appLoadingCount++;
  indicator.classList.add('visible');
  indicator.setAttribute('aria-hidden', 'false');
  let released = false;
  return () => {
    if(released) return;
    released = true;
    appLoadingCount = Math.max(0, appLoadingCount - 1);
    if(appLoadingCount === 0){
      indicator.classList.remove('visible');
      indicator.setAttribute('aria-hidden', 'true');
    }
  };
};

const textInput = document.getElementById('txt');
const textBar = document.getElementById('text-bar');
const mainContent = document.getElementById('main');
documentModule.publicApi.initializeTextHistoryButtons();
['click','keyup','pointerup','select'].forEach(eventName=>{
  textInput?.addEventListener(eventName,()=>{
    textInput.dataset.selectionTouched='true';
  });
});
textInput?.addEventListener('focus',()=>{
  if(textInput.dataset.historyCommandActive)return;
  textBar.classList.remove('is-minimized');
  textBar.classList.add('is-expanded');
  mainContent.classList.add('is-editing');
});
textInput?.addEventListener('blur',event=>{
  if(textInput.dataset.historyCommandActive)return;
  if(textBar.classList.contains('is-fullscreen')||(event.relatedTarget instanceof Node&&textBar.contains(event.relatedTarget)))return;
  textBar.classList.remove('is-expanded');
  textBar.classList.add('is-minimized');
  mainContent.classList.remove('is-editing');
});

// Load browser-global libraries after all application modules are ready.
async function loadAppVendors(){
  const hideLoading = window.showAppLoading();
  const sources = [
    'https://unpkg.com/lucide@latest/dist/umd/lucide.min.js',
    'https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js',
    'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth-compat.js',
    'https://www.gstatic.com/firebasejs/10.14.1/firebase-database-compat.js'
  ];
  try{
    for(const src of sources){
      try{ await loadScript(src); }
      catch(err){ console.warn('uWrite: Bibliothek konnte nicht geladen werden:', src, err); }
    }
  }finally{
    hideLoading();
  }
}
window.loadAppVendors = loadAppVendors;

function initializeModalTransitions(){
  const modalRoots=document.querySelectorAll('div[id$="-modal"],.welcome-overlay,.guided-tour');
  modalRoots.forEach(modal=>{
    if(modal.id!=='guided-tour') modal.classList.add('app-modal');
    const panel=modal.id==='guided-tour'
      ? document.getElementById('guided-tour-card')
      : modal.firstElementChild;
    panel?.classList.add('app-modal-panel');
  });

  const observer=new MutationObserver(records=>{
    records.forEach(record=>{
      const modal=record.target;
      if(!modal.classList.contains('app-modal')) return;
      const wasOpen=(record.oldValue||'').split(/\s+/).includes('open');
      const isOpen=modal.classList.contains('open');
      if(!wasOpen&&isOpen){
        modal.classList.remove('modal-closing');
        modal.classList.add('modal-entering');
        requestAnimationFrame(()=>requestAnimationFrame(()=>modal.classList.remove('modal-entering')));
      }else if(wasOpen&&!isOpen){
        modal.classList.remove('modal-entering');
        modal.classList.add('modal-closing');
        window.setTimeout(()=>{
          if(!modal.classList.contains('open')){
            modal.classList.remove('modal-closing');
          }
        },modalTransitionDelay);
      }
    });
  });
  observer.observe(document.body,{subtree:true,attributes:true,attributeFilter:['class'],attributeOldValue:true});
}
initializeModalTransitions();


/* ── iOS PWA KEYBOARD AVOIDANCE ───────────────────────────────────────────
   On iOS in standalone mode the layout viewport never shrinks when the
   software keyboard opens, so fixed elements and bottom bars get covered.
   We use visualViewport to measure the exposed height and set --keyboard-h,
   which CSS uses to shrink #shell and shift fixed modals upward.
   This runs ONLY on resize events – not on page load – so it cannot
   trigger the bottom-bar bug (which needs the initial dvh calc to be stable).
   ─────────────────────────────────────────────────────────────────────── */
(function(){
  if(!window.visualViewport) return;
  var vv = window.visualViewport;
  var root = document.documentElement;
  var ticking = false;
  var keyboardWasOpen = false;

  function applyKeyboardHeight(){
    ticking = false;
    // keyboard height = gap between layout viewport bottom and visual viewport bottom
    var kh = Math.max(0, window.innerHeight - vv.offsetTop - vv.height);
    root.style.setProperty('--keyboard-h', kh + 'px');
    if(kh > 80) keyboardWasOpen = true;
    else if(keyboardWasOpen){
      keyboardWasOpen = false;
      if(document.activeElement?.id === 'txt') document.getElementById('txt').blur();
    }
  }

  function schedule(){
    if(!ticking){
      ticking = true;
      requestAnimationFrame(applyKeyboardHeight);
    }
  }

  vv.addEventListener('resize', schedule, { passive: true });
  vv.addEventListener('scroll', schedule, { passive: true });
})();
window.addEventListener('beforeinstallprompt', function(e){
  e.preventDefault();
  window._mwDeferredPrompt = e;
  localStorage.removeItem('mw-app-installed');
});
window.addEventListener('appinstalled', function(){
  window._mwDeferredPrompt = null;
  localStorage.setItem('mw-install-shown','1');
  localStorage.setItem('mw-app-installed','1');
});

'use strict';

// ═══════════════════════════════════════════════════════════
// [!] FIREBASE KONFIGURATION
// Fülle deine Firebase-Projektkonfiguration hier ein.
// Anleitung: Lies die Datei firebase_setup_guide.md
// ═══════════════════════════════════════════════════════════
function stripMarkdown(t){
  return t
    .replace(/^#{1,6}\s+/gm,'')              // ## Heading → Heading (text bleibt)
    .replace(/\*\*\*(.+?)\*\*\*/g,'$1')      // bold+italic → text
    .replace(/\*\*(.+?)\*\*/g,'$1')          // **bold** → text
    .replace(/\*(.+?)\*/g,'$1')              // *italic* → text
    .replace(/___(.+?)___/g,'$1')            // ___bold+italic___ → text
    .replace(/__(.+?)__/g,'$1')              // __bold__ → text
    .replace(/_(.+?)_/g,'$1')               // _italic_ → text
    .replace(/~~(.+?)~~/g,'$1')             // ~~strikethrough~~ → text
    .replace(/```[^\n]*\n([\s\S]*?)```/gm,'$1') // ```code block``` → Inhalt bleibt
    .replace(/`([^`]+)`/g,'$1')                // `inline code` → text (Inhalt bleibt)
    .replace(/^\s*([-*+])\s+/gm,'- ')       // Bullet * / + → "- " (einheitlich)
    .replace(/^(\s*\d+\.)\s+/gm,'$1 ')      // "1." bleibt als "1. " (Nummerierung behalten)
    .replace(/\[([^\]]+)\]\([^)]+\)/g,'$1') // [text](url) → text
    .replace(/^>\s*/gm,'')                  // > Blockquote → Text ohne >
    .replace(/^[-*_]{3,}\s*$/gm,'')         // --- horizontale Linie entfernen
    .replace(/\n{3,}/g,'\n\n')
    .trim();
}

// ═══════════════════════════════════════════════════════════
// TUTORIAL
// ═══════════════════════════════════════════════════════════
const _GUIDED_TOUR_STEPS = [
  {
    selector:'#tab-rec',
    tab:'rec',
    title:'Einrichten',
    text:'Hier richtest du deine persönliche Handschrift ein und kannst jederzeit Buchstaben ergänzen.'
  },
  {
    selector:'#rec-cv',
    tab:'rec',
    title:'Buchstaben zeichnen',
    text:'Zeichne den ausgewählten Buchstaben mit deinem Stift entlang der Hilfslinien. Über „Variante speichern“ sicherst du ihn.'
  },
  {
    selector:'#cgrid',
    tab:'rec',
    title:'Zeichen auswählen',
    text:'Wähle hier den Buchstaben aus, den du aufnehmen oder verbessern möchtest.'
  },
  {
    selector:'#schnellscan-btn',
    mobileSelector:'#mobile-actions > summary',
    tab:'rec',
    title:'Schnellscan',
    text:'Der Schnellscan führt dich nacheinander durch die Zeichen. Auf dem Smartphone findest du ihn im Menü oben rechts.'
  },
  {
    selector:'#tab-doc',
    tab:'doc',
    title:'Dokument',
    text:'Im Dokument schreibst du mit deiner Handschrift. Dieser Bereich ist beim Start direkt geöffnet.'
  },
  {
    selector:'#txt',
    tab:'doc',
    title:'Text eingeben',
    text:'Gib deinen Text hier ein oder füge ihn ein. uWrite rendert ihn automatisch in deiner Handschrift.'
  },
  {
    selector:'.toolbar-paper-trigger',
    tab:'doc',
    title:'Papierart',
    text:'Hier wählst du die Papiervorlage und Papierfarbe, regelst die rote Randlinie und aktivierst die automatische Vorlagenwahl.'
  },
  {
    selector:'.toolbar-format-trigger',
    tab:'doc',
    title:'Seitengröße',
    text:'Hier stellst du Papierformat und Ausrichtung ein, zum Beispiel GoodNotes Standard A4.'
  },
  {
    selector:'.toolbar-document-trigger',
    tab:'doc',
    title:'Dokumenteinstellungen',
    text:'Hier passt du Schrift und Layout an. Erweiterte Seitenränder findest du im Reiter „Erweitert“.'
  },
  {
    selector:'#exp-wrap',
    mobileSelector:'#mobile-actions > summary',
    tab:'doc',
    title:'Exportieren',
    text:'Über Export speicherst du dein Dokument zum Beispiel als PDF. Auf dem Smartphone findest du den Export im Menü oben rechts.'
  },
  {
    selector:'#umate-launcher',
    tab:'doc',
    title:'uMate-Assistent',
    text:'Lade Arbeitsblätter hoch oder stelle Aufgaben. uMate löst sie und trägt Antworten direkt in deine Arbeits- und Heftseiten ein.'
  },
  {
    selector:'#settings-toolbar-btn',
    mobileSelector:'#mobile-actions > summary',
    tab:'doc',
    title:'Konto & Jahrestarife',
    text:'Im Einstellungsbereich verwaltest du dein Konto, siehst deine tägliche und wöchentliche KI-Credit-Nutzung und kannst einen persönlichen Einlösecode aktivieren.'
  }
];
let _guidedTourStep = 0;
let _guidedTourTarget = null;
let _guidedTourTargetWasInert = false;
let _guidedTourStartTab = 'doc';
let _guidedTourBackgroundLocked = false;
let _guidedTourFinishing = false;
let _guidedTourBackgroundStates = [];
let _guidedTourBodyObserver = null;
let _guidedTourPreviousFocus = null;
let _guidedTourLockSurface = null;
let _guidedTourInteractionHandlersBound = false;

function _setGuidedTourBackgroundLocked(locked,surface=null){
  if(locked){
    if(!_guidedTourBackgroundLocked){
      const emptyGlyphTutorial=document.getElementById('empty-glyph-tutorial');
      if(emptyGlyphTutorial?.open) emptyGlyphTutorial.close();
      _guidedTourBackgroundLocked=true;
      _guidedTourLockSurface=surface;
      const lockElement=element=>{
        if(!(element instanceof HTMLElement)||['SCRIPT','STYLE','LINK'].includes(element.tagName)||
            _guidedTourBackgroundStates.some(state=>state.element===element)) return;
        const state={element,wasInert:element.inert};
        _guidedTourBackgroundStates.push(state);
        element.inert=element===_guidedTourLockSurface?state.wasInert:true;
      };
      Array.from(document.body.children).forEach(lockElement);
      _guidedTourBodyObserver=new MutationObserver(records=>{
        records.forEach(record=>record.addedNodes.forEach(lockElement));
      });
      _guidedTourBodyObserver.observe(document.body,{childList:true});
    }else{
      _guidedTourLockSurface=surface;
    }
    _guidedTourBackgroundStates.forEach(({element,wasInert})=>{
      if(element.isConnected) element.inert=element===surface?wasInert:true;
    });
    return;
  }
  if(!_guidedTourBackgroundLocked) return;
  _guidedTourBackgroundLocked=false;
  _guidedTourLockSurface=null;
  _guidedTourBodyObserver?.disconnect();
  _guidedTourBodyObserver=null;
  _guidedTourBackgroundStates.forEach(({element,wasInert})=>{
    if(element.isConnected) element.inert=wasInert;
  });
  _guidedTourBackgroundStates=[];
  window.maybeShowEmptyGlyphTutorial?.();
}

function _guidedTourFocusables(){
  const container=_guidedTourLockSurface?.id==='guided-tour'
    ?document.getElementById('guided-tour-card')
    :_guidedTourLockSurface?.querySelector('.welcome-card');
  if(!container) return [];
  return Array.from(container.querySelectorAll('button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])'))
    .filter(element=>element.getClientRects().length&&!element.inert);
}

function _focusGuidedTour(){
  const primary=_guidedTourLockSurface?.id==='guided-tour'
    ?document.getElementById('guided-tour-next')
    :document.getElementById('welcome-tour-btn');
  const focusables=_guidedTourFocusables();
  (primary&&focusables.includes(primary)?primary:focusables[0]||
    (_guidedTourLockSurface?.id==='guided-tour'?document.getElementById('guided-tour-card'):_guidedTourLockSurface))
    ?.focus({preventScroll:true});
}

function _onGuidedTourFocusin(event){
  if(!_guidedTourLockSurface?.contains(event.target)) _focusGuidedTour();
}

function _bindGuidedTourInteractionHandlers(){
  if(_guidedTourInteractionHandlersBound) return;
  _guidedTourInteractionHandlersBound=true;
  document.addEventListener('keydown',_onGuidedTourKeydown);
  document.addEventListener('focusin',_onGuidedTourFocusin,true);
}

function _unbindGuidedTourInteractionHandlers(){
  if(!_guidedTourInteractionHandlersBound) return;
  _guidedTourInteractionHandlersBound=false;
  document.removeEventListener('keydown',_onGuidedTourKeydown);
  document.removeEventListener('focusin',_onGuidedTourFocusin,true);
}

function _restoreGuidedTourFocus(){
  const previous=_guidedTourPreviousFocus;
  _guidedTourPreviousFocus=null;
  if(previous instanceof HTMLElement&&previous.isConnected&&previous.getClientRects().length&&
      !previous.closest('[inert]')&&(previous.tabIndex>=0||previous.hasAttribute('tabindex'))){
    previous.focus({preventScroll:true});
    return;
  }
  document.getElementById(_guidedTourStartTab==='doc'?'tab-doc':'tab-rec')?.focus({preventScroll:true});
}

function showTutorial(){
  const content=document.getElementById('tut-content');
  const logoSrc=document.querySelector('#app-header .logo-mark')?.src||'./icons/logo-mark.png';
  if(content){
    content.innerHTML=`
      <section class="welcome-promo" style="--welcome-logo:url('${logoSrc}')">
        <div class="welcome-brand">
          <img src="${logoSrc}" alt="">
          <span>uWrite</span>
        </div>
        <div class="welcome-copy welcome-hero-copy">
          <span class="welcome-kicker">Willkommen bei uWrite</span>
          <h2>Deine Handschrift. Dein Tempo.</h2>
          <p>Richte deine persönliche Handschrift einmal ein und verwandle Texte, Arbeitsblätter und Notizen in dein eigenes Schriftbild.</p>
        </div>
        <div class="welcome-benefits">
          <div><i data-lucide="pen-tool"></i><span><strong>Einfach einrichten</strong><small>Zeichen aufnehmen und direkt loslegen</small></span></div>
          <div><i data-lucide="bot"></i><span><strong>Mit uMate lernen</strong><small>Arbeitsblätter lösen und besser verstehen</small></span></div>
          <div><i data-lucide="cloud-sync"></i><span><strong>Geräteübergreifend</strong><small>Mit einem Konto alles synchron halten</small></span></div>
        </div>
        <div class="welcome-illustration" aria-hidden="true">
          <div class="welcome-illustration-page">
            <span></span><span></span><span></span>
            <i data-lucide="pen-line"></i>
          </div>
        </div>
      </section>
      <section class="welcome-actions">
        <div class="welcome-action-heading">
          <span class="welcome-kicker">Loslegen</span>
          <h3>Konto verbinden</h3>
          <p>Synchronisiere deine Handschrift und Einstellungen auf allen deinen Geräten.</p>
        </div>
        <button class="welcome-account-btn" onclick="welcomeSignIn()"><i data-lucide="cloud-sync" aria-hidden="true"></i>Konto verbinden</button>
        <div class="welcome-tour-option">
          <div class="welcome-tour-icon" aria-hidden="true"><i data-lucide="compass"></i></div>
          <div class="welcome-tour-copy">
            <strong>Alles entdecken</strong>
            <p>Starte eine kurze geführte Tour durch uWrite und sieh dir die wichtigsten Funktionen in Aktion an.</p>
          </div>
          <button id="welcome-tour-btn" class="welcome-tour-btn" type="button" onclick="tutNext()">
            Kurzführung starten
            <i data-lucide="arrow-right" aria-hidden="true"></i>
          </button>
        </div>
        <div class="welcome-transfer-note">
          <div class="welcome-transfer-brands" aria-label="MagicWrite zu uWrite">
            <img src="../icons/magicwrite-logo.png" alt="" aria-hidden="true">
            <span>MagicWrite</span>
            <i data-lucide="arrow-right" aria-hidden="true"></i>
            <strong>uWrite</strong>
          </div>
          <strong>Schon bei MagicWrite?</strong>
          <p>Übertrage deine Daten direkt nach der Anmeldung zu uWrite.</p>
          <button class="welcome-transfer-btn" type="button" onclick="welcomeMagicWriteTransfer()"><i data-lucide="arrow-right-left" aria-hidden="true"></i>MagicWrite-Daten übertragen</button>
        </div>
        <button class="welcome-skip-link" type="button" onclick="tutSkip()">Überspringen</button>
      </section>
    `;
  }
  if(window.lucide) lucide.createIcons();
  const m = document.getElementById('tutorial-modal');
  if(m){
    if(!_guidedTourBackgroundLocked){
      _guidedTourPreviousFocus=document.activeElement;
      _guidedTourStartTab=document.getElementById('tab-doc')?.classList.contains('on')?'doc':'rec';
    }
    _setGuidedTourBackgroundLocked(true,m);
    _bindGuidedTourInteractionHandlers();
    m.classList.add('open');
    if(window.lucide) lucide.createIcons();
    _focusGuidedTour();
    requestAnimationFrame(_focusGuidedTour);
    window.setTimeout(()=>{
      if(_guidedTourLockSurface===m&&!_guidedTourFinishing&&!m.contains(document.activeElement)){
        _focusGuidedTour();
      }
    },modalTransitionDelay);
  }
}

function _findGuidedTourTarget(step){
  const selectors=window.matchMedia('(max-width:760px)').matches&&step.mobileSelector
    ?[step.mobileSelector,step.selector]
    :[step.selector,step.mobileSelector];
  for(const selector of selectors){
    if(!selector) continue;
    const target=document.querySelector(selector);
    if(target&&target.getClientRects().length) return target;
  }
  return null;
}

function _setGuidedTourTarget(target){
  if(_guidedTourTarget){
    _guidedTourTarget.inert=_guidedTourTargetWasInert;
    _guidedTourTarget.removeAttribute('data-guided-tour-target');
    _guidedTourTarget.style.removeProperty('filter');
  }
  _guidedTourTarget=target;
  _guidedTourTargetWasInert=Boolean(target?.inert);
  if(target) target.inert=true;
  if(target){
    target.setAttribute('data-guided-tour-target','true');
    target.style.filter='none';
  }
}

function _positionGuidedTour(){
  if(!_guidedTourTarget) return;
  const spotlight=document.getElementById('guided-tour-spotlight');
  const card=document.getElementById('guided-tour-card');
  if(!spotlight||!card) return;
  let rect;
  try{
    rect=_guidedTourTarget.getBoundingClientRect();
  }catch(error){
    finishGuidedTour();
    return;
  }
  if(!rect.width||!rect.height) return;
  const padding=6;
  const spotLeft=Math.max(0,rect.left-padding);
  const spotTop=Math.max(0,rect.top-padding);
  spotlight.style.left=spotLeft+'px';
  spotlight.style.top=spotTop+'px';
  spotlight.style.width=Math.min(window.innerWidth-spotLeft,rect.right+padding-spotLeft)+'px';
  spotlight.style.height=Math.min(window.innerHeight-spotTop,rect.bottom+padding-spotTop)+'px';
  spotlight.style.borderRadius=getComputedStyle(_guidedTourTarget).borderRadius||'10px';

  const cardRect=card.getBoundingClientRect();
  const margin=10,gap=12;
  const rightSpace=window.innerWidth-rect.right-gap-margin;
  const leftSpace=rect.left-gap-margin;
  let left;
  let top;
  if(window.innerWidth<=600){
    left=Math.max(margin,(window.innerWidth-Math.min(cardRect.width,window.innerWidth-margin*2))/2);
    top=Math.max(margin,Math.min(window.innerHeight-cardRect.height-margin,rect.top+(rect.height-cardRect.height)/2));
  }else if(rightSpace>=cardRect.width){
    left=rect.right+gap;
    top=Math.max(margin,Math.min(window.innerHeight-cardRect.height-margin,rect.top+(rect.height-cardRect.height)/2));
  }else if(leftSpace>=cardRect.width){
    left=rect.left-gap-cardRect.width;
    top=Math.max(margin,Math.min(window.innerHeight-cardRect.height-margin,rect.top+(rect.height-cardRect.height)/2));
  }else{
    left=Math.max(margin,Math.min(window.innerWidth-cardRect.width-margin,(window.innerWidth-cardRect.width)/2));
    const belowSpace=window.innerHeight-rect.bottom-gap-margin;
    const aboveSpace=rect.top-gap-margin;
    if(belowSpace>=cardRect.height) top=rect.bottom+gap;
    else if(aboveSpace>=cardRect.height) top=rect.top-gap-cardRect.height;
    else top=belowSpace>=aboveSpace
      ?window.innerHeight-cardRect.height-margin
      :margin;
  }
  card.style.left=left+'px';
  card.style.top=top+'px';
}

function _scheduleGuidedTourPosition(){
  requestAnimationFrame(_positionGuidedTour);
}

function _onGuidedTourKeydown(event){
  if(!_guidedTourBackgroundLocked) return;
  if(_guidedTourFinishing){
    if(event.key==='Tab') event.preventDefault();
    return;
  }
  const isGuidedTour=_guidedTourLockSurface?.id==='guided-tour';
  const container=isGuidedTour
    ?document.getElementById('guided-tour-card')
    :_guidedTourLockSurface?.querySelector('.welcome-card');
  if(event.key==='Tab'){
    const focusables=_guidedTourFocusables();
    if(!focusables.length){
      event.preventDefault();
      container?.focus({preventScroll:true});
      return;
    }
    const first=focusables[0];
    const last=focusables[focusables.length-1];
    if(event.shiftKey&&(document.activeElement===first||document.activeElement===container||!container?.contains(document.activeElement))){
      event.preventDefault();
      last.focus({preventScroll:true});
    }else if(!event.shiftKey&&(document.activeElement===last||document.activeElement===container||!container?.contains(document.activeElement))){
      event.preventDefault();
      first.focus({preventScroll:true});
    }
    return;
  }
  if(event.key==='Escape'){
    event.preventDefault();
    if(isGuidedTour) finishGuidedTour();
    return;
  }
  if(isGuidedTour&&event.key==='ArrowRight'){event.preventDefault();guidedTourNext();}
  if(isGuidedTour&&event.key==='ArrowLeft'){event.preventDefault();guidedTourPrev();}
}

function startGuidedTour(){
  const modal=document.getElementById('tutorial-modal');
  const tour=document.getElementById('guided-tour');
  if(!tour||(_guidedTourBackgroundLocked&&_guidedTourLockSurface!==modal)) return;
  const settingsModal=document.getElementById('settings-modal');
  const loginModal=document.getElementById('login-modal');
  const sourceModalOpen=[modal,settingsModal,loginModal].some(item=>item?.classList.contains('open'));
  if(!_guidedTourBackgroundLocked&&!_guidedTourPreviousFocus) _guidedTourPreviousFocus=document.activeElement;
  if(modal) modal.classList.remove('open');
  window.closeSettings?.();
  loginModal?.classList.remove('open');
  if(sourceModalOpen){
    window.setTimeout(startGuidedTour,modalTransitionDelay+40);
    return;
  }
  _guidedTourStartTab=document.getElementById('tab-doc')?.classList.contains('on')?'doc':'rec';
  _guidedTourStep=0;
  tour.hidden=false;
  tour.classList.add('open');
  _setGuidedTourBackgroundLocked(true,tour);
  window.addEventListener('resize',_scheduleGuidedTourPosition);
  window.addEventListener('scroll',_scheduleGuidedTourPosition,true);
  _bindGuidedTourInteractionHandlers();
  _renderGuidedTourStep();
  _positionGuidedTour();
  _focusGuidedTour();
}

function _renderGuidedTourStep(){
  const step=_GUIDED_TOUR_STEPS[_guidedTourStep];
  const onDoc=document.getElementById('tab-doc')?.classList.contains('on');
  if((step.tab==='doc')!==onDoc && typeof switchTab==='function') switchTab(step.tab);
  const target=_findGuidedTourTarget(step);
  if(!target){
    console.error('uWrite: Kurzführungsziel nicht gefunden:',step.selector);
    showToast('Die Kurzführung kann an dieser Stelle nicht fortgesetzt werden.');
    finishGuidedTour();
    return;
  }
  _setGuidedTourTarget(target);
  document.getElementById('guided-tour-title').textContent=step.title;
  document.getElementById('guided-tour-text').textContent=step.text;
  document.getElementById('guided-tour-count').textContent=`Schritt ${_guidedTourStep+1} von ${_GUIDED_TOUR_STEPS.length}`;
  document.getElementById('guided-tour-prev').disabled=_guidedTourStep===0;
  document.getElementById('guided-tour-next').textContent=_guidedTourStep===_GUIDED_TOUR_STEPS.length-1?'Fertig':'Weiter';
  if(typeof target.scrollIntoView==='function'){
    const isPwaHeaderTarget=document.documentElement.classList.contains('pwa-standalone')&&
      Boolean(target.closest('#app-header'));
    const reduceMotion=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({behavior:isPwaHeaderTarget||reduceMotion?'auto':'smooth',block:'nearest',inline:'nearest'});
  }
  requestAnimationFrame(()=>requestAnimationFrame(_scheduleGuidedTourPosition));
}

function guidedTourNext(){
  if(_guidedTourStep<_GUIDED_TOUR_STEPS.length-1){
    _guidedTourStep++;
    _renderGuidedTourStep();
  }else finishGuidedTour();
}

function guidedTourPrev(){
  if(_guidedTourStep>0){
    _guidedTourStep--;
    _renderGuidedTourStep();
  }
}

function finishGuidedTour(){
  if(_guidedTourFinishing) return;
  _guidedTourFinishing=true;
  localStorage.setItem('mw-tutorial-done','1');
  const tour=document.getElementById('guided-tour');
  if(tour){
    tour.classList.remove('open');
  }
  _setGuidedTourTarget(null);
  window.removeEventListener('resize',_scheduleGuidedTourPosition);
  window.removeEventListener('scroll',_scheduleGuidedTourPosition,true);
  switchTab(_guidedTourStartTab);
  localStorage.setItem('mw-tutorial-done','1');
  const completeFinish=()=>{
    if(tour&&!tour.classList.contains('open')) tour.hidden=true;
    _unbindGuidedTourInteractionHandlers();
    _setGuidedTourBackgroundLocked(false);
    _guidedTourFinishing=false;
    _restoreGuidedTourFocus();
    window.showInstallNudge?.();
    window.maybeShowRealisticWritePrompt?.();
  };
  if(document.documentElement.classList.contains('pwa-standalone')) completeFinish();
  else window.setTimeout(completeFinish,modalTransitionDelay);
}

function tutNext(){
  startGuidedTour();
}
function tutSkip(){
  const m = document.getElementById('tutorial-modal');
  if(_guidedTourFinishing||(_guidedTourBackgroundLocked&&_guidedTourLockSurface!==m)) return;
  if(m) m.classList.remove('open');
  if(!localStorage.getItem('mw-tutorial-dismissed')){
    localStorage.setItem('mw-tutorial-dismissed','1');
  }else{
    localStorage.setItem('mw-tutorial-declined','1');
  }
  _guidedTourFinishing=true;
  window.setTimeout(()=>{
    _unbindGuidedTourInteractionHandlers();
    _setGuidedTourBackgroundLocked(false);
    _guidedTourFinishing=false;
    _restoreGuidedTourFocus();
    window.showInstallNudge?.();
    window.maybeShowRealisticWritePrompt?.();
  },modalTransitionDelay);
}

function completeWelcomeAfterSignIn(){
  localStorage.setItem('mw-tutorial-done','1');
  window.maybeShowEmptyGlyphTutorial?.();
  window.maybeShowRealisticWritePrompt?.();
}

function restartGuidedTour(){
  localStorage.removeItem('mw-tutorial-declined');
  localStorage.removeItem('mw-tutorial-done');
  startGuidedTour();
}

function welcomeSignIn(){
  const m = document.getElementById('tutorial-modal');
  if(_guidedTourFinishing||(_guidedTourBackgroundLocked&&_guidedTourLockSurface!==m)) return;
  if(m) m.classList.remove('open');
  _guidedTourFinishing=true;
  window.setTimeout(()=>{
    _unbindGuidedTourInteractionHandlers();
    _setGuidedTourBackgroundLocked(false);
    _guidedTourFinishing=false;
    _guidedTourPreviousFocus=null;
    openLoginModal();
  }, modalTransitionDelay);
}

function welcomeMagicWriteTransfer(){
  const m=document.getElementById('tutorial-modal');
  if(_guidedTourFinishing||(_guidedTourBackgroundLocked&&_guidedTourLockSurface!==m)) return;
  if(m) m.classList.remove('open');
  _guidedTourFinishing=true;
  window.setTimeout(()=>{
    _unbindGuidedTourInteractionHandlers();
    _setGuidedTourBackgroundLocked(false);
    _guidedTourFinishing=false;
    _guidedTourPreviousFocus=null;
    window.openMagicWriteMigration?.();
  },modalTransitionDelay);
}

// ═══════════════════════════════════════════════════════════
// INIT
// ═══════════════════════════════════════════════════════════
(async()=>{
  await loadAppVendors();
  document.addEventListener('click',e=>{
    const mobileActions=document.getElementById('mobile-actions');
    if(mobileActions?.open&&!mobileActions.contains(e.target)) mobileActions.open=false;
  });
  startRenderLoop();
  initTheme();
  ensurePages(1);
  buildGrid();
  refreshChar();
  document.querySelectorAll('input[type=range]').forEach(syncPct);
  loadSettings();
  loadStrokePresets();
  // Apply page dimensions and snap line spacing (for first-visit users who have no
  // saved cookie these are not applied inside loadSettings — do it explicitly here).
  _applyPageDimensions();
  updateFmtToolbarLabel();
  _snapTextToFormatGrid();
  renderCustomColors();
  requestAnimationFrame(fitPageToView);

  // Start in the document workspace; the inspector restores its saved state there.
  switchTab('doc');

  const inspector=document.getElementById('panel-right');
  if(inspector) inspector.addEventListener('click',event=>{
    if(event.target.closest('.cc')&&window.matchMedia('(max-width:760px)').matches&&!inspector.classList.contains('collapsed')) toggleRightPanel();
  });

  // Text — restore and trigger a render; after the first render frame, jump to saved page
  const _savedTxt=localStorage.getItem('mw-txt');
  if(_savedTxt){
    document.getElementById('txt').value=_savedTxt;
    schedTextRender();
    // Give the render loop time to process and create all pages, then jump
    const _savedPg=parseInt(localStorage.getItem('mw-page')||'0',10)||0;
    if(_savedPg>0) setTimeout(()=>jumpToPage(_savedPg), 150);
  }

  // ── PINCH-TO-ZOOM (touch) ─────────────────────────────
  (function(){
    let initDist=0,initZoom=1;
    function dist(ts){const dx=ts[0].clientX-ts[1].clientX,dy=ts[0].clientY-ts[1].clientY;return Math.sqrt(dx*dx+dy*dy);}
    const el=document.getElementById('doc-scroll');
    el.addEventListener('touchstart',e=>{
      if(e.touches.length===2){e.preventDefault();initDist=dist(e.touches);initZoom=currentZoom;}
    },{passive:false});
    el.addEventListener('touchmove',e=>{
      if(e.touches.length===2){
        e.preventDefault();
        const d=dist(e.touches);
        currentZoom=Math.round(Math.max(0.15,Math.min(4.0,initZoom*(d/initDist)))*100)/100;
        _applyZoom();
      }
    },{passive:false});
  })();

  loadCustomChars();
  const ci=document.getElementById('custom-input');
  if(ci) ci.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();addCustomChar();}});
  loadUnknownPref();
  textInput.addEventListener('input',schedUnknownCheck);
  textInput.addEventListener('input',()=>{
    localStorage.setItem('mw-txt',document.getElementById('txt').value);
  });
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&document.getElementById('text-bar').classList.contains('is-fullscreen')){
      toggleTextFullscreen(false);
    }
  });

  document.getElementById('txt').addEventListener('paste',e=>{
    const raw=e.clipboardData.getData('text/plain');
    const clean=stripMarkdown(raw);
    if(clean!==raw){
      e.preventDefault();
      const ta=e.target;
      const s=ta.selectionStart, en=ta.selectionEnd;
      if(!document.execCommand('insertText',false,clean)){
        ta.value=ta.value.slice(0,s)+clean+ta.value.slice(en);
        ta.selectionStart=ta.selectionEnd=s+clean.length;
        ta.dispatchEvent(new Event('input',{bubbles:true}));
      }
      localStorage.setItem('mw-txt',ta.value);
      schedTextRender();
      showToast('Markdown-Formatierung wurde entfernt ✓');
    }
  });

  // Load saved profile silently on startup
  try{await loadProfile();}catch(e){}

  // Show one welcome dialog on first launch; setup prompts remain optional.
  const _tutDone = localStorage.getItem('mw-tutorial-done');
  const _tutDismissed = localStorage.getItem('mw-tutorial-dismissed');
  const _tutDeclined = localStorage.getItem('mw-tutorial-declined');
  if(!_tutDone && !_tutDeclined){
    setTimeout(showTutorial, 600);
  }

  // Initialize Lucide icons
  if(window.lucide) lucide.createIcons();

  updateProg();
  const exTot=document.getElementById('ex-total');
  if(exTot) exTot.textContent=CHARS.length;

  // ── Firebase init (after local data loaded) ──
  window.hideMagicWriteTransferProgress?.();
  initFirebase();
})();

// ── PWA INSTALL MODAL ─────────────────────────────────────────────────────────
(function(){
  // Never show when already running as installed PWA
  var isStandalone =
    (navigator.standalone === true) ||
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches;
  if(isStandalone) return;

  // iOS detection: iPhone / iPod / iPad (including iPadOS 13+ that reports Macintosh)
  var ua = navigator.userAgent;
  var isIOSPhone = /iP(hone|od)/i.test(ua);
  var isIPad = /iPad/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
  var isIOS = isIOSPhone || isIPad;
  var isAndroid = /Android/i.test(ua);
  var supportsPwaInstall = isIOS || (isAndroid &&
    ('onbeforeinstallprompt' in window || !!window._mwDeferredPrompt));
  var settingsPwaLink=document.getElementById('settings-pwa-link');
  if(settingsPwaLink) settingsPwaLink.hidden=!supportsPwaInstall || localStorage.getItem('mw-app-installed')==='1';
  if(!supportsPwaInstall) return;

  // IDs of higher-priority modals that must not be obscured
  var PRIORITY_MODALS = ['limit-modal','login-modal','merge-modal','tutorial-modal','guided-tour',
                         'reauth-modal','verify-required-modal','empty-glyph-tutorial','settings-modal'];

  function isHighPriorityModalOpen(){
    return PRIORITY_MODALS.some(function(id){
      var el = document.getElementById(id);
      return el && (el.open || el.classList.contains('open') ||
        (id==='guided-tour'&&!el.hidden));
    });
  }

  function openInstallModal(force=false){
    if(!force&&localStorage.getItem('mw-install-shown')) return;
    var modal=document.getElementById('pwa-install-modal');
    if(modal?.classList.contains('open')) return;
    var welcomeCompleted=['mw-tutorial-done','mw-tutorial-dismissed','mw-tutorial-declined']
      .some(function(key){return localStorage.getItem(key)==='1';});
    if(isHighPriorityModalOpen() || !welcomeCompleted){
      window._installPromptPending = true;
      return;
    }
    var iosPanel    = document.getElementById('pwa-ios-panel');
    var promptPanel = document.getElementById('pwa-prompt-panel');
    if(!modal) return;
    window._installPromptPending = false;
    modal.classList.toggle('ios-install-tip', isIOS);
    modal.classList.toggle('ios-install-phone', isIOSPhone);
    modal.classList.toggle('ios-install-ipad', isIPad);
    if(isIOS){
      if(iosPanel)    iosPanel.style.display    = 'block';
      if(promptPanel) promptPanel.style.display = 'none';
      var phoneInstructions=document.getElementById('pwa-ios-phone-instructions');
      var ipadInstructions=document.getElementById('pwa-ios-ipad-instructions');
      if(phoneInstructions) phoneInstructions.hidden=!isIOSPhone;
      if(ipadInstructions) ipadInstructions.hidden=!isIPad;
    } else {
      if(iosPanel)    iosPanel.style.display    = 'none';
      if(promptPanel) promptPanel.style.display = 'block';
    }
    modal.classList.add('open');
  }
  window.showInstallNudge = openInstallModal;
  window.addEventListener('appinstalled',function(){
    if(settingsPwaLink) settingsPwaLink.hidden=true;
  });

  window.dismissInstallModal = function(){
    var modal = document.getElementById('pwa-install-modal');
    if(modal) modal.classList.remove('open');
    window._installPromptPending = false;
    localStorage.setItem('mw-install-shown', '1');
  };

  window.doInstallPWA = async function(){
    // _mwDeferredPrompt is set by the early <head> listener
    var prompt = window._mwDeferredPrompt;
    if(!prompt){ dismissInstallModal(); return; }
    try{
      await prompt.prompt();
      await prompt.userChoice;
    }catch(e){}
    window._mwDeferredPrompt = null;
    dismissInstallModal();
  };

  // Backdrop click dismisses
  document.addEventListener('click', function(e){
    var modal = document.getElementById('pwa-install-modal');
    if(modal && modal.classList.contains('open') && e.target === modal){
      dismissInstallModal();
    }
  });

  // Keep the manual settings option available after the automatic prompt was dismissed.
  if(localStorage.getItem('mw-install-shown')) return;

  // Show logic
  if(isIOS){
    // iOS: show after the welcome prompt closes, or after paint on later visits.
    if(document.readyState==='complete') setTimeout(openInstallModal, 1400);
    else window.addEventListener('load', function(){ setTimeout(openInstallModal, 1400); }, {once:true});
  } else if(isAndroid) {
    // Android: show only if the browser signals installability.
    // The early <head> listener may have already captured the event, so
    // we check both the stored prompt and a future event.
    function scheduleShow(){
      setTimeout(openInstallModal, 1400);
    }
    if(window._mwDeferredPrompt){
      // Event already fired before this script ran — show after load
      if(document.readyState === 'complete'){ scheduleShow(); }
      else { window.addEventListener('load', scheduleShow); }
    } else {
      // Event hasn't fired yet — wait for it
      window.addEventListener('beforeinstallprompt', scheduleShow);
    }
  }
})();

window.addCustomChar = addCustomChar;
window.checkVerificationAndLoad = checkVerificationAndLoad;
window.checkVerificationStatus = checkVerificationStatus;
window.clearDoc = clearDoc;
window.clearRec = clearRec;
window.closeExportMenu = closeExportMenu;
window.closeExpress = closeExpress;
window.closeFormatPicker = closeFormatPicker;
window.closeImportModal = closeImportModal;
window.closeLoginModal = closeLoginModal;
window.closePageExportModal = closePageExportModal;
window.closeReauthModal = closeReauthModal;
window.closeSettings = closeSettings;
window.closeUserMenu = closeUserMenu;
window.completeWelcomeAfterSignIn = completeWelcomeAfterSignIn;
window.confirmCustomColor = confirmCustomColor;
window.confirmDeleteAll = confirmDeleteAll;
window.confirmPageFormat = confirmPageFormat;
window.deleteAccount = deleteAccount;
window.doChangePassword = doChangePassword;
window.doImport = doImport;
window.exBack = exBack;
window.exErase = exErase;
window.exJumpTo = exJumpTo;
window.exSaveNow = exSaveNow;
window.exSetDelay = exSetDelay;
window.exSkip = exSkip;
window.exportGlyphs = exportGlyphs;
window.exportGoodNotesInk = goodnotesExport.publicApi.exportGoodNotesInk;
window.exportPDF = exportPDF;
window.exportPNG = exportPNG;
window.goPage = goPage;
window.handleAuthBtn = handleAuthBtn;
window.handleUnknown = handleUnknown;
window.lmTogglePw = lmTogglePw;
window.loadDemo = loadDemo;
window.loginScreen = loginScreen;
window.mergeCombine = mergeCombine;
window.mergeUseCloud = mergeUseCloud;
window.nextChar = nextChar;
window.openExpress = openExpress;
window.openFormatPicker = openFormatPicker;
window.openLoginModal = openLoginModal;
window.welcomeSignIn = welcomeSignIn;
window.welcomeMagicWriteTransfer = welcomeMagicWriteTransfer;
window.openPageExportModal = openPageExportModal;
window.openSettings = openSettings;
window.prevChar = prevChar;
window.reauthAndDelete = reauthAndDelete;
window.registerWithEmail = registerWithEmail;
window.resendVerificationEmail = resendVerificationEmail;
window.resendVerificationEmailModal = resendVerificationEmailModal;
window.resetAllLayout = resetAllLayout;
window.resetMarginToFormatDefault = resetMarginToFormatDefault;
window.resetSlider = resetSlider;
window.saveStroke = saveStroke;
window.schedRender = schedRender;
window.selectAllImport = selectAllImport;
window.selectNonExistingImport = selectNonExistingImport;
window.sendPasswordReset = sendPasswordReset;
window.setFingerDraw = setFingerDraw;
window.setFmtOri = setFmtOri;
window.setLin = setLin;
window.setPageColor = setPageColor;
window.setTheme = setTheme;
window.signInWithEmail = signInWithEmail;
window.signInWithGoogle = signInWithGoogle;
window.signOutUser = signOutUser;
window.switchTab = switchTab;
window.toggleCustomColPopup = toggleCustomColPopup;
window.toggleExportMenu = toggleExportMenu;
window.togglePwChangeForm = togglePwChangeForm;
window.toggleRightPanel = toggleRightPanel;
window.guidedTourNext = guidedTourNext;
window.guidedTourPrev = guidedTourPrev;
window.finishGuidedTour = finishGuidedTour;
window.tutNext = tutNext;
window.tutSkip = tutSkip;
window.restartGuidedTour = restartGuidedTour;
window.zoomFit = zoomFit;
window.zoomIn = zoomIn;
window.zoomOut = zoomOut;
