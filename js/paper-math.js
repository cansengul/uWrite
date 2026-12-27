const SYMBOL_COMMANDS = Object.freeze({
  alpha: 'α',
  beta: 'β',
  cdot: '·',
  div: '÷',
  gamma: 'γ',
  ge: '≥',
  infty: '∞',
  le: '≤',
  mu: 'μ',
  neq: '≠',
  pi: 'π',
  pm: '±',
  sigma: 'σ',
  theta: 'θ',
  times: '×'
});

const MAX_EXPRESSION_LENGTH = 4096;
const MAX_PARSE_DEPTH = 24;
const MAX_NODE_COUNT = 1024;
const OPEN_DELIMITERS = [
  { open: '\\(', close: '\\)', display: false },
  { open: '\\[', close: '\\]', display: true }
];

class MathParseError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

class MathExpressionParser {
  constructor(source) {
    this.source = source;
    this.index = 0;
    this.nodeCount = 0;
  }

  parse() {
    const expression = this.parseRow(null, 0);
    if (this.index !== this.source.length) throw new MathParseError('unexpected-token');
    return expression;
  }

  parseRow(stopAt, depth) {
    this.checkDepth(depth);
    const children = [];
    let text = '';
    const flushText = () => {
      if (!text) return;
      children.push(this.createNode({ type: 'text', value: text }));
      text = '';
    };

    while (this.index < this.source.length) {
      const character = this.source[this.index];
      if (character === stopAt) break;
      if (character === '}') throw new MathParseError('unexpected-close-brace');
      if (character === '^' || character === '_') {
        throw new MathParseError('script-without-base');
      }

      flushText();
      const atom = this.parseAtom(depth + 1);
      children.push(this.parseScripts(atom, depth + 1));
    }

    flushText();
    return this.createNode({ type: 'row', children });
  }

  parseAtom(depth) {
    this.checkDepth(depth);
    const character = this.source[this.index];
    if (character === '{') return this.parseGroup(depth + 1);
    if (character !== '\\') {
      this.index++;
      return this.createNode({ type: 'text', value: character });
    }

    this.index++;
    const commandStart = this.index;
    while (/[A-Za-z]/.test(this.source[this.index] || '')) this.index++;
    const command = this.source.slice(commandStart, this.index);
    if (!command) {
      const escaped = this.source[this.index++];
      if (escaped === '{' || escaped === '}') return this.createNode({ type: 'text', value: escaped });
      throw new MathParseError('unsupported-escape');
    }

    if (command === 'frac') {
      return this.createNode({
        type: 'fraction',
        numerator: this.parseRequiredGroup(depth + 1),
        denominator: this.parseRequiredGroup(depth + 1)
      });
    }
    if (command === 'sqrt') {
      return this.createNode({ type: 'radical', radicand: this.parseRequiredGroup(depth + 1) });
    }
    if (Object.prototype.hasOwnProperty.call(SYMBOL_COMMANDS, command)) {
      return this.createNode({ type: 'text', value: SYMBOL_COMMANDS[command] });
    }
    throw new MathParseError('unsupported-command');
  }

  parseScripts(base, depth) {
    let superscript = null;
    let subscript = null;
    while (this.source[this.index] === '^' || this.source[this.index] === '_') {
      const marker = this.source[this.index++];
      const value = this.parseScriptArgument(depth + 1);
      if (marker === '^') {
        if (superscript) throw new MathParseError('duplicate-superscript');
        superscript = value;
      } else {
        if (subscript) throw new MathParseError('duplicate-subscript');
        subscript = value;
      }
    }
    if (!superscript && !subscript) return base;
    return this.createNode({ type: 'script', base, superscript, subscript });
  }

  parseScriptArgument(depth) {
    this.checkDepth(depth);
    if (this.source[this.index] === '{') return this.parseGroup(depth + 1);
    if (this.index >= this.source.length || this.source[this.index] === '}') {
      throw new MathParseError('missing-script-argument');
    }
    return this.parseAtom(depth + 1);
  }

  parseRequiredGroup(depth) {
    this.checkDepth(depth);
    if (this.source[this.index] !== '{') throw new MathParseError('missing-group');
    return this.parseGroup(depth + 1);
  }

  parseGroup(depth) {
    this.checkDepth(depth);
    this.index++;
    const group = this.parseRow('}', depth + 1);
    if (this.source[this.index] !== '}') throw new MathParseError('unclosed-group');
    this.index++;
    return group;
  }

  createNode(node) {
    this.nodeCount++;
    if (this.nodeCount > MAX_NODE_COUNT) throw new MathParseError('too-many-nodes');
    return node;
  }

  checkDepth(depth) {
    if (depth > MAX_PARSE_DEPTH) throw new MathParseError('nesting-limit');
  }
}

function isEscaped(source, index) {
  let backslashes = 0;
  for (let cursor = index - 1; cursor >= 0 && source[cursor] === '\\'; cursor--) backslashes++;
  return backslashes % 2 === 1;
}

function findUnescaped(source, delimiter, start) {
  let index = source.indexOf(delimiter, start);
  while (index >= 0 && isEscaped(source, index)) index = source.indexOf(delimiter, index + delimiter.length);
  return index;
}

export function parsePaperMath(value) {
  const source = String(value ?? '');
  const blocks = [];
  let cursor = 0;
  const appendText = value => {
    if (!value && blocks.length) return;
    const previous = blocks[blocks.length - 1];
    if (previous?.type === 'text') previous.value += value;
    else blocks.push({ type: 'text', value });
  };

  while (cursor < source.length) {
    let next = null;
    for (const delimiter of OPEN_DELIMITERS) {
      const index = findUnescaped(source, delimiter.open, cursor);
      if (index >= 0 && (!next || index < next.index)) next = { ...delimiter, index };
    }
    if (!next) break;
    if (next.index > cursor) appendText(source.slice(cursor, next.index));

    const expressionStart = next.index + next.open.length;
    const expressionEnd = findUnescaped(source, next.close, expressionStart);
    if (expressionEnd < 0) {
      appendText(source.slice(next.index));
      cursor = source.length;
      break;
    }

    const expressionSource = source.slice(expressionStart, expressionEnd);
    let expression = null;
    let parseError = null;
    try {
      if (expressionSource.length > MAX_EXPRESSION_LENGTH) throw new MathParseError('expression-too-long');
      expression = new MathExpressionParser(expressionSource).parse();
    } catch (error) {
      if (!(error instanceof MathParseError) && !(error instanceof RangeError)) throw error;
      parseError = error.code || 'expression-too-long';
    }
    blocks.push({
      type: 'math',
      display: next.display,
      source: expressionSource,
      expression,
      parseError
    });
    cursor = expressionEnd + next.close.length;
  }

  if (cursor < source.length) appendText(source.slice(cursor));
  else if (blocks.length === 0) blocks.push({ type: 'text', value: '' });
  return blocks;
}

export function layoutPaperMath(expression, {
  lineHeight,
  measureText,
  scale = 1
} = {}) {
  if (!Number.isFinite(lineHeight) || lineHeight <= 0 ||
      typeof measureText !== 'function' ||
      !Number.isFinite(scale) || scale <= 0) {
    throw new RangeError('Ungültige Maße für das mathematische Layout.');
  }

  const measure = (value, textScale) => {
    const width = measureText(value, textScale);
    if (!Number.isFinite(width) || width < 0) {
      throw new RangeError('Die Glyphenmessung muss eine endliche, nicht negative Breite liefern.');
    }
    return width;
  };
  const line = lineHeight * scale;

  function layout(node, nodeScale) {
    if (!node || typeof node !== 'object') throw new TypeError('Ungültiger mathematischer Strukturknoten.');
    if (node.type === 'text') {
      return {
        width: measure(node.value, nodeScale),
        ascent: line * 0.75,
        descent: line * 0.25,
        placements: [{ text: node.value, x: 0, baseline: 0, scale: nodeScale }],
        rules: []
      };
    }
    if (node.type === 'row') {
      const result = { width: 0, ascent: 0, descent: 0, placements: [], rules: [] };
      for (const child of node.children) {
        const childLayout = layout(child, nodeScale);
        result.placements.push(...childLayout.placements.map(item => ({ ...item, x: item.x + result.width })));
        result.rules.push(...childLayout.rules.map(rule => ({
          ...rule,
          x1: rule.x1 + result.width,
          x2: rule.x2 + result.width
        })));
        result.width += childLayout.width;
        result.ascent = Math.max(result.ascent, childLayout.ascent);
        result.descent = Math.max(result.descent, childLayout.descent);
      }
      return result;
    }
    if (node.type === 'fraction') {
      const numerator = layout(node.numerator, nodeScale * 0.72);
      const denominator = layout(node.denominator, nodeScale * 0.72);
      const padding = line * 0.12;
      const barGap = line * 0.08;
      const ruleWidth = Math.max(0.7, line * 0.045);
      const width = Math.max(numerator.width, denominator.width) + padding * 2;
      const numeratorBaseline = -(barGap + ruleWidth / 2 + numerator.descent);
      const denominatorBaseline = barGap + ruleWidth / 2 + denominator.ascent;
      const numeratorX = (width - numerator.width) / 2;
      const denominatorX = (width - denominator.width) / 2;
      return {
        width,
        ascent: -numeratorBaseline + numerator.ascent,
        descent: denominatorBaseline + denominator.descent,
        placements: [
          ...numerator.placements.map(item => ({
            ...item,
            x: item.x + numeratorX,
            baseline: item.baseline + numeratorBaseline
          })),
          ...denominator.placements.map(item => ({
            ...item,
            x: item.x + denominatorX,
            baseline: item.baseline + denominatorBaseline
          }))
        ],
        rules: [
          ...numerator.rules.map(rule => ({
            ...rule,
            x1: rule.x1 + numeratorX,
            x2: rule.x2 + numeratorX,
            y1: rule.y1 + numeratorBaseline,
            y2: rule.y2 + numeratorBaseline
          })),
          ...denominator.rules.map(rule => ({
            ...rule,
            x1: rule.x1 + denominatorX,
            x2: rule.x2 + denominatorX,
            y1: rule.y1 + denominatorBaseline,
            y2: rule.y2 + denominatorBaseline
          })),
          { x1: 0, y1: 0, x2: width, y2: 0, width: ruleWidth }
        ]
      };
    }
    if (node.type === 'radical') {
      const radicand = layout(node.radicand, nodeScale);
      const radicalWidth = measure('√', nodeScale);
      const gap = line * 0.06;
      const overbarY = -(radicand.ascent + gap * 0.25);
      return {
        width: radicalWidth + gap + radicand.width,
        ascent: Math.max(radicand.ascent + gap * 0.25, line * 0.9),
        descent: Math.max(radicand.descent, line * 0.25),
        placements: [
          { text: '√', x: 0, baseline: 0, scale: nodeScale },
          ...radicand.placements.map(item => ({
            ...item,
            x: item.x + radicalWidth + gap
          }))
        ],
        rules: [
          ...radicand.rules.map(rule => ({
            ...rule,
            x1: rule.x1 + radicalWidth + gap,
            x2: rule.x2 + radicalWidth + gap
          })),
          {
            x1: radicalWidth,
            y1: overbarY,
            x2: radicalWidth + gap + radicand.width,
            y2: overbarY,
            width: Math.max(0.7, line * 0.045)
          }
        ]
      };
    }
    if (node.type === 'script') {
      const base = layout(node.base, nodeScale);
      const scriptScale = nodeScale * 0.62;
      const superscript = node.superscript ? layout(node.superscript, scriptScale) : null;
      const subscript = node.subscript ? layout(node.subscript, scriptScale) : null;
      const gap = line * 0.06;
      const scriptWidth = Math.max(superscript?.width || 0, subscript?.width || 0);
      const supBaseline = -line * 0.48;
      const subBaseline = line * 0.28;
      const placements = [...base.placements];
      const rules = [...base.rules];

      if (superscript) {
        placements.push(...superscript.placements.map(item => ({
          ...item,
          x: item.x + base.width + gap,
          baseline: item.baseline + supBaseline
        })));
        rules.push(...superscript.rules.map(rule => ({
          ...rule,
          x1: rule.x1 + base.width + gap,
          x2: rule.x2 + base.width + gap,
          y1: rule.y1 + supBaseline,
          y2: rule.y2 + supBaseline
        })));
      }
      if (subscript) {
        placements.push(...subscript.placements.map(item => ({
          ...item,
          x: item.x + base.width + gap,
          baseline: item.baseline + subBaseline
        })));
        rules.push(...subscript.rules.map(rule => ({
          ...rule,
          x1: rule.x1 + base.width + gap,
          x2: rule.x2 + base.width + gap,
          y1: rule.y1 + subBaseline,
          y2: rule.y2 + subBaseline
        })));
      }

      return {
        width: base.width + (scriptWidth ? gap + scriptWidth : 0),
        ascent: Math.max(base.ascent, superscript ? -supBaseline + superscript.ascent : 0),
        descent: Math.max(base.descent, subscript ? subBaseline + subscript.descent : 0),
        placements,
        rules
      };
    }
    throw new TypeError(`Unbekannter mathematischer Knotentyp: ${node.type}`);
  }

  return layout(expression, scale);
}
