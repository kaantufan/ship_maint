import { UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGetTenantPrisma, mockScheduleDocumentProcessing } = vi.hoisted(() => ({
    mockGetTenantPrisma: vi.fn(),
    mockScheduleDocumentProcessing: vi.fn(),
}));

vi.mock('../middleware', () => ({
    authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../middleware/requireRole', () => ({
    requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../middleware/facilityAccess', () => ({ assertFacilityAccess: vi.fn() }));
vi.mock('../services/ai/chatService', () => ({
    chat: vi.fn(),
    streamChat: vi.fn(),
    checkChatHealth: vi.fn(),
}));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mockGetTenantPrisma }));
vi.mock('../queues', () => ({
    scheduleDocumentProcessing: mockScheduleDocumentProcessing,
    isDocumentRagFileTypeSupported: (fileType: string) => [
        'application/pdf',
        'text/plain',
        'text/markdown',
    ].includes(fileType),
}));
vi.mock('../config/logger', () => ({
    default: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
vi.mock('express-rate-limit', () => ({
    default: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import aiRouter from './ai';
import {
    aiRateLimitBurst,
    aiRateLimitDaily,
} from '../middleware/aiRateLimits';

function routeStack() {
    const layer = (aiRouter as any).stack.find(
        (entry: any) => entry.route?.path === '/embed-document'
            && entry.route.methods.post,
    );
    return layer.route.stack.map((
        entry: { handle: (...args: unknown[]) => unknown },
    ) => entry.handle);
}

function handler() {
    return routeStack().at(-1)!;
}

function response() {
    const res: any = { statusCode: 200, body: undefined };
    res.status = vi.fn((status: number) => {
        res.statusCode = status;
        return res;
    });
    res.json = vi.fn((body: unknown) => {
        res.body = body;
        return res;
    });
    return res;
}

function request(role: UserRole = UserRole.ADMIN) {
    return {
        user: {
            id: 'user-1',
            companyId: 'company-1',
            role,
            name: 'User',
            email: 'user@example.com',
        },
        body: { documentId: 'document-1' },
    } as any;
}

function database() {
    return {
        document: {
            findFirst: vi.fn(),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        facility: { findFirst: vi.fn().mockResolvedValue({ id: 'facility-a' }) },
        facilityAssignment: { findMany: vi.fn().mockResolvedValue([]) },
    } as any;
}

function indirectDocument(overrides: Record<string, unknown> = {}) {
    return {
        id: 'document-1',
        title: 'Pump manual',
        fileName: 'pump.pdf',
        filePath: 'company-1/documents/pump.pdf',
        fileType: 'application/pdf',
        category: 'TECHNICAL_MANUAL',
        facilityId: null,
        systemId: 'system-a',
        system: { id: 'system-a', name: 'System A', facilityId: 'facility-a' },
        partId: null,
        part: null,
        maintenanceRecordId: null,
        maintenanceRecord: null,
        workOrderId: null,
        workOrder: null,
        malwareScanStatus: 'CLEAN',
        malwareScanErrorCode: null,
        malwareScannedAt: new Date('2026-08-14T00:00:00.000Z'),
        contentSha256: 'a'.repeat(64),
        scanFacilityId: 'facility-a',
        scannedSha256: 'a'.repeat(64),
        malwareScannerEngine: 'ClamAV',
        malwareScannerVersion: '1.4.5',
        malwareSignatureVersion: '28080',
        malwareScanFindingName: null,
        ragChunkCount: 0,
        ragIndexedAt: null,
        ...overrides,
    };
}

describe('POST /ai/embed-document canonical facility scope', () => {
    let db: ReturnType<typeof database>;

    beforeEach(() => {
        vi.clearAllMocks();
        db = database();
        mockGetTenantPrisma.mockReturnValue(db);
        mockScheduleDocumentProcessing.mockResolvedValue({ id: 'job-1' });
    });

    it('uses the shared cost-bearing AI limiter instances', () => {
        expect(routeStack()).toEqual(expect.arrayContaining([
            aiRateLimitBurst,
            aiRateLimitDaily,
        ]));
    });

    it('propagates an indirect parent facility instead of the nullable direct FK', async () => {
        db.document.findFirst.mockResolvedValue(indirectDocument());
        const res = response();

        await handler()(request(), res);

        expect(res.statusCode).toBe(200);
        expect(mockScheduleDocumentProcessing).toHaveBeenCalledWith(
            {
                documentId: 'document-1',
                companyId: 'company-1',
                facilityId: 'facility-a',
                filePath: 'company-1/documents/pump.pdf',
                fileType: 'application/pdf',
                fileName: 'Pump manual',
                uploadedById: 'user-1',
                category: 'TECHNICAL_MANUAL',
                ragAttemptToken: expect.any(String),
            },
            { jobId: expect.stringMatching(/^doc-attempt-[0-9a-f-]{36}$/) },
        );
    });

    it('rejects a truly organization-wide document instead of queuing NULL scope', async () => {
        db.document.findFirst.mockResolvedValue(indirectDocument({
            systemId: null,
            system: null,
        }));
        const res = response();

        await handler()(request(), res);

        expect(res.statusCode).toBe(409);
        expect(res.body.error.code).toBe('FACILITY_REQUIRED_FOR_EMBEDDING');
        expect(mockScheduleDocumentProcessing).not.toHaveBeenCalled();
    });

    it('fails closed when a populated parent relation cannot be resolved', async () => {
        db.document.findFirst.mockResolvedValue(indirectDocument({ system: null }));
        const res = response();

        await handler()(request(), res);

        expect(res.statusCode).toBe(403);
        expect(mockScheduleDocumentProcessing).not.toHaveBeenCalled();
    });

    it('rejects a manager outside the resolved parent facility', async () => {
        db.document.findFirst.mockResolvedValue(indirectDocument());
        db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-b' }]);
        const res = response();

        await handler()(request(UserRole.MANAGER), res);

        expect(res.statusCode).toBe(403);
        expect(mockScheduleDocumentProcessing).not.toHaveBeenCalled();
    });
});
