// The 3D scene host: a room, the placed machines, status pins, one small camera and picking.
// The view is a fixed three-quarter view. Dragging turns the room around its vertical axis (within limits), pinch or ctrl+wheel zooms (within
// limits), there is no panning. Machines that need attention carry a pin; the rest are slightly muted.
// THREE, the renderer and its canvas come from mount.ts (the only module that loads the library). Nothing here reads anything about the
// machine. Frames are drawn on demand (a dirty flag and one requestAnimationFrame, never a running loop), and nothing is drawn while the
// host is off screen, the tab is hidden or the context is lost. A window that merely lost focus keeps drawing.
// The placed machines are merged into a few meshes (crowd.ts), so a frame costs a small constant number of draw calls; selection and hover are
// small overlays (outline lines, a floor frame), and picking uses invisible boxes that are not part of the scene.
import { createCrowd, type Crowd } from './crowd';
import { aabb, fpOf } from './geometry';
import { createKit, instantiate, type Kit, type Proto } from './kit';
import type { PlacedItem } from './layout';
import { MODELS, type Model } from './models';
import { arrange, createPin, pinReach, placePin, removePin, RING, stylePin, type PinEls, type PinProbe, type Spot } from './pins';
import { KINDS, resolveKind, type AccentKey } from './registry';
import { buildRoom, type Room, type RoomSpec } from './rooms';
import type { BufferGeometry, Color, LineSegments, Matrix4, Mesh, PerspectiveCamera, Theme, Three, Vector3, WebGLRenderer } from './three-types';
import type { RoomCallbacks, RoomHandle, RoomStates, RoomStats, RoomView } from './types';

const deg = (d: number): number => (d * Math.PI) / 180;
const ease = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - ((-2 * t + 2) ** 3) / 2);
const MOVE_MS = 240; // eased camera move (reset)
const BASE_AZ = -18, BASE_EL = 24;
const YAW_LIMIT = 35, ZOOM_MIN = 0.85, ZOOM_MAX = 1.3;
const MUTE = 0.32; // how far machines that need no attention are muted while others do
const TAP_SLOP = 6; // pixels a pointer may move and still be a tap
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

/** a box on the floor to frame: x/z range and height (metres) */
interface Box { x0: number; x1: number; z0: number; z1: number; h: number }

interface Rec {
    id: string;
    kind: string;
    x: number;
    z: number;
    rot: number;
    fp: readonly [number, number, number];
    /** placement matrix (turn about the vertical axis, then move), for projecting pin points */
    m: Matrix4;
    level: 'ok' | 'overdue' | 'soon';
    count: number;
    sel: boolean;
    hovered: boolean;
    crown: number;
    pin: PinEls | null;
    /** where the pin badge was put in the last frame (for touch tests) */
    at: Spot | null;
    gone: boolean;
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

    // ---- shared textures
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
    const crowd: Crowd = createCrowd(T, shadowTex);
    scene.add(crowd.group);
    const hitMat = new T.MeshBasicMaterial({ visible: false });
    // selection: the outline of the machine and a frame on the floor around it, in the accent colour
    const hlMat = new T.LineBasicMaterial({ color: '#6cc4d4', transparent: true, opacity: 0.95, depthWrite: false });
    const haloMat = new T.MeshBasicMaterial({ color: '#6cc4d4', transparent: true, opacity: 0.9, depthWrite: false });
    let hlLines: LineSegments | null = null;
    let hlHalo: Mesh | null = null;
    let hlKey = '';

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
        raf: 0, pose: { x: 0, y: 0.6, z: 0, az: deg(BASE_AZ), el: deg(BASE_EL), r: 24 } as Pose, from: null as Pose | null, to: null as Pose | null, moveAt: -1,
        dirty: true, lost: false, frames: 0, states: view.states, selected: view.selectedId, attention: false,
        yaw: 0, zoom: 1, poseKey: '', poseVal: null as Pose | null, poseStale: false, layoutVer: 0,
        dpr: Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO), cpu: 0, changed: false,
    };
    S.to = S.pose;
    const items = new Map<string, Rec>();
    let hitList: Mesh[] | null = null;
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
        if (!active()) return;
        const animating = frame(now);
        if (animating || S.dirty) S.raf = requestAnimationFrame(loop);
    }
    function kick(): void {
        if (S.raf || !active()) return;
        S.raf = requestAnimationFrame(loop);
    }
    const redraw = (): void => { S.dirty = true; kick(); };

    // ---- items
    const accentOf = (kind: string): AccentKey => (KINDS.get(kind) as { accent: AccentKey }).accent;
    const protoOf = (kind: string): Proto => kit.proto(kind, MODELS.get(kind) as Model);
    // the height of a machine's own surface around its centre, found once per kind with rays from above (a chimney at one end must not lift the pin)
    const raycast = new T.Raycaster();
    const down = new T.Vector3(0, -1, 0);
    const crowns = new Map<string, number>();
    function crownOfKind(kind: string): number {
        const known = crowns.get(kind);
        if (known !== undefined) return known;
        const fp = fpOf(kind);
        const probe = instantiate(T, protoOf(kind), { accent: accentOf(kind), theme: 'dark' });
        probe.group.updateMatrixWorld(true);
        let top = -1;
        for (const [sx, sz] of [[0, 0], [0.15, 0], [-0.15, 0], [0, 0.15], [0, -0.15]]) {
            v3.set(fp[0] * sx, 50, fp[1] * sz);
            raycast.set(v3, down);
            const hit = raycast.intersectObject(probe.group, true).find((x) => x.object.isMesh);
            if (hit) top = Math.max(top, hit.point.y);
        }
        probe.dispose();
        const crown = top > 0 ? top : fp[2] * 0.8;
        crowns.set(kind, crown);
        return crown;
    }
    const dimOf = (id: string): number => {
        // machines that need no attention are slightly muted while others need it
        const rec = items.get(id);
        return S.attention && rec && rec.level === 'ok' ? MUTE * (S.theme === 'dark' ? 0.5 : 0.62) : 0;
    };
    const paintAll = (): void => crowd.paint(S.theme, tone, dimOf);
    function stylePinOf(rec: Rec): void {
        if (rec.pin && rec.level !== 'ok') stylePin(rec.pin, { level: rec.level, count: rec.count, theme: S.theme, selected: rec.sel, pulse: !S.reduced, width: S.w });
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
                    rec.crown = crownOfKind(rec.kind);
                    rec.pin = createPin(document);
                    labels.append(rec.pin.ring, rec.pin.pin);
                }
                stylePinOf(rec);
            } else if (rec.pin) { removePin(rec.pin); rec.pin = null; rec.at = null; }
        }
        paintAll();
        redraw();
    }
    function placeRec(rec: Rec, it: PlacedItem): void {
        rec.x = it.x; rec.z = it.z; rec.rot = it.rot;
        rec.m.makeRotationY(deg(it.rot));
        rec.m.elements[12] = it.x; rec.m.elements[14] = it.z;
        rec.hit.position.set(it.x, rec.fp[2] / 2, it.z);
        rec.hit.rotation.y = deg(it.rot);
        rec.hit.updateMatrixWorld(true);
    }
    function addRec(it: PlacedItem, kind: string): Rec {
        const fp = fpOf(kind);
        const hit = new T.Mesh(new T.BoxGeometry(fp[0], fp[2], fp[1]), hitMat);
        hit.userData.itemId = it.id;
        const rec: Rec = { id: it.id, kind, x: 0, z: 0, rot: 0, fp, m: new T.Matrix4(), level: 'ok', count: 0, sel: false, hovered: false, crown: 0, pin: null, at: null, gone: false, hit };
        items.set(it.id, rec);
        hitList = null;
        return rec;
    }
    function removeRec(id: string): void {
        const rec = items.get(id);
        if (!rec) return;
        if (rec.pin) removePin(rec.pin);
        rec.hit.geometry.dispose();
        items.delete(id);
        hitList = null;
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
    // merge the machines again (only when one was added, removed or moved: a state or selection change never gets here)
    function rebuildCrowd(): void {
        crowd.build([...items.values()].map((r) => ({ id: r.id, proto: protoOf(r.kind), accent: accentOf(r.kind), x: r.x, z: r.z, rot: r.rot, fp: r.fp })));
        S.layoutVer += 1;
        S.poseStale = true; // the framing follows the machines
        hlKey = '';
    }
    function setItems(list: readonly PlacedItem[]): void {
        const seen = new Set<string>();
        let rebuilt = false;
        for (const it of list) {
            seen.add(it.id);
            const kind = resolveKind(it.kind);
            let rec = items.get(it.id);
            if (rec && rec.kind !== kind) { removeRec(it.id); rec = undefined; }
            if (!rec) { placeRec(addRec(it, kind), it); rebuilt = true; continue; }
            if (rec.x !== it.x || rec.z !== it.z || rec.rot !== it.rot) { placeRec(rec, it); rebuilt = true; }
        }
        for (const id of [...items.keys()]) if (!seen.has(id)) { removeRec(id); rebuilt = true; }
        if (rebuilt) rebuildCrowd();
        applySelection();
        applyStates();
    }

    // ---- selection and hover overlays
    // a square frame on the floor around a machine, turned with it
    function haloGeometry(rec: Rec): BufferGeometry {
        const gap = 0.12, wide = 0.18, hx = rec.fp[0] / 2 + gap, hz = rec.fp[1] / 2 + gap, ox = hx + wide, oz = hz + wide;
        const a = deg(rec.rot), c = Math.cos(a), s = Math.sin(a);
        const at = (x: number, z: number): [number, number, number] => [c * x + s * z + rec.x, 0.03, -s * x + c * z + rec.z];
        const pos: number[] = [];
        const tri = (p: [number, number, number], q: [number, number, number], r: [number, number, number]): void => {
            // keep the face pointing up whichever way the corners were given
            const up = (q[2] - p[2]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[2] - p[2]) > 0;
            pos.push(...p, ...(up ? q : r), ...(up ? r : q));
        };
        const quad = (p: [number, number], q: [number, number], r: [number, number], t: [number, number]): void => {
            tri(at(...p), at(...q), at(...r));
            tri(at(...p), at(...r), at(...t));
        };
        quad([-ox, -oz], [ox, -oz], [ox, -hz], [-ox, -hz]);
        quad([-ox, hz], [ox, hz], [ox, oz], [-ox, oz]);
        quad([-ox, -hz], [-hx, -hz], [-hx, hz], [-ox, hz]);
        quad([hx, -hz], [ox, -hz], [ox, hz], [hx, hz]);
        const g = new T.BufferGeometry();
        g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
        return g;
    }
    function applyHighlight(): void {
        const lit = [...items.values()].filter((r) => r.sel || r.hovered);
        const sel = lit.find((r) => r.sel) ?? null;
        const k = `${lit.map((r) => r.id).join(',')}|${sel ? sel.id : ''}|${S.layoutVer}`;
        if (k === hlKey) return;
        hlKey = k;
        if (hlLines) { scene.remove(hlLines); hlLines.geometry.dispose(); hlLines = null; }
        if (hlHalo) { scene.remove(hlHalo); hlHalo.geometry.dispose(); hlHalo = null; }
        if (lit.length) {
            const g = new T.BufferGeometry();
            g.setAttribute('position', new T.Float32BufferAttribute(crowd.edgePositions(lit.map((r) => r.id)), 3));
            hlLines = new T.LineSegments(g, hlMat);
            hlLines.renderOrder = 4; hlLines.frustumCulled = false;
            scene.add(hlLines);
        }
        if (sel) {
            hlHalo = new T.Mesh(haloGeometry(sel), haloMat);
            hlHalo.renderOrder = 3; hlHalo.frustumCulled = false;
            scene.add(hlHalo);
        }
        redraw();
    }
    function applySelection(): void {
        for (const rec of items.values()) { const on = S.selected === rec.id; if (rec.sel !== on) { rec.sel = on; stylePinOf(rec); } }
        applyHighlight();
    }

    // ---- camera. The pose that frames a box: its corners are projected through the real camera, the distance is searched so they all fit
    // with a margin, and the target is shifted until the projected box is centred. `wide` tells that the picture's width is what limits the size.
    const fwd = new T.Vector3(), rgt = new T.Vector3(), cup = new T.Vector3(), cam = new T.Vector3(), rel = new T.Vector3();
    function fitBox(box: Box, az: number, el: number, margin: number, aim: number): { pose: Pose; wide: boolean } {
        const corners: Vector3[] = [];
        for (const x of [box.x0, box.x1]) for (const y of [0, box.h]) for (const z of [box.z0, box.z1]) corners.push(new T.Vector3(x, y, z));
        fwd.set(-Math.sin(az) * Math.cos(el), -Math.sin(el), -Math.cos(az) * Math.cos(el));
        rgt.crossVectors(fwd, new T.Vector3(0, 1, 0)).normalize();
        cup.crossVectors(rgt, fwd);
        const t = new T.Vector3((box.x0 + box.x1) / 2, box.h * aim, (box.z0 + box.z1) / 2);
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
                if (Math.max(Math.abs(x0), Math.abs(x1), Math.abs(y0), Math.abs(y1)) > margin) lo = r; else hi = r;
            }
            r = hi;
            const [x0, x1, y0, y1] = bounds(r);
            t.addScaledVector(rgt, ((x0 + x1) / 2) * r * tanH * S.aspect).addScaledVector(cup, ((y0 + y1) / 2) * r * tanH);
        }
        const [x0, x1, y0, y1] = bounds(r);
        return { pose: { x: t.x, y: t.y, z: t.z, az, el, r }, wide: x1 - x0 >= y1 - y0 };
    }
    // the machines with some room around them: what a picture is framed on when the room is mostly empty (or the picture too narrow for it).
    // The box is never smaller than half the room in each direction (one small machine must not fill the canvas), and it is taller than the
    // machines so that the badges above them stay in the picture.
    function contentBox(room: Box): Box | null {
        if (!items.size) return null;
        let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, h = 0;
        for (const r of items.values()) {
            const [ax0, az0, ax1, az1] = aabb({ id: r.id, kind: r.kind, x: r.x, z: r.z, rot: r.rot });
            x0 = Math.min(x0, ax0); x1 = Math.max(x1, ax1); z0 = Math.min(z0, az0); z1 = Math.max(z1, az1); h = Math.max(h, r.fp[2]);
        }
        const pad = 1;
        // widen [lo, hi] to at least `min` around its centre, then slide it into [rlo, rhi]
        const span = (lo: number, hi: number, min: number, rlo: number, rhi: number): [number, number] => {
            const len = Math.min(rhi - rlo, Math.max(hi - lo, min));
            const a = Math.max(rlo, Math.min(rhi - len, (lo + hi) / 2 - len / 2));
            return [a, a + len];
        };
        const [bx0, bx1] = span(x0 - pad, x1 + pad, (room.x1 - room.x0) / 2, room.x0, room.x1);
        const [bz0, bz1] = span(z0 - pad, z1 + pad, (room.z1 - room.z0) / 2, room.z0, room.z1);
        return { x0: bx0, x1: bx1, z0: bz0, z1: bz1, h: h + 1.5 };
    }
    // the fixed three-quarter view turned by `yaw` and zoomed by `zoom`
    function poseNow(): Pose {
        const W = S.room ? S.room.w : 14, D = S.room ? S.room.d : 8, H = Math.max(S.room ? S.room.h : 0, 3);
        const k = `${W}|${D}|${H}|${S.aspect.toFixed(3)}|${S.yaw}|${S.zoom}|${S.layoutVer}`;
        if (k === S.poseKey && S.poseVal) return S.poseVal;
        const room: Box = { x0: -W / 2, x1: W / 2, z0: -D / 2, z1: D / 2, h: H };
        const az = deg(BASE_AZ + S.yaw), el = deg(BASE_EL);
        // frame the machines instead of the whole room when the picture is narrow for the room (a phone would show tiny machines in a wide strip)
        // or when that brings the camera clearly closer (a few machines in a big room); a full room keeps the whole-room framing.
        // The choice is made at the resting angle, not at the current one: decided per angle it flipped during a turn and the picture jumped.
        let box = room;
        const content = contentBox(room);
        if (content) {
            const az0 = deg(BASE_AZ), whole = fitBox(room, az0, el, 0.93, 0.4);
            if (whole.wide || fitBox(content, az0, el, 0.93, 0.4).pose.r < whole.pose.r * 0.9) box = content;
        }
        const p = fitBox(box, az, el, 0.93, 0.4).pose;
        p.r *= S.zoom;
        S.poseKey = k; S.poseVal = p;
        return p;
    }
    // turning and zooming only note the wish; the pose is worked out once per frame, however many pointer events came in
    function flushPose(): void {
        if (!S.poseStale) return;
        S.poseStale = false;
        S.pose = S.to = poseNow(); S.moveAt = -1;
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
        flushPose();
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
        crowd.edgeMat.color.set(L.edge[0]); crowd.edgeMat.opacity = L.edge[1];
        crowd.shadowMat.opacity = L.shadow;
        hlMat.color.set(L.accent); haloMat.color.set(L.accent);
        if (S.room) { S.room.setTheme(name); for (const em of S.room.edgeMats) { em.color.set(L.edge[0]); em.opacity = L.edge[1]; } applyLamps(); }
        for (const rec of items.values()) stylePinOf(rec);
        paintAll();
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
        if (S.room) { S.pose = S.to = poseNow(); S.moveAt = -1; S.poseStale = false; }
        for (const rec of items.values()) stylePinOf(rec); // the badges are smaller on a narrow picture
        redraw();
    }

    // ---- the pins follow their machines
    function projectLabels(): void {
        const list: { rec: Rec; probe: PinProbe; gone: boolean; ring: string }[] = [];
        for (const rec of items.values()) {
            if (!rec.pin) continue;
            const m = rec.m;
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
        list.forEach((p, i) => {
            p.rec.at = pick[i]; p.rec.gone = p.gone;
            placePin(p.rec.pin as PinEls, { probe: p.probe, spot: pick[i], ringMatrix: p.ring, gone: p.gone }, S.w);
        });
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
    const pointAt = (e: { clientX: number; clientY: number }): { x: number; y: number; w: number; h: number } => {
        const r = canvas.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width || 1, h: r.height || 1 };
    };
    function pickItem(e: { clientX: number; clientY: number }): Rec | null {
        const p = pointAt(e);
        ndc.set((p.x / p.w) * 2 - 1, -(p.y / p.h) * 2 + 1);
        raycaster.setFromCamera(ndc, camera);
        if (!hitList) hitList = [...items.values()].map((r) => r.hit);
        const hs = raycaster.intersectObjects(hitList, false);
        return hs.length ? items.get(hs[0].object.userData.itemId as string) ?? null : null;
    }
    // a pin (badge, stem, dot) counts as its own machine, whatever stands behind it
    function pinAt(e: { clientX: number; clientY: number }): Rec | null {
        const p = pointAt(e);
        let best: Rec | null = null, bestReach = 0;
        for (const rec of items.values()) {
            if (!rec.pin || !rec.at || rec.gone) continue;
            const reach = pinReach(p.x, p.y, rec.at, S.w);
            if (reach <= 0 && (!best || reach < bestReach)) { best = rec; bestReach = reach; }
        }
        return best;
    }
    const targetAt = (e: { clientX: number; clientY: number }): Rec | null => pinAt(e) ?? pickItem(e);
    const P = new Map<number, { x: number; y: number }>();
    type Drag = { kind: 'turn'; x0: number; y0: number; y: number; moved: boolean } | { kind: 'pinch'; d0: number; z0: number };
    let drag: Drag | null = null;
    let hoverRaf = 0, hx = 0, hy = 0;
    function setYawZoom(yaw: number, zoom: number): void {
        S.yaw = Math.max(-YAW_LIMIT, Math.min(YAW_LIMIT, yaw));
        S.zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, zoom));
        if (Math.abs(S.yaw) < 0.01) S.yaw = 0;
        if (Math.abs(S.zoom - 1) < 0.005) S.zoom = 1;
        S.poseStale = true;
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
                if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < TAP_SLOP) return;
                drag.moved = true;
                setYawZoom(drag.y + (e.clientX - drag.x0) * 0.22, S.zoom);
            }
            return;
        }
        if (hoverRaf || e.pointerType === 'touch') return;
        hoverRaf = requestAnimationFrame(() => {
            hoverRaf = 0;
            if (my.disposed) return;
            const rec = targetAt({ clientX: hx, clientY: hy });
            for (const r of items.values()) r.hovered = r === rec;
            canvas.style.cursor = rec ? 'pointer' : '';
            applyHighlight();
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
        if (!d.moved) { const rec = targetAt(e); deps.onSelect?.(rec ? rec.id : null); }
    }
    // a cancelled pointer (the browser took a vertical swipe for page scroll) selects nothing
    function onCancel(e: PointerEvent): void {
        P.delete(e.pointerId);
        drag = null;
    }
    function onLeave(): void {
        if (drag) return;
        for (const r of items.values()) r.hovered = false;
        canvas.style.cursor = '';
        applyHighlight();
    }
    // the page keeps its wheel: only ctrl+wheel (what a trackpad pinch sends) zooms the model, and it never zooms the page instead
    function onWheel(e: WheelEvent): void {
        if (!e.ctrlKey) return;
        e.preventDefault();
        if ((e.deltaY < 0 && S.zoom <= ZOOM_MIN) || (e.deltaY > 0 && S.zoom >= ZOOM_MAX)) return;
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

    // `releaseContext` is false when the caller still owns the context (the first state failed and mount.ts cleans up)
    function teardown(releaseContext: boolean): void {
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
        for (const id of [...items.keys()]) removeRec(id);
        if (hlLines) hlLines.geometry.dispose();
        if (hlHalo) hlHalo.geometry.dispose();
        if (S.room) { scene.remove(S.room.group); S.room.dispose(); S.room = null; }
        crowd.dispose();
        hitMat.dispose(); hlMat.dispose(); haloMat.dispose(); shadowTex.dispose();
        kit.disposeAll();
        canvas.remove(); labels.remove();
        if (releaseContext) {
            renderer.dispose();
            if (!S.lost && deps.gl) renderer.forceContextLoss();
        }
    }

    // ---- the public handle
    const handle: RoomHandle = {
        update(next) {
            if (my.disposed) return;
            if (next.theme !== undefined && next.theme !== S.theme) applyTheme(next.theme);
            if (next.reducedMotion !== undefined && next.reducedMotion !== S.reduced) {
                S.reduced = next.reducedMotion;
                if (S.reduced) { flushPose(); S.pose = S.to = poseNow(); S.moveAt = -1; }
                for (const rec of items.values()) stylePinOf(rec);
            }
            if (next.room !== undefined && (!roomSpec || next.room.style !== roomSpec.style || next.room.w !== roomSpec.w || next.room.d !== roomSpec.d)) setRoomNow(next.room);
            if (next.states !== undefined) S.states = next.states;
            if (next.selectedId !== undefined) S.selected = next.selectedId;
            if (next.items !== undefined) setItems(next.items);
            else {
                if (next.states !== undefined) applyStates();
                if (next.selectedId !== undefined) applySelection();
            }
        },
        resetView() {
            if (my.disposed) return;
            flushPose();
            S.yaw = 0; S.zoom = 1;
            syncChanged();
            moveTo(poseNow());
        },
        stats(): RoomStats {
            return { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, frames: S.frames, items: items.size, pixelRatio: S.dpr };
        },
        dispose: () => teardown(true),
    };

    // first state: the same steps as an update, in the order that needs the least rework
    try {
        resize();
        applyTheme(S.theme);
        setRoomNow(view.room);
        setItems(view.items);
    } catch (error) {
        teardown(false);
        throw error;
    }
    return handle;
}
