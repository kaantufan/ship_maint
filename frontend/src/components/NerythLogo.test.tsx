import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import NerythLogo from './NerythLogo';

const css = readFileSync(join(__dirname, '../index.css'), 'utf8');

describe('NerythLogo (Splice)', () => {
    it('static is the seated two-path mark, hidden from assistive tech, inked by currentColor', () => {
        const { container } = render(<NerythLogo size={20} />);
        const svg = container.querySelector('svg')!;
        expect(svg).toHaveAttribute('data-state', 'static');
        expect(svg).toHaveAttribute('viewBox', '0 0 64 64');
        expect(svg).toHaveAttribute('aria-hidden', 'true');
        expect(svg).toHaveAttribute('fill', 'currentColor');
        expect(svg.querySelectorAll('path')).toHaveLength(2);
        expect(svg).toHaveAttribute('width', '20');
    });

    it('the color prop overrides the ink', () => {
        const { container } = render(<NerythLogo color="#fff" />);
        expect(container.querySelector('svg')).toHaveAttribute('fill', '#fff');
    });

    it('intro is the horizontal lockup with a named image and the outlined name', () => {
        const { container } = render(<NerythLogo state="intro" size={40} />);
        const svg = container.querySelector('svg')!;
        expect(svg).toHaveAttribute('role', 'img');
        expect(svg).toHaveAttribute('aria-label', 'Neryth');
        expect(svg).toHaveAttribute('viewBox', '0 0 238.5 64');
        expect(svg.querySelector('.splice-word')).not.toBeNull();
        expect(svg.querySelectorAll('.splice-word path')).toHaveLength(6);
    });

    it('loading keeps the mark only and exposes its state to CSS', () => {
        const { container } = render(<NerythLogo state="loading" />);
        expect(container.querySelector('svg')).toHaveAttribute('data-state', 'loading');
        expect(container.querySelector('.splice-word')).toBeNull();
    });
});

describe('Splice motion contract (index.css)', () => {
    const motion = css.slice(css.indexOf('LOGO MOTION'), css.indexOf('PREFERS REDUCED MOTION'));

    it('animates only inside prefers-reduced-motion: no-preference', () => {
        expect(motion).toContain('@media (prefers-reduced-motion: no-preference)');
        const outside = motion.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}\n/, '');
        expect(outside).not.toMatch(/\banimation:/);
    });

    it('intro is 640 ms seat + 400 ms name (1040 ms) and never repeats; only loading is infinite', () => {
        expect(motion).toMatch(/\[data-state='intro'\] \.splice-a \{\s*animation: splice-in-a 640ms/);
        expect(motion).toMatch(/\.splice-word \{\s*animation: splice-name 400ms [^;]* 640ms both/);
        const infinite = motion.match(/animation: [^;]*infinite/g) ?? [];
        expect(infinite).toHaveLength(2);
        expect(infinite.every((rule) => rule.includes('splice-load'))).toBe(true);
    });

    it('moves with transform and opacity only', () => {
        const keyframes = [...motion.matchAll(/@keyframes [\w-]+ \{([\s\S]*?)\n\}/g)].map((m) => m[1]);
        expect(keyframes.length).toBeGreaterThanOrEqual(5);
        for (const body of keyframes) expect(body.replace(/transform|opacity/g, '')).not.toMatch(/[a-z-]+:\s/);
    });
});
