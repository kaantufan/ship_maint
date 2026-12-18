import type { Builder } from '../kit';

// Turbine nacelle interior as one composite: main frame, main shaft and bearing, gearbox, brake disc and caliper, coupling, generator, yaw drives, cooler and service rail.
export function build(b: Builder): void {
    const Y = 0.95;
    b.skid(7.4, 2.2, 0, 'dark', 0.0, 0);
    b.slab(6.2, 0.14, 1.5, 'graphite', 0.2, 0.16, 0, { c: 0.03 });
    b.tor('y', 0.98, 0.07, 'steel', -0.9, 0.12, 0, { seg: 36, tube: 6 });
    for (const z of [-0.95, 0.95]) {
        b.cyl('y', 0.16, 0.7, 'paint', -0.9, 0.55, z, { seg: 14 });
        b.cyl('y', 0.2, 0.3, 'graphite', -0.9, 1.05, z, { seg: 14 });
        b.slab(0.34, 0.3, 0.3, 'galv', -0.9, 0.22, z, { c: 0.03 });
    }
    b.flange('x', 0.58, -3.4, Y, 0, 'steel', 16);
    b.cyl('x', 0.28, 2.2, 'steel', -2.3, Y, 0, { seg: 22 });
    b.slab(0.8, 0.5, 1.1, 'paint', -2.9, 0.3, 0, { c: 0.07 });
    b.cyl('x', 0.38, 0.5, 'galv', -2.9, Y, 0, { seg: 22 });
    b.boltRow('x', 4, -3.05, 1.35, 0.0, 0.1, 0, 0);
    b.slab(1.8, 1.3, 1.4, 'paint', -0.9, 0.3, 0, { c: 0.1 });
    b.slab(1.4, 0.14, 1.0, 'galv', -0.9, 1.6, 0, { c: 0.02 });
    b.cyl('x', 0.7, 0.5, 'paint', -1.95, Y + 0.0, 0, { seg: 30 });
    b.boltRing('x', 0.62, 16, -2.22, Y, 0, 0.026);
    for (const z of [-0.78, 0.78]) b.slab(0.3, 0.7, 0.18, 'graphite', -1.1, 0.45, z, { c: 0.03 });
    b.cyl('y', 0.04, 0.3, 'steel', -0.5, 1.9, 0.2, { seg: 8 });
    b.pipe([[-0.2, 0.8, 0.72], [0.2, 0.8, 0.9], [0.5, 0.8, 0.9]], 0.06, 'copper');
    b.cyl('z', 0.09, 0.03, 'glass', -0.3, 0.7, 0.71, { seg: 14 });
    b.plate(0.0, 1.2, 0.705, '+z', 0.24, 0.12);
    b.cyl('x', 0.1, 0.9, 'steel', 0.45, Y, 0, { seg: 14 });
    b.cyl('x', 0.44, 0.05, 'steel', 0.4, Y, 0, { seg: 34 });
    b.slab(0.22, 0.26, 0.14, 'yellow', 0.4, 1.28, 0, { c: 0.02 });
    b.slab(0.12, 0.1, 0.22, 'graphite', 0.4, 1.5, 0, { c: 0.01 });
    b.pipe([[0.4, 1.55, 0.05], [0.55, 1.75, 0.1], [0.55, 1.75, 0.5]], 0.02, 'steel', { flange: false });
    b.cyl('x', 0.18, 0.3, 'graphite', 1.0, Y, 0, { seg: 16 });
    b.cyl('x', 0.24, 0.26, 'yellow', 1.0, Y, 0, { seg: 16, open: true });
    b.slab(1.9, 0.16, 1.1, 'dark', 2.2, 0.16, 0, { c: 0.02 });
    b.cyl('x', 0.62, 1.8, 'paint', 2.2, Y + 0.0, 0, { seg: 32 });
    const rings = [];
    for (let i = 0; i < 9; i += 1) rings.push({ x: 1.45 + i * 0.19, y: Y, z: 0, rz: 90 });
    b.inst(b.cylShape(0.64, 0.025, 28), 'paint', rings);
    b.slab(0.6, 0.3, 0.6, 'paint', 2.2, 1.56, 0, { c: 0.04 });
    b.cyl('x', 0.45, 0.3, 'graphite', 3.25, Y, 0, { seg: 22, r2: 0.34 });
    b.cyl('x', 0.2, 0.3, 'steel', 3.5, Y, 0, { seg: 14 });
    b.slab(1.2, 0.34, 0.9, 'galv', 2.4, 2.0, 0, { c: 0.02 });
    const fins = [];
    for (let i = 0; i < 16; i += 1) fins.push({ x: 1.88 + i * 0.07, y: 2.17, z: 0 });
    b.inst(b.boxShape(0.014, 0.3, 0.86, 0.003), 'steel', fins);
    b.pipe([[2.4, 1.85, 0.3], [2.4, 1.2, 0.3]], 0.05, 'blue');
    b.pipe([[2.1, 1.85, -0.3], [2.1, 1.3, -0.3]], 0.05, 'red');
    for (const z of [-0.95, 0.95]) b.slab(7.0, 0.1, 0.1, 'yellow', 0, 2.45, z, { c: 0.01 });
    b.slab(0.12, 0.12, 2.0, 'yellow', -1.0, 2.43, 0, { c: 0.01 });
    b.cyl('y', 0.014, 0.35, 'steel', -1.0, 2.2, 0.0, { seg: 6 });
    b.slab(0.26, 0.2, 0.2, 'paint', -1.0, 1.98, 0, { c: 0.02 });
}
