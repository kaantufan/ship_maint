// Room shells: floor with a metre grid, single-sided walls (they vanish when the camera goes behind them), ribs, gratings, ladder, railings,
// floor markings and lighting for each room style. Built with the same kit as the machines, so both themes, edges and instancing come for free.
import type { Kit } from './kit';
import { disposeProto, instantiate, type Builder, type InstSpec, type Role } from './kit';
import { templateOf, type RoomStyle } from './templates';
import type { BufferGeometry, Group, LineBasicMaterial, Three, Theme } from './three-types';

/** The room a layout asks for: a style at a size (metres). Wall height, walls and floor come from the style. */
export interface RoomSpec {
    readonly style: RoomStyle;
    readonly w: number;
    readonly d: number;
}

export interface Room {
    group: Group;
    ceiling: Group | null;
    edgeMats: LineBasicMaterial[];
    /** warm lamp positions [x, y, z] for the point lights */
    lamps: [number, number, number][];
    w: number;
    d: number;
    h: number;
    style: RoomStyle;
    setTheme(name: Theme): void;
    dispose(): void;
}

function floorTexture(T: Three, kind: 'plate' | 'concrete', theme: Theme, W: number, D: number) {
    const s = 256;
    const c = document.createElement('canvas');
    c.width = s; c.height = s;
    const g = c.getContext('2d') as CanvasRenderingContext2D;
    const dark = theme === 'dark';
    const bg = kind === 'concrete' ? (dark ? '#1d232a' : '#e8ebee') : (dark ? '#171c23' : '#e4e9ef');
    const ink = dark ? '160,176,196' : '60,80,105';
    g.fillStyle = bg; g.fillRect(0, 0, s, s);
    g.lineWidth = 1;
    for (let i = 0; i <= s; i += 64) {
        g.strokeStyle = `rgba(${ink},${i % 128 === 0 ? 0.17 : 0.09})`;
        g.beginPath(); g.moveTo(i, 0); g.lineTo(i, s); g.stroke();
        g.beginPath(); g.moveTo(0, i); g.lineTo(s, i); g.stroke();
    }
    if (kind === 'concrete') {
        let seed = 7; // a fixed generator: the same floor every time
        for (let i = 0; i < 70; i += 1) { seed = (seed * 16807) % 2147483647; const x = seed % s; seed = (seed * 16807) % 2147483647; const y = seed % s; g.fillStyle = `rgba(${ink},0.07)`; g.fillRect(x, y, 2, 2); }
    } else {
        g.strokeStyle = `rgba(${ink},0.12)`;
        g.strokeRect(32.5, 32.5, 192, 192);
    }
    g.strokeStyle = `rgba(${ink},0.3)`; g.lineWidth = 3; g.strokeRect(1.5, 1.5, s - 3, s - 3);
    const t = new T.CanvasTexture(c);
    t.colorSpace = T.SRGBColorSpace;
    t.wrapS = T.RepeatWrapping; t.wrapT = T.RepeatWrapping;
    t.anisotropy = 4;
    t.repeat.set(W / 2, D / 2);
    return t;
}

// rails and instanced rungs; ry 0 = rungs run along x, 90 = along z
function ladder(b: Builder, x: number, z: number, h: number, ry: number): void {
    const along = ry ? [0, 1] : [1, 0];
    for (const k of [-0.22, 0.22]) b.cyl('y', 0.025, h, 'steel', x + along[0] * k, h / 2, z + along[1] * k, { seg: 8 });
    const rungs: InstSpec[] = [];
    for (let y = 0.3; y < h - 0.2; y += 0.3) rungs.push(ry ? { x, y, z, rx: 90 } : { x, y, z, rz: 90 });
    b.inst(b.cylShape(0.016, 0.44, 6), 'steel', rungs);
}

function grating(b: Builder, x: number, z: number, w: number, d: number): void {
    b.slab(w, 0.04, d, 'grating', x, 0, z, { c: 0.005 });
    const bars: InstSpec[] = [];
    const n = Math.floor(w / 0.14);
    for (let i = 0; i < n; i += 1) bars.push({ x: x - w / 2 + 0.07 + i * 0.14, y: 0.04, z });
    b.inst(b.boxShape(0.022, 0.014, d - 0.04, 0.003), 'steel', bars);
}

function railing(b: Builder, x0: number, x1: number, z: number, role: Role = 'galv'): void {
    const n = Math.max(2, Math.round((x1 - x0) / 1.3));
    b.box(x1 - x0, 0.05, 0.05, role, (x0 + x1) / 2, 1.0, z, { c: 0.01 });
    b.box(x1 - x0, 0.03, 0.03, role, (x0 + x1) / 2, 0.55, z, { c: 0.006 });
    const posts: InstSpec[] = [];
    for (let i = 0; i <= n; i += 1) posts.push({ x: x0 + ((x1 - x0) * i) / n, y: 0.5, z });
    b.inst(b.boxShape(0.05, 1.0, 0.05, 0.008), role, posts);
}

function taped(b: Builder, x0: number, z0: number, x1: number, z1: number): void {
    const t = 0.1;
    for (const [x, z, w, d] of [[(x0 + x1) / 2, z0, x1 - x0, t], [(x0 + x1) / 2, z1, x1 - x0, t], [x0, (z0 + z1) / 2, t, z1 - z0], [x1, (z0 + z1) / 2, t, z1 - z0]]) b.slab(w, 0.012, d, 'tape', x, 0, z, { c: 0.002 });
}

export function buildRoom(T: Three, kit: Kit, spec: RoomSpec, theme: Theme): Room {
    const t = templateOf(spec.style);
    const W = spec.w, D = spec.d, H = t.h;
    const hx = W / 2, hz = D / 2;
    const b = kit.newBuilder('room');
    const c = kit.newBuilder('ceiling');
    const has = (s: 'back' | 'left' | 'right'): boolean => t.walls.includes(s);

    if (H > 0) {
        if (has('back')) b.panel(W, H, 'wall', 0, H / 2, -hz, {});
        if (has('left')) b.panel(D, H, 'wall', -hx, H / 2, 0, { ry: 90 });
        if (has('right')) b.panel(D, H, 'wall', hx, H / 2, 0, { ry: -90 });
        if (has('back')) b.slab(W, 0.12, 0.08, 'rib', 0, 0, -hz + 0.04, { c: 0.01 });
        if (has('left')) b.slab(0.08, 0.12, D, 'rib', -hx + 0.04, 0, 0, { c: 0.01 });
        if (has('right')) b.slab(0.08, 0.12, D, 'rib', hx - 0.04, 0, 0, { c: 0.01 });
    }

    const lamps: [number, number, number][] = [];
    if (t.id === 'machinery') {
        for (let x = -hx + 1.0; x <= hx - 0.8; x += 1.7) b.slab(0.2, H - 0.3, 0.3, 'rib', x, 0.12, -hz + 0.15, { c: 0.03 });
        for (const y of [1.3, 3.0]) b.slab(W - 0.4, 0.14, 0.2, 'rib', 0, y, -hz + 0.2, { c: 0.03 });
        for (const z of [-2, 0, 2]) for (const s of [-1, 1]) b.slab(0.2, H - 0.3, 0.3, 'rib', s * (hx - 0.12), 0.12, z, { c: 0.03 });
        grating(b, 0, hz - 0.35, W - 1.0, 0.5);
        railing(b, -hx + 0.5, hx - 0.5, hz - 0.05);
        ladder(b, -hx + 0.14, 0.9, H - 0.5, 90);
        for (let x = -hx + 1.0; x <= hx - 0.8; x += 2.6) c.slab(0.22, 0.3, D, 'rib', x, H - 0.4, 0, { c: 0.03 });
        for (const x of [-hx * 0.55, 0, hx * 0.45]) { c.slab(1.6, 0.08, 0.3, 'lamp', x, H - 0.55, 1.0, { c: 0.02 }); lamps.push([x, H - 0.7, 1.0]); }
    } else if (t.id === 'utility') {
        b.slab(W - 0.2, 1.1, 0.04, 'rib', 0, 0.12, -hz + 0.04, { c: 0.01 });
        for (let x = -hx + 1.5; x <= hx - 1; x += 3.5) b.slab(0.3, H - 0.2, 0.18, 'rib', x, 0.1, -hz + 0.12, { c: 0.02 });
        b.cyl('x', 0.07, W - 0.8, 'blue', 0, 2.7, -hz + 0.45, { seg: 12 });
        b.cyl('x', 0.07, W - 0.8, 'red', 0, 2.45, -hz + 0.45, { seg: 12 });
        b.cyl('x', 0.05, W - 0.8, 'steel', 0, 2.2, -hz + 0.45, { seg: 10 });
        for (let x = -hx + 1.0; x <= hx - 0.8; x += 2.0) b.slab(0.05, 0.7, 0.05, 'galv', x, 2.0, -hz + 0.45, { c: 0.008 });
        b.slab(W - 0.8, 0.04, 0.3, 'galv', 0, 3.05, -hz + 0.3, { c: 0.005 });
        b.slab(0.06, 2.1, 1.0, 'galv', hx - 0.05, 0, -hz + 1.1, { c: 0.01 });
        b.slab(0.1, 0.06, 0.2, 'steel', hx - 0.1, 1.0, -hz + 1.5, { c: 0.01 });
        grating(b, 0, hz - 0.35, W - 1.0, 0.5);
        railing(b, -hx + 0.5, hx - 0.5, hz - 0.05, 'yellow');
        ladder(b, hx - 0.14, hz - 1.2, H - 0.5, 90);
        c.slab(W - 0.6, 0.4, 0.7, 'galv', 0, H - 0.7, -hz + 1.3, { c: 0.02 });
        c.cyl('x', 0.05, W - 0.6, 'red', 0, H - 0.3, 0.8, { seg: 8 });
        for (const x of [-hx * 0.6, -hx * 0.2, hx * 0.2, hx * 0.6]) { c.slab(1.3, 0.07, 0.2, 'lamp', x, H - 0.45, 0.2, { c: 0.01 }); lamps.push([x, H - 0.6, 0.2]); }
    } else if (t.id === 'nacelle') {
        for (let x = -hx + 0.8; x <= hx - 0.6; x += 1.6) {
            b.slab(0.16, H - 0.3, 0.22, 'rib', x, 0.12, -hz + 0.11, { c: 0.02 });
            for (const s of [-1, 1]) if (Math.abs(x) < hx - 1) b.slab(0.22, H - 0.3, 0.16, 'rib', x, 0.12, s * (hz - 0.08), { c: 0.02 });
        }
        b.slab(0.06, 0.03, 1.2, 'yellow', -hx + 0.8, 0.005, 1.1, { c: 0.004 });
        taped(b, -hx + 0.6, 0.5, -hx + 1.7, 1.7);
        b.slab(1.0, 0.02, 1.0, 'dark', -hx + 1.15, 0, 1.1, { c: 0.004 });
        ladder(b, -hx + 0.14, -1.2, H - 0.7, 90);
        for (let x = -hx + 0.8; x <= hx - 0.6; x += 1.6) c.slab(0.16, 0.18, D - 0.3, 'rib', x, H - 0.25, 0, { c: 0.02 });
        for (const x of [-hx * 0.4, hx * 0.35]) { c.slab(1.4, 0.06, 0.16, 'lamp', x, H - 0.4, 0, { c: 0.01 }); lamps.push([x, H - 0.55, 0]); }
    } else if (t.id === 'workshop') {
        b.slab(4.4, 3.5, 0.08, 'galv', -3, 0, -hz + 0.06, { c: 0.01 });
        const slats: InstSpec[] = [];
        for (let i = 0; i < 16; i += 1) slats.push({ x: -3, y: 0.15 + i * 0.21, z: -hz + 0.12 });
        b.inst(b.boxShape(4.2, 0.03, 0.03, 0.004), 'steel', slats);
        b.slab(4.6, 0.12, 0.14, 'yellow', -3, 3.5, -hz + 0.09, { c: 0.01 });
        for (let z = -hz + 1.2; z <= hz - 1.2; z += 2.2) b.slab(0.04, 1.0, 1.2, 'glass', -hx + 0.05, 2.6, z, { c: 0.004 });
        taped(b, -5.2, -3.4, 1.8, 3.0);
        taped(b, 2.4, 0.6, 7.0, 3.8);
        railing(b, -hx + 0.5, hx - 0.5, hz - 0.05, 'yellow');
        for (const z of [-3.2, 3.2]) c.slab(W - 0.6, 0.3, 0.2, 'yellow', 0, H - 0.8, z, { c: 0.02 });
        for (const x of [-hx * 0.55, 0, hx * 0.5]) { c.cyl('y', 0.3, 0.1, 'lamp', x, H - 0.7, 0.4, { seg: 14 }); c.cyl('y', 0.02, 0.5, 'steel', x, H - 0.45, 0.4, { seg: 6 }); lamps.push([x, H - 0.85, 0.4]); }
    } else {
        taped(b, -hx + 0.4, -hz + 0.4, hx - 0.4, hz - 0.4);
    }

    const proto = b.finish(true);
    const room = instantiate(T, proto, { accent: 'slate', theme });
    const cproto = c.hasShapes() ? c.finish(true) : null;
    const ceil = cproto ? instantiate(T, cproto, { accent: 'slate', theme }) : null;

    // floor slab with a textured top and plain sides
    const group = new T.Group();
    group.name = `room:${t.id}`;
    const fw = W + 0.8, fd = D + 0.8;
    const topMat = new T.MeshStandardMaterial({ roughness: 0.75, metalness: 0.15 });
    const sideMat = new T.MeshStandardMaterial({ roughness: 0.8, metalness: 0.2, flatShading: true });
    const floorGeo: BufferGeometry = new T.BoxGeometry(fw, 0.25, fd);
    const floor = new T.Mesh(floorGeo, [sideMat, sideMat, topMat, sideMat, sideMat, sideMat]);
    floor.position.set(0, -0.125, 0);
    floor.name = 'floor';
    group.add(floor, room.group);
    if (ceil) group.add(ceil.group);
    const textures = new Map<Theme, ReturnType<typeof floorTexture>>();
    const setTheme = (name: Theme): void => {
        let tex = textures.get(name);
        if (!tex) { tex = floorTexture(T, t.floor, name, fw, fd); textures.set(name, tex); }
        topMat.map = tex;
        topMat.needsUpdate = true;
        sideMat.color.set(name === 'light' ? '#aab4c1' : '#252c36');
        room.setTheme(name);
        if (ceil) ceil.setTheme(name);
    };
    setTheme(theme);
    return {
        group, ceiling: ceil ? ceil.group : null, edgeMats: [room.edgeMat, ...(ceil ? [ceil.edgeMat] : [])], lamps, w: W, d: D, h: H, style: t.id, setTheme,
        dispose() {
            disposeProto(proto); if (cproto) disposeProto(cproto);
            room.dispose(); if (ceil) ceil.dispose();
            floorGeo.dispose(); topMat.dispose(); sideMat.dispose();
            for (const x of textures.values()) x.dispose();
        },
    };
}

export type { RoomStyle };
