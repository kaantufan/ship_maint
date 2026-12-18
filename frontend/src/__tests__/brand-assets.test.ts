import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const pub = join(__dirname, '../../public');
const png = (name: string) => readFileSync(join(pub, 'icons', name));
// IHDR: width/height at bytes 16-23, colour type at 25 (6 = RGBA)
const size = (b: Buffer) => [b.readUInt32BE(16), b.readUInt32BE(20)];

describe('brand assets (Splice)', () => {
    it('every manifest icon exists at the size it declares', () => {
        const manifest = JSON.parse(readFileSync(join(pub, 'manifest.json'), 'utf8'));
        for (const icon of manifest.icons as Array<{ src: string; sizes: string }>) {
            const file = join(pub, icon.src);
            expect(existsSync(file), icon.src).toBe(true);
            const side = Number(icon.sizes.split('x')[0]);
            expect(size(readFileSync(file)), icon.src).toEqual([side, side]);
        }
    });

    it('apple-touch-icon is 180 px and the SVG masters carry the Splice teal tile', () => {
        expect(size(png('apple-touch-icon.png'))).toEqual([180, 180]);
        for (const svg of ['icons/icon.svg', 'favicon.svg']) {
            const text = readFileSync(join(pub, svg), 'utf8');
            expect(text, svg).toContain('#0E7490');
            expect(text, svg).not.toMatch(/gear|linearGradient/i);
        }
        expect(readFileSync(join(pub, 'icons/icon.svg'), 'utf8')).toMatch(/width="512" height="512" viewBox="0 0 1024 1024"/);
    });
});
