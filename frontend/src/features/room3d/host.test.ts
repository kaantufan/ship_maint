import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeRenderer, fakeGl, manualFrames, rectOf, sizeOf, stubCanvas, THREE } from './__tests__/helpers';
import { createHost, FRAME_BUDGET_MS, MAX_PIXEL_RATIO } from './host';
import { LIMITS, planRoom, type RoomSystem } from './layout';
import { MODELS } from './models';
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
/** where the badge, the stem's middle and the dot of the n-th pin are on the picture (the pin elements carry their position in their transforms) */
function pinPoints(labels: HTMLElement, n = 0, half = 22): { badge: [number, number]; stem: [number, number]; dot: [number, number] } {
    const pin = labels.children[n * 2 + 1] as HTMLElement;
    const at = /translate3d\(([-\d.]+)px, ([-\d.]+)px/.exec(pin.style.transform) as RegExpExecArray;
    const b = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec((pin.children[2] as HTMLElement).style.transform) as RegExpExecArray;
    const dot: [number, number] = [+at[1], +at[2]], badge: [number, number] = [dot[0] + +b[1] + half, dot[1] + +b[2] + half];
    return { badge, dot, stem: [(dot[0] + badge[0]) / 2, (dot[1] + badge[1]) / 2] };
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
        const { handle, labels, canvas } = setup(viewOf({ room: list.room, items: list.items, states: { a: { state: 'overdue', count: 2 }, b: { state: 'soon' }, c: { state: 'ok' } } }), { onSelect });
        frames.flush();
        expect(labels.getAttribute('aria-hidden')).toBe('true');
        expect(labels.children).toHaveLength(4);
        const counts = [0, 1].map((n) => (labels.children[n * 2 + 1].children[2] as HTMLElement).textContent);
        expect(counts.sort()).toEqual(['', '2']);
        expect(labels.querySelectorAll('[style*="pointer-events: auto"]')).toHaveLength(0);
        const { badge } = pinPoints(labels, (labels.children[1].children[2] as HTMLElement).textContent === '2' ? 0 : 1);
        tap(canvas, badge[0], badge[1]);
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

describe('pins as touch targets', () => {
    const trio = planRoom([sys('a', 'pano'), sys('b', 'pompa'), sys('c', 'kazan')], 'MANUFACTURING');
    const states = { a: { state: 'overdue', count: 2 }, b: { state: 'soon', count: 5 }, c: { state: 'overdue', count: 7 } } as const;
    const open = (cb: RoomCallbacks = {}) => {
        const o = setup(viewOf({ room: trio.room, items: trio.items, states }), cb);
        frames.flush();
        const byId = (id: string): number => [0, 1, 2].find((n) => (o.labels.children[n * 2 + 1].children[2] as HTMLElement).textContent === String({ a: 2, b: 5, c: 7 }[id])) as number;
        return { ...o, byId };
    };

    it('selects the pin\'s own machine from the badge, the stem and the dot', () => {
        const onSelect = vi.fn();
        const { canvas, labels, byId } = open({ onSelect });
        for (const id of ['a', 'b', 'c']) {
            const pts = pinPoints(labels, byId(id));
            for (const at of [pts.badge, pts.stem, pts.dot]) {
                onSelect.mockClear();
                tap(canvas, at[0], at[1]);
                expect(onSelect).toHaveBeenCalledTimes(1);
                expect(onSelect).toHaveBeenCalledWith(id);
            }
        }
    });

    it('turns the room when a drag starts on a pin, mouse or finger, and selects nothing', () => {
        const onSelect = vi.fn(), onViewChange = vi.fn();
        const { canvas, labels, byId } = open({ onSelect, onViewChange });
        const [x, y] = pinPoints(labels, byId('a')).badge;
        for (const pointerType of ['mouse', 'touch']) {
            onViewChange.mockClear();
            canvas.dispatchEvent(pointer('pointerdown', { pointerType, clientX: x, clientY: y }));
            canvas.dispatchEvent(pointer('pointermove', { pointerType, clientX: x + 80, clientY: y }));
            canvas.dispatchEvent(pointer('pointerup', { pointerType, clientX: x + 80, clientY: y }));
            expect(onViewChange).toHaveBeenCalledWith(true);
            expect(onSelect).not.toHaveBeenCalled();
            canvas.dispatchEvent(pointer('pointerdown', { pointerType, clientX: x + 80, clientY: y }));
            canvas.dispatchEvent(pointer('pointermove', { pointerType, clientX: x, clientY: y }));
            canvas.dispatchEvent(pointer('pointerup', { pointerType, clientX: x, clientY: y }));
            frames.flush();
        }
    });

    it('lets a vertical swipe on a pin go to the page', () => {
        const onSelect = vi.fn();
        const { canvas, labels, byId } = open({ onSelect });
        const [x, y] = pinPoints(labels, byId('b')).badge;
        expect(canvas.style.touchAction).toBe('pan-y');
        canvas.dispatchEvent(pointer('pointerdown', { pointerType: 'touch', clientX: x, clientY: y }));
        canvas.dispatchEvent(pointer('pointercancel', { pointerType: 'touch' }));
        canvas.dispatchEvent(pointer('pointerup', { pointerType: 'touch', clientX: x, clientY: y }));
        expect(onSelect).not.toHaveBeenCalled();
    });

    it('shows the hand and an outline over a pin, like over its machine', () => {
        const { canvas, labels, byId, handle } = open();
        const base = handle.stats().calls;
        const [x, y] = pinPoints(labels, byId('c')).badge;
        canvas.dispatchEvent(pointer('pointermove', { clientX: x, clientY: y }));
        frames.flush();
        expect(canvas.style.cursor).toBe('pointer');
        expect(handle.stats().calls).toBe(base + 1);
    });

    it('draws smaller badges, still read and still a 44 px target, on a narrow picture', () => {
        const container = document.createElement('div');
        document.body.append(container);
        sizeOf(container, 390, 260);
        const canvas = document.createElement('canvas');
        rectOf(canvas, 390, 260);
        const onSelect = vi.fn();
        createHost({ T: THREE, renderer: new FakeRenderer() as unknown as WebGLRenderer, canvas, container, view: viewOf({ room: trio.room, items: trio.items, states }), gl: fakeGl(), onSelect });
        frames.flush();
        const labels = container.children[1] as HTMLElement;
        const badge = labels.children[1].children[2] as HTMLElement;
        expect(parseInt(badge.style.width, 10)).toBeLessThan(44);
        expect(badge.textContent).not.toBe('');
        const [x, y] = pinPoints(labels, 0, parseInt(badge.style.width, 10) / 2).badge;
        tap(canvas, x + 20, y);
        expect(onSelect).toHaveBeenCalledWith(expect.stringMatching(/^[abc]$/));
    });
});

describe('framing', () => {
    // the machines of a small room, seen through a wide picture (the room fills its height) and a narrow one (the room would fill only its width)
    const few = planRoom([sys('a', 'pano'), sys('b', 'pompa')], 'MARITIME');
    const dotsOf = (plan: typeof few, w: number, h: number, reducedMotion = false): { container: HTMLElement; handle: ReturnType<typeof createHost>; dots: () => [number, number][] } => {
        const container = document.createElement('div');
        document.body.append(container);
        sizeOf(container, w, h);
        const canvas = document.createElement('canvas');
        rectOf(canvas, w, h);
        const states = Object.fromEntries(plan.items.map((it) => [it.id, { state: 'soon' as const }]));
        const handle = createHost({ T: THREE, renderer: new FakeRenderer() as unknown as WebGLRenderer, canvas, container, view: viewOf({ room: plan.room, items: plan.items, states, reducedMotion }), gl: fakeGl() });
        frames.flush();
        return { container, handle, dots: () => plan.items.map((_, n) => pinPoints(container.children[1] as HTMLElement, n).dot) };
    };
    const spread = (w: number, h: number): number => {
        const xs = dotsOf(few, w, h).dots().map((d) => d[0]);
        return Math.abs(xs[0] - xs[1]) / w;
    };

    it('frames the machines instead of the whole room, on a narrow picture and on a wide one', () => {
        expect(spread(1200, 300)).toBeGreaterThan(0.1); // the whole room would put the two machines under 10% of the width apart
        expect(spread(390, 260)).toBeGreaterThan(0.25); // the machines fill the width
    });

    it('keeps the badges above the machines inside the picture', () => {
        // a badge sits 38 px (full size) or 27 px (narrow) above its dot and is 2 radii tall
        for (const [w, h, room] of [[1200, 300, 56], [800, 500, 56], [390, 260, 40]]) {
            for (const [, y] of dotsOf(few, w, h).dots()) expect(y).toBeGreaterThanOrEqual(room);
        }
    });

    it('does not blow up one small machine to fill the picture', () => {
        const { container } = dotsOf(planRoom([sys('a', 'pano')], 'MARITIME'), 800, 500);
        // the floor ring of a pin is the machine's footprint: its matrix scales a 100 px square, so a is the width in px / 100
        const ring = (container.children[1] as HTMLElement).children[0] as HTMLElement;
        const a = +(/matrix\(([-\d.]+),/.exec(ring.style.transform) as RegExpExecArray)[1];
        expect(a * 100).toBeLessThan(230); // about 270 px when the box was the machine plus a metre around it
        expect(a * 100).toBeGreaterThan(20);
    });

    it('leaves a full room framed as a whole', () => {
        const full = planRoom(Array.from({ length: 12 }, (_, i) => sys(`d${i}`, 'dizel')), 'MARITIME');
        const xs = dotsOf(full, 800, 500).dots().map((d) => d[0]);
        expect(Math.min(...xs)).toBeGreaterThan(100);
        expect(Math.max(...xs)).toBeLessThan(700);
        expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(800 * 0.5);
    });

    it('returns to the same framing on reset', () => {
        const { container, handle, dots } = dotsOf(few, 800, 500, true);
        const before = dots();
        const canvas = container.querySelector('canvas') as HTMLElement;
        canvas.dispatchEvent(pointer('pointerdown', { clientX: 400, clientY: 250 }));
        canvas.dispatchEvent(pointer('pointermove', { clientX: 500, clientY: 250 }));
        canvas.dispatchEvent(pointer('pointerup', { clientX: 500, clientY: 250 }));
        frames.flush();
        expect(dots()).not.toEqual(before);
        handle.resetView();
        frames.flush();
        expect(dots()).toEqual(before);
    });

    it('does not jump from one framing to the other while the room is turned', () => {
        // which box is framed used to be decided at every angle, so a turn could flip it and move the whole picture by tens of pixels
        const plans = ['MARITIME', 'MANUFACTURING', 'ENERGY'].flatMap((sector) => [
            planRoom(Array.from({ length: 3 }, (_, n) => sys(`d${n}`, 'dizel')), sector),
            planRoom(Array.from({ length: 8 }, (_, n) => sys(`p${n}`, 'pompa')), sector),
        ]);
        for (const plan of plans) for (const dir of [1, -1]) {
            const { container, dots } = dotsOf(plan, 800, 500, true);
            const canvas = container.querySelector('canvas') as HTMLElement;
            canvas.dispatchEvent(pointer('pointerdown', { clientX: 400, clientY: 250 }));
            const steps: number[] = [];
            let prev = dots();
            for (let dx = 2; dx <= 300; dx += 2) {
                canvas.dispatchEvent(pointer('pointermove', { clientX: 400 + dir * dx, clientY: 250 }));
                frames.flush();
                const now = dots();
                const step = Math.max(...now.map((d, n) => Math.hypot(d[0] - prev[n][0], d[1] - prev[n][1])));
                if (step > 0) steps.push(step); // nothing moves once the turn limit is reached
                prev = now;
            }
            canvas.dispatchEvent(pointer('pointerup', { clientX: 400 + dir * 300, clientY: 250 }));
            expect(steps.length).toBeGreaterThan(20);
            const typical = [...steps].sort((a, b) => a - b)[steps.length >> 1];
            expect(Math.max(...steps)).toBeLessThan(typical * 4);
        }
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
        expect(atLimit.defaultPrevented).toBe(true); // the browser must not zoom the page instead
        const farOut = wheel(100, true);
        canvas.dispatchEvent(farOut);
        expect(farOut.defaultPrevented).toBe(true);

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
        frames.flush();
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
        expect(s.calls).toBeLessThanOrEqual(60);
        expect(s.triangles).toBeLessThanOrEqual(LIMITS.tris + 5000);
    });

    it('draws the same small number of calls for a crowded room as for a quiet one', () => {
        const kinds = [...KINDS.keys()].filter((k) => k !== 'box');
        const quiet = planRoom(kinds.map((k, i) => sys(`q${i}`, k)), 'MANUFACTURING');
        const crowded = planRoom(Array.from({ length: 150 }, (_, i) => sys(`c${i}`, kinds[i % kinds.length])), 'MANUFACTURING');
        expect(crowded.items.length).toBeGreaterThan(60);
        const a = setup(viewOf({ room: quiet.room, items: quiet.items }));
        frames.flush();
        const b = setup(viewOf({ room: crowded.room, items: crowded.items }));
        frames.flush();
        expect(b.handle.stats().items).toBe(crowded.items.length);
        // the room shell differs a little with its size; what the machines add does not grow
        expect(Math.abs(b.handle.stats().calls - a.handle.stats().calls)).toBeLessThanOrEqual(3);
        expect(b.handle.stats().calls).toBeLessThanOrEqual(60);
        expect(b.handle.stats().triangles).toBeLessThanOrEqual(LIMITS.tris + 20000);
    });

    it('marks a selection with an outline and a floor frame, and takes them away again', () => {
        const { handle } = setup();
        frames.flush();
        const base = handle.stats().calls;
        handle.update({ selectedId: 'a' });
        frames.flush();
        expect(handle.stats().calls).toBe(base + 2);
        handle.update({ selectedId: null });
        frames.flush();
        expect(handle.stats().calls).toBe(base);
    });

    it('does not rebuild the merged machines for a state or selection change, only for a moved one', () => {
        const { handle } = setup(viewOf({ states: { a: { state: 'soon' } } }));
        frames.flush();
        const build = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose');
        handle.update({ selectedId: 'a' });
        handle.update({ states: { a: { state: 'overdue', count: 2 } } });
        handle.update({ items: ONE.items });
        handle.update({ theme: 'light' });
        const quiet = build.mock.calls.length;
        handle.update({ items: [{ ...ONE.items[0], x: ONE.items[0].x + 1 }] });
        expect(build.mock.calls.length).toBeGreaterThan(quiet + 3);
    });

    it('measures the height of a pin once per kind, not at every update', () => {
        const rays = vi.spyOn(THREE.Raycaster.prototype, 'intersectObject');
        const { handle } = setup(viewOf({ states: { a: { state: 'soon' } } }));
        frames.flush();
        const first = rays.mock.calls.length;
        expect(first).toBeGreaterThan(0);
        handle.update({ selectedId: 'a' });
        handle.update({ theme: 'light' });
        handle.update({ states: { a: { state: 'overdue', count: 1 } } });
        handle.update({ items: [{ ...ONE.items[0], x: 2, z: 1, rot: 90 }] });
        handle.update({ states: { a: { state: 'ok' } } });
        handle.update({ states: { a: { state: 'soon' } } });
        expect(rays.mock.calls.length).toBe(first);
    });

    it('cleans up after itself when the first state cannot be built', () => {
        const get = MODELS.get.bind(MODELS);
        vi.spyOn(MODELS, 'get').mockImplementation((kind) => (kind === 'pano' ? () => { throw new Error('bad model'); } : get(kind)));
        const removed = vi.spyOn(document, 'removeEventListener');
        const container = document.createElement('div');
        sizeOf(container, 800, 500);
        const renderer = new FakeRenderer();
        expect(() => createHost({ T: THREE, renderer: renderer as unknown as WebGLRenderer, canvas: document.createElement('canvas'), container, view: viewOf(), gl: fakeGl() })).toThrow('bad model');
        expect(container.children).toHaveLength(0);
        expect(removed).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
        expect(renderer.disposed).toBe(false); // the caller still owns the renderer and the context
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
