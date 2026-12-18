import type { Builder } from '../kit';

// Neutral box: what a system without a known kind is drawn as. A plain painted cabinet on a plinth with a nameplate.
export function build(b: Builder): void {
    b.slab(1.4, 0.1, 1.0, 'dark', 0, 0, 0, { c: 0.012 });
    b.slab(1.34, 1.0, 0.94, 'paint', 0, 0.1, 0, { c: 0.05 });
    b.plate(0, 0.6, 0.475, '+z', 0.24, 0.12);
}
