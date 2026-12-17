import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderHook } from '@testing-library/react';
import {
    seat, standard, reducedFade, surfaceIn, surfaceOut, menuIn, menuOut,
    originFor, getTriggerPoint, useReducedMotion,
} from './motion';

const css = readFileSync(resolve(__dirname, '../index.css'), 'utf8');

function mockReduced(matches: boolean) {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('reduce') ? matches : false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia;
}

afterEach(() => { document.body.innerHTML = ''; });

describe('motion tokens', () => {
    it('keeps the Framer twins equal to the CSS variables', () => {
        const ms = (name: string) => Number(new RegExp(`--${name}: (\\d+)ms`).exec(css)?.[1]);
        expect(ms('press')).toBe(90);
        expect(ms('quick')).toBe(140);
        expect(ms('small-move')).toBe(200);
        expect(ms('enter')).toBe(260);
        expect(ms('leave')).toBe(180);
        expect(css).toContain('--seat: cubic-bezier(0.22, 0.72, 0.24, 1)');
        expect(seat.duration * 1000).toBe(ms('small-move'));
        expect(standard.duration * 1000).toBe(ms('quick'));
        expect(surfaceIn.duration * 1000).toBe(ms('enter'));
        expect(surfaceOut.duration * 1000).toBe(ms('leave'));
        expect(menuIn.duration).toBe(0.16);
        expect(menuOut.duration).toBe(0.11);
        expect(surfaceOut.duration).toBeLessThan(surfaceIn.duration * 0.75);
    });

    it('limits the reduced-motion cross-fade to 100 ms', () => {
        expect(reducedFade.duration).toBeLessThanOrEqual(0.1);
    });
});

describe('button focus', () => {
    it('lights the edge of the button (no gap), arrives in --quick, keeps an outline in forced colours', () => {
        expect(css).toMatch(/:focus-visible \{\s*outline: none;\s*box-shadow: var\(--lip[^;]*0 0 0 2px rgb\(var\(--n-focus-ring\)\), 0 0 0 5px rgb\(var\(--n-focus-ring\) \/ 0\.26\)/);
        expect(css).toMatch(/@media \(forced-colors: active\) \{[^}]*\{\s*outline: 2px solid CanvasText;\s*outline-offset: 2px;/);
        expect(css).toContain('box-shadow var(--quick) var(--ease)');
        expect(css).toContain('--n-focus-ring: 165 243 252');
        expect(css).toContain('--n-focus-ring: 8 145 178');
    });
});

describe('status pill', () => {
    it('slides its colours with Seat when the tone changes', () => {
        const rule = /\.badge,[\s\S]*?\.badge-neutral \{([\s\S]*?)\n\}/.exec(css)![1];
        expect(rule).toMatch(/transition: color var\(--small-move\) var\(--seat\)/);
        expect(rule).toContain('background-color var(--small-move)');
    });
});

describe('useReducedMotion', () => {
    it('follows the prefers-reduced-motion query', () => {
        mockReduced(true);
        expect(renderHook(() => useReducedMotion()).result.current).toBe(true);
        mockReduced(false);
        expect(renderHook(() => useReducedMotion()).result.current).toBe(false);
    });
});

describe('trigger origin', () => {
    it('points the transform origin at the centre of the focused trigger', () => {
        const button = document.createElement('button');
        document.body.appendChild(button);
        button.getBoundingClientRect = () => ({ left: 100, top: 40, width: 80, height: 20 }) as DOMRect;
        button.focus();
        expect(getTriggerPoint()).toEqual({ x: 140, y: 50 });
        const box = { left: 20, top: 10 } as DOMRect;
        expect(originFor(box, getTriggerPoint())).toBe('120px 40px');
        expect(originFor(box, null)).toBe('center');
    });
});
