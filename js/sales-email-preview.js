import { getSalesEmailInlineImages } from './sales-email-logos.js';

export function buildSalesEmailPreview({ tier, level, language, theme, pricing, upgradeDiscount = false }) {
  if (!['plus', 'pro'].includes(tier) || !['standard', 'flash', 'mega'].includes(level) ||
      !['de', 'en'].includes(language) || !['light', 'dark'].includes(theme) ||
      typeof upgradeDiscount !== 'boolean' || (upgradeDiscount && tier !== 'pro')) {
    throw new Error('Die Vorschau-Einstellungen sind ungültig.');
  }
  const regular = pricing?.regularPricesCents?.[tier];
  const campaignPrice = pricing?.discountPricesCents?.[level]?.[tier];
  if (pricing?.currency !== 'EUR' || !Number.isSafeInteger(regular) ||
      !Number.isSafeInteger(campaignPrice) || campaignPrice <= 0 || campaignPrice >= regular || regular > 100000) {
    throw new Error('Die Preisdaten für die Vorschau sind ungültig.');
  }

  const discounted = upgradeDiscount ? Math.round(campaignPrice * 0.9) : campaignPrice;
  const [uwriteLogo, umateLogo] = getSalesEmailInlineImages();
  const logoDataUri = image => `data:${image.mimeType};base64,${image.data}`;
  const english = language === 'en';
  const formatPrice = cents => new Intl.NumberFormat(english ? 'en-US' : 'de-DE', {
    style: 'currency',
    currency: 'EUR'
  }).format(cents / 100);
  const name = tier === 'plus' ? 'Plus' : 'Pro';
  const text = english ? {
    badge: 'PREVIEW · NO ACTIVE OFFER',
    eyebrow: upgradeDiscount ? 'A PERSONAL UPGRADE FOR PLUS MEMBERS' : 'A LITTLE EXTRA FOR YOUR LEARNING',
    title: upgradeDiscount ? 'Your personal Plus → Pro upgrade' : `Discover uMate ${name}`,
    greeting: 'Hello,',
    body: upgradeDiscount
      ? 'As a Plus member, move up to uMate Pro at your personal upgrade price—lower than the regular Pro price.'
      : `Get more room for homework, questions and explanations with uMate ${name}.`,
    offer: upgradeDiscount ? 'Your Plus-member upgrade price' : 'Example annual price',
    regular: 'Regular',
    saving: 'example saving',
    currentPlan: 'YOUR PLAN',
    personalUpgrade: 'JUST FOR YOU',
    duration: 'Example offer duration',
    countdown: '72 hours',
    action: upgradeDiscount ? 'Explore your upgrade' : 'Explore the plan',
    note: 'One-year access. This preview does not create an offer or send an email.',
    footer: 'uWrite Sales · This is a visual preview.',
    unsubscribe: 'Unsubscribe link (inactive in preview)'
  } : {
    badge: 'VORSCHAU · KEIN AKTIVES ANGEBOT',
    eyebrow: upgradeDiscount ? 'DEIN PERSÖNLICHES PLUS-UPGRADE' : 'MEHR FREIRAUM FÜR DEIN LERNEN',
    title: upgradeDiscount ? 'Dein persönliches Plus-zu-Pro-Upgrade' : `Entdecke uMate ${name}`,
    greeting: 'Hallo,',
    body: upgradeDiscount
      ? 'Als Plus-Mitglied wechselst du mit deinem persönlichen Upgrade-Preis auf uMate Pro – günstiger als der reguläre Pro-Preis.'
      : `Mit uMate ${name} hast du mehr Platz für Hausaufgaben, Fragen und Erklärungen.`,
    offer: upgradeDiscount ? 'Dein Plus-Upgrade-Preis' : 'Beispielpreis pro Jahr',
    regular: 'Regulär',
    saving: 'Beispiel-Rabatt',
    currentPlan: 'DEIN TARIF',
    personalUpgrade: 'NUR FÜR DICH',
    duration: 'Beispielhafte Angebotsdauer',
    countdown: '72 Stunden',
    action: upgradeDiscount ? 'Upgrade entdecken' : 'Tarif entdecken',
    note: 'Jahreszugang. Diese Vorschau erstellt kein Angebot und versendet keine E-Mail.',
    footer: 'uWrite Sales · Dies ist eine visuelle Vorschau.',
    unsubscribe: 'Abmeldelink (in Vorschau nicht aktiv)'
  };
  const dark = theme === 'dark';
  const outer = dark ? '#101725' : '#f1f5fb';
  const card = dark ? '#1b273a' : '#ffffff';
  const ink = dark ? '#f2f6ff' : '#18253a';
  const muted = dark ? '#b9c9df' : '#596c86';
  const block = dark ? '#263b58' : '#ecf4ff';
  const saving = Math.round((regular - discounted) / regular * 100);
  const upgradePath = upgradeDiscount
    ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:18px;padding:14px 10px;border:1px solid ${dark ? '#3b5474' : '#dce6f2'};border-radius:16px;background:${dark ? '#202f45' : '#f6f9fe'};">
        <div style="flex:1;text-align:center;"><div style="margin-bottom:6px;font-size:9px;font-weight:700;letter-spacing:.5px;color:${muted};">${text.currentPlan}</div><strong style="font-size:12px;">uMate Plus</strong></div>
        <span style="display:inline-block;width:28px;height:28px;border-radius:50%;background:#e6f0ff;color:#3478d5;text-align:center;font-size:20px;font-weight:700;line-height:27px;">→</span>
        <div style="flex:1;text-align:center;"><div style="margin-bottom:3px;font-size:9px;font-weight:700;letter-spacing:.5px;color:#3478d5;">${text.personalUpgrade}</div><img src="${logoDataUri(umateLogo)}" alt="uMate logo" width="30" height="30" style="display:block;width:30px;height:30px;margin:0 auto 2px;"><strong style="font-size:12px;">uMate Pro</strong></div>
      </div>`
    : '';

  return `<!doctype html>
<html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="${theme}"><meta name="supported-color-schemes" content="${theme}"><title>${text.title}</title></head>
<body style="margin:0;padding:32px 12px;background:${outer};font-family:Arial,sans-serif;color:${ink};">
  <div style="max-width:580px;margin:0 auto;">
    <div style="padding:0 5px 20px;">
      <img src="${logoDataUri(uwriteLogo)}" alt="uWrite logo" width="36" height="36" style="display:inline-block;width:36px;height:36px;vertical-align:middle;">
      <span style="margin-left:8px;color:${ink};font-size:21px;font-weight:700;vertical-align:middle;">uWrite</span>
      <span style="margin-left:6px;color:${muted};font-size:12px;vertical-align:middle;">uWrite Sales</span>
    </div>
    <div style="overflow:hidden;border:1px solid ${dark ? '#30435c' : '#dce6f2'};border-radius:22px;background:${card};box-shadow:0 14px 40px rgba(38,70,120,.10);">
      <div style="padding:28px 30px;background-color:#3877dc;background-image:linear-gradient(125deg,#2868c7,#69a9f5);color:#fff;">
        <div style="display:inline-block;padding:7px 10px;border-radius:20px;background:rgba(255,255,255,.2);font-size:10px;letter-spacing:.7px;font-weight:700;">${text.badge}</div>
        <p style="margin:24px 0 8px;font-size:11px;letter-spacing:1.2px;font-weight:700;">${text.eyebrow}</p>
        <h1 style="margin:0;font-size:30px;line-height:1.15;">${text.title}</h1>
      </div>
      <div style="padding:28px 30px 30px;">
        <p style="margin:0 0 10px;line-height:1.6;">${text.greeting}</p>
        <p style="margin:0 0 22px;line-height:1.6;color:${muted};">${text.body}</p>
        <div style="padding:22px;border:1px solid ${dark ? '#3b5474' : '#e2ecf8'};border-radius:18px;background:${block};">
          ${upgradePath}
          <div style="font-size:12px;color:${muted};">${text.offer}</div>
          <div style="margin:8px 0;font-size:32px;font-weight:700;color:#4384df;">${formatPrice(discounted)}</div>
          <div style="font-size:13px;color:${muted};">${text.regular}: <s>${formatPrice(regular)}</s> &nbsp;·&nbsp; ${saving}% ${text.saving}</div>
          <div style="margin-top:18px;padding-top:14px;border-top:1px solid rgba(120,150,190,.25);font-size:13px;color:${ink};">${text.duration}: <strong>${text.countdown}</strong></div>
        </div>
        <div style="display:inline-block;margin:24px 0 0;padding:14px 24px;border-radius:13px;background:linear-gradient(125deg,#3478d5,#5398ec);color:#fff;font-size:14px;font-weight:700;">${text.action} &rarr;</div>
        <p style="margin:18px 0 0;color:${muted};font-size:12px;line-height:1.5;">${text.note}</p>
      </div>
    </div>
    <p style="padding:0 8px;margin:20px 0;color:${muted};font-size:11px;line-height:1.7;">${text.footer}<br>${text.unsubscribe}</p>
  </div>
</body></html>`;
}
