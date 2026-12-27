export function getScoreGaugeAppearance(score) {
  if (!Number.isInteger(score) || score < 0 || score > 100) return null;

  const hue = score <= 50
    ? 120 - score * 1.7
    : 35 - (score - 50) * 0.7;
  return {
    progress: `${score}%`,
    color: `hsl(${hue} 84% 42%)`,
    track: `hsla(${hue} 84% 42% / 22%)`
  };
}
