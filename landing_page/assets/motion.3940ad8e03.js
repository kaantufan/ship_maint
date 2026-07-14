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

function callScene(scene, method, reportError, ...args) {
  const callback = scene?.[method];
  if (typeof callback !== 'function') return true;
  try {
    callback.apply(scene, args);
    return true;
  } catch (error) {
    try {
      reportError(error, method);
    } catch {
      // Diagnostics must never become a second failure in the render loop.
    }
    return false;
  }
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
  reportError = (error, method) => globalThis.console?.error?.(`[NerythMotion] ${method} failed`, error),
} = {}) {
  const documentElement = documentObject?.documentElement;
  const listeners = new Set();
  const scenes = new Set();
  const activeScenes = new Set();
  const media = mediaQuery ?? { matches: false };
  // Save-Data is a stronger signal than a decorative scroll effect. Treat it
  // like reduced motion for the coordinator so we do not spend CPU on scenes
  // when the user has explicitly asked the browser to conserve resources.
  const saveData = windowObject?.navigator?.connection?.saveData === true;
  let reduced = Boolean(media.matches || saveData);
  let destroyed = false;
  let rafId = null;
  let frameKind = null;
  let pausedByVisibility = Boolean(documentObject?.hidden);

  const setMotionAttribute = () => {
    if (documentElement?.dataset) documentElement.dataset.motion = reduced ? 'reduce' : 'full';
  };

  const cancelFrame = () => {
    if (rafId === null) return;
    if (frameKind === 'raf' && typeof windowObject?.cancelAnimationFrame === 'function') windowObject.cancelAnimationFrame(rafId);
    else if (frameKind === 'timeout') globalThis.clearTimeout?.(rafId);
    rafId = null;
    frameKind = null;
  };

  const updateScenes = (timestamp = 0) => {
    rafId = null;
    frameKind = null;
    if (destroyed || reduced || pausedByVisibility) return;
    for (const scene of activeScenes) {
      const viewport = getViewportProgress({ scene, documentObject, windowObject });
      callScene(scene, 'update', reportError, viewport.progress, {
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
      frameKind = 'raf';
      rafId = windowObject.requestAnimationFrame(updateScenes);
    } else {
      frameKind = 'timeout';
      rafId = globalThis.setTimeout?.(() => updateScenes(Date.now()), 0) ?? null;
      if (rafId === null) frameKind = null;
    }
  };

  const notifyListeners = () => {
    for (const listener of listeners) {
      try {
        listener(reduced);
      } catch (error) {
        try {
          reportError(error, 'subscribe');
        } catch {
          // Diagnostics must never prevent the next listener from running.
        }
      }
    }
  };

  const activateScene = (scene) => {
    if (reduced || destroyed || activeScenes.has(scene)) return;
    const initialized = callScene(scene, 'init', reportError);
    if (initialized) activeScenes.add(scene);
    else callScene(scene, 'destroy', reportError);
  };

  const deactivateScene = (scene) => {
    if (!activeScenes.has(scene)) return;
    try {
      callScene(scene, 'destroy', reportError);
    } finally {
      activeScenes.delete(scene);
    }
  };

  const handlePreferenceChange = (event) => {
    const nextReduced = Boolean(event.matches || saveData);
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
      for (const scene of activeScenes) callScene(scene, 'pause', reportError);
      return;
    }
    for (const scene of activeScenes) callScene(scene, 'resume', reportError);
    schedule();
  };

  const onScroll = () => schedule();
  const onResize = () => schedule();
  const removeMediaListener = addMediaListener(media, handlePreferenceChange);

  if (typeof windowObject?.addEventListener === 'function') {
    windowObject.addEventListener('scroll', onScroll, { passive: true });
    windowObject.addEventListener('resize', onResize, { passive: true });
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
      try {
        removeMediaListener();
      } catch (error) {
        try {
          reportError(error, 'media cleanup');
        } catch {
          // Continue tearing down listeners even if diagnostics fail.
        }
      }
      if (typeof windowObject?.removeEventListener === 'function') {
        try {
          windowObject.removeEventListener('scroll', onScroll);
        } catch (error) {
          try {
            reportError(error, 'scroll cleanup');
          } catch {
            // Continue tearing down the remaining listeners.
          }
        }
        try {
          windowObject.removeEventListener('resize', onResize);
        } catch (error) {
          try {
            reportError(error, 'resize cleanup');
          } catch {
            // Listener cleanup is best effort and must remain non-blocking.
          }
        }
      }
      if (typeof documentObject?.removeEventListener === 'function') {
        try {
          documentObject.removeEventListener('visibilitychange', handleVisibilityChange);
        } catch (error) {
          try {
            reportError(error, 'visibility cleanup');
          } catch {
            // Scene teardown below still needs to run.
          }
        }
      }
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
