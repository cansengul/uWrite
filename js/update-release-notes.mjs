function parseVersion(version) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version || '');
  return match ? match.slice(1).map(Number) : null;
}

function compareVersions(left, right) {
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

export function extractReleaseNotes(markdown, version, previousVersion = null) {
  const target = parseVersion(version);
  if (!target) return null;

  const lines = markdown.split(/\r?\n/);
  const sections = [];
  for (let index = 0; index < lines.length; index += 1) {
    const heading = /^## \[([^\]]+)\](?:\s+-.*)?\s*$/.exec(lines[index]);
    if (!heading) continue;
    const sectionVersion = parseVersion(heading[1]);
    if (!sectionVersion) continue;
    let end = index + 1;
    while (end < lines.length && !/^## /.test(lines[end])) end += 1;
    sections.push({
      version: sectionVersion,
      content: lines.slice(index, end).join('\n').trim()
    });
    index = end - 1;
  }

  if (!sections.some(section => compareVersions(section.version, target) === 0)) return null;

  const previous = parseVersion(previousVersion);
  const selected = sections
    .filter(section =>
      compareVersions(section.version, target) <= 0 &&
      (previous
        ? compareVersions(section.version, previous) > 0
        : compareVersions(section.version, target) === 0)
    )
    .sort((left, right) => compareVersions(left.version, right.version));
  if (!selected.length) return null;
  return selected.map(section => section.content).join('\n\n');
}
