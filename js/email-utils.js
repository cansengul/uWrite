export const SUPPORT_EMAIL_THEME_STYLES = `<style>
@media (prefers-color-scheme:dark) {
  .email-bg { background:#101725!important }
  .email-card { background:#1b273a!important;border-color:#30435c!important }
  .email-ink { color:#f2f6ff!important }
  .email-copy { color:#d0dced!important }
  .email-muted { color:#aebfd5!important }
  .email-rule { border-color:#30435c!important }
  .email-message { background:#243750!important;border-color:#5798ed!important }
  .email-message p { color:#d0dced!important }
  .email-badge { background:#243750!important;color:#c9ddf7!important }
}
</style>`;

const WINDOWS_1252_BYTES = new Map([
  ['€', 0x80], ['‚', 0x82], ['ƒ', 0x83], ['„', 0x84], ['…', 0x85], ['†', 0x86],
  ['‡', 0x87], ['ˆ', 0x88], ['‰', 0x89], ['Š', 0x8a], ['‹', 0x8b], ['Œ', 0x8c],
  ['Ž', 0x8e], ['‘', 0x91], ['’', 0x92], ['“', 0x93], ['”', 0x94], ['•', 0x95],
  ['–', 0x96], ['—', 0x97], ['˜', 0x98], ['™', 0x99], ['š', 0x9a], ['›', 0x9b],
  ['œ', 0x9c], ['ž', 0x9e], ['Ÿ', 0x9f]
]);

export function normalizeEmailName(value) {
  const name = String(value).normalize('NFC');
  if (!/(?:Å(?:[žŽ]|\u009e)|Ã[\u00a0-\u00bf])/.test(name)) return name;

  const bytes = [];
  for (const character of name) {
    const codePoint = character.codePointAt(0);
    if (codePoint <= 0xff) bytes.push(codePoint);
    else if (WINDOWS_1252_BYTES.has(character)) bytes.push(WINDOWS_1252_BYTES.get(character));
    else return name;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes)).normalize('NFC');
  } catch {
    return name;
  }
}

export function escapeHtml(value) {
  return String(value).normalize('NFC').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

export function formatEmailParagraphs(value) {
  return String(value).replace(/\r\n?/g, '\n').trim().split(/\n{2,}/).map(paragraph =>
    `<p style="margin:0 0 16px;line-height:1.7;color:#33445b">${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`
  ).join('');
}
