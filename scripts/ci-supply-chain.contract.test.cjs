'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const workflowPath = path.join(root, '.github', 'workflows', 'ci.yml');
const dependabotPath = path.join(root, '.github', 'dependabot.yml');
const workflow = fs.readFileSync(workflowPath, 'utf8');

function workflowJob(jobName) {
    const marker = `\n  ${jobName}:\n`;
    const start = workflow.indexOf(marker);
    assert.ok(start >= 0, `missing CI job: ${jobName}`);
    const remainder = workflow.slice(start + marker.length);
    const nextJob = remainder.search(/^  [a-zA-Z0-9-]+:\n/m);
    return nextJob >= 0 ? remainder.slice(0, nextJob) : remainder;
}

function validateInstallPrefixes(installScript, repositoryRoot = root) {
    const prefixFlagCount = [...installScript.matchAll(/(?:^|\s)--prefix(?=\s|$)/g)].length;
    const prefixes = [...installScript.matchAll(/(?:^|\s)--prefix\s+([^\s&|;]+)/g)]
        .map((match) => match[1].replace(/^(['"])(.*)\1$/, '$2'));
    const seen = new Set();

    assert.equal(prefixes.length, prefixFlagCount, 'every --prefix flag must have a literal target');

    for (const prefix of prefixes) {
        assert.ok(prefix, 'install:all contains an empty --prefix target');
        assert.equal(path.isAbsolute(prefix), false, `absolute --prefix target: ${prefix}`);
        assert.equal(prefix.split(/[\\/]+/).includes('..'), false, `traversing --prefix target: ${prefix}`);
        assert.equal(seen.has(prefix), false, `duplicate --prefix target: ${prefix}`);
        seen.add(prefix);

        const packageDirectory = path.resolve(repositoryRoot, prefix);
        assert.equal(
            packageDirectory.startsWith(`${repositoryRoot}${path.sep}`),
            true,
            `--prefix target escapes repository: ${prefix}`,
        );
        assert.equal(fs.statSync(packageDirectory, { throwIfNoEntry: false })?.isDirectory(), true,
            `--prefix target is not a directory: ${prefix}`);
        assert.equal(fs.statSync(path.join(packageDirectory, 'package.json'), { throwIfNoEntry: false })?.isFile(), true,
            `--prefix target has no package.json: ${prefix}`);
    }

    return prefixes;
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

test('CI cancels superseded runs for the same pull request or branch', () => {
    assert.match(
        workflow,
        /\nconcurrency:\n {2}group: \$\{\{ github\.workflow \}\}-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}\n {2}cancel-in-progress: true\n/,
    );
});

test('every backend install prepares shared package dependencies first', () => {
    for (const jobName of ['lint-and-typecheck', 'test-backend', 'build', 'security-scan']) {
        const job = workflowJob(jobName);
        const sharedInstall = job.indexOf('working-directory: shared\n        run: npm ci');
        const backendInstall = job.search(
            /working-directory: backend\n(?:        run: npm ci|        run: \|\n          npm ci)/,
        );

        assert.ok(sharedInstall >= 0, `${jobName} must install shared dependencies`);
        assert.ok(backendInstall >= 0, `${jobName} must install backend dependencies`);
        assert.ok(sharedInstall < backendInstall, `${jobName} must install shared before backend`);
        assert.match(job, /cache-dependency-path:[\s\S]*?shared\/package-lock\.json/);
    }
});

test('CI executes the reconciliation lease contract on its own disposable database', () => {
    assert.match(workflow, /neryth_mobile_attachment_trigger_reconcile_ci/);
    assert.match(workflow, /RUN_DOCUMENT_MALWARE_RECONCILIATION_POSTGRES:\s*['"]?1['"]?/);
    assert.match(workflow, /NERYTH_DOCUMENT_MALWARE_RECONCILIATION_TEST_DATABASE_URL:/);
});

test('Dependabot tracks immutable GitHub Action updates', () => {
    const dependabot = fs.readFileSync(dependabotPath, 'utf8');
    assert.match(dependabot, /package-ecosystem:\s*["']github-actions["']/);
    assert.match(dependabot, /directory:\s*["']\/["']/);
    assert.match(dependabot, /interval:\s*["']weekly["']/);
});

test('install:all only targets unique in-repository packages', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const prefixes = validateInstallPrefixes(manifest.scripts['install:all']);

    assert.deepEqual(prefixes, ['shared', 'backend', 'frontend', 'mobile']);
    assert.throws(() => validateInstallPrefixes('npm install --prefix ../outside'), /traversing/);
    assert.throws(() => validateInstallPrefixes('npm install --prefix /tmp/outside'), /absolute/);
    assert.throws(() => validateInstallPrefixes('npm install --prefix backend && npm install --prefix backend'), /duplicate/);
    assert.throws(() => validateInstallPrefixes('npm install --prefix'), /literal target/);
});
