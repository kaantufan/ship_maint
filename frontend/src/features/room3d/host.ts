// The 3D scene host: a room, the placed machines, status pins, one small camera and picking.
// The view is a fixed three-quarter view. Dragging turns the room around its vertical axis (within limits), pinch or ctrl+wheel zooms (within
// limits), there is no panning. Machines that need attention carry a pin; the rest are slightly muted.
// THREE, the renderer and its canvas come from mount.ts (the only module that loads the library). Nothing here reads anything about the
// machine. Frames are drawn on demand (a dirty flag and one requestAnimationFrame, never a running loop), and nothing is drawn while the
// host is off screen, the tab is hidden or the context is lost. A window that merely lost focus keeps drawing.
import { arrange, createPin, placePin, removePin, RING, stylePin, type PinEls, type PinProbe } from './pins';
import { fpOf } from './geometry';
import { KINDS, resolveKind, type AccentKey } from './registry';
import { createKit, instantiate, type ItemInstance, type Kit } from './kit';
import { MODELS, type Model } from './models';
import { buildRoom, type Room, type RoomSpec } from './rooms';
import type { PlacedItem } from './layout';
import type { Color, Mesh, PerspectiveCamera, Three, Theme, Vector3, WebGLRenderer, Group } from './three-types';
import type { RoomCallbacks, RoomHandle, RoomStates, RoomStats, RoomView } from './types';

const deg = (d: number): number => (d * Math.PI) / 180;
const ease = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - ((-2 * t + 2) ** 3) / 2);
const MOVE_MS = 240; // eased camera move (reset)
const BASE_AZ = -18, BASE_EL = 24;
const YAW_LIMIT = 35, ZOOM_MIN = 0.85, ZOOM_MAX = 1.3;
const MUTE = 0.32; // how far machines that need no attention are muted while others do
/** the pixel ratio never goes above this; it drops to 1 when the first frames cost more than FRAME_BUDGET_MS of main-thread time on average */
export const MAX_PIXEL_RATIO = 1.5;
export const FRAME_BUDGET_MS = 8;
const MEASURED_FRAMES = 10;

interface Look {
    hemi: readonly [number, number, number];
    key: readonly [number, number];
    fill: readonly [number, number];
    warm: number;
    cool: number;
    exposure: number;
    edge: readonly [string, number];
    shadow: number;
    accent: string;
    tone: string;
}
const LOOKS: Record<Theme, Look> = {
    dark: { hemi: [0x8899cc, 0x0b1626, 1.15], key: [0x8fb0ef, 2.5], fill: [0x6f8fd0, 0.55], warm: 85, cool: 40, exposure: 1.1, edge: ['#f5e9cf', 0.4], shadow: 0.62, accent: '#6cc4d4', tone: '#0d1b2c' },
    light: { hemi: [0xffffff, 0xc9d3df, 1.7], key: [0xffffff, 2.3], fill: [0xdbe6f5, 0.9], warm: 0, cool: 0, exposure: 1.0, edge: ['#1c2735', 0.26], shadow: 0.22, accent: '#0a5a70', tone: '#ffffff' },
};

interface Pose { x: number; y: number; z: number; az: number; el: number; r: number }
const lerpPose = (a: Pose, b: Pose, k: number): Pose => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k, az: a.az + (b.az - a.az) * k, el: a.el + (b.el - a.el) * k, r: a.r + (b.r - a.r) * k });

interface Rec {
    id: string;
    kind: string;
    root: Group;
    inst: ItemInstance;
    fp: readonly [number, number, number];
    level: 'ok' | 'overdue' | 'soon';
    count: number;
    sel: boolean;
    hovered: boolean;
    crown: number;
    pin: PinEls | null;
    shadow: Mesh;
    hit: Mesh;
}

export interface HostDeps extends RoomCallbacks {
    T: Three;
    renderer: WebGLRenderer;
    canvas: HTMLCanvasElement;
    container: HTMLElement;
    view: RoomView;
    /** the WebGL2 context behind the renderer (forced to release on dispose) */
    gl: WebGL2RenderingContext | null;
}

const has = (states: RoomStates, id: string): boolean => Object.prototype.hasOwnProperty.call(states, id);

export function createHost(deps: HostDeps): RoomHandle {
    const { T, renderer, canvas, container } = deps;
    const my = { disposed: false };
    const kit: Kit = createKit(T);

    const scene = new T.Scene();
    // the scene is nearly static: matrices are updated where something moves, not walked every frame
    scene.matrixWorldAutoUpdate = false;
    const camera: PerspectiveCamera = new T.PerspectiveCamera(28, 1.6, 0.5, 300);
    const raycaster = new T.Raycaster();
    const ndc = new T.Vector2();
    const v3: Vector3 = new T.Vector3();
    const tanH = Math.tan(deg(camera.fov) / 2);

    // ---- shared textures and geometry
    const shadowTex = (() => {
        const s = 128;
        const c = document.createElement('canvas');
        c.width = s; c.height = s;
        const g = c.getContext('2d') as CanvasRenderingContext2D;
        const grad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
        for (const [at, a] of [[0, 0.95], [0.5, 0.55], [1, 0]]) grad.addColorStop(at, `rgba(255,255,255,${a})`);
        g.fillStyle = grad; g.fillRect(0, 0, s, s);
        const t = new T.CanvasTexture(c);
        t.colorSpace = T.SRGBColorSpace;
        return t;
    })();
    const planeGeo = new T.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const hitMat = new T.MeshBasicMaterial({ visible: false });

    // ---- lights
    const hemi = new T.HemisphereLight(0x8899cc, 0x0b1626, 1.1);
    const key = new T.DirectionalLight(0x8fb0ef, 2.4);
    const fill = new T.DirectionalLight(0x6f8fd0, 0.5);
    key.position.set(-14, 22, 26); fill.position.set(18, 10, 14);
    const warm = [0, 1, 2, 3].map(() => new T.PointLight('#ffcf8f', 0, 16, 1.5));
    const cool = new T.PointLight('#8fb4ff', 0, 40, 1.4);
    cool.position.set(-4, 6, 12);
    scene.add(hemi, key, key.target, fill, fill.target, cool, ...warm);

    // ---- state
    const view = deps.view;
    const S = {
        theme: (view.theme === 'light' ? 'light' : 'dark') as Theme, look: LOOKS.dark, room: null as Room | null, w: 1, h: 1, aspect: 1.6,
        reduced: view.reducedMotion, visible: true, hidden: document.hidden,
        running: false, raf: 0, pose: { x: 0, y: 0.6, z: 0, az: deg(BASE_AZ), el: deg(BASE_EL), r: 24 } as Pose, from: null as Pose | null, to: null as Pose | null, moveAt: -1,
        dirty: true, lost: false, frames: 0, states: view.states, selected: view.selectedId, attention: false,
        yaw: 0, zoom: 1, poseKey: '', poseVal: null as Pose | null, dpr: Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO), cpu: 0,
        changed: false,
    };
    S.to = S.pose;
    const items = new Map<string, Rec>();
    const hits: Mesh[] = []; // hit meshes in the order of creation
    const labels = document.createElement('div');
    Object.assign(labels.style, { position: 'absolute', inset: '0', pointerEvents: 'none', isolation: 'isolate', overflow: 'hidden' });
    labels.setAttribute('aria-hidden', 'true');
    Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', display: 'block', touchAction: 'pan-y' });
    container.append(canvas, labels);
    scene.updateMatrixWorld(true);
    const tone: Color = new T.Color('#0d1b2c');
    let roomSpec: RoomSpec | null = null;

    // ---- frame scheduling
    const active = (): boolean => !my.disposed && !S.lost && S.visible && !S.hidden;
    function loop(now: number): void {
        S.raf = 0;
        if (!active()) { S.running = false; return; }
        const animating = frame(now);
        if (animating || S.dirty) S.raf = requestAnimationFrame(loop); else S.running = false;
    }
    function kick(): void {
        if (my.disposed || S.raf || !active()) { if (!active()) S.running = false; return; }
        S.running = true;
        S.raf = requestAnimationFrame(loop);
    }
    const redraw = (): void => { S.dirty = true; kick(); };

    // ---- items
    const accentOf = (kind: string): AccentKey => (KINDS.get(kind) as { accent: AccentKey }).accent;
    // the height of the machine's own surface around its centre, found once with rays from above (a chimney at one end must not lift the pin)
    const raycast = new T.Raycaster();
    const down = new T.Vector3(0, -1, 0);
    function crownOf(rec: Rec): number {
        rec.root.updateMatrixWorld(true);
        let top = -1;
        for (const [sx, sz] of [[0, 0], [0.15, 0], [-0.15, 0], [0, 0.15], [0, -0.15]]) {
            v3.set(rec.fp[0] * sx, 50, rec.fp[1] * sz).applyMatrix4(rec.root.matrixWorld);
            raycast.set(v3, down);
            const hit = raycast.intersectObject(rec.inst.group, true).find((x) => x.object.isMesh);
            if (hit) top = Math.max(top, hit.point.y / rec.root.scale.x);
        }
        return top > 0 ? top : rec.fp[2] * 0.8;
    }
    function applyEdge(rec: Rec): void {
        const on = rec.sel || rec.hovered;
        rec.inst.edgeMat.color.set(on ? S.look.accent : S.look.edge[0]);
        rec.inst.edgeMat.opacity = on ? Math.min(1, S.look.edge[1] + 0.45) : S.look.edge[1];
    }
    function applyDim(rec: Rec): void {
        // machines that need no attention are slightly muted while others need it
        const amount = S.attention && rec.level === 'ok' ? MUTE : 0;
        rec.inst.dim(amount * (S.theme === 'dark' ? 0.5 : 0.62), tone);
    }
    function stylePinOf(rec: Rec): void {
        if (rec.pin && rec.level !== 'ok') stylePin(rec.pin, { level: rec.level, count: rec.count, theme: S.theme, selected: rec.sel, pulse: !S.reduced });
    }
    function applyStates(): void {
        S.attention = false;
        for (const rec of items.values()) {
            const st = has(S.states, rec.id) ? S.states[rec.id] : null;
            rec.level = st ? st.state : 'ok';
            rec.count = st && st.count ? st.count : 0;
            if (rec.level !== 'ok') S.attention = true;
        }
        for (const rec of items.values()) {
            if (rec.level !== 'ok') {
                if (!rec.pin) {
                    rec.crown = crownOf(rec);
                    const id = rec.id;
                    rec.pin = createPin(document, () => deps.onSelect?.(id));
                    labels.append(rec.pin.ring, rec.pin.pin);
                }
                stylePinOf(rec);
            } else if (rec.pin) { removePin(rec.pin); rec.pin = null; }
            applyDim(rec);
        }
        redraw();
    }
    function addItem(it: PlacedItem): Rec {
        const kind = resolveKind(it.kind);
        const proto = kit.proto(kind, MODELS.get(kind) as Model);
        const inst = instantiate(T, proto, { accent: accentOf(kind), theme: S.theme });
        const root = new T.Group();
        root.name = `item:${it.id}`;
        root.add(inst.group);
        const fp = fpOf(kind);
        const sh = new T.Mesh(planeGeo, new T.MeshBasicMaterial({ map: shadowTex, color: 0x000000, transparent: true, opacity: S.look.shadow, depthWrite: false }));
        sh.scale.set(fp[0] * 1.3, 1, fp[1] * 1.45); sh.position.y = 0.01; sh.renderOrder = 2;
        const hit = new T.Mesh(new T.BoxGeometry(fp[0], fp[2], fp[1]), hitMat);
        hit.position.y = fp[2] / 2; hit.userData.itemId = it.id;
        root.add(sh, hit);
        scene.add(root);
        hits.push(hit);
        const rec: Rec = { id: it.id, kind, root, inst, fp, level: 'ok', count: 0, sel: false, hovered: false, crown: 0, pin: null, shadow: sh, hit };
        items.set(it.id, rec);
        return rec;
    }
    function removeItem(id: string): void {
        const rec = items.get(id);
        if (!rec) return;
        if (rec.pin) removePin(rec.pin);
        scene.remove(rec.root);
        hits.splice(hits.indexOf(rec.hit), 1);
        rec.inst.dispose();
        (rec.shadow.material as { dispose(): void }).dispose();
        rec.hit.geometry.dispose();
        items.delete(id);
    }
    function applyLamps(): void {
        const lamps = S.room ? S.room.lamps : [];
        warm.forEach((l, i) => { const p = lamps[i]; if (p) { l.position.set(p[0], p[1], p[2]); l.intensity = S.look.warm; } else l.intensity = 0; l.updateMatrixWorld(); });
    }
    function setRoomNow(spec: RoomSpec): void {
        if (S.room) { scene.remove(S.room.group); S.room.dispose(); S.room = null; }
        roomSpec = spec;
        S.room = buildRoom(T, kit, spec, S.theme);
        scene.add(S.room.group);
        S.room.group.updateMatrixWorld(true);
        for (const em of S.room.edgeMats) { em.color.set(S.look.edge[0]); em.opacity = S.look.edge[1]; }
        applyLamps();
        S.poseKey = '';
        S.pose = S.to = poseNow(); S.moveAt = -1;
        S.dirty = true;
    }
    function setItems(list: readonly PlacedItem[]): void {
        const seen = new Set<string>();
        for (const it of list) {
            seen.add(it.id);
            let rec = items.get(it.id);
            const kind = resolveKind(it.kind);
            if (rec && rec.kind !== kind) { removeItem(it.id); rec = undefined; }
            if (!rec) rec = addItem(it);
            rec.root.position.set(it.x, 0, it.z);
            rec.root.rotation.y = deg(it.rot);
            rec.root.updateMatrixWorld(true);
            // the pin height was measured at the old place and turn: measure again
            if (rec.pin) rec.crown = crownOf(rec);
            applyEdge(rec);
        }
        for (const id of [...items.keys()]) if (!seen.has(id)) removeItem(id);
        applySelection();
        applyStates();
    }
    function applySelection(): void {
        for (const rec of items.values()) { rec.sel = S.selected === rec.id; applyEdge(rec); stylePinOf(rec); }
        redraw();
    }

    // ---- camera. The pose that frames a box: its eight corners are projected through the real camera, the distance is searched so they
    // all fit with a margin, and the target is shifted until the projected box is centred.
    const fwd = new T.Vector3(), rgt = new T.Vector3(), cup = new T.Vector3(), cam = new T.Vector3(), rel = new T.Vector3();
    function fitBox(W: number, D: number, H: number, az: number, el: number, MARGIN: number, aim: number): Pose {
        const corners: Vector3[] = [];
        for (const x of [-W / 2, W / 2]) for (const y of [0, H]) for (const z of [-D / 2, D / 2]) corners.push(new T.Vector3(x, y, z));
        fwd.set(-Math.sin(az) * Math.cos(el), -Math.sin(el), -Math.cos(az) * Math.cos(el));
        rgt.crossVectors(fwd, new T.Vector3(0, 1, 0)).normalize();
        cup.crossVectors(rgt, fwd);
        const t = new T.Vector3(0, H * aim, 0);
        const bounds = (r: number): number[] => {
            cam.copy(t).addScaledVector(fwd, -r);
            let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
            for (const p of corners) {
                rel.copy(p).sub(cam);
                const d = Math.max(0.1, rel.dot(fwd));
                const x = rel.dot(rgt) / (d * tanH * S.aspect), y = rel.dot(cup) / (d * tanH);
                x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
            }
            return [x0, x1, y0, y1];
        };
        let r = 30;
        for (let k = 0; k < 4; k += 1) {
            let lo = 3, hi = 400;
            for (let n = 0; n < 24; n += 1) {
                r = (lo + hi) / 2;
                const [x0, x1, y0, y1] = bounds(r);
                if (Math.max(Math.abs(x0), Math.abs(x1), Math.abs(y0), Math.abs(y1)) > MARGIN) lo = r; else hi = r;
            }
            r = hi;
            const [x0, x1, y0, y1] = bounds(r);
            t.addScaledVector(rgt, ((x0 + x1) / 2) * r * tanH * S.aspect).addScaledVector(cup, ((y0 + y1) / 2) * r * tanH);
        }
        return { x: t.x, y: t.y, z: t.z, az, el, r };
    }
    // the fixed three-quarter view turned by `yaw` and zoomed by `zoom`
    function poseNow(): Pose {
        const W = S.room ? S.room.w : 14, D = S.room ? S.room.d : 8, H = Math.max(S.room ? S.room.h : 0, 3);
        const k = `${W}|${D}|${H}|${S.aspect.toFixed(3)}|${S.yaw}|${S.zoom}`;
        if (k === S.poseKey && S.poseVal) return S.poseVal;
        const p = fitBox(W, D, H, deg(BASE_AZ + S.yaw), deg(BASE_EL), 0.93, 0.4);
        p.r *= S.zoom;
        S.poseKey = k; S.poseVal = p;
        return p;
    }
    function moveTo(pose: Pose): void {
        const now = performance.now();
        if (S.reduced) { S.pose = pose; S.to = pose; S.moveAt = -1; } else {
            const k = S.moveAt < 0 ? 1 : Math.min(1, (now - S.moveAt) / MOVE_MS);
            S.from = k >= 1 ? (S.to as Pose) : lerpPose(S.from as Pose, S.to as Pose, ease(k));
            S.to = pose; S.moveAt = now;
        }
        redraw();
    }
    function syncChanged(): void {
        const changed = S.yaw !== 0 || S.zoom !== 1;
        if (changed !== S.changed) { S.changed = changed; deps.onViewChange?.(changed); }
    }
    function place(now: number): void {
        const k = S.moveAt < 0 ? 1 : Math.min(1, (now - S.moveAt) / MOVE_MS);
        const p = k >= 1 ? (S.to as Pose) : lerpPose(S.from as Pose, S.to as Pose, ease(k));
        if (k >= 1) { S.moveAt = -1; S.pose = S.to as Pose; }
        camera.position.set(p.x + p.r * Math.sin(p.az) * Math.cos(p.el), p.y + p.r * Math.sin(p.el), p.z + p.r * Math.cos(p.az) * Math.cos(p.el));
        camera.lookAt(p.x, p.y, p.z);
        camera.updateMatrixWorld(true);
        // the ceiling hides when the camera looks down on it
        if (S.room && S.room.ceiling) S.room.ceiling.visible = p.el < deg(40);
    }

    // ---- theme
    function applyTheme(name: Theme): void {
        S.theme = name;
        S.look = LOOKS[name];
        const L = S.look;
        hemi.color.set(L.hemi[0]); hemi.groundColor.set(L.hemi[1]); hemi.intensity = L.hemi[2];
        key.color.set(L.key[0]); key.intensity = L.key[1];
        fill.color.set(L.fill[0]); fill.intensity = L.fill[1];
        cool.intensity = L.cool;
        tone.set(L.tone);
        renderer.toneMappingExposure = L.exposure;
        if (S.room) { S.room.setTheme(name); for (const em of S.room.edgeMats) { em.color.set(L.edge[0]); em.opacity = L.edge[1]; } applyLamps(); }
        for (const rec of items.values()) {
            rec.inst.setTheme(name);
            (rec.shadow.material as { opacity: number }).opacity = L.shadow;
            applyEdge(rec); applyDim(rec); stylePinOf(rec);
        }
        redraw();
    }

    // ---- sizing
    function resize(): void {
        const w = Math.max(1, container.clientWidth), hgt = Math.max(1, container.clientHeight);
        S.w = w; S.h = hgt; S.aspect = w / hgt;
        renderer.setPixelRatio(S.dpr);
        renderer.setSize(w, hgt, false);
        camera.aspect = S.aspect;
        camera.updateProjectionMatrix();
        if (S.room) { S.pose = S.to = poseNow(); S.moveAt = -1; }
        redraw();
    }

    // ---- the pins follow their machines
    function projectLabels(): void {
        const list: { rec: Rec; probe: PinProbe; gone: boolean; ring: string }[] = [];
        for (const rec of items.values()) {
            if (!rec.pin) continue;
            const m = rec.root.matrixWorld;
            // the dot of the pin is the machine's own top at its centre; the badge stays within the machine's outline on screen where it can
            v3.set(0, rec.crown, 0).applyMatrix4(m).project(camera);
            const gone = v3.z >= 1, fx = (v3.x * 0.5 + 0.5) * S.w, fy = (-v3.y * 0.5 + 0.5) * S.h;
            let x0 = Infinity, x1 = -Infinity;
            for (const sx of [-0.5, 0.5]) for (const sz of [-0.5, 0.5]) for (const y of [0, rec.fp[2]]) {
                v3.set(rec.fp[0] * sx, y, rec.fp[1] * sz).applyMatrix4(m).project(camera);
                const x = (v3.x * 0.5 + 0.5) * S.w;
                if (x < x0) x0 = x;
                if (x > x1) x1 = x;
            }
            // the floor ring is a 100 px rounded square slanted onto the floor: three corners of the footprint, a little widened, fix its slant
            const c: number[] = [];
            for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1]]) {
                v3.set(rec.fp[0] * 0.56 * sx, 0, rec.fp[1] * 0.56 * sz).applyMatrix4(m).project(camera);
                c.push((v3.x * 0.5 + 0.5) * S.w, (-v3.y * 0.5 + 0.5) * S.h);
            }
            const k = (n: number): string => (n / RING).toFixed(4);
            const ring = `matrix(${k(c[2] - c[0])}, ${k(c[3] - c[1])}, ${k(c[4] - c[0])}, ${k(c[5] - c[1])}, ${c[0].toFixed(1)}, ${c[1].toFixed(1)})`;
            list.push({ rec, probe: { fx, fy, x0, x1 }, gone, ring });
        }
        list.sort((a, b) => b.probe.fy - a.probe.fy || a.probe.fx - b.probe.fx); // the lowest machines first
        const pick = arrange(list.map((p) => p.probe), S.w);
        list.forEach((p, i) => placePin((p.rec.pin as PinEls), { probe: p.probe, spot: pick[i], ringMatrix: p.ring, gone: p.gone }));
    }

    // ---- frame
    function frame(now: number): boolean {
        const t0 = performance.now();
        place(now);
        const animating = S.moveAt >= 0;
        projectLabels();
        renderer.render(scene, camera);
        S.dirty = false;
        S.frames += 1;
        // a weak device is found out in the first frames: draw at pixel ratio 1 from then on
        if (S.frames <= MEASURED_FRAMES) {
            S.cpu += performance.now() - t0;
            if (S.frames === MEASURED_FRAMES && S.cpu / MEASURED_FRAMES > FRAME_BUDGET_MS && S.dpr > 1) { S.dpr = 1; resize(); }
        }
        return animating;
    }

    // ---- pointer
    const rayAt = (e: { clientX: number; clientY: number }): void => {
        const r = canvas.getBoundingClientRect();
        ndc.set(((e.clientX - r.left) / (r.width || 1)) * 2 - 1, -((e.clientY - r.top) / (r.height || 1)) * 2 + 1);
        raycaster.setFromCamera(ndc, camera);
    };
    function pickItem(e: { clientX: number; clientY: number }): Rec | null {
        rayAt(e);
        for (const rec of items.values()) rec.root.updateMatrixWorld(true);
        const hs = raycaster.intersectObjects(hits, false);
        return hs.length ? items.get(hs[0].object.userData.itemId as string) ?? null : null;
    }
    const P = new Map<number, { x: number; y: number }>();
    type Drag = { kind: 'turn'; x0: number; y0: number; y: number; moved: boolean } | { kind: 'pinch'; d0: number; z0: number };
    let drag: Drag | null = null;
    let hoverRaf = 0, hx = 0, hy = 0;
    function setYawZoom(yaw: number, zoom: number): void {
        S.yaw = Math.max(-YAW_LIMIT, Math.min(YAW_LIMIT, yaw));
        S.zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, zoom));
        if (Math.abs(S.yaw) < 0.01) S.yaw = 0;
        if (Math.abs(S.zoom - 1) < 0.005) S.zoom = 1;
        S.pose = S.to = poseNow(); S.moveAt = -1;
        syncChanged();
        redraw();
    }
    function onDown(e: PointerEvent): void {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        canvas.setPointerCapture?.(e.pointerId);
        P.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (P.size === 2) {
            const [a, b] = [...P.values()];
            drag = { kind: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, z0: S.zoom };
            return;
        }
        drag = { kind: 'turn', x0: e.clientX, y0: e.clientY, y: S.yaw, moved: false };
    }
    function onMove(e: PointerEvent): void {
        hx = e.clientX; hy = e.clientY;
        if (P.has(e.pointerId)) P.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (drag) {
            if (drag.kind === 'pinch' && P.size >= 2) {
                const [a, b] = [...P.values()];
                setYawZoom(S.yaw, drag.z0 * (drag.d0 / (Math.hypot(a.x - b.x, a.y - b.y) || 1)));
            } else if (drag.kind === 'turn') {
                if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 6) return;
                drag.moved = true;
                setYawZoom(drag.y + (e.clientX - drag.x0) * 0.22, S.zoom);
            }
            return;
        }
        if (hoverRaf || e.pointerType === 'touch') return;
        hoverRaf = requestAnimationFrame(() => {
            hoverRaf = 0;
            if (my.disposed) return;
            const rec = pickItem({ clientX: hx, clientY: hy });
            for (const r of items.values()) { const on = r === rec; if (r.hovered !== on) { r.hovered = on; applyEdge(r); S.dirty = true; } }
            canvas.style.cursor = rec ? 'pointer' : '';
            kick();
        });
    }
    function onUp(e: PointerEvent): void {
        P.delete(e.pointerId);
        if (canvas.hasPointerCapture?.(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
        if (!drag) return;
        const d = drag;
        if (d.kind === 'pinch') { if (P.size < 2) drag = null; return; }
        drag = null;
        // a tap, not a turn
        if (!d.moved) { const rec = pickItem(e); deps.onSelect?.(rec ? rec.id : null); }
    }
    // a cancelled pointer (the browser took a vertical swipe for page scroll) selects nothing
    function onCancel(e: PointerEvent): void {
        P.delete(e.pointerId);
        drag = null;
    }
    function onLeave(): void {
        if (drag) return;
        let any = false;
        for (const r of items.values()) if (r.hovered) { r.hovered = false; applyEdge(r); any = true; }
        canvas.style.cursor = '';
        if (any) redraw();
    }
    // the page keeps its wheel: only ctrl+wheel (what a trackpad pinch sends) zooms the model
    function onWheel(e: WheelEvent): void {
        if (!e.ctrlKey) return;
        if ((e.deltaY < 0 && S.zoom <= ZOOM_MIN) || (e.deltaY > 0 && S.zoom >= ZOOM_MAX)) return;
        e.preventDefault();
        setYawZoom(S.yaw, S.zoom * Math.exp(e.deltaY * 0.0012));
    }
    canvas.addEventListener('pointerdown', onDown); canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp); canvas.addEventListener('pointercancel', onCancel); canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });

    // ---- visibility, size and context loss
    const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver((es) => { S.visible = es.some((e) => e.isIntersecting); if (S.visible) redraw(); }) : null;
    if (io) io.observe(container);
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => resize()) : null;
    if (ro) ro.observe(container);
    const onVis = (): void => { S.hidden = document.hidden; if (!S.hidden) redraw(); };
    document.addEventListener('visibilitychange', onVis);
    const onLost = (e: Event): void => { e.preventDefault(); S.lost = true; deps.onContextLost?.(); };
    const onRestored = (): void => { S.lost = false; redraw(); deps.onContextRestored?.(); };
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);

    // ---- the public handle
    const handle: RoomHandle = {
        update(next) {
            if (my.disposed) return;
            if (next.theme !== undefined && next.theme !== S.theme) applyTheme(next.theme);
            if (next.reducedMotion !== undefined && next.reducedMotion !== S.reduced) {
                S.reduced = next.reducedMotion;
                if (S.reduced) { S.pose = S.to = poseNow(); S.moveAt = -1; }
                for (const rec of items.values()) stylePinOf(rec);
            }
            if (next.room !== undefined && (!roomSpec || next.room.style !== roomSpec.style || next.room.w !== roomSpec.w || next.room.d !== roomSpec.d)) setRoomNow(next.room);
            if (next.states !== undefined) S.states = next.states;
            if (next.selectedId !== undefined) S.selected = next.selectedId;
            if (next.items !== undefined) setItems(next.items);
            else if (next.states !== undefined) applyStates();
            if (next.selectedId !== undefined && next.items === undefined) applySelection();
        },
        resetView() {
            S.yaw = 0; S.zoom = 1;
            syncChanged();
            moveTo(poseNow());
        },
        stats(): RoomStats {
            return { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, frames: S.frames, items: items.size, pixelRatio: S.dpr };
        },
        dispose() {
            if (my.disposed) return;
            my.disposed = true;
            if (S.raf) cancelAnimationFrame(S.raf);
            if (hoverRaf) cancelAnimationFrame(hoverRaf);
            if (io) io.disconnect();
            if (ro) ro.disconnect();
            document.removeEventListener('visibilitychange', onVis);
            canvas.removeEventListener('webglcontextlost', onLost);
            canvas.removeEventListener('webglcontextrestored', onRestored);
            canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointermove', onMove); canvas.removeEventListener('pointerup', onUp);
            canvas.removeEventListener('pointercancel', onCancel); canvas.removeEventListener('pointerleave', onLeave); canvas.removeEventListener('wheel', onWheel);
            for (const id of [...items.keys()]) removeItem(id);
            if (S.room) { scene.remove(S.room.group); S.room.dispose(); S.room = null; }
            planeGeo.dispose(); hitMat.dispose(); shadowTex.dispose();
            kit.disposeAll();
            renderer.dispose();
            if (!S.lost && deps.gl) renderer.forceContextLoss();
            canvas.remove(); labels.remove();
        },
    };

    // first state: the same steps as an update, in the order that needs the least rework
    resize();
    applyTheme(S.theme);
    setRoomNow(view.room);
    setItems(view.items);
    return handle;
}
