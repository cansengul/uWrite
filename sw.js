// uWrite – Service Worker
// Offline-PWA + Firebase

const CACHE_VERSION = 'uwrite-v1.11.0';
const IS_DEVELOPMENT = /-beta\.[a-f0-9]{64}$/.test(CACHE_VERSION) ||
  ['localhost', '127.0.0.1', '[::1]'].includes(self.location.hostname);
const CONTROL_CACHE = 'uwrite-control';
const ACTIVE_CACHE_KEY = new URL('__uwrite_active_cache__', self.registration.scope).href;
const PREVIOUS_CACHE_KEY = new URL('__uwrite_previous_cache__', self.registration.scope).href;
const CACHE_READY_KEY = new URL('__uwrite_cache_ready__', self.registration.scope).href;

const APP_SHELL = [
  './',
  './index.html',
  './app/',
  './app/index.html',
  './CHANGELOG.md',
  './manifest.json',
  './icons/site.webmanifest',
  './css/style.css',
  './css/landing.css',
  './css/ux-restoration.css',
  './css/umate.css',
  './css/app-updates.css',
  './js/i18n.js',
  './js/plan-badge.js',
  './js/tab-transitions.js',
  './js/landing.js',
  './js/main.js',
  './js/handoff-codec.js',
  './js/app-updates.js',
  './js/update-release-notes.mjs',
  './js/umate.js',
  './js/umate-ids.js',
  './js/umate-time.js',
  './js/umate-retry.js',
  './js/umate-greetings.js',
  './js/umate-text-tools.js',
  './js/score-gauge.js',
  './js/umate-local-history.js',
  './js/umate-message-model.js',
  './js/umate-markdown.js',
  './js/umate-scroll-state.js',
  './js/export-share.js',
  './js/ink.js',
  './js/pens.js',
  './js/settings.js',
  './js/document.js',
  './js/page-model.js',
  './js/paper-math.js',
  './js/paper-template.js',
  './js/semantic-layout.js',
  './js/glyph-engine.js',
  './js/glyph-input.js',
  './js/firebase-glyph-codec.js',
  './js/firebase-sync.js',
  './js/email-utils.js',
  './js/account.js',
  './js/account-plans.js',
  './js/sales-email-logos.js',
  './js/sales-email-preview.js',
  './js/goodnotes-export.js',
  './icons/web-app-manifest-192x192.png',
  './icons/web-app-manifest-512x512.png',
  './icons/browser/browser.svg',
  './icons/browser/safari.png',
  './icons/browser/chrome.png',
  './icons/browser/firefox.png',
  './icons/browser/edge.png',
  './icons/browser/opera.png',
  './icons/browser/brave.png',
  './icons/browser/samsung-internet.png',
  './icons/browser/vivaldi.png',
  './icons/browser/yandex.png',
  './icons/browser/tor.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-96x96.png',
  './icons/favicon.svg',
  './icons/favicon.ico',
  './icons/logo-mark.png',
  './icons/logo-mark-large.png',
  './icons/umate_logo.png',
  './icons/goodnotes-app-icon.jpg',
  './icons/migration-logo.png',
  './icons/magicwrite-logo.png',
  './icons/splash_screens/10.2__iPad_landscape.png',
  './icons/splash_screens/10.2__iPad_portrait.png',
  './icons/splash_screens/10.5__iPad_Air_landscape.png',
  './icons/splash_screens/10.5__iPad_Air_portrait.png',
  './icons/splash_screens/10.9__iPad_Air_landscape.png',
  './icons/splash_screens/10.9__iPad_Air_portrait.png',
  './icons/splash_screens/11__iPad_Pro_M4_landscape.png',
  './icons/splash_screens/11__iPad_Pro_M4_portrait.png',
  './icons/splash_screens/11__iPad_Pro__10.5__iPad_Pro_landscape.png',
  './icons/splash_screens/11__iPad_Pro__10.5__iPad_Pro_portrait.png',
  './icons/splash_screens/12.9__iPad_Pro_landscape.png',
  './icons/splash_screens/12.9__iPad_Pro_portrait.png',
  './icons/splash_screens/13__iPad_Pro_M4_landscape.png',
  './icons/splash_screens/13__iPad_Pro_M4_portrait.png',
  './icons/splash_screens/4__iPhone_SE__iPod_touch_5th_generation_and_later_landscape.png',
  './icons/splash_screens/4__iPhone_SE__iPod_touch_5th_generation_and_later_portrait.png',
  './icons/splash_screens/8.3__iPad_Mini_A17_landscape.png',
  './icons/splash_screens/8.3__iPad_Mini_A17_portrait.png',
  './icons/splash_screens/8.3__iPad_Mini_A20_landscape.png',
  './icons/splash_screens/8.3__iPad_Mini_A20_portrait.png',
  './icons/splash_screens/9.7__iPad_Pro__7.9__iPad_Mini__9.7__iPad_Air__9.7__iPad_landscape.png',
  './icons/splash_screens/9.7__iPad_Pro__7.9__iPad_Mini__9.7__iPad_Air__9.7__iPad_portrait.png',
  './icons/splash_screens/icon.png',
  './icons/splash_screens/iPhone_11_Pro_Max__iPhone_XS_Max_landscape.png',
  './icons/splash_screens/iPhone_11_Pro_Max__iPhone_XS_Max_portrait.png',
  './icons/splash_screens/iPhone_11__iPhone_XR_landscape.png',
  './icons/splash_screens/iPhone_11__iPhone_XR_portrait.png',
  './icons/splash_screens/iPhone_13_mini__iPhone_12_mini__iPhone_11_Pro__iPhone_XS__iPhone_X_landscape.png',
  './icons/splash_screens/iPhone_13_mini__iPhone_12_mini__iPhone_11_Pro__iPhone_XS__iPhone_X_portrait.png',
  './icons/splash_screens/iPhone_14_Plus__iPhone_13_Pro_Max__iPhone_12_Pro_Max_landscape.png',
  './icons/splash_screens/iPhone_14_Plus__iPhone_13_Pro_Max__iPhone_12_Pro_Max_portrait.png',
  './icons/splash_screens/iPhone_16_Plus__iPhone_15_Pro_Max__iPhone_15_Plus__iPhone_14_Pro_Max_landscape.png',
  './icons/splash_screens/iPhone_16_Plus__iPhone_15_Pro_Max__iPhone_15_Plus__iPhone_14_Pro_Max_portrait.png',
  './icons/splash_screens/iPhone_16__iPhone_15_Pro__iPhone_15__iPhone_14_Pro_landscape.png',
  './icons/splash_screens/iPhone_16__iPhone_15_Pro__iPhone_15__iPhone_14_Pro_portrait.png',
  './icons/splash_screens/iPhone_17e__iPhone_16e__iPhone_14__iPhone_13_Pro__iPhone_13__iPhone_12_Pro__iPhone_12_landscape.png',
  './icons/splash_screens/iPhone_17e__iPhone_16e__iPhone_14__iPhone_13_Pro__iPhone_13__iPhone_12_Pro__iPhone_12_portrait.png',
  './icons/splash_screens/iPhone_18_Pro_Max__iPhone_17_Pro_Max__iPhone_16_Pro_Max_landscape.png',
  './icons/splash_screens/iPhone_18_Pro_Max__iPhone_17_Pro_Max__iPhone_16_Pro_Max_portrait.png',
  './icons/splash_screens/iPhone_18_Pro__iPhone_17_Pro__iPhone_17__iPhone_16_Pro_landscape.png',
  './icons/splash_screens/iPhone_18_Pro__iPhone_17_Pro__iPhone_17__iPhone_16_Pro_portrait.png',
  './icons/splash_screens/iPhone_8_Plus__iPhone_7_Plus__iPhone_6s_Plus__iPhone_6_Plus_landscape.png',
  './icons/splash_screens/iPhone_8_Plus__iPhone_7_Plus__iPhone_6s_Plus__iPhone_6_Plus_portrait.png',
  './icons/splash_screens/iPhone_8__iPhone_7__iPhone_6s__iPhone_6__4.7__iPhone_SE_landscape.png',
  './icons/splash_screens/iPhone_8__iPhone_7__iPhone_6s__iPhone_6__4.7__iPhone_SE_portrait.png',
  './icons/splash_screens/iPhone_Air_landscape.png',
  './icons/splash_screens/iPhone_Air_portrait.png',
  './icons/splash_screens/iPhone_Duo_(Closed)_landscape.png',
  './icons/splash_screens/iPhone_Duo_(Closed)_portrait.png',
  './icons/splash_screens/iPhone_Duo_(Open)_landscape.png',
  './icons/splash_screens/iPhone_Duo_(Open)_portrait.png',
];

const EXPORT_LIBRARIES = [
  'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js',
  'https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js',
];

const OPTIONAL_CDN_SHELL = [
  'https://fonts.googleapis.com/css2?family=Fraunces:ital,wght@0,300;0,400;1,300&family=DM+Mono:wght@400;500&display=swap',

  'https://unpkg.com/lucide@latest/dist/umd/lucide.min.js',

  'https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js',
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth-compat.js',
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-database-compat.js',
];

let updateDownloadPromise = null;

async function getActiveCacheVersion() {
  const controlCache = await caches.open(CONTROL_CACHE);
  const response = await controlCache.match(ACTIVE_CACHE_KEY);
  return response ? (await response.text()).trim() || null : null;
}

async function setActiveCacheVersion(version) {
  const controlCache = await caches.open(CONTROL_CACHE);
  await controlCache.put(ACTIVE_CACHE_KEY, new Response(version));
}

async function setApprovedCacheVersion() {
  const activeVersion = await getActiveCacheVersion();
  if (activeVersion && activeVersion !== CACHE_VERSION) {
    const controlCache = await caches.open(CONTROL_CACHE);
    await controlCache.put(PREVIOUS_CACHE_KEY, new Response(activeVersion));
  }
  await setActiveCacheVersion(CACHE_VERSION);
}

async function getPreviousCacheVersion() {
  const controlCache = await caches.open(CONTROL_CACHE);
  const response = await controlCache.match(PREVIOUS_CACHE_KEY);
  return response ? (await response.text()).trim() || null : null;
}

async function initializeActiveCacheVersion() {
  if (await getActiveCacheVersion()) return;
  const keys = await caches.keys();
  if (keys.includes(CACHE_VERSION)) {
    await setActiveCacheVersion(CACHE_VERSION);
    return;
  }
  const previousCaches = keys
    .filter(name => name.startsWith('uwrite-v') && name !== CACHE_VERSION)
    .sort((left, right) => left.localeCompare(right, undefined, {numeric: true}));
  if (previousCaches.length) {
    await setActiveCacheVersion(previousCaches[previousCaches.length - 1]);
  }
}

async function cleanInactiveCaches() {
  const activeVersion = await getActiveCacheVersion();
  const keys = await caches.keys();
  await Promise.all(
    keys
      .filter(name =>
        name.startsWith('uwrite-v') &&
        name !== CACHE_VERSION &&
        name !== activeVersion
      )
      .map(name => caches.delete(name))
  );
}

async function isCacheReady() {
  const cache = await caches.open(CACHE_VERSION);
  const response = await cache.match(CACHE_READY_KEY);
  return Boolean(response && (await response.text()).trim() === CACHE_VERSION);
}

function reportDownloadProgress(port, completed, total) {
  port?.postMessage({
    type: 'DOWNLOAD_PROGRESS',
    completed,
    total,
    percent: Math.round((completed / total) * 100)
  });
}

async function downloadAppShell(port) {
  let targetCacheCreated = false;
  try {
    if (await isCacheReady()) {
      port?.postMessage({type: 'DOWNLOAD_COMPLETE'});
      return;
    }

    if (await getActiveCacheVersion() === CACHE_VERSION) {
      throw new Error('Die Update-Version muss vor dem Herunterladen eine neue Cache-Version erhalten.');
    }

    await caches.delete(CACHE_VERSION);
    targetCacheCreated = true;
    const cache = await caches.open(CACHE_VERSION);
    const requiredAssets = [...APP_SHELL, ...EXPORT_LIBRARIES];
    const total = requiredAssets.length + OPTIONAL_CDN_SHELL.length;
    let completed = 0;
    const downloaded = async (required, path, mode) => {
      let completedSuccessfully = !required;
      try {
        const url = new URL(path, self.registration.scope).href;
        const response = await fetch(url, {cache: 'reload', mode});
        if (required && !response.ok) {
          throw new Error(`App-Datei konnte nicht geladen werden (${response.status}): ${url}`);
        }
        if (required || response.ok || response.type === 'opaque') await cache.put(url, response);
        completedSuccessfully = true;
      } catch (error) {
        if (required) throw error;
        console.warn('uWrite: Optionaler Offline-Cache nicht verfügbar:', path, error);
      } finally {
        if (completedSuccessfully) {
          completed++;
          reportDownloadProgress(port, completed, total);
        }
      }
    };
    await Promise.all([
      ...requiredAssets.map(path => downloaded(true, path)),
      ...OPTIONAL_CDN_SHELL.map(path => downloaded(false, path, 'no-cors'))
    ]);
    await cache.put(CACHE_READY_KEY, new Response(CACHE_VERSION));
    port?.postMessage({type: 'DOWNLOAD_COMPLETE'});
  } catch (error) {
    if (targetCacheCreated) await caches.delete(CACHE_VERSION);
    port?.postMessage({type: 'DOWNLOAD_FAILED', message: error.message});
    throw error;
  }
}

// --------------------------------------------------
// INSTALL
// --------------------------------------------------

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
      if (IS_DEVELOPMENT) {
        return;
      }
      await initializeActiveCacheVersion();
      if (await getActiveCacheVersion() === CACHE_VERSION) return;
      if (!await getActiveCacheVersion()) {
        await downloadAppShell(null);
      }
      await cleanInactiveCaches();
    })()
  );
});

// Updates wait until the user explicitly chooses to install them.
self.addEventListener('message', (event) => {
  const messageType = typeof event.data === 'string' ? event.data : event.data?.type;
  if (messageType === 'GET_VERSION') {
    event.waitUntil((async () => {
      event.ports[0]?.postMessage({
        type: 'VERSION_INFO',
        workerVersion: CACHE_VERSION,
        activeCacheVersion: IS_DEVELOPMENT ? CACHE_VERSION : await getActiveCacheVersion(),
        previousCacheVersion: IS_DEVELOPMENT ? null : await getPreviousCacheVersion(),
        cacheReady: IS_DEVELOPMENT || await isCacheReady()
      });
    })());
  } else if (messageType === 'DOWNLOAD_UPDATE') {
    event.waitUntil((async () => {
      const port = event.ports[0];
      updateDownloadPromise ||= downloadAppShell(port);
      try {
        await updateDownloadPromise;
      } finally {
        updateDownloadPromise = null;
      }
    })());
  } else if (messageType === 'SKIP_WAITING') {
    event.waitUntil((async () => {
      if (!IS_DEVELOPMENT && !await isCacheReady()) await downloadAppShell(null);
      await setApprovedCacheVersion();
      await self.skipWaiting();
    })());
  } else if (messageType === 'ACTIVATE_UPDATE') {
    event.waitUntil((async () => {
      if (!IS_DEVELOPMENT && !await isCacheReady()) {
        await downloadAppShell(event.ports[0]);
      }
      await setApprovedCacheVersion();
      await cleanInactiveCaches();
      await self.clients.claim();
      event.ports[0]?.postMessage({type: 'UPDATE_READY'});
    })());
  }
});


// --------------------------------------------------
// ACTIVATE
// --------------------------------------------------

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    if (IS_DEVELOPMENT) {
      await self.clients.claim();
      return;
    }
    // Keep serving the last user-approved shell if this worker activates after all app windows close.
    if (!await getActiveCacheVersion()) await setActiveCacheVersion(CACHE_VERSION);
    await cleanInactiveCaches();
    await self.clients.claim();
  })());
});


// --------------------------------------------------
// FETCH
// --------------------------------------------------

self.addEventListener('fetch', (event) => {

  const request = event.request;

  // Nur GET-Anfragen behandeln
  if (request.method !== 'GET') {
    return;
  }

  const url = new URL(request.url);

  if (IS_DEVELOPMENT) {
    if (url.origin === self.location.origin) {
      event.respondWith(fetch(request, {cache: 'no-store'}));
    }
    return;
  }

  // ------------------------------------------------
  // LIVE FIREBASE
  // ------------------------------------------------

  const isFirebaseRequest =
    url.hostname.endsWith('firebaseio.com') ||
    url.hostname.endsWith('firebasedatabase.app') ||
    url.hostname === 'identitytoolkit.googleapis.com' ||
    url.hostname === 'securetoken.googleapis.com' ||
    url.hostname === 'accounts.google.com';

  if (isFirebaseRequest) {
    return;
  }


  // ------------------------------------------------
  // SAME ORIGIN
  // ------------------------------------------------

  const isSameOrigin =
    url.origin === self.location.origin;

  const standalonePaths = ['Upgrade', 'Unsubscribe'].map(path =>
    new URL(path, self.registration.scope).pathname.toLowerCase()
  );
  const requestPath = url.pathname.toLowerCase().replace(/\/+$/, '');
  if (isSameOrigin && standalonePaths.some(basePath =>
    requestPath === basePath || requestPath.startsWith(`${basePath}/`))) {
    event.respondWith(fetch(request, { cache: 'no-store' }));
    return;
  }

  // ------------------------------------------------
  // BEKANNTE CDN-DATEIEN
  // ------------------------------------------------

  const isKnownCdn = [...EXPORT_LIBRARIES, ...OPTIONAL_CDN_SHELL].includes(request.url);


  // Google Fonts
  const isFontFile =
    url.hostname === 'fonts.gstatic.com';


  // Andere externe Requests nicht anfassen
  if (
    !isSameOrigin &&
    !isKnownCdn &&
    !isFontFile
  ) {
    return;
  }


  // ------------------------------------------------
  // CACHE FIRST; app shell and export dependencies were installed in advance.
  // ------------------------------------------------

  event.respondWith((async () => {
      const activeCacheName = await getActiveCacheVersion() || CACHE_VERSION;
      const activeCache = await caches.open(activeCacheName);
      const cached = await activeCache.match(request);
      if (isSameOrigin && request.mode === 'navigate') {
        const landingPath = new URL('./', self.registration.scope).pathname;
        const appPath = new URL('./app', self.registration.scope).pathname;
        const appRoute = url.pathname === appPath || url.pathname === `${appPath}/`;
        const landingRoute = url.pathname === landingPath || url.pathname === `${landingPath}index.html`;
        if (appRoute || landingRoute) {
          const app = cached || await activeCache.match(appRoute ? './app/index.html' : './index.html');
          if (app) return app;
        }
      }
      if (cached) return cached;
      if (isSameOrigin && request.mode === 'navigate') {
        return fetch(request);
      }
      if (isSameOrigin && /\.(?:html?|m?js|css|json)$/i.test(url.pathname)) {
        return new Response('Die freigegebene App-Datei fehlt im Cache. Bitte installiere das verfügbare Update.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
      return fetch(request);
    })()
  );
});
