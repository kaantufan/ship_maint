import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeRenderer, fakeGl, manualFrames, rectOf, sizeOf, stubCanvas, THREE } from './__tests__/helpers';
import { createHost, FRAME_BUDGET_MS, MAX_PIXEL_RATIO } from './host';
import { LIMITS, planRoom, type RoomSystem } from './layout';
import { KINDS } from './registry';
import type { WebGLRenderer } from './three-types';
import type { RoomCallbacks, RoomView } from './types';

const sys = (id: string, kind: string | null): RoomSystem => ({ id, name: id, kind });
const ONE = planRoom([sys('a', 'pano')], 'MANUFACTURING');
const viewOf = (over: Partial<RoomView> = {}): RoomView => ({ room: ONE.room, items: ONE.items, states: {}, selectedId: null, reducedMotion: false, ...over });

let frames: ReturnType<typeof manualFrames>;
let observer: ((entries: { isIntersecting: boolean }[]) => void) | null;

beforeEach(() => {
    stubCanvas();
    frames = manualFrames();
    observer = null;
    vi.stubGlobal('IntersectionObserver', class { constructor(cb: (e: { isIntersecting: boolean }[]) => void) { observer = cb; } observe(): void { /* test */ } disconnect(): void { /* test */ } });
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 3 });
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

function setup(view: RoomView = viewOf(), cb: RoomCallbacks = {}) {
    const container = document.createElement('div');
    document.body.append(container);
    sizeOf(container, 800, 500);
    const canvas = document.createElement('canvas');
    rectOf(canvas, 800, 500);
    const renderer = new FakeRenderer();
    const handle = createHost({ T: THREE, renderer: renderer as unknown as WebGLRenderer, canvas, container, view, gl: fakeGl(), ...cb });
    const labels = container.children[1] as HTMLElement;
    return { handle, renderer, canvas, container, labels };
}
const pointer = (type: string, init: PointerEventInit = {}): PointerEvent => new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0, ...init });
/** the first point of a coarse grid where a tap selects machine `a` (the test has no layout engine to ask) */
function pointOnMachine(canvas: HTMLElement, onSelect: ReturnType<typeof vi.fn>): [number, number] {
    for (let y = 50; y < 500; y += 25) for (let x = 50; x < 800; x += 25) {
        onSelect.mockClear();
        canvas.dispatchEvent(pointer('pointerdown', { clientX: x, clientY: y }));
        canvas.dispatchEvent(pointer('pointerup', { clientX: x, clientY: y }));
        if (onSelect.mock.calls.some((c) => c[0] === 'a')) { onSelect.mockClear(); return [x, y]; }
    }
    throw new Error('no machine found on screen');
}
/** happy-dom's WheelEvent drops ctrlKey, so the modifier is set by hand */
const wheel = (deltaY: number, ctrlKey: boolean): WheelEvent => Object.assign(new WheelEvent('wheel', { deltaY, cancelable: true }), { ctrlKey });
const tap = (canvas: HTMLElement, x: number, y: number): void => {
    canvas.dispatchEvent(pointer('pointerdown', { clientX: x, clientY: y }));
    canvas.dispatchEvent(pointer('pointerup', { clientX: x, clientY: y }));
};

describe('drawing on demand', () => {
    it('draws a first frame at a capped pixel ratio and then stops asking for frames', () => {
        const { renderer, canvas, container, handle } = setup();
        expect(container.contains(canvas)).toBe(true);
        expect(canvas.style.touchAction).toBe('pan-y');
        expect(canvas.getAttribute('aria-hidden')).toBeNull();
        frames.flush();
        expect(renderer.renders).toBe(1);
        expect(renderer.pixelRatio).toBe(MAX_PIXEL_RATIO);
        expect(renderer.size).toEqual([800, 500]);
        expect(frames.pending()).toBe(0);
        expect(handle.stats().frames).toBe(1);
        expect(handle.stats().items).toBe(1);
    });

    it('draws again only when something changed', () => {
        const { renderer, handle } = setup();
        frames.flush();
        handle.update({});
        expect(frames.pending()).toBe(0);
        handle.update({ selectedId: 'a' });
        frames.flush();
        expect(renderer.renders).toBe(2);
        handle.update({ theme: 'light' });
        frames.flush();
        expect(renderer.renders).toBe(3);
    });

    it('does not draw while the tab is hidden, and draws once it is back', () => {
        const { renderer, handle } = setup();
        frames.flush();
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event('visibilitychange'));
        handle.update({ selectedId: 'a' });
        expect(frames.pending()).toBe(0);
        Object.defineProperty(document, 'hidden', { configurable: true, value: false });
        document.dispatchEvent(new Event('visibilitychange'));
        frames.flush();
        expect(renderer.renders).toBe(2);
    });

    it('does not draw while off screen, but keeps drawing when the window loses focus', () => {
        const { renderer, handle } = setup();
        frames.flush();
        observer?.([{ isIntersecting: false }]);
        handle.update({ selectedId: 'a' });
        expect(frames.pending()).toBe(0);
        observer?.([{ isIntersecting: true }]);
        frames.flush();
        expect(renderer.renders).toBe(2);
        window.dispatchEvent(new Event('blur'));
        handle.update({ selectedId: null });
        frames.flush();
        expect(renderer.renders).toBe(3);
    });

    it('drops to pixel ratio 1 when the first frames cost too much main-thread time', () => {
        let t = 0;
        vi.spyOn(performance, 'now').mockImplementation(() => (t += FRAME_BUDGET_MS + 2));
        const { renderer, handle } = setup();
        for (let i = 0; i < 12; i += 1) { handle.update({ selectedId: i % 2 ? 'a' : null }); frames.flush(); }
        expect(renderer.pixelRatio).toBe(1);
        expect(handle.stats().pixelRatio).toBe(1);
    });

    it('keeps the pixel ratio when frames are cheap', () => {
        const { renderer, handle } = setup();
        for (let i = 0; i < 12; i += 1) { handle.update({ selectedId: i % 2 ? 'a' : null }); frames.flush(); }
        expect(renderer.pixelRatio).toBe(MAX_PIXEL_RATIO);
    });
});

describe('context loss', () => {
    it('stops drawing, tells the caller, and carries on when the context returns', () => {
        const onContextLost = vi.fn(), onContextRestored = vi.fn();
        const { renderer, canvas, handle } = setup(viewOf(), { onContextLost, onContextRestored });
        frames.flush();
        const lost = new Event('webglcontextlost', { cancelable: true });
        canvas.dispatchEvent(lost);
        expect(lost.defaultPrevented).toBe(true);
        expect(onContextLost).toHaveBeenCalledTimes(1);
        handle.update({ selectedId: 'a' });
        expect(frames.pending()).toBe(0);
        canvas.dispatchEvent(new Event('webglcontextrestored'));
        frames.flush();
        expect(onContextRestored).toHaveBeenCalledTimes(1);
        expect(renderer.renders).toBe(2);
    });

    it('does not force a context loss on dispose when it is already lost', () => {
        const { renderer, canvas, handle } = setup();
        canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
        handle.dispose();
        expect(renderer.disposed).toBe(true);
        expect(renderer.contextForced).toBe(false);
    });
});

describe('pins and selection', () => {
    it('puts a numbered pin on machines that need attention, mutes the rest, and removes it again', () => {
        const list = planRoom([sys('a', 'pano'), sys('b', 'pompa'), sys('c', 'kazan')], 'MANUFACTURING');
        const onSelect = vi.fn();
        const { handle, labels } = setup(viewOf({ room: list.room, items: list.items, states: { a: { state: 'overdue', count: 2 }, b: { state: 'soon' }, c: { state: 'ok' } } }), { onSelect });
        frames.flush();
        expect(labels.getAttribute('aria-hidden')).toBe('true');
        expect(labels.children).toHaveLength(4);
        const badges = [...labels.querySelectorAll('span')].filter((s) => s.textContent === '2' && s.style.cursor === 'pointer');
        expect(badges).toHaveLength(1);
        badges[0].click();
        expect(onSelect).toHaveBeenCalledWith('a');
        handle.update({ states: { a: { state: 'ok' }, __proto__: { b: { state: 'overdue' } } } as never });
        frames.flush();
        expect(labels.children).toHaveLength(0);
        handle.update({ states: { a: { state: 'soon', count: 1 } } });
        expect(labels.children).toHaveLength(2);
    });

    it('re-measures a pin when its machine moves and follows the theme and reduced motion', () => {
        const { handle, labels, renderer } = setup(viewOf({ states: { a: { state: 'overdue', count: 1 } } }));
        frames.flush();
        handle.update({ items: [{ ...ONE.items[0], x: 1, z: 0.5, rot: 90 }], theme: 'light', reducedMotion: true, selectedId: 'a' });
        frames.flush();
        expect(labels.children).toHaveLength(2);
        expect(renderer.renders).toBeGreaterThan(1);
    });

    it('selects the machine under a tap, the floor under an empty tap, and nothing after a turn', () => {
        const onSelect = vi.fn();
        const { canvas } = setup(viewOf(), { onSelect });
        frames.flush();
        const [x, y] = pointOnMachine(canvas, onSelect);
        tap(canvas, x, y);
        expect(onSelect).toHaveBeenLastCalledWith('a');
        tap(canvas, 5, 5);
        expect(onSelect).toHaveBeenLastCalledWith(null);
        onSelect.mockClear();
        canvas.dispatchEvent(pointer('pointerdown', { clientX: x, clientY: y }));
        canvas.dispatchEvent(pointer('pointermove', { clientX: x + 60, clientY: y }));
        canvas.dispatchEvent(pointer('pointerup', { clientX: x + 60, clientY: y }));
        expect(onSelect).not.toHaveBeenCalled();
    });

    it('highlights the machine under the pointer and clears it when the pointer leaves', () => {
        const onSelect = vi.fn();
        const { canvas } = setup(viewOf(), { onSelect });
        frames.flush();
        const [x, y] = pointOnMachine(canvas, onSelect);
        canvas.dispatchEvent(pointer('pointermove', { clientX: x, clientY: y }));
        frames.flush();
        expect(canvas.style.cursor).toBe('pointer');
        canvas.dispatchEvent(pointer('pointerleave'));
        expect(canvas.style.cursor).toBe('');
        frames.flush();
        canvas.dispatchEvent(pointer('pointermove', { clientX: 5, clientY: 5, pointerType: 'touch' }));
        expect(frames.pending()).toBe(0);
    });
});

describe('camera', () => {
    it('turns within limits, reports a changed view and goes back on reset', () => {
        const onViewChange = vi.fn();
        const { canvas, handle } = setup(viewOf(), { onViewChange });
        frames.flush();
        canvas.dispatchEvent(pointer('pointerdown', { clientX: 400, clientY: 250 }));
        canvas.dispatchEvent(pointer('pointermove', { clientX: 402, clientY: 250 }));
        expect(onViewChange).not.toHaveBeenCalled();
        canvas.dispatchEvent(pointer('pointermove', { clientX: 4000, clientY: 250 }));
        canvas.dispatchEvent(pointer('pointermove', { clientX: 4100, clientY: 250 }));
        canvas.dispatchEvent(pointer('pointerup', { clientX: 4100, clientY: 250 }));
        expect(onViewChange).toHaveBeenCalledTimes(1);
        expect(onViewChange).toHaveBeenCalledWith(true);
        frames.flush();
        handle.resetView();
        expect(onViewChange).toHaveBeenLastCalledWith(false);
        handle.resetView();
        expect(onViewChange).toHaveBeenCalledTimes(2);
    });

    it('moves the camera back with animation, or at once under reduced motion', () => {
        const turn = (canvas: HTMLElement): void => {
            canvas.dispatchEvent(pointer('pointerdown', { clientX: 400, clientY: 250 }));
            canvas.dispatchEvent(pointer('pointermove', { clientX: 500, clientY: 250 }));
            canvas.dispatchEvent(pointer('pointerup', { clientX: 500, clientY: 250 }));
        };
        const a = setup();
        frames.flush();
        turn(a.canvas);
        frames.flush();
        a.handle.resetView();
        frames.flush(3);
        expect(frames.pending()).toBeGreaterThan(0);
        a.handle.dispose();
        frames.flush();

        const b = setup(viewOf({ reducedMotion: true }));
        frames.flush();
        turn(b.canvas);
        frames.flush();
        b.handle.resetView();
        frames.flush();
        expect(frames.pending()).toBe(0);
        b.handle.update({ reducedMotion: false });
        b.handle.update({ reducedMotion: true });
    });

    it('zooms with a pinch and with ctrl+wheel only, never with a plain wheel', () => {
        const onViewChange = vi.fn();
        const { canvas } = setup(viewOf(), { onViewChange });
        frames.flush();
        const plain = wheel(-100, false);
        canvas.dispatchEvent(plain);
        expect(plain.defaultPrevented).toBe(false);
        const zoom = wheel(-100, true);
        canvas.dispatchEvent(zoom);
        expect(zoom.defaultPrevented).toBe(true);
        expect(onViewChange).toHaveBeenLastCalledWith(true);
        for (let i = 0; i < 30; i += 1) canvas.dispatchEvent(wheel(-400, true));
        const atLimit = wheel(-100, true);
        canvas.dispatchEvent(atLimit);
        expect(atLimit.defaultPrevented).toBe(false);

        canvas.dispatchEvent(pointer('pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 300, clientY: 250 }));
        canvas.dispatchEvent(pointer('pointerdown', { pointerId: 2, pointerType: 'touch', clientX: 500, clientY: 250 }));
        canvas.dispatchEvent(pointer('pointermove', { pointerId: 2, pointerType: 'touch', clientX: 700, clientY: 250 }));
        canvas.dispatchEvent(pointer('pointerup', { pointerId: 2, pointerType: 'touch' }));
        canvas.dispatchEvent(pointer('pointerup', { pointerId: 1, pointerType: 'touch' }));
    });

    it('selects nothing when the browser takes a swipe for page scroll', () => {
        const onSelect = vi.fn();
        const { canvas } = setup(viewOf(), { onSelect });
        canvas.dispatchEvent(pointer('pointerdown', { pointerType: 'touch', clientX: 400, clientY: 270 }));
        canvas.dispatchEvent(pointer('pointercancel', { pointerType: 'touch' }));
        canvas.dispatchEvent(pointer('pointerup', { pointerType: 'touch', clientX: 400, clientY: 270 }));
        expect(onSelect).not.toHaveBeenCalled();
    });

    it('ignores the secondary mouse button', () => {
        const onSelect = vi.fn();
        const { canvas } = setup(viewOf(), { onSelect });
        const [x, y] = pointOnMachine(canvas, onSelect);
        canvas.dispatchEvent(pointer('pointerdown', { button: 2, clientX: x, clientY: y }));
        canvas.dispatchEvent(pointer('pointerup', { button: 2, clientX: x, clientY: y }));
        expect(onSelect).not.toHaveBeenCalled();
    });
});

describe('updating the view', () => {
    it('adds, swaps and removes machines and changes the room', () => {
        const { handle, renderer } = setup();
        frames.flush();
        const many = planRoom([sys('a', 'dizel'), sys('b', 'pompa'), sys('c', 'zzz')], 'MARITIME');
        handle.update({ room: many.room, items: many.items });
        expect(handle.stats().items).toBe(3);
        handle.update({ items: many.items.map((i) => (i.id === 'b' ? { ...i, kind: 'trafo' } : i)) });
        expect(handle.stats().items).toBe(3);
        handle.update({ room: ONE.room });
        handle.update({ items: [] });
        expect(handle.stats().items).toBe(0);
        frames.flush();
        expect(renderer.renders).toBeGreaterThan(1);
    });

    it('stays inside the draw-call and triangle budget with every kind in the room', () => {
        const all = planRoom([...KINDS.keys()].map((k, i) => sys(`k${i}`, k)), 'DEFAULT');
        expect(all.unplaced).toEqual([]);
        const { handle } = setup(viewOf({ room: all.room, items: all.items }));
        frames.flush();
        const s = handle.stats();
        expect(s.items).toBe(KINDS.size);
        // the machines are budgeted by registry.COST (shadow and edges included); the room shell comes on top
        expect(s.calls).toBeLessThanOrEqual(LIMITS.calls + 60);
        expect(s.triangles).toBeLessThanOrEqual(LIMITS.tris + 5000);
    });

    it('releases everything on dispose, twice without harm, and ignores later updates', () => {
        const { handle, renderer, container, canvas } = setup(viewOf({ states: { a: { state: 'soon', count: 1 } } }));
        frames.flush();
        handle.dispose();
        handle.dispose();
        expect(renderer.disposed).toBe(true);
        expect(renderer.contextForced).toBe(true);
        expect(container.children).toHaveLength(0);
        const before = renderer.renders;
        handle.update({ selectedId: 'a' });
        handle.resetView();
        canvas.dispatchEvent(pointer('pointermove', { clientX: 400, clientY: 270 }));
        frames.flush();
        expect(renderer.renders).toBe(before);
    });

    it('cancels a pending frame and hover on dispose', () => {
        const { handle, canvas } = setup();
        canvas.dispatchEvent(pointer('pointermove', { clientX: 400, clientY: 270 }));
        handle.update({ selectedId: 'a' });
        handle.dispose();
        expect(frames.pending()).toBe(0);
    });
});
