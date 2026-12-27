import { escapeHtml, normalizeEmailName } from './email-utils.js';
import { getReferencedSalesEmailInlineImages } from './sales-email-logos.js';

export function buildSalesEmail({ displayName, language, offer, offers, upgradeUrl, unsubscribeUrl, isTest = false }) {
  const items = offers?.length ? offers : [offer];
  const en = language === 'en';
  const isPlusUpgrade = items.length === 1 && items[0].tier === 'pro' && items[0].upgradeDiscount === true;
  const locale = en ? 'en-GB' : 'de-DE';
  const money = cents => new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(cents / 100);
  const expires = new Intl.DateTimeFormat(locale, {
    dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC'
  }).format(new Date(offer.expiresAt)) + ' UTC';
  const tier = items.length > 1 ? 'Plus & Pro' : offer.tier === 'plus' ? 'Plus' : 'Pro';
  const name = displayName ? ` ${escapeHtml(normalizeEmailName(displayName))}` : '';
  const title = isPlusUpgrade
    ? (en ? 'Your personal Plus → Pro upgrade' : 'Dein persönliches Plus-zu-Pro-Upgrade')
    : (en ? `Discover uMate ${tier}` : `Entdecke uMate ${tier}`);
  const text = en ? {
    greeting: `Hello${name},`,
    description: isPlusUpgrade
      ? 'As a Plus member, move up to uMate Pro with your personal upgrade price—lower than the regular Pro price.'
      : `Make more room for your learning with uMate ${tier}. Your personal offer is ready.`,
    annual: 'Your price for one year', regular: 'Regular price', savings: 'saving',
    upgradePrice: 'Your personal Plus-member upgrade price',
    upgradeDiscount: 'Exclusive price for Plus members',
    currentPlan: 'YOUR PLAN', personalUpgrade: 'JUST FOR YOU', alreadyPlus: 'Already yours',
    ends: 'Offer expires', button: isPlusUpgrade ? 'View your upgrade' : 'View your offer',
    terms: 'One-year access, without automatic renewal. Open your personal offer link to view the price and ask support to arrange the upgrade.',
    testTerms: 'This test link opens a preview only. No offer is activated and no support request is sent.',
    footer: 'You are receiving this email because you opted in to uWrite marketing emails.',
    unsubscribe: 'Unsubscribe from marketing emails',
    testUnsubscribe: 'This test link does not change your marketing email preference.'
  } : {
    greeting: `Hallo${name},`,
    description: isPlusUpgrade
      ? 'Als Plus-Mitglied kannst du jetzt auf uMate Pro wechseln – mit deinem persönlichen Upgrade-Preis, günstiger als der reguläre Pro-Preis.'
      : `Mit uMate ${tier} hast du mehr Freiraum für dein Lernen. Dein persönliches Angebot ist da.`,
    annual: 'Dein Preis für ein Jahr', regular: 'Regulärer Preis', savings: 'Rabatt',
    upgradePrice: 'Dein persönlicher Plus-Upgrade-Preis',
    upgradeDiscount: 'Exklusiver Preis für Plus-Mitglieder',
    currentPlan: 'DEIN TARIF', personalUpgrade: 'NUR FÜR DICH', alreadyPlus: 'Bereits enthalten',
    ends: 'Angebot gültig bis', button: isPlusUpgrade ? 'Upgrade ansehen' : 'Angebot ansehen',
    terms: 'Jahreszugang ohne automatische Verlängerung. Öffne deinen persönlichen Angebotslink, um den Preis anzusehen und die Aktivierung beim Support anzufragen.',
    testTerms: 'Dieser Testlink öffnet nur eine Vorschau. Es wird kein Angebot aktiviert und keine Support-Anfrage gesendet.',
    footer: 'Du erhältst diese E-Mail, weil du Werbe-E-Mails von uWrite zugestimmt hast.',
    unsubscribe: 'Werbe-E-Mails abbestellen',
    testUnsubscribe: 'Dieser Testlink ändert deine Einstellung für Werbe-E-Mails nicht.'
  };
  const prices = items.map(item => {
    const discount = Math.round((item.regularPriceCents - item.offerPriceCents) / item.regularPriceCents * 100);
    const upgrade = item.upgradeDiscount
      ? `<div style="display:inline-block;margin-top:8px;border-radius:999px;padding:6px 9px;background:#3478d5;color:#fff;font-size:11px;font-weight:bold">${text.upgradeDiscount} · −${discount}%</div>`
      : '';
    const savingBadge = item.upgradeDiscount
      ? ''
      : `<div style="display:inline-block;margin:8px 0 0;border-radius:999px;padding:6px 9px;background:#3478d5;color:#fff;font-size:11px;font-weight:bold">−${discount}% ${text.savings}</div>`;
    const priceLabel = isPlusUpgrade ? text.upgradePrice : text.annual;
    return `<div class="price" style="padding:22px;border-radius:16px;background:#ecf4ff;margin-bottom:12px"><div>uMate ${item.tier === 'plus' ? 'Plus' : 'Pro'} · ${priceLabel}</div>${upgrade}${savingBadge}<div style="font-size:32px;font-weight:bold;color:#4384df;margin:8px 0">${money(item.offerPriceCents)}</div><div>${text.regular}: <s>${money(item.regularPriceCents)}</s> &middot; <strong style="color:#3478d5">${discount}% ${text.savings}</strong></div><p style="margin:16px 0 0">${text.ends}: <strong>${expires}</strong></p></div>`;
  }).join('');
  const upgradePath = isPlusUpgrade
    ? `<table class="upgrade-path" role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 18px;border:1px solid #dce6f2;border-radius:16px;background:#f6f9fe"><tr>
<td width="40%" align="center" style="padding:15px 5px"><div style="margin-bottom:7px;font-size:9px;font-weight:bold;letter-spacing:.5px;color:#718096">${text.currentPlan}</div><strong style="font-size:13px;color:#18253a">uMate Plus</strong><div style="margin-top:4px;font-size:10px;color:#718096">${text.alreadyPlus}</div></td>
<td width="16%" align="center" style="padding:10px 0"><span style="display:inline-block;width:29px;height:29px;border-radius:50%;background:#e6f0ff;color:#3478d5;font-size:20px;font-weight:bold;line-height:27px">→</span></td>
<td width="44%" align="center" style="padding:12px 5px"><div style="margin-bottom:4px;font-size:9px;font-weight:bold;letter-spacing:.5px;color:#3478d5">${text.personalUpgrade}</div><img src="cid:umate-logo" alt="uMate" width="27" height="27" style="display:block;width:27px;height:27px;margin:0 auto 3px"><strong style="font-size:13px;color:#18253a">uMate Pro</strong></td>
</tr></table>`
    : '';
  const footer = isTest
    ? `${en
      ? 'TEST EMAIL · Sent only to the requesting admin. No campaign was started and no customers were contacted.'
      : 'TEST-E-MAIL · Nur an die anfragende Admin-Adresse. Es wurde keine Kampagne gestartet und kein Nutzer kontaktiert.'}${unsubscribeUrl
      ? `<br><a href="${escapeHtml(unsubscribeUrl)}" style="color:#4384df">${text.unsubscribe}</a><br>${text.testUnsubscribe}`
      : ''}`
    : `${text.footer}<br><a href="${escapeHtml(unsubscribeUrl)}" style="color:#4384df">${text.unsubscribe}</a>`;
  const testBanner = isTest
    ? `<div class="test-banner" style="padding:10px 30px;background:#eaf3ff;color:#285b9e;font-size:12px;font-weight:bold">${en ? 'TEST CAMPAIGN · No customer emails sent' : 'TESTKAMPAGNE · Keine Nutzer-E-Mails versendet'}</div>`
    : '';
  const html = `<!doctype html><html lang="${en ? 'en' : 'de'}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
<style>@media (prefers-color-scheme:dark){.outer{background:#101725!important}.card{background:#1b273a!important;color:#f2f6ff!important;border-color:#30435c!important}.price{background:#263b58!important;border-color:#3b5474!important}.upgrade-path{background:#202f45!important;border-color:#3b5474!important}.upgrade-path strong{color:#f2f6ff!important}.muted{color:#bdcce1!important}.test-banner{background:#243750!important;color:#c9ddf7!important}.price p{color:#d0dced!important}}</style></head>
<body class="outer" style="margin:0;padding:36px 12px;background:#f1f5fb;font-family:Arial,sans-serif;color:#18253a">
<div style="max-width:580px;margin:auto"><div style="padding:0 6px 18px;font-size:21px;font-weight:bold;color:#4384df"><img src="cid:uwrite-logo" alt="uWrite logo" width="34" height="34" style="display:inline-block;width:34px;height:34px;vertical-align:middle"> <span style="vertical-align:middle">uWrite</span> <span style="font-size:12px;font-weight:normal;color:#718096">Sales</span></div>
<div class="card" style="overflow:hidden;border:1px solid #dce6f2;border-radius:22px;background:#fff;color:#18253a;box-shadow:0 14px 40px rgba(38,70,120,.10)">
${testBanner}
<div style="padding:30px;background-color:#3877dc;background-image:linear-gradient(125deg,#2868c7,#69a9f5);color:#fff"><div style="display:inline-block;padding:6px 10px;border-radius:20px;background:rgba(255,255,255,.18);font-size:10px;letter-spacing:.8px;font-weight:bold">uMATE ${tier.toUpperCase()}</div><h1 style="font-size:29px;line-height:1.15;margin:18px 0 0">${title}</h1></div>
<div style="padding:28px 30px"><p style="margin:0 0 12px">${text.greeting}</p><p class="muted" style="line-height:1.6;color:#596c86;margin:0 0 20px">${text.description}</p>
${upgradePath}${prices}
<p style="margin:24px 0"><a href="${escapeHtml(upgradeUrl)}" style="display:inline-block;padding:13px 21px;border-radius:13px;background-color:#4384df;background-image:linear-gradient(125deg,#3478d5,#5398ec);color:#fff;text-decoration:none;font-weight:bold">${text.button} &rarr;</a></p><p class="muted" style="font-size:12px;line-height:1.6;color:#596c86;margin:0">${isTest ? text.testTerms : text.terms}</p></div></div>
<p class="muted" style="padding:0 8px;color:#596c86;font-size:11px;line-height:1.7">${footer}</p></div></body></html>`;
  return {
    fromName: 'uWrite Sales',
    subject: `${isTest ? '[TEST] ' : ''}${title}`,
    body: html,
    contentType: 'text/html',
    inlineImages: getReferencedSalesEmailInlineImages(html)
  };
}
