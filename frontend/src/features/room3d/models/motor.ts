import type { Builder } from '../kit';

// Electric motor: finned body (fin rings instanced), terminal box, fan cowl, feet and lifting eye.
export function build(b: Builder): void {
    b.emotor(0, 0.43, 0, 1.2, 0.3, 'paint');
    b.slab(1.3, 0.05, 0.7, 'dark', 0.05, 0, 0, { c: 0.01 });
    b.boltRow('y', 4, -0.45, 0.06, -0.3, 0.3, 0, 0).boltRow('y', 4, -0.45, 0.06, 0.3, 0.3, 0, 0);
    b.cyl('x', 0.13, 0.12, 'steel', 0.78, 0.43, 0, { seg: 14 });
}
