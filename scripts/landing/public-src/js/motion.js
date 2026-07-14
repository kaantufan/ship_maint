const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const noop = () => {};

function getViewportProgress({ scene, documentObject, windowObject }) {
  const documentElement = documentObject?.documentElement;
  const target = scene.root ?? scene.element;
  const viewportHeight = Number(windowObject?.innerHeight ?? documentElement?.clientHeight ?? 0);
  const rect = target?.getBoundingClientRect?.();

  if (rect && Number.isFinite(rect.top) && Number.isFinite(rect.height) && viewportHeight > 0) {
    const span = Math.max(1, viewportHeight + rect.height);
    return {
      progress: clamp((viewportHeight - rect.top) / span),
      rect,
      target,
      viewportHeight,
    };
  }

  const scrollY = Number(windowObject?.scrollY ?? documentObject?.scrollingElement?.scrollTop ?? 0);
  const documentHeight = Number(documentElement?.scrollHeight ?? 0);
  const scrollSpan = Math.max(0, documentHeight - viewportHeight);
  return {
    progress: scrollSpan > 0 ? clamp(scrollY / scrollSpan) : 0,
    rect: null,
    target,
    viewportHeight,
  };
}

function addMediaListener(media, listener) {
  if (!media) return noop;
  if (typeof media.addEventListener === 'function') {
    media.addEventListener('change', listener);
    return () => media.removeEventListener?.('change', listener);
  }
  if (typeof media.addListener === 'function') {
    media.addListener(listener);
    return () => media.removeListener?.(listener);
  }
  return noop;
}

function callScene(scene, method, ...args) {
  const callback = scene?.[method];
  if (typeof callback !== 'function') return;
  callback.apply(scene, args);
}

/**
 * Create the single page motion coordinator. A small factory keeps the browser
 * module deterministic in unit tests while the default export path below wires
 * the real document and window automatically.
 */
export function createMotionController({
  documentObject = globalThis.document,
  windowObject = globalThis.window,
  mediaQuery = windowObject?.matchMedia?.('(prefers-reduced-motion: reduce)'),
} = {}) {
  const documentElement = documentObject?.documentElement;
  const listeners = new Set();
  const scenes = new Set();
  const activeScenes = new Set();
  const media = mediaQuery ?? { matches: false };
  let reduced = Boolean(media.matches);
  let destroyed = false;
  let rafId = null;
  let pausedByVisibility = Boolean(documentObject?.hidden);

  const setMotionAttribute = () => {
    if (documentElement?.dataset) documentElement.dataset.motion = reduced ? 'reduce' : 'full';
  };

  const cancelFrame = () => {
    if (rafId === null) return;
    if (typeof windowObject?.cancelAnimationFrame === 'function') windowObject.cancelAnimationFrame(rafId);
    else globalThis.clearTimeout?.(rafId);
    rafId = null;
  };

  const updateScenes = (timestamp = 0) => {
    rafId = null;
    if (destroyed || reduced || pausedByVisibility) return;
    for (const scene of activeScenes) {
      const viewport = getViewportProgress({ scene, documentObject, windowObject });
      callScene(scene, 'update', viewport.progress, {
        rect: viewport.rect,
        root: viewport.target,
        timestamp,
        viewportHeight: viewport.viewportHeight,
      });
    }
  };

  const schedule = () => {
    if (destroyed || reduced || pausedByVisibility || rafId !== null) return;
    if (typeof windowObject?.requestAnimationFrame === 'function') {
      rafId = windowObject.requestAnimationFrame(updateScenes);
    } else {
      rafId = globalThis.setTimeout?.(() => updateScenes(Date.now()), 0) ?? null;
    }
  };

  const notifyListeners = () => {
    for (const listener of listeners) listener(reduced);
  };

  const activateScene = (scene) => {
    if (reduced || destroyed || activeScenes.has(scene)) return;
    callScene(scene, 'init');
    activeScenes.add(scene);
  };

  const deactivateScene = (scene) => {
    if (!activeScenes.has(scene)) return;
    callScene(scene, 'destroy');
    activeScenes.delete(scene);
  };

  const handlePreferenceChange = (event) => {
    const nextReduced = Boolean(event.matches);
    if (nextReduced === reduced) {
      setMotionAttribute();
      return;
    }
    reduced = nextReduced;
    setMotionAttribute();
    cancelFrame();
    if (reduced) {
      for (const scene of [...activeScenes]) deactivateScene(scene);
    } else {
      for (const scene of scenes) activateScene(scene);
      schedule();
    }
    notifyListeners();
  };

  const handleVisibilityChange = () => {
    pausedByVisibility = Boolean(documentObject?.hidden);
    if (pausedByVisibility) {
      cancelFrame();
      for (const scene of activeScenes) callScene(scene, 'pause');
      return;
    }
    for (const scene of activeScenes) callScene(scene, 'resume');
    schedule();
  };

  const onScroll = () => schedule();
  const removeMediaListener = addMediaListener(media, handlePreferenceChange);

  if (typeof windowObject?.addEventListener === 'function') {
    windowObject.addEventListener('scroll', onScroll, { passive: true });
  }
  if (typeof documentObject?.addEventListener === 'function') {
    documentObject.addEventListener('visibilitychange', handleVisibilityChange);
  }

  setMotionAttribute();

  const controller = {
    get reduced() {
      return reduced;
    },

    subscribe(listener) {
      if (typeof listener !== 'function' || destroyed) return noop;
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    register(scene) {
      if (!scene || typeof scene !== 'object' || destroyed) return noop;
      scenes.add(scene);
      activateScene(scene);
      if (!reduced) schedule();
      return () => {
        deactivateScene(scene);
        scenes.delete(scene);
      };
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelFrame();
      removeMediaListener();
      if (typeof windowObject?.removeEventListener === 'function') windowObject.removeEventListener('scroll', onScroll);
      if (typeof documentObject?.removeEventListener === 'function') documentObject.removeEventListener('visibilitychange', handleVisibilityChange);
      for (const scene of [...activeScenes]) deactivateScene(scene);
      activeScenes.clear();
      scenes.clear();
      listeners.clear();
    },
  };

  return controller;
}

const browserWindow = globalThis.window;
if (browserWindow?.document) {
  browserWindow.NerythMotion = createMotionController({
    documentObject: browserWindow.document,
    windowObject: browserWindow,
  });
}
