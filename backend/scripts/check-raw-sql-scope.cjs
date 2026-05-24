#!/usr/bin/env node
/**
 * check-raw-sql-scope.cjs — Raw-SQL Tenant Scope Lint
 *
 * Walks backend/src/**‌/*.ts and finds every $queryRawUnsafe or
 * $executeRawUnsafe call. For each callsite it checks that the next 20
 * lines contain a reference to companyId (either as a SQL WHERE clause
 * literal or as a bound parameter variable).
 *
 * EXITS 1 if any violation is found (no companyId in scope).
 *
 * Exemption pragma: add a comment on the line BEFORE or ON the callsite:
 *   // @neryth/raw-sql-scope -- platform-admin scope
 * This suppresses the check for that specific callsite, for legitimately
 * cross-tenant platform-admin queries (e.g. adminAnalytics.ts).
 *
 * Usage:
 *   node backend/scripts/check-raw-sql-scope.cjs
 *   npm run check:raw-sql    (from repo root)
 */

'use strict';

const fs = require('fs');
const path = require('path');

// ─── Config ──────────────────────────────────────────────────────────────────
const SCAN_ROOT = path.resolve(__dirname, '..', 'src');
// We scan 40 lines BEFORE the callsite (query string is often built above)
// and 20 lines AFTER (parameter list is usually just below).
const LOOKBEHIND_LINES = 40;
const LOOKAHEAD_LINES = 20;
const EXEMPTION_PRAGMA = '@neryth/raw-sql-scope';
const RAW_SQL_PATTERN = /\$(?:queryRawUnsafe|executeRawUnsafe)\s*[(<]/;
// Matches: "companyId" (SQL), companyId (JS var), company_id (SQL snake_case)
const COMPANY_ID_PATTERN = /companyId|company_id/;

// ─── File walker ─────────────────────────────────────────────────────────────
function walkTs(dir, results = []) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            // Skip node_modules, dist, __tests__ (test mocks don't need the guard)
            if (['node_modules', 'dist', '__tests__'].includes(entry.name)) continue;
            walkTs(full, results);
        } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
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

for (const filePath of files) {
    const content = fs.readFileSync(filePath, 'utf8');
    const lines = content.split('\n');
    const relativePath = path.relative(path.resolve(__dirname, '..', '..'), filePath);

    for (let i = 0; i < lines.length; i++) {
        if (!RAW_SQL_PATTERN.test(lines[i])) continue;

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
