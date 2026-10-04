import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Request, Response } from 'express';

// ============================================
// Hoisted mocks
// ============================================
const { mockPrisma, mockSensorService, mockLogger, mockAuthenticate, mockRequireRole } = vi.hoisted(
    () => {
        const mockPrisma = {
            sensorReading: {
                findMany: vi.fn().mockResolvedValue([]),
                count: vi.fn().mockResolvedValue(0),
                create: vi.fn().mockResolvedValue({})}};

        const mockSensorService = {
            createSensorReading: vi.fn(),
            getSensorHistory: vi.fn()};

        const mockLogger = {
            info: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
            debug: vi.fn()};

        const mockAuthenticate = vi.fn((req: any, res: any, next: any) => {
            req.user = { id: 'user-1', companyId: 'company-1', role: 'TECHNICIAN' };
            next();
        });

        const mockRequireRole = vi.fn(() => (req: any, res: any, next: any) => next());

        return {
            mockPrisma,
            mockSensorService,
            mockLogger,
            mockAuthenticate,
            mockRequireRole};
    }
);

// ============================================
// Module mocks
// ============================================
vi.mock('../config/database', () => ({
    prisma: mockPrisma}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn(() => mockPrisma)}));

vi.mock('../services/measurementService', () => mockSensorService);

vi.mock('../config/logger', () => ({
    default: mockLogger}));

vi.mock('../middleware', () => ({
    authenticate: mockAuthenticate}));

vi.mock('../middleware/requireRole', () => ({
    requireRole: mockRequireRole}));

vi.mock('../middleware/facilityAccess', () => ({
    assertFacilityAccess: vi.fn().mockResolvedValue(true),
    getAccessiblePartFacilityId: vi.fn().mockResolvedValue('facility-1'),
    getAssignedFacilityIds: vi.fn().mockResolvedValue(['facility-1']),
}));

// ============================================
// Import router after mocks
// ============================================
import router from './measurements';

// ============================================
// Test Helpers
// ============================================
function createMockReq(overrides: Record<string, any> = {}): any {
    return {
        user: { id: 'user-1', companyId: 'company-1', role: 'TECHNICIAN' },
        facility: { id: 'facility-1' },
        query: {},
        params: {},
        body: {},
        ...overrides};
}

function createMockRes(): any {
    const res: any = {
        statusCode: 200,
        body: null,
        status(code: number) {
            this.statusCode = code;
            return this;
        },
        json(data: any) {
            this.body = data;
            return this;
        }};
    return res;
}

function getHandler(method: string, path: string): Function {
    const layer = (router as any).stack.find((l: any) =>
        l.route?.path === path && l.route?.methods[method]
    );
    if (!layer) {
        throw new Error(`No route found for ${method.toUpperCase()} ${path}`);
    }
    const handlers = layer.route.stack.map((s: any) => s.handle);
    return handlers[handlers.length - 1];
}

// ============================================
// Measurement Routes Tests
// ============================================
describe('Measurements Routes', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    // ==========================================
    // GET /measurements Tests
    // ==========================================
    describe('GET /', () => {
        const handler = getHandler('get', '/');

        it('should list measurements with pagination', async () => {
            const readings = [
                {
                    id: 'reading-1',
                    partId: 'part-1',
                    sensorType: 'TEMPERATURE',
                    value: 85.5,
                    unit: '°C',
                    recordedAt: new Date()},
            ];

            mockPrisma.sensorReading.findMany.mockResolvedValue(readings);
            mockPrisma.sensorReading.count.mockResolvedValue(1);

            const req = createMockReq({ query: { limit: '10', offset: '0' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data.readings).toHaveLength(1);
            expect(res.body.data.pagination).toBeDefined();
            expect(res.body.data.pagination.total).toBe(1);
            expect(res.body.data.pagination.limit).toBe(10);
            expect(res.body.data.pagination.offset).toBe(0);
        });

        it('should filter by partId', async () => {
            mockPrisma.sensorReading.findMany.mockResolvedValue([]);
            mockPrisma.sensorReading.count.mockResolvedValue(0);

            const req = createMockReq({ query: { partId: 'part-1' } });
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.sensorReading.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({ partId: 'part-1', companyId: 'company-1' })})
            );
        });

        it('should filter by sensorType', async () => {
            mockPrisma.sensorReading.findMany.mockResolvedValue([]);
            mockPrisma.sensorReading.count.mockResolvedValue(0);

            const req = createMockReq({ query: { sensorType: 'TEMPERATURE' } });
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.sensorReading.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({ sensorType: 'TEMPERATURE' })})
            );
        });

        it('should filter by date range', async () => {
            mockPrisma.sensorReading.findMany.mockResolvedValue([]);
            mockPrisma.sensorReading.count.mockResolvedValue(0);

            const req = createMockReq({
                query: {
                    startDate: '2024-01-01T00:00:00Z',
                    endDate: '2024-01-31T23:59:59Z'}});
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.sensorReading.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        recordedAt: expect.any(Object)})})
            );
        });

        it('should return 500 on database error', async () => {
            mockPrisma.sensorReading.findMany.mockRejectedValue(new Error('DB Error'));

            const req = createMockReq();
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error.message).toContain('Failed to get measurements');
        });
    });

    // ==========================================
    // POST /measurements Tests
    // ==========================================
    describe('POST /', () => {
        const handler = getHandler('post', '/');

        it('should create measurement', async () => {
            const reading = {
                id: 'reading-1',
                partId: 'part-1',
                sensorType: 'TEMPERATURE',
                value: 85.5,
                unit: '°C',
                recordedAt: new Date()};

            mockSensorService.createSensorReading.mockResolvedValue({
                reading});

            const req = createMockReq({
                body: {
                    partId: 'part-1',
                    sensorType: 'TEMPERATURE',
                    value: 85.5,
                    unit: '°C'}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data.reading).toBeDefined();
            expect(mockSensorService.createSensorReading).toHaveBeenCalledWith(
                'company-1',
                'facility-1',
                'user-1',
                expect.objectContaining({ partId: 'part-1' })
            );
        });

        it('should return 500 on service error', async () => {
            mockSensorService.createSensorReading.mockRejectedValue(new Error('Service Error'));

            const req = createMockReq({
                requestId: 'request-1',
                body: {
                    partId: 'part-1',
                    sensorType: 'TEMPERATURE',
                    value: 85.5,
                    unit: '°C',
                    metadata: {
                        note: 'SENTINEL_CUSTOMER_PRIVATE_NOTE',
                        harmlessLookingField: 'SENTINEL_PERSONAL_DATA',
                    }}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(mockLogger.error).toHaveBeenCalledWith(
                'Failed to create measurement',
                {
                    requestId: 'request-1',
                    companyId: 'company-1',
                    userId: 'user-1',
                    errorType: 'Error',
                }
            );
            const serializedLog = JSON.stringify(mockLogger.error.mock.calls);
            expect(serializedLog).not.toContain('body');
            expect(serializedLog).not.toContain('SENTINEL_CUSTOMER_PRIVATE_NOTE');
            expect(serializedLog).not.toContain('SENTINEL_PERSONAL_DATA');
        });
    });

    // ==========================================
    // GET /measurements/:partId/history Tests
    // ==========================================
    describe('GET /:partId/history', () => {
        const handler = getHandler('get', '/:partId/history');

        it('should get measurement history for part', async () => {
            const history = [
                { value: 80, recordedAt: new Date('2024-01-01') },
                { value: 82, recordedAt: new Date('2024-01-02') },
                { value: 81, recordedAt: new Date('2024-01-03') },
            ];

            mockSensorService.getSensorHistory.mockResolvedValue(history);

            const req = createMockReq({ params: { partId: 'part-1' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data.readings).toHaveLength(3);
            expect(res.body.data.partId).toBe('part-1');
        });

        it('should filter history by sensorType', async () => {
            mockSensorService.getSensorHistory.mockResolvedValue([]);

            const req = createMockReq({
                params: { partId: 'part-1' },
                query: { sensorType: 'VIBRATION' }});
            const res = createMockRes();

            await handler(req, res);

            expect(mockSensorService.getSensorHistory).toHaveBeenCalledWith(
                'company-1',
                'part-1',
                'VIBRATION',
                100,
                undefined,
                undefined
            );
        });
    });

});
