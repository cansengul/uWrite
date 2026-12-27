// uWrite – Service Worker
// Offline-PWA + Firebase

const CACHE_VERSION = 'uwrite-v1.6.4';
const IS_DEVELOPMENT = /-beta\.[a-f0-9]{64}$/.test(CACHE_VERSION) ||
  ['localhost', '127.0.0.1', '[::1]'].includes(self.location.hostname);
const CONTROL_CACHE = 'uwrite-control';
const ACTIVE_CACHE_KEY = new URL('__uwrite_active_cache__', self.registration.scope).href;
const PREVIOUS_CACHE_KEY = new URL('__uwrite_previous_cache__', self.registration.scope).href;

const UPDATE_RECOVERY_UI = `
<aside id="uwrite-cache-update" style="position:fixed;z-index:2147483647;inset:auto 12px 12px;max-width:520px;margin:auto;padding:14px;background:#fff;color:#161b2a;border:1px solid #7183a5;border-radius:12px;box-shadow:0 4px 20px #0004;font:14px sans-serif">
  <span id="uwrite-cache-update-message"></span>
  <button id="uwrite-cache-update-install" type="button" style="margin-left:8px;padding:8px 12px;cursor:pointer"></button>
  <button id="uwrite-cache-update-later" type="button" style="margin-left:4px;padding:8px 12px;cursor:pointer"></button>
</aside>
<script>
(() => {
  const english = (navigator.language || '').toLowerCase().startsWith('en');
  const message = document.getElementById('uwrite-cache-update-message');
  const button = document.getElementById('uwrite-cache-update-install');
  const later = document.getElementById('uwrite-cache-update-later');
  message.textContent = english ? 'An update is available. If this version does not start correctly, install the update.' : 'Ein Update ist verfügbar. Falls diese Version nicht richtig startet, installiere das Update.';
  button.textContent = english ? 'Install' : 'Installieren';
  later.textContent = english ? 'Later' : 'Später';
  later.addEventListener('click', () => document.getElementById('uwrite-cache-update').remove());
  const waitForWorkerActivation = (registration, worker) => new Promise((resolve, reject) => {
    let timeout;
    const cleanup = () => {
      clearTimeout(timeout);
      worker.removeEventListener('statechange', check);
      navigator.serviceWorker.removeEventListener('controllerchange', check);
    };
    const finish = error => {
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const check = () => {
      if (registration.active === worker && worker.state === 'activated') finish();
      else if (worker.state === 'redundant') finish(new Error('The waiting update could not activate.'));
    };
    timeout = setTimeout(() => finish(new Error('The waiting update did not activate in time.')), 20000);
    worker.addEventListener('statechange', check);
    navigator.serviceWorker.addEventListener('controllerchange', check);
    try {
      worker.postMessage('SKIP_WAITING');
      check();
    } catch (error) {
      finish(error);
    }
  });
  const approveActiveWorker = worker => new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timeout = setTimeout(() => {
      channel.port1.close();
      reject(new Error('The active worker did not confirm the update.'));
    }, 10000);
    channel.port1.onmessage = event => {
      if (event.data?.type !== 'UPDATE_READY') return;
      clearTimeout(timeout);
      channel.port1.close();
      resolve();
    };
    try {
      worker.postMessage({type: 'ACTIVATE_UPDATE'}, [channel.port2]);
    } catch (error) {
      clearTimeout(timeout);
      channel.port1.close();
      reject(error);
    }
  });
  button.addEventListener('click', async () => {
    button.disabled = true;
    message.textContent = english ? 'Installing the update …' : 'Update wird installiert …';
    try {
      if (!('serviceWorker' in navigator) || typeof MessageChannel === 'undefined') {
        throw new Error('Service worker updates are not supported in this browser.');
      }
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) throw new Error('The app service worker could not be found.');
      if (registration.waiting) {
        await waitForWorkerActivation(registration, registration.waiting);
      } else if (registration.active) {
        await approveActiveWorker(registration.active);
      } else {
        throw new Error('No app service worker is ready to install.');
      }
      location.reload();
    } catch (error) {
      button.disabled = false;
      message.textContent = english ? 'Installation failed. Please try again.' : 'Die Installation ist fehlgeschlagen. Bitte versuche es erneut.';
      console.error('uWrite: Update recovery failed.', error);
    }
  });
})();
</script>`;

const UPDATE_RECOVERY_PAGE = `<!doctype html>
<html lang="de">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>uWrite – Update</title></head>
<body style="margin:0;padding:24px;font:16px sans-serif;color:#161b2a">
  <main><h1>uWrite</h1><p>Die App-Datei fehlt im freigegebenen Offline-Speicher. Installiere das bereitstehende Update, um uWrite wieder zu öffnen.</p></main>
  ${UPDATE_RECOVERY_UI}
</body>
</html>`;

const OFFLINE_RECOVERY_PAGE = `<!doctype html>
<html lang="de">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>uWrite – Offline</title></head>
<body style="margin:0;padding:24px;font:16px sans-serif;color:#161b2a">
  <main><h1>uWrite ist vorübergehend nicht verfügbar</h1><p>Eine benötigte App-Datei fehlt im Offline-Speicher. Stelle eine Internetverbindung her und lade diese Seite erneut. Deine gespeicherten Daten werden nicht gelöscht.</p><p><a href="">Erneut laden</a></p></main>
</body>
</html>`;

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
  './js/tab-transitions.js',
  './js/landing.js',
  './js/main.js',
  './js/app-updates.js',
  './js/update-release-notes.mjs',
  './js/umate.js',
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

const APP_SHELL_PATHS = new Set(
  APP_SHELL.map(path => new URL(path, self.registration.scope).pathname)
);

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
      const cache = await caches.open(CACHE_VERSION);
      // These resources are required for offline startup and local exports.
      await cache.addAll(APP_SHELL);
      await cache.addAll(EXPORT_LIBRARIES);

      // These services are optional; the app remains usable without them offline.
      await Promise.all(
        OPTIONAL_CDN_SHELL.map((url) =>
          fetch(url, { mode: 'no-cors' })
            .then((response) => cache.put(url, response))
            .catch((error) => console.warn('uWrite: Optionaler Offline-Cache nicht verfügbar:', url, error))
        )
      );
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
        previousCacheVersion: IS_DEVELOPMENT ? null : await getPreviousCacheVersion()
      });
    })());
  } else if (messageType === 'SKIP_WAITING') {
    event.waitUntil((async () => {
      await setApprovedCacheVersion();
      await self.skipWaiting();
    })());
  } else if (messageType === 'ACTIVATE_UPDATE') {
    event.waitUntil((async () => {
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
        const appPath = new URL('./app', self.registration.scope).pathname;
        const appRoute = url.pathname === appPath || url.pathname === `${appPath}/`;
        const app = cached || await activeCache.match(appRoute ? './app/index.html' : './index.html');
        if (app) {
          if (activeCacheName === CACHE_VERSION) return app;
          const html = await app.text();
          const headers = new Headers(app.headers);
          headers.delete('Content-Length');
          const withRecovery = /<\/body>/i.test(html)
            ? html.replace(/<\/body>/i, `${UPDATE_RECOVERY_UI}</body>`)
            : html + UPDATE_RECOVERY_UI;
          return new Response(withRecovery, {
            status: app.status,
            statusText: app.statusText,
            headers
          });
        }
      }
      if (cached) return cached;
      const isAppResource = request.mode === 'navigate' || APP_SHELL_PATHS.has(url.pathname);
      if (isSameOrigin && activeCacheName === CACHE_VERSION && isAppResource) {
        try {
          const response = await fetch(request, {cache: 'no-store'});
          if (response.ok) {
            try {
              await activeCache.put(request, response.clone());
            } catch (error) {
              console.warn('uWrite: Fehlende App-Datei konnte nicht im Cache repariert werden:', request.url, error);
            }
            return response;
          }
        } catch (error) {
          console.warn('uWrite: Fehlende App-Datei konnte nicht aus dem Netzwerk geladen werden:', request.url, error);
        }
      }
      if (isSameOrigin && request.mode === 'navigate') {
        if (activeCacheName !== CACHE_VERSION) {
          return new Response(UPDATE_RECOVERY_PAGE, {
            status: 200,
            headers: {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'}
          });
        }
        return new Response(OFFLINE_RECOVERY_PAGE, {
          status: 503,
          headers: {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'}
        });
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
