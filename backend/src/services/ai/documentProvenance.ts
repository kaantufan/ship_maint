import { createHash } from 'node:crypto';

export const DOCUMENT_PROVENANCE_SCHEMA_VERSION = 1;

export interface DocumentProvenance {
    schemaVersion: typeof DOCUMENT_PROVENANCE_SCHEMA_VERSION;
    contentDigest: string;
    sourceKey: string;
}

/** Digest exact UTF-8 content bytes; never log or persist the source content here. */
export function digestDocumentContent(content: string): string {
    return createHash('sha256').update(content, 'utf8').digest('hex');
}

export function createDocumentProvenance(content: string, sourceKey: string): DocumentProvenance {
    if (!/^(?:doc:[^\s:]+|manual:(?:[0-9a-f-]+|legacy:[^\s:]+))$/i.test(sourceKey)) {
        throw new Error('Invalid document provenance source key');
    }
    return {
        schemaVersion: DOCUMENT_PROVENANCE_SCHEMA_VERSION,
        contentDigest: digestDocumentContent(content),
        sourceKey,
    };
}

export function hasMatchingContentDigest(
    storedDigest: string | null | undefined,
    provenance: DocumentProvenance,
): boolean {
    return typeof storedDigest === 'string'
        && /^[a-f0-9]{64}$/.test(storedDigest)
        && storedDigest === provenance.contentDigest;
}
