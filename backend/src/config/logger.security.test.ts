import { Writable } from 'node:stream';
import winston from 'winston';
import { describe, expect, it } from 'vitest';

import { redactFreeForm, securityRedactionFormat } from './logger';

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

    it('redacts Basic auth and keyed opaque credentials without guessing from value shape', () => {
        const apiKey = 'AbCdEfGhIjKlMnOpQrStUvWxYz1234567890';
        const sessionId = 'ZyXwVuTsRqPoNmLkJiHgFeDcBa0987654321';
        const redacted = redactFreeForm(
            `Authorization=Basic dXNlcjpwYXNzd29yZA== apiKey: ${apiKey} sessionId:${sessionId}`,
        );

        expect(redacted).toContain('Basic [redacted]');
        expect(redacted).not.toContain('dXNlcjpwYXNzd29yZA==');
        expect(redacted).not.toContain(apiKey);
        expect(redacted).not.toContain(sessionId);
        expect(redacted).toContain('apiKey: [redacted]');
        expect(redacted).toContain('sessionId:[redacted]');
    });

    it('redacts JSON, quoted, multi-value, Digest and client_secret aliases', () => {
        const redacted = redactFreeForm([
            '{"client_secret":"json-secret","correlationId":"corr-123"}',
            "'passcode': '481516' token=first; token:'second'",
            'Digest username="admin", realm="ops", nonce="nonce-value", response="digest-response"',
        ].join(' '));

        expect(redacted).toContain('"client_secret":"[redacted]"');
        expect(redacted).toContain("'passcode': '[redacted]'");
        expect(redacted).toContain('token=[redacted]');
        expect(redacted).toContain("token:'[redacted]'");
        expect(redacted).toContain('Digest [redacted]');
        expect(redacted).toContain('"correlationId":"corr-123"');
        for (const secret of ['json-secret', '481516', 'first', 'second', 'nonce-value', 'digest-response']) {
            expect(redacted).not.toContain(secret);
        }
    });

    it('redacts comma-delimited values and JSON arrays embedded in diagnostic text', () => {
        const redacted = redactFreeForm([
            'token=first-secret,second-secret',
            'prefix {"client_secret":["array-secret-one","array-secret-two"],"correlationId":"corr-123"} suffix',
        ].join(' '));

        for (const secret of ['first-secret', 'second-secret', 'array-secret-one', 'array-secret-two']) {
            expect(redacted).not.toContain(secret);
        }
        expect(redacted).toContain('token=[redacted]');
        expect(redacted).toContain('"correlationId":"corr-123"');
    });

    it('redacts secrets inside escaped, double-serialized JSON diagnostics', () => {
        const nested = JSON.stringify({
            client_secret: 'escaped-secret',
            nested: { token: 'nested-secret' },
            correlationId: 'corr-escaped-123',
        });
        const redacted = redactFreeForm(`provider payload=${JSON.stringify(nested)}`);

        expect(redacted).not.toContain('escaped-secret');
        expect(redacted).not.toContain('nested-secret');
        expect(redacted).toContain('corr-escaped-123');
        const serializedPayload = redacted.slice(redacted.indexOf('=') + 1);
        expect(JSON.parse(JSON.parse(serializedPayload))).toEqual({
            client_secret: '[redacted]',
            nested: { token: '[redacted]' },
            correlationId: 'corr-escaped-123',
        });
    });

    it('redacts sensitive JSON array values without corrupting safe correlation fields', () => {
        const checksum = 'c'.repeat(64);
        const redacted = redactFreeForm(JSON.stringify({
            client_secret: ['first-secret', 'second-secret'],
            passcode: 481516,
            checksum,
        }));
        const parsed = JSON.parse(redacted);

        expect(parsed).toEqual({
            client_secret: '[redacted]',
            passcode: '[redacted]',
            checksum,
        });
        expect(redacted).not.toContain('first-secret');
        expect(redacted).not.toContain('second-secret');
        expect(redacted).not.toContain('481516');
    });

    it('preserves UUID, checksum and correlation values when their keys are not sensitive', () => {
        const uuid = 'f59d2f31-cf61-4c3c-9f13-236f9f1163de';
        const checksum = 'a'.repeat(64);
        const correlation = '01JZ8M6K9W7C4V2B1N0PQRSTUV';
        const redacted = redactFreeForm(`entityId=${uuid} checksum=${checksum} correlationId=${correlation}`);

        expect(redacted).toContain(uuid);
        expect(redacted).toContain(checksum);
        expect(redacted).toContain(correlation);
    });

    it('redacts object messages in a real Winston JSON pipeline while preserving diagnostics', async () => {
        const output: string[] = [];
        const stream = new Writable({
            write(chunk, _encoding, callback) {
                output.push(chunk.toString());
                callback();
            },
        });
        const pipelineLogger = winston.createLogger({
            format: winston.format.combine(securityRedactionFormat, winston.format.json()),
            transports: [new winston.transports.Stream({ stream })],
        });
        const checksum = 'b'.repeat(64);
        const correlationId = 'f59d2f31-cf61-4c3c-9f13-236f9f1163de';

        pipelineLogger.log({
            level: 'info',
            message: {
                event: 'provider-failure',
                client_secret: 'object-secret',
                checksum,
                correlationId,
                nested: { authorization: 'Digest username="admin", response="secret-response"' },
            },
        } as any);
        await new Promise<void>((resolve) => stream.end(resolve));

        const serialized = output.join('');
        const parsed = JSON.parse(serialized);
        expect(parsed.message).toMatchObject({
            event: 'provider-failure',
            client_secret: '[redacted]',
            checksum,
            correlationId,
            nested: { authorization: '[redacted]' },
        });
        expect(serialized).not.toContain('object-secret');
        expect(serialized).not.toContain('secret-response');
    });

    it('redacts caller-controlled reserved metadata in the real Winston pipeline', async () => {
        const output: string[] = [];
        const stream = new Writable({
            write(chunk, _encoding, callback) {
                output.push(chunk.toString());
                callback();
            },
        });
        const pipelineLogger = winston.createLogger({
            format: winston.format.combine(securityRedactionFormat, winston.format.json()),
            transports: [new winston.transports.Stream({ stream })],
        });

        pipelineLogger.info('provider failure', {
            service: 'client_secret=service-secret',
            timestamp: 'token=timestamp-secret',
        });
        await new Promise<void>((resolve) => stream.end(resolve));

        const serialized = output.join('');
        expect(serialized).not.toContain('service-secret');
        expect(serialized).not.toContain('timestamp-secret');
        expect(JSON.parse(serialized)).toMatchObject({
            service: 'client_secret=[redacted]',
            timestamp: 'token=[redacted]',
        });
    });
});
