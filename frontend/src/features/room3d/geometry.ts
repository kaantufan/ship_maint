// Footprint geometry of a room, pure (no DOM, no three): rotated rectangles on a 0.25 m grid.
import { KINDS } from './registry';

export const SNAP = 0.25;
export const snap = (v: number): number => Math.round(v / SNAP) * SNAP;
const TOL = 0.01; // touching edges, and a hair of overlap, do not count

/** the part of a placed item that matters for footprints */
export interface FootItem { id: string; kind: string; x: number; z: number; rot: number }

/** footprint [width, depth, height] of a kind in metres; an unknown kind counts as a 1 m cube */
export const fpOf = (kind: string): readonly [number, number, number] => KINDS.get(kind)?.fp ?? [1, 1, 1];

// A footprint prepared for many tests. Three.js rotation about the vertical axis: local x -> (cos, -sin), local z -> (sin, cos) in the (x, z) plane.
function shape(it: FootItem) {
    const [w, d] = fpOf(it.kind);
    const a = (it.rot * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), ac = Math.abs(c), as = Math.abs(s);
    return { id: it.id, x: it.x, z: it.z, hw: w / 2, hd: d / 2, ux: c, uz: -s, vx: s, vz: c, ex: (ac * w + as * d) / 2, ez: (as * w + ac * d) / 2 };
}
type Shape = ReturnType<typeof shape>;

/** axis-aligned box of a rotated footprint: [x0, z0, x1, z1] */
export const aabb = (it: FootItem): [number, number, number, number] => { const s = shape(it); return [it.x - s.ex, it.z - s.ez, it.x + s.ex, it.z + s.ez]; };

// separating axis (x, z): the centres are further apart along it than the two footprints are wide
const apart = (a: Shape, b: Shape, x: number, z: number): boolean => Math.abs((a.x - b.x) * x + (a.z - b.z) * z)
    >= Math.abs(a.ux * x + a.uz * z) * a.hw + Math.abs(a.vx * x + a.vz * z) * a.hd + Math.abs(b.ux * x + b.uz * z) * b.hw + Math.abs(b.vx * x + b.vz * z) * b.hd - TOL;

function hit(a: Shape, b: Shape): boolean {
    // bounding boxes first: if they are clear of each other so are the shapes
    if (Math.abs(a.x - b.x) >= a.ex + b.ex - TOL || Math.abs(a.z - b.z) >= a.ez + b.ez - TOL) return false;
    return !(apart(a, b, a.ux, a.uz) || apart(a, b, a.vx, a.vz) || apart(a, b, b.ux, b.uz) || apart(a, b, b.vx, b.vz));
}

/** ids of every item that overlaps another one (touching edges do not count) */
export function overlapIds(items: readonly FootItem[]): Set<string> {
    const out = new Set<string>();
    const sh = items.map(shape);
    for (let i = 0; i < sh.length; i += 1) for (let j = i + 1; j < sh.length; j += 1) if (hit(sh[i], sh[j])) { out.add(sh[i].id); out.add(sh[j].id); }
    return out;
}
