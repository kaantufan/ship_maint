'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { afterEach, test } = require('node:test');

const checkerPath = path.resolve(__dirname, 'check-neryth-prod-12aug-scope.cjs');
const temporaryDirectories = [];
const EXCLUDED_FEATURE_IDS = [
    'whatsapp-integration',
    'billing-provider-integration',
    'invoice-automation',
    'paywall',
    'telemetry-ingest',
    'ocr-model',
    'edge-or-sensor-runtime',
];

function scopeDocument(ids = EXCLUDED_FEATURE_IDS) {
    return [
        '# Scope',
        '',
        '## Excluded features (machine-readable, exact)',
        '',
        '```json',
        JSON.stringify(ids, null, 2),
        '```',
        '',
    ].join('\n');
}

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
    write(root, 'docs/specs/NERYTH_PROD_12AUG_SCOPE.md', scopeDocument());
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

test('CLI does not self-trigger on negative policy vocabulary or test-only copy', () => {
    const { root, base } = fixture();
    write(root, 'scripts/check-core-module-contracts.cjs', "const forbidden = 'whatsapp business telemetry ingest';\n");
    write(root, 'zapier-integration/contract.test.cjs', "assert.match('whatsapp', /whatsapp/);\n");
    write(root, 'frontend/src/components/OfflineBanner.test.tsx', "expect('Changes require an online connection').toBeTruthy();\n");

    const result = runChecker(root, base);

    assert.equal(result.status, 0, result.stderr || result.stdout);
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
    write(root, 'frontend/src/pages/Branding.tsx', 'export const Branding = () => <p>Use your custom domain</p>;\n');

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

const reviewBypassFixtures = [
    ['automatic payment path', 'backend/src/services/paymentAutomation.ts', 'export const enabled = true;\n', 'EXCLUDED_BILLING_PROVIDER'],
    ['billing workflow path', 'backend/src/services/billingWorkflow.ts', 'export const enabled = true;\n', 'EXCLUDED_BILLING_PROVIDER'],
    ['external telemetry processor path', 'backend/src/services/telemetryProcessor.ts', 'export const enabled = true;\n', 'EXCLUDED_TELEMETRY_INGEST'],
    ['Google Vision OCR import', 'backend/src/services/ocr.ts', "import vision from '@google-cloud/vision';\n", 'EXCLUDED_OCR_MODEL'],
    ['shared integration runtime', 'shared/telemetryProcessor.ts', 'export const enabled = true;\n', 'EXCLUDED_TELEMETRY_INGEST'],
    ['Zapier integration runtime', 'zapier-integration/src/paymentAutomation.ts', 'export const enabled = true;\n', 'EXCLUDED_BILLING_PROVIDER'],
    ['scripted sensor runtime', 'scripts/sensor-runtime.mjs', "import mqtt from 'mqtt';\n", 'EXCLUDED_EDGE_SENSOR_RUNTIME'],
];

for (const [name, relativePath, source, expectedCode] of reviewBypassFixtures) {
    test(`CLI rejects review bypass: ${name}`, () => {
        const { root, base } = fixture();
        write(root, relativePath, source);

        const result = runChecker(root, base);

        assert.equal(result.status, 1, result.stdout);
        assert.match(result.stderr, new RegExp(expectedCode));
    });
}

test('CLI rejects i18n locale claims', () => {
    const { root, base } = fixture();
    write(
        root,
        'frontend/src/i18n/locales/en.json',
        JSON.stringify({ hero: 'Works offline with AI predictive maintenance on mobile and your custom domain.' }, null, 2),
    );

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    for (const code of [
        'UNVERIFIED_CLAIM_OFFLINE',
        'UNVERIFIED_CLAIM_AI',
        'UNVERIFIED_CLAIM_PREDICTIVE',
        'UNVERIFIED_CLAIM_MOBILE',
        'UNVERIFIED_CLAIM_CUSTOM_DOMAIN',
    ]) {
        assert.match(result.stderr, new RegExp(code));
    }
});

test('claim scanner ignores comments, identifiers, and imports that are not public copy', () => {
    const { root, base } = fixture();
    write(
        root,
        'frontend/src/pages/Implementation.tsx',
        [
            "import { offline } from '../lib/offline';",
            '// AI predictive mobile custom domain offline',
            'const mobile = false;',
            "export const Implementation = () => <main>{t('offline.syncPending')}Ready</main>;",
            '',
        ].join('\n'),
    );

    const result = runChecker(root, base);

    assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('CLI fails when the documented excluded-feature array drifts from the code policy', () => {
    const { root, base } = fixture();
    write(root, 'docs/specs/NERYTH_PROD_12AUG_SCOPE.md', scopeDocument([...EXCLUDED_FEATURE_IDS, 'surprise']));

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /SCOPE_POLICY_DRIFT/);
});

const semanticExclusionFixtures = [
    ['WhatsApp webhook naming', 'backend/src/services/whatsAppWebhook.ts', 'export const receiveWhatsApp = () => true;\n', 'EXCLUDED_WHATSAPP'],
    ['card charging payment service', 'backend/src/services/paymentService.ts', 'export function chargeCard() { return true; }\n', 'EXCLUDED_BILLING_PROVIDER'],
    ['recurring invoice scheduler', 'backend/src/services/invoiceScheduler.ts', 'export function scheduleRecurringInvoice() { return true; }\n', 'EXCLUDED_INVOICE_AUTOMATION'],
    ['paid-plan access gate', 'frontend/src/components/AccessGate.tsx', 'const hasPaidPlan = false;\nexport const AccessGate = () => hasPaidPlan ? null : null;\n', 'EXCLUDED_PAYWALL'],
    ['telemetry webhook receiver', 'backend/src/services/telemetryWebhook.ts', 'export const receiveTelemetry = () => true;\n', 'EXCLUDED_TELEMETRY_INGEST'],
    ['telemetry client', 'backend/src/services/telemetryClient.ts', 'export const telemetryClient = {};\n', 'EXCLUDED_TELEMETRY_INGEST'],
    ['AWS Textract OCR client', 'backend/src/services/documents.ts', "import { TextractClient } from '@aws-sdk/client-textract';\n", 'EXCLUDED_OCR_MODEL'],
    ['generic sensor runtime file', 'backend/src/services/sensor.ts', 'export const poll = () => true;\n', 'EXCLUDED_EDGE_SENSOR_RUNTIME'],
];

for (const [name, relativePath, source, expectedCode] of semanticExclusionFixtures) {
    test(`CLI rejects semantic exclusion bypass: ${name}`, () => {
        const { root, base } = fixture();
        write(root, relativePath, source);

        const result = runChecker(root, base);

        assert.equal(result.status, 1, result.stdout);
        assert.match(result.stderr, new RegExp(expectedCode));
    });
}

test('claim scanner rejects multiline JSX text and attributes', () => {
    const { root, base } = fixture();
    write(
        root,
        'frontend/src/pages/MultilineClaim.tsx',
        [
            'export const MultilineClaim = () => (',
            '  <section',
            '    aria-label="Manage your',
            '      custom domain"',
            '  >',
            '    Works',
            '    offline with AI',
            '    predictive maintenance on',
            '    mobile',
            '  </section>',
            ');',
            '',
        ].join('\n'),
    );

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    for (const code of [
        'UNVERIFIED_CLAIM_OFFLINE',
        'UNVERIFIED_CLAIM_AI',
        'UNVERIFIED_CLAIM_PREDICTIVE',
        'UNVERIFIED_CLAIM_MOBILE',
        'UNVERIFIED_CLAIM_CUSTOM_DOMAIN',
    ]) {
        assert.match(result.stderr, new RegExp(code));
    }
});

test('claim scanner rejects JSX children variables and template literals', () => {
    const { root, base } = fixture();
    write(
        root,
        'frontend/src/pages/VariableClaim.tsx',
        [
            'const headline = `Predictive maintenance for ${"mobile"} teams`;',
            "const childCopy = ['Works offline', 'with AI'].join(' ');",
            'export const VariableClaim = () => <section>{headline}{childCopy}</section>;',
            '',
        ].join('\n'),
    );

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /UNVERIFIED_CLAIM_OFFLINE/);
    assert.match(result.stderr, /UNVERIFIED_CLAIM_AI/);
    assert.match(result.stderr, /UNVERIFIED_CLAIM_PREDICTIVE/);
    assert.match(result.stderr, /UNVERIFIED_CLAIM_MOBILE/);
});

test('claim scanner rejects literal copy in public .ts and .js page modules', () => {
    const { root, base } = fixture();
    write(root, 'frontend/src/pages/ClaimCopy.ts', "export const heading = 'Use your custom domain on mobile';\n");
    write(root, 'frontend/src/pages/ClaimCopy.js', "export const summary = 'Works offline with AI predictive maintenance';\n");

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /UNVERIFIED_CLAIM_OFFLINE/);
    assert.match(result.stderr, /UNVERIFIED_CLAIM_AI/);
    assert.match(result.stderr, /UNVERIFIED_CLAIM_PREDICTIVE/);
    assert.match(result.stderr, /UNVERIFIED_CLAIM_MOBILE/);
    assert.match(result.stderr, /UNVERIFIED_CLAIM_CUSTOM_DOMAIN/);
});

test('claim scanner rejects locale array values at every nesting level', () => {
    const { root, base } = fixture();
    write(
        root,
        'frontend/src/i18n/locales/en.json',
        JSON.stringify({ hero: ['Works offline', { detail: ['AI predictive maintenance on mobile', 'Use your custom domain'] }] }, null, 2),
    );

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    for (const code of [
        'UNVERIFIED_CLAIM_OFFLINE',
        'UNVERIFIED_CLAIM_AI',
        'UNVERIFIED_CLAIM_PREDICTIVE',
        'UNVERIFIED_CLAIM_MOBILE',
        'UNVERIFIED_CLAIM_CUSTOM_DOMAIN',
    ]) {
        assert.match(result.stderr, new RegExp(code));
    }
});

test('claim scanner covers the landing_page_v7_animation_final_30_07 public tree', () => {
    const { root, base } = fixture();
    write(
        root,
        'landing_page_v7_animation_final_30_07/assets/copy.js',
        "export const hero = 'Works offline with AI predictive maintenance on mobile and your custom domain';\n",
    );

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /UNVERIFIED_CLAIM_OFFLINE/);
    assert.match(result.stderr, /UNVERIFIED_CLAIM_CUSTOM_DOMAIN/);
});

test('claim scanner ignores comments and module import specifiers on public source surfaces', () => {
    const { root, base } = fixture();
    write(
        root,
        'frontend/src/pages/NonClaim.ts',
        [
            "import offlineClient from './offline';",
            "import { mobile } from './mobile';",
            "export { predictive } from './predictive';",
            '// Works offline with AI predictive maintenance on mobile and your custom domain.',
            '/* Another offline AI mobile custom domain note. */',
            'export const state = { mobile: false, offlineClient };',
            '',
        ].join('\n'),
    );

    const result = runChecker(root, base);

    assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('claim scanner fails closed when a changed public source or locale is unparseable', () => {
    const { root, base } = fixture();
    write(root, 'frontend/src/pages/BrokenClaim.ts', "export const heading = 'Works offline;\n");
    write(root, 'frontend/src/i18n/locales/en.json', '{"hero": ["AI predictive"}\n');

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /UNPARSEABLE_PUBLIC_SURFACE/);
});

test('claim scanner fails closed for malformed JS/TS syntax outside the simple fixture', () => {
    const { root, base } = fixture();
    write(
        root,
        'frontend/src/pages/BrokenReturn.ts',
        "export const Page = () => { return 'Works offline; }\n",
    );

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /UNPARSEABLE_PUBLIC_SURFACE/);
});

test('claim scanner resolves a joined public string without executing source', () => {
    const { root, base } = fixture();
    write(
        root,
        'frontend/src/pages/JoinedClaim.tsx',
        "export const JoinedClaim = () => <p>{['off', 'line'].join('')}</p>;\n",
    );

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /UNVERIFIED_CLAIM_OFFLINE/);
});

test('claim scanner decodes Unicode-escaped public claims', () => {
    const { root, base } = fixture();
    write(
        root,
        'frontend/src/pages/UnicodeClaim.tsx',
        String.raw`export const UnicodeClaim = () => <p>Works off\u006cine with AI</p>;
`,
    );

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /UNVERIFIED_CLAIM_OFFLINE/);
    assert.match(result.stderr, /UNVERIFIED_CLAIM_AI/);
});

test('claim scanner resolves literal-concatenated public claims', () => {
    const { root, base } = fixture();
    write(
        root,
        'frontend/src/pages/ConcatenatedClaim.tsx',
        "export const ConcatenatedClaim = () => <p>{'off'+'line'}</p>;\n",
    );

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /UNVERIFIED_CLAIM_OFFLINE/);
});

test('claim scanner fails closed for a direct rendered variable concatenation', () => {
    const { root, base } = fixture();
    write(
        root,
        'frontend/src/pages/DirectRuntimeConcat.tsx',
        [
            'const left = "off";',
            'const right = "line";',
            'export const DirectRuntimeConcat = () => <p>{left + right}</p>;',
            '',
        ].join('\n'),
    );

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /UNPARSEABLE_PUBLIC_SURFACE/);
});

test('claim scanner fails closed for a non-literal join separator', () => {
    const { root, base } = fixture();
    write(
        root,
        'frontend/src/pages/DynamicJoinClaim.tsx',
        "export const DynamicJoinClaim = () => <p>{['off', 'line'].join(String())}</p>;\n",
    );

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /UNPARSEABLE_PUBLIC_SURFACE/);
});

test('claim scanner fails closed for a template-literal join separator', () => {
    const { root, base } = fixture();
    const source = "export const TemplateJoinClaim = () => <p>{['off', 'line'].join("
        + String.fromCharCode(96) + String.fromCharCode(96)
        + ")}</p>;\n";
    write(root, 'frontend/src/pages/TemplateJoinClaim.tsx', source);

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /UNPARSEABLE_PUBLIC_SURFACE/);
});

test('claim scanner fails closed for variable and template-expression public composition', () => {
    const { root, base } = fixture();
    write(
        root,
        'frontend/src/pages/RuntimeComposedClaim.tsx',
        [
            'const prefix = "off";',
            'const suffix = "line";',
            'const headline = `${prefix}${suffix}`;',
            'export const RuntimeComposedClaim = () => <p>{headline}</p>;',
            '',
        ].join('\n'),
    );

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /UNPARSEABLE_PUBLIC_SURFACE/);
});

test('claim scanner permits internal UI templates that are not rendered public copy', () => {
    const { root, base } = fixture();
    write(
        root,
        'frontend/src/pages/ImplementationTemplate.tsx',
        [
            'const prefix = "off";',
            'const suffix = "line";',
            'const internalId = `${prefix}-${suffix}`;',
            'export const ImplementationTemplate = () => <p id={internalId}>Ready</p>;',
            '',
        ].join('\n'),
    );

    const result = runChecker(root, base);

    assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('scope checker ignores optional peer lockfile metadata without an installed edge runtime', () => {
    const { root, base } = fixture();
    write(root, 'shared/package-lock.json', JSON.stringify({
        lockfileVersion: 3,
        packages: {
            '': {
                devDependencies: { vitest: '^3.2.6' },
                peerDependencies: {
                    '@edge-runtime/vm': '*',
                    mqtt: '*',
                    stripe: '*',
                    'whatsapp-web.js': '*',
                    'telemetry-client': '*',
                    '@aws-sdk/client-textract': '*',
                },
                peerDependenciesMeta: {
                    '@edge-runtime/vm': { optional: true },
                    mqtt: { optional: true },
                    stripe: { optional: true },
                    'whatsapp-web.js': { optional: true },
                    'telemetry-client': { optional: true },
                    '@aws-sdk/client-textract': { optional: true },
                },
            },
        },
    }, null, 2));

    const result = runChecker(root, base);

    assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('scope checker rejects a direct lockfile edge runtime dependency', () => {
    const { root, base } = fixture();
    write(root, 'shared/package-lock.json', JSON.stringify({
        lockfileVersion: 3,
        packages: {
            '': { dependencies: { '@edge-runtime/vm': '^2.0.0' } },
            'node_modules/@edge-runtime/vm': { version: '2.0.0' },
        },
    }, null, 2));

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /EXCLUDED_EDGE_SENSOR_RUNTIME/);
});

test('scope checker rejects a direct package.json edge runtime dependency', () => {
    const { root, base } = fixture();
    write(root, 'shared/package.json', JSON.stringify({ dependencies: { '@edge-runtime/vm': '^2.0.0' } }, null, 2));

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /EXCLUDED_EDGE_SENSOR_RUNTIME/);
});

test('scope checker rejects an installed lockfile edge runtime even without a direct root dependency', () => {
    const { root, base } = fixture();
    write(root, 'shared/package-lock.json', JSON.stringify({
        lockfileVersion: 3,
        packages: { '': {}, 'node_modules/@edge-runtime/vm': { version: '2.0.0' } },
    }, null, 2));

    const result = runChecker(root, base);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /EXCLUDED_EDGE_SENSOR_RUNTIME/);
});

const lockfileExclusionFixtures = [
    ['WhatsApp', 'whatsapp-web.js', 'EXCLUDED_WHATSAPP'],
    ['payment provider', 'stripe', 'EXCLUDED_BILLING_PROVIDER'],
    ['invoice automation', 'invoice-automation', 'EXCLUDED_INVOICE_AUTOMATION'],
    ['paywall', 'paywall', 'EXCLUDED_PAYWALL'],
    ['telemetry client', 'telemetry-client', 'EXCLUDED_TELEMETRY_INGEST'],
    ['Textract OCR', '@aws-sdk/client-textract', 'EXCLUDED_OCR_MODEL'],
    ['sensor runtime', 'mqtt', 'EXCLUDED_EDGE_SENSOR_RUNTIME'],
];

for (const [name, packageName, expectedCode] of lockfileExclusionFixtures) {
    test(`scope checker rejects a direct lockfile ${name} dependency`, () => {
        const { root, base } = fixture();
        write(root, 'shared/package-lock.json', JSON.stringify({
            lockfileVersion: 3,
            packages: { '': { dependencies: { [packageName]: '^1.0.0' } } },
        }, null, 2));

        const result = runChecker(root, base);

        assert.equal(result.status, 1, result.stdout);
        assert.match(result.stderr, new RegExp(expectedCode));
    });

    test(`scope checker rejects an installed lockfile ${name} dependency`, () => {
        const { root, base } = fixture();
        write(root, 'shared/package-lock.json', JSON.stringify({
            lockfileVersion: 3,
            packages: { '': {}, [`node_modules/${packageName}`]: { version: '1.0.0' } },
        }, null, 2));

        const result = runChecker(root, base);

        assert.equal(result.status, 1, result.stdout);
        assert.match(result.stderr, new RegExp(expectedCode));
    });
}
