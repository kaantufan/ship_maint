import type { Builder } from '../kit';

// Plate heat exchanger: fixed and movable frame plates, a 24-plate pack (instanced), carrying and guide bars, tightening bolts and four ports.
export function build(b: Builder): void {
    b.slab(1.0, 0.1, 0.5, 'dark', 0, 0, 0, { c: 0.02 });
    b.slab(0.07, 1.35, 0.46, 'paint', -0.46, 0.1, 0, { c: 0.02 });
    b.slab(0.07, 1.25, 0.46, 'paint', 0.46, 0.15, 0, { c: 0.02 });
    b.slab(0.14, 0.15, 0.4, 'dark', -0.46, 0.1, 0, { c: 0.02 });
    b.cyl('x', 0.025, 1.0, 'galv', 0, 1.42, 0, { seg: 10 });
    b.cyl('x', 0.025, 1.0, 'galv', 0, 0.2, 0, { seg: 10 });
    for (const [y, z] of [[0.45, -0.2], [0.45, 0.2], [1.05, -0.2], [1.05, 0.2]]) {
        b.cyl('x', 0.018, 1.08, 'steel', 0, y, z, { seg: 8 });
        b.cyl('x', 0.03, 0.03, 'steel', 0.53, y, z, { seg: 6 });
    }
    const plates = [];
    for (let i = 0; i < 24; i += 1) plates.push({ x: -0.38 + i * 0.0325, y: 0.2 + 0.58, z: 0 });
    b.inst(b.boxShape(0.014, 1.12, 0.42, 0.004), 'steel', plates.map((p) => ({ ...p, y: 0.74 })));
    for (const [y, z, r] of [[1.2, -0.12, 'red'], [1.2, 0.12, 'blue'], [0.32, -0.12, 'red'], [0.32, 0.12, 'blue']] as const) {
        b.cyl('x', 0.065, 0.2, r, -0.6, y, z, { seg: 12 });
        b.flange('x', 0.1, -0.7, y, z, 'steel', 6);
    }
    b.plate(-0.46, 0.9, 0.235, '+z', 0.14, 0.07);
}
