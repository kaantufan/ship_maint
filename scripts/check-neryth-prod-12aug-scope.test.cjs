'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { afterEach, test } = require('node:test');

const checkerPath = path.resolve(__dirname, 'check-neryth-prod-12aug-scope.cjs');
const temporaryDirectories = [];

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

function write(root, relativePath, contents) {
    const target = path.join(root, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
}

function git(root, ...args) {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
}

function commit(root, message) {
    git(root, 'add', '.');
    git(
        root,
        '-c',
        'user.name=Scope Guard Test',
        '-c',
        'user.email=scope-guard@example.invalid',
        'commit',
        '-qm',
        message,
    );
    return git(root, 'rev-parse', 'HEAD');
}

function fixture() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-prod-12aug-scope-'));
    temporaryDirectories.push(root);
    git(root, 'init', '-q');
    write(root, 'backend/src/work-orders.ts', 'export const existing = true;\n');
    write(root, 'docker-compose.prod.yml', 'WHATSAPP_ACCESS_TOKEN=${WHATSAPP_ACCESS_TOKEN:-}\n');
    const base = commit(root, 'baseline');
    return { root, base };
}

function runChecker(root, base) {
    return spawnSync(process.execPath, [checkerPath, '--repo', root, '--base', base], {
        cwd: root,
        encoding: 'utf8',
    });
}

test('CLI accepts an ordinary product change and untouched allowlisted legacy config', () => {
    const { root, base } = fixture();
    write(root, 'backend/src/work-orders.ts', 'export const existing = true;\nexport const added = true;\n');
    const result = runChecker(root, base);

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Neryth_prod_12Aug scope check passed/);
});

const excludedFeatureFixtures = [
    ['WhatsApp integration', 'backend/src/services/whatsappService.ts', 'export const send = () => true;\n', 'EXCLUDED_WHATSAPP'],
    ['billing provider', 'backend/src/services/billing.ts', "import Stripe from 'stripe';\n", 'EXCLUDED_BILLING_PROVIDER'],
    ['invoice automation', 'backend/src/services/invoices.ts', 'export const invoiceAutomation = true;\n', 'EXCLUDED_INVOICE_AUTOMATION'],
    ['paywall', 'frontend/src/components/Paywall.tsx', 'export const Paywall = () => null;\n', 'EXCLUDED_PAYWALL'],
    ['telemetry ingest', 'backend/src/services/telemetry.ts', 'export const telemetryIngest = true;\n', 'EXCLUDED_TELEMETRY_INGEST'],
    ['OCR model', 'backend/src/services/ocr.ts', "import Tesseract from 'tesseract.js';\n", 'EXCLUDED_OCR_MODEL'],
    ['edge or sensor runtime', 'backend/src/services/sensorRuntime.ts', "import mqtt from 'mqtt';\n", 'EXCLUDED_EDGE_SENSOR_RUNTIME'],
];

for (const [name, relativePath, source, expectedCode] of excludedFeatureFixtures) {
    test(`CLI rejects new ${name}`, () => {
        const { root, base } = fixture();
        write(root, relativePath, source);

        const result = runChecker(root, base);

        assert.equal(result.status, 1, result.stdout);
        assert.match(result.stderr, new RegExp(expectedCode));
        assert.match(result.stderr, new RegExp(relativePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    });
}

test('CLI rejects a new excluded setting in an allowlisted legacy config file', () => {
    const { root, base } = fixture();
    write(
        root,
        'docker-compose.prod.yml',
        'WHATSAPP_ACCESS_TOKEN=${WHATSAPP_ACCESS_TOKEN:-}\nSTRIPE_SECRET_KEY=${STRIPE_SECRET_KEY:-}\n',
    );

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /EXCLUDED_BILLING_PROVIDER/);
    assert.doesNotMatch(result.stderr, /WHATSAPP_ACCESS_TOKEN/);
});

test('CLI rejects new public claims and states the evidence level required to unfreeze them', () => {
    const { root, base } = fixture();
    write(root, 'landing_page/index.html', '<p>Works offline with AI predictive maintenance on mobile.</p>\n');
    write(root, 'frontend/src/pages/Branding.tsx', 'export const copy = "Use your custom domain";\n');

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /UNVERIFIED_CLAIM_OFFLINE/);
    assert.match(result.stderr, /RUNTIME_DEVICE_SYNC/);
    assert.match(result.stderr, /UNVERIFIED_CLAIM_AI/);
    assert.match(result.stderr, /RUNTIME_MODEL_EVALUATION/);
    assert.match(result.stderr, /UNVERIFIED_CLAIM_PREDICTIVE/);
    assert.match(result.stderr, /VALIDATED_PREDICTIVE_EVALUATION/);
    assert.match(result.stderr, /UNVERIFIED_CLAIM_MOBILE/);
    assert.match(result.stderr, /DEVICE_VALIDATION/);
    assert.match(result.stderr, /UNVERIFIED_CLAIM_CUSTOM_DOMAIN/);
    assert.match(result.stderr, /PRODUCTION_DNS_VALIDATION/);
});
