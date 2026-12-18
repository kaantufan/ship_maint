// All placed machines of a room as a handful of meshes. The machines stand still once they are placed, so instead of one group per machine the
// geometry of every copy is baked into world space and merged per material, which makes the draw-call count a small constant that does not grow
// with the number of machines. Colours (theme, accent, muting) live in a vertex colour attribute and are rewritten per machine when they change.
// Shadow blobs and the machines' edge lines are merged the same way; highlights are separate, small overlays built by the host.
import { partMaterial, roleColor, type FlatPart, type InstPart, type Proto, type Role } from './kit';
import type { AccentKey } from './registry';
import type { BufferGeometry, CanvasTexture, Color, Group, LineBasicMaterial, Matrix4, Mesh, MeshBasicMaterial, Object3D, Theme, Three } from './three-types';

const rad = (d: number): number => (d * Math.PI) / 180;

/** one machine to bake: its prototype and where it stands (metres, rotation in degrees about the vertical axis) */
export interface CrowdEntry {
    id: string;
    proto: Proto;
    accent: AccentKey;
    x: number;
    z: number;
    rot: number;
    /** footprint [width, depth, height]: sizes the shadow blob */
    fp: readonly [number, number, number];
}

interface Part { pos: Float32Array; col: Float32Array; at: number; mesh: Mesh; dirty: boolean }
/** a run of vertices of one part that has one role colour (and, for lamps, a fixed multiplier) */
interface Seg { part: Part; role: Role; start: number; count: number; mul: Color | null }
interface Placed { entry: CrowdEntry; m: Matrix4; segs: Seg[]; paintKey: string }

/** write `n` floats of positions through the 4x4 matrix elements `e` */
function put(dst: Float32Array, at: number, src: ArrayLike<number>, n: number, e: ArrayLike<number>): void {
    for (let i = 0; i < n; i += 3) {
        const x = src[i], y = src[i + 1], z = src[i + 2];
        dst[at + i] = e[0] * x + e[4] * y + e[8] * z + e[12];
        dst[at + i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
        dst[at + i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
    }
}

const keyOfFlat = (p: FlatPart): string => (p.classed ? `class:${p.key}` : `role:${p.key}`);
const keyOfInst = (p: InstPart): string => `role:${p.role}`;

export interface Crowd {
    group: Group;
    edgeMat: LineBasicMaterial;
    shadowMat: MeshBasicMaterial;
    /** merge these machines (replaces the previous set); colours are left to `paint` */
    build(entries: readonly CrowdEntry[]): void;
    /** (re)write the vertex colours of every machine whose look changed since the last call; `dimOf` gives the muting (0..1) towards `tone` */
    paint(theme: Theme, tone: Color, dimOf: (id: string) => number): void;
    /** line segments of the outlines of some machines, in world space (for the highlight overlay) */
    edgePositions(ids: readonly string[]): Float32Array;
    dispose(): void;
}

export function createCrowd(T: Three, shadowTex: CanvasTexture): Crowd {
    const group = new T.Group();
    group.name = 'crowd';
    const edgeMat = new T.LineBasicMaterial({ color: '#f5e9cf', transparent: true, opacity: 0.4, depthWrite: false });
    const shadowMat = new T.MeshBasicMaterial({ map: shadowTex, color: 0x000000, transparent: true, opacity: 0.6, depthWrite: false });
    const mats = new Map<string, ReturnType<typeof partMaterial>>();
    let parts = new Map<string, Part>();
    let placed = new Map<string, Placed>();
    let owned: BufferGeometry[] = [];
    const comp = new T.Matrix4();
    const one = new T.Matrix4();
    const base = new T.Color();
    const tint = new T.Color();
    const hexes = new Map<string, Color>();

    const empty = (): void => {
        for (const mesh of [...group.children]) group.remove(mesh);
        for (const g of owned) g.dispose();
        owned = [];
        parts = new Map();
        placed = new Map();
    };
    const add = (mesh: Object3D, geo: BufferGeometry): void => {
        mesh.frustumCulled = false; // always on screen: skips measuring a bounding sphere over every vertex
        group.add(mesh);
        owned.push(geo);
    };

    return {
        group, edgeMat, shadowMat,
        build(entries) {
            empty();
            // pass one: how many vertices does each part get
            const need = new Map<string, number>();
            let edgeFloats = 0;
            for (const e of entries) {
                for (const p of e.proto.flat) need.set(keyOfFlat(p), (need.get(keyOfFlat(p)) ?? 0) + p.geo.attributes.position.count);
                for (const p of e.proto.inst) need.set(keyOfInst(p), (need.get(keyOfInst(p)) ?? 0) + p.geo.attributes.position.count * p.count);
                edgeFloats += e.proto.edges.attributes.position.count * 3;
            }
            for (const [key, n] of need) {
                const geo = new T.BufferGeometry();
                const pos = new T.Float32BufferAttribute(new Float32Array(n * 3), 3);
                const col = new T.Float32BufferAttribute(new Float32Array(n * 3), 3);
                geo.setAttribute('position', pos);
                geo.setAttribute('color', col);
                let mat = mats.get(key);
                if (!mat) { mat = partMaterial(T, key); mats.set(key, mat); }
                const mesh = new T.Mesh(geo, mat);
                mesh.name = key;
                add(mesh, geo);
                parts.set(key, { pos: pos.array, col: col.array, at: 0, mesh, dirty: false });
            }
            const edges = new Float32Array(edgeFloats);
            const blobs = new Float32Array(entries.length * 6 * 3);
            const blobUv = new Float32Array(entries.length * 6 * 2);
            let ePos = 0, bi = 0;
            const corner: [number, number, number, number][] = [[-0.5, -0.5, 0, 1], [-0.5, 0.5, 0, 0], [0.5, 0.5, 1, 0], [-0.5, -0.5, 0, 1], [0.5, 0.5, 1, 0], [0.5, -0.5, 1, 1]];
            // pass two: bake every machine through its own matrix
            for (const e of entries) {
                const a = rad(e.rot);
                comp.makeRotationY(a);
                comp.elements[12] = e.x; comp.elements[14] = e.z;
                const m = new T.Matrix4().fromArray(comp.elements);
                const segs: Seg[] = [];
                for (const p of e.proto.flat) {
                    const part = parts.get(keyOfFlat(p)) as Part;
                    const src = p.geo.attributes.position.array;
                    const first = part.at / 3;
                    put(part.pos, part.at, src, src.length, m.elements);
                    part.at += src.length;
                    for (const r of p.ranges) segs.push({ part, role: r.role, start: first + r.start, count: r.count, mul: null });
                }
                for (const p of e.proto.inst) {
                    const part = parts.get(keyOfInst(p)) as Part;
                    const src = p.geo.attributes.position.array;
                    const n = p.geo.attributes.position.count;
                    const first = part.at / 3;
                    for (let i = 0; i < p.count; i += 1) {
                        one.fromArray(p.mats, i * 16);
                        comp.fromArray(m.elements).multiply(one);
                        put(part.pos, part.at, src, src.length, comp.elements);
                        part.at += src.length;
                        if (p.colors) {
                            const hex = p.colors[i];
                            let c = hex ? hexes.get(hex) : undefined;
                            if (hex && !c) { c = new T.Color(hex); hexes.set(hex, c); }
                            segs.push({ part, role: p.role, start: first + i * n, count: n, mul: c ?? null });
                        }
                    }
                    if (!p.colors) segs.push({ part, role: p.role, start: first, count: n * p.count, mul: null });
                }
                const ep = e.proto.edges.attributes.position;
                put(edges, ePos, ep.array, ep.count * 3, m.elements);
                ePos += ep.count * 3;
                const sx = e.fp[0] * 1.3, sz = e.fp[1] * 1.45, c = Math.cos(a), s = Math.sin(a);
                for (const [cx, cz, u, v] of corner) {
                    const lx = cx * sx, lz = cz * sz;
                    blobs.set([c * lx + s * lz + e.x, 0.01, -s * lx + c * lz + e.z], bi * 3);
                    blobUv.set([u, v], bi * 2);
                    bi += 1;
                }
                placed.set(e.id, { entry: e, m, segs, paintKey: '' });
            }
            if (edgeFloats) {
                const geo = new T.BufferGeometry();
                geo.setAttribute('position', new T.Float32BufferAttribute(edges, 3));
                const lines = new T.LineSegments(geo, edgeMat);
                lines.name = 'edges';
                add(lines, geo);
            }
            if (entries.length) {
                const geo = new T.BufferGeometry();
                geo.setAttribute('position', new T.Float32BufferAttribute(blobs, 3));
                geo.setAttribute('uv', new T.Float32BufferAttribute(blobUv, 2));
                const mesh = new T.Mesh(geo, shadowMat);
                mesh.name = 'shadows';
                mesh.renderOrder = 2;
                add(mesh, geo);
            }
        },
        paint(theme, tone, dimOf) {
            for (const [id, pl] of placed) {
                const dim = dimOf(id);
                const key = `${theme}|${dim}`;
                if (pl.paintKey === key) continue;
                pl.paintKey = key;
                for (const sg of pl.segs) {
                    roleColor(sg.role, theme, pl.entry.accent, base);
                    tint.copy(base);
                    if (dim) tint.lerp(tone, dim);
                    let { r, g, b } = tint;
                    if (sg.mul) { r *= sg.mul.r; g *= sg.mul.g; b *= sg.mul.b; }
                    const col = sg.part.col;
                    for (let i = sg.start * 3, end = (sg.start + sg.count) * 3; i < end; i += 3) { col[i] = r; col[i + 1] = g; col[i + 2] = b; }
                    sg.part.dirty = true;
                }
            }
            for (const part of parts.values()) {
                if (!part.dirty) continue;
                part.dirty = false;
                (part.mesh.geometry.getAttribute('color')).needsUpdate = true;
            }
        },
        edgePositions(ids) {
            const list = ids.map((id) => placed.get(id)).filter((p): p is Placed => !!p);
            const out = new Float32Array(list.reduce((n, p) => n + p.entry.proto.edges.attributes.position.count * 3, 0));
            let at = 0;
            for (const p of list) {
                const ep = p.entry.proto.edges.attributes.position;
                put(out, at, ep.array, ep.count * 3, p.m.elements);
                at += ep.count * 3;
            }
            return out;
        },
        dispose() {
            empty();
            for (const m of mats.values()) m.dispose();
            mats.clear();
            edgeMat.dispose();
            shadowMat.dispose();
        },
    };
}
