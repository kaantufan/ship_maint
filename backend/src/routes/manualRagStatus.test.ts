import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    getTenantPrisma: vi.fn(),
    scheduleDocumentProcessing: vi.fn(),
    unlink: vi.fn(),
    assertDocumentFacilityAccess: vi.fn(),
    queueStorageDeletion: vi.fn(),
    processStorageDeletion: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: mocks.getTenantPrisma,
}));
vi.mock('../config/logger', () => ({
    default: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
vi.mock('../queues', () => ({
    scheduleDocumentProcessing: mocks.scheduleDocumentProcessing,
    isDocumentRagFileTypeSupported: (fileType: string) => [
        'application/pdf',
        'text/plain',
        'text/markdown',
    ].includes(fileType),
}));
vi.mock('../middleware', () => ({
    authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
    requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
    checkFacilityAccess: (_req: unknown, _res: unknown, next: () => void) => next(),
    hasPermission: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../services/facilityScopeService', () => {
    class FacilityScopeError extends Error {
        readonly statusCode = 403;
    }
    return {
        DOCUMENT_FACILITY_INCLUDE: {},
        FacilityScopeError,
        assertDocumentFacilityAccess: mocks.assertDocumentFacilityAccess,
        assertEntityFacilityAccess: vi.fn(),
        getAccessibleFacilityIds: vi.fn().mockResolvedValue([]),
        isTenantAdmin: (role: string) => role === 'ADMIN' || role === 'SUPER_ADMIN',
        resolveDocumentFacilityScope: (document: { facilityId?: string | null }) =>
            document.facilityId
                ? { kind: 'facility', facilityId: document.facilityId }
                : { kind: 'organization-wide' },
    };
});
vi.mock('../services/storageDeletionOutboxService', () => ({
    queueStorageDeletion: mocks.queueStorageDeletion,
    processStorageDeletion: mocks.processStorageDeletion,
}));
vi.mock('multer', () => {
    const middleware = (_req: unknown, _res: unknown, next: () => void) => next();
    const multer = () => ({ single: () => middleware });
    Object.assign(multer, {
        diskStorage: vi.fn(() => ({})),
        memoryStorage: vi.fn(() => ({})),
    });
    return { default: multer };
});
vi.mock('express-rate-limit', () => ({
    default: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('fs', () => ({
    default: {
        existsSync: vi.fn().mockReturnValue(true),
        mkdirSync: vi.fn(),
        unlinkSync: vi.fn(),
        promises: { unlink: mocks.unlink },
    },
}));

import manualsRouter from './manuals';
import { FacilityScopeError } from '../services/facilityScopeService';
import { getDocumentRagStaleAfterMs } from '../services/ai/documentRagIndexState';
import {
    aiRateLimitBurst,
    aiRateLimitDaily,
} from '../middleware/aiRateLimits';

type RouteMethod = 'get' | 'post' | 'delete';

function routeHandler(method: RouteMethod, routePath: string) {
    const layer = (manualsRouter as unknown as {
        stack: Array<{
            route?: {
                path: string;
                methods: Record<string, boolean>;
                stack: Array<{ handle: (...args: unknown[]) => unknown }>;
            };
        }>;
    }).stack.find((entry) =>
        entry.route?.path === routePath && entry.route.methods[method]
    );
    if (!layer?.route) throw new Error(`Route ${method} ${routePath} not found`);
    return layer.route.stack.at(-1)!.handle;
}

function routeMiddleware(method: RouteMethod, routePath: string) {
    const layer = (manualsRouter as unknown as {
        stack: Array<{
            route?: {
                path: string;
                methods: Record<string, boolean>;
                stack: Array<{ handle: (...args: unknown[]) => unknown }>;
            };
        }>;
    }).stack.find((entry) =>
        entry.route?.path === routePath && entry.route.methods[method]
    );
    if (!layer?.route) throw new Error(`Route ${method} ${routePath} not found`);
    return layer.route.stack.map((entry) => entry.handle);
}

function response() {
    const res = {
        statusCode: 200,
        body: undefined as unknown,
        status(statusCode: number) {
            this.statusCode = statusCode;
            return this;
        },
        json(body: unknown) {
            this.body = body;
            return this;
        },
    };
    return res;
}

function errorCode(body: unknown): string | undefined {
    if (!body || typeof body !== 'object' || !('error' in body)) return undefined;
    const error = (body as { error?: unknown }).error;
    if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
}

function user() {
    return {
        id: 'user-1',
        companyId: 'company-1',
        role: 'ADMIN',
        name: 'Admin',
        email: 'admin@example.com',
    };
}

function manual(overrides: Record<string, unknown> = {}) {
    return {
        id: 'manual-1',
        title: 'Main engine manual',
        fileName: 'engine.pdf',
        filePath: 'company-1/manuals/engine.pdf',
        fileType: 'application/pdf',
        fileSize: 1024,
        category: 'TECHNICAL_MANUAL',
        facilityId: 'facility-1',
        facility: { id: 'facility-1', name: 'Vessel A' },
        systemId: null,
        system: null,
        partId: null,
        part: null,
        maintenanceRecordId: null,
        maintenanceRecord: null,
        workOrderId: null,
        workOrder: null,
        ragStatus: 'FAILED',
        ragLastAttemptErrorCode: 'PROCESSING_FAILED',
        ragChunkCount: 0,
        ragPageCount: null,
        ragQueuedAt: null,
        ragStartedAt: null,
        ragIndexedAt: null,
        ragLastAttemptAt: new Date('2026-07-29T08:00:00.000Z'),
        ragAttemptCount: 1,
        ragAttemptToken: 'db-internal-token',
        ...overrides,
    };
}

function database() {
    const tx = {
        $queryRaw: vi.fn().mockResolvedValue([{
            id: 'manual-1',
            filePath: 'company-1/manuals/engine.pdf',
        }]),
        documentEmbedding: {
            deleteMany: vi.fn().mockResolvedValue({ count: 3 }),
        },
        document: {
            delete: vi.fn().mockResolvedValue({ id: 'manual-1' }),
        },
    };
    const db = {
        document: {
            findFirst: vi.fn(),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    return { db, tx };
}

describe('manual RAG durable status routes', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.assertDocumentFacilityAccess.mockResolvedValue('facility-1');
        mocks.scheduleDocumentProcessing.mockResolvedValue({ id: 'job-1' });
        mocks.unlink.mockResolvedValue(undefined);
        mocks.queueStorageDeletion.mockResolvedValue({ id: 'deletion-1' });
        mocks.processStorageDeletion.mockResolvedValue(true);
    });

    it('uses the same cost-bearing AI limiter instances as embed-document', () => {
        expect(routeMiddleware('post', '/:id/rag-retry')).toEqual(
            expect.arrayContaining([aiRateLimitBurst, aiRateLimitDaily]),
        );
    });

    it('returns only the tenant/facility-scoped public status projection', async () => {
        const { db } = database();
        db.document.findFirst.mockResolvedValue(manual({
            ragStatus: 'READY',
            ragLastAttemptErrorCode: 'LEGACY_CITATION_METADATA_INCOMPLETE',
            ragChunkCount: 12,
            ragIndexedAt: new Date('2026-07-01T00:00:00.000Z'),
        }));
        mocks.getTenantPrisma.mockReturnValue(db);
        const res = response();

        await routeHandler('get', '/:id/rag-status')({
            user: user(),
            params: { id: 'manual-1' },
        }, res);

        expect(db.document.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'manual-1' },
        }));
        expect(mocks.assertDocumentFacilityAccess).toHaveBeenCalled();
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({
            success: true,
            data: {
                documentId: 'manual-1',
                status: 'READY',
                lastAttemptErrorCode: 'LEGACY_CITATION_METADATA_INCOMPLETE',
                chunkCount: 12,
                pageCount: null,
                queuedAt: null,
                startedAt: null,
                indexedAt: new Date('2026-07-01T00:00:00.000Z'),
                lastAttemptAt: new Date('2026-07-29T08:00:00.000Z'),
                attemptCount: 1,
                isStale: false,
            },
        });
        expect(JSON.stringify(res.body)).not.toContain('db-internal-token');
        expect(JSON.stringify(res.body)).not.toContain('filePath');
    });

    it('fails closed when the current facility scope is not accessible', async () => {
        const { db } = database();
        db.document.findFirst.mockResolvedValue(manual());
        mocks.getTenantPrisma.mockReturnValue(db);
        mocks.assertDocumentFacilityAccess.mockRejectedValue(
            new FacilityScopeError(403, 'FACILITY_FORBIDDEN', 'No access'),
        );
        const res = response();

        await routeHandler('get', '/:id/rag-status')({
            user: user(),
            params: { id: 'manual-1' },
        }, res);

        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({
            error: {
                code: 'MANUAL_ACCESS_DENIED',
                message: 'No access to this document',
            },
        });
        expect(JSON.stringify(res.body)).not.toContain('ragChunkCount');
    });

    it('moves an authorized failed document back to durable QUEUED state', async () => {
        const { db } = database();
        const queuedAt = new Date();
        db.document.findFirst
            .mockResolvedValueOnce(manual())
            .mockResolvedValueOnce({
                id: 'manual-1',
                ragStatus: 'QUEUED',
                ragLastAttemptErrorCode: null,
                ragChunkCount: 0,
                ragPageCount: null,
                ragQueuedAt: queuedAt,
                ragStartedAt: null,
                ragIndexedAt: null,
                ragLastAttemptAt: queuedAt,
                ragAttemptCount: 2,
            });
        mocks.getTenantPrisma.mockReturnValue(db);
        const res = response();

        await routeHandler('post', '/:id/rag-retry')({
            user: user(),
            params: { id: 'manual-1' },
        }, res);

        expect(res.statusCode).toBe(202);
        expect(res.body).toEqual({
            success: true,
            data: {
                documentId: 'manual-1',
                status: 'QUEUED',
                lastAttemptErrorCode: null,
                chunkCount: 0,
                pageCount: null,
                queuedAt,
                startedAt: null,
                indexedAt: null,
                lastAttemptAt: queuedAt,
                attemptCount: 2,
                isStale: false,
            },
        });
        expect(db.document.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                ragStatus: 'QUEUED',
                ragAttemptCount: { increment: 1 },
                ragAttemptToken: expect.any(String),
            }),
        }));
    });

    it('rejects retry while a recent QUEUED attempt is still active', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-07-29T10:00:00.000Z'));
        try {
            const { db } = database();
            db.document.findFirst.mockResolvedValue(manual({
                ragStatus: 'QUEUED',
                ragQueuedAt: new Date('2026-07-29T09:59:00.000Z'),
            }));
            db.document.updateMany.mockResolvedValueOnce({ count: 0 });
            mocks.getTenantPrisma.mockReturnValue(db);
            const res = response();

            await routeHandler('post', '/:id/rag-retry')({
                user: user(),
                params: { id: 'manual-1' },
            }, res);

            expect(res.statusCode).toBe(409);
            expect(res.body).toEqual({
                error: {
                    code: 'RAG_INDEX_ALREADY_ACTIVE',
                    message: 'Document indexing is already queued or processing',
                },
            });
            expect(db.document.updateMany).toHaveBeenCalledTimes(1);
            expect(db.document.updateMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        id: 'manual-1',
                        OR: expect.arrayContaining([
                            expect.objectContaining({
                                ragStatus: 'QUEUED',
                                OR: expect.arrayContaining([
                                    { ragQueuedAt: null },
                                    {
                                        ragQueuedAt: {
                                            lt: new Date('2026-07-29T09:30:00.000Z'),
                                        },
                                    },
                                ]),
                            }),
                        ]),
                    }),
                }),
            );
            expect(mocks.scheduleDocumentProcessing).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('supersedes a stale PROCESSING attempt with a new token and bounded job id', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-07-29T10:00:00.000Z'));
        try {
            const { db } = database();
            db.document.findFirst
                .mockResolvedValueOnce(manual({
                    ragStatus: 'PROCESSING',
                    ragStartedAt: new Date('2026-07-29T09:29:59.000Z'),
                    ragAttemptToken: 'old-attempt-token',
                }))
                .mockResolvedValueOnce({
                    id: 'manual-1',
                    ragStatus: 'QUEUED',
                    ragLastAttemptErrorCode: null,
                    ragChunkCount: 0,
                    ragPageCount: null,
                    ragQueuedAt: new Date('2026-07-29T10:00:00.000Z'),
                    ragStartedAt: null,
                    ragIndexedAt: null,
                    ragLastAttemptAt: new Date('2026-07-29T10:00:00.000Z'),
                    ragAttemptCount: 2,
                });
            mocks.getTenantPrisma.mockReturnValue(db);
            const res = response();

            await routeHandler('post', '/:id/rag-retry')({
                user: user(),
                params: { id: 'manual-1' },
            }, res);

            expect(res.statusCode).toBe(202);
            const transition = db.document.updateMany.mock.calls[0][0];
            expect(transition.where.OR).toEqual(expect.arrayContaining([
                expect.objectContaining({
                    ragStatus: 'PROCESSING',
                    OR: expect.arrayContaining([
                        { ragStartedAt: null },
                        {
                            ragStartedAt: {
                                lt: new Date('2026-07-29T09:30:00.000Z'),
                            },
                        },
                    ]),
                }),
            ]));
            const attemptToken = transition.data.ragAttemptToken;
            expect(attemptToken).toMatch(/^[0-9a-f-]{36}$/);
            expect(attemptToken).not.toBe('old-attempt-token');
            expect(mocks.scheduleDocumentProcessing).toHaveBeenCalledWith(
                expect.objectContaining({ ragAttemptToken: attemptToken }),
                { jobId: `doc-attempt-${attemptToken}` },
            );
            expect(`doc-attempt-${attemptToken}`).toHaveLength(48);
        } finally {
            vi.useRealTimers();
        }
    });

    it('uses a 30 minute stale default and clamps unsafe configured values to 5 minutes', () => {
        const original = process.env.DOCUMENT_RAG_STALE_AFTER_MS;
        try {
            delete process.env.DOCUMENT_RAG_STALE_AFTER_MS;
            expect(getDocumentRagStaleAfterMs()).toBe(30 * 60 * 1000);

            process.env.DOCUMENT_RAG_STALE_AFTER_MS = '1000';
            expect(getDocumentRagStaleAfterMs()).toBe(5 * 60 * 1000);

            process.env.DOCUMENT_RAG_STALE_AFTER_MS = 'not-a-number';
            expect(getDocumentRagStaleAfterMs()).toBe(30 * 60 * 1000);
        } finally {
            if (original === undefined) {
                delete process.env.DOCUMENT_RAG_STALE_AFTER_MS;
            } else {
                process.env.DOCUMENT_RAG_STALE_AFTER_MS = original;
            }
        }
    });

    it('records a truthful FAILED state when retry cannot reach the queue', async () => {
        const { db } = database();
        const document = manual();
        db.document.findFirst
            .mockResolvedValueOnce(document)
            .mockResolvedValueOnce({
                id: document.id,
                ragStatus: 'FAILED',
                ragLastAttemptErrorCode: 'QUEUE_UNAVAILABLE',
            });
        mocks.getTenantPrisma.mockReturnValue(db);
        mocks.scheduleDocumentProcessing.mockResolvedValue(null);
        const res = response();

        await routeHandler('post', '/:id/rag-retry')({
            user: user(),
            params: { id: 'manual-1' },
        }, res);

        expect(res.statusCode).toBe(503);
        expect(res.body).toEqual({
            error: {
                code: 'QUEUE_UNAVAILABLE',
                message: 'Document processing queue is not available',
            },
        });
        const queuedTransition = db.document.updateMany.mock.calls[0][0];
        const attemptToken = queuedTransition.data.ragAttemptToken;
        expect(attemptToken).toMatch(/^[0-9a-f-]{36}$/);
        expect(mocks.scheduleDocumentProcessing).toHaveBeenCalledWith(
            expect.objectContaining({ ragAttemptToken: attemptToken }),
            { jobId: `doc-attempt-${attemptToken}` },
        );
        expect(db.document.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            where: expect.objectContaining({ ragAttemptToken: attemptToken }),
            data: expect.objectContaining({
                ragStatus: 'FAILED',
                ragLastAttemptErrorCode: 'QUEUE_UNAVAILABLE',
            }),
        }));
    });

    it('never queues a storage-supported but non-extractable format', async () => {
        const { db } = database();
        db.document.findFirst.mockResolvedValue(manual({
            fileName: 'engine.docx',
            fileType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        }));
        mocks.getTenantPrisma.mockReturnValue(db);
        const res = response();

        await routeHandler('post', '/:id/rag-retry')({
            user: user(),
            params: { id: 'manual-1' },
        }, res);

        expect(res.statusCode).toBe(409);
        expect(res.body).toEqual({
            error: {
                code: 'UNSUPPORTED_DOCUMENT_FORMAT',
                message: 'Document format is not supported for indexing',
            },
        });
        expect(mocks.scheduleDocumentProcessing).not.toHaveBeenCalled();
    });

    it('returns not-found and bounded failures for RAG status reads', async () => {
        const { db } = database();
        mocks.getTenantPrisma.mockReturnValue(db);
        db.document.findFirst.mockResolvedValueOnce(null);
        const missing = response();
        await routeHandler('get', '/:id/rag-status')({
            user: user(),
            params: { id: 'missing' },
        }, missing);
        expect(missing.statusCode).toBe(404);
        expect(errorCode(missing.body)).toBe('MANUAL_NOT_FOUND');

        db.document.findFirst.mockRejectedValueOnce('opaque persistence rejection');
        const failed = response();
        await routeHandler('get', '/:id/rag-status')({
            user: user(),
            params: { id: 'manual-1' },
        }, failed);
        expect(failed.statusCode).toBe(500);
        expect(errorCode(failed.body)).toBe('MANUAL_RAG_STATUS_FAILED');
    });

    it('rejects retry for missing and organization-wide documents', async () => {
        const { db } = database();
        mocks.getTenantPrisma.mockReturnValue(db);
        db.document.findFirst.mockResolvedValueOnce(null);
        const missing = response();
        await routeHandler('post', '/:id/rag-retry')({
            user: user(),
            params: { id: 'missing' },
        }, missing);
        expect(missing.statusCode).toBe(404);

        db.document.findFirst.mockResolvedValueOnce(manual({ facilityId: null }));
        mocks.assertDocumentFacilityAccess.mockResolvedValueOnce(null);
        const organizationWide = response();
        await routeHandler('post', '/:id/rag-retry')({
            user: user(),
            params: { id: 'manual-1' },
        }, organizationWide);
        expect(organizationWide.statusCode).toBe(409);
        expect(errorCode(organizationWide.body)).toBe('FACILITY_REQUIRED_FOR_EMBEDDING');
        expect(db.document.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                ragStatus: 'NOT_INDEXED',
                ragLastAttemptErrorCode: 'FACILITY_REQUIRED',
            }),
        }));
    });

    it('preserves a usable historical index for newly unsupported formats', async () => {
        const { db } = database();
        mocks.getTenantPrisma.mockReturnValue(db);
        db.document.findFirst.mockResolvedValueOnce(manual({
            fileName: 'legacy.docx',
            fileType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            ragChunkCount: 12,
            ragIndexedAt: new Date('2026-01-01T00:00:00.000Z'),
        }));
        const res = response();

        await routeHandler('post', '/:id/rag-retry')({
            user: user(),
            params: { id: 'manual-1' },
        }, res);

        expect(res.statusCode).toBe(409);
        expect(db.document.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ ragStatus: 'READY' }),
        }));
    });

    it('returns not-found when a queued document disappears before projection', async () => {
        const { db } = database();
        mocks.getTenantPrisma.mockReturnValue(db);
        db.document.findFirst
            .mockResolvedValueOnce(manual())
            .mockResolvedValueOnce(null);
        const res = response();

        await routeHandler('post', '/:id/rag-retry')({
            user: user(),
            params: { id: 'manual-1' },
        }, res);

        expect(res.statusCode).toBe(404);
        expect(errorCode(res.body)).toBe('MANUAL_NOT_FOUND');
    });

    it('fails closed when facility authorization infrastructure throws unexpectedly', async () => {
        const { db } = database();
        mocks.getTenantPrisma.mockReturnValue(db);
        db.document.findFirst.mockResolvedValueOnce(manual());
        mocks.assertDocumentFacilityAccess.mockRejectedValueOnce('authorization unavailable');
        const res = response();

        await routeHandler('post', '/:id/rag-retry')({
            user: user(),
            params: { id: 'manual-1' },
        }, res);

        expect(res.statusCode).toBe(500);
        expect(errorCode(res.body)).toBe('MANUAL_RAG_RETRY_FAILED');
    });

    it('commits embeddings, outbox and row deletion before processing storage cleanup', async () => {
        const { db, tx } = database();
        mocks.getTenantPrisma.mockReturnValue(db);
        const order: string[] = [];
        tx.documentEmbedding.deleteMany.mockImplementation(async () => {
            order.push('embeddings');
            return { count: 3 };
        });
        tx.document.delete.mockImplementation(async () => {
            order.push('document');
            return { id: 'manual-1' };
        });
        mocks.queueStorageDeletion.mockImplementation(async () => {
            order.push('outbox');
            return { id: 'deletion-1' };
        });
        mocks.processStorageDeletion.mockImplementation(async () => {
            order.push('storage');
            return true;
        });
        const res = response();

        await routeHandler('delete', '/:id')({
            user: user(),
            params: { id: 'manual-1' },
        }, res);

        expect(res.statusCode).toBe(200);
        expect(tx.$queryRaw).toHaveBeenCalled();
        expect(tx.$queryRaw.mock.calls[0][0].values).toEqual([
            'manual-1',
            'company-1',
        ]);
        expect(mocks.queueStorageDeletion).toHaveBeenCalledWith(
            tx,
            'company-1',
            'company-1/manuals/engine.pdf',
        );
        expect(mocks.processStorageDeletion).toHaveBeenCalledWith(
            db,
            'company-1',
            'deletion-1',
        );
        expect(order).toEqual(['embeddings', 'outbox', 'document', 'storage']);
    });

    it('never deletes the file when the database transaction fails', async () => {
        const { db, tx } = database();
        mocks.getTenantPrisma.mockReturnValue(db);
        tx.documentEmbedding.deleteMany.mockRejectedValue(new Error('database unavailable'));
        const res = response();

        await routeHandler('delete', '/:id')({
            user: user(),
            params: { id: 'manual-1' },
        }, res);

        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: {
                code: 'MANUAL_DELETE_FAILED',
                message: 'Failed to delete document',
            },
        });
        expect(mocks.queueStorageDeletion).not.toHaveBeenCalled();
        expect(mocks.processStorageDeletion).not.toHaveBeenCalled();
    });

    it('returns not-found when the tenant-scoped delete lock finds no row', async () => {
        const { db, tx } = database();
        mocks.getTenantPrisma.mockReturnValue(db);
        tx.$queryRaw.mockResolvedValueOnce([]);
        const res = response();

        await routeHandler('delete', '/:id')({
            user: user(),
            params: { id: 'missing' },
        }, res);

        expect(res.statusCode).toBe(404);
        expect(errorCode(res.body)).toBe('MANUAL_NOT_FOUND');
        expect(tx.documentEmbedding.deleteMany).not.toHaveBeenCalled();
        expect(tx.document.delete).not.toHaveBeenCalled();
    });

    it.each([
        ['already missing file', Object.assign(new Error('missing'), { code: 'ENOENT' })],
        ['storage cleanup failure', new Error('filesystem unavailable')],
    ])('keeps a committed delete queued after %s', async (_label, cleanupError) => {
        const { db } = database();
        mocks.getTenantPrisma.mockReturnValue(db);
        mocks.processStorageDeletion.mockRejectedValueOnce(cleanupError);
        const res = response();

        await routeHandler('delete', '/:id')({
            user: user(),
            params: { id: 'manual-1' },
        }, res);

        expect(res.statusCode).toBe(202);
        expect(res.body).toEqual({
            success: true,
            message: 'Document deletion queued',
            data: { deletionPending: true },
        });
    });
});
