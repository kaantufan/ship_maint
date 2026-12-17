import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    prisma: {
        errorTrackingLog: { count: vi.fn() },
        aiCostLog: { count: vi.fn() },
        systemStatusEntry: { findMany: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
        $transaction: vi.fn(),
    },
}));
vi.mock('../config/database', () => ({ prisma: mocks.prisma }));

import {
    collectAi, collectAppErrors, ingestReport, markSeen, Observation, parseMonitorLines, planUpdates, readStatus,
} from './systemStatusService';

const T = '[2026-12-17 13:00:00]';
const OK = '\u2705';
const BAD = '\u274C';
const WARN = '\u26A0\uFE0F ';
const INFO = '\u2139\uFE0F ';
const line = (icon: string, text: string) => `${T} ${icon} ${text}`;

describe('parseMonitorLines', () => {
    // [log line, expected key, expected part, expected level]
    const table: Array<[string, string, string, string]> = [
        [line(OK, 'API health: OK (HTTP 200)'), 'host-access', 'api', 'OK'],
        [line(BAD, 'API health: FAILED (HTTP 502, type=missing, invalid body)'), 'host-access', 'api', 'FAIL'],
        [line(OK, 'Frontend shell and entry asset: OK'), 'host-access', 'frontend', 'OK'],
        [line(BAD, 'Frontend asset: FAILED (HTTP 404, type=missing)'), 'host-access', 'frontend', 'FAIL'],
        [line(BAD, 'Landing tr: FAILED (HTTP 500, type=missing)'), 'host-access', 'landing', 'FAIL'],
        [line(OK, 'Landing TR/EN, security contact, cache policy, legal routes, and 404/405 security headers: OK'), 'host-access', 'landing', 'OK'],
        [line(OK, 'Service worker cache policy: OK (CF=not-present)'), 'host-access', 'serviceWorker', 'OK'],
        [line(OK, 'worker: state=running, health=healthy'), 'host-containers', 'worker', 'OK'],
        [line(BAD, 'db: state=exited, health=n/a'), 'host-containers', 'db', 'FAIL'],
        [line(OK, 'frontend: state=running, health=n/a'), 'host-containers', 'frontend', 'OK'],
        [line(OK, 'clamav: state=running, health=healthy'), 'host-scanner', 'container', 'OK'],
        [line(BAD, 'ClamAV: signatures are stale (400000s)'), 'host-scanner', 'signatures', 'FAIL'],
        [line(OK, 'Disk usage: 41%'), 'host-resources', 'disk', 'OK'],
        [line(WARN, 'Available memory: 18% (WARNING)'), 'host-resources', 'memory', 'WARN'],
        [line(BAD, 'Disk usage: 93% (CRITICAL)'), 'host-resources', 'disk', 'FAIL'],
        [line(OK, 'TLS: certificate validity window is healthy'), 'host-tls', 'tls', 'OK'],
        [line(BAD, 'Queue email: waiting=300, failed=0'), 'host-queues', 'bullmq', 'FAIL'],
        [line(BAD, 'Job scheduler: pg-boss job history unavailable'), 'host-queues', 'scheduler', 'FAIL'],
        [line(BAD, 'E-mail delivery: 3 e-mail(s) of the last 24 hours not delivered (dead-lettered)'), 'host-email', 'outbox', 'FAIL'],
        [line(BAD, 'SendGrid monitor: missing, stale, or not ready'), 'host-email', 'provider', 'FAIL'],
        [line(OK, 'Release identity: exact SHA and container image digests match'), 'host-release', 'release', 'OK'],
        [line(OK, 'Scheduled backup: fresh (100s)'), 'host-backup', 'dump', 'OK'],
        [line(BAD, 'WAL archive: stale (9000s)'), 'host-backup', 'wal', 'FAIL'],
        [line(BAD, 'Owner-Mac off-site backup: committed recovery marker missing'), 'host-backup', 'offsite', 'FAIL'],
        [line(OK, 'Local PITR rotation: ok'), 'host-backup', 'pitr', 'OK'],
        [line(BAD, 'Sentry probe: failed'), 'host-external', 'sentry', 'FAIL'],
        [line(BAD, 'Independent uptime: heartbeat failed'), 'host-external', 'uptime', 'FAIL'],
        [line(WARN, 'Independent uptime handoff failed'), 'host-external', 'uptime', 'WARN'],
        [line(BAD, 'Alert delivery: no local mail transport is installed'), 'host-external', 'alertMail', 'FAIL'],
        [line(BAD, 'Monitor configuration: QUEUE_FAILED_MAX must be a positive integer'), 'host-other', 'config', 'FAIL'],
        [line(BAD, 'Some brand new check: broke'), 'host-other', 'unmapped', 'FAIL'],
    ];

    it.each(table)('%s', (text, key, part, level) => {
        const observed = parseMonitorLines([text]);
        expect([...observed.keys()]).toEqual([key]);
        expect(observed.get(key)!.parts).toEqual({ [part]: level });
        expect(observed.get(key)!.level).toBe(level);
    });

    it('keeps the percentage of disk and memory as the only number', () => {
        const observed = parseMonitorLines([line(OK, 'Disk usage: 41%'), line(WARN, 'Available memory: 18% (WARNING)')]);
        expect(observed.get('host-resources')).toEqual({ level: 'WARN', parts: { disk: 'OK', memory: 'WARN' }, values: { disk: 41, memory: 18 } });
    });

    it('takes the worst line per part and per check, and never stores the line text', () => {
        const observed = parseMonitorLines([
            line(OK, 'Queue email: waiting=1, failed=0'),
            line(BAD, 'Queue secret-tenant@acme.test: waiting=999, failed=9'),
            line(OK, 'Job scheduler: every scheduled job ran within its window'),
        ]);
        expect(observed.get('host-queues')).toEqual({ level: 'FAIL', parts: { bullmq: 'FAIL', scheduler: 'OK' }, values: {} });
        expect(JSON.stringify([...observed])).not.toContain('acme');
    });

    it('ignores info lines, unknown warnings and successes, lines without the run format and the summary lines', () => {
        const observed = parseMonitorLines([
            line(INFO, 'Landing checks: skipped for rollback compatibility'),
            line(INFO, 'Sentry probe: optional probe not configured'),
            line(WARN, 'Something unknown: odd'),
            line(OK, 'Something unknown: fine'),
            line(WARN, '2 issue(s) detected!'),
            'APPLICATION_UP: public application checks passed',
            'not a log line',
            '',
        ]);
        expect(observed.size).toBe(0);
    });
});

describe('collectors', () => {
    const now = new Date('2026-12-17T13:00:00.000Z');
    beforeEach(() => vi.clearAllMocks());

    it.each([[0, 'OK'], [1, 'WARN'], [9, 'WARN'], [10, 'FAIL'], [250, 'FAIL']])('%i server errors in 15 minutes is %s', async (count, level) => {
        mocks.prisma.errorTrackingLog.count.mockResolvedValue(count);
        expect(await collectAppErrors(now)).toEqual({ level, parts: {}, values: { count15m: count } });
        // Same filter as the Error reports page (server rows only), over the last 15 minutes.
        expect(mocks.prisma.errorTrackingLog.count.mock.calls[0][0].where).toEqual({
            AND: [{ type: 'SERVER_ERROR', method: { not: null } }, { createdAt: { gte: new Date('2026-12-17T12:45:00.000Z') } }],
        });
    });

    it('warns about the AI provider only for 5+ calls with at least half failing', async () => {
        mocks.prisma.aiCostLog.count.mockResolvedValueOnce(4);
        expect((await collectAi(now)).level).toBe('OK');
        expect(mocks.prisma.aiCostLog.count).toHaveBeenCalledTimes(1);

        mocks.prisma.aiCostLog.count.mockResolvedValueOnce(10).mockResolvedValueOnce(5);
        expect(await collectAi(now)).toEqual({ level: 'WARN', parts: {}, values: { calls30m: 10, failed30m: 5 } });

        mocks.prisma.aiCostLog.count.mockResolvedValueOnce(10).mockResolvedValueOnce(4);
        expect((await collectAi(now)).level).toBe('OK');
    });
});

describe('planUpdates', () => {
    const t0 = new Date('2026-12-17T10:00:00.000Z');
    const minutes = (n: number) => new Date(t0.getTime() + n * 60_000);
    const hours = (n: number) => minutes(n * 60);
    const obs = (level: 'OK' | 'WARN' | 'FAIL'): Map<string, Observation> => new Map([['host-queues', { level, parts: { bullmq: level }, values: {} }]]);
    type Row = Parameters<typeof planUpdates>[0] extends Map<string, infer R> ? R : never;
    const row = (patch: Partial<Row>): Map<string, Row> => new Map([['host-queues', { status: 'OK', occurrences: 0, reopenCount: 0, resolvedAt: null, emailedAt: null, ...patch } as Row]]);

    it('creates an OK row for a check seen for the first time', () => {
        const { writes, newFailures } = planUpdates(new Map(), obs('OK'), t0);
        expect(writes).toHaveLength(1);
        expect(writes[0]).toMatchObject({ key: 'host-queues', create: true, data: { status: 'OK', lastOkAt: t0, lastCheckedAt: t0 } });
        expect(newFailures).toEqual([]);
    });

    it('opens an episode on the first failure and reports it as new exactly once', () => {
        const first = planUpdates(new Map(), obs('FAIL'), t0);
        expect(first.newFailures).toEqual(['host-queues']);
        expect(first.writes[0].data).toMatchObject({ status: 'FAIL', openedAt: t0, lastSeenAt: t0, occurrences: 1, seenAt: null, resolvedAt: null, emailedAt: t0, reopenCount: 0 });

        const second = planUpdates(row({ status: 'FAIL', occurrences: 1, emailedAt: t0 }), obs('FAIL'), minutes(5));
        expect(second.newFailures).toEqual([]);
        expect(second.writes[0]).toMatchObject({ create: false, data: { occurrences: 2, lastSeenAt: minutes(5), emailedAt: t0 } });
        expect(second.writes[0].data).not.toHaveProperty('seenAt');
    });

    it('does not mail a WARN, and mails the escalation to FAIL once and marks it unread again', () => {
        const warn = planUpdates(new Map(), obs('WARN'), t0);
        expect(warn.newFailures).toEqual([]);
        expect(warn.writes[0].data.emailedAt).toBeNull();

        const escalated = planUpdates(row({ status: 'WARN', occurrences: 3 }), obs('FAIL'), minutes(5));
        expect(escalated.newFailures).toEqual(['host-queues']);
        expect(escalated.writes[0].data).toMatchObject({ status: 'FAIL', seenAt: null, seenById: null, emailedAt: minutes(5), occurrences: 4 });
    });

    it('keeps a seen mark while the level does not rise', () => {
        const { writes } = planUpdates(row({ status: 'FAIL', occurrences: 2, emailedAt: t0 }), obs('WARN'), minutes(5));
        expect(writes[0].data).not.toHaveProperty('seenAt');
        expect(writes[0].data).toMatchObject({ status: 'WARN' });
    });

    it('resolves by itself when the check is OK again', () => {
        const { writes, newFailures } = planUpdates(row({ status: 'FAIL', occurrences: 4, emailedAt: t0 }), obs('OK'), minutes(10));
        expect(writes[0].data).toMatchObject({ status: 'OK', resolvedAt: minutes(10), lastOkAt: minutes(10) });
        expect(newFailures).toEqual([]);
    });

    it('does not touch resolvedAt for a check that stays OK', () => {
        const { writes } = planUpdates(row({ status: 'OK', resolvedAt: t0 }), obs('OK'), minutes(5));
        expect(writes[0].data).not.toHaveProperty('resolvedAt');
    });

    it('counts a reopening and does not mail a flapping check again within 24 hours of its resolution', () => {
        const flapped = planUpdates(row({ status: 'OK', occurrences: 3, reopenCount: 0, resolvedAt: t0, emailedAt: new Date(t0.getTime() - 3_600_000) }), obs('FAIL'), hours(2));
        expect(flapped.newFailures).toEqual([]);
        expect(flapped.writes[0].data).toMatchObject({ occurrences: 1, reopenCount: 1, seenAt: null, resolvedAt: null, emailedAt: new Date(t0.getTime() - 3_600_000) });
    });

    it('mails a reopened check again once the last resolution is 24 hours old', () => {
        const again = planUpdates(row({ status: 'OK', reopenCount: 1, resolvedAt: t0, emailedAt: new Date(t0.getTime() - 3_600_000) }), obs('FAIL'), hours(25));
        expect(again.newFailures).toEqual(['host-queues']);
        expect(again.writes[0].data).toMatchObject({ reopenCount: 2, emailedAt: hours(25) });
    });

    it('never mails the checks that are not mail candidates', () => {
        const external = new Map<string, Observation>([
            ['host-external', { level: 'FAIL', parts: { alertMail: 'FAIL' }, values: {} }],
            ['app-ai', { level: 'WARN', parts: {}, values: {} }],
            ['app-errors', { level: 'FAIL', parts: {}, values: { count15m: 40 } }],
        ]);
        const plan = planUpdates(new Map(), external, t0);
        expect(plan.newFailures).toEqual([]);
        // The episode's mail is not used up either: nothing was sent for it.
        expect(plan.writes.every((write) => write.data.emailedAt === null)).toBe(true);
    });

    it('ignores keys outside the registry', () => {
        const rogue = new Map<string, Observation>([['error-abc', { level: 'FAIL', parts: {}, values: {} }]]);
        expect(planUpdates(new Map(), rogue, t0).writes).toEqual([]);
    });
});

describe('ingestReport', () => {
    const now = new Date('2026-12-17T13:00:00.000Z');
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.prisma.errorTrackingLog.count.mockResolvedValue(0);
        mocks.prisma.aiCostLog.count.mockResolvedValue(0);
        mocks.prisma.systemStatusEntry.create.mockImplementation((args) => ({ op: 'create', args }));
        mocks.prisma.systemStatusEntry.update.mockImplementation((args) => ({ op: 'update', args }));
        mocks.prisma.$transaction.mockResolvedValue([]);
    });

    it('writes host rows and both app rows in one transaction and returns the new failures', async () => {
        mocks.prisma.systemStatusEntry.findMany.mockResolvedValue([
            { key: 'host-containers', status: 'OK', occurrences: 0, reopenCount: 0, resolvedAt: null, emailedAt: null },
        ]);
        const result = await ingestReport([line(BAD, 'worker: state=exited, health=n/a'), line(OK, 'API health: OK (HTTP 200)')], now);

        expect(result).toEqual({ stored: 4, newFailures: ['host-containers'] });
        const ops = mocks.prisma.$transaction.mock.calls[0][0] as Array<{ op: string; args: { where?: { key: string }; data: { key?: string; detail?: unknown } } }>;
        expect(ops.map((op) => `${op.op}:${op.args.where?.key ?? op.args.data.key}`).sort()).toEqual([
            'create:app-ai', 'create:app-errors', 'create:host-access', 'update:host-containers',
        ]);
        const containers = ops.find((op) => op.args.where?.key === 'host-containers')!;
        expect(containers.args.data.detail).toEqual({ parts: { worker: 'FAIL' }, values: {} });
    });

    it('stores nothing when a collector fails', async () => {
        mocks.prisma.errorTrackingLog.count.mockRejectedValue(new Error('db down'));
        await expect(ingestReport([line(OK, 'API health: OK (HTTP 200)')], now)).rejects.toThrow('db down');
        expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
    });
});

describe('readStatus and markSeen', () => {
    const now = new Date('2026-12-17T13:00:00.000Z');
    const fresh = new Date(now.getTime() - 60_000);
    const entry = (key: string, patch: Record<string, unknown> = {}) => ({
        key, status: 'OK', detail: { parts: {}, values: {} }, openedAt: null, lastSeenAt: null, lastOkAt: fresh, lastCheckedAt: fresh,
        occurrences: 0, reopenCount: 0, seenAt: null, seenById: 'admin-1', resolvedAt: null, emailedAt: null, ...patch,
    });
    beforeEach(() => vi.clearAllMocks());

    it('shows a check without a row as UNCHECKED, never as OK, and lists host-other only when it has a row', async () => {
        mocks.prisma.systemStatusEntry.findMany.mockResolvedValue([entry('host-access')]);
        const status = await readStatus(now);
        const byKey = Object.fromEntries(status.checks.map((check) => [check.key, check]));
        expect(byKey['host-access'].status).toBe('OK');
        expect(byKey['host-tls']).toMatchObject({ status: 'UNCHECKED', stale: true, lastCheckedAt: null });
        expect(byKey).not.toHaveProperty('host-other');
        expect(status.overall).toBe('WARN');
        expect(status.monitorStale).toBe(false);
    });

    it('is a failure when the monitor has not written for more than 15 minutes, or never', async () => {
        const old = new Date(now.getTime() - 16 * 60_000);
        mocks.prisma.systemStatusEntry.findMany.mockResolvedValue([entry('host-access', { lastCheckedAt: old })]);
        expect(await readStatus(now)).toMatchObject({ overall: 'FAIL', monitorStale: true, lastCheckedAt: old });

        mocks.prisma.systemStatusEntry.findMany.mockResolvedValue([]);
        expect(await readStatus(now)).toMatchObject({ overall: 'FAIL', monitorStale: true, lastCheckedAt: null, unseen: 0 });
    });

    it('counts unseen open entries, exposes no actor and keeps a resolved entry as OK', async () => {
        mocks.prisma.systemStatusEntry.findMany.mockResolvedValue([
            entry('host-access', { status: 'FAIL', seenAt: null }),
            entry('host-tls', { status: 'WARN', seenAt: fresh }),
            entry('host-queues', { status: 'WARN' }),
            entry('host-backup', { resolvedAt: fresh }),
            entry('host-other', { status: 'FAIL' }),
        ]);
        const status = await readStatus(now);
        expect(status.unseen).toBe(3);
        expect(status.overall).toBe('FAIL');
        expect(status.checks.find((check) => check.key === 'host-backup')).toMatchObject({ status: 'OK', resolvedAt: fresh });
        expect(JSON.stringify(status)).not.toContain('seenById');
        expect(JSON.stringify(status)).not.toContain('admin-1');
    });

    it('marks only open unseen entries, optionally limited to the given keys', async () => {
        mocks.prisma.systemStatusEntry.updateMany.mockResolvedValue({ count: 2 });
        expect(await markSeen(['host-tls'], 'admin-1', now)).toBe(2);
        expect(mocks.prisma.systemStatusEntry.updateMany).toHaveBeenCalledWith({
            where: { status: { not: 'OK' }, seenAt: null, key: { in: ['host-tls'] } },
            data: { seenAt: now, seenById: 'admin-1' },
        });
        await markSeen(undefined, 'admin-1', now);
        expect(mocks.prisma.systemStatusEntry.updateMany.mock.calls[1][0].where).toEqual({ status: { not: 'OK' }, seenAt: null });
    });
});
