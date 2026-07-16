interface QrPrintDocumentOptions {
    readonly entityName: string;
    readonly entityType: 'facility' | 'system' | 'part';
    readonly pngDataUrl: string;
    readonly title: string;
}

const PNG_DATA_URL_PATTERN = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;

export function renderQrPrintDocument(document: Document, options: QrPrintDocumentOptions): void {
    if (!PNG_DATA_URL_PATTERN.test(options.pngDataUrl)) {
        throw new Error('QR print refused an invalid PNG data URL');
    }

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
