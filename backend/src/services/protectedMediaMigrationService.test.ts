import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IStorageService } from './storageService';

vi.mock('./tenantQuotaService', () => ({
    lockTenantQuotaBoundary: vi.fn().mockResolvedValue(undefined),
}));
import {
    PROTECTED_MEDIA_SOURCE_CLEANUP_APPROVAL,
    resolveLegacyProtectedMediaPath,
    runProtectedMediaMigration,
} from './protectedMediaMigrationService';

type DocumentRow = {
    id: string;
    companyId: string;
    filePath: string;
    fileName: string;
    fileType: string;
    fileSize: number;
};

type PhotoRow = {
    id: string;
    companyId: string;
    filePath: string;
    fileName: string;
};

type LedgerRow = {
    id: string;
    companyId: string;
    resourceType: 'DOCUMENT' | 'PHOTO';
    resourceId: string;
    legacyPath: string;
    objectKey: string;
    sourceSha256: string;
    sourceSize: number;
    sourceDeletedAt: Date | null;
    createdAt: Date;
};

type MediaWhere = {
    id?: string;
    companyId?: string;
    filePath?: string;
};

type LedgerWhere = {
    id?: string;
    companyId?: string;
    resourceType?: LedgerRow['resourceType'];
    resourceId?: string;
    objectKey?: string;
    sourceDeletedAt?: Date | null;
};

const temporaryRoots: string[] = [];

afterEach(() => {
    vi.useRealTimers();
    for (const root of temporaryRoots.splice(0)) {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

function sourceRoot(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-protected-media-'));
    fs.mkdirSync(path.join(root, 'manuals'));
    fs.mkdirSync(path.join(root, 'photos'));
    temporaryRoots.push(root);
    return root;
}

function writeSource(root: string, relative: string, bytes: Buffer): void {
    fs.writeFileSync(path.join(root, relative), bytes, { mode: 0o600 });
}

function document(bytes: Buffer, overrides: Partial<DocumentRow> = {}): DocumentRow {
    return {
        id: 'document-1',
        companyId: 'company-1',
        filePath: 'uploads/manuals/manual.pdf',
        fileName: 'manual.pdf',
        fileType: 'application/pdf',
        fileSize: bytes.length,
        ...overrides,
    };
}

function photo(overrides: Partial<PhotoRow> = {}): PhotoRow {
    return {
        id: 'photo-1',
        companyId: 'company-1',
        filePath: '/uploads/photos/photo-1.jpg',
        fileName: 'photo-1.jpg',
        ...overrides,
    };
}

function storage(): IStorageService & { objects: Map<string, Buffer> } {
    const objects = new Map<string, Buffer>();
    return {
        objects,
        upload: vi.fn(),
        write: vi.fn(async (key: string, bytes: Buffer) => {
            objects.set(key, Buffer.from(bytes));
        }),
        read: vi.fn(async (key: string) => {
            const value = objects.get(key);
            if (!value) throw Object.assign(new Error('missing'), { code: 'NoSuchKey' });
            return Buffer.from(value);
        }),
        getSignedUrl: vi.fn(),
        delete: vi.fn(async (key: string) => { objects.delete(key); }),
        getFileSize: vi.fn(async (key: string) => objects.get(key)?.length || 0),
    };
}

function tenantDb(
    documents: DocumentRow[],
    photos: PhotoRow[],
    ledgers: LedgerRow[] = [],
) {
    let nextLedgerId = ledgers.length + 1;
    const findByQuery = (query: { values: unknown[] }) => {
        const [resourceId, companyId] = query.values;
        const row = [...documents, ...photos].find(
            (candidate) => candidate.id === resourceId && candidate.companyId === companyId,
        );
        return row ? [{ id: row.id, filePath: row.filePath }] : [];
    };
    const matchesLegacy = (filePath: string) =>
        filePath.startsWith('uploads/') || filePath.startsWith('/uploads/');
    const db = {
        document: {
            findMany: vi.fn(async () => documents.filter((row) => matchesLegacy(row.filePath))),
            findFirst: vi.fn(async ({ where }: { where: MediaWhere }) => documents.find(
                (row) => row.id === where.id && row.companyId === where.companyId,
            ) || null),
            updateMany: vi.fn(async ({ where, data }: {
                where: MediaWhere;
                data: Pick<DocumentRow, 'filePath'>;
            }) => {
                const row = documents.find((candidate) => (
                    candidate.id === where.id
                    && candidate.companyId === where.companyId
                    && candidate.filePath === where.filePath
                ));
                if (!row) return { count: 0 };
                row.filePath = data.filePath;
                return { count: 1 };
            }),
            count: vi.fn(async ({ where }: { where: MediaWhere }) => documents.filter(
                (row) => row.companyId === where.companyId && row.filePath === where.filePath,
            ).length),
        },
        photo: {
            findMany: vi.fn(async () => photos.filter((row) => matchesLegacy(row.filePath))),
            findFirst: vi.fn(async ({ where }: { where: MediaWhere }) => photos.find(
                (row) => row.id === where.id && row.companyId === where.companyId,
            ) || null),
            updateMany: vi.fn(async ({ where, data }: {
                where: MediaWhere;
                data: Pick<PhotoRow, 'filePath'>;
            }) => {
                const row = photos.find((candidate) => (
                    candidate.id === where.id
                    && candidate.companyId === where.companyId
                    && candidate.filePath === where.filePath
                ));
                if (!row) return { count: 0 };
                row.filePath = data.filePath;
                return { count: 1 };
            }),
            count: vi.fn(async ({ where }: { where: MediaWhere }) => photos.filter(
                (row) => row.companyId === where.companyId && row.filePath === where.filePath,
            ).length),
        },
        protectedMediaMigration: {
            create: vi.fn(async ({ data }: { data: Omit<LedgerRow, 'id' | 'sourceDeletedAt' | 'createdAt'> }) => {
                const row: LedgerRow = {
                    id: `ledger-${nextLedgerId++}`,
                    sourceDeletedAt: null,
                    createdAt: new Date(),
                    ...data,
                };
                ledgers.push(row);
                return row;
            }),
            findFirst: vi.fn(async ({ where }: { where: LedgerWhere }) => ledgers.find((row) => (
                row.companyId === where.companyId
                && row.resourceType === where.resourceType
                && row.resourceId === where.resourceId
                && row.objectKey === where.objectKey
            )) || null),
            findMany: vi.fn(async () => ledgers.filter((row) => row.sourceDeletedAt === null)),
            updateMany: vi.fn(async ({ where, data }: {
                where: LedgerWhere;
                data: Pick<LedgerRow, 'sourceDeletedAt'>;
            }) => {
                const row = ledgers.find((candidate) => (
                    candidate.id === where.id
                    && candidate.companyId === where.companyId
                    && candidate.sourceDeletedAt === null
                ));
                if (!row) return { count: 0 };
                row.sourceDeletedAt = data.sourceDeletedAt;
                return { count: 1 };
            }),
        },
        documentEmbedding: {
            deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        storageDeletionOutbox: {
            upsert: vi.fn().mockResolvedValue({ id: 'upload-reservation-1', generation: 0 }),
            deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        $executeRawUnsafe: vi.fn().mockResolvedValue(0),
        $queryRaw: vi.fn(findByQuery),
        $transaction: vi.fn(),
    };
    db.$transaction.mockImplementation(async (callback: (tx: typeof db) => unknown) => callback(db));
    return { db, ledgers };
}

function platform(companyIds = ['company-1']) {
    return {
        company: {
            findMany: vi.fn(async () => companyIds.map((id) => ({ id }))),
        },
    };
}

function asTenantDb<T>(db: T): never {
    return db as never;
}

describe('protected media migration', () => {
    it('dry-runs legacy manuals and photos without object or database mutation', async () => {
        const root = sourceRoot();
        const pdf = Buffer.from('%PDF-1.7\nmanual');
        const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00]);
        writeSource(root, 'manuals/manual.pdf', pdf);
        writeSource(root, 'photos/photo-1.jpg', jpeg);
        const documents = [document(pdf)];
        const photos = [photo()];
        const database = tenantDb(documents, photos);
        const objectStorage = storage();

        const summary = await runProtectedMediaMigration({
            mode: 'dry-run',
            sourceRoot: root,
            platformDb: platform(),
            getTenantDb: () => asTenantDb(database.db),
            storage: objectStorage,
        });

        expect(summary).toMatchObject({ candidates: 2, migrated: 0, failures: [] });
        expect(objectStorage.write).not.toHaveBeenCalled();
        expect(database.db.$transaction).not.toHaveBeenCalled();
        expect(fs.existsSync(path.join(root, 'manuals/manual.pdf'))).toBe(true);
    });

    it('applies a deterministic verified object key and commits CAS plus ledger atomically', async () => {
        const root = sourceRoot();
        const pdf = Buffer.from('%PDF-1.7\nmanual');
        writeSource(root, 'manuals/manual.pdf', pdf);
        const documents = [document(pdf)];
        const database = tenantDb(documents, []);
        const objectStorage = storage();
        const options = {
            mode: 'apply' as const,
            sourceRoot: root,
            platformDb: platform(),
            getTenantDb: () => asTenantDb(database.db),
            storage: objectStorage,
        };

        const first = await runProtectedMediaMigration(options);
        const migratedKey = documents[0].filePath;
        const second = await runProtectedMediaMigration(options);

        expect(first).toMatchObject({ candidates: 1, migrated: 1, failures: [] });
        expect(second).toMatchObject({ candidates: 0, migrated: 0, failures: [] });
        expect(migratedKey).toMatch(/^company-1\/manuals\/legacy-document-[a-f0-9]{32}-[a-f0-9]{24}\.pdf$/);
        expect(objectStorage.objects.get(migratedKey)).toEqual(pdf);
        expect(database.ledgers).toHaveLength(1);
        expect(database.ledgers[0]).toMatchObject({
            companyId: 'company-1',
            resourceType: 'DOCUMENT',
            resourceId: 'document-1',
            legacyPath: 'uploads/manuals/manual.pdf',
            objectKey: migratedKey,
        });
        expect(database.db.document.updateMany).toHaveBeenCalledWith({
            where: {
                id: 'document-1',
                companyId: 'company-1',
                filePath: 'uploads/manuals/manual.pdf',
            },
            data: expect.objectContaining({
                filePath: migratedKey,
                contentSha256: crypto.createHash('sha256').update(pdf).digest('hex'),
                malwareScanStatus: 'NOT_SCANNED',
                ragStatus: 'NOT_INDEXED',
                ragLastAttemptErrorCode: 'MALWARE_SCAN_REQUIRED',
                ragAttemptToken: null,
                ragChunkCount: 0,
            }),
        });
        expect(database.db.documentEmbedding.deleteMany).toHaveBeenCalledWith({
            where: { documentId: 'document-1', companyId: 'company-1' },
        });
        expect(database.db.storageDeletionOutbox.upsert.mock.invocationCallOrder[0])
            .toBeLessThan(vi.mocked(objectStorage.write).mock.invocationCallOrder[0]);
        expect(vi.mocked(objectStorage.write).mock.invocationCallOrder[0])
            .toBeLessThan(database.db.document.updateMany.mock.invocationCallOrder[0]);
        expect(database.db.storageDeletionOutbox.deleteMany).toHaveBeenCalledWith({
            where: {
                id: 'upload-reservation-1',
                companyId: 'company-1',
                objectKey: migratedKey,
                generation: 0,
                byteSize: 0n,
            },
        });
        expect(database.db.$queryRaw).toHaveBeenCalledOnce();
        expect(fs.existsSync(path.join(root, 'manuals/manual.pdf'))).toBe(true);
    });

    it('keeps the legacy row and source when target verification fails', async () => {
        const root = sourceRoot();
        const pdf = Buffer.from('%PDF-1.7\nmanual');
        writeSource(root, 'manuals/manual.pdf', pdf);
        const documents = [document(pdf)];
        const database = tenantDb(documents, []);
        const objectStorage = storage();
        vi.mocked(objectStorage.read).mockResolvedValue(Buffer.from('corrupt'));

        const summary = await runProtectedMediaMigration({
            mode: 'apply',
            sourceRoot: root,
            platformDb: platform(),
            getTenantDb: () => asTenantDb(database.db),
            storage: objectStorage,
        });

        expect(summary.failures).toEqual([expect.objectContaining({
            resourceId: 'document-1',
            code: 'PROTECTED_MEDIA_TARGET_MISMATCH',
        })]);
        expect(documents[0].filePath).toBe('uploads/manuals/manual.pdf');
        expect(database.ledgers).toHaveLength(0);
        expect(fs.existsSync(path.join(root, 'manuals/manual.pdf'))).toBe(true);
    });

    it('aborts a stalled target read before the reservation grace and never commits', async () => {
        vi.useFakeTimers();
        const root = sourceRoot();
        const pdf = Buffer.from('%PDF-1.7\nmanual');
        writeSource(root, 'manuals/manual.pdf', pdf);
        const documents = [document(pdf)];
        const database = tenantDb(documents, []);
        const objectStorage = storage();
        let readSignal: AbortSignal | undefined;
        vi.mocked(objectStorage.read).mockImplementation(
            async (_key, _maxBytes, signal) => new Promise<Buffer>((_resolve, reject) => {
                readSignal = signal;
                signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
            }),
        );

        const migration = runProtectedMediaMigration({
            mode: 'apply',
            sourceRoot: root,
            platformDb: platform(),
            getTenantDb: () => asTenantDb(database.db),
            storage: objectStorage,
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(objectStorage.read).toHaveBeenCalledOnce();

        await vi.advanceTimersByTimeAsync(60_000);
        const summary = await migration;

        expect(readSignal).toBeInstanceOf(AbortSignal);
        expect(readSignal?.aborted).toBe(true);
        expect(summary.failures).toEqual([expect.objectContaining({
            resourceId: 'document-1',
            code: 'STORAGE_UPLOAD_VERIFICATION_TIMEOUT',
        })]);
        expect(documents[0].filePath).toBe('uploads/manuals/manual.pdf');
        expect(database.db.document.updateMany).not.toHaveBeenCalled();
        expect(database.db.storageDeletionOutbox.deleteMany).not.toHaveBeenCalled();
    });

    it.each([
        ['traversal', 'uploads/manuals/../secret.pdf', 'LEGACY_MEDIA_PATH_INVALID'],
        ['wrong category', '/uploads/photos/manual.pdf', 'LEGACY_MEDIA_PATH_INVALID'],
    ])('fails closed on %s source paths', async (_label, legacyPath, code) => {
        const root = sourceRoot();
        const pdf = Buffer.from('%PDF-1.7\nmanual');
        writeSource(root, 'manuals/manual.pdf', pdf);
        const database = tenantDb([document(pdf, { filePath: legacyPath })], []);

        const summary = await runProtectedMediaMigration({
            mode: 'dry-run',
            sourceRoot: root,
            platformDb: platform(),
            getTenantDb: () => asTenantDb(database.db),
            storage: storage(),
        });

        expect(summary.failures[0].code).toBe(code);
    });

    it('rejects symlink sources, content confusion, and recorded-size drift', async () => {
        const root = sourceRoot();
        const outside = path.join(root, 'outside.pdf');
        fs.writeFileSync(outside, '%PDF-1.7\noutside');
        fs.symlinkSync(outside, path.join(root, 'manuals', 'manual.pdf'));
        const bytes = Buffer.from('%PDF-1.7\noutside');
        const symlinkDb = tenantDb([document(bytes)], []);

        const symlink = await runProtectedMediaMigration({
            mode: 'dry-run',
            sourceRoot: root,
            platformDb: platform(),
            getTenantDb: () => asTenantDb(symlinkDb.db),
            storage: storage(),
        });
        expect(symlink.failures[0].code).toBe('LEGACY_MEDIA_SOURCE_UNSAFE');

        fs.unlinkSync(path.join(root, 'manuals', 'manual.pdf'));
        writeSource(root, 'manuals/manual.pdf', Buffer.from('MZ executable'));
        const magicDb = tenantDb([document(Buffer.from('MZ executable'))], []);
        const magic = await runProtectedMediaMigration({
            mode: 'dry-run',
            sourceRoot: root,
            platformDb: platform(),
            getTenantDb: () => asTenantDb(magicDb.db),
            storage: storage(),
        });
        expect(magic.failures[0].code).toBe('LEGACY_MEDIA_MAGIC_INVALID');

        const sizeDb = tenantDb([document(Buffer.from('MZ executable'), { fileSize: 999 })], []);
        const size = await runProtectedMediaMigration({
            mode: 'dry-run',
            sourceRoot: root,
            platformDb: platform(),
            getTenantDb: () => asTenantDb(sizeDb.db),
            storage: storage(),
        });
        expect(size.failures[0].code).toBe('LEGACY_MEDIA_SIZE_MISMATCH');
    });

    it('rejects a tenant-mismatched row before any storage write', async () => {
        const root = sourceRoot();
        const pdf = Buffer.from('%PDF-1.7\nmanual');
        writeSource(root, 'manuals/manual.pdf', pdf);
        const database = tenantDb([document(pdf, { companyId: 'company-2' })], []);
        const objectStorage = storage();

        const summary = await runProtectedMediaMigration({
            mode: 'apply',
            sourceRoot: root,
            platformDb: platform(),
            getTenantDb: () => asTenantDb(database.db),
            storage: objectStorage,
        });

        expect(summary.failures[0].code).toBe('LEGACY_MEDIA_TENANT_MISMATCH');
        expect(objectStorage.write).not.toHaveBeenCalled();
    });

    it('requires exact cleanup approval and only deletes after DB and target verification', async () => {
        const root = sourceRoot();
        const pdf = Buffer.from('%PDF-1.7\nmanual');
        writeSource(root, 'manuals/manual.pdf', pdf);
        const documents = [document(pdf, {
            filePath: 'company-1/manuals/migrated.pdf',
        })];
        const objectStorage = storage();
        objectStorage.objects.set('company-1/manuals/migrated.pdf', pdf);
        const ledger: LedgerRow = {
            id: 'ledger-1',
            companyId: 'company-1',
            resourceType: 'DOCUMENT',
            resourceId: 'document-1',
            legacyPath: 'uploads/manuals/manual.pdf',
            objectKey: 'company-1/manuals/migrated.pdf',
            sourceSha256: crypto.createHash('sha256').update(pdf).digest('hex'),
            sourceSize: pdf.length,
            sourceDeletedAt: null,
            createdAt: new Date(),
        };
        const database = tenantDb(documents, [], [ledger]);
        const base = {
            mode: 'cleanup-source' as const,
            sourceRoot: root,
            platformDb: platform(),
            getTenantDb: () => asTenantDb(database.db),
            storage: objectStorage,
        };

        await expect(runProtectedMediaMigration(base))
            .rejects.toThrow('PROTECTED_MEDIA_SOURCE_CLEANUP_NOT_APPROVED');
        expect(fs.existsSync(path.join(root, 'manuals/manual.pdf'))).toBe(true);

        const summary = await runProtectedMediaMigration({
            ...base,
            cleanupApproval: PROTECTED_MEDIA_SOURCE_CLEANUP_APPROVAL,
        });

        expect(summary).toMatchObject({ candidates: 1, sourceDeleted: 1, failures: [] });
        expect(fs.existsSync(path.join(root, 'manuals/manual.pdf'))).toBe(false);
        expect(ledger.sourceDeletedAt).toBeInstanceOf(Date);
    });

    it('normalizes only the two exact legacy path families', () => {
        const root = sourceRoot();
        expect(resolveLegacyProtectedMediaPath(root, 'DOCUMENT', 'uploads/manuals/a.pdf'))
            .toEqual({ absolutePath: path.join(root, 'manuals', 'a.pdf'), basename: 'a.pdf' });
        expect(resolveLegacyProtectedMediaPath(root, 'PHOTO', '/uploads/photos/a.jpg'))
            .toEqual({ absolutePath: path.join(root, 'photos', 'a.jpg'), basename: 'a.jpg' });
        expect(() => resolveLegacyProtectedMediaPath(root, 'DOCUMENT', '/etc/passwd'))
            .toThrow('LEGACY_MEDIA_PATH_INVALID');
        expect(() => resolveLegacyProtectedMediaPath(root, 'DOCUMENT', 'uploads/manuals/.hidden.pdf'))
            .toThrow('LEGACY_MEDIA_BASENAME_INVALID');
    });

    it('keeps storage failures redacted and rejects invalid source roots or declarations', async () => {
        const root = sourceRoot();
        const pdf = Buffer.from('%PDF-1.7\nmanual');
        writeSource(root, 'manuals/manual.pdf', pdf);
        const objectStorage = storage();
        vi.mocked(objectStorage.write).mockRejectedValue(new Error('storage token leaked: secret-value'));

        const storageFailure = await runProtectedMediaMigration({
            mode: 'apply',
            sourceRoot: root,
            platformDb: platform(),
            getTenantDb: () => asTenantDb(tenantDb([document(pdf)], []).db),
            storage: objectStorage,
        });
        expect(storageFailure.failures).toEqual([expect.objectContaining({
            code: 'PROTECTED_MEDIA_MIGRATION_FAILED',
        })]);
        expect(JSON.stringify(storageFailure)).not.toContain('secret-value');

        const relativeRoot = await runProtectedMediaMigration({
            mode: 'dry-run',
            sourceRoot: 'relative/uploads',
            platformDb: platform(),
            getTenantDb: () => asTenantDb(tenantDb([], []).db),
            storage: storage(),
        }).catch((error: Error) => error.name);
        expect(relativeRoot).toBe('LEGACY_MEDIA_ROOT_MUST_BE_ABSOLUTE');

        const mismatch = await runProtectedMediaMigration({
            mode: 'dry-run',
            sourceRoot: root,
            platformDb: platform(),
            getTenantDb: () => asTenantDb(tenantDb([
                document(pdf, { fileName: 'manual.txt', fileType: 'text/plain' }),
            ], []).db),
            storage: storage(),
        });
        expect(mismatch.failures[0].code).toBe('LEGACY_MEDIA_EXTENSION_MISMATCH');
    });

    it('reports unavailable roots and missing source files without attempting storage access', async () => {
        const missingRoot = path.join(os.tmpdir(), `neryth-missing-${crypto.randomUUID()}`);
        const unavailable = await runProtectedMediaMigration({
            mode: 'dry-run',
            sourceRoot: missingRoot,
            platformDb: platform(),
            getTenantDb: () => asTenantDb(tenantDb([
                document(Buffer.from('%PDF-1.7\nmanual')),
            ], []).db),
            storage: storage(),
        });
        expect(unavailable.failures[0].code).toBe('LEGACY_MEDIA_ROOT_UNAVAILABLE');

        const root = sourceRoot();
        const missing = await runProtectedMediaMigration({
            mode: 'dry-run',
            sourceRoot: root,
            platformDb: platform(),
            getTenantDb: () => asTenantDb(tenantDb([
                document(Buffer.from('%PDF-1.7\nmanual')),
            ], []).db),
            storage: storage(),
        });
        expect(missing.failures[0].code).toBe('LEGACY_MEDIA_SOURCE_MISSING');
    });

    it('migrates valid legacy JPEG photos under the tenant-owned maintenance-photo prefix', async () => {
        const root = sourceRoot();
        const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00]);
        writeSource(root, 'photos/photo-1.jpg', jpeg);
        const photos = [photo()];
        const database = tenantDb([], photos);
        const objectStorage = storage();

        const summary = await runProtectedMediaMigration({
            mode: 'apply',
            sourceRoot: root,
            platformDb: platform(),
            getTenantDb: () => asTenantDb(database.db),
            storage: objectStorage,
        });

        expect(summary).toMatchObject({ migrated: 1, failures: [] });
        expect(photos[0].filePath).toMatch(/^company-1\/maintenance-photos\/legacy-photo-/);
        expect(objectStorage.write).toHaveBeenCalledWith(
            photos[0].filePath,
            jpeg,
            'image/jpeg',
            expect.any(AbortSignal),
        );
        expect(database.db.photo.updateMany).toHaveBeenCalledOnce();
    });

    it('fails closed for invalid photo bytes before any object write', async () => {
        const root = sourceRoot();
        writeSource(root, 'photos/photo-1.jpg', Buffer.from('not a JPEG'));
        const objectStorage = storage();

        const summary = await runProtectedMediaMigration({
            mode: 'apply',
            sourceRoot: root,
            platformDb: platform(),
            getTenantDb: () => asTenantDb(tenantDb([], [photo()]).db),
            storage: objectStorage,
        });

        expect(summary.failures[0].code).toBe('LEGACY_MEDIA_MAGIC_INVALID');
        expect(objectStorage.write).not.toHaveBeenCalled();
    });

    it('records an already-migrated row only when its tenant ledger is present', async () => {
        const root = sourceRoot();
        const pdf = Buffer.from('%PDF-1.7\nmanual');
        writeSource(root, 'manuals/manual.pdf', pdf);
        const objectKey = `company-1/manuals/legacy-document-${crypto.createHash('sha256').update('document-1').digest('hex').slice(0, 32)}-${crypto.createHash('sha256').update(pdf).digest('hex').slice(0, 24)}.pdf`;
        const ledger: LedgerRow = {
            id: 'ledger-existing',
            companyId: 'company-1',
            resourceType: 'DOCUMENT',
            resourceId: 'document-1',
            legacyPath: 'uploads/manuals/manual.pdf',
            objectKey,
            sourceSha256: crypto.createHash('sha256').update(pdf).digest('hex'),
            sourceSize: pdf.length,
            sourceDeletedAt: null,
            createdAt: new Date(),
        };
        const database = tenantDb([document(pdf)], [], [ledger]);
        database.db.$queryRaw.mockResolvedValue([{ id: 'document-1', filePath: objectKey }]);

        const summary = await runProtectedMediaMigration({
            mode: 'apply',
            sourceRoot: root,
            platformDb: platform(),
            getTenantDb: () => asTenantDb(database.db),
            storage: storage(),
        });

        expect(summary).toMatchObject({ migrated: 0, alreadyMigrated: 1, failures: [] });
        expect(database.db.document.updateMany).not.toHaveBeenCalled();
        expect(database.db.protectedMediaMigration.create).not.toHaveBeenCalled();
    });
});
