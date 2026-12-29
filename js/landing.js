(() => {
  const englishTranslations = {
    'Hauptnavigation': 'Main navigation',
    'uWrite Startseite': 'uWrite home',
    'Funktionen': 'Features',
    'KI-Funktionen': 'AI features',
    'App öffnen': 'Open app',
    'Schreiben,': 'Write,',
    "als wärst du's.": 'as if you wrote it yourself.',
    'Deine persönliche Handschrift, direkt aus deinem Text. Als GoodNotes-Datei exportieren und dort radieren.': 'Your own handwriting, created directly from your text. Export it as a Goodnotes file and erase it there.',
    'Kostenlos starten': 'Get started for free',
    "So funktioniert's": 'How it works',
    'uWrite Vorteile': 'Benefits of uWrite',
    'Ohne Anmeldung': 'No sign-in required',
    'Kostenlos': 'Free',
    'Privat auf deinem Gerät': 'Private on your device',
    'GoodNotes exportieren & radieren': 'Export to Goodnotes and erase',
    'uWrite App Vorschau': 'uWrite app preview',
    'Einrichten': 'Setup',
    'Dokument': 'Document',
    'Seite 1': 'Page 1',
    'Text hier einfügen, um ihn in Handschrift umzuwandeln...': 'Paste text here to convert it to handwriting...',
    'direkt radierbar': 'Editable with the eraser',
    'Mehr als eine Schriftart': 'More than a font',
    'Dein Text.': 'Your text.',
    'Deine Handschrift.': 'Your handwriting.',
    'uWrite macht aus digitalen Worten etwas Persönliches – ohne komplizierte Einrichtung.': 'uWrite turns digital text into something personal—without complicated setup.',
    'Eigene Schrift aufnehmen': 'Capture your handwriting',
    'Scanne deine Buchstaben einmalig ein. uWrite baut daraus deine persönliche digitale Handschrift.': 'Scan your letters once. uWrite turns them into your own digital handwriting.',
    'Text einfach eingeben': 'Enter text with ease',
    'Schreibe oder füge deinen Text ein. Das Layout passt sich automatisch an deine Seite an.': 'Type or paste your text. The layout automatically adapts to your page.',
    'PDF, Bild & GoodNotes-Datei exportieren': 'Export as PDF, image, or Goodnotes file',
    'Exportiere dein Ergebnis als PDF oder Bild – oder als GoodNotes-Datei, die du dort weiterbearbeiten kannst.': 'Export your result as a PDF or image—or as a Goodnotes file you can continue editing there.',
    'GoodNotes-Workflow': 'Goodnotes workflow',
    'Direkt in': 'Right in',
    'Exportiere deine Handschrift als echte GoodNotes-Datei – und bearbeite sie dort weiter.': 'Export your handwriting as a native Goodnotes file and keep editing it there.',
    'GoodNotes-Datei erstellen': 'Create a Goodnotes file',
    'In einem Klick aus uWrite exportieren.': 'Export from uWrite with one click.',
    'In GoodNotes radieren': 'Erase in Goodnotes',
    'Einzelne Stellen einfach korrigieren und überarbeiten.': 'Easily correct and revise individual parts.',
    'Deine Handschrift bleibt erhalten': 'Your handwriting stays intact',
    'Sauber, editierbar und bereit für deine Notizen.': 'Clean, editable, and ready for your notes.',
    'GoodNotes-Export ausprobieren': 'Try Goodnotes export',
    'GoodNotes-Datei mit Radierfunktion': 'Goodnotes file with eraser support',
    'KI-Funktionen': 'AI features',
    'uMate KI-Funktionen': 'uMate AI features',
    'Mehr als nur': 'More than just',
    'Handschrift.': 'handwriting.',
    'Mit uMate bekommst du einen persönlichen KI-Lernpartner direkt in uWrite.': 'uMate gives you a personal AI study partner right in uWrite.',
    'Arbeitsblätter lösen': 'Solve worksheets',
    'Lade ein Arbeitsblatt hoch oder gib eine Aufgabe ein. uMate hilft beim Lösen und übernimmt Antworten auf Wunsch in dein Blatt oder Heft.': 'Upload a worksheet or enter a problem. uMate helps solve it and can add answers to your worksheet or notebook.',
    'Texte verständlicher machen': 'Make texts easier to understand',
    'Der Humanizer formuliert deinen Text natürlicher und verständlicher. Du siehst die Änderungen und entscheidest selbst, was übernommen wird.': 'The Humanizer makes your text sound more natural and clear. Review the changes and decide what to keep.',
    'Lernzettel erstellen': 'Create study notes',
    'uMate fasst Inhalte zusammen und hilft dir dabei, Lernmaterial in übersichtliche Notizen und Lernzettel zu verwandeln.': 'uMate summarizes content and helps turn study material into clear notes and study guides.',
    'In drei Schritten fertig': 'Done in three simple steps',
    "So einfach geht's.": "It's that easy.",
    'Du brauchst kein Designwissen und keine komplizierte Software. uWrite führt dich direkt zum Ergebnis.': 'No design skills or complicated software needed. uWrite takes you straight to the result.',
    'Jetzt ausprobieren': 'Try it now',
    'Schrift aufnehmen': 'Capture your handwriting',
    'Deine Buchstaben einmalig scannen und speichern.': 'Scan and save your letters just once.',
    'Text eingeben': 'Enter text',
    'Deinen Text schreiben, einfügen oder anpassen.': 'Type, paste, or edit your text.',
    'Exportieren': 'Export',
    'Als PDF, Bild oder GoodNotes-Datei sichern und direkt verwenden.': 'Save as a PDF, image, or Goodnotes file and use it right away.',
    'Zur App': 'Go to app',
    'Erstellt von Can Şengül': 'Created by Can Şengül',
    'uWrite – Deine Handschrift, digital': 'uWrite — your handwriting, digitized',
    'uWrite verwandelt deinen digitalen Text in deine persönliche Handschrift. Kostenlos, privat und ohne Anmeldung.': 'uWrite turns your digital text into your own handwriting. Free, private, and no sign-in required.',
    'Text eingeben, eigene Handschrift verwenden und als PDF, Bild oder GoodNotes-Datei exportieren.': 'Enter text, use your own handwriting, and export it as a PDF, image, or Goodnotes file.',
    'de_DE': 'en_US'
  };
  const originalTextNodes = new WeakMap();
  const originalAttributes = new WeakMap();

  function getLanguage() {
    let storedLanguage = null;
    try {
      storedLanguage = localStorage.getItem('uwrite-language');
    } catch (_) {}

    if (storedLanguage === 'en' || storedLanguage === 'de') return storedLanguage;

    const browserLanguages = navigator.languages?.length
      ? navigator.languages
      : [navigator.language || 'de'];
    const tags = browserLanguages.map(preferred => preferred.toLowerCase().split(/[-_]/)[0]);
    return tags.find(tag => tag === 'en' || tag === 'de') || 'de';
  }

  function normalizedText(value) {
    return value.replace(/\s+/g, ' ').trim();
  }

  function applyLanguage(language) {
    document.documentElement.lang = language;

    [document.querySelector('title'), document.body].filter(Boolean).forEach(root => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (!originalTextNodes.has(node)) originalTextNodes.set(node, node.nodeValue);
        const source = originalTextNodes.get(node);
        const translation = language === 'en'
          ? englishTranslations[normalizedText(source)]
          : null;
        if (translation === undefined || translation === null) {
          node.nodeValue = source;
        } else {
          const leadingWhitespace = source.match(/^\s*/)[0];
          const trailingWhitespace = source.match(/\s*$/)[0];
          node.nodeValue = `${leadingWhitespace}${translation}${trailingWhitespace}`;
        }
      }
    });

    document.querySelectorAll('[aria-label], [title], meta[name="description"], meta[property^="og:"]').forEach(element => {
      let attributes = originalAttributes.get(element);
      if (!attributes) {
        attributes = new Map();
        originalAttributes.set(element, attributes);
      }
      const attributeNames = element instanceof HTMLMetaElement
        ? ['content']
        : ['aria-label', 'title'];
      attributeNames.forEach(name => {
        if (!element.hasAttribute(name)) return;
        if (!attributes.has(name)) attributes.set(name, element.getAttribute(name));
        const source = attributes.get(name);
        const translation = language === 'en' ? englishTranslations[normalizedText(source)] : null;
        element.setAttribute(name, translation || source);
      });
    });

    const locale = document.querySelector('meta[property="og:locale"]');
    if (locale) locale.content = language === 'en' ? 'en_US' : 'de_DE';
  }

  applyLanguage(getLanguage());
  window.addEventListener('storage', event => {
    if (event.key === 'uwrite-language' || event.key === null) applyLanguage(getLanguage());
  });
  window.addEventListener('uwrite-language-change', event => {
    applyLanguage(event.detail?.language === 'en' ? 'en' : 'de');
  });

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

  document.querySelectorAll('[data-copyright-current-year]').forEach(element => {
    element.textContent = String(new Date().getFullYear());
  });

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
  exportCount.textContent = `${new Intl.NumberFormat(document.documentElement.lang === 'en' ? 'en-US' : 'de-DE').format(count)}+`;
})();
