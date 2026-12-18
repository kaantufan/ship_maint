import type { Builder } from '../kit';

// Generator set: engine, alternator, radiator, control box and silencer on one common frame.
export function build(b: Builder): void {
    b.skid(3.8, 1.3, 0, 'dark');
    for (const x of [-1.6, 0, 1.6]) for (const z of [-0.5, 0.5]) b.cyl('y', 0.07, 0.08, 'rubber', x, 0.18, z, { seg: 10 });
    b.slab(1.5, 0.75, 0.85, 'paint', -1.1, 0.2, 0, { c: 0.07 });
    for (let i = 0; i < 4; i += 1) {
        b.slab(0.3, 0.2, 0.62, 'galv', -1.55 + i * 0.36, 0.95, 0, { c: 0.03 });
        b.slab(0.24, 0.1, 0.5, 'paint', -1.55 + i * 0.36, 1.15, 0, { c: 0.02 });
    }
    b.cyl('x', 0.1, 1.4, 'insul', -1.1, 1.05, -0.4, { seg: 14 });
    b.cyl('x', 0.16, 0.3, 'graphite', -1.95, 1.0, -0.4, { seg: 16, r2: 0.2 });
    b.cyl('y', 0.14, 0.4, 'steel', -1.3, 1.38, 0.28, { seg: 14 });
    b.cyl('x', 0.5, 0.35, 'dark', -0.25, 0.68, 0, { seg: 22 });
    b.slab(0.2, 0.95, 1.05, 'graphite', -2.05, 0.2, 0, { c: 0.03 });
    const ribs = [];
    for (let i = 0; i < 14; i += 1) ribs.push({ x: -2.17, y: 0.34 + i * 0.065, z: 0 });
    b.inst(b.boxShape(0.02, 0.03, 0.96, 0.004), 'steel', ribs);
    b.cyl('x', 0.38, 0.05, 'galv', -2.25, 0.68, 0, { seg: 18 });
    b.cyl('x', 0.5, 1.1, 'paint', 0.55, 0.7, 0, { seg: 26 });
    const rings = [];
    for (let i = 0; i < 6; i += 1) rings.push({ x: 0.2 + i * 0.2, y: 0.7, z: 0, rz: 90 });
    b.inst(b.cylShape(0.515, 0.02, 24), 'paint', rings);
    b.slab(0.6, 0.3, 0.5, 'paint', 0.7, 1.2, 0, { c: 0.04 });
    b.cyl('x', 0.4, 0.2, 'graphite', 1.2, 0.7, 0, { seg: 20, r2: 0.3 });
    b.plate(0.35, 0.78, 0.505, '+z', 0.2, 0.1);
    b.slab(0.34, 0.55, 0.5, 'graphite', 1.65, 0.14, 0, { c: 0.03 });
    b.inst(b.cylShape(0.02, 0.02, 8), 'led', [{ x: 1.83, y: 0.62, z: 0.1, rz: 90 }, { x: 1.83, y: 0.55, z: 0.1, rz: 90 }, { x: 1.83, y: 0.48, z: 0.1, rz: 90 }], { colors: ['#cfe3f5', '#9fb4c8', '#d9ecff'] });
    b.pipe([[-1.55, 1.1, -0.4], [-1.55, 1.62, -0.35], [0.0, 1.62, -0.35]], 0.07, 'insul');
    b.cyl('x', 0.2, 1.2, 'galv', 0.6, 1.62, -0.35, { seg: 18 });
    b.dome('x', 0.2, 0.08, 'galv', 1.2, 1.62, -0.35, 1);
    b.pipe([[0.6, 1.8, -0.35], [0.6, 1.95, -0.35]], 0.06, 'steel');
    b.tor('z', 0.06, 0.018, 'steel', -0.8, 1.52, 0.05, { seg: 10, tube: 4 });
    b.tor('z', 0.06, 0.018, 'steel', 0.85, 1.52, 0.05, { seg: 10, tube: 4 });
}
