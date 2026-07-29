import { describe, expect, it, vi } from 'vitest';
import { enqueueDocumentProcessing, type DocumentJobData } from './index';

const data: DocumentJobData = {
    documentId: 'document-1',
    companyId: 'company-1',
    facilityId: 'facility-1',
    filePath: 'company-1/documents/manual.pdf',
    fileType: 'application/pdf',
    fileName: 'manual.pdf',
    uploadedById: 'user-1',
};

describe('document processing terminal requeue', () => {
    it('adds a new attempt job while an older attempt for the same document is still active', async () => {
        const oldAttempt = {
            id: 'doc-attempt-old-token',
            getState: vi.fn().mockResolvedValue('active'),
            remove: vi.fn(),
        };
        const newAttempt = { id: 'doc-attempt-new-token' };
        const queue = {
            getJob: vi.fn(async (jobId: string) =>
                jobId === oldAttempt.id ? oldAttempt : null
            ),
            add: vi.fn().mockResolvedValue(newAttempt),
        } as unknown as Parameters<typeof enqueueDocumentProcessing>[0];
        const retryData = {
            ...data,
            ragAttemptToken: 'new-token',
        };

        const result = await enqueueDocumentProcessing(
            queue,
            retryData,
            { jobId: 'doc-attempt-new-token' },
        );

        expect(queue.getJob).toHaveBeenCalledTimes(1);
        expect(queue.getJob).toHaveBeenCalledWith('doc-attempt-new-token');
        expect(queue.add).toHaveBeenCalledWith(
            'process-document',
            retryData,
            expect.objectContaining({ jobId: 'doc-attempt-new-token' }),
        );
        expect(oldAttempt.remove).not.toHaveBeenCalled();
        expect(result).toBe(newAttempt);
    });

    it.each(['completed', 'failed', 'unknown'])(
        'removes a retained %s generation before re-adding the stable job id',
        async (state) => {
            const terminal = {
                getState: vi.fn().mockResolvedValue(state),
                remove: vi.fn().mockResolvedValue(undefined),
            };
            const replacement = { id: 'doc-document-1' };
            const queue = {
                getJob: vi.fn().mockResolvedValue(terminal),
                add: vi.fn().mockResolvedValue(replacement),
            } as any;

            const result = await enqueueDocumentProcessing(queue, data);

            expect(terminal.remove).toHaveBeenCalledOnce();
            expect(queue.add).toHaveBeenCalledWith(
                'process-document',
                data,
                expect.objectContaining({ jobId: 'doc-document-1' }),
            );
            expect(terminal.remove.mock.invocationCallOrder[0])
                .toBeLessThan(queue.add.mock.invocationCallOrder[0]);
            expect(result).toBe(replacement);
        },
    );

    it.each([
        'active',
        'waiting',
        'delayed',
        'prioritized',
        'waiting-children',
        'paused',
    ])(
        'deduplicates against an existing %s generation',
        async (state) => {
            const existing = {
                id: 'doc-document-1',
                getState: vi.fn().mockResolvedValue(state),
                remove: vi.fn(),
            };
            const queue = {
                getJob: vi.fn().mockResolvedValue(existing),
                add: vi.fn(),
            } as any;

            const result = await enqueueDocumentProcessing(queue, data);

            expect(result).toBe(existing);
            expect(existing.remove).not.toHaveBeenCalled();
            expect(queue.add).not.toHaveBeenCalled();
        },
    );
});
