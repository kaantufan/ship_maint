import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateProductionSecretIsolation } from './secretIsolation';

const productionCompose = readFileSync(resolve(__dirname, '../../../docker-compose.prod.yml'), 'utf8');

function productionServiceBlock(serviceName: string): string {
    const marker = `  ${serviceName}:\n`;
    const start = productionCompose.indexOf(marker);
    if (start < 0) throw new Error(`Missing Compose service: ${serviceName}`);
    const remainder = productionCompose.slice(start + marker.length);
    const nextService = remainder.search(/^ {2}[A-Za-z0-9_-]+:\s*$/m);
    return nextService < 0 ? remainder : remainder.slice(0, nextService);
}

const validProductionSecrets = (): NodeJS.ProcessEnv => ({
    NODE_ENV: 'production',
    JWT_SECRET: 'jwt-secret-value-that-is-at-least-32-bytes',
    ADMIN_JWT_SECRET: 'admin-jwt-value-that-is-at-least-32-bytes',
    ADMIN_SESSION_HMAC_SECRET: 'admin-session-value-that-is-at-least-32-bytes',
    SECRET_ENCRYPTION_KEY: 'secret-encryption-value-that-is-at-least-32-bytes',
    SIGNED_URL_SECRET: 'signed-url-value-that-is-at-least-32-bytes',
    EMAIL_DELIVERY_CORRELATION_SECRET: 'correlation-value-that-is-at-least-32-bytes',
    EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS: 'previous-correlation-value-at-least-32-bytes',
    SMTP_PASS: 'SG.default-mail-provider-key',
    SENDGRID_INVITATION_SMTP_API_KEY: 'SG.invitation-provider-key',
    SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_CURRENT: 'public-verification-material-current',
    SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_PREVIOUS: 'public-verification-material-previous',
    SELF_REGISTRATION_HMAC_SECRET: 'self-registration-hmac-value-at-least-32-bytes',
});

describe('production credential isolation', () => {
    it.each(['backend', 'worker'])('forwards the required encryption key to %s', (serviceName) => {
        expect(productionServiceBlock(serviceName)).toContain(
            '      SECRET_ENCRYPTION_KEY: ${SECRET_ENCRYPTION_KEY:?Set SECRET_ENCRYPTION_KEY in .env}',
        );
    });

    it('accepts dedicated values for every configured role', () => {
        expect(() => validateProductionSecretIsolation(validProductionSecrets())).not.toThrow();
    });

    it.each([
        'JWT_SECRET',
        'ADMIN_JWT_SECRET',
        'ADMIN_SESSION_HMAC_SECRET',
        'SECRET_ENCRYPTION_KEY',
        'SIGNED_URL_SECRET',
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
