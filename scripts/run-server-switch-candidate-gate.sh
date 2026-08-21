#!/usr/bin/env bash
# Run the external pre-DNS 100-VU/30-minute candidate gate and sign its receipt.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
CONTRACT="${SCRIPT_DIR}/server-switch-candidate-contract.cjs"
PROFILE="${PROJECT_DIR}/stress-test/scripts/08-server-switch-candidate-100vu.js"
FIXTURE_TOOL="${SCRIPT_DIR}/server-switch-candidate-fixture.cjs"
ORIGIN_TOOL="${SCRIPT_DIR}/server-switch-origin-exception.cjs"
MODE=""
EXPECTED_SHA=""
MANIFEST_PATH=""
RESULT_DIR=""
FIXTURE_SECRET=""
FIXTURE_ATTESTATION=""
ORIGIN_STATE=""
ORIGIN_APPLY_RECEIPT=""
CLOUDFLARE_POST_READBACK=""
STOP_FILE=""
SAMPLER_PID=""
K6_PID=""
FIXTURE_CLEANUP_RECEIPT=""
ORIGIN_RESTORE_RECEIPT=""
FINALIZATION_COMPLETE=false

usage() {
    cat <<'USAGE'
Usage: run-server-switch-candidate-gate.sh (--dry-run | --apply) --expected-sha <40hex> --manifest <absolute.json> --result-dir <absolute-directory>

Apply additionally requires absolute owner-only paths for:
  --fixture-secret --fixture-attestation --origin-state --origin-apply-receipt
  --cloudflare-post-readback

--dry-run performs local contract/tool/SSH-target checks only. --apply requires:
  SERVER_SWITCH_ACTION_APPROVAL=RUN_SERVER_SWITCH_CANDIDATE_LOAD:<expected-sha>
  RELEASE_EVIDENCE_SIGNING_FINGERPRINT=<40hex GPG signing fingerprint>
USAGE
}

fail() {
    printf 'ERROR: %s\n' "$1" >&2
    exit 1
}

assert_safe_ambient_environment() {
    local name
    for name in BASH_ENV ENV NODE_OPTIONS NODE_PATH HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY \
        http_proxy https_proxy all_proxy no_proxy K6_INSECURE_SKIP_TLS_VERIFY K6_NO_THRESHOLDS \
        K6_HTTP_DEBUG K6_OUT K6_HOSTS GIT_SSH GIT_SSH_COMMAND; do
        [ -z "${!name+x}" ] || fail "unsafe ambient environment variable is set: ${name}"
    done
    while IFS='=' read -r name _; do
        [[ "$name" == BASH_FUNC_* ]] && fail 'unsafe ambient environment contains an exported shell function'
    done < <(/usr/bin/env)
    return 0
}

resolve_trusted_tool() {
    local name="$1" candidate mode owner
    candidate="$(type -P "$name" 2>/dev/null || true)"
    [ -n "$candidate" ] && [ -f "$candidate" ] && [ -x "$candidate" ] ||
        fail "Required trusted command is unavailable: ${name}."
    read -r mode owner < <(file_mode_and_owner "$candidate")
    [ "$owner" = 0 ] || [ "$owner" = "$(id -u)" ] || fail "Trusted command owner is invalid: ${name}."
    (( (8#$mode & 8#022) == 0 )) || fail "Trusted command is group/other writable: ${name}."
    printf '%s\n' "$candidate"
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
    if [ "$MODE" = apply ] && [ "$FINALIZATION_COMPLETE" != true ]; then
        if [ -n "$FIXTURE_SECRET" ] && [ -n "$FIXTURE_ATTESTATION" ] && [ -n "$FIXTURE_CLEANUP_RECEIPT" ] \
            && [ ! -e "$FIXTURE_CLEANUP_RECEIPT" ]; then
            "$ENV_BIN" -i PATH="$(dirname "$NODE_BIN"):$(dirname "$SSH_BIN"):/usr/bin:/bin" HOME="${HOME:-}" \
                "$NODE_BIN" "$FIXTURE_TOOL" --cleanup --expected-sha "$EXPECTED_SHA" \
                --secret "$FIXTURE_SECRET" --attestation "$FIXTURE_ATTESTATION" \
                --receipt-out "$FIXTURE_CLEANUP_RECEIPT" >/dev/null 2>&1 || true
        fi
        if [ -n "$ORIGIN_STATE" ] && [ -n "$ORIGIN_APPLY_RECEIPT" ] && [ -n "$ORIGIN_RESTORE_RECEIPT" ] \
            && [ -n "$CLOUDFLARE_POST_READBACK" ] && [ ! -e "$ORIGIN_RESTORE_RECEIPT" ]; then
            "$ENV_BIN" -i PATH="$(dirname "$NODE_BIN"):$(dirname "$SSH_BIN"):/usr/bin:/bin" HOME="${HOME:-}" \
                "$NODE_BIN" "$ORIGIN_TOOL" --restore --expected-sha "$EXPECTED_SHA" \
                --state "$ORIGIN_STATE" --apply-receipt "$ORIGIN_APPLY_RECEIPT" \
                --cloudflare-readback "$CLOUDFLARE_POST_READBACK" \
                --receipt-out "$ORIGIN_RESTORE_RECEIPT" >/dev/null 2>&1 || true
        fi
    fi
    exit "$status"
}

trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

assert_safe_ambient_environment

while [ "$#" -gt 0 ]; do
    case "$1" in
        --dry-run|--apply)
            [ -z "$MODE" ] || fail 'Choose exactly one of --dry-run or --apply.'
            MODE="${1#--}"
            shift
            ;;
        --expected-sha|--manifest|--result-dir|--fixture-secret|--fixture-attestation|--origin-state|--origin-apply-receipt|--cloudflare-post-readback)
            [ "$#" -ge 2 ] || fail "$1 requires a value."
            case "$1" in
                --expected-sha) EXPECTED_SHA="$2" ;;
                --manifest) MANIFEST_PATH="$2" ;;
                --result-dir) RESULT_DIR="$2" ;;
                --fixture-secret) FIXTURE_SECRET="$2" ;;
                --fixture-attestation) FIXTURE_ATTESTATION="$2" ;;
                --origin-state) ORIGIN_STATE="$2" ;;
                --origin-apply-receipt) ORIGIN_APPLY_RECEIPT="$2" ;;
                --cloudflare-post-readback) CLOUDFLARE_POST_READBACK="$2" ;;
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

NODE_BIN="$(resolve_trusted_tool node)"
JQ_BIN="$(resolve_trusted_tool jq)"
K6_BIN="$(resolve_trusted_tool k6)"
SSH_BIN="$(resolve_trusted_tool ssh)"
SSH_KEYGEN_BIN="$(resolve_trusted_tool ssh-keygen)"
GPG_BIN="$(resolve_trusted_tool gpg)"
ENV_BIN="$(resolve_trusted_tool env)"
GIT_BIN="$(resolve_trusted_tool git)"
release_paths=(
    scripts/run-server-switch-candidate-gate.sh
    scripts/server-switch-candidate-contract.cjs
    scripts/server-switch-candidate-fixture.cjs
    scripts/server-switch-origin-exception.cjs
    scripts/sample-server-switch-candidate-resources.sh
    stress-test/scripts/08-server-switch-candidate-100vu.js
)
repo_head="$("$GIT_BIN" -C "$PROJECT_DIR" rev-parse --verify 'HEAD^{commit}')"
[ "$repo_head" = "$EXPECTED_SHA" ] || fail 'Local candidate gate checkout is not the expected release SHA.'
for release_path in "${release_paths[@]}"; do
    "$GIT_BIN" -C "$PROJECT_DIR" ls-files --error-unmatch -- "$release_path" >/dev/null 2>&1 ||
        fail "Candidate gate authority file is not tracked: ${release_path}."
done
"$GIT_BIN" -C "$PROJECT_DIR" diff --quiet --exit-code -- "${release_paths[@]}" ||
    fail 'Candidate gate authority files have unstaged changes.'
"$GIT_BIN" -C "$PROJECT_DIR" diff --cached --quiet --exit-code -- "${release_paths[@]}" ||
    fail 'Candidate gate authority files have staged changes.'
[ -f "$MANIFEST_PATH" ] && [ ! -L "$MANIFEST_PATH" ] || fail 'Manifest must be a regular, non-symlink file.'
read -r manifest_mode manifest_owner < <(file_mode_and_owner "$MANIFEST_PATH")
[ "$manifest_owner" = "$(id -u)" ] || fail 'Manifest must be owned by the current user.'
(( (8#$manifest_mode & 8#077) == 0 )) || fail 'Manifest must not grant group or other permissions.'
[ -d "$RESULT_DIR" ] && [ ! -L "$RESULT_DIR" ] || fail 'Result directory must already exist as a real directory.'
read -r result_mode result_owner < <(file_mode_and_owner "$RESULT_DIR")
[ "$result_owner" = "$(id -u)" ] || fail 'Result directory must be owned by the current user.'
(( (8#$result_mode & 8#077) == 0 )) || fail 'Result directory must not grant group or other permissions.'
"$ENV_BIN" -i PATH="$(dirname "$NODE_BIN"):/usr/bin:/bin" HOME="${HOME:-}" \
    "$NODE_BIN" "$CONTRACT" validate-manifest "$MANIFEST_PATH" "$EXPECTED_SHA" >/dev/null
target_ip="$("$JQ_BIN" -er '.target.ip' "$MANIFEST_PATH")"
ssh_alias="$("$JQ_BIN" -er '.target.sshAlias' "$MANIFEST_PATH")"
repo_path="$("$JQ_BIN" -er '.target.repoPath' "$MANIFEST_PATH")"
known_hosts="$("$JQ_BIN" -er '.target.knownHostsFile' "$MANIFEST_PATH")"
host_key_fingerprint="$("$JQ_BIN" -er '.target.hostKeyFingerprint' "$MANIFEST_PATH")"
[ -f "$known_hosts" ] && [ ! -L "$known_hosts" ] || fail 'Pinned known-hosts file is unsafe.'
read -r known_hosts_mode known_hosts_owner < <(file_mode_and_owner "$known_hosts")
[ "$known_hosts_owner" = "$(id -u)" ] && (( (8#$known_hosts_mode & 8#077) == 0 )) ||
    fail 'Pinned known-hosts file must be owner-only.'

ssh_host=""; ssh_user=""; ssh_port=""; ssh_proxycommand="none"; ssh_proxyjump="none"
ssh_permitlocalcommand=""; ssh_strict=""; ssh_known_hosts=""; ssh_identities_only=""
while read -r key value _; do
    case "$key" in
        hostname) ssh_host="$value" ;;
        user) ssh_user="$value" ;;
        port) ssh_port="$value" ;;
        proxycommand) ssh_proxycommand="$value" ;;
        proxyjump) ssh_proxyjump="$value" ;;
        permitlocalcommand) ssh_permitlocalcommand="$value" ;;
        stricthostkeychecking) ssh_strict="$value" ;;
        userknownhostsfile) ssh_known_hosts="$value" ;;
        identitiesonly) ssh_identities_only="$value" ;;
    esac
done < <("$SSH_BIN" -G -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$known_hosts" \
    -o PermitLocalCommand=no -o ProxyCommand=none -o ProxyJump=none "$ssh_alias" 2>/dev/null)
[ "$ssh_host" = "$target_ip" ] && [ "$ssh_user" = nerythdeploy ] && [ "$ssh_port" = 22 ] \
    && [ "$ssh_proxycommand" = none ] && [ "$ssh_proxyjump" = none ] \
    && [ "$ssh_permitlocalcommand" = no ] && [ "$ssh_strict" = true ] \
    && [ "$ssh_known_hosts" = "$known_hosts" ] && [ "$ssh_identities_only" = yes ] ||
    fail 'Pinned SSH effective configuration is not canonical.'
read -r _ observed_host_key _ < <("$SSH_KEYGEN_BIN" -lf "$known_hosts" -E sha256)
[ "$observed_host_key" = "$host_key_fingerprint" ] || fail 'Pinned SSH host-key fingerprint mismatch.'

if [ "$MODE" = dry-run ]; then
    printf 'SERVER_SWITCH_CANDIDATE mode=dry-run release=%s target=%s result=LOCAL_CONTRACT_VALID\n' \
        "$EXPECTED_SHA" "$target_ip"
    exit 0
fi

for required_path in "$FIXTURE_SECRET" "$FIXTURE_ATTESTATION" "$ORIGIN_STATE" "$ORIGIN_APPLY_RECEIPT" "$CLOUDFLARE_POST_READBACK"; do
    [[ "$required_path" == /* ]] && [ -f "$required_path" ] && [ ! -L "$required_path" ] ||
        fail 'Apply evidence inputs must be absolute regular files.'
    read -r required_mode required_owner < <(file_mode_and_owner "$required_path")
    [ "$required_owner" = "$(id -u)" ] && (( (8#$required_mode & 8#077) == 0 )) ||
        fail 'Apply evidence inputs must be owner-only.'
done
hash_file() {
    "$ENV_BIN" -i PATH="$(dirname "$NODE_BIN"):/usr/bin:/bin" HOME="${HOME:-}" \
        "$NODE_BIN" -e 'const fs=require("node:fs"),c=require("node:crypto");process.stdout.write(c.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))' "$1"
}
[ "$(hash_file "$FIXTURE_ATTESTATION")" = "$("$JQ_BIN" -er '.evidence.fixtureAttestationSha256' "$MANIFEST_PATH")" ] ||
    fail 'Fixture attestation digest mismatch.'
[ "$(hash_file "$ORIGIN_APPLY_RECEIPT")" = "$("$JQ_BIN" -er '.evidence.originApplyReceiptSha256' "$MANIFEST_PATH")" ] ||
    fail 'Origin apply receipt digest mismatch.'
"$JQ_BIN" -e --slurpfile secret "$FIXTURE_SECRET" --slurpfile attestation "$FIXTURE_ATTESTATION" \
    --slurpfile originState "$ORIGIN_STATE" --slurpfile originApply "$ORIGIN_APPLY_RECEIPT" '
  ($secret | length) == 1 and ($attestation | length) == 1
  and ($originState | length) == 1 and ($originApply | length) == 1
  and $secret[0].schemaVersion == 1
  and $secret[0].kind == "server-switch-candidate-fixture-secret"
  and $secret[0].expectedSha == .expectedSha
  and $secret[0].fixture.runNonce == .evidence.fixtureRunNonce
  and $secret[0].fixture.stateDigest == .evidence.fixtureStateDigest
  and $secret[0].fixture.foreignTenantWorkOrderId == .hostile.tenant.foreignWorkOrderId
  and $secret[0].fixture.foreignFacilityWorkOrderId == .hostile.facility.foreignWorkOrderId
  and $secret[0].accessToken == .hostile.tenant.accessToken
  and $secret[0].accessToken == .hostile.facility.accessToken
  and $secret[0].accessToken == .hostile.rbac.viewerAccessToken
  and $secret[0].targetIp == .target.ip
  and $secret[0].sshAlias == .target.sshAlias
  and $secret[0].knownHostsFile == .target.knownHostsFile
  and $attestation[0].kind == "server-switch-candidate-fixture-attestation"
  and $attestation[0].expectedSha == .expectedSha
  and $attestation[0].runNonce == .evidence.fixtureRunNonce
  and $attestation[0].stateDigest == .evidence.fixtureStateDigest
  and $originState[0].kind == "server-switch-origin-exception-state"
  and $originState[0].expectedSha == .expectedSha
  and $originState[0].targetIp == .target.ip
  and $originState[0].ownerIpv4 == .evidence.ownerIpv4
  and $originState[0].originalConfigSha256 == .evidence.originOriginalConfigSha256
  and $originState[0].overrideConfigSha256 == .evidence.originOverrideConfigSha256
  and $originApply[0].kind == "server-switch-origin-exception-apply"
  and $originApply[0].result == "ACTIVE"
  and $originApply[0].expectedSha == .expectedSha
  and $originApply[0].targetIp == .target.ip
  and $originApply[0].ownerIpv4 == .evidence.ownerIpv4
  and $originApply[0].originalConfigSha256 == .evidence.originOriginalConfigSha256
  and $originApply[0].overrideConfigSha256 == .evidence.originOverrideConfigSha256
' "$MANIFEST_PATH" >/dev/null || fail 'Fixture or origin evidence does not bind the candidate manifest.'

[ "${SERVER_SWITCH_ACTION_APPROVAL:-}" = "RUN_SERVER_SWITCH_CANDIDATE_LOAD:${EXPECTED_SHA}" ] ||
    fail 'Live candidate load requires the exact action-time approval token.'
signing_fingerprint="$(printf '%s' "${RELEASE_EVIDENCE_SIGNING_FINGERPRINT:-}" | tr '[:lower:]' '[:upper:]')"
[[ "$signing_fingerprint" =~ ^[0-9A-F]{40}$ ]] || fail 'A full 40-hex evidence signing fingerprint is required.'
"$GPG_BIN" --batch --list-secret-keys "$signing_fingerprint" >/dev/null 2>&1 || fail 'Pinned evidence signing key is unavailable.'

load_result="${RESULT_DIR}/candidate-load-${EXPECTED_SHA}.json"
resource_result="${RESULT_DIR}/candidate-resources-${EXPECTED_SHA}.jsonl"
receipt="${RESULT_DIR}/candidate-gate-${EXPECTED_SHA}.json"
signature="${receipt}.asc"
FIXTURE_CLEANUP_RECEIPT="${RESULT_DIR}/candidate-fixture-cleanup-receipt-${EXPECTED_SHA}.json"
ORIGIN_RESTORE_RECEIPT="${RESULT_DIR}/candidate-origin-restore-receipt-${EXPECTED_SHA}.json"
for output_path in "$load_result" "$resource_result" "$receipt" "$signature" "$FIXTURE_CLEANUP_RECEIPT" "$ORIGIN_RESTORE_RECEIPT"; do
    [ ! -e "$output_path" ] || fail 'Candidate output already exists; refusing to overwrite it.'
done
STOP_FILE="${RESULT_DIR}/.candidate-stop-${EXPECTED_SHA}"
[ ! -e "$STOP_FILE" ] || fail 'Candidate stop marker already exists.'

sample_resources() {
    while [ ! -e "$STOP_FILE" ]; do
        sample="$("$SSH_BIN" -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$known_hosts" \
            -o PermitLocalCommand=no -o ProxyCommand=none -o ProxyJump=none "$ssh_alias" \
            "cd ${repo_path} && ./scripts/sample-server-switch-candidate-resources.sh --expected-sha ${EXPECTED_SHA}")" || return 1
        "$JQ_BIN" -e '.schemaVersion == 1 and .kind == "server-switch-candidate-resource-sample"' <<<"$sample" >/dev/null || return 1
        printf '%s\n' "$sample" >> "$resource_result"
        for _ in $(seq 1 12); do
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

"$ENV_BIN" -i PATH="$(dirname "$K6_BIN"):/usr/bin:/bin" HOME="${HOME:-}" \
    NERYTH_CANDIDATE_MANIFEST_FILE="$MANIFEST_PATH" \
    NERYTH_CANDIDATE_LOAD_RESULT_FILE="$load_result" \
    "$K6_BIN" run --quiet --no-color "$PROFILE" &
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

"$ENV_BIN" -i PATH="$(dirname "$NODE_BIN"):$(dirname "$SSH_BIN"):/usr/bin:/bin" HOME="${HOME:-}" \
    "$NODE_BIN" "$FIXTURE_TOOL" --cleanup --expected-sha "$EXPECTED_SHA" \
    --secret "$FIXTURE_SECRET" --attestation "$FIXTURE_ATTESTATION" \
    --receipt-out "$FIXTURE_CLEANUP_RECEIPT" >/dev/null
"$ENV_BIN" -i PATH="$(dirname "$NODE_BIN"):$(dirname "$SSH_BIN"):/usr/bin:/bin" HOME="${HOME:-}" \
    "$NODE_BIN" "$ORIGIN_TOOL" --restore --expected-sha "$EXPECTED_SHA" \
    --state "$ORIGIN_STATE" --apply-receipt "$ORIGIN_APPLY_RECEIPT" \
    --cloudflare-readback "$CLOUDFLARE_POST_READBACK" --receipt-out "$ORIGIN_RESTORE_RECEIPT" >/dev/null

"$ENV_BIN" -i PATH="$(dirname "$NODE_BIN"):/usr/bin:/bin" HOME="${HOME:-}" \
    "$NODE_BIN" "$CONTRACT" finalize "$MANIFEST_PATH" "$load_result" "$resource_result" \
    "$FIXTURE_CLEANUP_RECEIPT" "$ORIGIN_RESTORE_RECEIPT" "$receipt" "$EXPECTED_SHA" >/dev/null
"$GPG_BIN" --batch --armor --local-user "$signing_fingerprint" --detach-sign --output "$signature" "$receipt"
valid_fingerprint="$("$GPG_BIN" --batch --status-fd 1 --verify "$signature" "$receipt" 2>/dev/null \
    | awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" { print toupper($3); exit }')"
[ "$valid_fingerprint" = "$signing_fingerprint" ] || fail 'Candidate receipt signature fingerprint mismatch.'
rm -f -- "$MANIFEST_PATH"
FINALIZATION_COMPLETE=true

printf 'SERVER_SWITCH_CANDIDATE mode=apply release=%s target=%s result=PASS receipt=%s signature=%s\n' \
    "$EXPECTED_SHA" "$target_ip" "$receipt" "$signature"
