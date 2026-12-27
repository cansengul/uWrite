import { escapeHtml, normalizeEmailName, SUPPORT_EMAIL_THEME_STYLES } from './email-utils.js';
import { getReferencedSalesEmailInlineImages } from './sales-email-logos.js';

export function buildMigrationRewardEmail({ displayName, language, expiresAt }) {
  const en = language === 'en';
  const name = typeof displayName === 'string' ? normalizeEmailName(displayName).trim() : '';
  const greeting = en
    ? `Hello${name ? ` ${escapeHtml(name)}` : ''},`
    : `Hallo${name ? ` ${escapeHtml(name)}` : ''},`;
  const expiry = new Intl.DateTimeFormat(en ? 'en-US' : 'de-DE', {
    dateStyle: 'long',
    timeZone: 'Europe/Berlin'
  }).format(new Date(expiresAt));
  const subject = en ? 'Your uMate Plus thank-you reward' : 'Dein uMate-Plus-Dankeschön';
  const title = en ? 'Thank you for joining uWrite!' : 'Danke, dass du zu uWrite wechselst!';
  const reward = en
    ? 'As a thank-you for bringing your MagicWrite account, we activated <strong>7 days of uMate Plus</strong> for you.'
    : 'Als Dankeschön für deinen Wechsel von MagicWrite haben wir <strong>7 Tage uMate Plus</strong> für dich freigeschaltet.';
  const expiryCopy = en
    ? `Your reward is available until ${escapeHtml(expiry)}.`
    : `Deine Belohnung ist bis zum ${escapeHtml(expiry)} aktiv.`;
  const signature = en ? 'Enjoy writing!<br><strong>The uWrite Team</strong>' : 'Viel Freude beim Schreiben!<br><strong>Dein uWrite-Team</strong>';
  const html = `<!doctype html>
<html lang="${en ? 'en' : 'de'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
${SUPPORT_EMAIL_THEME_STYLES}</head>
<body class="email-bg" style="margin:0;padding:0;background:#f1f5fb;font-family:Arial,Helvetica,sans-serif;color:#18253a">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(subject)}</div>
<table class="email-bg" role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f1f5fb">
<tr><td align="center" style="padding:36px 14px">
<table class="email-card" role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:580px;border:1px solid #dce6f2;border-radius:22px;background:#ffffff;overflow:hidden">
<tr><td style="padding:22px 26px;background-color:#3877dc;background-image:linear-gradient(125deg,#2868c7,#69a9f5);color:#ffffff">
<img src="cid:uwrite-logo" alt="uWrite" width="34" height="34" style="display:inline-block;width:34px;height:34px;object-fit:contain;vertical-align:middle">
<span style="margin-left:8px;color:#ffffff;font-size:19px;font-weight:700;vertical-align:middle">uWrite</span>
</td></tr>
<tr><td class="email-ink" style="padding:30px 28px;color:#18253a">
<h1 class="email-ink" style="margin:0 0 20px;font-size:21px;line-height:1.35;color:#18253a">${escapeHtml(title)}</h1>
<p class="email-copy" style="margin:0 0 16px;font-size:14px;line-height:1.65;color:#33445b">${greeting}</p>
<div class="email-message" style="border-radius:14px;padding:17px 18px;background:#f3f7fc;font-size:14px;line-height:1.65;color:#33445b">${reward}<br><br>${expiryCopy}</div>
<p class="email-copy" style="margin:24px 0 0;font-size:14px;line-height:1.65;color:#33445b">${signature}</p>
</td></tr>
<tr><td class="email-rule email-muted" style="padding:16px 28px;border-top:1px solid #e8eef5;color:#718096;font-size:12px;line-height:1.5">uWrite · Diese E-Mail informiert dich über eine Änderung an deinem Konto.</td></tr>
</table></td></tr></table></body></html>`;
  return {
    subject,
    body: html,
    contentType: 'text/html',
    inlineImages: getReferencedSalesEmailInlineImages(html)
  };
}
