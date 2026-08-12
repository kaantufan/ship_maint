#!/usr/bin/env bash
set -euo pipefail

repo_root="${NERYTH_REPO_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
approval_path="${NERYTH_APPROVAL_PATH:-$repo_root/docs/reports/neryth-prod-12aug/APPROVAL.json}"
evidence_path="${NERYTH_EVIDENCE_INDEX:-$repo_root/docs/reports/neryth-prod-12aug/final-approval-packet.md}"
expected_sha=""
dry_run=0

while (($#)); do
  case "$1" in
    --expected-sha) expected_sha="${2:-}"; shift 2 ;;
    --approval) approval_path="${2:-}"; shift 2 ;;
    --evidence) evidence_path="${2:-}"; shift 2 ;;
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

node - "$repo_root" "$approval_path" "$evidence_path" "$expected_sha" "$dry_run" <<'NODE'
const fs = require('node:fs');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const [repo, approvalPath, evidencePath, expectedSha, dryRun] = process.argv.slice(2);
const fail = (message) => {
  console.error(`READY_FOR_APPROVAL_NOT_DEPLOYED: ${message}`);
  process.exit(1);
};
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const head = git('rev-parse', 'HEAD');
if (head !== expectedSha.toLowerCase()) fail('HEAD does not match expected immutable SHA');
if (git('status', '--porcelain')) fail('worktree is dirty');
if (!fs.existsSync(evidencePath)) fail('evidence index is absent');
let approval;
try { approval = JSON.parse(fs.readFileSync(approvalPath, 'utf8')); }
catch { fail('approval JSON is invalid'); }
const required = ['schemaVersion', 'decision', 'releaseSha', 'imageManifestSha256', 'evidenceIndexSha256', 'approvedBy', 'approvedAt', 'expiresAt', 'scope'];
for (const key of required) if (approval[key] === undefined || approval[key] === null || approval[key] === '') fail(`approval field missing: ${key}`);
if (approval.schemaVersion !== 1 || approval.decision !== 'APPROVED_FOR_PRODUCTION' || approval.scope !== 'Neryth_prod_12Aug') fail('approval shape or scope is invalid');
if (!/^[0-9a-f]{40}$/i.test(approval.releaseSha) || approval.releaseSha.toLowerCase() !== expectedSha.toLowerCase()) fail('approval releaseSha does not match candidate');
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
const evidenceHash = crypto.createHash('sha256').update(fs.readFileSync(evidencePath)).digest('hex');
if (evidenceHash !== approval.evidenceIndexSha256.toLowerCase()) fail('evidence index hash drift');
if (dryRun === '1') {
  console.log(`APPROVAL_VALID_DRY_RUN releaseSha=${head} evidenceSha=${evidenceHash}`);
} else {
  console.log(`APPROVAL_VALID releaseSha=${head} evidenceSha=${evidenceHash}`);
}
NODE
