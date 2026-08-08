#!/usr/bin/env bash
# Run the external pre-DNS 100-VU/30-minute candidate gate and sign its receipt.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
CONTRACT="${SCRIPT_DIR}/server-switch-candidate-contract.cjs"
PROFILE="${PROJECT_DIR}/stress-test/scripts/08-server-switch-candidate-100vu.js"
MODE=""
EXPECTED_SHA=""
MANIFEST_PATH=""
RESULT_DIR=""
STOP_FILE=""
SAMPLER_PID=""
K6_PID=""

usage() {
    cat <<'USAGE'
Usage: run-server-switch-candidate-gate.sh (--dry-run | --apply) --expected-sha <40hex> --manifest <absolute.json> --result-dir <absolute-directory>

--dry-run performs local contract/tool/SSH-target checks only. --apply requires:
  SERVER_SWITCH_ACTION_APPROVAL=RUN_SERVER_SWITCH_CANDIDATE_LOAD:<expected-sha>
  RELEASE_EVIDENCE_SIGNING_FINGERPRINT=<40hex GPG signing fingerprint>
  NERYTH_CANDIDATE_ORIGIN_ATTESTATION=<43-128 char base64url secret>
USAGE
}

fail() {
    printf 'ERROR: %s\n' "$1" >&2
    exit 1
}

file_mode_and_owner() {
    local path="$1"
    if stat -f '%Lp %u' "$path" >/dev/null 2>&1; then
        stat -f '%Lp %u' "$path"
    else
        stat -c '%a %u' "$path"
    fi
}

cleanup() {
    local status=$?
    trap - EXIT HUP INT TERM
    [ -n "$STOP_FILE" ] && : > "$STOP_FILE" 2>/dev/null || true
    if [ -n "$K6_PID" ] && kill -0 "$K6_PID" 2>/dev/null; then
        kill -TERM "$K6_PID" 2>/dev/null || true
        wait "$K6_PID" 2>/dev/null || true
    fi
    if [ -n "$SAMPLER_PID" ] && kill -0 "$SAMPLER_PID" 2>/dev/null; then
        kill -TERM "$SAMPLER_PID" 2>/dev/null || true
        wait "$SAMPLER_PID" 2>/dev/null || true
    fi
    [ -n "$STOP_FILE" ] && rm -f -- "$STOP_FILE"
    exit "$status"
}

trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

while [ "$#" -gt 0 ]; do
    case "$1" in
        --dry-run|--apply)
            [ -z "$MODE" ] || fail 'Choose exactly one of --dry-run or --apply.'
            MODE="${1#--}"
            shift
            ;;
        --expected-sha|--manifest|--result-dir)
            [ "$#" -ge 2 ] || fail "$1 requires a value."
            case "$1" in
                --expected-sha) EXPECTED_SHA="$2" ;;
                --manifest) MANIFEST_PATH="$2" ;;
                --result-dir) RESULT_DIR="$2" ;;
            esac
            shift 2
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *) fail "Unknown argument: $1" ;;
    esac
done

[ -n "$MODE" ] || fail 'Choose exactly one of --dry-run or --apply.'
[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || fail 'Expected SHA must be lowercase 40-hex.'
for path_value in "$MANIFEST_PATH" "$RESULT_DIR"; do
    [[ "$path_value" == /* ]] || fail 'Manifest and result-dir paths must be absolute.'
done

for command_name in node jq k6 ssh gpg; do
    command -v "$command_name" >/dev/null 2>&1 || fail "Required command is unavailable: ${command_name}."
done
[ -f "$MANIFEST_PATH" ] && [ ! -L "$MANIFEST_PATH" ] || fail 'Manifest must be a regular, non-symlink file.'
read -r manifest_mode manifest_owner < <(file_mode_and_owner "$MANIFEST_PATH")
[ "$manifest_owner" = "$(id -u)" ] || fail 'Manifest must be owned by the current user.'
(( (8#$manifest_mode & 8#077) == 0 )) || fail 'Manifest must not grant group or other permissions.'
[ -d "$RESULT_DIR" ] && [ ! -L "$RESULT_DIR" ] || fail 'Result directory must already exist as a real directory.'
read -r result_mode result_owner < <(file_mode_and_owner "$RESULT_DIR")
[ "$result_owner" = "$(id -u)" ] || fail 'Result directory must be owned by the current user.'
(( (8#$result_mode & 8#077) == 0 )) || fail 'Result directory must not grant group or other permissions.'
node "$CONTRACT" validate-manifest "$MANIFEST_PATH" "$EXPECTED_SHA" >/dev/null
target_ip="$(jq -er '.target.ip' "$MANIFEST_PATH")"
ssh_alias="$(jq -er '.target.sshAlias' "$MANIFEST_PATH")"
repo_path="$(jq -er '.target.repoPath' "$MANIFEST_PATH")"
ssh_host="$(ssh -G "$ssh_alias" 2>/dev/null | awk '$1 == "hostname" { print $2; exit }')"
[ "$ssh_host" = "$target_ip" ] || fail 'Pinned SSH alias does not resolve to the candidate target IP.'

if [ "$MODE" = dry-run ]; then
    printf 'SERVER_SWITCH_CANDIDATE mode=dry-run release=%s target=%s result=LOCAL_CONTRACT_VALID\n' \
        "$EXPECTED_SHA" "$target_ip"
    exit 0
fi

[ "${SERVER_SWITCH_ACTION_APPROVAL:-}" = "RUN_SERVER_SWITCH_CANDIDATE_LOAD:${EXPECTED_SHA}" ] ||
    fail 'Live candidate load requires the exact action-time approval token.'
signing_fingerprint="$(printf '%s' "${RELEASE_EVIDENCE_SIGNING_FINGERPRINT:-}" | tr '[:lower:]' '[:upper:]')"
[[ "$signing_fingerprint" =~ ^[0-9A-F]{40}$ ]] || fail 'A full 40-hex evidence signing fingerprint is required.'
gpg --batch --list-secret-keys "$signing_fingerprint" >/dev/null 2>&1 || fail 'Pinned evidence signing key is unavailable.'
origin_attestation="${NERYTH_CANDIDATE_ORIGIN_ATTESTATION:-}"
[[ "$origin_attestation" =~ ^[A-Za-z0-9_-]{43,128}$ ]] ||
    fail 'A fresh bounded base64url candidate-origin attestation is required.'

load_result="${RESULT_DIR}/candidate-load-${EXPECTED_SHA}.json"
resource_result="${RESULT_DIR}/candidate-resources-${EXPECTED_SHA}.jsonl"
receipt="${RESULT_DIR}/candidate-gate-${EXPECTED_SHA}.json"
signature="${receipt}.asc"
for output_path in "$load_result" "$resource_result" "$receipt" "$signature"; do
    [ ! -e "$output_path" ] || fail 'Candidate output already exists; refusing to overwrite it.'
done
STOP_FILE="${RESULT_DIR}/.candidate-stop-${EXPECTED_SHA}"
[ ! -e "$STOP_FILE" ] || fail 'Candidate stop marker already exists.'

sample_resources() {
    while [ ! -e "$STOP_FILE" ]; do
        sample="$(ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$ssh_alias" \
            "cd ${repo_path} && ./scripts/sample-server-switch-candidate-resources.sh --expected-sha ${EXPECTED_SHA}")" || return 1
        jq -e '.schemaVersion == 1 and .kind == "server-switch-candidate-resource-sample"' <<<"$sample" >/dev/null || return 1
        printf '%s\n' "$sample" >> "$resource_result"
        for _ in $(seq 1 15); do
            [ ! -e "$STOP_FILE" ] || return 0
            sleep 1
        done
    done
}

sample_resources &
SAMPLER_PID=$!
for _ in $(seq 1 20); do
    [ -s "$resource_result" ] && break
    kill -0 "$SAMPLER_PID" 2>/dev/null || fail 'Candidate resource sampler failed before load start.'
    sleep 1
done
[ -s "$resource_result" ] || fail 'Candidate resource sampler did not produce its first sample.'

NERYTH_CANDIDATE_MANIFEST_FILE="$MANIFEST_PATH" \
NERYTH_CANDIDATE_LOAD_RESULT_FILE="$load_result" \
NERYTH_CANDIDATE_ORIGIN_ATTESTATION="$origin_attestation" \
    k6 run --include-system-env-vars --quiet --no-color "$PROFILE" &
K6_PID=$!
if ! wait "$K6_PID"; then
    K6_PID=""
    fail 'Candidate k6 soak failed or breached a threshold.'
fi
K6_PID=""
: > "$STOP_FILE"
if ! wait "$SAMPLER_PID"; then
    SAMPLER_PID=""
    fail 'Candidate resource sampling failed.'
fi
SAMPLER_PID=""

node "$CONTRACT" finalize "$MANIFEST_PATH" "$load_result" "$resource_result" "$receipt" "$EXPECTED_SHA" >/dev/null
gpg --batch --armor --local-user "$signing_fingerprint" --detach-sign --output "$signature" "$receipt"
valid_fingerprint="$(gpg --batch --status-fd 1 --verify "$signature" "$receipt" 2>/dev/null \
    | awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" { print toupper($3); exit }')"
[ "$valid_fingerprint" = "$signing_fingerprint" ] || fail 'Candidate receipt signature fingerprint mismatch.'

printf 'SERVER_SWITCH_CANDIDATE mode=apply release=%s target=%s result=PASS receipt=%s signature=%s\n' \
    "$EXPECTED_SHA" "$target_ip" "$receipt" "$signature"
