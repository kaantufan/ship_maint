'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const runner = path.join(__dirname, 'staging-gate-orchestrator.sh');

function source() {
  return fs.existsSync(runner) ? fs.readFileSync(runner, 'utf8') : '';
}

test('orchestrator has separate gate adapters with exact run context', () => {
  const body = source();
  for (const name of [
    'run_backup_restore_gate',
    'run_failed_deploy_gate',
    'run_forward_fix_gate',
    'run_redis_outage_gate',
    'run_provider_outage_gate',
    'run_secret_rotation_gate',
    'run_sentry_gate',
    'run_cloudflare_waf_gate',
  ]) {
    assert.match(body, new RegExp(`${name}\\(\\)`), name);
  }
  assert.match(body, /local expected_sha="\$1"/);
  assert.match(body, /local run_id="\$2"/);
  assert.match(body, /local evidence_dir="\$3"/);
  assert.match(body, /BLOCKED_EXTERNAL_INPUT gate=%s runId=%s/);
  assert.match(body, /trap .*cleanup|cleanup.*trap/s);
});

test('execute remains fail-closed while adapters are unavailable and cannot emit PASS receipt', () => {
  const body = source();
  assert.match(body, /BLOCKED_EXTERNAL_INPUT/);
  assert.match(body, /exit [1-9]/);
  assert.doesNotMatch(body, /overall["']?\s*:\s*["']PASS["']/);
  assert.doesNotMatch(body, /STAGING_GATE_RECEIPT_VALID/);
  assert.doesNotMatch(body, /scripts\/deploy\.sh|rehearse-release\.sh/);
});

test('production CLI contains no mutation shortcut or test-only trust seam', () => {
  const body = source();
  for (const forbidden of [
    '--force',
    '--skip-cleanup',
    '--skip-gate',
    '--allow-production',
    '--test-mode',
    'NERYTH_STAGING_GATE_TEST',
  ]) assert.equal(body.includes(forbidden), false, forbidden);
  assert.doesNotMatch(body, /\beval\b/);
});

test('external input validator is race-resistant and binds exact staging schemas', () => {
  const body = source();
  assert.match(body, /O_NOFOLLOW/);
  assert.match(body, /lstatSync/);
  assert.match(body, /fstatSync/);
  assert.match(body, /sameStat\(before, opened\)/);
  assert.match(body, /sameStat\(opened, readback\)/);
  assert.match(body, /sameStat\(readback, after\)/);
  assert.match(body, /imageManifestSha256/);
  assert.match(body, /approval\.gates\.every\(\(gate, index\) => gate === canonicalGates\[index\]\)/);
  assert.match(body, /STAGING_REHEARSAL_APPROVED/);
  assert.match(body, /neryth-production-like-staging/);
  assert.match(body, /incomplete_staging_target_context/);
  assert.match(body, /candidate === productionRoot/);
  assert.match(body, /candidate\.startsWith\(`\$\{productionRoot\}\$\{path\.sep\}`\)/);
  assert.match(body, /productionRoot\.startsWith\(`\$\{candidate\}\$\{path\.sep\}`\)/);
  assert.match(body, /missingTail/);
});

test('package aliases expose only dry-run orchestration, read-only verification, and contract tests', () => {
  const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.equal(
    packageJson.scripts['staging:gate:preflight'],
    'bash scripts/staging-gate-orchestrator.sh --dry-run',
  );
  assert.equal(
    packageJson.scripts['verify:staging-gate'],
    'bash scripts/verify-staging-gate-receipt.sh',
  );
  assert.equal(
    packageJson.scripts['test:staging-gate'],
    'node --test scripts/staging-gate-orchestrator.test.cjs scripts/staging-gate-contract.test.cjs scripts/verify-staging-gate-receipt.test.cjs',
  );
  for (const [name, command] of Object.entries(packageJson.scripts)) {
    if (!name.includes('staging-gate') && name !== 'staging:gate:preflight') continue;
    assert.doesNotMatch(command, /--execute|deploy\.sh|docker|curl|ssh\s/i, name);
  }
});
