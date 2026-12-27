import { escapeHtml, formatEmailParagraphs, normalizeEmailName, SUPPORT_EMAIL_THEME_STYLES } from './email-utils.js';
import { getReferencedSalesEmailInlineImages } from './sales-email-logos.js';

function emailBrandHeader() {
  return `<tr><td style="padding:22px 26px;background-color:#3877dc;background-image:linear-gradient(125deg,#2868c7,#69a9f5);color:#ffffff">
<img src="cid:uwrite-logo" alt="uWrite" width="34" height="34" style="display:inline-block;width:34px;height:34px;object-fit:contain;vertical-align:middle">
<span style="margin-left:8px;color:#ffffff;font-size:19px;font-weight:700;vertical-align:middle">uWrite</span>
<span style="margin-left:6px;color:#eaf3ff;font-size:13px;vertical-align:middle">Support</span>
</td></tr>`;
}

export function buildSupportEmail({ displayName, language, subject, message, unsubscribeUrl, isTest = false }) {
  const en = language === 'en';
  const name = typeof displayName === 'string' ? normalizeEmailName(displayName).trim() : '';
  const greeting = en ? `Hello${name ? ` ${escapeHtml(name)}` : ''},` : `Hallo${name ? ` ${escapeHtml(name)}` : ''},`;
  const signature = en
    ? 'Best regards,<br><strong>The uWrite Support Team</strong>'
    : 'Viele Grüße,<br><strong>Dein uWrite Support-Team</strong>';
  const footer = 'uWrite Support';
  const unsubscribeFooter = unsubscribeUrl
    ? `<br><br><a href="${escapeHtml(unsubscribeUrl)}" style="color:#4384df;font-size:12px">${en ? 'Test unsubscribe link' : 'Abmeldelink testen'}</a>${isTest ? `<br><span style="font-size:11px">${en ? 'This test link does not change your marketing preference.' : 'Dieser Testlink ändert deine Einstellung für Werbe-E-Mails nicht.'}</span>` : ''}`
    : '';
  const html = `<!doctype html>
<html lang="${en ? 'en' : 'de'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
${SUPPORT_EMAIL_THEME_STYLES}</head>
<body class="email-bg" style="margin:0;padding:0;background:#f1f5fb;font-family:Arial,Helvetica,sans-serif;color:#18253a">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(subject)}</div>
<table class="email-bg" role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f1f5fb">
<tr><td align="center" style="padding:36px 14px">
<table class="email-card" role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:580px;border:1px solid #dce6f2;border-radius:22px;background:#ffffff;overflow:hidden">
${emailBrandHeader()}
<tr><td class="email-ink" style="padding:30px 28px;color:#18253a">
<h1 class="email-ink" style="margin:0 0 20px;font-size:21px;line-height:1.35;color:#18253a">${escapeHtml(subject)}</h1>
<p class="email-copy" style="margin:0 0 16px;font-size:14px;line-height:1.65;color:#33445b">${greeting}</p>
<div class="email-message" style="border-radius:14px;padding:17px 18px;background:#f3f7fc;font-size:14px;line-height:1.65;color:#33445b">${formatEmailParagraphs(message)}</div>
<p class="email-copy" style="margin:24px 0 0;font-size:14px;line-height:1.65;color:#33445b">${signature}</p>
</td></tr>
<tr><td class="email-rule email-muted" style="padding:16px 28px;border-top:1px solid #e8eef5;color:#718096;font-size:12px;line-height:1.5">
${footer}${unsubscribeFooter}
</td></tr></table>
</td></tr></table>
</body></html>`;
  return { subject, body: html, contentType: 'text/html', inlineImages: getReferencedSalesEmailInlineImages(html) };
}

export function buildSupportNotificationEmail({ uid, email, displayName, subject, message, planTier, unsubscribeUrl, isTest = false }) {
  const requestType = planTier ? `Tarifanfrage: uMate ${planTier.toUpperCase()}` : 'Neue Support-Nachricht';
  const name = normalizeEmailName(displayName || email || uid);
  const unsubscribeFooter = unsubscribeUrl
    ? `<p class="email-muted" style="margin:18px 0 0;color:#718096;font-size:12px;line-height:1.5"><a href="${escapeHtml(unsubscribeUrl)}" style="color:#4384df">${isTest ? 'Abmeldelink testen' : 'Werbe-E-Mails abbestellen'}</a>${isTest ? '<br>Dieser Testlink ändert deine Einstellung für Werbe-E-Mails nicht.' : ''}</p>`
    : '';
  const html = `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
${SUPPORT_EMAIL_THEME_STYLES}</head>
<body class="email-bg" style="margin:0;padding:0;background:#f1f5fb;font-family:Arial,Helvetica,sans-serif;color:#18253a">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(requestType)} · ${escapeHtml(name)}</div>
<table class="email-bg" role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f1f5fb">
<tr><td align="center" style="padding:36px 14px">
<table class="email-card" role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:580px;border:1px solid #dce6f2;border-radius:22px;background:#ffffff;overflow:hidden">
${emailBrandHeader()}
<tr><td class="email-ink" style="padding:28px;color:#18253a">
<p class="email-badge" style="display:inline-block;margin:0 0 10px;border-radius:20px;padding:6px 10px;background:#eaf3ff;color:#2f68b3;font-size:11px;font-weight:700">${escapeHtml(requestType)}</p>
<h1 class="email-ink" style="margin:0 0 20px;font-size:21px;line-height:1.35;color:#18253a">${escapeHtml(subject)}</h1>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 20px">
<tr><td class="email-rule email-muted" style="padding:9px 0;border-bottom:1px solid #e8eef5;color:#718096;font-size:12px">Nutzer</td><td class="email-rule email-copy" align="right" style="padding:9px 0;border-bottom:1px solid #e8eef5;color:#33445b;font-size:13px;font-weight:600">${escapeHtml(name)}</td></tr>
<tr><td class="email-rule email-muted" style="padding:9px 0;border-bottom:1px solid #e8eef5;color:#718096;font-size:12px">E-Mail</td><td class="email-rule email-copy" align="right" style="padding:9px 0;border-bottom:1px solid #e8eef5;color:#33445b;font-size:13px">${escapeHtml(email)}</td></tr>
<tr><td class="email-muted" style="padding:9px 0;color:#718096;font-size:12px">User-ID</td><td class="email-copy" align="right" style="padding:9px 0;color:#33445b;font-size:12px"><code>${escapeHtml(uid)}</code></td></tr>
</table>
<div class="email-message" style="border:1px solid #e4edf8;border-left:3px solid #4384df;border-radius:12px;padding:15px 17px;background:#f3f7fc;color:#33445b;font-size:14px;line-height:1.65">${formatEmailParagraphs(message)}</div>
<p class="email-muted" style="margin:22px 0 0;color:#718096;font-size:12px;line-height:1.5">Antworten im Support-Verlauf des uWrite-Admin-Dashboards.</p>
${unsubscribeFooter}
</td></tr></table>
</td></tr></table>
</body></html>`;
  return {
    subject: `[uWrite Support] ${requestType}: ${subject}`,
    body: html,
    contentType: 'text/html',
    inlineImages: getReferencedSalesEmailInlineImages(html)
  };
}
