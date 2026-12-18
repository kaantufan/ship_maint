import type { Builder } from '../kit';

// Air-cooled chiller: frame, finned coils on both sides (fins instanced), three fans with guards on top, compressor bay and panel door.
export function build(b: Builder): void {
    b.skid(3.4, 1.3, 0, 'dark');
    b.slab(3.2, 0.1, 1.2, 'graphite', 0, 0.14, 0, { c: 0.02 });
    for (const [x, z] of [[-1.6, -0.6], [1.6, -0.6], [-1.6, 0.6], [1.6, 0.6]]) b.tor('z', 0.05, 0.015, 'yellow', x, 0.2, z, { seg: 10, tube: 4 });
    b.slab(3.2, 1.18, 1.16, 'paint', 0, 0.24, 0, { c: 0.05 });
    b.slab(3.26, 0.06, 1.22, 'galv', 0, 1.42, 0, { c: 0.01 });
    for (const s of [-1, 1]) {
        b.slab(2.8, 0.9, 0.1, 'graphite', 0, 0.36, s * 0.62, { c: 0.01 });
        const fins = [];
        for (let i = 0; i < 40; i += 1) fins.push({ x: -1.36 + i * 0.07, y: 0.82, z: s * 0.68 });
        b.inst(b.boxShape(0.014, 0.86, 0.04, 0.003), 'steel', fins);
    }
    const bars = [];
    const blades = [];
    for (const x of [-1.05, 0, 1.05]) {
        b.cyl('y', 0.43, 0.24, 'galv', x, 1.57, 0, { seg: 24, open: true });
        b.tor('y', 0.43, 0.025, 'steel', x, 1.69, 0, { seg: 24, tube: 4 });
        b.tor('y', 0.28, 0.01, 'steel', x, 1.69, 0, { seg: 20, tube: 3 });
        b.tor('y', 0.14, 0.01, 'steel', x, 1.69, 0, { seg: 16, tube: 3 });
        b.cyl('y', 0.08, 0.1, 'graphite', x, 1.6, 0, { seg: 12 });
        for (let k = 0; k < 8; k += 1) bars.push({ x, y: 1.69, z: 0, ry: k * 22.5, s: 1 });
        for (let k = 0; k < 5; k += 1) blades.push({ x, y: 1.6, z: 0, ry: k * 72 });
    }
    b.inst(b.boxShape(0.86, 0.012, 0.012, 0.002), 'steel', bars);
    b.inst(b.boxShape(0.34, 0.012, 0.11, 0.003), 'graphite', blades.map((l) => ({ ...l, x: l.x + Math.cos((l.ry * Math.PI) / 180) * 0.2, z: l.z - Math.sin((l.ry * Math.PI) / 180) * 0.2 })));
    b.slab(0.02, 0.8, 0.8, 'galv', 1.61, 0.3, 0, { c: 0.004 });
    b.slab(0.04, 0.9, 0.6, 'graphite', -1.62, 0.3, 0.1, { c: 0.01 });
    b.cyl('y', 0.025, 0.2, 'steel', -1.67, 0.8, 0.3, { seg: 6 });
    b.cyl('y', 0.025, 0.2, 'steel', 1.65, 0.7, 0.25, { seg: 6 });
    b.pipe([[-1.7, 0.4, -0.3], [-1.9, 0.4, -0.3], [-1.9, 0.9, -0.3]], 0.05, 'copper');
    b.pipe([[-1.7, 0.45, -0.1], [-1.82, 0.45, -0.1], [-1.82, 0.9, -0.1]], 0.035, 'copper');
    b.plate(-1.64, 1.0, -0.2, '-x', 0.2, 0.1);
    b.inst(b.cylShape(0.02, 0.02, 8), 'led', [{ x: 1.64, y: 1.05, z: 0.2, rz: 90 }, { x: 1.64, y: 0.98, z: 0.2, rz: 90 }], { colors: ['#cfe3f5', '#9fb4c8'] });
}
