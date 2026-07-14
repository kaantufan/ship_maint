(() => {
  const documentElement = globalThis.document?.documentElement;
  if (!documentElement) return;
  documentElement.dataset.js = 'true';
  documentElement.dataset.theme = 'light';
})();
