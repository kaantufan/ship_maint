const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');
const spec = read('tests/e2e/notification-report-lifecycle.spec.ts');
const manifest = JSON.parse(read('tests/e2e/release-suite-manifest.json'));

test('notification/report browser evidence fails closed under the shared guarded runtime', () => {
  assert.doesNotMatch(spec, /\btest(?:Info)?\.skip\s*\(/);
  assert.doesNotMatch(spec, /E2E_ENABLE_NOTIFICATION_REPORT|NERYTH_DISPOSABLE_NOTIFICATION_REPORT/);
  assert.match(spec, /requireGuardedAuditEnvironment/);
  assert.match(spec, /attestGuardedAuditRuntime/);
  assert.match(spec, /throw new Error\('Notification\/report browser evidence/);
  assert.match(spec, /test\.setTimeout\(45_000\)/);
  assert.doesNotMatch(spec, /test\.setTimeout\((?:[5-9]\d_000|\d{3,}_000)\)/);
  assert.match(spec, /test\.step\('guarded-login-and-facility-setup'/);
  assert.doesNotMatch(spec, /await login\(page, TEST_USERS\.admin\);\s*await page\.goto\('\/dashboard'\)/);
  assert.match(spec, /page\.goto\('\/reports', \{ waitUntil: 'domcontentloaded', timeout: 10_000 \}\)/);
  assert.equal((spec.match(/test\.setTimeout\(45_000\)/g) ?? []).length, 2);
  assert.equal((spec.match(/test\.step\('guarded-login-and-facility-setup'/g) ?? []).length, 2);
  for (const step of [
    'report-route-ready',
    'report-generate-request',
    'report-generate-response',
    'report-csv-download',
  ]) {
    assert.match(spec, new RegExp(`test\\.step\\('${step}'`));
  }
  assert.match(spec, /page\.waitForResponse\([\s\S]*\{ timeout: 10_000 \}\)/);
  assert.match(spec, /page\.locator\('#report-facility'\)\.selectOption\(''\)/);
});

test('release manifest requires independent notification and report runtime assertions', () => {
  const group = manifest.groups.find((candidate) => (
    candidate.phase === 'full'
      && candidate.runner === 'playwright'
      && candidate.repoRelativeFile === 'tests/e2e/notification-report-lifecycle.spec.ts'
  ));

  assert.ok(group);
  assert.equal(group.expectedStatus, 'passed');
  assert.deepEqual(group.fullTitlePaths, [
    'notification and report lifecycle > keeps the action-time and bounded-export contracts wired in source',
    'notification and report lifecycle > revalidates notification navigation at action time',
    'notification and report lifecycle > generates a bounded local report export',
  ]);
});
