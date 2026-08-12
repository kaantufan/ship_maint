#!/usr/bin/env bash
set -euo pipefail

repo_root="${NERYTH_REPO_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
approval_path="${NERYTH_APPROVAL_PATH:-$repo_root/docs/reports/neryth-prod-12aug/APPROVAL.json}"
evidence_path="${NERYTH_EVIDENCE_INDEX:-$repo_root/docs/reports/neryth-prod-12aug/final-approval-packet.md}"
image_manifest_path="${NERYTH_IMAGE_MANIFEST_PATH:-}"
readonly PRODUCTION_ALLOWED_SIGNERS='/etc/neryth/release-approval/allowed_signers'
readonly TEST_SENTINEL='NERYTH_APPROVAL_VERIFIER_TEST_ONLY'
allowed_signers_path="$PRODUCTION_ALLOWED_SIGNERS"
test_allowed_signers_path=""
expected_sha=""
dry_run=0

while (($#)); do
  case "$1" in
    --expected-sha) expected_sha="${2:-}"; shift 2 ;;
    --approval) approval_path="${2:-}"; shift 2 ;;
    --evidence) evidence_path="${2:-}"; shift 2 ;;
    --image-manifest|--image-manifest-path) image_manifest_path="${2:-}"; shift 2 ;;
    --test-allowed-signers)
      test_allowed_signers_path="${2:-}"
      shift 2
      ;;
    --dry-run) dry_run=1; shift ;;
    *) echo "APPROVAL_GATE_INVALID_ARGUMENT: $1" >&2; exit 2 ;;
  esac
done

if [ -n "$test_allowed_signers_path" ]; then
  if [ "${NERYTH_APPROVAL_TEST_SENTINEL:-}" != "$TEST_SENTINEL" ]; then
    echo "APPROVAL_GATE_INVALID_ARGUMENT: --test-allowed-signers requires the disposable verifier test sentinel" >&2
    exit 2
  fi
  allowed_signers_path="$test_allowed_signers_path"
fi

if [[ ! "$expected_sha" =~ ^[0-9a-fA-F]{40}$ ]]; then
  echo "READY_FOR_APPROVAL_NOT_DEPLOYED: --expected-sha must be a full immutable SHA" >&2
  exit 1
fi

if [[ ! -f "$approval_path" ]]; then
  echo "READY_FOR_APPROVAL_NOT_DEPLOYED: approval file is absent (expected $approval_path)" >&2
  exit 1
fi

node - "$repo_root" "$approval_path" "$evidence_path" "$image_manifest_path" "$expected_sha" "$dry_run" "$allowed_signers_path" <<'NODE'
const fs = require('node:fs');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const [repo, approvalPath, evidencePath, imageManifestPath, expectedSha, dryRun, allowedSignersPath] = process.argv.slice(2);
const MAX_APPROVAL_CLOCK_SKEW_MS = 5 * 60 * 1000;
const MAX_APPROVAL_LIFETIME_MS = 60 * 60 * 1000;
const fail = (message) => {
  console.error(`READY_FOR_APPROVAL_NOT_DEPLOYED: ${message}`);
  process.exit(1);
};
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
const gitTrimmed = (...args) => git(...args).trim();
const lstatOrNull = (file) => {
  try { return fs.lstatSync(file); }
  catch { return null; }
};
const mode = (stat) => stat.mode & 0o777;
const deployUid = typeof process.getuid === 'function' ? process.getuid() : null;
const requireDeployOwnedPrivateFile = (stat, label) => {
  if (!stat || !stat.isFile() || stat.isSymbolicLink()) fail(`${label} must be a regular non-symlink file`);
  if (deployUid === null || stat.uid !== deployUid || mode(stat) !== 0o600) {
    fail(`${label} must be owned by the deploy user with mode 0600`);
  }
};
const requireRootTrustedSignerFile = (stat) => {
  if (!stat || !stat.isFile() || stat.isSymbolicLink()) fail('trusted allowed-signers file must be a regular non-symlink file');
  if (stat.uid !== 0 || (mode(stat) & 0o022) !== 0) {
    fail('trusted allowed-signers file must be root-owned and not group/world writable');
  }
};
const sameBoundFile = (left, right) => (
  left.dev === right.dev
  && left.ino === right.ino
  && left.uid === right.uid
  && mode(left) === mode(right)
  && left.size === right.size
  && left.mtimeMs === right.mtimeMs
  && left.ctimeMs === right.ctimeMs
);
const readDeployOwnedPrivateFile = (file, label) => {
  const before = lstatOrNull(file);
  requireDeployOwnedPrivateFile(before, label);
  let bytes;
  try { bytes = fs.readFileSync(file); }
  catch { fail(`${label} could not be read`); }
  const after = lstatOrNull(file);
  requireDeployOwnedPrivateFile(after, label);
  if (!sameBoundFile(before, after)) fail(`${label} changed while it was being verified`);
  return bytes;
};
const head = gitTrimmed('rev-parse', 'HEAD');
if (head !== expectedSha.toLowerCase()) fail('HEAD does not match expected immutable SHA');
if (git('status', '--porcelain').trim()) fail('worktree is dirty');
if (!imageManifestPath) fail('actual image manifest path is required');
const resolvedEvidencePath = path.isAbsolute(evidencePath) ? evidencePath : path.join(repo, evidencePath);
const relativeEvidencePath = path.relative(repo, path.resolve(resolvedEvidencePath));
if (!relativeEvidencePath || relativeEvidencePath.startsWith('..') || path.isAbsolute(relativeEvidencePath)) {
  fail('evidence index must be inside the candidate repository');
}
const approvalSignaturePath = `${approvalPath}.sig`;
const approvalBytes = readDeployOwnedPrivateFile(approvalPath, 'approval JSON');
const approvalSignatureBytes = readDeployOwnedPrivateFile(approvalSignaturePath, 'approval detached SSH signature');
const allowedSignersStat = lstatOrNull(allowedSignersPath);
if (allowedSignersPath === '/etc/neryth/release-approval/allowed_signers') {
  requireRootTrustedSignerFile(allowedSignersStat);
} else if (!allowedSignersStat || !allowedSignersStat.isFile() || allowedSignersStat.isSymbolicLink()) {
  fail('test allowed-signers file must be a regular non-symlink file');
}
const evidenceStat = lstatOrNull(resolvedEvidencePath);
if (!evidenceStat || !evidenceStat.isFile() || evidenceStat.isSymbolicLink()) fail('evidence index must be a regular non-symlink file');
let approval;
try { approval = JSON.parse(approvalBytes.toString('utf8')); }
catch { fail('approval JSON is invalid'); }
const required = [
  'schemaVersion', 'decision', 'releaseSha',
  'imageManifestSha256', 'evidenceIndexSha256', 'approvedBy', 'approvedAt', 'expiresAt', 'scope',
];
for (const key of required) if (approval[key] === undefined || approval[key] === null || approval[key] === '') fail(`approval field missing: ${key}`);
if (approval.schemaVersion !== 1 || approval.decision !== 'APPROVED_FOR_PRODUCTION' || approval.scope !== 'Neryth_prod_12Aug') fail('approval shape or scope is invalid');
if (typeof approval.approvedBy !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._@+-]{0,127}$/.test(approval.approvedBy)) {
  fail('approval approvedBy identity is invalid');
}
if (!/^[0-9a-f]{40}$/i.test(approval.releaseSha) || approval.releaseSha.toLowerCase() !== expectedSha.toLowerCase()) fail('approval releaseSha does not match candidate');
if (approval.evidencePath !== undefined && approval.evidencePath !== relativeEvidencePath) fail('approval evidencePath is not bound to the supplied tracked evidence');
const hasEvidenceSourceSha = Object.prototype.hasOwnProperty.call(approval, 'evidenceSourceSha');
const hasEvidenceSourceCheckpoint = Object.prototype.hasOwnProperty.call(approval, 'evidenceSourceCheckpoint');
const evidenceSourceSha = hasEvidenceSourceSha ? approval.evidenceSourceSha : approval.evidenceSourceCheckpoint;
if ((hasEvidenceSourceSha || hasEvidenceSourceCheckpoint) && (!/^[0-9a-f]{40}$/i.test(evidenceSourceSha) || evidenceSourceSha.toLowerCase() !== expectedSha.toLowerCase())) {
  fail('evidence source checkpoint does not match expected SHA');
}
if (!/^[0-9a-f]{64}$/i.test(approval.imageManifestSha256) || !/^[0-9a-f]{64}$/i.test(approval.evidenceIndexSha256)) fail('approval hash shape is invalid');
const parseDate = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) fail('approval timestamps must be whole-second UTC');
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) fail('approval timestamp is invalid');
  return parsed;
};
const approvedAt = parseDate(approval.approvedAt);
const expiresAt = parseDate(approval.expiresAt);
const now = Date.now();
if (approvedAt > now + MAX_APPROVAL_CLOCK_SKEW_MS) fail('approval was issued in the future');
if (expiresAt - approvedAt > MAX_APPROVAL_LIFETIME_MS) fail('approval lifetime exceeds the one-hour maximum');
if (expiresAt <= approvedAt || expiresAt <= now) fail('approval is expired or has invalid expiry');
let evidenceTree;
try {
  evidenceTree = gitTrimmed('ls-tree', '--full-tree', expectedSha, '--', relativeEvidencePath);
} catch {
  fail('tracked evidence source could not be read at expected SHA');
}
const evidenceTreeEntries = evidenceTree.split('\n').filter(Boolean);
if (evidenceTreeEntries.length !== 1 || !/^100(?:644|755) blob [0-9a-f]{40}\t/.test(evidenceTreeEntries[0])) {
  fail('evidence index is not a regular tracked blob at expected SHA');
}
let trackedEvidence;
try {
  trackedEvidence = git('show', `${expectedSha}:${relativeEvidencePath}`);
} catch {
  fail('tracked evidence source could not be read at expected SHA');
}
const evidenceHash = crypto.createHash('sha256').update(trackedEvidence).digest('hex');
if (evidenceHash !== approval.evidenceIndexSha256.toLowerCase()) fail('evidence index hash drift');
const imageManifestBytes = readDeployOwnedPrivateFile(imageManifestPath, 'image manifest');
let imageManifest;
try { imageManifest = JSON.parse(imageManifestBytes.toString('utf8')); }
catch { fail('image manifest JSON is invalid'); }
if (
  !imageManifest || typeof imageManifest !== 'object' || Array.isArray(imageManifest)
  || imageManifest.version !== 1
  || !/^[0-9a-f]{40}$/.test(imageManifest.sha)
  || imageManifest.sha !== expectedSha.toLowerCase()
  || !imageManifest.images || typeof imageManifest.images !== 'object' || Array.isArray(imageManifest.images)
  || Object.keys(imageManifest.images).sort().join(',') !== 'backend,frontend,worker'
  || !Object.values(imageManifest.images).every((image) => typeof image === 'string' && /^sha256:[0-9a-f]{64}$/.test(image))
) {
  fail('image manifest is malformed or does not match expected SHA');
}
const imageManifestHash = crypto.createHash('sha256').update(imageManifestBytes).digest('hex');
if (imageManifestHash !== approval.imageManifestSha256.toLowerCase()) fail('image manifest hash drift');
let signatureDirectory;
let signatureVerification;
try {
  signatureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-approval-signature-'));
  fs.chmodSync(signatureDirectory, 0o700);
  const verifiedSignaturePath = path.join(signatureDirectory, 'APPROVAL.json.sig');
  fs.writeFileSync(verifiedSignaturePath, approvalSignatureBytes, { mode: 0o600, flag: 'wx' });
  fs.chmodSync(verifiedSignaturePath, 0o600);
  signatureVerification = spawnSync(
    'ssh-keygen',
    ['-Y', 'verify', '-f', allowedSignersPath, '-I', approval.approvedBy, '-n', 'neryth-prod-12aug', '-s', verifiedSignaturePath],
    { input: approvalBytes, encoding: 'utf8' },
  );
} catch {
  fail('approval detached SSH signature could not be safely prepared for verification');
} finally {
  if (signatureDirectory) fs.rmSync(signatureDirectory, { recursive: true, force: true });
}
if (signatureVerification.error || signatureVerification.status !== 0) {
  fail('approval detached SSH signature did not verify against the trusted allowed-signers identity and namespace');
}
if (dryRun === '1') {
  console.log(`APPROVAL_VALID_DRY_RUN releaseSha=${head} evidenceSha=${evidenceHash} imageManifestSha=${imageManifestHash}`);
} else {
  console.log(`APPROVAL_VALID releaseSha=${head} evidenceSha=${evidenceHash} imageManifestSha=${imageManifestHash}`);
}
NODE
