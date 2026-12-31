// Firebase configuration, shared sync state, merge and synchronization workflow.
import {getPenState,mmToStrokeFactor,penStateFromLegacy,savePenState,setPenState} from './pens.js';
import {decodeGlyphKey,decodeGlyphVariants,encodeGlyphKey,encodeGlyphVariants} from './firebase-glyph-codec.js';

const FIREBASE_CONFIG = {
  apiKey:            "AIzaSyDjoNY7YxDznz1CyfiInMhQuYRXsLjoyHE",
  authDomain:        "uwrite0.firebaseapp.com",
  databaseURL:       "https://uwrite0-default-rtdb.europe-west1.firebasedatabase.app",
  projectId:         "uwrite0",
  storageBucket:     "uwrite0.firebasestorage.app",
  messagingSenderId: "995890078813",
  appId:             "1:995890078813:web:00aab58f69cea4e7fd59b4"
};

const LEGACY_FIREBASE_CONFIG = {
  apiKey:            "AIzaSyCNSqWcnTM3e8FWmQNES-u4cKWc8E8lrE8",
  authDomain:        "magicwrite-a3d87.firebaseapp.com",
  databaseURL:       "https://magicwrite-a3d87-default-rtdb.europe-west1.firebasedatabase.app",
  projectId:         "magicwrite-a3d87",
  storageBucket:     "magicwrite-a3d87.firebasestorage.app",
  messagingSenderId: "903002520714",
  appId:             "1:903002520714:web:33dede8b65f9d12fe00173"
};

const PROFILE_SYNC_ENDPOINT = `${(window.UMATE_WORKER_URL || 'https://umate-api.canmatteo.workers.dev/').replace(/\/+$/,'')}/profile/sync`;

// ── GLYPH LIMIT ─────────────────────────────────────────────
// Retain the existing per-profile cap while compacting each variant losslessly.
const MAX_GLYPH_BYTES = 524288; // 512 KiB

// A timestamp cache lets the app fetch only glyph records changed since its last sync.
const _GLYPH_TS_KEY = 'mw-glyph-ts';

// ── FIREBASE DIRTY FLAGS (only sync what changed) ───────────
function readDirtyGlyphKeys(){
  try{
    const keys=JSON.parse(localStorage.getItem('mw-glyph-dirty-keys')||'[]');
    return new Set(Array.isArray(keys)?keys.filter(key=>typeof key==='string'&&key.length>0):[]);
  }catch(error){
    console.warn('Firebase: Lokale Änderungsmarkierungen konnten nicht gelesen werden.',error);
    return new Set();
  }
}

const _dirtyGlyphKeys = readDirtyGlyphKeys();
const _dirty = {
  glyphs:      localStorage.getItem('mw-glyphs-dirty') !== '0' || _dirtyGlyphKeys.size>0,
  settings:    true,
  customChars: true,
  prefs:       true
};
// ═══════════════════════════════════════════════════════════

const SESSION_ID = Math.random().toString(36).slice(2) + Date.now().toString(36);

let fbApp = null, fbAuth = null, fbDb = null, fbUser = null;
let fbListener = null;
let fbListenerUid = null;
let syncTimer = null;
let _manualEditTimer  = null; // 10-s debounce for manual Einrichten-tab changes
let _glyphSyncTimer = null; // separate debounce for glyph-only cloud syncs
let _firebasePushPromise = null;
let fbReady = false;

// ── FIREBASE LOAD ──────────────────────────────────────────
let _pendingFirebaseData = null;

function persistDirtyGlyphKeys(){
  try{
    localStorage.setItem('mw-glyph-dirty-keys',JSON.stringify([..._dirtyGlyphKeys]));
  }catch(error){
    console.warn('Firebase: Ausstehende Zeichen-Änderungen konnten nicht lokal gespeichert werden.',error);
  }
}

function markGlyphChanges(characters){
  const keys=Array.isArray(characters)?characters:typeof characters==='string'?[characters]:Object.keys(store.g||{});
  keys.forEach(character=>{
    if(typeof character==='string'&&character.length) _dirtyGlyphKeys.add(character);
  });
  _dirty.glyphs=_dirtyGlyphKeys.size>0;
  localStorage.setItem('mw-glyphs-dirty',_dirty.glyphs?'1':'0');
  persistDirtyGlyphKeys();
  window.dispatchEvent(new CustomEvent('uwrite-local-glyph-change'));
}

function clearDirtyGlyphChanges(characters){
  characters.forEach(character=>_dirtyGlyphKeys.delete(character));
  _dirty.glyphs=_dirtyGlyphKeys.size>0;
  localStorage.setItem('mw-glyphs-dirty',_dirty.glyphs?'1':'0');
  persistDirtyGlyphKeys();
}

function glyphTimestampKey(uid){
  return `${_GLYPH_TS_KEY}:${uid}`;
}

function glyphRevisionKey(uid){
  return `mw-glyph-rev:${uid}`;
}

async function getProfileSyncRequest(uid,payload){
  const serialized=JSON.stringify(payload);
  let payloadHash='';
  try{
    const digest=await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(serialized));
    payloadHash=[...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
  }catch(error){
    console.warn('Firebase: Eine wiederholte Synchronisierung kann nicht dedupliziert werden.',error);
  }
  const storageKey=`mw-profile-sync-request:${uid}`;
  if(payloadHash){
    try{
      const saved=JSON.parse(localStorage.getItem(storageKey)||'null');
      if(saved?.hash===payloadHash&&typeof saved.id==='string') {
        return {requestId:saved.id,body:JSON.stringify({requestId:saved.id,...payload}),storageKey};
      }
    }catch(error){
      console.warn('Firebase: Eine ausstehende Synchronisierungs-ID konnte nicht gelesen werden.',error);
    }
  }
  const requestId=globalThis.crypto?.randomUUID?.()||
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  if(payloadHash){
    try{ localStorage.setItem(storageKey,JSON.stringify({id:requestId,hash:payloadHash})); }
    catch(error){ console.warn('Firebase: Eine Synchronisierungs-ID konnte nicht lokal gespeichert werden.',error); }
  }
  return {requestId,body:JSON.stringify({requestId,...payload}),storageKey};
}

function clearProfileSyncRequest(storageKey,requestId){
  try{
    const saved=JSON.parse(localStorage.getItem(storageKey)||'null');
    if(saved?.id===requestId) localStorage.removeItem(storageKey);
  }catch(error){
    console.warn('Firebase: Eine abgeschlossene Synchronisierungs-ID konnte nicht entfernt werden.',error);
  }
}

function compactGlyphSnapshot(snapshot){
  const glyphs={};
  snapshot.forEach(child=>{
    const character=decodeGlyphKey(child.key);
    const record=child.val();
    if(!record||!Number.isFinite(record.r)) return;
    if(record.x===true) delete glyphs[character];
    else glyphs[character]=decodeGlyphVariants(record.d);
  });
  return glyphs;
}

function applyGlyphDelta(snapshot,uid){
  let changed=false;
  let maxTimestamp=Number(localStorage.getItem(glyphTimestampKey(uid))||0);
  snapshot.forEach(child=>{
    const character=decodeGlyphKey(child.key);
    const record=child.val();
    if(!record||!Number.isFinite(record.r)) return;
    maxTimestamp=Math.max(maxTimestamp,record.r);
    if(_dirtyGlyphKeys.has(character)) return;
    if(record.x===true){
      if(Object.hasOwn(store.g,character)){
        delete store.g[character];
        store.revision++;
        changed=true;
      }
      return;
    }
    const variants=decodeGlyphVariants(record.d);
    if(JSON.stringify(store.g[character]||null)===JSON.stringify(variants)) return;
    store.g[character]=variants;
    store.revision++;
    changed=true;
  });
  if(maxTimestamp) localStorage.setItem(glyphTimestampKey(uid),String(maxTimestamp));
  if(changed){
    buildGrid();refreshChar();updateProg();schedRender();
    openDB().then(()=>{
      db.transaction('profiles','readwrite')
        .objectStore('profiles')
        .put({name:'default',g:store.toJSON(),ts:Date.now()});
    }).catch(error=>console.error('Firebase: Geänderte Zeichen konnten nicht lokal gespeichert werden.',error));
  }
  return changed;
}

function pendingUnknownPreference(uid){
  for(const key of getUnknownPrefPendingKeys(uid)){
    const raw=localStorage.getItem(key);
    if(!raw) continue;
    try{
      const entry=JSON.parse(raw);
      if(['ask','ignore','scan'].includes(entry.value)) return entry.value;
    }catch(error){ console.warn('Firebase: Gespeicherte Zeichen-Einstellung ist ungültig.',error); }
  }
  return null;
}

async function loadFromFirebase(){
  if(!fbUser || !fbDb) return;
  // Guard: email/password users must verify email before DB access
  const _isEmailUser = fbUser.providerData.some(p => p.providerId === 'password');
  if(_isEmailUser && !fbUser.emailVerified){
    setSyncStatus('idle');
    openVerifyRequiredModal();
    return;
  }
  setSyncStatus('syncing');
  const hideLoading = window.showAppLoading?.();
  const timeoutMs = 12000;
  const uid = fbUser.uid;
  const userRef = fbDb.ref(`users/${uid}`);
  let profileLoadSucceeded=false;
  if(_dirty.glyphs&&!_dirtyGlyphKeys.size&&store.count()) markGlyphChanges(Object.keys(store.g||{}));
  window.isRealisticWritePromptDismissed?.(uid);
  const pendingPreference = pendingUnknownPreference(uid);
  if(pendingPreference){
    unknownSymbolPref=pendingPreference;
    saveUnknownPref();
    updateSettingsUnknownRadio();
  }
  try{
    // ── SMART LOAD: check _updatedAt before pulling the heavy glyphs payload ──
    // Step 1: fetch only the tiny timestamp field (≈ 30 bytes)
    const schemaSnap = await Promise.race([
      userRef.child('schema').once('value'),
      new Promise((_,rej) => setTimeout(() => rej(new Error('timeout')), timeoutMs))
    ]);

    let data;
    let glyphsWereSkipped = false;

    if(schemaSnap.val()===2){
      // Timestamp matches AND no pending local changes → glyphs are unchanged.
      // Fetch only the lightweight metadata fields (skip the big glyphs string).
      const metaSnap=await Promise.race([
        userRef.child('metadata').once('value'),
        new Promise((_,rej)=>setTimeout(()=>rej(new Error('timeout')),timeoutMs))
      ]);
      const metadata=metaSnap.val()||{};
      const cloudTs=Number(metadata.glyphTimestamp)||0;
      const cachedTs=Number(localStorage.getItem(glyphTimestampKey(uid))||0);
      const cloudRevision=Number(metadata.glyphRevision)||0;
      const cachedRevision=Number(localStorage.getItem(glyphRevisionKey(uid))||0);
      data = {
        settings:metadata.settings||null,
        preferences:metadata.preferences||null,
        customChars:metadata.customChars||null,
        _session:metadata._session||null,
        _updatedAt:metadata._updatedAt||null,
        glyphs:null
      };
      if(cloudTs&&cachedTs===cloudTs&&cachedRevision===cloudRevision&&store.count()>0&&!_dirty.glyphs){
        glyphsWereSkipped=true;
      }else if(cloudTs){
        const startAt=store.count()>0?cachedTs:0;
        const glyphSnap=await Promise.race([
          userRef.child('glyphsV2').orderByChild('r').startAt(startAt).once('value'),
          new Promise((_,rej)=>setTimeout(()=>rej(new Error('timeout')),timeoutMs))
        ]);
        const cloudGlyphs={...(store.g||{})};
        glyphSnap.forEach(child=>{
          const record=child.val();
          if(!record||!Number.isFinite(record.r)||record.r<startAt) return;
          const character=decodeGlyphKey(child.key);
          if(_dirtyGlyphKeys.has(character)) return;
          if(record.x===true) delete cloudGlyphs[character];
          else cloudGlyphs[character]=decodeGlyphVariants(record.d);
        });
        data.glyphs=JSON.stringify({_v:2,g:cloudGlyphs});
        localStorage.setItem(glyphTimestampKey(uid),String(cloudTs));
        localStorage.setItem(glyphRevisionKey(uid),String(cloudRevision));
      }
    } else {
      // Timestamp differs or no cache → full download
      const snap = await Promise.race([
        userRef.once('value'),
        new Promise((_,rej) => setTimeout(() => rej(new Error('timeout')), timeoutMs))
      ]);
      data = snap.val();
      // Cache the new timestamp so next load can skip if unchanged
      if(data&&data.glyphs&&data._updatedAt){
        localStorage.setItem(glyphTimestampKey(uid),String(data._updatedAt));
      }
    }

    profileLoadSucceeded=true;
    // ── Glyphs confirmed in sync → only apply metadata and done ──
    if(glyphsWereSkipped){
      if(data.settings || data.preferences || data.customChars)
        applyFirebaseData(data, true);
      // If local glyphs are marked dirty (e.g. scanned before a mid-session reload),
      // upload them now — the cloud timestamp matched but local has newer data.
      if(_dirty.glyphs) scheduleSync();
      setSyncStatus('synced');
      return;
    }

    // ── CASE A: Cloud entirely empty → upload everything silently
    if(!data){
      setSyncStatus('synced');
      if(store.count() > 0){
        Object.keys(_dirty).forEach(k => _dirty[k] = true);
        markGlyphChanges(Object.keys(store.g||{}));
        scheduleSync();
        showToast('Zeichen werden in den Account hochgeladen');
      }
      return;
    }

    const localKeys  = Object.keys(store.g || {});
    const localCount = localKeys.length;
    const cloudGlyphsStr = data.glyphs || null;
    const cloudObj = _parseGlyphs(cloudGlyphsStr);
    const cloudKeys  = Object.keys(cloudObj);
    const cloudCount = cloudKeys.length;

    // ── CASE B: No local glyphs → just apply cloud silently
    if(localCount === 0){
      applyFirebaseData(data, true);
      clearDirtyGlyphChanges([..._dirtyGlyphKeys]);
      setSyncStatus('synced');
      if(cloudCount > 0) showToast('Konto-Zeichen geladen (' + cloudCount + ' Zeichen)');
      return;
    }

    // ── CASE C: Cloud has no glyphs but local does
    //    → keep local glyphs, only apply settings/prefs from cloud, then upload
    if(cloudCount === 0){
      const dataProtected = Object.assign({}, data, { glyphs: null });
      // Don't wipe local customChars if cloud has none / empty array
      try{
        const cloudCC = data.customChars ? JSON.parse(data.customChars) : [];
        if(!cloudCC.length) dataProtected.customChars = null;
      }catch(_){ dataProtected.customChars = null; }
      applyFirebaseData(dataProtected, true);
      // Upload ALL local data to cloud
      Object.keys(_dirty).forEach(k => _dirty[k] = true);
      markGlyphChanges(localKeys);
      // Delay subscribe until after upload to prevent race overwrite
      setTimeout(() => subscribeToFirebase(), 2500);
      scheduleSync();
      setSyncStatus('pending');
      showToast('Lokale Zeichen werden hochgeladen…');
      return;
    }

    // ── CASE D: Same key sets → check if data is identical
    const cloudSet = new Set(cloudKeys);

    const sameKeys = localKeys.length === cloudKeys.length
                     && localKeys.every(k => cloudSet.has(k));

    // Compare raw glyph data (format-neutral, both sides unwrapped)
    if(sameKeys && _glyphsJSON() === JSON.stringify(cloudObj)){
      // Perfectly identical → apply non-glyph data only, no prompt
      const dataWithoutGlyphs = Object.assign({}, data, { glyphs: null });
      applyFirebaseData(dataWithoutGlyphs, true);
      clearDirtyGlyphChanges([..._dirtyGlyphKeys]);
      setSyncStatus('synced');
      return;
    }

    // ── CASE E/F: Automatically keep the union across devices.
    // Local variants win on overlap; cloud-only glyphs and symbols are added,
    // and all locally missing changes are uploaded on the next sync.
    applyAutomaticFirebaseMerge(data);
    setSyncStatus('pending');
  }catch(err){
    setSyncStatus(err.message === 'timeout' ? 'offline' : 'error');
    console.error('Firebase Ladefehler:', err);
  }finally{
    if(profileLoadSucceeded){
      window.maybeShowEmptyGlyphTutorial?.();
      window.maybeShowRealisticWritePrompt?.();
      window.dispatchEvent(new CustomEvent('firebaseProfileLoaded',{detail:{uid}}));
    }
    if(fbUser?.uid===uid && pendingUnknownPreference(uid)){
      _dirty.prefs=true;
      scheduleSync();
    }
    hideLoading?.();
  }
}

function applyAutomaticFirebaseMerge(data){
  const cloudGlyphs=_parseGlyphs(data?.glyphs);
  const changedGlyphs=new Set();

  Object.keys(cloudGlyphs).forEach(character=>{
    if(!store.has(character)){
      store.g[character]=cloudGlyphs[character];
      store.revision++;
      changedGlyphs.add(character);
    }
  });

  if(data?.customChars){
    try{
      const cloudSymbols=JSON.parse(data.customChars);
      if(Array.isArray(cloudSymbols)){
        cloudSymbols.forEach(symbol=>{
          if(!customChars.includes(symbol)){
            customChars.push(symbol);
            changedGlyphs.add(symbol);
          }
        });
        localStorage.setItem('mw-custom-chars',JSON.stringify(customChars));
        _dirty.customChars=true;
      }
    }catch(error){
      console.warn('Firebase: Eigene Symbole konnten nicht zusammengeführt werden.',error);
    }
  }

  const dataSettingsOnly=Object.assign({},data,{glyphs:null,customChars:null});
  applyFirebaseData(dataSettingsOnly,true);
  buildGrid();
  refreshChar();
  updateProg();
  buildCustomGrid();
  schedRender();
  if(changedGlyphs.size){
    markGlyphChanges([...changedGlyphs]);
  }
  scheduleSync();
  showToast('Zeichen wurden geräteübergreifend zusammengeführt');
}

function mergeKeepLocal(){
  // Keep local glyphs AND local customChars; merge in any cloud-only custom symbols; upload everything
  document.getElementById('merge-modal').classList.remove('open');
  const changedGlyphs=new Set(Object.keys(store.g||{}));
  if(_pendingFirebaseData){
    const d = _pendingFirebaseData;
    _pendingFirebaseData = null;
    Object.keys(_parseGlyphs(d.glyphs)).forEach(character=>changedGlyphs.add(character));
    // Merge customChars: add cloud symbols not already local (local additions are preserved)
    if(d.customChars){
      try{
        const cloudCC = JSON.parse(d.customChars);
        cloudCC.forEach(ch => { if(!customChars.includes(ch)) customChars.push(ch); });
        localStorage.setItem('mw-custom-chars', JSON.stringify(customChars));
        _dirty.customChars = true;
      }catch(e){}
    }
    // Apply only settings/prefs from cloud (no glyphs, no customChars override)
    const dataSettingsOnly = Object.assign({}, d, { glyphs: null, customChars: null });
    applyFirebaseData(dataSettingsOnly, true);
  }
  buildCustomGrid(); // always refresh custom-char grid after merge
  if(curCustomIdx >= 0) refreshCustomChar(); else if(charIdx >= 0) refreshChar();
  markGlyphChanges([...changedGlyphs]);
  scheduleSync();
  showToast('Lokale Zeichen werden hochgeladen');
}

function mergeUseCloud(){
  // Discard local, load everything from cloud
  document.getElementById('merge-modal').classList.remove('open');
  if(_pendingFirebaseData){
    const d = _pendingFirebaseData;
    _pendingFirebaseData = null;
    applyFirebaseData(d, true);
  }
  clearDirtyGlyphChanges([..._dirtyGlyphKeys]);
  buildCustomGrid(); // always refresh custom-char grid after merge
  if(curCustomIdx >= 0) refreshCustomChar(); else if(charIdx >= 0) refreshChar();
  showToast('Konto-Zeichen wurden geladen');
}

function mergeCombine(){
  // Merge: add cloud chars/symbols that local doesn't have yet; local wins on overlap
  document.getElementById('merge-modal').classList.remove('open');
  if(_pendingFirebaseData){
    const d = _pendingFirebaseData;
    _pendingFirebaseData = null;
    const cloudGlyphs=_parseGlyphs(d.glyphs);
    const changedGlyphs=[];

    // ── Merge customChars: add cloud symbols not already in local list ──
    if(d.customChars){
      try{
        const cloudCC = JSON.parse(d.customChars);
        cloudCC.forEach(ch => { if(!customChars.includes(ch)) customChars.push(ch); });
        localStorage.setItem('mw-custom-chars', JSON.stringify(customChars));
        _dirty.customChars = true;
      }catch(e){ console.warn('Merge customChars Fehler:', e); }
    }

    // ── Apply settings/prefs from cloud (no glyphs, no customChars override) ──
    const dataSettingsOnly = Object.assign({}, d, { glyphs: null, customChars: null });
    applyFirebaseData(dataSettingsOnly, true);

    // ── Merge glyphs: add cloud chars local doesn't have ──
    if(d.glyphs){
      try{
        const mergeObj = cloudGlyphs;
        Object.keys(mergeObj).forEach(ch => {
          if(!store.has(ch)){
            store.g[ch] = mergeObj[ch];
            store.revision++;
          }else if(JSON.stringify(store.g[ch])!==JSON.stringify(mergeObj[ch])){
            changedGlyphs.push(ch);
          }
        });
        buildGrid(); refreshChar(); updateProg(); schedRender();
      }catch(e){ console.warn('Merge-Fehler:', e); }
    }
    Object.keys(store.g||{}).filter(ch=>!Object.hasOwn(cloudGlyphs,ch)).forEach(ch=>changedGlyphs.push(ch));
    if(changedGlyphs.length) markGlyphChanges(changedGlyphs);
  }
  buildCustomGrid();
  if(curCustomIdx >= 0) refreshCustomChar();
  scheduleSync();
  showToast('Zeichen wurden zusammengeführt');
  updateGlyphLimitBar();
}

async function importLegacyProfile(legacyProfile){
  if(!legacyProfile||typeof legacyProfile!=='object') return {importedCharacters:0};
  if(!fbUser) throw new Error('Melde dich zuerst bei einem uWrite-Konto an, um MagicWrite-Daten zu übertragen.');
  if(!fbDb) throw new Error('Das uWrite-Profil konnte für den MagicWrite-Import nicht geladen werden.');
  const targetProfile=(await fbDb.ref(`users/${fbUser.uid}`).once('value')).val()||{};
  const syncToAccount=true;
  const targetMetadata=targetProfile.metadata||{};
  const legacyGlyphs=_parseGlyphs(typeof legacyProfile.glyphs==='string'
    ? legacyProfile.glyphs
    : JSON.stringify(legacyProfile.glyphs||{}));
  const targetGlyphRecords=targetProfile.glyphsV2||{};
  const targetLegacyGlyphs=_parseGlyphs(targetProfile.glyphs);
  const restoredTarget=[];
  if(Number(targetProfile.schema)===2){
    for(const [key,record] of Object.entries(targetGlyphRecords)){
      if(!record||record.x===true||!record.d||!Number.isFinite(record.r)) continue;
      try{
        const character=decodeGlyphKey(key);
        if(Object.hasOwn(store.g,character)) continue;
        store.g[character]=decodeGlyphVariants(record.d);
        store.revision++;
        restoredTarget.push(character);
      }catch(error){
        console.warn('Firebase: Ein vorhandenes uWrite-Zeichen konnte nicht wiederhergestellt werden.',error);
      }
    }
  }else{
    for(const [character,variants] of Object.entries(targetLegacyGlyphs)){
      if(Object.hasOwn(store.g,character)) continue;
      store.g[character]=variants;
      store.revision++;
      restoredTarget.push(character);
    }
  }
  const imported=[];

  for(const [character,variants] of Object.entries(legacyGlyphs)){
    const targetRecord=targetGlyphRecords[encodeGlyphKey(character)];
    const targetRecordIsDeleted=targetRecord?.x===true;
    if((Object.hasOwn(targetGlyphRecords,encodeGlyphKey(character))&&!targetRecordIsDeleted)||
       Object.hasOwn(targetLegacyGlyphs,character)||Object.hasOwn(store.g,character)) continue;
    store.g[character]=variants;
    store.revision++;
    imported.push(character);
  }
  if(imported.length) markGlyphChanges(imported);

  let customCharsChanged=false;
  const targetCustomChars=targetMetadata.customChars||targetProfile.customChars;
  if(targetCustomChars){
    try{
      const saved=Array.isArray(targetCustomChars)?targetCustomChars:JSON.parse(targetCustomChars);
      if(Array.isArray(saved)){
        for(const character of saved){
          if(typeof character==='string'&&character.length&&!customChars.includes(character)){
            customChars.push(character);
            customCharsChanged=true;
          }
        }
      }
    }catch(error){
      console.warn('Firebase: uWrite-Eigene Zeichen konnten nicht gelesen werden.',error);
    }
  }
  let sourceCustomChars=[];
  try{
    const stored=legacyProfile.customChars;
    sourceCustomChars=Array.isArray(stored)?stored:JSON.parse(stored||'[]');
    if(!Array.isArray(sourceCustomChars)) sourceCustomChars=[];
  }catch(error){
    console.warn('Firebase: MagicWrite-Eigene Zeichen konnten nicht gelesen werden.',error);
  }
  for(const character of sourceCustomChars){
    if(typeof character==='string'&&character.length&&!customChars.includes(character)){
      customChars.push(character);
      customCharsChanged=true;
    }
  }
  if(customCharsChanged){
    _dirty.customChars=true;
    localStorage.setItem('mw-custom-chars',JSON.stringify(customChars));
    buildCustomGrid();
  }

  const existingSettings=targetMetadata.settings||targetProfile.settings;
  if(existingSettings){
    applyFirebaseData({settings:existingSettings,glyphs:null,customChars:null},true);
    _dirty.settings=true;
  }else if(legacyProfile.settings){
    const settings=typeof legacyProfile.settings==='string'
      ? legacyProfile.settings
      : JSON.stringify(legacyProfile.settings);
    applyFirebaseData({settings,glyphs:null,customChars:null},true);
    _dirty.settings=true;
  }
  const existingPreferences=targetMetadata.preferences||targetProfile.preferences;
  if(existingPreferences){
    applyFirebaseData({preferences:existingPreferences,glyphs:null,customChars:null},true);
    _dirty.prefs=true;
  }else if(legacyProfile.preferences){
    const preferences=typeof legacyProfile.preferences==='string'
      ? legacyProfile.preferences
      : JSON.stringify(legacyProfile.preferences);
    applyFirebaseData({preferences,glyphs:null,customChars:null},true);
    _dirty.prefs=true;
  }

  if(imported.length||restoredTarget.length){
    buildGrid();refreshChar();updateProg();schedRender();
    await openDB();
    await new Promise((resolve,reject)=>{
      const transaction=db.transaction('profiles','readwrite');
      transaction.objectStore('profiles').put({name:'default',g:store.toJSON(),ts:Date.now()});
      transaction.oncomplete=resolve;
      transaction.onerror=()=>reject(transaction.error||new Error('Lokaler Speicher fehlgeschlagen.'));
      transaction.onabort=()=>reject(transaction.error||new Error('Lokaler Speicher wurde abgebrochen.'));
    });
  }
  if(syncToAccount&&Object.values(_dirty).some(Boolean)) await pushToFirebase();
  return {importedCharacters:imported.length};
}

// ── FIREBASE SUBSCRIBE (real-time, cross-device) ───────────
function subscribeToFirebase(){
  if(!fbUser || !fbDb) return;
  // Guard: email users must be verified
  const _isEmailUser = fbUser.providerData.some(p => p.providerId === 'password');
  if(_isEmailUser && !fbUser.emailVerified) return;

  unsubscribeFromFirebase();
  const uid=fbUser.uid;
  fbListener = snap => {
    const metadata=snap.val();
    if(!metadata) return;
    const data={
      settings:metadata.settings||null,
      preferences:metadata.preferences||null,
      customChars:metadata.customChars||null,
      _session:metadata._session||null,
      _updatedAt:metadata._updatedAt||null,
      glyphs:null
    };
    applyFirebaseData(data,false);
    const cloudTs=Number(metadata.glyphTimestamp)||0;
    const cloudRevision=Number(metadata.glyphRevision)||0;
    const cachedTs=Number(localStorage.getItem(glyphTimestampKey(uid))||0);
    const cachedRevision=Number(localStorage.getItem(glyphRevisionKey(uid))||0);
    if(metadata._session===SESSION_ID){
      if(cloudTs) localStorage.setItem(glyphTimestampKey(uid),String(cloudTs));
      localStorage.setItem(glyphRevisionKey(uid),String(cloudRevision));
      setSyncStatus('synced');
      return;
    }
    if(!cloudTs||(cloudTs===cachedTs&&cloudRevision===cachedRevision)){
      setSyncStatus('synced');
      return;
    }
    fbDb.ref(`users/${uid}/glyphsV2`).orderByChild('r').startAt(cachedTs).once('value')
      .then(glyphSnap=>{
        if(fbUser?.uid!==uid) return;
        const changed=applyGlyphDelta(glyphSnap,uid);
        localStorage.setItem(glyphTimestampKey(uid),String(cloudTs));
        localStorage.setItem(glyphRevisionKey(uid),String(cloudRevision));
        setSyncStatus('synced');
        if(changed) showToast('↻ Von anderem Gerät synchronisiert');
      })
      .catch(error=>{
        setSyncStatus('error');
        console.error('Firebase: Geänderte Zeichen konnten nicht geladen werden.',error);
      });
  };
  fbListenerUid=uid;
  fbDb.ref(`users/${uid}/metadata`).on('value', fbListener, error=>{
    setSyncStatus('error');
    console.error('Firebase: Metadaten konnten nicht abonniert werden.',error);
  });
}

function unsubscribeFromFirebase(){
  if(fbDb && fbListenerUid && fbListener){
    fbDb.ref(`users/${fbListenerUid}/metadata`).off('value', fbListener);
    fbListener = null;
    fbListenerUid = null;
  }
}

// ── APPLY FIREBASE DATA ────────────────────────────────────
function applyFirebaseData(data, isInitialLoad){
  // Glyphs
  try{
    if(data.glyphs){
      store.fromJSON(data.glyphs);
      _checkMigration();
      openDB().then(()=>{
        db.transaction('profiles','readwrite')
          .objectStore('profiles')
          .put({name:'default', g:store.toJSON(), ts:Date.now()});
      });
      buildGrid(); refreshChar(); updateProg(); schedRender();
    }
  }catch(e){ console.warn('Firebase: Fehler beim Laden der Zeichen', e); }

  // Custom chars
  try{
    if(data.customChars){
      customChars = JSON.parse(data.customChars);
      localStorage.setItem('mw-custom-chars', JSON.stringify(customChars));
      buildCustomGrid();
      if(curCustomIdx >= 0) refreshCustomChar();
    }
  }catch(e){}

  // Ensure every store key that isn't a standard char is listed in customChars.
  // Repairs the case where glyphs were synced but customChars was missing/stale.
  _reconcileCustomChars();

  // Settings (only apply on initial load to avoid overwriting live edits)
  if(isInitialLoad){
    try{
      if(data.settings){
        const s = JSON.parse(data.settings);
        const setEl = (id,v) => {
          const el = document.getElementById(id);
          if(el){
            el.value=v;
            if(el.type==='range'){
              const range=typeof SLIDER_RANGES!=='undefined'?SLIDER_RANGES[id]:null;
              if(range){
                el.min=String(range.min);el.max=String(range.max);el.step=String(range.step);
              }
              const min=parseFloat(el.min),max=parseFloat(el.max),n=parseFloat(v);
              el.value=String(Number.isFinite(n)?Math.max(min,Math.min(max,n)):min);
              syncPct(el);
            }
          }
        };
        if(s.ls  != null){ setEl('ls-sl',s.ls);  const l=document.getElementById('ls-val'); if(l)l.textContent=parseFloat(s.ls).toFixed(2); }
        if(s.ws  != null){ setEl('ws-sl',s.ws);  const l=document.getElementById('ws-val'); if(l)l.textContent=parseFloat(s.ws).toFixed(1); }
        window._lineHeightManual=s.lhManual===true;
        if(s.lh  != null){ setEl('lh-sl',s.lh);  const l=document.getElementById('lh-val'); if(l)l.textContent=parseFloat(s.lh).toFixed(2); }
        if(s.fs  != null){ setEl('fs-sl',s.fs);  const l=document.getElementById('fs-val'); if(l)l.textContent=s.fs; }
        // Older app versions only sent a single stroke width.
        if(s.pen||s.sw!=null||s.swPresets){
          setPenState(s.pen||penStateFromLegacy(s,getPenState()));
          savePenState();
        }
        const initialRealisticEnabled=s.realisticHandwriting!=null
          ?!!s.realisticHandwriting
          :s.jit!=null?parseFloat(s.jit)>0:false;
        setEl('jit-sl',initialRealisticEnabled?'1':'0');
        const realisticLabel=document.getElementById('jit-val');
        if(realisticLabel)realisticLabel.textContent=initialRealisticEnabled?'1.0':'0.0';
        if(s.ps  != null){ setEl('ps',s.ps);     const l=document.getElementById('ps-val'); if(l)l.textContent=s.ps; }
        if(s.ink != null){ const el=document.getElementById('ink-col'); if(el) el.value=s.ink; syncToolbarSetting('ink-col'); }
        if(typeof s.paperTemplateAuto==='boolean'){
          window.setPaperTemplateAuto(s.paperTemplateAuto,{persist:false,apply:false});
        }
        // Restore page format from cloud (only present if user previously clicked "Als Standard festlegen")
        if(s.fmt){
          _defaultFormatSaved = true; // keep syncing fmt on future settings writes
          window._defaultPageFormat=s.fmt;
          localStorage.setItem('mw-default-format',JSON.stringify({key:s.fmt,orientation:s.ori||'portrait'}));
        }
        if(s.fmt){
          currentPageFormat=s.fmt;
          currentOrientation=s.ori||'portrait';
          if(s.fmt==='custom'){
            PAGE_W=parseInt(s.customW)||794;
            PAGE_H=parseInt(s.customH)||1123;
          } else {
            const cfmt=PAGE_FORMATS.find(f=>f.key===s.fmt);
            if(cfmt){
              const pt=getFmtPt(cfmt,s.ori||'portrait');
              PAGE_W=ptToPx(pt.w); PAGE_H=ptToPx(pt.h);
              // Pre-set currentLin so ensurePages draws the correct rule style
              if(cfmt.linStyle) currentLin=cfmt.linStyle;
            }
          }
          // Saved lin overrides format default
          if(s.lin) currentLin=s.lin;
          _applyPageDimensions();
          ensurePages(0);
          ensurePages(1);
          updateFmtToolbarLabel();
        }
        // Use quiet versions that do NOT call saveSettings() → scheduleSync()
        if(s.lin){
          currentLin = s.lin;
          pagesData.forEach(p => drawLin(p.bgCtx, PAGE_W, PAGE_H, s.lin));
        }
        if(s.showRedMargin != null){
          window.showRedMargin=!!s.showRedMargin;
          const checkbox=document.getElementById('show-red-margin');
          if(checkbox){
            checkbox.checked=window.showRedMargin;
            checkbox.setAttribute('aria-checked',String(window.showRedMargin));
          }
          pagesData.forEach(p=>drawLin(p.bgCtx,PAGE_W,PAGE_H,currentLin));
        }
        const realisticEnabled=s.realisticHandwriting!=null
          ?!!s.realisticHandwriting
          :s.jit!=null?parseFloat(s.jit)>0:false;
        const button=document.getElementById('realwrite-toolbar-btn');
        if(button){
          button.classList.toggle('is-disabled',!realisticEnabled);
        }
        const switchEl=document.getElementById('realistic-write-toggle');
        if(switchEl){
          switchEl.checked=realisticEnabled;
          switchEl.setAttribute('aria-checked',String(realisticEnabled));
        }
        const slider=document.getElementById('jit-sl');
        if(slider)slider.value=realisticEnabled?'1':'0';
        const label=document.getElementById('jit-val');
        if(label)label.textContent=realisticEnabled?'1.0':'0.0';
        if(typeof loadStrokePresets==='function') loadStrokePresets();
        if(s.pgc){
          setPageColor(s.pgc, s.pgf||'#D0D2D3', s.pgcBtn||'', s.pgs||'');
        }
        if(s.customColors){try{customPageColors=JSON.parse(s.customColors);localStorage.setItem('mw-custom-colors',s.customColors);}catch(e){}}
        renderCustomColors();
        // Snap marginT to the ruling grid after cloud settings are fully applied
        engine.cfg.marginT=66;
        _snapTextToFormatGrid();
        // Save to cookie (without triggering another cloud sync)
        const exp=new Date(Date.now()+365*24*60*60*1000).toUTCString();
        document.cookie='mw-settings='+encodeURIComponent(JSON.stringify({...s,pen:undefined}))+';expires='+exp+';path=/;SameSite=Lax';
        schedRender();
      }
    }catch(e){}

    try{
      if(data.preferences){
        const p = JSON.parse(data.preferences);
        const promptDismissed=window.isRealisticWritePromptDismissed?.(fbUser?.uid);
        if(p.realisticWritePromptDismissed===true){
          window.setRealisticWritePromptDismissed?.(true,fbUser?.uid);
        }else if(promptDismissed){
          _dirty.prefs=true;
          scheduleSync();
        }
        const preferred=pendingUnknownPreference(fbUser?.uid)||p.unknownPref;
        if(['ask','ignore','scan'].includes(preferred)){
          unknownSymbolPref=preferred;
          saveUnknownPref();
          updateSettingsUnknownRadio();
          if(preferred!=='ask') cancelUnknownCheck();
        }
        if(p.theme){ localStorage.setItem('mw-theme', p.theme); setThemeQuiet(p.theme); }
      }
    }catch(e){}
  }
}

// ── SCHEDULE & PUSH TO FIREBASE ────────────────────────────
function scheduleSync(){
  if(!fbUser || !fbDb) return;
  setSyncStatus('pending');
  clearTimeout(syncTimer);
  syncTimer = setTimeout(pushToFirebase, 1500);
}

function getCompressedGlyphDataSize(glyphs){
  return Object.entries(glyphs||{}).reduce((bytes,[character,variants])=>{
    const encoded=encodeGlyphVariants(variants);
    return bytes+new TextEncoder().encode(JSON.stringify(character)+JSON.stringify(encoded)).byteLength;
  },0);
}

// Called when the user adds/removes a variant in the Einrichten tab.
// The local profile is saved first; the account upload runs immediately afterward.
async function scheduleManualSync(characters){
  if(characters!==undefined) markGlyphChanges(characters);
  else markGlyphChanges(Object.keys(store.g||{}));
  if(!fbUser || !fbDb){ return; } // no cloud configured — local save is enough

  clearTimeout(_manualEditTimer);
  _manualEditTimer = null;
  setSyncStatus('pending');
  await pushToFirebase();
}

function _showCountdownBadge(seconds){
  setSyncStatus('pending');
}

// Flush immediately on tab hide or page unload so no data is lost
function _flushAllSyncTimers(){
  if(syncTimer){        clearTimeout(syncTimer);        syncTimer       = null; pushToFirebase(); }
  if(_manualEditTimer){ clearTimeout(_manualEditTimer); _manualEditTimer = null; pushToFirebase(); }
}
document.addEventListener('visibilitychange', () => { if(document.hidden) _flushAllSyncTimers(); });
window.addEventListener('beforeunload', _flushAllSyncTimers);

async function pushToFirebase(){
  if(_firebasePushPromise) return _firebasePushPromise;
  const pending=pushToFirebaseNow();
  _firebasePushPromise=pending;
  try{return await pending;}
  finally{
    if(_firebasePushPromise===pending) _firebasePushPromise=null;
  }
}

async function pushToFirebaseNow(){
  if(!fbUser || !fbDb) return;
  // Guard: email/password users must verify email before writing
  const _isEmailUser = fbUser.providerData.some(p => p.providerId === 'password');
  if(_isEmailUser && !fbUser.emailVerified) return;
  if(_dirty.glyphs&&!_dirtyGlyphKeys.size&&store.count()) markGlyphChanges(Object.keys(store.g||{}));
  // Nothing dirty → nothing to send
  if(!Object.values(_dirty).some(Boolean)) return;

  setSyncStatus('syncing');
  const hideLoading = window.showAppLoading?.();
  const timeoutMs = 12000;

  // Snapshot which fields to send and reset flags before async write
  const sending = Object.assign({}, _dirty);
  const uid=fbUser.uid;
  const pendingPreferenceEntries=sending.prefs
    ? getUnknownPrefPendingKeys(uid).map(key=>({key,raw:localStorage.getItem(key)})).filter(entry=>entry.raw)
    : [];
  const sentUnknownPreference=unknownSymbolPref;
  const glyphsToSend=sending.glyphs?[..._dirtyGlyphKeys]:[];
  const glyphPayloads=new Map();
  Object.keys(_dirty).forEach(k => _dirty[k] = false);
  localStorage.setItem('mw-glyphs-dirty',_dirtyGlyphKeys.size?'1':'0');

  try{
    for(const character of glyphsToSend){
      const variants=store.g[character];
      glyphPayloads.set(character,variants?encodeGlyphVariants(variants):null);
    }
    const compressedGlyphDataSize=getCompressedGlyphDataSize(store.g);
    if(sending.glyphs&&compressedGlyphDataSize>MAX_GLYPH_BYTES){
      throw new Error('Das komprimierte Zeichenprofil überschreitet das Speicherlimit.');
    }
    const metadataChanges={};
    if(sending.customChars) metadataChanges.customChars=JSON.stringify(customChars);
    if(sending.settings){
      const _settingsObj = {
        ls:  document.getElementById('ls-sl').value,
        ws:  document.getElementById('ws-sl').value,
        lh:  document.getElementById('lh-sl').value,
        lhManual: window._lineHeightManual===true,
        sw:  mmToStrokeFactor(parseFloat(document.getElementById('sw-sl').value)).toFixed(3),
        fs:  document.getElementById('fs-sl').value,
        jit: document.getElementById('jit-sl').value,
        realisticHandwriting: parseFloat(document.getElementById('jit-sl').value)>0,
        ps:  document.getElementById('ps').value,
        ink: document.getElementById('ink-col').value,
        lin: currentLin,
        paperTemplateAuto: window.isPaperTemplateAuto?.() !== false,
        showRedMargin: window.showRedMargin !== false,
        pen: getPenState(),
        pgc: getComputedStyle(document.documentElement).getPropertyValue('--page-bg').trim() || '#FFFFFF',
        pgf: getComputedStyle(document.documentElement).getPropertyValue('--page-fg').trim() || '#D0D2D3',
        pgcBtn: (document.querySelector('.pg-swatch.on') || {}).id || '',
        pgs: currentPageStripe || ''
      };
      // Only sync page format to cloud when the user explicitly clicked "Als Standard festlegen"
      if(_defaultFormatSaved){
        _settingsObj.fmt=currentPageFormat;
        _settingsObj.ori=currentOrientation;
        _settingsObj.customW=PAGE_W;
        _settingsObj.customH=PAGE_H;
      }
      // Only sync margins when the user manually adjusted them
      if(_marginOverride){
        _settingsObj.mT=document.getElementById('marginT-sl')?.value||'66';
        _settingsObj.mB=document.getElementById('marginB-sl')?.value||'60';
        _settingsObj.mL=document.getElementById('marginL-sl')?.value||'72';
        _settingsObj.mR=document.getElementById('marginR-sl')?.value||'32';
      }
      metadataChanges.settings = JSON.stringify(_settingsObj);
    }
    if(sending.prefs){
      metadataChanges.preferences = JSON.stringify({
        unknownPref: unknownSymbolPref,
        theme:       localStorage.getItem('mw-theme') || 'auto',
        realisticWritePromptDismissed:window.isRealisticWritePromptDismissed?.(uid)===true
      });
    }
    const glyphChanges=glyphsToSend.map(character=>({
      key:encodeGlyphKey(character),
      value:glyphPayloads.get(character)
    }));
    const syncPayload={session:SESSION_ID,metadata:metadataChanges,glyphs:glyphChanges};
    const syncRequest=await getProfileSyncRequest(uid,syncPayload);
    const idToken=await fbUser.getIdToken();
    const controller=new AbortController();
    let timeoutId;
    let response;
    try{
      response=await Promise.race([
        fetch(PROFILE_SYNC_ENDPOINT,{
          method:'POST',
          headers:{
            'Content-Type':'application/json',
            Authorization:`Bearer ${idToken}`
          },
          body:syncRequest.body,
          signal:controller.signal
        }),
        new Promise((_,rej)=>{ timeoutId=setTimeout(()=>{controller.abort();rej(new Error('timeout'));},timeoutMs); })
      ]);
    }finally{
      clearTimeout(timeoutId);
    }
    let syncResult;
    try{ syncResult=await response.json(); }
    catch{ throw new Error('Der Synchronisierungsdienst hat eine ungültige Antwort geliefert.'); }
    if(!response.ok){
      const error=new Error(syncResult.error||'Die Zeichen konnten nicht synchronisiert werden.');
      error.code=syncResult.code||'';
      error.status=response.status;
      throw error;
    }
    clearProfileSyncRequest(syncRequest.storageKey,syncRequest.requestId);
    for(const character of glyphsToSend){
      const current=store.g[character]?encodeGlyphVariants(store.g[character]):null;
      if(current===glyphPayloads.get(character)) clearDirtyGlyphChanges([character]);
    }
    for(const entry of pendingPreferenceEntries){
      if(localStorage.getItem(entry.key)!==entry.raw) continue;
      try{
        if(JSON.parse(entry.raw).value===sentUnknownPreference) localStorage.removeItem(entry.key);
      }catch(error){ console.warn('Firebase: Gespeicherte Zeichen-Einstellung ist ungültig.',error); }
    }
    setSyncStatus('synced');
    if(glyphsToSend.length){
      if(Number.isFinite(syncResult.glyphTimestamp)) localStorage.setItem(glyphTimestampKey(uid),String(syncResult.glyphTimestamp));
      if(Number.isFinite(syncResult.glyphRevision)) localStorage.setItem(glyphRevisionKey(uid),String(syncResult.glyphRevision));
    }
    if(_dirty.glyphs) scheduleSync();
    return true;
  }catch(err){
    // Restore dirty flags so next sync retries the failed fields
    Object.keys(sending).forEach(k => { if(sending[k]) _dirty[k] = true; });
    setSyncStatus('error');
    console.error('Firebase Schreibfehler:', err);
    if(err.message === 'timeout') showToast('Synchronisierung: Zeitüberschreitung – bitte Verbindung prüfen');
    else showToast(err.message || 'Synchronisierung fehlgeschlagen');
    return false;
  }finally{
    hideLoading?.();
  }
}

async function flushFirebaseSyncForHandoff(){
  if(!fbUser||!fbDb) return false;
  clearTimeout(syncTimer);
  clearTimeout(_manualEditTimer);
  clearTimeout(_glyphSyncTimer);
  syncTimer=null;
  _manualEditTimer=null;
  _glyphSyncTimer=null;
  if(_firebasePushPromise&&await _firebasePushPromise===false) return false;
  if(Object.values(_dirty).some(Boolean)){
    const synced=await pushToFirebase();
    if(synced===false) return false;
  }
  return !Object.values(_dirty).some(Boolean);
}

async function prepareHandoffAccountLoad(uid){
  if(typeof uid!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(uid)){
    throw new Error('Das übertragene uWrite-Konto ist ungültig.');
  }
  if(fbUser?.uid&&fbUser.uid!==uid){
    throw new Error('Melde dich zuerst vom anderen uWrite-Konto ab.');
  }
  clearTimeout(syncTimer);
  clearTimeout(_manualEditTimer);
  clearTimeout(_glyphSyncTimer);
  syncTimer=null;
  _manualEditTimer=null;
  _glyphSyncTimer=null;
  _dirtyGlyphKeys.clear();
  Object.keys(_dirty).forEach(key=>_dirty[key]=false);
  store.g={};
  store.revision++;
  customChars.length=0;
  localStorage.setItem('mw-glyphs-dirty','0');
  localStorage.setItem('mw-glyph-dirty-keys','[]');
  localStorage.setItem('mw-custom-chars','[]');
  localStorage.removeItem(glyphTimestampKey(uid));
  localStorage.removeItem(glyphRevisionKey(uid));
  localStorage.removeItem(`mw-profile-sync-request:${uid}`);
  _pendingFirebaseData=null;
  const db=await openDB();
  await new Promise((resolve,reject)=>{
    const transaction=db.transaction('profiles','readwrite');
    transaction.objectStore('profiles').put({name:'default',g:store.toJSON(),ts:Date.now()});
    transaction.oncomplete=resolve;
    transaction.onerror=()=>reject(transaction.error||new Error('Das lokale Zeichenprofil konnte nicht vorbereitet werden.'));
    transaction.onabort=()=>reject(transaction.error||new Error('Das Vorbereiten des Zeichenprofils wurde abgebrochen.'));
  });
  buildGrid();
  buildCustomGrid();
  refreshChar();
  updateProg();
  schedRender();
}


export const publicApi = {
  _flushAllSyncTimers,
  _showCountdownBadge,
  applyFirebaseData,
  flushFirebaseSyncForHandoff,
  getCompressedGlyphDataSize,
  importLegacyProfile,
  loadFromFirebase,
  mergeCombine,
  mergeKeepLocal,
  mergeUseCloud,
  prepareHandoffAccountLoad,
  pushToFirebase,
  scheduleManualSync,
  scheduleSync,
  subscribeToFirebase,
  unsubscribeFromFirebase,
};
Object.defineProperty(window, '_dirty', { configurable: true, get: () => _dirty });
Object.defineProperty(window, '_GLYPH_TS_KEY', { configurable: true, get: () => _GLYPH_TS_KEY });
Object.defineProperty(window, '_glyphSyncTimer', { configurable: true, get: () => _glyphSyncTimer, set: value => { _glyphSyncTimer = value; } });
Object.defineProperty(window, '_manualEditTimer', { configurable: true, get: () => _manualEditTimer, set: value => { _manualEditTimer = value; } });
Object.defineProperty(window, '_pendingFirebaseData', { configurable: true, get: () => _pendingFirebaseData, set: value => { _pendingFirebaseData = value; } });
Object.defineProperty(window, 'fbApp', { configurable: true, get: () => fbApp, set: value => { fbApp = value; } });
Object.defineProperty(window, 'fbAuth', { configurable: true, get: () => fbAuth, set: value => { fbAuth = value; } });
Object.defineProperty(window, 'fbDb', { configurable: true, get: () => fbDb, set: value => { fbDb = value; } });
Object.defineProperty(window, 'fbListener', { configurable: true, get: () => fbListener, set: value => { fbListener = value; } });
Object.defineProperty(window, 'fbReady', { configurable: true, get: () => fbReady, set: value => { fbReady = value; } });
Object.defineProperty(window, 'fbUser', { configurable: true, get: () => fbUser, set: value => { fbUser = value; } });
Object.defineProperty(window, 'FIREBASE_CONFIG', { configurable: true, get: () => FIREBASE_CONFIG });
Object.defineProperty(window, 'LEGACY_FIREBASE_CONFIG', { configurable: true, get: () => LEGACY_FIREBASE_CONFIG });
Object.defineProperty(window, 'MAX_GLYPH_BYTES', { configurable: true, get: () => MAX_GLYPH_BYTES });
Object.defineProperty(window, 'SESSION_ID', { configurable: true, get: () => SESSION_ID });
Object.defineProperty(window, 'syncTimer', { configurable: true, get: () => syncTimer, set: value => { syncTimer = value; } });
