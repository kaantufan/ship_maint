import { describe, expect, it } from 'vitest';
import { validateProductionSecretIsolation } from './secretIsolation';

const validProductionSecrets = (): NodeJS.ProcessEnv => ({
    NODE_ENV: 'production',
    JWT_SECRET: 'jwt-secret-value-that-is-at-least-32-bytes',
    ADMIN_JWT_SECRET: 'admin-jwt-value-that-is-at-least-32-bytes',
    ADMIN_SESSION_HMAC_SECRET: 'admin-session-value-that-is-at-least-32-bytes',
    SIGNED_URL_SECRET: 'signed-url-value-that-is-at-least-32-bytes',
    SECRET_ENCRYPTION_KEY: 'encryption-key-value-that-is-at-least-32-bytes',
    EMAIL_DELIVERY_CORRELATION_SECRET: 'correlation-value-that-is-at-least-32-bytes',
    EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS: 'previous-correlation-value-at-least-32-bytes',
    SMTP_PASS: 'SG.default-mail-provider-key',
    SENDGRID_INVITATION_SMTP_API_KEY: 'SG.invitation-provider-key',
    SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_CURRENT: 'public-verification-material-current',
    SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_PREVIOUS: 'public-verification-material-previous',
});

describe('production credential isolation', () => {
    it('accepts dedicated values for every configured role', () => {
        expect(() => validateProductionSecretIsolation(validProductionSecrets())).not.toThrow();
    });

    it.each([
        'JWT_SECRET',
        'ADMIN_JWT_SECRET',
        'ADMIN_SESSION_HMAC_SECRET',
        'SIGNED_URL_SECRET',
        'SECRET_ENCRYPTION_KEY',
        'SMTP_PASS',
    ])('requires %s in production', (role) => {
        const env = validProductionSecrets();
        delete env[role];
        expect(() => validateProductionSecretIsolation(env)).toThrow(role);
    });

    it('rejects a weak signed URL secret', () => {
        expect(() => validateProductionSecretIsolation({
            ...validProductionSecrets(),
            SIGNED_URL_SECRET: 'too-short',
        })).toThrow('SIGNED_URL_SECRET');
    });

    it('rejects a weak secret-encryption key', () => {
        expect(() => validateProductionSecretIsolation({
            ...validProductionSecrets(),
            SECRET_ENCRYPTION_KEY: 'too-short',
        })).toThrow('SECRET_ENCRYPTION_KEY');
    });

    const roles = Object.keys(validProductionSecrets()).filter((role) => role !== 'NODE_ENV');
    for (let left = 0; left < roles.length; left += 1) {
        for (let right = left + 1; right < roles.length; right += 1) {
            const leftRole = roles[left];
            const rightRole = roles[right];
            it(`rejects exact reuse between ${leftRole} and ${rightRole}`, () => {
                const env = validProductionSecrets();
                const reused = 'reused-value-that-must-never-appear-in-error-output';
                env[leftRole] = reused;
                env[rightRole] = reused;
                let message = '';
                try {
                    validateProductionSecretIsolation(env);
                } catch (error) {
                    message = error instanceof Error ? error.message : String(error);
                }
                expect(message).toContain(leftRole);
                expect(message).toContain(rightRole);
                expect(message).not.toContain(reused);
            });
        }
    }

    it('does not impose production requirements in tests or development', () => {
        expect(() => validateProductionSecretIsolation({ NODE_ENV: 'test' })).not.toThrow();
    });
});
