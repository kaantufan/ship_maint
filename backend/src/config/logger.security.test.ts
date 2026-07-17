import { describe, expect, it } from 'vitest';

import { redactFreeForm } from './logger';

describe('security log redaction', () => {
    it('redacts free-form authentication and provider credential shapes', () => {
        const bearer = ['Bearer', ['a'.repeat(20), 'b'.repeat(20), 'c'.repeat(20)].join('.')].join(' ');
        const providerCredential = ['sk', 'x'.repeat(24)].join('_');
        const input = `authorization=${bearer} provider=${providerCredential}`;

        const redacted = redactFreeForm(input);

        expect(redacted).not.toContain(bearer.split(' ')[1]);
        expect(redacted).not.toContain(providerCredential);
        expect(redacted).toContain('Bearer [redacted]');
        expect(redacted).toContain('[redacted-credential]');
    });

    it('redacts sensitive query assignments and URL passwords while preserving diagnostic shape', () => {
        const urlPassword = ['db', 'password', 'value'].join('-');
        const resetValue = ['reset', 'value'].join('-');
        const input = `postgresql://worker:${urlPassword}@db.example/test?token=${resetValue}&page=2`;

        const redacted = redactFreeForm(input);

        expect(redacted).not.toContain(urlPassword);
        expect(redacted).not.toContain(resetValue);
        expect(redacted).toContain('postgresql://worker:[redacted]@db.example/test');
        expect(redacted).toContain('token=[redacted]&page=2');
    });

    it('masks emails and complete private-key blocks embedded in error text', () => {
        const keyBlock = [
            '-----BEGIN PRIVATE KEY-----',
            'not-real-key-material',
            '-----END PRIVATE KEY-----',
        ].join('\n');
        const redacted = redactFreeForm(`contact operator@example.com\n${keyBlock}`);

        expect(redacted).toContain('op***@example.com');
        expect(redacted).toContain('[redacted-private-key]');
        expect(redacted).not.toContain('not-real-key-material');
    });

    it('redacts Basic auth, colon assignments and opaque credential-shaped values', () => {
        const opaque = 'AbCdEfGhIjKlMnOpQrStUvWxYz1234567890';
        const redacted = redactFreeForm(
            `Authorization=Basic dXNlcjpwYXNzd29yZA== apiKey: ${opaque} sessionId:${opaque} raw=${opaque}`,
        );

        expect(redacted).toContain('Basic [redacted]');
        expect(redacted).not.toContain('dXNlcjpwYXNzd29yZA==');
        expect(redacted).not.toContain(opaque);
        expect(redacted).toContain('apiKey: [redacted]');
        expect(redacted).toContain('sessionId:[redacted]');
    });
});
