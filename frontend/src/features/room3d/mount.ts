// The one place that decides whether the 3D view can exist, and the only one that loads the library.
// Order matters: a WebGL2 context is requested first (failIfMajorPerformanceCaveat refuses software rendering), and only when there is one
// are three.js (about 550 KB) and the engine code fetched, so a device without a real GPU downloads nothing and the caller shows the plan.
import type { RoomCallbacks, RoomHandle, RoomView, UnavailableReason } from './types';

export interface MountOptions extends RoomCallbacks {
    view: RoomView;
    /** abort while the code is loading (the container went away): the context is released and the result says 'aborted' */
    signal?: AbortSignal;
}

export type MountResult = { ok: true; handle: RoomHandle } | { ok: false; reason: UnavailableReason | 'aborted' };

/**
 * Draw `options.view` into `container` (which must be positioned: the canvas and the pin layer fill it) and keep it up to date through the handle.
 * Never throws: when the view cannot be shown (no WebGL2, the code did not load, the renderer or the scene could not start) the result says why and the caller falls back to the plan.
 */
export async function mountRoom(container: HTMLElement, options: MountOptions): Promise<MountResult> {
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    let gl: WebGL2RenderingContext | null = null;
    try {
        gl = canvas.getContext('webgl2', { antialias: true, alpha: true, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: true });
    } catch {
        gl = null;
    }
    if (!gl) return { ok: false, reason: 'webgl' };
    const release = (): void => { gl?.getExtension('WEBGL_lose_context')?.loseContext(); };

    let T: typeof import('./vendor/three.module.min.js');
    let engine: typeof import('./engine');
    try {
        [T, engine] = await Promise.all([import('./vendor/three.module.min.js'), import('./engine')]);
    } catch {
        release();
        return { ok: false, reason: 'load' };
    }
    if (options.signal?.aborted) { release(); return { ok: false, reason: 'aborted' }; }

    let renderer: InstanceType<typeof T.WebGLRenderer>;
    try {
        renderer = new T.WebGLRenderer({ canvas, context: gl, antialias: true, alpha: true, powerPreference: 'high-performance' });
    } catch {
        release();
        return { ok: false, reason: 'renderer' };
    }
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = T.ACESFilmicToneMapping;
    // whatever the host managed to add to the container before it failed (canvas, pin layer) goes again
    const before = new Set(Array.from(container.children));
    try {
        return { ok: true, handle: engine.createHost({ ...options, T, renderer, canvas, container, gl }) };
    } catch {
        for (const el of Array.from(container.children)) if (!before.has(el)) el.remove();
        renderer.dispose();
        release();
        return { ok: false, reason: 'renderer' };
    }
}
