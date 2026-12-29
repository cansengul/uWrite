export const UMATE_SCROLL_END_THRESHOLD = 48;
export const UMATE_SCROLL_POSITION_TOLERANCE = 1.5;

export function isUMateAtLatestPosition(metrics, threshold = UMATE_SCROLL_END_THRESHOLD) {
  const maximumScrollTop = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
  const boundedScrollTop = Math.min(maximumScrollTop, Math.max(0, metrics.scrollTop));
  return maximumScrollTop - boundedScrollTop <= threshold + UMATE_SCROLL_POSITION_TOLERANCE;
}

export function captureUMateScrollPosition(metrics) {
  const maximumScrollTop = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
  const boundedScrollTop = Math.min(maximumScrollTop, Math.max(0, metrics.scrollTop));
  return {
    progress: maximumScrollTop ? boundedScrollTop / maximumScrollTop : 1,
    atLatest: isUMateAtLatestPosition(metrics)
  };
}

export function restoreUMateScrollPosition(position, metrics) {
  const maximumScrollTop = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
  if (!position || position.atLatest) return maximumScrollTop;
  const progress = Number.isFinite(position.progress)
    ? Math.min(1, Math.max(0, position.progress))
    : 0;
  return maximumScrollTop * progress;
}

export function updateUMateAutoScroll(currentlyEnabled, metrics, previousScrollTop) {
  if (isUMateAtLatestPosition(metrics)) return true;
  if (metrics.scrollTop < previousScrollTop - UMATE_SCROLL_POSITION_TOLERANCE) return false;
  return currentlyEnabled;
}
