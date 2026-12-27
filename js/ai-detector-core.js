export const AI_DETECTOR_FEATURE_VERSION = 1;
export const AI_DETECTOR_CHAR_BUCKETS = 512;
export const AI_DETECTOR_STYLE_FEATURES = 12;

const LANGUAGE_MARKERS = {
  en: new Set(['a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'have', 'in', 'is', 'it', 'of', 'on', 'or', 'that', 'the', 'this', 'to', 'was', 'were', 'with']),
  de: new Set(['aber', 'als', 'am', 'an', 'auch', 'auf', 'aus', 'bei', 'das', 'dass', 'dem', 'den', 'der', 'des', 'die', 'ein', 'eine', 'einer', 'für', 'im', 'in', 'ist', 'mit', 'nicht', 'und', 'von', 'war', 'zu'])
};

const STOP_WORDS = {
  en: new Set(['a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'but', 'by', 'for', 'from', 'had', 'has', 'have', 'he', 'her', 'his', 'if', 'in', 'is', 'it', 'its', 'of', 'on', 'or', 'she', 'that', 'the', 'their', 'this', 'to', 'was', 'were', 'which', 'who', 'will', 'with']),
  de: new Set(['aber', 'als', 'am', 'an', 'auch', 'auf', 'aus', 'bei', 'bin', 'bis', 'das', 'dass', 'dem', 'den', 'der', 'des', 'die', 'du', 'durch', 'ein', 'eine', 'einer', 'er', 'es', 'für', 'hat', 'ich', 'im', 'in', 'ist', 'mit', 'nicht', 'sie', 'und', 'von', 'war', 'wir', 'zu'])
};

function getWords(text) {
  return String(text).toLocaleLowerCase().match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) || [];
}

function hashNgram(value) {
  let hash = 2166136261;
  for (const character of value) {
    hash = Math.imul(hash ^ character.codePointAt(0), 16777619);
  }
  return hash >>> 0;
}

export function detectTextLanguage(text) {
  const words = getWords(text);
  const counts = { en: 0, de: 0 };
  for (const word of words) {
    if (LANGUAGE_MARKERS.en.has(word)) counts.en += 1;
    if (LANGUAGE_MARKERS.de.has(word)) counts.de += 1;
  }

  if (counts.en >= 3 && counts.en >= counts.de * 1.35) return 'en';
  if (counts.de >= 3 && counts.de >= counts.en * 1.35) return 'de';
  return 'unknown';
}

export function extractDetectorFeatures(text, language) {
  if (!STOP_WORDS[language]) throw new Error('Unsupported detector language.');

  const source = String(text).slice(0, 12000);
  const words = getWords(source);
  const sentences = source
    .split(/[.!?…]+(?:\s|$)/u)
    .map(sentence => getWords(sentence).length)
    .filter(Boolean);
  const paragraphs = source.split(/\n\s*\n/u).filter(paragraph => paragraph.trim()).length;
  const wordCount = words.length;
  const sentenceCount = sentences.length;
  const averageSentenceLength = sentenceCount
    ? sentences.reduce((sum, length) => sum + length, 0) / sentenceCount
    : wordCount;
  const sentenceVariance = sentenceCount
    ? sentences.reduce((sum, length) => sum + (length - averageSentenceLength) ** 2, 0) / sentenceCount
    : 0;
  const uniqueWords = new Set(words).size;
  let repeatedTrigrams = 0;
  const seenTrigrams = new Set();
  for (let index = 0; index + 2 < words.length; index += 1) {
    const trigram = `${words[index]} ${words[index + 1]} ${words[index + 2]}`;
    if (seenTrigrams.has(trigram)) repeatedTrigrams += 1;
    else seenTrigrams.add(trigram);
  }

  const letterCount = (source.match(/\p{L}/gu) || []).length;
  const punctuationCount = (source.match(/[,:;!?()[\]{}—–-]/gu) || []).length;
  const digitCount = (source.match(/\p{N}/gu) || []).length;
  const uppercaseCount = (source.match(/\p{Lu}/gu) || []).length;
  const stopWordCount = words.reduce((count, word) => count + Number(STOP_WORDS[language].has(word)), 0);

  const features = new Float32Array(AI_DETECTOR_STYLE_FEATURES + AI_DETECTOR_CHAR_BUCKETS);
  features[0] = Math.log1p(wordCount);
  features[1] = wordCount ? words.reduce((sum, word) => sum + word.length, 0) / wordCount : 0;
  features[2] = wordCount ? uniqueWords / wordCount : 0;
  features[3] = averageSentenceLength;
  features[4] = Math.sqrt(sentenceVariance);
  features[5] = wordCount ? sentenceCount / wordCount : 0;
  features[6] = wordCount ? stopWordCount / wordCount : 0;
  features[7] = wordCount > 2 ? repeatedTrigrams / (wordCount - 2) : 0;
  features[8] = wordCount ? punctuationCount / wordCount : 0;
  features[9] = source.length ? digitCount / source.length : 0;
  features[10] = letterCount ? uppercaseCount / letterCount : 0;
  features[11] = wordCount ? paragraphs / wordCount : 0;

  let ngramCount = 0;
  for (const word of words) {
    const padded = `^${word}$`;
    for (let size = 3; size <= 5; size += 1) {
      for (let index = 0; index + size <= padded.length; index += 1) {
        const hash = hashNgram(padded.slice(index, index + size));
        const bucket = hash % AI_DETECTOR_CHAR_BUCKETS;
        features[AI_DETECTOR_STYLE_FEATURES + bucket] += hash & 0x80000000 ? -1 : 1;
        ngramCount += 1;
      }
    }
  }

  if (ngramCount) {
    const scale = 1 / Math.sqrt(ngramCount);
    for (let index = AI_DETECTOR_STYLE_FEATURES; index < features.length; index += 1) {
      features[index] *= scale;
    }
  }

  return { features, wordCount };
}

export function scaleDetectorFeatures(features, means, scales) {
  if (features.length !== means.length || features.length !== scales.length) {
    throw new Error('Detector feature dimensions do not match the model.');
  }
  const scaled = new Float32Array(features.length);
  for (let index = 0; index < features.length; index += 1) {
    scaled[index] = Math.max(-8, Math.min(8, (features[index] - means[index]) / scales[index]));
  }
  return scaled;
}

export function predictDetectorProbability(text, model, language = detectTextLanguage(text)) {
  const words = getWords(text);
  if (words.length < Number(model?.minimumWords || 80)) {
    return { status: 'insufficient_text', language, wordCount: words.length };
  }
  if (!model?.languages?.[language]) {
    return { status: 'unsupported_language', language, wordCount: words.length };
  }

  const languageModel = model.languages[language];
  if (languageModel.featureVersion !== AI_DETECTOR_FEATURE_VERSION) {
    throw new Error('Unsupported AI detector model version.');
  }
  const { features } = extractDetectorFeatures(text, language);
  const scaled = scaleDetectorFeatures(features, languageModel.means, languageModel.scales);
  let logit = Number(languageModel.bias);
  for (let index = 0; index < scaled.length; index += 1) {
    logit += scaled[index] * languageModel.weights[index];
  }
  const calibratedLogit = languageModel.calibration.slope * logit + languageModel.calibration.intercept;
  const probability = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, calibratedLogit))));
  return {
    status: 'scored',
    language,
    wordCount: words.length,
    aiProbability: probability
  };
}
