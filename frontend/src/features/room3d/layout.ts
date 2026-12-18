// Automatic room layout, pure: a list of systems and a sector in, a room (style and size) and placed machines out.
// The same input always gives the same output (the order of the input list does not matter), no two machines overlap, and the sum of what
// the 3D view is asked to draw stays inside the budget. Systems that do not fit are returned, never dropped silently.
import { aabb, snap, fpOf } from './geometry';
import { CATEGORY_ORDER, COST, KINDS, resolveKind } from './registry';
import { templateOf, type RoomStyle } from './templates';
import type { RoomSpec } from './rooms';

/** What the engine needs to know about one system. `kind` is whatever the product stores; an unknown or empty one becomes a neutral box. */
export interface RoomSystem { id: string; name: string; kind: string | null }

export interface PlacedItem {
    id: string;
    name: string;
    /** the model drawn: a known kind, or 'box' */
    kind: string;
    /** metres, floor centre is (0, 0) */
    x: number;
    z: number;
    /** degrees about the vertical axis */
    rot: number;
}

/** limit: over the item, draw call or triangle budget. space: the largest room has no place left for it. */
export type UnplacedReason = 'limit' | 'space';
export interface UnplacedItem { id: string; name: string; kind: string; reason: UnplacedReason }

export interface RoomPlan {
    room: RoomSpec;
    items: PlacedItem[];
    unplaced: UnplacedItem[];
}

/**
 * The most machines the layout takes (sums of registry.COST) and the largest room it grows to. `calls` is the cost of one machine drawn on its own:
 * the view merges the machines (crowd.ts), so a frame is a few dozen draw calls whatever the count, but the cap stays so that the same machines are
 * placed as before. The triangle cap is what bounds the real drawing cost.
 */
export interface Limits { items: number; calls: number; tris: number; maxW: number; maxD: number }
export const LIMITS: Limits = { items: 200, calls: 550, tris: 550_000, maxW: 64, maxD: 48 };

// Sector -> room style. Everything not listed (including an unknown sector) gets the open floor.
const SECTOR_STYLE: ReadonlyMap<string, RoomStyle> = new Map<string, RoomStyle>([
    ['MARITIME', 'machinery'],
    ['MANUFACTURING', 'workshop'],
    ['FACILITY_MANAGEMENT', 'utility'],
    ['WATER_WASTEWATER', 'utility'],
    ['TELECOMMUNICATIONS', 'utility'],
    ['CONSTRUCTION', 'utility'],
]);
const NACELLE_KINDS: ReadonlySet<string> = new Set(['nasel', 'trafo']);

/**
 * The room style of a sector. Energy gets the turbine nacelle only when every machine with a known kind is a nacelle interior or a
 * transformer (and there is at least one); otherwise the technical room.
 */
export function roomStyleFor(sector: string, kinds: readonly string[]): RoomStyle {
    if (sector === 'ENERGY') {
        const typed = kinds.filter((k) => k !== 'box');
        return typed.length > 0 && typed.every((k) => NACELLE_KINDS.has(k)) ? 'nacelle' : 'utility';
    }
    return SECTOR_STYLE.get(sector) ?? 'open';
}

const MARGIN_SIDE = 0.8; // ladders, doors and railings stand along the walls
const MARGIN_BACK = 0.8;
const MARGIN_FRONT = 1.2; // the walkway and its railing run along the open front
const ITEM_GAP = 0.6;
const ROW_GAP = 0.9;

const kindRank = new Map([...KINDS.keys()].map((k, i) => [k, i]));
const categoryRank = (kind: string): number => CATEGORY_ORDER.indexOf((KINDS.get(kind) as { category: (typeof CATEGORY_ORDER)[number] }).category);
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0); // not localeCompare: the order must not depend on the browser

interface Cand { id: string; name: string; kind: string; w: number; d: number }

function pack(cands: readonly Cand[], W: number, D: number): { placed: PlacedItem[]; rest: Cand[] } {
    const usableW = W - 2 * MARGIN_SIDE;
    const rest: Cand[] = [];
    const rows: { items: Cand[]; width: number; depth: number }[] = [];
    let row: { items: Cand[]; width: number; depth: number } | null = null;
    for (const c of cands) {
        if (c.w > usableW) { rest.push(c); continue; }
        if (row && row.width + ITEM_GAP + c.w <= usableW) {
            row.items.push(c); row.width += ITEM_GAP + c.w; row.depth = Math.max(row.depth, c.d);
        } else {
            row = { items: [c], width: c.w, depth: c.d };
            rows.push(row);
        }
    }
    // the rows that fit between the back and front margins, front rows that do not fit go to `rest`
    const room = D - MARGIN_BACK - MARGIN_FRONT;
    let used = 0, count = 0;
    for (const r of rows) {
        const next = used + (count ? ROW_GAP : 0) + r.depth;
        if (next > room + 1e-9) break;
        used = next; count += 1;
    }
    for (const r of rows.slice(count)) rest.push(...r.items);
    const placed: PlacedItem[] = [];
    // the block of rows is centred in depth between the margins, so a few machines do not hug the back wall
    let z = -D / 2 + MARGIN_BACK + (room - used) / 2;
    for (const r of rows.slice(0, count)) {
        let x = -r.width / 2;
        for (const c of r.items) {
            // rows are centred, machines hug the back edge of their row; centres go on the grid
            placed.push({ id: c.id, name: c.name, kind: c.kind, x: snap(x + c.w / 2), z: snap(z + c.d / 2), rot: 0 });
            x += c.w + ITEM_GAP;
        }
        z += r.depth + ROW_GAP;
    }
    return { placed, rest };
}

/**
 * Lay the systems out in a room for the sector. Machines are ordered by category, kind, name and id, packed in rows that are centred in depth,
 * and the room grows from its base size (never beyond `limits`) until everything fits.
 */
export function planRoom(systems: readonly RoomSystem[], sector: string, limits: Limits = LIMITS): RoomPlan {
    const seen = new Set<string>();
    const all: Cand[] = [];
    for (const s of systems) {
        if (seen.has(s.id)) continue;
        seen.add(s.id);
        const kind = resolveKind(s.kind);
        const [w, d] = fpOf(kind);
        all.push({ id: s.id, name: s.name, kind, w, d });
    }
    all.sort((a, b) => categoryRank(a.kind) - categoryRank(b.kind) || (kindRank.get(a.kind) as number) - (kindRank.get(b.kind) as number) || byText(a.name, b.name) || byText(a.id, b.id));

    const unplaced: UnplacedItem[] = [];
    const cands: Cand[] = [];
    let calls = 0, tris = 0;
    for (const c of all) {
        const [cc, ct] = COST.get(c.kind) as readonly [number, number];
        if (cands.length >= limits.items || calls + cc > limits.calls || tris + ct > limits.tris) {
            unplaced.push({ id: c.id, name: c.name, kind: c.kind, reason: 'limit' });
            continue;
        }
        cands.push(c);
        calls += cc; tris += ct;
    }

    const style = roomStyleFor(sector, cands.map((c) => c.kind));
    const base = templateOf(style);
    const half = (v: number): number => Math.ceil(v * 2) / 2;
    let W = base.w, D = base.d;
    let result = pack(cands, W, D);
    for (let i = 1; result.rest.length > 0 && (W < limits.maxW || D < limits.maxD); i += 1) {
        const f = 1 + 0.1 * i;
        W = Math.max(base.w, Math.min(limits.maxW, half(base.w * f)));
        D = Math.max(base.d, Math.min(limits.maxD, half(base.d * f)));
        result = pack(cands, W, D);
    }
    for (const c of result.rest) unplaced.push({ id: c.id, name: c.name, kind: c.kind, reason: 'space' });
    return { room: { style, w: W, d: D }, items: result.placed, unplaced };
}

/** true when every footprint lies on the floor of the room */
export function insideRoom(items: readonly PlacedItem[], room: Pick<RoomSpec, 'w' | 'd'>): boolean {
    return items.every((it) => { const [x0, z0, x1, z1] = aabb(it); return x0 >= -room.w / 2 && x1 <= room.w / 2 && z0 >= -room.d / 2 && z1 <= room.d / 2; });
}
