import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('ioredis', () => ({ default: vi.fn() }));
vi.mock('bullmq', () => ({ Queue: vi.fn(), Job: vi.fn() }));

import { logEmailQueueCompleted, logEmailQueueFailed } from './index';

function job(to: string) {
    return {
        id: 'job-1',
        attemptsMade: 2,
        data: {
            to,
            templateName: 'verification',
            templateData: {},
            metadata: { companyId: 'company-1', notificationId: 'notification-1' },
        },
    } as any;
}

describe('email queue event logging', () => {
    beforeEach(() => vi.clearAllMocks());

    it('uses submission terminology and safe state/count metadata only', () => {
        logEmailQueueCompleted(job('recipient@example.test'), {
            state: 'accepted',
            acceptedRecipientCount: 1,
            rejectedRecipientCount: 0,
            messageId: 'provider-id',
        });

        expect(mocks.logger.info).toHaveBeenCalledWith('Email submission job completed', expect.objectContaining({
            jobId: 'job-1',
            recipientDomain: 'example.test',
            state: 'accepted',
            acceptedRecipientCount: 1,
        }));
        const logs = JSON.stringify(mocks.logger.info.mock.calls);
        expect(logs).not.toContain('recipient@example.test');
        expect(logs).not.toContain('sent successfully');
    });

    it('omits an adversarial domain and never logs raw errors or messages', () => {
        const error = Object.assign(new Error('secret recipient@example.test token-value'), {
            name: 'EmailSubmissionError',
            code: 'EMAIL_SUBMISSION_EXHAUSTED',
            response: 'raw SMTP response',
        });
        logEmailQueueFailed(job('user@example.test\nsecret-value'), error);

        expect(mocks.logger.error).toHaveBeenCalledWith('Email submission job failed', expect.objectContaining({
            errorCode: 'EMAIL_SUBMISSION_EXHAUSTED',
            errorType: 'EmailSubmissionError',
            recipientDomain: undefined,
        }));
        const logs = JSON.stringify(mocks.logger.error.mock.calls);
        expect(logs).not.toContain('secret-value');
        expect(logs).not.toContain('recipient@example.test');
        expect(logs).not.toContain('raw SMTP response');
        expect(logs).not.toContain('token-value');
    });
});
