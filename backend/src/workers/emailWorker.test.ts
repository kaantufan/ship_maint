import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    sendMail: vi.fn(),
    renderEmailTemplate: vi.fn(),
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
vi.mock('../templates/emailTemplates', () => ({ renderEmailTemplate: mocks.renderEmailTemplate }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mocks.getTenantPrisma }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('./workerConfig', () => ({ getWorkerConcurrency: () => 1 }));

import { processEmailJob } from './emailWorker';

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
        mocks.renderEmailTemplate.mockReturnValue({ subject: 'Verify', html: '<p>verify</p>', text: 'verify' });
        mocks.sendMail.mockResolvedValue(accepted);
        mocks.getTenantPrisma.mockReturnValue({ notification: { update: vi.fn().mockResolvedValue({}) } });
    });

    it('renders a built-in template once and submits exactly once with one transport attempt', async () => {
        const result = await processEmailJob(job());

        expect(mocks.renderEmailTemplate).toHaveBeenCalledTimes(1);
        expect(mocks.renderEmailTemplate).toHaveBeenCalledWith('EMAIL_VERIFICATION', expect.objectContaining({
            userName: 'Ada',
            code: 'secret-token',
            expiresIn: '24 hours',
        }));
        expect(mocks.sendMail).toHaveBeenCalledTimes(1);
        expect(mocks.sendMail).toHaveBeenCalledWith(expect.objectContaining({
            to: 'recipient@example.test',
            subject: 'Verify',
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

        expect(mocks.renderEmailTemplate).not.toHaveBeenCalled();
        expect(mocks.sendMail).toHaveBeenCalledTimes(1);
        expect(mocks.sendMail).toHaveBeenCalledWith({
            to: 'recipient@example.test',
            subject: 'Top-level subject',
            html: '<p>custom</p>',
            text: 'custom',
        }, { maxAttempts: 1 });
        expect(result.state).toBe('accepted');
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
        expect(logs).not.toContain('secret-token');
        expect(logs).not.toContain('<p>verify</p>');
        expect(logs).not.toContain('Verify');
    });
});
