import { describe, expect, it } from 'vitest';
import { classifyProviderEgress } from './providerEgressPolicy';

describe('classifyProviderEgress', () => {
    it.each([
        'OPENAI_API_KEY=sk-proj-AbCdEfGhIjKlMnOpQrStUvWx',
        'authorization: Bearer abcdefghijklmnopqrstuvwxyz123456',
        'password=hunter2-secret',
        'jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123456789',
        '-----BEGIN PRIVATE KEY-----\nnot-a-real-private-key\n-----END PRIVATE KEY-----',
    ])('blocks provider-bound secret material without returning it: %s', (secret) => {
        const result = classifyProviderEgress(secret);

        expect(result.decision).toBe('BLOCK');
        expect(result.detectedClasses).toContain('SECRET');
        expect(result.payload).not.toContain(secret);
        expect(result.payload).toContain('[BLOCKED_SECRET]');
    });

    it('normalizes full-width and zero-width secret obfuscation before classification', () => {
        const result = classifyProviderEgress('ｐａｓｓｗｏｒｄ\u200b＝\u200bopaque-secret-value');

        expect(result.decision).toBe('BLOCK');
        expect(result.detectedClasses).toEqual(['SECRET']);
        expect(result.payload).not.toContain('opaque-secret-value');
    });

    it.each([
        '"apiKey":"opaque-json-secret"',
        '"password": "opaque json secret value"',
        'sk\u00ad-proj-AbCdEfGhIjKlMnOpQrStUvWx',
        'a\u034Fpi-key: opaque-secret-value',
    ])('blocks quoted JSON and default-ignorable secret obfuscation: %s', (secret) => {
        const result = classifyProviderEgress(secret);

        expect(result.decision).toBe('BLOCK');
        expect(result.detectedClasses).toContain('SECRET');
    });

    it('redacts email, phone, valid payment card and IBAN while preserving ordinary text', () => {
        const result = classifyProviderEgress(
            'Contact operator@example.com or +90 555 123 45 67. Card 4111 1111 1111 1111. IBAN TR33 0006 1005 1978 6457 8413 26. Keep pump P-42.',
        );

        expect(result.decision).toBe('REDACT');
        expect(result.detectedClasses).toEqual(['EMAIL', 'IBAN', 'PAYMENT_CARD', 'PHONE']);
        expect(result.payload).toContain('Keep pump P-42.');
        expect(result.payload).not.toContain('operator@example.com');
        expect(result.payload).not.toContain('4111 1111 1111 1111');
        expect(result.payload).not.toContain('TR33 0006');
    });

    it('does not classify ordinary maintenance identifiers or invalid card candidates', () => {
        const input = 'Inspect asset P-2026-000123 at 12000 running hours; reference 4111 1111 1111 1112.';
        const result = classifyProviderEgress(input);

        expect(result.decision).toBe('ALLOW');
        expect(result.detectedClasses).toEqual([]);
        expect(result.payload).toBe(input);
    });

    it.each([
        'Inspection window: 2026-07-17 12:34:56',
        'Stripe publishable key pk_live_abcdefghijklmnop is safe to document.',
    ])('preserves timestamps and explicitly public provider identifiers: %s', (input) => {
        const result = classifyProviderEgress(input);

        expect(result.decision).toBe('ALLOW');
        expect(result.payload).toBe(input);
    });
});
