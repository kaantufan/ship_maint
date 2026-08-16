import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ schedule: vi.fn() }));
const originalEnvironment = { ...process.env };
vi.mock('../../queues', () => ({
    isDocumentRagFileTypeSupported: () => true,
    scheduleDocumentProcessing: mocks.schedule,
}));
vi.mock('../../config/logger', () => ({
    default: { info: vi.fn(), error: vi.fn() },
}));

import { queueDocumentRagIndex } from './documentRagIndexState';

function document(overrides: Record<string, unknown> = {}) {
    return {
        id: 'document-1',
        fileName: 'manual.pdf',
        filePath: 'company-1/manuals/manual.pdf',
        fileType: 'application/pdf',
        category: 'MANUAL',
        title: 'Manual',
        facilityId: 'facility-1',
        systemId: null,
        partId: null,
        maintenanceRecordId: null,
        workOrderId: null,
        malwareScanStatus: 'CLEAN',
        malwareScanErrorCode: null,
        malwareScannedAt: new Date('2026-08-14T06:00:00.000Z'),
        contentSha256: 'a'.repeat(64),
        scanFacilityId: 'facility-1',
        scannedSha256: 'a'.repeat(64),
        malwareScannerEngine: 'ClamAV',
        malwareScannerVersion: '1.4.5',
        malwareSignatureVersion: '28081',
        malwareScanFindingName: null,
        ragChunkCount: 0,
        ragIndexedAt: null,
        ragStatus: 'NOT_INDEXED',
        ragQueuedAt: null,
        ragStartedAt: null,
        ragAttemptCount: 0,
        ...overrides,
    };
}

describe('document RAG queue malware boundary', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        process.env = { ...originalEnvironment, AI_ENABLED: 'true' };
        mocks.schedule.mockResolvedValue({ id: 'job-1' });
    });

    afterEach(() => {
        process.env = { ...originalEnvironment };
    });

    it('blocks a disabled paid-provider runtime before writing or enqueueing', async () => {
        process.env.AI_ENABLED = 'false';
        const db = { document: { updateMany: vi.fn() } };

        await expect(queueDocumentRagIndex({
            db: db as never,
            document: document() as never,
            companyId: 'company-1',
            facilityId: 'facility-1',
            actorId: 'user-1',
        })).resolves.toEqual({
            kind: 'blocked',
            errorCode: 'AI_RUNTIME_DISABLED',
        });

        expect(db.document.updateMany).not.toHaveBeenCalled();
        expect(mocks.schedule).not.toHaveBeenCalled();
    });

    it.each([
        { malwareScanStatus: 'NOT_SCANNED' },
        { malwareScanStatus: 'PENDING' },
        { malwareScanStatus: 'FAILED' },
        { malwareScanStatus: 'INFECTED' },
        { scannedSha256: 'b'.repeat(64) },
        { scanFacilityId: 'facility-forged' },
        { malwareScannerEngine: null },
    ])('blocks untrusted scan state before writing or enqueueing: %j', async (state) => {
        const db = { document: { updateMany: vi.fn() } };

        await expect(queueDocumentRagIndex({
            db: db as never,
            document: document(state) as never,
            companyId: 'company-1',
            facilityId: 'facility-1',
            actorId: 'user-1',
        })).resolves.toEqual({
            kind: 'blocked',
            errorCode: 'MALWARE_SCAN_REQUIRED',
        });

        expect(db.document.updateMany).not.toHaveBeenCalled();
        expect(mocks.schedule).not.toHaveBeenCalled();
    });

    it('queues only after the trusted scan and requested facility are exactly bound', async () => {
        const db = { document: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) } };

        await expect(queueDocumentRagIndex({
            db: db as never,
            document: document() as never,
            companyId: 'company-1',
            facilityId: 'facility-1',
            actorId: 'user-1',
        })).resolves.toMatchObject({ kind: 'queued', jobId: 'job-1' });

        expect(mocks.schedule).toHaveBeenCalledOnce();
    });
});
