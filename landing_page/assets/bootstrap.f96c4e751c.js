(() => {
  const documentElement = globalThis.document?.documentElement;
  if (!documentElement) return;
  const supportedLanguages = new Set(['tr', 'en']);
  let storedLanguage;
  try {
    storedLanguage = globalThis.localStorage?.getItem('neryth-language');
  } catch {
    storedLanguage = null;
  }
  const browserLanguage = globalThis.navigator?.language?.slice(0, 2).toLowerCase();
  const language = supportedLanguages.has(storedLanguage)
    ? storedLanguage
    : supportedLanguages.has(browserLanguage)
      ? browserLanguage
      : 'tr';

  documentElement.lang = language;
  documentElement.dataset.js = 'true';
  documentElement.dataset.theme = 'light';
})();
