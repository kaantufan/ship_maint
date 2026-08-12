#!/usr/bin/env node

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPOSITORY_ROOT = path.resolve(__dirname, '..');
const FULL_SHA = /^[0-9a-f]{40}$/i;
const SCOPE_DOCUMENT_PATH = 'docs/specs/NERYTH_PROD_12AUG_SCOPE.md';
const SELF_SCAN_EXEMPT_PATHS = new Set([
    'scripts/check-neryth-prod-12aug-scope.cjs',
    'scripts/check-neryth-prod-12aug-scope.test.cjs',
]);

const EXCLUDED_FEATURES = Object.freeze([
    Object.freeze({
        id: 'whatsapp-integration',
        code: 'EXCLUDED_WHATSAPP',
        path: /(?:^|\/)(?:whatsapp|webhooks\/whatsapp)/i,
        content: /\bwhatsapp\b|\bWHATSAPP_[A-Z0-9_]+\b/i,
    }),
    Object.freeze({
        id: 'billing-provider-integration',
        code: 'EXCLUDED_BILLING_PROVIDER',
        path: /(?:^|\/)(?:stripe|paddle|braintree|adyen|iyzico|paytr|paypal|revenuecat|payment[-_]?automation|billing[-_]?workflow)(?:[./_-]|$)/i,
        content: /\b(?:stripe|paddle|braintree|adyen|iyzico|paytr|paypal|revenuecat)\b|\b(?:payment|billing)[-_ ]?(?:automation|workflow|processor|provider|integration)\b|\b(?:paymentAutomation|billingWorkflow)\b|\b(?:STRIPE|PADDLE|BRAINTREE|ADYEN|IYZICO|PAYTR|PAYPAL|REVENUECAT)_[A-Z0-9_]+\b/i,
    }),
    Object.freeze({
        id: 'invoice-automation',
        code: 'EXCLUDED_INVOICE_AUTOMATION',
        path: /(?:^|\/)(?:invoice[-_]?automation|automated[-_]?invoices?)(?:[./_-]|$)/i,
        content: /\binvoice[-_ ]?automation\b|\bautomate(?:d)?[-_ ]?invoices?\b|\binvoiceAutomation\b/i,
    }),
    Object.freeze({
        id: 'paywall',
        code: 'EXCLUDED_PAYWALL',
        path: /(?:^|\/)(?:paywall|subscription[-_]?gate)(?:[./_-]|$)/i,
        content: /\bpaywall\b|\bsubscription[-_ ]?gate\b|\brequireSubscription\b/i,
    }),
    Object.freeze({
        id: 'telemetry-ingest',
        code: 'EXCLUDED_TELEMETRY_INGEST',
        path: /(?:^|\/)(?:telemetry[-_]?(?:ingest|collector|processor|processing)|external[-_]?telemetry)(?:[./_-]|$)/i,
        content: /\btelemetry[-_ ]?(?:ingest(?:ion)?|collector|processor|processing)\b|\b(?:ingest|process)[-_ ]?telemetry\b|\b(?:telemetryIngest|telemetryProcessor|externalTelemetry)\b/i,
    }),
    Object.freeze({
        id: 'ocr-model',
        code: 'EXCLUDED_OCR_MODEL',
        path: /(?:^|\/)(?:ocr[-_]?model|tesseract|paddleocr|easyocr|google[-_]?vision)(?:[./_-]|$)/i,
        content: /\b(?:tesseract(?:\.js)?|paddleocr|easyocr|google[-_ ]?(?:cloud[-_ ]?)?vision)\b|@google-cloud\/vision\b|\bocr[-_ ]?(?:model|engine)\b/i,
    }),
    Object.freeze({
        id: 'edge-or-sensor-runtime',
        code: 'EXCLUDED_EDGE_SENSOR_RUNTIME',
        path: /(?:^|\/)(?:edge[-_]?runtime|sensor[-_]?runtime|sensor[-_]?gateway)(?:[./_-]|$)/i,
        content: /\b(?:mqtt|modbus|opc[-_ ]?ua)\b|\b(?:edge|sensor)[-_ ]?runtime\b|\bsensor[-_ ]?gateway\b/i,
    }),
]);

const LEGACY_PATH_ALLOWLIST = new Set([
    'backend/prisma/schema.prisma',
    'docker-compose.prod.yml',
]);

const CLAIM_POLICIES = Object.freeze([
    Object.freeze({ code: 'UNVERIFIED_CLAIM_OFFLINE', evidence: 'RUNTIME_DEVICE_SYNC', pattern: /\boffline\b/i }),
    Object.freeze({ code: 'UNVERIFIED_CLAIM_AI', evidence: 'RUNTIME_MODEL_EVALUATION', pattern: /\bai\b/i }),
    Object.freeze({ code: 'UNVERIFIED_CLAIM_PREDICTIVE', evidence: 'VALIDATED_PREDICTIVE_EVALUATION', pattern: /\bpredictive\b/i }),
    Object.freeze({ code: 'UNVERIFIED_CLAIM_CUSTOM_DOMAIN', evidence: 'PRODUCTION_DNS_VALIDATION', pattern: /\bcustom domains?\b/i }),
    Object.freeze({ code: 'UNVERIFIED_CLAIM_MOBILE', evidence: 'DEVICE_VALIDATION', pattern: /\bmobile\b/i }),
]);

function git(repositoryRoot, args) {
    return execFileSync('git', args, {
        cwd: repositoryRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
    });
}

function splitNullDelimited(output) {
    return output.split('\0').filter(Boolean);
}

function parseArguments(argv) {
    let base;
    let repositoryRoot = REPOSITORY_ROOT;
    for (let index = 0; index < argv.length; index += 1) {
        const argument = argv[index];
        if (argument === '--base') {
            base = argv[index + 1];
            index += 1;
        } else if (argument === '--repo') {
            repositoryRoot = path.resolve(argv[index + 1] || '');
            index += 1;
        } else {
            throw new Error(`Unknown argument: ${argument}`);
        }
    }
    if (!base) throw new Error('--base <full immutable SHA> is required.');
    if (!FULL_SHA.test(base)) throw new Error('--base must be a full 40-character immutable Git SHA.');
    return { base, repositoryRoot };
}

function verifyBase(repositoryRoot, base) {
    const resolved = git(repositoryRoot, ['rev-parse', '--verify', `${base}^{commit}`]).trim();
    if (resolved !== base.toLowerCase()) {
        throw new Error('--base must resolve exactly to the supplied immutable SHA.');
    }
}

function changedEntries(repositoryRoot, base) {
    const tracked = splitNullDelimited(git(repositoryRoot, [
        'diff', '--name-only', '--diff-filter=ACMR', '-z', base, '--',
    ])).map((relativePath) => ({ relativePath, isUntracked: false }));
    const untracked = splitNullDelimited(git(repositoryRoot, [
        'ls-files', '--others', '--exclude-standard', '-z', '--',
    ])).map((relativePath) => ({ relativePath, isUntracked: true }));
    const entries = new Map();
    for (const entry of [...tracked, ...untracked]) entries.set(entry.relativePath, entry);
    return [...entries.values()].sort((left, right) => left.relativePath.localeCompare(right.relativePath));
}

function isProductOrConfigPath(relativePath) {
    return !SELF_SCAN_EXEMPT_PATHS.has(relativePath)
        && (/^(?:backend|frontend|mobile|shared|landing_page|promotional-site|zapier-integration|scripts)\//.test(relativePath)
        || /(?:^|\/)(?:\.env(?:\.|$)|docker-compose(?:\.|$)|package\.json$)/.test(relativePath)
        );
}

function isPublicClaimSurface(relativePath) {
    return /^(?:landing_page|promotional-site|docs\/marketing)\//.test(relativePath)
        || /^frontend\/src\/(?:pages|components)\/.+\.(?:[cm]?[jt]sx?|html)$/i.test(relativePath)
        || /^mobile\/src\/(?:screens|components)\/.+\.(?:[cm]?[jt]sx?|html)$/i.test(relativePath)
        || /^frontend\/src\/i18n\/locales\/[^/]+\.json$/i.test(relativePath);
}

function addedLines(repositoryRoot, base, entry) {
    const absolutePath = path.join(repositoryRoot, entry.relativePath);
    if (!fs.existsSync(absolutePath)) return [];
    if (entry.isUntracked) {
        return fs.readFileSync(absolutePath, 'utf8').split('\n').map((text, index) => ({ line: index + 1, text }));
    }

    const diff = git(repositoryRoot, ['diff', '--no-ext-diff', '--unified=0', '--no-color', base, '--', entry.relativePath]);
    const additions = [];
    let nextLine;
    for (const line of diff.split('\n')) {
        const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
        if (hunk) {
            nextLine = Number(hunk[1]);
            continue;
        }
        if (nextLine === undefined || line.startsWith('+++')) continue;
        if (line.startsWith('+')) {
            additions.push({ line: nextLine, text: line.slice(1) });
            nextLine += 1;
        } else if (!line.startsWith('-')) {
            nextLine += 1;
        }
    }
    return additions;
}

function createFinding(code, entry, line, message) {
    return { code, file: entry.relativePath, line, message };
}

function documentedExcludedFeatureIds(repositoryRoot) {
    const documentPath = path.join(repositoryRoot, SCOPE_DOCUMENT_PATH);
    const document = fs.readFileSync(documentPath, 'utf8');
    const match = /```json\s*(\[[\s\S]*?\])\s*```/.exec(document);
    if (!match) throw new Error(`${SCOPE_DOCUMENT_PATH} must contain an excluded-feature JSON array.`);
    const ids = JSON.parse(match[1]);
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) {
        throw new Error(`${SCOPE_DOCUMENT_PATH} excluded-feature JSON must be an array of strings.`);
    }
    return ids;
}

function collectPolicyDriftFindings(repositoryRoot) {
    const documentedIds = documentedExcludedFeatureIds(repositoryRoot);
    const codeIds = EXCLUDED_FEATURES.map((feature) => feature.id);
    if (documentedIds.length === codeIds.length && documentedIds.every((id, index) => id === codeIds[index])) {
        return [];
    }
    return [{
        code: 'SCOPE_POLICY_DRIFT',
        file: SCOPE_DOCUMENT_PATH,
        line: 0,
        message: 'documented excluded-feature JSON array must exactly match the executable policy IDs',
    }];
}

function collectFeatureFindings(repositoryRoot, base, entries) {
    const findings = [];
    for (const entry of entries) {
        if (!isProductOrConfigPath(entry.relativePath)) continue;
        const isLegacyPath = LEGACY_PATH_ALLOWLIST.has(entry.relativePath);
        for (const feature of EXCLUDED_FEATURES) {
            if (!isLegacyPath && feature.path.test(entry.relativePath)) {
                findings.push(createFinding(feature.code, entry, 0, `new excluded feature path: ${feature.id}`));
            }
        }
        for (const added of addedLines(repositoryRoot, base, entry)) {
            for (const feature of EXCLUDED_FEATURES) {
                if (feature.content.test(added.text)) {
                    findings.push(createFinding(feature.code, entry, added.line, `new excluded feature usage: ${feature.id}`));
                }
            }
        }
    }
    return findings;
}

function jsonValueFragments(line) {
    const match = /^\s*"(?:\\.|[^"\\])*"\s*:\s*("(?:\\.|[^"\\])*")\s*[,}]?\s*$/.exec(line);
    if (!match) return [];
    try {
        return [JSON.parse(match[1])];
    } catch {
        return [];
    }
}

function htmlTextFragments(line) {
    return [line.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]*>/g, ' ')];
}

function jsxTextFragments(line) {
    const fragments = [];
    for (const match of line.matchAll(/>([^<>{]+)</g)) fragments.push(match[1]);
    for (const match of line.matchAll(/\b(?:title|aria-label|placeholder|alt|label|description)\s*=\s*(?:{\s*)?(["'])(.*?)\1/g)) {
        fragments.push(match[2]);
    }
    for (const match of line.matchAll(/\b(?:alert|confirm|prompt|toast\.(?:success|error|info|warning))\s*\(\s*(["'])(.*?)\1/g)) {
        fragments.push(match[2]);
    }
    return fragments;
}

function publicTextFragments(relativePath, line) {
    if (/^frontend\/src\/i18n\/locales\/[^/]+\.json$/i.test(relativePath)) return jsonValueFragments(line);
    if (/\.(?:tsx|jsx)$/i.test(relativePath)) return jsxTextFragments(line);
    if (/\.html?$/i.test(relativePath)) return htmlTextFragments(line);
    if (/\.md$/i.test(relativePath)) return [line.replace(/<!--.*?-->/g, '')];
    return [];
}

function collectClaimFindings(repositoryRoot, base, entries) {
    const findings = [];
    for (const entry of entries) {
        if (!isPublicClaimSurface(entry.relativePath)) continue;
        for (const added of addedLines(repositoryRoot, base, entry)) {
            for (const fragment of publicTextFragments(entry.relativePath, added.text)) {
                for (const claim of CLAIM_POLICIES) {
                    if (claim.pattern.test(fragment)) {
                        findings.push(createFinding(
                            claim.code,
                            entry,
                            added.line,
                            `new public claim requires ${claim.evidence} before this scope contract may be changed`,
                        ));
                    }
                }
            }
        }
    }
    return findings;
}

function collectScopeFindings({ repositoryRoot = REPOSITORY_ROOT, base }) {
    verifyBase(repositoryRoot, base);
    const entries = changedEntries(repositoryRoot, base);
    return [
        ...collectPolicyDriftFindings(repositoryRoot),
        ...collectFeatureFindings(repositoryRoot, base, entries),
        ...collectClaimFindings(repositoryRoot, base, entries),
    ];
}

function formatFinding(finding) {
    const location = finding.line > 0 ? `${finding.file}:${finding.line}` : finding.file;
    return `- [${finding.code}] ${location} — ${finding.message}`;
}

if (require.main === module) {
    try {
        const { base, repositoryRoot } = parseArguments(process.argv.slice(2));
        const findings = collectScopeFindings({ repositoryRoot, base });
        if (findings.length > 0) {
            console.error(`Neryth_prod_12Aug scope check failed (${findings.length} finding(s)):`);
            for (const finding of findings) console.error(formatFinding(finding));
            process.exitCode = 1;
        } else {
            console.log(`Neryth_prod_12Aug scope check passed against ${base}.`);
        }
    } catch (error) {
        console.error(`Neryth_prod_12Aug scope check could not run: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 2;
    }
}

module.exports = {
    CLAIM_POLICIES,
    EXCLUDED_FEATURES,
    LEGACY_PATH_ALLOWLIST,
    collectScopeFindings,
    parseArguments,
};
