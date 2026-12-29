import { normalizeEmailName } from './email-utils.js';
import { createUMateId } from './umate-ids.js';

const ACCOUNT_API_URL = `${(window.UMATE_WORKER_URL || 'https://umate-api.canmatteo.workers.dev/').replace(/\/+$/, '')}`;
const SALES_OFFER_PRICES = Object.freeze({
  standard: Object.freeze({ plus: 299, pro: 479 }),
  flash: Object.freeze({ plus: 249, pro: 399 }),
  mega: Object.freeze({ plus: 198, pro: 395 })
});
let salesOfferTimer = null;
let marketingPreferencesLoaded = false;
let giftCodeOffset = 0;
let supportInboxTimer = null;
let supportInboxUid = null;
let adminSupportUnreadCount = 0;
let adminSupportNotificationEndpointMissing = false;
let supportNotificationTimer = null;
let supportNotificationUid = null;
let supportNotificationVisibilityHandler = null;
let supportNotificationEndpointMissing = false;
let selectedSupportUid = null;
let adminSupportConversationActive = false;
let adminSupportThreads = [];
let supportReplyRequestId = null;
let activeAdminSelect = null;
let adminSelectSequence = 0;
let adminSelectListenersInitialized = false;
const adminSelectStates = new WeakMap();
const VERSIONED_ADMIN_WRITES = new Set([
  '/admin/mail-test', '/admin/email-test', '/admin/sales-campaign', '/admin/sales-test', '/admin/manual-mail',
  '/admin/sales-automation', '/admin/users/delete',
  '/admin/gift-codes/revoke', '/admin/revoke-tier'
]);

function outdatedAdminWorkerError() {
  return new Error('Der Cloudflare Worker ist nicht aktuell. Bitte den aktualisierten Worker bereitstellen, bevor diese Admin-Funktion verwendet wird.');
}

function getAccountLocale() {
  return window.getAppLanguage?.() === 'en' ? 'en-US' : 'de-DE';
}

const ADMIN_HINT_COOKIE = 'uwrite-admin-hint';

function getAdminHint(uid) {
  const cookie = document.cookie.split(';').map(value => value.trim())
    .find(value => value.startsWith(`${ADMIN_HINT_COOKIE}=`));
  const value = cookie?.slice(ADMIN_HINT_COOKIE.length + 1);
  if (value === encodeURIComponent(`${uid}:admin`)) return true;
  if (value === encodeURIComponent(`${uid}:not-admin`)) return false;
  return null;
}

function saveAdminHint(uid, isAdmin) {
  const maxAge = isAdmin ? 2592000 : 86400;
  const secure = location.protocol === 'https:' ? ';Secure' : '';
  document.cookie = `${ADMIN_HINT_COOKIE}=${encodeURIComponent(`${uid}:${isAdmin ? 'admin' : 'not-admin'}`)};max-age=${maxAge};path=/;SameSite=Lax${secure}`;
}

function clearAdminHint() {
  const secure = location.protocol === 'https:' ? ';Secure' : '';
  document.cookie = `${ADMIN_HINT_COOKIE}=;max-age=0;path=/;SameSite=Lax${secure}`;
}

function formatNumber(value) {
  return new Intl.NumberFormat(getAccountLocale()).format(value);
}

function currentAccountUser() {
  let user;
  try {
    user = window.firebase?.auth?.()?.currentUser;
  } catch {
    user = null;
  }
  if (!user || typeof user.getIdToken !== 'function') {
    throw new Error('Bitte melde dich an, um diese Kontofunktion zu verwenden.');
  }
  return user;
}

async function accountApi(path, { method = 'GET', body } = {}) {
  if (method === 'POST' && VERSIONED_ADMIN_WRITES.has(path)) {
    const capabilities = await accountApi('/admin/capabilities');
    if (capabilities?.adminApiVersion !== 1) throw outdatedAdminWorkerError();
    if (path === '/admin/sales-test' && capabilities?.adminSalesTests !== true) throw outdatedAdminWorkerError();
    if (path === '/admin/email-test' && capabilities?.adminEmailTests !== true) throw outdatedAdminWorkerError();
    if (path === '/admin/sales-automation' && capabilities?.adminSalesAutomation !== true) throw outdatedAdminWorkerError();
    if (path === '/admin/users/delete' && capabilities?.adminAccountDeletion !== true) throw outdatedAdminWorkerError();
  }
  if (method === 'POST' && ['/admin/tier', '/admin/codes', '/admin/bonus'].includes(path)) {
    const capabilities = await accountApi('/admin/capabilities');
    if (capabilities?.timedAdminGrants !== true) throw outdatedAdminWorkerError();
  }
  const user = currentAccountUser();
  const timeoutMs = path === '/admin/sales-automation' ? 120000 : 30000;
  const controller = new AbortController();
  let timeoutId;
  try {
    const request = (async () => {
      const headers = { Authorization: `Bearer ${await user.getIdToken()}` };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const response = await fetch(`${ACCOUNT_API_URL}${path}`, {
        method,
        headers,
        ...(path.startsWith('/support/') || path.startsWith('/admin/support/') ? { cache: 'no-store' } : {}),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal
      });
      if ((response.status === 404 || response.status === 405) &&
          ['/admin/capabilities', '/admin/mail-status', '/admin/sales-automation', '/admin/gift-codes'].includes(path.split('?')[0])) {
        throw outdatedAdminWorkerError();
      }
      let result;
      try {
        result = await response.json();
      } catch {
        const error = new Error(`Der Kontodienst hat eine ungültige Antwort geliefert (HTTP ${response.status}).`);
        error.status = response.status;
        throw error;
      }
      if (!response.ok) {
        const error = new Error(result.error || `Kontofunktion fehlgeschlagen (HTTP ${response.status}).`);
        error.status = response.status;
        throw error;
      }
      return result;
    })();
    const timeout = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        controller.abort();
        reject(new Error('Kontodienst-Timeout.'));
      }, timeoutMs);
    });
    return await Promise.race([request, timeout]);
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(window.getAppLanguage?.() === 'en'
        ? 'The account service did not respond in time. Please try again.'
        : 'Der Kontodienst hat nicht rechtzeitig geantwortet. Bitte versuche es erneut.');
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function getAccountSalesOverview() {
  try {
    const overview = await accountApi('/account/overview');
    if (!overview?.preferences || !overview.sales || !overview.pricing) {
      throw new Error('Der Kontodienst hat eine ungültige Übersicht geliefert.');
    }
    const planWelcome = overview.planWelcome ?? null;
    if (planWelcome !== null && (!planWelcome || ![null, 'plus', 'pro'].includes(planWelcome.tier))) {
      throw new Error('Der Kontodienst hat einen ungültigen Begrüßungsstatus geliefert.');
    }
    return { ...overview, planWelcome };
  } catch (error) {
    if (error.status !== 404 && error.status !== 405) throw error;
    const [preferences, sales, pricing] = await Promise.all([
      accountApi('/marketing/preferences'),
      accountApi('/sales/offer'),
      accountApi('/sales/pricing')
    ]);
    return { preferences, sales, pricing, planWelcome: null };
  }
}

function showPlanMessage(message, isError = false, target = 'acct-plan-message') {
  if (target === 'acct-admin-message') {
    if (message) window.showToast?.(window.translateAppText?.(message) || message);
    return;
  }
  const element = document.getElementById(target);
  if (!element) return;
  element.textContent = message;
  element.classList.toggle('is-error', isError);
}

function getPlanWelcomeContent(tier, language = window.getAppLanguage?.()) {
  const english = language === 'en';
  const features = {
    plus: {
      de: ['28.000 KI-Credits täglich', '110.000 KI-Credits pro Woche', '30 Arbeitsblätter täglich', '3 Anfragen pro Minute'],
      en: ['28,000 AI credits per day', '110,000 AI credits per week', '30 worksheets per day', '3 requests per minute']
    },
    pro: {
      de: ['45.000 KI-Credits täglich', '180.000 KI-Credits pro Woche', '100 Arbeitsblätter täglich', '4 Anfragen pro Minute'],
      en: ['45,000 AI credits per day', '180,000 AI credits per week', '100 worksheets per day', '4 requests per minute']
    }
  }[tier];
  if (!features) throw new Error('Der aktivierte Tarif ist ungültig.');
  return {
    title: english ? `Your uMate ${tier.toUpperCase()} plan is active!` : `Dein uMate ${tier.toUpperCase()}-Tarif ist aktiv!`,
    description: english ? 'These features are now available to you:' : 'Diese Funktionen stehen dir jetzt zur Verfügung:',
    features: features[english ? 'en' : 'de']
  };
}

function showPlanActivationWelcome(tier, uid) {
  const dialog = document.getElementById('plan-activation-dialog');
  if (!dialog) {
    showPlanMessage(`${({ plus: 'Plus', pro: 'Pro' })[tier] || 'Tarif'} aktiviert.`);
    return;
  }
  const content = getPlanWelcomeContent(tier);
  const title = document.getElementById('plan-activation-title');
  const description = document.getElementById('plan-activation-description');
  const featureList = document.getElementById('plan-activation-features');
  if (title) title.textContent = content.title;
  if (description) description.textContent = content.description;
  if (featureList) {
    featureList.replaceChildren(...content.features.map(feature => {
      const item = document.createElement('li');
      item.textContent = feature;
      return item;
    }));
  }
  if (uid) dialog.dataset.pendingWelcomeUid = uid;
  if (!dialog.open) dialog.showModal();
  if (window.lucide) lucide.createIcons();
}

function closeAdminSelect(restoreFocus = false) {
  const state = activeAdminSelect;
  if (!state) return;
  activeAdminSelect = null;
  state.trigger.setAttribute('aria-expanded', 'false');
  state.menu.remove();
  if (restoreFocus && !state.trigger.disabled) state.trigger.focus();
}

function positionAdminSelectMenu(state) {
  if (activeAdminSelect !== state || !state.menu.isConnected) return;
  const rect = state.trigger.getBoundingClientRect();
  const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
  const viewportHeight = window.visualViewport?.height || window.innerHeight;
  const visibleCount = state.listbox.querySelectorAll('[role="option"]').length;
  const desiredHeight = Math.min(280, (state.search ? 50 : 0) + Math.min(visibleCount, 6) * 38 + 12);
  const below = Math.max(0, viewportHeight - rect.bottom - 8);
  const above = Math.max(0, rect.top - 8);
  const openAbove = below < desiredHeight && above > below;
  const available = openAbove ? above : below;
  const height = Math.max(40, Math.min(desiredHeight, available));
  const left = Math.max(8, Math.min(rect.left, viewportWidth - rect.width - 8));
  state.menu.style.left = `${left}px`;
  state.menu.style.width = `${Math.min(rect.width, viewportWidth - 16)}px`;
  state.menu.style.maxHeight = `${height}px`;
  state.menu.style.top = `${openAbove ? Math.max(8, rect.top - height - 6) : Math.min(viewportHeight - height - 8, rect.bottom + 6)}px`;
}

function renderAdminSelectOptions(state) {
  const { select, listbox } = state;
  const query = state.search?.value.trim().toLocaleLowerCase(getAccountLocale()) || '';
  const options = [...select.options].map((option, index) => ({ option, index }))
    .filter(({ option }) => !query ||
      (option.dataset.searchText || option.textContent).toLocaleLowerCase(getAccountLocale()).includes(query));
  listbox.replaceChildren(...options.map(({ option, index }) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'account-admin-select-option';
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', String(index === select.selectedIndex));
    item.textContent = option.textContent.trim();
    item.disabled = option.disabled;
    item.addEventListener('click', () => {
      select.selectedIndex = index;
      closeAdminSelect();
      select.dispatchEvent(new Event('change', { bubbles: true }));
      state.trigger.focus();
    });
    return item;
  }));
  if (!options.length) {
    const empty = document.createElement('div');
    empty.className = 'account-admin-select-empty';
    empty.setAttribute('role', 'status');
    empty.textContent = window.translateAppText?.('Keine Nutzer gefunden.') ||
      (window.getAppLanguage?.() === 'en' ? 'No users found.' : 'Keine Nutzer gefunden.');
    listbox.appendChild(empty);
  }
}

function openAdminSelect(state) {
  if (state.trigger.disabled) return;
  if (activeAdminSelect === state) {
    closeAdminSelect();
    return;
  }
  closeAdminSelect();
  if (state.search) state.search.value = '';
  renderAdminSelectOptions(state);
  document.body.appendChild(state.menu);
  activeAdminSelect = state;
  state.trigger.setAttribute('aria-expanded', 'true');
  positionAdminSelectMenu(state);
  if (state.search) {
    state.search.focus();
  } else {
    state.listbox.querySelector('[aria-selected="true"]:not(:disabled)')?.focus();
  }
}

function installAdminSelectListeners() {
  if (adminSelectListenersInitialized) return;
  adminSelectListenersInitialized = true;
  document.addEventListener('pointerdown', event => {
    if (activeAdminSelect && !activeAdminSelect.wrapper.contains(event.target) &&
        !activeAdminSelect.menu.contains(event.target)) closeAdminSelect();
  }, true);
  document.addEventListener('focusin', event => {
    if (activeAdminSelect && !activeAdminSelect.wrapper.contains(event.target) &&
        !activeAdminSelect.menu.contains(event.target)) closeAdminSelect();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && activeAdminSelect) {
      event.preventDefault();
      event.stopPropagation();
      closeAdminSelect(true);
    }
  });
  window.addEventListener('resize', () => {
    if (activeAdminSelect) positionAdminSelectMenu(activeAdminSelect);
  });
  window.addEventListener('scroll', () => {
    if (activeAdminSelect) positionAdminSelectMenu(activeAdminSelect);
  }, true);
  window.visualViewport?.addEventListener('resize', () => {
    if (activeAdminSelect) positionAdminSelectMenu(activeAdminSelect);
  });
  window.visualViewport?.addEventListener('scroll', () => {
    if (activeAdminSelect) positionAdminSelectMenu(activeAdminSelect);
  });
}

function enhanceAdminSelect(select) {
  if (!select || adminSelectStates.has(select)) return;
  installAdminSelectListeners();
  const wrapper = document.createElement('div');
  wrapper.className = 'account-admin-select';
  select.parentNode.insertBefore(wrapper, select);
  wrapper.appendChild(select);
  select.classList.add('account-admin-select-native');
  select.tabIndex = -1;
  select.setAttribute('aria-hidden', 'true');

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'account-admin-select-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-label', select.getAttribute('aria-label') || select.id || 'Auswahl');
  const value = document.createElement('span');
  value.className = 'account-admin-select-value';
  const icon = document.createElement('i');
  icon.dataset.lucide = 'chevron-down';
  icon.setAttribute('aria-hidden', 'true');
  trigger.append(value, icon);

  const menu = document.createElement('div');
  menu.id = `account-admin-select-${++adminSelectSequence}`;
  menu.className = 'account-admin-select-menu';
  menu.setAttribute('role', 'presentation');
  const listbox = document.createElement('div');
  listbox.id = `${menu.id}-options`;
  listbox.className = 'account-admin-select-listbox';
  listbox.setAttribute('role', 'listbox');
  trigger.setAttribute('aria-controls', listbox.id);
  const searchable = select.dataset.searchable === 'true';
  let search = null;
  if (searchable) {
    search = document.createElement('input');
    search.type = 'search';
    search.className = 'account-admin-select-search';
    search.autocomplete = 'off';
    search.placeholder = window.translateAppText?.('Nutzer suchen…') ||
      (window.getAppLanguage?.() === 'en' ? 'Search users…' : 'Nutzer suchen…');
    search.setAttribute('aria-label', search.placeholder);
    search.addEventListener('input', () => {
      renderAdminSelectOptions(state);
      positionAdminSelectMenu(state);
    });
    menu.appendChild(search);
  }
  menu.appendChild(listbox);
  const state = { select, wrapper, trigger, value, menu, listbox, search };
  adminSelectStates.set(select, state);
  wrapper.appendChild(trigger);

  const refresh = () => {
    const selected = select.options[select.selectedIndex];
    const selectedText = selected?.textContent.trim();
    value.textContent = selectedText || (window.getAppLanguage?.() === 'en' ? 'Choose…' : 'Auswählen…');
    trigger.disabled = select.disabled || select.options.length === 0;
    trigger.setAttribute('aria-label', `${select.getAttribute('aria-label') || 'Auswahl'}: ${value.textContent}`);
    if (activeAdminSelect === state) {
      renderAdminSelectOptions(state);
      positionAdminSelectMenu(state);
    }
  };
  trigger.addEventListener('click', () => openAdminSelect(state));
  trigger.addEventListener('keydown', event => {
    if (!['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    if (activeAdminSelect !== state) openAdminSelect(state);
    if (state.search) state.search.focus();
    else {
      const options = [...state.listbox.querySelectorAll('[role="option"]:not(:disabled)')];
      if (options.length) options[event.key === 'ArrowUp' ? options.length - 1 : 0].focus();
    }
  });
  menu.addEventListener('keydown', event => {
    const options = [...state.listbox.querySelectorAll('[role="option"]:not(:disabled)')];
    if (state.search && event.target === state.search &&
        !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    const current = options.indexOf(document.activeElement);
    let next = current;
    if (event.key === 'ArrowDown') next = Math.min(options.length - 1, current + 1);
    else if (event.key === 'ArrowUp') next = current < 0 ? options.length - 1 : Math.max(0, current - 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = options.length - 1;
    else return;
    event.preventDefault();
    if (next >= 0) options[next]?.focus();
  });
  select.addEventListener('change', refresh);
  state.refresh = refresh;
  state.observer = new MutationObserver(refresh);
  state.observer.observe(select, {
    childList: true, subtree: true, characterData: true, attributes: true
  });
  refresh();
  window.lucide?.createIcons();
}

function disposeAdminSelects(container) {
  container.querySelectorAll('.account-admin-select-native').forEach(select => {
    const state = adminSelectStates.get(select);
    if (!state) return;
    if (activeAdminSelect === state) closeAdminSelect();
    state.observer.disconnect();
    adminSelectStates.delete(select);
  });
}

function enhanceAdminNumberInput(input) {
  if (!input || input.closest('.account-number-control')) return;
  const wrapper = document.createElement('div');
  wrapper.className = 'account-number-control';
  input.parentNode.insertBefore(wrapper, input);
  wrapper.appendChild(input);
  input.classList.add('account-number-control-input');

  const buttons = document.createElement('span');
  buttons.className = 'account-number-control-buttons';
  const decrement = document.createElement('button');
  const increment = document.createElement('button');
  for (const [button, iconName, direction] of [
    [increment, 'chevron-up', 'increase'],
    [decrement, 'chevron-down', 'decrease']
  ]) {
    button.type = 'button';
    button.className = 'account-number-step';
    button.dataset.direction = direction;
    const icon = document.createElement('i');
    icon.dataset.lucide = iconName;
    icon.setAttribute('aria-hidden', 'true');
    button.appendChild(icon);
    button.addEventListener('click', () => {
      const previous = input.value;
      if (direction === 'increase') input.stepUp();
      else input.stepDown();
      if (input.value !== previous) {
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
  }
  buttons.append(increment, decrement);
  wrapper.appendChild(buttons);
  const refresh = () => {
    const value = input.value === '' ? null : Number(input.value);
    decrement.disabled = value !== null && Number.isFinite(value) && value <= Number(input.min);
    increment.disabled = value !== null && Number.isFinite(value) && value >= Number(input.max);
  };
  const refreshLabels = () => {
    for (const button of buttons.querySelectorAll('.account-number-step')) {
      const increase = button.dataset.direction === 'increase';
      button.setAttribute('aria-label', window.getAppLanguage?.() === 'en'
        ? (increase ? 'Increase value' : 'Decrease value')
        : (increase ? 'Wert erhöhen' : 'Wert verringern'));
    }
  };
  input.addEventListener('input', refresh);
  input.addEventListener('change', refresh);
  window.addEventListener('uwrite-language-change', refreshLabels);
  refreshLabels();
  refresh();
  window.lucide?.createIcons();
}

function renderSupportMessages(container, messages, senderLabels) {
  if (!container) return;
  if (!messages.length) {
    const empty = document.createElement('p');
    empty.className = 'account-support-empty';
    empty.textContent = window.getAppLanguage?.() === 'en'
      ? 'No messages yet. Write to us to start the conversation.'
      : 'Noch keine Nachrichten. Schreib uns, um den Chat zu starten.';
    container.replaceChildren(empty);
    return;
  }
  container.replaceChildren(...messages.map(message => {
    const item = document.createElement('article');
    item.className = `account-support-message account-support-message-${message.sender}`;
    const meta = document.createElement('div');
    meta.className = 'account-support-message-meta';
    const heading = document.createElement('strong');
    heading.textContent = senderLabels[message.sender] || message.sender;
    const timestamp = document.createElement('time');
    timestamp.dateTime = new Date(message.createdAt).toISOString();
    timestamp.textContent = formatDateTime(message.createdAt);
    const content = document.createElement('p');
    content.textContent = message.message;
    meta.append(heading, timestamp);
    item.append(meta, content);
    return item;
  }));
  container.scrollTop = container.scrollHeight;
}

function updateSupportUnreadIndicators(unreadCount) {
  const count = Number.isSafeInteger(unreadCount) && unreadCount > 0 ? unreadCount : 0;
  const label = window.getAppLanguage?.() === 'en'
    ? `${count} new support message${count === 1 ? '' : 's'}`
    : `${count} neue Support-Nachricht${count === 1 ? '' : 'en'}`;
  for (const id of [
    'settings-support-indicator',
    'mobile-settings-support-indicator',
    'settings-category-support-indicator'
  ]) {
    const indicator = document.getElementById(id);
    if (!indicator) continue;
    indicator.hidden = count === 0;
    indicator.textContent = count > 99 ? '99+' : String(count);
    if (count > 0) indicator.setAttribute('aria-label', label);
  }
}

const SUPPORT_READ_CURSOR_NONE = 'none';

function supportMessageReadCursor(message) {
  return message.id !== undefined && message.id !== null
    ? `id:${message.id}`
    : `date:${message.createdAt}`;
}

function getLegacySupportUnreadCount(uid, messages, markRead = false) {
  const adminMessages = messages.filter(message => message.sender === 'admin');
  const key = `uwrite:support-read:${encodeURIComponent(uid)}`;
  const latestCursor = adminMessages.length
    ? supportMessageReadCursor(adminMessages[adminMessages.length - 1])
    : SUPPORT_READ_CURSOR_NONE;
  const savedCursor = localStorage.getItem(key);

  if (markRead) {
    localStorage.setItem(key, latestCursor);
    return 0;
  }
  if (savedCursor === null) {
    localStorage.setItem(key, latestCursor);
    return 0;
  }
  if (savedCursor === SUPPORT_READ_CURSOR_NONE) return adminMessages.length;
  const cursorIndex = adminMessages.findIndex(message => supportMessageReadCursor(message) === savedCursor);
  return cursorIndex < 0 ? 0 : adminMessages.length - cursorIndex - 1;
}

function getSupportUnreadCount(result, uid, markRead = false) {
  const messages = Array.isArray(result.messages) ? result.messages : null;
  const legacyCount = messages ? getLegacySupportUnreadCount(uid, messages, markRead) : null;
  if (markRead) return 0;

  const count = result.userUnreadCount ?? result.unreadCount;
  if (Number.isSafeInteger(count) && count >= 0) return count;
  const unread = result.userUnread ?? result.unread;
  if (typeof unread === 'boolean') {
    if (!unread) return 0;
    return legacyCount === null ? 1 : Math.max(legacyCount, 1);
  }
  if (legacyCount !== null) return legacyCount;
  throw new Error('Der Worker hat einen ungültigen Support-Benachrichtigungsstatus geliefert.');
}

function isSupportSettingsPageOpen() {
  const modal = document.getElementById('settings-modal');
  const page = document.querySelector('#settings-modal [data-settings-page="support"]');
  return modal?.classList.contains('open') === true && page?.style.display === 'flex';
}

function isDocumentVisible() {
  return document.visibilityState !== 'hidden';
}

async function loadUserSupportThread(expectedUid = currentAccountUser().uid, { markRead = false } = {}) {
  const result = await accountApi(`/support/thread${markRead ? '?markRead=true' : ''}`);
  if (currentAccountUser().uid !== expectedUid) return;
  const container = document.getElementById('acct-support-thread-messages');
  if (container) {
    renderSupportMessages(container, result.messages || [], {
      user: window.getAppLanguage?.() === 'en' ? 'You' : 'Du',
      admin: window.getAppLanguage?.() === 'en' ? 'uWrite Support' : 'uWrite Support'
    });
  }
  updateSupportUnreadIndicators(getSupportUnreadCount(result, expectedUid, markRead));
  return result;
}

async function refreshSupportNotificationStatus(expectedUid) {
  let result;
  if (!supportNotificationEndpointMissing) {
    try {
      result = await accountApi('/support/notifications');
    } catch (error) {
      if (error.status !== 404 && error.status !== 405) throw error;
      supportNotificationEndpointMissing = true;
    }
  }
  if (supportNotificationEndpointMissing) {
    const markRead = isSupportSettingsPageOpen();
    result = await accountApi(`/support/thread${markRead ? '?markRead=true' : ''}`);
    let user;
    try {
      user = currentAccountUser();
    } catch {
      return;
    }
    if (supportNotificationUid !== expectedUid || user.uid !== expectedUid) return;
    const count = getSupportUnreadCount(result, expectedUid, markRead);
    if (markRead) {
      const container = document.getElementById('acct-support-thread-messages');
      if (container) {
        renderSupportMessages(container, result.messages || [], {
          user: window.getAppLanguage?.() === 'en' ? 'You' : 'Du',
          admin: 'uWrite Support'
        });
      }
    }
    updateSupportUnreadIndicators(count);
    return;
  }
  const unreadCount = getSupportUnreadCount(result, expectedUid);
  let user;
  try {
    user = currentAccountUser();
  } catch {
    return;
  }
  if (supportNotificationUid !== expectedUid || user.uid !== expectedUid) return;
  if (unreadCount > 0 && isSupportSettingsPageOpen()) {
    await loadUserSupportThread(expectedUid, { markRead: true });
    return;
  }
  updateSupportUnreadIndicators(unreadCount);
}

function startSupportNotificationPolling(uid) {
  if (supportNotificationUid === uid && supportNotificationTimer !== null) return;
  stopSupportNotificationPolling();
  supportNotificationUid = uid;
  let backgroundPolls = 0;
  let refreshInFlight = false;
  const refresh = async (force = false) => {
    if (!isDocumentVisible() || refreshInFlight) return;
    const supportPageOpen = isSupportSettingsPageOpen();
    if (!supportPageOpen && !force && ++backgroundPolls % 4 !== 0) return;
    if (force) backgroundPolls = 0;
    if (supportPageOpen) backgroundPolls = 0;
    refreshInFlight = true;
    try {
      await refreshSupportNotificationStatus(uid);
    } catch (error) {
      console.warn('uWrite: Support-Benachrichtigung konnte nicht geladen werden.', error);
    } finally {
      refreshInFlight = false;
    }
  };
  supportNotificationVisibilityHandler = () => {
    if (isDocumentVisible()) void refresh(true);
  };
  document.addEventListener('visibilitychange', supportNotificationVisibilityHandler);
  void refresh(true);
  supportNotificationTimer = window.setInterval(refresh, 15000);
}

function stopSupportNotificationPolling() {
  if (supportNotificationTimer !== null) clearInterval(supportNotificationTimer);
  if (supportNotificationVisibilityHandler) {
    document.removeEventListener('visibilitychange', supportNotificationVisibilityHandler);
  }
  supportNotificationTimer = null;
  supportNotificationVisibilityHandler = null;
  supportNotificationUid = null;
  updateSupportUnreadIndicators(0);
}

async function loadAdminSupportConversation(uid) {
  const container = document.getElementById('acct-admin-support-messages');
  const form = document.getElementById('acct-admin-support-reply-form');
  const result = await accountApi(`/admin/support/messages?uid=${encodeURIComponent(uid)}`);
  if (selectedSupportUid !== uid || document.getElementById('acct-admin-dashboard')?.hidden) return;
  const subject = result.thread?.subject || '';
  const header = document.createElement('strong');
  header.className = 'account-admin-inbox-subject';
  const displayName = normalizeEmailName(result.thread?.displayName || '') || result.thread?.email || uid;
  header.textContent = `${displayName} · ${subject}`;
  const log = document.createElement('div');
  log.className = 'account-admin-inbox-log';
  renderSupportMessages(log, result.messages || [], {
    user: window.getAppLanguage?.() === 'en' ? 'User' : 'Nutzer',
    admin: window.getAppLanguage?.() === 'en' ? 'Support' : 'Support'
  });
  if (container) {
    container.replaceChildren(header, log);
    container.scrollTop = container.scrollHeight;
  }
  if (form) form.hidden = false;
}

function normalizeSupportSearch(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function filterAdminUsers() {
  const tbody = document.getElementById('acct-admin-users');
  const search = document.getElementById('acct-admin-users-search');
  const noResults = document.getElementById('acct-admin-users-no-results');
  if (!tbody || !search) return;
  const query = normalizeSupportSearch(search.value.trim());
  const rows = [...tbody.querySelectorAll('tr[data-admin-search]')];
  let visibleCount = 0;
  rows.forEach(row => {
    const matches = !query || row.dataset.adminSearch.includes(query);
    row.hidden = !matches;
    if (matches) visibleCount++;
  });
  if (noResults) noResults.hidden = !query || visibleCount > 0 || rows.length === 0;
}

function updateAdminSupportUnreadBadge(count) {
  adminSupportUnreadCount = count;
  const badge = document.getElementById('acct-admin-support-unread-badge');
  const headingBadge = document.getElementById('acct-admin-support-unread-count');
  const launcher = document.getElementById('acct-admin-launcher');
  const dashboard = document.getElementById('acct-admin-dashboard');
  const dashboardOpen = dashboard && !dashboard.hidden;
  const language = window.getAppLanguage?.() === 'en' ? 'en' : 'de';
  const countText = count > 99 ? '99+' : String(count);
  const unreadLabel = language === 'en'
    ? `${count} new support message${count === 1 ? '' : 's'}`
    : `${count} neue Support-Nachricht${count === 1 ? '' : 'en'}`;
  if (badge) {
    badge.hidden = dashboardOpen || count === 0;
    badge.textContent = count === 0 ? '' : countText;
    badge.setAttribute('aria-label', unreadLabel);
    badge.title = unreadLabel;
  }
  if (headingBadge) {
    headingBadge.hidden = count === 0;
    headingBadge.textContent = count === 0 ? '' : language === 'en' ? `${countText} new` : `${countText} neu`;
    headingBadge.setAttribute('aria-label', unreadLabel);
    headingBadge.title = unreadLabel;
  }
  if (launcher) {
    const visibleCount = dashboardOpen ? 0 : count;
    const actionLabel = language === 'en'
      ? dashboardOpen ? 'Close admin' : 'Open admin'
      : dashboardOpen ? 'Admin schließen' : 'Admin öffnen';
    const visibleUnreadLabel = language === 'en'
      ? `${visibleCount} new support message${visibleCount === 1 ? '' : 's'}`
      : `${visibleCount} neue Support-Nachricht${visibleCount === 1 ? '' : 'en'}`;
    launcher.setAttribute('aria-label', visibleCount === 0 ? actionLabel : `${actionLabel}, ${visibleUnreadLabel}`);
    launcher.title = visibleCount === 0 ? actionLabel : `${actionLabel} · ${visibleUnreadLabel}`;
  }
}

async function refreshAdminSupportUnreadCount(expectedUid) {
  const requestingUid = expectedUid || currentAccountUser().uid;
  let count;
  if (!adminSupportNotificationEndpointMissing) {
    try {
      const result = await accountApi('/admin/support/notifications');
      count = Number(result.count);
    } catch (error) {
      if (error.status !== 404 && error.status !== 405) throw error;
      adminSupportNotificationEndpointMissing = true;
    }
  }
  if (adminSupportNotificationEndpointMissing) {
    const result = await accountApi('/admin/support/threads');
    if (!Array.isArray(result.threads)) {
      throw new Error('Der Worker hat keine gültige Support-Unterhaltungsliste geliefert.');
    }
    count = result.threads.reduce((total, thread) => {
      const unread = Number(thread.adminUnread);
      if (!Number.isSafeInteger(unread) || unread < 0) {
        throw new Error('Der Worker hat eine ungültige Anzahl ungelesener Support-Nachrichten geliefert.');
      }
      return total + unread;
    }, 0);
  }
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error('Der Worker hat eine ungültige Anzahl neuer Support-Nachrichten geliefert.');
  }
  let user;
  try {
    user = currentAccountUser();
  } catch {
    return;
  }
  if (user.uid !== requestingUid) return;
  updateAdminSupportUnreadBadge(count);
}

function stopAdminSupportNotificationPolling() {
  if (supportInboxTimer !== null) clearInterval(supportInboxTimer);
  supportInboxTimer = null;
  supportInboxUid = null;
  updateAdminSupportUnreadBadge(0);
}

async function startAdminSupportNotificationPolling(uid) {
  const poll = async (refreshThreads = true) => {
    if (!isDocumentVisible()) return;
    let user;
    try {
      user = currentAccountUser();
    } catch {
      stopAdminSupportNotificationPolling();
      return;
    }
    if (user.uid !== uid) {
      stopAdminSupportNotificationPolling();
      return;
    }
    try {
      await refreshAdminSupportUnreadCount(uid);
    } catch (error) {
      if (error.status === 403) {
        saveAdminHint(uid, false);
        const launcher = document.getElementById('acct-admin-launcher');
        if (launcher) launcher.hidden = true;
        clearAdminDashboardData();
        return;
      }
      console.warn('uWrite: Neue Support-Nachrichten konnten nicht abgefragt werden.', error);
    }
    const dashboard = document.getElementById('acct-admin-dashboard');
    if (refreshThreads && dashboard && !dashboard.hidden && dashboard.dataset.adminVerified === 'true') {
      try {
        await loadAdminSupportThreads();
      } catch (error) {
        showPlanMessage(error.message, true, 'acct-admin-message');
      }
    }
  };
  if (supportInboxTimer !== null && supportInboxUid === uid) {
    await poll(false);
    return;
  }
  stopAdminSupportNotificationPolling();
  supportInboxUid = uid;
  supportInboxTimer = window.setInterval(() => poll(), 60000);
  await poll(false);
}

async function discoverAdminAccount(uid) {
  try {
    const result = await accountApi('/admin/status');
    if (typeof result.isAdmin !== 'boolean') {
      throw new Error('Der Worker hat einen ungültigen Admin-Status geliefert.');
    }
    let user;
    try {
      user = currentAccountUser();
    } catch {
      return;
    }
    if (user.uid !== uid) return;
    saveAdminHint(uid, result.isAdmin);
    const launcher = document.getElementById('acct-admin-launcher');
    if (launcher) launcher.hidden = !result.isAdmin;
    if (result.isAdmin) {
      await startAdminSupportNotificationPolling(uid);
    } else {
      stopAdminSupportNotificationPolling();
    }
  } catch (error) {
    console.warn('uWrite: Admin-Status konnte nicht geprüft werden.', error);
  }
}

function renderAdminSupportThreads() {
  const list = document.getElementById('acct-admin-support-threads');
  if (!list) return;
  const query = normalizeSupportSearch(document.getElementById('acct-admin-support-search')?.value);
  const matches = adminSupportThreads.filter(thread => !query || [
    normalizeEmailName(thread.displayName || ''), thread.email, thread.uid
  ].some(value => normalizeSupportSearch(value).includes(query)));
  const items = matches.map(thread => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'account-admin-inbox-thread';
    const unreadCount = Number(thread.adminUnread);
    if (!Number.isSafeInteger(unreadCount) || unreadCount < 0) {
      throw new Error('Der Worker hat eine ungültige Anzahl ungelesener Support-Nachrichten geliefert.');
    }
    button.classList.toggle('is-selected', adminSupportConversationActive && thread.uid === selectedSupportUid);
    button.classList.toggle('is-unread', unreadCount > 0);
    const title = document.createElement('strong');
    title.textContent = normalizeEmailName(thread.displayName || '') || thread.email || thread.uid;
    const unreadBadge = document.createElement('span');
    unreadBadge.className = 'account-admin-inbox-thread-unread';
    unreadBadge.hidden = unreadCount === 0;
    unreadBadge.textContent = unreadCount > 99 ? '99+' : String(unreadCount);
    const language = window.getAppLanguage?.() === 'en' ? 'en' : 'de';
    const unreadLabel = language === 'en'
      ? `${unreadCount} unread support message${unreadCount === 1 ? '' : 's'}`
      : `${unreadCount} ungelesene Support-Nachricht${unreadCount === 1 ? '' : 'en'}`;
    unreadBadge.setAttribute('aria-label', unreadLabel);
    unreadBadge.title = unreadLabel;
    const plan = document.createElement('small');
    plan.textContent = thread.planTier
      ? `${thread.planTier.toUpperCase()} · ${thread.email}`
      : thread.email || thread.uid;
    const preview = document.createElement('span');
    preview.textContent = `${thread.lastSender === 'admin' ? 'Support: ' : ''}${thread.lastMessage}`;
    const date = document.createElement('time');
    date.dateTime = new Date(thread.updatedAt).toISOString();
    date.textContent = formatDateTime(thread.updatedAt);
    button.append(title, unreadBadge, plan, preview, date);
    button.addEventListener('click', async () => {
      if (selectedSupportUid !== thread.uid) supportReplyRequestId = null;
      selectedSupportUid = thread.uid;
      adminSupportConversationActive = true;
      list.querySelectorAll('.account-admin-inbox-thread').forEach(item => item.classList.remove('is-selected'));
      button.classList.add('is-selected');
      try {
        await loadAdminSupportConversation(thread.uid);
        thread.adminUnread = 0;
        button.classList.remove('is-unread');
        unreadBadge.hidden = true;
        unreadBadge.textContent = '';
        await refreshAdminSupportUnreadCount();
      } catch (error) {
        showPlanMessage(error.message, true, 'acct-admin-message');
      }
    });
    return button;
  });
  if (!matches.length) {
    const empty = document.createElement('p');
    empty.className = 'account-admin-inbox-empty';
    empty.textContent = adminSupportThreads.length
      ? window.getAppLanguage?.() === 'en' ? 'No matching users found.' : 'Keine passenden Nutzer gefunden.'
      : window.getAppLanguage?.() === 'en' ? 'No support conversations yet.' : 'Noch keine Support-Unterhaltungen.';
    items.push(empty);
  }
  list.replaceChildren(...items);
}

async function loadAdminSupportThreads() {
  if (!document.getElementById('acct-admin-support-threads') ||
      document.getElementById('acct-admin-dashboard')?.dataset.adminVerified !== 'true') return;
  const { threads } = await accountApi('/admin/support/threads');
  if (document.getElementById('acct-admin-dashboard')?.hidden) return;
  adminSupportThreads = Array.isArray(threads) ? threads : [];
  renderAdminSupportThreads();
  if (!adminSupportThreads.length) {
    selectedSupportUid = null;
    adminSupportConversationActive = false;
    document.getElementById('acct-admin-support-reply-form').hidden = true;
    document.getElementById('acct-admin-support-messages').textContent =
      window.getAppLanguage?.() === 'en' ? 'Select a conversation.' : 'Unterhaltung auswählen.';
    return;
  }
  if (selectedSupportUid && adminSupportConversationActive &&
      adminSupportThreads.some(thread => thread.uid === selectedSupportUid)) {
    await loadAdminSupportConversation(selectedSupportUid);
  } else {
    adminSupportConversationActive = false;
    document.getElementById('acct-admin-support-reply-form').hidden = true;
    document.getElementById('acct-admin-support-messages').textContent =
      window.getAppLanguage?.() === 'en' ? 'Select a conversation.' : 'Unterhaltung auswählen.';
  }
}

function formatPrice(cents) {
  return new Intl.NumberFormat(getAccountLocale(), { style: 'currency', currency: 'EUR' }).format(cents / 100);
}

function renderSalesOffer(offer, pricing, serverNow, campaignOffers) {
  const regularPrices = pricing?.regularPricesCents;
  if (!regularPrices || regularPrices.plus !== 495 || regularPrices.pro !== 795) {
    throw new Error('Der Tarifdienst hat ungültige reguläre Preise geliefert.');
  }
  if (salesOfferTimer) clearInterval(salesOfferTimer);
  salesOfferTimer = null;
  for (const tier of ['plus', 'pro']) {
    const banner = document.getElementById(`acct-plan-offer-${tier}`);
    const price = document.getElementById(`acct-plan-price-${tier}`);
    if (banner) {
      banner.hidden = true;
      banner.closest('th')?.classList.remove('account-plan-sale-active');
    }
    if (price) price.textContent = `${formatPrice(regularPrices[tier])} ${window.getAppLanguage?.() === 'en' ? '/ year' : '/ Jahr'}`;
  }
  const offers = Array.isArray(campaignOffers) ? campaignOffers : offer ? [offer] : [];
  const toolbarIndicator=document.getElementById('settings-plan-indicator');
  const categoryIndicator=document.getElementById('settings-category-plan-indicator');
  if(toolbarIndicator) toolbarIndicator.hidden=offers.length===0;
  if(categoryIndicator) categoryIndicator.hidden=offers.length===0;
  if (!offers.length) return;
  const seen = new Set();
  for (const item of offers) {
    let expectedPrice = SALES_OFFER_PRICES[item.discountLevel]?.[item.tier];
    if (item.discountLevel === 'dynamic') {
      const minPrice = item.tier === 'plus' ? 99 : 143;
      const maxPrice = item.tier === 'plus' ? 495 : 715;
      expectedPrice = item.offerPriceCents >= minPrice && item.offerPriceCents <= maxPrice
        ? item.offerPriceCents : null;
    }
    if (item.discountLevel !== 'dynamic' && item.upgradeDiscount === true && item.tier === 'pro') {
      expectedPrice = Math.round(expectedPrice * 0.9);
    }
    if (!['plus', 'pro'].includes(item.tier) || seen.has(item.tier) ||
        !expectedPrice || expectedPrice !== item.offerPriceCents ||
        item.regularPriceCents !== regularPrices[item.tier] ||
        !Number.isFinite(item.expiresAt) || !Number.isFinite(serverNow) || item.expiresAt <= serverNow) {
      throw new Error('Der Angebotsdienst hat ein ungültiges oder abgelaufenes Angebot geliefert.');
    }
    seen.add(item.tier);
    const banner = document.getElementById(`acct-plan-offer-${item.tier}`);
    const price = document.getElementById(`acct-plan-price-${item.tier}`);
    const regularPrice = document.getElementById(`acct-plan-regular-${item.tier}`);
    const discountPrice = document.getElementById(`acct-plan-discount-${item.tier}`);
    if (!banner || !price || !regularPrice || !discountPrice) continue;
    const english = window.getAppLanguage?.() === 'en';
    price.textContent = `${formatPrice(item.offerPriceCents)} ${english ? '/ year' : '/ Jahr'}`;
    banner.closest('th')?.classList.add('account-plan-sale-active');
    regularPrice.textContent = formatPrice(item.regularPriceCents);
    const savingPercent = Math.max(0, Math.round(
      (item.regularPriceCents - item.offerPriceCents) / item.regularPriceCents * 100
    ));
    discountPrice.textContent = `−${savingPercent}%`;
    banner.hidden = false;
  }

  const receivedAt = performance.now();
  const updateCountdown = () => {
    let active = false;
    for (const item of offers) {
      const banner = document.getElementById(`acct-plan-offer-${item.tier}`);
      const price = document.getElementById(`acct-plan-price-${item.tier}`);
      const countdown = document.getElementById(`acct-plan-countdown-${item.tier}`);
      if (!banner || !price || !countdown) continue;
      const remaining = item.expiresAt - (serverNow + performance.now() - receivedAt);
      if (remaining <= 0) {
        banner.hidden = true;
        banner.closest('th')?.classList.remove('account-plan-sale-active');
        price.textContent = `${formatPrice(item.regularPriceCents)} ${window.getAppLanguage?.() === 'en' ? '/ year' : '/ Jahr'}`;
        countdown.textContent = '';
        continue;
      }
      active = true;
      const totalSeconds = Math.ceil(remaining / 1000);
      const hours = Math.floor(totalSeconds / 3600);
      const minutes = Math.floor((totalSeconds % 3600) / 60);
      const seconds = totalSeconds % 60;
      const clock = [hours, minutes, seconds].map(value => String(value).padStart(2, '0')).join(':');
      const english = window.getAppLanguage?.() === 'en';
      const expiryText = english
        ? `Offer expires in ${clock}`
        : `Angebot endet in ${clock}`;
      countdown.replaceChildren();
      const clockNode = document.createElement('span');
      clockNode.className = 'plan-countdown-clock';
      clockNode.setAttribute('aria-label', expiryText);
      clockNode.textContent = clock;
      countdown.append(document.createTextNode(english ? 'Ends in ' : 'Noch '));
      countdown.append(clockNode);
    }
    if (!active && salesOfferTimer) {
      clearInterval(salesOfferTimer);
      salesOfferTimer = null;
      const toolbarIndicator=document.getElementById('settings-plan-indicator');
      const categoryIndicator=document.getElementById('settings-category-plan-indicator');
      if(toolbarIndicator) toolbarIndicator.hidden=true;
      if(categoryIndicator) categoryIndicator.hidden=true;
    }
  };
  updateCountdown();
  salesOfferTimer = setInterval(updateCountdown, 1000);
}

async function refreshSalesPlanUI(expectedUid) {
  const consent = document.getElementById('acct-marketing-consent');
  if (!consent) return;
  consent.disabled = true;
  try {
    let { preferences, sales: result, pricing, planWelcome } = await getAccountSalesOverview();
    if (currentAccountUser().uid !== expectedUid) return;
    const language = window.getAppLanguage?.() === 'en' ? 'en' : 'de';
    if (preferences.language !== language) {
      preferences = await accountApi('/marketing/language', {
        method: 'POST',
        body: { language }
      });
    }
    consent.checked = preferences.marketingConsent === true;
    marketingPreferencesLoaded = true;
    renderSalesOffer(result.offer || null, pricing, result.serverNow, result.offers);
    if (planWelcome?.tier) showPlanActivationWelcome(planWelcome.tier, expectedUid);
  } catch (error) {
    showPlanMessage(error.message, true, 'acct-marketing-message');
  } finally {
    consent.disabled = false;
  }
}

function setBusy(button, busy, label) {
  if (!button) return;
  if (busy) {
    button.dataset.originalLabel = button.textContent;
    button.textContent = label;
    button.disabled = true;
  } else {
    button.textContent = button.dataset.originalLabel || button.textContent;
    button.disabled = false;
  }
}

async function refreshPlanAccountUI() {
  const adminLauncher = document.getElementById('acct-admin-launcher');
  const supportChat = document.getElementById('support-thread-user-view');
  const supportLoggedOut = document.getElementById('support-thread-logged-out');
  if (!adminLauncher) return;
  setAdminDashboardOpen(false, true);
  adminLauncher.hidden = true;
  let user;
  try {
    user = currentAccountUser();
  } catch {
    clearAdminHint();
    clearAdminDashboardData();
    stopSupportNotificationPolling();
    if (supportChat) supportChat.hidden = true;
    if (supportLoggedOut) supportLoggedOut.hidden = false;
    document.getElementById('acct-support-thread-messages')?.replaceChildren();
    return;
  }
  if (supportInboxUid && supportInboxUid !== user.uid) stopAdminSupportNotificationPolling();
  if (supportChat) supportChat.hidden = false;
  if (supportLoggedOut) supportLoggedOut.hidden = true;
  startSupportNotificationPolling(user.uid);
  const adminHint = getAdminHint(user.uid);
  adminLauncher.hidden = adminHint === false;
  if (adminHint === true) startAdminSupportNotificationPolling(user.uid);
  else void discoverAdminAccount(user.uid);
  await refreshSalesPlanUI(user.uid);
  try {
    await window.refreshUMateQuota?.();
  } catch (error) {
    console.warn('uWrite: Kontingentstatus konnte nicht geladen werden.', error);
  }
}

function setAdminVerificationState(state) {
  const verifying = document.getElementById('acct-admin-verification');
  const tools = document.querySelector('.account-admin-tools');
  const data = document.querySelector('.account-admin-data');
  const dashboard = document.getElementById('acct-admin-dashboard');
  const refresh = document.getElementById('acct-admin-refresh');
  const verified = state === 'verified';
  if (verifying) verifying.hidden = state !== 'verifying';
  if (tools) tools.hidden = !verified;
  if (data) data.hidden = !verified;
  if (dashboard) dashboard.dataset.adminVerified = String(verified);
  if (refresh) refresh.disabled = state === 'verifying';
}

function setAdminDashboardOpen(open, forceClose = false, restoreWorkspace = true) {
  const launcher = document.getElementById('acct-admin-launcher');
  const dashboard = document.getElementById('acct-admin-dashboard');
  if (!launcher || !dashboard) return;
  const wasOpen = !dashboard.hidden;
  const isOpen = Boolean(open && !launcher.hidden && !forceClose);
  if (wasOpen !== isOpen) adminSupportConversationActive = false;
  if (!isOpen) closeAdminSelect();
  dashboard.hidden = !isOpen;
  dashboard.inert = !isOpen;
  launcher.setAttribute('aria-expanded', String(isOpen));
  launcher.setAttribute('aria-label', isOpen ? 'Admin schließen' : 'Admin öffnen');
  launcher.title = isOpen ? 'Admin schließen' : 'Admin';
  updateAdminSupportUnreadBadge(adminSupportUnreadCount);
  document.body?.classList.toggle('admin-workspace-open', isOpen);
  window.setAdminWorkspaceActive?.(isOpen, restoreWorkspace);
  if (!isOpen) setAdminVerificationState('idle');
  if (!isOpen && wasOpen && restoreWorkspace && document.activeElement !== launcher && !launcher.hidden) launcher.focus();
}

function clearAdminDashboardData() {
  setAdminDashboardOpen(false, true);
  stopAdminSupportNotificationPolling();
  const users = document.getElementById('acct-admin-users');
  const usersSearch = document.getElementById('acct-admin-users-search');
  if (usersSearch) usersSearch.value = '';
  const usersNoResults = document.getElementById('acct-admin-users-no-results');
  if (usersNoResults) usersNoResults.hidden = true;
  const codeResult = document.getElementById('acct-admin-code-result');
  const codeValue = document.getElementById('acct-admin-code-value');
  if (users) users.replaceChildren();
  document.getElementById('acct-admin-support-threads')?.replaceChildren();
  document.getElementById('acct-admin-support-messages')?.replaceChildren();
  adminSupportThreads = [];
  const supportSearch = document.getElementById('acct-admin-support-search');
  if (supportSearch) supportSearch.value = '';
  const replyForm = document.getElementById('acct-admin-support-reply-form');
  if (replyForm) replyForm.hidden = true;
  selectedSupportUid = null;
  document.getElementById('acct-admin-gift-codes')?.replaceChildren();
  giftCodeOffset = 0;
  if (codeResult) codeResult.hidden = true;
  if (codeValue) codeValue.textContent = '';
  document.getElementById('acct-manual-mail-user')?.replaceChildren();
  document.getElementById('acct-mail-recent')?.replaceChildren();
  document.getElementById('acct-sales-campaigns')?.replaceChildren();
  const automation = document.getElementById('acct-sales-automation-status');
  if (automation) automation.textContent = '';
  const nextSale = document.getElementById('acct-sales-next-sale');
  if (nextSale) nextSale.textContent = '';
  const mailStatus = document.getElementById('acct-mail-status');
  if (mailStatus) mailStatus.textContent = '';
}

async function verifyAdminDashboard() {
  const launcher = document.getElementById('acct-admin-launcher');
  const dashboard = document.getElementById('acct-admin-dashboard');
  if (!launcher || !dashboard || dashboard.hidden) return;
  let user;
  try {
    user = currentAccountUser();
  } catch {
    clearAdminHint();
    launcher.hidden = true;
    clearAdminDashboardData();
    return;
  }
  setAdminVerificationState('verifying');
  showPlanMessage('', false, 'acct-admin-message');
  try {
    const result = await accountApi('/admin/status');
    let activeUser;
    try {
      activeUser = currentAccountUser();
    } catch {
      return;
    }
    if (activeUser.uid !== user.uid || dashboard.hidden) return;
    saveAdminHint(user.uid, result.isAdmin === true);
    if (result.isAdmin !== true) {
      launcher.hidden = true;
      clearAdminDashboardData();
      return;
    }
    setAdminVerificationState('verified');
    await loadAdminUsers();
    await loadAdminSupportThreads();
    await startAdminSupportNotificationPolling(user.uid);
  } catch (error) {
    let activeUser;
    try {
      activeUser = currentAccountUser();
    } catch {
      return;
    }
    if (activeUser.uid !== user.uid || dashboard.hidden) return;
    setAdminVerificationState('idle');
    showPlanMessage(error.message, true, 'acct-admin-message');
  }
}

function formatSalesAutomationStatus(result) {
  if (typeof result.automationEnabled !== 'boolean') {
    return 'KI-Planung: Worker-Update erforderlich';
  }
  return `KI-Planung: ${result.automationEnabled
    ? `Aktiv · ${result.automationStatus || 'Status nicht verfügbar'}`
    : result.automationStatus || 'Deaktiviert'}`;
}

async function loadMailStatus() {
  const status = document.getElementById('acct-mail-status');
  const recent = document.getElementById('acct-mail-recent');
  document.getElementById('acct-sales-automation-status')?.classList?.remove('is-loading');
  document.getElementById('acct-sales-next-sale')?.classList?.remove('is-loading');
  document.getElementById('acct-sales-schedule')?.classList?.remove('is-loading');
  if (!status || !recent) return;
  const result = await accountApi('/admin/mail-status');
  if (document.getElementById('acct-admin-dashboard')?.hidden) return;
  const automation = document.getElementById('acct-sales-automation-status');
  const automationToggle = document.getElementById('acct-sales-automation-toggle');
  const automationEnabled = typeof result.automationEnabled === 'boolean' ? result.automationEnabled : null;
  if (automationToggle) {
    if (automationEnabled === null) {
      automationToggle.disabled = true;
    } else {
      automationToggle.setAttribute('aria-checked', String(automationEnabled));
      automationToggle.disabled = result.automationAvailable === false;
    }
  }
  if (automation) {
    automation.textContent = formatSalesAutomationStatus(result);
  }
  const nextSale = document.getElementById('acct-sales-next-sale');
  if (nextSale) {
    nextSale.textContent = Object.prototype.hasOwnProperty.call(result, 'nextAutomaticSale')
      ? formatNextAutomaticSale(result.nextAutomaticSale)
      : 'KI-Sale-Zeitplan nicht verfügbar – Worker-Update erforderlich.';
  }
  renderSalesSchedule(result.campaigns || []);
  document.getElementById('acct-sales-campaigns')?.replaceChildren(...(result.campaigns || []).map(item => {
    const row = document.createElement('div');
    row.textContent = `${item.created_by === 'automatic' ? 'KI' : 'Manuell'} · ${item.level} · ${formatDateTime(item.starts_at)} – ${formatDateTime(item.expires_at)} · E-Mail: ${item.audience}`;
    return row;
  }));
  const counts = Object.fromEntries(result.counts.map(item => [item.status, item.count]));
  status.textContent = window.getAppLanguage?.() === 'en'
    ? `Queued: ${counts.queued || 0} · Sent: ${counts.sent || 0} · Uncertain: ${counts.uncertain || 0} · Failed: ${counts.failed || 0} · Attempts/24h: ${result.attempts.total} (marketing: ${result.attempts.marketing})`
    : `Wartend: ${counts.queued || 0} · Gesendet: ${counts.sent || 0} · Unklar: ${counts.uncertain || 0} · Fehlgeschlagen: ${counts.failed || 0} · Versuche/24h: ${result.attempts.total} (Werbung: ${result.attempts.marketing})`;
  recent.replaceChildren(...result.recent.map(item => {
    const row = document.createElement('div');
    row.textContent = `${formatDate(item.updated_at)} · ${item.kind} · ${item.status}${item.recipient ? ` · ${item.recipient}` : ''}${item.subject ? ` · ${item.subject}` : ''}`;
    return row;
  }));
}

function formatDate(timestamp) {
  const date = Number(timestamp);
  return date > 0 ? new Intl.DateTimeFormat(getAccountLocale(), { dateStyle: 'medium' }).format(date) : '–';
}

function formatDateTime(timestamp) {
  const date = Number(timestamp);
  return date > 0 ? new Intl.DateTimeFormat(getAccountLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(date) : '–';
}

function formatNextAutomaticSale(sale, now = Date.now()) {
  if (!sale) return 'Keine KI-Sale vorausberechnet.';
  const saleTypes = { standard: 'Standard', flash: 'Flash', mega: 'Mega', dynamic: 'KI-Auswahl' };
  const startsAt = Number(sale.startsAt);
  const expiresAt = Number(sale.expiresAt);
  if (!Object.prototype.hasOwnProperty.call(saleTypes, sale.level) ||
      !Number.isSafeInteger(startsAt) || startsAt <= 0 ||
      !Number.isSafeInteger(expiresAt) || expiresAt <= startsAt) {
    return 'Der KI-Sale-Zeitplan ist ungültig.';
  }
  if (expiresAt <= now) return 'Keine KI-Sale vorausberechnet.';
  const formatScheduleTime = timestamp => new Intl.DateTimeFormat(getAccountLocale(), {
    day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', timeZoneName: 'short'
  }).format(timestamp);
  const discount = sale.level === 'dynamic' && sale.plusPriceCents && sale.proPriceCents
    ? ` · Plus −${Math.round((495 - sale.plusPriceCents) / 495 * 100)}% · Pro −${Math.round((795 - sale.proPriceCents) / 795 * 100)}%`
    : '';
  if (startsAt <= now) {
    return `Aktuelle KI-Sale: ${saleTypes[sale.level]}${discount} · endet ${formatScheduleTime(expiresAt)}${sale.reason ? ` · ${sale.reason}` : ''}`;
  }
  return `Nächste KI-Sale: ${saleTypes[sale.level]}${discount} · ${formatScheduleTime(startsAt)}${sale.reason ? ` · ${sale.reason}` : ''}`;
}

function renderSalesSchedule(campaigns) {
  const schedule = document.getElementById('acct-sales-schedule');
  if (!schedule) return;
  const now = Date.now();
  const planned = (campaigns || [])
    .filter(item => item.tier === 'all')
    .filter(item => Number(item.expires_at) > now)
    .sort((first, second) => Number(first.starts_at) - Number(second.starts_at));
  if (!planned.length) {
    const empty = document.createElement('div');
    empty.className = 'account-sales-schedule-empty';
    empty.textContent = 'Noch keine Kampagne vorausberechnet.';
    schedule.replaceChildren(empty);
    return;
  }
  const levelNames = { standard: 'Standard', flash: 'Flash', mega: 'Mega', dynamic: 'KI-Auswahl' };
  const header = document.createElement('div');
  header.className = 'account-sales-schedule-header';
  header.setAttribute('role', 'row');
  for (const text of ['Start', 'Ende', 'Rabatt', 'Ziel', 'Grund', 'Aktion']) {
    const cell = document.createElement('span');
    cell.setAttribute('role', 'columnheader');
    cell.textContent = text;
    header.append(cell);
  }
  const rows = planned.map(item => {
    const level = levelNames[item.level] || item.level;
    const kind = item.created_by === 'automatic'
      ? 'KI-Sales-Kampagne'
      : 'Manuelle Sales-Kampagne';
    const status = Number(item.starts_at) <= now ? 'Aktiv' : 'Geplant';
    const prices = item.level === 'dynamic'
      ? { plus: Number(item.plus_price_cents), pro: Number(item.pro_price_cents) }
      : SALES_OFFER_PRICES[item.level];
    const plusSaving = prices ? Math.round((495 - prices.plus) / 495 * 100) : null;
    const proSaving = prices ? Math.round((795 - prices.pro) / 795 * 100) : null;
    const row = document.createElement('div');
    row.className = 'account-sales-schedule-row';
    row.setAttribute('role', 'row');
    const values = [
      formatDateTime(item.starts_at),
      formatDateTime(item.expires_at),
      prices
        ? `${kind} · ${status} · Plus −${plusSaving}% · Pro −${proSaving}%`
        : `${kind} · ${status} · ${level}`,
      item.audience === 'all' ? 'Free & Plus' : item.audience === 'free' ? 'Free' : 'Plus',
      item.reason || (item.created_by === 'automatic' ? 'KI-Auswahl' : 'Manuelle Kampagne')
    ];
    for (const text of values) {
      const cell = document.createElement('span');
      cell.setAttribute('role', 'cell');
      cell.textContent = text;
      row.append(cell);
    }
    const action = document.createElement('span');
    action.setAttribute('role', 'cell');
    if (item.id) {
      const editButton = document.createElement('button');
      editButton.type = 'button';
      editButton.className = 'account-sales-schedule-edit';
      editButton.textContent = 'Bearbeiten';
      editButton.addEventListener('click', () => replaceSalesScheduleRowWithEditor(row, item));
      action.append(editButton);
    }
    row.append(action);
    return row;
  });
  schedule.replaceChildren(header, ...rows);
}

function toDateTimeLocal(timestamp) {
  const date = new Date(Number(timestamp));
  if (!Number.isFinite(date.getTime())) return '';
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

function replaceSalesScheduleRowWithEditor(row, item) {
  const editor = document.createElement('form');
  editor.className = 'account-sales-schedule-editor';
  editor.setAttribute('role', 'row');
  const start = document.createElement('input');
  start.type = 'datetime-local';
  start.required = true;
  start.value = toDateTimeLocal(item.starts_at);
  start.disabled = Number(item.starts_at) <= Date.now();
  const end = document.createElement('input');
  end.type = 'datetime-local';
  end.required = true;
  end.value = toDateTimeLocal(item.expires_at);
  const level = document.createElement('select');
  const levelValues = item.level === 'dynamic'
    ? ['standard', 'flash', 'mega', 'dynamic']
    : ['standard', 'flash', 'mega'];
  for (const value of levelValues) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = value === 'dynamic' ? 'KI-Auswahl' : value[0].toUpperCase() + value.slice(1);
    level.append(option);
  }
  level.value = item.level;
  const audience = document.createElement('select');
  for (const [value, label] of [['all', 'Free & Plus'], ['free', 'Free'], ['plus', 'Plus']]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    audience.append(option);
  }
  audience.value = item.audience || 'all';
  const reason = document.createElement('input');
  reason.type = 'text';
  reason.maxLength = 200;
  reason.value = item.reason || '';
  reason.placeholder = 'Grund';
  const actions = document.createElement('div');
  actions.className = 'account-sales-schedule-editor-actions';
  const save = document.createElement('button');
  save.type = 'submit';
  save.className = 'account-sales-schedule-save';
  save.textContent = 'Speichern';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'account-sales-schedule-cancel';
  cancel.textContent = 'Abbrechen';
  cancel.addEventListener('click', () => {
    editor.replaceWith(row);
  });
  actions.append(save, cancel);
  editor.append(start, end, level, audience, reason, actions);
  editor.addEventListener('submit', async event => {
    event.preventDefault();
    const startsAt = new Date(start.value).getTime();
    const expiresAt = new Date(end.value).getTime();
    const durationHours = (expiresAt - startsAt) / 3600000;
    if (!Number.isSafeInteger(startsAt) || !Number.isInteger(durationHours) ||
        durationHours < 12 || durationHours > 168 || durationHours % 12 !== 0) {
      showPlanMessage('Der Kampagnenzeitraum muss 12 bis 168 Stunden dauern und in 12-Stunden-Schritten liegen.', true, 'acct-admin-message');
      return;
    }
    setBusy(save, true, '…');
    try {
      await accountApi('/admin/sales-campaign', {
        method: 'POST',
        body: {
          replan: true,
          campaignId: item.id,
          level: level.value,
          startsAt,
          durationHours,
          audience: audience.value,
          reason: reason.value.trim()
        }
      });
      showPlanMessage('Kampagne gespeichert.', false, 'acct-admin-message');
      await loadMailStatus();
    } catch (error) {
      showPlanMessage(error.message, true, 'acct-admin-message');
      setBusy(save, false);
    }
  });
  row.replaceWith(editor);
}

function addCell(row, text, className = '') {
  const cell = document.createElement('td');
  if (className) cell.className = className;
  cell.textContent = text;
  row.appendChild(cell);
  return cell;
}

function createTierSelect(selectedTier) {
  const select = document.createElement('select');
  select.setAttribute('aria-label', 'Nutzertarif');
  for (const [value, label] of [['free', 'Free'], ['plus', 'Plus'], ['pro', 'Pro']]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    option.selected = selectedTier === value;
    select.appendChild(option);
  }
  return select;
}

function buildAdminUserRow(user) {
  const row = document.createElement('tr');
  row.dataset.adminSearch = normalizeSupportSearch([
    normalizeEmailName(user.displayName || ''), user.email, user.uid
  ].filter(Boolean).join(' '));
  const accountCell = document.createElement('td');
  const email = document.createElement('span');
  email.className = 'account-admin-user-email';
  email.textContent = user.email || '(keine E-Mail)';
  const uid = document.createElement('span');
  uid.className = 'account-admin-user-id';
  uid.textContent = user.uid;
  accountCell.append(email, uid);
  row.appendChild(accountCell);

  const tierCell = document.createElement('td');
  const tierLabel = document.createElement('div');
  const tierName = ({ free: 'Free', plus: 'Plus', pro: 'Pro' })[user.tier] || 'Free';
  tierLabel.textContent = `${tierName} · ${user.tierExpiresAt ? `aktiv bis ${formatDate(user.tierExpiresAt)}` : 'unbefristet'}`;
  const tierControls = document.createElement('div');
  tierControls.className = 'account-admin-row-controls';
  const select = createTierSelect(user.tier);
  const duration = document.createElement('input');
  duration.type = 'number';
  duration.min = '0';
  duration.max = '36500';
  duration.step = '1';
  duration.value = '365';
  duration.title = 'Laufzeit in Tagen (0 = unbefristet)';
  duration.setAttribute('aria-label', 'Tariflaufzeit in Tagen (0 = unbefristet)');
  const saveTier = document.createElement('button');
  saveTier.type = 'button';
  saveTier.className = 'smodal-btn';
  saveTier.textContent = 'Setzen';
  saveTier.addEventListener('click', async () => {
    const durationDays = Number(duration.value);
    if (duration.value.trim() === '' || !Number.isInteger(durationDays) || durationDays < 0 || durationDays > 36500) {
      showPlanMessage('Laufzeit muss zwischen 0 und 36.500 Tagen liegen (0 = unbefristet).', true, 'acct-admin-message');
      return;
    }
    setBusy(saveTier, true, '…');
    try {
      await accountApi('/admin/tier', {
        method: 'POST',
        body: { uid: user.uid, tier: select.value, durationDays }
      });
      showPlanMessage(`Tarif für ${user.email || user.uid} aktualisiert.`, false, 'acct-admin-message');
      await loadAdminUsers();
    } catch (error) {
      showPlanMessage(error.message, true, 'acct-admin-message');
    } finally {
      setBusy(saveTier, false);
    }
  });
  tierControls.append(select, duration, saveTier);
  enhanceAdminSelect(select);
  enhanceAdminNumberInput(duration);
  if (user.tier !== 'free') {
    const revokeTier = document.createElement('button');
    revokeTier.type = 'button';
    revokeTier.className = 'smodal-btn';
    revokeTier.textContent = 'Tarif zurückrufen';
    revokeTier.addEventListener('click', async () => {
      const confirmed = await window.showConfirmationDialog({
        title: 'Tarif zurücksetzen?',
        description: `Den Tarif von ${user.email || user.uid} beenden und auf Free setzen?`,
        confirmLabel: 'Tarif zurücksetzen',
        confirmIcon: 'rotate-ccw'
      });
      if (!confirmed) return;
      setBusy(revokeTier, true, '…');
      try {
        await accountApi('/admin/revoke-tier', {
          method: 'POST',
          body: { uid: user.uid, expectedTier: user.tier, expectedTierExpiresAt: user.tierExpiresAt }
        });
        showPlanMessage(`Tarif für ${user.email || user.uid} zurückgerufen.`, false, 'acct-admin-message');
        await loadAdminUsers();
      } catch (error) {
        showPlanMessage(error.message, true, 'acct-admin-message');
      } finally {
        setBusy(revokeTier, false);
      }
    });
    tierControls.appendChild(revokeTier);
  }
  tierCell.append(tierLabel, tierControls);
  row.appendChild(tierCell);

  addCell(row, formatNumber(Number(user.tokensToday) || 0));
  addCell(row, formatNumber(Number(user.tokens30d) || 0));

  const bonusCell = document.createElement('td');
  const bonusLabel = document.createElement('div');
  bonusLabel.textContent = `Bonus heute: ${formatNumber(Number(user.bonusToday) || 0)} Tokens`;
  const bonusControls = document.createElement('div');
  bonusControls.className = 'account-admin-row-controls account-admin-credit-controls';
  const bonusAmount = document.createElement('input');
  bonusAmount.type = 'number';
  bonusAmount.min = '1';
  bonusAmount.max = '5000000';
  bonusAmount.step = '1';
  bonusAmount.value = '10000';
  bonusAmount.setAttribute('aria-label', 'Bonus-Tokens für heute');
  const grantBonus = document.createElement('button');
  grantBonus.type = 'button';
  grantBonus.className = 'smodal-btn';
  grantBonus.textContent = 'Bonus für heute';
  grantBonus.addEventListener('click', async () => {
    const value = Number(bonusAmount.value);
    if (!Number.isInteger(value) || value < 1 || value > 5000000) {
      showPlanMessage('Bonus muss zwischen 1 und 5.000.000 Tokens liegen.', true, 'acct-admin-message');
      return;
    }
    setBusy(grantBonus, true, '…');
    try {
      await accountApi('/admin/bonus', { method: 'POST', body: { uid: user.uid, amount: value } });
      showPlanMessage(`${formatNumber(value)} Bonus-Tokens für heute gutgeschrieben.`, false, 'acct-admin-message');
      await loadAdminUsers();
    } catch (error) {
      showPlanMessage(error.message, true, 'acct-admin-message');
    } finally {
      setBusy(grantBonus, false);
    }
  });
  bonusControls.append(bonusAmount, grantBonus);
  enhanceAdminNumberInput(bonusAmount);
  bonusCell.append(bonusLabel, bonusControls);
  row.appendChild(bonusCell);

  const actionsCell = document.createElement('td');
  if (user.isAdmin) {
    const protectedLabel = document.createElement('span');
    protectedLabel.className = 'account-admin-protected';
    protectedLabel.textContent = 'Admin geschützt';
    actionsCell.appendChild(protectedLabel);
  } else {
    const deleteAccount = document.createElement('button');
    deleteAccount.type = 'button';
    deleteAccount.className = 'smodal-btn danger';
    deleteAccount.textContent = 'Konto löschen';
    deleteAccount.addEventListener('click', async () => {
      const label = user.email || user.uid;
      const confirmed = await window.showConfirmationDialog({
        title: 'Konto löschen?',
        description: `Das Konto ${label} und alle zugehörigen uWrite-Daten werden dauerhaft gelöscht. Diese Aktion kann nicht rückgängig gemacht werden.`,
        confirmLabel: 'Konto löschen'
      });
      if (!confirmed) return;
      let deletionState = '';
      let deletionMessage = '';
      setBusy(deleteAccount, true, '…');
      try {
        const result = await accountApi('/admin/users/delete', { method: 'POST', body: { uid: user.uid } });
        deletionState = result.deleted === true ? 'complete' : 'processing';
        deletionMessage = deletionState === 'complete'
          ? `Das Konto ${label} wurde gelöscht.`
          : `Das Konto ${label} wurde gesperrt. Die Bereinigung läuft noch.`;
      } catch (error) {
        showPlanMessage(error.message, true, 'acct-admin-message');
      } finally {
        setBusy(deleteAccount, false);
        if (deletionState) {
          deleteAccount.textContent = deletionState === 'complete' ? 'Konto gelöscht' : 'Löschung läuft';
          deleteAccount.disabled = true;
        }
      }
      if (deletionState === 'complete') await loadAdminUsers();
      if (deletionMessage) showPlanMessage(deletionMessage, false, 'acct-admin-message');
    });
    actionsCell.appendChild(deleteAccount);
  }
  row.appendChild(actionsCell);
  return row;
}

async function loadGiftCodes(expectedUid) {
  const tbody = document.getElementById('acct-admin-gift-codes');
  if (!tbody) return;
  const offset = giftCodeOffset;
  const { codes, hasMore } = await accountApi(`/admin/gift-codes?offset=${offset}`);
  if (offset !== giftCodeOffset || currentAccountUser().uid !== expectedUid ||
      document.getElementById('acct-admin-dashboard')?.hidden) return;
  const previous = document.getElementById('acct-admin-codes-previous');
  const next = document.getElementById('acct-admin-codes-next');
  const page = document.getElementById('acct-admin-codes-page');
  if (previous) previous.disabled = giftCodeOffset === 0;
  if (next) next.disabled = !hasMore;
  if (page) page.textContent = `Seite ${Math.floor(giftCodeOffset / 100) + 1}`;
  tbody.replaceChildren();
  if (!codes.length) {
    const row = document.createElement('tr');
    const cell = addCell(row, 'Noch keine Geschenkcodes.', 'account-admin-empty');
    cell.colSpan = 6;
    tbody.appendChild(row);
    return;
  }
  for (const code of codes) {
    const row = document.createElement('tr');
    const reference = addCell(row, code.id.slice(0, 8));
    reference.title = code.id;
    addCell(row, `${code.tier.toUpperCase()} · ${code.duration_days > 0 ? `${code.duration_days} Tage` : 'unbefristet'}`);
    addCell(row, formatDateTime(code.created_at));
    const status = code.revoked_at ? `Widerrufen ${formatDateTime(code.revoked_at)}` : code.redeemed_at ? 'Eingelöst' : 'Offen';
    const redemption = code.redeemed_at
      ? ` · ${formatDateTime(code.redeemed_at)} · ${code.redeemed_email || code.redeemed_by}` : '';
    addCell(row, status + redemption);
    const cell = document.createElement('td');
    if (!code.revoked_at) {
      const revoke = document.createElement('button');
      revoke.type = 'button';
      revoke.className = 'smodal-btn';
      revoke.textContent = 'Widerrufen';
      revoke.addEventListener('click', async () => {
        if (!window.confirm('Diesen Code widerrufen? Bereits aktivierte Tarife bleiben unverändert.')) return;
        setBusy(revoke, true, '…');
        try {
          await accountApi('/admin/gift-codes/revoke', { method: 'POST', body: { id: code.id } });
          await loadGiftCodes(expectedUid);
          showPlanMessage('Geschenkcode widerrufen; bestehende Tarife bleiben unverändert.', false, 'acct-admin-message');
        } catch (error) {
          showPlanMessage(error.message, true, 'acct-admin-message');
        } finally {
          setBusy(revoke, false);
        }
      });
      cell.appendChild(revoke);
    } else {
      cell.textContent = '–';
    }
    row.appendChild(cell);
    tbody.appendChild(row);
  }
}

async function loadAdminUsers() {
  const tbody = document.getElementById('acct-admin-users');
  const refresh = document.getElementById('acct-admin-refresh');
  const launcher = document.getElementById('acct-admin-launcher');
  const dashboard = document.getElementById('acct-admin-dashboard');
  if (!tbody || !launcher || !dashboard || dashboard.dataset.adminVerified !== 'true') return;
  let user;
  try {
    user = currentAccountUser();
  } catch {
    clearAdminDashboardData();
    return;
  }
  setBusy(refresh, true, 'Lädt…');
  try {
    const { users } = await accountApi('/admin/users');
    let activeUser;
    try {
      activeUser = currentAccountUser();
    } catch {
      return;
    }
    if (activeUser.uid !== user.uid || launcher.hidden || dashboard.hidden) return;
    disposeAdminSelects(tbody);
    tbody.replaceChildren();
    const recipients = document.getElementById('acct-manual-mail-user');
    if (recipients) {
      const selected = recipients.value;
      recipients.replaceChildren(...users.filter(item => item.email).map(item => {
        const option = document.createElement('option');
        option.value = item.uid;
        option.textContent = item.email;
        option.dataset.searchText = [
          item.email, normalizeEmailName(item.displayName || ''), item.uid
        ].filter(Boolean).join(' ');
        return option;
      }));
      if (users.some(item => item.uid === selected)) recipients.value = selected;
      adminSelectStates.get(recipients)?.refresh();
    }
    if (!users.length) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 5;
      cell.className = 'account-admin-empty';
      cell.textContent = 'Noch keine aktiven Nutzerkonten.';
      row.appendChild(cell);
      tbody.appendChild(row);
    } else {
      users.forEach(user => tbody.appendChild(buildAdminUserRow(user)));
    }
    filterAdminUsers();
    await Promise.all([loadMailStatus(), loadGiftCodes(user.uid)]);
    showPlanMessage(`${users.length} Konten geladen.`, false, 'acct-admin-message');
  } catch (error) {
    showPlanMessage(error.message, true, 'acct-admin-message');
  } finally {
    setBusy(refresh, false);
  }
}

function resizeSupportComposerTextarea(textarea) {
  if (!textarea) return;
  if (typeof textarea.getClientRects === 'function' && !textarea.getClientRects().length) {
    textarea.style.height = '';
    textarea.style.overflowY = 'hidden';
    return;
  }
  const maxHeight = 120;
  textarea.style.height = 'auto';
  const height = Math.min(textarea.scrollHeight, maxHeight);
  textarea.style.height = `${height}px`;
  textarea.style.overflowY = textarea.scrollHeight > maxHeight ? 'auto' : 'hidden';
}

function updateSupportSendButton(form, textarea) {
  const button = form?.querySelector('button[type="submit"]');
  if (!button) return;
  const message = String(textarea?.value || '').trim();
  button.disabled = form.dataset.sending === 'true' || !message;
}

function canRequestPlan(tier) {
  const currentTier = window.umateQuota?.known ? window.umateQuota.tier : null;
  return currentTier === 'free'
    ? tier === 'plus' || tier === 'pro'
    : currentTier === 'plus' && tier === 'pro';
}

function openPlanRequest(tier) {
  if (!canRequestPlan(tier)) return;
  const planInput = document.getElementById('acct-support-thread-plan');
  const messageInput = document.getElementById('acct-support-thread-message');
  if (!planInput || !messageInput) return;
  planInput.value = tier;
  messageInput.value = window.getAppLanguage?.() === 'en'
    ? `I would like to request uMate ${tier.toUpperCase()}. Please tell me how to complete the purchase and activate my plan.`
    : `Ich möchte uMate ${tier.toUpperCase()} anfragen. Bitte teile mir mit, wie ich den Tarif bezahlen und aktivieren kann.`;
  resizeSupportComposerTextarea(messageInput);
  updateSupportSendButton(document.getElementById('acct-support-thread-form'), messageInput);
  window.showSettingsPage?.('support');
  messageInput.focus();
}

function initializeAccountPlanUi() {
  document.querySelectorAll('#acct-admin-dashboard select').forEach(enhanceAdminSelect);
  enhanceAdminNumberInput(document.getElementById('acct-gift-duration'));
  document.getElementById('plan-activation-close')?.addEventListener('click', () => {
    document.getElementById('plan-activation-dialog')?.close();
  });
  document.getElementById('plan-activation-dialog')?.addEventListener('close', async event => {
    const dialog = event.currentTarget;
    const uid = dialog.dataset.pendingWelcomeUid;
    delete dialog.dataset.pendingWelcomeUid;
    if (!uid) return;
    try {
      if (currentAccountUser().uid !== uid) return;
      await accountApi('/account/plan-welcome/ack', { method: 'POST' });
    } catch (error) {
      const message = window.translateAppText?.(error.message) || error.message;
      window.showToast?.(message);
    }
  });

  let supportRequestId = null;
  const supportForm = document.getElementById('acct-support-thread-form');
  const supportReplyForm = document.getElementById('acct-admin-support-reply-form');
  const supportMessageInput = document.getElementById('acct-support-thread-message');
  const adminReplyInput = document.getElementById('acct-admin-support-reply');
  for (const [form, textarea] of [
    [supportForm, supportMessageInput],
    [supportReplyForm, adminReplyInput]
  ]) {
    if (!textarea) continue;
    const updateComposer = () => {
      resizeSupportComposerTextarea(textarea);
      updateSupportSendButton(form, textarea);
    };
    textarea.addEventListener('input', updateComposer);
    updateComposer();
  }
  supportForm?.addEventListener('input', () => { supportRequestId = null; });
  supportForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const messageInput = supportMessageInput;
    const planInput = document.getElementById('acct-support-thread-plan');
    const button = supportForm.querySelector('button[type="submit"]');
    const buttonLabel = button?.querySelector('span');
    const message = messageInput?.value.trim();
    if (!message) {
      updateSupportSendButton(supportForm, messageInput);
      return;
    }
    supportForm.dataset.sending = 'true';
    updateSupportSendButton(supportForm, messageInput);
    if (buttonLabel) buttonLabel.textContent = window.getAppLanguage?.() === 'en' ? 'Sending…' : 'Sendet…';
    try {
      supportRequestId ||= createUMateId();
      const result = await accountApi('/support/thread', {
        method: 'POST',
        body: {
          requestId: supportRequestId, message,
          planTier: planInput?.value || '',
          language: window.getAppLanguage?.() === 'en' ? 'en' : 'de'
        }
      });
      supportRequestId = null;
      messageInput.value = '';
      resizeSupportComposerTextarea(messageInput);
      if (planInput) planInput.value = '';
      const sentMessage = window.getAppLanguage?.() === 'en' ? 'Message sent.' : 'Nachricht gesendet.';
      const notificationWarning = result.notificationQueued === false
        ? window.getAppLanguage?.() === 'en'
          ? 'Your message was saved, but the support email notification could not be queued.'
          : 'Nachricht gespeichert, aber die E-Mail-Benachrichtigung an den Support konnte nicht eingereiht werden.'
        : '';
      window.showToast?.(window.translateAppText?.(notificationWarning || sentMessage) || notificationWarning || sentMessage);
      void loadUserSupportThread(undefined, { markRead: true }).catch(error =>
        window.showToast?.(`${sentMessage} ${error.message}`));
    } catch (error) {
      window.showToast?.(window.translateAppText?.(error.message) || error.message);
    } finally {
      delete supportForm.dataset.sending;
      updateSupportSendButton(supportForm, messageInput);
      if (buttonLabel) buttonLabel.textContent = window.getAppLanguage?.() === 'en' ? 'Send' : 'Senden';
    }
  });
  document.querySelectorAll('[data-support-plan]').forEach(button => {
    button.addEventListener('click', () => openPlanRequest(button.dataset.supportPlan));
  });
  document.querySelectorAll('[data-support-plan-card]').forEach(card => {
    const request = () => {
      if (card.getAttribute('aria-disabled') === 'true') return;
      openPlanRequest(card.dataset.supportPlanCard);
    };
    card.addEventListener('click', request);
    card.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      request();
    });
  });
  const redeemForm = document.getElementById('acct-redeem-form');
  redeemForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const input = document.getElementById('acct-gift-code');
    const button = redeemForm.querySelector('button[type="submit"]');
    const code = input?.value.trim();
    if (!code) return;
    setBusy(button, true, 'Prüft…');
    try {
      await accountApi('/redeem', { method: 'POST', body: { code } });
      if (input) input.value = '';
      showPlanMessage('');
      await window.refreshUMateQuota?.(true);
      await refreshSalesPlanUI(currentAccountUser().uid);
    } catch (error) {
      showPlanMessage(error.message, true);
    } finally {
      setBusy(button, false);
    }
  });

  const createForm = document.getElementById('acct-gift-create-form');
  createForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const button = createForm.querySelector('button[type="submit"]');
    const durationInput = document.getElementById('acct-gift-duration');
    const durationDays = Number(durationInput?.value);
    if (!durationInput || durationInput.value.trim() === '' || !Number.isInteger(durationDays) || durationDays < 0 || durationDays > 36500) {
      showPlanMessage('Laufzeit muss zwischen 0 und 36.500 Tagen liegen (0 = unbefristet).', true, 'acct-admin-message');
      return;
    }
    const tier = document.getElementById('acct-gift-tier')?.value;
    setBusy(button, true, 'Erstellt…');
    try {
      const result = await accountApi('/admin/codes', {
        method: 'POST',
        body: { tier, durationDays, customDuration: true }
      });
      document.getElementById('acct-admin-code-value').textContent = result.code;
      document.getElementById('acct-admin-code-result').hidden = false;
      showPlanMessage(`${tier.toUpperCase()}-Code erstellt. Dieser wird nur einmal angezeigt.`, false, 'acct-admin-message');
      await loadGiftCodes(currentAccountUser().uid).catch(error =>
        showPlanMessage(`Code erstellt; Liste konnte nicht geladen werden: ${error.message}`, true, 'acct-admin-message'));
    } catch (error) {
      showPlanMessage(error.message, true, 'acct-admin-message');
    } finally {
      setBusy(button, false);
    }
  });

  document.getElementById('acct-admin-copy-code')?.addEventListener('click', async () => {
    const code = document.getElementById('acct-admin-code-value')?.textContent || '';
    try {
      await navigator.clipboard.writeText(code);
      showPlanMessage('Geschenkcode kopiert.', false, 'acct-admin-message');
    } catch (error) {
      showPlanMessage(`Kopieren fehlgeschlagen: ${error.message}`, true, 'acct-admin-message');
    }
  });

  let campaignRequestId = null;
  const automationToggle = document.getElementById('acct-sales-automation-toggle');
  automationToggle?.addEventListener('switchchange', async event => {
    const enabled = event.detail?.checked === true;
    automationToggle.disabled = true;
    const automationStatus = document.getElementById('acct-sales-automation-status');
    const nextSale = document.getElementById('acct-sales-next-sale');
    const schedule = document.getElementById('acct-sales-schedule');
    if (enabled) {
      if (automationStatus) {
        automationStatus.classList?.add('is-loading');
        automationStatus.textContent = 'KI berechnet sofort einen neuen Sale …';
      }
      if (nextSale) {
        nextSale.classList?.add('is-loading');
        nextSale.textContent = 'KI-Zeitplan wird vorbereitet …';
      }
      if (schedule) {
        schedule.classList?.add('is-loading');
        schedule.replaceChildren();
        for (let index = 0; index < 3; index++) {
          const skeleton = document.createElement('span');
          skeleton.className = 'account-sales-schedule-skeleton';
          schedule.append(skeleton);
        }
      }
    }
    try {
      const result = await accountApi('/admin/sales-automation', {
        method: 'POST',
        body: { enabled }
      });
      if (result.enabled !== enabled) {
        throw new Error('Der Status der KI-Sales-Planung konnte nicht bestätigt werden.');
      }
      if (enabled && result.planning?.planned) {
        const campaignCount = Array.isArray(result.planning.campaigns) ? result.planning.campaigns.length : 1;
        showPlanMessage(
          `KI-Sales sofort berechnet: ${campaignCount} Kampagne${campaignCount === 1 ? '' : 'n'} für die nächsten 90 Tage · erste startet ${formatDateTime(result.planning.startsAt)}.`,
          false,
          'acct-admin-message'
        );
      } else if (enabled && result.planning?.reason === 'declined-by-ai') {
        showPlanMessage('KI-Sales aktiviert. Die KI hat aktuell keine Kampagne vorgeschlagen; die tägliche Prüfung läuft um 08:00 UTC weiter.', false, 'acct-admin-message');
      } else if (enabled && result.planning?.reason === 'not-claimed') {
        showPlanMessage('KI-Sales ist aktiviert. Es wird jetzt geprüft; ein neuer Sale wird nur erstellt, wenn gerade kein aktiver oder kürzlich geplanter Sale läuft.', false, 'acct-admin-message');
      } else if (enabled && result.planning?.reason === 'error') {
        showPlanMessage(`KI-Sales aktiviert, aber die sofortige Planung ist fehlgeschlagen: ${result.planning.message}`, true, 'acct-admin-message');
      } else {
        showPlanMessage(enabled ? 'KI-Sales-Planung aktiviert.' : 'KI-Sales-Planung deaktiviert.', false, 'acct-admin-message');
      }
      await loadMailStatus().catch(error =>
        showPlanMessage(`Schalter gespeichert; Status konnte nicht geladen werden: ${error.message}`, true, 'acct-admin-message'));
    } catch (error) {
      automationToggle.setAttribute('aria-checked', String(!enabled));
      showPlanMessage(error.message, true, 'acct-admin-message');
    } finally {
      automationToggle.disabled = false;
    }
  });

  const campaignForm = document.getElementById('acct-sales-campaign-form');
  campaignForm?.addEventListener('change', () => {
    campaignRequestId = null;
  });
  campaignForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const level = document.getElementById('acct-sales-campaign-level')?.value;
    const confirmation = window.getAppLanguage?.() === 'en'
      ? `Start the ${level} campaign for Plus and Pro and queue eligible users who opted in?`
      : `Plus und Pro gemeinsam reduzieren (${level}) und berechtigte Nutzer mit Einwilligung benachrichtigen?`;
    if (!window.confirm(confirmation)) return;
    const button = campaignForm.querySelector('button[type="submit"]');
    setBusy(button, true, '…');
    try {
      campaignRequestId ||= createUMateId();
      const result = await accountApi('/admin/sales-campaign', {
        method: 'POST', body: { level, requestId: campaignRequestId }
      });
      campaignRequestId = null;
      showPlanMessage(window.getAppLanguage?.() === 'en'
        ? `${result.queued} eligible users queued.`
        : `${result.queued} berechtigte Nutzer eingereiht.`, false, 'acct-admin-message');
      await loadMailStatus().catch(error => showPlanMessage(`Kampagne eingereiht; Status konnte nicht geladen werden: ${error.message}`, true, 'acct-admin-message'));
    } catch (error) {
      showPlanMessage(error.message, true, 'acct-admin-message');
    } finally {
      setBusy(button, false);
    }
  });

  let emailTestRequestId = null;
  const emailTestForm = document.getElementById('acct-email-test-form');
  const emailTestType = document.getElementById('acct-email-test-type');
  const emailTestSalesOptions = document.getElementById('acct-email-test-level-wrap');
  const emailTestSupportFields = document.getElementById('acct-email-test-support-fields');
  const emailTestPlanTier = document.getElementById('acct-email-test-plan-tier-wrap');
  const emailTestInfo = document.getElementById('acct-email-test-info');
  const updateEmailTestFields = () => {
    const type = emailTestType?.value;
    const isSales = type === 'sales-free' || type === 'sales-upgrade';
    const isSupport = type === 'support-reply' || type === 'support-notification';
    if (emailTestSalesOptions) emailTestSalesOptions.hidden = !isSales;
    if (emailTestSupportFields) emailTestSupportFields.hidden = !isSupport;
    if (emailTestPlanTier) emailTestPlanTier.hidden = type !== 'support-notification';
    if (emailTestInfo) {
      emailTestInfo.textContent = window.getAppLanguage?.() === 'en'
        ? 'The message is sent only to your signed-in admin email.'
        : 'Die Nachricht wird ausschließlich an deine angemeldete Admin-Adresse gesendet.';
    }
  };
  emailTestType?.addEventListener('change', () => {
    emailTestRequestId = null;
    updateEmailTestFields();
  });
  updateEmailTestFields();
  emailTestForm?.addEventListener('input', () => { emailTestRequestId = null; });
  emailTestForm?.addEventListener('change', () => { emailTestRequestId = null; });
  emailTestForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const type = emailTestType?.value;
    const english = window.getAppLanguage?.() === 'en';
    const isSales = type === 'sales-free' || type === 'sales-upgrade';
    const isSupport = type === 'support-reply' || type === 'support-notification';
    const subject = document.getElementById('acct-email-test-subject')?.value.trim();
    const message = document.getElementById('acct-email-test-message')?.value.trim();
    if (isSupport && (!subject || !message)) {
      showPlanMessage(english ? 'Enter a subject and sample message.' : 'Bitte Betreff und Beispiel-Nachricht eingeben.', true, 'acct-admin-message');
      return;
    }
    const button = emailTestForm.querySelector('button[type="submit"]');
    setBusy(button, true, english ? 'Sending…' : 'Sendet…');
    try {
      emailTestRequestId ||= createUMateId();
      const payload = {
        type,
        language: english ? 'en' : 'de',
        requestId: emailTestRequestId,
        ...(isSales ? { level: document.getElementById('acct-email-test-level')?.value } : {}),
        ...(isSupport ? { subject, message } : {}),
        ...(type === 'support-notification'
          ? { planTier: document.getElementById('acct-email-test-plan-tier')?.value || '' }
          : {})
      };
      await accountApi('/admin/email-test', { method: 'POST', body: payload });
      emailTestRequestId = null;
      showPlanMessage(english
        ? 'Test email queued for your admin address. No other users were contacted.'
        : 'Testmail an deine Admin-Adresse eingereiht. Es wurden keine weiteren Nutzer kontaktiert.',
      false, 'acct-admin-message');
      await loadMailStatus().catch(error => showPlanMessage(`Testmail eingereiht; Status konnte nicht geladen werden: ${error.message}`, true, 'acct-admin-message'));
    } catch (error) {
      showPlanMessage(error.message, true, 'acct-admin-message');
    } finally {
      setBusy(button, false);
    }
  });

  let manualRequestId = null;
  const manualForm = document.getElementById('acct-manual-mail-form');
  manualForm?.addEventListener('input', () => { manualRequestId = null; });
  manualForm?.addEventListener('change', () => { manualRequestId = null; });
  manualForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const uid = document.getElementById('acct-manual-mail-user')?.value;
    const subject = document.getElementById('acct-manual-mail-subject')?.value;
    const message = document.getElementById('acct-manual-mail-body')?.value;
    const button = manualForm.querySelector('button[type="submit"]');
    setBusy(button, true, '…');
    try {
      manualRequestId ||= createUMateId();
      await accountApi('/admin/manual-mail', {
        method: 'POST', body: { uid, subject, message, requestId: manualRequestId }
      });
      manualRequestId = null;
      manualForm.reset();
      showPlanMessage(window.getAppLanguage?.() === 'en'
        ? 'Support email queued.' : 'Support-E-Mail eingereiht.', false, 'acct-admin-message');
      await loadMailStatus().catch(error => showPlanMessage(`Support-E-Mail eingereiht; Status konnte nicht geladen werden: ${error.message}`, true, 'acct-admin-message'));
    } catch (error) {
      showPlanMessage(error.message, true, 'acct-admin-message');
    } finally {
      setBusy(button, false);
    }
  });

  document.getElementById('acct-admin-support-search')?.addEventListener('input', renderAdminSupportThreads);
  document.getElementById('acct-admin-users-search')?.addEventListener('input', filterAdminUsers);
  supportReplyForm?.addEventListener('input', () => { supportReplyRequestId = null; });
  supportReplyForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const messageInput = adminReplyInput;
    const message = messageInput?.value.trim();
    const button = supportReplyForm.querySelector('button[type="submit"]');
    if (!selectedSupportUid || !message) {
      updateSupportSendButton(supportReplyForm, messageInput);
      return;
    }
    supportReplyForm.dataset.sending = 'true';
    updateSupportSendButton(supportReplyForm, messageInput);
    setBusy(button, true, window.getAppLanguage?.() === 'en' ? 'Sending…' : 'Sendet…');
    try {
      supportReplyRequestId ||= createUMateId();
      await accountApi('/admin/support/reply', {
        method: 'POST', body: { uid: selectedSupportUid, message, requestId: supportReplyRequestId }
      });
      supportReplyRequestId = null;
      messageInput.value = '';
      resizeSupportComposerTextarea(messageInput);
      const queuedMessage = window.getAppLanguage?.() === 'en'
        ? 'Reply saved and queued for email delivery.' : 'Antwort gespeichert und für den E-Mail-Versand eingereiht.';
      showPlanMessage(queuedMessage, false, 'acct-admin-message');
      await loadAdminSupportThreads().catch(error =>
        showPlanMessage(`${queuedMessage} ${error.message}`, true, 'acct-admin-message'));
      await refreshAdminSupportUnreadCount().catch(error =>
        console.warn('uWrite: Neue Support-Nachrichten konnten nicht aktualisiert werden.', error));
      await loadMailStatus().catch(error =>
        showPlanMessage(`${queuedMessage} ${window.getAppLanguage?.() === 'en'
          ? `Mail status could not be loaded: ${error.message}` : `Mailstatus konnte nicht geladen werden: ${error.message}`}`,
        true, 'acct-admin-message'));
    } catch (error) {
      showPlanMessage(error.message, true, 'acct-admin-message');
    } finally {
      delete supportReplyForm.dataset.sending;
      setBusy(button, false);
      updateSupportSendButton(supportReplyForm, messageInput);
    }
  });

  document.getElementById('acct-admin-refresh')?.addEventListener('click', verifyAdminDashboard);
  for (const [id, delta] of [['acct-admin-codes-previous', -100], ['acct-admin-codes-next', 100]]) {
    document.getElementById(id)?.addEventListener('click', async () => {
      const previousOffset = giftCodeOffset;
      const previous = document.getElementById('acct-admin-codes-previous');
      const next = document.getElementById('acct-admin-codes-next');
      const previousDisabled = previous?.disabled;
      const nextDisabled = next?.disabled;
      if (previous) previous.disabled = true;
      if (next) next.disabled = true;
      giftCodeOffset = Math.max(0, giftCodeOffset + delta);
      try {
        await loadGiftCodes(currentAccountUser().uid);
      } catch (error) {
        giftCodeOffset = previousOffset;
        if (previous) previous.disabled = previousDisabled;
        if (next) next.disabled = nextDisabled;
        showPlanMessage(error.message, true, 'acct-admin-message');
      }
    });
  }
  window.closeAdminDashboard = (restoreWorkspace = true) => {
    setAdminDashboardOpen(false, false, restoreWorkspace);
  };
  window.toggleAdminDashboard = async () => {
    const launcher = document.getElementById('acct-admin-launcher');
    const dashboard = document.getElementById('acct-admin-dashboard');
    if (!launcher || launcher.hidden || !dashboard) return;
    const opening = dashboard.hidden;
    if (opening) window.switchTab?.('admin');
    setAdminDashboardOpen(opening);
    if (opening) await verifyAdminDashboard();
  };
  document.getElementById('acct-marketing-consent')?.addEventListener('change', async event => {
    if (!marketingPreferencesLoaded) return;
    const checkbox = event.currentTarget;
    const previous = !checkbox.checked;
    checkbox.disabled = true;
    try {
      const saved = await accountApi('/marketing/preferences', {
        method: 'POST',
        body: {
          marketingConsent: checkbox.checked,
          language: window.getAppLanguage?.() === 'en' ? 'en' : 'de',
          ...(checkbox.checked ? { consentIntent: 'subscribe' } : {})
        }
      });
      checkbox.checked = saved.marketingConsent === true;
      showPlanMessage(saved.marketingConsent
        ? (window.getAppLanguage?.() === 'en' ? 'Consent for future marketing emails saved.' : 'Einwilligung für zukünftige Werbe-E-Mails gespeichert.')
        : (window.getAppLanguage?.() === 'en' ? 'Marketing email consent withdrawn.' : 'Einwilligung für Werbe-E-Mails widerrufen.'),
      false, 'acct-marketing-message');
    } catch (error) {
      checkbox.checked = previous;
      showPlanMessage(error.message, true, 'acct-marketing-message');
    } finally {
      checkbox.disabled = false;
    }
  });
  window.addEventListener('uwrite-language-change', async () => {
    if (!marketingPreferencesLoaded) return;
    const checkbox = document.getElementById('acct-marketing-consent');
    if (!checkbox) return;
    try {
      await accountApi('/marketing/language', {
        method: 'POST',
        body: { language: window.getAppLanguage?.() === 'en' ? 'en' : 'de' }
      });
      const { sales: result, pricing } = await getAccountSalesOverview();
      renderSalesOffer(result.offer || null, pricing, result.serverNow, result.offers);
    } catch (error) {
      showPlanMessage(error.message, true, 'acct-marketing-message');
    }
  });
  document.addEventListener('keydown', event => {
    const dashboard = document.getElementById('acct-admin-dashboard');
    if (event.key === 'Escape' && dashboard && !dashboard.hidden) setAdminDashboardOpen(false);
  });
  window.addEventListener('uwrite-language-change', () => {
    const dashboard = document.getElementById('acct-admin-dashboard');
    if (dashboard && !dashboard.hidden && dashboard.dataset.adminVerified === 'true') loadAdminUsers();
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initializeAccountPlanUi, { once: true });
} else {
  initializeAccountPlanUi();
}

export const publicApi = {
  refreshPlanAccountUI,
  loadAccountSupportThread: () => loadUserSupportThread(undefined, { markRead: true }),
  closeAdminDashboard: (restoreWorkspace = true) => setAdminDashboardOpen(false, false, restoreWorkspace)
};
