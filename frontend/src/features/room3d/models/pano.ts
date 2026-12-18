import type { Builder } from '../kit';

// Switchboard: three cabinets on a plinth, doors, indicator lamps (instanced, coloured), meters, handles, ventilation louvres, cable tray and a label.
export function build(b: Builder): void {
    b.slab(2.4, 0.1, 0.7, 'dark', 0, 0, 0, { c: 0.012 });
    const leds = [];
    const colors = [];
    const palette = ['#cfe3f5', '#cfe3f5', '#9fb4c8', '#e8f1fb', '#d9ecff', '#cfe3f5', '#d9ecff', '#9fb4c8', '#cfe3f5'];
    const louvres = [];
    const handles = [];
    for (let k = 0; k < 3; k += 1) {
        const x = -0.8 + k * 0.8;
        b.slab(0.78, 1.9, 0.66, 'paint', x, 0.1, 0, { c: 0.03 });
        b.slab(0.68, 1.62, 0.02, 'galv', x, 0.3, 0.335, { c: 0.006 });
        b.slab(0.7, 0.05, 0.56, 'graphite', x, 2.0, 0, { c: 0.01 });
        handles.push({ x: x + 0.28, y: 1.1, z: 0.37 });
        for (let r = 0; r < 3; r += 1) for (let c = 0; c < 3; c += 1) {
            leds.push({ x: x - 0.2 + c * 0.1, y: 1.72 - r * 0.1, z: 0.35, rx: 90 });
            colors.push(palette[(k * 3 + r + c * 2) % palette.length]);
        }
        for (let m = 0; m < 2; m += 1) {
            b.cyl('z', 0.07, 0.03, 'steel', x - 0.15 + m * 0.3, 1.38, 0.34, { seg: 18 });
            b.cyl('z', 0.058, 0.012, 'glass', x - 0.15 + m * 0.3, 1.38, 0.355, { seg: 18 });
        }
        for (let l = 0; l < 6; l += 1) louvres.push({ x, y: 0.42 + l * 0.04, z: 0.345 });
        b.slab(0.12, 0.08, 0.02, 'yellow', x - 0.22, 0.9, 0.35, { c: 0.004 });
    }
    b.inst(b.cylShape(0.018, 0.02, 8), 'led', leds, { colors });
    b.inst(b.boxShape(0.5, 0.012, 0.014, 0.002), 'dark', louvres);
    b.inst(b.cylShape(0.014, 0.28, 6), 'steel', handles);
    b.slab(2.4, 0.03, 0.34, 'galv', 0, 2.05, 0, { c: 0.005 });
    b.cyl('x', 0.035, 2.4, 'cable', 0, 2.11, -0.08, { seg: 6 });
    b.cyl('x', 0.035, 2.4, 'cable', 0, 2.11, 0.04, { seg: 6 });
    b.cyl('x', 0.03, 2.4, 'cable', 0, 2.11, 0.14, { seg: 6 });
    b.plate(0, 0.62, 0.345, '+z', 0.2, 0.1);
}
