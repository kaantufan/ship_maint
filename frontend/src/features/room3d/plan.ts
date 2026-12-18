// "Plan": the 2D view of a room, as plain data the caller draws as SVG. It is built from the same placed items the 3D model draws, so both always
// show the same thing: the room outline and walls, every machine as a box turned the way it stands, and a NUMBER per machine instead of a
// free-floating label (the numbers match the list the caller shows beside the drawing, so no text can collide or be cut off at any width).
// This is the fallback when WebGL is unavailable and the accessible equivalent of the 3D view. No three.js is needed.
import { aabb, fpOf } from './geometry';
import type { PlacedItem } from './layout';
import type { RoomSpec } from './rooms';
import { templateOf } from './templates';

/** viewBox units per metre */
export const PX = 100;
/** metres of paper around the floor */
const MARGIN = 0.5;
const ROUND: ReadonlySet<string> = new Set(['dtank', 'separator']);

/** a rectangle as shares (0 to 1) of the whole picture, for overlaying real buttons in percent */
export interface Share { x: number; y: number; w: number; h: number }

export interface PlanItem {
    id: string;
    name: string;
    kind: string;
    /** 1, 2, 3 ... in layout order */
    number: number;
    /** SVG transform that moves a box centred on the origin to where the machine stands */
    transform: string;
    /** box size in viewBox units */
    w: number;
    h: number;
    /** round machines (tanks) get a circle of this radius inside the box, others a dashed centre line of half-length `dashHalf` */
    circleRadius: number | null;
    dashHalf: number;
    /** the screen area of the machine (its turned outline), where a 44 px button can sit */
    hot: Share;
    /** where the number badge wants to be, as shares of the picture */
    badge: { cx: number; cy: number };
}

export interface PlanModel {
    /** viewBox size */
    width: number;
    height: number;
    floor: { x: number; y: number; w: number; h: number };
    /** SVG path data for the metre grid and for the walls */
    gridPath: string;
    wallsPath: string;
    items: PlanItem[];
}

export function buildPlan(room: RoomSpec, items: readonly PlacedItem[]): PlanModel {
    const t = templateOf(room.style);
    const { w: RW, d: RD } = room;
    const W = Math.round((RW + 2 * MARGIN) * PX), H = Math.round((RD + 2 * MARGIN) * PX);
    const X = (x: number): number => Math.round((x + RW / 2 + MARGIN) * PX);
    const Z = (z: number): number => Math.round((z + RD / 2 + MARGIN) * PX);
    let gridPath = '';
    for (let i = 1; i < RW; i += 1) gridPath += `M${X(-RW / 2 + i)} ${Z(-RD / 2)}v${RD * PX}`;
    for (let j = 1; j < RD; j += 1) gridPath += `M${X(-RW / 2)} ${Z(-RD / 2 + j)}h${RW * PX}`;
    let wallsPath = '';
    if (t.walls.includes('back')) wallsPath += `M${X(-RW / 2)} ${Z(-RD / 2)}H${X(RW / 2)}`;
    if (t.walls.includes('left')) wallsPath += `M${X(-RW / 2)} ${Z(-RD / 2)}V${Z(RD / 2)}`;
    if (t.walls.includes('right')) wallsPath += `M${X(RW / 2)} ${Z(-RD / 2)}V${Z(RD / 2)}`;
    const out: PlanItem[] = items.map((it, i) => {
        const [w, d] = fpOf(it.kind);
        const pw = w * PX, pd = d * PX;
        const [x0, z0, x1, z1] = aabb(it);
        return {
            id: it.id, name: it.name, kind: it.kind, number: i + 1,
            transform: `translate(${X(it.x)} ${Z(it.z)}) rotate(${-it.rot})`,
            w: pw, h: pd,
            circleRadius: ROUND.has(it.kind) ? Math.min(pw, pd) * 0.36 : null,
            dashHalf: pw * 0.4,
            hot: { x: X(x0) / W, y: Z(z0) / H, w: ((x1 - x0) * PX) / W, h: ((z1 - z0) * PX) / H },
            badge: { cx: (X(x0) + X(x1)) / 2 / W, cy: (Z(z0) + Z(z1)) / 2 / H },
        };
    });
    return { width: W, height: H, floor: { x: X(-RW / 2), y: Z(-RD / 2), w: RW * PX, h: RD * PX }, gridPath, wallsPath, items: out };
}

/**
 * Where the numbers go on a picture w x h px wide: `badges` is [{ cx, cy }] (the box centre as a share of the picture). Each number takes the free
 * spot nearest to its box: the ring around the box is searched outwards, so numbers never touch and never leave the picture. If a very
 * crowded room has no room for them, the circles get a little smaller (never below 12 px). Returns { D: circle size, p: positions }.
 */
export function placeBadges(badges: readonly { cx: number; cy: number }[], w: number, hgt: number): { D: number; p: { x: number; y: number }[] } {
    let D = Math.max(18, Math.min(28, w * 0.045));
    let p: { x: number; y: number }[] = [];
    for (; D >= 12; D -= 2) {
        const lo = D / 2 + 1;
        const need = D + 3;
        const cells = new Map<number, { x: number; y: number }[]>();
        const cellOf = (v: number): number => Math.floor(v / need);
        const clear = (x: number, y: number): boolean => {
            for (let i = cellOf(x) - 1; i <= cellOf(x) + 1; i += 1) {
                for (let j = cellOf(y) - 1; j <= cellOf(y) + 1; j += 1) {
                    const list = cells.get(i * 65536 + j);
                    if (list && list.some((q) => Math.hypot(q.x - x, q.y - y) < need)) return false;
                }
            }
            return true;
        };
        p = [];
        let ok = true;
        for (const b of badges) {
            const x0 = Math.max(lo, Math.min(w - lo, b.cx * w)), y0 = Math.max(lo, Math.min(hgt - lo, b.cy * hgt));
            let found: { x: number; y: number } | null = null;
            for (let r = 0; r <= Math.max(w, hgt) && !found; r += 2) {
                const steps = r === 0 ? 1 : Math.max(8, Math.round((Math.PI * 2 * r) / 6));
                for (let k = 0; k < steps && !found; k += 1) {
                    const a = (k / steps) * Math.PI * 2;
                    const x = x0 + Math.cos(a) * r, y = y0 + Math.sin(a) * r;
                    if (x < lo || y < lo || x > w - lo || y > hgt - lo) continue;
                    if (clear(x, y)) found = { x, y };
                }
            }
            if (!found) { ok = false; break; }
            p.push(found);
            const key = cellOf(found.x) * 65536 + cellOf(found.y);
            const list = cells.get(key);
            if (list) list.push(found); else cells.set(key, [found]);
        }
        if (ok) break;
    }
    return { D, p };
}
