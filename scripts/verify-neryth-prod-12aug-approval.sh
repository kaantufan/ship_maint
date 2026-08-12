#!/usr/bin/env bash
set -euo pipefail

repo_root="${NERYTH_REPO_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
approval_path="${NERYTH_APPROVAL_PATH:-$repo_root/docs/reports/neryth-prod-12aug/APPROVAL.json}"
evidence_path="${NERYTH_EVIDENCE_INDEX:-$repo_root/docs/reports/neryth-prod-12aug/final-approval-packet.md}"
image_manifest_path="${NERYTH_IMAGE_MANIFEST_PATH:-}"
expected_sha=""
dry_run=0

while (($#)); do
  case "$1" in
    --expected-sha) expected_sha="${2:-}"; shift 2 ;;
    --approval) approval_path="${2:-}"; shift 2 ;;
    --evidence) evidence_path="${2:-}"; shift 2 ;;
    --image-manifest|--image-manifest-path) image_manifest_path="${2:-}"; shift 2 ;;
    --dry-run) dry_run=1; shift ;;
    *) echo "APPROVAL_GATE_INVALID_ARGUMENT: $1" >&2; exit 2 ;;
  esac
done

if [[ ! "$expected_sha" =~ ^[0-9a-fA-F]{40}$ ]]; then
  echo "READY_FOR_APPROVAL_NOT_DEPLOYED: --expected-sha must be a full immutable SHA" >&2
  exit 1
fi

if [[ ! -f "$approval_path" ]]; then
  echo "READY_FOR_APPROVAL_NOT_DEPLOYED: approval file is absent (expected $approval_path)" >&2
  exit 1
fi

node - "$repo_root" "$approval_path" "$evidence_path" "$image_manifest_path" "$expected_sha" "$dry_run" <<'NODE'
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const [repo, approvalPath, evidencePath, imageManifestPath, expectedSha, dryRun] = process.argv.slice(2);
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
const head = gitTrimmed('rev-parse', 'HEAD');
if (head !== expectedSha.toLowerCase()) fail('HEAD does not match expected immutable SHA');
if (git('status', '--porcelain').trim()) fail('worktree is dirty');
if (!imageManifestPath) fail('actual image manifest path is required');
const resolvedEvidencePath = path.isAbsolute(evidencePath) ? evidencePath : path.join(repo, evidencePath);
const relativeEvidencePath = path.relative(repo, path.resolve(resolvedEvidencePath));
if (!relativeEvidencePath || relativeEvidencePath.startsWith('..') || path.isAbsolute(relativeEvidencePath)) {
  fail('evidence index must be inside the candidate repository');
}
const approvalStat = lstatOrNull(approvalPath);
if (!approvalStat || !approvalStat.isFile() || approvalStat.isSymbolicLink()) fail('approval JSON must be a regular non-symlink file');
const evidenceStat = lstatOrNull(resolvedEvidencePath);
if (!evidenceStat || !evidenceStat.isFile() || evidenceStat.isSymbolicLink()) fail('evidence index must be a regular non-symlink file');
let approval;
try { approval = JSON.parse(fs.readFileSync(approvalPath, 'utf8')); }
catch { fail('approval JSON is invalid'); }
const required = [
  'schemaVersion', 'decision', 'releaseSha',
  'imageManifestSha256', 'evidenceIndexSha256', 'approvedBy', 'approvedAt', 'expiresAt', 'scope',
];
for (const key of required) if (approval[key] === undefined || approval[key] === null || approval[key] === '') fail(`approval field missing: ${key}`);
if (approval.schemaVersion !== 1 || approval.decision !== 'APPROVED_FOR_PRODUCTION' || approval.scope !== 'Neryth_prod_12Aug') fail('approval shape or scope is invalid');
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
if (expiresAt <= approvedAt || expiresAt <= Date.now()) fail('approval is expired or has invalid expiry');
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
const manifestStat = lstatOrNull(imageManifestPath);
if (!manifestStat || !manifestStat.isFile() || manifestStat.isSymbolicLink()) fail('image manifest must be a regular non-symlink file');
let imageManifest;
try { imageManifest = JSON.parse(fs.readFileSync(imageManifestPath, 'utf8')); }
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
const imageManifestHash = crypto.createHash('sha256').update(fs.readFileSync(imageManifestPath)).digest('hex');
if (imageManifestHash !== approval.imageManifestSha256.toLowerCase()) fail('image manifest hash drift');
if (dryRun === '1') {
  console.log(`APPROVAL_VALID_DRY_RUN releaseSha=${head} evidenceSha=${evidenceHash} imageManifestSha=${imageManifestHash}`);
} else {
  console.log(`APPROVAL_VALID releaseSha=${head} evidenceSha=${evidenceHash} imageManifestSha=${imageManifestHash}`);
}
NODE
