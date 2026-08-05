import path from 'path';

export class InvalidManualFileError extends Error {
    constructor(message = 'Manual file content does not match its declared type') {
        super(message);
        this.name = 'InvalidManualFileError';
    }
}

const MIME_BY_EXTENSION: Readonly<Record<string, readonly string[]>> = Object.freeze({
    '.pdf': ['application/pdf'],
    '.doc': ['application/msword'],
    '.docx': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    '.xls': ['application/vnd.ms-excel'],
    '.xlsx': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    '.ppt': ['application/vnd.ms-powerpoint'],
    '.pptx': ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    '.txt': ['text/plain'],
    '.md': ['text/markdown', 'text/plain'],
    '.jpg': ['image/jpeg'],
    '.jpeg': ['image/jpeg'],
    '.png': ['image/png'],
});

const startsWith = (buffer: Buffer, signature: readonly number[]): boolean =>
    buffer.length >= signature.length
    && signature.every((byte, index) => buffer[index] === byte);

export function isAllowedManualDeclaration(filename: string, mimetype: string): boolean {
    const extension = path.extname(filename).toLowerCase();
    const declaredMime = mimetype.split(';', 1)[0].trim().toLowerCase();
    return Boolean(MIME_BY_EXTENSION[extension]?.includes(declaredMime));
}

export function assertValidManualFile(
    filename: string,
    mimetype: string,
    buffer: Buffer,
): void {
    if (!isAllowedManualDeclaration(filename, mimetype) || buffer.length === 0) {
        throw new InvalidManualFileError();
    }

    const extension = path.extname(filename).toLowerCase();
    let valid = false;
    if (extension === '.pdf') valid = buffer.subarray(0, 5).toString('ascii') === '%PDF-';
    else if (extension === '.png') valid = startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    else if (extension === '.jpg' || extension === '.jpeg') valid = startsWith(buffer, [0xff, 0xd8, 0xff]);
    else if (extension === '.doc' || extension === '.xls' || extension === '.ppt') {
        valid = startsWith(buffer, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    } else if (extension === '.docx' || extension === '.xlsx' || extension === '.pptx') {
        valid = startsWith(buffer, [0x50, 0x4b, 0x03, 0x04])
            || startsWith(buffer, [0x50, 0x4b, 0x05, 0x06])
            || startsWith(buffer, [0x50, 0x4b, 0x07, 0x08]);
    } else if (extension === '.txt' || extension === '.md') {
        if (!buffer.includes(0)) {
            try {
                new TextDecoder('utf-8', { fatal: true }).decode(buffer);
                valid = true;
            } catch {
                valid = false;
            }
        }
    }

    if (!valid) throw new InvalidManualFileError();
}
