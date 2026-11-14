#!/usr/bin/env node
/**
 * check-raw-sql-scope.cjs — Raw-SQL Tenant Scope Lint
 *
 * Walks backend/src/**‌/*.ts and finds every raw-SQL entry point:
 * $queryRaw / $executeRaw (tagged template, call, or generic form), their
 * ...Unsafe variants, and Prisma.sql / Prisma.raw composition. For each
 * callsite it checks that the surrounding window (40 lines before, 20 after)
 * contains a reference to companyId (either as a SQL WHERE clause literal or
 * as a bound parameter variable). Test files are not scanned.
 *
 * EXITS 1 if any violation is found (no companyId in scope).
 *
 * Exemption pragma: add a comment on the line BEFORE or ON the callsite:
 *   // @neryth/raw-sql-scope -- platform-admin scope
 * This suppresses the check for that specific callsite, for legitimately
 * cross-tenant platform-admin queries (e.g. adminAnalytics.ts).
 *
 * Usage:
 *   node backend/scripts/check-raw-sql-scope.cjs [scanRoot]   (scanRoot defaults to backend/src)
 *   npm run check:raw-sql    (from repo root)
 */

'use strict';

const fs = require('fs');
const path = require('path');

// ─── Config ──────────────────────────────────────────────────────────────────
const SCAN_ROOT = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, '..', 'src');
// We scan 40 lines BEFORE the callsite (query string is often built above)
// and 20 lines AFTER (parameter list is usually just below).
const LOOKBEHIND_LINES = 40;
const LOOKAHEAD_LINES = 20;
const EXEMPTION_PRAGMA = '@neryth/raw-sql-scope';
// $queryRaw`...`, $queryRaw(...), $queryRaw<T>`...`, the ...Unsafe variants, and Prisma.sql / Prisma.raw
// fragments (they are composed away from the $queryRaw call that finally runs them).
const RAW_SQL_PATTERN = /\$(?:query|execute)Raw(?:Unsafe)?\s*[(<`]|\bPrisma\.(?:sql|raw)\s*[(`]/;
// Matches: "companyId" (SQL), companyId (JS var), company_id (SQL snake_case)
const COMPANY_ID_PATTERN = /companyId|company_id/;

// Callsites that are legitimately tenant-agnostic but live in files this guard must not edit.
// Each entry is matched by file + a regex over the callsite line and the 5 lines after it (never
// by line number). Prefer the inline pragma for new code; add here only with a one-line reason.
const ALLOWLIST = [
    { file: 'backend/src/routes/godDashboard.ts', match: /SELECT 1\b/, reason: 'DB latency ping, touches no table' },
    { file: 'backend/src/routes/index.ts', match: /SELECT 1\b/, reason: 'DB health ping, touches no table' },
    { file: 'backend/src/services/coreReadiness.ts', match: /SELECT 1\b/, reason: 'readiness ping, touches no table' },
    { file: 'backend/src/services/jobQueue.ts', match: /to_regnamespace\('pgboss'\)/, reason: 'catalog lookup for the pg-boss schema, no tenant data' },
    { file: 'backend/src/services/analyticsService.ts', match: /FROM (?:activity_logs|users|work_orders)\b/, reason: 'platform-plane analytics, only mounted behind authenticateAdmin (routes/adminAnalytics.ts); cross-tenant by design' },
    { file: 'backend/src/services/mobileAttachmentService.ts', match: /\$queryRaw\(query: Prisma\.Sql\)/, reason: 'interface member declaration (type only), not a call' },
    { file: 'backend/src/services/mobileDeletionService.ts', match: /\$queryRaw\(query: Prisma\.Sql\)/, reason: 'interface member declaration (type only), not a call' },
    { file: 'backend/src/services/sendgridDeliverabilityMonitor.ts', match: /platform_provider_states/, reason: 'platform singleton row (platform_provider_states has no companyId)' },
    { file: 'backend/src/utils/pgvector.ts', match: /::vector/, reason: 'vector literal fragment, composes no table or predicate' },
];
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*)/;

// ─── File walker ─────────────────────────────────────────────────────────────
function walkTs(dir, results = []) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            // Skip node_modules, dist, __tests__ (test mocks don't need the guard)
            if (['node_modules', 'dist', '__tests__'].includes(entry.name)) continue;
            walkTs(full, results);
        } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') && !/\.(?:test|spec)\.ts$/.test(entry.name)) {
            results.push(full);
        }
    }
    return results;
}

// ─── Main ────────────────────────────────────────────────────────────────────
const files = walkTs(SCAN_ROOT);
const violations = [];
let totalCallsites = 0;
let exemptedCallsites = 0;
const allowlistHits = new Map(ALLOWLIST.map((entry) => [entry, 0]));

for (const filePath of files) {
    const content = fs.readFileSync(filePath, 'utf8');
    const lines = content.split('\n');
    const relativePath = path.relative(path.resolve(__dirname, '..', '..'), filePath);

    for (let i = 0; i < lines.length; i++) {
        if (!RAW_SQL_PATTERN.test(lines[i]) || COMMENT_LINE.test(lines[i])) continue;

        totalCallsites++;
        const lineNumber = i + 1;

        // Check for exemption pragma on the same line OR the preceding line
        const prevLine = i > 0 ? lines[i - 1] : '';
        const currLine = lines[i];
        if (
            prevLine.includes(EXEMPTION_PRAGMA) ||
            currLine.includes(EXEMPTION_PRAGMA)
        ) {
            exemptedCallsites++;
            continue;
        }

        const posixPath = relativePath.split(path.sep).join('/');
        const callsiteText = lines.slice(i, i + 6).join('\n');
        const allowed = ALLOWLIST.find((entry) => entry.file === posixPath && entry.match.test(callsiteText));
        if (allowed) {
            allowlistHits.set(allowed, allowlistHits.get(allowed) + 1);
            exemptedCallsites++;
            continue;
        }

        // Scan LOOKBEHIND_LINES before + LOOKAHEAD_LINES after the callsite.
        // The query string with WHERE companyId = $N is often built in the
        // lines preceding the $queryRawUnsafe call.
        const windowStart = Math.max(0, i - LOOKBEHIND_LINES);
        const windowEnd = Math.min(i + LOOKAHEAD_LINES, lines.length);
        const window = lines.slice(windowStart, windowEnd).join('\n');

        if (!COMPANY_ID_PATTERN.test(window)) {
            violations.push({
                file: relativePath,
                line: lineNumber,
                snippet: lines[i].trim(),
            });
        }
    }
}

// ─── Report ──────────────────────────────────────────────────────────────────
console.log(`check-raw-sql-scope: scanned ${files.length} TypeScript files`);
console.log(`  Found ${totalCallsites} raw-SQL callsite(s), ${exemptedCallsites} exempted`);

for (const [entry, hits] of allowlistHits) {
    if (hits === 0 && !process.argv[2]) console.warn(`  WARN stale allowlist entry (no callsite matched): ${entry.file} ${entry.match}`);
}

if (violations.length === 0) {
    console.log(`  PASS — all callsites have companyId in scope`);
    process.exit(0);
} else {
    console.error(`\n  FAIL — ${violations.length} violation(s) found:\n`);
    for (const v of violations) {
        console.error(`  [VIOLATION] ${v.file}:${v.line}`);
        console.error(`    ${v.snippet}`);
        console.error(`    → No companyId reference found in the next ${LOOKAHEAD_LINES} lines.`);
        console.error(`    → Fix: add WHERE "companyId" = $N to the query, or add:`);
        console.error(`      // @neryth/raw-sql-scope -- platform-admin scope`);
        console.error(`      before the callsite if cross-tenant access is intentional.\n`);
    }
    process.exit(1);
}
