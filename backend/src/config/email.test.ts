import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { createTransport } = vi.hoisted(() => ({
    createTransport: vi.fn(() => ({ sendMail: vi.fn() })),
}));

vi.mock('nodemailer', () => ({
    default: { createTransport },
}));

vi.mock('./logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

describe('email sender environment contract', () => {
    const originalEnv = process.env;

    beforeEach(() => {
        vi.resetModules();
        process.env = { ...originalEnv };
        delete process.env.SMTP_HOST;
    });

    afterEach(() => {
        process.env = originalEnv;
    });

    it('prefers canonical EMAIL_FROM over SMTP_FROM', async () => {
        process.env.EMAIL_FROM = 'Canonical <canonical@example.com>';
        process.env.SMTP_FROM = 'Legacy <legacy@example.com>';

        const { emailFrom } = await import('./email');

        expect(emailFrom).toBe('Canonical <canonical@example.com>');
    });

    it('falls back to legacy SMTP_FROM', async () => {
        delete process.env.EMAIL_FROM;
        process.env.SMTP_FROM = 'Legacy <legacy@example.com>';

        const { emailFrom } = await import('./email');

        expect(emailFrom).toBe('Legacy <legacy@example.com>');
    });

    it('uses the Neryth default when neither variable is configured', async () => {
        delete process.env.EMAIL_FROM;
        delete process.env.SMTP_FROM;

        const { emailFrom } = await import('./email');

        expect(emailFrom).toBe('Neryth <noreply@neryth.io>');
    });
});
