import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// WCAG 1.4.3: text on solid accent / ok / crit / warn fills must reach 4.5:1 in both themes (A11Y-04).
const css = fs.readFileSync(path.resolve(__dirname, '../index.css'), 'utf8');

function tokens(selectorStart: string): Record<string, [number, number, number]> {
    const start = css.indexOf(selectorStart);
    const body = css.slice(start, css.indexOf('\n}', start));
    const out: Record<string, [number, number, number]> = {};
    for (const m of body.matchAll(/(--n-[\w-]+):\s*(\d+)\s+(\d+)\s+(\d+);/g)) {
        out[m[1]] = [Number(m[2]), Number(m[3]), Number(m[4])];
    }
    return out;
}

const lin = (c: number) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const lum = ([r, g, b]: number[]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const ratio = (a: number[], b: number[]) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
};

const light = tokens(':root {');
const dark = { ...light, ...tokens('.dark {') };

describe.each([['light', light], ['dark', dark]] as const)('on-colour text tokens (%s)', (_name, t) => {
    it.each([
        ['accent', '--n-accent', '--n-on-accent'],
        ['ok (button fill = ok-strong)', '--n-ok-strong', '--n-on-ok'],
        ['crit', '--n-crit', '--n-on-crit'],
        ['warn', '--n-warn', '--n-on-warn'],
    ])('%s fill reaches AA', (_label, fill, on) => {
        expect(t[fill], `${fill} defined`).toBeDefined();
        expect(t[on], `${on} defined`).toBeDefined();
        expect(ratio(t[fill], t[on])).toBeGreaterThanOrEqual(4.5);
    });
});

describe('component rules use the tokens, not hard-coded text colours', () => {
    it('.btn-success and .btn-danger take their text from --n-on-*', () => {
        // The variant sets --ink; the shared enabled rule paints it as the text colour.
        expect(css).toMatch(/\.btn-success \{[^}]*--ink: var\(--n-on-ok\)/s);
        expect(css).toMatch(/\.btn-danger \{[^}]*--ink: var\(--n-on-crit\)/s);
        expect(css).toMatch(/:not\(:disabled, \[aria-disabled='true'\]\) \{[^}]*color: rgb\(var\(--ink\)\)/s);
    });

    it('badge tones use the AA-safe text tokens', () => {
        expect(css).toMatch(/\.badge-success \{[^}]*--tone: var\(--n-ok-strong\)/s);
        expect(css).toMatch(/\.badge-danger \{[^}]*--tone: var\(--n-crit-text\)/s);
    });

    it('the primary button ink follows the theme-local --n-on-primary alias', () => {
        expect(css).toMatch(/\.btn-primary,\s*\.btn-accent \{[^}]*--ink: var\(--n-on-primary\)/s);
    });
});

// A11Y-05: badge text sits on its own 10% tint over the panel surface.
const over = (fg: number[], bg: number[], a: number) => fg.map((v, i) => Math.round(v * a + bg[i] * (1 - a)));

describe.each([['light', light], ['dark', dark]] as const)('status badge text tokens (%s)', (_name, t) => {
    it.each([
        ['ok', '--n-ok', '--n-ok-strong'],
        ['crit', '--n-crit', '--n-crit-text'],
    ])('%s text on its tint reaches AA', (_label, fill, text) => {
        for (const surface of ['--n-panel', '--n-bg-0']) {
            const tint = over(t[fill], t[surface], 0.1);
            expect(ratio(tint, t[text]), `${text} on ${fill}/10% over ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
    });
});

