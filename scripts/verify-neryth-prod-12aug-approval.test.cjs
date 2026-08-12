const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts/verify-neryth-prod-12aug-approval.sh');

function fixtureApproval(fixture, evidence, imageManifest, overrides = {}) {
  const crypto = require('node:crypto');
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: fixture, encoding: 'utf8' }).trim();
  return {
    schemaVersion: 1,
    decision: 'APPROVED_FOR_PRODUCTION',
    releaseSha: sha,
    imageManifestSha256: crypto.createHash('sha256').update(fs.readFileSync(imageManifest)).digest('hex'),
    evidenceIndexSha256: crypto.createHash('sha256').update(fs.readFileSync(evidence)).digest('hex'),
    approvedBy: 'fixture-owner',
    approvedAt: '2099-01-01T00:00:00Z',
    expiresAt: '2099-01-02T00:00:00Z',
    scope: 'Neryth_prod_12Aug',
    ...overrides,
  };
}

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
  const imageManifest = path.join(os.tmpdir(), `neryth-release-image-${Date.now()}.json`);
  fs.writeFileSync(imageManifest, `${JSON.stringify({
    version: 1,
    sha: 'pending',
    images: {
      backend: `sha256:${'1'.repeat(64)}`,
      worker: `sha256:${'2'.repeat(64)}`,
      frontend: `sha256:${'3'.repeat(64)}`,
    },
  })}\n`);
  execFileSync('git', ['init', '-q'], { cwd: fixture });
  // The manifest is an action-time artifact and must not become part of the
  // tracked evidence checkpoint.
  execFileSync('git', ['add', 'docs'], { cwd: fixture });
  execFileSync('git', ['add', '.'], { cwd: fixture });
  execFileSync('git', ['-c', 'user.name=Approval Test', '-c', 'user.email=approval@example.invalid', 'commit', '-qm', 'fixture'], { cwd: fixture });
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: fixture, encoding: 'utf8' }).trim();
  const manifest = JSON.parse(fs.readFileSync(imageManifest, 'utf8'));
  manifest.sha = sha;
  fs.writeFileSync(imageManifest, `${JSON.stringify(manifest)}\n`);
  // Keep the approval artifact outside the candidate repository so the
  // candidate remains clean while the human-owned decision is supplied.
  const approval = path.join(os.tmpdir(), `neryth-approval-${Date.now()}.json`);
  fs.writeFileSync(approval, JSON.stringify(fixtureApproval(fixture, evidence, imageManifest)));
  const result = run([
    '--dry-run', '--expected-sha', sha, '--approval', approval, '--evidence', evidence,
    '--image-manifest', imageManifest,
  ], { NERYTH_REPO_ROOT: fixture });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /APPROVAL_VALID_DRY_RUN/);
  fs.appendFileSync(imageManifest, ' ');
  const drift = run([
    '--dry-run', '--expected-sha', sha, '--approval', approval, '--evidence', evidence,
    '--image-manifest', imageManifest,
  ], { NERYTH_REPO_ROOT: fixture });
  assert.equal(drift.status, 1);
  assert.match(drift.stderr, /image manifest hash drift/);
  fs.rmSync(approval, { force: true });
  fs.rmSync(imageManifest, { force: true });
  fs.rmSync(fixture, { recursive: true, force: true });
});

test('approval rejects a symlink image manifest even when its target hash is approved', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-approval-manifest-link-'));
  const evidence = path.join(fixture, 'evidence.md');
  const target = path.join(os.tmpdir(), `neryth-release-image-target-${Date.now()}.json`);
  const link = path.join(os.tmpdir(), `neryth-release-image-link-${Date.now()}.json`);
  fs.writeFileSync(evidence, 'tracked evidence\n');
  fs.writeFileSync(target, JSON.stringify({
    version: 1,
    sha: 'a'.repeat(40),
    images: {
      backend: `sha256:${'1'.repeat(64)}`,
      worker: `sha256:${'2'.repeat(64)}`,
      frontend: `sha256:${'3'.repeat(64)}`,
    },
  }) + '\n');
  execFileSync('git', ['init', '-q'], { cwd: fixture });
  execFileSync('git', ['add', 'evidence.md'], { cwd: fixture });
  execFileSync('git', ['-c', 'user.name=Approval Test', '-c', 'user.email=approval@example.invalid', 'commit', '-qm', 'fixture'], { cwd: fixture });
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: fixture, encoding: 'utf8' }).trim();
  const manifest = JSON.parse(fs.readFileSync(target, 'utf8'));
  manifest.sha = sha;
  fs.writeFileSync(target, JSON.stringify(manifest) + '\n');
  fs.symlinkSync(target, link);
  const approval = path.join(os.tmpdir(), `neryth-approval-link-${Date.now()}.json`);
  fs.writeFileSync(approval, JSON.stringify(fixtureApproval(fixture, evidence, target)));
  const result = run([
    '--dry-run', '--expected-sha', sha, '--approval', approval, '--evidence', evidence,
    '--image-manifest', link,
  ], { NERYTH_REPO_ROOT: fixture });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /image manifest.*regular|image manifest.*symlink/i);
  fs.rmSync(approval, { force: true });
  fs.rmSync(link, { force: true });
  fs.rmSync(target, { force: true });
  fs.rmSync(fixture, { recursive: true, force: true });
});

test('approval rejects an evidence checkpoint that is not the expected commit', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-approval-checkpoint-'));
  const evidence = path.join(fixture, 'evidence.md');
  const imageManifest = path.join(os.tmpdir(), `neryth-release-image-checkpoint-${Date.now()}.json`);
  fs.writeFileSync(evidence, 'tracked evidence\n');
  fs.writeFileSync(imageManifest, JSON.stringify({
    version: 1,
    sha: 'a'.repeat(40),
    images: {
      backend: `sha256:${'1'.repeat(64)}`,
      worker: `sha256:${'2'.repeat(64)}`,
      frontend: `sha256:${'3'.repeat(64)}`,
    },
  }) + '\n');
  execFileSync('git', ['init', '-q'], { cwd: fixture });
  execFileSync('git', ['add', 'evidence.md'], { cwd: fixture });
  execFileSync('git', ['-c', 'user.name=Approval Test', '-c', 'user.email=approval@example.invalid', 'commit', '-qm', 'fixture'], { cwd: fixture });
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: fixture, encoding: 'utf8' }).trim();
  const manifest = JSON.parse(fs.readFileSync(imageManifest, 'utf8'));
  manifest.sha = sha;
  fs.writeFileSync(imageManifest, JSON.stringify(manifest) + '\n');
  const approval = path.join(os.tmpdir(), `neryth-approval-checkpoint-${Date.now()}.json`);
  fs.writeFileSync(approval, JSON.stringify(fixtureApproval(fixture, evidence, imageManifest, {
    evidenceSourceSha: 'b'.repeat(40),
  })));
  const result = run([
    '--dry-run', '--expected-sha', sha, '--approval', approval, '--evidence', evidence,
    '--image-manifest', imageManifest,
  ], { NERYTH_REPO_ROOT: fixture });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /evidence source checkpoint|evidence.*SHA/i);
  fs.rmSync(approval, { force: true });
  fs.rmSync(imageManifest, { force: true });
  fs.rmSync(fixture, { recursive: true, force: true });
});
