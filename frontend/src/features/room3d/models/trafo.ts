import type { Builder } from '../kit';

// Oil-filled power transformer: tank and cover, radiator fin banks at both ends (fins instanced), conservator, finned ceramic bushings and a tap changer.
export function build(b: Builder): void {
    b.slab(1.9, 0.1, 0.9, 'dark', 0, 0.1, 0, { c: 0.015 });
    b.slab(1.04, 1.0, 0.82, 'paint', 0, 0.3, 0, { c: 0.04 });
    b.slab(1.12, 0.06, 0.9, 'galv', 0, 1.3, 0, { c: 0.01 });
    b.boltRow('y', 8, -0.49, 1.37, 0.42, 0.14, 0, 0).boltRow('y', 8, -0.49, 1.37, -0.42, 0.14, 0, 0);
    for (const [x, z] of [[-0.75, -0.5], [0.75, -0.5], [-0.75, 0.5], [0.75, 0.5]]) {
        b.cyl('z', 0.09, 0.07, 'rubber', x, 0.09, z, { seg: 14 });
        b.slab(0.14, 0.08, 0.04, 'dark', x, 0.1, z - Math.sign(z) * 0.02, { c: 0.005 });
    }
    b.tor('z', 0.05, 0.015, 'steel', -0.5, 1.4, 0.0, { seg: 10, tube: 4 });
    b.tor('z', 0.05, 0.015, 'steel', 0.5, 1.4, 0.0, { seg: 10, tube: 4 });
    b.plate(0.0, 0.8, 0.415, '+z', 0.28, 0.14);
    const fins = [];
    for (const s of [-1, 1]) {
        for (let i = 0; i < 12; i += 1) fins.push({ x: s * 0.77, y: 0.75, z: -0.4 + i * 0.073 });
        b.cyl('z', 0.05, 0.85, 'galv', s * 0.62, 1.22, 0, { seg: 10 });
        b.cyl('z', 0.05, 0.85, 'galv', s * 0.62, 0.34, 0, { seg: 10 });
        b.cyl('x', 0.05, 0.22, 'galv', s * 0.55, 1.22, 0, { seg: 10 });
        b.cyl('x', 0.05, 0.22, 'galv', s * 0.55, 0.34, 0, { seg: 10 });
    }
    b.inst(b.boxShape(0.26, 0.9, 0.018, 0.004), 'paint', fins);
    b.cyl('x', 0.17, 1.3, 'paint', 0, 1.78, 0.02, { seg: 20 });
    b.dome('x', 0.17, 0.06, 'paint', -0.65, 1.78, 0.02, -1);
    b.dome('x', 0.17, 0.06, 'paint', 0.65, 1.78, 0.02, 1);
    for (const x of [-0.4, 0.4]) b.slab(0.06, 0.4, 0.06, 'galv', x, 1.36, 0.02, { c: 0.01 });
    b.pipe([[0.0, 1.36, 0.0], [0.0, 1.62, 0.0]], 0.045, 'steel');
    b.cyl('z', 0.07, 0.1, 'brass', 0.0, 1.5, 0.3, { seg: 12 });
    b.cyl('x', 0.09, 0.03, 'glass', 0.7, 1.78, 0.02, { seg: 14 });
    const hv = [[-0.38, -0.2], [0.0, -0.2], [0.38, -0.2]];
    for (const [x, z] of hv) {
        const prof: [number, number][] = [[0.05, 0], [0.07, 0.03], [0.05, 0.06], [0.05, 0.12], [0.1, 0.15], [0.05, 0.19], [0.05, 0.25], [0.1, 0.28], [0.05, 0.32], [0.05, 0.38], [0.1, 0.41], [0.05, 0.45], [0.05, 0.52], [0.1, 0.55], [0.05, 0.59], [0.04, 0.62]];
        b.cyl('y', 0.1, 0.08, 'brass', x, 1.37, z, { seg: 14 });
        b.lathe(prof, 'ceramic', x, 1.4, z, { seg: 14 });
        b.cyl('y', 0.03, 0.08, 'brass', x, 2.05, z, { seg: 8 });
    }
    for (const x of [-0.3, -0.1, 0.1, 0.3]) {
        b.cyl('y', 0.05, 0.06, 'brass', x, 1.34, 0.28, { seg: 10 });
        b.lathe([[0.04, 0], [0.06, 0.03], [0.04, 0.06], [0.04, 0.14], [0.065, 0.17], [0.04, 0.2], [0.04, 0.26], [0.03, 0.29]], 'ceramic', x, 1.4, 0.28, { seg: 10 });
    }
    b.slab(0.3, 0.55, 0.22, 'graphite', 0.2, 0.4, 0.62, { c: 0.02 });
    b.cyl('z', 0.07, 0.04, 'glass', 0.2, 0.75, 0.74, { seg: 14 });
    b.slab(0.18, 0.4, 0.1, 'galv', -0.3, 0.5, 0.45, { c: 0.01 });
}
