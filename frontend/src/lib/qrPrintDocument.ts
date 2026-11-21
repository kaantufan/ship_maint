/**
 * HTML builders for the QR print popups (QRCodeButton, QRPrintSheet).
 *
 * Those popups are written with `document.write`, so every interpolated
 * value — entity / label / facility names come from tenant users — must be
 * HTML-escaped, and image sources are restricted to inline image data URLs.
 */

const HTML_ESCAPES: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
    '`': '&#96;',
};

/** Escape a value for use in HTML text content or a quoted attribute. */
export function escapeHtml(value: unknown): string {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[&<>"'`]/g, (ch) => HTML_ESCAPES[ch]);
}

const IMAGE_DATA_URL = /^data:image\/(png|svg\+xml|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;

/** Only inline base64 image data URLs may be used as print image sources. */
export function safeImageDataUrl(value: unknown): string {
    return typeof value === 'string' && IMAGE_DATA_URL.test(value) ? value : '';
}

export interface QrSinglePrintInput {
    title: string;
    entityName?: string | null;
    entityId: string;
    entityType: string;
    pngDataUrl: string;
}

export function buildQrSinglePrintDocument(input: QrSinglePrintInput): string {
    const name = input.entityName || '';
    return `
            <html>
            <head><title>${escapeHtml(input.title)} - ${escapeHtml(name || input.entityId)}</title></head>
            <body style="display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;margin:0;font-family:sans-serif;">
                <img src="${escapeHtml(safeImageDataUrl(input.pngDataUrl))}" style="width:250px;height:250px;" alt="${escapeHtml(name)}" />
                <p style="margin-top:16px;font-size:14px;font-weight:bold;">${escapeHtml(name)}</p>
                <p style="font-size:11px;color:#666;">${escapeHtml(input.entityType.toUpperCase())}</p>
            </body>
            </html>
        `;
}

export interface QrSheetLabel {
    name?: string | null;
    subtitle?: string | null;
    type: string;
}

export interface QrSheetPrintInput {
    facilityName?: string | null;
    labels: QrSheetLabel[];
    dataUrls: string[];
    dateText: string;
}

export function buildQrSheetPrintDocument(input: QrSheetPrintInput): string {
    const facilityName = escapeHtml(input.facilityName || '');
    const labelsHtml = input.labels.map((label, i) => `
                <div class="label">
                    <img src="${escapeHtml(safeImageDataUrl(input.dataUrls[i]))}" width="80" height="80" alt="${escapeHtml(label.name || '')}" />
                    <div class="label-name">${escapeHtml(label.name || '')}</div>
                    <div class="label-subtitle">${escapeHtml(label.subtitle || String(label.type || '').toUpperCase())}</div>
                </div>
            `).join('');

    return `
                <html>
                <head>
                    <title>QR Labels - ${facilityName}</title>
                    <style>
                        @page { margin: 10mm; size: A4; }
                        body { font-family: Arial, sans-serif; margin: 0; padding: 0; }
                        .header { text-align: center; margin-bottom: 16px; border-bottom: 1px solid #ddd; padding-bottom: 8px; }
                        .header h1 { font-size: 16px; margin: 0; }
                        .header p { font-size: 11px; color: #666; margin: 4px 0 0; }
                        .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
                        .label {
                            border: 1px solid #ddd; border-radius: 4px; padding: 8px;
                            text-align: center; page-break-inside: avoid;
                        }
                        .label img { width: 80px; height: 80px; }
                        .label-name { font-size: 9px; font-weight: bold; margin-top: 4px; word-break: break-word; line-height: 1.2; }
                        .label-subtitle { font-size: 8px; color: #888; margin-top: 2px; }
                        @media print { .no-print { display: none; } }
                    </style>
                </head>
                <body onload="window.print()">
                    <div class="header">
                        <h1>QR Labels — ${facilityName}</h1>
                        <p>${input.labels.length} labels • ${escapeHtml(input.dateText)}</p>
                    </div>
                    <div class="grid" id="label-grid">${labelsHtml}</div>
                </body>
                </html>
            `;
}
