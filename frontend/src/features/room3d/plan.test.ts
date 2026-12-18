import { describe, expect, it } from 'vitest';
import { planRoom } from './layout';
import { buildPlan, placeBadges, PX } from './plan';

describe('buildPlan', () => {
    const layout = planRoom([{ id: 'a', name: 'A', kind: 'dtank' }, { id: 'b', name: 'B', kind: 'pompa' }, { id: 'c', name: 'C', kind: null }], 'MARITIME');
    const plan = buildPlan(layout.room, layout.items);

    it('draws the floor, grid and walls of the room', () => {
        expect(plan.width).toBe(Math.round((layout.room.w + 1) * PX));
        expect(plan.height).toBe(Math.round((layout.room.d + 1) * PX));
        expect(plan.floor).toEqual({ x: 50, y: 50, w: layout.room.w * PX, h: layout.room.d * PX });
        expect(plan.gridPath.startsWith('M')).toBe(true);
        expect(plan.wallsPath.match(/M/g)).toHaveLength(3);
    });

    it('numbers machines in layout order and gives each a button area inside the picture', () => {
        expect(plan.items.map((i) => i.number)).toEqual([1, 2, 3]);
        for (const it of plan.items) {
            expect(it.hot.x).toBeGreaterThanOrEqual(0);
            expect(it.hot.x + it.hot.w).toBeLessThanOrEqual(1);
            expect(it.hot.y + it.hot.h).toBeLessThanOrEqual(1);
            expect(it.transform).toMatch(/^translate\(\d+ \d+\) rotate\(-?0\)$/);
        }
        const tank = plan.items.find((i) => i.kind === 'dtank')!;
        expect(tank.circleRadius).toBeGreaterThan(0);
        expect(plan.items.find((i) => i.kind === 'pompa')!.circleRadius).toBeNull();
    });

    it('leaves out the walls of an open floor', () => {
        const open = planRoom([], 'DEFAULT');
        expect(buildPlan(open.room, []).wallsPath).toBe('');
    });
});

describe('placeBadges', () => {
    it('keeps numbers apart and inside the picture', () => {
        const badges = Array.from({ length: 30 }, () => ({ cx: 0.5, cy: 0.5 }));
        const { D, p } = placeBadges(badges, 600, 300);
        expect(p).toHaveLength(30);
        for (const a of p) { expect(a.x).toBeGreaterThanOrEqual(D / 2); expect(a.x).toBeLessThanOrEqual(600 - D / 2); }
        for (let i = 0; i < p.length; i += 1) for (let j = i + 1; j < p.length; j += 1) expect(Math.hypot(p[i].x - p[j].x, p[i].y - p[j].y)).toBeGreaterThanOrEqual(D);
    });

    it('shrinks the circles when the picture is crowded, and gives up on a tiny one', () => {
        const badges = Array.from({ length: 40 }, () => ({ cx: 0.5, cy: 0.5 }));
        expect(placeBadges(badges, 200, 100).D).toBeLessThan(18);
        expect(placeBadges(badges, 40, 20).p.length).toBeLessThan(40);
    });
});
