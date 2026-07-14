import assert from 'node:assert/strict';
import test from 'node:test';
import { createMotionController } from './public-src/js/motion.js';

function createEnvironment({ reduced = false, saveData = false } = {}) {
  const mediaListeners = new Set();
  const windowListeners = new Map();
  const documentListeners = new Map();
  const frames = new Map();
  let nextFrame = 1;
  let now = 0;
  const media = {
    matches: reduced,
    addEventListener(type, listener) {
      if (type === 'change') mediaListeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'change') mediaListeners.delete(listener);
    },
  };
  const documentObject = {
    hidden: false,
    documentElement: { dataset: {}, clientHeight: 800, scrollHeight: 2400 },
    addEventListener(type, listener) {
      documentListeners.set(type, listener);
    },
    removeEventListener(type, listener) {
      if (documentListeners.get(type) === listener) documentListeners.delete(type);
    },
  };
  const windowObject = {
    innerHeight: 800,
    scrollY: 0,
    navigator: { connection: { saveData } },
    matchMedia() {
      return media;
    },
    addEventListener(type, listener, options) {
      windowListeners.set(type, { listener, options });
    },
    removeEventListener(type, listener) {
      if (windowListeners.get(type)?.listener === listener) windowListeners.delete(type);
    },
    requestAnimationFrame(callback) {
      const id = nextFrame;
      nextFrame += 1;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame(id) {
      frames.delete(id);
    },
  };
  return {
    documentObject,
    windowObject,
    media,
    windowListeners,
    documentListeners,
    flushFrames() {
      for (const [id, callback] of frames) {
        frames.delete(id);
        now += 16;
        callback(now);
      }
    },
    emitMedia(matches) {
      media.matches = matches;
      for (const listener of mediaListeners) listener({ matches });
    },
    emitVisibility(hidden) {
      documentObject.hidden = hidden;
      documentListeners.get('visibilitychange')?.();
    },
    emitScroll() {
      windowListeners.get('scroll')?.listener();
    },
    emitResize() {
      windowListeners.get('resize')?.listener();
    },
  };
}

test('controller exposes a reduced preference, one passive scroll loop, and normalized progress', () => {
  const environment = createEnvironment();
  const controller = createMotionController(environment);
  const updates = [];
  const scene = {
    root: { getBoundingClientRect: () => ({ top: 400, height: 800 }) },
    init() {},
    update(progress) { updates.push(progress); },
    destroy() {},
  };

  assert.equal(controller.reduced, false);
  assert.equal(environment.documentObject.documentElement.dataset.motion, 'full');
  assert.equal(environment.windowListeners.get('scroll').options.passive, true);
  assert.equal(environment.windowListeners.get('resize').options.passive, true);
  controller.register(scene);
  environment.flushFrames();
  assert.equal(updates.length, 1);
  assert.equal(updates[0], (800 - 400) / (800 + 800));

  environment.emitScroll();
  environment.emitScroll();
  environment.flushFrames();
  assert.equal(updates.length, 2);
  environment.emitResize();
  environment.flushFrames();
  assert.equal(updates.length, 3);
  controller.destroy();
  assert.equal(environment.windowListeners.has('scroll'), false);
  assert.equal(environment.windowListeners.has('resize'), false);
});

test('reduced motion never initializes scenes and pauses active scenes on visibility changes', () => {
  const environment = createEnvironment({ reduced: true });
  const calls = [];
  const controller = createMotionController(environment);
  const scene = {
    init() { calls.push('init'); },
    update() { calls.push('update'); },
    pause() { calls.push('pause'); },
    resume() { calls.push('resume'); },
    destroy() { calls.push('destroy'); },
  };

  controller.register(scene);
  environment.flushFrames();
  assert.deepEqual(calls, []);
  assert.equal(environment.documentObject.documentElement.dataset.motion, 'reduce');

  environment.emitMedia(false);
  assert.deepEqual(calls, ['init']);
  environment.emitVisibility(true);
  environment.emitVisibility(false);
  environment.flushFrames();
  assert.deepEqual(calls, ['init', 'pause', 'resume', 'update']);

  environment.emitMedia(true);
  assert.deepEqual(calls, ['init', 'pause', 'resume', 'update', 'destroy']);
  controller.destroy();
  assert.deepEqual(calls, ['init', 'pause', 'resume', 'update', 'destroy']);
});

test('Save-Data keeps decorative scenes dormant even when motion is allowed', () => {
  const environment = createEnvironment({ saveData: true });
  const calls = [];
  const controller = createMotionController(environment);
  controller.register({ init() { calls.push('init'); }, update() { calls.push('update'); } });
  environment.flushFrames();
  assert.equal(controller.reduced, true);
  assert.equal(environment.documentObject.documentElement.dataset.motion, 'reduce');
  assert.deepEqual(calls, []);
  environment.emitMedia(false);
  assert.deepEqual(calls, []);
  controller.destroy();
});

test('scene and subscriber errors do not stop sibling updates or teardown', () => {
  const environment = createEnvironment();
  const errors = [];
  const updates = [];
  const controller = createMotionController({
    ...environment,
    reportError: (error, method) => errors.push({ error, method }),
  });
  const throwing = {
    init() {},
    update() { throw new Error('update failed'); },
    pause() { throw new Error('pause failed'); },
    resume() { throw new Error('resume failed'); },
    destroy() { throw new Error('destroy failed'); },
  };
  const healthy = {
    init() {},
    update() { updates.push('update'); },
    pause() { updates.push('pause'); },
    resume() { updates.push('resume'); },
    destroy() { updates.push('destroy'); },
  };
  controller.subscribe(() => { throw new Error('subscriber failed'); });
  controller.register(throwing);
  controller.register(healthy);

  environment.flushFrames();
  assert.deepEqual(updates, ['update']);
  environment.emitVisibility(true);
  environment.emitVisibility(false);
  environment.flushFrames();
  assert.deepEqual(updates, ['update', 'pause', 'resume', 'update']);
  environment.emitMedia(true);
  assert.deepEqual(updates, ['update', 'pause', 'resume', 'update', 'destroy']);
  controller.destroy();
  assert.equal(errors.length, 6);
  assert.equal(environment.windowListeners.has('scroll'), false);
  assert.equal(environment.windowListeners.has('resize'), false);
});
