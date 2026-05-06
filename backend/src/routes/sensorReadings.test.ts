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
                create: vi.fn().mockResolvedValue({}),
            },
            sensorThreshold: {
                findFirst: vi.fn().mockResolvedValue(null),
                create: vi.fn().mockResolvedValue({}),
                update: vi.fn().mockResolvedValue({}),
            },
        };

        const mockSensorService = {
            createSensorReading: vi.fn(),
            getSensorHistory: vi.fn(),
            getSensorStats: vi.fn(),
            setThreshold: vi.fn(),
            getThresholds: vi.fn(),
            importSensorReadings: vi.fn(),
        };

        const mockLogger = {
            info: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
            debug: vi.fn(),
        };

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
            mockRequireRole,
        };
    }
);

// ============================================
// Module mocks
// ============================================
vi.mock('../config/database', () => ({
    prisma: mockPrisma,
}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn(() => mockPrisma),
}));

vi.mock('../services/sensorService', () => mockSensorService);

vi.mock('../config/logger', () => ({
    default: mockLogger,
}));

vi.mock('../middleware', () => ({
    authenticate: mockAuthenticate,
}));

vi.mock('../middleware/requireRole', () => ({
    requireRole: mockRequireRole,
}));

// ============================================
// Import router after mocks
// ============================================
import router from './sensorReadings';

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
        ...overrides,
    };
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
        },
    };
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
// Sensor Routes Tests
// ============================================
describe('Sensor Readings Routes', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.resetAllMocks();
    });

    // ==========================================
    // GET /sensor-readings Tests
    // ==========================================
    describe('GET /sensor-readings', () => {
        const handler = getHandler('get', '/sensor-readings');

        it('should list sensor readings with pagination', async () => {
            const readings = [
                {
                    id: 'reading-1',
                    partId: 'part-1',
                    sensorType: 'TEMPERATURE',
                    value: 85.5,
                    unit: '°C',
                    recordedAt: new Date(),
                },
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
                    where: expect.objectContaining({ partId: 'part-1', companyId: 'company-1' }),
                })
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
                    where: expect.objectContaining({ sensorType: 'TEMPERATURE' }),
                })
            );
        });

        it('should filter by date range', async () => {
            mockPrisma.sensorReading.findMany.mockResolvedValue([]);
            mockPrisma.sensorReading.count.mockResolvedValue(0);

            const req = createMockReq({
                query: {
                    startDate: '2024-01-01T00:00:00Z',
                    endDate: '2024-01-31T23:59:59Z',
                },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.sensorReading.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        recordedAt: expect.any(Object),
                    }),
                })
            );
        });

        it('should return 500 on database error', async () => {
            mockPrisma.sensorReading.findMany.mockRejectedValue(new Error('DB Error'));

            const req = createMockReq();
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error.message).toContain('Failed to get sensor readings');
        });
    });

    // ==========================================
    // POST /sensor-readings Tests
    // ==========================================
    describe('POST /sensor-readings', () => {
        const handler = getHandler('post', '/sensor-readings');

        it('should create sensor reading', async () => {
            const reading = {
                id: 'reading-1',
                partId: 'part-1',
                sensorType: 'TEMPERATURE',
                value: 85.5,
                unit: '°C',
                recordedAt: new Date(),
            };

            mockSensorService.createSensorReading.mockResolvedValue({
                reading,
                alerts: [],
                anomalyResult: { isAnomaly: false },
            });

            const req = createMockReq({
                body: {
                    partId: 'part-1',
                    sensorType: 'TEMPERATURE',
                    value: 85.5,
                    unit: '°C',
                },
            });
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

        it('should detect anomalies and include in response', async () => {
            const reading = {
                id: 'reading-1',
                partId: 'part-1',
                sensorType: 'TEMPERATURE',
                value: 150.0,
                unit: '°C',
            };

            mockSensorService.createSensorReading.mockResolvedValue({
                reading,
                alerts: [{ severity: 'CRITICAL', message: 'High temperature detected' }],
                anomalyResult: { isAnomaly: true, score: 0.9 },
            });

            const req = createMockReq({
                body: {
                    partId: 'part-1',
                    sensorType: 'TEMPERATURE',
                    value: 150.0,
                    unit: '°C',
                },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data.anomalyDetected).toBe(true);
            expect(res.body.data.anomalyResult.isAnomaly).toBe(true);
        });

        it('should return 500 on service error', async () => {
            mockSensorService.createSensorReading.mockRejectedValue(new Error('Service Error'));

            const req = createMockReq({
                body: {
                    partId: 'part-1',
                    sensorType: 'TEMPERATURE',
                    value: 85.5,
                    unit: '°C',
                },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
        });
    });

    // ==========================================
    // GET /sensor-readings/:partId/history Tests
    // ==========================================
    describe('GET /sensor-readings/:partId/history', () => {
        const handler = getHandler('get', '/sensor-readings/:partId/history');

        it('should get sensor history for part', async () => {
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
                query: { sensorType: 'VIBRATION' },
            });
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

    // ==========================================
    // GET /sensor-readings/:partId/stats Tests
    // ==========================================
    describe('GET /sensor-readings/:partId/stats', () => {
        const handler = getHandler('get', '/sensor-readings/:partId/stats');

        it('should get sensor statistics', async () => {
            const stats = {
                count: 100,
                avg: 85.5,
                min: 75.0,
                max: 95.0,
                stdDev: 5.2,
            };

            mockSensorService.getSensorStats.mockResolvedValue(stats);

            const req = createMockReq({
                params: { partId: 'part-1' },
                query: { sensorType: 'TEMPERATURE', period: '24h' },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data.stats).toEqual(stats);
            expect(res.body.data.period).toBe('24h');
        });
    });

    // ==========================================
    // POST /sensor-thresholds Tests
    // ==========================================
    describe('POST /sensor-thresholds', () => {
        const handler = getHandler('post', '/sensor-thresholds');

        it('should create threshold', async () => {
            const threshold = {
                id: 'threshold-1',
                partId: 'part-1',
                sensorType: 'TEMPERATURE',
                minValue: 20,
                maxValue: 100,
                warningThreshold: 90,
                criticalThreshold: 95,
            };

            mockSensorService.setThreshold.mockResolvedValue(threshold);

            const req = createMockReq({
                body: {
                    partId: 'part-1',
                    sensorType: 'TEMPERATURE',
                    minValue: 20,
                    maxValue: 100,
                    warningThreshold: 90,
                    criticalThreshold: 95,
                },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data.id).toBe('threshold-1');
        });
    });

    // ==========================================
    // PUT /sensor-thresholds/:id Tests
    // ==========================================
    describe('PUT /sensor-thresholds/:id', () => {
        const handler = getHandler('put', '/sensor-thresholds/:id');

        it('should update threshold', async () => {
            mockPrisma.sensorThreshold.findFirst.mockResolvedValue({ id: 'threshold-1' });
            mockPrisma.sensorThreshold.update.mockResolvedValue({
                id: 'threshold-1',
                warningThreshold: 85,
                criticalThreshold: 90,
            });

            const req = createMockReq({
                params: { id: 'threshold-1' },
                body: { warningThreshold: 85, criticalThreshold: 90 },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.sensorThreshold.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'threshold-1' },
                    data: expect.objectContaining({
                        warningThreshold: 85,
                        criticalThreshold: 90,
                    }),
                })
            );
        });

        it('should return 404 for non-existent threshold', async () => {
            mockPrisma.sensorThreshold.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                params: { id: 'non-existent' },
                body: { warningThreshold: 85 },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error.message).toContain('Threshold not found');
        });
    });

    // ==========================================
    // GET /sensor-thresholds/:partId Tests
    // ==========================================
    describe('GET /sensor-thresholds/:partId', () => {
        const handler = getHandler('get', '/sensor-thresholds/:partId');

        it('should get thresholds for part', async () => {
            const thresholds = [
                { id: 't1', sensorType: 'TEMPERATURE', maxValue: 100 },
                { id: 't2', sensorType: 'VIBRATION', maxValue: 50 },
            ];

            mockSensorService.getThresholds.mockResolvedValue(thresholds);

            const req = createMockReq({ params: { partId: 'part-1' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data.thresholds).toHaveLength(2);
        });
    });

    // ==========================================
    // POST /sensor-readings/bulk Tests
    // ==========================================
    describe('POST /sensor-readings/bulk', () => {
        const handler = getHandler('post', '/sensor-readings/bulk');

        it('should bulk import readings', async () => {
            const result = {
                successCount: 50,
                errorCount: 0,
                alertsGenerated: 2,
                errors: [],
            };

            mockSensorService.importSensorReadings.mockResolvedValue(result);

            const req = createMockReq({
                body: {
                    readings: Array(50).fill(null).map((_, i) => ({
                        partId: 'part-1',
                        sensorType: 'TEMPERATURE',
                        value: 80 + i,
                        unit: '°C',
                    })),
                },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data.successCount).toBe(50);
            expect(res.body.data.errorCount).toBe(0);
        });

        it('should handle partial import failures', async () => {
            const result = {
                successCount: 45,
                errorCount: 5,
                alertsGenerated: 1,
                errors: ['Error 1', 'Error 2', 'Error 3', 'Error 4', 'Error 5'],
            };

            mockSensorService.importSensorReadings.mockResolvedValue(result);

            const req = createMockReq({
                body: {
                    readings: Array(50).fill(null).map((_, i) => ({
                        partId: 'part-1',
                        sensorType: 'TEMPERATURE',
                        value: 80 + i,
                        unit: '°C',
                    })),
                },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data.successCount).toBe(45);
            expect(res.body.data.errorCount).toBe(5);
            expect(res.body.data.errors).toHaveLength(5);
        });
    });
});
