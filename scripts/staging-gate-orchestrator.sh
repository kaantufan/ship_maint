#!/bin/bash -p
# Run the manifest-bound production-like staging gate engine. Never targets production.

set -euo pipefail
umask 077
PATH=/usr/bin:/bin
export PATH
[[ "$-" == *p* ]] || {
    printf 'STAGING_GATE_INVALID_RUNTIME: privileged Bash bootstrap is required.\n' >&2
    exit 2
}

bootstrap_fail() {
    printf 'STAGING_GATE_INVALID_RUNTIME: %s\n' "$1" >&2
    exit 2
}

NODE_BIN='/opt/neryth/bin/node-22.13.0'
NODE_DIGEST_FILE='/opt/neryth/bin/node-22.13.0.sha256'
NODE_OWNER_UID=0
TRUSTED_STAGING_ENGINE_ROOT='/opt/neryth/staging-gate'
TRUSTED_STAGING_SOURCE_ROOT='/opt/neryth/source'

trusted_stat() {
    case "$(/usr/bin/uname -s 2>/dev/null)" in
        Darwin) /usr/bin/stat -f '%u:%Lp:%l:%d:%i:%z:%m:%c' -- "$1" 2>/dev/null ;;
        Linux) /usr/bin/stat -c '%u:%a:%h:%d:%i:%s:%Y:%Z' -- "$1" 2>/dev/null ;;
        *) return 1 ;;
    esac
}

secure_ancestor_chain() {
    local current="$1" metadata owner mode
    while true; do
        [ -d "$current" ] && [ ! -L "$current" ] || return 1
        metadata="$(trusted_stat "$current")" || return 1
        IFS=: read -r owner mode _ <<<"$metadata"
        { [ "$owner" = 0 ] || [ "$owner" = "$NODE_OWNER_UID" ]; } || return 1
        [ $((8#$mode & 8#022)) -eq 0 ] || return 1
        [ "$current" != / ] || break
        current="${current%/*}"
        [ -n "$current" ] || current=/
    done
}

secure_node_file() {
    local file="$1" require_executable="$2" parent metadata owner mode links
    [ -f "$file" ] && [ ! -L "$file" ] || return 1
    parent="${file%/*}"
    [ "$(cd -P -- "$parent" 2>/dev/null && pwd)" = "$parent" ] || return 1
    secure_ancestor_chain "$parent" || return 1
    metadata="$(trusted_stat "$file")" || return 1
    IFS=: read -r owner mode links _ <<<"$metadata"
    [ "$owner" = "$NODE_OWNER_UID" ] && [ "$links" = 1 ] || return 1
    [ $((8#$mode & 8#022)) -eq 0 ] || return 1
    if [ "$require_executable" = true ]; then
        [ $((8#$mode & 8#100)) -ne 0 ] || return 1
    fi
}

node_sha256() {
    local output
    if [ -x /usr/bin/shasum ]; then
        output="$(/usr/bin/shasum -a 256 -- "$1" 2>/dev/null)" || return 1
    elif [ -x /usr/bin/sha256sum ]; then
        output="$(/usr/bin/sha256sum -- "$1" 2>/dev/null)" || return 1
    else
        return 1
    fi
    [[ "$output" =~ ^([0-9a-f]{64})[[:space:]] ]] || return 1
    printf '%s' "${BASH_REMATCH[1]}"
}

attest_node_runtime() {
    local expected_digest digest_size before after actual_digest
    secure_node_file "$NODE_BIN" true || return 1
    secure_node_file "$NODE_DIGEST_FILE" false || return 1
    digest_size="$(/usr/bin/wc -c <"$NODE_DIGEST_FILE" 2>/dev/null)" || return 1
    [ "$digest_size" -eq 65 ] || return 1
    expected_digest="$(<"$NODE_DIGEST_FILE")"
    [[ "$expected_digest" =~ ^[0-9a-f]{64}$ ]] || return 1
    before="$(trusted_stat "$NODE_BIN")" || return 1
    actual_digest="$(node_sha256 "$NODE_BIN")" || return 1
    after="$(trusted_stat "$NODE_BIN")" || return 1
    [ "$before" = "$after" ] && [ "$actual_digest" = "$expected_digest" ] || return 1
}

SCRIPT_SOURCE="${BASH_SOURCE[0]}"
case "$SCRIPT_SOURCE" in
    /*) ;;
    *) SCRIPT_SOURCE="${PWD}/${SCRIPT_SOURCE#./}" ;;
esac
[ ! -L "$SCRIPT_SOURCE" ] || bootstrap_fail 'orchestrator must not be invoked through a symlink.'
SCRIPT_PARENT="${SCRIPT_SOURCE%/*}"
SCRIPT_NAME="${SCRIPT_SOURCE##*/}"
SCRIPT_DIR="$(cd -P -- "$SCRIPT_PARENT" 2>/dev/null && pwd)" \
    || bootstrap_fail 'orchestrator directory is unavailable.'
[ -f "${SCRIPT_DIR}/${SCRIPT_NAME}" ] && [ ! -L "${SCRIPT_DIR}/${SCRIPT_NAME}" ] \
    || bootstrap_fail 'orchestrator source identity is unsafe.'
PROJECT_DIR="$TRUSTED_STAGING_SOURCE_ROOT"
RUNTIME="${SCRIPT_DIR}/lib/staging-adapter-runtime.cjs"
[ "$SCRIPT_DIR" = "$TRUSTED_STAGING_ENGINE_ROOT" ] \
    || bootstrap_fail 'orchestrator must execute from the exact trusted staging engine root.'
secure_node_file "${SCRIPT_DIR}/${SCRIPT_NAME}" true \
    || bootstrap_fail 'orchestrator source is not owned by the trusted staging engine identity.'
secure_node_file "$RUNTIME" false \
    || bootstrap_fail 'adapter runtime is not owned by the trusted staging engine identity.'
CANONICAL_GATES='backup-restore,failed-deploy,forward-fix,redis-outage,provider-outage,secret-rotation,sentry,cloudflare-waf'

MODE='dry-run'
MODE_EXPLICIT=false
TARGET=''
EXPECTED_SHA=''
RUN_ID=''
APPROVAL=''
REHEARSAL_MANIFEST=''
EVIDENCE_DIR=''
GATES=''

usage() {
    cat <<'USAGE'
Usage: staging-gate-orchestrator.sh --target staging --expected-sha <40hex> \
  --run-id <UTC-run-id> --approval <absolute-0600-approval-v2> \
  --rehearsal-manifest <absolute-0600-rehearsal-v6-image-v2-policy-v4> \
  --evidence-dir <absolute-0700-directory> --gates <canonical-gate-list> \
  [--dry-run | --execute]

No mode defaults to a read-only dry-run. Target identity, image v2,
application-config v1, execution-config v2, lifecycle v3, credential-policy v4,
all twenty-five credential roles, adapter executables/configs and signing key are
accepted only through the hash-bound rehearsal v6 chain. Missing external inputs
exit 78 before an adapter runs and before a receipt can be published.
USAGE
}

fail_argument() {
    printf 'STAGING_GATE_INVALID_ARGUMENT: %s\n' "$1" >&2
    exit 2
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --dry-run|--execute)
            [ "$MODE_EXPLICIT" = false ] || fail_argument 'Choose at most one of --dry-run or --execute.'
            MODE="${1#--}"
            MODE_EXPLICIT=true
            shift
            ;;
        --target|--expected-sha|--run-id|--approval|--rehearsal-manifest|--evidence-dir|--gates)
            [ "$#" -ge 2 ] || fail_argument "$1 requires a value."
            [[ "$2" != -* ]] || fail_argument "$1 requires a value; option-looking values are forbidden."
            case "$1" in
                --target) [ -z "$TARGET" ] || fail_argument '--target may be supplied only once.'; TARGET="$2" ;;
                --expected-sha) [ -z "$EXPECTED_SHA" ] || fail_argument '--expected-sha may be supplied only once.'; EXPECTED_SHA="$2" ;;
                --run-id) [ -z "$RUN_ID" ] || fail_argument '--run-id may be supplied only once.'; RUN_ID="$2" ;;
                --approval) [ -z "$APPROVAL" ] || fail_argument '--approval may be supplied only once.'; APPROVAL="$2" ;;
                --rehearsal-manifest) [ -z "$REHEARSAL_MANIFEST" ] || fail_argument '--rehearsal-manifest may be supplied only once.'; REHEARSAL_MANIFEST="$2" ;;
                --evidence-dir) [ -z "$EVIDENCE_DIR" ] || fail_argument '--evidence-dir may be supplied only once.'; EVIDENCE_DIR="$2" ;;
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
[[ "$RUN_ID" =~ ^[0-9]{8}T[0-9]{6}Z-[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]] \
    || fail_argument '--run-id must be a safe UTC run label.'
[ -n "$APPROVAL" ] || fail_argument '--approval is required.'
[ -n "$REHEARSAL_MANIFEST" ] || fail_argument '--rehearsal-manifest is required.'
[ -n "$EVIDENCE_DIR" ] || fail_argument '--evidence-dir is required.'
[ "$GATES" = "$CANONICAL_GATES" ] \
    || fail_argument 'Gate list must contain every canonical gate exactly once in canonical order.'
[[ "$APPROVAL" == /* ]] || fail_argument '--approval must be absolute.'
[[ "$REHEARSAL_MANIFEST" == /* ]] || fail_argument '--rehearsal-manifest must be absolute.'
[[ "$EVIDENCE_DIR" == /* ]] || fail_argument '--evidence-dir must be absolute.'
[ -f "$RUNTIME" ] && [ ! -L "$RUNTIME" ] || fail_argument 'Staging adapter runtime is unavailable.'

if ! attest_node_runtime \
    || ! /usr/bin/env -i LANG=C LC_ALL=C PATH=/usr/bin:/bin TZ=UTC \
        "$NODE_BIN" -e 'process.exit(process.versions.node === "22.13.0" ? 0 : 1)' \
        </dev/null >/dev/null 2>&1 \
    || ! attest_node_runtime; then
    printf 'BLOCKED_EXTERNAL_INPUT: pinned root-owned Node.js 22.13.0 is unavailable or changed.\n' >&2
    exit 78
fi

while IFS= read -r ambient_name; do
    if [[ "$ambient_name" =~ (^|[^A-Za-z0-9])(STAGING|DOCKER|COMPOSE|DATABASE|PROVIDER|CREDENTIAL|CREDENTIALS)([^A-Za-z0-9]|$) ]]; then
        printf 'STAGING_GATE_FAILED: Ambient environment variable is forbidden: %s\n' "$ambient_name" >&2
        exit 1
    fi
done < <(compgen -e)

attest_node_runtime || bootstrap_fail 'pinned Node.js identity changed before execution.'
exec /usr/bin/env -i LANG=C LC_ALL=C PATH=/usr/bin:/bin TZ=UTC \
    "$NODE_BIN" "$RUNTIME" \
    --project-root "$PROJECT_DIR" \
    --approval "$APPROVAL" \
    --rehearsal-manifest "$REHEARSAL_MANIFEST" \
    --expected-sha "$EXPECTED_SHA" \
    --run-id "$RUN_ID" \
    --evidence-dir "$EVIDENCE_DIR" \
    --gates "$GATES" \
    "--${MODE}"
