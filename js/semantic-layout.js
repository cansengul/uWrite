const HEADING_PATTERN = /^ {0,3}#{1,3}\s+(.+?)\s*#*\s*$/;
const LIST_PATTERN = /^([ \t]*)([-*+]|\d+[.)])\s+(.+)$/;

export function parseHandwritingBlocks(value) {
  const rawText = String(value ?? '');
  const sourceLines = rawText.split('\n');
  if (sourceLines.length > 1 && sourceLines[sourceLines.length - 1] === '') sourceLines.pop();

  return sourceLines.map((source, blockId) => {
    const text = source.replace(/\r$/, '');
    if (!text.trim()) {
      return {
        blockId,
        kind: 'blank',
        text: '',
        indent: 0,
        spaceBefore: 0,
        keepWithNext: false
      };
    }

    const heading = HEADING_PATTERN.exec(text);
    if (heading) {
      return {
        blockId,
        kind: 'heading',
        text: heading[1],
        indent: 0,
        spaceBefore: 0.55,
        keepWithNext: true
      };
    }

    const listItem = LIST_PATTERN.exec(text);
    if (listItem) {
      const sourceIndent = listItem[1].replace(/\t/g, '  ').length;
      return {
        blockId,
        kind: 'list',
        text: `${listItem[2]} ${listItem[3]}`,
        indent: 1 + Math.floor(sourceIndent / 2),
        spaceBefore: 0,
        keepWithNext: false
      };
    }

    return {
      blockId,
      kind: 'paragraph',
      text,
      indent: 0,
      spaceBefore: 0,
      keepWithNext: false
    };
  });
}

export function paginateSemanticLines(lines, { lineHeight, usableHeight } = {}) {
  if (!Array.isArray(lines)) throw new TypeError('Textzeilen müssen als Array übergeben werden.');
  if (!Number.isFinite(lineHeight) || lineHeight <= 0 ||
      !Number.isFinite(usableHeight) || usableHeight <= 0) {
    throw new RangeError('Ungültige Maße für die Seitenplanung.');
  }
  if (!lines.length) return [];

  const pages = [];
  let page = [];
  let usedHeight = 0;
  const addPage = () => {
    if (page.length) pages.push(page);
    page = [];
    usedHeight = 0;
  };
  const beforeHeight = line => Math.max(0, Number(line.spaceBefore) || 0) * lineHeight;
  const heightOf = line => Math.max(
    lineHeight,
    Number.isFinite(line.layoutHeight) ? line.layoutHeight : lineHeight
  );

  const keepGroupHeight = (index, includeFirstSpacing) => {
    const blockId = lines[index].blockId;
    let next = index;
    let groupHeight = 0;
    let first = true;
    while (next < lines.length && lines[next].blockId === blockId) {
      groupHeight += heightOf(lines[next]) + (first && !includeFirstSpacing ? 0 : beforeHeight(lines[next]));
      first = false;
      next++;
    }

    while (next < lines.length && lines[next].kind === 'blank') {
      groupHeight += heightOf(lines[next]) + beforeHeight(lines[next]);
      next++;
    }
    if (next < lines.length) groupHeight += heightOf(lines[next]) + beforeHeight(lines[next]);
    return groupHeight;
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (page.length && line.blockStart && line.keepWithNext) {
      const currentPageGroup = keepGroupHeight(index, true);
      const newPageGroup = keepGroupHeight(index, false);
      if (usedHeight + currentPageGroup > usableHeight &&
          newPageGroup <= usableHeight) addPage();
    }

    let leading = page.length ? beforeHeight(line) : 0;
    const height = heightOf(line);
    if (page.length && usedHeight + leading + height > usableHeight) {
      addPage();
      leading = 0;
    }
    const positionedLine = Array.isArray(line) ? line : { ...line };
    positionedLine.yOffset = usedHeight + leading;
    page.push(positionedLine);
    usedHeight += leading + height;
  }

  addPage();
  return pages;
}
