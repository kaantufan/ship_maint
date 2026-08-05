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
});
