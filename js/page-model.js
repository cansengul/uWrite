export const GOODNOTES_PAGE_UNITS_PER_POINT = 11 / 6;
export const PAPER_MARGIN_STRIPE = Object.freeze({
  positionPt: 64.297152,
  widthPt: 0.45,
  opacity: 1,
  color: '#C13343'
});

export const PAPER_LAYOUT = Object.freeze({
  uniformLeftPt: 24,
  linedLeftOffPt: 48,
  linedLeftWithStripePt: 75.673152,
  rightPt: 24,
  bottomPt: 30,
  fontMax: Object.freeze({
    narrowRuled: 32,
    wideRuled: 32,
    notepad: 32,
    squared: 32,
    dotted: 36,
    blank: 48
  }),
  verticalStartRows: Object.freeze({
    narrowRuled: 0,
    wideRuled: 0,
    notepad: 0,
    squared: 1,
    dotted: 1,
    blank: 0
  })
});

export const PAGE_FORMATS = [
  { key: 'gn-std', name: 'GoodNotes Standard', portW: 455.04, portH: 588.45, linStyle: 'gn-lined' },
  { key: 'a3', name: 'A3', portW: 841.89, portH: 1190.55 },
  { key: 'a4', name: 'A4', portW: 595.28, portH: 841.89 },
  { key: 'a5', name: 'A5', portW: 419.53, portH: 595.28 },
  { key: 'a6', name: 'A6', portW: 297.64, portH: 419.53 },
  { key: 'a7', name: 'A7 (iPhone)', portW: 209.76, portH: 297.64 },
  { key: 'letter', name: 'Letter-Format', portW: 612, portH: 792 },
  { key: 'tabloid', name: 'Tabloid-Format', portW: 792, portH: 1224 },
  { key: 'custom', name: 'Angepasst', portW: 595, portH: 842 }
];

const PAPER_STYLES = {
  'gn-lined': { kind: 'narrowRuled', spacingPt: 17.5, firstLinePt: 50, baselineRowIndex: 1, bottomInsetPt: 13.2 },
  'gn-notepad': { kind: 'notepad', spacingPt: 14, firstLinePt: 14, baselineRowIndex: 1 },
  ruled: { kind: 'wideRuled', spacingPt: 25, firstLinePt: 49.5, baselineRowIndex: 1, bottomInsetPt: 13.2 },
  grid: { kind: 'squared', spacingPt: 16, firstLinePt: 15.75, baselineRowIndex: 1 },
  dot: { kind: 'dotted', spacingPt: 16, firstLinePt: 0, baselineRowIndex: 2 },
  blank: { kind: 'blank', spacingPt: 0 }
};

const GOODNOTES_PAPER_COLORS = {
  white: '#FFFFFF',
  yellow: '#F8F7E9',
  black: '#333333'
};

function normalizeHex(value, fallback) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(value || '').trim());
  return match ? `#${match[1].toUpperCase()}` : fallback;
}

function rgb(hex) {
  const value = normalizeHex(hex, '#000000').slice(1);
  return [
    parseInt(value.slice(0, 2), 16) / 255,
    parseInt(value.slice(2, 4), 16) / 255,
    parseInt(value.slice(4, 6), 16) / 255
  ];
}

function mixHex(foreground, background, opacity) {
  const fg = rgb(foreground);
  const bg = rgb(background);
  const channels = fg.map((channel, index) => Math.round((channel * opacity + bg[index] * (1 - opacity)) * 255));
  return `#${channels.map(channel => channel.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

export function getPageSizePoints(format, orientation, customSize) {
  const selected = PAGE_FORMATS.find(item => item.key === format) || PAGE_FORMATS[0];
  const size = format === 'custom' && customSize
    ? { width: Number(customSize.width), height: Number(customSize.height) }
    : { width: selected.portW, height: selected.portH };
  if (!(Number.isFinite(size.width) && size.width > 0 && Number.isFinite(size.height) && size.height > 0)) {
    throw new RangeError('Ungültige Seitengröße.');
  }
  const landscape = orientation === 'landscape';
  if ((size.width > size.height) !== landscape) {
    return { width: size.height, height: size.width };
  }
  return size;
}

export function createPageDefinition({
  format = 'gn-std',
  orientation = 'portrait',
  widthPt,
  heightPt,
  canvasWidth,
  canvasHeight,
  paperStyle = 'gn-lined',
  backgroundColor = GOODNOTES_PAPER_COLORS.white,
  lineColor = '#D0D2D3',
  stripeColor = PAPER_MARGIN_STRIPE.color,
  showRedMargin = true
} = {}) {
  const selectedSize = widthPt && heightPt
    ? { width: Number(widthPt), height: Number(heightPt) }
    : getPageSizePoints(format, orientation);
  const width = selectedSize.width;
  const height = selectedSize.height;
  if (!(Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0)) {
    throw new RangeError('Ungültige Seitengröße.');
  }
  const style = PAPER_STYLES[paperStyle] || PAPER_STYLES['gn-lined'];
  const background = normalizeHex(backgroundColor, GOODNOTES_PAPER_COLORS.white);
  const foreground = normalizeHex(lineColor, '#D0D2D3');
  const stripe = stripeColor ? normalizeHex(stripeColor, PAPER_MARGIN_STRIPE.color) : '';
  return Object.freeze({
    format,
    orientation,
    paperStyle: PAPER_STYLES[paperStyle] ? paperStyle : 'gn-lined',
    widthPt: width,
    heightPt: height,
    widthUnits: width * GOODNOTES_PAGE_UNITS_PER_POINT,
    heightUnits: height * GOODNOTES_PAGE_UNITS_PER_POINT,
    aspectRatio: width / height,
    canvasWidth: Number.isFinite(canvasWidth) && canvasWidth > 0 ? canvasWidth : Math.round(width * 4 / 3),
    canvasHeight: Number.isFinite(canvasHeight) && canvasHeight > 0 ? canvasHeight : Math.round(height * 4 / 3),
    backgroundColor: background,
    lineColor: foreground,
    lineOpacity: 1,
    stripeColor: stripe,
    showRedMargin: !!showRedMargin,
    stripeOpacity: PAPER_MARGIN_STRIPE.opacity,
    stripeWidthPt: PAPER_MARGIN_STRIPE.widthPt,
    lineWidthPt: 0.5,
    dotRadiusPt: 0.5,
    marginsPt: Object.freeze({
      top: style.firstLinePt || 0,
      right: PAPER_LAYOUT.rightPt,
      bottom: PAPER_LAYOUT.bottomPt,
      left: PAPER_LAYOUT.uniformLeftPt
    }),
    spacingPt: style.spacingPt,
    firstLinePt: style.firstLinePt || 0,
    templateKind: style.kind
  });
}

export function getTextStartPositionPx(page) {
  const ruled=['narrowRuled','wideRuled','notepad'].includes(page.templateKind);
  const startPt=ruled
    ? page.showRedMargin !== false
      ? PAPER_LAYOUT.linedLeftWithStripePt
      : PAPER_LAYOUT.linedLeftOffPt
    : page.marginsPt.left;
  return startPt*page.canvasWidth/page.widthPt;
}

export function getRightMarginPositionPx(page) {
  return page.marginsPt.right*page.canvasWidth/page.widthPt;
}

export function getWritingGrid(page) {
  const style = page && PAPER_STYLES[page.paperStyle];
  if (!page || !style || style.kind === 'blank' || !page.spacingPt) return null;
  const hasStrokeOffset = ['narrowRuled', 'wideRuled', 'notepad'].includes(style.kind);
  const firstRowPt = page.firstLinePt + (hasStrokeOffset ? page.lineWidthPt / 2 : 0);
  const verticalStartRows=PAPER_LAYOUT.verticalStartRows[style.kind]||0;
  const firstBaselinePt = firstRowPt +
    (style.baselineRowIndex + verticalStartRows) * page.spacingPt;
  const maximumRowPt = page.heightPt - (style.bottomInsetPt || 0) -
    (['narrowRuled', 'wideRuled'].includes(style.kind) ? page.lineWidthPt / 2 : 0);
  const lastRowIndex = style.kind === 'dotted'
    ? Math.floor((maximumRowPt - firstRowPt) / page.spacingPt)
    : Math.ceil((maximumRowPt - firstRowPt) / page.spacingPt) - 1;
  const baselineRowIndex=style.baselineRowIndex+verticalStartRows;
  const rowCount = lastRowIndex-Math.ceil(baselineRowIndex)+1;
  if (rowCount < 1) return null;
  return {
    firstBaselinePt,
    spacingPt: page.spacingPt,
    rowCount
  };
}

export function snapBaselineToWritingGrid(page, baselinePt) {
  const grid = getWritingGrid(page);
  if (!grid || !Number.isFinite(baselinePt)) return baselinePt;
  const row = Math.max(0, Math.round((baselinePt - grid.firstBaselinePt) / grid.spacingPt));
  return grid.firstBaselinePt + row * grid.spacingPt;
}

export function getPaperGeometry(page) {
  const { widthPt: width, heightPt: height, templateKind: kind } = page;
  const lines = [];
  const dots = [];
  const addHorizontal = y => lines.push({ x1: 0, y1: y, x2: width, y2: y, color: page.lineColor, opacity: page.lineOpacity, widthPt: page.lineWidthPt });
  const addVertical = x => lines.push({ x1: x, y1: 0, x2: x, y2: height, color: page.lineColor, opacity: page.lineOpacity, widthPt: page.lineWidthPt });

  if (kind === 'dotted') {
    for (let y = page.firstLinePt; y <= height; y += page.spacingPt) {
      for (let x = page.firstLinePt; x <= width; x += page.spacingPt) dots.push({ x, y, radiusPt: page.dotRadiusPt, color: page.lineColor, opacity: page.lineOpacity });
    }
  } else if (kind === 'squared') {
    for (let y = page.firstLinePt; y < height; y += page.spacingPt) addHorizontal(y);
    for (let x = page.firstLinePt; x < width; x += page.spacingPt) addVertical(x);
  } else if (kind === 'narrowRuled') {
    for (let y = page.firstLinePt + page.lineWidthPt / 2; y + page.lineWidthPt / 2 <= height - (PAPER_STYLES[page.paperStyle].bottomInsetPt || 0); y += page.spacingPt) addHorizontal(y);
  } else if (kind === 'wideRuled') {
    for (let y = page.firstLinePt + page.lineWidthPt / 2; y + page.lineWidthPt / 2 <= height - (PAPER_STYLES[page.paperStyle].bottomInsetPt || 0); y += page.spacingPt) addHorizontal(y);
  } else if (kind === 'notepad') {
    for (let y = page.firstLinePt + page.lineWidthPt / 2; y < height; y += page.spacingPt) addHorizontal(y);
  }

  if (page.showRedMargin !== false && page.stripeColor && page.marginsPt.left > 0 && ['narrowRuled', 'wideRuled', 'notepad'].includes(kind)) {
    lines.push({
      x1: PAPER_MARGIN_STRIPE.positionPt, y1: 0,
      x2: PAPER_MARGIN_STRIPE.positionPt, y2: height,
      color: page.stripeColor, opacity: page.stripeOpacity, widthPt: page.stripeWidthPt
    });
  }
  return { lines, dots };
}

export function drawPaperBackground(context, page) {
  const scaleX = page.canvasWidth / page.widthPt;
  const scaleY = page.canvasHeight / page.heightPt;
  context.save();
  context.setTransform(scaleX, 0, 0, scaleY, 0, 0);
  context.fillStyle = page.backgroundColor;
  context.fillRect(0, 0, page.widthPt, page.heightPt);
  const geometry = getPaperGeometry(page);
  for (const line of geometry.lines) {
    context.globalAlpha = line.opacity;
    context.strokeStyle = line.color;
    context.lineWidth = line.widthPt;
    context.lineCap = 'butt';
    context.beginPath();
    context.moveTo(line.x1, line.y1);
    context.lineTo(line.x2, line.y2);
    context.stroke();
  }
  for (const dot of geometry.dots) {
    context.globalAlpha = dot.opacity;
    context.fillStyle = dot.color;
    context.beginPath();
    context.arc(dot.x, dot.y, dot.radiusPt, 0, Math.PI * 2);
    context.fill();
  }
  context.restore();
}

function pdfNumber(value) {
  return Number(value.toFixed(4)).toString();
}

function pdfOpaqueColor(color, opacity, background) {
  return rgb(mixHex(color, background, opacity)).map(pdfNumber).join(' ');
}

function pdfStream(content) {
  const bytes = new TextEncoder().encode(content);
  const header = `<< /Length ${bytes.length} >>\nstream\n`;
  return { header: new TextEncoder().encode(header), bytes, footer: new TextEncoder().encode('\nendstream') };
}

export function createPaperPdf(page) {
  const { widthPt: width, heightPt: height, backgroundColor: background } = page;
  const content = [`${rgb(background).map(pdfNumber).join(' ')} rg`, `0 0 ${pdfNumber(width)} ${pdfNumber(height)} re f`];
  const geometry = getPaperGeometry(page);
  for (const line of geometry.lines) {
    const color = pdfOpaqueColor(line.color, line.opacity, background);
    content.push(
      `${color} RG`,
      `${pdfNumber(line.widthPt)} w`,
      `${pdfNumber(line.x1)} ${pdfNumber(height - line.y1)} m`,
      `${pdfNumber(line.x2)} ${pdfNumber(height - line.y2)} l`,
      'S'
    );
  }
  for (const dot of geometry.dots) {
    const x = dot.x;
    const y = height - dot.y;
    const r = dot.radiusPt;
    const k = r * 0.5522847;
    content.push(
      `${pdfOpaqueColor(dot.color, dot.opacity, background)} rg`,
      `${pdfNumber(x + r)} ${pdfNumber(y)} m`,
      `${pdfNumber(x + r)} ${pdfNumber(y - k)} ${pdfNumber(x + k)} ${pdfNumber(y - r)} ${pdfNumber(x)} ${pdfNumber(y - r)} c`,
      `${pdfNumber(x - k)} ${pdfNumber(y - r)} ${pdfNumber(x - r)} ${pdfNumber(y - k)} ${pdfNumber(x - r)} ${pdfNumber(y)} c`,
      `${pdfNumber(x - r)} ${pdfNumber(y + k)} ${pdfNumber(x - k)} ${pdfNumber(y + r)} ${pdfNumber(x)} ${pdfNumber(y + r)} c`,
      `${pdfNumber(x + k)} ${pdfNumber(y + r)} ${pdfNumber(x + r)} ${pdfNumber(y + k)} ${pdfNumber(x + r)} ${pdfNumber(y)} c f`
    );
  }
  const stream = pdfStream(content.join('\n'));
  const objects = [
    new TextEncoder().encode('<< /Type /Catalog /Pages 2 0 R >>'),
    new TextEncoder().encode('<< /Type /Pages /Count 1 /Kids [3 0 R] >>'),
    new TextEncoder().encode(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pdfNumber(width)} ${pdfNumber(height)}] /Contents 4 0 R >>`),
    new Uint8Array([...stream.header, ...stream.bytes, ...stream.footer])
  ];
  const chunks = [new TextEncoder().encode('%PDF-1.7\n%\x80\x80\x80\x80\n')];
  const offsets = [];
  let length = chunks[0].length;
  objects.forEach((object, index) => {
    offsets.push(length);
    const prefix = new TextEncoder().encode(`${index + 1} 0 obj\n`);
    const suffix = new TextEncoder().encode('\nendobj\n');
    chunks.push(prefix, object, suffix);
    length += prefix.length + object.length + suffix.length;
  });
  const xrefOffset = length;
  const xref = [
    `xref\n0 ${objects.length + 1}\n`,
    '0000000000 65535 f \n',
    ...offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`),
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  ].join('');
  chunks.push(new TextEncoder().encode(xref));
  return new Blob(chunks, { type: 'application/pdf' });
}
