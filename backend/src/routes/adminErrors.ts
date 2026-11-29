/**
 * Operator view of ErrorTrackingLog: browser reports (POST /error-report, stored
 * without an HTTP method) and API 5xx rows (type SERVER_ERROR). Login failures and
 * 4xx noise stay out of scope, so their attempted e-mails and IPs are never shown.
 *
 * Every string comes from an untrusted browser or exception message: it is
 * re-redacted (token-like query values, e-mail addresses) and truncated here,
 * and the console renders it as plain text. Metadata is an explicit allowlist.
 * There is no "resolved" column, so groups cannot be marked.
 *
 * Browser and server rows are never grouped together: the public report endpoint
 * could otherwise copy a server message and type and plant its stack (and any
 * release SHA) as the sample of a server group. Server errors are the default;
 * the release on a browser row is labelled client-reported.
 */
import { Router, Request, Response } from 'express';
import { param, query, validationResult } from 'express-validator';
import { AdminAuthLevel, Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import logger from '../config/logger';
import { requireAdminPermission } from '../middleware/adminAuthorization';
import { writeAdminAudit } from '../services/adminAuditService';
import { ERROR_TRACKING_RETENTION_DAYS } from '../services/errorTrackingRetentionService';
import { redactSensitiveQueryParams } from './errorReport';

const router = Router();

const DAY_MS = 24 * 60 * 60 * 1000;
const RELEASE_SHA = /^[0-9a-f]{40}$/;
// Read-time redaction of untrusted error text (stored rows are never rewritten).
// C0/C1 controls except tab and newline, and bidi overrides/isolates that could reorder text on screen.
// eslint-disable-next-line no-control-regex -- matching control characters is the point of this pattern
const CONTROL_AND_BIDI =/[\u0000-\u0008\u000B-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩]/g;
const URL_WITH_QUERY = /[^\s"'()<>]+\?[^\s"'()<>]+/g;
// Broader than the ingest list: any parameter whose name contains a secret-like word (camelCase, &amp; split), or is pass/pwd.
// Name tested in the replacer (SECRET_PARAM_NAME), for the same backtracking reason as SECRET_PAIR.
const SECRET_PARAM = /([?&;])([^=&#\s"'()<>?;]{1,64})=([^&#\s"'()<>]*)/g;
const SECRET_PARAM_NAME = /token|secret|passw|pwd|jwt|sig|key|code|session|auth|^pass$/i;
// key: value / "key": "value" / key=value pairs (JSON, headers, Prisma's argument dump in err.message).
// The key test lives in SECRET_KEY: a key alternation inside this pattern backtracks catastrophically on "tokentoken...".
const SECRET_PAIR = /(?<![A-Za-z0-9_-])(["']?)([A-Za-z0-9_-]{1,64})\1(\s*[:=]\s*)(\[REDACTED\]|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s,;}&)\]]+)/gi;
const SECRET_KEY = /token|secret|passw|pwd|jwt|apikey|api_key|session|cookie|authorization|credential|hash/i;
const AUTH_SCHEME =/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const JWT = /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g;
// Long opaque path segments (reset or invitation tokens); UUIDs stay, they are ids.
const OPAQUE_SEGMENT = /\/([A-Za-z0-9_-]{32,})(?=[/?#\s"'()<>]|$)/g;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Any fragment attached to a URL or path (impersonation handoff uses #code=); "issue #42" after a space stays.
const URL_FRAGMENT = /([^\s#"'()<>])#[^\s"'()<>]+/g;
// @, %40, %2540, fullwidth ＠ and &#64;/&#x40; forms; IDN and dotless (localhost) domains; domain needs a letter so "react@18.3.1" stays.
const EMAIL = /[\p{L}\p{N}._%+-]+(?:@|%40|%2540|＠|&#64;|&#x40;)[\p{L}\p{N}-]*\p{L}[\p{L}\p{N}.-]*/giu;
const SUMMARY_GROUP_CAP = 1000;
const SUMMARY_CACHE_MS = 60 * 1000;

const BROWSER_WHERE: Prisma.ErrorTrackingLogWhereInput = { method: null };
// The method keeps anonymous reports that claim type SERVER_ERROR out of the server bucket.
const SERVER_WHERE: Prisma.ErrorTrackingLogWhereInput = { type: 'SERVER_ERROR', method: { not: null } };
type Source = 'server' | 'browser';
const SOURCE_WHERE: Record<Source, Prisma.ErrorTrackingLogWhereInput> = {
    server: SERVER_WHERE,
    browser: BROWSER_WHERE,
};
const VIEWABLE_WHERE: Prisma.ErrorTrackingLogWhereInput = { OR: [SERVER_WHERE, BROWSER_WHERE] };
const RELEASE_SOURCE: Record<Source, 'server' | 'client'> = { server: 'server', browser: 'client' };

/** Strip control/bidi characters, redact secrets and e-mail addresses, truncate. */
export function sanitizeErrorText(value: unknown, max: number): string | null {
    if (value === null || value === undefined || value === '') return null;
    // Only what can be shown is scanned (plus a margin so a secret cut at the edge is still caught): bounds regex cost.
    const text = String(value).slice(0, max + 512)
        .replace(CONTROL_AND_BIDI, '')
        .replace(URL_WITH_QUERY, (url) => redactSensitiveQueryParams(url))
        .replace(SECRET_PARAM, (match, lead: string, name: string) => (SECRET_PARAM_NAME.test(name) ? `${lead}${name}=[REDACTED]` : match))
        // Before key/value pairs, so "Authorization: Bearer x" loses the credential, not just the word "Bearer".
        .replace(AUTH_SCHEME, '$1 [REDACTED]')
        .replace(SECRET_PAIR, (_match, quote: string, key: string, separator: string, secret: string) => {
            if (secret === '[REDACTED]' || !SECRET_KEY.test(key)) return _match;
            const wrap = secret.startsWith('"') ? '"' : secret.startsWith("'") ? "'" : '';
            return `${quote}${key}${quote}${separator}${wrap}[REDACTED]${wrap}`;
        })
        .replace(JWT, '[REDACTED]')
        .replace(OPAQUE_SEGMENT, (segment, value: string) => (UUID.test(value) ? segment : '/[REDACTED]'))
        // E-mail before fragments, so "&#64;" is read as an address, not as a fragment.
        .replace(EMAIL, '[email]')
        .replace(URL_FRAGMENT, '$1#[REDACTED]');
    if (!text) return null;
    return text.length > max ? `${text.slice(0, max)}…` : text;
}

function metadataRecord(metadata: Prisma.JsonValue | null): Record<string, unknown> {
    return metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata as Record<string, unknown> : {};
}

function releaseOf(metadata: Prisma.JsonValue | null): string | null {
    const release = metadataRecord(metadata).release;
    return typeof release === 'string' && RELEASE_SHA.test(release) ? release : null;
}

function contextOf(metadata: Prisma.JsonValue | null) {
    const record = metadataRecord(metadata);
    const text = (key: string, max: number) => (typeof record[key] === 'string' ? sanitizeErrorText(record[key], max) : null);
    return {
        url: text('url', 500),
        componentStack: text('componentStack', 2000),
        errorCode: text('errorCode', 80),
        requestId: text('requestId', 80),
    };
}

function groupKey(row: { type: string; message: string }): string {
    return `${row.type}\u0000${row.message}`;
}

function invalid(req: Request, res: Response): boolean {
    if (validationResult(req).isEmpty()) return false;
    res.status(400).json({ error: { code: 'INVALID_ERROR_REPORT_FILTERS', message: 'Error report filters are invalid.' } });
    return true;
}

// Same rule as the other operator reads (god error log, feedback analytics): the
// audit row is awaited before responding; a failed write is logged, not fatal.
async function auditRead(req: Request, action: string, target: { companyId?: string | null; metadata?: Record<string, unknown> } = {}): Promise<void> {
    try {
        await writeAdminAudit({
            actor: {
                id: req.adminUser!.id,
                email: req.adminUser!.email,
                role: req.adminUser!.role,
                authLevel: req.adminAuthLevel as AdminAuthLevel | undefined,
                ipAddress: req.ip,
                userAgent: req.get('user-agent'),
            },
            sessionId: req.adminSessionId,
            requestId: req.requestId,
            action,
            request: {
                method: req.method,
                path: req.originalUrl || req.path,
                ipAddress: req.ip,
                userAgent: req.get('user-agent'),
                params: req.params,
                query: req.query,
            },
            target: { companyId: target.companyId ?? null, description: action, metadata: target.metadata },
            result: { outcome: 'success' },
        });
    } catch (error) {
        logger.error('Admin error-report read audit failed', {
            action,
            adminUserId: req.adminUser?.id,
            error: error instanceof Error ? error.message : String(error),
        });
    }
}

async function companyNames(ids: Array<string | null>): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    if (!unique.length) return new Map();
    const companies = await prisma.company.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } });
    return new Map(companies.map((company) => [company.id, company.name]));
}

let summaryCache: { at: number; data: { serverGroups24h: number; capped: boolean } } | null = null;

// Counts only, no report content, so this read is not audited. Server groups of the
// last 24 hours (createdAt index), cached per process for a minute: every open
// landing tab polls it, and browser junk cannot inflate it.
router.get('/summary', requireAdminPermission('security.read'), async (_req: Request, res: Response) => {
    try {
        const now = Date.now();
        if (!summaryCache || now - summaryCache.at >= SUMMARY_CACHE_MS) {
            const recent = await prisma.errorTrackingLog.groupBy({
                by: ['type', 'message'],
                where: { AND: [SERVER_WHERE, { createdAt: { gte: new Date(now - DAY_MS) } }] },
                _max: { createdAt: true },
                orderBy: { _max: { createdAt: 'desc' } },
                take: SUMMARY_GROUP_CAP,
            });
            summaryCache = { at: now, data: { serverGroups24h: recent.length, capped: recent.length === SUMMARY_GROUP_CAP } };
        }
        res.json({ data: summaryCache.data });
    } catch {
        res.status(500).json({ error: { code: 'ERROR_REPORT_SUMMARY_FAILED', message: 'Error summary could not be loaded.' } });
    }
});

router.get(
    '/groups',
    requireAdminPermission('security.read'),
    query('source').optional().isIn(Object.keys(SOURCE_WHERE)),
    query('days').optional().isInt({ min: 1, max: ERROR_TRACKING_RETENTION_DAYS }).toInt(),
    query('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
    async (req: Request, res: Response) => {
        if (invalid(req, res)) return;
        const source = ((req.query.source as string) || 'server') as Source;
        const days = Math.min(ERROR_TRACKING_RETENTION_DAYS, Math.max(1, Number(req.query.days) || 7));
        const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
        const where: Prisma.ErrorTrackingLogWhereInput = {
            AND: [SOURCE_WHERE[source], { createdAt: { gte: new Date(Date.now() - days * DAY_MS) } }],
        };
        try {
            const groups = await prisma.errorTrackingLog.groupBy({
                by: ['type', 'message'],
                where,
                _count: { _all: true },
                _min: { createdAt: true },
                _max: { createdAt: true },
                orderBy: { _max: { createdAt: 'desc' } },
                take: limit,
            });
            const inGroups: Prisma.ErrorTrackingLogWhereInput = groups.length
                ? { AND: [where, { OR: groups.map((group) => ({ type: group.type, message: group.message })) }] }
                : where;
            // shortcut: distinct tenants/users are counted from per-pair groupBy rows; fine for pilot volumes, move to SQL COUNT(DISTINCT) if it grows.
            const [latest, tenantRows, userRows] = groups.length ? await Promise.all([
                // One indexed row per group; Prisma's `distinct` would de-duplicate every matching row in memory.
                Promise.all(groups.map((group) => prisma.errorTrackingLog.findFirst({
                    where: { AND: [where, { type: group.type, message: group.message }] },
                    orderBy: { createdAt: 'desc' },
                    select: { id: true, type: true, message: true, severity: true, metadata: true },
                }))).then((rows) => rows.filter((row): row is NonNullable<typeof row> => row !== null)),
                prisma.errorTrackingLog.groupBy({ by: ['type', 'message', 'companyId'], where: { AND: [inGroups, { companyId: { not: null } }] } }),
                prisma.errorTrackingLog.groupBy({ by: ['type', 'message', 'userId'], where: { AND: [inGroups, { userId: { not: null } }] } }),
            ]) : [[], [], []];
            const names = await companyNames(tenantRows.map((row) => row.companyId));
            const latestByKey = new Map(latest.map((row) => [groupKey(row), row]));
            const tenantsByKey = new Map<string, string[]>();
            for (const row of tenantRows) tenantsByKey.set(groupKey(row), [...(tenantsByKey.get(groupKey(row)) ?? []), row.companyId!]);
            const usersByKey = new Map<string, number>();
            for (const row of userRows) usersByKey.set(groupKey(row), (usersByKey.get(groupKey(row)) ?? 0) + 1);

            await auditRead(req, 'ERROR_REPORT_GROUPS_VIEW', { metadata: { source, days, limit, groupCount: groups.length } });
            res.json({
                data: groups.map((group) => {
                    const key = groupKey(group);
                    const sample = latestByKey.get(key);
                    const tenantIds = tenantsByKey.get(key) ?? [];
                    return {
                        id: sample?.id ?? null,
                        type: sanitizeErrorText(group.type, 50),
                        severity: sample?.severity ?? null,
                        message: sanitizeErrorText(group.message, 300),
                        count: group._count._all,
                        firstSeen: group._min.createdAt,
                        lastSeen: group._max.createdAt,
                        source,
                        release: sample ? releaseOf(sample.metadata) : null,
                        releaseSource: RELEASE_SOURCE[source],
                        tenantCount: tenantIds.length,
                        tenants: tenantIds.slice(0, 5).map((id) => ({ id, name: names.get(id) ?? null })),
                        userCount: usersByKey.get(key) ?? 0,
                    };
                }),
            });
        } catch {
            res.status(500).json({ error: { code: 'ERROR_REPORT_QUERY_FAILED', message: 'Error reports could not be loaded.' } });
        }
    },
);

router.get(
    '/:id',
    requireAdminPermission('security.read'),
    param('id').isUUID(),
    async (req: Request, res: Response) => {
        if (invalid(req, res)) return;
        try {
            const entry = await prisma.errorTrackingLog.findFirst({
                where: { AND: [{ id: req.params.id }, VIEWABLE_WHERE] },
                select: {
                    id: true, type: true, severity: true, message: true, stackTrace: true, endpoint: true, method: true,
                    statusCode: true, companyId: true, userId: true, userAgent: true, metadata: true, createdAt: true,
                },
            });
            if (!entry) {
                res.status(404).json({ error: { code: 'ERROR_REPORT_NOT_FOUND', message: 'Error report not found.' } });
                return;
            }
            const source: Source = entry.method === null ? 'browser' : 'server';
            const sameGroup: Prisma.ErrorTrackingLogWhereInput = { AND: [SOURCE_WHERE[source], { type: entry.type, message: entry.message }] };
            const [stats, occurrences, user] = await Promise.all([
                prisma.errorTrackingLog.aggregate({ where: sameGroup, _count: { _all: true }, _min: { createdAt: true }, _max: { createdAt: true } }),
                prisma.errorTrackingLog.findMany({
                    where: sameGroup,
                    orderBy: { createdAt: 'desc' },
                    take: 20,
                    select: { id: true, createdAt: true, companyId: true, endpoint: true, statusCode: true, metadata: true },
                }),
                entry.userId ? prisma.user.findUnique({ where: { id: entry.userId }, select: { id: true, name: true } }) : Promise.resolve(null),
            ]);
            const names = await companyNames([entry.companyId, ...occurrences.map((row) => row.companyId)]);

            await auditRead(req, 'ERROR_REPORT_VIEW', { companyId: entry.companyId, metadata: { errorReportId: entry.id } });
            res.json({
                data: {
                    id: entry.id,
                    type: sanitizeErrorText(entry.type, 50),
                    severity: entry.severity,
                    message: sanitizeErrorText(entry.message, 2000),
                    stackTrace: sanitizeErrorText(entry.stackTrace, 5000),
                    endpoint: sanitizeErrorText(entry.endpoint, 255),
                    method: entry.method,
                    statusCode: entry.statusCode,
                    createdAt: entry.createdAt,
                    userAgent: sanitizeErrorText(entry.userAgent, 300),
                    source,
                    release: releaseOf(entry.metadata),
                    releaseSource: RELEASE_SOURCE[source],
                    context: contextOf(entry.metadata),
                    company: entry.companyId ? { id: entry.companyId, name: names.get(entry.companyId) ?? null } : null,
                    user: user ? { id: user.id, name: user.name } : null,
                    stats: { count: stats._count._all, firstSeen: stats._min.createdAt, lastSeen: stats._max.createdAt },
                    occurrences: occurrences.map((row) => ({
                        id: row.id,
                        createdAt: row.createdAt,
                        company: row.companyId ? { id: row.companyId, name: names.get(row.companyId) ?? null } : null,
                        endpoint: sanitizeErrorText(row.endpoint, 255),
                        statusCode: row.statusCode,
                        release: releaseOf(row.metadata),
                    })),
                },
            });
        } catch {
            res.status(500).json({ error: { code: 'ERROR_REPORT_QUERY_FAILED', message: 'Error report could not be loaded.' } });
        }
    },
);

export default router;
