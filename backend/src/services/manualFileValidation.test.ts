import { describe, expect, it } from 'vitest';
import {
    assertValidManualFile,
    isAllowedManualDeclaration,
} from './manualFileValidation';

describe('manual file quarantine validation', () => {
    it('accepts matching PDF declaration and magic bytes', () => {
        expect(isAllowedManualDeclaration('manual.pdf', 'application/pdf')).toBe(true);
        expect(() => assertValidManualFile(
            'manual.pdf',
            'application/pdf',
            Buffer.from('%PDF-1.7\nfixture'),
        )).not.toThrow();
    });

    it('rejects extension and MIME confusion', () => {
        expect(isAllowedManualDeclaration('manual.pdf', 'image/png')).toBe(false);
    });

    it('rejects executable bytes disguised as a PDF', () => {
        expect(() => assertValidManualFile(
            'manual.pdf',
            'application/pdf',
            Buffer.from('MZ executable'),
        )).toThrow('does not match');
    });

    it('rejects NUL-bearing and invalid UTF-8 text', () => {
        expect(() => assertValidManualFile(
            'notes.txt',
            'text/plain',
            Buffer.from([0x61, 0x00, 0x62]),
        )).toThrow('does not match');
        expect(() => assertValidManualFile(
            'notes.md',
            'text/markdown',
            Buffer.from([0xc3, 0x28]),
        )).toThrow('does not match');
    });

    it.each([
        ['image.png', 'image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
        ['image.jpeg', 'image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xdb])],
        ['legacy.doc', 'application/msword', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])],
        ['spreadsheet.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', Buffer.from([0x50, 0x4b, 0x03, 0x04])],
        ['notes.txt', 'text/plain; charset=utf-8', Buffer.from('valid UTF-8 notes')],
    ])('accepts valid %s declarations and content signatures', (filename, mimetype, bytes) => {
        expect(() => assertValidManualFile(filename, mimetype, bytes)).not.toThrow();
    });

    it('rejects empty files and unknown declarations before inspecting content', () => {
        expect(() => assertValidManualFile('manual.pdf', 'application/pdf', Buffer.alloc(0)))
            .toThrow('does not match');
        expect(() => assertValidManualFile('manual.exe', 'application/octet-stream', Buffer.from('MZ')))
            .toThrow('does not match');
    });
});
