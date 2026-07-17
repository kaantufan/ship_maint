import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    createTransport: vi.fn(),
    transportSendMail: vi.fn(),
    logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('nodemailer', () => ({
    default: { createTransport: mocks.createTransport },
}));

vi.mock('./logger', () => ({ default: mocks.logger }));

describe('email transport submission contract', () => {
    const originalEnv = process.env;

    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        process.env = {
            ...originalEnv,
            SMTP_HOST: 'smtp.example.test',
            SMTP_PORT: '587',
            SMTP_USER: 'smtp-user',
            SMTP_PASS: 'smtp-secret',
            EMAIL_FROM: 'sender@example.test',
            EMAIL_FROM_NAME: 'Neryth Operations',
            EMAIL_REPLY_TO: 'support@example.test',
            EMAIL_ENVELOPE_FROM: 'bounces@example.test',
        };
        mocks.createTransport.mockReturnValue({ sendMail: mocks.transportSendMail });
    });

    afterEach(() => {
        process.env = originalEnv;
        vi.useRealTimers();
    });

    it('returns a safe accepted result and applies canonical sender policy', async () => {
        mocks.transportSendMail.mockResolvedValue({
            accepted: ['recipient@example.test'],
            rejected: [],
            messageId: '<provider-id@example.test>',
            response: '250 queued for delivery',
        });
        const { sendMail } = await import('./email');

        const result = await sendMail({
            to: 'recipient@example.test',
            subject: 'Sensitive subject',
            html: '<p>Secret body</p>',
            from: 'Attacker <attacker@example.test>',
            replyTo: 'attacker@example.test',
            envelope: { from: 'attacker@example.test' },
        } as any);

        expect(result).toEqual({
            state: 'accepted',
            acceptedRecipientCount: 1,
            rejectedRecipientCount: 0,
            attemptCount: 1,
            messageId: '<provider-id@example.test>',
        });
        expect(mocks.transportSendMail).toHaveBeenCalledWith(expect.objectContaining({
            from: { name: 'Neryth Operations', address: 'sender@example.test' },
            replyTo: 'support@example.test',
            envelope: { from: 'bounces@example.test', to: ['recipient@example.test'] },
        }));
        expect(JSON.stringify(result)).not.toContain('recipient@example.test');
        expect(JSON.stringify(mocks.logger.info.mock.calls)).not.toContain('recipient@example.test');
        expect(JSON.stringify(mocks.logger.info.mock.calls)).not.toContain('Sensitive subject');
        expect(JSON.stringify(mocks.logger.info.mock.calls)).not.toContain('Secret body');
        expect(JSON.stringify(mocks.transportSendMail.mock.calls)).not.toContain('attacker@example.test');
    });

    it('returns partially accepted without retrying accepted recipients', async () => {
        mocks.transportSendMail.mockResolvedValue({
            accepted: ['accepted@example.test'],
            rejected: ['rejected@example.test'],
            messageId: 'provider-id',
        });
        const { sendMail } = await import('./email');

        const result = await sendMail({
            to: ['accepted@example.test', 'rejected@example.test'],
            subject: 'Subject',
            html: '<p>Body</p>',
        });

        expect(result).toMatchObject({
            state: 'partially_accepted',
            acceptedRecipientCount: 1,
            rejectedRecipientCount: 1,
            attemptCount: 1,
        });
        expect(mocks.transportSendMail).toHaveBeenCalledTimes(1);
    });

    it('throws a typed permanent error for zero accepted recipients without retrying', async () => {
        mocks.transportSendMail.mockResolvedValue({
            accepted: [],
            rejected: ['recipient@example.test'],
            messageId: 'provider-id',
        });
        const { EmailSubmissionError, sendMail } = await import('./email');

        const error = await sendMail({
            to: 'recipient@example.test',
            subject: 'Subject',
            html: '<p>Body</p>',
        }).catch((caught) => caught);
        expect(error).toBeInstanceOf(EmailSubmissionError);
        expect(error).toMatchObject({
            name: 'EmailSubmissionError',
            code: 'EMAIL_RECIPIENTS_REJECTED',
            retryable: false,
            state: 'rejected',
            attemptCount: 1,
            acceptedRecipientCount: 0,
            rejectedRecipientCount: 1,
        });
        expect(mocks.transportSendMail).toHaveBeenCalledTimes(1);
    });

    it('retries a retryable transport failure and returns acceptance', async () => {
        vi.useFakeTimers();
        mocks.transportSendMail
            .mockRejectedValueOnce(Object.assign(new Error('temporary SMTP failure'), { code: 'ETIMEDOUT' }))
            .mockResolvedValueOnce({ accepted: ['recipient@example.test'], rejected: [], messageId: 'provider-id' });
        const { sendMail } = await import('./email');

        const promise = sendMail({ to: 'recipient@example.test', subject: 'Subject', html: 'Body' }, {
            maxAttempts: 2,
            retryBaseDelayMs: 1,
        });
        await vi.runAllTimersAsync();

        await expect(promise).resolves.toMatchObject({ state: 'accepted', attemptCount: 2 });
        expect(mocks.transportSendMail).toHaveBeenCalledTimes(2);
    });

    it('throws a typed exhausted error after the explicit bounded attempt count', async () => {
        vi.useFakeTimers();
        mocks.transportSendMail.mockRejectedValue(
            Object.assign(new Error('temporary SMTP failure'), { responseCode: 421, code: 'ETIMEDOUT' }),
        );
        const { sendMail } = await import('./email');

        const promise = sendMail({ to: 'recipient@example.test', subject: 'Subject', html: 'Body' }, {
            maxAttempts: 3,
            retryBaseDelayMs: 1,
        });
        const rejection = expect(promise).rejects.toMatchObject({
            name: 'EmailSubmissionError',
            code: 'EMAIL_SUBMISSION_EXHAUSTED',
            retryable: true,
            state: 'exhausted',
            attemptCount: 3,
            acceptedRecipientCount: 0,
        });
        await vi.runAllTimersAsync();

        await rejection;
        expect(mocks.transportSendMail).toHaveBeenCalledTimes(3);
        const logs = JSON.stringify(mocks.logger.error.mock.calls);
        expect(logs).not.toContain('recipient@example.test');
        expect(logs).not.toContain('temporary SMTP failure');
    });

    it('does not retry a permanent SMTP/configuration failure', async () => {
        mocks.transportSendMail.mockRejectedValue(
            Object.assign(new Error('authentication failed'), { responseCode: 535, code: 'EAUTH' }),
        );
        const { sendMail } = await import('./email');

        await expect(sendMail({ to: 'recipient@example.test', subject: 'Subject', html: 'Body' }))
            .rejects.toMatchObject({
                code: 'EMAIL_SUBMISSION_REJECTED',
                retryable: false,
                state: 'rejected',
                attemptCount: 1,
            });
        expect(mocks.transportSendMail).toHaveBeenCalledTimes(1);
    });

    it('defaults envelope sender to From and keeps legacy SMTP_FROM compatibility', async () => {
        delete process.env.EMAIL_ENVELOPE_FROM;
        delete process.env.EMAIL_REPLY_TO;
        delete process.env.EMAIL_FROM;
        process.env.EMAIL_FROM_NAME = 'Legacy Neryth';
        process.env.SMTP_FROM = 'legacy@example.test';
        mocks.transportSendMail.mockResolvedValue({ accepted: ['recipient@example.test'], rejected: [] });
        const { emailSenderPolicy, sendMail } = await import('./email');

        expect(emailSenderPolicy).toEqual({
            from: { name: 'Legacy Neryth', address: 'legacy@example.test' },
            envelopeFrom: 'legacy@example.test',
        });
        await sendMail({ to: 'recipient@example.test', subject: 'Subject', html: 'Body' });
        expect(mocks.transportSendMail).toHaveBeenCalledWith(expect.objectContaining({
            envelope: { from: 'legacy@example.test', to: ['recipient@example.test'] },
        }));
    });

    it('keeps development transport logs free of message content and recipient addresses', async () => {
        delete process.env.SMTP_HOST;
        mocks.transportSendMail.mockResolvedValue({
            message: JSON.stringify({
                to: 'recipient@example.test',
                subject: 'Sensitive subject',
                html: '<p>Secret body</p>',
            }),
            messageId: 'dev-provider-id',
        });
        const { sendMail } = await import('./email');

        await sendMail({
            to: 'recipient@example.test',
            subject: 'Sensitive subject',
            html: '<p>Secret body</p>',
        });

        const logs = JSON.stringify([
            ...mocks.logger.info.mock.calls,
            ...mocks.logger.warn.mock.calls,
            ...mocks.logger.error.mock.calls,
        ]);
        expect(logs).not.toContain('recipient@example.test');
        expect(logs).not.toContain('Sensitive subject');
        expect(logs).not.toContain('Secret body');
    });
});
