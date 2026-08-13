#!/usr/bin/env bash
# Preflight production-like staging evidence gates without ever targeting production.
# shellcheck disable=SC2329 # Trap callbacks and future gate adapters are indirect by design.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
CANONICAL_GATES='backup-restore,failed-deploy,forward-fix,redis-outage,provider-outage,secret-rotation,sentry,cloudflare-waf'
MODE='dry-run'
MODE_EXPLICIT=false
TARGET=''
EXPECTED_SHA=''
RUN_ID=''
APPROVAL=''
EVIDENCE_DIR=''
IMAGE_MANIFEST=''
GATES=''
RECEIPT=''
SIGNATURE=''
ADAPTER_PIDS=()
CLEANUP_RUNNING=false

usage() {
    cat <<'USAGE'
Usage: staging-gate-orchestrator.sh --target staging --expected-sha <40hex> \
  --run-id <UTC-run-id> --approval <absolute-0600-file> \
  --evidence-dir <absolute-0700-directory> \
  --image-manifest <absolute-0600-file> --gates <canonical-gate-list> \
  [--dry-run | --execute]

No mode defaults to --dry-run. --execute requires a complete staging-only
environment and currently returns BLOCKED_EXTERNAL_INPUT for unimplemented
external adapters; it never fabricates a PASS receipt.
USAGE
}

fail_argument() {
    printf 'STAGING_GATE_INVALID_ARGUMENT: %s\n' "$1" >&2
    exit 2
}

fail_preflight() {
    printf 'STAGING_GATE_PREFLIGHT_FAILED: %s\n' "$1" >&2
    exit 1
}

blocked_external_input() {
    local gate="$1"
    local run_id="$2"
    printf 'BLOCKED_EXTERNAL_INPUT gate=%s runId=%s reason=adapter_unimplemented_or_unconfigured\n' \
        "$gate" "$run_id" >&2
    return 78
}

stat_uid() {
    stat -c '%u' "$1" 2>/dev/null || stat -f '%u' "$1"
}

stat_mode() {
    stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"
}

require_private_directory() {
    local directory="$1"
    [[ "$directory" == /* ]] || fail_preflight 'Evidence directory path must be absolute.'
    [ -d "$directory" ] && [ ! -L "$directory" ] || fail_preflight 'Evidence directory must be a real non-symlink directory.'
    [ "$(stat_uid "$directory")" = "$(id -u)" ] || fail_preflight 'Evidence directory must be owned by the current user.'
    [ "$(stat_mode "$directory")" = 700 ] || fail_preflight 'Evidence directory must be owner-only mode 0700.'
}

cleanup() {
    local original_status=$?
    local pid deadline
    [ "$CLEANUP_RUNNING" = false ] || exit "$original_status"
    CLEANUP_RUNNING=true
    trap - EXIT HUP INT TERM
    for pid in "${ADAPTER_PIDS[@]-}"; do
        if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
            kill -TERM "$pid" 2>/dev/null || true
            deadline=$((SECONDS + 5))
            while kill -0 "$pid" 2>/dev/null && (( SECONDS < deadline )); do
                sleep 0.1
            done
            if kill -0 "$pid" 2>/dev/null; then
                kill -KILL "$pid" 2>/dev/null || true
            fi
            wait "$pid" 2>/dev/null || true
        fi
    done
    exit "$original_status"
}

trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

while [ "$#" -gt 0 ]; do
    case "$1" in
        --dry-run|--execute)
            [ "$MODE_EXPLICIT" = false ] || fail_argument 'Choose at most one of --dry-run or --execute.'
            MODE="${1#--}"
            MODE_EXPLICIT=true
            shift
            ;;
        --target|--expected-sha|--run-id|--approval|--evidence-dir|--image-manifest|--gates)
            [ "$#" -ge 2 ] || fail_argument "$1 requires a value."
            [[ "$2" != -* ]] || fail_argument "$1 requires a value; option-looking values are forbidden."
            case "$1" in
                --target) [ -z "$TARGET" ] || fail_argument '--target may be supplied only once.'; TARGET="$2" ;;
                --expected-sha) [ -z "$EXPECTED_SHA" ] || fail_argument '--expected-sha may be supplied only once.'; EXPECTED_SHA="$2" ;;
                --run-id) [ -z "$RUN_ID" ] || fail_argument '--run-id may be supplied only once.'; RUN_ID="$2" ;;
                --approval) [ -z "$APPROVAL" ] || fail_argument '--approval may be supplied only once.'; APPROVAL="$2" ;;
                --evidence-dir) [ -z "$EVIDENCE_DIR" ] || fail_argument '--evidence-dir may be supplied only once.'; EVIDENCE_DIR="$2" ;;
                --image-manifest) [ -z "$IMAGE_MANIFEST" ] || fail_argument '--image-manifest may be supplied only once.'; IMAGE_MANIFEST="$2" ;;
                --gates) [ -z "$GATES" ] || fail_argument '--gates may be supplied only once.'; GATES="$2" ;;
            esac
            shift 2
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *) fail_argument "Unknown argument: $1" ;;
    esac
done

[ "$TARGET" = staging ] || fail_argument '--target must be the literal value staging.'
[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || fail_argument '--expected-sha must be lowercase full 40-hex.'
[[ "$RUN_ID" =~ ^[0-9]{8}T[0-9]{6}Z-[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]] || fail_argument '--run-id must be a safe UTC run label.'
[ "$GATES" = "$CANONICAL_GATES" ] || fail_argument 'Gate list must contain every canonical gate exactly once in canonical order.'
[ -n "$APPROVAL" ] || fail_argument '--approval is required.'
[ -n "$EVIDENCE_DIR" ] || fail_argument '--evidence-dir is required.'
[ -n "$IMAGE_MANIFEST" ] || fail_argument '--image-manifest is required.'

STAGING_HOSTNAME="${NERYTH_STAGING_HOSTNAME:-}"
STAGING_TARGET_IP="${NERYTH_STAGING_TARGET_IP:-}"
STAGING_STATE_DIR="${NERYTH_STAGING_STATE_DIR:-}"
STAGING_COMPOSE_PROJECT="${NERYTH_STAGING_COMPOSE_PROJECT:-}"
STAGING_CLOUDFLARE_ZONE="${NERYTH_STAGING_CLOUDFLARE_ZONE:-}"

CONTEXT_COUNT=0
for context_value in \
    "$STAGING_HOSTNAME" "$STAGING_TARGET_IP" "$STAGING_STATE_DIR" \
    "$STAGING_COMPOSE_PROJECT" "$STAGING_CLOUDFLARE_ZONE"; do
    [ -z "$context_value" ] || CONTEXT_COUNT=$((CONTEXT_COUNT + 1))
done
if [ "$CONTEXT_COUNT" -ne 0 ] && [ "$CONTEXT_COUNT" -ne 5 ]; then
    fail_preflight 'incomplete_staging_target_context: staging target context must be all-or-none.'
fi

git -C "$PROJECT_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1 \
    || fail_preflight 'Orchestrator must run from a Git worktree.'
HEAD_SHA="$(git -C "$PROJECT_DIR" rev-parse HEAD)"
[ "$HEAD_SHA" = "$EXPECTED_SHA" ] || fail_preflight 'Current HEAD does not match the exact expected SHA.'
[ -z "$(git -C "$PROJECT_DIR" status --porcelain --untracked-files=all)" ] \
    || fail_preflight 'Orchestrator requires an exact clean tracked and untracked worktree.'

# Validate target identity and bind the exact external approval/manifest bytes in
# one process. The validator opens files with O_NOFOLLOW and compares identity
# metadata before and after reads so path replacement and write races fail shut.
node - \
    "$APPROVAL" "$IMAGE_MANIFEST" "$EXPECTED_SHA" "$RUN_ID" "$GATES" \
    "$STAGING_HOSTNAME" "$STAGING_TARGET_IP" "$STAGING_STATE_DIR" \
    "$STAGING_COMPOSE_PROJECT" "$STAGING_CLOUDFLARE_ZONE" <<'NODE' \
    || fail_preflight 'Approval, image manifest, or staging target identity validation failed.'
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const [approvalPath, manifestPath, expectedSha, runId, canonicalGateList, hostname, targetIp,
  stateDir, composeProject, cloudflareZone] = process.argv.slice(2);
const fail = (message) => { console.error(`STAGING_IDENTITY_INVALID: ${message}`); process.exit(1); };
const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const sameStat = (left, right) => left.dev === right.dev && left.ino === right.ino
  && left.uid === right.uid && left.gid === right.gid && left.mode === right.mode
  && left.nlink === right.nlink && left.size === right.size
  && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;

function readBoundPrivateFile(file, label, maxBytes) {
  if (!path.isAbsolute(file)) fail(`${label} path must be absolute`);
  let before;
  try { before = fs.lstatSync(file, { bigint: true }); } catch { fail(`${label} is unavailable`); }
  if (!before.isFile() || before.isSymbolicLink()) fail(`${label} must be a regular non-symlink file`);
  if (before.uid !== BigInt(process.getuid()) || (before.mode & 0o777n) !== 0o600n || before.nlink !== 1n) {
    fail(`${label} must be current-user-owned mode 0600 with one link`);
  }
  if (before.size < 2n || before.size > BigInt(maxBytes)) fail(`${label} size is outside its byte bound`);
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!sameStat(before, opened)) fail(`${label} identity changed before read`);
    const bytes = fs.readFileSync(fd);
    const readback = fs.fstatSync(fd, { bigint: true });
    const after = fs.lstatSync(file, { bigint: true });
    if (bytes.length !== Number(before.size) || !sameStat(opened, readback) || !sameStat(readback, after)) {
      fail(`${label} changed during bound read`);
    }
    return bytes;
  } catch (error) {
    fail(`${label} could not be read safely: ${error.code || 'read_failure'}`);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function parseJson(bytes, label) {
  let parsed;
  try { parsed = JSON.parse(bytes.toString('utf8')); } catch { fail(`${label} JSON is invalid`); }
  if (!bytes.equals(Buffer.from(`${JSON.stringify(parsed)}\n`, 'utf8'))) {
    fail(`${label} JSON bytes must be canonical with one trailing newline`);
  }
  return parsed;
}

const manifestBytes = readBoundPrivateFile(manifestPath, 'image manifest', 262143);
const manifest = parseJson(manifestBytes, 'image manifest');
if (!exactKeys(manifest, ['version', 'sha', 'images']) || manifest.version !== 1
  || manifest.sha !== expectedSha || !exactKeys(manifest.images, ['backend', 'frontend', 'worker'])
  || !Object.values(manifest.images).every((image) => typeof image === 'string'
    && /^sha256:[0-9a-f]{64}$/.test(image))) {
  fail('image manifest schema or source SHA binding is invalid');
}

const approvalBytes = readBoundPrivateFile(approvalPath, 'approval', 65535);
const approval = parseJson(approvalBytes, 'approval');
const canonicalGates = canonicalGateList.split(',');
if (!exactKeys(approval, ['schemaVersion', 'decision', 'scope', 'target', 'sourceSha', 'runId', 'imageManifestSha256', 'gates'])
  || approval.schemaVersion !== 1 || approval.decision !== 'STAGING_REHEARSAL_APPROVED'
  || approval.scope !== 'neryth-production-like-staging' || approval.target !== 'staging'
  || approval.sourceSha !== expectedSha || approval.runId !== runId
  || !Array.isArray(approval.gates) || approval.gates.length !== canonicalGates.length
  || !approval.gates.every((gate, index) => gate === canonicalGates[index])
  || approval.imageManifestSha256 !== crypto.createHash('sha256').update(manifestBytes).digest('hex')) {
  fail('approval schema or immutable run binding is invalid');
}

const context = [hostname, targetIp, stateDir, composeProject, cloudflareZone];
if (context.every((value) => value === '')) process.exit(0);
if (context.some((value) => value === '')) fail('incomplete_staging_target_context');

if (hostname.length > 253 || hostname !== hostname.toLowerCase() || !hostname.includes('.')
  || hostname.split('.').some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  || !hostname.split('.').some((label) => label === 'staging' || label.startsWith('staging-'))
  || ['neryth.com', 'app.neryth.com', 'admin.neryth.com'].includes(hostname)) {
  fail('staging hostname must be a strict lowercase staging FQDN');
}

const ipVersion = net.isIP(targetIp);
if (ipVersion === 0) fail('staging IP must be an unambiguous literal address');
let canonicalIp = targetIp;
if (ipVersion === 4) {
  canonicalIp = targetIp.split('.').map((part) => String(Number(part))).join('.');
} else {
  try { canonicalIp = new URL(`http://[${targetIp}]/`).hostname.slice(1, -1); }
  catch { fail('staging IP must be an unambiguous literal address'); }
}
if (canonicalIp === '86.105.4.3' || canonicalIp === '::ffff:5669:403') {
  fail('staging IP resolves to the production IP');
}
if (targetIp !== canonicalIp) fail('staging IP must use its lowercase canonical spelling');

if (!path.isAbsolute(stateDir) || path.normalize(stateDir) !== stateDir) {
  fail('staging state directory must be an absolute normalized path');
}
const productionRoot = '/home/nerythdeploy/.local/state/neryth';
const candidate = path.resolve(stateDir);
const relatedToProduction = candidate === productionRoot
  || candidate.startsWith(`${productionRoot}${path.sep}`)
  || productionRoot.startsWith(`${candidate}${path.sep}`);
if (relatedToProduction) fail('staging state directory overlaps the production state root');

// Resolve through the closest existing ancestor so the same canonical and
// symlink rules apply to both pre-created and prospective staging directories.
const missingTail = [];
let existingAncestor = candidate;
let ancestorStat;
while (true) {
  try {
    ancestorStat = fs.lstatSync(existingAncestor);
    break;
  } catch (error) {
    if (error.code !== 'ENOENT') fail('staging state directory identity could not be inspected');
    const parent = path.dirname(existingAncestor);
    if (parent === existingAncestor) fail('staging state directory has no existing ancestor');
    missingTail.unshift(path.basename(existingAncestor));
    existingAncestor = parent;
  }
}
if (!ancestorStat.isDirectory() || ancestorStat.isSymbolicLink()) {
  fail('staging state directory must have a real non-symlink directory ancestor');
}
const canonicalState = path.join(fs.realpathSync.native(existingAncestor), ...missingTail);
if (canonicalState !== candidate) fail('staging state directory must be canonical and symlink-free');
const canonicalRelatedToProduction = canonicalState === productionRoot
  || canonicalState.startsWith(`${productionRoot}${path.sep}`)
  || productionRoot.startsWith(`${canonicalState}${path.sep}`);
if (canonicalRelatedToProduction) fail('staging state directory overlaps the production state root');
const stateSegments = canonicalState.toLowerCase().split(path.sep).filter(Boolean);
if (!stateSegments.some((segment) => segment === 'staging' || segment.includes('staging'))
  || stateSegments.some((segment) => /^(?:prod|production)$/.test(segment)
    || segment.includes('production'))) {
  fail('staging state directory identifies production or lacks a staging marker');
}

if (!/^neryth-staging-[a-z0-9][a-z0-9_-]{0,62}$/.test(composeProject)
  || /prod(?:uction)?/.test(composeProject)) fail('staging Compose project is invalid');
if (!/^[a-z0-9][a-z0-9_-]{0,127}$/.test(cloudflareZone)
  || !cloudflareZone.includes('staging') || /prod(?:uction)?/.test(cloudflareZone)) {
  fail('staging Cloudflare zone is invalid');
}
NODE

require_private_directory "$EVIDENCE_DIR"

RECEIPT="${EVIDENCE_DIR}/staging-gate.json"
SIGNATURE="${RECEIPT}.sig"
for output in "$RECEIPT" "$SIGNATURE"; do
    [ ! -e "$output" ] && [ ! -L "$output" ] || fail_preflight 'Staging gate output already exists; refusing to overwrite it.'
done

if [ "$MODE" = dry-run ]; then
    printf 'STAGING_GATE_PREFLIGHT mode=dry-run target=staging sourceSha=%s runId=%s result=READY\n' \
        "$EXPECTED_SHA" "$RUN_ID"
    exit 0
fi

for required_context in \
    "$STAGING_HOSTNAME" "$STAGING_TARGET_IP" "$STAGING_STATE_DIR" \
    "$STAGING_COMPOSE_PROJECT" "$STAGING_CLOUDFLARE_ZONE"; do
    [ -n "$required_context" ] || {
        printf 'BLOCKED_EXTERNAL_INPUT gate=orchestrator reason=incomplete_staging_target_context\n' >&2
        exit 78
    }
done

# Adapters intentionally receive the exact immutable source, run label, and
# protected output directory. They remain separate so each external operation
# can later own its specific target checks and bounded resource cleanup.
run_backup_restore_gate() {
    local expected_sha="$1"
    local run_id="$2"
    local evidence_dir="$3"
    : "$expected_sha" "$run_id" "$evidence_dir"
    blocked_external_input backup-restore "$run_id"
}

run_failed_deploy_gate() {
    local expected_sha="$1"
    local run_id="$2"
    local evidence_dir="$3"
    : "$expected_sha" "$run_id" "$evidence_dir"
    blocked_external_input failed-deploy "$run_id"
}

run_forward_fix_gate() {
    local expected_sha="$1"
    local run_id="$2"
    local evidence_dir="$3"
    : "$expected_sha" "$run_id" "$evidence_dir"
    blocked_external_input forward-fix "$run_id"
}

run_redis_outage_gate() {
    local expected_sha="$1"
    local run_id="$2"
    local evidence_dir="$3"
    : "$expected_sha" "$run_id" "$evidence_dir"
    blocked_external_input redis-outage "$run_id"
}

run_provider_outage_gate() {
    local expected_sha="$1"
    local run_id="$2"
    local evidence_dir="$3"
    : "$expected_sha" "$run_id" "$evidence_dir"
    blocked_external_input provider-outage "$run_id"
}

run_secret_rotation_gate() {
    local expected_sha="$1"
    local run_id="$2"
    local evidence_dir="$3"
    : "$expected_sha" "$run_id" "$evidence_dir"
    blocked_external_input secret-rotation "$run_id"
}

run_sentry_gate() {
    local expected_sha="$1"
    local run_id="$2"
    local evidence_dir="$3"
    : "$expected_sha" "$run_id" "$evidence_dir"
    blocked_external_input sentry "$run_id"
}

run_cloudflare_waf_gate() {
    local expected_sha="$1"
    local run_id="$2"
    local evidence_dir="$3"
    : "$expected_sha" "$run_id" "$evidence_dir"
    blocked_external_input cloudflare-waf "$run_id"
}

if ! run_backup_restore_gate "$EXPECTED_SHA" "$RUN_ID" "$EVIDENCE_DIR"; then
    exit 78
fi

# No overall PASS receipt is reachable until every adapter and cleanup proof is
# implemented, configured, reviewed, and independently receipt-validated.
exit 78
