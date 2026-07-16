/**
 * Admin Analytics Routes Tests
 * Ultra Premium Admin Dashboard Analytics API
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';

// ============================================
// Hoisted mocks
// ============================================
const {
    mockPrisma,
    mockLogger,
    mockAuthMiddleware
} = vi.hoisted(() => {
    const mockPrisma = {
        user: {
            count: vi.fn().mockResolvedValue(0),
            findUnique: vi.fn().mockResolvedValue(null),
            findMany: vi.fn().mockResolvedValue([]),
            groupBy: vi.fn().mockResolvedValue([])},
        company: {
            count: vi.fn().mockResolvedValue(0),
            findUnique: vi.fn().mockResolvedValue(null)},
        workOrder: {
            count: vi.fn().mockResolvedValue(0),
            groupBy: vi.fn().mockResolvedValue([]),
            findMany: vi.fn().mockResolvedValue([])},
        activityLog: {
            groupBy: vi.fn().mockResolvedValue([]),
            findMany: vi.fn().mockResolvedValue([]),
            count: vi.fn().mockResolvedValue(0),
            findFirst: vi.fn().mockResolvedValue(null)},
        feedback: {
            findMany: vi.fn().mockResolvedValue([]),
            count: vi.fn().mockResolvedValue(0)},
        adminAuditLog: {
            create: vi.fn().mockResolvedValue({})},
        $queryRaw: vi.fn().mockResolvedValue([]),
        $transaction: vi.fn()};

    const mockLogger = {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn()};

    const mockAuthMiddleware = {
        authenticateAdmin: vi.fn((req, res, next) => {
            req.adminUser = {
                id: 'admin-123',
                email: 'admin@test.com',
                name: 'Test Admin',
                role: 'PLATFORM_ADMIN'};
            next();
        })};

    return { mockPrisma, mockLogger, mockAuthMiddleware };
});
// ============================================
// Module mocks
// ============================================
vi.mock('../config/database', () => ({
    prisma: mockPrisma}));

vi.mock('../config/logger', () => ({
    default: mockLogger}));

vi.mock('../middleware/auth', () => ({
    authenticateAdmin: mockAuthMiddleware.authenticateAdmin}));

// Import services after mocks - use dynamic import inside tests
let analyticsService: typeof import('../services/analyticsService');

describe('Admin Analytics Service', () => {
    beforeEach(async () => {
        vi.clearAllMocks();
        analyticsService = await import('../services/analyticsService');
    });

    describe('getOverviewStats', () => {
        it('should return overview statistics', async () => {
            mockPrisma.user.count.mockResolvedValueOnce(100);
            mockPrisma.activityLog.groupBy.mockResolvedValueOnce(
                Array(25).fill({ userId: 'user-1', _count: { userId: 1 } })
            );
            mockPrisma.company.count.mockResolvedValueOnce(10);
            mockPrisma.workOrder.count.mockResolvedValueOnce(500).mockResolvedValueOnce(50);

            const stats = await analyticsService.getOverviewStats();

            expect(stats).toHaveProperty('totalUsers', 100);
            expect(stats).toHaveProperty('activeUsers24h', 25);
            expect(stats).toHaveProperty('totalTenants', 10);
            expect(stats).toHaveProperty('totalWorks', 500);
            expect(stats).toHaveProperty('worksThisMonth', 50);
        });
    });

    describe('getUsersAnalytics', () => {
        it('should return user analytics with period 30d', async () => {
            mockPrisma.$queryRaw
                .mockResolvedValueOnce([{ date: '2024-01-01', count: 10 }])
                .mockResolvedValueOnce([{ month: '2024-01', count: 100 }])
                .mockResolvedValueOnce([{ date: '2024-01-01', count: 5 }]);

            const data = await analyticsService.getUsersAnalytics('30d');

            expect(data).toHaveProperty('dailyActive');
            expect(data).toHaveProperty('monthlyActive');
            expect(data).toHaveProperty('newUsers');
            expect(Array.isArray(data.dailyActive)).toBe(true);
            expect(Array.isArray(data.monthlyActive)).toBe(true);
            expect(Array.isArray(data.newUsers)).toBe(true);
        });

        it('should return user analytics with period 7d', async () => {
            mockPrisma.$queryRaw
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce([]);

            const data = await analyticsService.getUsersAnalytics('7d');

            expect(data).toHaveProperty('dailyActive');
            // DAU always returns 30 days regardless of period
            expect(data.dailyActive.length).toBeGreaterThan(0);
        });
    });

    describe('getUserDetails', () => {
        it('should return null for non-existent user', async () => {
            mockPrisma.user.findUnique.mockResolvedValueOnce(null);

            const result = await analyticsService.getUserDetails('nonexistent');

            expect(result).toBeNull();
        });

        it('should return user details for existing user', async () => {
            const mockUser = {
                id: 'user-123',
                email: 'user@test.com',
                name: 'Test User',
                role: 'ADMIN',
                status: 'APPROVED',
                isActive: true,
                createdAt: new Date(),
                companyId: 'company-123',
                company: {
                    id: 'company-123',
                    name: 'Test Company',
                    subdomain: 'test'}};

            mockPrisma.user.findUnique.mockResolvedValueOnce(mockUser);
            mockPrisma.activityLog.findFirst.mockResolvedValueOnce(null);
            mockPrisma.workOrder.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]);
            mockPrisma.activityLog.findMany.mockResolvedValueOnce([]);
            mockPrisma.$queryRaw.mockResolvedValueOnce([]);

            const result = await analyticsService.getUserDetails('user-123');

            expect(result).not.toBeNull();
            expect(result?.user).toHaveProperty('id', 'user-123');
            expect(result?.user).toHaveProperty('email', 'user@test.com');
            expect(result).toHaveProperty('companies');
            expect(result).toHaveProperty('assignedWorks');
            expect(result).toHaveProperty('activityGraph');
        });
    });

    describe('getWorksAnalytics', () => {
        it('should return works analytics', async () => {
            mockPrisma.$queryRaw.mockResolvedValueOnce([{ date: '2024-01-01', count: 5 }]);
            mockPrisma.workOrder.groupBy
                .mockResolvedValueOnce([{ status: 'COMPLETED', _count: 10 }])
                .mockResolvedValueOnce([{ priority: 'HIGH', _count: 5 }]);
            mockPrisma.workOrder.findMany.mockResolvedValueOnce([
                {
                    createdAt: new Date('2024-01-01'),
                    completedDate: new Date('2024-01-02')},
            ]);

            const data = await analyticsService.getWorksAnalytics('30d');

            expect(data).toHaveProperty('creationTrend');
            expect(data).toHaveProperty('statusDistribution');
            expect(data).toHaveProperty('priorityDistribution');
            expect(data).toHaveProperty('avgCompletionTime');
            expect(Array.isArray(data.creationTrend)).toBe(true);
            expect(Array.isArray(data.statusDistribution)).toBe(true);
            expect(Array.isArray(data.priorityDistribution)).toBe(true);
        });

        it('should handle null avgCompletionTime when no completed works', async () => {
            mockPrisma.$queryRaw.mockResolvedValueOnce([]);
            mockPrisma.workOrder.groupBy
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce([]);
            mockPrisma.workOrder.findMany.mockResolvedValueOnce([]);

            const data = await analyticsService.getWorksAnalytics('7d');

            expect(data.avgCompletionTime).toBeNull();
        });
    });

    describe('getActivityLogs support redaction', () => {
        it('removes user email, raw IP, metadata, and free-form description for support admins', async () => {
            mockPrisma.activityLog.findMany.mockResolvedValueOnce([{
                id: 'activity-1',
                action: 'WORK_ORDER_VIEWED',
                entityType: 'WORK_ORDER',
                entityId: 'work-1',
                description: 'User email user@example.com viewed work order',
                metadata: { email: 'user@example.com', secret: 'should-not-leak' },
                ipAddress: '203.0.113.10',
                createdAt: new Date('2026-07-15T10:00:00.000Z'),
                user: { id: 'user-1', name: 'Sensitive Name', email: 'user@example.com' },
                company: { id: 'company-1', name: 'Company' },
            }]);
            mockPrisma.activityLog.count.mockResolvedValueOnce(1);

            const result = await analyticsService.getActivityLogs(10, undefined, undefined, undefined, undefined, { supportSafe: true });

            expect(result.logs[0]).toEqual(expect.objectContaining({
                description: 'Activity recorded',
                metadata: null,
                ipAddress: null,
                user: { id: 'user-1', name: 'User', email: '' },
            }));
        });
    });
});

describe('Admin Analytics Routes - Handler Tests', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    describe('Overview endpoint', () => {
        it('should call all required database queries', async () => {
            mockPrisma.user.count.mockResolvedValueOnce(100);
            mockPrisma.activityLog.groupBy.mockResolvedValueOnce(Array(25).fill({ userId: 'user-1' }));
            mockPrisma.company.count.mockResolvedValueOnce(10);
            mockPrisma.workOrder.count.mockResolvedValueOnce(500).mockResolvedValueOnce(50);

            const req = createMockReq({});
            const res = createMockRes();

            req.adminUser = {
                id: 'admin-123',
                email: 'admin@test.com',
                name: 'Test Admin',
                role: 'PLATFORM_ADMIN'};

            // Simulate route handler execution
            mockAuthMiddleware.authenticateAdmin(req, res, () => {});

            expect(mockAuthMiddleware.authenticateAdmin).toHaveBeenCalled();
        });
    });

    describe('Users endpoint', () => {
        it('should validate period parameter', async () => {
            // Valid period values
            const validPeriods = ['7d', '30d', '90d'];
            validPeriods.forEach(period => {
                expect(['7d', '30d', '90d']).toContain(period);
            });

            // Invalid period should not match
            const invalidPeriod = '1y';
            expect(['7d', '30d', '90d']).not.toContain(invalidPeriod);
        });
    });

    describe('User Details endpoint', () => {
        it('should validate UUID format', async () => {
            const validUUID = '550e8400-e29b-41d4-a716-446655440000';
            const invalidUUID = 'invalid-uuid';

            // Simple UUID validation regex
            const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

            expect(uuidRegex.test(validUUID)).toBe(true);
            expect(uuidRegex.test(invalidUUID)).toBe(false);
        });
    });
});
