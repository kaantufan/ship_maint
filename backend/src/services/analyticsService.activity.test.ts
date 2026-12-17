import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = { userId: string | null; action: string; outcome: string | null; createdAt: Date };

/** Evaluates the Prisma where shapes these queries use, so a failure row is actually filtered, not just asserted on. */
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
    return Object.entries(where).every(([key, condition]) => {
        if (key === 'AND') return (condition as Record<string, unknown>[]).every((part) => matches(row, part));
        if (key === 'OR') return (condition as Record<string, unknown>[]).some((part) => matches(row, part));
        const value = row[key];
        if (condition === null || typeof condition !== 'object' || condition instanceof Date) return value === condition;
        const ops = condition as { not?: unknown; gte?: Date; in?: unknown[] };
        if ('not' in ops && (value === null || value === ops.not)) return false;
        if (ops.gte && !(value instanceof Date && value >= ops.gte)) return false;
        if (ops.in && !ops.in.includes(value)) return false;
        return true;
    });
}

const db = vi.hoisted(() => ({
    rows: [] as Row[],
    user: { findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    company: { findUnique: vi.fn(), count: vi.fn() },
    workOrder: { findMany: vi.fn(), count: vi.fn(), groupBy: vi.fn() },
    activityLog: { findFirst: vi.fn(), findMany: vi.fn(), groupBy: vi.fn(), count: vi.fn() },
    $queryRaw: vi.fn(),
}));
vi.mock('../config/database', () => ({ prisma: db }));

import { getActivityLogs, getCompanyUsersAnalytics, getOverviewStats, getUserDetails, getUsersAnalytics } from './analyticsService';

const success = new Date(Date.now() - 60 * 60 * 1000);
const failure = new Date(Date.now() - 60 * 1000);

describe('analytics reads a failed sign-in as no activity', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        db.rows = [
            { userId: 'user-1', action: 'LOGIN', outcome: 'SUCCESS', createdAt: success },
            { userId: 'user-1', action: 'LOGIN', outcome: 'FAILURE', createdAt: failure },
            // Only a stranger's wrong password touched user-2 today.
            { userId: 'user-2', action: 'LOGIN', outcome: 'FAILURE', createdAt: failure },
            { userId: null, action: 'UPDATE', outcome: 'SUCCESS', createdAt: failure },
        ];
        const filtered = ({ where }: { where: Record<string, unknown> }) => db.rows
            .filter((row) => matches(row, where))
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        const byUser = (args: { where: Record<string, unknown> }) => {
            const groups = new Map<string | null, Date>();
            for (const row of filtered(args)) if (!groups.has(row.userId)) groups.set(row.userId, row.createdAt);
            return [...groups].map(([userId, createdAt]) => ({ userId, _count: 1, _max: { createdAt } }));
        };
        db.activityLog.findFirst.mockImplementation(async (args) => filtered(args)[0] ?? null);
        db.activityLog.findMany.mockImplementation(async (args) => filtered(args));
        db.activityLog.groupBy.mockImplementation(async (args) => byUser(args));
        db.user.findUnique.mockResolvedValue({ id: 'user-1', company: { id: 'company-1', name: 'Co' } });
        db.user.findMany.mockResolvedValue([{ id: 'user-1' }, { id: 'user-2' }]);
        db.company.findUnique.mockResolvedValue({ id: 'company-1', name: 'Co' });
        db.workOrder.findMany.mockResolvedValue([]);
        db.workOrder.groupBy.mockResolvedValue([]);
        db.user.count.mockResolvedValue(2);
        db.company.count.mockResolvedValue(1);
        db.workOrder.count.mockResolvedValue(0);
        db.$queryRaw.mockResolvedValue([]);
    });

    it('reports the last successful sign-in, not a later failed one', async () => {
        const details = await getUserDetails('user-1');
        expect(details?.user.lastLoginAt).toEqual(success);
        expect(details?.activityLogs).toHaveLength(1);
    });

    it('counts neither failed-only users nor actorless rows as active in the last 24 hours', async () => {
        expect((await getOverviewStats()).activeUsers24h).toBe(1);
    });

    it('takes last activity from rows where the user acted', async () => {
        const result = await getCompanyUsersAnalytics('company-1');
        const lastActivity = Object.fromEntries(result!.users.map((user) => [user.id, user.lastActivityAt]));
        expect(lastActivity['user-1']).toEqual(success);
        expect(lastActivity['user-2'] ?? null).toBeNull();
    });

    it('Y-6: still lists failed sign-ins, with their outcome, to an operator reading the log', async () => {
        db.activityLog.count.mockResolvedValue(3);
        const { logs } = await getActivityLogs(50, undefined, 'LOGIN');
        expect(logs.map((log) => [log.outcome, log.createdAt])).toEqual([
            ['FAILURE', failure], ['FAILURE', failure], ['SUCCESS', success],
        ]);
    });

    it('keeps failed sign-ins out of the daily and monthly active-user SQL', async () => {
        await getUsersAnalytics('30d');
        const sql = db.$queryRaw.mock.calls.slice(0, 2).map(([strings]) => (strings as string[]).join('?'));
        for (const statement of sql) expect(statement).toContain(`"outcome" IS DISTINCT FROM 'FAILURE'`);
    });
});
