import { describe, expect, it } from 'vitest';
import { isProtectedMediaRequest } from './protectedMediaCache';

const request = (requestPath: string) => ({
    url: new URL(requestPath, 'https://app.neryth.com'),
    request: new Request(new URL(requestPath, 'https://app.neryth.com')),
});

describe('isProtectedMediaRequest', () => {
    it.each([
        '/uploads/photos/photo.jpg',
        '/uploads/manuals/manual.pdf',
        '/api/maintenance/record-1/photos/photo-1/download',
        '/api/manuals/manual-1/download',
        '/api/documents/doc-1/download',
        '/api/v1/documents/doc-1/download',
        '/api/documents/doc-1',
    ])('routes %s through NetworkOnly', (requestPath) => {
        expect(isProtectedMediaRequest(request(requestPath))).toBe(true);
    });

    it.each([
        '/icons/icon-192.png',
        '/assets/public-illustration.webp',
    ])('allows public image caching for %s', (requestPath) => {
        expect(isProtectedMediaRequest(request(requestPath))).toBe(false);
    });
});
