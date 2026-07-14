(() => {
  const document = globalThis.document;
  if (!document) return;
  const trigger = document.querySelector('[data-nav-trigger]');
  const closeButton = document.querySelector('[data-nav-close]');
  const drawer = document.querySelector('[data-nav-drawer]');
  const background = [...document.querySelectorAll('[data-nav-background]')];
  if (!trigger || !drawer) return;

  let returnFocus = null;
  const previousAriaHidden = new WeakMap();

  const controls = () => [...drawer.querySelectorAll('a[href], button:not([disabled])')];

  const setBackgroundState = (element, open) => {
    if ('inert' in element) {
      element.inert = open;
      return;
    }
    if (open) {
      previousAriaHidden.set(element, element.getAttribute('aria-hidden'));
      element.setAttribute('aria-hidden', 'true');
    } else {
      const previous = previousAriaHidden.get(element);
      if (previous === null || previous === undefined) element.removeAttribute('aria-hidden');
      else element.setAttribute('aria-hidden', previous);
    }
  };

  const setOpen = (open) => {
    drawer.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('nav-open', open);
    for (const element of background) setBackgroundState(element, open);
    if (open) {
      returnFocus = document.activeElement instanceof globalThis.HTMLElement ? document.activeElement : trigger;
      drawer.setAttribute('aria-modal', 'true');
      controls()[0]?.focus();
    } else {
      drawer.removeAttribute('aria-modal');
      if (returnFocus && typeof returnFocus.focus === 'function') returnFocus.focus();
      returnFocus = null;
    }
  };

  const isOpen = () => trigger.getAttribute('aria-expanded') === 'true';

  trigger.addEventListener('click', () => setOpen(!isOpen()));
  closeButton?.addEventListener('click', () => setOpen(false));
  drawer.addEventListener('click', (event) => {
    if (event.target instanceof globalThis.Element && event.target.closest('a[href]')) setOpen(false);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isOpen()) {
      event.preventDefault();
      setOpen(false);
    }
  });

  drawer.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const focusable = controls();
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  const desktop = globalThis.matchMedia?.('(min-width: 70.01rem)');
  desktop?.addEventListener?.('change', (event) => {
    if (event.matches && isOpen()) setOpen(false);
  });

  const footerGroups = [...document.querySelectorAll('[data-footer-disclosure]')];
  const compactFooter = globalThis.matchMedia?.('(max-width: 35rem)');
  const syncFooterGroups = (matches = compactFooter?.matches === true) => {
    for (const group of footerGroups) group.open = !matches;
  };
  syncFooterGroups();
  compactFooter?.addEventListener?.('change', (event) => syncFooterGroups(event.matches));
})();
