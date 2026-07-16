interface QrPrintDocumentOptions {
    readonly entityName: string;
    readonly entityType: 'facility' | 'system' | 'part';
    readonly pngDataUrl: string;
    readonly title: string;
}

interface QrPrintSheetLabel {
    readonly name: string;
    readonly subtitle: string;
    readonly pngDataUrl: string;
}

interface QrPrintSheetDocumentOptions {
    readonly title: string;
    readonly facilityName: string;
    readonly summary: string;
    readonly labels: readonly QrPrintSheetLabel[];
}

const PNG_DATA_URL_PATTERN = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;

function assertPngDataUrl(value: string): void {
    if (!PNG_DATA_URL_PATTERN.test(value)) {
        throw new Error('QR print refused an invalid PNG data URL');
    }
}

export function renderQrPrintDocument(document: Document, options: QrPrintDocumentOptions): void {
    assertPngDataUrl(options.pngDataUrl);

    const title = document.createElement('title');
    title.textContent = `${options.title} - ${options.entityName}`;
    const style = document.createElement('style');
    style.textContent = [
        'body{display:flex;flex-direction:column;align-items:center;justify-content:center;',
        'min-height:100vh;margin:0;font-family:sans-serif}',
        'img{width:250px;height:250px}',
        '.name{margin-top:16px;font-size:14px;font-weight:bold}',
        '.type{font-size:11px;color:#666}',
    ].join('');

    const image = document.createElement('img');
    image.src = options.pngDataUrl;
    image.alt = options.title;
    image.width = 250;
    image.height = 250;

    const name = document.createElement('p');
    name.className = 'name';
    name.textContent = options.entityName;
    const type = document.createElement('p');
    type.className = 'type';
    type.textContent = options.entityType.toUpperCase();

    document.head.replaceChildren(title, style);
    document.body.replaceChildren(image, name, type);
}

export function renderQrPrintSheetDocument(
    document: Document,
    options: QrPrintSheetDocumentOptions,
): readonly HTMLImageElement[] {
    for (const label of options.labels) assertPngDataUrl(label.pngDataUrl);

    const title = document.createElement('title');
    title.textContent = `${options.title} - ${options.facilityName}`;
    const style = document.createElement('style');
    style.textContent = [
        '@page{margin:10mm;size:A4}',
        'body{font-family:Arial,sans-serif;margin:0;padding:0}',
        '.header{text-align:center;margin-bottom:16px;border-bottom:1px solid #ddd;padding-bottom:8px}',
        '.header h1{font-size:16px;margin:0}',
        '.header p{font-size:11px;color:#666;margin:4px 0 0}',
        '.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}',
        '.label{border:1px solid #ddd;border-radius:4px;padding:8px;text-align:center;page-break-inside:avoid}',
        '.label img{width:80px;height:80px}',
        '.label-name{font-size:9px;font-weight:bold;margin-top:4px;word-break:break-word;line-height:1.2}',
        '.label-subtitle{font-size:8px;color:#888;margin-top:2px}',
    ].join('');

    const header = document.createElement('header');
    header.className = 'header';
    const heading = document.createElement('h1');
    heading.textContent = `${options.title} — ${options.facilityName}`;
    const summary = document.createElement('p');
    summary.textContent = options.summary;
    header.append(heading, summary);

    const grid = document.createElement('main');
    grid.className = 'grid';
    const images = options.labels.map((label) => {
        const container = document.createElement('section');
        container.className = 'label';
        const image = document.createElement('img');
        image.src = label.pngDataUrl;
        image.alt = label.name;
        image.width = 80;
        image.height = 80;
        const name = document.createElement('div');
        name.className = 'label-name';
        name.textContent = label.name;
        const subtitle = document.createElement('div');
        subtitle.className = 'label-subtitle';
        subtitle.textContent = label.subtitle;
        container.append(image, name, subtitle);
        grid.append(container);
        return image;
    });

    document.head.replaceChildren(title, style);
    document.body.replaceChildren(header, grid);
    return images;
}
