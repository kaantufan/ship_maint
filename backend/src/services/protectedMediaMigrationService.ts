import { Prisma } from '@prisma/client';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { assertValidManualFile } from './manualFileValidation';
import {
    assertTenantOwnedStorageKey,
    type IStorageService,
} from './storageService';
import { getTenantPrisma } from '../config/tenantPrisma';
import {
    enforceStorageReferenceWriteDeadline,
    readStorageUploadForVerification,
    reserveKnownStorageUploadForWrite,
    retireStorageUploadReservation,
    STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS,
    type StorageUploadReservation,
    writeReservedStorageUpload,
} from './storageDeletionOutboxService';
import { lockTenantQuotaBoundary } from './tenantQuotaService';

export const PROTECTED_MEDIA_SOURCE_CLEANUP_APPROVAL =
    'DELETE_MIGRATED_PROTECTED_MEDIA_SOURCE';

const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
const PAGE_SIZE = 100;
const LEGACY_BASENAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/;
type ResourceType = 'DOCUMENT' | 'PHOTO';
type MigrationMode = 'dry-run' | 'apply' | 'cleanup-source';

type PlatformDb = {
    company: {
        findMany(args: Prisma.CompanyFindManyArgs): PromiseLike<Array<{ id: string }>>;
    };
};

type TenantDb = ReturnType<typeof getTenantPrisma>;

type LegacyDocument = {
    id: string;
    companyId: string;
    filePath: string;
    fileName: string;
    fileType: string;
    fileSize: number;
};

type LegacyPhoto = {
    id: string;
    companyId: string;
    filePath: string;
    fileName: string;
};

type LegacyResource = (LegacyDocument & { resourceType: 'DOCUMENT' })
    | (LegacyPhoto & { resourceType: 'PHOTO' });

type MigrationLedger = {
    id: string;
    companyId: string;
    resourceType: ResourceType;
    resourceId: string;
    legacyPath: string;
    objectKey: string;
    sourceSha256: string;
    sourceSize: number;
    sourceDeletedAt: Date | null;
};

export type ProtectedMediaMigrationFailure = {
    companyId: string;
    resourceType: ResourceType;
    resourceId: string;
    code: string;
};

export type ProtectedMediaMigrationSummary = {
    mode: MigrationMode;
    companiesScanned: number;
    candidates: number;
    migrated: number;
    alreadyMigrated: number;
    sourceDeleted: number;
    failures: ProtectedMediaMigrationFailure[];
};

export type ProtectedMediaMigrationOptions = {
    mode: MigrationMode;
    sourceRoot: string;
    platformDb: PlatformDb;
    getTenantDb(companyId: string): TenantDb;
    storage: IStorageService;
    cleanupApproval?: string;
};

class ProtectedMediaMigrationError extends Error {
    constructor(readonly code: string) {
        super(code);
        this.name = code;
    }
}

function fail(code: string): never {
    throw new ProtectedMediaMigrationError(code);
}

function errorCode(error: unknown): string {
    if (error instanceof ProtectedMediaMigrationError) return error.code;
    if (error instanceof Error && /^[A-Z][A-Z0-9_]{2,79}$/.test(error.name)) {
        return error.name;
    }
    return 'PROTECTED_MEDIA_MIGRATION_FAILED';
}

function sha256(value: Buffer | string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
}

function legacyCategory(resourceType: ResourceType): 'manuals' | 'photos' {
    return resourceType === 'DOCUMENT' ? 'manuals' : 'photos';
}

function objectCategory(resourceType: ResourceType): 'manuals' | 'maintenance-photos' {
    return resourceType === 'DOCUMENT' ? 'manuals' : 'maintenance-photos';
}

export function resolveLegacyProtectedMediaPath(
    sourceRoot: string,
    resourceType: ResourceType,
    legacyPath: string,
): { absolutePath: string; basename: string } {
    const normalizedMatch = legacyPath.match(/^\/?uploads\/(manuals|photos)\/([^/]+)$/);
    const expectedCategory = legacyCategory(resourceType);
    if (!normalizedMatch || normalizedMatch[1] !== expectedCategory) {
        fail('LEGACY_MEDIA_PATH_INVALID');
    }
    const basename = normalizedMatch[2];
    if (!LEGACY_BASENAME.test(basename) || basename === '.' || basename === '..') {
        fail('LEGACY_MEDIA_BASENAME_INVALID');
    }

    const root = path.resolve(sourceRoot);
    const absolutePath = path.resolve(root, expectedCategory, basename);
    if (!absolutePath.startsWith(`${root}${path.sep}`)) {
        fail('LEGACY_MEDIA_PATH_ESCAPE');
    }
    return { absolutePath, basename };
}

function assertSourceParents(sourceRoot: string, absolutePath: string): void {
    const root = path.resolve(sourceRoot);
    let rootStat: fs.Stats;
    try {
        rootStat = fs.lstatSync(root);
    } catch {
        fail('LEGACY_MEDIA_ROOT_UNAVAILABLE');
    }
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
        fail('LEGACY_MEDIA_ROOT_UNSAFE');
    }

    const relative = path.relative(root, path.dirname(absolutePath));
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        fail('LEGACY_MEDIA_PARENT_INVALID');
    }
    let current = root;
    for (const segment of relative.split(path.sep)) {
        current = path.join(current, segment);
        let stat: fs.Stats;
        try {
            stat = fs.lstatSync(current);
        } catch {
            fail('LEGACY_MEDIA_PARENT_UNAVAILABLE');
        }
        if (!stat.isDirectory() || stat.isSymbolicLink()) {
            fail('LEGACY_MEDIA_PARENT_UNSAFE');
        }
    }
}

function readBoundedLegacyFile(
    sourceRoot: string,
    absolutePath: string,
    expectedSize?: number,
): Buffer {
    assertSourceParents(sourceRoot, absolutePath);
    let pathStat: fs.Stats;
    try {
        pathStat = fs.lstatSync(absolutePath);
    } catch {
        fail('LEGACY_MEDIA_SOURCE_MISSING');
    }
    if (!pathStat.isFile() || pathStat.isSymbolicLink()) {
        fail('LEGACY_MEDIA_SOURCE_UNSAFE');
    }
    if (pathStat.size < 1 || pathStat.size > MAX_MEDIA_BYTES) {
        fail('LEGACY_MEDIA_SIZE_INVALID');
    }
    if (expectedSize !== undefined && pathStat.size !== expectedSize) {
        fail('LEGACY_MEDIA_SIZE_MISMATCH');
    }

    const noFollow = (fs.constants as typeof fs.constants & { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
    let descriptor: number;
    try {
        descriptor = fs.openSync(absolutePath, fs.constants.O_RDONLY | noFollow);
    } catch {
        fail('LEGACY_MEDIA_SOURCE_OPEN_FAILED');
    }
    try {
        const before = fs.fstatSync(descriptor);
        if (
            !before.isFile()
            || before.size !== pathStat.size
            || before.dev !== pathStat.dev
            || before.ino !== pathStat.ino
        ) {
            fail('LEGACY_MEDIA_SOURCE_CHANGED');
        }
        const buffer = Buffer.allocUnsafe(before.size);
        let offset = 0;
        while (offset < buffer.length) {
            const bytesRead = fs.readSync(
                descriptor,
                buffer,
                offset,
                buffer.length - offset,
                offset,
            );
            if (bytesRead === 0) break;
            offset += bytesRead;
        }
        const after = fs.fstatSync(descriptor);
        if (
            offset !== before.size
            || after.size !== before.size
            || after.dev !== before.dev
            || after.ino !== before.ino
        ) {
            fail('LEGACY_MEDIA_SOURCE_CHANGED');
        }
        return buffer;
    } finally {
        fs.closeSync(descriptor);
    }
}

function validateLegacyResource(
    sourceRoot: string,
    resource: LegacyResource,
): { bytes: Buffer; sourceSha256: string; objectKey: string; absolutePath: string } {
    if (resource.companyId.length === 0) fail('LEGACY_MEDIA_TENANT_INVALID');
    const resolved = resolveLegacyProtectedMediaPath(
        sourceRoot,
        resource.resourceType,
        resource.filePath,
    );
    const bytes = readBoundedLegacyFile(
        sourceRoot,
        resolved.absolutePath,
        resource.resourceType === 'DOCUMENT' ? resource.fileSize : undefined,
    );
    const storedExtension = path.extname(resolved.basename).toLowerCase();
    const declaredExtension = path.extname(resource.fileName).toLowerCase();
    if (!storedExtension || storedExtension !== declaredExtension) {
        fail('LEGACY_MEDIA_EXTENSION_MISMATCH');
    }
    if (resource.resourceType === 'DOCUMENT') {
        try {
            assertValidManualFile(resource.fileName, resource.fileType, bytes);
        } catch {
            fail('LEGACY_MEDIA_MAGIC_INVALID');
        }
    } else if (
        storedExtension !== '.jpg'
        || bytes.length < 3
        || bytes[0] !== 0xff
        || bytes[1] !== 0xd8
        || bytes[2] !== 0xff
    ) {
        fail('LEGACY_MEDIA_MAGIC_INVALID');
    }

    const sourceSha256 = sha256(bytes);
    const resourceFingerprint = sha256(resource.id).slice(0, 32);
    const filename = `legacy-${resource.resourceType.toLowerCase()}-${resourceFingerprint}-${sourceSha256.slice(0, 24)}${storedExtension}`;
    const objectKey = `${resource.companyId}/${objectCategory(resource.resourceType)}/${filename}`;
    assertTenantOwnedStorageKey(
        resource.companyId,
        objectKey,
        objectCategory(resource.resourceType),
    );
    return { bytes, sourceSha256, objectKey, absolutePath: resolved.absolutePath };
}

async function verifyTargetObject(
    storage: IStorageService,
    objectKey: string,
    sourceSize: number,
    sourceSha256: string,
): Promise<void> {
    const target = await readStorageUploadForVerification(
        storage,
        objectKey,
        MAX_MEDIA_BYTES,
    );
    if (target.length !== sourceSize || sha256(target) !== sourceSha256) {
        fail('PROTECTED_MEDIA_TARGET_MISMATCH');
    }
}

async function listCompanies(platformDb: PlatformDb): Promise<string[]> {
    const companyIds: string[] = [];
    let cursor: string | undefined;
    while (true) {
        const companies = await platformDb.company.findMany({
            select: { id: true },
            orderBy: { id: 'asc' },
            take: PAGE_SIZE,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        });
        companyIds.push(...companies.map((company) => company.id));
        if (companies.length < PAGE_SIZE) break;
        cursor = companies[companies.length - 1].id;
    }
    return companyIds;
}

async function listLegacyResources(db: TenantDb, companyId: string): Promise<LegacyResource[]> {
    const collect = async <T>(
        readPage: (cursor?: string) => PromiseLike<T[]>,
    ): Promise<T[]> => {
        const rows: T[] = [];
        let cursor: string | undefined;
        while (true) {
            const page = await readPage(cursor);
            rows.push(...page);
            if (page.length < PAGE_SIZE) break;
            cursor = (page[page.length - 1] as { id: string }).id;
        }
        return rows;
    };
    const documents = await collect<LegacyDocument>((cursor) => db.document.findMany({
        where: {
            OR: [
                { filePath: { startsWith: 'uploads/' } },
                { filePath: { startsWith: '/uploads/' } },
            ],
        },
        select: {
            id: true,
            companyId: true,
            filePath: true,
            fileName: true,
            fileType: true,
            fileSize: true,
        },
        orderBy: { id: 'asc' },
        take: PAGE_SIZE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    }));
    const photos = await collect<LegacyPhoto>((cursor) => db.photo.findMany({
        where: {
            OR: [
                { filePath: { startsWith: 'uploads/' } },
                { filePath: { startsWith: '/uploads/' } },
            ],
        },
        select: {
            id: true,
            companyId: true,
            filePath: true,
            fileName: true,
        },
        orderBy: { id: 'asc' },
        take: PAGE_SIZE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    }));
    const resources: LegacyResource[] = [
        ...documents.map((document) => ({ ...document, resourceType: 'DOCUMENT' as const })),
        ...photos.map((photo) => ({ ...photo, resourceType: 'PHOTO' as const })),
    ];
    for (const resource of resources) {
        if (resource.companyId !== companyId) fail('LEGACY_MEDIA_TENANT_MISMATCH');
    }
    return resources;
}

async function commitMigration(
    db: TenantDb,
    resource: LegacyResource,
    objectKey: string,
    sourceSha256: string,
    sourceSize: number,
    uploadReservation: StorageUploadReservation,
): Promise<'migrated' | 'already-migrated'> {
    if (uploadReservation.objectKey !== objectKey) fail('PROTECTED_MEDIA_RESERVATION_MISMATCH');
    return db.$transaction(async (tx) => {
        await enforceStorageReferenceWriteDeadline(tx);
        await lockTenantQuotaBoundary(tx, resource.companyId);
        const table = resource.resourceType === 'DOCUMENT' ? 'documents' : 'photos';
        const locked = await tx.$queryRaw(Prisma.sql`
            SELECT "id", "filePath"
            FROM ${Prisma.raw(`"${table}"`)}
            WHERE "id" = ${resource.id}
              AND "companyId" = ${resource.companyId}
            FOR UPDATE
        `) as Array<{ id: string; filePath: string }>;
        if (locked.length !== 1) fail('LEGACY_MEDIA_ROW_MISSING');

        if (locked[0].filePath === objectKey) {
            const ledger = await tx.protectedMediaMigration.findFirst({
                where: {
                    companyId: resource.companyId,
                    resourceType: resource.resourceType,
                    resourceId: resource.id,
                    objectKey,
                },
                select: { id: true },
            });
            if (!ledger) fail('PROTECTED_MEDIA_LEDGER_MISSING');
            await retireStorageUploadReservation(
                tx,
                resource.companyId,
                uploadReservation,
            );
            return 'already-migrated';
        }
        if (locked[0].filePath !== resource.filePath) {
            fail('LEGACY_MEDIA_COMPARE_AND_SET_CONFLICT');
        }

        const updated = resource.resourceType === 'DOCUMENT'
            ? await tx.document.updateMany({
                where: {
                    id: resource.id,
                    companyId: resource.companyId,
                    filePath: resource.filePath,
                },
                data: {
                    filePath: objectKey,
                    contentSha256: sourceSha256,
                    malwareScanStatus: 'NOT_SCANNED',
                    malwareScanErrorCode: null,
                    malwareScannedAt: null,
                    scannedSha256: null,
                    malwareScanAttemptToken: null,
                    malwareScanQueuedAt: null,
                    malwareScanStartedAt: null,
                    malwareScannerEngine: null,
                    malwareScannerVersion: null,
                    malwareSignatureVersion: null,
                    malwareScanFindingName: null,
                    ragStatus: 'NOT_INDEXED',
                    ragLastAttemptErrorCode: 'MALWARE_SCAN_REQUIRED',
                    ragAttemptToken: null,
                    ragChunkCount: 0,
                    ragPageCount: null,
                    ragQueuedAt: null,
                    ragStartedAt: null,
                    ragIndexedAt: null,
                },
            })
            : await tx.photo.updateMany({
                where: {
                    id: resource.id,
                    companyId: resource.companyId,
                    filePath: resource.filePath,
                },
                data: { filePath: objectKey },
            });
        if (updated.count !== 1) fail('LEGACY_MEDIA_COMPARE_AND_SET_CONFLICT');

        if (resource.resourceType === 'DOCUMENT') {
            await tx.documentEmbedding.deleteMany({
                where: {
                    documentId: resource.id,
                    companyId: resource.companyId,
                },
            });
        }

        await tx.protectedMediaMigration.create({
            data: {
                companyId: resource.companyId,
                resourceType: resource.resourceType,
                resourceId: resource.id,
                legacyPath: resource.filePath,
                objectKey,
                sourceSha256,
                sourceSize,
            },
        });
        await retireStorageUploadReservation(
            tx,
            resource.companyId,
            uploadReservation,
        );
        return 'migrated';
    }, STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS);
}

async function migrateResource(
    options: ProtectedMediaMigrationOptions,
    db: TenantDb,
    resource: LegacyResource,
): Promise<'validated' | 'migrated' | 'already-migrated'> {
    const validated = validateLegacyResource(options.sourceRoot, resource);
    if (options.mode === 'dry-run') return 'validated';

    const contentType = resource.resourceType === 'DOCUMENT'
        ? resource.fileType
        : 'image/jpeg';
    const uploadReservation = await reserveKnownStorageUploadForWrite(
        db,
        resource.companyId,
        validated.objectKey,
        validated.bytes.byteLength,
        { alreadyCounted: true },
    );
    await writeReservedStorageUpload(
        uploadReservation,
        validated.bytes,
        contentType,
        options.storage,
    );
    await verifyTargetObject(
        options.storage,
        validated.objectKey,
        validated.bytes.length,
        validated.sourceSha256,
    );
    return commitMigration(
        db,
        resource,
        validated.objectKey,
        validated.sourceSha256,
        validated.bytes.length,
        uploadReservation,
    );
}

async function cleanupLedgerSource(
    options: ProtectedMediaMigrationOptions,
    db: TenantDb,
    ledger: MigrationLedger,
): Promise<'deleted' | 'already-deleted'> {
    assertTenantOwnedStorageKey(
        ledger.companyId,
        ledger.objectKey,
        objectCategory(ledger.resourceType),
    );
    const current = ledger.resourceType === 'DOCUMENT'
        ? await db.document.findFirst({
            where: { id: ledger.resourceId, companyId: ledger.companyId },
            select: { filePath: true },
        })
        : await db.photo.findFirst({
            where: { id: ledger.resourceId, companyId: ledger.companyId },
            select: { filePath: true },
        });
    if (!current || current.filePath !== ledger.objectKey) {
        fail('PROTECTED_MEDIA_CURRENT_ROW_MISMATCH');
    }
    const legacyReferences = (
        await db.document.count({ where: { companyId: ledger.companyId, filePath: ledger.legacyPath } })
    ) + (
        await db.photo.count({ where: { companyId: ledger.companyId, filePath: ledger.legacyPath } })
    );
    if (legacyReferences !== 0) fail('LEGACY_MEDIA_SOURCE_STILL_REFERENCED');
    await verifyTargetObject(
        options.storage,
        ledger.objectKey,
        ledger.sourceSize,
        ledger.sourceSha256,
    );

    const resolved = resolveLegacyProtectedMediaPath(
        options.sourceRoot,
        ledger.resourceType,
        ledger.legacyPath,
    );
    let sourceMissing = false;
    try {
        const source = readBoundedLegacyFile(
            options.sourceRoot,
            resolved.absolutePath,
            ledger.sourceSize,
        );
        if (sha256(source) !== ledger.sourceSha256) {
            fail('LEGACY_MEDIA_SOURCE_HASH_MISMATCH');
        }
    } catch (error) {
        if (error instanceof ProtectedMediaMigrationError
            && error.code === 'LEGACY_MEDIA_SOURCE_MISSING') {
            sourceMissing = true;
        } else {
            throw error;
        }
    }

    if (!sourceMissing) {
        const beforeDelete = fs.lstatSync(resolved.absolutePath);
        if (!beforeDelete.isFile() || beforeDelete.isSymbolicLink()) {
            fail('LEGACY_MEDIA_SOURCE_UNSAFE');
        }
        fs.unlinkSync(resolved.absolutePath);
    }
    await db.protectedMediaMigration.updateMany({
        where: {
            id: ledger.id,
            companyId: ledger.companyId,
            sourceDeletedAt: null,
        },
        data: { sourceDeletedAt: new Date() },
    });
    return sourceMissing ? 'already-deleted' : 'deleted';
}

export async function runProtectedMediaMigration(
    options: ProtectedMediaMigrationOptions,
): Promise<ProtectedMediaMigrationSummary> {
    if (!path.isAbsolute(options.sourceRoot)) {
        fail('LEGACY_MEDIA_ROOT_MUST_BE_ABSOLUTE');
    }
    if (
        options.mode === 'cleanup-source'
        && options.cleanupApproval !== PROTECTED_MEDIA_SOURCE_CLEANUP_APPROVAL
    ) {
        fail('PROTECTED_MEDIA_SOURCE_CLEANUP_NOT_APPROVED');
    }

    const summary: ProtectedMediaMigrationSummary = {
        mode: options.mode,
        companiesScanned: 0,
        candidates: 0,
        migrated: 0,
        alreadyMigrated: 0,
        sourceDeleted: 0,
        failures: [],
    };
    const companyIds = await listCompanies(options.platformDb);

    for (const companyId of companyIds) {
        summary.companiesScanned += 1;
        const db = options.getTenantDb(companyId);
        if (options.mode === 'cleanup-source') {
            const ledgers = await db.protectedMediaMigration.findMany({
                where: { companyId, sourceDeletedAt: null },
                orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            }) as MigrationLedger[];
            for (const ledger of ledgers) {
                summary.candidates += 1;
                try {
                    const result = await cleanupLedgerSource(options, db, ledger);
                    if (result === 'deleted') summary.sourceDeleted += 1;
                    else summary.alreadyMigrated += 1;
                } catch (error) {
                    summary.failures.push({
                        companyId,
                        resourceType: ledger.resourceType,
                        resourceId: ledger.resourceId,
                        code: errorCode(error),
                    });
                }
            }
            continue;
        }

        let resources: LegacyResource[];
        try {
            resources = await listLegacyResources(db, companyId);
        } catch (error) {
            summary.failures.push({
                companyId,
                resourceType: 'DOCUMENT',
                resourceId: 'tenant-inventory',
                code: errorCode(error),
            });
            continue;
        }
        for (const resource of resources) {
            summary.candidates += 1;
            try {
                const result = await migrateResource(options, db, resource);
                if (result === 'migrated') summary.migrated += 1;
                else if (result === 'already-migrated') summary.alreadyMigrated += 1;
            } catch (error) {
                summary.failures.push({
                    companyId,
                    resourceType: resource.resourceType,
                    resourceId: resource.id,
                    code: errorCode(error),
                });
            }
        }
    }
    return summary;
}
