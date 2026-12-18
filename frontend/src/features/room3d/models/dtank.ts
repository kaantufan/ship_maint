import type { Builder } from '../kit';

// Vertical tank: dished top and bottom, legs, stiffening bands, manway, connection pipes, ladder and level gauge.
export function build(b: Builder): void {
    b.cyl('y', 0.8, 1.9, 'paint', 0, 1.15, 0, { seg: 30 });
    b.dome('y', 0.8, 0.18, 'paint', 0, 0.2, 0, -1, { seg: 30 });
    b.dome('y', 0.8, 0.24, 'paint', 0, 2.1, 0, 1, { seg: 30 });
    for (const y of [0.7, 1.6]) b.tor('y', 0.805, 0.02, 'graphite', 0, y, 0, { seg: 30, tube: 4 });
    for (let k = 0; k < 4; k += 1) {
        const a = (k * Math.PI) / 2 + Math.PI / 4;
        const x = Math.cos(a) * 0.6, z = Math.sin(a) * 0.6;
        b.cyl('y', 0.06, 0.4, 'dark', x, 0.2, z, { seg: 10 });
        b.slab(0.2, 0.03, 0.2, 'dark', x, 0, z, { c: 0.008 });
    }
    b.plate(0, 1.0, 0.805, '+z', 0.22, 0.11);
    b.cyl('y', 0.2, 0.1, 'galv', 0.25, 2.3, 0.1, { seg: 18 });
    b.boltRing('y', 0.17, 8, 0.25, 2.36, 0.1, 0.022);
    b.cyl('y', 0.04, 0.08, 'steel', 0.25, 2.42, 0.1, { seg: 8 });
    b.pipe([[-0.45, 2.15, 0.25], [-0.45, 2.55, 0.25]], 0.06, 'steel');
    b.pipe([[0.5, 2.1, -0.3], [0.5, 2.5, -0.3]], 0.045, 'brass');
    b.pipe([[0.8, 0.38, 0], [1.0, 0.38, 0], [1.0, 0.1, 0]], 0.07, 'steel');
    b.cyl('y', 0.07, 0.12, 'red', 1.0, 0.26, 0, { seg: 12 });
    b.handwheel(1.0, 0.38, 0, 0.07, 'red');
    b.cyl('y', 0.025, 1.4, 'glass', -0.5, 1.2, 0.85, { seg: 8 });
    b.cyl('y', 0.018, 0.7, 'yellow', -0.5, 0.88, 0.85, { seg: 6 });
    for (const y of [0.5, 1.9]) { b.slab(0.07, 0.08, 0.07, 'brass', -0.5, y - 0.04, 0.85, { c: 0.01 }); b.cyl('z', 0.02, 0.1, 'brass', -0.5, y, 0.8, { seg: 6 }); }
    b.cyl('y', 0.014, 1.9, 'galv', 0.1, 1.15, 0.84, { seg: 6 });
    b.cyl('y', 0.014, 1.9, 'galv', 0.34, 1.15, 0.84, { seg: 6 });
    const rungs = [];
    for (let i = 0; i < 9; i += 1) rungs.push({ x: 0.22, y: 0.35 + i * 0.2, z: 0.84, rz: 90 });
    b.inst(b.cylShape(0.01, 0.24, 6), 'galv', rungs);
}
