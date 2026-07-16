import { describe, expect, it } from 'vitest';

import { renderQrPrintDocument } from './qrPrint';

const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgo=';

describe('renderQrPrintDocument', () => {
    it('renders hostile entity text as text nodes without creating executable elements', () => {
        const printDocument = document.implementation.createHTMLDocument('');
        const hostileName = ['<img src=x ', 'onerror=alert(1)>'].join('');

        renderQrPrintDocument(printDocument, {
            entityName: hostileName,
            entityType: 'part',
            pngDataUrl: PNG_DATA_URL,
            title: 'QR code',
        });

        expect(printDocument.querySelectorAll('img')).toHaveLength(1);
        expect(printDocument.querySelector('script')).toBeNull();
        expect(printDocument.querySelector('.name')?.textContent).toBe(hostileName);
        expect(printDocument.title).toBe(`QR code - ${hostileName}`);
    });

    it('refuses non-PNG and non-data URL image sources', () => {
        const printDocument = document.implementation.createHTMLDocument('');

        expect(() => renderQrPrintDocument(printDocument, {
            entityName: 'Pump',
            entityType: 'system',
            pngDataUrl: 'https://example.invalid/qr.png',
            title: 'QR code',
        })).toThrow('invalid PNG data URL');
    });
});
