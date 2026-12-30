import { formatNextPacificResetTime, getPacificDateKey } from './umate-time.js';
import { awaitUMateBackgroundResult, getUMateRetryFailure, getUMateRetryStatus, isRetryableUMateError } from './umate-retry.js';
import { selectUMateWelcomeGreeting } from './umate-greetings.js';
import {
  createUMateMessage,
  groupUMateTasksByMessage,
  isUMateFailureMessage,
  isUMateRequestCurrent,
  normalizeUMateMessages,
  recoverInterruptedUMateRequests
} from './umate-message-model.js';
import {
  captureUMateScrollPosition,
  restoreUMateScrollPosition,
  updateUMateAutoScroll
} from './umate-scroll-state.js';
import {
  createUMatePaperInsertion,
  renderUMateMarkdown,
  umateResponseToPaperText
} from './umate-markdown.js';
import {
  addUMateLocalChat,
  getOldestUMateChat,
  UMATE_LOCAL_CHAT_LIMIT
} from './umate-local-history.js';
import { resolveUMatePaperStyle } from './paper-template.js';
import { createUMateId } from './umate-ids.js';

const UMATE_WORKER_URL = window.UMATE_WORKER_URL || 'https://umate-api.canmatteo.workers.dev/';
const UMATE_DB_NAME = 'uwrite-umate';
const UMATE_DB_VERSION = 1;
const UMATE_MAX_FILES = 3;
const UMATE_WORKER_TIMEOUT_MS = 300000;
const HEADER_PLAN_CACHE_KEY = 'uwrite-header-plan';

function getUMateLocale() {
  return window.getAppLanguage?.() === 'en' ? 'en-US' : 'de-DE';
}

const state = {
  open: false,
  collapsed: true,
  fullscreen: false,
  imported: false,
  submitting: false,
  processing: false,
  activeRequest: null,
  restoreInputFocus: false,
  retrying: false,
  historyLoading: false,
  historyBusy: false,
  historyOpen: false,
  editingMessageId: '',
  editDraft: '',
  title: 'Arbeitsblatt',
  titleManual: false,
  welcomeGreeting: '',
  welcomeGreetingLanguage: '',
  lastWelcomeGreetingByLanguage: { de: '', en: '' },
  activeChatId: '',
  chats: [],
  autoScroll: true,
  context: '',
  messages: [],
  tasksOpen: true,
  filled: false,
  quota: { used: 0, limit: 0, known: false, visuals: { used: 0, limit: 0, known: false } },
  quotaUserId: '',
  quotaDay: '',
  quotaOpen: false,
  exhaustedOverlayDismissed: false,
  uploads: [],
  pendingUploads: [],
  uploadError: '',
  tasks: []
};

const chatPanel = () => document.getElementById('umate-chat-panel');

function appendUMateMessage(message) {
  const normalized = createUMateMessage(message, state.messages);
  state.messages.push(normalized);
  return normalized;
}

function markUMateRequestFailed(request, errorMessage, error) {
  const userMessage = state.messages.find(message => message.localId === request?.messageId);
  if (userMessage) userMessage.status = 'failed';
  const isRateLimit = error?.code === 'user_rate_limit';
  return appendUMateMessage({
    role: 'mate',
    text: isRateLimit
      ? translateUMateText('Du hast gerade viele Nachrichten gesendet. Gleich kannst du es erneut versuchen.')
      : `${translateUMateText('Fehler:')} ${errorMessage}`,
    status: 'failed',
    ...(isRateLimit ? {
      errorCode: 'user_rate_limit',
      retryAt: Date.now() + 60000
    } : {}),
    requestId: request?.id || '',
    replyToId: request?.messageId || ''
  });
}

function persistUMateRequestFailure(request, errorMessage) {
  const save = async () => {
    const chat = await getChatRecord(request.chatId);
    if (!chat) throw new Error('Der ursprüngliche Chat ist nicht mehr verfügbar.');
    const messages = normalizeUMateMessages(chat.messages);
    const userMessage = messages.find(message => message.localId === request.messageId);
    if (userMessage) userMessage.status = 'failed';
    const failure = createUMateMessage({
      role: 'mate',
      text: `${translateUMateText('Fehler:')} ${errorMessage}`,
      status: 'failed',
      requestId: request.id,
      replyToId: request.messageId
    }, messages);
    chat.messages = [...messages, failure];
    chat.updatedAt = Date.now();
    await putChatRecord(chat);
    const index = state.chats.findIndex(item => item.id === chat.id);
    if (index >= 0) state.chats[index] = chat;
    if (state.activeChatId === chat.id &&
        (!state.activeRequest || state.activeRequest.id === request.id)) {
      state.messages = chat.messages;
    }
    refreshChatList();
  };
  const pending = chatWriteQueue.then(save, save);
  chatWriteQueue = pending.catch(() => {});
  return pending;
}

function isCurrentUMateRequest(request) {
  return isUMateRequestCurrent(request, state.activeRequest, state.activeChatId);
}

let uploadPreviewUrls = [];
let previewFilesById = new Map();
let previewFileIndex = 0;
let activePreviewUrl = '';
let umateDbPromise;
let historyReadyPromise;
let chatWriteQueue = Promise.resolve();
let quotaRequest = null;
let historyOutsideClickBound = false;
let chatRenderGeneration = 0;
let umateScrollGeneration = 0;
let umateScrollFrame = 0;
let umateViewportResizeBound = false;
const umateScrollPositions = new WeakMap();
const umateChatScrollPositions = new Map();
const umateChatScrollSaveTimers = new Map();
const UMATE_SCROLL_POSITION_STORAGE_PREFIX = 'uwrite.umate.scroll-position.v1:';

function getUMateChatScrollPosition(chatId) {
  const cached = umateChatScrollPositions.get(chatId);
  if (cached) return cached;
  try {
    const stored = sessionStorage.getItem(`${UMATE_SCROLL_POSITION_STORAGE_PREFIX}${chatId}`);
    if (!stored) return null;
    const position = JSON.parse(stored);
    if (
      typeof position.atLatest !== 'boolean' ||
      !Number.isFinite(position.progress) ||
      position.progress < 0 ||
      position.progress > 1
    ) {
      throw new Error('Gespeicherte Scrollposition hat ein ungültiges Format.');
    }
    umateChatScrollPositions.set(chatId, position);
    return position;
  } catch (error) {
    console.error('uMate: Chatposition konnte nicht aus der Sitzung gelesen werden.', error);
    return null;
  }
}

function rememberUMateChatScrollPosition(chatId, list) {
  if (!chatId || !list) return;
  const position = captureUMateScrollPosition(list);
  umateChatScrollPositions.set(chatId, position);
  window.clearTimeout(umateChatScrollSaveTimers.get(chatId));
  umateChatScrollSaveTimers.set(chatId, window.setTimeout(() => {
    umateChatScrollSaveTimers.delete(chatId);
    try {
      sessionStorage.setItem(
        `${UMATE_SCROLL_POSITION_STORAGE_PREFIX}${chatId}`,
        JSON.stringify(position)
      );
    } catch (error) {
      console.error('uMate: Chatposition konnte nicht in der Sitzung gespeichert werden.', error);
    }
  }, 180));
}

function removeUMateChatScrollPosition(chatId) {
  umateChatScrollPositions.delete(chatId);
  window.clearTimeout(umateChatScrollSaveTimers.get(chatId));
  umateChatScrollSaveTimers.delete(chatId);
  try {
    sessionStorage.removeItem(`${UMATE_SCROLL_POSITION_STORAGE_PREFIX}${chatId}`);
  } catch (error) {
    console.error('uMate: Gespeicherte Chatposition konnte nicht entfernt werden.', error);
  }
}

function flushUMateChatScrollPositions() {
  for (const [chatId, position] of umateChatScrollPositions) {
    window.clearTimeout(umateChatScrollSaveTimers.get(chatId));
    umateChatScrollSaveTimers.delete(chatId);
    try {
      sessionStorage.setItem(
        `${UMATE_SCROLL_POSITION_STORAGE_PREFIX}${chatId}`,
        JSON.stringify(position)
      );
    } catch (error) {
      console.error('uMate: Chatposition konnte beim Verlassen nicht gespeichert werden.', error);
    }
  }
}

window.addEventListener('pagehide', flushUMateChatScrollPositions);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushUMateChatScrollPositions();
});

function openUMateDatabase() {
  if (umateDbPromise) return umateDbPromise;
  umateDbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(UMATE_DB_NAME, UMATE_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('chats')) db.createObjectStore('chats', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Die lokale Chatdatenbank konnte nicht geöffnet werden.'));
  });
  return umateDbPromise;
}

async function dbRequest(storeName, mode, action) {
  const db = await openUMateDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    const request = action(transaction.objectStore(storeName));
    let result;
    request.onsuccess = () => { result = request.result; };
    request.onerror = () => reject(request.error || new Error('Der lokale Chat-Datensatz konnte nicht verarbeitet werden.'));
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error || new Error('Die lokale Chatdatenbanktransaktion ist fehlgeschlagen.'));
    transaction.onabort = () => reject(transaction.error || new Error('Die lokale Chatdatenbanktransaktion wurde abgebrochen.'));
  });
}

function getChatRecord(id) {
  return dbRequest('chats', 'readonly', store => store.get(id));
}

function getAllChatRecords() {
  return dbRequest('chats', 'readonly', store => store.getAll());
}

function putChatRecord(chat) {
  return dbRequest('chats', 'readwrite', store => store.put(chat));
}

function deleteChatRecord(id) {
  return dbRequest('chats', 'readwrite', store => store.delete(id));
}

function getMetaRecord(key) {
  return dbRequest('meta', 'readonly', store => store.get(key));
}

function putMetaRecord(key, value) {
  return dbRequest('meta', 'readwrite', store => store.put({ key, value }));
}

function createChatRecord(title = 'Neuer Chat') {
  return {
    id: createUMateId(),
    title,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    context: '',
    c: '',
    messages: [],
    tasks: [],
    f: [],
    uploads: [],
    pendingUploads: [],
    filled: false,
    titleManual: false,
    paperStyle: window.currentLin || 'gn-lined',
    pages: []
  };
}

function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (!blob) {
        reject(new Error('Eine Heftseite konnte nicht für die lokale Speicherung exportiert werden.'));
        return;
      }
      resolve(blob);
    }, 'image/png');
  });
}

async function captureWorkspacePages() {
  window.flushPendingPreviewNow?.();
  const pages = window.pagesData;
  if (!Array.isArray(pages)) return [];
  return Promise.all(pages.map(async page => ({
    label: page.lbl.textContent,
    background: await canvasToBlob(page.bgCv),
    ink: await canvasToBlob(page.inkCv),
    ui: await canvasToBlob(page.uiCv)
  })));
}

async function decodeImageBlob(blob) {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = await new Promise((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('Eine gespeicherte Heftseite konnte nicht dekodiert werden.'));
      element.src = url;
    });
    return { image, width: image.naturalWidth, height: image.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

async function restoreCanvas(canvas, blob) {
  if (!blob) return;
  const bitmap = await decodeImageBlob(blob);
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap.image, 0, 0, canvas.width, canvas.height);
  bitmap.close();
}

async function restoreWorkspacePages(pages, paperStyle) {
  window.flushPendingPreviewNow?.();
  window.engine?.invalidateRenderedInk();
  window.currentLin = paperStyle || 'gn-lined';
  const savedPages = Array.isArray(pages) ? pages : [];
  if(typeof window.ensurePages==='function') window.ensurePages(savedPages.length || 1);
  if (!savedPages.length) {
    const page = window.pagesData?.[0];
    if(page){
      window.drawLin?.(page.bgCtx, page.bgCv.width, page.bgCv.height, window.currentLin);
      page.inkCtx.clearRect(0, 0, page.inkCv.width, page.inkCv.height);
      page.uiCv.getContext('2d').clearRect(0, 0, page.uiCv.width, page.uiCv.height);
      page.lbl.textContent = 'Seite 1';
    }
  }
  await Promise.all(savedPages.map(async (saved, index) => {
    const page = window.pagesData?.[index];
    if(!page) return;
    await Promise.all([
      restoreCanvas(page.bgCv, saved.background),
      restoreCanvas(page.inkCv, saved.ink),
      restoreCanvas(page.uiCv, saved.ui)
    ]);
    page.lbl.textContent = saved.label || `Seite ${index + 1}`;
  }));
  window.jumpToPage?.(0);
  window.updatePageNav?.();
}

function refreshChatList() {
  state.chats.sort((left, right) => right.updatedAt - left.updatedAt);
}

function storedChatTasks(chat) {
  if (Array.isArray(chat.tasks) && chat.tasks.length) return chat.tasks;
  if (Array.isArray(chat.f)) return chat.f;
  return Array.isArray(chat.tasks) ? chat.tasks : [];
}

function storedChatContext(chat) {
  return typeof chat.context === 'string' && chat.context
    ? chat.context
    : typeof chat.c === 'string' ? chat.c : '';
}

function deriveChatTitle(chat) {
  const taskTitle = storedChatTasks(chat).find(task => typeof task.q === 'string' && task.q.trim())?.q;
  const contextTitle = storedChatContext(chat).split(/\r?\n/).find(line => line.trim());
  const uploadTitle = chat.uploads?.[0]?.name?.replace(/\.[^/.]+$/, '');
  const firstMessage = chat.messages?.find(message => message.role === 'user')?.text;
  const candidate = taskTitle || contextTitle || uploadTitle || firstMessage || '';
  return String(candidate).replace(/\s+/g, ' ').trim().slice(0, 48);
}

function updateAutoChatTitle() {
  if (state.titleManual) return;
  state.title = deriveChatTitle(state) || 'Neuer Chat';
}

function cloneUMateTasks(tasks) {
  return tasks.map(task => ({
    ...task,
    b: Array.isArray(task.b) ? [...task.b] : task.b,
    source: task.source ? { ...task.source } : task.source,
    notebookAnswerBox: task.notebookAnswerBox ? { ...task.notebookAnswerBox } : task.notebookAnswerBox
  }));
}

function captureUMateStateSnapshot(excludedUploads = []) {
  window.flushPendingPreviewNow?.();
  const excluded = new Set(excludedUploads);
  return {
    context: state.context,
    tasks: cloneUMateTasks(state.tasks),
    uploads: state.uploads.filter(file => !excluded.has(file)),
    filled: state.filled,
    pageCount: window.pagesData?.length || 1,
    blankFirstPage: isEmptyStartPage(window.pagesData?.[0]),
    paperStyle: window.currentLin || 'gn-lined'
  };
}

function restoreUMateStateSnapshot(snapshot) {
  if (!snapshot) return;
  window.flushPendingPreviewNow?.();
  window.engine?.invalidateRenderedInk();
  state.context = snapshot.context || '';
  state.tasks = cloneUMateTasks(Array.isArray(snapshot.tasks) ? snapshot.tasks : []);
  state.uploads = Array.isArray(snapshot.uploads) ? snapshot.uploads : [];
  state.pendingUploads = [];
  state.filled = Boolean(snapshot.filled);
  if (Number.isInteger(snapshot.pageCount)) {
    const pageCount = Math.max(1, snapshot.pageCount);
    window.ensurePages(pageCount);
    window.curPageIdx = Math.min(window.curPageIdx || 0, pageCount - 1);
  }
  if (snapshot.blankFirstPage && window.pagesData?.[0]) {
    const page = window.pagesData[0];
    window.drawLin(page.bgCtx, page.bgCv.width, page.bgCv.height, snapshot.paperStyle || 'gn-lined');
    page.inkCtx.clearRect(0, 0, page.inkCv.width, page.inkCv.height);
    page.uiCv.getContext('2d').clearRect(0, 0, page.uiCv.width, page.uiCv.height);
    page.lbl.textContent = 'Seite 1';
  }
  window.updatePageNav?.();
  redrawWorksheetAnswers();
  redrawNotebookAnswers();
}

function saveActiveChat(savePages = false) {
  const save = async () => {
    if (!state.activeChatId || state.historyLoading) return;
    const existing = await getChatRecord(state.activeChatId);
    if (!existing) throw new Error('Der aktive Chat ist nicht mehr verfügbar.');
    const chat = {
      ...existing,
      title: state.title,
      titleManual: state.titleManual,
      updatedAt: Date.now(),
      context: state.context,
      c: state.context,
      messages: normalizeUMateMessages(state.messages),
      tasks: state.tasks,
      f: state.tasks,
      uploads: state.uploads,
      pendingUploads: state.pendingUploads,
      filled: state.filled,
      paperStyle: window.currentLin || existing.paperStyle || 'gn-lined'
    };
    if (savePages) chat.pages = await captureWorkspacePages();
    await putChatRecord(chat);
    const index = state.chats.findIndex(item => item.id === chat.id);
    if (index >= 0) state.chats[index] = chat;
    else state.chats.push(chat);
    refreshChatList();
  };
  const pending = chatWriteQueue.then(save, save);
  chatWriteQueue = pending.catch(() => {});
  return pending;
}

function applyChatRecord(chat) {
  state.activeChatId = chat.id;
  state.autoScroll = true;
  state.welcomeGreeting = '';
  state.welcomeGreetingLanguage = '';
  state.titleManual = Boolean(chat.titleManual);
  state.imported = Boolean(storedChatContext(chat) || chat.uploads?.length || storedChatTasks(chat).length);
  state.context = storedChatContext(chat);
  state.messages = recoverInterruptedUMateRequests(chat.messages, {
    preservePending: message => Boolean(message.backgroundRequest?.uid && message.backgroundRequest?.createdAt),
    interruptionText: translateUMateText(
      'Die App wurde geschlossen oder neu geladen, bevor die Antwort eintraf. Deine Nachricht bleibt erhalten; bitte sende sie erneut.'
    )
  });
  state.tasks = storedChatTasks(chat);
  state.uploads = Array.isArray(chat.uploads) ? chat.uploads : [];
  state.pendingUploads = Array.isArray(chat.pendingUploads)
    ? chat.pendingUploads
    : state.uploads;
  state.filled = Boolean(chat.filled);
  state.title = state.titleManual ? (chat.title || 'Neuer Chat') : (deriveChatTitle(chat) || chat.title || 'Neuer Chat');
  state.uploadError = '';
}

async function ensureChatHistory() {
  if (historyReadyPromise) return historyReadyPromise;
  state.historyLoading = true;
  historyReadyPromise = (async () => {
    const db = await openUMateDatabase();
    const records = await getAllChatRecords();
    const savedActive = await getMetaRecord('activeChatId');
    state.chats = records;
    refreshChatList();
    let active = state.chats.find(chat => chat.id === savedActive?.value) || state.chats[0];
    if (!active) {
      active = createChatRecord('Neuer Chat');
      active.pages = await captureWorkspacePages();
      await putChatRecord(active);
      state.chats.push(active);
      await putMetaRecord('activeChatId', active.id);
    }
    applyChatRecord(active);
    await restoreWorkspacePages(active.pages, active.paperStyle);
    state.historyLoading = false;
    renderUMateChat({ followLatest: true });
    window.setTimeout(resumePendingUMateRequest, 0);
  })().catch(error => {
    state.historyLoading = false;
    historyReadyPromise = null;
    console.error('uMate: Chatverlauf konnte nicht geladen werden.', error);
    state.uploadError = `Chatverlauf konnte nicht geladen werden: ${error.message}`;
    renderUMateChat();
    throw error;
  });
  return historyReadyPromise;
}

async function switchUMateChat(id) {
  if (state.processing || state.submitting || state.activeRequest) return;
  if (!id || id === state.activeChatId) return;
  await saveActiveChat(true);
  const next = await getChatRecord(id);
  if (!next) throw new Error('Der ausgewählte Chat ist nicht mehr verfügbar.');
  applyChatRecord(next);
  state.historyOpen = false;
  await putMetaRecord('activeChatId', next.id);
  await restoreWorkspacePages(next.pages, next.paperStyle);
  renderUMateChat({ followLatest: true });
  window.setTimeout(resumePendingUMateRequest, 0);
}

async function addChatWithRetention(chat) {
  const db = await openUMateDatabase();
  const chats = await getAllChatRecords();
  let confirmedOldestId = null;
  if (chats.length >= UMATE_LOCAL_CHAT_LIMIT) {
    const numberToReplace = Math.max(1, chats.length - UMATE_LOCAL_CHAT_LIMIT + 1);
    const oldestChats = [...chats]
      .sort((left, right) => (left.updatedAt || left.createdAt || 0) - (right.updatedAt || right.createdAt || 0))
      .slice(0, numberToReplace);
    const confirmed = await window.showConfirmationDialog({
      title: translateUMateText(chats.length === UMATE_LOCAL_CHAT_LIMIT ? 'Chatverlauf voll' : 'Zu viele Chats'),
      description: translateUMateText(
        chats.length === UMATE_LOCAL_CHAT_LIMIT
          ? 'Der älteste Chat und seine Heftseiten werden ersetzt, damit Platz für den neuen Chat entsteht. Diese Aktion kann nicht rückgängig gemacht werden.'
          : 'Es sind bereits {count} Chats gespeichert. Die {removeCount} ältesten Chats und ihre Heftseiten werden ersetzt, damit wieder Platz für neue Chats ist. Diese Aktion kann nicht rückgängig gemacht werden.'
      ).replace('{count}', String(chats.length)).replace('{removeCount}', String(numberToReplace)),
      confirmLabel: translateUMateText(chats.length === UMATE_LOCAL_CHAT_LIMIT ? 'Ältesten Chat ersetzen' : 'Ältere Chats ersetzen')
    });
    if (!confirmed) return false;
    confirmedOldestId = chats.length === UMATE_LOCAL_CHAT_LIMIT
      ? oldestChats[0].id
      : oldestChats.map(oldest => oldest.id);
  }

  let removedChats;
  try {
    removedChats = await addUMateLocalChat(db, chat, confirmedOldestId);
  } catch (error) {
    throw new Error(translateUMateText(error.message));
  }
  const removedIds = Array.isArray(removedChats) ? removedChats : removedChats ? [removedChats] : [];
  if (removedIds.length) {
    state.chats = state.chats.filter(item => !removedIds.includes(item.id));
    removedIds.forEach(removeUMateChatScrollPosition);
  }
  return true;
}

async function createUMateChat() {
  if (state.processing || state.submitting || state.activeRequest || state.historyBusy) return;
  state.historyBusy = true;
  renderUMateChat();
  try {
    await ensureChatHistory();
    await saveActiveChat(true);
    const chat = createChatRecord();
    if (!await addChatWithRetention(chat)) return;
    state.chats.push(chat);
    applyChatRecord(chat);
    await putMetaRecord('activeChatId', chat.id);
    await restoreWorkspacePages([], chat.paperStyle);
    state.messages = [];
    state.tasks = [];
    state.uploads = [];
    state.pendingUploads = [];
    state.context = '';
    state.imported = false;
    state.title = 'Neuer Chat';
    state.titleManual = false;
    state.filled = false;
    state.historyOpen = false;
    await saveActiveChat(true);
    renderUMateChat();
  } catch (error) {
    state.uploadError = `Neuer Chat konnte nicht angelegt werden: ${error.message}`;
    console.error('uMate: Neuer Chat konnte nicht angelegt werden.', error);
  } finally {
    state.historyBusy = false;
    renderUMateChat({ followLatest: true });
  }
}

async function renameUMateChat(id) {
  if (state.processing || state.submitting || state.activeRequest || state.historyBusy) return;
  state.historyBusy = true;
  renderUMateChat();
  try {
    if (id === state.activeChatId) await saveActiveChat(true);
    const chat = await getChatRecord(id);
    if (!chat) throw new Error('Der ausgewählte Chat ist nicht mehr verfügbar.');
    const title = await showUMateRenameDialog(chat.title || 'Neuer Chat');
    if (title == null) return;
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      state.uploadError = 'Der Chatname darf nicht leer sein.';
      return;
    }
    chat.title = trimmedTitle.slice(0, 80);
    chat.titleManual = true;
    chat.updatedAt = Date.now();
    await putChatRecord(chat);
    const index = state.chats.findIndex(item => item.id === id);
    if (index >= 0) state.chats[index] = chat;
    if (id === state.activeChatId) {
      state.title = chat.title;
      state.titleManual = true;
    }
    refreshChatList();
  } catch (error) {
    state.uploadError = `Chat konnte nicht umbenannt werden: ${error.message}`;
    console.error('uMate: Chat konnte nicht umbenannt werden.', error);
  } finally {
    state.historyBusy = false;
    renderUMateChat();
  }
}

function showUMateRenameDialog(currentTitle) {
  const dialog = document.getElementById('umate-rename-dialog');
  const input = document.getElementById('umate-rename-input');
  const saveButton = document.getElementById('umate-rename-save');
  const cancelButton = document.getElementById('umate-rename-cancel');
  if (!dialog || !input || !saveButton || !cancelButton || typeof dialog.showModal !== 'function') {
    return Promise.reject(new Error('Das Umbenennen-Fenster ist nicht verfügbar.'));
  }
  if (dialog.open) return Promise.reject(new Error('Das Umbenennen-Fenster ist bereits geöffnet.'));
  input.value = currentTitle;

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (value, alreadyClosed = false) => {
      if (settled) return;
      settled = true;
      saveButton.removeEventListener('click', onSave);
      cancelButton.removeEventListener('click', onCancel);
      input.removeEventListener('keydown', onEnter);
      dialog.removeEventListener('cancel', onEscape);
      dialog.removeEventListener('close', onClose);
      dialog.classList.remove('modal-opening');
      dialog.classList.add('modal-closing');
      window.setTimeout(() => {
        if (!alreadyClosed && dialog.open) dialog.close();
        dialog.classList.remove('modal-closing');
        resolve(value);
      }, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 340);
    };
    const onSave = () => finish(input.value.trim());
    const onCancel = () => finish(null);
    const onEnter = event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        onSave();
      }
    };
    const onEscape = event => {
      event.preventDefault();
      finish(null);
    };
    const onClose = () => finish(null, true);
    saveButton.addEventListener('click', onSave);
    cancelButton.addEventListener('click', onCancel);
    input.addEventListener('keydown', onEnter);
    dialog.addEventListener('cancel', onEscape);
    dialog.addEventListener('close', onClose);
    try {
      dialog.showModal();
      dialog.classList.add('modal-opening');
      requestAnimationFrame(() => requestAnimationFrame(() => {
        dialog.classList.remove('modal-opening');
        input.focus();
        input.select();
      }));
    } catch (error) {
      saveButton.removeEventListener('click', onSave);
      cancelButton.removeEventListener('click', onCancel);
      input.removeEventListener('keydown', onEnter);
      dialog.removeEventListener('cancel', onEscape);
      dialog.removeEventListener('close', onClose);
      reject(error);
    }
  });
}

async function duplicateUMateChat(id) {
  if (state.processing || state.submitting || state.activeRequest || state.historyBusy) return;
  state.historyBusy = true;
  renderUMateChat();
  try {
    if (id === state.activeChatId) await saveActiveChat(true);
    const source = await getChatRecord(id);
    if (!source) throw new Error('Der ausgewählte Chat ist nicht mehr verfügbar.');
    const tasks = storedChatTasks(source).map(task => ({
      ...task,
      localId: task.localId ? createUMateId() : undefined,
      source: task.source ? { ...task.source } : task.source
    }));
    const duplicate = {
      ...source,
      id: createUMateId(),
      title: `${source.title || 'Chat'} – Kopie`,
      titleManual: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      context: storedChatContext(source),
      c: storedChatContext(source),
      messages: (source.messages || []).map(message => ({ ...message })),
      tasks,
      f: tasks,
      uploads: [...(source.uploads || [])],
      pendingUploads: [...(source.pendingUploads || [])],
      pages: [...(source.pages || [])]
    };
    if (!await addChatWithRetention(duplicate)) return;
    state.chats.push(duplicate);
    applyChatRecord(duplicate);
    state.historyOpen = false;
    await putMetaRecord('activeChatId', duplicate.id);
    await restoreWorkspacePages(duplicate.pages, duplicate.paperStyle);
    refreshChatList();
  } catch (error) {
    state.uploadError = `Chat konnte nicht dupliziert werden: ${error.message}`;
    console.error('uMate: Chat konnte nicht dupliziert werden.', error);
  } finally {
    state.historyBusy = false;
    renderUMateChat({ followLatest: true });
  }
}

async function deleteUMateChat(id) {
  if (!id || state.processing || state.submitting || state.activeRequest || state.historyBusy) return;
  state.historyBusy = true;
  let activeChatChanged = false;
  renderUMateChat();
  try {
    const target = await getChatRecord(id);
    if (!target) throw new Error('Der ausgewählte Chat ist nicht mehr verfügbar.');
    const confirmed = await window.showConfirmationDialog({
      title: 'Chat löschen?',
      description: `„${target.title || 'Neuer Chat'}“ mit Verlauf und Heftseiten endgültig löschen?`,
      confirmLabel: 'Chat löschen'
    });
    if (!confirmed) return;
    if (id === state.activeChatId) window.clearTimeout(chatSaveTimer);
    await deleteChatRecord(id);
    removeUMateChatScrollPosition(id);
    state.chats = state.chats.filter(chat => chat.id !== id);
    if (id === state.activeChatId) {
      activeChatChanged = true;
      if (!state.chats.length) {
        const chat = createChatRecord();
        await putChatRecord(chat);
        state.chats.push(chat);
      }
      const next = state.chats.sort((left, right) => right.updatedAt - left.updatedAt)[0];
      applyChatRecord(next);
      await putMetaRecord('activeChatId', next.id);
      await restoreWorkspacePages(next.pages, next.paperStyle);
    }
    refreshChatList();
  } catch (error) {
    state.uploadError = `Chat konnte nicht gelöscht werden: ${error.message}`;
    console.error('uMate: Chat konnte nicht gelöscht werden.', error);
  } finally {
    state.historyBusy = false;
    renderUMateChat({ followLatest: activeChatChanged });
  }
}

async function deleteActiveUMateChat() {
  await deleteUMateChat(state.activeChatId);
}

function toggleUMateHistory() {
  if (state.historyBusy) return;
  state.historyOpen = !state.historyOpen;
  const panel = chatPanel();
  const button = panel?.querySelector('.umate-history-button');
  if (!panel || !button) return;

  button.classList.toggle('active', state.historyOpen);
  button.setAttribute('aria-expanded', String(state.historyOpen));
  if (state.historyOpen) {
    if (!panel.querySelector('.umate-project-drawer')) {
      panel.querySelector('.umate-chat-head')?.insertAdjacentHTML('beforeend', renderUMateHistoryDrawer());
      refreshIcons();
    }
  } else {
    panel.querySelector('.umate-project-drawer')?.remove();
  }
}

function bindUMateHistoryOutsideClick() {
  if (historyOutsideClickBound) return;
  historyOutsideClickBound = true;
  document.addEventListener('click', event => {
    if (!state.historyOpen) return;
    if (event.composedPath().some(node =>
      node instanceof Element && node.matches('.umate-project-drawer, .umate-history-button')
    )) return;
    state.historyOpen = false;
    chatPanel()?.querySelector('.umate-project-drawer')?.remove();
    const button = chatPanel()?.querySelector('.umate-history-button');
    button?.classList.remove('active');
    button?.setAttribute('aria-expanded', 'false');
  });
}

async function selectUMateChat(id) {
  if (state.processing || state.submitting || state.activeRequest || state.historyBusy) return;
  state.historyBusy = true;
  renderUMateChat();
  try {
    await switchUMateChat(id);
  } catch (error) {
    state.uploadError = `Chatwechsel fehlgeschlagen: ${error.message}`;
    console.error('uMate: Chatwechsel fehlgeschlagen.', error);
  } finally {
    state.historyBusy = false;
    renderUMateChat();
  }
}

function renderUMateHistoryDrawer() {
  if (!state.historyOpen) return '';
  return `
    <div class="umate-project-drawer" role="dialog" aria-label="Gespeicherte Chats">
      <div class="umate-project-drawer-head">
        <div class="umate-project-drawer-title">
          <strong>Chats</strong>
          <details class="umate-project-storage-info">
            <summary aria-label="${escapeHtml(translateUMateText('Informationen zur lokalen Speicherung'))}" aria-describedby="umate-storage-tooltip"><i data-lucide="info" aria-hidden="true"></i></summary>
            <div class="umate-project-storage-tooltip" id="umate-storage-tooltip" role="tooltip">${escapeHtml(translateUMateText('Chats und Anhänge bleiben auf diesem Gerät. Für laufende KI-Anfragen werden Eingaben vorübergehend im Backend verarbeitet und Ergebnisse bis zu 24 Stunden gespeichert.'))}</div>
          </details>
        </div>
        <span>${state.chats.length}</span>
      </div>
      <div class="umate-project-list">
        ${state.chats.length ? state.chats.map(chat => {
          const notebookPages = new Set(storedChatTasks(chat)
            .filter(task => task.d === 'n')
            .map(task => task.notebookPageIndex ?? task.pageIndex ?? `task-${task.id}`)).size;
          const pages = Array.isArray(chat.pages) ? chat.pages.length : 0;
          const date = new Intl.DateTimeFormat(getUMateLocale(), { day: '2-digit', month: '2-digit' }).format(chat.updatedAt || chat.createdAt || Date.now());
          const notebookLabel = notebookPages === 1 ? 'Heftseite' : 'Heftseiten';
          return `
            <div class="umate-project-row ${chat.id === state.activeChatId ? 'active' : ''}">
              <button class="umate-project-open" type="button" onclick="selectUMateChat('${escapeHtml(chat.id)}')" aria-label="Chat ${escapeHtml(chat.title || 'Neuer Chat')} öffnen" ${state.processing || state.submitting || state.activeRequest || state.historyBusy ? 'disabled' : ''}>
                <span class="umate-project-preview"><i data-lucide="${pages ? 'file-image' : 'folder'}"></i></span>
                <span class="umate-project-copy">
                  <strong>${escapeHtml(chat.title || 'Neuer Chat')}</strong>
                  <small>${pages} Seiten · ${notebookPages} ${notebookLabel} · ${date}</small>
                </span>
              </button>
              <div class="umate-project-actions">
                <button type="button" onclick="event.stopPropagation();renameUMateChat('${escapeHtml(chat.id)}')" aria-label="Chat umbenennen" title="Umbenennen" ${state.processing || state.submitting || state.activeRequest || state.historyBusy ? 'disabled' : ''}><i data-lucide="pencil"></i></button>
                <button type="button" onclick="event.stopPropagation();duplicateUMateChat('${escapeHtml(chat.id)}')" aria-label="Chat duplizieren" title="Duplizieren" ${state.processing || state.submitting || state.activeRequest || state.historyBusy ? 'disabled' : ''}><i data-lucide="copy-plus"></i></button>
                <button type="button" onclick="event.stopPropagation();deleteUMateChat('${escapeHtml(chat.id)}')" aria-label="Chat löschen" title="Löschen" ${state.processing || state.submitting || state.activeRequest || state.historyBusy ? 'disabled' : ''}><i data-lucide="trash-2"></i></button>
              </div>
            </div>`;
        }).join('') : '<p class="umate-project-empty">Noch keine Chats gespeichert.</p>'}
      </div>
    </div>`;
}

function refreshIcons() {
  if (window.lucide?.createIcons) window.lucide.createIcons({ attrs: { 'stroke-width': 1.8 } });
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function openUMate() {
  window.closeAdminDashboard?.();
  state.open = true;
  state.collapsed = false;
  state.exhaustedOverlayDismissed = false;
  const shell = document.getElementById('shell');
  shell.classList.toggle('umate-fullscreen', state.fullscreen);
  const panel = document.getElementById('umate-workspace');
  shell.classList.add('umate-open');
  panel.classList.remove('umate-collapsed');
  panel.setAttribute('aria-hidden', 'false');
  panel.inert = false;
  document.getElementById('umate-expand-button').hidden = true;
  const textBar = document.getElementById('text-bar');
  if (textBar.classList.contains('is-fullscreen')) window.toggleTextFullscreen?.(false);
  document.getElementById('txt')?.blur();
  ensureChatHistory().catch(error => {
    state.uploadError = `Chatverlauf konnte nicht geladen werden: ${error.message}`;
    renderUMateChat();
  });
  refreshUMateQuota(isUMateQuotaExhausted());
  renderUMateChat();
  refreshIcons();
}

function openUMateLogin() {
  window.openLoginModal?.();
}

function dismissUMateQuotaOverlay() {
  state.exhaustedOverlayDismissed = true;
  renderUMateChat();
}

function openUMateUpgrade() {
  closeUMate();
  window.openSettings?.();
  window.showSettingsPage?.('account');
}

function closeUMate() {
  state.open = false;
  state.collapsed = true;
  document.getElementById('shell').classList.remove('umate-open', 'umate-fullscreen');
  const panel = document.getElementById('umate-workspace');
  panel.classList.add('umate-collapsed');
  panel.setAttribute('aria-hidden', 'true');
  panel.inert = true;
  document.getElementById('umate-expand-button').hidden = true;
  saveActiveChat(true).catch(error => {
    console.error('uMate: Chat und Heftseiten konnten nicht gespeichert werden.', error);
    window.showToast?.('Chat konnte nicht lokal gespeichert werden.');
  });
  closeUMateConfirmation();
}

function toggleUMatePanel() {
  if (!state.open) {
    openUMate();
    return;
  }
  state.collapsed = !state.collapsed;
  if (state.collapsed && state.fullscreen) setUMateFullscreen(false);
  const panel = document.getElementById('umate-workspace');
  const expandButton = document.getElementById('umate-expand-button');
  panel.classList.toggle('umate-collapsed', state.collapsed);
  panel.setAttribute('aria-hidden', String(state.collapsed));
  panel.inert = state.collapsed;
  expandButton.hidden = !state.collapsed;
}

function setUMateFullscreen(fullscreen) {
  state.fullscreen = Boolean(fullscreen);
  const shell = document.getElementById('shell');
  shell.classList.toggle('umate-fullscreen', state.fullscreen);
  const button = document.getElementById('umate-fullscreen-toggle');
  if (button) {
    const label = translateUMateText(
      state.fullscreen ? 'Vollbildmodus beenden' : 'Vollbildmodus aktivieren'
    );
    button.setAttribute('aria-label', label);
    button.setAttribute('title', label);
    button.setAttribute('aria-pressed', String(state.fullscreen));
    button.innerHTML = `<i data-lucide="${state.fullscreen ? 'minimize-2' : 'maximize-2'}" aria-hidden="true"></i>`;
    refreshIcons();
  }
  const list = document.getElementById('umate-message-list');
  if (list) {
    window.requestAnimationFrame(() => {
      if (list.isConnected) scheduleUMateScroll(list, list.scrollTop, state.autoScroll);
    });
  }
}

function toggleUMateFullscreen(force) {
  setUMateFullscreen(force === undefined ? !state.fullscreen : force);
}

document.addEventListener('keydown', event => {
  if (
    event.key !== 'Escape' ||
    event.defaultPrevented ||
    !state.open ||
    !state.fullscreen ||
    document.querySelector('dialog[open], #umate-confirmation:not([hidden]), .umate-glass-overlay')
  ) return;
  event.preventDefault();
  setUMateFullscreen(false);
});

function normalizeUMateTier(quota) {
  const raw = String(quota?.tier || '').trim().toLowerCase();
  if (['free', 'plus', 'pro'].includes(raw)) return raw;
  const limit = Number(quota?.baseLimit) || Number(quota?.limit) || 0;
  if (limit >= 45000) return 'pro';
  if (limit >= 28000) return 'plus';
  return 'free';
}

function getDailyResetLabel() {
  const time = formatNextPacificResetTime(new Date(), getUMateLocale());
  return window.getAppLanguage?.() === 'en'
    ? `Daily reset at ${time}`
    : `Täglicher Reset um ${time}`;
}

function quotaMeterMarkup() {
  if (!state.quota.known || !state.quota.limit) return '';
  const { used, limit } = state.quota;
  const percentage = Math.min(100, Math.max(0, used / limit * 100));
  const numberFormat = new Intl.NumberFormat(getUMateLocale());
  const tierName = ({ free: 'Free', plus: 'Plus', pro: 'Pro' })[normalizeUMateTier(state.quota)] || 'Free';
  const usageLabel = window.getAppLanguage?.() === 'en'
    ? `${tierName} · Daily AI credits: ${Math.round(percentage)}% used`
    : `${tierName} · Tägliche KI-Credits: ${Math.round(percentage)}% genutzt`;
  const ariaLabel = window.getAppLanguage?.() === 'en'
    ? `Daily AI credits: ${Math.round(percentage)}% used`
    : `Tägliche KI-Credits: ${Math.round(percentage)}% genutzt`;
  const visuals = state.quota.visuals;
  const weekly = state.quota.weekly;
  const weeklyPercentage = weekly?.known
    ? Math.min(100, Math.max(0, weekly.used / weekly.limit * 100))
    : 0;
  const weeklyLabel = weekly?.known
    ? window.getAppLanguage?.() === 'en'
      ? `Weekly AI credits: ${Math.round(weeklyPercentage)}% used`
      : `Wöchentliche KI-Credits: ${Math.round(weeklyPercentage)}% genutzt`
    : '';
  const dailyMeterMarkup = window.getAppLanguage?.() === 'en'
    ? `<div class="umate-quota-meter"><span>Today</span><strong>${Math.round(percentage)}%</strong><div class="umate-quota-meter-track" role="progressbar" aria-label="Daily AI credits" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(percentage)}"><span style="width:${percentage}%"></span></div></div>`
    : `<div class="umate-quota-meter"><span>Heute</span><strong>${Math.round(percentage)}%</strong><div class="umate-quota-meter-track" role="progressbar" aria-label="Tägliche KI-Credits" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(percentage)}"><span style="width:${percentage}%"></span></div></div>`;
  const weeklyMeterMarkup = weekly?.known
    ? window.getAppLanguage?.() === 'en'
      ? `<div class="umate-quota-meter"><span>This week</span><strong>${Math.round(weeklyPercentage)}%</strong><div class="umate-quota-meter-track" role="progressbar" aria-label="Weekly AI credits" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(weeklyPercentage)}"><span style="width:${weeklyPercentage}%"></span></div></div>`
      : `<div class="umate-quota-meter"><span>Diese Woche</span><strong>${Math.round(weeklyPercentage)}%</strong><div class="umate-quota-meter-track" role="progressbar" aria-label="Wöchentliche KI-Credits" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(weeklyPercentage)}"><span style="width:${weeklyPercentage}%"></span></div></div>`
    : '';
  const visualUsageLabel = visuals?.known
    ? window.getAppLanguage?.() === 'en'
      ? `Charts and tables today: ${numberFormat.format(visuals.used)} / ${numberFormat.format(visuals.limit)}`
      : `Diagramme und Tabellen heute: ${numberFormat.format(visuals.used)} / ${numberFormat.format(visuals.limit)}`
    : '';
  const visualAriaLabel = visuals?.known
    ? window.getAppLanguage?.() === 'en'
      ? `Charts and tables: ${numberFormat.format(visuals.used)} of ${numberFormat.format(visuals.limit)} used today`
      : `Diagramme und Tabellen: ${numberFormat.format(visuals.used)} von ${numberFormat.format(visuals.limit)} heute genutzt`
    : '';
  return `
    <div class="umate-quota-control ${state.quotaOpen ? 'is-open' : ''}">
      <button class="umate-quota-pie" type="button" onclick="toggleUMateQuotaPopover()" aria-label="${[ariaLabel, weeklyLabel, visualAriaLabel].filter(Boolean).join('. ')}" aria-expanded="${state.quotaOpen}" aria-controls="umate-quota-popover">
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <defs><linearGradient id="umate-quota-gradient" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#ed6873"></stop><stop offset="58%" stop-color="#f0bd58"></stop><stop offset="100%" stop-color="#43d5e8"></stop></linearGradient></defs>
          <circle class="umate-quota-pie-track" cx="10" cy="10" r="8" pathLength="100"></circle>
          <circle class="umate-quota-pie-progress" cx="10" cy="10" r="8" pathLength="100" style="stroke-dashoffset:${100 - percentage}"></circle>
        </svg>
      </button>
      <div class="umate-quota-popover" id="umate-quota-popover" role="status">
        <strong>${usageLabel}</strong>
        ${dailyMeterMarkup}
        ${weeklyMeterMarkup}
        ${visualUsageLabel ? `<span>${visualUsageLabel}</span>` : ''}
        <span>${getDailyResetLabel()}</span>
      </div>
    </div>`;
}

function toggleUMateQuotaPopover() {
  state.quotaOpen = !state.quotaOpen;
  const control = document.querySelector('.umate-quota-control');
  const button = control?.querySelector('.umate-quota-pie');
  if (!control || !button) return;
  control.classList.toggle('is-open', state.quotaOpen);
  button.setAttribute('aria-expanded', String(state.quotaOpen));
}

function updatePlanRequestControls(currentTier) {
  const canRequest = tier => currentTier === 'free'
    ? tier === 'plus' || tier === 'pro'
    : currentTier === 'plus' && tier === 'pro';
  document.querySelectorAll('[data-support-plan], [data-support-plan-card]').forEach(control => {
    const tier = control.dataset.supportPlan || control.dataset.supportPlanCard;
    const enabled = canRequest(tier);
    control.setAttribute('aria-disabled', String(!enabled));
    if (control.tagName === 'BUTTON') {
      control.disabled = !enabled;
    } else {
      control.tabIndex = enabled ? 0 : -1;
    }
  });
}

function updateAccountQuotaMeter() {
  const section = document.getElementById('acct-ai-quota-section');
  const headerBrandName = document.getElementById('header-brand-name');
  let user = null;
  try { user = getUMateAuth(); } catch {}
  const isVisible = Boolean(section && user && state.quota.known && state.quotaUserId === user.uid);
  if (section) section.hidden = !isVisible;
  const currentTier = isVisible ? normalizeUMateTier(state.quota) : null;
  updatePlanRequestControls(currentTier);
  if (!isVisible) {
    if (headerBrandName && user && headerBrandName.dataset.planUid &&
        headerBrandName.dataset.planUid !== user.uid) {
      headerBrandName.textContent = 'uWrite';
      headerBrandName.dataset.planUid = '';
    }
    return;
  }

  const dailyPercentage = Math.min(100, Math.max(0, state.quota.used / state.quota.limit * 100));
  const dailyPercent = document.getElementById('acct-ai-quota-percent');
  const reset = document.getElementById('acct-ai-quota-reset');
  const bar = document.getElementById('acct-ai-quota-bar');
  const weeklySection = document.getElementById('acct-ai-weekly-quota');
  const weeklyPercent = document.getElementById('acct-ai-weekly-quota-percent');
  const weeklyBar = document.getElementById('acct-ai-weekly-quota-bar');
  const tier = document.getElementById('acct-plan-tier');
  const daily = document.getElementById('acct-plan-daily');
  const expiry = document.getElementById('acct-plan-expiry');
  const accountTier = document.getElementById('acct-account-plan-tier');
  const accountExpiry = document.getElementById('acct-account-plan-expiry');
  const accountCard = document.getElementById('acct-account-plan-card');
  if (dailyPercent) dailyPercent.textContent = String(Math.round(dailyPercentage));
  if (weeklySection) weeklySection.hidden = !state.quota.weekly?.known;
  const weeklyPercentage = state.quota.weekly?.known
    ? Math.min(100, Math.max(0, state.quota.weekly.used / state.quota.weekly.limit * 100))
    : 0;
  if (weeklyPercent) weeklyPercent.textContent = String(Math.round(weeklyPercentage));
  state.quota.tier = currentTier;
  if (tier) tier.textContent = ({ free: 'Free', plus: 'Plus', pro: 'Pro' })[state.quota.tier] || 'Free';
  if (daily) daily.textContent = window.getAppLanguage?.() === 'en'
    ? 'Daily quota'
    : 'Tägliches Kontingent';
  if (expiry) expiry.textContent = state.quota.tierExpiresAt
    ? `Aktiv bis ${new Intl.DateTimeFormat(getUMateLocale(), { dateStyle: 'medium' }).format(state.quota.tierExpiresAt)}`
    : '';
  if(accountTier) accountTier.textContent = ({ free: 'Free', plus: 'Plus', pro: 'Pro' })[state.quota.tier] || 'Free';
  if(accountExpiry) accountExpiry.textContent = state.quota.tierExpiresAt
    ? `Aktiv bis ${new Intl.DateTimeFormat(getUMateLocale(), { dateStyle: 'medium' }).format(state.quota.tierExpiresAt)}`
    : 'Tägliches Kontingent';
  if(accountCard){
    const tierName=({ free: 'Free', plus: 'Plus', pro: 'Pro' })[state.quota.tier]||'Free';
    if(state.quota.tierExpiresAt){
      const date=new Date(state.quota.tierExpiresAt);
      const formatted=`${date.getDate()}.${date.getMonth()+1}.${date.getFullYear()}`;
      accountCard.textContent=`${tierName} bis zum ${formatted}`;
    }else if(state.quota.tier!=='free'){
      accountCard.textContent=`${tierName} · unbefristet`;
    }else{
      accountCard.textContent=tierName;
    }
  }
  if(headerBrandName){
    headerBrandName.textContent=state.quota.tier==='free'
      ? 'uWrite'
      : `uWrite ${state.quota.tier==='pro'?'Pro':'Plus'}`;
    headerBrandName.dataset.planUid=user.uid;
  }
  if (reset) reset.textContent = getDailyResetLabel();
  [[bar, dailyPercentage], [weeklyBar, weeklyPercentage]].forEach(([fill, percentage]) => {
    if (!fill) return;
    fill.style.width = `${percentage}%`;
    fill.parentElement.setAttribute('aria-valuenow', String(Math.round(percentage)));
    fill.classList.toggle('warn', percentage >= 75 && percentage < 90);
    fill.classList.toggle('danger', percentage >= 90);
  });
}

function chatHeaderMarkup() {
  return `
    <div class="umate-chat-history">
      <button class="umate-history-button ${state.historyOpen ? 'active' : ''}" type="button" onclick="toggleUMateHistory()" title="Chatverlauf" aria-label="Chatverlauf anzeigen" aria-expanded="${state.historyOpen}" ${state.historyBusy ? 'disabled' : ''}><i data-lucide="history"></i></button>
      <button class="umate-new-chat-button" type="button" onclick="createUMateChat()" title="Neuer Chat" aria-label="Neuer Chat" ${state.processing || state.submitting || state.activeRequest || state.historyBusy ? 'disabled' : ''}><i data-lucide="plus"></i><span>Neu</span></button>
      <span class="umate-active-project-title" title="${escapeHtml(state.title)}">${escapeHtml(state.title)}</span>
    </div>
    ${renderUMateHistoryDrawer()}
    <button class="umate-icon-button umate-fullscreen-toggle" id="umate-fullscreen-toggle" type="button" onclick="toggleUMateFullscreen()" aria-label="${translateUMateText(state.fullscreen ? 'Vollbildmodus beenden' : 'Vollbildmodus aktivieren')}" title="${translateUMateText(state.fullscreen ? 'Vollbildmodus beenden' : 'Vollbildmodus aktivieren')}" aria-pressed="${state.fullscreen}"><i data-lucide="${state.fullscreen ? 'minimize-2' : 'maximize-2'}" aria-hidden="true"></i></button>
    <button class="umate-icon-button umate-close-button" type="button" onclick="closeUMate()" title="Chat schließen" aria-label="Chat schließen"><i data-lucide="x"></i></button>`;
}

function renderUMateChat({ followLatest = false } = {}) {
  const renderGeneration = ++chatRenderGeneration;
  const panel = chatPanel();
  const previousList = panel.querySelector('#umate-message-list');
  const previousScrollTop = previousList?.scrollTop || 0;
  const previousChatId = previousList?.dataset.chatId || '';
  const targetChatId = state.activeChatId || '';
  if (previousList && previousChatId) {
    rememberUMateChatScrollPosition(previousChatId, previousList);
  }
  const chatChanged = Boolean(previousList && targetChatId && previousChatId !== targetChatId);
  const savedChatPosition = (chatChanged || !previousList)
    ? getUMateChatScrollPosition(targetChatId)
    : null;
  const previousScrollButton = panel.querySelector('#umate-scroll-latest');
  const scrollButtonHadFocus = previousScrollButton === document.activeElement;
  const previousInput = panel.querySelector('#umate-chat-input');
  const inputValue = previousInput?.value;
  const inputHadFocus = previousInput === document.activeElement;
  const inputShouldHaveFocus = inputHadFocus || state.restoreInputFocus;
  const selectionStart = previousInput?.selectionStart;
  const selectionEnd = previousInput?.selectionEnd;
  uploadPreviewUrls.forEach(url => URL.revokeObjectURL(url));
  uploadPreviewUrls = [];
  previewFilesById = new Map();
  const greeting = escapeHtml(getUMateWelcomeGreeting());
  const taskGroups = groupUMateTasksByMessage(state.messages, state.tasks);
  const latestMateMessage = [...state.messages].reverse().find(message => message.role === 'mate');
  const followUpSuggestions = !state.processing
    ? renderUMateSuggestions(latestMateMessage?.suggestions)
    : '';
  const messageContent = state.messages.map(message => {
    const relatedTasks = taskGroups.tasksByMessage.get(message.localId) || [];
    const taskSummary = relatedTasks.length
      ? `<div class="umate-analysis-flow">${renderUMateAnalysisCard(relatedTasks)}</div>`
      : '';
    return `${renderUMateMessage(message)}${taskSummary}`;
  }).join('');
  const analysisContent = taskGroups.ungroupedTasks.length
    ? `<div class="umate-analysis-flow">${renderUMateAnalysisCard(taskGroups.ungroupedTasks)}</div>`
    : '';
  let content = state.messages.length || state.tasks.length
    ? `${messageContent}${analysisContent}${followUpSuggestions}`
    : `
        <div class="umate-welcome">
          <div class="umate-welcome-orb"><img src="../icons/umate_logo.png" alt="" aria-hidden="true"></div>
          <p class="umate-welcome-greeting">${greeting}</p>
          <p class="umate-welcome-copy">Lade ein Arbeitsblatt hoch oder schreibe direkt eine Aufgabe. Ich helfe dir beim Lösen und passe bestehende Antworten auf Wunsch an.</p>
        </div>`;
  if (state.processing) {
    const status = state.retrying
      ? translateUMateText(getUMateRetryStatus(window.getAppLanguage?.()))
      : translateUMateText('uMate überlegt…');
    content += renderUMateStatusBubble(status, true);
  }
  else if (state.historyLoading || state.historyBusy) content += renderUMateStatusBubble('Chats werden geladen…');
  const guest = !(() => { try { getUMateAuth(); return true; } catch { return false; } })();
  const exhausted = !guest && isUMateQuotaExhausted();
  const overlay = guest
    ? `
      <div class="umate-glass-overlay" role="dialog" aria-modal="true" aria-label="${translateUMateText('uMate kostenlos starten')}">
        <div class="umate-glass-card">
          <div class="umate-glass-icon"><img src="../icons/umate_logo.png" alt="" aria-hidden="true"></div>
          <span class="umate-glass-kicker">${translateUMateText('Dein persönlicher KI-Lernpartner')}</span>
          <h3>${translateUMateText('Arbeitsblätter lösen. Texte verstehen. Mehr schaffen.')}</h3>
          <p>${translateUMateText('Arbeitsblätter in Sekunden lösen, Texte analysieren und Lernzettel erstellen – mit kostenlosen KI-Credits jeden Tag.')}</p>
          <button class="umate-glass-primary" type="button" onclick="openUMateLogin()">${translateUMateText('Jetzt kostenlos anmelden / einloggen')}</button>
          <button class="umate-glass-dismiss" type="button" onclick="closeUMate()">${translateUMateText('Später')}</button>
        </div>
      </div>`
    : exhausted && !state.exhaustedOverlayDismissed && state.quota.tier !== 'pro'
      ? `
      <div class="umate-glass-overlay" role="dialog" aria-modal="true" aria-label="${translateUMateText('uMate-Upgrade')}">
        <div class="umate-glass-card umate-upgrade-card">
          <div class="umate-glass-icon"><i data-lucide="crown" aria-hidden="true"></i></div>
          <span class="umate-glass-kicker">${translateUMateText('KI-Credit-Limit erreicht.')}</span>
          <h3>${translateUMateText('Jahresabo mit 12 Monaten Laufzeit · keine automatische Verlängerung')}</h3>
          <div class="umate-upgrade-plans">
            <button class="is-featured" type="button" onclick="openUMateUpgrade()"><span>${translateUMateText('Beliebteste Wahl')}</span><strong>${translateUMateText('uMate Plus')}</strong><span>${translateUMateText('Mehr KI-Credits täglich und wöchentlich')}</span><small>${translateUMateText('Entspannt durch den Schulalltag')}</small><b>${translateUMateText('4,95 € / Jahr')}</b></button>
            <button type="button" onclick="openUMateUpgrade()"><strong>${translateUMateText('uMate Pro')}</strong><span>${translateUMateText('Maximale KI-Credits täglich und wöchentlich')}</span><small>${translateUMateText('Lernen komplett ohne Limit-Stress')}</small><b>${translateUMateText('7,95 € / Jahr')}</b></button>
          </div>
          <p>${translateUMateText('Zahlung und Freischaltung werden manuell mit dem Support vereinbart.')} <a href="mailto:support.uwrite@gmail.com?subject=uMate%20Upgrade">support.uwrite@gmail.com</a>.</p>
          <button class="umate-glass-primary" type="button" onclick="openUMateUpgrade()">${translateUMateText('Tarifübersicht ansehen')}</button>
          <button class="umate-glass-dismiss" type="button" onclick="dismissUMateQuotaOverlay()">${translateUMateText('Später · Verlauf weiter lesen')}</button>
        </div>
      </div>`
      : exhausted && !state.exhaustedOverlayDismissed
        ? `
      <div class="umate-glass-overlay" role="dialog" aria-modal="true" aria-label="${window.getAppLanguage?.() === 'en' ? 'AI credit limit reached' : 'KI-Credit-Limit erreicht'}">
        <div class="umate-glass-card">
          <div class="umate-glass-icon"><img src="../icons/umate_logo.png" alt="" aria-hidden="true"></div>
          <h3>${translateUMateText('KI-Credit-Limit erreicht.')}</h3>
          <p>${window.getAppLanguage?.() === 'en'
            ? 'Your daily or weekly AI credit limit is used up. You can continue once that limit resets.'
            : 'Dein tägliches oder wöchentliches KI-Credit-Kontingent ist aufgebraucht. Sobald das betroffene Kontingent zurückgesetzt wird, kannst du weitermachen.'}</p>
          <button class="umate-glass-dismiss" type="button" onclick="dismissUMateQuotaOverlay()">${translateUMateText('Später · Verlauf weiter lesen')}</button>
        </div>
      </div>`
        : '';
  panel.innerHTML = `
    <header class="umate-chat-head">
      ${chatHeaderMarkup()}
    </header>
    <div class="umate-message-area">
      <div class="umate-message-list" id="umate-message-list">
        ${content}
      </div>
      <button class="umate-scroll-latest" id="umate-scroll-latest" type="button" aria-label="${translateUMateText('Neueste Nachricht')}" aria-hidden="true" tabindex="-1" inert>
        <i data-lucide="arrow-down" aria-hidden="true"></i>
      </button>
    </div>
    ${renderUMateChatBottom({ guest, exhausted })}
    ${overlay}`;
  let messageList = document.getElementById('umate-message-list');
  if (previousList && messageList) {
    messageList.replaceWith(previousList);
    messageList = previousList;
  }
  if (messageList) {
    messageList.innerHTML = content;
    messageList.dataset.chatId = targetChatId;
    umateScrollPositions.set(messageList, messageList.scrollTop);
  }
  let latestButton = document.getElementById('umate-scroll-latest');
  if (previousScrollButton && latestButton) {
    latestButton.replaceWith(previousScrollButton);
    latestButton = previousScrollButton;
  }
  const latestLabel = translateUMateText('Neueste Nachricht');
  if (latestButton) {
    latestButton.setAttribute('aria-label', latestLabel);
    latestButton.removeAttribute('title');
    latestButton.innerHTML = '<i data-lucide="arrow-down" aria-hidden="true"></i>';
    if (!latestButton.dataset.scrollBound) {
      latestButton.dataset.scrollBound = 'true';
      latestButton.addEventListener('click', scrollUMateToLatest);
      latestButton.addEventListener('blur', () => updateUMateScrollButton(latestButton));
    }
    updateUMateScrollButton(latestButton, !previousScrollButton);
    if (scrollButtonHadFocus && !state.autoScroll) {
      latestButton.focus({ preventScroll: true });
    }
  }
  if (messageList) {
    if (!messageList.dataset.scrollBound) {
      messageList.dataset.scrollBound = 'true';
      messageList.addEventListener('scroll', () => {
        const previousTop = umateScrollPositions.get(messageList) ?? messageList.scrollTop;
        const currentTop = messageList.scrollTop;
        state.autoScroll = updateUMateAutoScroll(state.autoScroll, messageList, previousTop);
        umateScrollPositions.set(messageList, currentTop);
        if (messageList.dataset.chatId) {
          rememberUMateChatScrollPosition(messageList.dataset.chatId, messageList);
        }
        if (Math.abs(currentTop - previousTop) > 0.1) cancelUMateScroll();
        updateUMateScrollButton();
      }, { passive: true });
    }
  }
  bindUMateViewportResize();
  bindUMateUpload();
  document.getElementById('umate-chat-input')?.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      sendUMateChat();
    }
  });
  document.getElementById('umate-chat-input')?.addEventListener('input', updateUMateSendButton);
  bindUMateImagePreview();
  bindUMateSuggestions();
  bindUMateTaskOffers();
  bindUMateResponseTransfer();
  bindUMateRetryButtons();
  bindUMateHistoryOutsideClick();
  updateAccountQuotaMeter();
  updateUMateSendButton();
  refreshIcons();
  const restoredScrollTop = savedChatPosition && messageList
    ? restoreUMateScrollPosition(savedChatPosition, messageList)
    : previousScrollTop;
  const restoredPositionAtLatest = savedChatPosition && messageList
    ? captureUMateScrollPosition({
        scrollHeight: messageList.scrollHeight,
        clientHeight: messageList.clientHeight,
        scrollTop: restoredScrollTop
      }).atLatest
    : false;
  const shouldFollowLatest = savedChatPosition
    ? savedChatPosition.atLatest || restoredPositionAtLatest
    : followLatest || !previousList || chatChanged;
  if (savedChatPosition) state.autoScroll = shouldFollowLatest;
  else if (chatChanged) state.autoScroll = true;
  scheduleUMateScroll(messageList, restoredScrollTop, shouldFollowLatest);
  requestAnimationFrame(() => {
    if (renderGeneration !== chatRenderGeneration) return;
    const input = document.getElementById('umate-chat-input');
    if (input && inputValue !== undefined) input.value = inputValue;
    if (input && inputShouldHaveFocus && !input.disabled) {
      input.focus({ preventScroll: true });
      if (Number.isInteger(selectionStart) && Number.isInteger(selectionEnd)) {
        input.setSelectionRange(selectionStart, selectionEnd);
      }
      state.restoreInputFocus = false;
    }
  });
}

function cancelUMateScroll() {
  if (!umateScrollFrame) return;
  window.cancelAnimationFrame(umateScrollFrame);
  umateScrollFrame = 0;
  umateScrollGeneration += 1;
}

function scheduleUMateScroll(list, previousScrollTop, followLatest) {
  if (!list) return;
  cancelUMateScroll();
  const generation = ++umateScrollGeneration;
  umateScrollFrame = window.requestAnimationFrame(() => {
    umateScrollFrame = 0;
    if (generation !== umateScrollGeneration || !list.isConnected) return;
    applyUMateScroll(list, previousScrollTop, followLatest);
  });
}

function applyUMateScroll(list, previousScrollTop, followLatest) {
  if (followLatest && state.autoScroll) {
    const distanceFromLatest = list.scrollHeight - list.clientHeight - list.scrollTop;
    if (distanceFromLatest > 1) {
      const previousBehavior = list.style.scrollBehavior;
      list.style.scrollBehavior = 'auto';
      list.scrollTop = list.scrollHeight;
      list.style.scrollBehavior = previousBehavior;
    }
  } else if (Math.abs(list.scrollTop - previousScrollTop) > 0.1) {
    const previousBehavior = list.style.scrollBehavior;
    list.style.scrollBehavior = 'auto';
    list.scrollTop = previousScrollTop;
    list.style.scrollBehavior = previousBehavior;
  }
  umateScrollPositions.set(list, list.scrollTop);
  if (list.dataset.chatId || state.activeChatId) {
    rememberUMateChatScrollPosition(list.dataset.chatId || state.activeChatId, list);
  }
  updateUMateScrollButton();
}

function bindUMateViewportResize() {
  if (umateViewportResizeBound) return;
  umateViewportResizeBound = true;
  const handleViewportResize = () => {
    const list = document.getElementById('umate-message-list');
    if (!list || !state.open) return;
    scheduleUMateScroll(list, list.scrollTop, state.autoScroll);
  };
  window.visualViewport?.addEventListener('resize', handleViewportResize, { passive: true });
  window.addEventListener('resize', handleViewportResize, { passive: true });
}

function scrollUMateToLatest() {
  const list = document.getElementById('umate-message-list');
  if (!list) return;
  state.autoScroll = true;
  updateUMateScrollButton();
  cancelUMateScroll();
  applyUMateScroll(list, list.scrollTop, true);
}

function updateUMateScrollButton(button = document.getElementById('umate-scroll-latest'), deferShow = false) {
  if (!button) return;
  const shouldShow = !state.autoScroll;
  if (shouldShow) {
    const show = () => {
      if (!button.isConnected || state.autoScroll) return;
      button.removeAttribute('inert');
      button.tabIndex = 0;
      button.setAttribute('aria-hidden', 'false');
      button.classList.add('is-visible');
    };
    if (deferShow) {
      window.requestAnimationFrame(show);
    } else {
      show();
    }
    return;
  }
  if (document.activeElement === button) button.blur();
  button.setAttribute('inert', '');
  button.tabIndex = -1;
  button.setAttribute('aria-hidden', 'true');
  button.classList.remove('is-visible');
}

function translateUMateText(text) {
  return window.translateAppText?.(text) || text;
}

function renderUMateStatusBubble(label, thinking = false) {
  return `<div class="umate-thinking-bubble${thinking ? ' is-thinking' : ''}" role="status">${thinking ? '<span class="umate-thinking-spinner" aria-hidden="true"></span>' : ''}<span>${escapeHtml(label)}</span></div>`;
}

function registerUMatePreviewFile(file) {
  const id = `umate-preview-${++previewFileIndex}`;
  const url = URL.createObjectURL(file);
  previewFilesById.set(id, file);
  uploadPreviewUrls.push(url);
  return { id, url };
}

function bindUMateImagePreview() {
  const dialog = document.getElementById('umate-image-preview');
  if (!dialog) return;
  if (!dialog.dataset.bound) {
    dialog.dataset.bound = 'true';
    dialog.addEventListener('click', event => {
      if (event.target === dialog) dialog.close();
    });
    dialog.querySelector('.umate-image-preview-close')?.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      if (activePreviewUrl) URL.revokeObjectURL(activePreviewUrl);
      activePreviewUrl = '';
      dialog.querySelector('img')?.removeAttribute('src');
      const pdf = dialog.querySelector('iframe');
      if (pdf) {
        pdf.removeAttribute('src');
        pdf.hidden = true;
      }
      const image = dialog.querySelector('img');
      if (image) image.hidden = false;
    });
  }
  chatPanel().querySelectorAll('[data-umate-preview]').forEach(button => {
    button.addEventListener('click', () => openUMateImagePreview(button.dataset.umatePreview));
  });
}

function openUMateImagePreview(id) {
  const file = previewFilesById.get(id);
  const dialog = document.getElementById('umate-image-preview');
  if (!file || !dialog) return;
  if (activePreviewUrl) URL.revokeObjectURL(activePreviewUrl);
  activePreviewUrl = URL.createObjectURL(file);
  const image = dialog.querySelector('img');
  const pdf = dialog.querySelector('iframe');
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    image.hidden = true;
    if (pdf) {
      pdf.hidden = false;
      pdf.src = activePreviewUrl;
    }
  } else {
    if (pdf) pdf.hidden = true;
    image.hidden = false;
    image.src = activePreviewUrl;
    image.alt = `Vorschau: ${file.name}`;
  }
  if (!dialog.open) dialog.showModal();
}

function bindUMateUpload() {
  const input = document.getElementById('umate-file-input');
  input?.addEventListener('change', () => {
    const files = Array.from(input.files || []);
    input.value = '';
    if (files.length) importUMateFiles(files);
  });
  const panel = chatPanel();
  if (panel && !panel.dataset.umateDropBound) {
    panel.dataset.umateDropBound = 'true';
    panel.addEventListener('dragover', event => {
      if (Array.from(event.dataTransfer?.types || []).includes('Files')) event.preventDefault();
    });
    panel.addEventListener('drop', event => {
      const files = Array.from(event.dataTransfer?.files || []);
      if (!files.length) return;
      event.preventDefault();
      importUMateFiles(files);
    });
  }
}

function triggerUMateUpload() {
  if (state.processing || state.submitting || state.activeRequest || state.historyBusy) return;
  if (state.uploads.length >= UMATE_MAX_FILES) {
    state.uploadError = `Du kannst höchstens ${UMATE_MAX_FILES} Dateien pro Chat hinzufügen.`;
    renderUMateChat();
    return;
  }
  document.getElementById('umate-file-input')?.click();
}

function isSupportedUMateFile(file) {
  return file.type === 'application/pdf' || file.type === 'image/jpeg' || file.type === 'image/png' ||
    /\.(pdf|jpe?g|png)$/i.test(file.name);
}

function importUMateMock(file) {
  importUMateFiles([file]);
}

function getUMateAuth() {
  let auth;
  try {
    auth = window.firebase?.auth?.();
  } catch {
    auth = null;
  }
  const user = auth?.currentUser;
  if (!user || typeof user.getIdToken !== 'function') {
    throw new Error('Bitte melde dich an, um uMate zu verwenden.');
  }
  return user;
}

function getUMateWelcomeGreeting() {
  if (state.historyLoading || state.historyBusy) return '';
  const language = window.getAppLanguage?.() === 'en' ? 'en' : 'de';
  if (!state.welcomeGreeting || state.welcomeGreetingLanguage !== language) {
    const greeting = selectUMateWelcomeGreeting(
      language,
      state.lastWelcomeGreetingByLanguage[language]
    );
    state.welcomeGreeting = greeting;
    state.welcomeGreetingLanguage = language;
    state.lastWelcomeGreetingByLanguage[language] = greeting;
  }
  return state.welcomeGreeting;
}

function updateQuotaFromResponse(quota, uid) {
  if (!quota) throw new Error('Der Worker hat keine Token-Kontingentdaten zurückgegeben.');
  const used = Number(quota.used);
  const limit = Number(quota.limit);
  if (!Number.isFinite(used) || !Number.isFinite(limit) || used < 0 || limit <= 0) {
    throw new Error('Der Worker hat ungültige Token-Kontingentdaten zurückgegeben.');
  }
  const visualUsed = Number(quota.visuals?.used);
  const visualLimit = Number(quota.visuals?.limit);
  const visuals = Number.isFinite(visualUsed) && Number.isFinite(visualLimit) &&
      visualUsed >= 0 && visualLimit > 0
    ? { used: visualUsed, limit: visualLimit, known: true }
    : { used: 0, limit: 0, known: false };
  const weeklyUsed = Number(quota.weekly?.used);
  const weeklyLimit = Number(quota.weekly?.limit);
  const weekly = Number.isFinite(weeklyUsed) && Number.isFinite(weeklyLimit) &&
      weeklyUsed >= 0 && weeklyLimit > 0
    ? { used: weeklyUsed, limit: weeklyLimit, known: true }
    : { used: 0, limit: 0, known: false };
  const tierExpiresAt = quota.tierExpiresAt == null
    ? null
    : Number.isFinite(Number(quota.tierExpiresAt)) ? Number(quota.tierExpiresAt) : null;
  state.quota = {
    used,
    limit,
    tier: normalizeUMateTier({ tier:quota.tier, limit, baseLimit:quota.baseLimit }),
    tierExpiresAt,
    baseLimit: Number.isFinite(Number(quota.baseLimit)) ? Number(quota.baseLimit) : limit,
    credits: Number.isFinite(Number(quota.credits)) ? Number(quota.credits) : 0,
    visuals,
    weekly,
    known: true
  };
  try {
    localStorage.setItem(HEADER_PLAN_CACHE_KEY, JSON.stringify({
      uid,
      tier: state.quota.tier,
      tierExpiresAt: state.quota.tierExpiresAt
    }));
  } catch (error) {
    console.warn('uMate: Der Tarif konnte nicht für den nächsten App-Start gespeichert werden.', error);
  }
  window.umateQuota = state.quota;
  state.quotaUserId = uid;
  state.quotaDay = getPacificDateKey();
  updateAccountQuotaMeter();
  if (state.open) renderUMateChat();
}

function isUMateQuotaExhausted() {
  return state.quota.known && (
    (state.quota.limit > 0 && state.quota.used >= state.quota.limit) ||
    (state.quota.weekly?.known && state.quota.weekly.used >= state.quota.weekly.limit)
  );
}

async function refreshUMateQuota(force = false) {
  let user;
  try {
    user = getUMateAuth();
  } catch {
    state.quota = { used: 0, limit: 0, known: false, visuals: { used: 0, limit: 0, known: false } };
    window.umateQuota = state.quota;
    state.quotaUserId = '';
    state.quotaDay = '';
    updateAccountQuotaMeter();
    if (state.open) renderUMateChat();
    return;
  }
  const pacificDay = getPacificDateKey();
  if (!force && state.quota.known && state.quotaUserId === user.uid && state.quotaDay === pacificDay) {
    updateAccountQuotaMeter();
    return;
  }
  if (quotaRequest?.uid === user.uid) return quotaRequest.promise;

  state.quota = { used: 0, limit: 0, known: false, visuals: { used: 0, limit: 0, known: false } };
  window.umateQuota = state.quota;
  state.quotaUserId = '';
  state.quotaDay = '';
  updateAccountQuotaMeter();
  if (state.open) renderUMateChat();

  const promise = Promise.resolve().then(async () => {
    try {
      const token = await user.getIdToken();
      const workerRoot = UMATE_WORKER_URL.replace(/\/+$/, '');
      const response = await fetch(`${workerRoot}/quota`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` }
      });
      let data;
      try {
        data = await response.json();
      } catch {
        throw new Error(`Die Kontingent-Antwort ist kein gültiges JSON (${response.status}).`);
      }
      if (!response.ok) {
        throw new Error(typeof data?.error === 'string' ? data.error : `Kontingent konnte nicht geladen werden (HTTP ${response.status}).`);
      }
      let currentUser;
      try { currentUser = getUMateAuth(); } catch { return; }
      if (currentUser.uid !== user.uid) return;
      await updateQuotaFromResponse(data?.quota, user.uid);
    } catch (error) {
      let currentUser;
      try { currentUser = getUMateAuth(); } catch {}
      if (!currentUser || currentUser.uid === user.uid) {
        state.quota = { used: 0, limit: 0, known: false, visuals: { used: 0, limit: 0, known: false } };
        window.umateQuota = state.quota;
        state.quotaUserId = '';
        state.quotaDay = '';
        updateAccountQuotaMeter();
        if (state.open) renderUMateChat();
      }
      console.warn('uMate: Das tägliche KI-Kontingent konnte nicht geladen werden.', error);
    } finally {
      if (quotaRequest?.promise === promise) quotaRequest = null;
    }
  });
  quotaRequest = { uid: user.uid, promise };
  return promise;
}

function getUMateConversationHistory() {
  return state.messages.filter(message =>
    !isUMateFailureMessage(message) && !(message.role === 'user' && message.status === 'failed')
  ).slice(-7, -1).map(message => ({
    role: message.role === 'mate' ? 'assistant' : 'user',
    text: String(message.text || '').slice(0, 600) ||
      ((message.attachments || []).length
        ? (window.getAppLanguage?.() === 'en' ? '[File attachment]' : '[Dateianhang]')
        : '')
  })).filter(message => message.text);
}

async function callUMateWorker({ file, message, chatFiles = [], history = [], followUp = false, request, part = 0 }) {
  const userMessage = state.messages.find(item => item.localId === request?.messageId);
  const background = userMessage?.backgroundRequest;
  if (!background?.uid || !background.createdAt) throw new Error('Die Hintergrundanfrage ist nicht vollständig gespeichert.');
  const language = window.getAppLanguage?.() === 'en' ? 'en' : 'de';
  let contentType;
  let body;
  if (file) {
    body = new FormData();
    body.append('file', file, file.name);
    body.append('userInstruction', message || '');
    body.append('language', language);
  } else if (chatFiles.length) {
    body = new FormData();
    body.append('mode', 'chat');
    body.append('message', message);
    body.append('followUp', String(followUp));
    body.append('language', language);
    body.append('c', state.context);
    body.append('history', JSON.stringify(history.slice(-6)));
    body.append('f', JSON.stringify(state.tasks.map(task => ({
      id: task.id,
      q: task.q,
      d: task.d,
      a: task.a
    }))));
    chatFiles.slice(0, UMATE_MAX_FILES).forEach(chatFile => body.append('files', chatFile, chatFile.name));
  } else {
    contentType = 'application/json';
    body = JSON.stringify({
      message,
      followUp,
      language,
      c: state.context,
      history: history.slice(-6),
      f: state.tasks.map(task => ({
        id: task.id,
        q: task.q,
        d: task.d,
        a: task.a
      }))
    });
  }
  let response;
  let data;
  let useLegacyWorker = Boolean(background.legacy);
  for (let attempt = 0; ; attempt += 1) {
    const getToken = async () => {
      const user = getUMateAuth();
      if (user.uid !== background.uid) throw new Error('Ein anderes Konto ist angemeldet.');
      return user.getIdToken();
    };
    let outcome;
    if (!useLegacyWorker) {
      outcome = await awaitUMateBackgroundResult({
        workerUrl: UMATE_WORKER_URL,
        requestId: `${request.id}_${part}_${attempt}`,
        createdAt: background.createdAt,
        body,
        contentType,
        getToken,
        onWait: error => {
          state.retrying = true;
          state.uploadError = error?.message === 'Ein anderes Konto ist angemeldet.' ||
            error?.message === 'Bitte melde dich an, um uMate zu verwenden.'
            ? 'Melde dich mit dem ursprünglichen Konto an, um die Anfrage fortzusetzen.'
            : 'Verbindung unterbrochen. uMate setzt die Anfrage automatisch fort.';
          if (state.open) renderUMateChat();
        }
      });
      if (outcome.status === 405) {
        useLegacyWorker = true;
      }
    }
    if (useLegacyWorker) {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), UMATE_WORKER_TIMEOUT_MS);
      try {
        const headers = { Authorization: `Bearer ${await getToken()}` };
        if (contentType) headers['Content-Type'] = contentType;
        const legacyResponse = await fetch(UMATE_WORKER_URL, { method: 'POST', headers, body, signal: controller.signal });
        outcome = { status: legacyResponse.status, result: await legacyResponse.json() };
      } catch (error) {
        if (error instanceof TypeError || error?.name === 'AbortError') {
          throw new Error('Die Verbindung wurde unterbrochen. Die Antwort konnte nicht wiederhergestellt werden.');
        }
        throw error;
      } finally {
        window.clearTimeout(timeout);
      }
    }
    response = { status: outcome.status, ok: outcome.status >= 200 && outcome.status < 300 };
    data = outcome.result;
    if (!data || typeof data !== 'object') {
      throw new Error(language === 'en'
        ? 'The worker returned an invalid response.'
        : 'Der Worker hat eine ungültige Antwort geliefert.');
    }
    if (!response.ok) {
      const errorMessage = typeof data.error === 'string' && data.error.trim()
        ? data.error
        : `uMate-Worker antwortete mit HTTP ${response.status}.`;
      if (data?.quota) await updateQuotaFromResponse(data.quota, background.uid);
      if (data.code === 'visual_quota_exceeded') await refreshUMateQuota(true);
      if (!['background_outcome_unknown', 'user_rate_limit'].includes(data.code) && attempt < 2 && isRetryableUMateError(response.status, errorMessage)) {
        state.retrying = true;
        if (state.open) renderUMateChat();
        await new Promise(resolve => window.setTimeout(resolve, 2000 * (2 ** attempt)));
        continue;
      }
      if (!['background_outcome_unknown', 'user_rate_limit'].includes(data.code) && isRetryableUMateError(response.status, errorMessage)) {
        throw new Error(translateUMateText(getUMateRetryFailure(language)));
      }
      throw Object.assign(new Error(errorMessage), { code: data.code || '' });
    }
    state.retrying = false;
    if (state.uploadError === 'Melde dich mit dem ursprünglichen Konto an, um die Anfrage fortzusetzen.' ||
        state.uploadError === 'Verbindung unterbrochen. uMate setzt die Anfrage automatisch fort.') {
      state.uploadError = '';
    }
    break;
  }
  if (!data?.quota) throw new Error('Der Worker hat keine Token-Kontingentdaten zurückgegeben.');
  await updateQuotaFromResponse(data.quota, background.uid);
  return data;
}

function createUMateTextToolRequestId() {
  const random = createUMateId().replace(/-/g, '');
  return `text_${Date.now().toString(36)}_${random}`.slice(0, 100);
}

async function callUMateTextTool({ mode, text, job }) {
  const normalizedMode = mode === 'analyse' ? 'analyze' : mode;
  if (!['analyze', 'humanize'].includes(normalizedMode)) {
    throw new Error('Dieser uMate-Textmodus wird nicht unterstützt.');
  }
  const user = getUMateAuth();
  const pending = job || {
    uid: user.uid,
    createdAt: Date.now(),
    id: createUMateTextToolRequestId(),
    language: window.getAppLanguage?.() === 'en' ? 'en' : 'de'
  };
  if (pending.uid !== user.uid) throw new Error('Ein anderes Konto ist angemeldet.');
  const language = pending.language;
  const body = JSON.stringify({
    mode: normalizedMode,
    text,
    language,
    requestId: pending.id
  });

  let response;
  let data;
  let useLegacyWorker = Boolean(pending.legacy);
  for (let attempt = 0; ; attempt += 1) {
    const getToken = async () => {
      const currentUser = getUMateAuth();
      if (currentUser.uid !== pending.uid) throw new Error('Ein anderes Konto ist angemeldet.');
      return currentUser.getIdToken();
    };
    let outcome;
    if (!useLegacyWorker) {
      outcome = await awaitUMateBackgroundResult({
        workerUrl: UMATE_WORKER_URL,
        requestId: `${pending.id}_${attempt}`,
        createdAt: pending.createdAt,
        body,
        contentType: 'application/json',
        getToken
      });
      if (outcome.status === 405) {
        useLegacyWorker = true;
      }
    }
    if (useLegacyWorker) {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), UMATE_WORKER_TIMEOUT_MS);
      try {
        const legacyResponse = await fetch(UMATE_WORKER_URL, {
          method: 'POST',
          headers: { Authorization: `Bearer ${await getToken()}`, 'Content-Type': 'application/json' },
          body,
          signal: controller.signal
        });
        outcome = { status: legacyResponse.status, result: await legacyResponse.json() };
      } catch (error) {
        if (error instanceof TypeError || error?.name === 'AbortError') {
          throw new Error(language === 'en'
            ? 'The connection was interrupted. The response could not be recovered.'
            : 'Die Verbindung wurde unterbrochen. Die Antwort konnte nicht wiederhergestellt werden.');
        }
        throw error;
      } finally {
        window.clearTimeout(timeout);
      }
    }
    response = { status: outcome.status, ok: outcome.status >= 200 && outcome.status < 300 };
    data = outcome.result;

    if (!data || typeof data !== 'object') {
      throw new Error(language === 'en'
        ? 'The worker returned an invalid response.'
        : 'Der Worker hat eine ungültige Antwort geliefert.');
    }
    if (!response.ok) {
      const errorMessage = typeof data.error === 'string' && data.error.trim()
        ? data.error
        : `uMate-Worker antwortete mit HTTP ${response.status}.`;
      if (data?.quota && window.firebase?.auth?.().currentUser?.uid === pending.uid) {
        await updateQuotaFromResponse(data.quota, pending.uid);
      }
      if (data.code !== 'background_outcome_unknown' && attempt < 2 && isRetryableUMateError(response.status, errorMessage)) {
        await new Promise(resolve => window.setTimeout(resolve, 2000 * (2 ** attempt)));
        continue;
      }
      if (data.code !== 'background_outcome_unknown' && isRetryableUMateError(response.status, errorMessage)) {
        throw new Error(translateUMateText(getUMateRetryFailure(language)));
      }
      throw new Error(errorMessage);
    }
    break;
  }

  if (!data?.quota) throw new Error('Der Worker hat keine Token-Kontingentdaten zurückgegeben.');
  if (window.firebase?.auth?.().currentUser?.uid === pending.uid) {
    await updateQuotaFromResponse(data.quota, pending.uid);
  }
  return data;
}

function validateScanTasks(tasks) {
  if (!Array.isArray(tasks)) throw new Error('Der Worker hat keine gültige Aufgabenliste zurückgegeben.');
  return tasks.map(task => {
    if (!task || !Number.isFinite(Number(task.id)) || typeof task.q !== 'string' ||
        typeof task.a !== 'string' || !['w', 'n'].includes(task.d)) {
      throw new Error('Der Worker hat eine Aufgabe mit ungültigen Feldern zurückgegeben.');
    }
    return { ...task, id: Number(task.id) };
  });
}

function validateBox(box) {
  if (!Array.isArray(box) || box.length !== 4 ||
      !box.every(value => Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 1000)) {
    return false;
  }
  const [top, left, bottom, right] = box.map(Number);
  return bottom > top && right > left;
}

async function loadPdfJs() {
  if (!window.pdfjsLib) {
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
      script.onload = resolve;
      script.onerror = () => reject(new Error('PDF.js konnte nicht geladen werden; PDF-Seiten können nicht angezeigt werden.'));
      document.head.appendChild(script);
    });
  }
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  return window.pdfjsLib;
}

function canvasIsTransparent(canvas) {
  const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  for (let index = 3; index < pixels.length; index += 4) {
    if (pixels[index] !== 0) return false;
  }
  return true;
}

function isEmptyStartPage(page) {
  if (!page || page.lbl.textContent.trim() !== 'Seite 1') return false;
  try {
    if (!canvasIsTransparent(page.inkCv) || !canvasIsTransparent(page.uiCv)) return false;
    const actual = page.bgCtx.getImageData(0, 0, page.bgCv.width, page.bgCv.height).data;
    const styles = [...new Set([window.currentLin, 'gn-lined', 'grid', 'dot', 'blank', 'ruled', 'gn-notepad'].filter(Boolean))];
    for (const style of styles) {
      const reference = document.createElement('canvas');
      reference.width = page.bgCv.width;
      reference.height = page.bgCv.height;
      const context = reference.getContext('2d');
      window.drawLin(context, reference.width, reference.height, style);
      const expected = context.getImageData(0, 0, reference.width, reference.height).data;
      let matches = true;
      for (let index = 0; index < actual.length; index++) {
        if (Math.abs(actual[index] - expected[index]) > 1) {
          matches = false;
          break;
        }
      }
      if (matches) return true;
    }
  } catch (error) {
    console.warn('uMate: Leere Startseite konnte nicht sicher geprüft werden.', error);
  }
  return false;
}

function addWorksheetPage(label) {
  window.flushPendingPreviewNow?.();
  window.engine?.invalidateRenderedInk();
  const firstPageIsEmpty = isEmptyStartPage(window.pagesData[0]);
  const pageIndex = firstPageIsEmpty ? 0 : window.pagesData.length;
  if (!firstPageIsEmpty) window.ensurePages(pageIndex + 1);
  const page = window.pagesData[pageIndex];
  page.bgCtx.fillStyle = '#fff';
  page.bgCtx.fillRect(0, 0, page.bgCv.width, page.bgCv.height);
  page.inkCtx.clearRect(0, 0, page.inkCv.width, page.inkCv.height);
  page.uiCv.getContext('2d').clearRect(0, 0, page.uiCv.width, page.uiCv.height);
  page.lbl.textContent = label;
  return pageIndex;
}

async function addUploadedFilePages(file) {
  const pageWidth = window.PAGE_W || 607;
  const pageHeight = window.PAGE_H || 784;
  const sources = [];
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    const pdfjs = await loadPdfJs();
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const pdfPage = await pdf.getPage(pageNumber);
      const baseViewport = pdfPage.getViewport({ scale: 1 });
      const scale = Math.min(pageWidth / baseViewport.width, pageHeight / baseViewport.height);
      const viewport = pdfPage.getViewport({ scale });
      const pageIndex = addWorksheetPage(`${file.name} · ${pageNumber}`);
      const target = window.pagesData[pageIndex];
      const offsetX = (pageWidth - viewport.width) / 2;
      const offsetY = (pageHeight - viewport.height) / 2;
      await pdfPage.render({
        canvasContext: target.bgCtx,
        viewport,
        transform: [1, 0, 0, 1, offsetX, offsetY]
      }).promise;
      sources.push({ pageIndex, width: baseViewport.width, height: baseViewport.height, scale, offsetX, offsetY });
    }
    return sources;
  }

  const bitmap = await decodeImageBlob(file);
  const sourceWidth = bitmap.width;
  const sourceHeight = bitmap.height;
  const scale = Math.min(pageWidth / bitmap.width, pageHeight / bitmap.height);
  const width = bitmap.width * scale;
  const height = bitmap.height * scale;
  const offsetX = (pageWidth - width) / 2;
  const offsetY = (pageHeight - height) / 2;
  const pageIndex = addWorksheetPage(file.name);
  window.pagesData[pageIndex].bgCtx.drawImage(bitmap.image, offsetX, offsetY, width, height);
  bitmap.close();
  sources.push({ pageIndex, width: sourceWidth, height: sourceHeight, scale, offsetX, offsetY });
  return sources;
}

function taskBounds(task, source) {
  if (!validateBox(task.b)) return null;
  const [top, left, bottom, right] = task.b.map(Number);
  return {
    x: source.offsetX + left / 1000 * source.width * source.scale,
    y: source.offsetY + top / 1000 * source.height * source.scale,
    width: (right - left) / 1000 * source.width * source.scale,
    height: (bottom - top) / 1000 * source.height * source.scale,
    verticalAlign: 'middle'
  };
}

function paperStyleForTask(style) {
  return ({ lined: 'gn-lined', grid: 'grid', dotted: 'dot', blank: 'blank' })[style] || 'gn-lined';
}

function notebookTaskText(task) {
  const question = String(task.q || '').trim();
  const answer = String(task.a || '').trim();
  return question && answer && question !== answer ? `${question}\n${answer}` : answer || question;
}

function estimateNotebookTaskHeight(task, width, maxHeight) {
  const text = notebookTaskText(task);
  const charactersPerLine = Math.max(18, Math.floor(width / 20));
  const lines = text.split('\n').reduce((total, paragraph) =>
    total + Math.max(1, Math.ceil(paragraph.length / charactersPerLine)), 0
  );
  return Math.min(maxHeight, Math.max(108, lines * 30 + 24));
}

function addNotebookTaskPages(tasks) {
  const groups = new Map();
  for (const task of tasks) {
    const style = resolveUMatePaperStyle(task.p, window.isPaperTemplateAuto?.() !== false, window.currentLin);
    task.p = style;
    if (!groups.has(style)) groups.set(style, []);
    groups.get(style).push(task);
  }

  const pageWidth = window.PAGE_W || 607;
  const pageHeight = window.PAGE_H || 784;
  const boxX = 68;
  const boxY = 58;
  const boxWidth = pageWidth - 128;
  const bottom = pageHeight - 58;
  const gap = 12;
  const maxBoxHeight = bottom - boxY;
  const pagesToRender = new Set();

  for (const [style, groupedTasks] of groups) {
    let pageIndex = -1;
    let y = boxY;
    const existingTasks = state.tasks.filter(task =>
      task.d === 'n' &&
      !tasks.includes(task) &&
      (['lined', 'grid', 'dotted', 'blank'].includes(task.p) ? task.p : 'lined') === style &&
      Number.isInteger(task.notebookPageIndex)
    );
    if (existingTasks.length) {
      pageIndex = Math.max(...existingTasks.map(task => task.notebookPageIndex));
      const currentPageTasks = existingTasks.filter(task => task.notebookPageIndex === pageIndex);
      pagesToRender.add(pageIndex);
      y = currentPageTasks.reduce((lowest, task) => {
        const box = task.notebookAnswerBox;
        return Math.max(lowest, box ? box.y + box.height : bottom);
      }, boxY) + gap;
    }
    for (const task of groupedTasks) {
      const height = estimateNotebookTaskHeight(task, boxWidth, maxBoxHeight);
      if (pageIndex < 0 || y + height > bottom) {
        pageIndex = addWorksheetPage('Heftseite');
        const page = window.pagesData[pageIndex];
        window.drawLin(page.bgCtx, page.bgCv.width, page.bgCv.height, paperStyleForTask(style));
        y = boxY;
      }

      const boxHeight = Math.min(height, bottom - y);
      task.notebookPageIndex = pageIndex;
      task.pageIndex = pageIndex;
      task.notebookAnswerBox = {
        x: boxX,
        y,
        width: boxWidth,
        height: boxHeight,
        verticalAlign: 'middle'
      };
      pagesToRender.add(pageIndex);
      y += boxHeight + gap;
    }
  }

  for (const pageIndex of pagesToRender) renderNotebookPageAnswers(pageIndex);
}

function renderNotebookPageAnswers(pageIndex) {
  window.flushPendingPreviewNow?.();
  const page = window.pagesData?.[pageIndex];
  if (!page) return;
  window.engine?.invalidateRenderedInk();
  page.inkCtx.clearRect(0, 0, page.inkCv.width, page.inkCv.height);
  const pageTasks = state.tasks.filter(item => item.d === 'n' && item.notebookPageIndex === pageIndex);
  page.lbl.textContent = pageTasks.length === 1
    ? `${pageTasks[0].q || 'Aufgabe'} · Heftseite`
    : pageTasks.length
      ? `${pageTasks.length} Aufgaben · Heftseite`
      : `Seite ${pageIndex + 1}`;
  for (const task of pageTasks) {
    const text = notebookTaskText(task);
    if (!text) continue;
    if (typeof window.engine?.renderInBox !== 'function') throw new Error('Der Handschrift-Renderer ist nicht verfügbar.');
    const box = task.notebookAnswerBox || {
      x: 68,
      y: 58,
      width: page.inkCv.width - 128,
      height: page.inkCv.height - 110,
      verticalAlign: 'middle'
    };
    const missing = window.engine.renderInBox(text, page.inkCtx, box);
    if (missing?.length) state.uploadError = `Im Handschriftprofil fehlen Zeichen: ${missing.slice(0, 8).join(' ')}${missing.length > 8 ? ' …' : ''}`;
  }
}

function renderNotebookAnswer(task) {
  renderNotebookPageAnswers(task.notebookPageIndex);
}

function redrawNotebookAnswers(extraPageIndexes = []) {
  const pagesToRender = new Set(extraPageIndexes);
  for (const task of state.tasks.filter(item => item.d === 'n')) {
    if (Number.isInteger(task.notebookPageIndex)) pagesToRender.add(task.notebookPageIndex);
  }
  for (const pageIndex of pagesToRender) renderNotebookPageAnswers(pageIndex);
}

function createScanTask(task, sources) {
  const sourceIndex = Number.isInteger(Number(task.l))
    ? Math.max(0, Math.min(sources.length - 1, Number(task.l) - 1))
    : 0;
  const source = sources[sourceIndex] || sources[0];
  const entry = {
    ...task,
    q: task.q,
    a: task.a,
    title: task.q,
    placement: task.d === 'w' ? 'Arbeitsblatt' : 'Heftseite'
  };
  if (task.d === 'w' && source) {
    entry.worksheetPageIndex = source.pageIndex;
    entry.pageIndex = source.pageIndex;
    entry.source = source;
  }
  return entry;
}

function redrawWorksheetAnswers() {
  window.flushPendingPreviewNow?.();
  window.engine?.invalidateRenderedInk();
  const pages = window.pagesData || [];
  for (let index = 0; index < pages.length; index++) {
    const page = pages[index];
    if (state.tasks.some(task => task.source && task.worksheetPageIndex === index)) {
      page.inkCtx.clearRect(0, 0, page.inkCv.width, page.inkCv.height);
    }
  }
  for (const task of state.tasks.filter(item => item.d === 'w')) {
    const page = pages[task.worksheetPageIndex];
    if (!page || !task.source || !task.a) continue;
    const box = taskBounds(task, task.source);
    if (box) {
      if (typeof window.engine?.renderInBox !== 'function') throw new Error('Der Handschrift-Renderer ist nicht verfügbar.');
      const missing = window.engine.renderInBox(task.a, page.inkCtx, box);
      if (missing?.length) state.uploadError = `Im Handschriftprofil fehlen Zeichen: ${missing.slice(0, 8).join(' ')}${missing.length > 8 ? ' …' : ''}`;
    }
  }
}

function countFillableAnswers() {
  const answered = state.tasks.filter(task => typeof task.a === 'string' && task.a.trim());
  const fillable = answered.filter(task => {
    if (task.d === 'w') {
      return Boolean(task.source && validateBox(task.b) && window.pagesData?.[task.worksheetPageIndex]);
    }
    return task.d === 'n' && Number.isInteger(task.notebookPageIndex) && Boolean(window.pagesData?.[task.notebookPageIndex]);
  });
  return { answered: answered.length, fillable: fillable.length };
}

async function fillUMateAnswers(commandText = '', allowSubmitting = false) {
  if (state.processing || (state.submitting && !allowSubmitting) || state.activeRequest || state.historyBusy) return;
  try {
    await ensureChatHistory();
  } catch (error) {
    state.uploadError = `Chatverlauf konnte nicht geladen werden: ${error.message}`;
    renderUMateChat();
    return;
  }
  state.uploadError = '';
  if (commandText) appendUMateMessage({ role: 'user', text: commandText, stateSnapshot: captureUMateStateSnapshot() });
  updateAutoChatTitle();
  const counts = countFillableAnswers();
  if (!counts.answered) {
    state.filled = false;
    appendUMateMessage({ role: 'mate', text: 'Es gibt noch keine Antworten, die ich in Handschrift eintragen kann.' });
  } else {
    try {
      redrawWorksheetAnswers();
      redrawNotebookAnswers();
      const renderWarning = state.uploadError;
      state.filled = counts.fillable === counts.answered && !renderWarning;
      const partial = counts.fillable < counts.answered;
      appendUMateMessage({
        role: 'mate',
        text: partial
          ? `Ich habe ${counts.fillable} von ${counts.answered} Antworten eingetragen. Für einige Antworten fehlen noch Seiten oder Koordinaten.`
          : renderWarning
            ? `Ich habe die Antworten eingetragen, aber einige Zeichen fehlen im Handschriftprofil: ${renderWarning}`
            : 'Ich habe das Arbeitsblatt und deine Heftseiten jetzt in deiner Handschrift ausgefüllt.'
      });
    } catch (error) {
      state.filled = false;
      state.uploadError = error.message || 'Die Handschrift konnte nicht vollständig eingetragen werden.';
      appendUMateMessage({ role: 'mate', status: 'failed', text: `Das lokale Ausfüllen ist fehlgeschlagen: ${state.uploadError}` });
      console.error('uMate: Antworten konnten nicht lokal eingetragen werden.', error);
    }
  }
  renderUMateChat();
  try {
    await saveActiveChat(true);
  } catch (error) {
    state.uploadError = 'Chat und ausgefüllte Seiten konnten nicht lokal gespeichert werden.';
    console.error('uMate: Ausgefüllter Chat konnte nicht gespeichert werden.', error);
    renderUMateChat();
  }
}

async function scanUMateUploads(files, userInstruction = '', request = state.activeRequest) {
  state.processing = true;
  renderUMateChat({ followLatest: true });
  try {
    await ensureChatHistory();
    if (request && !isCurrentUMateRequest(request)) {
      throw new Error('Die Datei-Antwort gehört nicht mehr zur aktiven Chatnachricht.');
    }
    const userMessage = state.messages.find(message => message.localId === request?.messageId);
    const background = userMessage?.backgroundRequest;
    if (!background || !files.length || files.some(file => !file)) {
      throw new Error('Die gespeicherten Dateianhänge sind nicht vollständig verfügbar.');
    }
    for (let index = background.nextFile || 0; index < files.length; index += 1) {
      const file = files[index];
      const data = await callUMateWorker({ file, message: userInstruction, request, part: index });
      if (request && !isCurrentUMateRequest(request)) {
        throw new Error('Die Datei-Antwort gehört nicht mehr zur aktiven Chatnachricht.');
      }
      if (typeof data.c !== 'string') throw new Error('Der Worker hat keinen gültigen Blattkontext zurückgegeben.');
      const scanTasks = validateScanTasks(data.f);
      const needsWorksheetPage = scanTasks.some(task => task.d === 'w');
      const sources = needsWorksheetPage ? await addUploadedFilePages(file) : [];
      state.context = [state.context, data.c].filter(Boolean).join('\n\n');
      const newTasks = scanTasks.map(task => {
        const entry = createScanTask(task, sources);
        entry.localId = createUMateId();
        if (task.d === 'w' && !validateBox(task.b)) {
          state.uploadError = 'Einige Arbeitsblattantworten konnten wegen fehlender Koordinaten nicht direkt eingetragen werden.';
        }
        return entry;
      });
      state.tasks.push(...newTasks);
      addNotebookTaskPages(newTasks.filter(task => task.d === 'n'));
      updateAutoChatTitle();
      state.filled = false;
      redrawWorksheetAnswers();
      const noWorksheetDetected = /^(?:kein arbeitsblatt erkannt|no worksheet detected)\b/i
        .test(String(data.c || '').trim());
      const scanSummary = scanTasks.length
        ? 'Die erkannten Aufgaben wurden zur Aufgabenübersicht hinzugefügt.'
        : noWorksheetDetected
          ? 'Kein Arbeitsblatt erkannt.'
          : 'Das Arbeitsblatt wurde erkannt, aber ich konnte keine Aufgaben extrahieren. Bitte lade ein schärferes Bild oder die Seiten einzeln hoch.';
      const scanReplyMessage = appendUMateMessage({
        role: 'mate',
        text: [
          typeof data.reply === 'string' ? data.reply.trim() : '',
          scanSummary
        ].filter(Boolean).join('\n'),
        suggestions: normalizeUMateSuggestions(data.suggestions),
        requestId: request?.id || '',
        replyToId: request?.messageId || ''
      });
      scanReplyMessage.analysisTaskIds = newTasks.map(task => task.localId);
      if (scanTasks.length) state.tasksOpen = true;
      background.nextFile = index + 1;
      await saveActiveChat(true);
    }
    if (request && isCurrentUMateRequest(request)) {
      const userMessage = state.messages.find(message => message.localId === request.messageId);
      if (userMessage) userMessage.status = 'complete';
    }
  } catch (error) {
    const requestIsCurrent = !request || isCurrentUMateRequest(request);
    const errorMessage = error.message || 'Die Datei konnte nicht verarbeitet werden.';
    if (requestIsCurrent) state.uploadError = error?.code === 'user_rate_limit' ? '' : errorMessage;
    if (request && isCurrentUMateRequest(request)) {
      markUMateRequestFailed(request, `Datei konnte nicht verarbeitet werden: ${errorMessage}`, error);
    } else if (!request) {
      appendUMateMessage({ role: 'mate', status: 'failed', text: `Fehler beim Verarbeiten: ${state.uploadError}` });
    } else {
      console.error('uMate: Eine verspätete Datei-Antwort gehört nicht mehr zum aktiven Chat.', error);
      try {
        await persistUMateRequestFailure(
          request,
          'Die Datei-Antwort traf verspätet ein und konnte nicht sicher angezeigt werden. Bitte sende die Anfrage erneut.'
        );
      } catch (saveError) {
        console.error('uMate: Verspäteter Datei-Fehler konnte dem ursprünglichen Chat nicht hinzugefügt werden.', saveError);
      }
    }
    console.error('uMate: Datei-Scan fehlgeschlagen.', error);
  } finally {
    if (!request || isCurrentUMateRequest(request)) {
      state.retrying = false;
      window.jumpToPage?.(Math.max(0, (window.pagesData?.length || 1) - 1));
      try {
        await saveActiveChat(true);
      } catch (error) {
        console.error('uMate: Chat und Arbeitsblatt konnten nicht gespeichert werden.', error);
        state.uploadError = 'Chat und Arbeitsblatt konnten nicht lokal gespeichert werden.';
      }
      state.processing = false;
      if (isCurrentUMateRequest(request)) state.activeRequest = null;
    } else if (state.activeRequest?.id === request.id) {
      state.processing = false;
      state.activeRequest = null;
    }
    renderUMateChat({ followLatest: true });
  }
}

function resumePendingUMateRequest() {
  if (state.processing || state.submitting || state.activeRequest || state.historyBusy || state.historyLoading) return;
  const message = state.messages.find(item => item.role === 'user' && item.status === 'pending' && item.backgroundRequest?.uid);
  if (!message) return;
  const request = { id: message.requestId || message.localId, chatId: state.activeChatId, messageId: message.localId };
  state.activeRequest = request;
  const pending = message.backgroundRequest.kind === 'scan'
    ? scanUMateUploads((message.attachments || []).map(attachment => attachment.file), message.text, request)
    : sendUMateText(message.text, {
      messageAdded: true,
      requestId: request.id,
      replyToId: request.messageId,
      followUp: Boolean(message.followUp)
    });
  pending.catch(error => {
    console.error('uMate: Hintergrundanfrage konnte nicht wiederaufgenommen werden.', error);
    state.uploadError = `Die Anfrage konnte nicht wiederaufgenommen werden: ${error.message}`;
    if (isCurrentUMateRequest(request)) state.activeRequest = null;
    state.processing = false;
    renderUMateChat();
  });
}

async function importUMateFiles(files) {
  if (state.processing || state.submitting || state.activeRequest || state.historyBusy) return;
  try {
    await ensureChatHistory();
  } catch (error) {
    state.uploadError = `Chatverlauf konnte nicht geladen werden: ${error.message}`;
    renderUMateChat();
    return;
  }
  if (!files.length) return;

  const supported = files.filter(isSupportedUMateFile);
  const rejectedCount = files.length - supported.length;
  const remaining = Math.max(0, UMATE_MAX_FILES - state.uploads.length);
  const accepted = supported.slice(0, remaining);
  const errors = [];
  if (rejectedCount) errors.push('Nur PDF-, JPG- und PNG-Dateien werden unterstützt.');
  if (supported.length > remaining) errors.push(`Pro Chat sind höchstens ${UMATE_MAX_FILES} Dateien möglich.`);
  state.uploadError = errors.join(' ');

  if (!accepted.length) {
    renderUMateChat();
    return;
  }

  state.uploads.push(...accepted);
  state.pendingUploads.push(...accepted);
  state.imported = true;
  if (!state.title || state.title === 'Neuer Chat') state.title = accepted[0].name.replace(/\.[^/.]+$/, '') || 'Arbeitsblatt';
  renderUMateChat();
  saveActiveChat(false).catch(error => {
    console.error('uMate: Ausgewählte Dateien konnten nicht lokal gespeichert werden.', error);
    state.uploadError = 'Die Dateivorschau konnte nicht lokal gespeichert werden.';
    renderUMateChat();
  });
}

function renderUMateAnalysisCard(tasks = state.tasks) {
  const worksheetTasks = tasks.filter(task => task.d === 'w').length;
  const notebookTasks = tasks.length - worksheetTasks;
  const notebookPages = new Set(tasks.filter(task => task.d === 'n').map(task => task.notebookPageIndex)).size;
  return `
    <div class="umate-message">
      <div class="umate-message-bubble">
        <p><strong>${worksheetTasks ? 'Arbeitsblatt & Heft' : 'Aufgabenübersicht'}</strong></p>
        <div class="umate-summary">
          <div><strong>${worksheetTasks}</strong><span>Aufgaben auf dem Blatt</span></div>
          <div><strong>${notebookTasks}</strong><span>Aufgaben fürs Heft</span></div>
          <div><strong>${notebookPages}</strong><span>Heftseiten</span></div>
        </div>
        ${renderUMateTaskOverview(tasks)}
      </div>
    </div>`;
}

function renderUMateTaskOverview(tasks = state.tasks) {
  return `
    <div class="umate-task-overview ${state.tasksOpen ? 'open' : ''}">
      <button class="umate-task-overview-head" type="button" onclick="toggleUMateTasks()"><span>Aufgaben und Antworten</span><i data-lucide="chevron-down"></i></button>
      <div class="umate-task-list">${tasks.map(renderUMateTaskCard).join('')}</div>
    </div>`;
}

function renderUMateTaskCard(task) {
  const taskKey = task.localId || task.id;
  const isEnglish = window.getAppLanguage?.() === 'en';
  return `
    <div class="umate-task-card" data-task-id="${escapeHtml(taskKey)}">
      <div class="umate-task-card-row">
        <button class="umate-icon-button umate-task-location" type="button" onclick="focusUMateTask('${escapeHtml(taskKey)}')" title="Aufgabe in der Seite zeigen" aria-label="Aufgabe in der Seite zeigen"><i data-lucide="map-pin"></i></button>
        <span class="umate-task-card-name">${escapeHtml(task.title || task.q)} · ${task.d === 'w' ? 'Arbeitsblatt' : 'Heftseite'}</span>
        ${task.d === 'n' ? `<button class="umate-icon-button umate-task-remove" type="button" onclick="removeUMateNotebookTask('${escapeHtml(taskKey)}')" title="${isEnglish ? 'Remove from notebook' : 'Aus dem Heft entfernen'}" aria-label="${isEnglish ? 'Remove from notebook' : 'Aus dem Heft entfernen'}"><i data-lucide="trash-2"></i></button>` : ''}
      </div>
      <textarea class="umate-task-answer" oninput="changeUMateTaskAnswer('${escapeHtml(taskKey)}',this.value)" aria-label="Antwort für ${escapeHtml(task.title || task.q)}">${escapeHtml(task.a || '')}</textarea>
    </div>`;
}

function renderUMateSuggestions(value) {
  const suggestions = normalizeUMateSuggestions(value);
  if (!suggestions.length) return '';
  return `
    <div class="umate-message umate-followup-message">
      <div class="umate-message-bubble">
        <div class="umate-suggestions" aria-label="Vorschläge">        ${suggestions.map(suggestion => `<button class="umate-suggestion" type="button" data-umate-suggestion ${state.processing || state.submitting || state.activeRequest || state.historyBusy ? 'disabled' : ''}>${escapeHtml(suggestion)}</button>`).join('')}</div>
      </div>
    </div>`;
}

function renderUMateTaskOffers(messageId, message) {
  if (isUMateFailureMessage(message)) return '';
  const isEnglish = window.getAppLanguage?.() === 'en';
  const disabled = state.processing || state.submitting || state.activeRequest || state.historyBusy;
  const notebookOffers = (Array.isArray(message.notebookOffers) ? message.notebookOffers : [])
    .map((offer, index) => ({ offer, index }))
    .filter(({ offer }) => !message.followUp || offer.aiSelected || offer.imported)
    .map(({ offer, index }) => {
      const details = offer.compact ? '' : `
        <strong>${escapeHtml(offer.q || (isEnglish ? 'Task' : 'Aufgabe'))}</strong>
        <div class="umate-task-offer-answer">${escapeHtml(offer.a || '')}</div>`;
      return `
        <div class="umate-task-offer${offer.compact ? ' is-compact' : ''}">
         ${details}
         <button class="umate-task-offer-button" type="button" data-umate-add-task-message="${escapeHtml(messageId)}" data-umate-offer-index="${index}" ${disabled || offer.imported ? 'disabled' : ''}>
           ${offer.imported ? (isEnglish ? 'Added to notebook' : 'Ins Heft übernommen') : (isEnglish ? 'Add to notebook' : 'Ins Heft übernehmen')}
         </button>
        </div>`;
    }).join('');
  const updateOffers = (Array.isArray(message.taskUpdateOffers) ? message.taskUpdateOffers : []).map((offer, index) => {
    const label = offer.applied
     ? (isEnglish ? 'Change applied' : 'Änderung übernommen')
     : offer.unavailable
       ? (isEnglish ? 'Task no longer exists' : 'Aufgabe nicht mehr vorhanden')
       : offer.d === 'n' && offer.fromD !== 'n'
         ? (isEnglish ? 'Move to notebook' : 'Ins Heft übernehmen')
         : offer.d === 'n'
           ? (isEnglish ? 'Update notebook answer' : 'Antwort im Heft aktualisieren')
           : (isEnglish ? 'Apply answer change' : 'Antwortänderung übernehmen');
    return `
     <div class="umate-task-offer">
       <strong>${escapeHtml(offer.title || offer.q || (isEnglish ? 'Task answer' : 'Aufgaben-Antwort'))}</strong>
       <div class="umate-task-offer-answer">${escapeHtml(offer.a || '')}</div>
       <button class="umate-task-offer-button" type="button" data-umate-apply-update-message="${escapeHtml(messageId)}" data-umate-offer-index="${index}" ${disabled || offer.applied || offer.unavailable ? 'disabled' : ''}>${label}</button>
     </div>`;
  }).join('');
  return notebookOffers || updateOffers
    ? `<div class="umate-task-offers">${notebookOffers}${updateOffers}</div>`
    : '';
}

function renderUMateMessage(message) {
  const messageId = message.localId || (message.localId = createUMateId());
  const isFailure = isUMateFailureMessage(message);
  const isRateLimit = isFailure && message.errorCode === 'user_rate_limit';
  const isEditing = state.editingMessageId === messageId;
  let tier = '';
  if (isRateLimit && state.quota?.known && state.quotaUserId) {
    try {
      if (getUMateAuth().uid === state.quotaUserId) tier = normalizeUMateTier(state.quota);
    } catch {
      // An unavailable account cannot be offered a plan-specific upgrade.
    }
  }
  const upgradeText = tier === 'free'
    ? translateUMateText('Mit Plus oder Pro kannst du mehr Nachrichten pro Minute senden.')
    : tier === 'plus'
      ? translateUMateText('Mit Pro kannst du mehr Nachrichten pro Minute senden.')
      : '';
  const displayText = isRateLimit
    ? translateUMateText('Du hast gerade viele Nachrichten gesendet. Gleich kannst du es erneut versuchen.')
    : message.text || '';
  const attachments = (message.attachments || []).map(attachment => {
    const file = attachment?.file instanceof Blob ? attachment.file : attachment;
    if (!(file instanceof Blob)) return '';
    const name = attachment?.name || file.name || 'Datei';
    if (!isUMateImageFile(file)) {
      return `<span class="umate-message-attachment"><i data-lucide="file-text" aria-hidden="true"></i><span>${escapeHtml(name)}</span></span>`;
    }
    const preview = registerUMatePreviewFile(file);
    return `<button class="umate-message-attachment is-image" type="button" data-umate-preview="${preview.id}" aria-label="Bildvorschau öffnen: ${escapeHtml(name)}"><img src="${preview.url}" alt=""><span>${escapeHtml(name)}</span></button>`;
  }).join('');
  const messageContent = isEditing
    ? `<textarea class="umate-message-edit-input" aria-label="Nachricht bearbeiten" oninput="updateUMateMessageDraft(this.value)">${escapeHtml(state.editDraft)}</textarea>${attachments ? `<div class="umate-message-attachments">${attachments}</div>` : ''}<div class="umate-message-edit-actions"><button type="button" onclick="cancelUMateMessageEdit()">Abbrechen</button><button type="button" class="is-primary" onclick="saveUMateMessageEdit('${escapeHtml(messageId)}')" ${state.processing || state.submitting || state.activeRequest || state.historyBusy ? 'disabled' : ''}>Speichern &amp; Senden</button></div>`
    : `<div class="umate-message-text">${message.role === 'mate' && !isFailure ? renderUMateMarkdown(displayText) : escapeHtml(displayText).replace(/\n/g, '<br>')}</div>${upgradeText ? `<div class="umate-rate-limit-upgrade">${escapeHtml(upgradeText)}</div>` : ''}${attachments ? `<div class="umate-message-attachments">${attachments}</div>` : ''}${renderUMateTaskOffers(messageId, message)}`;
  const editButton = message.role === 'user' && !isEditing
    ? `<button class="umate-message-edit-button" type="button" onclick="beginUMateMessageEdit('${escapeHtml(messageId)}')" title="Nachricht bearbeiten" aria-label="Nachricht bearbeiten" ${state.processing || state.submitting || state.activeRequest || state.historyBusy ? 'disabled' : ''}><i data-lucide="pencil"></i></button>`
    : '';
  const paperButton = message.role === 'mate' && message.text && !isFailure
    ? `<button class="umate-message-paper-button" type="button" data-umate-insert-answer="${escapeHtml(messageId)}" title="${escapeHtml(translateUMateText('Antwort in Texteingabe übernehmen'))}" aria-label="${escapeHtml(translateUMateText('Antwort in Texteingabe übernehmen'))}"><i data-lucide="file-input" aria-hidden="true"></i></button>`
    : '';
  const retry = isRateLimit && Number.isFinite(message.retryAt)
    ? `<button type="button" class="umate-retry-button" data-umate-retry="${escapeHtml(messageId)}" disabled></button>`
    : '';
  const upgrade = upgradeText
    ? `<button type="button" class="umate-retry-button umate-rate-limit-upgrade-button" onclick="openUMateUpgrade()">${escapeHtml(translateUMateText('Tarife ansehen'))}</button>`
    : '';
  return `<div class="umate-message ${message.role === 'user' ? 'user' : ''}${isEditing ? ' is-editing' : ''}${isFailure ? ' is-error' : ''}${isRateLimit ? ' is-rate-limit' : ''}" data-message-id="${escapeHtml(messageId)}"><div class="umate-message-bubble"${isFailure ? ' role="status"' : ''}>${messageContent}${retry}${upgrade}</div>${editButton}${paperButton}</div>`;
}

function normalizeUMateSuggestions(value) {
  const seen = new Set();
  return (Array.isArray(value) ? value : []).reduce((suggestions, item) => {
    if (typeof item !== 'string') return suggestions;
    const text = item.trim().slice(0, 90);
    const key = text.toLocaleLowerCase();
    if (text && !seen.has(key) && suggestions.length < 3) {
      seen.add(key);
      suggestions.push(text);
    }
    return suggestions;
  }, []);
}

function bindUMateSuggestions() {
  chatPanel().querySelectorAll('[data-umate-suggestion]').forEach(button => {
    button.addEventListener('click', () => {
      const suggestion = button.textContent.trim();
      if (!suggestion || state.processing || state.submitting || state.activeRequest || state.historyBusy) return;
      chatPanel().querySelectorAll('[data-umate-suggestion]').forEach(item => { item.disabled = true; });
      sendUMateText(suggestion, { followUp: true }).catch(error => {
        console.error('uMate: Vorschlag konnte nicht gesendet werden.', error);
        state.uploadError = `Nachricht konnte nicht gesendet werden: ${error.message}`;
        renderUMateChat();
      });
    });
  });
}

function bindUMateTaskOffers() {
  const panel = chatPanel();
  panel.querySelectorAll('[data-umate-add-task-message]').forEach(button => {
    button.addEventListener('click', () => {
      acceptUMateNotebookOffer(button.dataset.umateAddTaskMessage, Number(button.dataset.umateOfferIndex));
    });
  });
  panel.querySelectorAll('[data-umate-apply-update-message]').forEach(button => {
    button.addEventListener('click', () => {
      applyUMateTaskUpdate(button.dataset.umateApplyUpdateMessage, Number(button.dataset.umateOfferIndex));
    });
  });
}

function bindUMateResponseTransfer() {
  chatPanel().querySelectorAll('[data-umate-insert-answer]').forEach(button => {
    button.addEventListener('click', () => {
      const message = state.messages.find(item => item.localId === button.dataset.umateInsertAnswer);
      const input = document.getElementById('txt');
      if (!message || !input) {
        console.error('uMate: Antwort oder Texteingabefeld für die Übernahme nicht gefunden.');
        window.showToast?.(translateUMateText('Das Texteingabefeld ist nicht verfügbar.'));
        return;
      }
      if (message.role !== 'mate' || isUMateFailureMessage(message)) {
        window.showToast?.(translateUMateText('Fehlermeldungen können nicht übernommen werden.'));
        return;
      }

      const text = umateResponseToPaperText(message.text || '');
      if (!text) {
        window.showToast?.(translateUMateText('Für diese Antwort ist kein einfügbarer Text vorhanden.'));
        return;
      }

      const hasSavedSelection = input.dataset.selectionTouched === 'true';
      const start = hasSavedSelection ? input.selectionStart : input.value.length;
      const end = hasSavedSelection ? input.selectionEnd : start;
      const insertion = createUMatePaperInsertion(input.value, start, end, text);
      const previousText = input.value;
      input.value = insertion.value;
      input.dataset.selectionTouched = 'true';
      input.dataset.umatePaperTransfer = 'true';
      input.setSelectionRange(insertion.cursor, insertion.cursor);
      input.focus();
      input.dispatchEvent(new Event('input', { bubbles: true }));
      recordUMateTextChange(previousText, input.value);
      window.showToast?.(translateUMateText('Antwort ins Texteingabefeld eingefügt.'));
    });
  });
}

let umateRetryTimer = 0;

function bindUMateRetryButtons() {
  window.clearTimeout(umateRetryTimer);
  const buttons = [...chatPanel().querySelectorAll('[data-umate-retry]')];
  for (const button of buttons) {
    button.addEventListener('click', () => {
      retryUMateRequest(button.dataset.umateRetry).catch(error => {
        console.error('uMate: Anfrage konnte nicht erneut gesendet werden.', error);
        window.showToast?.(error.message);
      });
    });
  }
  const update = () => {
    let waiting = false;
    const latestUser = [...state.messages].reverse().find(item => item.role === 'user');
    for (const button of buttons) {
      const failure = state.messages.find(item => item.localId === button.dataset.umateRetry);
      if (!failure) continue;
      const seconds = Math.max(0, Math.ceil((failure.retryAt - Date.now()) / 1000));
      const isLatest = latestUser?.localId === failure.replyToId;
      const isEnglish = window.getAppLanguage?.() === 'en';
      button.textContent = !isLatest
        ? (isEnglish ? 'Only the latest request can be retried' : 'Nur die letzte Anfrage kann erneut gesendet werden')
        : seconds
          ? (isEnglish ? `Try again in ${seconds} s` : `Erneut versuchen in ${seconds} s`)
          : (isEnglish ? 'Try again' : 'Erneut versuchen');
      button.disabled = !isLatest || seconds > 0 || Boolean(state.processing || state.submitting || state.activeRequest || state.historyBusy);
      if (seconds > 0 && isLatest) waiting = true;
    }
    if (waiting) umateRetryTimer = window.setTimeout(update, 1000);
  };
  update();
}

async function retryUMateRequest(failureId) {
  if (state.processing || state.submitting || state.activeRequest || state.historyBusy) return;
  const failureIndex = state.messages.findIndex(item => item.localId === failureId);
  const failure = state.messages[failureIndex];
  if (!isUMateFailureMessage(failure) || failure.errorCode !== 'user_rate_limit' ||
      !Number.isFinite(failure.retryAt) || Date.now() < failure.retryAt) return;
  const message = state.messages.find(item => item.localId === failure.replyToId && item.role === 'user');
  const latestUser = [...state.messages].reverse().find(item => item.role === 'user');
  if (!message || message !== latestUser || message.status !== 'failed' || !message.backgroundRequest) return;
  const user = getUMateAuth();
  if (user.uid !== message.backgroundRequest.uid) {
    throw new Error(translateUMateText('Melde dich mit dem ursprünglichen Konto an, um die Anfrage fortzusetzen.'));
  }
  const previous = { requestId: message.requestId, backgroundRequest: message.backgroundRequest };
  const request = { id: createUMateId(), chatId: state.activeChatId, messageId: message.localId };
  message.requestId = request.id;
  message.backgroundRequest = { ...message.backgroundRequest, createdAt: Date.now() };
  message.status = 'pending';
  state.messages.splice(failureIndex, 1);
  state.activeRequest = request;
  state.submitting = true;
  state.uploadError = '';
  renderUMateChat();
  try {
    await saveActiveChat(false);
  } catch (error) {
    message.requestId = previous.requestId;
    message.backgroundRequest = previous.backgroundRequest;
    message.status = 'failed';
    state.messages.splice(failureIndex, 0, failure);
    state.activeRequest = null;
    throw new Error(translateUMateText('Die Anfrage konnte nicht lokal gespeichert werden.'));
  } finally {
    state.submitting = false;
    renderUMateChat();
  }
  if (message.backgroundRequest.kind === 'scan') {
    await scanUMateUploads((message.attachments || []).map(attachment => attachment.file), message.text, request);
  } else {
    await sendUMateText(message.text, {
      messageAdded: true,
      requestId: request.id,
      replyToId: request.messageId,
      followUp: Boolean(message.followUp)
    });
  }
}

function beginUMateMessageEdit(messageId) {
  if (state.processing || state.submitting || state.activeRequest || state.historyBusy) return;
  const message = state.messages.find(item => (item.localId || (item.localId = createUMateId())) === messageId);
  if (!message || message.role !== 'user') return;
  state.editingMessageId = messageId;
  state.editDraft = message.text || '';
  renderUMateChat();
  document.querySelector('.umate-message-edit-input')?.focus();
}

function updateUMateMessageDraft(value) {
  state.editDraft = String(value);
}

function cancelUMateMessageEdit() {
  state.editingMessageId = '';
  state.editDraft = '';
  renderUMateChat();
}

async function saveUMateMessageEdit(messageId) {
  if (state.processing || state.submitting || state.activeRequest || state.historyBusy) return;
  const messageIndex = state.messages.findIndex(item => (item.localId || (item.localId = createUMateId())) === messageId);
  if (messageIndex < 0 || state.messages[messageIndex].role !== 'user') return;
  const message = state.messages[messageIndex];
  const text = state.editDraft.trim();
  const attachments = (message.attachments || []).map(item => item?.file instanceof Blob ? item.file : item).filter(file => file instanceof Blob);
  if (!text && !attachments.length) return;

  state.messages = state.messages.slice(0, messageIndex);
  restoreUMateStateSnapshot(message.stateSnapshot);
  state.editingMessageId = '';
  state.editDraft = '';
  state.uploadError = '';
  if (attachments.length) {
    state.uploads.push(...attachments.filter(file => !state.uploads.includes(file)));
    state.pendingUploads = [...attachments];
  }
  renderUMateChat();
  const input = document.getElementById('umate-chat-input');
  if (input) input.value = text;
  updateUMateSendButton();
  await sendUMateChat();
}

function renderUMateUploadStatus() {
  if (!state.pendingUploads.length && !state.uploadError) return '';
  return `
    <div class="umate-composer-status" role="status">
      ${state.pendingUploads.length ? `<span class="umate-upload-count">${state.uploads.length}/${UMATE_MAX_FILES}</span>` : ''}
      ${state.pendingUploads.map(file => {
        const isImage = isUMateImageFile(file);
        const registeredPreview = registerUMatePreviewFile(file);
        let preview = '<span class="umate-upload-file-icon" aria-hidden="true"><i data-lucide="file-text"></i></span>';
        if (isImage) {
          preview = `<img class="umate-upload-preview" src="${registeredPreview.url}" alt="">`;
        }
        return `<button class="umate-upload-card${isImage ? ' is-image' : ' is-file'}" type="button" data-umate-preview="${registeredPreview.id}" aria-label="Dateivorschau öffnen: ${escapeHtml(file.name)}" title="${escapeHtml(file.name)}">${preview}<span class="umate-upload-name">${escapeHtml(file.name)}</span></button>`;
      }).join('')}
      ${state.uploadError ? `<span class="umate-upload-error">${escapeHtml(translateUMateText(state.uploadError))}</span>` : ''}
    </div>`;
}

function renderUMateChatBottom({ guest = false, exhausted = false } = {}) {
  const blocked = guest || exhausted;
  return `
    <div class="umate-chat-bottom">
      <div class="umate-chat-composer">
        ${renderUMateUploadStatus()}
        <div class="umate-chat-input-row">
          <button class="umate-attach-button" type="button" onclick="triggerUMateUpload()" title="Dateien hinzufügen (max. ${UMATE_MAX_FILES} pro Chat)" aria-label="Dateien hinzufügen" ${blocked || state.uploads.length >= UMATE_MAX_FILES || state.processing || state.submitting || state.activeRequest || state.historyBusy ? 'disabled' : ''}><i data-lucide="plus" aria-hidden="true"></i></button>
          <textarea id="umate-chat-input" rows="1" placeholder="Aufgabe lösen oder Antwort anpassen …" aria-label="Aufgabe oder Antwort anpassen" ${blocked || state.processing || state.submitting || state.activeRequest || state.historyBusy ? 'disabled' : ''}></textarea>
          ${quotaMeterMarkup()}
          <button class="umate-send-button" type="button" onclick="sendUMateChat()" title="Senden" aria-label="Nachricht senden" disabled><i data-lucide="send" aria-hidden="true"></i></button>
        </div>
      </div>
      <input id="umate-file-input" type="file" accept=".pdf,.jpg,.jpeg,.png,image/jpeg,image/png,application/pdf" multiple hidden>
    </div>`;
}

function isUMateImageFile(file) {
  return Boolean(file && (file.type?.startsWith('image/') || /\.(jpe?g|png)$/i.test(file.name || '')));
}

function updateUMateSendButton() {
  const input = document.getElementById('umate-chat-input');
  const button = document.querySelector('.umate-send-button');
  if (!button) return;
  button.disabled = state.processing || state.submitting || state.activeRequest || state.historyBusy ||
    (!input?.value.trim() && !state.pendingUploads.length);
}

function toggleUMateTasks() {
  state.tasksOpen = !state.tasksOpen;
  renderUMateChat();
}

let chatSaveTimer = 0;
function scheduleActiveChatSave(savePages = false) {
  window.clearTimeout(chatSaveTimer);
  chatSaveTimer = window.setTimeout(() => {
    saveActiveChat(savePages).catch(error => {
      console.error('uMate: Änderungen konnten nicht lokal gespeichert werden.', error);
      state.uploadError = 'Änderungen konnten nicht lokal gespeichert werden.';
      renderUMateChat();
    });
  }, savePages ? 800 : 300);
}

function changeUMateTaskAnswer(id, answer) {
  if (state.processing || state.submitting || state.activeRequest || state.historyBusy) return;
  const task = state.tasks.find(item => (item.localId || String(item.id)) === String(id));
  if (!task) return;
  task.a = answer;
  state.filled = false;
  if (task.d === 'w') redrawWorksheetAnswers();
  else renderNotebookAnswer(task);
  scheduleActiveChatSave(true);
}

function acceptUMateNotebookOffer(messageId, offerIndex) {
  if (state.processing || state.submitting || state.activeRequest || state.historyBusy || !Number.isInteger(offerIndex) || offerIndex < 0) return;
  const message = state.messages.find(item => item.localId === messageId);
  if (!message || isUMateFailureMessage(message)) return;
  const offers = Array.isArray(message?.notebookOffers) ? message.notebookOffers : [];
  const offer = offers[offerIndex];
  if (!offer || offer.imported || typeof offer.q !== 'string' || typeof offer.a !== 'string') return;
  if (typeof window.engine?.renderInBox !== 'function') {
    state.uploadError = 'Der Handschrift-Renderer ist nicht verfügbar.';
    renderUMateChat();
    return;
  }

  const numericIds = state.tasks.map(task => Number(task.id)).filter(Number.isFinite);
  const task = {
    id: Math.max(0, ...numericIds) + 1,
    localId: createUMateId(),
    q: offer.q,
    title: offer.q,
    a: offer.a,
    d: 'n',
    p: ['lined', 'grid', 'dotted', 'blank'].includes(offer.p) ? offer.p : 'lined',
    placement: 'Heftseite'
  };
  const previousTaskCount = state.tasks.length;
  state.tasks.push(task);
  try {
    addNotebookTaskPages([task]);
  } catch (error) {
    state.tasks.splice(previousTaskCount);
    if (Number.isInteger(task.notebookPageIndex)) {
      try {
        redrawNotebookAnswers([task.notebookPageIndex]);
      } catch (redrawError) {
        console.error('uMate: Heftseite konnte nach fehlgeschlagener Übernahme nicht neu gezeichnet werden.', redrawError);
      }
    }
    state.uploadError = error.message || 'Die Aufgabe konnte nicht ins Heft übernommen werden.';
    console.error('uMate: Aufgabe konnte nicht ins Heft übernommen werden.', error);
    renderUMateChat();
    return;
  }

  offer.imported = true;
  offer.taskLocalId = task.localId;
  state.tasksOpen = true;
  state.filled = false;
  state.uploadError = '';
  updateAutoChatTitle();
  window.jumpToPage?.(task.notebookPageIndex);
  renderUMateChat();
  scheduleActiveChatSave(true);
}

function applyUMateTaskUpdate(messageId, offerIndex) {
  if (state.processing || state.submitting || state.activeRequest || state.historyBusy || !Number.isInteger(offerIndex) || offerIndex < 0) return;
  const message = state.messages.find(item => item.localId === messageId);
  if (!message || isUMateFailureMessage(message)) return;
  const offers = Array.isArray(message?.taskUpdateOffers) ? message.taskUpdateOffers : [];
  const offer = offers[offerIndex];
  if (!offer || offer.applied || offer.unavailable || typeof offer.a !== 'string') return;
  const task = state.tasks.find(item => (item.localId || String(item.id)) === String(offer.taskKey));
  if (!task) {
    offer.unavailable = true;
    renderUMateChat();
    scheduleActiveChatSave(false);
    return;
  }
  const placement = offer.d === 'w' || offer.d === 'n' ? offer.d : task.d;
  if (placement === 'w' && !task.source) {
    state.uploadError = `„${task.q}“ kann nicht auf ein Arbeitsblatt verschoben werden, weil keine Datei-Koordinaten vorliegen.`;
    renderUMateChat();
    return;
  }

  const previous = {
    a: task.a,
    d: task.d,
    pageIndex: task.pageIndex,
    notebookPageIndex: task.notebookPageIndex,
    notebookAnswerBox: task.notebookAnswerBox ? { ...task.notebookAnswerBox } : undefined
  };
  const previousNotebookPage = Number.isInteger(task.notebookPageIndex) ? task.notebookPageIndex : null;
  try {
    task.a = offer.a;
    task.d = placement;
    if (placement === 'n' && task.notebookPageIndex == null) addNotebookTaskPages([task]);
    if (placement === 'w' && task.worksheetPageIndex != null) task.pageIndex = task.worksheetPageIndex;
    if (placement === 'n') task.pageIndex = task.notebookPageIndex;
    redrawWorksheetAnswers();
    redrawNotebookAnswers(previousNotebookPage == null ? [] : [previousNotebookPage]);
  } catch (error) {
    const failedNotebookPage = Number.isInteger(task.notebookPageIndex) ? task.notebookPageIndex : null;
    task.a = previous.a;
    task.d = previous.d;
    task.pageIndex = previous.pageIndex;
    task.notebookPageIndex = previous.notebookPageIndex;
    task.notebookAnswerBox = previous.notebookAnswerBox;
    const pagesToRedraw = new Set([previousNotebookPage, failedNotebookPage].filter(Number.isInteger));
    try {
      redrawWorksheetAnswers();
      redrawNotebookAnswers([...pagesToRedraw]);
    } catch (redrawError) {
      console.error('uMate: Aufgabenstand konnte nach fehlgeschlagener Änderung nicht wiederhergestellt werden.', redrawError);
    }
    state.uploadError = error.message || 'Die Antwortänderung konnte nicht übernommen werden.';
    console.error('uMate: Antwortänderung konnte nicht übernommen werden.', error);
    renderUMateChat();
    return;
  }

  offer.applied = true;
  offer.taskLocalId = task.localId;
  state.tasksOpen = true;
  state.filled = false;
  state.uploadError = '';
  window.jumpToPage?.(task.pageIndex ?? task.worksheetPageIndex ?? 0);
  renderUMateChat();
  scheduleActiveChatSave(true);
}

function removeUMateNotebookTask(id) {
  if (state.processing || state.submitting || state.activeRequest || state.historyBusy) return;
  const taskIndex = state.tasks.findIndex(item => (item.localId || String(item.id)) === String(id));
  const task = state.tasks[taskIndex];
  if (taskIndex < 0 || task.d !== 'n') return;
  const taskKey = task.localId || String(task.id);
  const pageIndex = task.notebookPageIndex;
  state.uploadError = '';
  state.tasks.splice(taskIndex, 1);
  for (const message of state.messages) {
    for (const offer of Array.isArray(message.notebookOffers) ? message.notebookOffers : []) {
      if (offer.taskLocalId === taskKey) {
        offer.imported = false;
        delete offer.taskLocalId;
      }
    }
    for (const offer of Array.isArray(message.taskUpdateOffers) ? message.taskUpdateOffers : []) {
      if (offer.taskKey === taskKey) offer.unavailable = true;
    }
  }
  if (Number.isInteger(pageIndex)) {
    try {
      redrawNotebookAnswers([pageIndex]);
    } catch (error) {
      state.uploadError = error.message || 'Die Heftseite konnte nach dem Entfernen nicht aktualisiert werden.';
      console.error('uMate: Heftseite konnte nach dem Entfernen nicht aktualisiert werden.', error);
    }
  }
  state.tasksOpen = state.tasks.length > 0;
  state.filled = false;
  renderUMateChat();
  scheduleActiveChatSave(true);
}

function focusUMateTask(id) {
  const task = state.tasks.find(item => (item.localId || String(item.id)) === String(id));
  if (!task || !window.jumpToPage) return;
  window.jumpToPage(task.pageIndex ?? task.worksheetPageIndex ?? 0);
  const card = document.querySelector(`[data-task-id="${id}"]`);
  card?.animate([{ background: 'rgba(77,156,255,.18)' }, { background: 'transparent' }], { duration: 850 });
}

async function sendUMateChat() {
  if (state.processing || state.submitting || state.historyBusy || state.activeRequest) return;
  let user;
  try {
    user = getUMateAuth();
  } catch {
    renderUMateChat();
    return;
  }
  if (isUMateQuotaExhausted()) {
    state.exhaustedOverlayDismissed = false;
    renderUMateChat();
    return;
  }
  const input = document.getElementById('umate-chat-input');
  const text = input?.value.trim() || '';
  const attachments = [...state.pendingUploads];
  if (!text && !attachments.length) return;
  state.restoreInputFocus ||= input === document.activeElement;
  state.submitting = true;
  if (input) input.disabled = true;
  const sendButton = document.querySelector('.umate-send-button');
  if (sendButton) sendButton.disabled = true;
  const attachButton = document.querySelector('.umate-attach-button');
  if (attachButton) attachButton.disabled = true;
  try {
    await ensureChatHistory();
  } catch (error) {
    state.submitting = false;
    state.uploadError = `Chatverlauf konnte nicht geladen werden: ${error.message}`;
    renderUMateChat();
    return;
  }
  state.submitting = false;
  if (state.processing || state.submitting || state.historyBusy || state.activeRequest) {
    renderUMateChat();
    return;
  }
  if (!attachments.length && isLocalFillCommand(text)) {
    const currentInput = document.getElementById('umate-chat-input');
    if (currentInput) currentInput.value = '';
    appendUMateMessage({ role: 'user', text, stateSnapshot: captureUMateStateSnapshot() });
    updateAutoChatTitle();
    state.submitting = true;
    renderUMateChat();
    try {
      await fillUMateAnswers('', true);
    } finally {
      state.submitting = false;
      renderUMateChat();
    }
    return;
  }
  const stateSnapshot = captureUMateStateSnapshot(attachments);
  state.pendingUploads = [];
  const currentInput = document.getElementById('umate-chat-input');
  if (currentInput) currentInput.value = '';
  state.uploadError = '';
  const userMessage = appendUMateMessage({
    role: 'user',
    text,
    status: 'pending',
    stateSnapshot,
    attachments: attachments.map(file => ({ name: file.name, type: file.type, file })),
    backgroundRequest: { uid: user.uid, createdAt: Date.now(), kind: attachments.length ? 'scan' : 'chat', nextFile: 0 }
  });
  const request = {
    id: userMessage.localId,
    chatId: state.activeChatId,
    messageId: userMessage.localId
  };
  userMessage.requestId = request.id;
  state.activeRequest = request;
  state.processing = false;
  updateAutoChatTitle();
  renderUMateChat({ followLatest: true });
  try {
    await saveActiveChat(false);
  } catch (error) {
    userMessage.status = 'failed';
    state.uploadError = `Nachricht konnte nicht lokal gespeichert werden: ${error.message}`;
    appendUMateMessage({
      role: 'mate',
      status: 'failed',
      text: state.uploadError,
      requestId: request.id,
      replyToId: request.messageId
    });
    console.error('uMate: Gesendete Nachricht konnte nicht sofort lokal gespeichert werden.', error);
    try {
      await saveActiveChat(false);
    } catch (saveError) {
      console.error('uMate: Fehlerstatus der Nachricht konnte nicht lokal gespeichert werden.', saveError);
    }
    state.processing = false;
    state.activeRequest = null;
    renderUMateChat({ followLatest: true });
    return;
  }
  if (attachments.length) {
    await scanUMateUploads(attachments, text, request);
    return;
  }
  try {
    await sendUMateText(text, {
      messageAdded: true,
      requestId: request.id,
      replyToId: request.messageId
    });
  } catch (error) {
    state.uploadError = `Nachricht konnte nicht gesendet werden: ${error.message}`;
    console.error('uMate: Nachricht konnte nicht gesendet werden.', error);
    if (isCurrentUMateRequest(request)) {
      markUMateRequestFailed(request, state.uploadError);
      state.processing = false;
      state.activeRequest = null;
      try {
        await saveActiveChat(false);
      } catch (saveError) {
        console.error('uMate: Fehlermeldung konnte nicht lokal gespeichert werden.', saveError);
      }
    }
    renderUMateChat();
  }
}

async function sendUMateText(text, options = {}) {
  const requestedId = options.requestId || '';
  if (state.historyBusy || (state.processing && !requestedId)) return;
  if (state.activeRequest && state.activeRequest.id !== requestedId) return;
  const attachments = Array.isArray(options.attachments) ? options.attachments : [];
  const messageAdded = Boolean(options.messageAdded);
  const followUp = Boolean(options.followUp);
  if (!attachments.length && isLocalFillCommand(text) && !messageAdded) {
    state.submitting = true;
    renderUMateChat();
    try {
      await fillUMateAnswers(text, true);
    } finally {
      state.submitting = false;
      renderUMateChat();
    }
    return;
  }
  try {
    await ensureChatHistory();
  } catch (error) {
    state.uploadError = `Chatverlauf konnte nicht geladen werden: ${error.message}`;
    renderUMateChat();
    return;
  }
  if (state.historyBusy || (state.activeRequest && state.activeRequest.id !== requestedId)) return;
  state.uploadError = '';
  let userMessage;
  if (!messageAdded) {
    let user;
    try {
      user = getUMateAuth();
    } catch (error) {
      state.uploadError = error.message;
      renderUMateChat();
      return;
    }
    userMessage = appendUMateMessage({
      role: 'user',
      text,
      followUp,
      status: 'pending',
      stateSnapshot: captureUMateStateSnapshot(),
      backgroundRequest: { uid: user.uid, createdAt: Date.now(), kind: 'chat', nextFile: 0 }
    });
    updateAutoChatTitle();
  } else {
    userMessage = state.messages.find(message => message.localId === options.replyToId) ||
      state.messages.find(message => message.localId === requestedId);
  }
  if (!userMessage) {
    state.uploadError = 'Die gesendete Nachricht ist im aktiven Chat nicht mehr verfügbar.';
    renderUMateChat();
    return;
  }
  const request = state.activeRequest || {
    id: userMessage.localId,
    chatId: state.activeChatId,
    messageId: userMessage.localId
  };
  if (!state.activeRequest) state.activeRequest = request;
  userMessage.requestId = request.id;
  if (!isCurrentUMateRequest(request)) {
    state.uploadError = 'Die Anfrage gehört nicht mehr zum aktiven Chat.';
    renderUMateChat();
    return;
  }
  state.processing = true;
  renderUMateChat({ followLatest: true });
  let replyPersistenceError = '';
  try {
    await saveActiveChat(false);
    const chatFiles = state.uploads.slice(-UMATE_MAX_FILES);
    const history = getUMateConversationHistory();
    const data = await callUMateWorker({ message: text, chatFiles, history, followUp, request });
    if (!isCurrentUMateRequest(request)) {
      throw new Error('Die Antwort gehört nicht mehr zum aktiven Chat.');
    }
    if (typeof data.reply !== 'string' || !Array.isArray(data.updates) || !Array.isArray(data.newTasks)) {
      throw new Error('Der Worker hat eine ungültige Chat-Antwort zurückgegeben.');
    }
    const taskUpdateOffers = [];
    for (const update of data.updates) {
      if (!update || typeof update.a !== 'string') throw new Error('Der Worker hat ein ungültiges Aufgaben-Update geliefert.');
      const task = state.tasks.find(item => item.id === update.id);
      if (!task) continue;
      taskUpdateOffers.push({
        taskKey: task.localId || String(task.id),
        title: task.title || task.q,
        a: update.a,
        fromD: task.d,
        d: update.d === 'w' || update.d === 'n' ? update.d : task.d
      });
    }
    const notebookOffers = data.newTasks.map(newTask => {
      if (!newTask || typeof newTask.q !== 'string' || typeof newTask.a !== 'string') {
        throw new Error('Der Worker hat eine ungültige neue Aufgabe geliefert.');
      }
      return {
        q: newTask.q,
        a: newTask.a,
        p: ['lined', 'grid', 'dotted', 'blank'].includes(newTask.p) ? newTask.p : 'lined',
        aiSelected: true,
        imported: false
      };
    });
    const replyText = data.reply.trim();
    if (followUp && replyText && !/[?？]/.test(replyText) && notebookOffers.length) {
      const generatedTitle = typeof data.notebookTitle === 'string'
        ? data.notebookTitle.replace(/\s+/g, ' ').trim().slice(0, 80)
        : '';
      const fallbackTitle = window.getAppLanguage?.() === 'en' ? 'Explanation' : 'Erklärung';
      const notebookTitle = generatedTitle &&
        generatedTitle.toLocaleLowerCase() !== text.trim().toLocaleLowerCase()
        ? generatedTitle
        : fallbackTitle;
      const replyOffer = notebookOffers.find(offer => offer.a.trim() === replyText);
      if (replyOffer) {
        replyOffer.q = notebookTitle;
        replyOffer.compact = true;
      }
    }
    userMessage.status = 'complete';
    displayUMateReply(
      data.reply,
      normalizeUMateSuggestions(data.suggestions),
      notebookOffers,
      taskUpdateOffers,
      followUp,
      request.messageId
    );
    try {
      await saveActiveChat(false);
    } catch (error) {
      replyPersistenceError = 'Antwort ist eingetroffen, konnte aber nicht lokal gespeichert werden.';
      state.uploadError = replyPersistenceError;
      console.error('uMate: Antwort konnte nicht sofort lokal gespeichert werden.', error);
    }
  } catch (error) {
    if (isCurrentUMateRequest(request)) {
      userMessage.status = 'failed';
      markUMateRequestFailed(request, error.message, error);
    } else {
      console.error('uMate: Eine verspätete Antwort wurde nicht dem aktiven Chat zugeordnet.', error);
      try {
        await persistUMateRequestFailure(
          request,
          'Die Antwort traf verspätet ein und konnte nicht sicher angezeigt werden. Bitte sende die Anfrage erneut.'
        );
      } catch (saveError) {
        console.error('uMate: Verspäteter Fehler konnte dem ursprünglichen Chat nicht hinzugefügt werden.', saveError);
      }
    }
    console.error('uMate: Chat-Anfrage fehlgeschlagen.', error);
  } finally {
    if (isCurrentUMateRequest(request)) {
      state.retrying = false;
      state.processing = false;
      try {
        await saveActiveChat(true);
        if (replyPersistenceError && state.uploadError === replyPersistenceError) {
          state.uploadError = '';
        }
      } catch (error) {
        state.uploadError = 'Chat und Heftseiten konnten nicht lokal gespeichert werden.';
        console.error('uMate: Chat und Heftseiten konnten nicht gespeichert werden.', error);
      } finally {
        if (isCurrentUMateRequest(request)) state.activeRequest = null;
      }
    } else if (state.activeRequest?.id === request.id) {
      state.retrying = false;
      state.processing = false;
      state.activeRequest = null;
    }
    renderUMateChat({ followLatest: true });
  }
}

function displayUMateReply(text, suggestions = [], notebookOffers = [], taskUpdateOffers = [], followUp = false, replyToId = '') {
  appendUMateMessage({
    role: 'mate',
    text,
    suggestions,
    notebookOffers,
    taskUpdateOffers,
    followUp,
    requestId: replyToId,
    replyToId
  });
  state.processing = false;
  state.retrying = false;
  renderUMateChat({ followLatest: true });
}

function isLocalFillCommand(text) {
  const command = String(text)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/g, 'ss')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return /\bfill\s+(?:(?:in|out)\s+)?(?:the\s+)?worksheet\b/.test(command) ||
    /\benter\s+(?:the\s+)?answers\b/.test(command) ||
    /\bwrite\s+(?:the\s+)?answers\s+(?:in|on)\s+(?:the\s+)?worksheet\b/.test(command) ||
    /\barbeitsblatt\s+(?:jetzt\s+)?ausfullen\b/.test(command) ||
    /\bjetzt\s+ausfullen\b/.test(command) ||
    /\bin\s+handschrift\s+ubertragen\b/.test(command) ||
    /\bfertigstellen\b/.test(command) ||
    /\b(?:alle|deine|die)\s+(?:antworten|losungen)\s+(?:eintragen|ausfullen)\b/.test(command) ||
    /\b(?:antworten|losungen)\s+eintragen\b/.test(command) ||
    /^(?:bitte\s+)?ausfullen(?:\s+bitte)?$/.test(command);
}

function updateUMateTextbarIcon() {
  const textInput = document.getElementById('txt');
  const textBar = document.getElementById('text-bar');
  const launcher = document.getElementById('umate-launcher');
  if (!textInput || !textBar || !launcher) return;
  textInput.addEventListener('focus', () => {
    if (textInput.dataset.historyCommandActive) return;
    textBar.classList.add('umate-typing');
    launcher.tabIndex = -1;
  });
  textInput.addEventListener('blur', event => {
    if (textInput.dataset.historyCommandActive) return;
    const focusStaysInTextBar = event.relatedTarget instanceof Node && textBar.contains(event.relatedTarget);
    if (!textInput.value.trim() && !focusStaysInTextBar) {
      textBar.classList.remove('umate-typing');
      launcher.tabIndex = 0;
    }
  });
  textInput.addEventListener('input', () => {
    if (!textInput.value.trim() && document.activeElement !== textInput) {
      textBar.classList.remove('umate-typing');
      launcher.tabIndex = 0;
    }
  });
}
updateUMateTextbarIcon();

const UMATE_TEXT_VERSIONS_KEY = 'mw-umate-text-versions';
let umateTextVersions = null;
let umateTextVersionsTimer = null;
try {
  const saved = JSON.parse(localStorage.getItem(UMATE_TEXT_VERSIONS_KEY) || 'null');
  if (saved && typeof saved.original === 'string' && typeof saved.generated === 'string' &&
      (saved.active === 'original' || saved.active === 'generated')) {
    const currentText = localStorage.getItem('mw-txt');
    if (currentText !== null) saved[saved.active] = currentText;
    umateTextVersions = saved;
  }
} catch (error) {
  console.error('uWrite: uMate-Textfassungen konnten nicht gelesen werden.', error);
}

function updateUMateTextToggle() {
  const button = document.getElementById('toolbar-umate-toggle');
  if (!button) return;
  const generated = umateTextVersions?.active === 'generated';
  button.disabled = !umateTextVersions;
  button.setAttribute('aria-pressed', String(generated));
  button.setAttribute('aria-label', translateUMateText('uMate-Inhalte'));
  button.title = translateUMateText(!umateTextVersions ? 'Noch keine uMate-Textfassung vorhanden' :
    generated ? 'Ursprünglichen Text anzeigen' : 'uMate-Textfassung anzeigen');
}

function persistUMateTextVersions() {
  window.clearTimeout(umateTextVersionsTimer);
  umateTextVersionsTimer = null;
  try {
    if (umateTextVersions) localStorage.setItem(UMATE_TEXT_VERSIONS_KEY, JSON.stringify(umateTextVersions));
    else localStorage.removeItem(UMATE_TEXT_VERSIONS_KEY);
  } catch (error) {
    console.error('uWrite: uMate-Textfassungen konnten nicht gespeichert werden.', error);
    window.showToast?.(translateUMateText('uMate-Textfassungen konnten nicht gespeichert werden.'));
  }
}

function recordUMateTextChange(previousText, generatedText) {
  if (!umateTextVersions || umateTextVersions.active === 'original') {
    umateTextVersions = { original: previousText, generated: generatedText, active: 'generated' };
  } else {
    umateTextVersions.generated = generatedText;
  }
  persistUMateTextVersions();
  updateUMateTextToggle();
}

function clearUMateTextVersions() {
  umateTextVersions = null;
  persistUMateTextVersions();
  updateUMateTextToggle();
}

function toggleUMateText() {
  if (!umateTextVersions) return;
  const input = document.getElementById('txt');
  if (!input) throw new Error('Das Texteingabefeld ist nicht verfügbar.');
  umateTextVersions[umateTextVersions.active] = input.value;
  umateTextVersions.active = umateTextVersions.active === 'generated' ? 'original' : 'generated';
  window.replaceTextWithUndo(umateTextVersions[umateTextVersions.active], { preserveFocus: true });
  window.schedTextRender();
  persistUMateTextVersions();
  updateUMateTextToggle();
}

document.getElementById('txt')?.addEventListener('input', event => {
  if (!umateTextVersions) return;
  umateTextVersions[umateTextVersions.active] = event.target.value;
  window.clearTimeout(umateTextVersionsTimer);
  umateTextVersionsTimer = window.setTimeout(persistUMateTextVersions, 300);
});
window.addEventListener('pagehide', () => {
  if (umateTextVersionsTimer !== null) persistUMateTextVersions();
});
updateUMateTextToggle();

function openUMateConfirmation() {
  const answered = state.tasks.filter(task => typeof task.a === 'string' && task.a.trim()).length;
  const workPages = new Set(state.tasks.filter(task => task.d === 'w')
    .map(task => Number.isInteger(task.worksheetPageIndex) ? task.worksheetPageIndex : task.pageIndex)
    .filter(Number.isInteger)).size;
  const notebookPages = new Set(state.tasks.filter(task => task.d === 'n')
    .map(task => task.notebookPageIndex)
    .filter(Number.isInteger)).size;
  const workCount = document.getElementById('umate-confirm-work-pages');
  const notebookCount = document.getElementById('umate-confirm-notebook-pages');
  const taskCount = document.getElementById('umate-confirm-tasks');
  if (workCount) workCount.textContent = String(workPages);
  if (notebookCount) notebookCount.textContent = String(notebookPages);
  if (taskCount) taskCount.textContent = String(answered);
  const dialog = document.getElementById('umate-confirmation');
  if (dialog) dialog.hidden = false;
  refreshIcons();
}

function closeUMateConfirmation() {
  const dialog = document.getElementById('umate-confirmation');
  if (dialog) dialog.hidden = true;
}

function simulateUMatePreview() {
  closeUMateConfirmation();
  appendUMateMessage({ role: 'mate', text: 'Die Antworten wurden bereits direkt in Arbeitsblatt und Heftseiten eingetragen.' });
  renderUMateChat();
  saveActiveChat(true).catch(error => console.error('uMate: Chat konnte nicht gespeichert werden.', error));
}

window.addEventListener('uwrite-language-change', () => {
  updateUMateTextToggle();
  updateAccountQuotaMeter();
  if (state.open) renderUMateChat();
});

window.addEventListener('uwrite-auth-change', () => {
  const headerBrandName = document.getElementById('header-brand-name');
  if (!headerBrandName) return;
  let user = null;
  try { user = getUMateAuth(); } catch {}
  if ((!user && navigator.onLine) ||
      (user && headerBrandName.dataset.planUid && headerBrandName.dataset.planUid !== user.uid)) {
    headerBrandName.textContent = 'uWrite';
    headerBrandName.dataset.planUid = '';
  }
});

Object.assign(window, {
  openUMate,
  closeUMate,
  toggleUMatePanel,
  toggleUMateText,
  recordUMateTextChange,
  clearUMateTextVersions,
  toggleUMateFullscreen,
  triggerUMateUpload,
  importUMateMock,
  createUMateChat,
  deleteActiveUMateChat,
  deleteUMateChat,
  duplicateUMateChat,
  renameUMateChat,
  selectUMateChat,
  toggleUMateHistory,
  toggleUMateTasks,
  toggleUMateQuotaPopover,
  fillUMateAnswers,
  beginUMateMessageEdit,
  updateUMateMessageDraft,
  cancelUMateMessageEdit,
  saveUMateMessageEdit,
  changeUMateTaskAnswer,
  removeUMateNotebookTask,
  focusUMateTask,
  sendUMateChat,
  callUMateTextTool,
  refreshUMateQuota,
  openUMateLogin,
  dismissUMateQuotaOverlay,
  openUMateUpgrade,
  openUMateConfirmation,
  closeUMateConfirmation,
  simulateUMatePreview
});
