import type { Builder } from '../kit';

// Conveyor section: frame and legs, carrying and return belt, idler rollers (instanced), drive and tail drums, side skirts, drive motor and pull-cord.
export function build(b: Builder): void {
    for (const z of [-0.38, 0.38]) b.slab(4.0, 0.12, 0.06, 'paint', 0, 0.74, z, { c: 0.01 });
    const legs = [];
    for (let i = 0; i < 5; i += 1) for (const z of [-0.38, 0.38]) legs.push({ x: -1.9 + i * 0.95, y: 0.37, z });
    b.inst(b.boxShape(0.06, 0.74, 0.06, 0.008), 'galv', legs);
    for (let i = 0; i < 4; i += 1) {
        b.seg([-1.9 + i * 0.95, 0.06, -0.38], [-0.95 + i * 0.95, 0.66, -0.38], 0.014, 'galv', { seg: 6 });
        b.slab(0.06, 0.04, 0.8, 'galv', -1.9 + i * 0.95, 0.3, 0, { c: 0.006 });
    }
    b.slab(3.9, 0.025, 0.66, 'rubber', 0, 0.88, 0, { c: 0.006 });
    b.slab(3.9, 0.02, 0.64, 'rubber', 0, 0.5, 0, { c: 0.005 });
    for (const s of [-1, 1]) b.slab(3.4, 0.16, 0.02, 'yellow', 0, 0.9, s * 0.35, { c: 0.004 });
    const idl = [];
    for (let i = 0; i < 10; i += 1) idl.push({ x: -1.7 + i * 0.38, y: 0.83, z: 0, rx: 90 });
    b.inst(b.cylShape(0.04, 0.64, 10), 'steel', idl);
    const ret = [];
    for (let i = 0; i < 5; i += 1) ret.push({ x: -1.5 + i * 0.75, y: 0.46, z: 0, rx: 90 });
    b.inst(b.cylShape(0.035, 0.64, 10), 'steel', ret);
    b.cyl('z', 0.17, 0.7, 'graphite', 1.95, 0.7, 0, { seg: 22 });
    b.cyl('z', 0.15, 0.7, 'graphite', -1.95, 0.7, 0, { seg: 22 });
    for (const z of [-0.43, 0.43]) { b.cyl('z', 0.05, 0.1, 'steel', 1.95, 0.7, z, { seg: 10 }); b.cyl('z', 0.05, 0.1, 'steel', -1.95, 0.7, z, { seg: 10 }); }
    b.emotor(1.55, 0.3, -0.62, 0.65, 0.14, 'paint', { noPlate: true });
    b.slab(0.4, 0.3, 0.14, 'yellow', 1.95, 0.55, -0.5, { c: 0.02 });
    b.slab(0.22, 0.28, 0.28, 'galv', 1.95, 0.56, -0.54, { c: 0.02 });
    b.seg([-1.9, 1.02, 0.45], [1.9, 1.02, 0.45], 0.007, 'red', { seg: 4 });
    for (const x of [-1.9, 0, 1.9]) b.slab(0.03, 0.3, 0.03, 'red', x, 0.78, 0.45, { c: 0.004 });
    b.slab(0.28, 0.2, 0.7, 'galv', -2.0, 0.55, 0, { c: 0.02 });
}
