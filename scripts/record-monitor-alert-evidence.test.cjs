const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const script = path.join(__dirname, 'record-monitor-alert-evidence.sh');
const sha = 'a'.repeat(40);
const receipt = 'b'.repeat(64);

test('alert evidence is explicit, SHA-bound, owner-only, and non-overwriting', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-alert-evidence-'));
  fs.chmodSync(root, 0o700);
  fs.writeFileSync(path.join(root, 'deployed-sha'), `${sha}\n`, { mode: 0o600 });
  const environment = { ...process.env, NERYTH_STATE_DIR: root };
  try {
    const dryRun = spawnSync('bash', [script, '--dry-run', '--expected-sha', sha, '--receipt-sha256', receipt], {
      encoding: 'utf8', env: environment,
    });
    assert.equal(dryRun.status, 0, dryRun.stderr);
    assert.match(dryRun.stdout, /DRY RUN/);
    assert.equal(fs.existsSync(path.join(root, 'last-alert-delivery-test.json')), false);

    const missingApproval = spawnSync('bash', [script, '--apply', '--expected-sha', sha, '--receipt-sha256', receipt], {
      encoding: 'utf8', env: environment,
    });
    assert.equal(missingApproval.status, 2);

    const applied = spawnSync('bash', [script, '--apply', '--expected-sha', sha, '--receipt-sha256', receipt,
      '--approval', 'CONFIRM_MONITOR_ALERT_DELIVERED'], { encoding: 'utf8', env: environment });
    assert.equal(applied.status, 0, applied.stderr);
    const marker = path.join(root, 'last-alert-delivery-test.json');
    assert.equal(fs.statSync(marker).mode & 0o777, 0o600);
    const evidence = JSON.parse(fs.readFileSync(marker, 'utf8'));
    assert.equal(evidence.sha, sha);
    assert.equal(evidence.receipt_sha256, receipt);
    assert.equal(JSON.stringify(evidence).includes('@'), false);

    const repeated = spawnSync('bash', [script, '--apply', '--expected-sha', sha, '--receipt-sha256', receipt,
      '--approval', 'CONFIRM_MONITOR_ALERT_DELIVERED'], { encoding: 'utf8', env: environment });
    assert.equal(repeated.status, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
