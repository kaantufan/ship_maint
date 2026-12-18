import { describe, expect, it } from 'vitest';
import { aabb, fpOf, overlapIds, snap } from './geometry';
import { insideRoom, LIMITS, planRoom, roomStyleFor, type RoomSystem } from './layout';
import { COST, KINDS } from './registry';

const sys = (id: string, kind: string | null, name = id): RoomSystem => ({ id, name, kind });
const MODEL_KINDS = [...KINDS.keys()].filter((k) => k !== 'box');

describe('roomStyleFor', () => {
    it.each([
        ['MARITIME', 'machinery'], ['MANUFACTURING', 'workshop'], ['FACILITY_MANAGEMENT', 'utility'], ['WATER_WASTEWATER', 'utility'],
        ['TELECOMMUNICATIONS', 'utility'], ['CONSTRUCTION', 'utility'], ['AVIATION', 'open'], ['TRANSPORTATION', 'open'],
        ['AGRICULTURE', 'open'], ['DEFAULT', 'open'], ['SOMETHING_NEW', 'open'], ['', 'open'],
    ])('%s -> %s', (sector, style) => expect(roomStyleFor(sector, ['pompa'])).toBe(style));

    it('gives energy the nacelle only when every typed machine is a nacelle or a transformer', () => {
        expect(roomStyleFor('ENERGY', ['nasel', 'trafo', 'box'])).toBe('nacelle');
        expect(roomStyleFor('ENERGY', ['nasel', 'pompa'])).toBe('utility');
        expect(roomStyleFor('ENERGY', ['box'])).toBe('utility');
        expect(roomStyleFor('ENERGY', [])).toBe('utility');
    });
});

describe('planRoom', () => {
    it('is empty for no systems and uses the base room of the sector', () => {
        const plan = planRoom([], 'MARITIME');
        expect(plan.items).toEqual([]);
        expect(plan.unplaced).toEqual([]);
        expect(plan.room).toEqual({ style: 'machinery', w: 16, d: 7 });
    });

    it('turns missing and unknown kinds into neutral boxes', () => {
        const plan = planRoom([sys('a', null), sys('b', ''), sys('c', 'unknown'), sys('d', 'pompa')], 'DEFAULT');
        expect(plan.items.map((i) => [i.id, i.kind]).sort()).toEqual([['a', 'box'], ['b', 'box'], ['c', 'box'], ['d', 'pompa']]);
    });

    it('is deterministic and independent of the input order', () => {
        const list = MODEL_KINDS.map((k, i) => sys(`s${i}`, k, `Name ${i % 3}`));
        const a = planRoom(list, 'MANUFACTURING');
        const b = planRoom(list, 'MANUFACTURING');
        const c = planRoom([...list].reverse(), 'MANUFACTURING');
        expect(b).toEqual(a);
        expect(c).toEqual(a);
    });

    it('orders by category, then kind, name and id', () => {
        const plan = planRoom([sys('3', 'pano'), sys('2', 'pompa', 'B'), sys('1', 'pompa', 'A'), sys('4', 'dizel'), sys('5', null), sys('0', 'pompa', 'A')], 'DEFAULT');
        expect(plan.items.map((i) => i.id)).toEqual(['4', '0', '1', '2', '3', '5']);
    });

    it('ignores a repeated id', () => {
        expect(planRoom([sys('a', 'pompa'), sys('a', 'dizel')], 'DEFAULT').items).toHaveLength(1);
    });

    it('never overlaps, stays on the floor and on the grid, for every kind at once', () => {
        const list = MODEL_KINDS.flatMap((k, i) => [sys(`a${i}`, k), sys(`b${i}`, k)]);
        for (const sector of ['MARITIME', 'MANUFACTURING', 'FACILITY_MANAGEMENT', 'DEFAULT', 'ENERGY']) {
            const plan = planRoom(list, sector);
            expect(plan.items.length + plan.unplaced.length).toBe(list.length);
            expect(overlapIds(plan.items).size).toBe(0);
            expect(insideRoom(plan.items, plan.room)).toBe(true);
            for (const it of plan.items) { expect(snap(it.x)).toBe(it.x); expect(snap(it.z)).toBe(it.z); }
        }
    });

    it('centres the block of rows in depth between the back and front margins, in every room style', () => {
        for (const [sector, list] of [['MARITIME', ['dizel']], ['MANUFACTURING', ['pompa', 'pano']], ['DEFAULT', ['pompa']], ['FACILITY_MANAGEMENT', ['pano']], ['ENERGY', ['nasel', 'trafo']]] as const) {
            const plan = planRoom(list.map((k, i) => sys(`s${i}`, k)), sector);
            const z0 = Math.min(...plan.items.map((it) => aabb(it)[1]));
            const z1 = Math.max(...plan.items.map((it) => aabb(it)[3]));
            // 0.8 m back margin, 1.2 m front margin; the grid moves a centre by at most 0.125 m
            expect(Math.abs((z0 - (-plan.room.d / 2 + 0.8)) - ((plan.room.d / 2 - 1.2) - z1))).toBeLessThanOrEqual(0.25 + 1e-9);
            expect(z0).toBeGreaterThan(-plan.room.d / 2 + 0.8 + 0.1);
        }
    });

    it('keeps the same machines and a full room as tight as before', () => {
        const few = planRoom([sys('a', 'dizel')], 'MARITIME');
        expect(few.items).toHaveLength(1);
        expect(few.room).toEqual({ style: 'machinery', w: 16, d: 7 });
        const many = planRoom(Array.from({ length: 12 }, (_, i) => sys(`d${i}`, 'dizel')), 'MARITIME');
        const z0 = Math.min(...many.items.map((it) => aabb(it)[1]));
        expect(z0).toBeLessThanOrEqual(-many.room.d / 2 + 0.8 + 1);
    });

    it('grows the room until the machines fit', () => {
        const few = planRoom([sys('a', 'dizel')], 'MARITIME');
        const many = planRoom(Array.from({ length: 12 }, (_, i) => sys(`d${i}`, 'dizel')), 'MARITIME');
        expect(few.room.w).toBe(16);
        expect(many.room.w).toBeGreaterThan(16);
        expect(many.room.d).toBeGreaterThan(7);
        expect(many.unplaced).toEqual([]);
        expect(overlapIds(many.items).size).toBe(0);
    });

    it('stays inside the draw-call and triangle budget and reports what it left out', () => {
        const list = Array.from({ length: 120 }, (_, i) => sys(`c${String(i).padStart(3, '0')}`, 'chiller'));
        const plan = planRoom(list, 'DEFAULT');
        const [calls, tris] = COST.get('chiller')!;
        expect(plan.items.length * calls).toBeLessThanOrEqual(LIMITS.calls);
        expect(plan.items.length * tris).toBeLessThanOrEqual(LIMITS.tris);
        expect(plan.items.length).toBe(Math.min(Math.floor(LIMITS.calls / calls), Math.floor(LIMITS.tris / tris)));
        expect(plan.unplaced).toHaveLength(120 - plan.items.length);
        expect(plan.unplaced.every((u) => u.reason === 'limit' && u.kind === 'chiller')).toBe(true);
    });

    it('never takes more than 200 machines', () => {
        const relaxed = { ...LIMITS, calls: 10_000, tris: 10_000_000 };
        const plan = planRoom(Array.from({ length: 260 }, (_, i) => sys(`b${i}`, null)), 'DEFAULT', relaxed);
        expect(plan.items).toHaveLength(LIMITS.items);
        expect(plan.unplaced).toHaveLength(60);
        expect(plan.unplaced.every((u) => u.reason === 'limit')).toBe(true);
        expect(overlapIds(plan.items).size).toBe(0);
        expect(insideRoom(plan.items, plan.room)).toBe(true);
    });

    it('stops at the draw-call budget before 200 plain boxes', () => {
        const plan = planRoom(Array.from({ length: 200 }, (_, i) => sys(`b${i}`, null)), 'DEFAULT');
        expect(plan.items).toHaveLength(LIMITS.calls / COST.get('box')![0]);
    });

    it('reports machines the largest room has no place for', () => {
        const limits = { ...LIMITS, maxW: 20, maxD: 12 };
        const plan = planRoom(Array.from({ length: 20 }, (_, i) => sys(`d${i}`, 'dizel')), 'DEFAULT', limits);
        expect(plan.room.w).toBeLessThanOrEqual(20);
        expect(plan.room.d).toBeLessThanOrEqual(12);
        expect(plan.unplaced.length).toBeGreaterThan(0);
        expect(plan.unplaced.every((u) => u.reason === 'space')).toBe(true);
        expect(plan.items.length + plan.unplaced.length).toBe(20);
        expect(overlapIds(plan.items).size).toBe(0);
    });

    it('does not grow past a limit smaller than the base room', () => {
        const plan = planRoom([sys('a', 'dizel')], 'DEFAULT', { ...LIMITS, maxW: 4, maxD: 4 });
        expect(plan.room).toEqual({ style: 'open', w: 16, d: 10 });
        expect(plan.items).toHaveLength(1);
    });

    it('lays out 200 machines quickly', () => {
        const list = Array.from({ length: 200 }, (_, i) => sys(`m${i}`, MODEL_KINDS[i % MODEL_KINDS.length] === 'dizel' ? 'motor' : MODEL_KINDS[i % MODEL_KINDS.length]));
        const t0 = performance.now();
        planRoom(list, 'MANUFACTURING');
        expect(performance.now() - t0).toBeLessThan(500);
    });
});

describe('geometry', () => {
    it('knows footprints, rotation and overlap', () => {
        expect(fpOf('pompa')).toEqual([2.27, 0.7, 1.05]);
        expect(fpOf('nope')).toEqual([1, 1, 1]);
        const [x0, z0, x1, z1] = aabb({ id: 'a', kind: 'pompa', x: 0, z: 0, rot: 90 });
        expect(x1 - x0).toBeCloseTo(0.7);
        expect(z1 - z0).toBeCloseTo(2.27);
        const a = { id: 'a', kind: 'box', x: 0, z: 0, rot: 0 };
        expect([...overlapIds([a, { ...a, id: 'b', x: 1 }])].sort()).toEqual(['a', 'b']);
        expect(overlapIds([a, { ...a, id: 'b', x: 1.4 }]).size).toBe(0);
        expect(overlapIds([a, { ...a, id: 'b', x: 1.2, z: 0.3, rot: 45 }]).size).toBe(2);
        expect(overlapIds([a, { ...a, id: 'b', x: 1.45, z: 0.9, rot: 45 }]).size).toBe(0);
    });
});
