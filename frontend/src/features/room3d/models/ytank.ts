import type { Builder } from '../kit';

// Horizontal tank: cylindrical shell on saddles, dished ends, stiffening rings, manway, nozzles, drain and level gauge.
export function build(b: Builder): void {
    b.cyl('x', 0.62, 2.6, 'paint', 0, 0.92, 0, { seg: 30 });
    b.dome('x', 0.62, 0.2, 'paint', -1.3, 0.92, 0, -1, { seg: 30 });
    b.dome('x', 0.62, 0.2, 'paint', 1.3, 0.92, 0, 1, { seg: 30 });
    for (const x of [-0.4, 0.4, 1.0]) b.tor('x', 0.625, 0.018, 'graphite', x, 0.92, 0, { seg: 30, tube: 4 });
    b.plate(-0.1, 0.92, 0.62, '+z', 0.22, 0.11);
    for (const x of [-0.85, 0.85]) {
        b.slab(0.26, 0.3, 1.0, 'dark', x, 0, 0, { c: 0.02 });
        b.tor('x', 0.64, 0.02, 'steel', x, 0.92, 0, { seg: 30, tube: 4 });
    }
    b.cyl('y', 0.22, 0.14, 'galv', 0.25, 1.56, 0, { seg: 18 });
    b.cyl('y', 0.25, 0.04, 'steel', 0.25, 1.64, 0, { seg: 18 });
    b.boltRing('y', 0.2, 8, 0.25, 1.67, 0, 0.022);
    b.pipe([[-0.65, 1.5, 0], [-0.65, 1.72, 0]], 0.06, 'steel');
    b.pipe([[0.8, 1.5, 0.1], [0.8, 1.68, 0.1]], 0.045, 'brass');
    b.pipe([[-0.2, 0.3, 0.0], [-0.2, 0.22, 0.0]], 0.05, 'steel');
    b.cyl('y', 0.06, 0.1, 'red', -0.2, 0.14, 0, { seg: 12 });
    b.handwheel(-0.2, 0.24, 0, 0.06, 'red');
    b.cyl('y', 0.03, 0.8, 'glass', 1.5, 0.9, 0.27, { seg: 8 });
    b.cyl('y', 0.02, 0.42, 'yellow', 1.5, 0.71, 0.27, { seg: 6 });
    for (const y of [0.48, 1.32]) { b.slab(0.08, 0.08, 0.08, 'brass', 1.5, y - 0.04, 0.27, { c: 0.01 }); b.cyl('x', 0.02, 0.18, 'brass', 1.42, y, 0.27, { seg: 6 }); }
}
