const ADDRESS = 'support.uwrite@gmail.com';
const TIMEOUT_MS = 20000;

export function getGmailAppPassword(env) {
  const password = typeof env.GMAIL_APP_PASSWORD === 'string'
    ? env.GMAIL_APP_PASSWORD.replace(/ /g, '')
    : '';
  if (!/^[a-z]{16}$/i.test(password)) {
    throw new Error('Das Gmail-App-Passwort fehlt oder ist ungültig.');
  }
  return password;
}

export class GmailDeliveryError extends Error {
  constructor(message, outcome, retryable = false) {
    super(message);
    this.outcome = outcome;
    this.retryable = retryable;
  }
}

function base64Utf8(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function wrapBase64(value) {
  return value.match(/.{1,76}/g)?.join('\r\n') || '';
}

function isValidInlineImage(image) {
  return image && typeof image === 'object' &&
    typeof image.contentId === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(image.contentId) &&
    image.mimeType === 'image/png' &&
    typeof image.filename === 'string' && /^[A-Za-z0-9._-]{1,100}\.png$/.test(image.filename) &&
    typeof image.data === 'string' && image.data.length > 0 && image.data.length <= 1000000 &&
    image.data.length % 4 === 0 && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(image.data);
}

function encodeSubject(subject) {
  const words = [];
  let chunk = '';
  for (const character of subject) {
    if (new TextEncoder().encode(chunk + character).length > 42) {
      words.push(`=?UTF-8?B?${base64Utf8(chunk)}?=`);
      chunk = '';
    }
    chunk += character;
  }
  if (chunk) words.push(`=?UTF-8?B?${base64Utf8(chunk)}?=`);
  return words.join('\r\n ');
}

export async function sendGmailMessage(connect, password, message, beforeData = async () => {}) {
  const fromName = message.fromName || 'uWrite Support';
  if (!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(message.to) ||
      typeof message.subject !== 'string' || /[\r\n]/.test(message.subject) ||
      typeof fromName !== 'string' || !fromName.trim() || /[\r\n<>]/.test(fromName) ||
      typeof message.body !== 'string' || !['text/plain', 'text/html'].includes(message.contentType)) {
    throw new GmailDeliveryError('Ungültige E-Mail.', 'failed');
  }
  const inlineImages = message.inlineImages === undefined ? [] : message.inlineImages;
  if (!Array.isArray(inlineImages) || inlineImages.length > 4 ||
      inlineImages.some(image => !isValidInlineImage(image)) ||
      (inlineImages.length > 0 && message.contentType !== 'text/html')) {
    throw new GmailDeliveryError('Ungültige E-Mail.', 'failed');
  }
  let socket;
  try {
    socket = connect(
      { hostname: 'smtp.gmail.com', port: 465 },
      { secureTransport: 'on' }
    );
  } catch {
    console.error('uWrite Gmail SMTP failed: stage=connection error=connection_error');
    throw new GmailDeliveryError('Der Gmail-SMTP-Versand ist fehlgeschlagen.', 'failed', true);
  }
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let buffer = '';
  let timer;
  let stage = 'connection';
  let timedOut = false;

  async function reply(expected) {
    let responseCode = '';
    for (;;) {
      let end = buffer.indexOf('\r\n');
      while (end === -1) {
        const { value, done } = await reader.read();
        if (done) throw new Error('connection_closed');
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > 16384) throw new Error('response_too_large');
        end = buffer.indexOf('\r\n');
      }
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const match = /^(\d{3})([ -])/.exec(line);
      if (!match || (responseCode && match[1] !== responseCode)) {
        throw new Error('invalid_response');
      }
      responseCode = match[1];
      if (match[2] === ' ') {
        if (!expected.includes(Number(responseCode))) throw new Error(`smtp_${responseCode}`);
        return;
      }
    }
  }

  async function command(value, expected) {
    await writer.write(encoder.encode(`${value}\r\n`));
    await reply(expected);
  }

  async function send() {
    await socket.opened;
    await reply([220]);
    stage = 'greeting';
    await command('EHLO uwrite.local', [250]);
    stage = 'authentication';
    await command('AUTH LOGIN', [334]);
    await command(btoa(ADDRESS), [334]);
    await command(btoa(password), [235]);
    stage = 'envelope';
    await command(`MAIL FROM:<${ADDRESS}>`, [250]);
    await command(`RCPT TO:<${message.to}>`, [250, 251]);
    await command('DATA', [354]);
    await beforeData();
    if (timedOut) throw new Error('timeout');
    stage = 'delivery';
    const boundary = inlineImages.length ? `uwrite-${crypto.randomUUID()}` : '';
    const body = inlineImages.length
      ? [
          `--${boundary}`,
          `${message.contentType === 'text/html' ? 'Content-Type: text/html' : 'Content-Type: text/plain'}; charset=UTF-8`,
          'Content-Transfer-Encoding: base64',
          '',
          wrapBase64(base64Utf8(message.body)),
          ...inlineImages.flatMap(image => [
            `--${boundary}`,
            `Content-Type: ${image.mimeType}`,
            'Content-Transfer-Encoding: base64',
            `Content-ID: <${image.contentId}>`,
            `Content-Disposition: inline; filename="${image.filename}"`,
            '',
            wrapBase64(image.data)
          ]),
          `--${boundary}--`
        ].join('\r\n')
      : wrapBase64(base64Utf8(message.body));
    const headers = [
      `From: ${fromName} <${ADDRESS}>`,
      `To: <${message.to}>`,
      `Reply-To: ${ADDRESS}`,
      `Subject: ${encodeSubject(message.subject)}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${crypto.randomUUID()}@uwrite.local>`,
      'MIME-Version: 1.0',
      inlineImages.length
        ? `Content-Type: multipart/related; boundary="${boundary}"`
        : `Content-Type: ${message.contentType}; charset=UTF-8`,
      ...(inlineImages.length ? [] : ['Content-Transfer-Encoding: base64']),
      '',
      body,
      ''
    ].join('\r\n');
    await command(`${headers}.`, [250]);
  }

  try {
    await Promise.race([
      send(),
      new Promise((_, reject) => {
        timer = setTimeout(() => { timedOut = true; reject(new Error('timeout')); }, TIMEOUT_MS);
      })
    ]);
  } catch (error) {
    const detail = /^smtp_\d{3}$/.test(error?.message) ? error.message : 'connection_error';
    if (error instanceof GmailDeliveryError) throw error;
    console.error(`uWrite Gmail SMTP failed: stage=${stage} error=${detail}`);
    const smtpCode = /^smtp_(\d{3})$/.exec(error?.message);
    const uncertain = stage === 'delivery' && !smtpCode;
    throw new GmailDeliveryError(
      uncertain
        ? 'Der Versandstatus ist unklar. Bitte das Support-Postfach prüfen, bevor du erneut sendest.'
        : 'Der Gmail-SMTP-Test ist fehlgeschlagen. Bitte Secret und Worker-Protokoll prüfen.',
      uncertain ? 'uncertain' : 'failed',
      !uncertain && (!smtpCode || smtpCode[1][0] === '4')
    );
  } finally {
    clearTimeout(timer);
    try {
      await socket.close();
    } catch {
      console.warn('uWrite Gmail SMTP socket could not be closed.');
    }
  }
}

export function sendGmailTestMessage(connect, password) {
  return sendGmailMessage(connect, password, {
    to: ADDRESS,
    subject: 'uWrite SMTP test',
    contentType: 'text/plain',
    body: 'This test message was sent by the uWrite Cloudflare Worker.'
  });
}
