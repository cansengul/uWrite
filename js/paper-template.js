const LIST_PATTERN = /^\s*(?:[-*+]|\d+[.)])\s+\S/;

export function recommendPaperTemplate(value) {
  const lines = String(value ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length) return 'gn-lined';

  const tableLines = lines.filter(line => (line.includes('|') || line.includes('\t')));
  const equationLines = lines.filter(line => /[=<>]/.test(line) && /\d/.test(line));
  if (tableLines.length >= 2 || equationLines.length >= 1) return 'grid';

  const listLines = lines.filter(line => LIST_PATTERN.test(line));
  if (listLines.length >= 2 && listLines.length / lines.length >= 0.5) return 'dot';

  return 'gn-lined';
}

export function resolveUMatePaperStyle(recommended, automatic, currentStyle) {
  if (!automatic) {
    return ({ grid: 'grid', dot: 'dotted', blank: 'blank' })[currentStyle] || 'lined';
  }
  return ['lined', 'grid', 'dotted', 'blank'].includes(recommended) ? recommended : 'lined';
}
