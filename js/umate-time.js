const PACIFIC_TIME_ZONE = 'America/Los_Angeles';

function getZonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  return Object.fromEntries(parts.map(part => [part.type, part.value]));
}

export function getPacificDateKey(now = new Date()) {
  const { year, month, day } = getZonedParts(now, PACIFIC_TIME_ZONE);
  return `${year}-${month}-${day}`;
}

export function getNextPacificMidnight(now = new Date()) {
  const pacific = getZonedParts(now, PACIFIC_TIME_ZONE);
  const nextDate = new Date(Date.UTC(
    Number(pacific.year),
    Number(pacific.month) - 1,
    Number(pacific.day) + 1
  ));
  const targetUtc = Date.UTC(
    nextDate.getUTCFullYear(),
    nextDate.getUTCMonth(),
    nextDate.getUTCDate()
  );
  let instant = targetUtc;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const zoned = getZonedParts(new Date(instant), PACIFIC_TIME_ZONE);
    const representedUtc = Date.UTC(
      Number(zoned.year),
      Number(zoned.month) - 1,
      Number(zoned.day),
      Number(zoned.hour),
      Number(zoned.minute),
      Number(zoned.second)
    );
    const offset = representedUtc - Math.floor(instant / 1000) * 1000;
    const corrected = targetUtc - offset;
    if (corrected === instant) break;
    instant = corrected;
  }

  return new Date(instant);
}

export function formatNextPacificResetTime(
  now = new Date(),
  locale = 'de-DE',
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
) {
  const hourCycle = new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hourCycle;
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: hourCycle === 'h11' || hourCycle === 'h12' ? 'numeric' : '2-digit',
    minute: '2-digit'
  }).format(getNextPacificMidnight(now));
}
