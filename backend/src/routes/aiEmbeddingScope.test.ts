import { UserRole } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockCheckChatHealth, mockGetTenantPrisma, mockScheduleDocumentProcessing } = vi.hoisted(() => ({
    mockCheckChatHealth: vi.fn(),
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
    checkChatHealth: mockCheckChatHealth,
}));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mockGetTenantPrisma }));
vi.mock('../queues', () => ({
    scheduleDocumentProcessing: mockScheduleDocumentProcessing,
}));
vi.mock('../config/logger', () => ({
    default: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
vi.mock('express-rate-limit', () => ({
    default: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import aiRouter from './ai';

function handler() {
    const layer = (aiRouter as any).stack.find(
        (entry: any) => entry.route?.path === '/embed-document'
            && entry.route.methods.post,
    );
    return layer.route.stack[layer.route.stack.length - 1].handle;
}

function statusHandler() {
    const layer = (aiRouter as any).stack.find(
        (entry: any) => entry.route?.path === '/status' && entry.route.methods.get,
    );
    return layer.route.stack[layer.route.stack.length - 1].handle;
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
        document: { findFirst: vi.fn() },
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

    it('propagates an indirect parent facility instead of the nullable direct FK', async () => {
        db.document.findFirst.mockResolvedValue(indirectDocument());
        const res = response();

        await handler()(request(), res);

        expect(res.statusCode).toBe(200);
        expect(mockScheduleDocumentProcessing).toHaveBeenCalledWith({
            documentId: 'document-1',
            companyId: 'company-1',
            facilityId: 'facility-a',
            filePath: 'company-1/documents/pump.pdf',
            fileType: 'application/pdf',
            fileName: 'Pump manual',
            uploadedById: 'user-1',
            category: 'TECHNICAL_MANUAL',
        });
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

describe('GET /ai/status provider admission', () => {
    afterEach(() => {
        vi.useRealTimers();
        mockCheckChatHealth.mockReset();
    });

    it('keeps provider health behind both AI request-rate gates', () => {
        const layer = (aiRouter as any).stack.find(
            (entry: any) => entry.route?.path === '/status'
                && entry.route.methods.get,
        );

        // authenticate + VIEWER role + burst limiter + daily limiter + handler
        expect(layer.route.stack).toHaveLength(5);
    });

    it('evicts a stuck single-flight probe after the bounded timeout', async () => {
        vi.useFakeTimers();
        mockCheckChatHealth
            .mockImplementationOnce(() => new Promise(() => undefined))
            .mockResolvedValueOnce({ healthy: true, provider: 'openai', chatModel: 'gpt-4o-mini' });

        const firstResponse = response();
        const first = statusHandler()({} as any, firstResponse);
        await vi.advanceTimersByTimeAsync(5_000);
        await first;
        expect(firstResponse.statusCode).toBe(500);

        const retryResponse = response();
        await statusHandler()({} as any, retryResponse);
        expect(retryResponse.statusCode).toBe(200);
        expect(mockCheckChatHealth).toHaveBeenCalledTimes(2);
    });
});
