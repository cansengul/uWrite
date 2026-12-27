const API_URL = `${(window.UMATE_WORKER_URL || 'https://umate-api.canmatteo.workers.dev/').replace(/\/+$/, '')}`;
const query = new URLSearchParams(location.search);
let token = query.get('token') || '';
const systemColorScheme = window.matchMedia('(prefers-color-scheme: dark)');

const panel = document.getElementById('unsubscribe-panel');
const icon = document.getElementById('offer-avatar');
const avatarImage = document.getElementById('offer-avatar-image');
const accountIdentity = document.getElementById('offer-account');
const accountName = document.getElementById('offer-account-name');
const status = document.getElementById('unsubscribe-status');
const title = document.getElementById('page-title');
const description = document.getElementById('description');
const message = document.getElementById('page-message');
const button = document.getElementById('confirm-button');
const footerLink = document.querySelector('footer a');
const footerText = document.querySelector('footer span');

function applyTheme() {
  let preference = 'auto';
  try {
    preference = localStorage.getItem('mw-theme') || 'auto';
  } catch {
    preference = 'auto';
  }
  if (!['light', 'dark', 'auto'].includes(preference)) preference = 'auto';
  const dark = preference === 'dark' || (preference === 'auto' && systemColorScheme.matches);
  document.documentElement.dataset.theme = preference;
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  document.documentElement.style.backgroundColor = dark ? '#111924' : '#f4f7fc';
  const color = dark ? '#171E27' : '#EAF3F8';
  document.querySelectorAll('meta[name="theme-color"]').forEach(meta => {
    meta.removeAttribute('media');
    meta.setAttribute('content', color);
  });
}

function showError(text) {
  panel.classList.add('is-error');
  icon.textContent = '!';
  accountIdentity.hidden = true;
  status.textContent = 'LINK NICHT GÜLTIG';
  title.textContent = 'Abmeldung nicht möglich';
  description.textContent = text;
  button.hidden = true;
  document.documentElement.lang = 'de';
}

function safeGooglePhotoURL(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' ||
        (url.hostname !== 'googleusercontent.com' && !url.hostname.endsWith('.googleusercontent.com'))) return '';
    return url.href;
  } catch {
    return '';
  }
}

function renderAccountIdentity(label, language, photoURL) {
  if (typeof label !== 'string' || !label.trim()) return;
  const accountLabel = label.trim().slice(0, 120);
  const source = accountLabel.includes('@') ? accountLabel.slice(0, accountLabel.lastIndexOf('@')) : accountLabel;
  const initials = source.split(/[\s._-]+/).filter(Boolean).slice(0, 2)
    .map(part => Array.from(part)[0].toLocaleUpperCase(language === 'en' ? 'en-US' : 'de-DE'))
    .join('') || 'u';
  icon.textContent = initials;
  icon.hidden = false;
  avatarImage.hidden = true;
  avatarImage.onerror = () => {
    avatarImage.hidden = true;
    icon.hidden = false;
  };
  const safePhotoURL = safeGooglePhotoURL(photoURL);
  if (safePhotoURL) {
    const showPhoto = () => {
      icon.hidden = true;
      avatarImage.hidden = false;
    };
    avatarImage.onload = showPhoto;
    avatarImage.src = safePhotoURL;
    if (avatarImage.complete && avatarImage.naturalWidth > 0) showPhoto();
  } else {
    avatarImage.removeAttribute('src');
  }
  accountName.textContent = accountLabel;
  accountIdentity.hidden = false;
}

window.addEventListener('storage', event => {
  if (event.key === 'mw-theme' || event.key === null) applyTheme();
});
const onSystemColorSchemeChange = () => {
  if (document.documentElement.dataset.theme === 'auto') applyTheme();
};
if (systemColorScheme.addEventListener) {
  systemColorScheme.addEventListener('change', onSystemColorSchemeChange);
} else {
  systemColorScheme.addListener(onSystemColorSchemeChange);
}

async function requestUnsubscribe(method) {
  const url = new URL(`${API_URL}/unsubscribe`);
  url.searchParams.set('token', token);
  const response = await fetch(url.href, {
    method,
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    referrerPolicy: 'no-referrer'
  });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error('Der Abmeldedienst hat eine ungültige Antwort geliefert.');
  }
  if (!response.ok) throw new Error(result.error || 'Der Abmeldelink ist ungültig oder abgelaufen.');
  return result;
}

function renderResult(result) {
  const english = result.language === 'en';
  document.documentElement.lang = english ? 'en' : 'de';
  document.title = `${result.title} · uWrite`;
  footerLink.textContent = english ? 'Go to uWrite' : 'Zur uWrite-App';
  footerText.textContent = english
    ? 'Your email preferences are handled securely.'
    : 'Deine E-Mail-Einstellungen werden sicher verarbeitet.';
  renderAccountIdentity(result.accountLabel, result.language, result.accountPhotoURL);
  status.textContent = result.status;
  title.textContent = result.title;
  description.textContent = result.content;
  button.textContent = result.button;
  button.hidden = result.success;
  button.disabled = false;
  panel.classList.remove('is-error');
  message.hidden = true;
  message.textContent = '';
}

button.addEventListener('click', async () => {
  if (!token || button.disabled) return;
  button.disabled = true;
  message.hidden = true;
  message.textContent = '';
  try {
    const result = await requestUnsubscribe('POST');
    renderResult(result);
    token = '';
  } catch (error) {
    message.textContent = error.message;
    message.hidden = false;
    button.disabled = false;
  }
});

if (query.has('token')) history.replaceState(null, '', location.pathname);
if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
  showError('Öffne den persönlichen Abmeldelink bitte erneut aus deiner E-Mail.');
} else {
  requestUnsubscribe('GET').then(renderResult).catch(error => showError(error.message));
}
