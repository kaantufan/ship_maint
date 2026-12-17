/**
 * Platform "System status": one row per registry check (system_status_entries).
 * Written by the systemStatusReport CLI (monitor.sh run + two app collectors),
 * read and marked "seen" by routes/adminSystemStatus.ts. The table keeps the
 * current episode of each check only; there is no history and no free text.
 */
import { Prisma, SystemStatusEntry } from '@prisma/client';
import { prisma } from '../config/database';
import { SERVER_ERROR_WHERE } from './errorTrackingScope';
import {
    AI_FAILED_RATIO, AI_MIN_CALLS, AI_WINDOW_MS, APP_ERRORS_FAIL_AT, APP_ERRORS_WARN_AT, APP_ERRORS_WINDOW_MS,
    CHECKS, LINE_RULES, LineRule, MAIL_SUPPRESS_MS, STALE_AFTER_MS, UNMAPPED_RULE, StatusLevel,
} from './systemStatusRegistry';

export interface Observation {
    level: StatusLevel;
    parts: Record<string, StatusLevel>;
    values: Record<string, number>;
}

const RANK: Record<StatusLevel, number> = { OK: 0, WARN: 1, FAIL: 2 };
const worse = (a: StatusLevel, b: StatusLevel): StatusLevel => (RANK[b] > RANK[a] ? b : a);

// [2026-12-17 13:00:00] <icon>  <label>: <text>; the timestamp is ignored (the server clock is used).
const LINE = /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] (✅|❌|⚠️?|ℹ️?)\s+(.+)$/u;

function levelOf(icon: string): StatusLevel | null {
    if (icon === '✅') return 'OK';
    if (icon === '❌') return 'FAIL';
    return icon.startsWith('⚠') ? 'WARN' : null; // info lines (skipped, not configured) are not evidence either way
}

/** Maps monitor.sh log lines onto registry keys and parts; the line text itself is never kept. */
export function parseMonitorLines(lines: string[]): Map<string, Observation> {
    const observed = new Map<string, Observation>();
    for (const raw of lines) {
        const match = LINE.exec(raw.trim());
        const level = match ? levelOf(match[1]) : null;
        if (!match || !level) continue;
        const text = match[2];
        const label = text.split(':')[0].trim();
        const rule: Pick<LineRule, 'key' | 'part' | 'value'> | null = LINE_RULES.find((candidate) => candidate.label.test(label)) ?? (level === 'FAIL' ? UNMAPPED_RULE : null);
        if (!rule) continue;
        const part = rule.part ?? label;
        const entry = observed.get(rule.key) ?? { level: 'OK' as StatusLevel, parts: {}, values: {} };
        entry.parts[part] = worse(entry.parts[part] ?? 'OK', level);
        entry.level = worse(entry.level, level);
        const percent = rule.value ? /(\d{1,3})%/.exec(text) : null;
        if (percent) entry.values[part] = Number(percent[1]);
        observed.set(rule.key, entry);
    }
    return observed;
}

/** Server errors of the last 15 minutes, counted with the same filter as the "Error reports" page. */
export async function collectAppErrors(now: Date): Promise<Observation> {
    const count = await prisma.errorTrackingLog.count({ where: { AND: [SERVER_ERROR_WHERE, { createdAt: { gte: new Date(now.getTime() - APP_ERRORS_WINDOW_MS) } }] } });
    const level: StatusLevel = count >= APP_ERRORS_FAIL_AT ? 'FAIL' : count >= APP_ERRORS_WARN_AT ? 'WARN' : 'OK';
    return { level, parts: {}, values: { count15m: count } };
}

/** AI provider health: at least half of 5+ calls of the last 30 minutes failed. Warning only. */
export async function collectAi(now: Date): Promise<Observation> {
    const since = { createdAt: { gte: new Date(now.getTime() - AI_WINDOW_MS) } };
    const calls = await prisma.aiCostLog.count({ where: since });
    const failed = calls >= AI_MIN_CALLS ? await prisma.aiCostLog.count({ where: { ...since, success: false } }) : 0;
    return { level: calls >= AI_MIN_CALLS && failed / calls >= AI_FAILED_RATIO ? 'WARN' : 'OK', parts: {}, values: { calls30m: calls, failed30m: failed } };
}

type Existing = Pick<SystemStatusEntry, 'status' | 'occurrences' | 'reopenCount' | 'resolvedAt' | 'emailedAt'>;
export type EntryWrite = { key: string; create: boolean; data: Prisma.SystemStatusEntryUncheckedUpdateInput };

/** The state machine: one episode per check, resolved by itself, mailed once. Pure, so it is table-tested. */
export function planUpdates(existing: Map<string, Existing>, observed: Map<string, Observation>, now: Date): { writes: EntryWrite[]; newFailures: string[] } {
    const writes: EntryWrite[] = [];
    const newFailures: string[] = [];
    for (const [key, obs] of observed) {
        const def = CHECKS.find((check) => check.key === key);
        if (!def) continue;
        const prev = existing.get(key);
        const data: Prisma.SystemStatusEntryUncheckedUpdateInput = {
            status: obs.level, detail: { parts: obs.parts, values: obs.values }, lastCheckedAt: now,
        };
        if (obs.level === 'OK') {
            data.lastOkAt = now;
            if (prev && prev.status !== 'OK') data.resolvedAt = now;
        } else {
            let emailedAt = prev?.emailedAt ?? null;
            if (!prev || prev.status === 'OK') {
                // A flapping check does not mail again within a day of its last resolution.
                const recentlyMailed = Boolean(emailedAt && prev?.resolvedAt && now.getTime() - prev.resolvedAt.getTime() < MAIL_SUPPRESS_MS);
                emailedAt = recentlyMailed ? emailedAt : null;
                Object.assign(data, {
                    openedAt: now, lastSeenAt: now, occurrences: 1, seenAt: null, seenById: null, resolvedAt: null,
                    reopenCount: prev ? prev.reopenCount + (prev.resolvedAt ? 1 : 0) : 0,
                });
            } else {
                Object.assign(data, { lastSeenAt: now, occurrences: prev.occurrences + 1 });
                if (prev.status === 'WARN' && obs.level === 'FAIL') Object.assign(data, { seenAt: null, seenById: null });
            }
            if (obs.level === 'FAIL' && def.mailOnFail && !emailedAt) {
                emailedAt = now;
                newFailures.push(key);
            }
            data.emailedAt = emailedAt;
        }
        writes.push({ key, create: !prev, data });
    }
    return { writes, newFailures };
}

export async function ingestReport(lines: string[], now: Date = new Date()): Promise<{ stored: number; newFailures: string[] }> {
    const observed = parseMonitorLines(lines);
    observed.set('app-errors', await collectAppErrors(now));
    observed.set('app-ai', await collectAi(now));
    const rows = await prisma.systemStatusEntry.findMany({ where: { key: { in: [...observed.keys()] } } });
    const { writes, newFailures } = planUpdates(new Map(rows.map((row) => [row.key, row])), observed, now);
    await prisma.$transaction(writes.map(({ key, create, data }) => create
        ? prisma.systemStatusEntry.create({ data: { ...(data as Prisma.SystemStatusEntryUncheckedCreateInput), key } })
        : prisma.systemStatusEntry.update({ where: { key }, data })));
    return { stored: writes.length, newFailures };
}

type Detail = { parts?: Record<string, StatusLevel>; values?: Record<string, number> };

export async function readStatus(now: Date = new Date()) {
    const rows = await prisma.systemStatusEntry.findMany();
    const byKey = new Map(rows.map((row) => [row.key, row]));
    const checks = CHECKS.filter((def) => !def.optional || byKey.has(def.key)).map((def) => {
        const row = byKey.get(def.key);
        const detail = (row?.detail ?? {}) as Detail;
        return {
            key: def.key,
            group: def.group,
            status: (row?.status ?? 'UNCHECKED') as StatusLevel | 'UNCHECKED',
            stale: !row || now.getTime() - row.lastCheckedAt.getTime() > STALE_AFTER_MS,
            parts: detail.parts ?? {},
            values: detail.values ?? {},
            openedAt: row?.openedAt ?? null,
            lastSeenAt: row?.lastSeenAt ?? null,
            lastOkAt: row?.lastOkAt ?? null,
            lastCheckedAt: row?.lastCheckedAt ?? null,
            occurrences: row?.occurrences ?? 0,
            reopenCount: row?.reopenCount ?? 0,
            seenAt: row?.seenAt ?? null,
            resolvedAt: row?.resolvedAt ?? null,
        };
    });
    const hostChecked = rows.filter((row) => row.key.startsWith('host-')).map((row) => row.lastCheckedAt.getTime());
    const lastChecked = hostChecked.length ? Math.max(...hostChecked) : null;
    const monitorStale = lastChecked === null || now.getTime() - lastChecked > STALE_AFTER_MS;
    const failing = checks.filter((check) => check.status === 'FAIL');
    const warning = checks.filter((check) => check.status === 'WARN' || check.stale);
    return {
        overall: monitorStale || failing.length ? 'FAIL' : warning.length ? 'WARN' : 'OK',
        monitorStale,
        lastCheckedAt: lastChecked === null ? null : new Date(lastChecked),
        unseen: checks.filter((check) => (check.status === 'WARN' || check.status === 'FAIL') && !check.seenAt).length,
        checks,
    };
}

/** Marks open WARN/FAIL entries (all, or the given keys) as seen; returns how many changed. */
export async function markSeen(keys: string[] | undefined, adminId: string, now: Date = new Date()): Promise<number> {
    const result = await prisma.systemStatusEntry.updateMany({
        where: { status: { not: 'OK' }, seenAt: null, ...(keys ? { key: { in: keys } } : {}) },
        data: { seenAt: now, seenById: adminId },
    });
    return result.count;
}
