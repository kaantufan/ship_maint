const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts/verify-neryth-prod-12aug-approval.sh');

function run(args, env = {}) {
  return spawnSync('bash', [script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

test('missing approval is a hard stop with the required terminal state', () => {
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const result = run(['--dry-run', '--expected-sha', sha, '--approval', path.join(os.tmpdir(), `neryth-missing-${Date.now()}.json`)]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /READY_FOR_APPROVAL_NOT_DEPLOYED/);
});

test('fixture approval validates only with exact clean SHA and evidence hash', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-approval-'));
  fs.mkdirSync(path.join(fixture, 'docs/reports/neryth-prod-12aug'), { recursive: true });
  const evidence = path.join(fixture, 'docs/reports/neryth-prod-12aug/final-approval-packet.md');
  fs.writeFileSync(evidence, 'fixture evidence\n');
  execFileSync('git', ['init', '-q'], { cwd: fixture });
  execFileSync('git', ['add', '.'], { cwd: fixture });
  execFileSync('git', ['-c', 'user.name=Approval Test', '-c', 'user.email=approval@example.invalid', 'commit', '-qm', 'fixture'], { cwd: fixture });
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: fixture, encoding: 'utf8' }).trim();
  const evidenceSha = require('node:crypto').createHash('sha256').update(fs.readFileSync(evidence)).digest('hex');
  // Keep the approval artifact outside the candidate repository so the
  // candidate remains clean while the human-owned decision is supplied.
  const approval = path.join(os.tmpdir(), `neryth-approval-${Date.now()}.json`);
  fs.writeFileSync(approval, JSON.stringify({
    schemaVersion: 1,
    decision: 'APPROVED_FOR_PRODUCTION',
    releaseSha: sha,
    imageManifestSha256: 'a'.repeat(64),
    evidenceIndexSha256: evidenceSha,
    approvedBy: 'fixture-owner',
    approvedAt: '2099-01-01T00:00:00Z',
    expiresAt: '2099-01-02T00:00:00Z',
    scope: 'Neryth_prod_12Aug',
  }));
  const result = run(['--dry-run', '--expected-sha', sha, '--approval', approval, '--evidence', evidence], { NERYTH_REPO_ROOT: fixture });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /APPROVAL_VALID_DRY_RUN/);
  fs.rmSync(approval, { force: true });
  fs.rmSync(fixture, { recursive: true, force: true });
});
