import { describe, expect, it } from 'vitest';

import { renderQrPrintDocument, renderQrPrintSheetDocument } from './qrPrint';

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

describe('renderQrPrintSheetDocument', () => {
    it('renders hostile facility, label, and subtitle values as inert text', () => {
        const printDocument = document.implementation.createHTMLDocument('');
        const hostileFacility = '<svg onload=alert(1)>Facility</svg>';
        const hostileName = '<img src=x onerror=alert(2)>Pump';
        const hostileSubtitle = '</div><script>alert(3)</script>';

        const images = renderQrPrintSheetDocument(printDocument, {
            title: 'QR labels',
            facilityName: hostileFacility,
            summary: '1 label',
            labels: [{
                name: hostileName,
                subtitle: hostileSubtitle,
                pngDataUrl: PNG_DATA_URL,
            }],
        });

        expect(images).toHaveLength(1);
        expect(printDocument.querySelectorAll('img')).toHaveLength(1);
        expect(printDocument.querySelector('script')).toBeNull();
        expect(printDocument.querySelector('svg')).toBeNull();
        expect(printDocument.querySelector('.header h1')?.textContent).toContain(hostileFacility);
        expect(printDocument.querySelector('.label-name')?.textContent).toBe(hostileName);
        expect(printDocument.querySelector('.label-subtitle')?.textContent).toBe(hostileSubtitle);
    });

    it('refuses a batch containing a non-PNG image source before rendering', () => {
        const printDocument = document.implementation.createHTMLDocument('');

        expect(() => renderQrPrintSheetDocument(printDocument, {
            title: 'QR labels',
            facilityName: 'Plant',
            summary: '1 label',
            labels: [{
                name: 'Pump',
                subtitle: 'SYSTEM',
                pngDataUrl: 'javascript:alert(1)',
            }],
        })).toThrow('invalid PNG data URL');
        expect(printDocument.body.childElementCount).toBe(0);
    });
});
