export const UMATE_WELCOME_GREETINGS = Object.freeze({
  de: Object.freeze([
    'Bereit für die nächsten Aufgaben?',
    'Wobei soll ich dir heute helfen?',
    'Hausaufgaben, Texte oder Lernzettel – leg los!',
    'Welches Fach packen wir heute an?',
    'Schick mir einfach dein Arbeitsblatt oder deine Frage!',
    'Lass uns das gemeinsam schnell erledigen!',
    'Was steht heute für die Schule an?',
    'Kein Stress – wir gehen das Schritt für Schritt durch.',
    'Eine Aufgabe nach der anderen – wir schaffen das.'
  ]),
  en: Object.freeze([
    'Ready for your next tasks?',
    'How can I help you study today?',
    "Homework, essays, or study notes — let's go!",
    'Which subject are we tackling today?',
    'Just send me your worksheet or question!',
    "Let's get this done together!",
    "What's on your school list today?",
    "No stress — we'll go through it step by step.",
    "One task at a time — we've got this."
  ])
});

export function selectUMateWelcomeGreeting(language, previousGreeting = '', random = Math.random) {
  const greetings = UMATE_WELCOME_GREETINGS[language === 'en' ? 'en' : 'de'];
  const candidates = greetings.filter(greeting => greeting !== previousGreeting);
  const choiceIndex = Math.min(candidates.length - 1, Math.floor(random() * candidates.length));
  return candidates[choiceIndex] || greetings[0];
}
