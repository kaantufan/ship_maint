import { describe, expect, it } from 'vitest';
import {
    buildQrSheetPrintDocument,
    buildQrSinglePrintDocument,
    escapeHtml,
    safeImageDataUrl,
} from './qrPrintDocument';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const PAYLOAD = '<img src=x onerror="alert(1)">';

function parse(html: string): Document {
    return new DOMParser().parseFromString(html, 'text/html');
}

describe('escapeHtml', () => {
    it('escapes every HTML-significant character', () => {
        expect(escapeHtml(`<a href="x" title='y'>&\`</a>`))
            .toBe('&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&#96;&lt;/a&gt;');
    });

    it('renders null and undefined as empty strings', () => {
        expect(escapeHtml(null)).toBe('');
        expect(escapeHtml(undefined)).toBe('');
    });
});

describe('safeImageDataUrl', () => {
    it('allows inline base64 image data URLs only', () => {
        expect(safeImageDataUrl(PNG)).toBe(PNG);
        expect(safeImageDataUrl('javascript:alert(1)')).toBe('');
        expect(safeImageDataUrl('https://evil.example/x.png')).toBe('');
        expect(safeImageDataUrl('data:image/png;base64,AAA" onerror="alert(1)')).toBe('');
        expect(safeImageDataUrl(undefined)).toBe('');
    });
});

describe('buildQrSinglePrintDocument', () => {
    it('renders a hostile entity name as inert text', () => {
        const doc = parse(buildQrSinglePrintDocument({
            title: 'QR </title><script>alert(1)</script>',
            entityName: PAYLOAD,
            entityId: 'id-1',
            entityType: 'system',
            pngDataUrl: PNG,
        }));

        expect(doc.querySelectorAll('script')).toHaveLength(0);
        expect(doc.querySelectorAll('img')).toHaveLength(1);
        expect(doc.querySelector('[onerror]')).toBeNull();
        expect(doc.title).toBe(`QR </title><script>alert(1)</script> - ${PAYLOAD}`);
        expect(doc.querySelector('p')?.textContent).toBe(PAYLOAD);
        expect(doc.querySelector('img')?.getAttribute('src')).toBe(PNG);
    });

    it('drops a non-data-URL image source', () => {
        const doc = parse(buildQrSinglePrintDocument({
            title: 'QR', entityName: 'Pump', entityId: 'id-1', entityType: 'part',
            pngDataUrl: 'javascript:alert(1)',
        }));
        expect(doc.querySelector('img')?.getAttribute('src')).toBe('');
    });
});

describe('buildQrSheetPrintDocument', () => {
    it('escapes facility, label name and subtitle values', () => {
        const doc = parse(buildQrSheetPrintDocument({
            facilityName: `Plant "A" ${PAYLOAD}`,
            labels: [
                { name: PAYLOAD, subtitle: '<b>sub</b>', type: 'system' },
                { name: 'Valve', type: 'part' },
            ],
            dataUrls: [PNG, PNG],
            dateText: '10/28/2026',
        }));

        expect(doc.querySelectorAll('script')).toHaveLength(0);
        expect(doc.querySelectorAll('b')).toHaveLength(0);
        expect(doc.querySelector('[onerror]')).toBeNull();
        expect(doc.querySelectorAll('.label img')).toHaveLength(2);
        expect(doc.querySelector('h1')?.textContent).toBe(`QR Labels — Plant "A" ${PAYLOAD}`);
        const names = Array.from(doc.querySelectorAll('.label-name')).map((n) => n.textContent);
        expect(names).toEqual([PAYLOAD, 'Valve']);
        const subtitles = Array.from(doc.querySelectorAll('.label-subtitle')).map((n) => n.textContent);
        expect(subtitles).toEqual(['<b>sub</b>', 'PART']);
        expect(doc.querySelector('.label img')?.getAttribute('alt')).toBe(PAYLOAD);
    });
});
