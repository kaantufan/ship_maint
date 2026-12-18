import type { Builder } from '../kit';

// Boiler: insulated horizontal shell on a frame, burner and fan on the front door, flue, steam header, safety valve, level gauge and manway.
export function build(b: Builder): void {
    b.skid(2.9, 1.3, 0, 'dark');
    for (const x of [-0.8, 0.8]) b.slab(0.25, 0.32, 1.1, 'dark', x, 0.14, 0, { c: 0.02 });
    b.cyl('x', 0.68, 2.2, 'insul', 0, 1.14, 0, { seg: 30 });
    const bands = [];
    for (let i = 0; i < 6; i += 1) bands.push({ x: -0.85 + i * 0.34, y: 1.14, z: 0, rz: 90 });
    b.inst(b.cylShape(0.7, 0.04, 30), 'steel', bands);
    b.dome('x', 0.68, 0.22, 'paint', 1.1, 1.14, 0, 1, { seg: 30 });
    b.cyl('x', 0.72, 0.14, 'paint', -1.12, 1.14, 0, { seg: 30 });
    b.boltRing('x', 0.62, 16, -1.2, 1.14, 0, 0.022);
    b.cyl('z', 0.2, 0.06, 'galv', 0.3, 1.14, 0.7, { seg: 18 });
    b.boltRing('z', 0.17, 8, 0.3, 1.14, 0.74, 0.02);
    b.plate(0.75, 0.95, 0.69, '+z', 0.24, 0.12);
    b.cyl('x', 0.28, 0.6, 'graphite', -1.52, 1.14, 0, { seg: 20, r2: 0.2 });
    b.cyl('z', 0.3, 0.22, 'paint', -1.4, 1.54, 0.0, { seg: 22 });
    b.slab(0.4, 0.3, 0.3, 'graphite', -1.55, 1.5, 0.25, { c: 0.03 });
    b.cyl('x', 0.08, 0.35, 'steel', -1.85, 1.14, 0, { seg: 10 });
    b.slab(0.34, 0.5, 0.22, 'graphite', -1.3, 0.14, 0.62, { c: 0.03 });
    b.inst(b.cylShape(0.02, 0.02, 8), 'led', [{ x: -1.3, y: 0.55, z: 0.745, rx: 90 }, { x: -1.22, y: 0.55, z: 0.745, rx: 90 }, { x: -1.38, y: 0.55, z: 0.745, rx: 90 }], { colors: ['#cfe3f5', '#9fb4c8', '#d9ecff'] });
    b.pipe([[0.85, 1.75, 0], [0.85, 2.4, 0]], 0.2, 'steel');
    b.cyl('y', 0.23, 0.05, 'steel', 0.85, 2.4, 0, { seg: 18 });
    b.cyl('y', 0.25, 0.08, 'graphite', 0.85, 1.8, 0, { seg: 18 });
    b.cyl('x', 0.16, 1.2, 'steel', 0.1, 1.98, 0, { seg: 16 });
    b.cyl('y', 0.06, 0.3, 'brass', -0.3, 2.2, 0, { seg: 10 });
    b.cyl('y', 0.04, 0.08, 'red', -0.3, 2.4, 0, { seg: 8 });
    b.cyl('x', 0.015, 0.2, 'red', -0.38, 2.35, 0, { seg: 6 });
    b.cyl('y', 0.025, 0.5, 'glass', -0.7, 1.58, 0.77, { seg: 8 });
    b.cyl('y', 0.018, 0.25, 'yellow', -0.7, 1.46, 0.77, { seg: 6 });
    for (const y of [1.3, 1.85]) b.slab(0.07, 0.07, 0.07, 'brass', -0.7, y - 0.03, 0.77, { c: 0.01 });
    b.gauge(0.5, 1.95, 0.2, '+z', 0.08);
    b.pipe([[1.1, 0.5, 0.7], [1.45, 0.5, 0.7], [1.45, 1.3, 0.7]], 0.06, 'blue');
    b.valve('x', 1.2, 0.5, 0.7, 0.045, 'blue');
}
