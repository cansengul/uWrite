export const UMATE_LOCAL_CHAT_LIMIT = 20;

export function getOldestUMateChat(chats) {
  return chats.reduce((oldest, chat) => {
    if (!oldest) return chat;
    return (chat.updatedAt || chat.createdAt || 0) < (oldest.updatedAt || oldest.createdAt || 0)
      ? chat : oldest;
  }, null);
}

export function addUMateLocalChat(db, chat, confirmedOldestId = null) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('chats', 'readwrite');
    const store = transaction.objectStore('chats');
    const request = store.getAll();
    const removedIds = [];
    let validationError = null;
    let settled = false;
    const rejectTransaction = error => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    request.onsuccess = () => {
      const chats = [...request.result].sort((left, right) =>
        (left.updatedAt || left.createdAt || 0) - (right.updatedAt || right.createdAt || 0));
      if (chats.length > UMATE_LOCAL_CHAT_LIMIT) {
        const oldestChats = chats.slice(0, chats.length - UMATE_LOCAL_CHAT_LIMIT + 1);
        const confirmedIdsMatch = Array.isArray(confirmedOldestId) &&
          oldestChats.every((oldest, index) => confirmedOldestId[index] === oldest.id) &&
          confirmedOldestId.length === oldestChats.length;
        if (!confirmedIdsMatch) {
          validationError = new Error('Es sind mehr als 20 Chats vorhanden. Bitte bestätige das Ersetzen älterer Chats.');
        } else {
          for (const oldest of oldestChats) {
            removedIds.push(oldest.id);
            store.delete(oldest.id);
          }
        }
      } else if (chats.length === UMATE_LOCAL_CHAT_LIMIT) {
        const oldest = getOldestUMateChat(chats);
        if (confirmedOldestId !== oldest.id) {
          validationError = new Error('Chatverlauf wurde geändert. Bitte versuche es erneut.');
        } else {
          removedIds.push(oldest.id);
          store.delete(oldest.id);
        }
      }

      if (validationError) {
        transaction.abort();
        return;
      }
      store.add(chat);
    };
    transaction.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve(removedIds.length > 1 ? removedIds : removedIds[0] || null);
    };
    transaction.onerror = () => rejectTransaction(
      validationError || transaction.error || new Error('Der Chat konnte nicht gespeichert werden.')
    );
    transaction.onabort = () => rejectTransaction(
      validationError || transaction.error || new Error('Das Speichern des Chats wurde abgebrochen.')
    );
  });
}
