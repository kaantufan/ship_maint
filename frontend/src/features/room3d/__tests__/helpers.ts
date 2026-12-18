// Test helpers for the engine: a canvas that works without a GPU, a manual requestAnimationFrame, a renderer that counts what it is asked
// to draw, and the draw-call/triangle counter the budgets are asserted with. The real three.js bundle is used for everything else.
import { vi } from 'vitest';
import * as T from '../vendor/three.module.min.js';
import type { Object3D, PerspectiveCamera } from '../three-types';

export const THREE = T;

/** a 2D context that accepts every call the engine makes (drawing is not under test) */
function fake2d(): CanvasRenderingContext2D {
    const noop = (): void => undefined;
    return new Proxy({}, {
        get: (target: Record<string, unknown>, name: string) => (name === 'createRadialGradient' ? () => ({ addColorStop: noop }) : name in target ? target[name] : noop),
        set: (target: Record<string, unknown>, name: string, value: unknown) => { target[name] = value; return true; },
    }) as unknown as CanvasRenderingContext2D;
}

/** getContext('2d') gives a fake context; getContext('webgl2') gives `gl` (null by default: no WebGL) */
export function stubCanvas(gl: WebGL2RenderingContext | null = null): void {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) => (kind === '2d' ? fake2d() : gl)) as never);
}

/** a context that only knows how to be released */
export function fakeGl(): WebGL2RenderingContext {
    return { getExtension: () => ({ loseContext: () => undefined }) } as unknown as WebGL2RenderingContext;
}

/** requestAnimationFrame under the test's control */
export function manualFrames(): { flush(n?: number): number; pending(): number } {
    let queue: { id: number; cb: FrameRequestCallback }[] = [];
    let next = 1;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { queue.push({ id: next, cb }); return next++; });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { queue = queue.filter((q) => q.id !== id); });
    return {
        pending: () => queue.length,
        /** run queued frames (and the frames they queue) up to n rounds; returns how many callbacks ran */
        flush(n = 20) {
            let ran = 0;
            for (let i = 0; i < n && queue.length; i += 1) {
                const now = queue; queue = [];
                for (const q of now) { q.cb(performance.now()); ran += 1; }
            }
            return ran;
        },
    };
}

/** what a renderer would be asked to draw for `root`: one call per visible mesh, instanced mesh or line set, triangles of meshes only */
export function countDraw(root: Object3D): { calls: number; triangles: number } {
    let calls = 0, triangles = 0;
    const walk = (o: Object3D): void => {
        if (!o.visible) return;
        if (o instanceof T.Mesh) {
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            if (mats.every((m) => m.visible === false)) return;
            const g = o.geometry;
            const per = (g.index ? g.index.count : g.attributes.position.count) / 3;
            calls += 1;
            triangles += o instanceof T.InstancedMesh ? per * o.count : per;
        } else if (o instanceof T.LineSegments) calls += 1;
        o.children.forEach(walk);
    };
    walk(root);
    return { calls, triangles };
}

/** a renderer stand-in: counts like the real one and records what it was asked */
export class FakeRenderer {
    toneMapping = 0;
    toneMappingExposure = 1;
    info = { render: { calls: 0, triangles: 0 }, memory: { geometries: 0, textures: 0 } };
    pixelRatio = 0;
    size: [number, number] = [0, 0];
    renders = 0;
    disposed = false;
    contextForced = false;
    setClearColor(): void { /* nothing to clear */ }
    setPixelRatio(v: number): void { this.pixelRatio = v; }
    setSize(w: number, h: number): void { this.size = [w, h]; }
    render(scene: Object3D, _camera: PerspectiveCamera): void {
        this.renders += 1;
        const c = countDraw(scene);
        this.info.render.calls = c.calls;
        this.info.render.triangles = c.triangles;
    }
    dispose(): void { this.disposed = true; }
    forceContextLoss(): void { this.contextForced = true; }
}

/** give an element a size (happy-dom lays nothing out) */
export function sizeOf(el: HTMLElement, w: number, h: number): void {
    Object.defineProperty(el, 'clientWidth', { configurable: true, value: w });
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: h });
}
export function rectOf(el: HTMLElement, w: number, h: number): void {
    el.getBoundingClientRect = () => ({ left: 0, top: 0, right: w, bottom: h, width: w, height: h, x: 0, y: 0, toJSON: () => ({}) });
}
