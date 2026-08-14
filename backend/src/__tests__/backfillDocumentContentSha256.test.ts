import { describe, expect, it, vi } from 'vitest';
import {
    backfillDocumentContentSha256,
    parseDocumentHashBackfillArgs,
} from '../services/documentContentHashBackfillService';

describe('document content hash backfill', () => {
    it('requires one explicit tenant and a bounded batch', () => {
        expect(() => parseDocumentHashBackfillArgs([])).toThrow('BACKFILL_COMPANY_ID_REQUIRED');
        expect(() => parseDocumentHashBackfillArgs(['--company-id=company-1', '--limit=1001']))
            .toThrow('BACKFILL_LIMIT_INVALID');
        expect(parseDocumentHashBackfillArgs(['--company-id=company-1', '--limit=25']))
            .toEqual({ companyId: 'company-1', apply: false, limit: 25 });
    });

    it('dry-runs without writing and apply uses a path/hash-null CAS', async () => {
        const row = {
            id: 'doc-1', companyId: 'company-1',
            filePath: 'company-1/documents/a.pdf', scanFacilityId: null,
            facilityId: 'facility-1', systemId: null, partId: null,
            maintenanceRecordId: null, workOrderId: null,
        };
        const db = {
            document: {
                findMany: vi.fn().mockResolvedValue([row]),
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            },
        };
        const storage = { read: vi.fn().mockResolvedValue(Buffer.from('canonical')) };
        await expect(backfillDocumentContentSha256(
            db as never, storage as never,
            { companyId: 'company-1', apply: false, limit: 10 },
        )).resolves.toMatchObject({ mode: 'dry-run', eligible: 1, updated: 0 });
        expect(db.document.updateMany).not.toHaveBeenCalled();

        await expect(backfillDocumentContentSha256(
            db as never, storage as never,
            { companyId: 'company-1', apply: true, limit: 10 },
        )).resolves.toMatchObject({ mode: 'apply', eligible: 1, updated: 1 });
        expect(db.document.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                id: 'doc-1', companyId: 'company-1',
                filePath: 'company-1/documents/a.pdf', contentSha256: null,
            },
            data: expect.objectContaining({
                contentSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
                malwareScanStatus: 'NOT_SCANNED', scanFacilityId: 'facility-1',
            }),
        }));
    });
});
