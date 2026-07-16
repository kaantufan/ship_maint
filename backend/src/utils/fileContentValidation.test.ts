import { describe, expect, it } from 'vitest';

import { hasExpectedUploadContent } from './fileContentValidation';

function file(originalname: string, mimetype: string, buffer: Buffer) {
    return { buffer, mimetype, originalname };
}

function zipWithDirectory(entries: Array<{ name: string; compressed?: number; uncompressed?: number }>): Buffer {
    const localHeader = Buffer.from('PK\x03\x04', 'binary');
    const directory = Buffer.concat(entries.map(({ name, compressed = 1, uncompressed = 1 }) => {
        const nameBuffer = Buffer.from(name, 'utf8');
        const record = Buffer.alloc(46);
        record.writeUInt32LE(0x02014b50, 0);
        record.writeUInt32LE(compressed, 20);
        record.writeUInt32LE(uncompressed, 24);
        record.writeUInt16LE(nameBuffer.length, 28);
        return Buffer.concat([record, nameBuffer]);
    }));
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(directory.length, 12);
    eocd.writeUInt32LE(localHeader.length, 16);
    return Buffer.concat([localHeader, directory, eocd]);
}

const validSpreadsheet = zipWithDirectory([
    { name: '[Content_Types].xml' },
    { name: '_rels/.rels' },
    { name: 'xl/workbook.xml' },
]);

describe('hasExpectedUploadContent', () => {
    it.each([
        file('manual.pdf', 'application/pdf', Buffer.from('%PDF-1.7\n')),
        file('photo.jpg', 'image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0])),
        file('photo.png', 'image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
        file('photo.gif', 'image/gif', Buffer.from('GIF89a', 'ascii')),
        file('photo.webp', 'image/webp', Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'binary')),
        file('logo.svg', 'image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8')),
        file('favicon.ico', 'image/x-icon', Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00])),
        file('legacy.doc', 'application/msword', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])),
        file('sheet.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', validSpreadsheet),
        file('notes.md', 'text/markdown', Buffer.from('# Safe text\n', 'utf8')),
    ])('accepts matching declared content for $originalname', (candidate) => {
        expect(hasExpectedUploadContent(candidate)).toBe(true);
    });

    it.each([
        file('malware.pdf', 'application/pdf', Buffer.from('MZ executable')),
        file('renamed.exe', 'application/pdf', Buffer.from('%PDF-1.7\n')),
        file('polyglot.jpg', 'image/jpeg', Buffer.from('<script>alert(1)</script>')),
        file('not-svg.svg', 'image/svg+xml', Buffer.from('<html></html>')),
        file('not-ico.ico', 'image/x-icon', Buffer.from('image')),
        file('archive.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', Buffer.from('not-a-zip')),
        file('notes.txt', 'text/plain', Buffer.from([0xff, 0x00, 0xfe])),
        file('unknown.bin', 'application/octet-stream', Buffer.from('%PDF-1.7\n')),
        file(
            'bomb.xlsx',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            zipWithDirectory([
                { name: '[Content_Types].xml' },
                { name: '_rels/.rels' },
                { name: 'xl/workbook.xml', compressed: 1, uncompressed: 101 * 1_024 * 1_024 },
            ]),
        ),
        file(
            'traversal.xlsx',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            zipWithDirectory([
                { name: '[Content_Types].xml' },
                { name: '_rels/.rels' },
                { name: 'xl/workbook.xml' },
                { name: '../payload.exe' },
            ]),
        ),
    ])('rejects spoofed or unsupported content for $originalname', (candidate) => {
        expect(hasExpectedUploadContent(candidate)).toBe(false);
    });
});
