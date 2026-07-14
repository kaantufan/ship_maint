(() => {
  const language = String(globalThis.navigator?.languages?.[0] ?? globalThis.navigator?.language ?? 'en');
  const locale = /^tr(?:-|$)/i.test(language) ? 'tr' : 'en';
  const destinations = Object.freeze({ tr: '/tr/', en: '/en/' });
  globalThis.location?.replace(destinations[locale]);
})();
