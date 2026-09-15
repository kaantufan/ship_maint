'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const workflowPath = path.join(root, '.github', 'workflows', 'ci.yml');
const dependabotPath = path.join(root, '.github', 'dependabot.yml');
const workflow = fs.readFileSync(workflowPath, 'utf8');

function getJobSource(jobName) {
    const marker = `  ${jobName}:\n`;
    const start = workflow.indexOf(marker);
    assert.notEqual(start, -1, `missing CI job: ${jobName}`);

    const remaining = workflow.slice(start + marker.length);
    const nextJob = remaining.search(/^  [a-zA-Z0-9_-]+:\n/m);
    return nextJob === -1 ? remaining : remaining.slice(0, nextJob);
}

test('CI grants read-only repository permissions and pins every action and service image', () => {
    assert.match(workflow, /\npermissions:\n {2}contents: read\n/);
    const uses = [...workflow.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)(?:\s+#.*)?$/gm)]
        .map((match) => match[1]);
    const allowed = new Set([
        'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
        'actions/setup-node@820762786026740c76f36085b0efc47a31fe5020',
        'actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a',
        'aquasecurity/trivy-action@ed142fd0673e97e23eac54620cfb913e5ce36c25',
        'grafana/setup-k6-action@db07bd9765aac508ef18982e52ab937fe633a065',
    ]);
    assert.ok(uses.length >= 10, 'expected the complete CI action inventory');
    for (const action of uses) {
        assert.match(action, /^[^@]+@[0-9a-f]{40}$/, `mutable action reference: ${action}`);
        assert.ok(allowed.has(action), `unreviewed action identity: ${action}`);
    }
    assert.match(
        workflow,
        /image:\s*pgvector\/pgvector:0\.8\.1-pg16@sha256:[0-9a-f]{64}/,
    );
    assert.doesNotMatch(workflow, /aquasecurity\/trivy-action@(master|main|v?\d)/);
    const checkoutCount = uses.filter((action) => action.startsWith('actions/checkout@')).length;
    const nonPersistentCheckoutCount = (workflow.match(/persist-credentials:\s*false/g) || []).length;
    assert.equal(nonPersistentCheckoutCount, checkoutCount, 'every checkout must remove its persisted token');
    assert.doesNotMatch(workflow, /persist-credentials:\s*true/);
});

test('CI executes the reconciliation lease contract on its own disposable database', () => {
    assert.match(workflow, /neryth_mobile_attachment_trigger_reconcile_ci/);
    assert.match(workflow, /RUN_DOCUMENT_MALWARE_RECONCILIATION_POSTGRES:\s*['"]?1['"]?/);
    assert.match(workflow, /NERYTH_DOCUMENT_MALWARE_RECONCILIATION_TEST_DATABASE_URL:/);
});

test('every backend CI install restores the shared dependency graph first', () => {
    const backendJobs = [
        'lint-and-typecheck',
        'test-backend',
        'build',
        'security-scan',
    ];

    for (const jobName of backendJobs) {
        const job = getJobSource(jobName);
        assert.match(
            job,
            /cache-dependency-path:\s*\|[\s\S]*?shared\/package-lock\.json/,
            `${jobName} must include the shared lockfile in its npm cache key`,
        );

        const sharedDirectory = job.indexOf('working-directory: shared');
        const sharedInstall = job.indexOf('run: npm ci', sharedDirectory);
        const backendDirectory = job.indexOf('working-directory: backend');
        const backendInstall = job.indexOf('npm ci', backendDirectory);

        assert.ok(sharedDirectory >= 0, `${jobName} must install shared dependencies`);
        assert.ok(sharedInstall > sharedDirectory, `${jobName} must run npm ci in shared`);
        assert.ok(backendDirectory > sharedInstall, `${jobName} must prepare shared before backend`);
        assert.ok(backendInstall > backendDirectory, `${jobName} must run npm ci in backend`);
    }
});

test('Trivy scans the product tree while excluding only isolated tooling surfaces', () => {
    const securityJob = getJobSource('security-scan');
    const trivyStep = securityJob.slice(securityJob.indexOf('- name: Trivy filesystem scan'));

    assert.match(trivyStep, /scan-type:\s*['"]fs['"]/);
    assert.match(trivyStep, /scan-ref:\s*['"]\.['"]/);
    assert.match(trivyStep, /severity:\s*['"]HIGH,CRITICAL['"]/);
    assert.match(trivyStep, /exit-code:\s*['"]1['"]/);
    assert.match(trivyStep, /skip-dirs:\s*['"]\.kilo,god-dashboard['"]/);
    assert.doesNotMatch(trivyStep, /skip-dirs:[^\n]*(backend|frontend|mobile|shared|zapier-integration)/);
});

test('Dependabot tracks immutable GitHub Action updates', () => {
    const dependabot = fs.readFileSync(dependabotPath, 'utf8');
    assert.match(dependabot, /package-ecosystem:\s*["']github-actions["']/);
    assert.match(dependabot, /directory:\s*["']\/["']/);
    assert.match(dependabot, /interval:\s*["']weekly["']/);
});
