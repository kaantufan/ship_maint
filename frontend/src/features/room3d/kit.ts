// Shared kit for the 3D machines: materials, geometry helpers, instancing, pipes, flanges, bolts, nameplates, and the step that turns
// one builder run into a cached "prototype" (one merged geometry per material class, one merged edge set, instanced small parts).
// THREE is passed in by the caller (mount.ts is the only module that loads the library), so this file never imports it at runtime.
//
// How a kind is built: models/<kind>.ts exports build(b), which calls b.box / b.cyl / b.tor / b.lathe / b.pipe ... with a material ROLE
// ('paint' takes the item's accent colour). Nothing is a THREE.Mesh yet: every shape is baked into plain position arrays, merged per
// role at the end, so a whole machine costs a handful of draw calls and many items stay cheap.
// Small repeated parts (bolts, fins, grille bars, plates, rungs, lamps) go through b.inst() and become THREE.InstancedMesh.
import type { Three, Theme, BufferGeometry, Color, Euler, Group, LineBasicMaterial, Matrix4, MeshBasicMaterial, MeshStandardMaterial, Quaternion, Vector3 } from './three-types';
import { ACCENTS, type AccentKey } from './registry';

const rad = (d: number): number => (d * Math.PI) / 180;

type Vec = readonly [number, number, number];

// role -> [dark look, light look, roughness, metalness]. 'paint' is replaced by the body colour of each item.
// No role is red, amber or green on purpose: those colours mean overdue, due soon and fine.
const ROLE_TABLE = {
    steel: ['#98a6b6', '#cbd4df', 0.38, 0.6],
    galv: ['#7d8b9a', '#b4bfcc', 0.5, 0.5],
    graphite: ['#303843', '#566274', 0.55, 0.35],
    dark: ['#1f252d', '#3d4756', 0.6, 0.3],
    rubber: ['#15191e', '#2b323c', 0.85, 0.05],
    glass: ['#a9c3d6', '#bcd3e4', 0.15, 0.1],
    yellow: ['#a8a395', '#d4cfc1', 0.5, 0.2],
    brass: ['#8f7d58', '#c0a266', 0.35, 0.65],
    copper: ['#9a6a45', '#c58a5a', 0.35, 0.7],
    red: ['#79808c', '#aab2be', 0.5, 0.3],
    blue: ['#4f6f8a', '#7fa0bd', 0.45, 0.5],
    cable: ['#222a33', '#475262', 0.7, 0.1],
    insul: ['#b9b2a2', '#e3ddcf', 0.8, 0.05],
    ceramic: ['#6e6560', '#b0a59d', 0.3, 0.1],
    concrete: ['#4b5058', '#9ca3ad', 0.9, 0],
    paint: ['#51667e', '#8aa0bb', 0.46, 0.35],
    wall: ['#1f252d', '#d3dae3', 0.8, 0.15],
    rib: ['#323d4b', '#bcc6d2', 0.7, 0.25],
    grating: ['#2a313b', '#8f9bab', 0.6, 0.4],
    tape: ['#8e8a7e', '#cfcabb', 0.7, 0.05],
    lamp: ['#ffe0a8', '#fff2d6', 1, 0],
    led: ['#ffffff', '#ffffff', 1, 0],
} as const satisfies Record<string, readonly [string, string, number, number]>;

export type Role = keyof typeof ROLE_TABLE;

type MatClass = 'metal' | 'semi' | 'matte';

// What the scene draws is merged per CLASS of material (three instead of one per role): the role colours live in a vertex colour attribute.
// Glass, lamps and indicator lights keep their own materials.
const CLASS_OF: Partial<Record<Role, MatClass>> = {
    steel: 'metal', galv: 'metal', brass: 'metal', copper: 'metal', blue: 'metal', grating: 'metal',
    paint: 'semi', red: 'semi', yellow: 'semi', tape: 'semi', ceramic: 'semi',
    graphite: 'matte', dark: 'matte', rubber: 'matte', cable: 'matte', insul: 'matte', concrete: 'matte', wall: 'matte', rib: 'matte',
};
const CLASS_PBR: Record<MatClass, readonly [number, number]> = { metal: [0.4, 0.55], semi: [0.46, 0.3], matte: [0.65, 0.15] };

type Tri = number[];

// orient outward for shapes that are convex around `centre` (all the primitives here are)
function pushTri(out: Tri, a: Vec, b: Vec, c: Vec, centre: Vec): void {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const cx = (a[0] + b[0] + c[0]) / 3 - centre[0], cy = (a[1] + b[1] + c[1]) / 3 - centre[1], cz = (a[2] + b[2] + c[2]) / 3 - centre[2];
    if (nx * cx + ny * cy + nz * cz < 0) out.push(a[0], a[1], a[2], c[0], c[1], c[2], b[0], b[1], b[2]);
    else out.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
}
const ZERO: Vec = [0, 0, 0];

/** Box with all twelve edges chamfered, so every edge catches the light like a technical illustration. */
export function chamferBox(w: number, h: number, d: number, c: number): Tri {
    const out: Tri = [];
    const cc = Math.max(0.002, Math.min(c, Math.min(w, h, d) * 0.48));
    const hx = w / 2, hy = h / 2, hz = d / 2, ix = hx - cc, iy = hy - cc, iz = hz - cc;
    const P = (sx: number, sy: number, sz: number, k: 'x' | 'y' | 'z'): Vec => (k === 'x' ? [sx * hx, sy * iy, sz * iz] : k === 'y' ? [sx * ix, sy * hy, sz * iz] : [sx * ix, sy * iy, sz * hz]);
    const quad = (a: Vec, b: Vec, c2: Vec, d2: Vec): void => { pushTri(out, a, b, c2, ZERO); pushTri(out, a, c2, d2, ZERO); };
    for (const s of [-1, 1]) {
        quad(P(s, -1, -1, 'x'), P(s, 1, -1, 'x'), P(s, 1, 1, 'x'), P(s, -1, 1, 'x'));
        quad(P(-1, s, -1, 'y'), P(1, s, -1, 'y'), P(1, s, 1, 'y'), P(-1, s, 1, 'y'));
        quad(P(-1, -1, s, 'z'), P(1, -1, s, 'z'), P(1, 1, s, 'z'), P(-1, 1, s, 'z'));
        for (const t of [-1, 1]) {
            quad(P(-1, s, t, 'y'), P(1, s, t, 'y'), P(1, s, t, 'z'), P(-1, s, t, 'z'));
            quad(P(s, -1, t, 'x'), P(s, 1, t, 'x'), P(s, 1, t, 'z'), P(s, -1, t, 'z'));
            quad(P(s, t, -1, 'x'), P(s, t, 1, 'x'), P(s, t, 1, 'y'), P(s, t, -1, 'y'));
            pushTri(out, P(s, t, -1, 'x'), P(s, t, -1, 'y'), P(s, t, -1, 'z'), ZERO);
            pushTri(out, P(s, t, 1, 'x'), P(s, t, 1, 'y'), P(s, t, 1, 'z'), ZERO);
        }
    }
    return out;
}

/** Cylinder along +y, radius r0 at the bottom, r1 at the top, centred on the origin. */
export function cylinder(r0: number, r1: number, len: number, seg: number, caps: boolean): Tri {
    const out: Tri = [];
    const y0 = -len / 2, y1 = len / 2;
    for (let i = 0; i < seg; i += 1) {
        const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
        const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
        const p0: Vec = [r0 * c0, y0, r0 * s0], p1: Vec = [r0 * c1, y0, r0 * s1], q0: Vec = [r1 * c0, y1, r1 * s0], q1: Vec = [r1 * c1, y1, r1 * s1];
        pushTri(out, p0, p1, q1, ZERO); pushTri(out, p0, q1, q0, ZERO);
        if (caps) {
            if (r0 > 0) pushTri(out, [0, y0, 0], p1, p0, ZERO);
            if (r1 > 0) pushTri(out, [0, y1, 0], q0, q1, ZERO);
        }
    }
    return out;
}

/** Rotation of the machine about its own vertical axis etc., in degrees: y first, then x, then z. */
export interface Xf { ry?: number; rx?: number; rz?: number }
export interface BoxOpts extends Xf { c?: number }
export interface CylOpts extends Xf { seg?: number; r2?: number; open?: boolean }
export interface TorOpts extends Xf { seg?: number; tube?: number }
export interface SphOpts extends Xf { seg?: number; sx?: number; sy?: number; sz?: number }
export interface LatheOpts extends Xf { seg?: number; axis?: Axis }
export interface PipeOpts { seg?: number; flange?: boolean; flangeRole?: Role }
export interface InstSpec extends Xf { x: number; y: number; z: number; s?: number; sx?: number; sy?: number; sz?: number }
export type Axis = 'x' | 'y' | 'z';
type Point = readonly [number, number, number];

export interface FlatPart { key: string; classed: boolean; ranges: { role: Role; start: number; count: number }[]; geo: BufferGeometry }
export interface InstPart { role: Role; geo: BufferGeometry; mats: Float32Array; count: number; colors: string[] | null }

/** One baked machine: geometry shared by every placed copy of the kind. */
export interface Proto {
    id: string;
    flat: FlatPart[];
    inst: InstPart[];
    edges: BufferGeometry;
    /** footprint [width (x), depth (z), height (y)] in metres, measured on the merged shapes */
    fp: [number, number, number];
    tris: number;
}

export class Builder {
    private readonly T: Three;
    private readonly roles = new Map<Role, number[]>();
    private readonly insts: { role: Role; geo: InstPart['geo']; mats: number[]; colors: string[] | null }[] = [];
    private readonly bolts: number[] = [];
    // scratch objects, reused by every call
    private readonly M4: Matrix4;
    private readonly Q: Quaternion;
    private readonly E: Euler;
    private readonly V3: Vector3;
    private readonly V3b: Vector3;
    private readonly ONE: Vector3;

    constructor(THREE: Three, readonly id: string) {
        this.T = THREE;
        this.M4 = new THREE.Matrix4();
        this.Q = new THREE.Quaternion();
        this.E = new THREE.Euler();
        this.V3 = new THREE.Vector3();
        this.V3b = new THREE.Vector3();
        this.ONE = new THREE.Vector3(1, 1, 1);
    }

    private arr(role: Role): number[] {
        let a = this.roles.get(role);
        if (!a) { a = []; this.roles.set(role, a); }
        return a;
    }

    private axisFn(axis: Axis): ((m: Matrix4) => void) | null {
        const T = this.T;
        if (axis === 'x') return (m) => { m.multiply(new T.Matrix4().makeRotationZ(-Math.PI / 2)); };
        if (axis === 'z') return (m) => { m.multiply(new T.Matrix4().makeRotationX(Math.PI / 2)); };
        return null;
    }

    private torusAxisFn(axis: Axis): ((m: Matrix4) => void) | null {
        const T = this.T;
        if (axis === 'x') return (m) => { m.multiply(new T.Matrix4().makeRotationY(Math.PI / 2)); };
        if (axis === 'y') return (m) => { m.multiply(new T.Matrix4().makeRotationX(Math.PI / 2)); };
        return null;
    }

    /** x,y,z, then rotations in degrees (about y, x, z in that order) */
    private xf(x: number, y: number, z: number, o?: Xf | null, axisFn?: ((m: Matrix4) => void) | null): Matrix4 {
        this.M4.identity();
        if (o && (o.ry || o.rx || o.rz)) { this.E.set(rad(o.rx || 0), rad(o.ry || 0), rad(o.rz || 0), 'YXZ'); this.Q.setFromEuler(this.E); } else this.Q.identity();
        this.M4.compose(this.V3.set(x, y, z), this.Q, this.ONE);
        if (axisFn) axisFn(this.M4);
        return this.M4;
    }

    private bake(role: Role, tris: ArrayLike<number>, m: Matrix4): void {
        const out = this.arr(role), e = m.elements;
        for (let i = 0; i < tris.length; i += 3) {
            const x = tris[i], y = tris[i + 1], z = tris[i + 2];
            out.push(e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]);
        }
    }

    /** anything drawn yet (shapes or instanced parts) */
    hasShapes(): boolean { return this.roles.size > 0 || this.insts.length > 0; }

    private fromGeometry(geo: InstPart['geo']): number[] {
        const pos = geo.attributes.position, idx = geo.index, out: number[] = [];
        const n = idx ? idx.count : pos.count;
        for (let i = 0; i < n; i += 1) { const k = idx ? idx.getX(i) : i; out.push(pos.getX(k), pos.getY(k), pos.getZ(k)); }
        geo.dispose();
        return out;
    }

    /** chamfered box, centred. o: { c: chamfer, ry, rx, rz } */
    box(w: number, h: number, d: number, role: Role, x: number, y: number, z: number, o?: BoxOpts): this {
        const c = o && o.c !== undefined ? o.c : Math.min(0.045, Math.min(w, h, d) * 0.16);
        this.bake(role, chamferBox(w, h, d, c), this.xf(x, y, z, o));
        return this;
    }
    /** box sitting on y0 (bottom) instead of centred */
    slab(w: number, h: number, d: number, role: Role, x: number, y0: number, z: number, o?: BoxOpts): this { return this.box(w, h, d, role, x, y0 + h / 2, z, o); }
    /** cylinder along `axis`. r at the near end, o.r2 at the far end. */
    cyl(axis: Axis, r: number, len: number, role: Role, x: number, y: number, z: number, o?: CylOpts): this {
        const seg = (o && o.seg) || 20;
        this.bake(role, cylinder(r, o && o.r2 !== undefined ? o.r2 : r, len, seg, !(o && o.open)), this.xf(x, y, z, o, this.axisFn(axis)));
        return this;
    }
    /** torus around `axis` with ring radius R and tube radius t */
    tor(axis: Axis, R: number, t: number, role: Role, x: number, y: number, z: number, o?: TorOpts): this {
        // a torus lies in the xy plane around z, so its turns differ from the cylinder's (which stands on y)
        const g = new this.T.TorusGeometry(R, t, (o && o.tube) || 5, (o && o.seg) || 24);
        this.bake(role, this.fromGeometry(g), this.xf(x, y, z, o, this.torusAxisFn(axis)));
        return this;
    }
    /** sphere, optionally squashed: o.sx / o.sy / o.sz */
    sph(r: number, role: Role, x: number, y: number, z: number, o?: SphOpts): this {
        const g = new this.T.SphereGeometry(r, (o && o.seg) || 12, (o && o.seg) ? Math.max(4, o.seg >> 1) : 8);
        g.scale((o && o.sx) || 1, (o && o.sy) || 1, (o && o.sz) || 1);
        this.bake(role, this.fromGeometry(g), this.xf(x, y, z, o));
        return this;
    }
    /** solid of revolution about `axis`; profile = [[radius, along-axis], ...] with ascending second value */
    lathe(profile: readonly (readonly [number, number])[], role: Role, x: number, y: number, z: number, o?: LatheOpts): this {
        const pts = profile.map(([r, v]) => new this.T.Vector2(r, v));
        this.bake(role, this.fromGeometry(new this.T.LatheGeometry(pts, (o && o.seg) || 24)), this.xf(x, y, z, o, this.axisFn((o && o.axis) || 'y')));
        return this;
    }
    /** dished head: a flattened half sphere closing a cylinder of radius r. dir +1 bulges towards +axis. */
    dome(axis: Axis, r: number, depth: number, role: Role, x: number, y: number, z: number, dir = 1, o?: Xf & { seg?: number }): this {
        const pts: [number, number][] = [];
        const n = 8;
        for (let i = 0; i <= n; i += 1) {
            const a = (i / n) * (Math.PI / 2);
            pts.push([r * Math.cos(a), depth * Math.sin(a)]);
        }
        const prof = dir > 0 ? pts : pts.map(([rr, v]): [number, number] => [rr, -v]).reverse();
        return this.lathe(prof, role, x, y, z, { ...o, axis });
    }
    /** single-sided quad facing +z in its own frame (rotate with o.ry): walls that vanish when seen from behind */
    panel(w: number, h: number, role: Role, x: number, y: number, z: number, o?: Xf): this {
        const a = [-w / 2, -h / 2, 0], b2 = [w / 2, -h / 2, 0], c = [w / 2, h / 2, 0], d = [-w / 2, h / 2, 0];
        this.bake(role, [...a, ...b2, ...c, ...a, ...c, ...d], this.xf(x, y, z, o));
        return this;
    }
    /** straight run between two points */
    seg(a: Point, b: Point, r: number, role: Role, o?: { seg?: number }): this {
        const T = this.T;
        this.V3.set(a[0], a[1], a[2]); this.V3b.set(b[0], b[1], b[2]);
        const len = this.V3b.distanceTo(this.V3);
        if (len < 0.004) return this;
        const dir = this.V3b.clone().sub(this.V3).divideScalar(len);
        this.Q.setFromUnitVectors(new T.Vector3(0, 1, 0), dir);
        this.M4.compose(this.V3.clone().add(this.V3b).multiplyScalar(0.5), this.Q, new T.Vector3(1, len, 1));
        this.bake(role, cylinder(r, r, 1, (o && o.seg) || 10, true), this.M4);
        return this;
    }
    /** pipe along points: runs, ball elbows and flanges at the ends */
    pipe(pts: readonly Point[], r: number, role: Role, o?: PipeOpts): this {
        for (let i = 0; i + 1 < pts.length; i += 1) this.seg(pts[i], pts[i + 1], r, role, o);
        for (let i = 1; i + 1 < pts.length; i += 1) this.sph(r * 1.22, role, pts[i][0], pts[i][1], pts[i][2], { seg: 8 });
        if (!o || o.flange !== false) {
            for (const [p, q] of [[pts[0], pts[1]], [pts[pts.length - 1], pts[pts.length - 2]]] as const) {
                this.V3.set(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
                const len = this.V3.length();
                if (len < 0.2) continue;
                this.V3.divideScalar(len);
                const k = Math.min(0.09, len * 0.2);
                this.disc(p[0] + this.V3.x * k, p[1] + this.V3.y * k, p[2] + this.V3.z * k, this.V3, r * 1.75, 0.04, o && o.flangeRole ? o.flangeRole : 'steel');
            }
        }
        return this;
    }
    /** thin disc facing `dir` (a unit vector) */
    private disc(x: number, y: number, z: number, dir: Vector3, r: number, t: number, role: Role): void {
        this.Q.setFromUnitVectors(new this.T.Vector3(0, 1, 0), dir);
        this.M4.compose(this.V3b.set(x, y, z), this.Q, this.ONE);
        this.bake(role, cylinder(r, r, t, 14, true), this.M4);
    }
    /** flange with a bolt ring, on the given axis */
    flange(axis: Axis, r: number, x: number, y: number, z: number, role: Role = 'steel', n = 8): this {
        this.cyl(axis, r, 0.05, role, x, y, z, { seg: 18 });
        this.boltRing(axis, r * 0.8, n, x, y, z, 0.026);
        return this;
    }
    private addBolt(axis: Axis, x: number, y: number, z: number, s: number): void {
        this.xf(x, y, z, null, this.axisFn(axis));
        this.M4.scale(this.V3b.set(s / 0.026, s / 0.026, s / 0.026));
        this.bolts.push(...this.M4.elements);
    }
    boltRing(axis: Axis, R: number, n: number, x: number, y: number, z: number, s = 0.026): this {
        for (let i = 0; i < n; i += 1) {
            const a = (i / n) * Math.PI * 2;
            const u = Math.cos(a) * R, v = Math.sin(a) * R;
            if (axis === 'x') this.addBolt('x', x, y + u, z + v, s);
            else if (axis === 'y') this.addBolt('y', x + u, y, z + v, s);
            else this.addBolt('z', x + u, y + v, z, s);
        }
        return this;
    }
    /** a row of n bolts from (x,y,z) stepping by (dx,dy,dz) */
    boltRow(axis: Axis, n: number, x: number, y: number, z: number, dx: number, dy: number, dz: number, s = 0.026): this {
        for (let i = 0; i < n; i += 1) this.addBolt(axis, x + dx * i, y + dy * i, z + dz * i, s);
        return this;
    }
    /** instanced copies of one shape: `shape` is baked once, `list` holds one transform per copy */
    inst(shape: ArrayLike<number>, role: Role, list: readonly InstSpec[], o?: { colors?: string[] }): this {
        const g = new this.T.BufferGeometry();
        g.setAttribute('position', new this.T.Float32BufferAttribute(shape, 3));
        const mats: number[] = [];
        for (const it of list) {
            this.xf(it.x, it.y, it.z, it, null);
            if (it.s || it.sx || it.sy || it.sz) this.M4.scale(this.V3b.set(it.sx || it.s || 1, it.sy || it.s || 1, it.sz || it.s || 1));
            mats.push(...this.M4.elements);
        }
        this.insts.push({ role, geo: g, mats, colors: o && o.colors ? o.colors : null });
        return this;
    }
    boxShape(w: number, h: number, d: number, c?: number): Tri { return Builder.boxShape(w, h, d, c); }
    cylShape(r: number, len: number, seg?: number, r2?: number): Tri { return Builder.cylShape(r, len, seg, r2); }
    static boxShape(w: number, h: number, d: number, c?: number): Tri { return chamferBox(w, h, d, c === undefined ? Math.min(0.02, Math.min(w, h, d) * 0.2) : c); }
    static cylShape(r: number, len: number, seg = 8, r2?: number): Tri { return cylinder(r, r2 === undefined ? r : r2, len, seg, true); }

    /** nameplate: a brass plate with a dark engraved field, no text. face = '+z' | '-z' | '+x' | '-x' */
    plate(x: number, y: number, z: number, face: '+z' | '-z' | '+x' | '-x' = '+z', w = 0.2, h = 0.1): this {
        const ry = face === '-z' ? 180 : face === '+x' ? 90 : face === '-x' ? -90 : 0;
        const nx = face === '+x' ? 1 : face === '-x' ? -1 : 0, nz = face === '+z' ? 1 : face === '-z' ? -1 : 0;
        this.box(w, h, 0.012, 'brass', x + nx * 0.006, y, z + nz * 0.006, { ry, c: 0.003 });
        this.box(w * 0.78, h * 0.62, 0.012, 'dark', x + nx * 0.012, y, z + nz * 0.012, { ry, c: 0.002 });
        return this;
    }
    /** hand wheel with spokes, vertical stem */
    handwheel(x: number, y: number, z: number, r: number, role: Role = 'red'): this {
        this.tor('y', r, 0.028, role, x, y, z, { tube: 5, seg: 18 });
        this.box(r * 2, 0.026, 0.04, role, x, y, z, { c: 0.008 });
        this.box(r * 2, 0.026, 0.04, role, x, y, z, { ry: 90, c: 0.008 });
        this.cyl('y', 0.05, 0.1, role, x, y, z, { seg: 10 });
        return this;
    }
    /** gate valve in a pipe running along `axis` at (x,y,z): flanged body, bonnet, stem and hand wheel */
    valve(axis: 'x' | 'z', x: number, y: number, z: number, r = 0.1, role: Role = 'red'): this {
        this.cyl(axis, r * 1.9, r * 2.6, role, x, y, z, { seg: 14 });
        this.cyl(axis, r * 2.5, 0.05, 'steel', x - (axis === 'x' ? r * 1.3 : 0), y, z - (axis === 'z' ? r * 1.3 : 0), { seg: 14 });
        this.cyl(axis, r * 2.5, 0.05, 'steel', x + (axis === 'x' ? r * 1.3 : 0), y, z + (axis === 'z' ? r * 1.3 : 0), { seg: 14 });
        this.cyl('y', r * 1.2, r * 2.2, 'steel', x, y + r * 2.4, z, { seg: 12 });
        this.cyl('y', r * 0.3, r * 5, 'steel', x, y + r * 4.6, z, { seg: 6 });
        this.handwheel(x, y + r * 6.6, z, r * 2.6, role);
        return this;
    }
    /** pressure gauge on a short stub, dial facing `face` */
    gauge(x: number, y: number, z: number, face: '+z' | '-z' | '+x' | '-x' = '+z', r = 0.07): this {
        const ax = face === '+z' || face === '-z' ? 'z' : 'x';
        const s = face.startsWith('-') ? -1 : 1;
        const dx = ax === 'x' ? s : 0, dz = ax === 'z' ? s : 0;
        this.cyl(ax, r, 0.04, 'steel', x, y, z, { seg: 16 });
        this.cyl(ax, r * 0.82, 0.012, 'glass', x + dx * 0.024, y, z + dz * 0.024, { seg: 16 });
        this.cyl('y', 0.014, 0.1, 'steel', x - dx * 0.03, y - r - 0.02, z - dz * 0.03, { seg: 6 });
        return this;
    }
    /** IEC style electric motor along x: finned body (fin rings instanced), end shields, fan cowl, terminal box, feet, lifting eye */
    emotor(x: number, y: number, z: number, len: number, r: number, role: Role = 'paint', o?: { noPlate?: boolean }): this {
        const fins = Math.max(6, Math.round(len / 0.07));
        this.cyl('x', r, len * 0.82, role, x + len * 0.04, y, z, { seg: 22 });
        this.cyl('x', r * 1.06, len * 0.1, role, x + len * 0.4, y, z, { seg: 22 });
        this.cyl('x', r * 1.04, len * 0.07, role, x - len * 0.38, y, z, { seg: 22 });
        this.cyl('x', r * 0.86, len * 0.14, 'graphite', x - len * 0.46, y, z, { seg: 20, r2: r * 0.7 });
        this.cyl('x', r * 0.2, len * 0.18, 'steel', x + len * 0.5 + len * 0.05, y, z, { seg: 10 });
        const ring = Builder.cylShape(r * 1.07, 0.016, 18);
        const list: InstSpec[] = [];
        for (let i = 0; i < fins; i += 1) list.push({ x: x - len * 0.31 + (i / (fins - 1)) * len * 0.66, y, z, rz: 90 });
        this.inst(ring, role, list);
        this.box(len * 0.3, r * 0.5, r * 1.1, role, x + len * 0.04, y + r * 1.1, z, { c: 0.02 });
        this.box(len * 0.34, 0.04, r * 1.5, 'graphite', x + len * 0.04, y - r - 0.015, z, { c: 0.01 });
        for (const k of [-1, 1]) this.box(len * 0.2, r * 0.3, 0.07, 'graphite', x + len * 0.04 + k * len * 0.27, y - r * 0.82, z + r * 0.9, { c: 0.01 });
        for (const k of [-1, 1]) this.box(len * 0.2, r * 0.3, 0.07, 'graphite', x + len * 0.04 + k * len * 0.27, y - r * 0.82, z - r * 0.9, { c: 0.01 });
        this.tor('z', 0.04, 0.012, 'steel', x + len * 0.04, y + r + 0.02, z, { seg: 10, tube: 4 });
        if (!(o && o.noPlate)) this.plate(x + len * 0.04, y + r * 0.2, z + r * 1.0, '+z', 0.14, 0.07);
        return this;
    }
    /** channel-section base frame: two long channels and cross members */
    skid(w: number, d: number, y0: number, role: Role = 'dark', x = 0, z = 0): this {
        const t = 0.14;
        for (const s of [-1, 1]) this.slab(w, t, 0.1, role, x, y0, z + s * (d / 2 - 0.05));
        const n = Math.max(2, Math.round(w / 0.9));
        for (let i = 0; i <= n; i += 1) this.slab(0.08, t * 0.8, d - 0.2, role, x - w / 2 + 0.06 + (i / n) * (w - 0.12), y0 + t * 0.1, z, { c: 0.01 });
        return this;
    }

    /** Bake everything drawn so far into a prototype. `keep` leaves the origin alone (rooms), otherwise the shape is centred on x and z and sits on the floor. */
    finish(keep = false): Proto {
        const T = this.T;
        // the bolts of every part share one instanced entry (one draw call)
        if (this.bolts.length) {
            const g = new T.BufferGeometry();
            g.setAttribute('position', new T.Float32BufferAttribute(Builder.cylShape(0.026, 0.03, 6), 3));
            this.insts.push({ role: 'steel', geo: g, mats: this.bolts.slice(), colors: null });
        }
        // measure (merged shapes only), then recentre on x and z and sit on the floor
        let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (const a of this.roles.values()) {
            for (let i = 0; i < a.length; i += 3) {
                if (a[i] < minX) minX = a[i];
                if (a[i] > maxX) maxX = a[i];
                if (a[i + 1] < minY) minY = a[i + 1];
                if (a[i + 1] > maxY) maxY = a[i + 1];
                if (a[i + 2] < minZ) minZ = a[i + 2];
                if (a[i + 2] > maxZ) maxZ = a[i + 2];
            }
        }
        const empty = !Number.isFinite(minX);
        const ox = keep || empty ? 0 : (minX + maxX) / 2, oz = keep || empty ? 0 : (minZ + maxZ) / 2, oy = keep || empty ? 0 : minY;
        const flat = new Map<string, { pos: number[]; ranges: { role: Role; start: number; count: number }[] }>();
        const out: Proto = { id: this.id, flat: [], inst: [], edges: new T.BufferGeometry(), fp: empty ? [0, 0, 0] : [maxX - minX, maxZ - minZ, maxY - minY], tris: 0 };
        const edgePos: number[] = [];
        for (const [role, a] of this.roles) {
            for (let i = 0; i < a.length; i += 3) { a[i] -= ox; a[i + 1] -= oy; a[i + 2] -= oz; }
            const key = CLASS_OF[role] || role;
            let fe = flat.get(key);
            if (!fe) { fe = { pos: [], ranges: [] }; flat.set(key, fe); }
            fe.ranges.push({ role, start: fe.pos.length / 3, count: a.length / 3 });
            for (let i = 0; i < a.length; i += 1) fe.pos.push(a[i]);
            out.tris += a.length / 9;
            const g = new T.BufferGeometry();
            g.setAttribute('position', new T.Float32BufferAttribute(a, 3));
            const eg = new T.EdgesGeometry(g, 32);
            const p = eg.attributes.position.array;
            for (let i = 0; i < p.length; i += 1) edgePos.push(p[i]);
            eg.dispose();
            g.dispose();
        }
        for (const it of this.insts) {
            const m = new Float32Array(it.mats);
            for (let i = 0; i < m.length; i += 16) { m[i + 12] -= ox; m[i + 13] -= oy; m[i + 14] -= oz; }
            out.inst.push({ role: it.role, geo: it.geo, mats: m, count: m.length / 16, colors: it.colors });
            out.tris += (it.geo.attributes.position.count / 3) * (m.length / 16);
        }
        for (const [key, fe] of flat) {
            const g = new T.BufferGeometry();
            g.setAttribute('position', new T.Float32BufferAttribute(fe.pos, 3));
            g.computeBoundingSphere();
            out.flat.push({ key, classed: key in CLASS_PBR, ranges: fe.ranges, geo: g });
        }
        out.edges.setAttribute('position', new T.Float32BufferAttribute(edgePos, 3));
        out.tris = Math.round(out.tris);
        return out;
    }
}

export function disposeProto(p: Proto): void {
    for (const x of p.flat) x.geo.dispose();
    for (const x of p.inst) x.geo.dispose();
    p.edges.dispose();
}

// ------------------------------------------------------------------ materials and instances
type Material = MeshStandardMaterial | MeshBasicMaterial;

interface ColorEntry { d: Color; l: Color; base: Color }
interface RoleEntry extends ColorEntry { m: Material }

/** One placed copy of a prototype: a Group of vertex-coloured class meshes, instanced small parts and one merged edge set. */
export interface ItemInstance {
    group: Group;
    edgeMat: LineBasicMaterial;
    setTheme(name: Theme): void;
    setAccent(key: AccentKey): void;
    /** mute the machine towards `tone` (0 = not at all): used while other machines need attention */
    dim(amount: number, tone: Color): void;
    dispose(): void;
}

/**
 * Geometry is shared with the prototype; materials and the colour attribute belong to this copy (so it can be dimmed, outlined or tinted on its own).
 */
export function instantiate(T: Three, proto: Proto, o: { accent: AccentKey; theme: Theme }): ItemInstance {
    const group = new T.Group();
    group.name = proto.id;
    const mats = new Map<Role, RoleEntry>();
    const accentOf = (key: AccentKey) => ACCENTS[key] || ACCENTS.slate;
    const matOf = (role: Role): Material => {
        let e = mats.get(role);
        if (!e) {
            const [d, l, rough, metal] = ROLE_TABLE[role];
            let m: Material;
            if (role === 'lamp' || role === 'led') m = new T.MeshBasicMaterial({ color: d });
            else if (role === 'glass') m = new T.MeshStandardMaterial({ color: d, roughness: rough, metalness: metal, flatShading: true, transparent: true, opacity: 0.5, depthWrite: false });
            else m = new T.MeshStandardMaterial({ color: d, roughness: rough, metalness: metal, flatShading: true });
            e = { m, d: new T.Color(d), l: new T.Color(l), base: new T.Color(d) };
            if (role === 'paint') { const a = accentOf(o.accent); e.d.set(a.dark); e.l.set(a.light); }
            mats.set(role, e);
        }
        return e.m;
    };
    // vertex-coloured class meshes: each copy owns a colour attribute (and a material); the positions are shared with the prototype
    const cmap = new Map<Role, ColorEntry>();
    const colorOf = (role: Role): void => {
        if (cmap.has(role)) return;
        const [d, l] = ROLE_TABLE[role];
        const e: ColorEntry = { d: new T.Color(d), l: new T.Color(l), base: new T.Color(d) };
        if (role === 'paint') { const a = accentOf(o.accent); e.d.set(a.dark); e.l.set(a.light); }
        cmap.set(role, e);
    };
    const vc: { g: BufferGeometry; colors: Float32Array; ranges: FlatPart['ranges']; m: Material }[] = [];
    for (const p of proto.flat) {
        if (!p.classed) { const mesh = new T.Mesh(p.geo, matOf(p.key as Role)); mesh.name = p.key; group.add(mesh); continue; }
        const pos = p.geo.getAttribute('position');
        const g = new T.BufferGeometry();
        g.setAttribute('position', pos);
        g.setAttribute('color', new T.Float32BufferAttribute(new Float32Array(pos.count * 3), 3));
        const colors = g.getAttribute('color').array; // the attribute keeps its own copy: write into that one
        g.boundingSphere = p.geo.boundingSphere;
        const [rough, metal] = CLASS_PBR[p.key as MatClass];
        const m = new T.MeshStandardMaterial({ vertexColors: true, roughness: rough, metalness: metal, flatShading: true });
        for (const r of p.ranges) colorOf(r.role);
        vc.push({ g, colors, ranges: p.ranges, m });
        const mesh = new T.Mesh(g, m);
        mesh.name = p.key;
        group.add(mesh);
    }
    const tmp = new T.Matrix4();
    const c0 = new T.Color();
    for (const it of proto.inst) {
        const im = new T.InstancedMesh(it.geo, matOf(it.role), it.count);
        for (let i = 0; i < it.count; i += 1) { tmp.fromArray(it.mats, i * 16); im.setMatrixAt(i, tmp); }
        if (it.colors) it.colors.forEach((hex, i) => im.setColorAt(i, c0.set(hex)));
        im.instanceMatrix.needsUpdate = true;
        im.name = `${it.role}*`;
        group.add(im);
    }
    const edgeMat = new T.LineBasicMaterial({ color: '#f5e9cf', transparent: true, opacity: 0.4, depthWrite: false });
    const edges = new T.LineSegments(proto.edges, edgeMat);
    edges.name = 'edges';
    group.add(edges);
    let look: Theme = o.theme;
    let dimAmount = 0;
    const toneC = new T.Color();
    const tint = new T.Color();
    // write the role colours (muted towards `tone` by dimAmount) into the vertex colours
    const repaint = (): void => {
        for (const v of vc) {
            for (const r of v.ranges) {
                const e = cmap.get(r.role) as ColorEntry;
                tint.copy(e.base);
                if (dimAmount) tint.lerp(toneC, dimAmount);
                for (let i = r.start; i < r.start + r.count; i += 1) { v.colors[i * 3] = tint.r; v.colors[i * 3 + 1] = tint.g; v.colors[i * 3 + 2] = tint.b; }
            }
            v.g.getAttribute('color').needsUpdate = true;
        }
    };
    const setTheme = (name: Theme): void => {
        look = name;
        for (const e of mats.values()) { e.base.copy(name === 'light' ? e.l : e.d); e.m.color.copy(name === 'light' ? e.l : e.d); }
        for (const e of cmap.values()) e.base.copy(name === 'light' ? e.l : e.d);
        repaint();
    };
    const setAccent = (key: AccentKey): void => {
        const a = accentOf(key);
        for (const e of [mats.get('paint'), cmap.get('paint')]) if (e) { e.d.set(a.dark); e.l.set(a.light); }
        setTheme(look);
    };
    const dim = (amount: number, tone: Color): void => {
        dimAmount = amount; toneC.copy(tone);
        for (const e of mats.values()) e.m.color.copy(e.base).lerp(toneC, amount);
        repaint();
    };
    setTheme(o.theme);
    const owned = [...mats.values()];
    return {
        group, edgeMat, setTheme, setAccent, dim,
        dispose() { for (const e of owned) e.m.dispose(); for (const v of vc) { v.m.dispose(); v.g.dispose(); } edgeMat.dispose(); },
    };
}

/** The colour a role has in a theme ('paint' takes the accent of the machine). */
export function roleColor(role: Role, theme: Theme, accent: AccentKey, out: Color): Color {
    if (role === 'paint') { const a = ACCENTS[accent] || ACCENTS.slate; return out.set(theme === 'light' ? a.light : a.dark); }
    return out.set(ROLE_TABLE[role][theme === 'light' ? 1 : 0]);
}

/**
 * The material of a merged part. Key `class:<metal|semi|matte>` is one of the three vertex-coloured classes, `role:<role>` a single role that keeps its
 * own look (glass, lamps, small instanced parts). Colours always come from the vertex colours, so the material colour stays white.
 */
export function partMaterial(T: Three, key: string): Material {
    if (key.startsWith('class:')) {
        const [rough, metal] = CLASS_PBR[key.slice(6) as MatClass];
        return new T.MeshStandardMaterial({ vertexColors: true, roughness: rough, metalness: metal, flatShading: true });
    }
    const role = key.slice(5) as Role;
    const [, , rough, metal] = ROLE_TABLE[role];
    if (role === 'lamp' || role === 'led') return new T.MeshBasicMaterial({ vertexColors: true });
    if (role === 'glass') return new T.MeshStandardMaterial({ vertexColors: true, roughness: rough, metalness: metal, flatShading: true, transparent: true, opacity: 0.5, depthWrite: false });
    return new T.MeshStandardMaterial({ vertexColors: true, roughness: rough, metalness: metal, flatShading: true });
}

export interface Kit {
    /** build (once) and return the prototype of a kind */
    proto(id: string, build: (b: Builder) => void): Proto;
    newBuilder(id: string): Builder;
    disposeAll(): void;
}

export function createKit(T: Three): Kit {
    const protos = new Map<string, Proto>();
    return {
        proto(id, build) {
            const cached = protos.get(id);
            if (cached) return cached;
            const b = new Builder(T, id);
            build(b);
            const p = b.finish();
            protos.set(id, p);
            return p;
        },
        newBuilder: (id) => new Builder(T, id),
        disposeAll() {
            for (const p of protos.values()) disposeProto(p);
            protos.clear();
        },
    };
}
