#!/usr/bin/env bash
# Preflight production-like staging evidence gates without ever targeting production.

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

require_private_file() {
    local file="$1"
    local label="$2"
    [[ "$file" == /* ]] || fail_preflight "$label path must be absolute."
    [ -f "$file" ] && [ ! -L "$file" ] || fail_preflight "$label must be a regular non-symlink file."
    [ "$(stat_uid "$file")" = "$(id -u)" ] || fail_preflight "$label must be owned by the current user."
    [ "$(stat_mode "$file")" = 600 ] || fail_preflight "$label must be owner-only mode 0600."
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

if [ -n "$STAGING_HOSTNAME" ]; then
    [[ "$STAGING_HOSTNAME" =~ (^|[.-])staging([.-]|$) ]] \
        && [[ ! "$STAGING_HOSTNAME" =~ ^(neryth\.com|app\.neryth\.com|admin\.neryth\.com)$ ]] \
        || fail_preflight 'Staging hostname identifies a production hostname or lacks a staging marker.'
fi
if [ -n "$STAGING_TARGET_IP" ] && [ "$STAGING_TARGET_IP" = '86.105.4.3' ]; then
    fail_preflight 'Staging IP matches the production IP.'
fi
if [ -n "$STAGING_TARGET_IP" ] \
    && [[ ! "$STAGING_TARGET_IP" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] \
    && [[ ! "$STAGING_TARGET_IP" =~ ^[0-9A-Fa-f:]+$ ]]; then
    fail_preflight 'Staging IP must be a literal IPv4 or IPv6 address.'
fi
if [ -n "$STAGING_STATE_DIR" ]; then
    [[ "$STAGING_STATE_DIR" == /*staging* ]] \
        && [ "$STAGING_STATE_DIR" != '/home/nerythdeploy/.local/state/neryth' ] \
        && [[ ! "$STAGING_STATE_DIR" =~ prod(uction)? ]] \
        || fail_preflight 'Staging state directory matches production or lacks a staging marker.'
fi
if [ -n "$STAGING_COMPOSE_PROJECT" ]; then
    [[ "$STAGING_COMPOSE_PROJECT" =~ ^neryth-staging-[a-z0-9][a-z0-9_-]{0,62}$ ]] \
        && [[ ! "$STAGING_COMPOSE_PROJECT" =~ prod(uction)? ]] \
        || fail_preflight 'Staging Compose project is not staging-only or contains a production marker.'
fi
if [ -n "$STAGING_CLOUDFLARE_ZONE" ]; then
    [[ "$STAGING_CLOUDFLARE_ZONE" =~ staging ]] \
        && [[ ! "$STAGING_CLOUDFLARE_ZONE" =~ prod(uction)? ]] \
        || fail_preflight 'Staging Cloudflare zone contains a production marker or lacks a staging marker.'
fi

require_private_file "$APPROVAL" 'Approval'
require_private_file "$IMAGE_MANIFEST" 'Image manifest'
require_private_directory "$EVIDENCE_DIR"

RECEIPT="${EVIDENCE_DIR}/staging-gate.json"
SIGNATURE="${RECEIPT}.sig"
for output in "$RECEIPT" "$SIGNATURE"; do
    [ ! -e "$output" ] && [ ! -L "$output" ] || fail_preflight 'Staging gate output already exists; refusing to overwrite it.'
done

git -C "$PROJECT_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1 \
    || fail_preflight 'Orchestrator must run from a Git worktree.'
HEAD_SHA="$(git -C "$PROJECT_DIR" rev-parse HEAD)"
[ "$HEAD_SHA" = "$EXPECTED_SHA" ] || fail_preflight 'Current HEAD does not match the exact expected SHA.'
[ -z "$(git -C "$PROJECT_DIR" status --porcelain --untracked-files=all)" ] \
    || fail_preflight 'Orchestrator requires an exact clean tracked and untracked worktree.'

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
