import { describe, expect, it } from 'vitest';
import {
    createDocumentProvenance,
    digestDocumentContent,
    hasMatchingContentDigest,
} from './documentProvenance';

describe('document provenance', () => {
    it('is deterministic for the exact UTF-8 content and changes with content', () => {
        const first = digestDocumentContent('Pump manual v1');
        expect(first).toMatch(/^[a-f0-9]{64}$/);
        expect(digestDocumentContent('Pump manual v1')).toBe(first);
        expect(digestDocumentContent('Pump manual v2')).not.toBe(first);
    });

    it('does not collapse visually similar Unicode source bytes', () => {
        expect(digestDocumentContent('e\u0301')).not.toBe(digestDocumentContent('\u00e9'));
    });

    it('binds the digest to a validated document or manual source identity', () => {
        const provenance = createDocumentProvenance(
            'content',
            'manual:123e4567-e89b-42d3-a456-426614174000',
        );
        expect(provenance).toMatchObject({
            schemaVersion: 1,
            sourceKey: 'manual:123e4567-e89b-42d3-a456-426614174000',
        });
        expect(() => createDocumentProvenance('content', 'https://attacker.invalid/source')).toThrow();
    });

    it('accepts only a complete lowercase SHA-256 match', () => {
        const provenance = createDocumentProvenance('content', 'doc:123e4567-e89b-42d3-a456-426614174000');
        expect(hasMatchingContentDigest(provenance.contentDigest, provenance)).toBe(true);
        expect(hasMatchingContentDigest(provenance.contentDigest.toUpperCase(), provenance)).toBe(false);
        expect(hasMatchingContentDigest(null, provenance)).toBe(false);
    });
});
