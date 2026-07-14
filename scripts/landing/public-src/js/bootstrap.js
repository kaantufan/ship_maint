(() => {
  const documentElement = globalThis.document?.documentElement;
  if (!documentElement) return;
  documentElement.dataset.js = 'true';
  documentElement.dataset.theme = 'light';

  const documentObject = globalThis.document;
  for (const media of documentObject.querySelectorAll('[data-hero-media]')) {
    const image = media.querySelector('[data-hero-image]');
    const fallback = media.querySelector('[data-hero-fallback]');
    if (!image || !fallback) continue;
    image.addEventListener('error', () => {
      media.dataset.mediaFailed = 'true';
      image.setAttribute('aria-hidden', 'true');
      fallback.removeAttribute('aria-hidden');
    }, { once: true });
  }
})();
