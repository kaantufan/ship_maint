import type { Builder } from '../kit';

// Fire pump set: motor, pump, red pipework, hand-wheel valve, check valve, gauge and test outlets.
export function build(b: Builder): void {
    b.skid(2.6, 1.1, 0, 'dark');
    b.emotor(-0.75, 0.52, 0, 1.1, 0.28, 'paint');
    b.cyl('x', 0.17, 0.3, 'yellow', -0.05, 0.52, 0, { seg: 16 });
    b.cyl('x', 0.14, 0.26, 'galv', 0.2, 0.52, 0, { seg: 14 });
    b.cyl('x', 0.36, 0.24, 'red', 0.5, 0.52, 0, { seg: 26 });
    b.boltRing('x', 0.32, 10, 0.63, 0.52, 0, 0.022);
    b.cyl('x', 0.17, 0.35, 'red', 0.78, 0.52, 0, { seg: 18 });
    b.slab(0.4, 0.22, 0.34, 'red', 0.5, 0.14, 0, { c: 0.03 });
    b.pipe([[0.95, 0.52, 0], [1.25, 0.52, 0]], 0.11, 'red');
    b.flange('x', 0.2, 1.35, 0.52, 0, 'steel', 8);
    b.pipe([[0.5, 0.86, 0], [0.5, 1.22, 0], [0.5, 1.22, -0.42], [1.1, 1.22, -0.42]], 0.09, 'red');
    b.valve('x', 0.78, 1.22, -0.42, 0.065, 'red');
    b.cyl('x', 0.11, 0.3, 'red', 1.3, 1.22, -0.42, { seg: 14 });
    b.flange('x', 0.17, 1.46, 1.22, -0.42, 'steel', 8);
    b.cyl('z', 0.045, 0.2, 'brass', 1.12, 1.22, -0.22, { seg: 8 });
    b.cyl('z', 0.045, 0.2, 'brass', 1.12, 1.22, -0.62, { seg: 8 });
    b.cyl('y', 0.14, 0.18, 'steel', 0.5, 1.07, 0, { seg: 12 });
    b.gauge(0.5, 1.4, -0.42, '+z', 0.07);
    b.cyl('y', 0.02, 0.1, 'steel', 0.5, 1.3, -0.42, { seg: 6 });
    b.cyl('y', 0.05, 0.18, 'brass', 0.2, 0.2, 0.33, { seg: 8 });
    b.plate(-0.75, 0.62, 0.3, '+z', 0.18, 0.09);
}
