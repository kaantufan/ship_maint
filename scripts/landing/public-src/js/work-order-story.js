const STORY_STATES = Object.freeze(['opened', 'assigned', 'field', 'synced', 'reported']);
const PATH_NUMBER = /-?\d+(?:\.\d+)?/g;
const SIGNAL_PATHS = Object.freeze([
  'M 8 48 C 20 48 22 30 36 30 S 50 66 64 66 S 80 22 96 22 S 114 54 132 54 S 146 42 152 42',
  'M 8 54 C 20 54 26 38 38 38 S 52 24 66 24 S 82 60 98 60 S 114 34 130 34 S 146 46 152 46',
  'M 8 40 C 22 40 24 62 40 62 S 54 32 70 32 S 86 70 100 70 S 116 42 132 42 S 146 52 152 52',
  'M 8 62 C 20 62 28 46 42 46 S 56 68 72 68 S 84 30 100 30 S 114 54 130 54 S 144 38 152 38',
  'M 8 46 C 22 46 28 22 42 22 S 54 52 68 52 S 84 42 100 42 S 116 70 132 70 S 146 34 152 34',
]);

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const finite = (value) => Number.isFinite(Number(value));

function interpolatePath(from, to, amount) {
  const fromValues = [...from.matchAll(PATH_NUMBER)].map((match) => Number(match[0]));
  const toValues = [...to.matchAll(PATH_NUMBER)].map((match) => Number(match[0]));
  if (fromValues.length !== toValues.length) return amount < 0.5 ? from : to;
  let index = 0;
  return from.replace(PATH_NUMBER, () => {
    const value = fromValues[index] + (toValues[index] - fromValues[index]) * amount;
    index += 1;
    return Number(value.toFixed(2)).toString();
  });
}

function pathAt(progress) {
  const position = clamp(progress, 0, 1) * (SIGNAL_PATHS.length - 1);
  const index = Math.min(SIGNAL_PATHS.length - 1, Math.floor(position));
  const amount = position - index;
  if (index === SIGNAL_PATHS.length - 1) return SIGNAL_PATHS[index];
  return interpolatePath(SIGNAL_PATHS[index], SIGNAL_PATHS[index + 1], amount);
}

function rectCenter(rect) {
  return {
    x: Number(rect?.left ?? 0) + Number(rect?.width ?? 0) / 2,
    y: Number(rect?.top ?? 0) + Number(rect?.height ?? 0) / 2,
  };
}

function visibilityRatio(rect, viewportHeight) {
  if (!rect || !Number(rect.height)) return 0;
  const visible = Math.max(0, Math.min(Number(rect.bottom), viewportHeight) - Math.max(Number(rect.top), 0));
  return clamp(visible / Number(rect.height), 0, 1);
}

function stateFromProgress(steps, progress, context = {}, active = -1) {
  const normalized = clamp(Number(progress) || 0, 0, 1);
  const viewportHeight = Number(context.viewportHeight ?? globalThis.window?.innerHeight ?? 0);
  if (viewportHeight > 0 && steps.length) {
    const candidates = steps.map((step, index) => ({
      index,
      rect: step.getBoundingClientRect?.(),
      ratio: visibilityRatio(step.getBoundingClientRect?.(), viewportHeight),
    })).filter(({ ratio }) => ratio >= 0.45);
    if (candidates.length) {
      // The signal follows the state closest to the visual reading line. This
      // keeps scrollIntoViewIfNeeded deterministic even when the section is
      // taller than the viewport and avoids a second scroll listener.
      const readingLine = viewportHeight * 0.46;
      const next = candidates.find(({ index, rect }) => index === active + 1 && rect.top >= readingLine);
      if (next) return next.index;
      candidates.sort((left, right) => {
        const leftDistance = Math.abs(rectCenter(left.rect).y - readingLine);
        const rightDistance = Math.abs(rectCenter(right.rect).y - readingLine);
        return leftDistance - rightDistance;
      });
      return candidates[0].index;
    }
  }
  return Math.min(steps.length - 1, Math.floor(normalized * steps.length));
}

function readInlineStyle(element) {
  return element?.getAttribute?.('style');
}

function restoreInlineStyle(element, value) {
  if (!element) return;
  if (value === null || value === undefined) element.removeAttribute('style');
  else element.setAttribute('style', value);
}

function setPinCapability() {
  const documentElement = globalThis.document?.documentElement;
  if (!documentElement) return () => {};
  const desktopMedia = globalThis.matchMedia?.('(min-width: 64rem)');
  const reducedMedia = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  const sync = () => {
    const saveData = globalThis.navigator?.connection?.saveData === true;
    const allowed = Boolean(desktopMedia?.matches) && !Boolean(reducedMedia?.matches) && !saveData;
    if (allowed) documentElement.dataset.motionPin = 'true';
    else delete documentElement.dataset.motionPin;
  };
  const listeners = [];
  for (const media of [desktopMedia, reducedMedia]) {
    if (!media || typeof media.addEventListener !== 'function') continue;
    media.addEventListener('change', sync);
    listeners.push(() => media.removeEventListener?.('change', sync));
  }
  sync();
  return () => {
    for (const remove of listeners) remove();
    delete documentElement.dataset.motionPin;
  };
}

function moveSignal(signal, target, baseCenter) {
  if (!signal || !target || typeof signal.getBoundingClientRect !== 'function' || typeof target.getBoundingClientRect !== 'function') return;
  const first = signal.getBoundingClientRect();
  const last = target.getBoundingClientRect();
  const firstCenter = rectCenter(first);
  const targetCenter = rectCenter(last);
  const origin = baseCenter ?? firstCenter;
  const translateX = targetCenter.x - origin.x;
  const translateY = targetCenter.y - origin.y;
  if (![translateX, translateY].every(finite)) return;
  // The first/last snapshots are intentionally reduced to compositor-friendly
  // transforms. No width/height/top/left writes happen during the scroll loop.
  signal.style.transform = `translate3d(${translateX.toFixed(2)}px, ${translateY.toFixed(2)}px, 0)`;
  signal.style.opacity = '0.96';
}

export function createWorkOrderScene(root) {
  if (!root || typeof root.querySelectorAll !== 'function') throw new TypeError('Work-order story root is required');
  const steps = [...root.querySelectorAll('[data-story-step]')].slice(0, STORY_STATES.length);
  const signal = root.querySelector('[data-story-signal]');
  const signalPaths = signal ? [...signal.querySelectorAll('[data-signal-path]')] : [];
  const initialPathData = new Map(signalPaths.map((path) => [path, path.getAttribute('d')]));
  const initialInlineStyles = new Map([
    [root, readInlineStyle(root)],
    ...steps.map((step) => [step, readInlineStyle(step)]),
    ...(signal ? [[signal, readInlineStyle(signal)]] : []),
  ]);
  const initialAttributes = {
    activeState: root.getAttribute('data-active-state'),
    motionReady: root.getAttribute('data-motion-ready'),
    paused: root.getAttribute('data-paused'),
  };
  let active = -1;
  let initialized = false;
  let paused = false;
  let baseCenter = null;
  let removePin = () => {};

  const setPath = (progress) => {
    const path = pathAt(progress);
    if (signalPaths[0]) signalPaths[0].setAttribute('d', path);
    if (signalPaths[1]) {
      const echoProgress = clamp(Number(progress) * 0.88 + 0.06, 0, 1);
      signalPaths[1].setAttribute('d', pathAt(echoProgress));
    }
  };

  const setActiveState = (next, progress) => {
    if (!steps.length) return;
    const safeIndex = clamp(next, 0, steps.length - 1);
    if (safeIndex !== active) {
      active = safeIndex;
      root.dataset.activeState = steps[safeIndex].dataset.storyStep ?? STORY_STATES[safeIndex];
      steps.forEach((step, index) => {
        step.dataset.storyActive = String(index === safeIndex);
      });
      const target = steps[safeIndex].querySelector('.home-story__step') ?? steps[safeIndex];
      moveSignal(signal, target, baseCenter);
    }
    setPath(progress);
  };

  return {
    init() {
      if (initialized) return;
      initialized = true;
      paused = false;
      root.dataset.motionReady = 'true';
      delete root.dataset.paused;
      removePin = setPinCapability();
      if (signal?.getBoundingClientRect) baseCenter = rectCenter(signal.getBoundingClientRect());
      setActiveState(0, 0);
    },

    update(progress, context = {}) {
      if (!initialized || paused || !steps.length) return;
      const normalized = clamp(Number(progress) || 0, 0, 1);
      setActiveState(stateFromProgress(steps, normalized, context, active), normalized);
    },

    pause() {
      if (!initialized) return;
      paused = true;
      root.dataset.paused = 'true';
    },

    resume() {
      if (!initialized) return;
      paused = false;
      delete root.dataset.paused;
    },

    destroy() {
      if (!initialized) return;
      initialized = false;
      paused = false;
      active = -1;
      baseCenter = null;
      removePin();
      removePin = () => {};
      for (const [element, style] of initialInlineStyles) restoreInlineStyle(element, style);
      for (const [path, data] of initialPathData) {
        if (data === null || data === undefined) path.removeAttribute('d');
        else path.setAttribute('d', data);
      }
      for (const step of steps) {
        if (step.dataset.storyActive === 'true' || step.dataset.storyActive === 'false') delete step.dataset.storyActive;
      }
      if (initialAttributes.activeState === null) root.removeAttribute('data-active-state');
      else root.setAttribute('data-active-state', initialAttributes.activeState);
      if (initialAttributes.motionReady === null) root.removeAttribute('data-motion-ready');
      else root.setAttribute('data-motion-ready', initialAttributes.motionReady);
      if (initialAttributes.paused === null) root.removeAttribute('data-paused');
      else root.setAttribute('data-paused', initialAttributes.paused);
    },
  };
}

(() => {
  const documentObject = globalThis.document;
  const motion = globalThis.window?.NerythMotion;
  if (!documentObject || !motion?.register) return;
  const root = documentObject.querySelector('[data-motion-scene="work-order-story"]');
  if (!root) return;
  globalThis.window.NerythMotion.register(createWorkOrderScene(root));
})();
