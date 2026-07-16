import { describe, expect, it } from 'vitest';
import { parseDocumentEmbeddingScopeCliArgs } from './documentEmbeddingScopeCli';

describe('document embedding reconciliation CLI guard', () => {
    it('defaults to a read-only tenant-scoped audit', () => {
        expect(parseDocumentEmbeddingScopeCliArgs([
            '--company-id',
            'company-1',
        ])).toEqual({ help: false, companyId: 'company-1', apply: false });
    });

    it.each([
        ['--company-id', 'company-1', '--apply'],
        ['--company-id', 'company-1', '--apply', '--confirm-company-id', 'company-2'],
    ])('rejects APPLY without an exact tenant confirmation', (...args) => {
        expect(() => parseDocumentEmbeddingScopeCliArgs(args)).toThrow(
            'APPLY requires --confirm-company-id to exactly match --company-id',
        );
    });

    it('accepts APPLY only when both tenant ids match exactly', () => {
        expect(parseDocumentEmbeddingScopeCliArgs([
            '--company-id=company-1',
            '--apply',
            '--confirm-company-id=company-1',
        ])).toEqual({ help: false, companyId: 'company-1', apply: true });
    });

    it('rejects unknown flags instead of silently changing behavior', () => {
        expect(() => parseDocumentEmbeddingScopeCliArgs([
            '--company-id',
            'company-1',
            '--force',
        ])).toThrow('Unknown argument: --force');
    });
});
