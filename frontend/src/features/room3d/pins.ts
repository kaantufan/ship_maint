// Status pins of the 3D view. A pin is made of plain page elements over the picture, so a resting view costs nothing:
// a ring on the floor under the machine (it pulses calmly), a dot on the machine's own top, a thin stem up to a badge with the number of jobs.
// The badges are arranged so that no two touch: each goes straight above its dot, higher or lower when another is in the way, and only a
// crowd pushes one beside its machine on a slanted stem. Everything is styled inline (no stylesheet), the pulse uses the Web Animations API.
import type { Theme } from './three-types';

export type PinLevel = 'overdue' | 'soon';

export const PIN_R = 18; // badge radius
export const PIN_LIFT = 38; // default height of a badge above the machine's top
export const PIN_APART = 40; // least distance between two badge centres
/** the floor ring is a 100 px rounded square in the page that is slanted onto the floor */
export const RING = 100;

type Rgb = readonly [number, number, number];
const COLORS: Record<Theme, { overdue: Rgb; soon: Rgb; panel: Rgb; accent: Rgb; onOverdue: Rgb; onSoon: Rgb }> = {
    dark: { overdue: [242, 119, 110], soon: [229, 169, 61], panel: [13, 27, 44], accent: [108, 196, 212], onOverdue: [7, 18, 31], onSoon: [5, 14, 25] },
    light: { overdue: [185, 28, 28], soon: [217, 119, 6], panel: [255, 255, 255], accent: [10, 90, 112], onOverdue: [255, 255, 255], onSoon: [11, 30, 51] },
};
const rgb = (c: Rgb, a = 1): string => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

// ------------------------------------------------------------------ arrangement (pure)
export interface PinProbe {
    /** the dot: the machine's own top at its centre, in pixels */
    fx: number;
    fy: number;
    /** the machine's outline on screen (left and right edge) */
    x0: number;
    x1: number;
}
export interface Spot { x: number; cy: number; fx: number; fy: number }

const touch = (a: Spot, b: Spot): boolean => Math.hypot(a.x - b.x, a.cy - b.cy) < PIN_APART;
// distance from a point to the stem of `a` (the line from its dot to its badge)
const stemDist = (px: number, py: number, a: Spot): number => {
    const vx = a.x - a.fx, vy = a.cy - a.fy, k = Math.max(0, Math.min(1, ((px - a.fx) * vx + (py - a.fy) * vy) / (vx * vx + vy * vy || 1)));
    return Math.hypot(px - a.fx - vx * k, py - a.fy - vy * k);
};
const crowds = (a: Spot, b: Spot): boolean => touch(a, b) || stemDist(b.x, b.cy, a) < PIN_R + 2 || stemDist(a.x, a.cy, b) < PIN_R + 2;

/** candidate badge positions for one pin, in order of preference, on a picture `width` px wide */
export function spotsFor(p: PinProbe, width: number): Spot[] {
    const edge = Math.min(8, (p.x1 - p.x0) / 2), lo = p.x0 + edge, hi = p.x1 - edge, out: Spot[] = [];
    const at = (x: number, up: number): Spot => ({ x, cy: Math.max(PIN_R + 2, Math.min(p.fy - 24, p.fy - PIN_LIFT - up)), fx: p.fx, fy: p.fy });
    for (const up of [0, 14, 28, 42, 56, 70, 84, 98, 112, 126, -10]) for (const dx of [0, 14, -14, 28, -28, 42, -42]) out.push(at(Math.max(lo, Math.min(hi, p.fx + dx)), up));
    for (const dx of [-60, 60, -90, 90, -120, 120]) for (const up of [0, 28, 56, 84]) out.push(at(Math.max(PIN_R + 4, Math.min(width - PIN_R - 4, p.fx + dx)), up));
    return out;
}

/**
 * The first set of spots, in order of preference, where no two pins get in each other's way. The search is capped (3000 tries) so a crowd
 * never costs a frame; past the cap it settles for badges that merely do not touch, then for the first free spot of each.
 */
export function arrange(list: readonly PinProbe[], width: number): Spot[] {
    const opts = list.map((p) => spotsFor(p, width)), pick: Spot[] = [];
    let visits = 0;
    const fit = (i: number, conflict: (a: Spot, b: Spot) => boolean): boolean => {
        if (i === list.length) return true;
        for (const c of opts[i]) {
            if (++visits > 3000) return false;
            if (pick.slice(0, i).some((q) => conflict(c, q))) continue;
            pick[i] = c;
            if (fit(i + 1, conflict)) return true;
        }
        return false;
    };
    if (fit(0, crowds)) return pick;
    visits = 0;
    if (fit(0, touch)) return pick;
    pick.length = 0;
    opts.forEach((o, i) => { pick[i] = o.find((c) => !pick.some((q) => touch(c, q))) || o[0]; });
    return pick;
}

// ------------------------------------------------------------------ elements
export interface PinEls {
    ring: HTMLElement;
    pin: HTMLElement;
    badge: HTMLElement;
    stem: HTMLElement;
    dot: HTMLElement;
    pulse: HTMLElement;
    disk: HTMLElement;
    animation: Animation | null;
}

const abs = (el: HTMLElement, css: Partial<CSSStyleDeclaration>): HTMLElement => { el.style.position = 'absolute'; Object.assign(el.style, css); return el; };

export function createPin(doc: Document, onClick: () => void): PinEls {
    const ring = abs(doc.createElement('span'), { left: '0', top: '0', width: `${RING}px`, height: `${RING}px`, boxSizing: 'border-box', borderRadius: '14%', transformOrigin: '0 0', transform: 'scale(0)', pointerEvents: 'none', zIndex: '0' });
    const pulse = abs(doc.createElement('span'), { inset: '-4px', borderRadius: '14%', opacity: '0' });
    ring.append(pulse);
    const pin = abs(doc.createElement('span'), { left: '0', top: '0', width: '0', height: '0', pointerEvents: 'none', zIndex: '1' });
    const stem = abs(doc.createElement('span'), { left: '-1px', bottom: '0', width: '2px', transformOrigin: '50% 100%' });
    const dot = abs(doc.createElement('span'), { left: '-5px', top: '-5px', width: '10px', height: '10px', borderRadius: '50%' });
    const badge = abs(doc.createElement('span'), { width: '44px', height: '44px', display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'auto', cursor: 'pointer', isolation: 'isolate', font: '700 15px/1 ui-monospace, SFMono-Regular, Menlo, monospace' });
    const disk = abs(doc.createElement('span'), { inset: '6px', borderRadius: '50%', zIndex: '-1' });
    badge.append(disk);
    badge.addEventListener('click', onClick);
    pin.append(stem, dot, badge);
    return { ring, pin, badge, stem, dot, pulse, disk, animation: null };
}

/** colours, count and selection of a pin; `pulse` turns the calm ring pulse on (it stays still under reduced motion) */
export function stylePin(els: PinEls, o: { level: PinLevel; count: number; theme: Theme; selected: boolean; pulse: boolean }): void {
    const c = COLORS[o.theme];
    const col = c[o.level];
    els.ring.style.border = `4px solid ${rgb(col, 0.9)}`;
    els.ring.style.background = rgb(col, 0.12);
    els.pulse.style.border = `4px solid ${rgb(col)}`;
    els.stem.style.background = rgb(col);
    els.dot.style.background = rgb(col);
    els.dot.style.boxShadow = `0 0 0 2px ${rgb(c.panel)}`;
    els.disk.style.background = rgb(col);
    els.disk.style.boxShadow = o.selected ? `0 0 0 2px ${rgb(c.panel)}, 0 0 0 5px ${rgb(c.accent)}` : `0 0 0 2px ${rgb(c.panel)}`;
    els.badge.style.color = rgb(o.level === 'overdue' ? c.onOverdue : c.onSoon);
    els.badge.textContent = '';
    els.badge.append(els.disk);
    if (o.count > 0) els.badge.append(String(o.count));
    els.pin.style.zIndex = o.selected ? '2' : '1';
    const canAnimate = typeof els.pulse.animate === 'function';
    if (o.pulse && canAnimate) {
        if (!els.animation) els.animation = els.pulse.animate([{ transform: 'scale(1)', opacity: 0.6 }, { transform: 'scale(1.35)', opacity: 0, offset: 0.7 }, { transform: 'scale(1.35)', opacity: 0 }], { duration: 2500, iterations: Infinity, easing: 'ease-out' });
    } else if (els.animation) {
        els.animation.cancel();
        els.animation = null;
    }
}

export interface PinPlacement {
    probe: PinProbe;
    spot: Spot;
    /** CSS matrix that slants the ring onto the floor */
    ringMatrix: string;
    gone: boolean;
}

export function placePin(els: PinEls, p: PinPlacement): void {
    const { fx, fy } = p.probe;
    const sway = p.spot.x - fx, lift = fy - p.spot.cy;
    els.pin.style.transform = `translate3d(${fx.toFixed(1)}px, ${fy.toFixed(1)}px, 0)`;
    els.badge.style.left = `${(-22 + sway).toFixed(1)}px`;
    els.badge.style.top = `${(-22 - lift).toFixed(1)}px`;
    els.stem.style.height = `${Math.max(0, Math.hypot(sway, lift) - (PIN_R - 1)).toFixed(1)}px`;
    els.stem.style.transform = `rotate(${((Math.atan2(sway, lift) * 180) / Math.PI).toFixed(1)}deg)`;
    els.ring.style.transform = p.ringMatrix;
    const v = p.gone ? 'hidden' : 'visible';
    els.pin.style.visibility = v;
    els.ring.style.visibility = v;
}

export function removePin(els: PinEls): void {
    if (els.animation) els.animation.cancel();
    els.ring.remove();
    els.pin.remove();
}
