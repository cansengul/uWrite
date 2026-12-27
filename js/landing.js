(() => {
  const themeMedia = window.matchMedia('(prefers-color-scheme: dark)');
  const themeMeta = document.querySelector('meta[name="theme-color"]');

  const syncTheme = () => {
    let theme = 'auto';
    try {
      theme = localStorage.getItem('mw-theme') || 'auto';
    } catch (_) {}

    const dark = theme === 'dark' ||
      (theme === 'auto' && themeMedia.matches);
    document.documentElement.dataset.theme = theme;
    themeMeta?.setAttribute('content', dark ? '#101823' : '#f5f8fb');
  };

  themeMedia.addEventListener?.('change', syncTheme);
  window.addEventListener('storage', event => {
    if (event.key === 'mw-theme') syncTheme();
  });
  syncTheme();

  const revealElements = [...document.querySelectorAll('[data-reveal]')];
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.documentElement.classList.add('reveal-ready');

  if (reducedMotion || !('IntersectionObserver' in window)) {
    revealElements.forEach(element => element.classList.add('is-visible'));
  } else {
    const revealObserver = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-visible');
        revealObserver.unobserve(entry.target);
      });
    }, {
      threshold: 0.14,
      rootMargin: '0px 0px -8%'
    });
    revealElements.forEach(element => revealObserver.observe(element));
  }

  const exportCount = document.querySelector('[data-export-count]');
  if (!exportCount) return;

  const configuredCount = Number(window.uWriteLandingStats?.exportCount);
  const count = Number.isFinite(configuredCount) && configuredCount >= 0
    ? configuredCount
    : Number(exportCount.dataset.exportCount);

  if (!Number.isFinite(count)) return;
  exportCount.textContent = `${new Intl.NumberFormat('de-DE').format(count)}+`;
})();
