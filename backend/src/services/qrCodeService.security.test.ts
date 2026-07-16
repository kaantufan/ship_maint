import { beforeEach, describe, expect, it, vi } from 'vitest';

const configState = vi.hoisted(() => ({
    appDomain: 'neryth.example',
    appUrl: 'https://app.neryth.example',
    cookieSecure: true,
}));

vi.mock('../config', () => ({ config: configState }));

import { buildScanUrl, generateQRSvg } from './qrCodeService';

describe('QR output safety', () => {
    beforeEach(() => {
        configState.appDomain = 'neryth.example';
        configState.appUrl = 'https://app.neryth.example';
        configState.cookieSecure = true;
    });

    it('encodes the entity identifier as path data', () => {
        const marker = ['<', 'script', '>'].join('');
        const url = buildScanUrl('part', `id/${marker}`, 'tenant');

        expect(url).toBe('https://tenant.neryth.example/scan/part/id%2F%3Cscript%3E');
        expect(url).not.toContain(marker);
    });

    it('refuses an invalid tenant label and falls back to the configured application origin', () => {
        expect(buildScanUrl('facility', 'safe-id', 'tenant.example')).toBe(
            'https://app.neryth.example/scan/facility/safe-id',
        );
    });

    it('generates inert SVG markup without executable or external-reference elements', async () => {
        const svg = await generateQRSvg('system', 'safe-id', 'tenant');

        expect(svg.trimStart()).toMatch(/^<svg\b/);
        expect(svg).not.toMatch(/<(?:script|foreignObject|iframe|object|embed)\b/i);
        expect(svg).not.toMatch(/\bon[a-z]+\s*=|\b(?:href|xlink:href)\s*=/i);
    });
});
