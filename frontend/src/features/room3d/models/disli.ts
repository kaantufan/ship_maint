import type { Builder } from '../kit';

// Gearbox: split housing with flange bolts, input and output shaft, sight glass, breather and feet.
export function build(b: Builder): void {
    b.slab(1.1, 0.45, 0.8, 'paint', 0, 0.1, 0, { c: 0.06 });
    b.slab(1.14, 0.05, 0.84, 'galv', 0, 0.55, 0, { c: 0.01 });
    b.slab(1.0, 0.35, 0.74, 'paint', 0, 0.6, 0, { c: 0.06 });
    b.boltRow('y', 8, -0.5, 0.61, 0.4, 0.143, 0, 0).boltRow('y', 8, -0.5, 0.61, -0.4, 0.143, 0, 0);
    for (const [x, z] of [[-0.45, -0.3], [0.45, -0.3], [-0.45, 0.3], [0.45, 0.3]]) b.slab(0.22, 0.1, 0.22, 'dark', x, 0, z, { c: 0.015 });
    b.cyl('x', 0.16, 0.14, 'galv', -0.62, 0.58, 0, { seg: 16 });
    b.cyl('x', 0.065, 0.45, 'steel', -0.9, 0.58, 0, { seg: 12 });
    b.cyl('x', 0.2, 0.16, 'galv', 0.62, 0.58, 0, { seg: 18 });
    b.cyl('x', 0.1, 0.5, 'steel', 0.93, 0.58, 0, { seg: 14 });
    b.boltRing('x', 0.15, 6, 0.72, 0.58, 0, 0.02);
    b.cyl('z', 0.08, 0.03, 'glass', 0.2, 0.35, 0.41, { seg: 14 });
    b.tor('z', 0.09, 0.012, 'brass', 0.2, 0.35, 0.415, { seg: 14, tube: 4 });
    b.cyl('y', 0.035, 0.15, 'steel', -0.2, 1.02, 0.1, { seg: 8 });
    b.cyl('y', 0.05, 0.04, 'brass', -0.2, 1.12, 0.1, { seg: 8 });
    b.cyl('y', 0.03, 0.06, 'brass', 0.3, 0.1, 0.42, { seg: 6 });
    b.tor('z', 0.05, 0.015, 'steel', 0.0, 1.0, 0.0, { seg: 10, tube: 4 });
    b.plate(-0.3, 0.4, 0.405, '+z', 0.18, 0.09);
}
