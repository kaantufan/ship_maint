import { describe, expect, it, vi } from 'vitest';
import { arrange, createPin, placePin, PIN_APART, removePin, spotsFor, stylePin, type PinProbe } from './pins';

const probe = (fx: number, fy = 300): PinProbe => ({ fx, fy, x0: fx - 40, x1: fx + 40 });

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
            expect(Math.hypot(picked[i].x - picked[j].x, picked[i].cy - picked[j].cy)).toBeGreaterThanOrEqual(PIN_APART);
        }
    });

    it('settles for something when no layout is free of stems crossing', () => {
        const list = Array.from({ length: 80 }, (_, i) => probe(300 + (i % 4), 300 + (i % 3)));
        expect(arrange(list, 800)).toHaveLength(80);
    });

    it('offers spots inside the picture', () => {
        for (const s of spotsFor(probe(10), 100)) expect(s.cy).toBeGreaterThanOrEqual(20);
    });
});

describe('pin elements', () => {
    it('styles a pin by level, count and selection, and removes it', () => {
        const onClick = vi.fn();
        const pin = createPin(document, onClick);
        const host = document.createElement('div');
        host.append(pin.ring, pin.pin);
        stylePin(pin, { level: 'overdue', count: 3, theme: 'dark', selected: true, pulse: false });
        expect(pin.badge.textContent).toBe('3');
        expect(pin.pin.style.zIndex).toBe('2');
        stylePin(pin, { level: 'soon', count: 0, theme: 'light', selected: false, pulse: false });
        expect(pin.badge.textContent).toBe('');
        expect(pin.pin.style.zIndex).toBe('1');
        pin.badge.click();
        expect(onClick).toHaveBeenCalledTimes(1);
        placePin(pin, { probe: probe(100), spot: { x: 130, cy: 240, fx: 100, fy: 300 }, ringMatrix: 'matrix(1, 0, 0, 1, 0, 0)', gone: true });
        expect(pin.pin.style.visibility).toBe('hidden');
        expect(pin.stem.style.transform).toContain('deg');
        placePin(pin, { probe: probe(100), spot: { x: 100, cy: 262, fx: 100, fy: 300 }, ringMatrix: 'matrix(1, 0, 0, 1, 0, 0)', gone: false });
        expect(pin.ring.style.visibility).toBe('visible');
        removePin(pin);
        expect(host.children).toHaveLength(0);
    });

    it('pulses only when asked and stops again', () => {
        const pin = createPin(document, () => undefined);
        const cancel = vi.fn();
        pin.pulse.animate = vi.fn(() => ({ cancel }) as unknown as Animation);
        stylePin(pin, { level: 'soon', count: 1, theme: 'dark', selected: false, pulse: true });
        stylePin(pin, { level: 'soon', count: 1, theme: 'dark', selected: false, pulse: true });
        expect(pin.pulse.animate).toHaveBeenCalledTimes(1);
        stylePin(pin, { level: 'soon', count: 1, theme: 'dark', selected: false, pulse: false });
        expect(cancel).toHaveBeenCalledTimes(1);
        stylePin(pin, { level: 'soon', count: 1, theme: 'dark', selected: false, pulse: true });
        removePin(pin);
        expect(cancel).toHaveBeenCalledTimes(2);
    });
});
