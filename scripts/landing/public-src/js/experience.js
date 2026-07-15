(() => {
  const documentObject = globalThis.document;
  const windowObject = globalThis.window;
  if (!documentObject || !windowObject) return;

  const root = documentObject.documentElement;
  const reduceQuery = windowObject.matchMedia?.('(prefers-reduced-motion: reduce)');
  const saveData = windowObject.navigator?.connection?.saveData === true;
  const revealItems = [...documentObject.querySelectorAll('[data-reveal]')];
  const parallaxItems = [...documentObject.querySelectorAll('[data-parallax]')];
  let revealObserver = null;
  let parallaxObserver = null;
  let frame = null;
  const activeParallax = new Set();

  const isReduced = () => Boolean(reduceQuery?.matches || saveData);
  const revealAll = () => {
    for (const item of revealItems) item.dataset.revealed = 'true';
  };

  const updateParallax = () => {
    frame = null;
    if (isReduced()) {
      for (const item of parallaxItems) item.style.setProperty('--parallax-y', '0');
      return;
    }
    const viewport = Math.max(1, windowObject.innerHeight || root.clientHeight || 1);
    for (const item of activeParallax) {
      const rect = item.getBoundingClientRect();
      const center = rect.top + rect.height / 2;
      const normalized = Math.max(-1, Math.min(1, (center - viewport / 2) / viewport));
      item.style.setProperty('--parallax-y', String(Number((-normalized * 2.5).toFixed(3))));
    }
  };

  const scheduleParallax = () => {
    if (frame !== null || isReduced()) return;
    frame = windowObject.requestAnimationFrame(updateParallax);
  };

  const start = () => {
    root.dataset.motion = isReduced() ? 'reduce' : 'full';
    revealObserver?.disconnect();
    parallaxObserver?.disconnect();
    activeParallax.clear();

    if (isReduced()) {
      revealAll();
      updateParallax();
      return;
    }

    if (typeof windowObject.IntersectionObserver !== 'function') {
      revealAll();
      for (const item of parallaxItems) activeParallax.add(item);
      scheduleParallax();
      return;
    }

    revealObserver = new windowObject.IntersectionObserver((entries, observer) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const order = Math.max(0, Number(entry.target.dataset.revealOrder || 0));
        entry.target.style.setProperty('--reveal-delay', `${Math.min(order * 60, 180)}ms`);
        entry.target.dataset.revealed = 'true';
        observer.unobserve(entry.target);
      }
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });
    for (const item of revealItems) revealObserver.observe(item);

    parallaxObserver = new windowObject.IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) activeParallax.add(entry.target);
        else activeParallax.delete(entry.target);
      }
      scheduleParallax();
    }, { rootMargin: '12% 0px' });
    for (const item of parallaxItems) parallaxObserver.observe(item);
  };

  windowObject.addEventListener('scroll', scheduleParallax, { passive: true });
  windowObject.addEventListener('resize', scheduleParallax, { passive: true });
  reduceQuery?.addEventListener?.('change', start);
  start();
})();
