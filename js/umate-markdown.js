const TEX_SYMBOLS = {
  alpha: ['mi', 'α'], beta: ['mi', 'β'], gamma: ['mi', 'γ'], delta: ['mi', 'δ'],
  epsilon: ['mi', 'ε'], theta: ['mi', 'θ'], lambda: ['mi', 'λ'], mu: ['mi', 'μ'],
  pi: ['mi', 'π'], sigma: ['mi', 'σ'], phi: ['mi', 'φ'], omega: ['mi', 'ω'],
  Gamma: ['mi', 'Γ'], Delta: ['mi', 'Δ'], Theta: ['mi', 'Θ'], Lambda: ['mi', 'Λ'],
  Pi: ['mi', 'Π'], Sigma: ['mi', 'Σ'], Phi: ['mi', 'Φ'], Omega: ['mi', 'Ω'],
  times: ['mo', '×'], cdot: ['mo', '⋅'], div: ['mo', '÷'], pm: ['mo', '±'],
  mp: ['mo', '∓'], le: ['mo', '≤'], leq: ['mo', '≤'], ge: ['mo', '≥'],
  geq: ['mo', '≥'], neq: ['mo', '≠'], ne: ['mo', '≠'], approx: ['mo', '≈'],
  infty: ['mo', '∞'], sum: ['mo', '∑'], prod: ['mo', '∏'], int: ['mo', '∫'],
  to: ['mo', '→'], rightarrow: ['mo', '→'], leftarrow: ['mo', '←'],
  Rightarrow: ['mo', '⇒'], Leftrightarrow: ['mo', '⇔'], cdots: ['mo', '⋯'],
  ldots: ['mo', '…'], in: ['mo', '∈'], notin: ['mo', '∉'], subset: ['mo', '⊂'],
  subseteq: ['mo', '⊆'], cup: ['mo', '∪'], cap: ['mo', '∩'], forall: ['mo', '∀'],
  exists: ['mo', '∃'], partial: ['mi', '∂'], nabla: ['mi', '∇'],
  perp: ['mo', '⊥'], parallel: ['mo', '∥'], angle: ['mo', '∠']
};

const TEX_OPERATORS = new Set('+-=<>≤≥≠≈×÷±∓⋅·(),.;:[]|/%!'.split(''));

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

function safeHref(value) {
  const candidate = value.trim();
  if (!/^(?:https?:\/\/|mailto:)/i.test(candidate)) return '';
  try {
    const url = new URL(candidate);
    return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

function parseTex(source) {
  if (source.length > 4096) throw new SyntaxError('Math expression is too long.');
  let index = 0;
  let nesting = 0;

  function skipWhitespace() {
    while (/\s/.test(source[index] || '') && index < source.length) index += 1;
  }

  function parseTextArgument() {
    skipWhitespace();
    if (source[index] !== '{') throw new SyntaxError('Expected a text group.');
    index += 1;
    let depth = 1;
    let text = '';
    while (index < source.length && depth > 0) {
      const character = source[index++];
      if (character === '\\' && ['{', '}', '\\'].includes(source[index])) {
        text += source[index++];
      } else if (character === '{') {
        depth += 1;
        if (depth > 20) throw new SyntaxError('Math nesting is too deep.');
        text += character;
      } else if (character === '}') {
        depth -= 1;
        if (depth > 0) text += character;
      } else {
        text += character;
      }
    }
    if (depth !== 0) throw new SyntaxError('Unclosed text group.');
    return `<mtext>${escapeHtml(text)}</mtext>`;
  }

  function parseGroup() {
    skipWhitespace();
    if (source[index] !== '{') return parseAtom();
    index += 1;
    nesting += 1;
    if (nesting > 20) throw new SyntaxError('Math nesting is too deep.');
    const contents = parseSequence(true);
    if (source[index] !== '}') throw new SyntaxError('Unclosed math group.');
    index += 1;
    nesting -= 1;
    return `<mrow>${contents}</mrow>`;
  }

  function parseCommand() {
    index += 1;
    const commandStart = index;
    while (/[A-Za-z]/.test(source[index] || '')) index += 1;
    const command = source.slice(commandStart, index);
    if (!command) {
      const escaped = source[index++];
      const escapedSymbols = { '{': '{', '}': '}', '%': '%', '$': '$', '_': '_', '#': '#' };
      if (escaped === ',') return '<mspace width="0.2em"/>';
      if (escaped === ';') return '<mspace width="0.3em"/>';
      if (escaped === '!') return '<mspace width="0.1em"/>';
      if (!(escaped in escapedSymbols)) throw new SyntaxError('Unsupported math escape.');
      return `<mo>${escapeHtml(escapedSymbols[escaped])}</mo>`;
    }
    if (command === 'frac') return `<mfrac>${parseGroup()}${parseGroup()}</mfrac>`;
    if (command === 'sqrt') return `<msqrt>${parseGroup()}</msqrt>`;
    if (command === 'text') return parseTextArgument();
    if (command === 'operatorname') {
      const text = parseTextArgument().replace(/^<mtext>|<\/mtext>$/g, '');
      return `<mi mathvariant="normal">${text}</mi>`;
    }
    if (['sin', 'cos', 'tan', 'cot', 'log', 'ln', 'lim', 'max', 'min', 'exp'].includes(command)) {
      return `<mi mathvariant="normal">${command}</mi>`;
    }
    if (['mathrm', 'mathbf', 'mathit'].includes(command)) {
      const variant = { mathrm: 'normal', mathbf: 'bold', mathit: 'italic' }[command];
      return `<mstyle mathvariant="${variant}">${parseGroup()}</mstyle>`;
    }
    if (['left', 'right', 'displaystyle', 'textstyle'].includes(command)) return '';
    if (command === 'quad' || command === 'qquad') {
      return `<mspace width="${command === 'quad' ? '1em' : '2em'}"/>`;
    }
    const symbol = Object.prototype.hasOwnProperty.call(TEX_SYMBOLS, command) ? TEX_SYMBOLS[command] : null;
    if (!symbol) throw new SyntaxError('Unsupported math command.');
    return `<${symbol[0]}>${escapeHtml(symbol[1])}</${symbol[0]}>`;
  }

  function parseAtom() {
    if (index >= source.length || source[index] === '}') throw new SyntaxError('Expected a math atom.');
    const character = source[index];
    let base;
    if (character === '{') {
      base = parseGroup();
    } else if (character === '\\') {
      base = parseCommand();
    } else if (/[0-9]/.test(character)) {
      let number = '';
      while (/[0-9.,]/.test(source[index] || '')) number += source[index++];
      base = `<mn>${escapeHtml(number)}</mn>`;
    } else if (/[A-Za-z]/.test(character)) {
      index += 1;
      base = `<mi>${escapeHtml(character)}</mi>`;
    } else if (TEX_OPERATORS.has(character)) {
      index += 1;
      base = `<mo>${escapeHtml(character)}</mo>`;
    } else {
      throw new SyntaxError('Unsupported math character.');
    }

    let subscript = '';
    let superscript = '';
    while (index < source.length) {
      let next = index;
      while (/\s/.test(source[next] || '') && next < source.length) next += 1;
      if (source[next] !== '_' && source[next] !== '^') break;
      index = next + 1;
      const script = parseGroup();
      if (source[next] === '_') {
        if (subscript) throw new SyntaxError('Duplicate subscript.');
        subscript = script;
      } else {
        if (superscript) throw new SyntaxError('Duplicate superscript.');
        superscript = script;
      }
    }
    if (subscript && superscript) return `<msubsup>${base}${subscript}${superscript}</msubsup>`;
    if (subscript) return `<msub>${base}${subscript}</msub>`;
    if (superscript) return `<msup>${base}${superscript}</msup>`;
    return base;
  }

  function parseSequence(stopAtGroupEnd = false) {
    const nodes = [];
    while (index < source.length) {
      if (source[index] === '}') {
        if (stopAtGroupEnd) break;
        throw new SyntaxError('Unexpected group end.');
      }
      if (/\s/.test(source[index])) {
        index += 1;
        nodes.push('<mspace width="0.25em"/>');
      } else {
        nodes.push(parseAtom());
      }
    }
    return nodes.join('');
  }

  const body = parseSequence();
  if (!body) throw new SyntaxError('Empty math expression.');
  return body;
}

function renderMath(source, display = false) {
  const expression = source.trim();
  try {
    const body = parseTex(expression);
    const displayAttribute = display ? ' display="block"' : '';
    return `<math xmlns="http://www.w3.org/1998/Math/MathML" class="umate-math" role="math" aria-label="${escapeHtml(expression)}"${displayAttribute}><mrow>${body}</mrow></math>`;
  } catch {
    return `<code class="umate-math-source">${escapeHtml(expression)}</code>`;
  }
}

function looksLikeInlineMath(source) {
  const expression = source.trim();
  return /\\[A-Za-z]+/.test(expression)
    || /[=+*/^_<>≤≥]/.test(expression)
    || /^[A-Za-z]$/.test(expression)
    || /^\d+(?:[.,]\d+)?$/.test(expression);
}

function protectInline(text) {
  const protectedHtml = [];
  const marker = `\uE000${Math.random().toString(36).slice(2)}\uE001`;
  const protect = html => {
    const token = `${marker}${protectedHtml.length}\uE002`;
    protectedHtml.push([token, html]);
    return token;
  };

  text = text.replace(/(`+)([^\n]+?)\1/g, (_, ticks, code) => protect(`<code>${escapeHtml(code)}</code>`));
  text = text.replace(/\\\((.+?)\\\)/g, (_, expression) => protect(renderMath(expression)));
  text = text.replace(/(^|[^\\])\$(?!\$)([^$\n]+?)\$/g, (match, prefix, expression) => (
    looksLikeInlineMath(expression) ? `${prefix}${protect(renderMath(expression))}` : match
  ));
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, target) => {
    const href = safeHref(target);
    const linkText = renderInline(label);
    return protect(href
      ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${linkText}</a>`
      : linkText);
  });
  return { text, protectedHtml };
}

function renderInline(value) {
  const { text: protectedText, protectedHtml } = protectInline(String(value));
  let html = escapeHtml(protectedText)
    .replace(/(\*\*|__)(?=\S)(.+?\S)\1/g, '<strong>$2</strong>')
    .replace(/~~(?=\S)(.+?\S)~~/g, '<del>$1</del>')
    .replace(/(^|[^\w*])([*_])(?=\S)(.+?\S)\2(?=$|[^\w*])/g, '$1<em>$3</em>');
  for (const [token, replacement] of protectedHtml) {
    html = html.split(token).join(replacement);
  }
  return html;
}

function splitTableRow(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
}

function isTableSeparator(line) {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell));
}

function renderTable(lines) {
  const headers = splitTableRow(lines[0]);
  const alignments = splitTableRow(lines[1]).map(cell => (
    cell.startsWith(':') && cell.endsWith(':') ? 'center'
      : cell.endsWith(':') ? 'right'
        : cell.startsWith(':') ? 'left'
          : ''
  ));
  const rows = lines.slice(2).map(splitTableRow);
  const headerHtml = headers.map((cell, index) => {
    const align = alignments[index] ? ` align="${alignments[index]}"` : '';
    return `<th${align}>${renderInline(cell)}</th>`;
  }).join('');
  const rowsHtml = rows.map(row => `<tr>${headers.map((_, index) => {
    const align = alignments[index] ? ` align="${alignments[index]}"` : '';
    return `<td${align}>${renderInline(row[index] || '')}</td>`;
  }).join('')}</tr>`).join('');
  return `<div class="umate-markdown-table-wrap"><table class="umate-markdown-table"><thead><tr>${headerHtml}</tr></thead><tbody>${rowsHtml}</tbody></table></div>`;
}

function normalizeChartSpec(value) {
  if (!value || typeof value !== 'object' || !['bar', 'line'].includes(value.type) ||
      !Array.isArray(value.data) || value.data.length < 2 || value.data.length > 12) return null;
  const cleanLabel = (label, maxLength) => (
    typeof label === 'string' ? label.trim().slice(0, maxLength) : ''
  );
  const number = chartValue => {
    if (typeof chartValue !== 'number' || !Number.isFinite(chartValue) ||
        Math.abs(chartValue) > 1_000_000) return null;
    return chartValue;
  };
  const data = value.type === 'bar'
    ? value.data.map(item => ({
      label: cleanLabel(item?.label, 32),
      value: number(item?.value)
    }))
    : value.data.map(item => ({
      x: number(item?.x),
      y: number(item?.y)
    }));
  if (data.some(item => value.type === 'bar'
    ? !item.label || item.value === null
    : item.x === null || item.y === null)) return null;
  return {
    type: value.type,
    title: cleanLabel(value.title, 80),
    xLabel: cleanLabel(value.xLabel, 32),
    yLabel: cleanLabel(value.yLabel, 32),
    data
  };
}

function parseChartSpec(source) {
  if (source.length > 4096) return null;
  try {
    return normalizeChartSpec(JSON.parse(source));
  } catch {
    return null;
  }
}

function chartNumber(value) {
  return String(Number(value.toFixed(2)));
}

function renderChart(source) {
  const chart = parseChartSpec(source);
  if (!chart) return '';
  const width = 640;
  const height = 320;
  const left = 64;
  const right = 18;
  const top = 38;
  const bottom = 62;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const values = chart.data.map(item => chart.type === 'bar' ? item.value : item.y);
  let minValue = Math.min(0, ...values);
  let maxValue = Math.max(0, ...values);
  if (minValue === maxValue) maxValue = minValue + 1;
  const y = value => top + (maxValue - value) / (maxValue - minValue) * plotHeight;
  const zeroY = y(0);
  const grid = Array.from({ length: 5 }, (_, index) => {
    const value = minValue + (maxValue - minValue) * index / 4;
    const yPosition = y(value);
    return `<line class="umate-chart-grid" x1="${left}" y1="${chartNumber(yPosition)}" x2="${width - right}" y2="${chartNumber(yPosition)}"></line><text class="umate-chart-tick" x="${left - 8}" y="${chartNumber(yPosition + 3)}" text-anchor="end">${escapeHtml(chartNumber(value))}</text>`;
  }).join('');
  const marks = chart.type === 'bar'
    ? chart.data.map((item, index) => {
      const step = plotWidth / chart.data.length;
      const barWidth = Math.min(46, step * 0.62);
      const barX = left + step * (index + 0.5) - barWidth / 2;
      const valueY = y(item.value);
      const barY = Math.min(valueY, zeroY);
      const barHeight = Math.max(1, Math.abs(zeroY - valueY));
      const labelX = left + step * (index + 0.5);
      return `<rect class="umate-chart-bar" x="${chartNumber(barX)}" y="${chartNumber(barY)}" width="${chartNumber(barWidth)}" height="${chartNumber(barHeight)}" rx="3"></rect><text class="umate-chart-category" x="${chartNumber(labelX)}" y="${height - bottom + 20}" text-anchor="middle">${escapeHtml(item.label)}</text>`;
    }).join('')
    : (() => {
      const ordered = [...chart.data].sort((a, b) => a.x - b.x);
      let minX = Math.min(...ordered.map(item => item.x));
      let maxX = Math.max(...ordered.map(item => item.x));
      if (minX === maxX) {
        minX -= 0.5;
        maxX += 0.5;
      }
      const x = value => left + (value - minX) / (maxX - minX) * plotWidth;
      const points = ordered.map(item => `${chartNumber(x(item.x))},${chartNumber(y(item.y))}`);
      return `<polyline class="umate-chart-line" points="${points.join(' ')}"></polyline>${ordered.map(item => `<circle class="umate-chart-point" cx="${chartNumber(x(item.x))}" cy="${chartNumber(y(item.y))}" r="4"></circle><text class="umate-chart-category" x="${chartNumber(x(item.x))}" y="${height - bottom + 20}" text-anchor="middle">${escapeHtml(chartNumber(item.x))}</text>`).join('')}`;
    })();
  const title = chart.title || (chart.type === 'bar' ? 'Bar chart' : 'Line chart');
  const accessibleName = [title, chart.xLabel, chart.yLabel].filter(Boolean).join(', ');
  const dataDescription = chart.type === 'bar'
    ? chart.data.map(item => `${item.label}: ${chartNumber(item.value)}`).join('; ')
    : chart.data.map(item => `x ${chartNumber(item.x)}, y ${chartNumber(item.y)}`).join('; ');
  const xLabel = chart.xLabel
    ? `<text class="umate-chart-axis-label" x="${left + plotWidth / 2}" y="${height - 8}" text-anchor="middle">${escapeHtml(chart.xLabel)}</text>`
    : '';
  const yLabel = chart.yLabel
    ? `<text class="umate-chart-axis-label" transform="rotate(-90 14 ${top + plotHeight / 2})" x="14" y="${top + plotHeight / 2}" text-anchor="middle">${escapeHtml(chart.yLabel)}</text>`
    : '';
  return `<figure class="umate-chart"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(accessibleName)}"><title>${escapeHtml(title)}</title><desc>${escapeHtml(dataDescription)}</desc>${grid}<line class="umate-chart-axis" x1="${left}" y1="${chartNumber(zeroY)}" x2="${width - right}" y2="${chartNumber(zeroY)}"></line>${marks}${xLabel}${yLabel}</svg></figure>`;
}

export function countUMateVisualItems(value) {
  const lines = String(value ?? '').replace(/\r\n?/g, '\n').split('\n');
  let count = 0;
  for (let index = 0; index < lines.length;) {
    const fence = lines[index].match(/^\s*```([A-Za-z0-9_+-]{0,24})\s*$/);
    if (fence) {
      let end = index + 1;
      while (end < lines.length && !/^\s*```\s*$/.test(lines[end])) end += 1;
      if (end === lines.length) break;
      if (fence[1].toLowerCase() === 'chart' && parseChartSpec(lines.slice(index + 1, end).join('\n'))) count += 1;
      index = end + 1;
      continue;
    }
    if (index + 1 < lines.length && lines[index].includes('|') && isTableSeparator(lines[index + 1])) {
      count += 1;
      index += 2;
      while (index < lines.length && lines[index].includes('|') && lines[index].trim()) index += 1;
      continue;
    }
    index += 1;
  }
  return count;
}

function plainInlineMarkdown(value) {
  const protectedParts = [];
  const protect = text => {
    const token = `\uE000UMATE${protectedParts.length}\uE001`;
    protectedParts.push([token, text]);
    return token;
  };
  let text = String(value)
    .replace(/(`+)([^\n]+?)\1/g, (_, ticks, code) => protect(code))
    .replace(/\\\((.+?)\\\)|\\\[([\s\S]+?)\\\]/g, (match, inline, display) => protect(match));
  text = text.replace(/(^|[^\\])\$(?!\$)([^$\n]+?)\$/g, (match, prefix, expression) => (
    looksLikeInlineMath(expression) ? `${prefix}${protect(`\\(${expression}\\)`)}` : match
  ));
  text = text
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*\*(.+?)\*\*\*/g, '$1')
    .replace(/___(.+?)___/g, '$1')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/(^|[^\w*])([*_])(?=\S)(.+?\S)\2(?=$|[^\w*])/g, '$1$3');
  for (const [token, replacement] of protectedParts) {
    text = text.split(token).join(replacement);
  }
  return text;
}

export function umateResponseToPaperText(value) {
  const lines = String(value ?? '').replace(/\r\n?/g, '\n').split('\n');
  const output = [];
  let paragraph = [];
  const flushParagraph = () => {
    if (!paragraph.length) return;
    output.push(paragraph.map(plainInlineMarkdown).join('\n'));
    paragraph = [];
  };
  const pushBlock = block => {
    flushParagraph();
    if (!block.trim()) return;
    if (output.length && output[output.length - 1] !== '') output.push('');
    output.push(block);
  };

  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    const fence = line.match(/^\s*```([A-Za-z0-9_+-]{0,24})\s*$/);
    if (fence) {
      let end = index + 1;
      while (end < lines.length && !/^\s*```\s*$/.test(lines[end])) end += 1;
      if (end === lines.length) {
        pushBlock(lines.slice(index).join('\n'));
        break;
      }
      const code = lines.slice(index + 1, end).join('\n');
      const chart = fence[1].toLowerCase() === 'chart' ? parseChartSpec(code) : null;
      if (chart) {
        const chartLines = chart.type === 'bar'
          ? chart.data.map(item => `${item.label}: ${item.value}`)
          : chart.data.map(item => `(${item.x}, ${item.y})`);
        pushBlock([chart.title, ...chartLines].filter(Boolean).join('\n'));
      } else {
        pushBlock(code);
      }
      index = end + 1;
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      if (output.length && output[output.length - 1] !== '') output.push('');
      index += 1;
      continue;
    }

    const displayMath = line.match(/^\s*\$\$(.*?)\$\$\s*$/);
    if (displayMath) {
      pushBlock(`\\[${displayMath[1]}\\]`);
      index += 1;
      continue;
    }
    if (/^\s*\$\$\s*$/.test(line)) {
      let end = index + 1;
      while (end < lines.length && !/^\s*\$\$\s*$/.test(lines[end])) end += 1;
      if (end === lines.length) {
        pushBlock(lines.slice(index).join('\n'));
        break;
      }
      pushBlock(`\\[${lines.slice(index + 1, end).join(' ')}\\]`);
      index = end + 1;
      continue;
    }

    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      pushBlock(`${'#'.repeat(Math.min(3, heading[1].length))} ${plainInlineMarkdown(heading[2])}`);
      index += 1;
      continue;
    }

    if (index + 1 < lines.length && line.includes('|') && isTableSeparator(lines[index + 1])) {
      const rows = [splitTableRow(line)];
      index += 2;
      while (index < lines.length && lines[index].includes('|') && lines[index].trim()) {
        rows.push(splitTableRow(lines[index]));
        index += 1;
      }
      pushBlock(rows.map(row => row.map(plainInlineMarkdown).join(' | ')).join('\n'));
      continue;
    }

    if (/^\s*(?:-{3,}|_{3,}|\*{3,})\s*$/.test(line)) {
      flushParagraph();
      index += 1;
      continue;
    }

    const quote = line.match(/^\s{0,3}>\s?(.*)$/);
    if (quote) {
      flushParagraph();
      paragraph.push(quote[1]);
      index += 1;
      continue;
    }

    paragraph.push(line);
    index += 1;
  }

  flushParagraph();
  return output.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function createUMatePaperInsertion(existingValue, start, end, insertedValue) {
  const existing = String(existingValue ?? '');
  const inserted = String(insertedValue ?? '');
  if (!Number.isInteger(start) || !Number.isInteger(end) ||
      start < 0 || end < start || end > existing.length) {
    throw new RangeError('Ungültige Auswahlposition im Texteingabefeld.');
  }
  const before = existing.slice(0, start);
  const after = existing.slice(end);
  const separatorBefore = before && !/\s$/.test(before) ? '\n\n' : '';
  const separatorAfter = after && !/^\s/.test(after) ? '\n\n' : '';
  const value = `${before}${separatorBefore}${inserted}${separatorAfter}${after}`;
  return {
    value,
    cursor: start + separatorBefore.length + inserted.length
  };
}

function renderUnclosedBlock(lines) {
  return `<p>${escapeHtml(lines.join('\n')).replace(/\n/g, '<br>')}</p>`;
}

export function renderUMateMarkdown(value) {
  const lines = String(value ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let paragraph = [];
  const flushParagraph = () => {
    if (!paragraph.length) return;
    blocks.push(`<p>${paragraph.map(renderInline).join('<br>')}</p>`);
    paragraph = [];
  };

  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    const fence = line.match(/^\s*```([A-Za-z0-9_+-]{0,24})\s*$/);
    if (fence) {
      flushParagraph();
      let end = index + 1;
      while (end < lines.length && !/^\s*```\s*$/.test(lines[end])) end += 1;
      if (end === lines.length) {
        blocks.push(renderUnclosedBlock(lines.slice(index)));
        break;
      }
      const code = lines.slice(index + 1, end).join('\n');
      const chart = fence[1].toLowerCase() === 'chart' ? renderChart(code) : '';
      if (chart) {
        flushParagraph();
        blocks.push(chart);
      } else {
        const languageClass = fence[1] ? ` class="language-${fence[1]}"` : '';
        blocks.push(`<pre><code${languageClass}>${escapeHtml(code)}</code></pre>`);
      }
      index = end + 1;
      continue;
    }

    const displayMath = line.match(/^\s*\$\$(.*?)\$\$\s*$/);
    if (displayMath) {
      flushParagraph();
      blocks.push(`<div class="umate-math-block">${renderMath(displayMath[1], true)}</div>`);
      index += 1;
      continue;
    }
    if (/^\s*\$\$\s*$/.test(line)) {
      flushParagraph();
      let end = index + 1;
      while (end < lines.length && !/^\s*\$\$\s*$/.test(lines[end])) end += 1;
      if (end === lines.length) {
        blocks.push(renderUnclosedBlock(lines.slice(index)));
        break;
      }
      blocks.push(`<div class="umate-math-block">${renderMath(lines.slice(index + 1, end).join(' '), true)}</div>`);
      index = end + 1;
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      index += 1;
      continue;
    }

    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      flushParagraph();
      const level = heading[1].length;
      blocks.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      index += 1;
      continue;
    }

    if (index + 1 < lines.length && line.includes('|') && isTableSeparator(lines[index + 1])) {
      flushParagraph();
      const tableLines = [line, lines[index + 1]];
      index += 2;
      while (index < lines.length && lines[index].includes('|') && lines[index].trim()) {
        tableLines.push(lines[index]);
        index += 1;
      }
      blocks.push(renderTable(tableLines));
      continue;
    }

    if (/^\s*(?:-{3,}|_{3,}|\*{3,})\s*$/.test(line)) {
      flushParagraph();
      blocks.push('<hr>');
      index += 1;
      continue;
    }

    const quote = line.match(/^\s{0,3}>\s?(.*)$/);
    if (quote) {
      flushParagraph();
      const quoteLines = [];
      while (index < lines.length) {
        const nextQuote = lines[index].match(/^\s{0,3}>\s?(.*)$/);
        if (!nextQuote) break;
        quoteLines.push(renderInline(nextQuote[1]));
        index += 1;
      }
      blocks.push(`<blockquote><p>${quoteLines.join('<br>')}</p></blockquote>`);
      continue;
    }

    const unordered = line.match(/^\s{0,3}([-+*])\s+(.+)$/);
    const ordered = line.match(/^\s{0,3}(\d{1,4})[.)]\s+(.+)$/);
    if (unordered || ordered) {
      flushParagraph();
      const isOrdered = Boolean(ordered);
      const listLines = [];
      while (index < lines.length) {
        const item = isOrdered
          ? lines[index].match(/^\s{0,3}(\d{1,4})[.)]\s+(.+)$/)
          : lines[index].match(/^\s{0,3}([-+*])\s+(.+)$/);
        if (!item) break;
        listLines.push(`<li>${renderInline(item[isOrdered ? 2 : 2])}</li>`);
        index += 1;
      }
      const start = isOrdered && Number(ordered[1]) > 1 ? ` start="${Number(ordered[1])}"` : '';
      const tag = isOrdered ? 'ol' : 'ul';
      blocks.push(`<${tag}${start}>${listLines.join('')}</${tag}>`);
      continue;
    }

    paragraph.push(line);
    index += 1;
  }

  flushParagraph();
  return blocks.join('');
}
