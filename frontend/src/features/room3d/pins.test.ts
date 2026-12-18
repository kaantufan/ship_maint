import { describe, expect, it, vi } from 'vitest';
import { arrange, createPin, pinRadius, pinReach, placePin, removePin, spotsFor, stylePin, type PinProbe, type Spot } from './pins';

const probe = (fx: number, fy = 300): PinProbe => ({ fx, fy, x0: fx - 40, x1: fx + 40 });
const style = { level: 'overdue', count: 3, theme: 'dark', selected: false, pulse: false, width: 800 } as const;
const place = { probe: probe(100), spot: { x: 130, cy: 240, fx: 100, fy: 300 }, ringMatrix: 'matrix(1, 0, 0, 1, 0, 0)', gone: false };

describe('arrange', () => {
    it('puts a single badge straight above its dot', () => {
        const [s] = arrange([probe(200)], 800);
        expect(s.x).toBe(200);
        expect(s.fy - s.cy).toBe(38);
    });

    it('keeps crowded badges from touching', () => {
        const list = [probe(200), probe(210), probe(220), probe(230), probe(240), probe(250)];
        const picked = arrange(list, 800);
        for (let i = 0; i < picked.length; i += 1) for (let j = i + 1; j < picked.length; j += 1) {
            expect(Math.hypot(picked[i].x - picked[j].x, picked[i].cy - picked[j].cy)).toBeGreaterThanOrEqual(2 * pinRadius(800) + 4);
        }
    });

    it('settles for something when no layout is free of stems crossing', () => {
        const list = Array.from({ length: 80 }, (_, i) => probe(300 + (i % 4), 300 + (i % 3)));
        expect(arrange(list, 800)).toHaveLength(80);
    });

    it('offers spots inside the picture', () => {
        for (const s of spotsFor(probe(10), 100)) expect(s.cy).toBeGreaterThanOrEqual(pinRadius(100) + 2);
    });

    it('uses smaller badges, held closer to their machines, on a narrow picture', () => {
        expect(pinRadius(390)).toBeLessThan(pinRadius(1200));
        const [wide] = arrange([probe(200)], 800), [narrow] = arrange([probe(200)], 390);
        expect(wide.fy - wide.cy).toBeGreaterThan(narrow.fy - narrow.cy);
    });
});

describe('pinReach', () => {
    const spot: Spot = { x: 200, cy: 200, fx: 200, fy: 262 };

    it('is inside on the badge, the stem and the dot, and outside elsewhere', () => {
        expect(pinReach(200, 200, spot, 800)).toBeLessThan(0); // badge centre
        expect(pinReach(200, 235, spot, 800)).toBeLessThan(0); // stem
        expect(pinReach(200, 262, spot, 800)).toBeLessThan(0); // dot
        expect(pinReach(300, 230, spot, 800)).toBeGreaterThan(0);
        expect(pinReach(200, 330, spot, 800)).toBeGreaterThan(0);
    });

    it('keeps a 44 px target on the badge even when it is drawn small', () => {
        expect(pinReach(200 + 21, 200, spot, 390)).toBeLessThan(0);
        expect(pinReach(200 + 23, 200, spot, 390)).toBeGreaterThan(0);
    });

    it('copes with a stem of no length', () => {
        const flat: Spot = { x: 50, cy: 50, fx: 50, fy: 50 };
        expect(pinReach(50, 50, flat, 800)).toBeLessThan(0);
    });
});

describe('pin elements', () => {
    it('never takes pointer events, so the canvas gets every touch and drag', () => {
        const pin = createPin(document);
        for (const el of [pin.ring, pin.pin, pin.badge, pin.stem, pin.dot, pin.disk]) expect(el.style.pointerEvents).toBe('none');
    });

    it('styles a pin by level, count and selection, sizes it by the picture, and removes it', () => {
        const pin = createPin(document);
        const host = document.createElement('div');
        host.append(pin.ring, pin.pin);
        stylePin(pin, { ...style, selected: true });
        expect(pin.badge.textContent).toBe('3');
        expect(pin.pin.style.zIndex).toBe('2');
        expect(pin.badge.style.width).toBe('44px');
        stylePin(pin, { ...style, level: 'soon', count: 0, theme: 'light' });
        expect(pin.badge.textContent).toBe('');
        expect(pin.pin.style.zIndex).toBe('1');
        stylePin(pin, { ...style, width: 390 });
        expect(parseInt(pin.badge.style.width, 10)).toBeLessThan(44);
        expect(parseInt(pin.badge.style.font.replace(/^\D*/, ''), 10)).toBeGreaterThanOrEqual(11);
        removePin(pin);
        expect(host.children).toHaveLength(0);
    });

    it('does not touch the page again when nothing about the style changed', () => {
        const pin = createPin(document);
        stylePin(pin, style);
        const badge = pin.badge.firstChild;
        stylePin(pin, style);
        expect(pin.badge.firstChild).toBe(badge);
        expect(pin.badge.childNodes).toHaveLength(2);
    });

    it('places a pin with transforms only, and writes only what changed', () => {
        const pin = createPin(document);
        stylePin(pin, style);
        placePin(pin, place, 800);
        expect(pin.pin.style.transform).toBe('translate3d(100.0px, 300.0px, 0)');
        expect(pin.badge.style.transform).toBe('translate(8.0px, -82.0px)');
        expect(pin.stem.style.transform).toMatch(/^rotate\(26\.\d+deg\) scale\(1, 5\d\.\d\)$/);
        expect(pin.badge.style.left).toBe('0px');
        const writes = vi.spyOn(pin.badge.style, 'transform', 'set');
        placePin(pin, place, 800);
        expect(writes).not.toHaveBeenCalled();
        placePin(pin, { ...place, spot: { ...place.spot, x: 100, cy: 250 } }, 800);
        expect(writes).toHaveBeenCalledTimes(1);
    });

    it('hides a pin that is behind the camera and shows it again', () => {
        const pin = createPin(document);
        stylePin(pin, style);
        placePin(pin, { ...place, gone: true }, 800);
        expect(pin.pin.style.visibility).toBe('hidden');
        expect(pin.ring.style.visibility).toBe('hidden');
        placePin(pin, place, 800);
        expect(pin.ring.style.visibility).toBe('visible');
    });

    it('pulses only when asked and stops again', () => {
        const pin = createPin(document);
        const cancel = vi.fn();
        pin.pulse.animate = vi.fn(() => ({ cancel }) as unknown as Animation);
        stylePin(pin, { ...style, level: 'soon', pulse: true });
        stylePin(pin, { ...style, level: 'soon', pulse: true });
        expect(pin.pulse.animate).toHaveBeenCalledTimes(1);
        stylePin(pin, { ...style, level: 'soon', pulse: false });
        expect(cancel).toHaveBeenCalledTimes(1);
        stylePin(pin, { ...style, level: 'soon', pulse: true });
        removePin(pin);
        expect(cancel).toHaveBeenCalledTimes(2);
    });
});
