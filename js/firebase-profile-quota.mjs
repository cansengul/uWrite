import {decodeGlyphKey, decodeGlyphVariants, encodeGlyphKey} from './firebase-glyph-codec.js';

export const MAX_PROFILE_GLYPH_BYTES = 3_145_728;
export const MAX_PROFILE_GLYPH_RECORDS = 4096;
export const MAX_PROFILE_GLYPH_STORED_BYTES = 3_145_728;
export const MAX_PROFILE_GLYPH_RECORD_VALUE_LENGTH = 65_536;

const encoder = new TextEncoder();
const PROFILE_PREFIX = '{"_v":2,"g":{';
const PROFILE_SUFFIX = '}}';

export class ProfileSyncValidationError extends Error {
  constructor(message, status = 400, code = 'invalid_profile_sync') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function byteLength(value) {
  return encoder.encode(value).byteLength;
}

function assertOnlyKeys(value, allowed, label) {
  if (!isRecord(value) || Object.keys(value).some(key => !allowed.includes(key))) {
    throw new ProfileSyncValidationError(`${label} enthält ungültige Felder.`);
  }
}

export function normalizeProfileSyncPayload(payload) {
  assertOnlyKeys(payload, ['requestId', 'session', 'metadata', 'glyphs'], 'Die Synchronisierungsanfrage');
  if (typeof payload.requestId !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(payload.requestId)) {
    throw new ProfileSyncValidationError('Die Anfrage-ID ist ungültig.');
  }
  if (typeof payload.session !== 'string' || payload.session.length < 1 || payload.session.length > 128) {
    throw new ProfileSyncValidationError('Die Synchronisierungssitzung ist ungültig.');
  }

  const metadata = payload.metadata === undefined ? {} : payload.metadata;
  assertOnlyKeys(metadata, ['settings', 'preferences', 'customChars'], 'Die Metadaten');
  for (const [field, maxLength] of Object.entries({
    settings: 4096,
    preferences: 1024,
    customChars: 4096
  })) {
    if (metadata[field] !== undefined &&
        (typeof metadata[field] !== 'string' || metadata[field].length > maxLength)) {
      throw new ProfileSyncValidationError(`Das Metadatenfeld "${field}" ist ungültig.`);
    }
  }

  const glyphs = payload.glyphs === undefined ? [] : payload.glyphs;
  if (!Array.isArray(glyphs) || glyphs.length > MAX_PROFILE_GLYPH_RECORDS) {
    throw new ProfileSyncValidationError('Die Zeichenänderungen überschreiten das Anfrage-Limit.', 413, 'profile_request_too_large');
  }
  const seen = new Set();
  for (const glyph of glyphs) {
    assertOnlyKeys(glyph, ['key', 'value'], 'Ein Zeichen-Datensatz');
    if (typeof glyph.key !== 'string' || !/^(?:[0-9a-f]{1,6})(?:_[0-9a-f]{1,6})*$/.test(glyph.key)) {
      throw new ProfileSyncValidationError('Ein Zeichen-Schlüssel ist ungültig.');
    }
    let character;
    try {
      character = decodeGlyphKey(glyph.key);
    } catch {
      throw new ProfileSyncValidationError('Ein Zeichen-Schlüssel enthält ungültige Unicode-Daten.');
    }
    if (encodeGlyphKey(character) !== glyph.key || seen.has(glyph.key)) {
      throw new ProfileSyncValidationError('Die Zeichenänderungen enthalten doppelte oder nicht kanonische Schlüssel.');
    }
    seen.add(glyph.key);
    if (glyph.value !== null) {
      if (typeof glyph.value !== 'string' ||
          glyph.value.length > MAX_PROFILE_GLYPH_RECORD_VALUE_LENGTH ||
          byteLength(glyph.value) > MAX_PROFILE_GLYPH_RECORD_VALUE_LENGTH) {
        throw new ProfileSyncValidationError('Ein Zeichen-Datensatz überschreitet das Größenlimit.', 413, 'profile_glyph_too_large');
      }
      try {
        decodeGlyphVariants(glyph.value);
      } catch {
        throw new ProfileSyncValidationError('Ein Zeichen-Datensatz enthält ungültige Strichdaten.');
      }
    }
  }

  return {
    requestId: payload.requestId,
    session: payload.session,
    metadata,
    glyphs
  };
}

export function getGlyphUsageEntry(key, value, timestamp = 1_700_000_000_000) {
  let character;
  try {
    character = decodeGlyphKey(key);
  } catch {
    throw new ProfileSyncValidationError('Ein gespeicherter Zeichen-Schlüssel ist ungültig.', 409, 'profile_data_invalid');
  }

  if (value === null) {
    const record = {x: true, r: timestamp};
    return {
      key,
      logicalBytes: 0,
      storedBytes: byteLength(`${JSON.stringify(key)}:${JSON.stringify(record)}`),
      active: 0
    };
  }

  let variants;
  try {
    variants = decodeGlyphVariants(value);
  } catch {
    throw new ProfileSyncValidationError('Ein gespeicherter Zeichen-Datensatz ist ungültig.', 409, 'profile_data_invalid');
  }
  const record = {d: value, r: timestamp};
  return {
    key,
    logicalBytes: byteLength(`${JSON.stringify(character)}:${JSON.stringify(variants)}`),
    storedBytes: byteLength(`${JSON.stringify(key)}:${JSON.stringify(record)}`),
    active: 1
  };
}

export function getStoredGlyphUsageEntry(key, record) {
  if (!isRecord(record) || !Number.isSafeInteger(record.r) || record.r < 0) {
    throw new ProfileSyncValidationError('Ein gespeicherter Zeichen-Datensatz ist ungültig.', 409, 'profile_data_invalid');
  }
  const fields = Object.keys(record);
  if (record.x === true && fields.length === 2 && fields.includes('r') && fields.includes('x')) {
    return getGlyphUsageEntry(key, null, record.r);
  }
  if (typeof record.d === 'string' && fields.length === 2 && fields.includes('r') && fields.includes('d') &&
      record.d.length <= MAX_PROFILE_GLYPH_RECORD_VALUE_LENGTH &&
      byteLength(record.d) <= MAX_PROFILE_GLYPH_RECORD_VALUE_LENGTH) {
    return getGlyphUsageEntry(key, record.d, record.r);
  }
  throw new ProfileSyncValidationError('Ein gespeicherter Zeichen-Datensatz hat ein unbekanntes Format.', 409, 'profile_data_invalid');
}

export function calculateGlyphUsage(rows) {
  const activeRows = rows.filter(row => Number(row.active) === 1);
  const activeBytes = byteLength(PROFILE_PREFIX) + byteLength(PROFILE_SUFFIX) +
    activeRows.reduce((total, row) => total + Number(row.logicalBytes), 0) +
    Math.max(0, activeRows.length - 1);
  const storedBytes = 2 + rows.reduce((total, row) => total + Number(row.storedBytes), 0) +
    Math.max(0, rows.length - 1);
  return {
    recordCount: rows.length,
    activeGlyphCount: activeRows.length,
    activeBytes,
    storedBytes
  };
}

export function assertGlyphUsageWithinQuota(current, next) {
  if (next.recordCount > MAX_PROFILE_GLYPH_RECORDS && next.recordCount > current.recordCount) {
    throw new ProfileSyncValidationError('Das Zeichen-Speicherlimit ist erreicht. Lösche erst nicht mehr benötigte Zeichen.', 413, 'profile_glyph_quota');
  }
  if (next.activeBytes > MAX_PROFILE_GLYPH_BYTES && next.activeBytes > current.activeBytes) {
    throw new ProfileSyncValidationError('Das 3-MiB-Limit für dein Zeichenprofil ist erreicht.', 413, 'profile_glyph_quota');
  }
  if (next.storedBytes > MAX_PROFILE_GLYPH_STORED_BYTES && next.storedBytes > current.storedBytes) {
    throw new ProfileSyncValidationError('Das Speicherlimit für synchronisierte Zeichen ist erreicht.', 413, 'profile_glyph_quota');
  }
}
