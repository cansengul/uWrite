const CLOUD_ASSET_MARKER = '__uwriteUmateCloudAssetV1';

export const UMATE_SAVED_CHAT_LIMITS = Object.freeze({
  free: 3,
  plus: 10,
  pro: 25
});

export function getUMateSavedChatLimit(tier) {
  return UMATE_SAVED_CHAT_LIMITS[tier] || UMATE_SAVED_CHAT_LIMITS.free;
}

async function hashBlob(blob) {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Secure asset hashing is unavailable in this browser.');
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function serializeUMateCloudChat(chat) {
  const assets = new Map();
  const ancestors = new Set();

  async function visit(value) {
    if (typeof Blob !== 'undefined' && value instanceof Blob) {
      const id = await hashBlob(value);
      assets.set(id, value);
      return {
        [CLOUD_ASSET_MARKER]: true,
        id,
        name: typeof value.name === 'string' ? value.name : '',
        type: value.type || 'application/octet-stream',
        lastModified: Number.isFinite(value.lastModified) ? value.lastModified : 0
      };
    }
    if (!value || typeof value !== 'object') return value;
    if (ancestors.has(value)) {
      throw new Error('The chat contains a circular reference and cannot be synchronized.');
    }
    ancestors.add(value);
    let copy;
    if (Array.isArray(value)) {
      copy = await Promise.all(value.map(visit));
    } else {
      copy = {};
      for (const [key, item] of Object.entries(value)) copy[key] = await visit(item);
    }
    ancestors.delete(value);
    return copy;
  }

  return {
    chat: await visit(chat),
    assets: [...assets.entries()].map(([id, blob]) => ({ id, blob }))
  };
}

export async function hydrateUMateCloudChat(chat, loadAsset) {
  const ancestors = new Set();

  async function visit(value) {
    if (!value || typeof value !== 'object') return value;
    if (value[CLOUD_ASSET_MARKER] === true) {
      const blob = await loadAsset(value.id);
      if (!(blob instanceof Blob)) {
        throw new Error(`Cloud asset ${value.id} returned invalid binary data.`);
      }
      if (typeof File === 'function') {
        return new File([blob], value.name || 'attachment', {
          type: value.type || blob.type || 'application/octet-stream',
          lastModified: Number.isFinite(value.lastModified) ? value.lastModified : 0
        });
      }
      return blob;
    }
    if (ancestors.has(value)) {
      throw new Error('The cloud chat contains a circular reference.');
    }
    ancestors.add(value);
    let copy;
    if (Array.isArray(value)) {
      copy = await Promise.all(value.map(visit));
    } else {
      copy = {};
      for (const [key, item] of Object.entries(value)) copy[key] = await visit(item);
    }
    ancestors.delete(value);
    return copy;
  }

  return visit(chat);
}

export function chooseUMateCloudSyncAction({
  hasLocal,
  hasRemote,
  knownRevision,
  knownLocalUpdatedAt,
  localUpdatedAt,
  remoteRevision
}) {
  if (!hasLocal) return hasRemote ? 'download' : 'skip';
  if (!hasRemote) return knownRevision ? 'conflict' : 'upload';
  if (!knownRevision) {
    return localUpdatedAt === remoteRevision.updatedAt ? 'unchanged' : 'conflict';
  }
  const localChanged = localUpdatedAt !== knownLocalUpdatedAt;
  const remoteChanged = remoteRevision.revision !== knownRevision;
  if (localChanged && remoteChanged) return 'conflict';
  if (remoteChanged) return 'download';
  if (localChanged) return 'upload';
  return 'unchanged';
}
