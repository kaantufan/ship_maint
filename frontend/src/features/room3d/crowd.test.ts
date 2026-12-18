import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { countDraw, stubCanvas, THREE } from './__tests__/helpers';
import { createCrowd, type CrowdEntry } from './crowd';
import { createKit } from './kit';
import { MODELS } from './models';
import { KINDS } from './registry';

const kit = createKit(THREE);
const kinds = [...KINDS.keys()];
const entry = (id: string, kind: string, x = 0, z = 0, rot = 0): CrowdEntry => {
    const spec = KINDS.get(kind)!;
    return { id, proto: kit.proto(kind, MODELS.get(kind)!), accent: spec.accent, x, z, rot, fp: spec.fp };
};
const many = (n: number): CrowdEntry[] => Array.from({ length: n }, (_, i) => entry(`e${i}`, kinds[i % kinds.length], (i % 12) * 3, Math.floor(i / 12) * 3, (i % 4) * 90));
const tone = new THREE.Color('#0d1b2c');
const part = (crowd: ReturnType<typeof createCrowd>, name: string) => crowd.group.children.find((c) => c.name === name) as InstanceType<typeof THREE.Mesh>;
const colors = (m: InstanceType<typeof THREE.Mesh>): Float32Array => m.geometry.getAttribute('color').array;

let crowd: ReturnType<typeof createCrowd>;
beforeEach(() => {
    stubCanvas();
    crowd = createCrowd(THREE, new THREE.CanvasTexture(document.createElement('canvas')));
});
afterEach(() => { crowd.dispose(); vi.restoreAllMocks(); });

describe('merging', () => {
    it('costs the same few draw calls however many machines there are', () => {
        crowd.build(many(kinds.length));
        const few = countDraw(crowd.group);
        crowd.build(many(150));
        const lots = countDraw(crowd.group);
        expect(lots.calls).toBe(few.calls);
        expect(lots.calls).toBeLessThanOrEqual(20);
    });

    it('keeps every triangle of every machine, and adds two per shadow blob', () => {
        const list = many(25);
        crowd.build(list);
        const expected = list.reduce((n, e) => n + e.proto.tris, 0) + list.length * 2;
        expect(Math.abs(countDraw(crowd.group).triangles - expected)).toBeLessThanOrEqual(list.length);
    });

    it('bakes a machine where it stands, turned about the vertical axis', () => {
        const e = entry('a', 'pompa', 5, 3, 90);
        crowd.build([e]);
        const pos = part(crowd, 'class:metal').geometry.attributes.position.array;
        let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
        for (let i = 0; i < pos.length; i += 3) { x0 = Math.min(x0, pos[i]); x1 = Math.max(x1, pos[i]); z0 = Math.min(z0, pos[i + 2]); z1 = Math.max(z1, pos[i + 2]); }
        expect((x0 + x1) / 2).toBeCloseTo(5, 0);
        expect((z0 + z1) / 2).toBeCloseTo(3, 0);
        expect(x1 - x0).toBeLessThan(z1 - z0); // the long side runs along z after a quarter turn
    });

    it('replaces the previous set and can be emptied', () => {
        crowd.build(many(5));
        const first = crowd.group.children.length;
        crowd.build(many(5));
        expect(crowd.group.children.length).toBe(first);
        crowd.build([]);
        expect(crowd.group.children).toHaveLength(0);
        expect(crowd.edgePositions(['e0']).length).toBe(0);
    });

    it('gives the outlines of the machines asked for, and skips unknown ids', () => {
        const list = many(4);
        crowd.build(list);
        const one = crowd.edgePositions(['e1']);
        expect(one.length).toBe(list[1].proto.edges.attributes.position.count * 3);
        expect(crowd.edgePositions(['e1', 'nope', 'e2']).length).toBe(one.length + list[2].proto.edges.attributes.position.count * 3);
    });
});

describe('painting', () => {
    it('mutes only the machine asked for and uploads colours only when something changed', () => {
        crowd.build([entry('a', 'pano', 0, 0), entry('b', 'pano', 4, 0)]);
        const semi = part(crowd, 'class:semi');
        const upload = vi.spyOn(semi.geometry.getAttribute('color'), 'needsUpdate', 'set');
        crowd.paint('dark', tone, () => 0);
        const plain = Float32Array.from(colors(semi));
        expect(plain.some((v) => v > 0)).toBe(true);
        expect(upload).toHaveBeenCalledTimes(1);
        crowd.paint('dark', tone, () => 0);
        expect(upload).toHaveBeenCalledTimes(1);
        crowd.paint('dark', tone, (id) => (id === 'a' ? 0.5 : 0));
        const half = colors(semi).length / 2;
        expect(colors(semi).slice(0, half)).not.toEqual(plain.slice(0, half));
        expect(colors(semi).slice(half)).toEqual(plain.slice(half));
        expect(upload).toHaveBeenCalledTimes(2);
    });

    it('repaints everything for another theme', () => {
        crowd.build([entry('a', 'dizel')]);
        const metal = part(crowd, 'class:metal');
        crowd.paint('dark', tone, () => 0);
        const dark = Float32Array.from(colors(metal));
        crowd.paint('light', tone, () => 0);
        expect(colors(metal)).not.toEqual(dark);
    });

    it('colours indicator lights one by one, and leaves no vertex black', () => {
        crowd.build([entry('a', 'pano')]);
        crowd.paint('dark', tone, () => 0);
        const led = part(crowd, 'role:led');
        const c = colors(led);
        const distinct = new Set<string>();
        for (let i = 0; i < c.length; i += 3) distinct.add(`${c[i].toFixed(3)},${c[i + 1].toFixed(3)},${c[i + 2].toFixed(3)}`);
        expect(distinct.size).toBeGreaterThan(1);
        for (const m of crowd.group.children) {
            if (!('material' in m) || m.name === 'edges' || m.name === 'shadows') continue;
            const col = colors(m as InstanceType<typeof THREE.Mesh>);
            for (let i = 0; i < col.length; i += 3) if (col[i] + col[i + 1] + col[i + 2] === 0) throw new Error(`black vertex in ${m.name}`);
        }
    });
});
