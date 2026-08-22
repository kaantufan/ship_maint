#!/bin/bash
# Provision, exercise, tear down, and sign the external pre-DNS candidate gate.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd -P -- "${BASH_SOURCE[0]%/*}" && pwd)"
PROJECT_DIR="$(cd -P -- "${SCRIPT_DIR}/.." && pwd)"
CONTRACT="${SCRIPT_DIR}/server-switch-candidate-contract.cjs"
PROFILE="${PROJECT_DIR}/stress-test/scripts/08-server-switch-candidate-100vu.js"
FIXTURE_TOOL="${SCRIPT_DIR}/server-switch-candidate-fixture.cjs"
ORIGIN_TOOL="${SCRIPT_DIR}/server-switch-origin-exception.cjs"
CADDYFILE="${PROJECT_DIR}/Caddyfile"

readonly TOOL_ROOT='/usr/local/libexec/neryth-gate'
readonly NODE_BIN="${TOOL_ROOT}/node"
readonly K6_BIN="${TOOL_ROOT}/k6"
readonly REMOTE_RUNTIME_PRODUCER='/usr/local/libexec/neryth-gate/produce-admin-control-plane-runtime-acceptance.cjs'
readonly REMOTE_RUNTIME_SIGNATURE_FINALIZER='/usr/local/libexec/neryth-gate/finalize-admin-runtime-acceptance-signature'
readonly REMOTE_SAMPLER_WRAPPER='/usr/local/libexec/neryth-gate/run-server-switch-candidate-resource-sample'
readonly REMOTE_ORIGIN_GUARD='/usr/local/libexec/neryth-gate/server-switch-origin-guard'
readonly REMOTE_EVIDENCE_EXPORTER='/usr/local/libexec/neryth-gate/export-server-switch-candidate-evidence'
readonly TOOLCHAIN_RECEIPT="${TOOL_ROOT}/candidate-toolchain-install.json"
readonly JQ_BIN='/usr/bin/jq'
readonly SSH_BIN='/usr/bin/ssh'
readonly SSH_KEYGEN_BIN='/usr/bin/ssh-keygen'
readonly SSH_IDENTITY='/Users/kaantufan/.ssh/neryth'
readonly SSH_AUDIT_LABEL='fixed-target-no-config'
readonly OWNER_SIGNING_LAUNCHER='/opt/neryth/bin/neryth-owner-runtime-attestations'
readonly SUDO_BIN='/usr/bin/sudo'
readonly GIT_BIN="${TOOL_ROOT}/git"
readonly ENV_BIN='/usr/bin/env'
readonly AWK_BIN='/usr/bin/awk'
readonly STAT_BIN='/usr/bin/stat'
readonly ID_BIN='/usr/bin/id'
readonly CURL_BIN='/usr/bin/curl'
readonly SLEEP_BIN='/bin/sleep'
readonly RM_BIN='/bin/rm'
readonly CHMOD_BIN='/bin/chmod'
readonly TR_BIN='/usr/bin/tr'
readonly SIGNING_PRINCIPAL='neryth-server-switch-candidate-v1'
readonly SIGNING_NAMESPACE='neryth-server-switch-candidate'

MODE=''
EXPECTED_SHA=''
REQUEST_PATH=''
RESULT_DIR=''
CLOUDFLARE_PRE_READBACK=''
CLOUDFLARE_POST_READBACK=''
FIXTURE_MAY_EXIST=false
ORIGIN_MAY_BE_ACTIVE=false
FINALIZATION_COMPLETE=false
STOP_FILE=''
SAMPLER_PID=''
OWNER_IP_MONITOR_PID=''
K6_PID=''
RUNNER_PID="$$"
FIXTURE_SECRET=''
FIXTURE_ATTESTATION=''
FIXTURE_OBSERVATION=''
FIXTURE_CLEANUP_RECEIPT=''
FIXTURE_JOURNAL=''
FIXTURE_RECOVERY_RECEIPT=''
ORIGIN_STATE=''
ORIGIN_APPLY_RECEIPT=''
ORIGIN_ACTIVE_OBSERVATION=''
ORIGIN_RESTORE_RECEIPT=''
ORIGIN_RECOVERY_RECEIPT=''
MANIFEST_PATH=''
RUNTIME_RECEIPT=''
RUNTIME_SIGNATURE=''
RUNTIME_SIGNING_REQUEST=''
RUNTIME_FINALIZATION=''
RUNTIME_TRUST=''
OWNER_IP_EVIDENCE=''
OWNER_IP_STOP_FILE=''
request_sha256=''

usage() {
    /bin/cat <<'USAGE'
Usage: run-server-switch-candidate-gate.sh (--dry-run | --apply) \
  --expected-sha <40hex> --request <absolute-owner-only.json> \
  --result-dir <absolute-owner-only-directory>

The request contains no access tokens and no caller-authored evidence. The gate
itself creates/verifies/cleans the disposable fixture, applies/verifies/restores
the exact app-only origin exception, and creates the runtime manifest.

Apply requires:
  SERVER_SWITCH_ACTION_APPROVAL=RUN_SERVER_SWITCH_CANDIDATE_LOAD:<expected-sha>
  RELEASE_EVIDENCE_SIGNING_KEY=<absolute owner-only Ed25519 private key>
  RELEASE_EVIDENCE_ALLOWED_SIGNERS=<absolute owner-only SSH allowed_signers file>
  ADMIN_RUNTIME_ACCEPTANCE_SIGNING_KEY=<distinct absolute owner-only Ed25519 private key>
  RUNTIME_COMMISSION_ALLOWED_SIGNERS=<absolute owner-only commission SSH allowed_signers file>
  RUNTIME_INSTALL_ALLOWED_SIGNERS=<absolute owner-only installer SSH allowed_signers file>
USAGE
}

fail() {
    printf 'ERROR: %s\n' "$1" >&2
    exit 1
}

file_mode_and_owner() {
    if "$STAT_BIN" -f '%Lp %u' "$1" >/dev/null 2>&1; then
        "$STAT_BIN" -f '%Lp %u' "$1"
    else
        "$STAT_BIN" -c '%a %u' "$1"
    fi
}

assert_immutable_tool() {
    local candidate="$1" current='' component='' mode='' owner=''
    [[ "$candidate" == /* ]] && [ -f "$candidate" ] && [ -x "$candidate" ] && [ ! -L "$candidate" ] ||
        fail "Required immutable tool is unavailable or symlinked: ${candidate}."
    current='/'
    IFS='/' read -r -a components <<<"${candidate#/}"
    for component in "${components[@]}"; do
        current="${current%/}/${component}"
        [ ! -L "$current" ] || fail "Immutable tool ancestor is symlinked: ${current}."
        read -r mode owner < <(file_mode_and_owner "$current")
        [ "$owner" = 0 ] || fail "Immutable tool or ancestor is not root-owned: ${current}."
        (( (8#$mode & 8#022) == 0 )) || fail "Immutable tool or ancestor is group/other writable: ${current}."
    done
}

assert_sudo_owner_signing_authority() {
    local candidate="$OWNER_SIGNING_LAUNCHER" current='' component='' mode='' owner=''
    [[ "$candidate" == /* ]] && [ -f "$candidate" ] && [ ! -L "$candidate" ] ||
        fail 'Owner signing launcher is unavailable or symlinked.'
    current='/'
    IFS='/' read -r -a components <<<"${candidate#/}"
    for component in "${components[@]}"; do
        current="${current%/}/${component}"
        [ ! -L "$current" ] || fail "Owner signing authority ancestor is symlinked: ${current}."
        read -r mode owner < <(file_mode_and_owner "$current")
        [ "$owner" = 0 ] || fail "Owner signing authority is not root-owned: ${current}."
        (( (8#$mode & 8#022) == 0 )) ||
            fail "Owner signing authority is group/other writable: ${current}."
    done
    "$SUDO_BIN" -n "$OWNER_SIGNING_LAUNCHER" --probe-authority --expected-sha "$EXPECTED_SHA" \
        >/dev/null || fail 'Installed owner signing authority sudo probe failed.'
}

assert_safe_ambient_environment() {
    local name=''
    for name in BASH_ENV ENV CDPATH GLOBIGNORE NODE_OPTIONS NODE_PATH PERL5OPT PERL5LIB \
        HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY \
        http_proxy https_proxy all_proxy no_proxy K6_INSECURE_SKIP_TLS_VERIFY K6_NO_THRESHOLDS \
        K6_HTTP_DEBUG K6_OUT K6_HOSTS GIT_CONFIG_GLOBAL GIT_CONFIG_SYSTEM GIT_SSH GIT_SSH_COMMAND \
        SSH_ASKPASS SSH_AUTH_SOCK; do
        [ -z "${!name+x}" ] || fail "unsafe ambient environment variable is set: ${name}"
    done
    while IFS='=' read -r name _; do
        [[ "$name" == BASH_FUNC_* ]] && fail 'unsafe ambient environment contains an exported shell function'
    done < <("$ENV_BIN")
    return 0
}

assert_owner_only_file() {
    local file="$1" label="$2" mode='' owner=''
    [[ "$file" == /* ]] && [ -f "$file" ] && [ ! -L "$file" ] || fail "${label} must be an absolute regular non-symlink file."
    read -r mode owner < <(file_mode_and_owner "$file")
    [ "$owner" = "$("$ID_BIN" -u)" ] && (( (8#$mode & 8#077) == 0 )) || fail "${label} must be owner-only."
}

assert_output_absent() {
    [ ! -e "$1" ] && [ ! -L "$1" ] || fail 'Candidate output already exists; refusing to overwrite it.'
}

assert_pinned_toolchain() {
    local tool_name='' path_value='' expected_hash='' observed_hash='' receipt_mode='' receipt_owner=''
    [[ "$TOOLCHAIN_RECEIPT" == /* ]] && [ -f "$TOOLCHAIN_RECEIPT" ] && [ ! -L "$TOOLCHAIN_RECEIPT" ] ||
        fail 'Root-owned candidate toolchain receipt is missing.'
    read -r receipt_mode receipt_owner < <(file_mode_and_owner "$TOOLCHAIN_RECEIPT")
    [ "$receipt_owner" = 0 ] && (( (8#$receipt_mode & 8#022) == 0 )) ||
        fail 'Candidate toolchain receipt is not root-owned and immutable.'
    "$JQ_BIN" -e '
      .schemaVersion == 1 and .kind == "neryth-candidate-toolchain-install"
      and (.installedAt | type == "string" and fromdateiso8601 > 0)
      and (.tools | keys | sort) == (["git","k6","node"] | sort)
      and .tools.git.path == "/usr/local/libexec/neryth-gate/git"
      and .tools.node.path == "/usr/local/libexec/neryth-gate/node"
      and .tools.k6.path == "/usr/local/libexec/neryth-gate/k6"
      and (.tools | all(.[]; (.sha256 | test("^[a-f0-9]{64}$"))
        and (.archiveSha256 | test("^[a-f0-9]{64}$")) and (.bytes | type == "number" and . > 0)
        and (.sourceUrl | type == "string" and startswith("https://"))))
    ' "$TOOLCHAIN_RECEIPT" >/dev/null || fail 'Candidate toolchain install receipt is invalid.'
    for tool_name in git node k6; do
        path_value="$("$JQ_BIN" -er --arg name "$tool_name" '.tools[$name].path' "$TOOLCHAIN_RECEIPT")"
        expected_hash="$("$JQ_BIN" -er --arg name "$tool_name" '.tools[$name].sha256' "$TOOLCHAIN_RECEIPT")"
        observed_hash="$(sha256_file "$path_value")"
        [ "$observed_hash" = "$expected_hash" ] || fail "Installed ${tool_name} bytes differ from the root toolchain receipt."
    done
}

run_node() {
    "$ENV_BIN" -i PATH="${TOOL_ROOT}:/usr/bin:/bin" HOME=/var/empty LANG=C LC_ALL=C TZ=UTC \
        "$NODE_BIN" "$@"
}

sha256_file() {
    "$ENV_BIN" -i PATH="${TOOL_ROOT}:/usr/bin:/bin" LANG=C LC_ALL=C TZ=UTC \
        "$NODE_BIN" -e 'const fs=require("node:fs"),c=require("node:crypto");const h=c.createHash("sha256");const s=fs.createReadStream(process.argv[1]);s.on("data",x=>h.update(x));s.on("end",()=>process.stdout.write(h.digest("hex")+"\n"));s.on("error",()=>process.exit(1));' "$1"
}

git_fixed() {
    "$ENV_BIN" -i PATH="${TOOL_ROOT}:/usr/bin:/bin" HOME='' LANG=C LC_ALL=C TZ=UTC GIT_CONFIG_NOSYSTEM=1 \
        "$GIT_BIN" "$@"
}

ssh_base() {
    "$ENV_BIN" -i PATH=/usr/bin:/bin HOME=/var/empty LANG=C LC_ALL=C TZ=UTC \
    "$SSH_BIN" -F /dev/null -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$known_hosts" \
        -o IdentitiesOnly=yes -o IdentityAgent=none -o PermitLocalCommand=no -o LocalCommand=none \
        -o ControlMaster=no -o ControlPath=none -o ControlPersist=no \
        -o ClearAllForwardings=yes -o RequestTTY=no -o PasswordAuthentication=no \
        -o KbdInteractiveAuthentication=no -o PreferredAuthentications=publickey \
        -o ProxyCommand=none -o ProxyJump=none -i "$SSH_IDENTITY" -p 22 -l nerythdeploy -- "$target_ip" "$@"
}

fetch_remote_runtime_evidence() {
    local evidence_name="$1" local_path="$2"
    [[ "$evidence_name" =~ ^(runtime-(receipt|signing-request|trust|provenance|ai|email-storage|malware|monitor-zero-incidents|backup-restore|signature|finalization-journal)|commission-(receipt|signature|trust)|install-(receipt|signature|trust))$ ]] ||
        fail 'Remote runtime evidence name is not allowlisted.'
    assert_output_absent "$local_path"
    if ! (set -C; ssh_base "/usr/bin/sudo -n ${REMOTE_EVIDENCE_EXPORTER} --expected-sha ${EXPECTED_SHA} --name ${evidence_name}" > "$local_path"); then
        fail "Remote runtime evidence export failed: ${evidence_name}."
    fi
    "$CHMOD_BIN" 600 "$local_path"
    [ -s "$local_path" ] || fail "Remote runtime evidence is empty: ${evidence_name}."
}

validate_runtime_signing_request() {
    "$ENV_BIN" -i PATH="${TOOL_ROOT}:/usr/bin:/bin" LANG=C LC_ALL=C TZ=UTC \
        "$NODE_BIN" -e '
const crypto = require("node:crypto"); const fs = require("node:fs");
const canonical = (v) => Buffer.from(`${JSON.stringify(v)}\n`); const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const [requestPath, receiptPath, expectedSha] = process.argv.slice(1);
const requestBytes = fs.readFileSync(requestPath); const receiptBytes = fs.readFileSync(receiptPath);
const request = JSON.parse(requestBytes); const receipt = JSON.parse(receiptBytes);
if (!canonical(request).equals(requestBytes) || !canonical(receipt).equals(receiptBytes)) throw new Error("noncanonical runtime signing evidence");
const keys = ["schemaVersion","kind","releaseSha","targetDatabase","targetContextSha256","receiptPath","signaturePath","receiptSha256","principal","namespace","createdAt","challengeSha256"];
if (Object.keys(request).join("\0") !== keys.join("\0")) throw new Error("runtime signing request shape");
const material = Object.fromEntries(keys.slice(0, -1).map((key) => [key, request[key]]));
if (request.schemaVersion !== 1 || request.kind !== "neryth-admin-runtime-acceptance-signing-request"
  || request.releaseSha !== expectedSha || receipt.releaseSha !== expectedSha
  || request.targetDatabase !== receipt.targetDatabase || request.targetContextSha256 !== receipt.targetContextSha256
  || request.receiptPath !== "/var/lib/neryth/admin-control-plane-cutover/runtime-acceptance.json"
  || request.signaturePath !== "/var/lib/neryth/admin-control-plane-cutover/runtime-acceptance.json.sig"
  || request.receiptSha256 !== sha(receiptBytes) || request.principal !== "neryth-admin-runtime-acceptance-v1"
  || request.namespace !== "neryth-admin-runtime-acceptance" || request.createdAt !== receipt.completedAt
  || request.challengeSha256 !== sha(canonical(material))) throw new Error("runtime signing request binding");
' "$RUNTIME_SIGNING_REQUEST" "$RUNTIME_RECEIPT" "$EXPECTED_SHA"
}

revalidate_owner_ipv4() {
    local phase="$1" observed=''
    observed="$(observe_owner_ipv4)" || fail "Owner IPv4 ${phase} revalidation failed."
    [ "$observed" = "$owner_ipv4" ] || fail "Owner IPv4 changed during ${phase}; origin exception cannot continue."
}

observe_owner_ipv4() {
    "$ENV_BIN" -i PATH='/usr/bin:/bin' LANG=C LC_ALL=C TZ=UTC \
        "$CURL_BIN" -q --fail --silent --show-error --proto '=https' --tlsv1.2 \
        --connect-timeout 8 --max-time 15 https://api.ipify.org
}

monitor_owner_ipv4() {
    local observed='' observed_at='' second=''
    while [ ! -e "$OWNER_IP_STOP_FILE" ]; do
        observed="$(observe_owner_ipv4)" || {
            kill -TERM "$K6_PID" 2>/dev/null || true
            kill -TERM "$RUNNER_PID" 2>/dev/null || true
            return 1
        }
        if [ "$observed" != "$owner_ipv4" ]; then
            kill -TERM "$K6_PID" 2>/dev/null || true
            kill -TERM "$RUNNER_PID" 2>/dev/null || true
            return 1
        fi
        observed_at="$("$JQ_BIN" -nr 'now | todateiso8601')" || {
            kill -TERM "$K6_PID" 2>/dev/null || true
            kill -TERM "$RUNNER_PID" 2>/dev/null || true
            return 1
        }
        "$JQ_BIN" -cn --arg sha "$EXPECTED_SHA" --arg nonce "$run_nonce" \
            --arg requestSha256 "$request_sha256" --arg observedAt "$observed_at" --arg ip "$observed" \
            '{schemaVersion:1,kind:"server-switch-candidate-owner-ip-observation",releaseSha:$sha,
              runNonce:$nonce,requestSha256:$requestSha256,observedAt:$observedAt,observedIpv4:$ip}' \
            >> "$OWNER_IP_EVIDENCE" || {
                kill -TERM "$K6_PID" 2>/dev/null || true
                kill -TERM "$RUNNER_PID" 2>/dev/null || true
                return 1
            }
        for ((second=0; second<12; second+=1)); do
            [ ! -e "$OWNER_IP_STOP_FILE" ] || return 0
            "$SLEEP_BIN" 1
        done
    done
}

teardown() {
    local status=$? teardown_failed=false
    trap - EXIT HUP INT TERM
    if [ -n "$STOP_FILE" ]; then : > "$STOP_FILE" 2>/dev/null || true; fi
    if [ -n "$OWNER_IP_STOP_FILE" ]; then : > "$OWNER_IP_STOP_FILE" 2>/dev/null || true; fi
    if [ -n "$K6_PID" ] && kill -0 "$K6_PID" 2>/dev/null; then
        kill -TERM "$K6_PID" 2>/dev/null || true
        wait "$K6_PID" 2>/dev/null || true
    fi
    if [ -n "$SAMPLER_PID" ] && kill -0 "$SAMPLER_PID" 2>/dev/null; then
        kill -TERM "$SAMPLER_PID" 2>/dev/null || true
        wait "$SAMPLER_PID" 2>/dev/null || true
    fi
    if [ -n "$OWNER_IP_MONITOR_PID" ] && kill -0 "$OWNER_IP_MONITOR_PID" 2>/dev/null; then
        kill -TERM "$OWNER_IP_MONITOR_PID" 2>/dev/null || true
        wait "$OWNER_IP_MONITOR_PID" 2>/dev/null || true
    fi
    if [ "$MODE" = apply ] && [ "$FINALIZATION_COMPLETE" != true ]; then
        if [ "$FIXTURE_MAY_EXIST" = true ]; then
            if [ -f "$FIXTURE_JOURNAL" ]; then
                if run_node "$FIXTURE_TOOL" --recover --expected-sha "$EXPECTED_SHA" \
                    --journal "$FIXTURE_JOURNAL" --secret "$FIXTURE_SECRET" \
                    --receipt-out "$FIXTURE_RECOVERY_RECEIPT" >/dev/null; then
                    FIXTURE_MAY_EXIST=false
                else
                    teardown_failed=true
                fi
            elif [ ! -f "$FIXTURE_SECRET" ] && [ ! -f "$FIXTURE_JOURNAL" ]; then
                FIXTURE_MAY_EXIST=false
            else
                teardown_failed=true
            fi
        fi
        if [ "$ORIGIN_MAY_BE_ACTIVE" = true ]; then
            if [ -f "$ORIGIN_STATE" ] && [ -f "$ORIGIN_APPLY_RECEIPT" ] && [ ! -e "$ORIGIN_RESTORE_RECEIPT" ]; then
                if run_node "$ORIGIN_TOOL" --restore --expected-sha "$EXPECTED_SHA" \
                    --run-nonce "$run_nonce" --request-sha256 "$request_sha256" \
                    --state "$ORIGIN_STATE" --apply-receipt "$ORIGIN_APPLY_RECEIPT" \
                    --cloudflare-readback-out "$CLOUDFLARE_POST_READBACK" \
                    --receipt-out "$ORIGIN_RESTORE_RECEIPT" >/dev/null; then
                    ORIGIN_MAY_BE_ACTIVE=false
                else
                    teardown_failed=true
                fi
            elif [ -f "$ORIGIN_STATE" ] && [ ! -e "$ORIGIN_RECOVERY_RECEIPT" ]; then
                if run_node "$ORIGIN_TOOL" --recover --expected-sha "$EXPECTED_SHA" \
                    --run-nonce "$run_nonce" --request-sha256 "$request_sha256" \
                    --state "$ORIGIN_STATE" --cloudflare-readback-out "$CLOUDFLARE_POST_READBACK" \
                    --receipt-out "$ORIGIN_RECOVERY_RECEIPT" >/dev/null; then
                    ORIGIN_MAY_BE_ACTIVE=false
                else
                    teardown_failed=true
                fi
            elif [ ! -f "$ORIGIN_STATE" ]; then
                ORIGIN_MAY_BE_ACTIVE=false
            else
                teardown_failed=true
            fi
        fi
    fi
    if [ -n "$STOP_FILE" ]; then "$RM_BIN" -f -- "$STOP_FILE"; fi
    if [ -n "$OWNER_IP_STOP_FILE" ]; then "$RM_BIN" -f -- "$OWNER_IP_STOP_FILE"; fi
    if [ -n "$MANIFEST_PATH" ] && [ -f "$MANIFEST_PATH" ]; then "$RM_BIN" -f -- "$MANIFEST_PATH"; fi
    if [ "$teardown_failed" = true ]; then
        printf 'ERROR: candidate teardown failed; fixture/origin recovery evidence is incomplete.\n' >&2
        exit 125
    fi
    exit "$status"
}

trap teardown EXIT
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
        --expected-sha|--request|--result-dir)
            [ "$#" -ge 2 ] || fail "$1 requires a value."
            case "$1" in
                --expected-sha) EXPECTED_SHA="$2" ;;
                --request) REQUEST_PATH="$2" ;;
                --result-dir) RESULT_DIR="$2" ;;
            esac
            shift 2
            ;;
        -h|--help) usage; exit 0 ;;
        *) fail "Unknown argument: $1" ;;
    esac
done

[ -n "$MODE" ] || fail 'Choose exactly one of --dry-run or --apply.'
[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || fail 'Expected SHA must be lowercase 40-hex.'
assert_owner_only_file "$REQUEST_PATH" 'Candidate request'
[[ "$RESULT_DIR" == /* ]] && [ -d "$RESULT_DIR" ] && [ ! -L "$RESULT_DIR" ] || fail 'Result directory must be absolute and real.'
read -r result_mode result_owner < <(file_mode_and_owner "$RESULT_DIR")
[ "$result_owner" = "$("$ID_BIN" -u)" ] && (( (8#$result_mode & 8#077) == 0 )) || fail 'Result directory must be owner-only.'

for tool in "$NODE_BIN" "$K6_BIN" "$JQ_BIN" "$SSH_BIN" "$SSH_KEYGEN_BIN" \
    "$GIT_BIN" "$ENV_BIN" "$AWK_BIN" "$STAT_BIN" "$ID_BIN" "$CURL_BIN" "$SLEEP_BIN" "$RM_BIN" \
    "$TR_BIN" "$CHMOD_BIN" "$SUDO_BIN"; do
    assert_immutable_tool "$tool"
done
assert_sudo_owner_signing_authority
assert_pinned_toolchain

release_paths=(
    scripts/run-server-switch-candidate-gate.sh
    scripts/server-switch-candidate-contract.cjs
    scripts/server-switch-candidate-fixture.cjs
    scripts/server-switch-candidate-fixture-contract.cjs
    scripts/server-switch-origin-exception.cjs
    scripts/produce-admin-control-plane-runtime-acceptance.cjs
    scripts/sample-server-switch-candidate-resources.sh
    scripts/verify-server-switch-candidate-receipt.sh
    stress-test/scripts/08-server-switch-candidate-100vu.js
    Caddyfile
)
repo_head="$(git_fixed -C "$PROJECT_DIR" rev-parse --verify 'HEAD^{commit}')"
[ "$repo_head" = "$EXPECTED_SHA" ] || fail 'Local candidate gate checkout is not the expected release SHA.'
for release_path in "${release_paths[@]}"; do
    git_fixed -C "$PROJECT_DIR" ls-files --error-unmatch -- "$release_path" >/dev/null 2>&1 || fail "Candidate gate authority file is not tracked: ${release_path}."
done
git_fixed -C "$PROJECT_DIR" diff --quiet --exit-code -- "${release_paths[@]}" || fail 'Candidate gate authority files have unstaged changes.'
git_fixed -C "$PROJECT_DIR" diff --cached --quiet --exit-code -- "${release_paths[@]}" || fail 'Candidate gate authority files have staged changes.'

run_node "$CONTRACT" validate-request "$REQUEST_PATH" "$EXPECTED_SHA" >/dev/null
request_sha256="$(sha256_file "$REQUEST_PATH")"
[[ "$request_sha256" =~ ^[a-f0-9]{64}$ ]] || fail 'Candidate request digest is invalid.'
target_ip="$("$JQ_BIN" -er '.target.ip' "$REQUEST_PATH")"
known_hosts="$("$JQ_BIN" -er '.target.knownHostsFile' "$REQUEST_PATH")"
host_key_fingerprint="$("$JQ_BIN" -er '.target.hostKeyFingerprint' "$REQUEST_PATH")"
run_nonce="$("$JQ_BIN" -er '.fixtureRunNonce' "$REQUEST_PATH")"
owner_ipv4="$("$JQ_BIN" -er '.ownerIpv4' "$REQUEST_PATH")"
source_ip="$("$JQ_BIN" -er '.target.sourceIp' "$REQUEST_PATH")"
assert_owner_only_file "$known_hosts" 'Pinned known-hosts file'

known_host_line=''; known_host_count=0
while IFS= read -r line || [ -n "$line" ]; do known_host_line="$line"; known_host_count=$((known_host_count + 1)); done < "$known_hosts"
[ "$known_host_count" -eq 1 ] || fail 'Pinned known-hosts file must contain exactly one target entry.'
read -r known_host_name known_host_type known_host_key known_host_extra <<<"$known_host_line"
[ "$known_host_name" = "$target_ip" ] && [ "$known_host_type" = ssh-ed25519 ] \
    && [[ "$known_host_key" =~ ^[A-Za-z0-9+/]+={0,2}$ ]] && [ -z "${known_host_extra:-}" ] || fail 'Pinned known-hosts entry is not the exact target ED25519 key.'
read -r _ observed_host_key _ < <("$SSH_KEYGEN_BIN" -lf "$known_hosts" -E sha256)
[ "$observed_host_key" = "$host_key_fingerprint" ] || fail 'Pinned SSH host-key fingerprint mismatch.'

assert_owner_only_file "$SSH_IDENTITY" 'Pinned SSH identity file'

FIXTURE_SECRET="${RESULT_DIR}/candidate-fixture-secret-${EXPECTED_SHA}.json"
FIXTURE_ATTESTATION="${RESULT_DIR}/candidate-fixture-attestation-${EXPECTED_SHA}.json"
FIXTURE_OBSERVATION="${RESULT_DIR}/candidate-fixture-observation-${EXPECTED_SHA}.json"
FIXTURE_CLEANUP_RECEIPT="${RESULT_DIR}/candidate-fixture-cleanup-receipt-${EXPECTED_SHA}.json"
FIXTURE_JOURNAL="${RESULT_DIR}/candidate-fixture-journal-${EXPECTED_SHA}.json"
FIXTURE_CLEANUP_INTENT="${FIXTURE_JOURNAL}.cleanup-intent.json"
FIXTURE_TERMINAL="${FIXTURE_JOURNAL}.terminal.json"
FIXTURE_RECOVERY_RECEIPT="${RESULT_DIR}/candidate-fixture-recovery-${EXPECTED_SHA}.json"
ORIGIN_STATE="${RESULT_DIR}/candidate-origin-state-${EXPECTED_SHA}.json"
ORIGIN_APPLY_RECEIPT="${RESULT_DIR}/candidate-origin-apply-receipt-${EXPECTED_SHA}.json"
ORIGIN_ACTIVE_OBSERVATION="${RESULT_DIR}/candidate-origin-active-observation-${EXPECTED_SHA}.json"
ORIGIN_RESTORE_RECEIPT="${RESULT_DIR}/candidate-origin-restore-receipt-${EXPECTED_SHA}.json"
ORIGIN_RECOVERY_RECEIPT="${RESULT_DIR}/candidate-origin-recovery-receipt-${EXPECTED_SHA}.json"
CLOUDFLARE_PRE_READBACK="${RESULT_DIR}/candidate-cloudflare-pre-${EXPECTED_SHA}.json"
CLOUDFLARE_POST_READBACK="${RESULT_DIR}/candidate-cloudflare-post-${EXPECTED_SHA}.json"
MANIFEST_PATH="${RESULT_DIR}/candidate-runtime-manifest-${EXPECTED_SHA}.json"
RUNTIME_RECEIPT="${RESULT_DIR}/runtime-acceptance.json"
RUNTIME_SIGNATURE="${RESULT_DIR}/runtime-acceptance.json.sig"
RUNTIME_SIGNING_REQUEST="${RESULT_DIR}/runtime-acceptance.json.signing-request.json"
RUNTIME_FINALIZATION="${RESULT_DIR}/runtime-acceptance.signature-finalization.json"
RUNTIME_FINALIZATION_JOURNAL="${RESULT_DIR}/runtime-acceptance.json.sig.finalization-journal.json"
RUNTIME_PUBLISHED_SIGNATURE="${RESULT_DIR}/runtime-acceptance.published.json.sig"
RUNTIME_TRUST="${RESULT_DIR}/runtime-acceptance.allowed_signers"
COMMISSION_PREFLIGHT="${RESULT_DIR}/runtime-authority-preflight.json"
COMMISSION_RECEIPT="${RESULT_DIR}/runtime-authority-commission.json"
COMMISSION_SIGNATURE="${RESULT_DIR}/runtime-authority-commission.json.sig"
COMMISSION_TRUST="${RESULT_DIR}/runtime-authority-commission.allowed_signers"
INSTALL_RECEIPT="${RESULT_DIR}/runtime-acceptance-install.json"
INSTALL_SIGNATURE="${RESULT_DIR}/runtime-acceptance-install.json.sig"
INSTALL_TRUST="${RESULT_DIR}/runtime-acceptance-install.allowed_signers"
OWNER_IP_EVIDENCE="${RESULT_DIR}/candidate-owner-ip-${EXPECTED_SHA}.jsonl"
runtime_artifacts=(
    runtime-provenance.evidence.json
    runtime-ai.evidence.json
    runtime-email-storage.evidence.json
    runtime-malware.evidence.json
    runtime-monitor-zero-incidents.evidence.json
    runtime-backup-restore.evidence.json
)
load_result="${RESULT_DIR}/candidate-load-${EXPECTED_SHA}.json"
resource_result="${RESULT_DIR}/candidate-resources-${EXPECTED_SHA}.jsonl"
receipt="${RESULT_DIR}/candidate-gate-${EXPECTED_SHA}.json"
signature="${receipt}.sig"
STOP_FILE="${RESULT_DIR}/.candidate-stop-${EXPECTED_SHA}"
OWNER_IP_STOP_FILE="${RESULT_DIR}/.candidate-owner-ip-stop-${EXPECTED_SHA}"
recovery_pending=false
origin_recovery_pending=false
terminal_resume_pending=false
publication_partial_pending=false
if [ -f "$FIXTURE_JOURNAL" ]; then
    assert_owner_only_file "$FIXTURE_JOURNAL" 'Prior candidate fixture recovery journal'
    if [ -f "$receipt" ] || [ -f "$signature" ] || [ -f "$FIXTURE_TERMINAL" ]; then
        [ -f "$FIXTURE_CLEANUP_INTENT" ] && [ -f "$FIXTURE_CLEANUP_RECEIPT" ] \
            && [ -f "$receipt" ] && [ -f "$signature" ] ||
            fail 'Prior signed candidate publication bundle is partial; retained journal preserved.'
        terminal_resume_pending=true
    elif [ -f "$FIXTURE_CLEANUP_INTENT" ] || [ -f "$FIXTURE_CLEANUP_RECEIPT" ]; then
        publication_partial_pending=true
    else
        recovery_pending=true
    fi
fi
if [ -f "$ORIGIN_STATE" ]; then
    assert_owner_only_file "$ORIGIN_STATE" 'Prior candidate origin recovery state'
    origin_recovery_pending=true
fi
if [ "$recovery_pending" = false ] && [ "$origin_recovery_pending" = false ] \
    && [ "$terminal_resume_pending" = false ] && [ "$publication_partial_pending" = false ]; then
for output_path in "$FIXTURE_SECRET" "$FIXTURE_ATTESTATION" "$FIXTURE_OBSERVATION" "$FIXTURE_CLEANUP_RECEIPT" \
    "$FIXTURE_JOURNAL" "$FIXTURE_RECOVERY_RECEIPT" "$FIXTURE_CLEANUP_INTENT" "$FIXTURE_TERMINAL" \
    "$ORIGIN_STATE" "$ORIGIN_APPLY_RECEIPT" "$ORIGIN_ACTIVE_OBSERVATION" "$ORIGIN_RESTORE_RECEIPT" "$ORIGIN_RECOVERY_RECEIPT" \
    "$CLOUDFLARE_PRE_READBACK" "$CLOUDFLARE_POST_READBACK" "$MANIFEST_PATH" "$RUNTIME_RECEIPT" \
    "$RUNTIME_SIGNATURE" "$RUNTIME_SIGNING_REQUEST" "$RUNTIME_FINALIZATION" "$RUNTIME_FINALIZATION_JOURNAL" \
    "$RUNTIME_PUBLISHED_SIGNATURE" "$RUNTIME_TRUST" "$COMMISSION_PREFLIGHT" "$COMMISSION_RECEIPT" \
    "$COMMISSION_SIGNATURE" "$COMMISSION_TRUST" \
    "$INSTALL_RECEIPT" "$INSTALL_SIGNATURE" "$INSTALL_TRUST" "$load_result" "$resource_result" "$OWNER_IP_EVIDENCE" \
    "$receipt" "$signature" "$STOP_FILE" "$OWNER_IP_STOP_FILE"; do
    assert_output_absent "$output_path"
done
for runtime_artifact in "${runtime_artifacts[@]}"; do assert_output_absent "${RESULT_DIR}/${runtime_artifact}"; done
fi

if [ "$MODE" = dry-run ]; then
    [ "$recovery_pending" = false ] && [ "$origin_recovery_pending" = false ] \
        && [ "$terminal_resume_pending" = false ] && [ "$publication_partial_pending" = false ] ||
        fail 'Prior candidate journal/state requires apply-mode recovery before a fresh dry-run.'
    printf 'SERVER_SWITCH_CANDIDATE mode=dry-run release=%s target=%s result=LOCAL_CONTRACT_VALID\n' "$EXPECTED_SHA" "$target_ip"
    exit 0
fi

[ "${SERVER_SWITCH_ACTION_APPROVAL:-}" = "RUN_SERVER_SWITCH_CANDIDATE_LOAD:${EXPECTED_SHA}" ] || fail 'Live candidate load requires the exact action-time approval token.'
[ "$publication_partial_pending" = false ] ||
    fail 'Prior post-cleanup publication is incomplete; retained journal and intent require exact operator review.'
recovered_prior=false
if [ "$recovery_pending" = true ]; then
    FIXTURE_MAY_EXIST=true
    run_node "$FIXTURE_TOOL" --recover --expected-sha "$EXPECTED_SHA" \
        --journal "$FIXTURE_JOURNAL" --secret "$FIXTURE_SECRET" \
        --receipt-out "$FIXTURE_RECOVERY_RECEIPT" >/dev/null
    FIXTURE_MAY_EXIST=false
    recovered_prior=true
fi
if [ "$origin_recovery_pending" = true ]; then
    ORIGIN_MAY_BE_ACTIVE=true
    recovery_receipt_path="$ORIGIN_RECOVERY_RECEIPT"
    recovery_cf_path="$CLOUDFLARE_POST_READBACK"
    if [ -e "$recovery_receipt_path" ] || [ -L "$recovery_receipt_path" ]; then
        recovery_receipt_path="${ORIGIN_RECOVERY_RECEIPT}.$$"
    fi
    if [ -e "$recovery_cf_path" ] || [ -L "$recovery_cf_path" ]; then
        recovery_cf_path="${CLOUDFLARE_POST_READBACK}.$$"
    fi
    assert_output_absent "$recovery_receipt_path"
    assert_output_absent "$recovery_cf_path"
    run_node "$ORIGIN_TOOL" --recover --expected-sha "$EXPECTED_SHA" \
        --run-nonce "$run_nonce" --request-sha256 "$request_sha256" \
        --state "$ORIGIN_STATE" --cloudflare-readback-out "$recovery_cf_path" \
        --receipt-out "$recovery_receipt_path" >/dev/null
    ORIGIN_MAY_BE_ACTIVE=false
    recovered_prior=true
fi
[ "$recovered_prior" = false ] || fail 'Prior candidate recovery completed; use a fresh run nonce and a new empty result directory.'
allowed_signers="${RELEASE_EVIDENCE_ALLOWED_SIGNERS:-}"
assert_owner_only_file "$allowed_signers" 'Candidate SSH allowed_signers file'
"$AWK_BIN" -v principal="$SIGNING_PRINCIPAL" 'NF { count++; if ($1 == principal && $2 == "ssh-ed25519" && NF == 3) matched++ } END { if (count != 1 || matched != 1) exit 3 }' "$allowed_signers" >/dev/null ||
    fail 'Candidate SSH allowed_signers authority is not exact.'
if [ "$terminal_resume_pending" = true ]; then
    terminal_mode='--finalize-cleanup-journal'
    [ ! -f "$FIXTURE_TERMINAL" ] || terminal_mode='--validate-fixture-terminal-bundle'
    run_node "$FIXTURE_TOOL" "$terminal_mode" --expected-sha "$EXPECTED_SHA" \
        --request-sha256 "$request_sha256" --run-nonce "$run_nonce" --target-ip "$target_ip" \
        --journal "$FIXTURE_JOURNAL" --cleanup-receipt "$FIXTURE_CLEANUP_RECEIPT" \
        --candidate-receipt "$receipt" --candidate-signature "$signature" \
        --candidate-trust "$allowed_signers" --terminal-out "$FIXTURE_TERMINAL" >/dev/null
    FINALIZATION_COMPLETE=true
    printf 'SERVER_SWITCH_CANDIDATE mode=apply release=%s target=%s result=PASS receipt=%s signature=%s terminal=%s\n' \
        "$EXPECTED_SHA" "$target_ip" "$receipt" "$signature" "$FIXTURE_TERMINAL"
    exit 0
fi
signing_key="${RELEASE_EVIDENCE_SIGNING_KEY:-}"
runtime_signing_key="${ADMIN_RUNTIME_ACCEPTANCE_SIGNING_KEY:-}"
commission_allowed_signers="${RUNTIME_COMMISSION_ALLOWED_SIGNERS:-}"
install_allowed_signers="${RUNTIME_INSTALL_ALLOWED_SIGNERS:-}"
[[ "$signing_key" == /* && "$runtime_signing_key" == /* && "$signing_key" != "$runtime_signing_key" ]] ||
    fail 'Candidate and admin runtime acceptance signing keys must be distinct absolute paths.'
assert_owner_only_file "$commission_allowed_signers" 'Runtime commission SSH allowed_signers file'
assert_owner_only_file "$install_allowed_signers" 'Runtime installer SSH allowed_signers file'
ssh_base "/usr/bin/sudo -n ${REMOTE_RUNTIME_PRODUCER} --preflight --expected-sha ${EXPECTED_SHA}" >/dev/null
ssh_base "/usr/bin/sudo -n ${REMOTE_RUNTIME_SIGNATURE_FINALIZER} --preflight --expected-sha ${EXPECTED_SHA}" >/dev/null
ssh_base "/usr/bin/sudo -n ${REMOTE_ORIGIN_GUARD} preflight --expected-sha ${EXPECTED_SHA}" >/dev/null
(set -C; ssh_base "/usr/bin/sudo -n ${REMOTE_EVIDENCE_EXPORTER} --preflight --expected-sha ${EXPECTED_SHA}" > "$COMMISSION_PREFLIGHT") ||
    fail 'Commissioned evidence exporter preflight failed.'
"$CHMOD_BIN" 600 "$COMMISSION_PREFLIGHT"
fetch_remote_runtime_evidence commission-receipt "$COMMISSION_RECEIPT"
fetch_remote_runtime_evidence commission-signature "$COMMISSION_SIGNATURE"
fetch_remote_runtime_evidence commission-trust "$COMMISSION_TRUST"
fetch_remote_runtime_evidence install-receipt "$INSTALL_RECEIPT"
fetch_remote_runtime_evidence install-signature "$INSTALL_SIGNATURE"
fetch_remote_runtime_evidence install-trust "$INSTALL_TRUST"
commission_trust_count="$("$AWK_BIN" 'NF { count++; if ($1 == "neryth-runtime-authority-commission-v1" && $2 == "ssh-ed25519" && NF == 3) matched++ } END { print count ":" matched }' "$commission_allowed_signers")"
[ "$commission_trust_count" = '1:1' ] || fail 'Runtime commission allowed_signers authority is not exact.'
[ "$(sha256_file "$COMMISSION_TRUST")" = "$(sha256_file "$commission_allowed_signers")" ] ||
    fail 'Hostinger runtime commission trust differs from the owner-pinned trust.'
"$ENV_BIN" -i PATH='/usr/bin:/bin' LANG=C LC_ALL=C TZ=UTC \
    "$SSH_KEYGEN_BIN" -Y verify -f "$commission_allowed_signers" -I neryth-runtime-authority-commission-v1 \
    -n neryth-runtime-authority-commission -s "$COMMISSION_SIGNATURE" < "$COMMISSION_RECEIPT" >/dev/null ||
    fail 'Runtime authority commission receipt SSH signature verification failed.'
install_trust_count="$("$AWK_BIN" 'NF { count++; if ($1 == "neryth-runtime-acceptance-installer-v1" && $2 == "ssh-ed25519" && NF == 3) matched++ } END { print count ":" matched }' "$install_allowed_signers")"
[ "$install_trust_count" = '1:1' ] || fail 'Runtime installer allowed_signers authority is not exact.'
[ "$(sha256_file "$INSTALL_TRUST")" = "$(sha256_file "$install_allowed_signers")" ] ||
    fail 'Hostinger runtime installer trust differs from the owner-pinned trust.'
"$ENV_BIN" -i PATH='/usr/bin:/bin' LANG=C LC_ALL=C TZ=UTC \
    "$SSH_KEYGEN_BIN" -Y verify -f "$install_allowed_signers" -I neryth-runtime-acceptance-installer-v1 \
    -n neryth-runtime-acceptance-install -s "$INSTALL_SIGNATURE" < "$INSTALL_RECEIPT" >/dev/null ||
    fail 'Runtime authority install receipt SSH signature verification failed.'
run_node "$CONTRACT" validate-commission-bundle "$COMMISSION_PREFLIGHT" "$COMMISSION_RECEIPT" \
    "$COMMISSION_SIGNATURE" "$COMMISSION_TRUST" "$INSTALL_RECEIPT" "$INSTALL_SIGNATURE" \
    "$INSTALL_TRUST" "$EXPECTED_SHA" >/dev/null ||
    fail 'Commissioned runtime authority bundle is invalid.'
"$JQ_BIN" -e --arg sha "$EXPECTED_SHA" '
  .releaseSha == $sha and .ready == true and (.commissionReceiptSha256 | test("^[a-f0-9]{64}$"))
  and (.commissionId | test("^[a-f0-9]{64}$")) and .artifactCount == 32
  and ([.artifacts[].kind] | index("originGuardInternal") != null)
  and ([.artifacts[].kind] | index("evidenceExporterInternal") != null)
  and ([.artifacts[].kind] | index("runtimeFinalizerInternal") != null)
  and ([.artifacts[].kind] | index("samplerWrapperInternal") != null)
  and ([.artifacts[].kind] | index("adminTransferInternal") != null)
  and ([.artifacts[].kind] | index("fixtureWrapper") != null)
  and ([.artifacts[].kind] | index("fixtureWrapperInternal") != null)
  and ([.artifacts[].kind] | index("fixtureContract") != null)
' "$COMMISSION_PREFLIGHT" >/dev/null || fail 'Commissioned authority preflight binding is incomplete.'
fetch_remote_runtime_evidence runtime-trust "$RUNTIME_TRUST"
runtime_allowed_line="$("$AWK_BIN" 'NF { if (++count > 1) exit 2; line=$0 } END { if (count != 1) exit 3; print line }' "$RUNTIME_TRUST")" ||
    fail 'Runtime acceptance allowed_signers must contain exactly one non-empty line.'
[ "${runtime_allowed_line%% *}" = 'neryth-admin-runtime-acceptance-v1' ] ||
    fail 'Runtime acceptance trust root principal is invalid.'
preflight_sample="$(ssh_base "/usr/bin/sudo -n ${REMOTE_SAMPLER_WRAPPER} --expected-sha ${EXPECTED_SHA}")" ||
    fail 'Root resource sampler wrapper preflight failed before candidate mutation.'
request_images="$("$JQ_BIN" -c '.images' "$REQUEST_PATH")"
"$JQ_BIN" -e --arg sha "$EXPECTED_SHA" --argjson images "$request_images" '
  .schemaVersion == 1 and .kind == "server-switch-candidate-resource-sample"
  and .releaseSha == $sha and .images == $images
' <<<"$preflight_sample" >/dev/null || fail 'Root resource sampler preflight release/image mismatch.'
run_node "$FIXTURE_TOOL" --preflight --expected-sha "$EXPECTED_SHA" --run-nonce "$run_nonce" \
    --request-sha256 "$request_sha256" --target-ip "$target_ip" --ssh-alias "$SSH_AUDIT_LABEL" \
    --known-hosts-file "$known_hosts" --commission-preflight "$COMMISSION_PREFLIGHT" >/dev/null
revalidate_owner_ipv4 'pre-mutation'
run_node "$ORIGIN_TOOL" --read-cloudflare --expected-sha "$EXPECTED_SHA" --target-ip "$target_ip" \
    --source-ip "$source_ip" --run-nonce "$run_nonce" --request-sha256 "$request_sha256" \
    --receipt-out "$CLOUDFLARE_PRE_READBACK" >/dev/null

FIXTURE_MAY_EXIST=true
run_node "$FIXTURE_TOOL" --create --expected-sha "$EXPECTED_SHA" --run-nonce "$run_nonce" \
    --request-sha256 "$request_sha256" \
    --target-ip "$target_ip" --ssh-alias "$SSH_AUDIT_LABEL" --known-hosts-file "$known_hosts" \
    --commission-preflight "$COMMISSION_PREFLIGHT" \
    --secret-out "$FIXTURE_SECRET" --attestation-out "$FIXTURE_ATTESTATION" \
    --journal-out "$FIXTURE_JOURNAL" >/dev/null
run_node "$FIXTURE_TOOL" --verify --expected-sha "$EXPECTED_SHA" --secret "$FIXTURE_SECRET" \
    --observed-out "$FIXTURE_OBSERVATION" >/dev/null

(set -C; : > "$OWNER_IP_EVIDENCE") || fail 'Owner IPv4 evidence output collision detected.'
"$CHMOD_BIN" 600 "$OWNER_IP_EVIDENCE"
monitor_owner_ipv4 &
OWNER_IP_MONITOR_PID=$!
ORIGIN_MAY_BE_ACTIVE=true
run_node "$ORIGIN_TOOL" --apply --expected-sha "$EXPECTED_SHA" --target-ip "$target_ip" \
    --source-ip "$source_ip" --owner-ipv4 "$owner_ipv4" --ssh-alias "$SSH_AUDIT_LABEL" --known-hosts-file "$known_hosts" \
    --run-nonce "$run_nonce" --request-sha256 "$request_sha256" \
    --caddyfile "$CADDYFILE" --cloudflare-readback "$CLOUDFLARE_PRE_READBACK" \
    --commission-preflight "$COMMISSION_PREFLIGHT" \
    --state-out "$ORIGIN_STATE" --receipt-out "$ORIGIN_APPLY_RECEIPT" >/dev/null
run_node "$ORIGIN_TOOL" --verify-active --expected-sha "$EXPECTED_SHA" --state "$ORIGIN_STATE" \
    --run-nonce "$run_nonce" --request-sha256 "$request_sha256" \
    --apply-receipt "$ORIGIN_APPLY_RECEIPT" --caddyfile "$CADDYFILE" \
    --observed-out "$ORIGIN_ACTIVE_OBSERVATION" >/dev/null
revalidate_owner_ipv4 'pre-load'

run_node "$CONTRACT" build-manifest "$REQUEST_PATH" "$FIXTURE_SECRET" "$FIXTURE_ATTESTATION" \
    "$FIXTURE_OBSERVATION" "$ORIGIN_APPLY_RECEIPT" "$ORIGIN_ACTIVE_OBSERVATION" \
    "$MANIFEST_PATH" "$EXPECTED_SHA" >/dev/null

ssh_base "/usr/bin/sudo -n ${REMOTE_RUNTIME_PRODUCER} --expected-sha ${EXPECTED_SHA}" >/dev/null
fetch_remote_runtime_evidence runtime-receipt "$RUNTIME_RECEIPT"
fetch_remote_runtime_evidence runtime-signing-request "$RUNTIME_SIGNING_REQUEST"
for runtime_artifact in "${runtime_artifacts[@]}"; do
    case "$runtime_artifact" in
        runtime-provenance.evidence.json) runtime_export_name='runtime-provenance' ;;
        runtime-ai.evidence.json) runtime_export_name='runtime-ai' ;;
        runtime-email-storage.evidence.json) runtime_export_name='runtime-email-storage' ;;
        runtime-malware.evidence.json) runtime_export_name='runtime-malware' ;;
        runtime-monitor-zero-incidents.evidence.json) runtime_export_name='runtime-monitor-zero-incidents' ;;
        runtime-backup-restore.evidence.json) runtime_export_name='runtime-backup-restore' ;;
        *) fail 'Runtime artifact export mapping is invalid.' ;;
    esac
    fetch_remote_runtime_evidence "$runtime_export_name" "${RESULT_DIR}/${runtime_artifact}"
done
validate_runtime_signing_request || fail 'Unsigned runtime acceptance signing request is invalid.'
runtime_receipt_sha256="$(sha256_file "$RUNTIME_RECEIPT")"
runtime_challenge_sha256="$("$JQ_BIN" -er '.challengeSha256' "$RUNTIME_SIGNING_REQUEST")"
"$SUDO_BIN" -n "$OWNER_SIGNING_LAUNCHER" --runtime-acceptance --expected-sha "$EXPECTED_SHA" \
    --observation "$RUNTIME_RECEIPT" --output-root "$RESULT_DIR" --signing-key "$runtime_signing_key" >/dev/null
[ -f "$RUNTIME_SIGNATURE" ] || fail 'Owner Mac did not publish the runtime acceptance detached signature.'
"$SSH_KEYGEN_BIN" -Y verify -f "$RUNTIME_TRUST" -I neryth-admin-runtime-acceptance-v1 \
    -n neryth-admin-runtime-acceptance -s "$RUNTIME_SIGNATURE" < "$RUNTIME_RECEIPT" >/dev/null ||
    fail 'Runtime acceptance signature verification failed on the owner Mac.'
runtime_finalize_result="$(ssh_base "/usr/bin/sudo -n ${REMOTE_RUNTIME_SIGNATURE_FINALIZER} --expected-sha ${EXPECTED_SHA} --receipt-sha256 ${runtime_receipt_sha256} --challenge-sha256 ${runtime_challenge_sha256}" < "$RUNTIME_SIGNATURE")" ||
    fail 'Hostinger runtime signature publish-only finalizer failed.'
"$JQ_BIN" -e --arg sha "$EXPECTED_SHA" --arg receipt "$runtime_receipt_sha256" --arg challenge "$runtime_challenge_sha256" \
    '.schemaVersion == 1 and .kind == "neryth-admin-runtime-acceptance-signature-finalization"
      and .releaseSha == $sha and .receiptSha256 == $receipt and .challengeSha256 == $challenge
      and .principal == "neryth-admin-runtime-acceptance-v1"
      and .namespace == "neryth-admin-runtime-acceptance" and .signatureVerified == true
      and .noPrivateKeyOnHost == true and (.signatureSha256 | test("^[a-f0-9]{64}$"))' \
    <<<"$runtime_finalize_result" >/dev/null || fail 'Runtime signature finalizer read-back is invalid.'
[ "$("$JQ_BIN" -er '.signatureSha256' <<<"$runtime_finalize_result")" = "$(sha256_file "$RUNTIME_SIGNATURE")" ] ||
    fail 'Hostinger finalized a different runtime acceptance signature.'
(set -C; printf '%s\n' "$runtime_finalize_result" > "$RUNTIME_FINALIZATION") ||
    fail 'Runtime signature finalization evidence collision detected.'
"$CHMOD_BIN" 600 "$RUNTIME_FINALIZATION"
fetch_remote_runtime_evidence runtime-signature "$RUNTIME_PUBLISHED_SIGNATURE"
[ "$(sha256_file "$RUNTIME_PUBLISHED_SIGNATURE")" = "$(sha256_file "$RUNTIME_SIGNATURE")" ] ||
    fail 'Published Hostinger runtime acceptance signature differs from the owner signature.'
fetch_remote_runtime_evidence runtime-finalization-journal "$RUNTIME_FINALIZATION_JOURNAL"

sample_resources() {
    local sample=''
    while [ ! -e "$STOP_FILE" ]; do
        sample="$(ssh_base "/usr/bin/sudo -n ${REMOTE_SAMPLER_WRAPPER} --expected-sha ${EXPECTED_SHA}")" || return 1
        "$JQ_BIN" -e '.schemaVersion == 1 and .kind == "server-switch-candidate-resource-sample"' <<<"$sample" >/dev/null || return 1
        printf '%s\n' "$sample" >> "$resource_result"
        for ((second=0; second<12; second+=1)); do
            [ ! -e "$STOP_FILE" ] || return 0
            "$SLEEP_BIN" 1
        done
    done
}

sample_resources &
SAMPLER_PID=$!
for ((attempt=0; attempt<20; attempt+=1)); do
    [ -s "$resource_result" ] && break
    kill -0 "$SAMPLER_PID" 2>/dev/null || fail 'Candidate resource sampler failed before load start.'
    "$SLEEP_BIN" 1
done
[ -s "$resource_result" ] || fail 'Candidate resource sampler did not produce its first sample.'

"$ENV_BIN" -i PATH="${TOOL_ROOT}:/usr/bin:/bin" HOME="${HOME:-}" LANG=C LC_ALL=C TZ=UTC \
    NERYTH_CANDIDATE_MANIFEST_FILE="$MANIFEST_PATH" NERYTH_CANDIDATE_LOAD_RESULT_FILE="$load_result" \
    "$K6_BIN" run --quiet --no-color "$PROFILE" &
K6_PID=$!
k6_status=0
wait "$K6_PID" || k6_status=$?
K6_PID=''
: > "$STOP_FILE"
if ! wait "$SAMPLER_PID"; then SAMPLER_PID=''; fail 'Candidate resource sampling failed.'; fi
SAMPLER_PID=''
"$SLEEP_BIN" 1
post_load_sample="$(ssh_base "/usr/bin/sudo -n ${REMOTE_SAMPLER_WRAPPER} --expected-sha ${EXPECTED_SHA}")" ||
    fail 'Candidate post-load resource/release sample failed.'
"$JQ_BIN" -e '.schemaVersion == 1 and .kind == "server-switch-candidate-resource-sample"' \
    <<<"$post_load_sample" >/dev/null || fail 'Candidate post-load resource sample is invalid.'
printf '%s\n' "$post_load_sample" >> "$resource_result"
kill -0 "$OWNER_IP_MONITOR_PID" 2>/dev/null || fail 'Owner IPv4 changed or could not be revalidated while the origin exception was active.'
[ "$k6_status" -eq 0 ] || fail 'Candidate k6 soak failed or breached a threshold.'
revalidate_owner_ipv4 'post-load'

run_node "$FIXTURE_TOOL" --cleanup --expected-sha "$EXPECTED_SHA" --secret "$FIXTURE_SECRET" \
    --attestation "$FIXTURE_ATTESTATION" --journal "$FIXTURE_JOURNAL" --load-result "$load_result" \
    --receipt-out "$FIXTURE_CLEANUP_RECEIPT" >/dev/null
FIXTURE_MAY_EXIST=false
run_node "$ORIGIN_TOOL" --restore --expected-sha "$EXPECTED_SHA" --state "$ORIGIN_STATE" \
    --run-nonce "$run_nonce" --request-sha256 "$request_sha256" \
    --apply-receipt "$ORIGIN_APPLY_RECEIPT" --cloudflare-readback-out "$CLOUDFLARE_POST_READBACK" \
    --receipt-out "$ORIGIN_RESTORE_RECEIPT" >/dev/null
ORIGIN_MAY_BE_ACTIVE=false
: > "$OWNER_IP_STOP_FILE"
owner_ip_status=0
wait "$OWNER_IP_MONITOR_PID" || owner_ip_status=$?
OWNER_IP_MONITOR_PID=''
[ "$owner_ip_status" -eq 0 ] || fail 'Owner IPv4 changed or could not be revalidated while the origin exception was active.'

# The contract emits commissionReceiptSha256, commissionId, and commissionedAuthorities
# into the separately signed final receipt only after rereading all four authority inputs.
run_node "$CONTRACT" finalize "$MANIFEST_PATH" "$load_result" "$resource_result" "$OWNER_IP_EVIDENCE" \
    "$FIXTURE_CLEANUP_RECEIPT" "$ORIGIN_RESTORE_RECEIPT" "$RUNTIME_RECEIPT" "$RUNTIME_SIGNATURE" \
    "$RESULT_DIR" "$COMMISSION_PREFLIGHT" "$COMMISSION_RECEIPT" "$COMMISSION_SIGNATURE" \
    "$COMMISSION_TRUST" "$INSTALL_RECEIPT" "$INSTALL_SIGNATURE" "$INSTALL_TRUST" \
    "$receipt" "$EXPECTED_SHA" >/dev/null
"$SUDO_BIN" -n "$OWNER_SIGNING_LAUNCHER" --candidate-receipt --expected-sha "$EXPECTED_SHA" \
    --observation "$receipt" --output-root "$RESULT_DIR" --signing-key "$signing_key" >/dev/null
[ -f "$signature" ] || fail 'Candidate SSH signature was not published at the expected path.'
"$SSH_KEYGEN_BIN" -Y verify -f "$allowed_signers" -I "$SIGNING_PRINCIPAL" -n "$SIGNING_NAMESPACE" \
    -s "$signature" < "$receipt" >/dev/null || fail 'Candidate SSH signature read-back failed.'
run_node "$FIXTURE_TOOL" --finalize-cleanup-journal --expected-sha "$EXPECTED_SHA" \
    --request-sha256 "$request_sha256" --run-nonce "$run_nonce" --target-ip "$target_ip" \
    --journal "$FIXTURE_JOURNAL" --cleanup-receipt "$FIXTURE_CLEANUP_RECEIPT" \
    --candidate-receipt "$receipt" --candidate-signature "$signature" \
    --candidate-trust "$allowed_signers" \
    --terminal-out "$FIXTURE_TERMINAL" >/dev/null
"$RM_BIN" -f -- "$MANIFEST_PATH"
FINALIZATION_COMPLETE=true

printf 'SERVER_SWITCH_CANDIDATE mode=apply release=%s target=%s result=PASS receipt=%s signature=%s\n' \
    "$EXPECTED_SHA" "$target_ip" "$receipt" "$signature"
