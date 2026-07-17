import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { createTransport, transportSendMail, loggerInfo } = vi.hoisted(() => {
    const transportSendMail = vi.fn();
    return {
        createTransport: vi.fn(() => ({ sendMail: transportSendMail })),
        transportSendMail,
        loggerInfo: vi.fn(),
    };
});

vi.mock('nodemailer', () => ({
    default: { createTransport },
}));

vi.mock('./logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: loggerInfo, debug: vi.fn() },
}));

describe('email sender environment contract', () => {
    const originalEnv = process.env;

    beforeEach(() => {
        vi.resetModules();
        process.env = { ...originalEnv };
        delete process.env.SMTP_HOST;
        transportSendMail.mockReset();
        loggerInfo.mockReset();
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

    it('bounds the actual SMTP transport so timed-out sends cannot continue in the background', async () => {
        process.env.SMTP_HOST = 'smtp.example.com';
        process.env.SMTP_PORT = '587';
        process.env.SMTP_USER = 'mailer';
        process.env.SMTP_PASS = 'secret';

        const { SMTP_OPERATION_TIMEOUT_MS } = await import('./email');

        expect(createTransport).toHaveBeenCalledWith(expect.objectContaining({
            host: 'smtp.example.com',
            port: 587,
            connectionTimeout: SMTP_OPERATION_TIMEOUT_MS,
            greetingTimeout: SMTP_OPERATION_TIMEOUT_MS,
            socketTimeout: SMTP_OPERATION_TIMEOUT_MS,
            dnsTimeout: SMTP_OPERATION_TIMEOUT_MS,
        }));
    });

    it('never logs a development email body preview containing a reset credential', async () => {
        const token = 'reset-credential-that-must-not-be-logged';
        transportSendMail.mockResolvedValueOnce({
            message: JSON.stringify({
                to: [{ address: 'user@example.com' }],
                subject: 'Password reset',
                text: `Reset using ${token}`,
            }),
        });
        const { sendMail } = await import('./email');

        await expect(sendMail({
            to: 'user@example.com',
            subject: 'Password reset',
            html: `<p>${token}</p>`,
            text: `Reset using ${token}`,
        })).resolves.toBe(true);

        expect(JSON.stringify(loggerInfo.mock.calls)).not.toContain(token);
    });
});
