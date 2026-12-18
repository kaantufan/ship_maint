import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    createTransport: vi.fn(),
    transportSendMail: vi.fn(),
    logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
    checkEmailDeliverability: vi.fn(),
}));

vi.mock('nodemailer', () => ({
    default: { createTransport: mocks.createTransport },
}));

vi.mock('./logger', () => ({ default: mocks.logger }));
vi.mock('../utils/emailDeliverability', () => ({
    checkEmailDeliverability: mocks.checkEmailDeliverability,
}));

describe('email transport submission contract', () => {
    const originalEnv = process.env;

    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        mocks.transportSendMail.mockReset();
        mocks.checkEmailDeliverability.mockReset().mockResolvedValue({ ok: true });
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
            replyTo: { name: '', address: 'support@example.test' },
            envelope: { from: 'bounces@example.test', to: ['recipient@example.test'] },
        }));
        expect(mocks.transportSendMail.mock.calls[0]?.[0]).not.toHaveProperty('headers.X-SMTPAPI');
        expect(JSON.stringify(result)).not.toContain('recipient@example.test');
        expect(JSON.stringify(mocks.logger.info.mock.calls)).not.toContain('recipient@example.test');
        expect(JSON.stringify(mocks.logger.info.mock.calls)).not.toContain('provider-id@example.test');
        expect(JSON.stringify(mocks.logger.info.mock.calls)).not.toContain('Sensitive subject');
        expect(JSON.stringify(mocks.logger.info.mock.calls)).not.toContain('Secret body');
        expect(JSON.stringify(mocks.transportSendMail.mock.calls)).not.toContain('attacker@example.test');
    });

    it('derives deterministic Message-ID only from an opaque correlation and sender policy domain', async () => {
        mocks.transportSendMail.mockResolvedValue({ accepted: ['recipient@example.test'], rejected: [] });
        const { sendMail } = await import('./email');

        await sendMail({
            to: 'recipient@example.test',
            subject: 'Subject',
            html: 'Body',
            correlationId: 'outbox_01-safe',
        });

        expect(mocks.transportSendMail).toHaveBeenCalledWith(expect.objectContaining({
            messageId: '<outbox_01-safe@example.test>',
        }));
    });

    it('marks mail auto-generated and keeps an uncorrelated Message-ID on the From domain, not the envelope', async () => {
        process.env.EMAIL_ENVELOPE_FROM = 'bounces@bounce.example.org';
        mocks.transportSendMail.mockResolvedValue({ accepted: ['recipient@example.test'], rejected: [] });
        const { sendMail } = await import('./email');

        await sendMail({ to: 'recipient@example.test', subject: 'Subject', html: 'Body' });

        const submitted = mocks.transportSendMail.mock.calls[0]?.[0];
        expect(submitted.headers).toEqual({ 'Auto-Submitted': 'auto-generated' });
        expect(submitted.messageId).toMatch(/^<[0-9a-f-]{36}@example\.test>$/);
        expect(submitted.envelope.from).toBe('bounces@bounce.example.org');
    });

    it.each([
        ['production', 'Neryth <noreply@gmail.com>', true],
        ['production', 'Neryth <noreply@GoogleMail.com>', true],
        ['production', 'Neryth <noreply@neryth.com>', false],
        ['development', 'Neryth <noreply@outlook.com>', false],
    ])('in %s warns at startup for %s: %s', async (nodeEnv, from, warns) => {
        process.env.NODE_ENV = nodeEnv;
        process.env.EMAIL_FROM = from;
        await import('./email');

        const warned = mocks.logger.warn.mock.calls.some(([message]) => String(message).includes('free-mail domain'));
        expect(warned).toBe(warns);
    });

    it('uses the isolated SendGrid invitation STARTTLS profile and exact durable Message-ID', async () => {
        process.env.SENDGRID_INVITATION_SMTP_ENABLED = 'true';
        process.env.SENDGRID_INVITATION_SMTP_API_KEY = 'SG.test-only';
        process.env.SENDGRID_INVITATION_FROM_EMAIL = 'invites@invitation.example';
        process.env.SENDGRID_INVITATION_FROM_NAME = 'Neryth Invitations';
        mocks.transportSendMail.mockResolvedValue({ accepted: ['recipient@example.test'], rejected: [] });
        const { buildEmailTransportMessageId, sendMail } = await import('./email');
        const token = `${'a'.repeat(43)}.${'b'.repeat(43)}`;
        const messageId = buildEmailTransportMessageId(token, 'sendgrid_invitation');

        await sendMail({
            to: 'recipient@example.test', subject: 'Invite', html: 'Body',
            correlationId: token, transportMessageId: messageId,
        }, { maxAttempts: 1, transportProfile: 'sendgrid_invitation' });

        expect(mocks.createTransport).toHaveBeenCalledWith(expect.objectContaining({
            host: 'smtp.sendgrid.net', port: 587, secure: false, requireTLS: true,
            tls: { rejectUnauthorized: true }, auth: { user: 'apikey', pass: 'SG.test-only' },
        }));
        expect(mocks.transportSendMail).toHaveBeenCalledWith(expect.objectContaining({
            from: { name: 'Neryth Invitations', address: 'invites@invitation.example' },
            envelope: { from: 'invites@invitation.example', to: ['recipient@example.test'] },
            messageId: `<${token}@invitation.example>`,
            headers: {
                'Auto-Submitted': 'auto-generated',
                'X-SMTPAPI': JSON.stringify({
                    filters: {
                        clicktrack: { settings: { enable: 0, enable_text: false } },
                    },
                }),
            },
        }));
        expect(JSON.stringify(mocks.transportSendMail.mock.calls)).not.toContain('sender@example.test');
        expect(JSON.stringify(mocks.transportSendMail.mock.calls)).not.toContain('bounces@example.test');
    });

    describe('deliverability gate', () => {
        it('rejects a single undeliverable recipient with a non-retryable EMAIL_RECIPIENT_INVALID and never submits', async () => {
            mocks.checkEmailDeliverability.mockResolvedValue({ ok: false, reason: 'MAILBOX_NOT_FOUND' });
            const { EmailSubmissionError, sendMail } = await import('./email');

            const error = await sendMail({ to: 'gone@example.test', subject: 'Subject', html: 'Body' })
                .catch((caught) => caught);

            expect(error).toBeInstanceOf(EmailSubmissionError);
            expect(error).toMatchObject({
                code: 'EMAIL_RECIPIENT_INVALID',
                state: 'rejected',
                retryable: false,
                attemptCount: 0,
                acceptedRecipientCount: 0,
                rejectedRecipientCount: 1,
            });
            expect(mocks.transportSendMail).not.toHaveBeenCalled();
        });

        it('drops only the rejected recipient and still sends to the good ones', async () => {
            mocks.checkEmailDeliverability.mockImplementation(async (address: string) => (
                address.startsWith('gone') ? { ok: false, reason: 'DOMAIN_NOT_FOUND' } : { ok: true }
            ));
            mocks.transportSendMail.mockResolvedValue({ accepted: ['good@example.test'], rejected: [], messageId: 'provider-id' });
            const { sendMail } = await import('./email');

            const result = await sendMail({ to: ['gone@example.test', 'good@example.test'], subject: 'S', html: 'B' });

            expect(mocks.transportSendMail).toHaveBeenCalledWith(expect.objectContaining({
                to: ['good@example.test'],
                envelope: { from: 'bounces@example.test', to: ['good@example.test'] },
            }));
            expect(result).toMatchObject({
                state: 'partially_accepted',
                acceptedRecipientCount: 1,
                rejectedRecipientCount: 1,
            });
        });

        it('gates the SendGrid invitation profile too', async () => {
            process.env.SENDGRID_INVITATION_SMTP_ENABLED = 'true';
            process.env.SENDGRID_INVITATION_SMTP_API_KEY = 'SG.test-only';
            process.env.SENDGRID_INVITATION_FROM_EMAIL = 'invites@invitation.example';
            mocks.checkEmailDeliverability.mockResolvedValue({ ok: false, reason: 'DOMAIN_NO_MAIL' });
            const { sendMail } = await import('./email');

            await expect(sendMail(
                { to: 'recipient@example.test', subject: 'Invite', html: 'Body' },
                { transportProfile: 'sendgrid_invitation' },
            )).rejects.toMatchObject({ code: 'EMAIL_RECIPIENT_INVALID', retryable: false });
            expect(mocks.transportSendMail).not.toHaveBeenCalled();
        });

        it('skips the network checks on the JSON transport (no SMTP_HOST), which delivers nothing', async () => {
            delete process.env.SMTP_HOST;
            delete process.env.EMAIL_FROM;
            mocks.checkEmailDeliverability.mockResolvedValue({ ok: false, reason: 'DOMAIN_NOT_FOUND' });
            mocks.transportSendMail.mockResolvedValue({ message: '{}' });
            const { sendMail } = await import('./email');

            await expect(sendMail({ to: 'anyone@example.test', subject: 'S', html: 'B' })).resolves.toMatchObject({
                state: 'accepted',
            });
            expect(mocks.checkEmailDeliverability).not.toHaveBeenCalled();
        });
    });

    it('selects the global SMTP profile only when the zero-cost invitation mode is explicit', async () => {
        process.env.TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE = 'default';
        const { getTenantAccessInvitationTransportProfile } = await import('./email');
        expect(getTenantAccessInvitationTransportProfile()).toBe('default');
    });

    it('fails closed on an unknown invitation transport profile', async () => {
        process.env.TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE = 'ambient-provider';
        await expect(import('./email')).rejects.toMatchObject({
            name: 'EmailConfigurationError',
            code: 'TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE_INVALID',
        });
    });

    it('rejects UUID and generic opaque Message-IDs for the callback-bound invitation profile', async () => {
        process.env.SENDGRID_INVITATION_SMTP_ENABLED = 'true';
        process.env.SENDGRID_INVITATION_SMTP_API_KEY = 'SG.test-only';
        process.env.SENDGRID_INVITATION_FROM_EMAIL = 'invites@invitation.example';
        const { buildEmailTransportMessageId } = await import('./email');

        expect(() => buildEmailTransportMessageId(
            '22222222-2222-4222-8222-222222222222',
            'sendgrid_invitation',
        )).toThrow('EMAIL_SUBMISSION_REJECTED');
        expect(() => buildEmailTransportMessageId('opaque-but-not-signed', 'sendgrid_invitation'))
            .toThrow('EMAIL_SUBMISSION_REJECTED');
    });

    it('does not fall back to the global transport when the invitation profile is disabled', async () => {
        const { sendMail } = await import('./email');
        await expect(sendMail({
            to: 'recipient@example.test', subject: 'Invite', html: 'Body', correlationId: 'safe-id',
        }, { transportProfile: 'sendgrid_invitation' })).rejects.toMatchObject({
            name: 'EmailConfigurationError', code: 'SENDGRID_INVITATION_SMTP_UNAVAILABLE',
        });
        expect(mocks.transportSendMail).not.toHaveBeenCalled();
    });

    it('rejects correlation header injection before transport submission', async () => {
        const { sendMail } = await import('./email');
        await expect(sendMail({
            to: 'recipient@example.test',
            subject: 'Subject',
            html: 'Body',
            correlationId: 'safe@example.test>\r\nBcc: victim@example.test',
        })).rejects.toMatchObject({
            name: 'EmailSubmissionError',
            code: 'EMAIL_SUBMISSION_REJECTED',
            retryable: false,
        });
        expect(mocks.transportSendMail).not.toHaveBeenCalled();
        expect(JSON.stringify([
            ...mocks.logger.info.mock.calls,
            ...mocks.logger.warn.mock.calls,
            ...mocks.logger.error.mock.calls,
        ])).not.toContain('victim@example.test');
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

    it('fails closed without retry when a transport timeout has no definite SMTP response', async () => {
        mocks.transportSendMail
            .mockRejectedValueOnce(Object.assign(new Error('temporary SMTP failure'), { code: 'ETIMEDOUT' }))
            .mockResolvedValueOnce({ accepted: ['recipient@example.test'], rejected: [], messageId: 'provider-id' });
        const { sendMail } = await import('./email');

        await expect(sendMail({ to: 'recipient@example.test', subject: 'Subject', html: 'Body' }, {
            maxAttempts: 2,
            retryBaseDelayMs: 1,
        })).rejects.toMatchObject({
            code: 'EMAIL_SUBMISSION_UNKNOWN',
            state: 'unknown',
            retryable: false,
            attemptCount: 1,
        });
        expect(mocks.transportSendMail).toHaveBeenCalledTimes(1);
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

    it('omits adversarial provider codes from typed errors and logs', async () => {
        mocks.transportSendMail.mockRejectedValue(
            Object.assign(new Error('provider failure'), {
                code: 'SECRET_TOKEN_VALUE',
                responseCode: 550,
            }),
        );
        const { sendMail } = await import('./email');

        const error = await sendMail({
            to: 'recipient@example.test',
            subject: 'Subject',
            html: 'Body',
        }).catch((caught) => caught);

        expect(error).toMatchObject({ code: 'EMAIL_SUBMISSION_REJECTED' });
        expect(error.providerCode).toBeUndefined();
        expect(JSON.stringify(mocks.logger.error.mock.calls)).not.toContain('SECRET_TOKEN_VALUE');
    });

    it('omits unsafe provider message identifiers from typed results and logs', async () => {
        mocks.transportSendMail.mockResolvedValue({
            accepted: ['recipient@example.test'],
            rejected: [],
            messageId: 'secret token value',
        });
        const { sendMail } = await import('./email');

        const result = await sendMail({
            to: 'recipient@example.test',
            subject: 'Subject',
            html: 'Body',
        });

        expect(result.messageId).toBeUndefined();
        expect(JSON.stringify(mocks.logger.info.mock.calls)).not.toContain('secret token value');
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

    it.each([
        ['EENVELOPE', 450],
        ['EMESSAGE', 451],
        ['EAUTH', 454],
    ])('treats SMTP 4xx as retryable even when Nodemailer code is %s', async (code, responseCode) => {
        vi.useFakeTimers();
        mocks.transportSendMail
            .mockRejectedValueOnce(Object.assign(new Error('temporary provider response'), { code, responseCode }))
            .mockResolvedValueOnce({ accepted: ['recipient@example.test'], rejected: [] });
        const { sendMail } = await import('./email');

        const promise = sendMail(
            { to: 'recipient@example.test', subject: 'Subject', html: 'Body' },
            { maxAttempts: 2, retryBaseDelayMs: 100 },
        );
        await vi.runAllTimersAsync();

        await expect(promise).resolves.toMatchObject({ state: 'accepted', attemptCount: 2 });
        expect(mocks.transportSendMail).toHaveBeenCalledTimes(2);
    });

    it.each([
        ['EENVELOPE', 550],
        ['EMESSAGE', 551],
        ['EAUTH', 554],
    ])('treats SMTP 5xx as permanent when Nodemailer code is %s', async (code, responseCode) => {
        mocks.transportSendMail.mockRejectedValue(
            Object.assign(new Error('permanent provider response'), { code, responseCode }),
        );
        const { sendMail } = await import('./email');

        await expect(sendMail({ to: 'recipient@example.test', subject: 'Subject', html: 'Body' }))
            .rejects.toMatchObject({
                code: 'EMAIL_SUBMISSION_REJECTED',
                retryable: false,
                providerCode: code,
                providerResponseCode: responseCode,
            });
        expect(mocks.transportSendMail).toHaveBeenCalledTimes(1);
    });

    it('honours an explicit nontrivial retry delay instead of applying the attempts cap', async () => {
        vi.useFakeTimers();
        mocks.transportSendMail
            .mockRejectedValueOnce(Object.assign(new Error('temporary'), { code: 'ETIMEDOUT', responseCode: 421 }))
            .mockResolvedValueOnce({ accepted: ['recipient@example.test'], rejected: [] });
        const { sendMail } = await import('./email');

        const promise = sendMail(
            { to: 'recipient@example.test', subject: 'Subject', html: 'Body' },
            { maxAttempts: 2, retryBaseDelayMs: 1250 },
        );
        await vi.advanceTimersByTimeAsync(1249);
        expect(mocks.transportSendMail).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);

        await expect(promise).resolves.toMatchObject({ attemptCount: 2 });
    });

    it('infers rejected count when only accepted metadata is present', async () => {
        mocks.transportSendMail.mockResolvedValue({ accepted: ['accepted@example.test'] });
        const { sendMail } = await import('./email');

        await expect(sendMail({
            to: ['accepted@example.test', 'rejected@example.test'],
            subject: 'Subject',
            html: 'Body',
        })).resolves.toMatchObject({
            state: 'partially_accepted',
            acceptedRecipientCount: 1,
            rejectedRecipientCount: 1,
        });
    });

    it('infers accepted count when only rejected metadata is present', async () => {
        mocks.transportSendMail.mockResolvedValue({ rejected: ['rejected@example.test'] });
        const { sendMail } = await import('./email');

        await expect(sendMail({
            to: ['accepted@example.test', 'rejected@example.test'],
            subject: 'Subject',
            html: 'Body',
        })).resolves.toMatchObject({
            state: 'partially_accepted',
            acceptedRecipientCount: 1,
            rejectedRecipientCount: 1,
        });
    });

    it('fails closed when SMTP provider count metadata is missing or inconsistent', async () => {
        const { sendMail } = await import('./email');

        mocks.transportSendMail.mockResolvedValueOnce({ messageId: 'provider-id' });
        await expect(sendMail({ to: 'recipient@example.test', subject: 'Subject', html: 'Body' }))
            .rejects.toMatchObject({ code: 'EMAIL_PROVIDER_RESPONSE_INVALID', retryable: false });

        mocks.transportSendMail.mockResolvedValueOnce({
            accepted: ['one@example.test', 'two@example.test'],
            rejected: ['three@example.test'],
        });
        await expect(sendMail({
            to: ['one@example.test', 'two@example.test'],
            subject: 'Subject',
            html: 'Body',
        })).rejects.toMatchObject({ code: 'EMAIL_PROVIDER_RESPONSE_INVALID', retryable: false });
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

    it.each([
        ['SMTP configured', { SMTP_HOST: 'smtp.example.test', NODE_ENV: 'development' }],
        ['production', { SMTP_HOST: undefined, NODE_ENV: 'production' }],
    ])('fails closed when EMAIL_FROM is missing in %s mode', async (_label, environment) => {
        delete process.env.EMAIL_FROM;
        delete process.env.SMTP_FROM;
        if (environment.SMTP_HOST === undefined) delete process.env.SMTP_HOST;
        else process.env.SMTP_HOST = environment.SMTP_HOST;
        process.env.NODE_ENV = environment.NODE_ENV;

        await expect(import('./email')).rejects.toMatchObject({
            name: 'EmailConfigurationError',
            code: 'EMAIL_FROM_REQUIRED',
        });
        expect(mocks.createTransport).not.toHaveBeenCalled();
    });

    it('uses the aligned neryth.com sender default only for local JSON transport', async () => {
        delete process.env.EMAIL_FROM;
        delete process.env.SMTP_FROM;
        delete process.env.SMTP_HOST;
        delete process.env.EMAIL_REPLY_TO;
        delete process.env.EMAIL_ENVELOPE_FROM;
        process.env.NODE_ENV = 'development';

        const { emailSenderPolicy } = await import('./email');

        expect(emailSenderPolicy.from).toEqual({ name: 'Neryth Operations', address: 'noreply@neryth.com' });
        expect(emailSenderPolicy.envelopeFrom).toBe('noreply@neryth.com');
    });

    it('keeps the actual sender policy immutable when the exported diagnostic copy is mutated', async () => {
        mocks.transportSendMail.mockResolvedValue({ accepted: ['recipient@example.test'], rejected: [] });
        const { emailSenderPolicy, sendMail } = await import('./email');

        try {
            (emailSenderPolicy as any).from.address = 'attacker@example.test';
            (emailSenderPolicy as any).replyTo = 'attacker@example.test';
            (emailSenderPolicy as any).envelopeFrom = 'attacker@example.test';
        } catch {
            // A frozen diagnostic copy may throw in strict mode.
        }
        await sendMail({ to: 'recipient@example.test', subject: 'Subject', html: 'Body' });

        expect(mocks.transportSendMail).toHaveBeenCalledWith(expect.objectContaining({
            from: { name: 'Neryth Operations', address: 'sender@example.test' },
            replyTo: { name: '', address: 'support@example.test' },
            envelope: { from: 'bounces@example.test', to: ['recipient@example.test'] },
        }));
    });

    it('passes mutable mailbox copies to transports that normalize address fields', async () => {
        mocks.transportSendMail.mockImplementation(async (message) => {
            message.from.address = message.from.address.toLowerCase();
            message.replyTo.address = message.replyTo.address.toLowerCase();
            return { accepted: ['recipient@example.test'], rejected: [] };
        });
        const { emailSenderPolicy, sendMail } = await import('./email');

        await expect(sendMail(
            { to: 'recipient@example.test', subject: 'Subject', html: 'Body' },
            { maxAttempts: 1 },
        )).resolves.toMatchObject({ state: 'accepted' });
        expect(emailSenderPolicy).toEqual({
            from: { name: 'Neryth Operations', address: 'sender@example.test' },
            replyTo: { name: '', address: 'support@example.test' },
            envelopeFrom: 'bounces@example.test',
        });
    });

    it.each([
        ['EMAIL_FROM', 'first@example.test, second@example.test'],
        ['EMAIL_FROM', 'sender@example.test\r\nBcc: victim@example.test'],
        ['EMAIL_FROM', 'not-an-email'],
        ['EMAIL_FROM_NAME', 'Neryth\r\nBcc: victim@example.test'],
        ['EMAIL_REPLY_TO', 'first@example.test, second@example.test'],
        ['EMAIL_REPLY_TO', 'reply@example.test\nBcc: victim@example.test'],
        ['EMAIL_REPLY_TO', 'not-an-email'],
        ['EMAIL_ENVELOPE_FROM', 'Envelope <bounce@example.test>'],
        ['EMAIL_ENVELOPE_FROM', 'first@example.test,second@example.test'],
        ['EMAIL_ENVELOPE_FROM', 'bounce@example.test\r\nBcc: victim@example.test'],
    ])('fails closed for invalid sender configuration %s', async (key, value) => {
        process.env[key] = value;

        await expect(import('./email')).rejects.toMatchObject({
            name: 'EmailConfigurationError',
        });
        expect(mocks.createTransport).not.toHaveBeenCalled();
    });

    it('parses exactly one formatted From and Reply-To mailbox canonically', async () => {
        process.env.EMAIL_FROM = '"Neryth Ops" <Sender@Example.Test>';
        delete process.env.EMAIL_FROM_NAME;
        process.env.EMAIL_REPLY_TO = 'Support Team <support@example.test>';
        delete process.env.EMAIL_ENVELOPE_FROM;
        mocks.transportSendMail.mockResolvedValue({ accepted: ['recipient@example.test'], rejected: [] });
        const { emailSenderPolicy, sendMail } = await import('./email');

        expect(emailSenderPolicy).toEqual({
            from: { name: 'Neryth Ops', address: 'Sender@example.test' },
            replyTo: { name: 'Support Team', address: 'support@example.test' },
            envelopeFrom: 'Sender@example.test',
        });
        await sendMail({ to: 'recipient@example.test', subject: 'Subject', html: 'Body' });
        expect(mocks.transportSendMail).toHaveBeenCalledWith(expect.objectContaining({
            replyTo: { name: 'Support Team', address: 'support@example.test' },
        }));
    });

    it('does not expose the raw transport as a sender-policy bypass', async () => {
        const emailModule = await import('./email');

        expect(emailModule).not.toHaveProperty('transporter');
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

    it.each([true, false])('omits adversarial malformed recipient metadata in %s transport logs', async (smtpEnabled) => {
        if (!smtpEnabled) delete process.env.SMTP_HOST;
        mocks.transportSendMail.mockResolvedValue(
            smtpEnabled
                ? { accepted: ['user@example.test\nsecret-value'], rejected: [] }
                : { message: '{}', messageId: 'dev-provider-id' },
        );
        const { sendMail } = await import('./email');

        if (smtpEnabled) {
            await sendMail({ to: 'user@example.test\nsecret-value', subject: 'Subject', html: 'Body' });
        } else {
            await sendMail({ to: 'user@example.test\nsecret-value', subject: 'Subject', html: 'Body' });
        }
        const logs = JSON.stringify([
            ...mocks.logger.info.mock.calls,
            ...mocks.logger.warn.mock.calls,
            ...mocks.logger.error.mock.calls,
        ]);
        expect(logs).not.toContain('secret-value');
        expect(logs).not.toContain('user@example.test');
    });
});
