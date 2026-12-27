export function extractReleaseNotes(markdown, version) {
  const escapedVersion = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headingPattern = new RegExp(`^## \\[${escapedVersion}\\](?:\\s+-.*)?\\s*$`);
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex(line => headingPattern.test(line));
  if (start === -1) return null;

  let end = start + 1;
  while (end < lines.length && !/^## /.test(lines[end])) end += 1;
  return lines.slice(start, end).join('\n').trim();
}
