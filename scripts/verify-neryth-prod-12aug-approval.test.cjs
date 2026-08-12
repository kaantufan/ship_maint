const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts/verify-neryth-prod-12aug-approval.sh');
const TEST_SENTINEL = 'NERYTH_APPROVAL_VERIFIER_TEST_ONLY';

function wholeSecondUtc(milliseconds) {
  return new Date(Math.floor(milliseconds / 1000) * 1000).toISOString().replace('.000Z', 'Z');
}

function validApprovalWindow(now = Date.now()) {
  return {
    approvedAt: wholeSecondUtc(now - 60_000),
    expiresAt: wholeSecondUtc(now + 15 * 60_000),
  };
}

function fixtureApproval(fixture, evidence, imageManifest, overrides = {}) {
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: fixture, encoding: 'utf8' }).trim();
  return {
    schemaVersion: 1,
    decision: 'APPROVED_FOR_PRODUCTION',
    releaseSha: sha,
    imageManifestSha256: crypto.createHash('sha256').update(fs.readFileSync(imageManifest)).digest('hex'),
    evidenceIndexSha256: crypto.createHash('sha256').update(fs.readFileSync(evidence)).digest('hex'),
    approvedBy: 'fixture-owner',
    ...validApprovalWindow(),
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

function createTestSigner(directory, identity = 'fixture-owner') {
  const privateKey = path.join(directory, `signer-${crypto.randomUUID()}`);
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', privateKey]);
  const allowedSigners = path.join(directory, `allowed-signers-${crypto.randomUUID()}`);
  fs.writeFileSync(allowedSigners, `${identity} ${fs.readFileSync(`${privateKey}.pub`, 'utf8').trim()}\n`, { mode: 0o600 });
  return { privateKey, allowedSigners };
}

function signApproval(approvalPath, signer) {
  fs.rmSync(`${approvalPath}.sig`, { force: true });
  const signature = execFileSync('ssh-keygen', ['-Y', 'sign', '-f', signer.privateKey, '-n', 'neryth-prod-12aug'], {
    input: fs.readFileSync(approvalPath),
  });
  fs.writeFileSync(`${approvalPath}.sig`, signature, { mode: 0o600 });
  fs.chmodSync(`${approvalPath}.sig`, 0o600);
}

function verifierTestEnv(fixture) {
  return {
    NERYTH_REPO_ROOT: fixture,
    NERYTH_APPROVAL_TEST_SENTINEL: TEST_SENTINEL,
  };
}

test('missing approval is a hard stop with the required terminal state', () => {
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const result = run(['--dry-run', '--expected-sha', sha, '--approval', path.join(os.tmpdir(), `neryth-missing-${Date.now()}.json`)]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /READY_FOR_APPROVAL_NOT_DEPLOYED/);
});

test('approval requires a trusted detached SSH signature instead of self-authored JSON', () => {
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
  fs.chmodSync(approval, 0o600);
  fs.chmodSync(imageManifest, 0o600);
  const result = run([
    '--dry-run', '--expected-sha', sha, '--approval', approval, '--evidence', evidence,
    '--image-manifest', imageManifest,
  ], { NERYTH_REPO_ROOT: fixture });
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /detached SSH signature|signature/i);
  const signerDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-approval-signer-'));
  const trustedSigner = createTestSigner(signerDirectory);
  signApproval(approval, trustedSigner);
  const approved = run([
    '--dry-run', '--expected-sha', sha, '--approval', approval, '--evidence', evidence,
    '--image-manifest', imageManifest, '--test-allowed-signers', trustedSigner.allowedSigners,
  ], verifierTestEnv(fixture));
  assert.equal(approved.status, 0, approved.stderr);
  assert.match(approved.stdout, /APPROVAL_VALID_DRY_RUN/);

  const selfSigner = createTestSigner(signerDirectory, 'fixture-owner');
  signApproval(approval, selfSigner);
  const selfSigned = run([
    '--dry-run', '--expected-sha', sha, '--approval', approval, '--evidence', evidence,
    '--image-manifest', imageManifest, '--test-allowed-signers', trustedSigner.allowedSigners,
  ], verifierTestEnv(fixture));
  assert.equal(selfSigned.status, 1, selfSigned.stdout);
  assert.match(selfSigned.stderr, /detached SSH signature|trusted allowed-signers/i);

  signApproval(approval, trustedSigner);
  fs.appendFileSync(imageManifest, ' ');
  const drift = run([
    '--dry-run', '--expected-sha', sha, '--approval', approval, '--evidence', evidence,
    '--image-manifest', imageManifest, '--test-allowed-signers', trustedSigner.allowedSigners,
  ], verifierTestEnv(fixture));
  assert.equal(drift.status, 1);
  assert.match(drift.stderr, /image manifest hash drift/);
  fs.rmSync(approval, { force: true });
  fs.rmSync(`${approval}.sig`, { force: true });
  fs.rmSync(imageManifest, { force: true });
  fs.rmSync(fixture, { recursive: true, force: true });
  fs.rmSync(signerDirectory, { recursive: true, force: true });
});

test('approval rejects future issuance and approval lifetimes beyond one hour', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-approval-time-'));
  const evidence = path.join(fixture, 'evidence.md');
  const imageManifest = path.join(os.tmpdir(), `neryth-release-image-time-${Date.now()}.json`);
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
  fs.chmodSync(imageManifest, 0o600);
  const approval = path.join(os.tmpdir(), `neryth-approval-time-${Date.now()}.json`);
  const signerDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-approval-time-signer-'));
  const signer = createTestSigner(signerDirectory);
  const now = Date.now();
  const invalidWindows = [
    {
      label: 'future issuance',
      approvedAt: wholeSecondUtc(now + 10 * 60_000),
      expiresAt: wholeSecondUtc(now + 25 * 60_000),
      expected: /issued in the future/i,
    },
    {
      label: 'excessive lifetime',
      approvedAt: wholeSecondUtc(now - 60_000),
      expiresAt: wholeSecondUtc(now + 2 * 60 * 60_000),
      expected: /lifetime exceeds/i,
    },
  ];

  for (const invalidWindow of invalidWindows) {
    const { approvedAt, expiresAt } = invalidWindow;
    fs.writeFileSync(approval, JSON.stringify(fixtureApproval(fixture, evidence, imageManifest, {
      approvedAt,
      expiresAt,
    })));
    fs.chmodSync(approval, 0o600);
    signApproval(approval, signer);
    const result = run([
      '--dry-run', '--expected-sha', sha, '--approval', approval, '--evidence', evidence,
      '--image-manifest', imageManifest, '--test-allowed-signers', signer.allowedSigners,
    ], verifierTestEnv(fixture));
    assert.equal(result.status, 1, `${invalidWindow.label}: ${result.stdout}`);
    assert.match(result.stderr, invalidWindow.expected);
  }

  fs.rmSync(approval, { force: true });
  fs.rmSync(`${approval}.sig`, { force: true });
  fs.rmSync(imageManifest, { force: true });
  fs.rmSync(fixture, { recursive: true, force: true });
  fs.rmSync(signerDirectory, { recursive: true, force: true });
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
  fs.chmodSync(approval, 0o600);
  const signerDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-approval-link-signer-'));
  const signer = createTestSigner(signerDirectory);
  signApproval(approval, signer);
  const result = run([
    '--dry-run', '--expected-sha', sha, '--approval', approval, '--evidence', evidence,
    '--image-manifest', link, '--test-allowed-signers', signer.allowedSigners,
  ], verifierTestEnv(fixture));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /image manifest.*regular|image manifest.*symlink/i);
  fs.rmSync(approval, { force: true });
  fs.rmSync(`${approval}.sig`, { force: true });
  fs.rmSync(link, { force: true });
  fs.rmSync(target, { force: true });
  fs.rmSync(fixture, { recursive: true, force: true });
  fs.rmSync(signerDirectory, { recursive: true, force: true });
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
  fs.chmodSync(approval, 0o600);
  fs.chmodSync(imageManifest, 0o600);
  const signerDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-approval-checkpoint-signer-'));
  const signer = createTestSigner(signerDirectory);
  signApproval(approval, signer);
  const result = run([
    '--dry-run', '--expected-sha', sha, '--approval', approval, '--evidence', evidence,
    '--image-manifest', imageManifest, '--test-allowed-signers', signer.allowedSigners,
  ], verifierTestEnv(fixture));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /evidence source checkpoint|evidence.*SHA/i);
  fs.rmSync(approval, { force: true });
  fs.rmSync(`${approval}.sig`, { force: true });
  fs.rmSync(imageManifest, { force: true });
  fs.rmSync(fixture, { recursive: true, force: true });
  fs.rmSync(signerDirectory, { recursive: true, force: true });
});
