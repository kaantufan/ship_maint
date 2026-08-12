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
    // These files define negative policy fixtures/checkers. Scanning their
    // literal forbidden vocabulary would make the guard fail on its own
    // machine-readable deny list rather than on product runtime code.
    'scripts/check-core-module-contracts.cjs',
    'scripts/check-core-module-contracts.test.cjs',
    'scripts/check-mobile-integration-map.cjs',
    'scripts/check-mobile-integration-map.test.cjs',
    'zapier-integration/contract.test.cjs',
]);

const EXCLUDED_FEATURES = Object.freeze([
    Object.freeze({
        id: 'whatsapp-integration',
        code: 'EXCLUDED_WHATSAPP',
        lockPackages: ['whatsapp-web.js', 'whatsapp', '@whiskeysockets/baileys'],
        path: /(?:^|\/)(?:[^/]*whats[-_]?app[^/]*|webhooks\/[^/]*whats[-_]?app[^/]*)(?:$|[./_-])/i,
        content: /\bwhats[-_]?app(?:[-_]?webhook)?\b|\b(?:send|receive|register)[-_ ]?whats[-_]?app\b|\bWHATSAPP_[A-Z0-9_]+\b/i,
    }),
    Object.freeze({
        id: 'billing-provider-integration',
        code: 'EXCLUDED_BILLING_PROVIDER',
        lockPackages: ['stripe', 'paddle', 'braintree', 'adyen', 'iyzico', 'paytr', 'paypal', 'revenuecat'],
        path: /(?:^|\/)(?:[^/]*(?:stripe|paddle|braintree|adyen|iyzico|paytr|paypal|revenuecat|payment[-_]?(?:automation|service)|billing[-_]?workflow)[^/]*)(?:$|[./_-])/i,
        content: /\b(?:stripe|paddle|braintree|adyen|iyzico|paytr|paypal|revenuecat)\b|\b(?:payment|billing)[-_ ]?(?:automation|workflow|processor|provider|integration)\b|\b(?:paymentAutomation|billingWorkflow|paymentService|chargeCard|chargePayment|processCardPayment|authorizePayment|capturePayment)\b|\b(?:STRIPE|PADDLE|BRAINTREE|ADYEN|IYZICO|PAYTR|PAYPAL|REVENUECAT)_[A-Z0-9_]+\b/i,
    }),
    Object.freeze({
        id: 'invoice-automation',
        code: 'EXCLUDED_INVOICE_AUTOMATION',
        lockPackages: ['invoice-automation', 'recurring-invoice'],
        path: /(?:^|\/)(?:[^/]*(?:invoice[-_]?(?:automation|scheduler)|automated[-_]?invoices?)[^/]*)(?:$|[./_-])/i,
        content: /\binvoice[-_ ]?automation\b|\bautomate(?:d)?[-_ ]?invoices?\b|\b(?:invoiceAutomation|scheduleRecurringInvoice|scheduleInvoice|recurringInvoice|autoIssueInvoice)\b/i,
    }),
    Object.freeze({
        id: 'paywall',
        code: 'EXCLUDED_PAYWALL',
        lockPackages: ['paywall', 'subscription-gate', 'entitlement-gate'],
        path: /(?:^|\/)(?:[^/]*(?:paywall|subscription[-_]?gate|access[-_]?gate|entitlement[-_]?gate)[^/]*)(?:$|[./_-])/i,
        content: /\bpaywall\b|\bsubscription[-_ ]?gate\b|\b(?:requireSubscription|subscriptionRequired|hasPaidPlan|paidPlan|premiumAccess|entitlementGate)\b/i,
    }),
    Object.freeze({
        id: 'telemetry-ingest',
        code: 'EXCLUDED_TELEMETRY_INGEST',
        lockPackages: ['telemetry-client', 'telemetry-webhook', '@neryth/telemetry'],
        path: /(?:^|\/)(?:[^/]*(?:telemetry|external[-_]?telemetry)[^/]*)(?:$|[./_-])/i,
        content: /\btelemetry[-_ ]?(?:ingest(?:ion)?|collector|processor|processing|webhook|client)\b|\b(?:ingest|process|receive|forward|push)[-_ ]?telemetry\b|\b(?:telemetryIngest|telemetryProcessor|externalTelemetry|telemetryWebhook|telemetryClient|receiveTelemetry)\b/i,
    }),
    Object.freeze({
        id: 'ocr-model',
        code: 'EXCLUDED_OCR_MODEL',
        lockPackages: ['tesseract', 'tesseract.js', 'paddleocr', 'easyocr', '@google-cloud/vision', '@aws-sdk/client-textract'],
        path: /(?:^|\/)(?:[^/]*(?:ocr(?:[-_]?model)?|tesseract|paddleocr|easyocr|google[-_]?vision|textract)[^/]*)(?:$|[./_-])/i,
        content: /\b(?:tesseract(?:\.js)?|paddleocr|easyocr|google[-_ ]?(?:cloud[-_ ]?)?vision|textract(?:client)?)\b|@(?:google-cloud\/vision|aws-sdk\/client-textract)\b|\bocr[-_ ]?(?:model|engine)\b/i,
    }),
    Object.freeze({
        id: 'edge-or-sensor-runtime',
        code: 'EXCLUDED_EDGE_SENSOR_RUNTIME',
        lockPackages: ['mqtt', 'modbus-serial', 'node-opcua', '@edge-runtime/vm'],
        path: /(?:^|\/)(?:[^/]*(?:edge[-_]?runtime|sensor(?:[-_]?(?:runtime|gateway|client|service))?)[^/]*)(?:$|[./_-])/i,
        content: /\b(?:mqtt|modbus|opc[-_ ]?ua)\b|\b(?:edge|sensor)[-_ ]?(?:runtime|gateway|client)\b|\b(?:sensorRuntime|sensorGateway|sensorClient|readSensor|pollSensor|collectSensorData)\b/i,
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
        && !isTestPath(relativePath)
        && (/^(?:backend|frontend|mobile|shared|landing_page|landing_page_v7_animation_final_30_07|promotional-site|zapier-integration|scripts)\//.test(relativePath)
        || /(?:^|\/)(?:\.env(?:\.|$)|docker-compose(?:\.|$)|package\.json$)/.test(relativePath)
        );
}

function isTestPath(relativePath) {
    return /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(relativePath);
}

function isPublicClaimSurface(relativePath) {
    return !isTestPath(relativePath)
        && (/^(?:landing_page|landing_page_v7_animation_final_30_07|promotional-site|docs\/marketing)\//.test(relativePath)
        || /^frontend\/src\/(?:pages|components)\/.+\.(?:[cm]?[jt]sx?|html)$/i.test(relativePath)
        || /^mobile\/src\/(?:screens|components)\/.+\.(?:[cm]?[jt]sx?|html)$/i.test(relativePath)
        || /^frontend\/src\/i18n\/locales\/[^/]+\.json$/i.test(relativePath));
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

function lockfileFeatureContent(relativePath, repositoryRoot) {
    if (!/(?:^|\/)package-lock\.json$/i.test(relativePath)) return null;
    try {
        const lockfile = JSON.parse(fs.readFileSync(path.join(repositoryRoot, relativePath), 'utf8'));
        const root = lockfile?.packages?.[''] ?? {};
        const directMaps = [root.dependencies, root.devDependencies, root.optionalDependencies];
        const directPackages = new Set();
        for (const dependencies of directMaps) {
            if (!dependencies || typeof dependencies !== 'object' || Array.isArray(dependencies)) continue;
            for (const name of Object.keys(dependencies)) directPackages.add(name);
        }
        const installedPackages = new Set();
        for (const packagePath of Object.keys(lockfile?.packages ?? {})) {
            const nodeModulesIndex = packagePath.lastIndexOf('node_modules/');
            if (nodeModulesIndex >= 0) installedPackages.add(packagePath.slice(nodeModulesIndex + 'node_modules/'.length));
        }
        return EXCLUDED_FEATURES.filter((feature) => feature.lockPackages.some((packageName) => (
            directPackages.has(packageName) || installedPackages.has(packageName)
        )));
    } catch {
        return 'unparseable';
    }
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
            // npm lockfiles may carry optional peer metadata from Vitest. That
            // metadata is not an installed/runtime feature; only a direct
            // dependency or resolved node_modules entry is actionable.
            if (/(?:^|\/)package-lock\.json$/i.test(entry.relativePath)) continue;
            for (const feature of EXCLUDED_FEATURES) {
                if (feature.content.test(added.text)) {
                    findings.push(createFinding(feature.code, entry, added.line, `new excluded feature usage: ${feature.id}`));
                }
            }
        }
        const lockfileFeatures = lockfileFeatureContent(entry.relativePath, repositoryRoot);
        if (lockfileFeatures === 'unparseable') {
            findings.push(createFinding('UNPARSEABLE_PACKAGE_LOCK', entry, 0, 'changed package-lock.json could not be parsed; dependency scope scanning fails closed'));
        } else if (lockfileFeatures) {
            for (const feature of lockfileFeatures) {
                findings.push(createFinding(
                    feature.code,
                    entry,
                    0,
                    `lockfile resolves excluded ${feature.id} package as a direct or installed dependency`,
                ));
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

// The line-oriented scanner above intentionally remains as a compatibility
// fallback for old fixtures. The guarded implementation below scans the
// complete addition, handles multiline/array/template copy, and fails closed
// when a changed public surface is malformed.
function stripCommentsAndImports(text) {
    return text
        .replace(/\/\/.*$/gm, '')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n')
        .filter((line) => {
            const trimmed = line.trim();
            return !/^import\b/.test(trimmed)
                && !/^export\s+\{/.test(trimmed)
                && !/^export\s+.*\s+from\s+['"]/.test(trimmed);
        })
        .join('\n');
}

function decodePublicLiteral(text) {
    return text
        .replace(/\\u\{([0-9a-f]{1,6})\}/gi, (match, codePoint) => {
            const value = Number.parseInt(codePoint, 16);
            return value <= 0x10ffff ? String.fromCodePoint(value) : match;
        })
        .replace(/\\u([0-9a-f]{4})/gi, (match, codeUnit) => String.fromCharCode(Number.parseInt(codeUnit, 16)))
        .replace(/\\x([0-9a-f]{2})/gi, (match, codeUnit) => String.fromCharCode(Number.parseInt(codeUnit, 16)))
        .replace(/\\(['"`\\])/g, '$1');
}

function guardedStringLiteralFragments(text) {
    const fragments = [];
    const source = stripCommentsAndImports(text);
    for (const match of source.matchAll(/(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/g)) {
        // Translation keys are identifiers, not public copy. Their namespace
        // may contain a claim word (for example `offline.syncPending`) and
        // must not be mistaken for a marketing/product assertion.
        const decoded = decodePublicLiteral(match[2]);
        if (!/^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)+$/i.test(decoded)) {
            fragments.push(decoded);
        }
    }
    // Resolve adjacent literal concatenation without evaluating arbitrary
    // source (`'off' + 'line'`). This closes the same claim bypass as literal
    // array joins while keeping the scope checker non-executing.
    for (const match of source.matchAll(/(['"`])((?:\\.|(?!\1)[\s\S])*?)\1\s*\+\s*(['"`])((?:\\.|(?!\3)[\s\S])*?)\3/g)) {
        fragments.push(`${decodePublicLiteral(match[2])}${decodePublicLiteral(match[4])}`);
    }
    // Resolve the small, non-executing composition pattern commonly used for
    // public copy (`['off', 'line'].join('')`). This is intentionally narrow:
    // arbitrary code is never evaluated by a scope gate.
    for (const match of source.matchAll(/\[\s*([\s\S]*?)\]\s*\.join\(\s*(['"])(.*?)\2\s*\)/g)) {
        const pieces = [...match[1].matchAll(/(['"])((?:\\.|(?!\1)[\s\S])*?)\1/g)].map((piece) => piece[2]);
        if (pieces.length > 0) fragments.push(decodePublicLiteral(pieces.join(match[3])));
    }
    return fragments;
}

function guardedJsxTextFragments(text) {
    const fragments = guardedStringLiteralFragments(text);
    const source = stripCommentsAndImports(text);
    let jsxTextOpen = false;
    let jsxTagOpen = false;
    for (const line of source.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        for (const match of line.matchAll(/>([^<>{]+)</g)) fragments.push(decodePublicLiteral(match[1]));
        const closing = /<\s*\//.test(trimmed);
        const opening = /<\s*[A-Za-z][^>]*>/.test(trimmed) && !/\/\s*>/.test(trimmed);
        if (/^<\s*[A-Za-z]/.test(trimmed) && !trimmed.includes('>')) jsxTagOpen = true;
        if (jsxTagOpen && trimmed.includes('>')) {
            jsxTagOpen = false;
            if (!/\/\s*>/.test(trimmed)) jsxTextOpen = true;
        }
        if (opening) jsxTextOpen = true;
        if (jsxTextOpen && !/[=;{}]|^</.test(trimmed)) {
            fragments.push(decodePublicLiteral(trimmed.replace(/<[^>]*>/g, ' ')));
        }
        if (closing) jsxTextOpen = false;
    }
    return fragments;
}

function guardedPublicTextFragments(relativePath, text) {
    if (/^frontend\/src\/i18n\/locales\/[^/]+\.json$/i.test(relativePath)) {
        return guardedStringLiteralFragments(text);
    }
    if (/\.(?:tsx|jsx)$/i.test(relativePath)) return guardedJsxTextFragments(text);
    if (/\.(?:[cm]?[jt]s)$/i.test(relativePath)) return guardedStringLiteralFragments(text);
    if (/\.html?$/i.test(relativePath)) return [decodePublicLiteral(stripCommentsAndImports(text).replace(/<[^>]*>/g, ' '))];
    if (/\.md$/i.test(relativePath)) return [decodePublicLiteral(stripCommentsAndImports(text))];
    return [];
}

function hasUnterminatedLiteral(text) {
    const source = stripCommentsAndImports(text);
    let quote = null;
    let escaped = false;
    for (let index = 0; index < source.length; index += 1) {
        const character = source[index];
        if (escaped) {
            escaped = false;
            continue;
        }
        if (character === '\\' && quote) {
            escaped = true;
            continue;
        }
        if (quote) {
            if (character === quote) quote = null;
            continue;
        }
        if (character === '`' || character === '"') {
            quote = character;
            continue;
        }
        if (character === "'") {
            const previous = source[index - 1] || '';
            if (/[,=(:\[{]/.test(previous)) quote = character;
        }
    }
    return quote !== null;
}

let cachedTypeScript;
function loadTypeScript() {
    if (cachedTypeScript !== undefined) return cachedTypeScript;
    for (const candidate of [
        'typescript',
        path.join(REPOSITORY_ROOT, 'backend/node_modules/typescript'),
        path.join(REPOSITORY_ROOT, 'frontend/node_modules/typescript'),
    ]) {
        try {
            cachedTypeScript = require(candidate);
            return cachedTypeScript;
        } catch {
            // Try the next local dependency root; absence is handled fail-closed.
        }
    }
    cachedTypeScript = null;
    return cachedTypeScript;
}

function publicSourceSyntaxError(relativePath, text) {
    if (!/\.(?:[cm]?[jt]sx?)$/i.test(relativePath)) return null;
    const typescript = loadTypeScript();
    if (!typescript) return 'TypeScript parser dependency is unavailable';
    const scriptKind = /\.tsx$/i.test(relativePath)
        ? typescript.ScriptKind.TSX
        : /\.jsx$/i.test(relativePath)
            ? typescript.ScriptKind.JSX
            : /\.m?js$/i.test(relativePath)
                ? typescript.ScriptKind.JS
                : typescript.ScriptKind.TS;
    const sourceFile = typescript.createSourceFile(
        relativePath,
        text,
        typescript.ScriptTarget.Latest,
        true,
        scriptKind,
    );
    return sourceFile.parseDiagnostics.length > 0 ? 'public source failed syntax parsing' : null;
}

function hasAmbiguousPublicComposition(text) {
    const source = stripCommentsAndImports(text);
    // Literal array joins are normalized above. Any other separator is an
    // unevaluated expression and must fail closed rather than hide a claim.
    if (/\]\s*\.join\(\s*(?!['"])/.test(source)) return true;
    // A concatenation rendered directly in JSX cannot be safely evaluated by
    // this non-executing checker unless every operand is a literal. Reject the
    // ambiguous expression before it can hide a composed public claim.
    const literalToken = String.raw`(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\`(?:\\.|[^\`\\$]|\$(?!\{))*\`)`;
    const literalConcatenation = new RegExp(`^\\s*${literalToken}(?:\\s*\\+\\s*${literalToken})+\\s*$`);
    for (const match of source.matchAll(/>\s*\{\s*([^{}]+?)\s*\}\s*</g)) {
        const expression = match[1].trim();
        if (/\+/.test(expression) && !literalConcatenation.test(expression)) return true;
    }
    // A runtime template/concatenation is only a public-copy ambiguity when
    // its result is actually rendered as JSX children. Class names, DOM ids,
    // URLs, CSS values and internal paths are intentionally not treated as
    // public claims; this keeps the fail-closed rule precise instead of
    // rejecting ordinary UI implementation templates.
    const renderedVariable = (name) => new RegExp(`>\\s*\\{\\s*${name}\\s*\\}\\s*<`).test(source);
    const runtimeTemplate = /\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*`[\s\S]*?\$\{[\s\S]*?\}[\s\S]*?`/g;
    for (const match of source.matchAll(runtimeTemplate)) {
        if (renderedVariable(match[1])) return true;
    }
    if (/>\s*\{\s*`[\s\S]*?\$\{[\s\S]*?\}[\s\S]*?`\s*\}\s*</.test(source)) return true;
    const runtimeConcat = /\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:[A-Za-z_$][A-Za-z0-9_$]*\s*\+\s*(?:['"`]|[A-Za-z_$])|['"`][^\n]*?['"`]\s*\+\s*[A-Za-z_$][A-Za-z0-9_$]*)/g;
    for (const match of source.matchAll(runtimeConcat)) {
        if (renderedVariable(match[1])) return true;
    }
    return false;
}

function guardedClaimFindings(repositoryRoot, base, entries) {
    const findings = [];
    for (const entry of entries) {
        if (!isPublicClaimSurface(entry.relativePath)) continue;
        const absolutePath = path.join(repositoryRoot, entry.relativePath);
        const currentText = fs.existsSync(absolutePath) ? fs.readFileSync(absolutePath, 'utf8') : '';
        const additions = addedLines(repositoryRoot, base, entry);
        const addedText = additions.map(({ text }) => text).join('\n');
        let unparseable = false;
        if (/^frontend\/src\/i18n\/locales\/[^/]+\.json$/i.test(entry.relativePath)) {
            try {
                JSON.parse(currentText);
            } catch {
                findings.push(createFinding('UNPARSEABLE_PUBLIC_SURFACE', entry, 0, 'changed locale JSON could not be parsed; claim scanning fails closed'));
                unparseable = true;
            }
        } else if (
            publicSourceSyntaxError(entry.relativePath, currentText)
            || hasAmbiguousPublicComposition(currentText)
        ) {
            findings.push(createFinding('UNPARSEABLE_PUBLIC_SURFACE', entry, 0, 'changed public source contains an unterminated literal; claim scanning fails closed'));
            unparseable = true;
        }
        for (const fragment of guardedPublicTextFragments(entry.relativePath, addedText)) {
            for (const claim of CLAIM_POLICIES) {
                if (claim.pattern.test(fragment)) {
                    findings.push(createFinding(claim.code, entry, additions[0]?.line || 0, `new public claim requires ${claim.evidence} before this scope contract may be changed`));
                }
            }
        }
        // Keep scanning recoverable fragments after a parser warning so the
        // report contains both the fail-closed reason and any visible claims.
        void unparseable;
    }
    return findings;
}

function collectScopeFindings({ repositoryRoot = REPOSITORY_ROOT, base }) {
    verifyBase(repositoryRoot, base);
    const entries = changedEntries(repositoryRoot, base);
    return [
        ...collectPolicyDriftFindings(repositoryRoot),
        ...collectFeatureFindings(repositoryRoot, base, entries),
        ...guardedClaimFindings(repositoryRoot, base, entries),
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
