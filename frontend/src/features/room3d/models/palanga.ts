import type { Builder } from '../kit';

// Gantry crane: two-leg wheeled portal, I-beam, electric chain hoist and trolley, hook block, pendant control and end stops.
export function build(b: Builder): void {
    for (const x of [-1.45, 1.45]) {
        b.slab(0.12, 2.6, 0.12, 'paint', x, 0.22, -0.62, { c: 0.015 });
        b.slab(0.12, 2.6, 0.12, 'paint', x, 0.22, 0.62, { c: 0.015 });
        b.slab(0.12, 0.12, 1.5, 'paint', x, 0.12, 0, { c: 0.015 });
        b.slab(0.12, 0.12, 1.4, 'paint', x, 2.7, 0, { c: 0.015 });
        b.seg([x, 0.3, -0.62], [x, 0.9, -0.1], 0.025, 'paint', { seg: 6 });
        b.seg([x, 0.3, 0.62], [x, 0.9, 0.1], 0.025, 'paint', { seg: 6 });
        for (const z of [-0.7, 0.7]) {
            b.cyl('z', 0.09, 0.06, 'rubber', x, 0.1, z + Math.sign(z) * 0.0, { seg: 14 });
            b.slab(0.1, 0.12, 0.1, 'dark', x, 0.1, z - Math.sign(z) * 0.07, { c: 0.01 });
        }
        b.slab(0.22, 0.04, 0.22, 'yellow', x, 2.82, 0, { c: 0.005 });
    }
    b.slab(3.4, 0.03, 0.16, 'yellow', 0, 2.79, 0, { c: 0.005 });
    b.slab(3.4, 0.2, 0.025, 'yellow', 0, 2.59, 0, { c: 0.004 });
    b.slab(3.4, 0.03, 0.16, 'yellow', 0, 2.56, 0, { c: 0.005 });
    for (const x of [-1.62, 1.62]) b.slab(0.06, 0.16, 0.2, 'rubber', x, 2.6, 0, { c: 0.01 });
    for (const z of [-0.1, 0.1]) b.slab(0.46, 0.2, 0.02, 'galv', 0.3, 2.42, z, { c: 0.004 });
    for (const x of [0.15, 0.45]) for (const z of [-0.08, 0.08]) b.cyl('z', 0.045, 0.03, 'steel', x, 2.5, z * 1.8, { seg: 12 });
    b.slab(0.5, 0.36, 0.3, 'paint', 0.3, 2.04, 0, { c: 0.04 });
    b.cyl('x', 0.12, 0.22, 'graphite', 0.62, 2.14, 0, { seg: 14 });
    b.plate(0.3, 2.14, 0.155, '+z', 0.16, 0.08);
    b.cyl('y', 0.014, 0.72, 'steel', 0.3, 1.5, 0, { seg: 6 });
    b.slab(0.14, 0.2, 0.1, 'yellow', 0.3, 1.04, 0, { c: 0.012 });
    b.tor('x', 0.055, 0.016, 'steel', 0.3, 0.94, 0, { seg: 14, tube: 4 });
    b.slab(0.34, 0.2, 0.22, 'rubber', 0.78, 1.7, 0.0, { c: 0.02 });
    b.slab(0.08, 0.22, 0.06, 'red', 0.55, 1.35, 0.18, { c: 0.01 });
    b.seg([0.45, 1.95, 0.15], [0.55, 1.57, 0.18], 0.01, 'cable', { seg: 4 });
}
