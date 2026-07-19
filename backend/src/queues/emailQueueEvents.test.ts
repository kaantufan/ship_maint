import { beforeEach, describe, expect, it, vi } from 'vitest';
import Redis from 'ioredis';
import { Queue } from 'bullmq';

const mocks = vi.hoisted(() => ({
    logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('ioredis', () => ({ default: vi.fn() }));
vi.mock('bullmq', () => ({ Queue: vi.fn(), Job: vi.fn() }));

import { checkRedisAvailability, initializeQueues, logEmailQueueCompleted, logEmailQueueFailed } from './index';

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
        expect(logs).not.toContain('provider-id');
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

    it('registers only active queue listeners after Redis succeeds and keeps their diagnostics non-email-specific', async () => {
        const redisConnection = {
            connect: vi.fn().mockResolvedValue(undefined),
            ping: vi.fn().mockResolvedValue('PONG'),
            disconnect: vi.fn(),
            on: vi.fn(),
        };
        const redisConstructor = Redis as unknown as { mockImplementation(factory: () => unknown): void };
        redisConstructor.mockImplementation(() => redisConnection);

        const queueFixtures = Array.from({ length: 3 }, () => {
            const listeners = new Map<string, (...args: any[]) => void>();
            return {
                listeners,
                queue: {
                    on: vi.fn((event: string, listener: (...args: any[]) => void) => listeners.set(event, listener)),
                },
            };
        });
        const queueConstructor = Queue as unknown as { mockImplementation(factory: () => unknown): void };
        queueConstructor.mockImplementation(() => {
            const fixture = queueFixtures.shift();
            if (!fixture) throw new Error('unexpected queue construction');
            return fixture.queue;
        });

        await expect(checkRedisAvailability()).resolves.toBe(true);
        initializeQueues();

        // Queue fixtures were consumed by construction; inspect the constructors' concrete returns instead.
        const createdQueues = (Queue as unknown as { mock: { results: Array<{ value: { on: ReturnType<typeof vi.fn> } }> } }).mock.results.map((result) => result.value);
        expect(createdQueues).toHaveLength(3);
        expect(createdQueues.every((queue) => queue.on.mock.calls.length === 2)).toBe(true);
        expect(mocks.logger.info).toHaveBeenCalledWith('BullMQ queues initialized successfully');

        const documentCompleted = createdQueues[0].on.mock.calls[0][1] as (job: unknown) => void;
        const documentFailed = createdQueues[0].on.mock.calls[1][1] as (job: unknown, error: Error) => void;
        documentCompleted({
            id: 'document-job-1',
            data: { documentId: 'document-1' },
            timestamp: 1_000,
            finishedOn: 1_250,
        });
        documentFailed({
            id: 'document-job-2',
            data: { documentId: 'document-2' },
            attemptsMade: 2,
        }, new Error('document processing failed'));

        expect(mocks.logger.info).toHaveBeenCalledWith('Document processing completed', {
            jobId: 'document-job-1',
            documentId: 'document-1',
            duration: 250,
        });
        expect(mocks.logger.error).toHaveBeenCalledWith('Document processing failed', {
            jobId: 'document-job-2',
            documentId: 'document-2',
            error: 'document processing failed',
            attempts: 2,
        });
    });
});
