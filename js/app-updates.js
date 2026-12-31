import {extractReleaseNotes} from './update-release-notes.mjs';

let appUpdateRegistration = null;
let updateToastDismissed = false;
let updateInstallInProgress = false;
let updateDownloadInProgress = false;
let controllerChanged = false;
let changelogLoaded = false;
let updateInstallTimer = null;
let updateActivationPort = null;
let autoUpdateEnabled = false;
const UPDATE_INSTALL_TIMEOUT_MS = 20000;
const AUTO_UPDATE_KEY = 'uwrite-auto-update';
const UPDATE_ANNOUNCEMENT_KEY = 'uwrite-pending-update-announcement';
const LAST_ANNOUNCED_VERSION_KEY = 'uwrite-last-announced-version';

function updateStatus(message) {
  const status = document.getElementById('app-update-status');
  if (status) status.textContent = window.translateAppText?.(message) || message;
}

function renderChangelog(markdown, container) {
  const fragment = document.createDocumentFragment();
  let release = null;
  let list = null;
  const language = window.getAppLanguage?.() || 'de';
  const sectionNames = language === 'de'
    ? {Added: 'Hinzugefügt', Changed: 'Geändert', Fixed: 'Behoben'}
    : {Added: 'Added', Changed: 'Changed', Fixed: 'Fixed'};

  markdown.split(/\r?\n/).forEach(line => {
    const releaseMatch = line.match(/^## \[([^\]]+)\](?:\s*-\s*(.+))?$/);
    if (releaseMatch) {
      release = document.createElement('article');
      release.className = 'changelog-release';
      const heading = document.createElement('h4');
      const releaseName = releaseMatch[1] === 'Unreleased' && language === 'de'
        ? 'Noch nicht veröffentlicht'
        : releaseMatch[1];
      heading.textContent = [releaseName, releaseMatch[2]].filter(Boolean).join(' · ');
      release.append(heading);
      fragment.append(release);
      list = null;
      return;
    }

    if (!release) return;
    const sectionMatch = line.match(/^### (.+)$/);
    if (sectionMatch) {
      const heading = document.createElement('h5');
      heading.textContent = sectionNames[sectionMatch[1]] || sectionMatch[1];
      release.append(heading);
      list = null;
      return;
    }

    const itemMatch = line.match(/^- (.+)$/);
    if (itemMatch) {
      if (!list) {
        list = document.createElement('ul');
        release.append(list);
      }
      const item = document.createElement('li');
      item.textContent = itemMatch[1];
      list.append(item);
    } else if (!line.trim()) {
      list = null;
    }
  });
  container.replaceChildren(fragment);
}

async function loadAppChangelog() {
  const container = document.getElementById('app-changelog-content');
  const status = document.getElementById('app-changelog-status');
  if (!container || changelogLoaded) return;
  if (status) status.textContent = window.translateAppText?.('Versionshinweise werden geladen …') || 'Versionshinweise werden geladen …';

  try {
    const response = await fetch(new URL('../CHANGELOG.md', import.meta.url));
    if (!response.ok) throw new Error(`Changelog konnte nicht geladen werden (${response.status}).`);
    const changelog = await response.text();
    renderChangelog(changelog, container);
    changelogLoaded = true;
    if (status) status.hidden = container.childElementCount > 0;
    if (!container.childElementCount && status) {
      status.textContent = window.translateAppText?.('Keine Versionshinweise vorhanden.') || 'Keine Versionshinweise vorhanden.';
    }
  } catch (error) {
    if (status) status.textContent = window.translateAppText?.('Änderungen konnten nicht geladen werden.') || 'Änderungen konnten nicht geladen werden.';
    console.error('uWrite: Changelog konnte nicht angezeigt werden.', error);
  }
}

function closeUpdateAnnouncement() {
  const dialog = document.getElementById('update-whats-new');
  if (dialog) dialog.hidden = true;
}

async function showPendingUpdateAnnouncement(registration) {
  let expectedVersion;
  let lastAnnouncedVersion;
  try {
    expectedVersion = localStorage.getItem(UPDATE_ANNOUNCEMENT_KEY);
    lastAnnouncedVersion = localStorage.getItem(LAST_ANNOUNCED_VERSION_KEY);
  } catch (error) {
    console.error('uWrite: Hinweis zum installierten Update konnte nicht gelesen werden.', error);
    return;
  }

  try {
    const versionInfo = await getWorkerVersionInfo(registration?.active);
    const installedVersion = versionInfo?.activeCacheVersion?.match(/^uwrite-v(.+)$/)?.[1];
    const previousVersion = versionInfo?.previousCacheVersion?.match(/^uwrite-v(.+)$/)?.[1];
    if (installedVersion && /-beta\.[a-f0-9]{64}$/.test(installedVersion)) {
      if (expectedVersion) localStorage.removeItem(UPDATE_ANNOUNCEMENT_KEY);
      return;
    }
    if (!installedVersion || (expectedVersion && expectedVersion !== installedVersion)) return;
    if (lastAnnouncedVersion === installedVersion) {
      if (expectedVersion) localStorage.removeItem(UPDATE_ANNOUNCEMENT_KEY);
      return;
    }
    if (!expectedVersion && (!previousVersion || previousVersion === installedVersion)) return;

    const manifestResponse = await fetch(new URL('../manifest.json', import.meta.url));
    if (!manifestResponse.ok) throw new Error(`Manifest konnte nicht geladen werden (${manifestResponse.status}).`);
    const manifest = await manifestResponse.json();
    if (manifest.version !== installedVersion) return;

    const changelogResponse = await fetch(new URL('../CHANGELOG.md', import.meta.url));
    if (!changelogResponse.ok) throw new Error(`Changelog konnte nicht geladen werden (${changelogResponse.status}).`);
    const changelog = await changelogResponse.text();
    const releaseNotes = extractReleaseNotes(changelog, installedVersion, previousVersion);
    if (!releaseNotes) throw new Error(`Für Version ${installedVersion} fehlen Versionshinweise.`);

    const dialog = document.getElementById('update-whats-new');
    const title = document.getElementById('update-whats-new-title');
    const versionLabel = document.getElementById('update-whats-new-version');
    const content = document.getElementById('update-whats-new-content');
    if (!dialog || !title || !versionLabel || !content) {
      throw new Error('Der Dialog für die Versionshinweise ist nicht vollständig vorhanden.');
    }

    const isEnglish = window.getAppLanguage?.() === 'en';
    title.textContent = isEnglish ? "What's new in this update" : 'Neu in diesem Update';
    versionLabel.textContent = previousVersion && previousVersion !== installedVersion
      ? `Version ${previousVersion}–${installedVersion}`
      : `Version ${installedVersion}`;
    const closeButton = document.getElementById('update-whats-new-close');
    const doneButton = document.getElementById('update-whats-new-done');
    if (closeButton) {
      closeButton.setAttribute('aria-label', isEnglish ? 'Close' : 'Schließen');
      closeButton.title = isEnglish ? 'Close' : 'Schließen';
    }
    if (doneButton) doneButton.textContent = isEnglish ? 'Got it' : 'Alles klar';
    renderChangelog(releaseNotes, content);
    dialog.hidden = false;
    document.getElementById('update-whats-new-done')?.focus();
    localStorage.setItem(LAST_ANNOUNCED_VERSION_KEY, installedVersion);
    localStorage.removeItem(UPDATE_ANNOUNCEMENT_KEY);
  } catch (error) {
    console.error('uWrite: Versionshinweise zum installierten Update konnten nicht angezeigt werden.', error);
  }
}

function setUpdateAvailable() {
  const toast = document.getElementById('update-toast');
  const installButton = document.getElementById('install-settings-update');
  document.querySelectorAll('.settings-update-indicator').forEach(indicator => {
    indicator.hidden = false;
  });
  if (installButton) installButton.hidden = false;
  if (toast && !updateToastDismissed) toast.hidden = false;
  updateStatus('Ein Update ist verfügbar.');
  if (autoUpdateEnabled) void installAppUpdate({automatic: true});
}

function watchInstallingWorker(registration) {
  const worker = registration.installing;
  if (!worker) return;
  worker.addEventListener('statechange', () => {
    if (updateDownloadInProgress && worker.state !== 'redundant') return;
    if (worker.state === 'installed' && navigator.serviceWorker.controller) {
      updateStatus('Ein Update wurde gefunden. Suche nach Updates, um es herunterzuladen.');
    } else if (worker.state === 'installed') {
      updateStatus('Suche nach Updates, um die neue Version herunterzuladen.');
    } else if (worker.state === 'redundant') {
      updateStatus('Update konnte nicht geladen werden.');
    }
  });
}

function getWorkerVersionInfo(worker) {
  if (!worker || typeof MessageChannel === 'undefined') return Promise.resolve(null);
  return new Promise(resolve => {
    const channel = new MessageChannel();
    const timeout = window.setTimeout(() => {
      channel.port1.close();
      resolve(null);
    }, 1500);
    channel.port1.onmessage = event => {
      window.clearTimeout(timeout);
      channel.port1.close();
      resolve(event.data);
    };
    try {
      worker.postMessage({type: 'GET_VERSION'}, [channel.port2]);
    } catch (error) {
      window.clearTimeout(timeout);
      channel.port1.close();
      console.warn('uWrite: Versionsstatus des Service Workers konnte nicht abgefragt werden.', error);
      resolve(null);
    }
  });
}

async function hasUnappliedUpdate(registration) {
  if (!navigator.serviceWorker.controller) {
    return false;
  }
  const worker = registration.waiting || (!registration.installing && registration.active);
  if (!worker) return false;
  const info = await getWorkerVersionInfo(worker);
  return info?.type === 'VERSION_INFO' &&
    Boolean(info.activeCacheVersion) &&
    info.activeCacheVersion !== info.workerVersion &&
    (info.cacheReady === true || info.cacheReady === undefined);
}

async function getUpdateRegistration() {
  if (!('serviceWorker' in navigator)) return null;
  if (appUpdateRegistration) return appUpdateRegistration;
  const registration = await navigator.serviceWorker.ready;
  if (appUpdateRegistration) return appUpdateRegistration;
  appUpdateRegistration = registration;
  appUpdateRegistration.addEventListener('updatefound', () => {
    updateStatus('Eine neue Version wurde gefunden.');
    watchInstallingWorker(appUpdateRegistration);
  });
  if (appUpdateRegistration.installing) {
    watchInstallingWorker(appUpdateRegistration);
  }
  const waitingInfo = appUpdateRegistration.waiting
    ? await getWorkerVersionInfo(appUpdateRegistration.waiting)
    : null;
  const legacyWaitingWorkerReady = waitingInfo?.cacheReady === undefined &&
    waitingInfo?.activeCacheVersion !== waitingInfo?.workerVersion;
  if ((appUpdateRegistration.waiting && navigator.serviceWorker.controller &&
      (waitingInfo?.cacheReady === true || legacyWaitingWorkerReady)) ||
      await hasUnappliedUpdate(appUpdateRegistration)) {
    setUpdateAvailable();
  }
  return appUpdateRegistration;
}

function updateDownloadProgress(percent) {
  const boundedPercent = Math.max(0, Math.min(100, percent));
  const progress = document.querySelector('.update-progress-value');
  if (progress) progress.style.strokeDashoffset = String(100 - boundedPercent);
  const ring = document.querySelector('.update-progress-ring');
  ring?.setAttribute('aria-valuenow', String(Math.round(boundedPercent)));
  const message = `Update wird heruntergeladen … ${Math.round(boundedPercent)}%`;
  const copy = document.getElementById('update-splash-status');
  if (copy) copy.textContent = window.translateAppText?.(message) || message;
  updateStatus(message);
}

function showUpdateSplash(message) {
  const splash = document.getElementById('update-splash');
  splash?.classList.add('visible');
  splash?.setAttribute('aria-hidden', 'false');
  const progress = document.querySelector('.update-progress-value');
  if (progress) progress.style.strokeDashoffset = '100';
  const copy = document.querySelector('.update-splash-content p');
  if (copy) copy.textContent = window.translateAppText?.(message) || message;
}

function hideUpdateSplash() {
  const splash = document.getElementById('update-splash');
  splash?.classList.remove('visible');
  splash?.setAttribute('aria-hidden', 'true');
}

async function downloadUpdate(worker) {
  if (updateDownloadInProgress) return;
  updateDownloadInProgress = true;
  showUpdateSplash('Update wird heruntergeladen …');
  updateDownloadProgress(0);

  const channel = new MessageChannel();
  let downloaded = false;
  try {
    await new Promise((resolve, reject) => {
      channel.port1.onmessage = event => {
        const message = event.data;
        if (message?.type === 'DOWNLOAD_PROGRESS') {
          updateDownloadProgress(message.percent);
        } else if (message?.type === 'DOWNLOAD_COMPLETE') {
          updateDownloadProgress(100);
          resolve();
        } else if (message?.type === 'DOWNLOAD_FAILED') {
          reject(new Error(message.message || 'Der Update-Download ist fehlgeschlagen.'));
        }
      };
      worker.postMessage({type: 'DOWNLOAD_UPDATE'}, [channel.port2]);
    });
    downloaded = true;
  } catch (error) {
    hideUpdateSplash();
    updateStatus('Update-Download fehlgeschlagen.');
    window.showToast?.(window.translateAppText?.('Update-Download fehlgeschlagen.') || 'Update-Download fehlgeschlagen.');
    console.error('uWrite: Das Update konnte nicht heruntergeladen werden.', error);
  } finally {
    channel.port1.close();
    updateDownloadInProgress = false;
  }

  if (!downloaded) return false;
  hideUpdateSplash();
  setUpdateAvailable();
  return true;
}

async function checkForAppUpdate() {
  const button = document.getElementById('check-app-update');
  if (!('serviceWorker' in navigator)) {
    updateStatus('Updates werden von diesem Browser nicht unterstützt.');
    return;
  }
  if (button) button.disabled = true;
  updateStatus('Suche nach Updates …');
  try {
    const registration = await getUpdateRegistration();
    await registration.update();
    let worker = registration.installing || registration.waiting;
    if (!worker && registration.active) {
      const activeInfo = await getWorkerVersionInfo(registration.active);
      if (activeInfo?.activeCacheVersion &&
          activeInfo.activeCacheVersion !== activeInfo.workerVersion) {
        worker = registration.active;
      }
    }
    if (!worker) {
      updateStatus('Du verwendest die neueste Version.');
      return;
    }

    const versionInfo = await getWorkerVersionInfo(worker);
    if (!versionInfo) throw new Error('Der Service Worker hat keine Update-Informationen zurückgegeben.');
    const legacyWorkerReady = versionInfo.cacheReady === undefined &&
      versionInfo.activeCacheVersion !== versionInfo.workerVersion;
    if (versionInfo.cacheReady === true || legacyWorkerReady) {
      setUpdateAvailable();
    } else {
      await downloadUpdate(worker);
    }
  } catch (error) {
    if (!updateDownloadInProgress) updateStatus('Update-Prüfung fehlgeschlagen.');
    console.error('uWrite: Manuelle Update-Prüfung fehlgeschlagen.', error);
  } finally {
    if (button) button.disabled = false;
  }
}

function finishUpdateInstallWhenReady() {
  if (!updateInstallInProgress || !controllerChanged) return;
  window.clearTimeout(updateInstallTimer);
  updateInstallTimer = null;
  updateActivationPort?.close();
  updateActivationPort = null;
  window.location.reload();
}

function failUpdateInstall(error) {
  if (!updateInstallInProgress) return;
  updateInstallInProgress = false;
  window.clearTimeout(updateInstallTimer);
  updateInstallTimer = null;
  updateActivationPort?.close();
  updateActivationPort = null;
  hideUpdateSplash();
  updateStatus('Update-Installation fehlgeschlagen.');
  window.showToast?.(window.translateAppText?.('Update-Installation fehlgeschlagen.') || 'Update-Installation fehlgeschlagen.');
  console.error('uWrite: Das Update konnte nicht aktiviert werden.', error);
}

async function installAppUpdate({automatic = false} = {}) {
  if (updateInstallInProgress) return;
  const registration = appUpdateRegistration;
  const waitingWorker = registration?.waiting;
  const updateWorker = waitingWorker || registration?.active;
  if (!updateWorker || !navigator.serviceWorker.controller) {
    updateStatus('Update-Prüfung fehlgeschlagen.');
    return;
  }

  updateInstallInProgress = true;
  let versionInfo;
  try {
    versionInfo = await getWorkerVersionInfo(updateWorker);
  } catch (error) {
    updateInstallInProgress = false;
    updateStatus('Update-Version konnte nicht ermittelt werden.');
    console.error('uWrite: Zielversion des Updates konnte nicht abgefragt werden.', error);
    return;
  }
  if (automatic && !autoUpdateEnabled) {
    updateInstallInProgress = false;
    return;
  }
  const targetVersion = versionInfo?.workerVersion?.match(/^uwrite-v(.+)$/)?.[1];
  if (!targetVersion) {
    updateInstallInProgress = false;
    updateStatus('Update-Version konnte nicht ermittelt werden.');
    return;
  }
  const legacyWorkerReady = versionInfo.cacheReady === undefined &&
    versionInfo.activeCacheVersion !== versionInfo.workerVersion;
  if (versionInfo.cacheReady !== true && !legacyWorkerReady) {
    updateInstallInProgress = false;
    updateStatus('Suche nach Updates, um die neue Version herunterzuladen.');
    return;
  }
  try {
    localStorage.setItem(UPDATE_ANNOUNCEMENT_KEY, targetVersion);
  } catch (error) {
    updateInstallInProgress = false;
    updateStatus('Hinweis zum Update konnte nicht gespeichert werden.');
    console.error('uWrite: Der Versionshinweis konnte nicht für nach dem Update vorgemerkt werden.', error);
    return;
  }

  controllerChanged = false;
  showUpdateSplash('Update wird installiert …');
  const progress = document.querySelector('.update-progress-value');
  if (progress) progress.style.strokeDashoffset = '0';
  document.querySelector('.update-progress-ring')?.setAttribute('aria-valuenow', '100');
  updateStatus('Update wird installiert …');
  updateInstallTimer = window.setTimeout(() => {
    failUpdateInstall(new Error('Zeitüberschreitung beim Aktivieren des Updates.'));
  }, UPDATE_INSTALL_TIMEOUT_MS);
  try {
    if (waitingWorker) {
      waitingWorker.postMessage('SKIP_WAITING');
    } else {
      const channel = new MessageChannel();
      updateActivationPort = channel.port1;
      channel.port1.onmessage = event => {
        if (event.data?.type === 'UPDATE_ERROR') {
          failUpdateInstall(new Error(event.data.message || 'Die Update-Dateien sind nicht vollständig.'));
          return;
        }
        if (event.data?.type !== 'UPDATE_READY') return;
        channel.port1.close();
        updateActivationPort = null;
        controllerChanged = true;
        finishUpdateInstallWhenReady();
      };
      updateWorker.postMessage({type: 'ACTIVATE_UPDATE'}, [channel.port2]);
    }
  } catch (error) {
    try {
      localStorage.removeItem(UPDATE_ANNOUNCEMENT_KEY);
    } catch (storageError) {
      console.warn('uWrite: Vormerkung für Versionshinweise konnte nicht entfernt werden.', storageError);
    }
    failUpdateInstall(error);
    return;
  }
}

function updateAutoUpdateSwitch() {
  const toggle = document.getElementById('auto-update-toggle');
  if (!toggle) return;
  toggle.checked = autoUpdateEnabled;
  toggle.setAttribute('aria-checked', String(autoUpdateEnabled));
  toggle.classList.toggle('on', autoUpdateEnabled);
}

function checkPendingAutoUpdate() {
  if (!autoUpdateEnabled || !('serviceWorker' in navigator)) return;
  getUpdateRegistration().then(async registration => {
    if (autoUpdateEnabled && await hasUnappliedUpdate(registration)) setUpdateAvailable();
  }).catch(error => {
    updateStatus('Update-Prüfung fehlgeschlagen.');
    console.error('uWrite: Automatische Update-Prüfung fehlgeschlagen.', error);
  });
}

function initializeAppUpdates() {
  try {
    autoUpdateEnabled = localStorage.getItem(AUTO_UPDATE_KEY) === 'true';
  } catch (error) {
    updateStatus('Auto-Update-Einstellung konnte nicht geladen werden.');
    console.error('uWrite: Auto-Update-Einstellung konnte nicht gelesen werden.', error);
  }
  updateAutoUpdateSwitch();
  const autoUpdateToggle = document.getElementById('auto-update-toggle');
  autoUpdateToggle?.addEventListener('switchchange', event => {
    const enabled = event.detail.checked;
    try {
      localStorage.setItem(AUTO_UPDATE_KEY, String(enabled));
    } catch (error) {
      updateAutoUpdateSwitch();
      const message = 'Auto-Update-Einstellung konnte nicht gespeichert werden.';
      updateStatus(message);
      window.showToast?.(window.translateAppText?.(message) || message);
      console.error('uWrite: Auto-Update-Einstellung konnte nicht gespeichert werden.', error);
      return;
    }
    autoUpdateEnabled = enabled;
    updateAutoUpdateSwitch();
    checkPendingAutoUpdate();
  });
  window.addEventListener('storage', event => {
    if (event.storageArea && event.storageArea !== localStorage) return;
    if (event.key !== AUTO_UPDATE_KEY && event.key !== null) return;
    autoUpdateEnabled = event.key === AUTO_UPDATE_KEY && event.newValue === 'true';
    updateAutoUpdateSwitch();
    checkPendingAutoUpdate();
  });
  if (!('serviceWorker' in navigator)) {
    if (autoUpdateToggle) autoUpdateToggle.disabled = true;
    updateStatus('Updates werden von diesem Browser nicht unterstützt.');
    return;
  }
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!updateInstallInProgress) return;
    controllerChanged = true;
    finishUpdateInstallWhenReady();
  });
  getUpdateRegistration().then(registration => showPendingUpdateAnnouncement(registration)).catch(error => {
    console.warn('uWrite: Update-Verwaltung konnte nicht initialisiert werden.', error);
  });
  document.getElementById('install-settings-update')?.addEventListener('click', installAppUpdate);
  document.getElementById('install-app-update')?.addEventListener('click', installAppUpdate);
  document.getElementById('dismiss-update-toast')?.addEventListener('click', () => {
    updateToastDismissed = true;
    const toast = document.getElementById('update-toast');
    if (toast) toast.hidden = true;
  });
  document.getElementById('update-whats-new-close')?.addEventListener('click', closeUpdateAnnouncement);
  document.getElementById('update-whats-new-done')?.addEventListener('click', closeUpdateAnnouncement);
}

window.checkForAppUpdate = checkForAppUpdate;
window.loadAppChangelog = loadAppChangelog;

export {initializeAppUpdates};
