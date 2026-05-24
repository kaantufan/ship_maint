#!/usr/bin/env node
/**
 * check-upsert-scope.cjs — Upsert Tenant Scope Lint
 *
 * Walks backend/src/**‌/*.ts and finds every .upsert( callsite.
 * For each callsite it checks that:
 *   1. A `companyId` reference appears in the `where` block (handles both
 *      direct `where: { companyId }` and compound unique key variants like
 *      `where: { name_companyId: { ..., companyId } }`).
 *   2. A `companyId` reference appears in the `create` block.
 *
 * The check uses a context window of LOOKBEHIND_LINES before and
 * LOOKAHEAD_LINES after the callsite, then does a tighter block-level check
 * by parsing the where/create segment from the raw text.
 *
 * EXITS 1 if any violation is found.
 *
 * Exemption pragma: add a comment on the line BEFORE or ON the callsite:
 *   // @neryth/upsert-scope -- platform-admin scope
 * This suppresses the check for that specific callsite, for legitimately
 * cross-tenant platform-admin upserts (e.g. seeding scripts, admin panels).
 *
 * Usage:
 *   node backend/scripts/check-upsert-scope.cjs
 *   npm run check:upsert    (from repo root)
 */

'use strict';

const fs   = require('fs');
const path = require('path');

// ─── Config ──────────────────────────────────────────────────────────────────
const SCAN_ROOT        = path.resolve(__dirname, '..', 'src');
const LOOKBEHIND_LINES = 5;    // upsert args are always AFTER the callsite
const LOOKAHEAD_LINES  = 40;   // enough to cover a full upsert({ ... }) block
const EXEMPTION_PRAGMA = '@neryth/upsert-scope';
const UPSERT_PATTERN   = /\.upsert\s*\(/;
// companyId reference — direct field, compound key field, or variable
const COMPANY_ID_RE    = /companyId/;

// ─── File walker ─────────────────────────────────────────────────────────────
function walkTs(dir, results = []) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            // Skip node_modules, dist — tests also use upsert but via mock db,
            // so we skip __tests__ to avoid flagging test fixtures.
            if (['node_modules', 'dist', '__tests__'].includes(entry.name)) continue;
            walkTs(full, results);
        } else if (
            entry.isFile() &&
            entry.name.endsWith('.ts') &&
            !entry.name.endsWith('.d.ts')
        ) {
            results.push(full);
        }
    }
    return results;
}

// ─── Block extractor ─────────────────────────────────────────────────────────
/**
 * Given a multi-line chunk of text starting at (or shortly before) a .upsert(
 * call, extract the content between the outer braces of the upsert argument
 * object.  Returns the raw string inside { ... } or null if not found.
 */
function extractUpsertBlock(text) {
    const startIdx = text.indexOf('.upsert(');
    if (startIdx === -1) return null;
    let braceDepth = 0;
    let inBlock     = false;
    let blockStart  = -1;
    for (let i = startIdx + '.upsert('.length; i < text.length; i++) {
        const ch = text[i];
        if (ch === '{') {
            if (!inBlock) { inBlock = true; blockStart = i; }
            braceDepth++;
        } else if (ch === '}') {
            braceDepth--;
            if (inBlock && braceDepth === 0) {
                return text.slice(blockStart, i + 1);
            }
        }
    }
    return null; // unterminated block (e.g., spread across many lines — fall back to window)
}

/**
 * Given the upsert block string, extract the content of a named key
 * (e.g., "where" or "create").  Returns the raw string for that key or null.
 */
function extractKey(block, key) {
    const keyRe = new RegExp(`\\b${key}\\s*:`);
    const match = keyRe.exec(block);
    if (!match) return null;
    let depth  = 0;
    let inVal  = false;
    let start  = -1;
    for (let i = match.index + match[0].length; i < block.length; i++) {
        const ch = block[i];
        if (ch === '{') {
            if (!inVal) { inVal = true; start = i; }
            depth++;
        } else if (ch === '}') {
            depth--;
            if (inVal && depth === 0) {
                return block.slice(start, i + 1);
            }
        }
    }
    return null;
}

// ─── Main ────────────────────────────────────────────────────────────────────
const files = walkTs(SCAN_ROOT);
const violations = [];
let totalCallsites   = 0;
let exemptedCallsites = 0;

for (const filePath of files) {
    const content      = fs.readFileSync(filePath, 'utf8');
    const lines        = content.split('\n');
    const relativePath = path.relative(path.resolve(__dirname, '..', '..'), filePath);

    for (let i = 0; i < lines.length; i++) {
        if (!UPSERT_PATTERN.test(lines[i])) continue;

        totalCallsites++;
        const lineNumber = i + 1;

        // Exemption pragma on the same line or the preceding line
        const prevLine = i > 0 ? lines[i - 1] : '';
        const currLine = lines[i];
        if (
            prevLine.includes(EXEMPTION_PRAGMA) ||
            currLine.includes(EXEMPTION_PRAGMA)
        ) {
            exemptedCallsites++;
            continue;
        }

        // Build context window for fallback check
        const windowStart = Math.max(0, i - LOOKBEHIND_LINES);
        const windowEnd   = Math.min(i + LOOKAHEAD_LINES, lines.length);
        const windowText  = lines.slice(windowStart, windowEnd).join('\n');

        // Try precise block extraction first
        const upsertBlock = extractUpsertBlock(windowText);

        let whereHasCompanyId  = false;
        let createHasCompanyId = false;

        if (upsertBlock) {
            const whereBlock  = extractKey(upsertBlock, 'where');
            const createBlock = extractKey(upsertBlock, 'create');
            whereHasCompanyId  = whereBlock  ? COMPANY_ID_RE.test(whereBlock)  : false;
            createHasCompanyId = createBlock ? COMPANY_ID_RE.test(createBlock) : false;
        } else {
            // Fallback: window-level check (less precise but avoids false negatives
            // for callsites spread across many lines)
            whereHasCompanyId  = COMPANY_ID_RE.test(windowText);
            createHasCompanyId = whereHasCompanyId; // window-level can't distinguish
        }

        if (!whereHasCompanyId || !createHasCompanyId) {
            violations.push({
                file:       relativePath,
                line:       lineNumber,
                snippet:    lines[i].trim(),
                missingIn:  [
                    ...(whereHasCompanyId  ? [] : ['where']),
                    ...(createHasCompanyId ? [] : ['create']),
                ],
            });
        }
    }
}

// ─── Report ──────────────────────────────────────────────────────────────────
console.log(`check-upsert-scope: scanned ${files.length} TypeScript files`);
console.log(`  Found ${totalCallsites} upsert callsite(s), ${exemptedCallsites} exempted`);

if (violations.length === 0) {
    console.log(`  PASS — all callsites have companyId in where + create`);
    process.exit(0);
} else {
    console.error(`\n  FAIL — ${violations.length} violation(s) found:\n`);
    for (const v of violations) {
        console.error(`  [VIOLATION] ${v.file}:${v.line}`);
        console.error(`    ${v.snippet}`);
        console.error(`    → companyId missing in: ${v.missingIn.join(', ')}`);
        console.error(`    → Fix: include companyId in the ${v.missingIn.join(' and ')} block,`);
        console.error(`      or add:`);
        console.error(`        // @neryth/upsert-scope -- platform-admin scope`);
        console.error(`      before the callsite if cross-tenant access is intentional.\n`);
    }
    process.exit(1);
}
