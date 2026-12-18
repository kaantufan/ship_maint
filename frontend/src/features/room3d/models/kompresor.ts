import type { Builder } from '../kit';

// Air compressor on a receiver: two-stage compressor with finned cylinders, intercooler, motor and belt guard on a horizontal tank.
export function build(b: Builder): void {
    b.cyl('x', 0.4, 2.2, 'paint', 0, 0.62, 0, { seg: 26 });
    b.dome('x', 0.4, 0.14, 'paint', -1.1, 0.62, 0, -1);
    b.dome('x', 0.4, 0.14, 'paint', 1.1, 0.62, 0, 1);
    for (const x of [-0.7, 0.7]) { b.slab(0.2, 0.22, 0.8, 'dark', x, 0, 0, { c: 0.02 }); b.tor('x', 0.405, 0.016, 'steel', x, 0.62, 0, { seg: 26, tube: 4 }); }
    b.cyl('y', 0.03, 0.12, 'brass', 0.9, 0.16, 0, { seg: 8 });
    b.cyl('x', 0.12, 0.05, 'galv', -1.27, 0.62, 0, { seg: 16 });
    b.gauge(1.1, 0.8, 0.2, '+z', 0.06);
    b.plate(0.1, 0.62, 0.405, '+z', 0.2, 0.1);
    b.slab(0.9, 0.36, 0.5, 'paint', -0.3, 0.97, 0, { c: 0.05 });
    b.cyl('y', 0.14, 0.45, 'galv', -0.55, 1.35, 0.1, { seg: 16 });
    b.cyl('y', 0.09, 0.42, 'galv', -0.15, 1.32, 0.1, { seg: 14 });
    const fins = [];
    for (let i = 0; i < 6; i += 1) { fins.push({ x: -0.55, y: 1.17 + i * 0.07, z: 0.1 }); fins.push({ x: -0.15, y: 1.14 + i * 0.07, z: 0.1 }); }
    b.inst(b.cylShape(0.17, 0.016, 14), 'steel', fins.map((f, i) => (i % 2 ? { ...f, s: 0.7 } : f)));
    b.pipe([[-0.55, 1.58, 0.1], [-0.55, 1.68, 0.1], [-0.15, 1.68, 0.1], [-0.15, 1.54, 0.1]], 0.04, 'copper', { flange: false });
    b.cyl('y', 0.05, 0.18, 'brass', 0.2, 1.12, 0, { seg: 8 });
    b.cyl('y', 0.035, 0.08, 'red', 0.2, 1.26, 0, { seg: 8 });
    b.slab(1.0, 0.07, 0.5, 'dark', 0.62, 1.02, 0, { c: 0.01 });
    b.emotor(0.62, 1.37, 0, 0.8, 0.2, 'paint', { noPlate: true });
    b.slab(1.05, 0.52, 0.1, 'yellow', 0.18, 1.06, 0.3, { c: 0.02 });
    b.boltRow('z', 4, -0.2, 1.4, 0.36, 0.26, 0, 0);
}
