const DAILY_QUOTA_ERROR = /(?:daily|weekly).{0,40}(?:token[- ]?limit|AI credit limit)|(?:tägliche|wöchentliche)(?:s|n)? (?:token[- ]?limit|KI-credit-limit)|tokenlimit aller gemini-api-konten|global(?:e|en) tägliche(?:s|n)? gemini-tokenlimit|global.{0,40}KI-credit-kontingent|daily.{0,40}(?:chart|table).{0,30}quota|tägliche(?:s|n)? kontingent für diagramme und tabellen/i;
const TRANSIENT_GEMINI_ERROR = /gemini|high demand|spikes?|resource[_\s-]*exhausted|overload(?:ed|ing)?|temporarily unavailable|rate.?limit|quota/i;

export function isRetryableUMateError(status, message) {
  const text = String(message || '');
  if (DAILY_QUOTA_ERROR.test(text)) return false;
  const transientStatus = status === 429 || status === 503;
  return transientStatus
    ? TRANSIENT_GEMINI_ERROR.test(text)
    : /high demand|spikes?|resource[_\s-]*exhausted|overload(?:ed|ing)?/i.test(text);
}

export function getUMateRetryStatus(language) {
  return language === 'en'
    ? 'This is taking a little longer than usual due to high demand – retrying automatically …'
    : 'Die Anfrage dauert aktuell etwas länger als normalerweise – ich versuche es automatisch erneut …';
}

export function getUMateRetryFailure(language) {
  return language === 'en'
    ? 'The AI service is very busy right now. Please try again in a few minutes.'
    : 'Der KI-Dienst ist gerade stark ausgelastet. Bitte versuche es in ein paar Minuten erneut.';
}

const RESULT_LIFETIME_MS = 24 * 60 * 60 * 1000;

export async function awaitUMateBackgroundResult({
  workerUrl,
  requestId,
  createdAt,
  body,
  contentType,
  getToken,
  onWait,
  fetchRequest = fetch,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  now = () => Date.now()
}) {
  const url = new URL(`requests/${requestId}`, workerUrl).href;
  let checking = true;
  let submitted = false;
  let delay = 1000;
  let pollDelay = 1000;
  while (true) {
    if (!Number.isFinite(createdAt) || now() - createdAt >= RESULT_LIFETIME_MS) {
      throw new Error('Das zwischengespeicherte Anfrageergebnis ist abgelaufen. Bitte sende die Nachricht erneut.');
    }
    let response;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const token = await getToken();
      const headers = { Authorization: `Bearer ${token}` };
      if (!checking && !submitted && contentType) headers['Content-Type'] = contentType;
      response = await fetchRequest(url, {
        method: checking || submitted ? 'GET' : 'POST',
        headers,
        ...(!checking && !submitted ? { body } : {}),
        signal: controller.signal
      });
    } catch (error) {
      onWait?.(error);
      await sleep(delay);
      delay = Math.min(delay * 2, 10000);
      continue;
    } finally {
      clearTimeout(timeout);
    }
    if (response.status >= 500) {
      onWait?.();
      await sleep(delay);
      delay = Math.min(delay * 2, 10000);
      continue;
    }
    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error(`Die Hintergrundanfrage lieferte eine ungültige Antwort (HTTP ${response.status}).`);
    }
    if (checking && response.status === 404 && data?.code === 'background_request_not_found') {
      checking = false;
      continue;
    }
    if (!response.ok) return { status: response.status, result: data };
    if (!data || !['pending', 'complete'].includes(data.state)) {
      throw new Error('Die Hintergrundanfrage lieferte einen ungültigen Status.');
    }
    if ((checking || submitted) && data.state === 'complete') {
      if (!Number.isInteger(data.status) || !data.result || typeof data.result !== 'object') {
        throw new Error('Das Ergebnis der Hintergrundanfrage ist ungültig.');
      }
      return { status: data.status, result: data.result };
    }
    checking = false;
    submitted = true;
    delay = 1000;
    await sleep(pollDelay);
    pollDelay = Math.min(pollDelay * 2, 8000);
  }
}
