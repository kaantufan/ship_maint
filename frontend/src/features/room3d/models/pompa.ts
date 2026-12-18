import type { Builder } from '../kit';

// Centrifugal pump: motor, coupling guard, bearing housing, volute casing, flanged suction and discharge and a gauge on a common base.
export function build(b: Builder): void {
    b.slab(2.1, 0.1, 0.7, 'dark', 0, 0, 0, { c: 0.02 });
    b.boltRow('y', 5, -0.9, 0.11, -0.3, 0.45, 0, 0).boltRow('y', 5, -0.9, 0.11, 0.3, 0.45, 0, 0);
    b.emotor(-0.55, 0.39, 0, 1.0, 0.25, 'paint');
    b.cyl('x', 0.16, 0.3, 'yellow', 0.05, 0.39, 0, { seg: 16 });
    b.cyl('x', 0.12, 0.3, 'galv', 0.32, 0.39, 0, { seg: 14 });
    b.cyl('x', 0.33, 0.22, 'paint', 0.64, 0.39, 0, { seg: 26 });
    b.cyl('x', 0.28, 0.1, 'galv', 0.8, 0.39, 0, { seg: 26 });
    b.boltRing('x', 0.3, 10, 0.72, 0.39, 0, 0.022);
    b.cyl('x', 0.16, 0.4, 'paint', 0.99, 0.39, 0, { seg: 18 });
    b.flange('x', 0.2, 1.17, 0.39, 0, 'steel', 8);
    b.slab(0.4, 0.16, 0.34, 'paint', 0.64, 0.1, 0, { c: 0.03 });
    b.cyl('y', 0.12, 0.36, 'paint', 0.6, 0.87, 0, { seg: 16 });
    b.flange('y', 0.19, 0.6, 1.0, 0, 'steel', 8);
    b.cyl('y', 0.025, 0.14, 'steel', 0.76, 0.76, 0, { seg: 6 });
    b.gauge(0.76, 0.88, 0.0, '+z', 0.06);
    b.cyl('y', 0.03, 0.05, 'brass', 0.64, 0.05, 0.12, { seg: 6 });
    b.plate(-0.55, 0.5, 0.26, '+z', 0.16, 0.08);
}
