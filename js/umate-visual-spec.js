export function splitTableRow(line) {
  return String(line).trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
}

export function isTableSeparator(line) {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell));
}

export function parseTableSpec(lines) {
  if (!Array.isArray(lines) || lines.length < 2 ||
      !lines[0].includes('|') || !isTableSeparator(lines[1])) return null;
  const headers = splitTableRow(lines[0]);
  if (!headers.length) return null;
  const alignments = splitTableRow(lines[1]).map(cell => (
    cell.startsWith(':') && cell.endsWith(':') ? 'center'
      : cell.endsWith(':') ? 'right'
        : cell.startsWith(':') ? 'left'
          : ''
  ));
  return {
    headers,
    alignments,
    rows: lines.slice(2).map(splitTableRow)
  };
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

export function parseChartSpec(source) {
  if (String(source).length > 4096) return null;
  try {
    return normalizeChartSpec(JSON.parse(source));
  } catch {
    return null;
  }
}
