// Authentication, account management, and account-facing UI.
// ═══════════════════════════════════════════════════════════
import { normalizeEmailName } from './email-utils.js';

const AUTH_PROFILE_CACHE_KEY = 'mw-auth-profile';
let authStateResolved = false;
let deviceIsOnline = navigator.onLine;
const syncBadgeElement = document.getElementById('sync-badge');
const LEGACY_FIREBASE_APP_NAME = 'magicwrite-legacy';

function getLegacyFirebaseApp(){
  const existing=firebase.apps.find(app=>app.name===LEGACY_FIREBASE_APP_NAME);
  return existing||firebase.initializeApp(LEGACY_FIREBASE_CONFIG,LEGACY_FIREBASE_APP_NAME);
}

function isMissingLegacyCredential(error){
  return [
    'auth/invalid-credential',
    'auth/user-not-found',
    'auth/wrong-password',
    'auth/account-exists-with-different-credential',
    'auth/operation-not-allowed',
    'auth/admin-restricted-operation'
  ].includes(error?.code);
}

function showMigrationReward(reward){
  if(!reward?.trialGranted||reward.alreadyMigrated) return;
  const dialog=document.getElementById('migration-reward-dialog');
  if(dialog&&!dialog.open) dialog.showModal();
  if(window.lucide) lucide.createIcons();
}

async function deleteCloudProfile(){
  if(!fbUser) return;
  const endpoint=(window.UMATE_WORKER_URL||'https://umate-api.canmatteo.workers.dev/').replace(/\/+$/,'');
  const response=await fetch(`${endpoint}/profile/delete`,{
    method:'POST',
    headers:{
      'Content-Type':'application/json',
      Authorization:`Bearer ${await fbUser.getIdToken()}`
    },
    body:'{}'
  });
  let result;
  try{ result=await response.json(); }
  catch{ throw new Error('Der Synchronisierungsdienst hat eine ungültige Antwort geliefert.'); }
  if(!response.ok){
    const error=new Error(result.error||'Die Cloud-Daten konnten nicht gelöscht werden.');
    error.code=result.code||'profile-delete-failed';
    throw error;
  }
}

async function queueAccountDeletion(){
  if(!fbUser||!fbAuth) throw new Error('Bitte melde dich an, bevor du dein Konto löschst.');
  const endpoint=(window.UMATE_WORKER_URL||'https://umate-api.canmatteo.workers.dev/').replace(/\/+$/,'');
  const response=await fetch(`${endpoint}/account/delete`,{
    method:'POST',
    headers:{
      'Content-Type':'application/json',
      Authorization:`Bearer ${await fbUser.getIdToken(true)}`
    },
    body:'{}'
  });
  let result;
  try{ result=await response.json(); }
  catch{ throw new Error('Der Kontodienst hat eine ungültige Antwort geliefert.'); }
  if(!response.ok){
    const error=new Error(result?.error||'Die Kontolöschung konnte nicht eingereiht werden.');
    error.code=result?.code||'account-deletion-failed';
    throw error;
  }
  if(result?.accepted!==true) throw new Error('Der Kontodienst hat die Löschanfrage nicht bestätigt.');

  try{
    await fbAuth.signOut();
  }catch(error){
    clearCachedAuthProfile();
    closeSettings();
    closeVerifyRequiredModal();
    console.error('uWrite: Die Kontolöschung wurde eingereiht, aber die Abmeldung ist fehlgeschlagen.',error);
    showToast('Kontolöschung eingereiht. Bitte melde dich manuell ab.');
    return;
  }
  clearCachedAuthProfile();
  closeSettings();
  closeVerifyRequiredModal();
  showToast('Kontolöschung wurde eingereiht');
}

document.getElementById('migration-reward-close')?.addEventListener('click',()=>{
  document.getElementById('migration-reward-dialog')?.close();
});

async function completeMagicWriteMigration(targetUser,legacyApp,legacyUser){
  const legacyAuth=legacyApp.auth();
  try{
    if(!legacyUser.emailVerified) return {legacyEmailUnverified:true};
    const [legacyIdToken,legacyProfileSnap]=await Promise.all([
      legacyUser.getIdToken(true),
      legacyApp.database().ref(`users/${legacyUser.uid}`).once('value')
    ]);
    const targetIdToken=await targetUser.getIdToken(true);
    const endpoint=(window.UMATE_WORKER_URL||'https://umate-api.canmatteo.workers.dev/').replace(/\/+$/,'');
    const response=await fetch(`${endpoint}/auth/migrate-magicwrite`,{
      method:'POST',
      headers:{
        'Content-Type':'application/json',
        Authorization:`Bearer ${targetIdToken}`
      },
      body:JSON.stringify({legacyIdToken})
    });
    let result;
    try{ result=await response.json(); }
    catch{ throw new Error('Der Migrationsdienst hat eine ungültige Antwort geliefert.'); }
    if(!response.ok) throw new Error(result.error||'Die MagicWrite-Übernahme ist fehlgeschlagen.');

    await targetUser.reload();
    const refreshedUser=fbAuth.currentUser;
    if(!refreshedUser?.emailVerified) throw new Error('Die bestätigte E-Mail konnte in uWrite nicht aktiviert werden.');
    await refreshedUser.getIdToken(true);
    fbUser=refreshedUser;
    await loadFromFirebase();
    showMigrationReward(result.reward);
    window.refreshPlanAccountUI?.().catch(error=>{
      console.warn('uMate Plus: Der Kontostatus konnte nicht sofort aktualisiert werden.',error);
    });
    if(legacyProfileSnap.exists()){
      await importLegacyProfile(legacyProfileSnap.val());
    }
    return result;
  }finally{
    if(legacyAuth.currentUser?.uid===legacyUser.uid){
      try{ await legacyAuth.signOut(); }
      catch(error){ console.warn('MagicWrite: Die temporäre Anmeldung konnte nicht beendet werden.',error); }
    }
  }
}

async function tryMigrateMagicWriteUser(targetUser,{password,googleCredential}={}){
  const email=String(targetUser?.email||'').trim().toLowerCase();
  if(!email) return null;
  const legacyApp=getLegacyFirebaseApp();
  const legacyAuth=legacyApp.auth();
  try{
    let credential;
    if(typeof password==='string'){
      credential=await legacyAuth.signInWithEmailAndPassword(email,password);
    }else if(googleCredential){
      // Email-enumeration protection hides provider methods; MagicWrite registration is disabled.
      credential=await legacyAuth.signInWithCredential(googleCredential);
    }else{
      return null;
    }
    return await completeMagicWriteMigration(targetUser,legacyApp,credential.user);
  }catch(error){
    if(isMissingLegacyCredential(error)) return null;
    throw error;
  }
}

async function createUWriteAccountFromMagicWrite(email,password){
  const legacyApp=getLegacyFirebaseApp();
  const legacyAuth=legacyApp.auth();
  let legacyUser;
  try{
    legacyUser=(await legacyAuth.signInWithEmailAndPassword(email,password)).user;
  }catch(error){
    if(isMissingLegacyCredential(error)) return null;
    throw error;
  }
  try{
    if(!legacyUser.emailVerified) return null;
    let targetCredential;
    let created=false;
    try{
      targetCredential=await fbAuth.createUserWithEmailAndPassword(email,password);
      created=true;
    }catch(error){
      if(error?.code!=='auth/email-already-in-use') throw error;
      targetCredential=await fbAuth.signInWithEmailAndPassword(email,password);
    }
    let migration=null;
    let migrationError=null;
    try{
      migration=await completeMagicWriteMigration(targetCredential.user,legacyApp,legacyUser);
    }catch(error){
      migrationError=error;
    }
    return {credential:targetCredential,migration,migrationError,created};
  }finally{
    if(legacyAuth.currentUser?.uid===legacyUser.uid){
      try{ await legacyAuth.signOut(); }
      catch(error){ console.warn('MagicWrite: Die temporäre Anmeldung konnte nicht beendet werden.',error); }
    }
  }
}

function formatAccountName(displayName){
  const trimmedName = typeof displayName === 'string' ? normalizeEmailName(displayName).trim() : '';
  return trimmedName ? trimmedName.split(/\s+/)[0] : '';
}

function accountAvatarInitials(label){
  const accountLabel = typeof label === 'string' ? label.trim().slice(0, 120) : '';
  const source = accountLabel.includes('@') ? accountLabel.slice(0, accountLabel.lastIndexOf('@')) : accountLabel;
  const language = window.getAppLanguage?.() === 'en' ? 'en-US' : 'de-DE';
  return source.split(/[\s._-]+/).filter(Boolean).slice(0, 2)
    .map(part => Array.from(part)[0].toLocaleUpperCase(language))
    .join('') || 'u';
}

function readCachedAuthProfile(){
  try{
    const profile = JSON.parse(localStorage.getItem(AUTH_PROFILE_CACHE_KEY) || 'null');
    if(!profile || typeof profile !== 'object' || Array.isArray(profile)) return null;
    return {
      displayName: formatAccountName(profile.displayName),
      photoURL: typeof profile.photoURL === 'string' ? profile.photoURL : ''
    };
  }catch(err){
    console.warn('uWrite: Das gespeicherte Offline-Profil konnte nicht gelesen werden.', err);
    return null;
  }
}

function cacheAuthProfile(user){
  try{
    localStorage.setItem(AUTH_PROFILE_CACHE_KEY, JSON.stringify({
      displayName: formatAccountName(user.displayName),
      photoURL: user.photoURL || ''
    }));
  }catch(err){
    console.warn('uWrite: Das Offline-Profil konnte nicht gespeichert werden.', err);
  }
}

function clearCachedAuthProfile(){
  try{
    localStorage.removeItem(AUTH_PROFILE_CACHE_KEY);
  }catch(err){
    console.warn('uWrite: Das gespeicherte Offline-Profil konnte nicht gelöscht werden.', err);
  }
}

// DELETE ALL  (local + Firebase)
// ═══════════════════════════════════════════════════════════
async function confirmDeleteAll(){
  const confirmed=await window.showConfirmationDialog({
    title:'Alle Zeichen löschen?',
    description:'Alle aufgenommenen Zeichen und eigenen Symbole werden lokal und in der Cloud dauerhaft gelöscht. Das lässt sich nicht rückgängig machen.',
    confirmLabel:'Alle Zeichen löschen'
  });
  if(!confirmed) return;
  const deletedGlyphs=Object.keys(store.g||{});
  store.g = {};
  store.revision++;
  await persistProfile();
  // Clear custom symbols too
  customChars = [];
  curCustomIdx = -1;
  localStorage.setItem('mw-custom-chars', '[]');
  _dirty.customChars=true;
  buildCustomGrid();
  if(deletedGlyphs.length) scheduleManualSync(deletedGlyphs);
  else scheduleSync();
  buildGrid(); refreshChar(); updateProg(); schedRender();
  closeSettings();
  showToast('Alle Zeichen und eigene Symbole gelöscht');
}

// ═══════════════════════════════════════════════════════════
// EXPORT – PNG
// ── INIT ──────────────────────────────────────────────────
function initFirebase(){
  // Check if config has been filled in
  if(FIREBASE_CONFIG.apiKey === 'YOUR_API_KEY'){
    console.info('uWrite: Firebase nicht konfiguriert. Lies firebase_setup_guide.md.');
    return;
  }
  try{
    fbApp       = firebase.initializeApp(FIREBASE_CONFIG);
    fbAuth      = firebase.auth();
    fbDb        = firebase.database();
    fbReady     = true;

    // Auth state
    fbAuth.onAuthStateChanged(async user => {
      fbUser = user;
      authStateResolved = true;
      const isEmailUser = isEmailPasswordUser(user);
      const wasEmailVerified = Boolean(user?.emailVerified);
      if(isEmailUser && !wasEmailVerified){
        openVerifyRequiredModal();
        startEmailVerificationPolling();
        setSyncStatus('idle');
      }
      if(user) cacheAuthProfile(user);
      else if(deviceIsOnline) clearCachedAuthProfile();
      updateAuthUI(user);
      updateAccountSection();
      window.dispatchEvent(new Event('uwrite-auth-change'));
      if(user){
        if(isEmailUser){
          try{
            await user.reload();
            fbUser = fbAuth.currentUser;
          }catch(error){
            console.error('uWrite: E-Mail-Verifizierungsstatus konnte nicht aktualisiert werden.', error);
          }
        }
        if(isEmailUser && !fbAuth.currentUser?.emailVerified){
          openVerifyRequiredModal();
          startEmailVerificationPolling();
          setSyncStatus('idle');
          return;
        }
        if(isEmailUser && !wasEmailVerified){
          try{
            await fbUser.getIdToken(true);
          }catch(error){
            console.error('uWrite: Verifizierungsstatus konnte nicht aktiviert werden.', error);
            openVerifyRequiredModal();
            startEmailVerificationPolling();
            setSyncStatus('idle');
            return;
          }
        }
        stopEmailVerificationPolling();
        closeVerifyRequiredModal();
        // MUST await: subscribeToFirebase fires immediately on attach and would
        // overwrite pending local changes before the merge modal can appear.
        await loadFromFirebase();
        subscribeToFirebase();
      } else {
        stopEmailVerificationPolling();
        unsubscribeFromFirebase();
        closeVerifyRequiredModal();
        setSyncStatus('idle');
      }
    });

    // Online / offline detection
    fbDb.ref('.info/connected').on('value', snap => {
      if(snap.val() === true && fbUser){
        setSyncStatus(deviceIsOnline ? 'synced' : 'offline');
      } else if(snap.val() === false && fbUser){
        setSyncStatus('offline');
      }
    });

  }catch(err){
    console.error('Firebase Initialisierung fehlgeschlagen:', err);
  }
}

let emailVerificationPollTimer = null;
function isEmailPasswordUser(user){
  return Boolean(user?.providerData?.some(provider => provider.providerId === 'password'));
}
function startEmailVerificationPolling(){
  if(emailVerificationPollTimer !== null) return;
  emailVerificationPollTimer = window.setInterval(() => {
    if(document.visibilityState === 'hidden') return;
    const loginModal = document.getElementById('login-modal');
    if(loginModal?.classList.contains('open')) return checkVerificationStatus(true);
    return checkVerificationAndLoad(true);
  }, 10000);
}
function stopEmailVerificationPolling(){
  if(emailVerificationPollTimer === null) return;
  window.clearInterval(emailVerificationPollTimer);
  emailVerificationPollTimer = null;
}

// ── SYNC STATUS BADGE ──────────────────────────────────────
function setSyncStatus(status){
  const badge = syncBadgeElement;
  if(!badge) return;
  const cfg = {
    idle:     { label: '', cls: 'sync-idle' },
    synced:   { label: 'Mit Firebase synchronisiert', cls: 'sync-ok' },
    pending:  { label: 'Änderungen warten auf Synchronisierung', cls: 'sync-pending' },
    syncing:  { label: 'Synchronisierung läuft', cls: 'sync-progress' },
    offline:  { label: 'Offline', cls: 'sync-offline' },
    error:    { label: 'Synchronisierung fehlgeschlagen', cls: 'sync-error' },
  };
  const c = cfg[status] || cfg.idle;
  badge.className = 'sync-badge ' + c.cls;
  badge.hidden = status === 'idle';
  badge.title = c.label;
  badge.setAttribute('aria-label', c.label);
  badge.setAttribute('aria-hidden', status === 'idle' ? 'true' : 'false');
}

// ── AUTH UI ────────────────────────────────────────────────
function updateAuthUI(user){
  const btn = document.getElementById('auth-btn');
  const skeleton = document.getElementById('auth-skeleton');
  if(!btn) return;
  const cachedProfile = !user ? readCachedAuthProfile() : null;
  const showSkeleton = deviceIsOnline && !authStateResolved;
  if(skeleton) skeleton.hidden = !showSkeleton;
  btn.hidden = showSkeleton || (!deviceIsOnline && !user && !cachedProfile);

  if(user || (!deviceIsOnline && cachedProfile)){
    const profile = user || cachedProfile;
    const isEmailUser = user && user.providerData && user.providerData.some(p => p.providerId === 'password');
    const photoURL = user && isEmailUser ? '' : profile.photoURL;
    const formattedName = formatAccountName(profile.displayName);
    const name = formattedName || (user && user.email ? user.email.split('@')[0] : 'Konto');
    const nameStr = formattedName || name;
    const avatarLabel = profile.displayName || (user && user.email) || name;
    const avatarWrap = document.createElement('span');
    avatarWrap.className = 'account-avatar-wrap';
    btn.replaceChildren();
    const appendFallbackAvatar = () => {
      const avatar = document.createElement('div');
      avatar.className = 'user-avatar-initial';
      avatar.textContent = accountAvatarInitials(avatarLabel);
      avatarWrap.appendChild(avatar);
    };
    if(photoURL){
      const img = document.createElement('img');
      img.src = photoURL;
      img.style.cssText = 'width:22px;height:22px;border-radius:50%;object-fit:cover;flex-shrink:0';
      img.onerror = () => {
        img.remove();
        appendFallbackAvatar();
      };
      avatarWrap.appendChild(img);
    } else {
      appendFallbackAvatar();
    }
    if(syncBadgeElement) avatarWrap.appendChild(syncBadgeElement);
    btn.appendChild(avatarWrap);
    const span = document.createElement('span');
    span.className = 'account-name-label';
    span.textContent = nameStr;
    btn.appendChild(span);
    btn.title = user ? (user.email || '') : name;
    btn.disabled = !deviceIsOnline && !user;
    setSyncStatus(deviceIsOnline ? 'synced' : 'offline');
  } else {
    btn.innerHTML = '<i data-lucide="user" style="width:13px;height:13px"></i>Anmelden';
    if(syncBadgeElement) btn.appendChild(syncBadgeElement);
    btn.disabled = false;
    btn.title = '';
    if(!showSkeleton && !localStorage.getItem('mw-auth-pulse-shown')){
      localStorage.setItem('mw-auth-pulse-shown','1');
      requestAnimationFrame(()=>{btn.classList.add('auth-pulse');setTimeout(()=>btn.classList.remove('auth-pulse'),1200);});
    }
    if(window.lucide) lucide.createIcons();
    setSyncStatus('idle');
  }
}

// ── ACCOUNT SECTION IN SETTINGS ───────────────────────────
function updateAccountSection(){
  const loggedIn  = document.getElementById('account-section-logged-in');
  const loggedOut = document.getElementById('account-section-logged-out');
  if(!loggedIn || !loggedOut) return;
  window.refreshUMateQuota?.();

  if(fbUser){
    loggedIn.style.display  = 'flex';
    loggedOut.style.display = 'none';
    const photo = document.getElementById('account-photo');
    const name  = document.getElementById('account-name');
    const email = document.getElementById('account-email');
    if(photo){
      const _isEmail = fbUser.providerData && fbUser.providerData.some(p=>p.providerId==='password');
      if(fbUser.photoURL && !_isEmail){
        photo.src=fbUser.photoURL; photo.style.display='';
        const fb = document.getElementById('account-photo-fallback');
        if(fb) fb.style.display='none';
      } else {
        photo.style.display='none';
        const fb = document.getElementById('account-photo-fallback');
        if(fb){ fb.style.display='flex'; if(window.lucide) lucide.createIcons(); }
      }
    }
    if(name)  name.textContent  = normalizeEmailName(fbUser.displayName || '') || fbUser.email?.split('@')[0] || 'Nutzer';
    if(email){
      const verified = fbUser.emailVerified;
      const providerIds = fbUser.providerData.map(p => p.providerId);
      const isEmailUser = providerIds.includes('password');
      email.innerHTML = (fbUser.email || '') +
        (isEmailUser && !verified
          ? ' <span class="lm-unverified-badge"><i data-lucide="alert-triangle" style="width:10px;height:10px;vertical-align:middle"></i> nicht bestätigt</span>'
          : '');
      // Offer to resend verification if unverified
      const resendBtn = document.getElementById('account-resend-verify');
      if(resendBtn) resendBtn.style.display = isEmailUser && !verified ? 'inline-flex' : 'none';
      // Show password-change section only for email/password accounts
      const pwSection = document.getElementById('pw-change-section');
      if(pwSection) pwSection.style.display = isEmailUser ? 'flex' : 'none';
    }
    // Update glyph-count progress bar
    updateGlyphLimitBar();
  } else {
    loggedIn.style.display  = 'none';
    loggedOut.style.display = 'flex';
    const pwSection=document.getElementById('pw-change-section');
    if(pwSection) pwSection.style.display='none';
  }
  window.refreshPlanAccountUI?.();
  if(window.lucide) lucide.createIcons();
}

// ── AUTH BUTTON HANDLER ────────────────────────────────────
function handleAuthBtn(e){
  if(!deviceIsOnline && !fbUser) return;
  if(fbUser){
    if(e) e.stopPropagation();
    toggleUserMenu();
  } else {
    openLoginModal();
  }
}

function toggleUserMenu(){
  const dd = document.getElementById('user-menu-dropdown');
  if(!dd) return;
  const isOpen = dd.style.display === 'flex';
  closeAllDropdowns();          // always close everything first
  if(!isOpen){                  // was closed → open it
    const wrap = document.getElementById('user-menu-wrap');
    const r = wrap ? wrap.getBoundingClientRect() : null;
    if(r){
      dd.style.position = 'fixed';
      dd.style.top  = (r.bottom + 6) + 'px';
      dd.style.right= (window.innerWidth - r.right) + 'px';
      dd.style.left = 'auto';
    }
    dd.style.display = 'flex';
    if(window.lucide) lucide.createIcons();
  }
}

function closeUserMenu(){
  const dd = document.getElementById('user-menu-dropdown');
  if(dd) dd.style.display = 'none';
}

// ── UNIFIED DROPDOWN MANAGEMENT ───────────────────────────────────────────
// Close ALL open dropdowns (ensures at most one is open at a time).
function closeAllDropdowns(){
  closeExportMenu();
  closeUserMenu();
}

// Single global listener: any click that didn't originate inside an open
// dropdown (and wasn't stopped by a trigger button) closes everything.
document.addEventListener('click', e => {
  const expMenu  = document.getElementById('exp-menu');
  const userMenu = document.getElementById('user-menu-dropdown');
  const inExp    = expMenu  && expMenu.contains(e.target);
  const inUser   = userMenu && userMenu.contains(e.target);
  if(!inExp && !inUser) closeAllDropdowns();
});

// Close on scroll / resize / orientation so fixed positions never drift.
document.getElementById('app-header')?.addEventListener('scroll', closeAllDropdowns, { passive: true });
window.addEventListener('resize',            closeAllDropdowns, { passive: true });
window.addEventListener('orientationchange', closeAllDropdowns, { passive: true });

// ── SIGN IN ────────────────────────────────────────────────
async function signInWithGoogle(){
  if(!deviceIsOnline) return;
  if(!fbReady){ showToast('Firebase nicht konfiguriert – lies die Einrichtungsanleitung'); return; }
  try{
    const provider = new firebase.auth.GoogleAuthProvider();
    const credential=await fbAuth.signInWithPopup(provider);
    const googleCredential=firebase.auth.GoogleAuthProvider.credentialFromResult(credential);
    try{
      await tryMigrateMagicWriteUser(credential.user,{googleCredential});
    }catch(error){
      console.error('MagicWrite-Übernahme fehlgeschlagen:',error);
      showToast('Anmeldung erfolgreich. Die MagicWrite-Übernahme konnte gerade nicht abgeschlossen werden.');
    }
    closeLoginModal();
  }catch(err){
    if(err.code === 'auth/popup-closed-by-user' || err.code === 'auth/cancelled-popup-request') return;
    const popupErrors = {
      'auth/popup-blocked': 'Der Browser hat das Google-Anmeldefenster blockiert. Bitte Pop-ups erlauben oder uWrite im Browser öffnen und erneut versuchen.',
      'auth/operation-not-supported-in-this-environment': 'Google-Pop-ups werden in dieser Umgebung nicht unterstützt. Bitte uWrite in Safari oder Chrome öffnen und erneut versuchen.'
    };
    showToast(popupErrors[err.code] || 'Anmeldung fehlgeschlagen: ' + (err.message || err.code));
  }
}

function closeLogoutConfirm(){
  document.getElementById('logout-confirm-modal')?.classList.remove('open');
}

const ACCOUNT_PASSWORD_RESET_COOLDOWN_MS = 60_000;
let accountPasswordResetCooldownUntil = 0;
let accountPasswordResetInterval = null;
let accountPasswordResetPending = false;

function clearAccountPasswordResetInterval(){
  if(accountPasswordResetInterval === null) return;
  clearInterval(accountPasswordResetInterval);
  accountPasswordResetInterval = null;
}

function updateAccountPasswordResetButton(){
  const button = document.getElementById('account-password-reset-btn');
  const label = document.getElementById('account-password-reset-label');
  if(!button || !label){
    clearAccountPasswordResetInterval();
    return 0;
  }

  const secondsLeft = Math.max(0, Math.ceil((accountPasswordResetCooldownUntil-Date.now())/1000));
  if(secondsLeft === 0){
    clearAccountPasswordResetInterval();
    accountPasswordResetCooldownUntil = 0;
    button.disabled = accountPasswordResetPending;
    label.textContent = window.translateAppText?.('Passwort per E-Mail zurücksetzen') || 'Passwort per E-Mail zurücksetzen';
    return 0;
  }

  button.disabled = true;
  const template = window.translateAppText?.('Erneut senden in {seconds}s') || 'Erneut senden in {seconds}s';
  label.textContent = template.replace('{seconds}', String(secondsLeft));
  return secondsLeft;
}

function resumeAccountPasswordResetCooldown(){
  clearAccountPasswordResetInterval();
  const secondsLeft = updateAccountPasswordResetButton();
  if(secondsLeft > 0 && document.getElementById('settings-modal')?.classList.contains('open')){
    accountPasswordResetInterval = setInterval(updateAccountPasswordResetButton, 1000);
  }
}

function pauseAccountPasswordResetCooldown(){
  clearAccountPasswordResetInterval();
}

window.addEventListener('uwrite-language-change', updateAccountPasswordResetButton);

async function sendAccountPasswordReset(){
  if(!fbReady||!fbUser?.email){showToast('Bitte zuerst mit einer E-Mail-Adresse anmelden.');return;}
  if(accountPasswordResetPending || Date.now() < accountPasswordResetCooldownUntil) return;
  clearAccountPasswordResetInterval();
  accountPasswordResetPending = true;
  updateAccountPasswordResetButton();
  try{
    await fbAuth.sendPasswordResetEmail(fbUser.email);
    accountPasswordResetPending = false;
    accountPasswordResetCooldownUntil = Date.now() + ACCOUNT_PASSWORD_RESET_COOLDOWN_MS;
    resumeAccountPasswordResetCooldown();
    showToast('Link zum Zurücksetzen wurde gesendet.');
  }catch(err){
    accountPasswordResetPending = false;
    updateAccountPasswordResetButton();
    showToast(err?.message||'Passwort-Reset-E-Mail konnte nicht gesendet werden.');
  }
}

// ── SIGN OUT ───────────────────────────────────────────────
async function signOutUser(){
  if(isEmailPasswordUser(fbUser) && !fbUser.emailVerified){
    await confirmSignOut();
    return;
  }
  const modal=document.getElementById('logout-confirm-modal');
  if(modal&&!modal.classList.contains('open')){
    modal.classList.add('open');
    return;
  }
  await confirmSignOut();
}

async function confirmSignOut(){
  if(!fbAuth) return;
  try{
    document.getElementById('logout-confirm-modal')?.classList.remove('open');
    await fbAuth.signOut();
    clearCachedAuthProfile();
    closeSettings();
    showToast('Abgemeldet');
  }catch(err){
    showToast('Fehler beim Abmelden');
  }
}

// ── LOGIN MODAL NAVIGATION ─────────────────────────────────
const LM_SCREENS = ['pick','login','register','reset','verify'];

function loginScreen(name){
  LM_SCREENS.forEach(s => {
    const el = document.getElementById('lms-' + s);
    if(el) el.style.display = s === name ? 'flex' : 'none';
  });
  // Focus first input on email screens
  const focusMap = { login:'li-email', register:'re-email', reset:'rs-email' };
  if(focusMap[name]){
    setTimeout(()=>{ const el=document.getElementById(focusMap[name]); if(el) el.focus(); }, 60);
  }
  if(window.lucide) lucide.createIcons();
}

function openLoginModal(){
  if(!deviceIsOnline) return;
  document.getElementById('login-modal').classList.add('open');
  loginScreen('pick');
}
function closeLoginModal(){
  document.getElementById('login-modal').classList.remove('open');
  if(window._installPromptPending) setTimeout(()=>window.showInstallNudge?.(), 360);
}

// ── HELPER: translate Firebase error codes to German ───────
function firebaseErrorMsg(code){
  const map = {
    'auth/invalid-credential':       'Falsche E-Mail-Adresse oder falsches Passwort.',
    'auth/wrong-password':           'Falsches Passwort. Bitte nochmals versuchen.',
    'auth/user-not-found':           'Kein Konto mit dieser E-Mail-Adresse gefunden.',
    'auth/email-already-in-use':     'Diese E-Mail-Adresse wird bereits für ein Konto verwendet.',
    'auth/weak-password':            'Das Passwort muss mindestens 6 Zeichen lang sein.',
    'auth/invalid-email':            'Ungültige E-Mail-Adresse.',
    'auth/too-many-requests':        'Zu viele Versuche. Bitte warte einen Moment und versuche es erneut.',
    'auth/network-request-failed':   'Netzwerkfehler. Bitte Internetverbindung prüfen.',
    'auth/user-disabled':            'Dieses Konto wurde deaktiviert.',
    'auth/operation-not-allowed':    'Diese Anmeldemethode ist nicht aktiviert.',
    'auth/requires-recent-login':    'Bitte erneut anmelden und dann nochmal versuchen.',
    'auth/popup-closed-by-user':     '',
    'auth/popup-blocked':            'Popup wurde blockiert. Bitte Popup-Blocker deaktivieren.',
  };
  return map[code] || ('Fehler: ' + (code || 'Unbekannt'));
}

function lmShowError(prefix, msg){
  const el = document.getElementById(prefix + '-err');
  if(!el) return;
  el.textContent = msg;
  el.classList.toggle('show', !!msg);
  // Mark inputs with error class
  const inputs = el.closest('.lm-input-group')?.querySelectorAll('.lm-input');
  if(inputs) inputs.forEach(i => i.classList.toggle('error', !!msg));
}

function lmClearError(prefix){
  const el = document.getElementById(prefix + '-err');
  if(!el) return;
  el.classList.remove('show');
  const inputs = el.closest('.lm-input-group')?.querySelectorAll('.lm-input');
  if(inputs) inputs.forEach(i => i.classList.remove('error'));
}

function lmTogglePw(inputId, btn){
  const input = document.getElementById(inputId);
  if(!input) return;
  const isHidden = input.type === 'password';
  input.type = isHidden ? 'text' : 'password';
  btn.innerHTML = isHidden
    ? '<i data-lucide="eye-off" style="width:15px;height:15px"></i>'
    : '<i data-lucide="eye" style="width:15px;height:15px"></i>';
  if(window.lucide) lucide.createIcons();
}

function lmSetLoading(btnId, loading){
  const btn = document.getElementById(btnId);
  if(!btn) return;
  btn.disabled = loading;
  if(loading){
    btn.dataset.orig = btn.textContent;
    btn._hideAppLoading = window.showAppLoading?.();
  }else{
    btn._hideAppLoading?.();
    delete btn._hideAppLoading;
  }
  btn.textContent = loading ? 'Bitte warten…' : (btn.dataset.orig || btn.textContent);
}

// ── EMAIL SIGN IN ──────────────────────────────────────────
async function signInWithEmail(){
  if(!deviceIsOnline) return;
  if(!fbReady){ showToast('Firebase nicht konfiguriert'); return; }
  const email = (document.getElementById('li-email')?.value||'').trim();
  const pw    =  document.getElementById('li-pw')?.value || '';
  if(!email || !pw){ lmShowError('li','Bitte E-Mail und Passwort eingeben.'); return; }
  lmClearError('li');
  lmSetLoading('li-btn', true);
  try{
    let cred;
    let migration=null;
    let createdFromMagicWrite=false;
    try{
      cred=await fbAuth.signInWithEmailAndPassword(email,pw);
    }catch(signInError){
      if(!['auth/user-not-found','auth/invalid-credential'].includes(signInError?.code)) throw signInError;
      const migrated=await createUWriteAccountFromMagicWrite(email,pw);
      if(!migrated) throw signInError;
      cred=migrated.credential;
      migration=migrated.migration;
      createdFromMagicWrite=migrated.created;
      if(migrated.migrationError){
        console.error('MagicWrite-Übernahme fehlgeschlagen:',migrated.migrationError);
        showToast('Konto erstellt. Die MagicWrite-Übernahme konnte gerade nicht abgeschlossen werden.');
      }
    }
    if(!migration){
      try{
        migration=await tryMigrateMagicWriteUser(cred.user,{password:pw});
      }catch(error){
        console.error('MagicWrite-Übernahme fehlgeschlagen:',error);
        showToast('Anmeldung erfolgreich. Die MagicWrite-Übernahme konnte gerade nicht abgeschlossen werden.');
      }
    }
    // Check email verification
    if(!cred.user.emailVerified&&!migration?.emailVerified){
      if(createdFromMagicWrite) await cred.user.sendEmailVerification();
      document.getElementById('verify-email-addr').textContent = cred.user.email;
      loginScreen('verify');
      lmSetLoading('li-btn', false);
      return;
    }
    closeLoginModal();
  }catch(err){
    lmShowError('li', firebaseErrorMsg(err.code));
  }finally{
    lmSetLoading('li-btn', false);
  }
}

// ── EMAIL REGISTER ─────────────────────────────────────────
async function registerWithEmail(){
  if(!deviceIsOnline) return;
  if(!fbReady){ showToast('Firebase nicht konfiguriert'); return; }
  const email = (document.getElementById('re-email')?.value||'').trim();
  const pw    =  document.getElementById('re-pw')?.value  || '';
  const pw2   =  document.getElementById('re-pw2')?.value || '';
  if(!email || !pw || !pw2){ lmShowError('re','Bitte alle Felder ausfüllen.'); return; }
  if(pw !== pw2){ lmShowError('re','Die Passwörter stimmen nicht überein.'); return; }
  if(pw.length < 6){ lmShowError('re','Das Passwort muss mindestens 6 Zeichen lang sein.'); return; }
  lmClearError('re');
  lmSetLoading('re-btn', true);
  try{
    const cred = await fbAuth.createUserWithEmailAndPassword(email, pw);
    let migration=null;
    try{
      migration=await tryMigrateMagicWriteUser(cred.user,{password:pw});
    }catch(error){
      console.error('MagicWrite-Übernahme fehlgeschlagen:',error);
      showToast('Konto erstellt. Die MagicWrite-Übernahme konnte gerade nicht abgeschlossen werden.');
    }
    if(migration?.emailVerified){
      closeLoginModal();
    }else{
      await cred.user.sendEmailVerification();
      document.getElementById('verify-email-addr').textContent = cred.user.email;
      loginScreen('verify');
    }
  }catch(err){
    lmShowError('re', firebaseErrorMsg(err.code));
  }finally{
    lmSetLoading('re-btn', false);
  }
}

// ── PASSWORD RESET ─────────────────────────────────────────
async function sendPasswordReset(){
  if(!fbReady){ showToast('Firebase nicht konfiguriert'); return; }
  const email = (document.getElementById('rs-email')?.value||'').trim();
  if(!email){ lmShowError('rs','Bitte E-Mail-Adresse eingeben.'); return; }
  lmClearError('rs');
  lmSetLoading('rs-btn', true);
  try{
    await fbAuth.sendPasswordResetEmail(email);
    showToast('Link zum Zurücksetzen wurde gesendet ✓');
    loginScreen('login');
    const li = document.getElementById('li-email');
    if(li) li.value = email;
  }catch(err){
    lmShowError('rs', firebaseErrorMsg(err.code));
  }finally{
    lmSetLoading('rs-btn', false);
  }
}

// ── EMAIL VERIFICATION ─────────────────────────────────────
async function checkVerificationStatus(silent = false){
  await refreshEmailVerification(true, silent);
}

// ── VERIFY REQUIRED MODAL ──────────────────────────────────
function openVerifyRequiredModal(){
  // If login modal is already open (e.g. user just registered/signed in),
  // the lms-verify screen inside it is sufficient — don't double-show.
  const loginModal = document.getElementById('login-modal');
  if(loginModal && loginModal.classList.contains('open')) return;

  const modal = document.getElementById('verify-required-modal');
  if(!modal) return;
  const emailEl = document.getElementById('verify-req-email-addr');
  if(emailEl && fbUser) emailEl.textContent = fbUser.email || '';
  modal.classList.add('open');
  if(window.lucide) lucide.createIcons();
  modal.querySelector('button')?.focus();
}
function closeVerifyRequiredModal(){
  if(isEmailPasswordUser(fbUser) && !fbUser.emailVerified) return;
  stopEmailVerificationPolling();
  const modal = document.getElementById('verify-required-modal');
  if(modal) modal.classList.remove('open');
}
async function refreshEmailVerification(isLoginFlow, silent = false){
  if(!fbUser || verificationCheckInProgress) return;
  verificationCheckInProgress = true;
  try{
    await fbAuth.currentUser.reload();
    fbUser = fbAuth.currentUser;
    if(fbUser?.emailVerified){
      await fbUser.getIdToken(true);
      stopEmailVerificationPolling();
      closeLoginModal();
      closeVerifyRequiredModal();
      updateAccountSection();
      await loadFromFirebase();
      subscribeToFirebase();
      if(!silent) showToast(isLoginFlow ? 'E-Mail bestätigt ✓ Willkommen!' : 'E-Mail bestätigt ✓ Daten werden geladen…');
    } else {
      openVerifyRequiredModal();
      startEmailVerificationPolling();
      if(!silent) showToast('E-Mail noch nicht bestätigt – bitte Link im Posteingang anklicken');
    }
  }catch(err){
    console.error('uWrite: E-Mail-Verifizierung konnte nicht geprüft werden.', err);
    if(!silent) showToast('Fehler beim Prüfen: ' + (err.message || err.code));
  }finally{
    verificationCheckInProgress = false;
  }
}
let verificationCheckInProgress = false;
async function checkVerificationAndLoad(silent = false){
  await refreshEmailVerification(false, silent);
}
async function resendVerificationEmailModal(){
  if(!fbUser) return;
  try{
    await fbUser.sendEmailVerification();
    showToast('Bestätigungs-E-Mail erneut gesendet ✓');
  }catch(err){
    const msg = err.code === 'auth/too-many-requests'
      ? 'Zu viele Versuche – bitte warte einen Moment'
      : 'Fehler beim Senden: ' + (err.message || err.code);
    showToast(msg);
  }
}

async function resendVerificationEmail(){
  if(!fbUser) return;
  try{
    await fbUser.sendEmailVerification();
    showToast('Bestätigungs-E-Mail erneut gesendet ✓');
  }catch(err){
    const msg = err.code === 'auth/too-many-requests'
      ? 'Zu viele Versuche – bitte warte einen Moment'
      : 'Fehler beim Senden: ' + (err.message || err.code);
    showToast(msg);
  }
}

// ── RE-AUTH MODAL ──────────────────────────────────────────
function openReauthModal(){
  document.getElementById('reauth-modal').classList.add('open');
  const inp = document.getElementById('reauth-pw');
  if(inp){ inp.value=''; inp.classList.remove('error'); }
  const err = document.getElementById('reauth-err');
  if(err) err.classList.remove('show');
  setTimeout(()=>{ if(inp) inp.focus(); }, 60);
  if(window.lucide) lucide.createIcons();
}
function closeReauthModal(){
  document.getElementById('reauth-modal').classList.remove('open');
}

async function reauthAndDelete(){
  if(!fbUser) return;
  const pw = document.getElementById('reauth-pw')?.value || '';
  if(!pw){
    const err = document.getElementById('reauth-err');
    if(err){ err.textContent='Bitte Passwort eingeben.'; err.classList.add('show'); }
    return;
  }
  try{
    const credential = firebase.auth.EmailAuthProvider.credential(fbUser.email, pw);
    await fbUser.reauthenticateWithCredential(credential);
    closeReauthModal();
    await queueAccountDeletion();
  }catch(err){
    const errEl = document.getElementById('reauth-err');
    if(errEl){
      errEl.textContent = err.code?.startsWith('auth/')
        ? firebaseErrorMsg(err.code) || 'Falsches Passwort.'
        : err.message || 'Das Konto konnte nicht gelöscht werden.';
      errEl.classList.add('show');
      const inp = document.getElementById('reauth-pw');
      if(inp) inp.classList.add('error');
    }
  }
}

// ── ACCOUNT MANAGEMENT ─────────────────────────────────────
async function deleteAccount(){
  if(!fbUser) return;
  const confirmed=await window.showConfirmationDialog({
    title:'Konto löschen?',
    description:'Dein Konto, alle Cloud-Daten und deine Supportunterhaltungen werden zur Löschung eingereiht. Lokale Daten bleiben erhalten.',
    confirmLabel:'Konto löschen'
  });
  if(!confirmed) return;

  const providerIds = fbUser.providerData.map(p => p.providerId);
  const isEmailUser = providerIds.includes('password');

  try{
    await queueAccountDeletion();
  }catch(err){
    if(err.code === 'auth/requires-recent-login'){
      if(isEmailUser){
        openReauthModal();
      } else {
        try{
          const provider = new firebase.auth.GoogleAuthProvider();
          await fbUser.reauthenticateWithPopup(provider);
          await queueAccountDeletion();
        }catch(reauthErr){
          if(reauthErr.code !== 'auth/popup-closed-by-user'){
            showToast('Fehler beim Löschen: ' + (reauthErr.message || reauthErr.code));
          }
        }
      }
    } else {
      showToast('Fehler beim Löschen: ' + (err.message || err.code));
    }
  }
}

async function resetAccount(){
  const confirmed=await window.showConfirmationDialog({
    title:'Alle Daten zurücksetzen?',
    description:'Zeichen, eigene Symbole und Einstellungen werden lokal und in der Cloud gelöscht. Dein Konto bleibt bestehen.',
    confirmLabel:'Alle Daten zurücksetzen'
  });
  if(!confirmed) return;
  try{
    if(fbUser?.emailVerified) await deleteCloudProfile();
    // Clear local data
    store.g = {};
    store.revision++;
    await persistProfile();
    customChars = [];
    localStorage.setItem('mw-custom-chars', '[]');
    unknownSymbolPref = 'ask';
    saveUnknownPref();
    updateSettingsUnknownRadio();
    localStorage.removeItem('mw-theme');
    document.cookie = 'mw-settings=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/';
    // Reload UI
    buildGrid(); refreshChar(); updateProg(); schedRender();
    setThemeQuiet('auto'); document.documentElement.dataset.theme = 'auto';
    buildCustomGrid();
    closeSettings();
    showToast('Konto zurückgesetzt ✓');
  }catch(err){
    showToast('Fehler beim Zurücksetzen: ' + (err.message || err.code));
  }
}

// ── GLYPH LIMIT BAR ─────────────────────────────────────────
function updateGlyphLimitBar(){
  // Storage meter is only shown (and meaningful) when the user is logged in
  const section = document.getElementById('acct-storage-section');
  if(section) section.style.display = fbUser ? 'block' : 'none';
  if(!fbUser) return; // no limit when offline

  const bytes  = store ? store.toJSON().length : 0;
  const usedKB = Math.round(bytes / 1024);
  const pct    = Math.min(100, Math.round(bytes / MAX_GLYPH_BYTES * 100));
  const bar    = document.getElementById('acct-limit-bar');
  const pctEl  = document.getElementById('acct-storage-pct');
  const usedEl = document.getElementById('acct-storage-used');
  if(bar){
    bar.style.width = pct + '%';
    bar.classList.toggle('warn',   pct >= 75 && pct < 90);
    bar.classList.toggle('danger', pct >= 90);
  }
  if(pctEl)  pctEl.textContent  = pct;
  if(usedEl) usedEl.textContent = usedKB;
}

// ── PASSWORD CHANGE ──────────────────────────────────────────
function togglePwChangeForm(){
  const form = document.getElementById('pw-change-form');
  if(!form) return;
  const isOpen = form.style.display !== 'none' && form.style.display !== '';
  form.style.display = isOpen ? 'none' : 'flex';
  ['pw-old','pw-new','pw-new2'].forEach(id=>{
    const input=document.getElementById(id);
    if(input) input.value='';
  });
  const errEl=document.getElementById('pw-change-err');
  if(errEl){ errEl.textContent=''; errEl.classList.remove('show'); }
  if(!isOpen) requestAnimationFrame(()=>document.getElementById('pw-old')?.focus());
}

async function doChangePassword(){
  if(!fbUser) return;
  const pwOld = document.getElementById('pw-old')?.value?.trim() || '';
  const pwNew = document.getElementById('pw-new')?.value || '';
  const pwNewConfirm = document.getElementById('pw-new2')?.value || '';
  const errEl = document.getElementById('pw-change-err');
  const btn   = document.getElementById('pw-change-btn');
  const buttonLabel='Passwort speichern';

  const setErr = msg => {
    if(errEl){ errEl.textContent = msg; errEl.classList.add('show'); }
  };
  if(!pwOld || !pwNew || !pwNewConfirm){ setErr('Bitte alle drei Felder ausfüllen.'); return; }
  if(pwNew !== pwNewConfirm){ setErr('Die Passwörter stimmen nicht überein.'); return; }
  if(pwNew.length < 6){ setErr('Das neue Passwort muss mindestens 6 Zeichen haben.'); return; }
  if(errEl){ errEl.textContent = ''; errEl.classList.remove('show'); }
  if(btn){ btn.disabled = true; btn.textContent = 'Speichert…'; }

  try{
    const credential = firebase.auth.EmailAuthProvider.credential(fbUser.email, pwOld);
    await fbUser.reauthenticateWithCredential(credential);
    await fbUser.updatePassword(pwNew);
    togglePwChangeForm();
    showToast('Passwort erfolgreich geändert ✓');
  }catch(err){
    const msg = firebaseErrorMsg(err.code) || 'Fehler beim Ändern des Passworts.';
    setErr(msg);
  }finally{
    if(btn){ btn.disabled = false; btn.textContent = buttonLabel; }
  }
}


if('serviceWorker' in navigator){
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', {updateViaCache:'none'}).then(registration => {
      registration.update().catch(err => {
        console.warn('uWrite: Service-Worker-Update konnte nicht geprüft werden.', err);
      });
      if(navigator.storage?.persist){
        navigator.storage.persist().then(persisted => {
          if(!persisted) console.info('uWrite: Der Browser hat dauerhaften Offline-Speicher nicht gewährt.');
        }).catch(err => {
          console.warn('uWrite: Dauerhafter Offline-Speicher konnte nicht angefragt werden.', err);
        });
      }
    }).catch(err => {
      console.warn('uWrite: Service Worker Registrierung fehlgeschlagen.', err);
    });
  });
}


(function(){
  // Safari-only pinch gesture events (fire in addition to touch events).
  ['gesturestart','gesturechange','gestureend'].forEach(function(type){
    document.addEventListener(type, function(e){ e.preventDefault(); }, { passive:false });
  });

  // Multi-touch pinch on any non-touch-optimized browser: block it, except
  // inside the document canvas where the app implements its own pinch-zoom.
  document.addEventListener('touchmove', function(e){
    if(e.touches.length > 1 && !e.target.closest('#doc-scroll')){
      e.preventDefault();
    }
  }, { passive:false });

  // Double-tap-to-zoom: block rapid repeated taps at the same location,
  // but never inside text inputs or editable fields.
  let lastTouch = null;
  document.addEventListener('touchend', function(e){
    if(e.changedTouches.length !== 1) return;
    const touch=e.changedTouches[0];
    const now = Date.now();
    const editable=e.target instanceof Element
      ?e.target.closest('input,textarea,select,[contenteditable="true"]')
      :null;
    const isNearby=lastTouch
      &&now-lastTouch.time<=300
      &&Math.abs(touch.clientX-lastTouch.x)<=40
      &&Math.abs(touch.clientY-lastTouch.y)<=40;
    const outsideDocument=e.target instanceof Element&&!e.target.closest('#doc-scroll');
    if(isNearby&&!editable&&outsideDocument){
      e.preventDefault();
    }
    if(outsideDocument&&window.visualViewport?.scale>1.01) resetZoom();
    lastTouch={time:now,x:touch.clientX,y:touch.clientY};
  }, { passive:false });
  document.addEventListener('dblclick', function(e){
    if(e.target instanceof Element
      &&!e.target.closest('input,textarea,select,[contenteditable="true"],#doc-scroll')){
      e.preventDefault();
    }
  }, { passive:false });

  // Safety net: all form fields are styled at >=16px so iOS should never
  // auto-zoom on focus in the first place, but if the page is somehow left
  // zoomed in after a field blurs (keyboard dismiss races, older iOS
  // versions, etc.), force the visual viewport back to scale 1 -- except
  // inside the document canvas, which owns its own pinch-zoom.
  const viewportMeta = document.querySelector('meta[name="viewport"]');
  const baseViewportContent = viewportMeta ? viewportMeta.getAttribute('content') : null;
  function resetZoom(){
    if(!viewportMeta || !baseViewportContent) return;
    const viewportScale = window.visualViewport?.scale;
    if(viewportScale !== undefined && viewportScale <= 1.01) return;
    viewportMeta.setAttribute('content', baseViewportContent + ', maximum-scale=1.0');
    setTimeout(function(){ viewportMeta.setAttribute('content', baseViewportContent); }, 350);
  }
  window.visualViewport?.addEventListener('resize', resetZoom);
  document.addEventListener('focusout', function(e){
    const el = e.target;
    const nextTarget = e.relatedTarget;
    const staysInTextBar = nextTarget instanceof Element && nextTarget.closest('#text-bar');
    if(el && el.closest && el.closest('input,textarea,select') && !el.closest('#doc-scroll') && !staysInTextBar){
      resetZoom();
    }
  }, true);
})();



window.addEventListener('online', ()=>{
  deviceIsOnline = true;
  document.documentElement.classList.remove('offline');
  updateAuthUI(fbUser);
});
window.addEventListener('offline', ()=>{
  deviceIsOnline = false;
  document.documentElement.classList.add('offline');
  updateAuthUI(fbUser);
  closeLoginModal();
});
updateAuthUI(null);

Object.assign(window,{
  openLoginModal,
  closeLoginModal,
  signOutUser,
  confirmSignOut,
  closeLogoutConfirm,
  sendAccountPasswordReset,
  pauseAccountPasswordResetCooldown,
  resumeAccountPasswordResetCooldown,
  doChangePassword
});

export const publicApi = {
  checkVerificationAndLoad,
  checkVerificationStatus,
  closeAllDropdowns,
  closeLoginModal,
  closeReauthModal,
  closeUserMenu,
  closeVerifyRequiredModal,
  confirmDeleteAll,
  deleteAccount,
  doChangePassword,
  firebaseErrorMsg,
  handleAuthBtn,
  initFirebase,
  lmClearError,
  lmSetLoading,
  lmShowError,
  lmTogglePw,
  loginScreen,
  openLoginModal,
  openReauthModal,
  openVerifyRequiredModal,
  reauthAndDelete,
  registerWithEmail,
  resendVerificationEmail,
  resendVerificationEmailModal,
  resetAccount,
  sendPasswordReset,
  setSyncStatus,
  signInWithEmail,
  signInWithGoogle,
  signOutUser,
  confirmSignOut,
  closeLogoutConfirm,
  sendAccountPasswordReset,
  pauseAccountPasswordResetCooldown,
  resumeAccountPasswordResetCooldown,
  togglePwChangeForm,
  toggleUserMenu,
  updateAccountSection,
  updateAuthUI,
  updateGlyphLimitBar,
};
Object.defineProperty(window, 'LM_SCREENS', { configurable: true, get: () => LM_SCREENS });
