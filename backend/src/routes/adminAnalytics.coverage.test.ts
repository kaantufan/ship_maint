import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    prisma: {
        adminAuditLog: { create: vi.fn() },
        $queryRawUnsafe: vi.fn(),
    },
    logger: {
        error: vi.fn(),
        warn: vi.fn(),
        info: vi.fn(),
        debug: vi.fn(),
    },
    analytics: {
        getOverviewStats: vi.fn(),
        getUsersAnalytics: vi.fn(),
        getUserDetails: vi.fn(),
        getWorksAnalytics: vi.fn(),
        getFeedbackAnalytics: vi.fn(),
        getActivityLogs: vi.fn(),
        getCompanyUsersAnalytics: vi.fn(),
    },
}));

vi.mock('../config/database', () => ({ prisma: mocks.prisma }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('../middleware/auth', () => ({
    authenticateAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../middleware/adminAuthorization', () => ({
    requireAdminPermission: () => (
        _req: unknown,
        _res: unknown,
        next: () => void,
    ) => next(),
}));
vi.mock('express-rate-limit', () => ({
    default: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../services/analyticsService', () => mocks.analytics);

import router from './adminAnalytics';

type TestResponse = {
    statusCode: number;
    body: unknown;
    headers: Record<string, string>;
    status: (code: number) => TestResponse;
    json: (body: unknown) => TestResponse;
    setHeader: (name: string, value: string) => TestResponse;
};

function response(): TestResponse {
    return {
        statusCode: 200,
        body: undefined,
        headers: {},
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        },
        setHeader(name, value) {
            this.headers[name] = value;
            return this;
        },
    };
}

function request(overrides: Record<string, unknown> = {}) {
    return {
        query: {},
        params: {},
        ip: '127.0.0.1',
        adminUser: {
            id: 'admin-1',
            email: 'admin@example.test',
            name: 'Platform Admin',
            role: 'PLATFORM_ADMIN',
        },
        ...overrides,
    };
}

function handler(path: string) {
    const layer = (router as unknown as {
        stack: Array<{
            route?: {
                path: string;
                methods: Record<string, boolean>;
                stack: Array<{ handle: (...args: unknown[]) => unknown }>;
            };
        }>;
    }).stack.find((entry) => (
        entry.route?.path === path && entry.route.methods.get
    ));
    if (!layer?.route) throw new Error(`GET ${path} route not found`);
    return layer.route.stack.at(-1)!.handle;
}

async function call(path: string, req = request(), res = response()) {
    await handler(path)(req, res);
    return res;
}

describe('admin analytics route branch coverage', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.prisma.adminAuditLog.create.mockResolvedValue({ id: 'audit-1' });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('returns overview data and keeps audit persistence best-effort', async () => {
        mocks.analytics.getOverviewStats.mockResolvedValue({ totalUsers: 5 });
        mocks.prisma.adminAuditLog.create.mockRejectedValueOnce(new Error('audit down'));

        const res = await call('/overview');

        expect(res.body).toEqual({ data: { totalUsers: 5 } });
        expect(mocks.logger.error).toHaveBeenCalledWith(
            'Failed to log admin analytics access',
            expect.objectContaining({
                error: expect.any(Error),
                action: 'ANALYTICS_OVERVIEW',
            }),
        );
    });

    it.each([
        ['/overview', 'getOverviewStats', 'Failed to load analytics overview'],
        ['/users', 'getUsersAnalytics', 'Failed to load user analytics'],
        ['/works', 'getWorksAnalytics', 'Failed to load works analytics'],
        ['/feedback', 'getFeedbackAnalytics', 'Failed to load feedback analytics'],
        ['/activity-logs', 'getActivityLogs', 'Failed to load activity logs'],
        ['/companies/:id/users', 'getCompanyUsersAnalytics', 'Failed to load company users analytics'],
    ] as const)('maps %s service failures to the canonical analytics error', async (
        path,
        service,
        message,
    ) => {
        mocks.analytics[service].mockRejectedValueOnce(new Error('service down'));
        const req = request({
            params: { id: '550e8400-e29b-41d4-a716-446655440000' },
        });

        const res = await call(path, req);

        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: {
                code: 'ANALYTICS_ERROR',
                message,
            },
        });
    });

    it('uses default and explicit periods for user and work analytics', async () => {
        mocks.analytics.getUsersAnalytics.mockResolvedValue({ users: [] });
        mocks.analytics.getWorksAnalytics.mockResolvedValue({ works: [] });

        await call('/users');
        await call('/users', request({ query: { period: '7d' } }));
        await call('/works');
        await call('/works', request({ query: { period: '90d' } }));

        expect(mocks.analytics.getUsersAnalytics).toHaveBeenNthCalledWith(1, '30d');
        expect(mocks.analytics.getUsersAnalytics).toHaveBeenNthCalledWith(2, '7d');
        expect(mocks.analytics.getWorksAnalytics).toHaveBeenNthCalledWith(1, '30d');
        expect(mocks.analytics.getWorksAnalytics).toHaveBeenNthCalledWith(2, '90d');
        expect(mocks.prisma.adminAuditLog.create).toHaveBeenCalledTimes(4);
    });

    it('returns user detail not-found and successful projections', async () => {
        const req = request({
            params: { id: '550e8400-e29b-41d4-a716-446655440000' },
        });
        mocks.analytics.getUserDetails.mockResolvedValueOnce(null);

        let res = await call('/users/:id/details', req);
        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({
            error: { code: 'USER_NOT_FOUND', message: 'User not found' },
        });

        mocks.analytics.getUserDetails.mockResolvedValueOnce({
            user: { email: 'crew@example.test' },
        });
        res = await call('/users/:id/details', req);
        expect(res.body).toEqual({
            data: { user: { email: 'crew@example.test' } },
        });
        expect(mocks.prisma.adminAuditLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                action: 'ANALYTICS_USER_DETAILS',
                metadata: {
                    userId: '550e8400-e29b-41d4-a716-446655440000',
                    userEmail: 'crew@example.test',
                },
            }),
        });
    });

    it('bounds feedback pagination and records result totals', async () => {
        mocks.analytics.getFeedbackAnalytics.mockResolvedValue({
            totalCount: 42,
            items: [],
        });

        await call('/feedback', request({
            query: { page: '-20', limit: '1000' },
        }));
        await call('/feedback');

        expect(mocks.analytics.getFeedbackAnalytics).toHaveBeenNthCalledWith(1, 1, 100);
        expect(mocks.analytics.getFeedbackAnalytics).toHaveBeenNthCalledWith(2, 1, 50);
        expect(mocks.prisma.adminAuditLog.create).toHaveBeenLastCalledWith({
            data: expect.objectContaining({
                metadata: { page: 1, limit: 50, totalCount: 42 },
            }),
        });
    });

    it('projects full activity filters, support-safe mode, and deprecation headers', async () => {
        mocks.analytics.getActivityLogs.mockResolvedValue({ logs: [] });
        const startDate = '2026-07-01T00:00:00.000Z';
        const endDate = '2026-07-30T00:00:00.000Z';
        const req = request({
            query: {
                limit: '500',
                userId: '550e8400-e29b-41d4-a716-446655440000',
                action: 'WORK_ORDER_COMPLETED',
                startDate,
                endDate,
            },
            adminUser: {
                id: 'support-1',
                email: 'support@example.test',
                name: 'Support',
                role: 'PLATFORM_SUPPORT',
            },
        });

        const res = await call('/activity-logs', req);

        expect(mocks.analytics.getActivityLogs).toHaveBeenCalledWith(
            100,
            '550e8400-e29b-41d4-a716-446655440000',
            'WORK_ORDER_COMPLETED',
            new Date(startDate),
            new Date(endDate),
            { supportSafe: true },
        );
        expect(res.headers).toEqual({
            Deprecation: 'true',
            Link: '</api/admin/activity>; rel="successor-version"',
        });

        await call('/activity-logs');
        expect(mocks.analytics.getActivityLogs).toHaveBeenLastCalledWith(
            100,
            undefined,
            undefined,
            undefined,
            undefined,
            { supportSafe: false },
        );
    });

    it('returns company not-found and company user analytics', async () => {
        const req = request({
            params: { id: '550e8400-e29b-41d4-a716-446655440000' },
        });
        mocks.analytics.getCompanyUsersAnalytics.mockResolvedValueOnce(null);

        let res = await call('/companies/:id/users', req);
        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({
            error: { code: 'COMPANY_NOT_FOUND', message: 'Company not found' },
        });

        mocks.analytics.getCompanyUsersAnalytics.mockResolvedValueOnce({
            companyName: 'Neryth Fleet',
            totalUsers: 3,
        });
        res = await call('/companies/:id/users', req);
        expect(res.body).toEqual({
            data: { companyName: 'Neryth Fleet', totalUsers: 3 },
        });
    });

    it.each([
        ['7d', 7],
        ['90d', 90],
        [undefined, 30],
    ] as const)('densifies %s AI usage analytics across %s days', async (
        period,
        days,
    ) => {
        vi.spyOn(Date, 'now').mockReturnValue(new Date('2026-07-30T12:00:00.000Z').getTime());
        const trendDay = new Date('2026-07-30T00:00:00.000Z');
        mocks.prisma.$queryRawUnsafe
            .mockResolvedValueOnce([{
                model: 'gpt-test',
                provider: 'openai',
                calls: '2',
                total_tokens: '100',
                cost_usd: '0.25',
            }])
            .mockResolvedValueOnce([{
                chatbot_type: null,
                calls: '2',
                cost_usd: '0.25',
            }])
            .mockResolvedValueOnce([{
                day: trendDay,
                tokens: '100',
                cost: '0.25',
            }])
            .mockResolvedValueOnce([{
                calls: '2',
                tokens: '100',
                cost: '0.25',
                success_rate: '50',
                avg_ms: '1500',
            }]);
        const query = period ? { period } : {};

        const res = await call('/ai-usage', request({ query }));
        const body = res.body as {
            data: {
                period: string;
                totals: { avgDurationMs: number | null };
                byChatbot: Array<{ chatbot: string }>;
                dailyTrend: unknown[];
            };
        };

        expect(body.data.period).toBe(period ?? '30d');
        expect(body.data.dailyTrend).toHaveLength(days);
        expect(body.data.byChatbot[0].chatbot).toBe('unknown');
        expect(body.data.totals.avgDurationMs).toBe(1500);
    });

    it('uses zero AI usage totals and named chatbot labels when rows are absent', async () => {
        mocks.prisma.$queryRawUnsafe
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([{
                chatbot_type: 'HELP',
                calls: 1,
                cost_usd: 0,
            }])
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([]);

        const res = await call('/ai-usage');
        const body = res.body as {
            data: {
                totals: { calls: number; avgDurationMs: number | null };
                byChatbot: Array<{ chatbot: string }>;
            };
        };
        expect(body.data.totals).toEqual(expect.objectContaining({
            calls: 0,
            avgDurationMs: null,
        }));
        expect(body.data.byChatbot[0].chatbot).toBe('HELP');
    });

    it('maps AI usage query failures to a canonical internal error', async () => {
        mocks.prisma.$queryRawUnsafe.mockRejectedValue(new Error('warehouse down'));

        const res = await call('/ai-usage');

        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            success: false,
            error: {
                code: 'INTERNAL_ERROR',
                message: 'Failed to load AI usage',
            },
        });
    });

    it.each([
        [10, 'healthy', 'ok'],
        [200, 'degraded', 'ok'],
        [600, 'unhealthy', 'slow'],
    ] as const)('classifies %sms database latency as %s', async (
        latency,
        status,
        databaseStatus,
    ) => {
        vi.spyOn(Date, 'now')
            .mockReturnValueOnce(1000)
            .mockReturnValueOnce(1000 + latency);
        vi.spyOn(process, 'memoryUsage').mockReturnValue({
            rss: 50 * 1024 * 1024,
            heapTotal: 30 * 1024 * 1024,
            heapUsed: 20 * 1024 * 1024,
            external: 0,
            arrayBuffers: 0,
        });
        vi.spyOn(process, 'uptime').mockReturnValue(12.6);
        mocks.prisma.$queryRawUnsafe
            .mockResolvedValueOnce([{ ok: 1 }])
            .mockResolvedValueOnce([{
                companies: '2',
                users: '3',
                work_orders: '4',
                embeddings: '5',
                ai_logs_24h: '6',
            }])
            .mockResolvedValueOnce([{
                failed_24h: '7',
                locked_now: '8',
            }]);

        const res = await call('/system-health');
        const body = res.body as {
            data: {
                status: string;
                checks: {
                    database: { status: string; latencyMs: number };
                    process: { uptimeSec: number };
                };
            };
        };

        expect(body.data.status).toBe(status);
        expect(body.data.checks.database).toEqual({
            status: databaseStatus,
            latencyMs: latency,
        });
        expect(body.data.checks.process.uptimeSec).toBe(13);
    });

    it('fails safe on the optional security aggregate and defaults missing values', async () => {
        vi.spyOn(Date, 'now')
            .mockReturnValueOnce(1000)
            .mockReturnValueOnce(1010);
        mocks.prisma.$queryRawUnsafe
            .mockResolvedValueOnce([{ ok: 1 }])
            .mockResolvedValueOnce([{
                companies: 0,
                users: 0,
                work_orders: 0,
                embeddings: 0,
                ai_logs_24h: 0,
            }])
            .mockRejectedValueOnce(new Error('login_attempts unavailable'));

        const res = await call('/system-health');
        const body = res.body as {
            data: {
                checks: {
                    security: {
                        failedLogins24h: number;
                        accountsLockedNow: number;
                    };
                };
            };
        };
        expect(body.data.checks.security).toEqual({
            failedLogins24h: 0,
            accountsLockedNow: 0,
        });
    });

    it('maps required system health query failures to a canonical internal error', async () => {
        mocks.prisma.$queryRawUnsafe.mockRejectedValueOnce(new Error('database down'));

        const res = await call('/system-health');

        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            success: false,
            error: {
                code: 'INTERNAL_ERROR',
                message: 'Failed to load system health',
            },
        });
    });
});
