import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Cheap regression guards for audit items A11Y-06/09/11, UX-04 and UX-12.
const srcRoot = path.resolve(__dirname, '..');

function sourceFiles(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return sourceFiles(full);
        return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
    });
}

const files = sourceFiles(srcRoot).map((file) => ({ file, text: fs.readFileSync(file, 'utf8') }));
const rel = (file: string) => path.relative(srcRoot, file);

describe('accessibility source contract', () => {
    it('every <th> declares a scope (A11Y-09)', () => {
        const offenders = files.flatMap(({ file, text }) =>
            [...text.matchAll(/<th(?=[\s>])([^>]*)>/g)]
                .filter((match) => !match[1].includes('scope='))
                .map(() => rel(file)));
        expect(offenders).toEqual([]);
    });

    it('uses no native confirm()/alert() dialogs (UX-04)', () => {
        const offenders = files
            .filter(({ text }) => /(?<![\w.])(?:window\.)?(?:confirm|alert)\(/.test(text.replace(/\/\/.*$/gm, '')))
            .map(({ file }) => rel(file));
        expect(offenders).toEqual([]);
    });
});

describe('stylesheet contract', () => {
    const css = fs.readFileSync(path.join(srcRoot, 'index.css'), 'utf8');

    it('defines the classes the admin screens use (UX-12)', () => {
        expect(css).toMatch(/\.table-card\b/);
        expect(css).toMatch(/\.icon-button\s*\{/);
    });

    it('keeps utilities on the same element in charge of colour, cell padding and alignment (REV-F-10)', () => {
        // Component classes are emitted after the Tailwind utilities, so these rules must have zero specificity.
        expect(css).toMatch(/:where\(\.icon-button\)\s*\{[^}]*color:/);
        expect(css).toMatch(/:where\(\.table-card\) tbody td\s*\{[^}]*padding:/);
        expect(css).toMatch(/:where\(\.table-card\) thead th\s*\{[^}]*text-align:/);
        expect(css).not.toMatch(/^\s*\.icon-button\s*\{[^}]*\bcolor:/m);
        expect(css).not.toMatch(/^\.table-card\s+(?:thead|tbody)/m);
    });

    it('does not let .btn-sm shrink controls that ask for a 44px target (REV-F-10)', () => {
        const offenders = files
            .filter(({ text }) => /btn-sm[^"'`]*(?<![!\w-])min-h-(?:11|\[44px\])/.test(text) || /(?<![!\w-])min-h-(?:11|\[44px\])[^"'`]*btn-sm/.test(text))
            .map(({ file }) => rel(file));
        expect(offenders).toEqual([]);
    });

    it('draws one global keyboard-focus indicator from the accent token (A11Y-06)', () => {
        expect(css).toMatch(/:focus-visible\s*\{[^}]*outline:\s*2px solid rgb\(var\(--n-accent\)\)/);
    });
});

describe('PWA manifest', () => {
    it('does not lock the orientation (A11Y-11)', () => {
        const manifest = JSON.parse(fs.readFileSync(path.resolve(srcRoot, '../public/manifest.json'), 'utf8'));
        expect(manifest.orientation).toBeUndefined();
    });
});
