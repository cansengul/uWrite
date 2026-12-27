function defaultIdFactory() {
  if (typeof globalThis.crypto?.randomUUID !== 'function') {
    throw new Error('Stabile Nachrichten-IDs werden von diesem Browser nicht unterstützt.');
  }
  return globalThis.crypto.randomUUID();
}

function getLegacyId(message) {
  const value = typeof message.localId === 'string' && message.localId.trim()
    ? message.localId
    : message.id;
  return typeof value === 'string' || typeof value === 'number'
    ? String(value).trim()
    : '';
}

function normalizeMessage(message) {
  if (message && typeof message === 'object' && !Array.isArray(message)) {
    const normalized = { ...message };
    const role = normalized.role || normalized.type;
    if (role === 'assistant') {
      normalized.legacyRole ??= role;
      normalized.role = 'mate';
    }
    else if (role === 'user' || role === 'mate') normalized.role = role;
    else if (!normalized.role) normalized.role = 'mate';
    if (typeof normalized.text !== 'string' && typeof normalized.content === 'string') {
      normalized.text = normalized.content;
    }
    return normalized;
  }

  let text = '';
  if (typeof message === 'string') text = message;
  else if (message != null) {
    try {
      text = JSON.stringify(message) || '';
    } catch {
      text = String(message);
    }
  }
  return { legacyValue: message, role: 'mate', text };
}

export function createUMateMessage(message, existingMessages = [], idFactory = defaultIdFactory) {
  const normalized = normalizeMessage(message);
  const usedIds = new Set(existingMessages.map(item => item?.localId).filter(Boolean).map(String));
  let localId = getLegacyId(normalized);
  if (!localId || usedIds.has(localId)) {
    if (typeof normalized.localId === 'string' && normalized.localId.trim() && usedIds.has(normalized.localId)) {
      normalized.legacyLocalId ??= normalized.localId;
    }
    do {
      localId = String(idFactory());
    } while (!localId || usedIds.has(localId));
  }
  return { ...normalized, localId };
}

export function normalizeUMateMessages(messages, idFactory = defaultIdFactory) {
  if (!Array.isArray(messages)) return [];
  return messages.reduce((normalized, message) => {
    normalized.push(createUMateMessage(message, normalized, idFactory));
    return normalized;
  }, []);
}

export function isUMateFailureMessage(message) {
  return message?.role === 'mate' && (message.status === 'failed' ||
    /^(?:Fehler:|Error:|Fehler beim Verarbeiten:|Das lokale Ausfüllen ist fehlgeschlagen:|Nachricht konnte nicht lokal gespeichert werden:)/i
      .test(String(message.text || '').trim()));
}

export function recoverInterruptedUMateRequests(messages, {
  interruptionText,
  failurePrefixes = ['Fehler:', 'Error:'],
  preservePending = () => false,
  idFactory = defaultIdFactory
}) {
  const recovered = normalizeUMateMessages(messages, idFactory);
  const pendingMessages = recovered.filter(message =>
    message.role === 'user' && message.status === 'pending'
  );

  for (const userMessage of pendingMessages) {
    if (preservePending(userMessage)) continue;
    const requestId = userMessage.requestId || userMessage.localId;
    const reply = recovered.find(message =>
      message.role === 'mate' &&
      (message.replyToId === userMessage.localId || message.requestId === requestId)
    );
    if (reply) {
      const failedReply = isUMateFailureMessage(reply) ||
        failurePrefixes.some(prefix => String(reply.text || '').startsWith(prefix));
      userMessage.status = failedReply ? 'failed' : 'complete';
      continue;
    }

    userMessage.status = 'failed';
    recovered.push(createUMateMessage({
      role: 'mate',
      text: interruptionText,
      status: 'failed',
      requestId,
      replyToId: userMessage.localId
    }, recovered, idFactory));
  }
  return recovered;
}

export function groupUMateTasksByMessage(messages, tasks) {
  const tasksByMessage = new Map();
  const groupedTaskIds = new Set();
  for (const message of messages) {
    if (!Array.isArray(message.analysisTaskIds)) continue;
    const taskIds = new Set(message.analysisTaskIds.map(String));
    const associatedTasks = tasks.filter(task => {
      const taskId = task?.localId || task?.id;
      return taskId != null && taskIds.has(String(taskId));
    });
    if (!associatedTasks.length) continue;
    tasksByMessage.set(message.localId, associatedTasks);
    associatedTasks.forEach(task => groupedTaskIds.add(String(task.localId || task.id)));
  }
  return {
    tasksByMessage,
    ungroupedTasks: tasks.filter(task =>
      !groupedTaskIds.has(String(task?.localId || task?.id))
    )
  };
}

export function isUMateRequestCurrent(request, activeRequest, activeChatId) {
  return Boolean(request &&
    activeRequest?.id === request.id &&
    activeChatId === request.chatId);
}
