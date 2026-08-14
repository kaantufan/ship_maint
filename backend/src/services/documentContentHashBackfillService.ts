import type { getTenantPrisma } from '../config/tenantPrisma';
import { DOCUMENT_MALWARE_MAX_BYTES } from '../config/malwareScanner';
import {
    assertTenantOwnedStorageKey,
    type IStorageService,
} from './storageService';
import { resetDocumentMalwareScanData, sha256Document } from './documentMalwareScanService';
import {
    DOCUMENT_FACILITY_INCLUDE,
    resolveDocumentFacilityScope,
} from './facilityScopeService';

type TenantDb = ReturnType<typeof getTenantPrisma>;

export type DocumentHashBackfillOptions = {
    companyId: string;
    apply: boolean;
    limit: number;
};

export type DocumentHashBackfillReceipt = {
    version: 1;
    companyId: string;
    mode: 'dry-run' | 'apply';
    inspected: number;
    eligible: number;
    updated: number;
    conflicts: number;
    failed: number;
};

export function parseDocumentHashBackfillArgs(args: string[]): DocumentHashBackfillOptions {
    const companyId = args.find((arg) => arg.startsWith('--company-id='))?.slice(13).trim() || '';
    const apply = args.includes('--apply');
    const limitRaw = args.find((arg) => arg.startsWith('--limit='))?.slice(8) || '100';
    const limit = Number(limitRaw);
    if (!companyId || !/^[A-Za-z0-9_-]{1,128}$/.test(companyId)) {
        throw new Error('BACKFILL_COMPANY_ID_REQUIRED');
    }
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1_000) {
        throw new Error('BACKFILL_LIMIT_INVALID');
    }
    return { companyId, apply, limit };
}

export async function backfillDocumentContentSha256(
    db: TenantDb,
    storage: IStorageService,
    options: DocumentHashBackfillOptions,
): Promise<DocumentHashBackfillReceipt> {
    const receipt: DocumentHashBackfillReceipt = {
        version: 1,
        companyId: options.companyId,
        mode: options.apply ? 'apply' : 'dry-run',
        inspected: 0,
        eligible: 0,
        updated: 0,
        conflicts: 0,
        failed: 0,
    };
    const rows = await db.document.findMany({
        where: { companyId: options.companyId, contentSha256: null },
        include: DOCUMENT_FACILITY_INCLUDE,
        orderBy: { id: 'asc' },
        take: options.limit,
    });
    for (const row of rows) {
        receipt.inspected += 1;
        try {
            assertTenantOwnedStorageKey(options.companyId, row.filePath);
            const bytes = await storage.read(row.filePath, DOCUMENT_MALWARE_MAX_BYTES);
            const contentSha256 = sha256Document(bytes);
            const scope = resolveDocumentFacilityScope(row);
            if (scope.kind === 'invalid') throw new Error('BACKFILL_DOCUMENT_SCOPE_INVALID');
            receipt.eligible += 1;
            if (!options.apply) continue;
            const updated = await db.document.updateMany({
                where: {
                    id: row.id,
                    companyId: options.companyId,
                    filePath: row.filePath,
                    contentSha256: null,
                },
                data: {
                    contentSha256,
                    ...resetDocumentMalwareScanData(scope.facilityId),
                },
            });
            if (updated.count === 1) receipt.updated += 1;
            else receipt.conflicts += 1;
        } catch {
            receipt.failed += 1;
        }
    }
    return receipt;
}
