import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    sendMail: vi.fn(),
    getTenantPrisma: vi.fn(),
    logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('bullmq', () => ({
    Worker: vi.fn(),
    UnrecoverableError: class UnrecoverableError extends Error {
        constructor(message: string) {
            super(message);
            this.name = 'UnrecoverableError';
        }
    },
}));
vi.mock('../queues', () => ({
    queueConnection: {},
    QUEUE_NAMES: { EMAIL_NOTIFICATION: 'email-notification' },
}));
vi.mock('../config/email', () => ({
    sendMail: mocks.sendMail,
    EmailSubmissionError: class EmailSubmissionError extends Error {},
}));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mocks.getTenantPrisma }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('./workerConfig', () => ({ getWorkerConcurrency: () => 1 }));

import * as emailTemplates from '../templates/emailTemplates';
import {
    checkDomainRateLimit,
    MAX_EMAILS_PER_DOMAIN_PER_HOUR,
    processEmailJob,
} from './emailWorker';

const accepted = {
    state: 'accepted' as const,
    acceptedRecipientCount: 1,
    rejectedRecipientCount: 0,
    attemptCount: 1,
    messageId: 'provider-id',
};

function job(overrides: Record<string, unknown> = {}) {
    return {
        id: 'job-1',
        data: {
            to: 'recipient@example.test',
            templateName: 'verification',
            templateData: { name: 'Ada', token: 'secret-token' },
            metadata: { companyId: 'company-1', notificationId: 'notification-1' },
            ...overrides,
        },
        updateProgress: vi.fn().mockResolvedValue(undefined),
        attemptsMade: 0,
    } as any;
}

describe('email worker submission boundary', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.sendMail.mockResolvedValue(accepted);
        mocks.getTenantPrisma.mockReturnValue({ notification: { update: vi.fn().mockResolvedValue({}) } });
    });

    it('renders a built-in template once and submits exactly once with one transport attempt', async () => {
        const renderSpy = vi.spyOn(emailTemplates, 'renderEmailTemplate');
        const result = await processEmailJob(job());

        expect(renderSpy).toHaveBeenCalledTimes(1);
        expect(renderSpy).toHaveBeenCalledWith('EMAIL_VERIFICATION', expect.objectContaining({
            userName: 'Ada',
            verificationUrl: 'http://localhost:5173/verify-email?token=secret-token',
        }));
        expect(renderSpy.mock.calls[0][1]).not.toHaveProperty('token');
        expect(renderSpy.mock.calls[0][1]).not.toHaveProperty('code');
        expect(mocks.sendMail).toHaveBeenCalledTimes(1);
        expect(mocks.sendMail).toHaveBeenCalledWith(expect.objectContaining({
            to: 'recipient@example.test',
            subject: 'Verify your email address',
            html: expect.stringContaining('http://localhost:5173/verify-email?token=secret-token'),
            text: expect.stringContaining('http://localhost:5173/verify-email?token=secret-token'),
        }), { maxAttempts: 1 });
        expect(mocks.sendMail.mock.calls[0][0]).not.toHaveProperty('from');
        expect(result).toMatchObject({ state: 'accepted', acceptedRecipientCount: 1, templateName: 'verification' });
        expect(JSON.stringify(result)).not.toContain('recipient@example.test');
    });

    it('uses the same single submission boundary for custom templates', async () => {
        const result = await processEmailJob(job({
            templateName: 'custom',
            subject: 'Top-level subject',
            templateData: { subject: 'Embedded subject', html: '<p>custom</p>', text: 'custom' },
        }));

        expect(mocks.sendMail).toHaveBeenCalledTimes(1);
        expect(mocks.sendMail).toHaveBeenCalledWith({
            to: 'recipient@example.test',
            subject: 'Top-level subject',
            html: '<p>custom</p>',
            text: 'custom',
        }, { maxAttempts: 1 });
        expect(result.state).toBe('accepted');
    });

    it('fails malformed queued recipients permanently before quota or transport work', async () => {
        const malformedJob = job({ to: 'user@example.test\nsecret-value' });

        await expect(processEmailJob(malformedJob)).rejects.toMatchObject({
            name: 'UnrecoverableError',
            message: 'EMAIL_RECIPIENT_INVALID',
        });
        expect(mocks.sendMail).not.toHaveBeenCalled();
        expect(malformedJob.updateProgress).not.toHaveBeenCalled();
        expect(JSON.stringify(mocks.logger.warn.mock.calls)).not.toContain('secret-value');
    });

    it('keeps an exhausted quota for an otherwise valid domain retryable', async () => {
        const recipient = 'recipient@quota-limit.example.test';
        for (let count = 0; count < MAX_EMAILS_PER_DOMAIN_PER_HOUR; count += 1) {
            expect(checkDomainRateLimit(recipient)).toBe(true);
        }

        await expect(processEmailJob(job({ to: recipient }))).rejects.toMatchObject({
            name: 'Error',
            message: 'EMAIL_DOMAIN_RATE_LIMITED',
        });
        expect(mocks.sendMail).not.toHaveBeenCalled();
    });

    it('does not complete a permanent rejected submission', async () => {
        mocks.sendMail.mockRejectedValue(Object.assign(new Error('safe failure'), {
            name: 'EmailSubmissionError',
            code: 'EMAIL_RECIPIENTS_REJECTED',
            retryable: false,
            state: 'rejected',
            attemptCount: 1,
            acceptedRecipientCount: 0,
            rejectedRecipientCount: 1,
        }));

        await expect(processEmailJob(job())).rejects.toMatchObject({ name: 'UnrecoverableError' });
        expect(mocks.sendMail).toHaveBeenCalledTimes(1);
    });

    it('fails retryably after one SMTP submission so BullMQ owns retry', async () => {
        const retryable = Object.assign(new Error('safe failure'), {
            name: 'EmailSubmissionError',
            code: 'EMAIL_SUBMISSION_EXHAUSTED',
            retryable: true,
            state: 'exhausted',
            attemptCount: 1,
            acceptedRecipientCount: 0,
            rejectedRecipientCount: 0,
        });
        mocks.sendMail.mockRejectedValue(retryable);

        await expect(processEmailJob(job())).rejects.toBe(retryable);
        expect(mocks.sendMail).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['EENVELOPE', 450],
        ['EMESSAGE', 451],
        ['EAUTH', 454],
    ])('keeps %s SMTP %i failure retryable for BullMQ ownership', async (providerCode, providerResponseCode) => {
        const retryable = Object.assign(new Error('safe failure'), {
            name: 'EmailSubmissionError',
            code: 'EMAIL_SUBMISSION_EXHAUSTED',
            retryable: true,
            state: 'exhausted',
            attemptCount: 1,
            acceptedRecipientCount: 0,
            rejectedRecipientCount: 0,
            providerCode,
            providerResponseCode,
        });
        mocks.sendMail.mockRejectedValue(retryable);

        await expect(processEmailJob(job())).rejects.toBe(retryable);
        expect(mocks.sendMail).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['EENVELOPE', 550],
        ['EMESSAGE', 551],
        ['EAUTH', 554],
    ])('makes %s SMTP %i failure unrecoverable for BullMQ ownership', async (providerCode, providerResponseCode) => {
        mocks.sendMail.mockRejectedValue(Object.assign(new Error('safe failure'), {
            name: 'EmailSubmissionError',
            code: 'EMAIL_SUBMISSION_REJECTED',
            retryable: false,
            state: 'rejected',
            attemptCount: 1,
            acceptedRecipientCount: 0,
            rejectedRecipientCount: 0,
            providerCode,
            providerResponseCode,
        }));

        await expect(processEmailJob(job())).rejects.toMatchObject({ name: 'UnrecoverableError' });
        expect(mocks.sendMail).toHaveBeenCalledTimes(1);
    });

    it('completes partial acceptance without retrying already accepted recipients', async () => {
        mocks.sendMail.mockResolvedValue({
            state: 'partially_accepted',
            acceptedRecipientCount: 1,
            rejectedRecipientCount: 1,
            attemptCount: 1,
            messageId: 'provider-id',
        });

        await expect(processEmailJob(job())).resolves.toMatchObject({
            state: 'partially_accepted',
            acceptedRecipientCount: 1,
            rejectedRecipientCount: 1,
        });
        expect(mocks.sendMail).toHaveBeenCalledTimes(1);
    });

    it('keeps recipient, subject, body and tokens out of worker logs', async () => {
        await processEmailJob(job());

        const logs = JSON.stringify([
            ...mocks.logger.info.mock.calls,
            ...mocks.logger.warn.mock.calls,
            ...mocks.logger.error.mock.calls,
        ]);
        expect(logs).not.toContain('recipient@example.test');
        expect(logs).not.toContain('provider-id');
        expect(logs).not.toContain('secret-token');
        expect(logs).not.toContain('<p>verify</p>');
        expect(logs).not.toContain('Verify');
    });
});
