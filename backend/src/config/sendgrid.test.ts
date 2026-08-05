import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadSendGridInvitationSmtpConfig, loadSendGridWebhookConfig, validateSendGridStartup } from './sendgrid';

function publicKeyBase64(): string {
    return generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey
        .export({ format: 'der', type: 'spki' }).toString('base64');
}

function enabledEnv(): NodeJS.ProcessEnv {
    return {
        SMTP_HOST: 'smtp.sendgrid.net',
        SMTP_PASS: 'SG.default-test-only-api-key',
        SENDGRID_EVENT_WEBHOOK_ENABLED: 'true',
        SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_CURRENT: publicKeyBase64(),
        SENDGRID_INVITATION_SMTP_ENABLED: 'true',
        SENDGRID_INVITATION_SMTP_API_KEY: 'SG.test-only-api-key',
        SENDGRID_INVITATION_FROM_EMAIL: 'invites@example.com',
        EMAIL_DELIVERY_CORRELATION_SECRET: 'dedicated-correlation-secret-at-least-32-bytes',
    };
}

describe('SendGrid startup configuration', () => {
    it('is disabled by default with the fixed 300 second age', () => {
        expect(loadSendGridWebhookConfig({})).toMatchObject({ enabled: false, maxAgeSeconds: 300 });
        expect(loadSendGridInvitationSmtpConfig({})).toMatchObject({ enabled: false, host: 'smtp.sendgrid.net', port: 587, user: 'apikey' });
    });

    it('accepts the complete bidirectional matrix', () => {
        expect(() => validateSendGridStartup(enabledEnv())).not.toThrow();
    });

    it.each([
        [{ ...enabledEnv(), SENDGRID_INVITATION_SMTP_ENABLED: 'false' }],
        [{ ...enabledEnv(), SENDGRID_EVENT_WEBHOOK_ENABLED: 'false' }],
        [{ ...enabledEnv(), EMAIL_DELIVERY_CORRELATION_SECRET: '' }],
        [{ ...enabledEnv(), SENDGRID_INVITATION_SMTP_PORT: '465' }],
        [{ ...enabledEnv(), SENDGRID_INVITATION_SMTP_USER: 'other' }],
    ])('fails closed for an incomplete or unsafe profile', (env) => {
        expect(() => validateSendGridStartup(env)).toThrow();
    });

    it.each([
        'SMTP_PASS',
        'JWT_SECRET',
        'ADMIN_JWT_SECRET',
        'ADMIN_SESSION_HMAC_SECRET',
        'EMAIL_DELIVERY_WEBHOOK_SECRET',
        'EMAIL_DELIVERY_CORRELATION_SECRET',
        'EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS',
    ])('rejects an invitation API key reused as %s without exposing the secret', (variable) => {
        const reusedSecret = `reused-sendgrid-secret-for-${variable}`;
        const env = {
            ...enabledEnv(),
            SENDGRID_INVITATION_SMTP_API_KEY: reusedSecret,
            [variable]: reusedSecret,
        };

        let message = '';
        try {
            validateSendGridStartup(env);
        } catch (error) {
            message = error instanceof Error ? error.message : String(error);
        }

        expect(message).toContain(variable);
        expect(message).not.toContain(reusedSecret);
    });

    it.each([
        'JWT_SECRET',
        'ADMIN_JWT_SECRET',
        'ADMIN_SESSION_HMAC_SECRET',
        'EMAIL_DELIVERY_WEBHOOK_SECRET',
        'EMAIL_DELIVERY_CORRELATION_SECRET',
        'EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS',
        'SENDGRID_INVITATION_SMTP_API_KEY',
    ])('rejects a default SMTP credential reused as %s without exposing the secret', (variable) => {
        const reusedSecret = `reused-default-smtp-secret-for-${variable}`;
        const env = {
            ...enabledEnv(),
            SMTP_PASS: reusedSecret,
            [variable]: reusedSecret,
        };

        let message = '';
        try {
            validateSendGridStartup(env);
        } catch (error) {
            message = error instanceof Error ? error.message : String(error);
        }

        expect(message).toContain('SMTP_PASS');
        expect(message).toContain(variable);
        expect(message).not.toContain(reusedSecret);
    });

    it.each([
        'JWT_SECRET',
        'ADMIN_JWT_SECRET',
        'ADMIN_SESSION_HMAC_SECRET',
        'EMAIL_DELIVERY_WEBHOOK_SECRET',
        'EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS',
    ])('rejects a current correlation secret reused as %s', (variable) => {
        const shared = 'shared-secret-that-is-at-least-32-bytes-long';
        expect(() => validateSendGridStartup({
            ...enabledEnv(),
            EMAIL_DELIVERY_CORRELATION_SECRET: shared,
            [variable]: shared,
        })).toThrow('EMAIL_DELIVERY_CORRELATION_SECRET');
    });

    it.each([
        'JWT_SECRET',
        'ADMIN_JWT_SECRET',
        'ADMIN_SESSION_HMAC_SECRET',
        'EMAIL_DELIVERY_WEBHOOK_SECRET',
    ])('rejects a previous correlation secret reused as %s', (variable) => {
        const shared = 'previous-shared-secret-at-least-32-bytes-long';
        expect(() => validateSendGridStartup({
            ...enabledEnv(),
            EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS: shared,
            [variable]: shared,
        })).toThrow('EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS');
    });

    it('rejects a weak previous correlation secret', () => {
        expect(() => validateSendGridStartup({
            ...enabledEnv(),
            EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS: 'too-short',
        })).toThrow('EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS');
    });

    it.each([
        'SMTP_PASS',
        'EMAIL_DELIVERY_WEBHOOK_SECRET',
        'SENDGRID_INVITATION_SMTP_API_KEY',
        'EMAIL_DELIVERY_CORRELATION_SECRET',
        'EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS',
    ])('rejects a current verification key reused as %s', (variable) => {
        const env = enabledEnv();
        const currentKey = env.SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_CURRENT as string;
        expect(() => validateSendGridStartup({
            ...env,
            [variable]: currentKey,
        })).toThrow('SendGrid verification keys');
    });

    it.each([
        'SMTP_PASS',
        'EMAIL_DELIVERY_WEBHOOK_SECRET',
        'SENDGRID_INVITATION_SMTP_API_KEY',
        'EMAIL_DELIVERY_CORRELATION_SECRET',
        'EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS',
    ])('rejects a previous verification key reused as %s', (variable) => {
        const env = {
            ...enabledEnv(),
            SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_PREVIOUS: publicKeyBase64(),
        };
        const previousKey = env.SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_PREVIOUS;
        expect(() => validateSendGridStartup({
            ...env,
            [variable]: previousKey,
        })).toThrow('SendGrid verification keys');
    });

    it('rejects malformed, wrong-curve, repeated, or out-of-range key configuration', () => {
        expect(() => loadSendGridWebhookConfig({ SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_CURRENT: 'bad key' })).toThrow();
        const wrongCurve = generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
        expect(() => loadSendGridWebhookConfig({ SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_CURRENT: wrongCurve })).toThrow();
        const same = publicKeyBase64();
        expect(() => loadSendGridWebhookConfig({ SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_CURRENT: same, SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_PREVIOUS: same })).toThrow();
        expect(() => loadSendGridWebhookConfig({ SENDGRID_EVENT_WEBHOOK_MAX_AGE_SECONDS: '301' })).toThrow();
    });
});
