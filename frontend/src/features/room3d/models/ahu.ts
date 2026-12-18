import type { Builder } from '../kit';

// Air handling unit: mixing box, filter, coil, fan and outlet sections with doors and handles (instanced), duct connections and coil pipes.
export function build(b: Builder): void {
    const sections = [0.9, 0.7, 0.8, 1.2, 0.6];
    let x = -2.1;
    b.skid(4.2, 1.3, 0, 'dark');
    const handles = [];
    for (const len of sections) {
        const cx = x + len / 2;
        b.slab(len - 0.02, 1.25, 1.2, 'paint', cx, 0.15, 0, { c: 0.04 });
        b.slab(len * 0.72, 0.82, 0.03, 'galv', cx, 0.38, 0.605, { c: 0.008 });
        handles.push({ x: cx - len * 0.28, y: 0.78, z: 0.64 }, { x: cx - len * 0.28, y: 0.48, z: 0.64 });
        x += len;
    }
    b.inst(b.boxShape(0.03, 0.12, 0.05, 0.006), 'steel', handles);
    b.slab(0.1, 0.62, 0.9, 'rubber', -2.14, 0.5, 0, { c: 0.01 });
    b.slab(0.5, 0.6, 0.88, 'galv', -2.43, 0.5, 0, { c: 0.02 });
    b.slab(0.6, 0.7, 0.04, 'galv', -2.43, 0.45, 0.46, { c: 0.01 });
    b.slab(0.9, 0.28, 0.9, 'galv', -1.65, 1.4, 0, { c: 0.02 });
    b.slab(0.8, 0.5, 0.7, 'galv', 1.35, 1.4, 0, { c: 0.02 });
    b.slab(0.8, 0.1, 0.9, 'rubber', 1.35, 1.4, 0, { c: 0.01 });
    b.slab(0.1, 0.55, 0.8, 'galv', 1.9, 0.55, 0, { c: 0.02 });
    const louvres = [];
    for (let i = 0; i < 6; i += 1) louvres.push({ x: -1.65, y: 1.5 + i * 0.0, z: -0.34 + i * 0.136, rx: 0 });
    b.inst(b.boxShape(0.78, 0.015, 0.1, 0.003), 'steel', louvres.map((l) => ({ ...l, y: 1.46 })));
    b.pipe([[-0.1, 0.5, 0.66], [-0.1, 0.5, 0.95], [0.1, 0.5, 0.95]], 0.04, 'blue');
    b.pipe([[0.0, 1.0, 0.66], [0.0, 1.0, 0.95], [0.1, 1.0, 0.95]], 0.04, 'red');
    b.pipe([[-0.2, 0.22, 0.4], [-0.2, 0.22, 0.75], [-0.5, 0.18, 0.75]], 0.025, 'steel');
    b.cyl('z', 0.2, 0.05, 'graphite', 1.0, 0.8, 0.62, { seg: 18 });
    b.plate(1.2, 1.0, 0.62, '+z', 0.18, 0.09);
    b.cyl('y', 0.03, 0.1, 'rubber', -1.9, 0.16, 0.5, { seg: 8 });
}
