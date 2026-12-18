import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeGl, manualFrames, sizeOf, stubCanvas } from './__tests__/helpers';
import { planRoom } from './layout';
import { mountRoom } from './mount';
import type { RoomView } from './types';

const plan = planRoom([{ id: 'a', name: 'A', kind: 'pompa' }], 'MARITIME');
const view: RoomView = { room: plan.room, items: plan.items, states: {}, selectedId: null, reducedMotion: true };
const box = (): HTMLElement => { const el = document.createElement('div'); sizeOf(el, 640, 400); document.body.append(el); return el; };

beforeEach(() => { manualFrames(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.doUnmock('./vendor/three.module.min.js'); vi.resetModules(); });

describe('mountRoom', () => {
    it('reports no WebGL when the context cannot be had, and loads nothing', async () => {
        stubCanvas(null);
        const el = box();
        expect(await mountRoom(el, { view })).toEqual({ ok: false, reason: 'webgl' });
        expect(el.children).toHaveLength(0);
    });

    it('reports no WebGL when asking for the context throws', async () => {
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => { throw new Error('blocked'); });
        expect(await mountRoom(box(), { view })).toEqual({ ok: false, reason: 'webgl' });
    });

    it('asks for a hardware context only, and gives it back when the caller aborted while loading', async () => {
        const loseContext = vi.fn();
        const gl = { getExtension: () => ({ loseContext }) } as unknown as WebGL2RenderingContext;
        const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => gl) as never);
        const ctrl = new AbortController();
        ctrl.abort();
        expect(await mountRoom(box(), { view, signal: ctrl.signal })).toEqual({ ok: false, reason: 'aborted' });
        expect(spy).toHaveBeenCalledWith('webgl2', expect.objectContaining({ failIfMajorPerformanceCaveat: true }));
        expect(loseContext).toHaveBeenCalledTimes(1);
    });

    it('releases the context when the renderer cannot start (no real GPU here)', async () => {
        const loseContext = vi.fn();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({ getExtension: () => ({ loseContext }) })) as never);
        expect(await mountRoom(box(), { view })).toEqual({ ok: false, reason: 'renderer' });
        expect(loseContext).toHaveBeenCalledTimes(1);
    });

    it('releases the context when the code cannot be loaded', async () => {
        vi.resetModules();
        vi.doMock('./vendor/three.module.min.js', () => { throw new Error('offline'); });
        const { mountRoom: mount } = await import('./mount');
        const loseContext = vi.fn();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({ getExtension: () => ({ loseContext }) })) as never);
        expect(await mount(box(), { view })).toEqual({ ok: false, reason: 'load' });
        expect(loseContext).toHaveBeenCalledTimes(1);
    });

    it('mounts and hands back a handle when the renderer starts', async () => {
        vi.resetModules();
        const { FakeRenderer } = await import('./__tests__/helpers');
        const real = await vi.importActual<typeof import('./vendor/three.module.min.js')>('./vendor/three.module.min.js');
        vi.doMock('./vendor/three.module.min.js', () => ({ ...real, WebGLRenderer: FakeRenderer }));
        const { mountRoom: mount } = await import('./mount');
        stubCanvas(fakeGl());
        const el = box();
        const result = await mount(el, { view });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(el.querySelector('canvas')?.getAttribute('aria-hidden')).toBe('true');
            result.handle.dispose();
            expect(el.children).toHaveLength(0);
        }
    });
});

describe('mountRoom when the scene cannot be built', () => {
    it('frees the context, takes back what was added to the container, and says the renderer failed', async () => {
        vi.resetModules();
        const { FakeRenderer } = await import('./__tests__/helpers');
        const real = await vi.importActual<typeof import('./vendor/three.module.min.js')>('./vendor/three.module.min.js');
        vi.doMock('./vendor/three.module.min.js', () => ({ ...real, WebGLRenderer: FakeRenderer }));
        const { MODELS } = await import('./models');
        const get = MODELS.get.bind(MODELS);
        vi.spyOn(MODELS, 'get').mockImplementation((kind) => (kind === 'pompa' ? () => { throw new Error('bad model'); } : get(kind)));
        const { mountRoom: mount } = await import('./mount');
        const loseContext = vi.fn();
        stubCanvas({ getExtension: () => ({ loseContext }) } as unknown as WebGL2RenderingContext);
        const el = box();
        el.append(document.createElement('p'));
        expect(await mount(el, { view })).toEqual({ ok: false, reason: 'renderer' });
        expect(el.children).toHaveLength(1);
        expect(el.children[0].tagName).toBe('P');
        expect(loseContext).toHaveBeenCalledTimes(1);
    });

    it('also frees everything when the host fails before it added anything', async () => {
        vi.resetModules();
        const { FakeRenderer } = await import('./__tests__/helpers');
        const real = await vi.importActual<typeof import('./vendor/three.module.min.js')>('./vendor/three.module.min.js');
        vi.doMock('./vendor/three.module.min.js', () => ({ ...real, WebGLRenderer: FakeRenderer }));
        const { mountRoom: mount } = await import('./mount');
        const loseContext = vi.fn();
        // no 2D context: the shadow texture of the host cannot be drawn
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) => (kind === '2d' ? null : { getExtension: () => ({ loseContext }) })) as never);
        const el = box();
        expect(await mount(el, { view })).toEqual({ ok: false, reason: 'renderer' });
        expect(el.children).toHaveLength(0);
        expect(loseContext).toHaveBeenCalledTimes(1);
    });
});
