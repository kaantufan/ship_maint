import { describe, expect, it } from 'vitest';
import { DOCUMENT_MAX_BYTES, documentFileProblem } from './documentFile';

const file = (name: string, size = 10) => new File([new Uint8Array(size)], name);

describe('documentFileProblem', () => {
    it.each(['scan.pdf', 'SCAN.PDF', 'photo.jpeg', 'sheet.xlsx', 'a.b.docx'])('accepts %s', (name) => {
        expect(documentFileProblem(file(name))).toBeNull();
    });

    it('accepts a file of exactly the server limit and rejects one byte more', () => {
        expect(documentFileProblem(file('scan.pdf', DOCUMENT_MAX_BYTES))).toBeNull();
        expect(documentFileProblem(file('scan.pdf', DOCUMENT_MAX_BYTES + 1))).toBe('tooLarge');
    });

    it.each(['malware.exe', 'noextension', 'archive.zip', '.hidden'])('rejects %s by type', (name) => {
        expect(documentFileProblem(file(name))).toBe('type');
    });
});
