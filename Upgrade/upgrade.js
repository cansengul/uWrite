const themePreference = () => {
  try {
    const saved = localStorage.getItem('mw-theme') || 'auto';
    return ['light', 'dark', 'auto'].includes(saved) ? saved : 'auto';
  } catch {
    return 'auto';
  }
};

const systemColorScheme = window.matchMedia('(prefers-color-scheme: dark)');

function applyTheme(preference = themePreference()) {
  const dark = preference === 'dark' ||
    (preference === 'auto' && systemColorScheme.matches);
  document.documentElement.dataset.theme = preference;
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  document.documentElement.style.backgroundColor = dark ? '#111924' : '#f4f7fc';

  const color = dark ? '#171E27' : '#EAF3F8';
  document.querySelectorAll('meta[name="theme-color"]').forEach(meta => {
    meta.removeAttribute('media');
    meta.setAttribute('content', color);
  });
}

applyTheme();
window.addEventListener('storage', event => {
  if (event.key === 'mw-theme' || event.key === null) applyTheme();
});
const onSystemColorSchemeChange = () => {
  if (themePreference() === 'auto') applyTheme('auto');
};
if (systemColorScheme.addEventListener) {
  systemColorScheme.addEventListener('change', onSystemColorSchemeChange);
} else {
  systemColorScheme.addListener(onSystemColorSchemeChange);
}

const API_URL = `${(window.UMATE_WORKER_URL || 'https://umate-api.canmatteo.workers.dev/').replace(/\/+$/, '')}`;
const TOKEN_KEY = 'uwrite-upgrade-link-token';
const tokenFromUrl = new URLSearchParams(location.search).get('token');
let token = tokenFromUrl || sessionStorage.getItem(TOKEN_KEY) || '';
let countdownTimer = null;
let offerData;
let receivedAt = 0;
let requestInFlight = false;
let requestedTier = null;

const content = document.getElementById('offer-content');
const intro = document.getElementById('intro');
const message = document.getElementById('page-message');

function setMessage(text, isError = false) {
  message.textContent = text;
  message.classList.toggle('is-error', isError);
  message.hidden = !text;
}

function confirmOffer(tier, button) {
  if (!offerData || requestedTier || button.disabled) return;
  const english = offerData.language === 'en';
  const tierName = tier === 'plus' ? 'Plus' : 'Pro';
  const dialog = document.getElementById('offer-confirmation');
  const title = document.getElementById('offer-confirmation-title');
  const description = document.getElementById('offer-confirmation-message');
  const cancel = document.getElementById('offer-confirmation-cancel');
  const submit = document.getElementById('offer-confirmation-submit');
  if (!dialog || !title || !description || !cancel || !submit) {
    setMessage(english
      ? 'The confirmation could not be opened. Please reload this page and try again.'
      : 'Die Bestätigung konnte nicht geöffnet werden. Bitte lade die Seite neu und versuche es erneut.', true);
    return;
  }

  title.textContent = english
    ? `Request uMate ${tierName}?`
    : `uMate ${tierName} anfragen?`;
  description.textContent = offerData.testOnly
    ? (english
      ? 'This sends a test request only. No plan or campaign will change.'
      : 'Damit wird nur eine Test-Anfrage gesendet. Tarif und Kampagne werden nicht geändert.')
    : (english
      ? 'We will send your request to uWrite Support. As soon as they reply, you can find the response in the app support area and by email.'
      : 'Deine Anfrage wird an den uWrite-Support gesendet. Sobald der Support geantwortet hat, findest du die Antwort im Support-Bereich der App und per E-Mail.');
  cancel.textContent = english ? 'Cancel' : 'Abbrechen';
  submit.textContent = english ? 'Confirm request' : 'Anfrage bestätigen';
  cancel.onclick = () => dialog.close();
  submit.onclick = () => {
    dialog.close();
    void requestOffer(tier, button);
  };
  dialog.showModal();
}

function renderOfferRequestState() {
  if (!offerData || !requestedTier) return;
  const english = offerData.language === 'en';
  for (const offer of offerData.offers) {
    const button = document.getElementById(`offer-request-${offer.tier}`);
    if (!button) continue;
    button.disabled = true;
    button.textContent = offer.tier === requestedTier
      ? (english ? 'Requested' : 'Beantragt')
      : (english ? 'A request was already submitted' : 'Bereits beantragt');
  }
}

function setLanguage(language) {
  const english = language === 'en';
  document.documentElement.lang = english ? 'en' : 'de';
  document.title = english ? 'Your personal offer · uWrite' : 'Dein persönliches Angebot · uWrite';
  const eyebrow = document.querySelector('.eyebrow');
  if (eyebrow) eyebrow.textContent = english
    ? 'uMATE · PERSONAL OFFER' : 'uMATE · PERSÖNLICHES ANGEBOT';
  const pageTitle = document.getElementById('page-title');
  if (pageTitle) pageTitle.textContent = english ? 'Your offer' : 'Dein Angebot';
  const footerLink = document.querySelector('footer a');
  if (footerLink) footerLink.textContent = english ? 'Go to uWrite' : 'Zur uWrite-App';
  const footerText = document.querySelector('footer span');
  if (footerText) footerText.textContent = english
    ? 'This personal link only shows your offer.'
    : 'Dieser persönliche Link zeigt nur dein Angebot.';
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

function renderAccountIdentity(accountLabel, language, accountPhotoURL) {
  if (typeof accountLabel !== 'string' || !accountLabel.trim()) return;
  const label = accountLabel.trim().slice(0, 120);
  const source = label.includes('@') ? label.slice(0, label.lastIndexOf('@')) : label;
  const initials = source.split(/[\s._-]+/).filter(Boolean).slice(0, 2)
    .map(part => Array.from(part)[0].toLocaleUpperCase(language === 'en' ? 'en-US' : 'de-DE'))
    .join('') || 'u';
  const container = document.getElementById('offer-account');
  const avatar = document.getElementById('offer-avatar');
  const avatarImage = document.getElementById('offer-avatar-image');
  const name = document.getElementById('offer-account-name');
  if (!container || !avatar || !avatarImage || !name) return;
  avatar.textContent = initials;
  avatar.hidden = false;
  avatarImage.hidden = true;
  avatarImage.onerror = () => {
    avatarImage.hidden = true;
    avatar.hidden = false;
  };
  const safePhotoURL = safeGooglePhotoURL(accountPhotoURL);
  if (safePhotoURL) {
    const showPhoto = () => {
      avatar.hidden = true;
      avatarImage.hidden = false;
    };
    avatarImage.onload = showPhoto;
    avatarImage.src = safePhotoURL;
    if (avatarImage.complete && avatarImage.naturalWidth > 0) showPhoto();
  } else {
    avatarImage.removeAttribute('src');
  }
  name.textContent = label;
  container.hidden = false;
}

async function request(path, payload) {
  const response = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(payload)
  });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error('Der Angebotsdienst hat eine ungültige Antwort geliefert.');
  }
  if (!response.ok) throw new Error(result.error || 'Das Angebot konnte nicht geladen werden.');
  return result;
}

function formatPrice(cents, language) {
  return new Intl.NumberFormat(language === 'en' ? 'en-GB' : 'de-DE', {
    style: 'currency',
    currency: 'EUR'
  }).format(cents / 100);
}

function formatExpiry(timestamp, language) {
  return new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : 'de-DE', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: 'UTC'
  }).format(timestamp) + ' UTC';
}

function setRollingCountdownValue(element, nextValue) {
  if (!element) return;
  const previousValue = element.dataset.value || '';
  if (previousValue === nextValue) return;
  element.dataset.value = nextValue;
  element.textContent = nextValue;
  element.classList.remove('is-changing-down', 'is-changing-up');
  void element.offsetWidth;
  element.classList.add(nextValue !== '00' && nextValue < previousValue ? 'is-changing-down' : 'is-changing-up');
  element.addEventListener('animationend', () => {
    element.classList.remove('is-changing-down', 'is-changing-up');
  }, { once: true });
}

function createCountdown(offer, english, idSuffix = offer.tier) {
  const counter = document.createElement('div');
  counter.className = idSuffix === 'shared' ? 'countdown countdown-shared' : 'countdown';
  counter.id = `offer-countdown-${idSuffix}`;
  counter.setAttribute('role', 'timer');
  counter.setAttribute('aria-live', 'off');
  counter.setAttribute('aria-label', english ? 'Live offer countdown' : 'Live-Countdown des Angebots');

  const countdownHeading = document.createElement('div');
  countdownHeading.className = 'countdown-heading';
  const countdownDot = document.createElement('span');
  countdownDot.className = 'countdown-dot';
  countdownDot.setAttribute('aria-hidden', 'true');
  const countdownStatus = document.createElement('span');
  countdownStatus.id = `offer-countdown-${idSuffix}-status`;
  countdownStatus.textContent = english ? 'Time remaining' : 'Angebot endet in';
  countdownHeading.append(countdownDot, countdownStatus);

  const countdownUnits = document.createElement('div');
  countdownUnits.className = 'countdown-units';
  const unitLabels = english
    ? [['days', 'days'], ['hours', 'hours'], ['minutes', 'minutes'], ['seconds', 'seconds']]
    : [['days', 'Tage'], ['hours', 'Stunden'], ['minutes', 'Minuten'], ['seconds', 'Sekunden']];
  for (const [unit, label] of unitLabels) {
    const unitCard = document.createElement('div');
    unitCard.className = 'countdown-unit';
    const value = document.createElement('span');
    value.className = 'countdown-value';
    value.id = `offer-countdown-${idSuffix}-${unit}`;
    value.textContent = '00';
    const unitLabel = document.createElement('span');
    unitLabel.className = 'countdown-unit-label';
    unitLabel.textContent = label;
    unitCard.append(value, unitLabel);
    countdownUnits.append(unitCard);
  }

  const expiry = document.createElement('span');
  expiry.className = 'countdown-expiry';
  expiry.textContent = english
    ? `Offer ends ${formatExpiry(offer.expiresAt, english ? 'en' : 'de')}`
    : `Angebot gültig bis ${formatExpiry(offer.expiresAt, 'de')}`;
  counter.append(countdownHeading, countdownUnits, expiry);
  return counter;
}

let sharedCountdownExpiresAt = null;

function renderCountdown() {
  if (!offerData) return;
  const language = offerData.language;
  const english = language === 'en';
  const currentTime = offerData.serverNow + performance.now() - receivedAt;
  if (sharedCountdownExpiresAt !== null) {
    const remaining = sharedCountdownExpiresAt - currentTime;
    const counter = document.getElementById('offer-countdown-shared');
    const status = document.getElementById('offer-countdown-shared-status');
    const expired = remaining <= 0;
    if (counter) {
      counter.classList.toggle('is-urgent', !expired && remaining <= 24 * 60 * 60 * 1000);
      counter.classList.toggle('is-expired', expired);
    }
    if (status) status.textContent = expired
      ? (english ? 'Offer expired' : 'Angebot abgelaufen')
      : (english ? 'Time remaining' : 'Angebot endet in');
    if (expired) {
      for (const offer of offerData.offers) {
        const button = document.getElementById(`offer-request-${offer.tier}`);
        if (button) button.disabled = true;
      }
    }
    const seconds = expired ? 0 : Math.ceil(remaining / 1000);
    const values = expired ? { days: 0, hours: 0, minutes: 0, seconds: 0 } : {
      days: Math.floor(seconds / 86400),
      hours: Math.floor((seconds % 86400) / 3600),
      minutes: Math.floor((seconds % 3600) / 60),
      seconds: seconds % 60
    };
    for (const [unit, value] of Object.entries(values)) {
      setRollingCountdownValue(
        document.getElementById(`offer-countdown-shared-${unit}`),
        String(value).padStart(2, '0')
      );
    }
    if (expired && countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
    return;
  }
  let active = false;
  for (const offer of offerData.offers) {
    const counter = document.getElementById(`offer-countdown-${offer.tier}`);
    const status = document.getElementById(`offer-countdown-${offer.tier}-status`);
    const button = document.getElementById(`offer-request-${offer.tier}`);
    if (!counter || !status || !button) continue;
    const remaining = offer.expiresAt - currentTime;
    counter.classList.toggle('is-urgent', remaining > 0 && remaining <= 24 * 60 * 60 * 1000);
    counter.classList.toggle('is-expired', remaining <= 0);
    if (remaining <= 0) {
      status.textContent = english ? 'Offer expired' : 'Angebot abgelaufen';
      for (const unit of ['days', 'hours', 'minutes', 'seconds']) {
        const element = document.getElementById(`offer-countdown-${offer.tier}-${unit}`);
        if (element) element.textContent = '00';
      }
      button.disabled = true;
      continue;
    }
    active = true;
    const seconds = Math.ceil(remaining / 1000);
    const values = {
      days: Math.floor(seconds / 86400),
      hours: Math.floor((seconds % 86400) / 3600),
      minutes: Math.floor((seconds % 3600) / 60),
      seconds: seconds % 60
    };
    for (const [unit, value] of Object.entries(values)) {
      const element = document.getElementById(`offer-countdown-${offer.tier}-${unit}`);
      if (!element) continue;
      const nextValue = String(value).padStart(2, '0');
      const previousValue = element.dataset?.value || '';
      if (previousValue !== nextValue) {
        element.textContent = nextValue;
        if (element.dataset) element.dataset.value = nextValue;
        element.classList?.remove('is-changing-down', 'is-changing-up');
        if (element.offsetWidth !== undefined) void element.offsetWidth;
        element.classList?.add(nextValue < previousValue ? 'is-changing-down' : 'is-changing-up');
      }
    }
  }
  if (!active && countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
}

function renderOffers(data) {
  offerData = data;
  receivedAt = performance.now();
  const uniqueExpiryTimes = new Set(data.offers.map(offer => offer.expiresAt));
  sharedCountdownExpiresAt = uniqueExpiryTimes.size === 1 ? data.offers[0].expiresAt : null;
  setLanguage(data.language);
  renderAccountIdentity(data.accountLabel, data.language, data.accountPhotoURL);
  const english = data.language === 'en';
  const testOnly = data.testOnly === true;
  intro.textContent = testOnly
    ? (english
      ? 'This is a test offer. You can send a test request to uWrite Support.'
      : 'Das ist ein Testangebot. Du kannst eine Test-Anfrage an den uWrite-Support senden.')
    : (english
      ? 'Choose the plan that fits you.'
      : 'Wähle den Tarif, der zu dir passt.');

  const cards = data.offers.map(offer => {
    const tierName = offer.tier === 'plus' ? 'Plus' : 'Pro';
    const card = document.createElement('article');
    card.className = offer.tier === 'pro' ? 'offer-card offer-card-pro' : 'offer-card';

    const title = document.createElement('h2');
    title.textContent = `uMate ${tierName}`;

    const prices = document.createElement('div');
    prices.className = 'price-row';
    const price = document.createElement('span');
    price.className = 'offer-price';
    price.textContent = formatPrice(offer.offerPriceCents, data.language);
    const regular = document.createElement('s');
    regular.className = 'regular-price';
    regular.textContent = formatPrice(offer.regularPriceCents, data.language);
    const period = document.createElement('span');
    period.className = 'price-period';
    period.textContent = english ? '/ year' : '/ Jahr';
    const savingPercent = Math.max(0, Math.round(
      (offer.regularPriceCents - offer.offerPriceCents) / offer.regularPriceCents * 100
    ));
    const saving = document.createElement('span');
    saving.className = offer.upgradeDiscount ? 'offer-saving offer-saving-exclusive' : 'offer-saving';
    saving.textContent = offer.upgradeDiscount
      ? (english ? `Exclusive Plus upgrade · −${savingPercent}%` : `Exklusives Plus-Upgrade · −${savingPercent}%`)
      : `−${savingPercent}%`;
    prices.append(price, regular, period, saving);

    const button = document.createElement('button');
    button.className = 'request-button';
    button.id = `offer-request-${offer.tier}`;
    button.type = 'button';
    button.textContent = english
      ? `Request uMate ${tierName} offer`
      : `uMate ${tierName} anfragen`;
    button.addEventListener('click', () => confirmOffer(offer.tier, button));

    card.append(title, prices);
    if (sharedCountdownExpiresAt === null) {
      card.append(createCountdown(offer, english));
    }
    card.append(button);
    return card;
  });
  const list = document.createElement('div');
  list.className = 'offer-list';
  list.replaceChildren(...cards);
  if (sharedCountdownExpiresAt !== null) {
    const sharedCountdown = createCountdown(data.offers[0], english, 'shared');
    content.replaceChildren(sharedCountdown, list);
  } else {
    content.replaceChildren(list);
  }
  requestedTier = ['plus', 'pro'].includes(data.requestedTier) ? data.requestedTier : null;
  renderOfferRequestState();
  renderCountdown();
  countdownTimer = setInterval(renderCountdown, 1000);
}

async function requestOffer(tier, button) {
  if (!token || requestInFlight || requestedTier || button.disabled) return;
  requestInFlight = true;
  button.disabled = true;
  const english = offerData.language === 'en';
  button.textContent = english ? 'Sending request …' : 'Anfrage wird gesendet …';
  setMessage('');
  try {
    const result = await request('/sales/email-offer/request', { token, tier });
    requestedTier = ['plus', 'pro'].includes(result.tier) ? result.tier : tier;
    renderOfferRequestState();
    setMessage(result.created
      ? (english
        ? (offerData.testOnly
          ? 'Test request sent to uWrite Support. No plan or campaign was changed.'
          : 'Your request has been sent. As soon as Support replies, you can find the response in the app support area and by email.')
        : (offerData.testOnly
          ? 'Test-Anfrage an den uWrite-Support gesendet. Tarif und Kampagne wurden nicht geändert.'
          : 'Deine Anfrage wurde gesendet. Sobald der Support geantwortet hat, findest du die Antwort im Support-Bereich der App und per E-Mail.'))
      : (english
        ? 'A request was already submitted for this link. Further requests are disabled.'
        : 'Über diesen Link wurde bereits eine Anfrage gestellt. Weitere Anfragen sind deaktiviert.'));
    token = '';
    sessionStorage.removeItem(TOKEN_KEY);
  } catch (error) {
    button.disabled = false;
    button.textContent = english
      ? `Request uMate ${tier} offer`
      : `uMate ${tier} anfragen`;
    setMessage(error.message, true);
  } finally {
    requestInFlight = false;
  }
}

async function loadOffer() {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    setMessage('Der Angebotslink ist ungültig. Öffne den Link bitte erneut aus deiner E-Mail.', true);
    intro.textContent = 'Das persönliche Angebot konnte nicht geöffnet werden.';
    content.replaceChildren();
    return;
  }
  try {
    sessionStorage.setItem(TOKEN_KEY, token);
    if (tokenFromUrl) history.replaceState(null, '', location.pathname);
    const result = await request('/sales/email-offer', { token });
    if (!Array.isArray(result.offers) || !result.offers.length ||
        !Number.isFinite(result.serverNow) || !['de', 'en'].includes(result.language)) {
      throw new Error('Dieses persönliche Angebot ist nicht mehr verfügbar.');
    }
    renderOffers(result);
  } catch (error) {
    intro.textContent = '';
    content.replaceChildren();
    setMessage(error.message, true);
  }
}

loadOffer();
