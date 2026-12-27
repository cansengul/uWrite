import { getScoreGaugeAppearance } from './score-gauge.js';

const textToolState = {
  inFlight: false,
  inFlightMode: null,
  originalText: '',
  humanizedText: '',
  humanizedAnalysis: null,
  humanizedChanges: [],
  appliedRewriteText: '',
  lastAnalyzedText: '',
  analysisCache: null,
  score: null
};
const MIN_TEXT_TOOL_WORDS = 80;
const TEXT_TOOL_JOB_PREFIX = 'uwrite-text-tool-job:';

function getTextToolJob(uid) {
  const saved = localStorage.getItem(`${TEXT_TOOL_JOB_PREFIX}${uid}`);
  if (!saved) return null;
  const job = JSON.parse(saved);
  if (job.uid !== uid || !/^[A-Za-z0-9_-]{8,90}$/.test(job.id) ||
      !['analyze', 'humanize'].includes(job.mode) || typeof job.text !== 'string' ||
      !Number.isFinite(job.createdAt) || !['de', 'en'].includes(job.language)) {
    throw new Error('Die gespeicherte Textanfrage ist ungültig.');
  }
  return job;
}

function saveTextToolJob(job) {
  try {
    localStorage.setItem(`${TEXT_TOOL_JOB_PREFIX}${job.uid}`, JSON.stringify(job));
  } catch (error) {
    console.error('uMate: Textanfrage konnte nicht gespeichert werden.', error);
    throw Object.assign(new Error(isEnglish()
      ? 'The text request could not be saved on this device.'
      : 'Die Textanfrage konnte auf diesem Gerät nicht gespeichert werden.'), { code: 'text_job_storage' });
  }
}

function removeTextToolJob(job) {
  if (getTextToolJob(job.uid)?.id === job.id) {
    localStorage.removeItem(`${TEXT_TOOL_JOB_PREFIX}${job.uid}`);
  }
}

function startTextToolJob(mode, text, existingJob) {
  if (existingJob) return existingJob;
  const user = window.fbAuth?.currentUser;
  if (!user) throw new Error(textToolLabel('auth'));
  const previous = getTextToolJob(user.uid);
  if (previous && !previous.result) {
    throw new Error(isEnglish()
      ? 'A previous text request is still being restored.'
      : 'Eine vorherige Textanfrage wird noch wiederhergestellt.');
  }
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().replace(/-/g, '')
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const job = {
    id: `text_${Date.now().toString(36)}_${random}`,
    uid: user.uid,
    createdAt: Date.now(),
    mode,
    text,
    language: isEnglish() ? 'en' : 'de'
  };
  saveTextToolJob(job);
  return job;
}

function resumeTextToolJob() {
  const user = window.fbAuth?.currentUser;
  if (!user || textToolState.inFlight || !navigator.onLine || typeof window.callUMateTextTool !== 'function') return;
  try {
    const job = getTextToolJob(user.uid);
    if (!job) return;
    if (job.result && getCurrentText().trim() !== job.text) return;
    if (job.mode === 'analyze') void analyzeUMateText({ showResult: true, job });
    else void humanizeUMateText(job);
  } catch (error) {
    console.error('uMate: Gespeicherte Textanfrage konnte nicht wiederhergestellt werden.', error);
    window.showToast?.(error.message);
  }
}

function getTextArea() {
  return document.getElementById('txt');
}

function isEnglish() {
  return window.getAppLanguage?.() === 'en';
}

function textToolLabel(key) {
  const labels = {
    analysis: isEnglish() ? 'Text check' : 'Textprüfung',
    analyzeAction: isEnglish() ? 'Check text' : 'Text prüfen',
    humanize: isEnglish() ? 'Natural rewrite' : 'Natürlich umschreiben',
    humanizeAction: isEnglish() ? 'Rewrite naturally' : 'Natürlich umschreiben',
    working: isEnglish() ? 'uMate is working…' : 'uMate arbeitet…',
    empty: isEnglish() ? 'Enter text to analyze it.' : 'Gib Text ein, um ihn zu analysieren.',
    minWords: isEnglish()
      ? `Enter at least ${MIN_TEXT_TOOL_WORDS} words to continue.`
      : `Gib mindestens ${MIN_TEXT_TOOL_WORDS} Wörter ein, um fortzufahren.`,
    auth: isEnglish() ? 'Please sign in to use uMate.' : 'Melde dich an, um uMate zu verwenden.',
    accessTitle: isEnglish() ? 'Rewrite text naturally' : 'Texte natürlich umschreiben',
    accessDescription: isEnglish()
      ? 'uMate helps make your text clearer and more natural. Compare the changes before applying them.'
      : 'uMate hilft dir, deinen Text verständlicher und natürlicher zu formulieren. Vergleiche die Änderungen, bevor du sie übernimmst.',
    accessAuth: isEnglish()
      ? 'Sign in is required to analyze or rewrite text.'
      : 'Zum Analysieren oder Umschreiben ist eine Anmeldung erforderlich.',
    accessOffline: isEnglish()
      ? 'An internet connection is required to analyze or rewrite text.'
      : 'Zum Analysieren oder Umschreiben ist eine Internetverbindung erforderlich.',
    accessOfflineAuth: isEnglish()
      ? 'An internet connection and sign-in are required to analyze or rewrite text.'
      : 'Zum Analysieren oder Umschreiben sind eine Internetverbindung und eine Anmeldung erforderlich.',
    accessLogin: isEnglish() ? 'Sign in / Sign up' : 'Anmelden / Registrieren',
    invalid: isEnglish()
      ? 'The rewrite could not be completed. Please try again.'
      : 'Die Umschreibung konnte nicht abgeschlossen werden. Bitte versuche es erneut.',
    discard: isEnglish() ? 'Discard' : 'Verwerfen',
    adopt: isEnglish() ? 'Apply' : 'Übernehmen',
    close: isEnglish() ? 'Close' : 'Schließen',
    noAnalysis: isEnglish() ? 'No text check yet' : 'Noch keine Textprüfung',
    analysisHint: isEnglish()
      ? `Enter at least ${MIN_TEXT_TOOL_WORDS} words to analyze or rewrite text.`
      : `Gib mindestens ${MIN_TEXT_TOOL_WORDS} Wörter ein, um Text zu analysieren oder umzuschreiben.`,
    insufficientRewrite: isEnglish()
      ? 'The rewritten text is too short for a meaningful result.'
      : 'Die neue Fassung ist für ein aussagekräftiges Ergebnis zu kurz.',
    rewriteScoreUnavailable: isEnglish()
      ? 'No result is available right now.'
      : 'Gerade ist kein Ergebnis verfügbar.',
    score: isEnglish() ? 'AI-text pattern check' : 'KI-Muster prüfen',
    humanizeScore: isEnglish() ? 'AI-like patterns in the new text' : 'KI-Muster in der neuen Fassung',
    detectorDisclaimer: isEnglish()
      ? 'This is only an estimate, not a certainty. It can be less reliable for short, heavily edited, or unusual text.'
      : 'Dies ist nur eine Einschätzung, keine Gewissheit. Bei kurzem, stark bearbeitetem oder ungewöhnlichem Text kann das Ergebnis weniger verlässlich sein.',
    beforeAfter: isEnglish() ? 'Before → After' : 'Vorher → Nachher',
    removed: isEnglish() ? 'Removed' : 'Entfernt',
    added: isEnglish() ? 'New' : 'Neu',
    unchanged: isEnglish() ? 'Unchanged' : 'Unverändert',
    diffPreview: isEnglish()
      ? 'Diff preview: red strikethrough means removed, green means new, and gray means unchanged.'
      : 'Diff-Vorschau: rot durchgestrichen bedeutet entfernt, grün bedeutet neu, grau bedeutet unverändert',
    maximizeDiff: isEnglish() ? 'Maximize diff editor' : 'Diff-Editor maximieren',
    minimizeDiff: isEnglish() ? 'Restore diff editor' : 'Diff-Editor verkleinern',
    diffDialog: isEnglish() ? 'Before-and-after diff' : 'Vorher-Nachher-Diff',
    fullscreenDiff: isEnglish() ? 'Diff preview in full screen' : 'Diff-Vorschau im Vollbild'
  };
  return labels[key] || key;
}

function setHidden(element, hidden) {
  if (element) element.hidden = hidden;
}

function updateTextToolLanguage() {
  const setText = (id, key) => {
    const element = document.getElementById(id);
    if (element) element.textContent = textToolLabel(key);
  };
  const setAttributes = (id, key) => {
    const element = document.getElementById(id);
    if (!element) return;
    const label = textToolLabel(key);
    element.setAttribute('aria-label', label);
    element.title = label;
  };

  setText('umate-text-skeleton-status', 'working');
  setText('umate-text-access-title', 'accessTitle');
  setText('umate-text-access-description', 'accessDescription');
  setText('umate-text-access-login', 'accessLogin');
  updateTextToolAccessLanguage();
  setText('umate-text-analysis-placeholder-title', 'noAnalysis');
  setText('umate-text-analysis-placeholder-description', 'analysisHint');
  setText('umate-text-diff-title', 'beforeAfter');
  setText('umate-text-diff-removed-label', 'removed');
  setText('umate-text-diff-added-label', 'added');
  setText('umate-text-diff-unchanged-label', 'unchanged');
  setText('umate-text-humanize-score-label', 'humanizeScore');
  setText('umate-text-humanize-discard-label', 'discard');
  setText('umate-text-humanize-adopt-label', 'adopt');
  setText('umate-text-analyze-label', 'analyzeAction');
  setText('umate-text-humanize-label', 'humanizeAction');
  setText('umate-text-diff-fullscreen-title', 'beforeAfter');
  setAttributes('umate-text-tool-close', 'close');
  setAttributes('umate-text-humanize-trigger', 'humanizeAction');
  setAttributes('umate-text-diff-maximize', 'maximizeDiff');
  setAttributes('umate-text-diff-fullscreen-close', 'minimizeDiff');

  const scoreGauge = document.getElementById('umate-text-score-gauge');
  if (scoreGauge) scoreGauge.setAttribute('aria-label', textToolLabel('score'));
  const diffDialog = document.getElementById('umate-text-diff-fullscreen');
  if (diffDialog) diffDialog.setAttribute('aria-label', textToolLabel('diffDialog'));
  const diffEditor = document.getElementById('umate-text-diff-editor');
  if (diffEditor) diffEditor.setAttribute('aria-label', textToolLabel('diffPreview'));
  const fullscreenEditor = document.getElementById('umate-text-diff-fullscreen-editor');
  if (fullscreenEditor) fullscreenEditor.setAttribute('aria-label', textToolLabel('fullscreenDiff'));
}

window.addEventListener('uwrite-language-change', updateTextToolLanguage);
window.addEventListener('uwrite-auth-change', refreshTextToolAccess);
window.addEventListener('uwrite-auth-change', resumeTextToolJob);
window.addEventListener('online', refreshTextToolAccess);
window.addEventListener('online', resumeTextToolJob);
window.addEventListener('offline', refreshTextToolAccess);
window.addEventListener('resize', positionTextToolDialog);
window.visualViewport?.addEventListener('resize', positionTextToolDialog);

function setDialogBusy(busy, mode = 'analyze') {
  textToolState.inFlight = busy;
  textToolState.inFlightMode = busy ? mode : null;
  const controls = [
    document.getElementById('umate-text-analyze-trigger'),
    document.getElementById('umate-text-humanize-trigger'),
    document.getElementById('umate-text-humanize-discard'),
    document.getElementById('umate-text-humanize-adopt')
  ];
  controls.forEach(control => {
    if (control) control.disabled = busy;
  });
  setHidden(document.getElementById('umate-text-tool-loading'), !busy);
  setHidden(document.getElementById('umate-text-analysis-skeleton'), !busy || mode !== 'analyze');
  setHidden(document.getElementById('umate-text-humanize-skeleton'), !busy || mode !== 'humanize');
  setHidden(document.getElementById('umate-text-tool-footer'), busy);
  updateTextToolActionAvailability();
}

function positionTextToolDialog() {
  const dialog = document.getElementById('umate-text-tool-dialog');
  const card = dialog?.querySelector('.umate-text-tool-card');
  const textBar = document.getElementById('text-bar');
  if (!dialog || !card || !textBar || dialog.hidden) return;

  const viewport = window.visualViewport;
  const viewportLeft = viewport?.offsetLeft || 0;
  const viewportTop = viewport?.offsetTop || 0;
  const viewportWidth = viewport?.width || window.innerWidth;
  const viewportHeight = viewport?.height || window.innerHeight;
  const barRect = textBar.getBoundingClientRect();
  const width = Math.max(0, Math.min(window.innerWidth <= 760 ? 330 : 420, viewportWidth - 16));
  const height = Math.max(0, Math.min(350, viewportHeight - 24));
  const left = Math.max(viewportLeft + 8, Math.min(barRect.left + 14, viewportLeft + viewportWidth - width - 8));
  const top = Math.max(viewportTop + 12, Math.min(barRect.top - height - 10, viewportTop + viewportHeight - height - 12));

  dialog.style.left = `${left}px`;
  dialog.style.top = `${top}px`;
  dialog.style.width = `${width}px`;
  card.style.height = `${height}px`;
}

function openTextToolDialog() {
  const dialog = document.getElementById('umate-text-tool-dialog');
  if (!dialog) return;
  document.body.appendChild(dialog);
  updateTextToolLanguage();
  const titleElement = document.getElementById('umate-text-tool-title');
  if (titleElement) titleElement.textContent = 'uMate Humanizer';
  updateHumanizeActionVisibility();
  setHidden(document.getElementById('umate-text-analysis-view'), true);
  setHidden(document.getElementById('umate-text-analysis-placeholder'), true);
  const analyzeTrigger = document.getElementById('umate-text-analyze-trigger');
  if (analyzeTrigger) analyzeTrigger.hidden = true;
  setHidden(document.getElementById('umate-text-humanize-view'), true);
  setHidden(document.getElementById('umate-text-tool-loading'), true);
  setHidden(document.getElementById('umate-text-analysis-skeleton'), true);
  setHidden(document.getElementById('umate-text-humanize-skeleton'), true);
  setHidden(document.getElementById('umate-text-analysis-placeholder'), true);
  setHidden(document.getElementById('umate-text-tool-error'), true);
  setHidden(document.getElementById('umate-text-tool-access'), true);
  setHidden(document.getElementById('umate-text-tool-footer'), false);
  dialog.hidden = false;
  positionTextToolDialog();
  updateTextToolActionAvailability();
  document.body.classList.add('umate-text-tool-open');
  requestAnimationFrame(() => document.getElementById('umate-text-tool-close')?.focus());
}

function getTextToolAccess() {
  const offline = !navigator.onLine;
  const guest = !window.fbAuth?.currentUser;
  return { offline, guest, blocked: offline || guest };
}

function updateTextToolAccessLanguage() {
  const requirement = document.getElementById('umate-text-access-requirement');
  if (!requirement) return;
  const { offline, guest } = getTextToolAccess();
  requirement.textContent = textToolLabel(offline ? (guest ? 'accessOfflineAuth' : 'accessOffline') : 'accessAuth');
}

function showTextToolAccess() {
  const access = getTextToolAccess();
  if (!access.blocked) return false;
  setHidden(document.getElementById('umate-text-tool-access'), false);
  setHidden(document.getElementById('umate-text-access-login'), access.offline || !access.guest);
  setHidden(document.getElementById('umate-text-analysis-placeholder'), true);
  setHidden(document.getElementById('umate-text-analysis-view'), true);
  setHidden(document.getElementById('umate-text-tool-footer'), true);
  setHidden(document.getElementById('umate-text-tool-error'), true);
  updateTextToolAccessLanguage();
  return true;
}

function refreshTextToolAccess() {
  const dialog = document.getElementById('umate-text-tool-dialog');
  if (!dialog || dialog.hidden || textToolState.inFlight ||
      !document.getElementById('umate-text-humanize-view')?.hidden) return;
  openUMateTextAnalysis();
}

function clearHumanizeDraft() {
  textToolState.originalText = '';
  textToolState.humanizedText = '';
  textToolState.humanizedAnalysis = null;
  textToolState.humanizedChanges = [];
  document.getElementById('umate-text-diff-editor')?.replaceChildren();
  document.getElementById('umate-text-diff-fullscreen-editor')?.replaceChildren();
  const scoreValue = document.getElementById('umate-text-humanize-score-value');
  if (scoreValue) scoreValue.textContent = '—';
  setScoreGaugeAppearance(
    document.getElementById('umate-text-humanize-score-gauge'),
    0,
    false
  );
  document.getElementById('umate-text-humanize-changes')?.replaceChildren();
}

function setHumanizeAnalysis(analysis) {
  const scoreValue = document.getElementById('umate-text-humanize-score-value');
  const scoreLabel = document.getElementById('umate-text-humanize-score-label');
  const gauge = document.getElementById('umate-text-humanize-score-gauge');
  const score = Number(analysis?.score);
  const hasScore = analysis?.status === 'scored' && Number.isInteger(score) && score >= 0 && score <= 100;
  setScoreGaugeAppearance(gauge, score, hasScore);
  if (scoreValue) scoreValue.textContent = hasScore ? String(score) : '—';
  if (scoreLabel) {
    scoreLabel.textContent = hasScore
      ? textToolLabel('humanizeScore')
      : String(analysis?.label || (
        analysis?.status === 'insufficient_text'
          ? textToolLabel('insufficientRewrite')
          : textToolLabel('rewriteScoreUnavailable')
      ));
  }
  if (gauge) {
    gauge.setAttribute('aria-label', hasScore
      ? `${textToolLabel('humanizeScore')}: ${score}/100`
      : String(analysis?.label || (
        analysis?.status === 'insufficient_text'
          ? textToolLabel('insufficientRewrite')
          : textToolLabel('rewriteScoreUnavailable')
      )));
  }
}

function setScoreGaugeAppearance(gauge, score, scored) {
  if (!gauge) return;
  const appearance = scored ? getScoreGaugeAppearance(score) : null;
  if (!appearance) {
    gauge.classList.remove('is-scored');
    ['--gauge-progress', '--gauge-color', '--gauge-track'].forEach(property => {
      gauge.style.removeProperty(property);
    });
    return;
  }
  gauge.style.setProperty('--gauge-progress', appearance.progress);
  gauge.style.setProperty('--gauge-color', appearance.color);
  gauge.style.setProperty('--gauge-track', appearance.track);
  gauge.classList.add('is-scored');
}

function setHumanizeChanges(changes) {
  const container = document.getElementById('umate-text-humanize-changes');
  if (!container) return;
  container.replaceChildren();
  (Array.isArray(changes) ? changes : []).slice(0, 3).forEach(change => {
    const text = String(change || '').trim();
    if (!text) return;
    const item = document.createElement('span');
    item.textContent = `• ${text.slice(0, 90)}`;
    container.appendChild(item);
  });
}

function closeUMateTextToolDialog() {
  const dialog = document.getElementById('umate-text-tool-dialog');
  if (dialog) {
    dialog.hidden = true;
    document.getElementById('text-bar')?.appendChild(dialog);
  }
  document.querySelector('.umate-text-tool-card')?.classList.remove('is-maximized');
  document.body.classList.remove('umate-text-tool-open');
}

function showTextToolError(error) {
  const message = error instanceof Error ? error.message : String(error || textToolLabel('invalid'));
  const errorElement = document.getElementById('umate-text-tool-error');
  if (!errorElement) return;
  errorElement.textContent = message || textToolLabel('invalid');
  errorElement.hidden = false;
  setHidden(document.getElementById('umate-text-tool-loading'), true);
}

function setGaugeScore(score) {
  const gauge = document.getElementById('text-analysis-button');
  const scoreElement = document.getElementById('text-analysis-score');
  if (!gauge || !scoreElement) return;
  const appearance = getScoreGaugeAppearance(score);
  if (!appearance) return;
  textToolState.score = score;
  scoreElement.textContent = String(score);
  scoreElement.hidden = false;
  gauge.dataset.score = String(score);
  gauge.style.setProperty('--score-color', appearance.color);
  gauge.setAttribute('aria-label', `${textToolLabel('analysis')}: ${score}/100`);
  gauge.title = `${textToolLabel('analysis')}: ${score}/100`;
}

function clearGaugeScore() {
  const gauge = document.getElementById('text-analysis-button');
  const scoreElement = document.getElementById('text-analysis-score');
  if (gauge) {
    delete gauge.dataset.score;
    gauge.style.removeProperty('--score-color');
    gauge.setAttribute('aria-label', textToolLabel('analysis'));
    gauge.title = textToolLabel('analysis');
  }
  if (scoreElement) {
    scoreElement.textContent = '';
    scoreElement.hidden = true;
  }
  textToolState.score = null;
  textToolState.lastAnalyzedText = '';
}

function getCurrentText() {
  return getTextArea()?.value || '';
}

function countTextWords(text) {
  return text.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)?.length || 0;
}

function updateTextToolActionAvailability() {
  const disabled = textToolState.inFlight || countTextWords(getCurrentText()) < MIN_TEXT_TOOL_WORDS;
  const analyzeButton = document.getElementById('umate-text-analyze-trigger');
  const humanizeButton = document.getElementById('umate-text-humanize-trigger');
  if (analyzeButton) analyzeButton.disabled = disabled;
  if (humanizeButton) humanizeButton.disabled = disabled;
}

function updateHumanizeActionVisibility() {
  const humanizeButton = document.getElementById('umate-text-humanize-trigger');
  if (!humanizeButton) return;
  humanizeButton.hidden = Boolean(
    textToolState.appliedRewriteText &&
    textToolState.appliedRewriteText === getCurrentText().trim()
  );
}

function validateText(text) {
  const trimmed = text.trim();
  if (!trimmed) throw new Error(textToolLabel('empty'));
  if (countTextWords(trimmed) < MIN_TEXT_TOOL_WORDS) {
    throw new Error(textToolLabel('minWords'));
  }
  if (trimmed.length > 12000) {
    throw new Error(isEnglish()
      ? 'Text is limited to 12,000 characters.'
      : 'Der Text ist auf 12.000 Zeichen begrenzt.');
  }
  return trimmed;
}

function buildTextDiff(before, after) {
  const beforeTokens = before.match(/\s+|[^\s]+/g) || [];
  const afterTokens = after.match(/\s+|[^\s]+/g) || [];
  const rows = Array.from({ length: beforeTokens.length + 1 }, () =>
    Array(afterTokens.length + 1).fill(0)
  );

  for (let beforeIndex = 1; beforeIndex <= beforeTokens.length; beforeIndex++) {
    for (let afterIndex = 1; afterIndex <= afterTokens.length; afterIndex++) {
      rows[beforeIndex][afterIndex] = beforeTokens[beforeIndex - 1] === afterTokens[afterIndex - 1]
        ? rows[beforeIndex - 1][afterIndex - 1] + 1
        : Math.max(rows[beforeIndex - 1][afterIndex], rows[beforeIndex][afterIndex - 1]);
    }
  }

  const operations = [];
  let beforeIndex = beforeTokens.length;
  let afterIndex = afterTokens.length;
  while (beforeIndex > 0 || afterIndex > 0) {
    if (beforeIndex > 0 && afterIndex > 0 &&
        beforeTokens[beforeIndex - 1] === afterTokens[afterIndex - 1]) {
      operations.push({ type: 'common', text: beforeTokens[beforeIndex - 1] });
      beforeIndex--;
      afterIndex--;
    } else if (afterIndex > 0 &&
        (beforeIndex === 0 || rows[beforeIndex][afterIndex - 1] >= rows[beforeIndex - 1][afterIndex])) {
      operations.push({ type: 'added', text: afterTokens[afterIndex - 1] });
      afterIndex--;
    } else {
      operations.push({ type: 'removed', text: beforeTokens[beforeIndex - 1] });
      beforeIndex--;
    }
  }
  operations.reverse();
  return operations;
}

function renderTextDiff(before, after) {
  const editor = document.getElementById('umate-text-diff-editor');
  const fullscreenEditor = document.getElementById('umate-text-diff-fullscreen-editor');
  if (!editor || !fullscreenEditor) return;
  const operations = buildTextDiff(before, after);
  editor.replaceChildren();
  fullscreenEditor.replaceChildren();
  for (let index = 0; index < operations.length; index++) {
    const operation = operations[index];
    const previous = operations[index - 1];
    if (previous?.type === 'removed' && operation.type === 'added') {
      const arrow = document.createElement('span');
      arrow.className = 'umate-text-diff-arrow';
      arrow.textContent = '→';
      arrow.setAttribute('aria-hidden', 'true');
      editor.appendChild(arrow);
    }
    const span = document.createElement('span');
    span.className = operation.type === 'common'
      ? 'umate-text-diff-common'
      : `umate-text-diff-${operation.type}`;
    span.textContent = operation.text;
    editor.appendChild(span);
    fullscreenEditor.appendChild(span.cloneNode(true));
  }
}

function toggleTextDiffMaximize() {
  const card = document.querySelector('.umate-text-tool-card');
  const button = document.getElementById('umate-text-diff-maximize');
  const fullscreen = document.getElementById('umate-text-diff-fullscreen');
  if (!button || !fullscreen) return;
  const expanded = fullscreen.hidden;
  card?.classList.remove('is-maximized');
  if (expanded) document.body.appendChild(fullscreen);
  if (fullscreen) fullscreen.hidden = !expanded;
  document.body.classList.toggle('umate-text-diff-fullscreen', expanded);
  if (!expanded) document.getElementById('shell-body')?.appendChild(fullscreen);
  const actionLabel = textToolLabel(expanded ? 'minimizeDiff' : 'maximizeDiff');
  button.setAttribute('aria-label', actionLabel);
  button.title = actionLabel;
  button.innerHTML = `<i data-lucide="${expanded ? 'minimize-2' : 'maximize-2'}" aria-hidden="true"></i>`;
  window.lucide?.createIcons?.();
  document.getElementById(expanded ? 'umate-text-diff-fullscreen-close' : 'umate-text-diff-maximize')?.focus();
}

function renderAnalysisResult(result) {
  const score = Number(result?.score);
  const hasScore = result?.status === 'scored' && Number.isInteger(score) && score >= 0 && score <= 100;
  const scoreValue = document.getElementById('umate-text-score-value');
  const scoreLabel = document.getElementById('umate-text-score-label');
  const scoreSummary = document.getElementById('umate-text-score-summary');
  const scoreDisclaimer = document.getElementById('umate-text-score-disclaimer');
  const suggestions = document.getElementById('umate-text-suggestions');
  const forbiddenFeedbackTerms = /\b(?:RAID|benchmark|corpus|detector|dataset|statistical|probability|authorship)\b|KI-Detektor|Korpus|Qualitätsprüfung|Urheberschaft/iu;
  const friendlySummary = typeof result?.summary === 'string' &&
    !forbiddenFeedbackTerms.test(result.summary)
    ? result.summary
    : isEnglish()
      ? 'The text has a few noticeable writing patterns.'
      : 'Der Text hat einige auffällige Schreibmuster.';
  setScoreGaugeAppearance(
    document.getElementById('umate-text-score-gauge'),
    score,
    hasScore
  );
  if (scoreValue) scoreValue.textContent = hasScore ? String(score) : '—';
  if (scoreLabel) scoreLabel.textContent = String(result.label || textToolLabel('analysis'));
  if (scoreSummary) scoreSummary.textContent = friendlySummary;
  if (scoreDisclaimer) scoreDisclaimer.textContent = textToolLabel('detectorDisclaimer');
  if (suggestions) {
    suggestions.replaceChildren();
    (Array.isArray(result.suggestions) ? result.suggestions : []).slice(0, 3).forEach(item => {
      const text = String(item);
      if (forbiddenFeedbackTerms.test(text)) return;
      const suggestion = document.createElement('span');
      suggestion.textContent = text;
      suggestions.appendChild(suggestion);
    });
  }
  const analyzeTrigger = document.getElementById('umate-text-analyze-trigger');
  if (analyzeTrigger) analyzeTrigger.hidden = true;
  setHidden(document.getElementById('umate-text-analysis-view'), false);
}

function openUMateTextAnalysis() {
  if (document.getElementById('text-bar')?.classList.contains('is-fullscreen')) {
    window.toggleTextFullscreen?.(false);
  }
  if (textToolState.inFlight) {
    openTextToolDialog();
    setDialogBusy(true, textToolState.inFlightMode || 'analyze');
    return;
  }
  const currentUser = window.fbAuth?.currentUser;
  try {
    const saved = currentUser && getTextToolJob(currentUser.uid);
    if (saved && navigator.onLine && typeof window.callUMateTextTool === 'function' &&
        saved.text === getCurrentText().trim() &&
        !(saved.mode === 'humanize' && textToolState.humanizedText)) {
      resumeTextToolJob();
      return;
    }
  } catch (error) {
    console.error('uMate: Gespeicherte Textanfrage konnte nicht gelesen werden.', error);
    window.showToast?.(error.message);
    return;
  }
  const text = getCurrentText().trim();
  if (textToolState.humanizedText && textToolState.originalText === text) {
    openTextToolDialog();
    renderTextDiff(textToolState.originalText, textToolState.humanizedText);
    setHidden(document.getElementById('umate-text-humanize-view'), false);
    setHidden(document.getElementById('umate-text-tool-footer'), true);
    return;
  }
  if (textToolState.humanizedText) clearHumanizeDraft();

  openTextToolDialog();
  if (showTextToolAccess()) return;
  const analyzeTrigger = document.getElementById('umate-text-analyze-trigger');
  if (analyzeTrigger) analyzeTrigger.hidden = true;
  setHidden(document.getElementById('umate-text-analysis-view'), true);
  setHidden(document.getElementById('umate-text-analysis-placeholder'), true);
  const cached = textToolState.analysisCache;
  if (cached && cached.text === text) {
    if (cached.result.status === 'scored') setGaugeScore(cached.result.score);
    else clearGaugeScore();
    renderAnalysisResult(cached.result);
  } else {
    const analyzeTrigger = document.getElementById('umate-text-analyze-trigger');
    if (analyzeTrigger) analyzeTrigger.hidden = false;
    setHidden(document.getElementById('umate-text-analysis-placeholder'), false);
  }
}

async function analyzeUMateText({ showResult = true, job = null } = {}) {
  if (textToolState.inFlight) return;
  if (getTextToolAccess().blocked) {
    if (showResult) {
      openTextToolDialog();
      showTextToolAccess();
    } else {
      const { offline, guest } = getTextToolAccess();
      window.showToast?.(textToolLabel(offline ? (guest ? 'accessOfflineAuth' : 'accessOffline') : 'accessAuth'));
    }
    return;
  }
  let text;
  try {
    text = validateText(job ? job.text : getCurrentText());
  } catch (error) {
    openTextToolDialog(textToolLabel('analysis'));
    showTextToolError(error);
    return;
  }

  const cached = textToolState.analysisCache;
  if (!job && cached?.text === text) {
    if (cached.result.status === 'scored') setGaugeScore(cached.result.score);
    else clearGaugeScore();
    if (showResult) {
      openTextToolDialog();
      renderAnalysisResult(cached.result);
    }
    return;
  }

  if (showResult && (!job || getCurrentText().trim() === text)) openTextToolDialog();
  const analyzeTrigger = document.getElementById('umate-text-analyze-trigger');
  if (analyzeTrigger) analyzeTrigger.hidden = true;
  setHidden(document.getElementById('umate-text-analysis-placeholder'), true);
  setDialogBusy(true, 'analyze');
  let activeJob = job;
  try {
    activeJob = startTextToolJob('analyze', text, job);
    const result = activeJob.result || await window.callUMateTextTool({
      mode: 'analyze', text, job: activeJob
    });
    const score = Number(result?.score);
    if (result?.mode !== 'analyze' || !['scored', 'insufficient_text', 'unsupported_language', 'model_not_enabled'].includes(result.status)) {
      throw new Error(textToolLabel('invalid'));
    }
    if (result.status === 'scored' && (!Number.isInteger(score) || score < 0 || score > 100)) {
      throw new Error(textToolLabel('invalid'));
    }
    activeJob.result = result;
    saveTextToolJob(activeJob);
    if (window.fbAuth?.currentUser?.uid !== activeJob.uid) return;
    if (getCurrentText().trim() !== text) {
      window.showToast?.(isEnglish()
        ? 'The text check is ready. Restore the original text to view it.'
        : 'Die Textprüfung ist fertig. Stelle den ursprünglichen Text wieder her, um sie anzusehen.');
      return;
    }
    textToolState.lastAnalyzedText = text;
    textToolState.analysisCache = { text, result };
    if (result.status === 'scored') setGaugeScore(score);
    else clearGaugeScore();
    if (showResult) {
      renderAnalysisResult(result);
    }
  } catch (error) {
    if (activeJob && window.fbAuth?.currentUser?.uid !== activeJob.uid) return;
    if (activeJob && error.code !== 'text_job_storage') removeTextToolJob(activeJob);
    if (showResult) {
      if (!getTextToolAccess().blocked) showTextToolError(error);
      if (analyzeTrigger) analyzeTrigger.hidden = false;
    }
    else window.showToast?.(error?.message || textToolLabel('invalid'));
  } finally {
    setDialogBusy(false);
    if (showResult && getTextToolAccess().blocked) showTextToolAccess();
    if (activeJob && window.fbAuth?.currentUser && window.fbAuth.currentUser.uid !== activeJob.uid) {
      Promise.resolve().then(resumeTextToolJob);
    }
  }
}

async function humanizeUMateText(job = null) {
  if (textToolState.inFlight) return;
  if (document.getElementById('text-bar')?.classList.contains('is-fullscreen')) {
    window.toggleTextFullscreen?.(false);
  }
  if (getTextToolAccess().blocked) {
    openTextToolDialog();
    showTextToolAccess();
    return;
  }
  let humanizeReady = false;
  let text;
  try {
    text = validateText(job ? job.text : getCurrentText());
  } catch (error) {
    openTextToolDialog();
    showTextToolError(error);
    return;
  }

  if (!job || getCurrentText().trim() === text) openTextToolDialog(textToolLabel('humanize'));
  setDialogBusy(true, 'humanize');
  let activeJob = job;
  try {
    activeJob = startTextToolJob('humanize', text, job);
    const result = activeJob.result || await window.callUMateTextTool({
      mode: 'humanize', text, job: activeJob
    });
    const humanizedText = String(result?.humanizedText || '').trim();
    if (result?.mode !== 'humanize' || !humanizedText) throw new Error(textToolLabel('invalid'));
    if (humanizedText === text) throw new Error(textToolLabel('invalid'));
    const analysis = result?.analysis;
    if (!analysis || !['scored', 'insufficient_text', 'unsupported_language', 'model_not_enabled'].includes(analysis.status)) {
      throw new Error(textToolLabel('invalid'));
    }
    if (analysis.status === 'scored' &&
        (!Number.isInteger(analysis.score) || analysis.score < 0 || analysis.score > 100)) {
      throw new Error(textToolLabel('invalid'));
    }
    activeJob.result = result;
    saveTextToolJob(activeJob);
    if (window.fbAuth?.currentUser?.uid !== activeJob.uid) return;
    if (getCurrentText().trim() !== text) {
      window.showToast?.(isEnglish()
        ? 'The rewrite is ready. Restore the original text to view it.'
        : 'Die Umschreibung ist fertig. Stelle den ursprünglichen Text wieder her, um sie anzusehen.');
      return;
    }
    textToolState.originalText = text;
    textToolState.humanizedText = humanizedText;
    textToolState.humanizedAnalysis = analysis;
    textToolState.humanizedChanges = Array.isArray(result.changes) ? result.changes.slice(0, 3) : [];
    renderTextDiff(text, humanizedText);
    setHumanizeChanges(result?.changes);
    setHumanizeAnalysis(analysis);
    setHidden(document.getElementById('umate-text-humanize-view'), false);
    humanizeReady = true;
  } catch (error) {
    if (activeJob && window.fbAuth?.currentUser?.uid !== activeJob.uid) return;
    if (activeJob && error.code !== 'text_job_storage') removeTextToolJob(activeJob);
    if (!getTextToolAccess().blocked) showTextToolError(error);
  } finally {
    setDialogBusy(false);
    if (humanizeReady) {
      setHidden(document.getElementById('umate-text-tool-footer'), true);
    } else if (getTextToolAccess().blocked) {
      showTextToolAccess();
    }
    if (activeJob && window.fbAuth?.currentUser && window.fbAuth.currentUser.uid !== activeJob.uid) {
      Promise.resolve().then(resumeTextToolJob);
    }
  }
}

function discardUMateTextHumanize() {
  const uid = window.fbAuth?.currentUser?.uid;
  const job = uid && getTextToolJob(uid);
  if (job?.mode === 'humanize' && job.result) removeTextToolJob(job);
  clearHumanizeDraft();
  closeUMateTextToolDialog();
}

function adoptUMateTextHumanize() {
  const textArea = getTextArea();
  const humanizedText = textToolState.humanizedText;
  if (!textArea || !humanizedText) return;
  if (textArea.value.trim() !== textToolState.originalText) {
    showTextToolError(new Error(isEnglish()
      ? 'The text has changed. The rewrite was not applied.'
      : 'Der Text wurde geändert. Die Umschreibung wurde nicht übernommen.'));
    return;
  }
  const analysis = textToolState.humanizedAnalysis;
  if (!analysis) return;
  const changes = textToolState.humanizedChanges;
  const cachedResult = {
    mode: 'analyze',
    status: analysis.status,
    score: analysis.score,
    label: analysis.label,
    summary: changes.join(' · ') || String(analysis.label || ''),
    suggestions: changes
  };
  textToolState.analysisCache = { text: humanizedText, result: cachedResult };
  if (typeof window.replaceTextWithUndo !== 'function') {
    throw new Error('uWrite: Die Textbearbeitung ist nicht verfügbar.');
  }
  const previousText = textArea.value;
  window.replaceTextWithUndo(humanizedText);
  window.recordUMateTextChange(previousText, textArea.value);
  const uid = window.fbAuth?.currentUser?.uid;
  const job = uid && getTextToolJob(uid);
  if (job?.mode === 'humanize' && job.result) removeTextToolJob(job);
  localStorage.setItem('mw-txt', textArea.value);
  clearHumanizeDraft();
  textToolState.lastAnalyzedText = humanizedText;
  if (analysis.status === 'scored') setGaugeScore(analysis.score);
  else clearGaugeScore();
  textToolState.appliedRewriteText = humanizedText;
  window.schedTextRender?.();
  window.flushTextRender?.();
  closeUMateTextToolDialog();
}

function updateAnalysisCacheForTextChange() {
  const text = getCurrentText().trim();
  if (textToolState.appliedRewriteText && textToolState.appliedRewriteText !== text) {
    textToolState.appliedRewriteText = '';
  }
  if (textToolState.humanizedText && textToolState.originalText !== text) {
    clearHumanizeDraft();
  }
  const cached = textToolState.analysisCache;
  if (cached && cached.text === text) {
    if (cached.result.status === 'scored') setGaugeScore(cached.result.score);
    else clearGaugeScore();
    textToolState.lastAnalyzedText = text;
  } else {
    clearGaugeScore();
  }
  updateHumanizeActionVisibility();
  updateTextToolActionAvailability();
}

function bindTextToolEvents() {
  document.getElementById('umate-text-tool-close')?.addEventListener('click', closeUMateTextToolDialog);
  document.getElementById('umate-text-access-login')?.addEventListener('click', () => {
    if (!getTextToolAccess().offline) {
      closeUMateTextToolDialog();
      window.openLoginModal();
    } else {
      showTextToolAccess();
    }
  });
  document.getElementById('umate-text-humanize-discard')?.addEventListener('click', discardUMateTextHumanize);
  document.getElementById('umate-text-humanize-adopt')?.addEventListener('click', adoptUMateTextHumanize);
  document.getElementById('umate-text-diff-maximize')?.addEventListener('click', toggleTextDiffMaximize);
  document.getElementById('umate-text-diff-fullscreen-close')?.addEventListener('click', toggleTextDiffMaximize);
  document.addEventListener('pointerdown', event => {
    const dialog = document.getElementById('umate-text-tool-dialog');
    const fullscreen = document.getElementById('umate-text-diff-fullscreen');
    const trigger = document.getElementById('text-analysis-button');
    if (!dialog || dialog.hidden || (fullscreen && !fullscreen.hidden)) return;
    if (event.target instanceof Node && (dialog.contains(event.target) || trigger?.contains(event.target))) return;
    closeUMateTextToolDialog();
  }, true);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      const fullscreen = document.getElementById('umate-text-diff-fullscreen');
      if (fullscreen && !fullscreen.hidden) {
        toggleTextDiffMaximize();
        return;
      }
      if (!document.getElementById('umate-text-tool-dialog')?.hidden) {
      closeUMateTextToolDialog();
      }
    }
  });
  getTextArea()?.addEventListener('input', updateAnalysisCacheForTextChange);
}

Object.assign(window, {
  openUMateTextAnalysis,
  analyzeUMateText,
  humanizeUMateText,
  discardUMateTextHumanize,
  adoptUMateTextHumanize,
  closeUMateTextToolDialog
});

bindTextToolEvents();
window.lucide?.createIcons?.();
resumeTextToolJob();
