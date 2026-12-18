import type { Builder } from '../kit';

// Diesel engine: in-line 8 cylinders on a skid, crankcase, cylinder heads, exhaust manifold, turbocharger, flywheel and gearbox.
export function build(b: Builder): void {
    const X = (i: number) => -2.75 + i * 0.5;
    b.skid(6.3, 1.7, 0, 'dark', -0.1, 0);
    b.slab(4.6, 0.38, 1.5, 'graphite', -0.9, 0.16, 0, { c: 0.06 });
    b.plate(-3.0, 1.15, 0.685, '+z', 0.22, 0.11);
    b.slab(4.4, 0.85, 1.35, 'paint', -0.9, 0.54, 0, { c: 0.08 });
    const doors = [];
    for (let i = 0; i < 8; i += 1) doors.push({ x: X(i), y: 0.96, z: 0.69 });
    b.inst(b.boxShape(0.4, 0.5, 0.03), 'galv', doors);
    for (let i = 0; i < 8; i += 1) b.boltRow('z', 2, X(i) - 0.16, 0.76, 0.71, 0.32, 0, 0).boltRow('z', 2, X(i) - 0.16, 1.16, 0.71, 0.32, 0, 0);
    const inj = [];
    for (let i = 0; i < 8; i += 1) {
        b.slab(0.42, 0.34, 0.9, 'galv', X(i), 1.39, 0, { c: 0.04 });
        b.slab(0.34, 0.14, 0.7, 'paint', X(i), 1.73, 0, { c: 0.03 });
        b.cyl('y', 0.035, 0.16, 'steel', X(i), 1.95, 0.12, { seg: 8 });
        b.cyl('z', 0.05, 0.4, 'steel', X(i), 1.55, -0.55, { seg: 8 });
        inj.push({ x: X(i), y: 1.98, z: 0.0 });
    }
    b.inst(b.cylShape(0.02, 0.1, 6), 'brass', inj);
    b.cyl('x', 0.03, 4.1, 'copper', -0.9, 2.02, 0.2, { seg: 6 });
    b.cyl('x', 0.2, 4.1, 'insul', -1.0, 1.55, -0.88, { seg: 18 });
    const bands = [];
    for (let i = 0; i < 9; i += 1) bands.push({ x: -2.8 + i * 0.5, y: 1.55, z: -0.88, rz: 90 });
    b.inst(b.cylShape(0.215, 0.03, 18), 'steel', bands);
    b.cyl('x', 0.19, 3.9, 'galv', -1.0, 0.95, -0.92, { seg: 16 });
    b.cyl('x', 0.34, 0.5, 'graphite', -3.45, 1.55, -0.88, { seg: 22, r2: 0.25 });
    b.cyl('x', 0.3, 0.42, 'paint', -3.9, 1.55, -0.88, { seg: 22, r2: 0.36 });
    b.cyl('x', 0.1, 0.4, 'steel', -4.3, 1.55, -0.88, { seg: 14 });
    b.cyl('x', 0.23, 0.08, 'steel', -4.15, 1.55, -0.88, { seg: 18 });
    b.pipe([[-3.45, 1.7, -0.88], [-3.45, 3.05, -0.88]], 0.17, 'insul', { flangeRole: 'steel' });
    b.cyl('y', 0.21, 0.05, 'steel', -3.45, 3.07, -0.88, { seg: 16 });
    b.pipe([[-3.9, 1.3, -0.88], [-3.9, 0.95, -0.88], [-3.1, 0.95, -0.92]], 0.1, 'galv');
    b.cyl('x', 0.62, 0.22, 'dark', 1.65, 0.86, 0, { seg: 34 });
    b.tor('x', 0.6, 0.06, 'steel', 1.65, 0.86, 0, { seg: 34, tube: 6 });
    b.cyl('x', 0.2, 0.34, 'graphite', 1.65, 0.86, 0, { seg: 16 });
    b.boltRing('x', 0.4, 12, 1.78, 0.86, 0, 0.026);
    b.slab(0.3, 0.2, 0.3, 'graphite', 1.4, 1.46, 0.3, { c: 0.02 });
    b.slab(1.3, 0.95, 1.15, 'paint', 2.6, 0.2, 0, { c: 0.08 });
    b.slab(1.0, 0.12, 0.8, 'galv', 2.6, 1.15, 0);
    b.slab(1.5, 0.1, 1.4, 'dark', 2.6, 0, 0);
    b.cyl('x', 0.14, 0.7, 'steel', 3.4, 0.7, 0, { seg: 14 });
    b.flange('x', 0.3, 3.75, 0.7, 0, 'steel', 10);
    b.cyl('x', 0.12, 0.8, 'copper', 2.6, 0.45, 0.7, { seg: 10 });
    b.cyl('y', 0.04, 0.3, 'steel', 2.3, 1.4, 0.2, { seg: 8 });
    b.cyl('z', 0.06, 0.03, 'glass', 2.9, 0.6, 0.59, { seg: 12 });
    b.tor('z', 0.07, 0.012, 'brass', 2.9, 0.6, 0.6, { seg: 12, tube: 4 });
    for (const [x, z] of [[-3.0, 0.55], [-2.55, 0.55]]) b.cyl('y', 0.12, 0.45, 'steel', x, 0.42 + 0.225, z, { seg: 12 });
    b.slab(4.2, 0.04, 0.25, 'galv', -0.9, 2.13, 0.52);
    b.cyl('x', 0.03, 4.2, 'cable', -0.9, 2.18, 0.5, { seg: 6 });
    b.cyl('x', 0.03, 4.2, 'cable', -0.9, 2.18, 0.56, { seg: 6 });
    b.tor('z', 0.06, 0.018, 'steel', -2.0, 2.0, -0.2, { seg: 10, tube: 4 });
    b.tor('z', 0.06, 0.018, 'steel', 0.2, 2.0, -0.2, { seg: 10, tube: 4 });
}
