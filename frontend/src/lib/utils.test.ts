import { describe, expect, it } from 'vitest';
import { bg, border, colors, cssVars, hexToRgb, rgbToHex, ring } from './colors';
import {
    glow,
    layout,
    shadow,
    spacing,
    surface,
    text,
    typographyVariants,
} from './typography';
import { cn, cva } from './utils';

describe('class utilities and design tokens', () => {
    it('flattens conditional class inputs and normalizes whitespace', () => {
        expect(cn('px-2', ['py-1', '', '  text-sm  '], false, null, undefined, 'font-bold'))
            .toBe('px-2 py-1 text-sm font-bold');
        expect(cn()).toBe('');
    });

    it('combines base, explicit variants, defaults, and ignores invalid values', () => {
        const button = cva({
            base: 'inline-flex',
            variants: {
                size: { sm: 'h-8', lg: 'h-12' },
                tone: { primary: 'bg-blue', danger: 'bg-red' },
            },
            defaultVariants: {
                size: 'sm',
                tone: 'primary',
            },
        });

        expect(button()).toBe('inline-flex h-8 bg-blue');
        expect(button({ size: 'lg', tone: 'danger' })).toBe('inline-flex h-12 bg-red');
        expect(button({ size: 'missing', disabled: true })).toBe('inline-flex bg-blue');
        expect(cva({})()).toBe('');
    });

    it('round-trips RGB and hexadecimal colors', () => {
        expect(rgbToHex('34 211 238')).toBe('#22d3ee');
        expect(hexToRgb('#22d3ee')).toBe('34 211 238');
        expect(hexToRgb('000000')).toBe('0 0 0');
    });

    it('exposes coherent semantic color and CSS-variable tokens', () => {
        expect(colors.accent[400]).toBe('#22d3ee');
        expect(colors.danger.DEFAULT).toBe('#ef4444');
        expect(cssVars.light['--n-panel']).toBe('255 255 255');
        expect(cssVars.dark['--n-bg-0']).toBe('8 12 24');
        expect(bg.accent).toContain('--n-accent');
        expect(border.danger).toContain('--n-crit');
        expect(ring.success).toContain('--n-ok');
    });

    it('resolves typography defaults and explicit variants through cva', () => {
        expect(typographyVariants()).toContain('text-sm font-normal leading-relaxed');
        expect(typographyVariants()).toContain('text-n-text-0');
        expect(typographyVariants({ variant: 'h1', color: 'danger', truncate: 'true' }))
            .toContain('text-3xl font-semibold tracking-tight leading-tight');
        expect(typographyVariants({ variant: 'h1', color: 'danger', truncate: 'true' }))
            .toContain('text-n-crit');
        expect(typographyVariants({ variant: 'h1', color: 'danger', truncate: 'true' }))
            .toContain('truncate');
    });

    it('keeps quick-access typography, spacing, layout, surface, and shadow tokens available', () => {
        expect(text.metric).toContain('tabular-nums');
        expect(spacing.px[2]).toBe('px-4');
        expect(layout.grid4).toContain('lg:grid-cols-4');
        expect(surface.radius.full).toBe('rounded-full');
        expect(glow.accent).toContain('--n-accent');
        expect(shadow.elevated).toContain('shadow-[');
    });
});
