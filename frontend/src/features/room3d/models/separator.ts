import type { Builder } from '../kit';

// Separator: frame, belt drive and motor, bowl with domed cover, clamp, three pipe outlets and a sight glass.
export function build(b: Builder): void {
    b.slab(1.2, 0.12, 1.0, 'dark', 0, 0, 0, { c: 0.02 });
    b.slab(0.28, 0.4, 0.2, 'graphite', -0.5, 0.12, -0.38, { c: 0.02 });
    b.slab(0.6, 0.3, 0.38, 'galv', -0.15, 0.12, 0, { c: 0.03 });
    b.emotor(-0.5, 0.34, 0.28, 0.5, 0.13, 'paint', { noPlate: true });
    b.cyl('y', 0.38, 0.7, 'paint', 0.2, 0.47, 0, { seg: 28 });
    b.lathe([[0.38, 0], [0.37, 0.08], [0.3, 0.26], [0.18, 0.38], [0.1, 0.44]], 'paint', 0.2, 0.82, 0, { seg: 28 });
    b.tor('y', 0.39, 0.03, 'steel', 0.2, 0.84, 0, { seg: 28, tube: 5 });
    b.boltRing('y', 0.39, 12, 0.2, 0.9, 0, 0.022);
    b.cyl('z', 0.06, 0.03, 'glass', 0.2, 0.6, 0.385, { seg: 14 });
    b.tor('z', 0.07, 0.012, 'brass', 0.2, 0.6, 0.39, { seg: 14, tube: 4 });
    b.plate(0.2, 0.3, 0.385, '+z', 0.16, 0.08);
    b.pipe([[0.2, 1.24, 0], [0.2, 1.5, 0]], 0.05, 'steel');
    b.pipe([[0.12, 1.0, 0.04], [0.12, 1.4, 0.2], [0.5, 1.4, 0.2]], 0.04, 'brass');
    b.pipe([[0.28, 1.0, -0.04], [0.28, 1.34, -0.22], [0.5, 1.34, -0.22]], 0.04, 'copper');
    b.cyl('x', 0.1, 0.12, 'steel', 0.0, 0.2, 0.32, { seg: 10 });
    b.pipe([[0.5, 0.2, 0.3], [0.7, 0.2, 0.3]], 0.05, 'steel');
}
