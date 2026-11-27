import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CertificateStatus } from '@prisma/client';

const mocks = vi.hoisted(() => ({
    queueScan: vi.fn(),
    queueDeletion: vi.fn(),
    processDeletion: vi.fn(),
    lockQuota: vi.fn(),
}));

vi.mock('../config/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('./documentMalwareScanService', () => ({
    queueDocumentMalwareScan: mocks.queueScan,
    resetDocumentMalwareScanData: (scanFacilityId: string | null) => ({
        scanFacilityId, malwareScanStatus: 'NOT_SCANNED',
    }),
}));
vi.mock('./storageDeletionOutboxService', () => ({
    queueStorageDeletion: mocks.queueDeletion,
    processStorageDeletion: mocks.processDeletion,
}));
vi.mock('./tenantQuotaService', () => ({ lockTenantQuotaBoundary: mocks.lockQuota }));

import {
    BusinessRuleError,
    CertificateDocumentConflictError,
    CertificateDocumentsReferencedError,
    CertificateNotFoundError,
    checkExpiryStatus,
    deleteCertificate,
    getCertificateById,
    renewCertificate,
    updateCertificate,
} from './certificateService';

type Db = Parameters<typeof checkExpiryStatus>[0];

const future = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
const past = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);

function buildDb() {
    const db = {
        certificate: {
            findFirst: vi.fn(),
            update: vi.fn().mockResolvedValue({ id: 'cert-1', facilityId: 'facility-2' }),
            create: vi.fn().mockResolvedValue({ id: 'cert-2' }),
            delete: vi.fn().mockResolvedValue({}),
        },
        facility: { findFirst: vi.fn().mockResolvedValue({ id: 'facility-2' }) },
        document: {
            count: vi.fn().mockResolvedValue(0),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
            deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        complianceCheck: { count: vi.fn().mockResolvedValue(0) },
        surveyFinding: { count: vi.fn().mockResolvedValue(0) },
        documentEmbedding: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
        $queryRaw: vi.fn().mockResolvedValue([{ id: 'cert-1' }]),
        $transaction: vi.fn(),
    };
    db.$transaction.mockImplementation((operation: (tx: unknown) => unknown) => operation(db));
    return db;
}

let db: ReturnType<typeof buildDb>;
const tenant = () => db as unknown as Db;

beforeEach(() => {
    vi.clearAllMocks();
    db = buildDb();
    mocks.queueScan.mockResolvedValue({ kind: 'queued' });
    mocks.queueDeletion.mockImplementation(async (_tx, _companyId, key: string) => ({ id: `deletion:${key}` }));
    mocks.processDeletion.mockResolvedValue(true);
});

describe('checkExpiryStatus', () => {
    it('never re-derives manually set RENEWED or SUSPENDED statuses from the expiry date', async () => {
        const expired = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const prisma = {
            certificate: {
                findMany: vi.fn().mockResolvedValue([{ id: 'cert-active', status: CertificateStatus.ACTIVE, expiryDate: expired }]),
                update: vi.fn().mockResolvedValue({}),
            },
        };

        const updated = await checkExpiryStatus(prisma as unknown as Db, 'company-1');

        expect(prisma.certificate.findMany).toHaveBeenCalledWith({
            where: { companyId: 'company-1', status: { notIn: [CertificateStatus.RENEWED, CertificateStatus.SUSPENDED] } },
        });
        expect(prisma.certificate.update).toHaveBeenCalledWith({ where: { id: 'cert-active' }, data: { status: CertificateStatus.EXPIRED } });
        expect(updated).toBe(1);
    });
});

describe('getCertificateById documents', () => {
    it('returns attached documents newest first with safe fields only', async () => {
        db.certificate.findFirst.mockResolvedValue({ id: 'cert-1', expiryDate: future, status: CertificateStatus.ACTIVE, documents: [] });

        await getCertificateById(tenant(), 'cert-1', 'company-1');

        const documents = db.certificate.findFirst.mock.calls[0][0].include.documents;
        expect(documents.orderBy).toEqual({ createdAt: 'desc' });
        expect(Object.keys(documents.select).sort()).toEqual([
            'createdAt', 'fileName', 'fileSize', 'fileType', 'id', 'malwareScanStatus', 'title',
        ]);
        expect(documents.select).not.toHaveProperty('filePath');
        expect(documents.select).not.toHaveProperty('malwareScanAttemptToken');
        expect(documents.select).not.toHaveProperty('ragAttemptToken');
    });
});

describe('updateCertificate facility change', () => {
    const existing = {
        id: 'cert-1', facilityId: 'facility-1', status: CertificateStatus.ACTIVE,
        issuedDate: past, expiryDate: future, renewedCertificate: null,
    };
    const unlinked = (id: string) => ({
        id, facilityId: null, systemId: null, partId: null, maintenanceRecordId: null, workOrderId: null,
    });
    // Raw queries in order: document lock, certificate lock, locked document pass (move only).
    const rawSequence = (...results: unknown[][]) => {
        db.$queryRaw.mockReset();
        for (const result of results) db.$queryRaw.mockResolvedValueOnce(result);
    };
    const sql = (call: number) => db.$queryRaw.mock.calls[call][0].strings.join('');

    beforeEach(() => {
        db.certificate.findFirst.mockResolvedValue(existing);
    });

    it('decides the move from the facility read under the lock, not from the caller view', async () => {
        db.certificate.findFirst.mockResolvedValue({ ...existing, facilityId: 'facility-2' });
        rawSequence([], [{ id: 'cert-1' }]);

        await updateCertificate(tenant(), 'cert-1', 'company-1', { name: 'Renamed', facilityId: 'facility-2' });

        expect(db.$transaction).toHaveBeenCalledOnce();
        expect(db.$queryRaw).toHaveBeenCalledTimes(2);
        expect(db.document.updateMany).not.toHaveBeenCalled();
        expect(db.certificate.update).toHaveBeenCalledOnce();
        expect(mocks.queueScan).not.toHaveBeenCalled();
    });

    it('updates a certificate without a facility change under the same lock', async () => {
        rawSequence([], [{ id: 'cert-1' }]);

        await updateCertificate(tenant(), 'cert-1', 'company-1', { name: 'Renamed' });

        expect(sql(0)).toContain('"documents"');
        expect(sql(1)).toContain('"certificates"');
        expect(db.document.updateMany).not.toHaveBeenCalled();
    });

    it('moves attached documents to the new facility, drops stale embeddings and requeues scans', async () => {
        rawSequence([{ id: 'doc-1' }], [{ id: 'cert-1' }], [unlinked('doc-1'), unlinked('doc-2')]);

        await updateCertificate(tenant(), 'cert-1', 'company-1', { facilityId: 'facility-2' });

        expect(sql(0)).toContain('"documents"');
        expect(sql(1)).toContain('"certificates"');
        // The document set that gets moved is read in a second locked pass after the certificate lock.
        expect(sql(2)).toContain('"documents"');
        expect(sql(2)).toContain('FOR UPDATE');
        expect(db.documentEmbedding.deleteMany).toHaveBeenCalledWith({
            where: { companyId: 'company-1', documentId: { in: ['doc-1', 'doc-2'] } },
        });
        expect(db.document.updateMany).toHaveBeenCalledWith({
            where: { companyId: 'company-1', id: { in: ['doc-1', 'doc-2'] } },
            data: expect.objectContaining({
                scanFacilityId: 'facility-2',
                malwareScanStatus: 'NOT_SCANNED',
                ragChunkCount: 0,
            }),
        });
        expect(db.certificate.update).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ facilityId: 'facility-2' }),
        }));
        expect(mocks.queueScan).toHaveBeenCalledTimes(2);
        expect(mocks.queueScan).toHaveBeenCalledWith({ db, companyId: 'company-1', documentId: 'doc-1' });
    });

    it('still moves a certificate that has no documents', async () => {
        rawSequence([], [{ id: 'cert-1' }], []);

        await updateCertificate(tenant(), 'cert-1', 'company-1', { facilityId: 'facility-2' });

        expect(db.document.updateMany).not.toHaveBeenCalled();
        expect(db.certificate.update).toHaveBeenCalledOnce();
        expect(mocks.queueScan).not.toHaveBeenCalled();
    });

    it('rejects a move to a facility outside the tenant', async () => {
        rawSequence([], [{ id: 'cert-1' }]);
        db.facility.findFirst.mockResolvedValue(null);

        await expect(updateCertificate(tenant(), 'cert-1', 'company-1', { facilityId: 'facility-x' }))
            .rejects.toBeInstanceOf(BusinessRuleError);
        expect(db.certificate.update).not.toHaveBeenCalled();
    });

    it('rejects an expiry date that is not after the issue date', async () => {
        rawSequence([], [{ id: 'cert-1' }]);

        await expect(updateCertificate(tenant(), 'cert-1', 'company-1', { expiryDate: past }))
            .rejects.toBeInstanceOf(BusinessRuleError);
        expect(db.certificate.update).not.toHaveBeenCalled();
    });

    it('rejects with a conflict when a document is also linked to another parent', async () => {
        rawSequence([], [{ id: 'cert-1' }], [{ ...unlinked('doc-1'), facilityId: 'facility-1' }]);

        await expect(updateCertificate(tenant(), 'cert-1', 'company-1', { facilityId: 'facility-2' }))
            .rejects.toBeInstanceOf(CertificateDocumentConflictError);

        expect(db.document.updateMany).not.toHaveBeenCalled();
        expect(db.certificate.update).not.toHaveBeenCalled();
        expect(mocks.queueScan).not.toHaveBeenCalled();
    });

    it('reports a certificate that vanished while the lock was awaited', async () => {
        rawSequence([], []);

        await expect(updateCertificate(tenant(), 'cert-1', 'company-1', { facilityId: 'facility-2' }))
            .rejects.toBeInstanceOf(CertificateNotFoundError);
    });

    it('reports a certificate that cannot be re-read under the lock', async () => {
        rawSequence([], [{ id: 'cert-1' }]);
        db.certificate.findFirst.mockResolvedValue(null);

        await expect(updateCertificate(tenant(), 'cert-1', 'company-1', { name: 'Renamed' }))
            .rejects.toBeInstanceOf(CertificateNotFoundError);
    });

    it.each([
        ['RENEWED status', { status: CertificateStatus.RENEWED, renewedCertificate: null }],
        ['a renewal successor', { status: CertificateStatus.ACTIVE, renewedCertificate: { id: 'cert-2' } }],
    ])('refuses to edit renewed history (%s) judged under the lock', async (_label, state) => {
        db.certificate.findFirst.mockResolvedValue({ ...existing, ...state });
        rawSequence([], [{ id: 'cert-1' }]);

        await expect(updateCertificate(tenant(), 'cert-1', 'company-1', { facilityId: 'facility-2' }))
            .rejects.toThrow('Renewed certificate history is immutable');
        expect(db.document.updateMany).not.toHaveBeenCalled();
        expect(db.certificate.update).not.toHaveBeenCalled();
    });

    it('does not fail the move when a rescan cannot be queued', async () => {
        rawSequence([], [{ id: 'cert-1' }], [unlinked('doc-1')]);
        mocks.queueScan.mockRejectedValue(new Error('queue down'));

        await expect(updateCertificate(tenant(), 'cert-1', 'company-1', { facilityId: 'facility-2' }))
            .resolves.toMatchObject({ id: 'cert-1' });
    });
});

describe('deleteCertificate documents', () => {
    const existing = { id: 'cert-1', previousCertificateId: null, renewedCertificate: null };
    const lockedWith = (documents: Array<{ id?: string; filePath: string; fileSize: number }>) => {
        db.$queryRaw.mockReset();
        db.$queryRaw
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([{ id: 'cert-1' }])
            .mockResolvedValueOnce(documents.map((document, index) => ({ id: `doc-${index}`, ...document })));
    };

    beforeEach(() => {
        db.certificate.findFirst.mockResolvedValue(existing);
    });

    it('queues every attached storage object in the same transaction before deleting the rows', async () => {
        lockedWith([
            { filePath: 'company-1/documents/a.pdf', fileSize: 100 },
            { filePath: 'company-1/documents/b.pdf', fileSize: 200 },
        ]);

        await deleteCertificate(tenant(), 'cert-1', 'company-1');

        expect(mocks.lockQuota).toHaveBeenCalledWith(db, 'company-1');
        expect(mocks.queueDeletion).toHaveBeenCalledWith(db, 'company-1', 'company-1/documents/a.pdf', { byteSize: 100 });
        expect(mocks.queueDeletion).toHaveBeenCalledWith(db, 'company-1', 'company-1/documents/b.pdf', { byteSize: 200 });
        expect(db.documentEmbedding.deleteMany).toHaveBeenCalled();
        expect(db.document.deleteMany).toHaveBeenCalledWith({ where: { companyId: 'company-1', certificateId: 'cert-1' } });
        expect(db.certificate.delete).toHaveBeenCalledWith({ where: { id: 'cert-1' } });
        expect(mocks.queueDeletion.mock.invocationCallOrder[1])
            .toBeLessThan(db.document.deleteMany.mock.invocationCallOrder[0]);
        expect(db.document.deleteMany.mock.invocationCallOrder[0])
            .toBeLessThan(db.certificate.delete.mock.invocationCallOrder[0]);
        expect(mocks.processDeletion).toHaveBeenCalledTimes(2);
        expect(mocks.processDeletion).toHaveBeenCalledWith(db, 'company-1', 'deletion:company-1/documents/a.pdf');
    });

    it('deletes a certificate without documents without touching storage or evidence tables', async () => {
        lockedWith([]);

        await expect(deleteCertificate(tenant(), 'cert-1', 'company-1')).resolves.toEqual({ id: 'cert-1', deleted: true });

        expect(mocks.queueDeletion).not.toHaveBeenCalled();
        expect(mocks.processDeletion).not.toHaveBeenCalled();
        expect(db.complianceCheck.count).not.toHaveBeenCalled();
    });

    it.each([
        ['a compliance check', () => db.complianceCheck.count],
        ['a survey finding closure', () => db.surveyFinding.count],
        ['a document revision', () => db.document.count],
    ])('refuses and deletes nothing when a document is used by %s', async (_label, counter) => {
        lockedWith([{ filePath: 'company-1/documents/a.pdf', fileSize: 100 }]);
        counter().mockResolvedValue(1);

        await expect(deleteCertificate(tenant(), 'cert-1', 'company-1'))
            .rejects.toBeInstanceOf(CertificateDocumentsReferencedError);

        expect(mocks.queueDeletion).not.toHaveBeenCalled();
        expect(db.document.deleteMany).not.toHaveBeenCalled();
        expect(db.certificate.delete).not.toHaveBeenCalled();
    });

    it('keeps the delete committed when immediate storage cleanup fails (the outbox retries)', async () => {
        lockedWith([{ filePath: 'company-1/documents/a.pdf', fileSize: 100 }]);
        mocks.processDeletion.mockRejectedValue(new Error('storage down'));

        await expect(deleteCertificate(tenant(), 'cert-1', 'company-1')).resolves.toEqual({ id: 'cert-1', deleted: true });
        expect(db.certificate.delete).toHaveBeenCalled();
    });

    it('does not delete any row when the durable deletion intent cannot be queued', async () => {
        lockedWith([{ filePath: 'company-1/documents/a.pdf', fileSize: 100 }]);
        mocks.queueDeletion.mockRejectedValue(new Error('outbox down'));

        await expect(deleteCertificate(tenant(), 'cert-1', 'company-1')).rejects.toThrow('outbox down');
        expect(db.document.deleteMany).not.toHaveBeenCalled();
        expect(db.certificate.delete).not.toHaveBeenCalled();
    });

    it('reports a certificate deleted concurrently while the lock was awaited', async () => {
        db.$queryRaw.mockReset();
        db.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

        await expect(deleteCertificate(tenant(), 'cert-1', 'company-1')).rejects.toBeInstanceOf(CertificateNotFoundError);
        expect(db.certificate.delete).not.toHaveBeenCalled();
    });

    it.each([
        ['previous certificate', { previousCertificateId: 'cert-0', renewedCertificate: null }],
        ['renewal successor', { previousCertificateId: null, renewedCertificate: { id: 'cert-2' } }],
    ])('refuses lineage (%s) judged under the lock, before touching documents', async (_label, lineage) => {
        db.certificate.findFirst.mockResolvedValue({ ...existing, ...lineage });
        db.$queryRaw.mockReset();
        db.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'cert-1' }]);

        await expect(deleteCertificate(tenant(), 'cert-1', 'company-1')).rejects.toBeInstanceOf(BusinessRuleError);
        expect(db.$queryRaw).toHaveBeenCalledTimes(2);
        expect(mocks.queueDeletion).not.toHaveBeenCalled();
        expect(db.certificate.delete).not.toHaveBeenCalled();
    });
});

describe('renewCertificate documents', () => {
    it('creates the successor without copying or moving the old certificate documents', async () => {
        db.certificate.findFirst.mockResolvedValue({
            id: 'cert-1', name: 'SMC', category: 'statutory', issuedBy: 'Flag', classSociety: null,
            facilityId: 'facility-1', status: CertificateStatus.ACTIVE, renewedCertificate: null,
        });

        await renewCertificate(tenant(), 'cert-1', 'company-1', { issuedDate: past, expiryDate: future });

        expect(db.document.updateMany).not.toHaveBeenCalled();
        expect(db.document.deleteMany).not.toHaveBeenCalled();
        expect(db.certificate.create.mock.calls[0][0].data).not.toHaveProperty('documents');
        expect(db.certificate.create.mock.calls[0][0].data.previousCertificateId).toBe('cert-1');
    });
});
