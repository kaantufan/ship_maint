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
RECOVERY_KEY_REVOCATION_RECEIPT=""
COMMISSION_ONLY=false
COMMISSION_PHASE=""
RECOVERY_KEY_SAMPLE=""
STOP_FILE=""
SAMPLER_PID=""
K6_PID=""
CANDIDATE_EXCEPTION_INSTALLED=false
REVOCATION_COMPLETED=false
REVOCATION_EVIDENCE=""
REVOCATION_SIGNATURE=""
CANDIDATE_CORE_SHA256=""
COMMISSION_EVIDENCE_SHA256=""
COMMISSION_DISPATCH_INPUT=""
COMMISSION_REMOTE_DISPATCH_INPUT=""
COMMISSION_DISPATCH_RECEIPT=""
COMMISSION_DISPATCH_STAGING_RECEIPT=""
COMMISSION_DISPATCH_RECEIPT_SHA256=""
COMMISSION_PROVIDER_RESET_REQUIRED=false
RUN_RESULT="FAILED_BEFORE_RECEIPT"

usage() {
    cat <<'USAGE'
Usage: run-server-switch-candidate-gate.sh (--dry-run | --apply) --expected-sha <40hex> --manifest <absolute.json> --result-dir <absolute-directory>
  --recovery-key-revocation-receipt <absolute-target-state-json>
  [--commission-only --commission-identity-email-phase provision|activate|reset]

--dry-run performs local contract/tool/SSH-target checks only. --apply requires:
  SERVER_SWITCH_ACTION_APPROVAL=RUN_SERVER_SWITCH_CANDIDATE_LOAD:<expected-sha>
  RELEASE_EVIDENCE_SIGNING_FINGERPRINT=<40hex GPG signing fingerprint>
  NERYTH_CANDIDATE_SOURCE_CIDR=<single-public-ipv4>/32
  NERYTH_CANDIDATE_ORIGIN_ATTESTATION=<43-128 char base64url secret>

--commission-only runs exactly one identity-email phase while the candidate
exception is installed, then always revokes it and exits without k6. It requires:
  SERVER_SWITCH_ACTION_APPROVAL=RUN_SERVER_SWITCH_COMMISSIONING:<expected-sha>:<phase>
Its COMMISSION_* values remain environment-only, so a freshly captured mail token
or Turnstile token file can be supplied for each separate invocation.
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
    if [ -n "$COMMISSION_REMOTE_DISPATCH_INPUT" ]; then
        if ! remove_remote_commissioning_dispatch_input; then
            printf 'CRITICAL: remote commissioning dispatch input cleanup could not be proven.\n' >&2
            status=1
        fi
    fi
    if [ "$COMMISSION_PROVIDER_RESET_REQUIRED" = true ]; then
        if ! reset_remote_sendgrid_monitor_readiness; then
            printf 'CRITICAL: SendGrid monitor readiness reset could not be proven.\n' >&2
            status=1
        fi
    fi
    if [ "$CANDIDATE_EXCEPTION_INSTALLED" = true ] && [ "$REVOCATION_COMPLETED" = false ]; then
        if ! revoke_and_attest_candidate_exception "$RUN_RESULT" "$CANDIDATE_CORE_SHA256"; then
            printf 'CRITICAL: candidate origin exception revocation could not be proven; DNS and write enable are forbidden.\n' >&2
            status=1
        fi
    fi
    [ -n "$STOP_FILE" ] && rm -f -- "$STOP_FILE"
    [ -n "$COMMISSION_DISPATCH_INPUT" ] && rm -f -- "$COMMISSION_DISPATCH_INPUT"
    [ -n "$COMMISSION_DISPATCH_STAGING_RECEIPT" ] && rm -f -- "$COMMISSION_DISPATCH_STAGING_RECEIPT"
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
        --expected-sha|--manifest|--result-dir|--recovery-key-revocation-receipt)
            [ "$#" -ge 2 ] || fail "$1 requires a value."
            case "$1" in
                --expected-sha) EXPECTED_SHA="$2" ;;
                --manifest) MANIFEST_PATH="$2" ;;
                --result-dir) RESULT_DIR="$2" ;;
                --recovery-key-revocation-receipt) RECOVERY_KEY_REVOCATION_RECEIPT="$2" ;;
            esac
            shift 2
            ;;
        --commission-only)
            COMMISSION_ONLY=true
            shift
            ;;
        --commission-identity-email-phase)
            [ "$#" -ge 2 ] || fail "$1 requires a value."
            COMMISSION_PHASE="$2"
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
if [ "$COMMISSION_ONLY" = true ] || [ -n "$COMMISSION_PHASE" ]; then
    [ "$MODE" = apply ] || fail 'Commissioning-only mode requires --apply.'
    [ "$COMMISSION_ONLY" = true ] && [ -n "$COMMISSION_PHASE" ] ||
        fail 'Commissioning-only mode requires both --commission-only and --commission-identity-email-phase.'
    case "$COMMISSION_PHASE" in provision|activate|reset) ;; *) fail 'Commissioning phase must be provision, activate, or reset.' ;; esac
fi
for path_value in "$MANIFEST_PATH" "$RESULT_DIR" "$RECOVERY_KEY_REVOCATION_RECEIPT"; do
    [[ "$path_value" == /* ]] || fail 'Manifest and result-dir paths must be absolute.'
done

for command_name in node jq ssh gpg curl sha256sum; do
    command -v "$command_name" >/dev/null 2>&1 || fail "Required command is unavailable: ${command_name}."
done
[ "$COMMISSION_ONLY" = true ] || command -v k6 >/dev/null 2>&1 || fail 'Required command is unavailable: k6.'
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

verify_recovery_key_revocation() {
    ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$ssh_alias" bash -s -- \
        "$repo_path" "$EXPECTED_SHA" "$RECOVERY_KEY_REVOCATION_RECEIPT" <<'REMOTE_RECOVERY_KEY_READBACK'
set -euo pipefail
umask 077
project_dir="$1"
expected_sha="$2"
receipt="$3"
state_dir="${HOME}/.local/state/neryth"
env_file="${project_dir}/.env"
fail() { printf 'ERROR: recovery-key readback %s\n' "$1" >&2; exit 1; }
for ambient in COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES COMPOSE_PATH_SEPARATOR \
    DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG DOCKER_CERT_PATH DOCKER_TLS_VERIFY; do
  [ "${!ambient+x}" != x ] || fail "inherited Docker/Compose routing variable: ${ambient}"
done
verify_local_docker_daemon() {
  local context metadata
  context="$(docker context show 2>/dev/null)" || fail 'Docker context cannot be resolved'
  [ "$context" = default ] || fail 'Docker context is not the canonical local default'
  metadata="$(docker context inspect default 2>/dev/null)" || fail 'Docker default context cannot be inspected'
  jq -e 'type == "array" and length == 1 and .[0].Name == "default"
    and .[0].Endpoints.docker.Host == "unix:///var/run/docker.sock"
    and .[0].Endpoints.docker.SkipTLSVerify == false' <<< "$metadata" >/dev/null ||
    fail 'Docker default context is not bound to the canonical local Unix socket'
}
verify_local_docker_daemon
file_sha256() { sha256sum "$1" | awk '{print tolower($1)}'; }
components() {
  local kind="$1" fingerprint="$2"
  if [ "$kind" = secret ]; then
    gpg --batch --with-colons --fixed-list-mode --fingerprint --list-secret-keys "$fingerprint" 2>/dev/null |
      awk -F: '$1 == "fpr" {print toupper($10)}' || true
  else
    gpg --batch --with-colons --fixed-list-mode --fingerprint --list-keys "$fingerprint" 2>/dev/null |
      awk -F: '$1 == "fpr" {print toupper($10)}' || true
  fi
}
has_exact_component() { [ "$(grep -Fxc "$1" <<< "$2" || true)" -eq 1 ]; }
component_count() { if [ -z "$1" ]; then printf '0\n'; else grep -c . <<< "$1"; fi; }
[ "$project_dir" = '/home/nerythdeploy/neryth' ] || fail 'project path is not canonical'
[ -f "$env_file" ] && [ ! -L "$env_file" ] && [ "$(stat -c '%u' "$env_file")" = "$(id -u)" ] &&
  [ "$(stat -c '%a' "$env_file")" = 600 ] || fail 'target environment is missing or unsafe'
[[ "$receipt" == "${state_dir}/server-switch-recovery-key-revocation-"*.json ]] ||
  fail 'receipt path is not canonical target state'
digest_file="${receipt}.sha256"
for artifact in "$receipt" "$digest_file"; do
  [ -f "$artifact" ] && [ ! -L "$artifact" ] && [ -s "$artifact" ] || fail 'receipt artifact is missing or unsafe'
  [ "$(realpath "$artifact")" = "$artifact" ] || fail 'receipt artifact path is not canonical'
  [ "$(stat -c '%u' "$artifact")" = "$(id -u)" ] && [ "$(stat -c '%a' "$artifact")" = 600 ] ||
    fail 'receipt artifact must be deploy-user-owned and 0600'
done
receipt_sha="$(file_sha256 "$receipt")"
digest_sha="$(file_sha256 "$digest_file")"
[ "$(awk 'NF == 2 {print tolower($1) " " $2}' "$digest_file")" = "$receipt_sha $(basename "$receipt")" ] ||
  fail 'receipt digest sibling is invalid'
release_signer="$(sed -n 's/^RELEASE_EVIDENCE_SIGNING_FINGERPRINT=//p' "$env_file" | tr '[:lower:]' '[:upper:]')"
[[ "$release_signer" =~ ^[0-9A-F]{40}$ ]] || fail 'release evidence signer is not pinned'
jq -e --arg sha "$expected_sha" --arg releaseSigner "$release_signer" '
  type == "object"
  and keys == ["backup_set_id","commissioning","host_identity_sha256","kind","readback","recovery_encryption_subkey_fingerprint","recovery_encryption_subkey_keygrip","recovery_recipient_fingerprint","release_evidence_signer_fingerprint","revoked_at","source_backup_signer_fingerprint","status","target_backup_signer_fingerprint","target_release_sha","target_restore_evidence_sha256","target_restore_signature_sha256","version","write_mode"]
  and .version == 1 and .kind == "server-switch-recovery-key-revocation" and .status == "passed"
  and .target_release_sha == $sha and .write_mode == "blocked" and .commissioning == false
  and (.backup_set_id | test("^predeploy_[0-9]{8}_[0-9]{6}$"))
  and (.host_identity_sha256 | test("^[a-f0-9]{64}$"))
  and (.target_restore_evidence_sha256 | test("^[a-f0-9]{64}$"))
  and (.target_restore_signature_sha256 | test("^[a-f0-9]{64}$"))
  and ([.source_backup_signer_fingerprint,.recovery_recipient_fingerprint,.recovery_encryption_subkey_fingerprint,.target_backup_signer_fingerprint,.release_evidence_signer_fingerprint] as $fps
       | all($fps[]; test("^[0-9A-F]{40}$")) and (($fps | unique | length) == 5))
  and .release_evidence_signer_fingerprint == $releaseSigner
  and (.recovery_encryption_subkey_keygrip | test("^[0-9A-F]{40}$"))
  and .readback == {source_backup_secret_components_before:.readback.source_backup_secret_components_before,
    source_backup_secret_components_remaining:0,recovery_secret_components_remaining:0,
    target_backup_secret_components_present:.readback.target_backup_secret_components_present,
    release_evidence_secret_components_remaining:0,source_backup_public_key_present:true,
    recovery_public_key_present:true,recovery_encryption_public_subkey_present:true,
    target_backup_public_key_present:true,release_evidence_public_key_present:true}
  and (.readback.target_backup_secret_components_present | type == "number" and . > 0 and floor == .)
  and (.readback.source_backup_secret_components_before | type == "number" and . >= 0 and floor == .)
' "$receipt" >/dev/null || fail 'receipt schema or readback is invalid'
set_id="$(jq -er '.backup_set_id' "$receipt")"
[ "$receipt" = "${state_dir}/server-switch-recovery-key-revocation-${set_id}.json" ] || fail 'receipt set/path mismatch'
revoked_epoch="$(jq -er '.revoked_at | fromdateiso8601' "$receipt")" || fail 'receipt timestamp is invalid'
now="$(date -u +%s)"
[ "$revoked_epoch" -le "$now" ] && [ "$((now - revoked_epoch))" -le 86400 ] || fail 'receipt is stale or future-dated'
hostname_value="$(hostname -f 2>/dev/null || hostname)"
hostname_value="$(printf '%s' "$hostname_value" | tr '[:upper:]' '[:lower:]')"
machine_id="$(tr -d '[:space:]' < /etc/machine-id | tr '[:upper:]' '[:lower:]')"
[[ "$machine_id" =~ ^[a-f0-9]{32}$ ]] || fail 'machine identity is invalid'
host_identity_sha="$(printf '%s\n%s\n%s\n' "$machine_id" "$hostname_value" "$expected_sha" | sha256sum | awk '{print tolower($1)}')"
[ "$(jq -er '.host_identity_sha256' "$receipt")" = "$host_identity_sha" ] || fail 'receipt is not bound to this host'
source_signer="$(jq -er '.source_backup_signer_fingerprint' "$receipt")"
recovery_recipient="$(jq -er '.recovery_recipient_fingerprint' "$receipt")"
recovery_subkey="$(jq -er '.recovery_encryption_subkey_fingerprint' "$receipt")"
target_signer="$(jq -er '.target_backup_signer_fingerprint' "$receipt")"
[ "$(sed -n 's/^BACKUP_SIGNING_FINGERPRINT=//p' "$env_file" | tr '[:lower:]' '[:upper:]')" = "$target_signer" ] ||
  fail 'active target backup signer does not match the receipt'
[ "$(sed -n 's/^BACKUP_GPG_RECIPIENT=//p' "$env_file" | tr '[:lower:]' '[:upper:]')" = "$recovery_recipient" ] ||
  fail 'active recovery recipient does not match the receipt'
[ "$(sed -n 's/^BACKUP_GPG_ENCRYPTION_SUBKEY_FINGERPRINT=//p' "$env_file" | tr '[:lower:]' '[:upper:]')" = "$recovery_subkey" ] ||
  fail 'active recovery encryption subkey does not match the receipt'
source_public="$(components '' "$source_signer")"; source_secret="$(components secret "$source_signer")"
recovery_public="$(components '' "$recovery_recipient")"; recovery_secret="$(components secret "$recovery_recipient")"
target_public="$(components '' "$target_signer")"; target_secret="$(components secret "$target_signer")"
release_public="$(components '' "$release_signer")"; release_secret="$(components secret "$release_signer")"
[ "$(component_count "$source_secret")" -eq 0 ] && [ "$(component_count "$recovery_secret")" -eq 0 ] &&
  [ "$(component_count "$release_secret")" -eq 0 ] || fail 'forbidden secret key material is present'
target_secret_count="$(component_count "$target_secret")"
[ "$target_secret_count" -gt 0 ] || fail 'target backup signer secret is absent'
has_exact_component "$source_signer" "$source_public" && has_exact_component "$recovery_recipient" "$recovery_public" &&
  has_exact_component "$recovery_subkey" "$recovery_public" && has_exact_component "$target_signer" "$target_public" &&
  has_exact_component "$target_signer" "$target_secret" && has_exact_component "$release_signer" "$release_public" ||
  fail 'required public key or target signer secret is absent'
jq -cS --arg receiptSha "$receipt_sha" --arg digestSha "$digest_sha" --argjson targetSecrets "$target_secret_count" \
  --arg recoverySubkeyKeygrip "$(jq -er '.recovery_encryption_subkey_keygrip' "$receipt")" \
  --argjson sourceSecretsBefore "$(jq -er '.readback.source_backup_secret_components_before' "$receipt")" '
  {receiptSha256:$receiptSha,digestSha256:$digestSha,backupSetId:.backup_set_id,revokedAt:.revoked_at,
   hostIdentitySha256:.host_identity_sha256,sourceBackupSignerFingerprint:.source_backup_signer_fingerprint,
   recoveryRecipientFingerprint:.recovery_recipient_fingerprint,recoveryEncryptionSubkeyFingerprint:.recovery_encryption_subkey_fingerprint,
   recoveryEncryptionSubkeyKeygrip:$recoverySubkeyKeygrip,
   targetBackupSignerFingerprint:.target_backup_signer_fingerprint,releaseEvidenceSignerFingerprint:.release_evidence_signer_fingerprint,
   readback:{sourceBackupSecretComponentsBefore:$sourceSecretsBefore,sourceBackupSecretComponentsRemaining:0,
     recoverySecretComponentsRemaining:0,
     targetBackupSecretComponentsPresent:$targetSecrets,releaseEvidenceSecretComponentsRemaining:0,
     sourceBackupPublicKeyPresent:true,recoveryPublicKeyPresent:true,recoveryEncryptionPublicSubkeyPresent:true,
     targetBackupPublicKeyPresent:true,releaseEvidencePublicKeyPresent:true}}
' "$receipt"
REMOTE_RECOVERY_KEY_READBACK
}

RECOVERY_KEY_SAMPLE="$(verify_recovery_key_revocation)" || fail 'Current target recovery-key revocation proof failed.'
jq -e '.receiptSha256 | test("^[a-f0-9]{64}$")' <<< "$RECOVERY_KEY_SAMPLE" >/dev/null ||
    fail 'Target recovery-key readback returned an invalid sample.'

if [ "$MODE" = dry-run ]; then
    printf 'SERVER_SWITCH_CANDIDATE mode=dry-run release=%s target=%s result=LOCAL_CONTRACT_VALID\n' \
        "$EXPECTED_SHA" "$target_ip"
    exit 0
fi

if [ "$COMMISSION_ONLY" = true ]; then
    [ "${SERVER_SWITCH_ACTION_APPROVAL:-}" = "RUN_SERVER_SWITCH_COMMISSIONING:${EXPECTED_SHA}:${COMMISSION_PHASE}" ] ||
        fail 'Commissioning-only mode requires the exact phase action-time approval token.'
    if [ "$COMMISSION_PHASE" != reset ]; then
        [[ "${COMMISSION_COMPANY_ID:-}" =~ ^[A-Za-z0-9_-]{1,128}$ ]] ||
            fail 'Commissioning dispatch requires a bounded tenant company id.'
        [[ "${COMMISSION_MEMBER_EMAIL:-}" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]] ||
            fail 'Commissioning dispatch requires a valid member email.'
        [ "${COMMISSION_MEMBER_EMAIL}" = "$(printf '%s' "${COMMISSION_MEMBER_EMAIL}" | tr '[:upper:]' '[:lower:]')" ] ||
            fail 'Commissioning dispatch member email must be normalized lowercase.'
        [ "${#COMMISSION_MEMBER_EMAIL}" -le 254 ] || fail 'Commissioning dispatch member email is too long.'
    fi
else
    [ "${SERVER_SWITCH_ACTION_APPROVAL:-}" = "RUN_SERVER_SWITCH_CANDIDATE_LOAD:${EXPECTED_SHA}" ] ||
        fail 'Live candidate load requires the exact action-time approval token.'
fi
signing_fingerprint="$(printf '%s' "${RELEASE_EVIDENCE_SIGNING_FINGERPRINT:-}" | tr '[:lower:]' '[:upper:]')"
[[ "$signing_fingerprint" =~ ^[0-9A-F]{40}$ ]] || fail 'A full 40-hex evidence signing fingerprint is required.'
gpg --batch --list-secret-keys "$signing_fingerprint" >/dev/null 2>&1 || fail 'Pinned evidence signing key is unavailable.'
[ "$(jq -er '.releaseEvidenceSignerFingerprint' <<< "$RECOVERY_KEY_SAMPLE")" = "$signing_fingerprint" ] ||
    fail 'Target recovery-key receipt and local RELEASE_EVIDENCE signer disagree.'
origin_attestation="${NERYTH_CANDIDATE_ORIGIN_ATTESTATION:-}"
[[ "$origin_attestation" =~ ^[A-Za-z0-9_-]{43,128}$ ]] ||
    fail 'A fresh bounded base64url candidate-origin attestation is required.'
candidate_source_cidr="${NERYTH_CANDIDATE_SOURCE_CIDR:-}"
node -e '
  const net = require("node:net");
  const value = process.argv[1];
  const address = value.endsWith("/32") ? value.slice(0, -3) : "";
  const octets = address.split(".").map(Number);
  const forbidden = octets[0] === 0 || octets[0] === 10 || octets[0] === 127 || octets[0] >= 224
    || (octets[0] === 169 && octets[1] === 254)
    || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
    || (octets[0] === 192 && octets[1] === 168);
  process.exit(net.isIPv4(address) && address.split(".").every((part) => String(Number(part)) === part)
    && !forbidden ? 0 : 1);
' "$candidate_source_cidr" || fail 'Candidate source CIDR must be one canonical public IPv4 /32.'
first_octet="${candidate_source_cidr%%.*}"
[ "$first_octet" -ge 1 ] && [ "$first_octet" -le 223 ] || fail 'Candidate source CIDR must be a unicast IPv4 /32.'

if [ "$COMMISSION_ONLY" = true ]; then
    commission_output="${RESULT_DIR}/commission-identity-email-${COMMISSION_PHASE}-${EXPECTED_SHA}.json"
    COMMISSION_DISPATCH_RECEIPT="${RESULT_DIR}/commission-outbox-dispatch-${COMMISSION_PHASE}-${EXPECTED_SHA}.json"
    REVOCATION_EVIDENCE="${RESULT_DIR}/commission-origin-revocation-${COMMISSION_PHASE}-${EXPECTED_SHA}.json"
    REVOCATION_SIGNATURE="${REVOCATION_EVIDENCE}.asc"
    for output_path in "$commission_output" "$COMMISSION_DISPATCH_RECEIPT" "$REVOCATION_EVIDENCE" "$REVOCATION_SIGNATURE"; do
        [ ! -e "$output_path" ] || fail 'Commissioning output already exists; refusing to overwrite it.'
    done
else
    load_result="${RESULT_DIR}/candidate-load-${EXPECTED_SHA}.json"
    resource_result="${RESULT_DIR}/candidate-resources-${EXPECTED_SHA}.jsonl"
    receipt="${RESULT_DIR}/candidate-gate-${EXPECTED_SHA}.json"
    signature="${receipt}.asc"
    REVOCATION_EVIDENCE="${RESULT_DIR}/candidate-origin-revocation-${EXPECTED_SHA}.json"
    REVOCATION_SIGNATURE="${REVOCATION_EVIDENCE}.asc"
    for output_path in "$load_result" "$resource_result" "$receipt" "$signature" "$REVOCATION_EVIDENCE" "$REVOCATION_SIGNATURE"; do
        [ ! -e "$output_path" ] || fail 'Candidate output already exists; refusing to overwrite it.'
    done
    STOP_FILE="${RESULT_DIR}/.candidate-stop-${EXPECTED_SHA}"
    [ ! -e "$STOP_FILE" ] || fail 'Candidate stop marker already exists.'
fi

remote_candidate_access() {
    local action="$1"
    ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$ssh_alias" bash -s -- \
        "$repo_path" "$EXPECTED_SHA" "$action" <<'REMOTE_CANDIDATE_ACCESS'
set -Eeuo pipefail
umask 077
project_dir="$1"
expected_sha="$2"
action="$3"
state_dir="${HOME}/.local/state/neryth"
env_file="${project_dir}/.env"
compose_file="${project_dir}/docker-compose.prod.yml"
secret_file="${state_dir}/.candidate-origin-access-${expected_sha}"
manifest_file="${state_dir}/release-image-digests.json"
deployed_file="${state_dir}/deployed-sha"
fail() { printf 'ERROR: remote candidate exception %s\n' "$1" >&2; exit 1; }

for ambient in COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES COMPOSE_PATH_SEPARATOR \
    DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG DOCKER_CERT_PATH DOCKER_TLS_VERIFY; do
    [ "${!ambient+x}" != x ] || fail "inherited Docker/Compose routing variable: ${ambient}"
done
verify_local_docker_daemon() {
    local context metadata
    context="$(docker context show 2>/dev/null)" || fail 'Docker context cannot be resolved'
    [ "$context" = default ] || fail 'Docker context is not the canonical local default'
    metadata="$(docker context inspect default 2>/dev/null)" || fail 'Docker default context cannot be inspected'
    jq -e 'type == "array" and length == 1 and .[0].Name == "default"
      and .[0].Endpoints.docker.Host == "unix:///var/run/docker.sock"
      and .[0].Endpoints.docker.SkipTLSVerify == false' <<< "$metadata" >/dev/null ||
      fail 'Docker default context is not bound to the canonical local Unix socket'
}
verify_local_docker_daemon

[ "$project_dir" = "/home/nerythdeploy/neryth" ] || fail 'repository path is not canonical'
[[ "$expected_sha" =~ ^[0-9a-f]{40}$ ]] || fail 'release SHA is invalid'
case "$action" in install|revoke|commission-install|commission-revoke) ;; *) fail 'action is invalid' ;; esac
for path in "$env_file" "$manifest_file" "$deployed_file"; do
    [ -f "$path" ] && [ ! -L "$path" ] || fail 'required runtime artifact is missing or unsafe'
    [ "$(stat -c '%u' "$path")" = "$(id -u)" ] || fail 'runtime artifact owner mismatch'
    [ "$(stat -c '%a' "$path")" = 600 ] || fail 'runtime artifact mode must be 0600'
done
exec 9>"/tmp/neryth-deploy.lock"
flock -n 9 || fail 'deploy or cutover mutation is already running'
cd "$project_dir"
[ "$(git rev-parse HEAD)" = "$expected_sha" ] || fail 'checkout SHA mismatch'
[ "$(tr -d '[:space:]' < "$deployed_file")" = "$expected_sha" ] || fail 'deployed marker mismatch'
[ -z "$(git status --porcelain --untracked-files=no)" ] || fail 'tracked checkout is dirty'
frontend_image="$(jq -er --arg sha "$expected_sha" '
  select(.version == 1 and .sha == $sha)
  | .images.frontend
  | select(test("^sha256:[a-f0-9]{64}$"))
' "$manifest_file")" || fail 'release image manifest is invalid'
backend_image="$(jq -er --arg sha "$expected_sha" '
  select(.version == 1 and .sha == $sha)
  | .images.backend
  | select(test("^sha256:[a-f0-9]{64}$"))
' "$manifest_file")" || fail 'release backend image manifest is invalid'

if [ "$action" != commission-revoke ]; then
    [ "$(grep -Ec '^CUTOVER_CONTROL_PLANE_COMMISSIONING=' "$env_file" || true)" -eq 1 ] ||
        fail 'current .env must contain exactly one commissioning flag before candidate access'
    [ "$(grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false' "$env_file" || true)" -eq 1 ] ||
        fail 'commissioning must be disabled before candidate access'
    current_backend_id="$(docker compose -f "$compose_file" ps -q backend)"
    [ -n "$current_backend_id" ] || fail 'backend container is unavailable before candidate access'
    [ "$(docker inspect --format '{{.Image}}' "$current_backend_id")" = "$backend_image" ] ||
        fail 'backend image drifted before candidate access'
    current_backend_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$current_backend_id")"
    [ "$(grep -Ec '^CUTOVER_CONTROL_PLANE_COMMISSIONING=' <<< "$current_backend_env" || true)" -eq 1 ] ||
        fail 'backend runtime must contain exactly one commissioning flag before candidate access'
    [ "$(grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false' <<< "$current_backend_env" || true)" -eq 1 ] ||
        fail 'backend runtime commissioning must be disabled before candidate access'
fi

candidate_cidr=''
candidate_attestation=''
if [ "$action" = install ] || [ "$action" = commission-install ]; then
    [ -f "$secret_file" ] && [ ! -L "$secret_file" ] || fail 'owner-only candidate secret transfer is missing'
    [ "$(stat -c '%u' "$secret_file")" = "$(id -u)" ] && [ "$(stat -c '%a' "$secret_file")" = 600 ] ||
        fail 'candidate secret transfer metadata is unsafe'
    candidate_values=()
    while IFS= read -r candidate_value; do
        candidate_values+=("$candidate_value")
    done < "$secret_file"
    [ "${#candidate_values[@]}" -eq 2 ] || fail 'candidate secret transfer contract is invalid'
    candidate_cidr="${candidate_values[0]}"
    candidate_attestation="${candidate_values[1]}"
    [[ "$candidate_cidr" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}/32$ ]] || fail 'candidate CIDR is invalid'
    [[ "$candidate_attestation" =~ ^[A-Za-z0-9_-]{43,128}$ ]] || fail 'candidate attestation is invalid'
    [ "$(grep -Ec '^SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=' "$env_file" || true)" -eq 0 ] ||
        fail 'candidate CIDR key must be absent before install'
    [ "$(grep -Ec '^SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=' "$env_file" || true)" -eq 0 ] ||
        fail 'candidate attestation key must be absent before install'
fi

staging="$(mktemp "${project_dir}/.env.candidate.XXXXXX")"
cleanup_remote() { rm -f -- "$staging" "$secret_file"; }
trap cleanup_remote EXIT HUP INT TERM
if [ "$action" = commission-install ] || [ "$action" = commission-revoke ]; then
  awk '!/^SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=/ && !/^SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=/ && !/^CUTOVER_CONTROL_PLANE_COMMISSIONING=/ { print }' "$env_file" > "$staging"
else
  awk '!/^SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=/ && !/^SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=/ { print }' "$env_file" > "$staging"
fi
if [ "$action" = install ] || [ "$action" = commission-install ]; then
    printf 'SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=%s\n' "$candidate_cidr" >> "$staging"
    printf 'SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=%s\n' "$candidate_attestation" >> "$staging"
fi
if [ "$action" = commission-install ]; then
    printf 'CUTOVER_CONTROL_PLANE_COMMISSIONING=true\n' >> "$staging"
elif [ "$action" = commission-revoke ]; then
    printf 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false\n' >> "$staging"
fi
chmod 600 "$staging"
mv -- "$staging" "$env_file"
staging=''
rm -f -- "$secret_file"
docker compose -f "$compose_file" up -d --no-deps --force-recreate frontend >/dev/null
if [ "$action" = commission-install ] || [ "$action" = commission-revoke ]; then
    docker compose -f "$compose_file" up -d --no-deps --force-recreate backend >/dev/null
    backend_id="$(docker compose -f "$compose_file" ps -q backend)"
    [ -n "$backend_id" ] || fail 'backend container is unavailable'
    for _ in $(seq 1 24); do
        backend_status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$backend_id")"
        [ "$backend_status" = healthy ] && break
        sleep 5
    done
    [ "${backend_status:-}" = healthy ] || fail 'backend did not become healthy'
    [ "$(docker inspect --format '{{.Image}}' "$backend_id")" = "$backend_image" ] || fail 'backend image drifted'
fi
expected_commissioning='false'
[ "$action" != commission-install ] || expected_commissioning='true'
[ "$(grep -Ec '^CUTOVER_CONTROL_PLANE_COMMISSIONING=' "$env_file" || true)" -eq 1 ] ||
    fail 'current .env must contain exactly one commissioning flag'
[ "$(grep -Fxc "CUTOVER_CONTROL_PLANE_COMMISSIONING=${expected_commissioning}" "$env_file" || true)" -eq 1 ] ||
    fail 'current .env commissioning flag does not match the candidate action'
backend_id="$(docker compose -f "$compose_file" ps -q backend)"
[ -n "$backend_id" ] || fail 'backend container is unavailable'
[ "$(docker inspect --format '{{.Image}}' "$backend_id")" = "$backend_image" ] || fail 'backend image drifted'
backend_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$backend_id")"
[ "$(grep -Ec '^CUTOVER_CONTROL_PLANE_COMMISSIONING=' <<< "$backend_env" || true)" -eq 1 ] ||
    fail 'backend runtime must contain exactly one commissioning flag'
[ "$(grep -Fxc "CUTOVER_CONTROL_PLANE_COMMISSIONING=${expected_commissioning}" <<< "$backend_env" || true)" -eq 1 ] ||
    fail 'backend runtime commissioning flag does not match the candidate action'
frontend_id="$(docker compose -f "$compose_file" ps -q frontend)"
[ -n "$frontend_id" ] || fail 'frontend container is unavailable'
for _ in $(seq 1 24); do
    frontend_status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$frontend_id")"
    # The production Caddy image intentionally has no Docker healthcheck. The
    # inspect template returns the container state only in that case; when a
    # healthcheck exists it returns its health status, so starting/unhealthy
    # can never be mistaken for readiness here.
    { [ "$frontend_status" = healthy ] || [ "$frontend_status" = running ]; } && break
    sleep 5
done
{ [ "${frontend_status:-}" = healthy ] || [ "${frontend_status:-}" = running ]; } ||
    fail 'frontend did not become ready'
[ "$(docker inspect --format '{{.Image}}' "$frontend_id")" = "$frontend_image" ] || fail 'frontend image drifted'
runtime_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$frontend_id")"
if [ "$action" = install ] || [ "$action" = commission-install ]; then
    grep -Fxq "SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=${candidate_cidr}" <<< "$runtime_env" || fail 'runtime CIDR was not installed'
    grep -Fxq "SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=${candidate_attestation}" <<< "$runtime_env" || fail 'runtime attestation was not installed'
else
    [ "$(grep -Ec '^SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=' "$env_file" || true)" -eq 0 ] || fail 'candidate CIDR key remains in .env'
    [ "$(grep -Ec '^SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=' "$env_file" || true)" -eq 0 ] || fail 'candidate attestation key remains in .env'
    grep -Fxq 'SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=127.0.0.1/32' <<< "$runtime_env" || fail 'runtime CIDR is not disabled'
    grep -Fxq 'SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=neryth-candidate-origin-access-disabled' <<< "$runtime_env" || fail 'runtime attestation is not disabled'
fi
trap - EXIT HUP INT TERM
printf 'REMOTE_CANDIDATE_EXCEPTION action=%s result=PASS\n' "$action"
REMOTE_CANDIDATE_ACCESS
}

install_candidate_exception() {
    local secret_file="${repo_path%/neryth}/.local/state/neryth/.candidate-origin-access-${EXPECTED_SHA}"
    CANDIDATE_EXCEPTION_INSTALLED=true
    printf '%s\n%s\n' "$candidate_source_cidr" "$origin_attestation" |
        ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$ssh_alias" \
            "umask 077; test -d '${repo_path%/neryth}/.local/state/neryth'; test ! -L '${repo_path%/neryth}/.local/state/neryth'; test ! -e '$secret_file'; tmp=\$(mktemp '${repo_path%/neryth}/.local/state/neryth/.candidate-secret.XXXXXX'); cat > \"\$tmp\"; chmod 600 \"\$tmp\"; mv -- \"\$tmp\" '$secret_file'" >/dev/null
    if [ "$COMMISSION_ONLY" = true ]; then remote_candidate_access commission-install >/dev/null; else remote_candidate_access install >/dev/null; fi
}

remove_remote_commissioning_dispatch_input() {
    [ -n "$COMMISSION_REMOTE_DISPATCH_INPUT" ] || return 0
    ssh -o BatchMode=yes -o StrictHostKeyChecking=yes \
        -o ConnectTimeout=10 -o ServerAliveInterval=10 -o ServerAliveCountMax=3 \
        "$ssh_alias" bash -s -- \
        "$EXPECTED_SHA" "$COMMISSION_PHASE" "$COMMISSION_REMOTE_DISPATCH_INPUT" cleanup \
        <<'REMOTE_COMMISSIONING_INPUT_CLEANUP' || return 1
set -euo pipefail
expected_sha="$1"
phase="$2"
input_file="$3"
action="$4"
fail() { printf 'ERROR: commissioning dispatch input cleanup unavailable\n' >&2; exit 1; }
[ "$action" = cleanup ] || fail
[[ "$expected_sha" =~ ^[0-9a-f]{40}$ ]] || fail
case "$phase" in provision|activate|reset) ;; *) fail ;; esac
expected="${HOME}/.local/state/neryth/.commissioning-dispatch-input-${expected_sha}-${phase}"
[ "$input_file" = "$expected" ] || fail
if [ -e "$input_file" ] || [ -L "$input_file" ]; then
    [ -f "$input_file" ] && [ ! -L "$input_file" ] || fail
    [ "$(stat -c '%u' "$input_file")" = "$(id -u)" ] && [ "$(stat -c '%a' "$input_file")" = 600 ] || fail
    rm -f -- "$input_file"
fi
[ ! -e "$input_file" ] && [ ! -L "$input_file" ] || fail
REMOTE_COMMISSIONING_INPUT_CLEANUP
    COMMISSION_REMOTE_DISPATCH_INPUT=""
}

reset_remote_sendgrid_monitor_readiness() {
    [ "$COMMISSION_PROVIDER_RESET_REQUIRED" = true ] || return 0
    ssh -o BatchMode=yes -o StrictHostKeyChecking=yes \
        -o ConnectTimeout=10 -o ServerAliveInterval=10 -o ServerAliveCountMax=3 \
        "$ssh_alias" bash -s -- \
        "$repo_path" "$EXPECTED_SHA" provider-reset \
        <<'REMOTE_COMMISSIONING_PROVIDER_RESET' || return 1
set -euo pipefail
umask 077
project_dir="$1"
expected_sha="$2"
action="$3"
state_dir="${HOME}/.local/state/neryth"
env_file="${project_dir}/.env"
compose_file="${project_dir}/docker-compose.prod.yml"
manifest_file="${state_dir}/release-image-digests.json"
deployed_file="${state_dir}/deployed-sha"
fail() { printf 'ERROR: commissioning provider reset %s\n' "${1:-unavailable}" >&2; exit 1; }
[ "$action" = provider-reset ] || fail
[ "$project_dir" = /home/nerythdeploy/neryth ] || fail
[[ "$expected_sha" =~ ^[0-9a-f]{40}$ ]] || fail
for ambient in COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES COMPOSE_PATH_SEPARATOR \
    DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG DOCKER_CERT_PATH DOCKER_TLS_VERIFY; do
    [ "${!ambient+x}" != x ] || fail "inherited Docker/Compose routing variable: ${ambient}"
done
[ -d "$state_dir" ] && [ ! -L "$state_dir" ] && [ "$(stat -c '%u' "$state_dir")" = "$(id -u)" ] || fail
for artifact in "$env_file" "$manifest_file" "$deployed_file"; do
    [ -f "$artifact" ] && [ ! -L "$artifact" ] || fail
    [ "$(stat -c '%u' "$artifact")" = "$(id -u)" ] && [ "$(stat -c '%a' "$artifact")" = 600 ] || fail
done
exec 9>"/tmp/neryth-deploy.lock"
# A terminated SSH session can leave the bounded 130s submission transaction
# unwinding remotely. Wait through that ceiling, then fail closed rather than
# racing the exact-image process that must reset provider readiness.
flock -w 135 9 || fail
cd "$project_dir"
[ "$(git rev-parse HEAD)" = "$expected_sha" ] && [ -z "$(git status --porcelain --untracked-files=no)" ] || fail
[ "$(tr -d '[:space:]' < "$deployed_file")" = "$expected_sha" ] || fail
images="$(jq -cer --arg sha "$expected_sha" '
  select(type == "object" and keys == ["images","sha","version"]
  and .version == 1 and .sha == $sha
  and (.images | type == "object" and keys == ["backend","frontend","worker"])
  and ([.images.backend,.images.frontend,.images.worker] | all(type == "string" and test("^sha256:[a-f0-9]{64}$"))))
  | .images
' "$manifest_file")" || fail
[ "$(docker context show)" = default ] || fail
docker context inspect default | jq -e 'type == "array" and length == 1 and .[0].Name == "default"
  and .[0].Endpoints.docker.Host == "unix:///var/run/docker.sock"
  and .[0].Endpoints.docker.SkipTLSVerify == false' >/dev/null || fail
for service in backend worker frontend; do
    service_id="$(docker compose -f "$compose_file" ps -q "$service")"
    [ -n "$service_id" ] || fail
    [ "$(docker inspect --format '{{.Image}}' "$service_id")" = "$(jq -r --arg service "$service" '.[$service]' <<< "$images")" ] || fail
done
backend_id="$(docker compose -f "$compose_file" ps -q backend)"
runtime_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$backend_id")"
[ "$(grep -Fxc 'NODE_ENV=production' <<< "$runtime_env" || true)" -eq 1 ] || fail
[ "$(grep -Fxc 'CUTOVER_WRITE_MODE=blocked' <<< "$runtime_env" || true)" -eq 1 ] || fail
[ "$(grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=true' <<< "$runtime_env" || true)" -eq 1 ] || fail
docker compose -f "$compose_file" exec -e LOG_LEVEL=error -T backend node -e '
  const monitor = require("./dist/services/sendgridDeliverabilityMonitor");
  const { prisma } = require("./dist/config/database");
  const watchdog = setTimeout(() => process.exit(124), 30_000);
  void (async () => {
    try {
      await monitor.setSendGridMonitorReady(false);
      const state = await monitor.getSendGridProviderState();
      if (!state || state.monitorReady !== false || state.senderDisabled !== true) throw new Error("provider reset not durable");
    } finally {
      await prisma.$disconnect();
    }
  })().then(() => {
    clearTimeout(watchdog);
    process.exit(0);
  }).catch(() => { process.exit(1); });
' >/dev/null 2>&1 || fail
REMOTE_COMMISSIONING_PROVIDER_RESET
    COMMISSION_PROVIDER_RESET_REQUIRED=false
}

dispatch_commissioning_outbox() {
    local staging_receipt dispatch_status remote_input completed_epoch now_epoch
    COMMISSION_DISPATCH_INPUT="$(mktemp "${RESULT_DIR}/.commission-dispatch-input.XXXXXX")"
    if [ "$COMMISSION_PHASE" = reset ]; then
        jq -n --arg sha "$EXPECTED_SHA" --arg phase "$COMMISSION_PHASE" \
            '{schemaVersion:1,expectedSha:$sha,phase:$phase}' > "$COMMISSION_DISPATCH_INPUT"
    else
        jq -n --arg sha "$EXPECTED_SHA" --arg phase "$COMMISSION_PHASE" \
            --arg companyId "$COMMISSION_COMPANY_ID" --arg recipientEmail "$COMMISSION_MEMBER_EMAIL" \
            '{schemaVersion:1,expectedSha:$sha,phase:$phase,companyId:$companyId,recipientEmail:$recipientEmail}' \
            > "$COMMISSION_DISPATCH_INPUT"
    fi
    chmod 600 "$COMMISSION_DISPATCH_INPUT"
    remote_input="${repo_path%/neryth}/.local/state/neryth/.commissioning-dispatch-input-${EXPECTED_SHA}-${COMMISSION_PHASE}"
    COMMISSION_REMOTE_DISPATCH_INPUT="$remote_input"
    ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$ssh_alias" \
        "umask 077; test ! -e '$remote_input'; tmp=\$(mktemp '${repo_path%/neryth}/.local/state/neryth/.commissioning-dispatch.XXXXXX'); trap 'rm -f -- \"\$tmp\"' EXIT HUP INT TERM; cat > \"\$tmp\"; chmod 600 \"\$tmp\"; mv -- \"\$tmp\" '$remote_input'; trap - EXIT HUP INT TERM" \
        < "$COMMISSION_DISPATCH_INPUT" >/dev/null
    rm -f -- "$COMMISSION_DISPATCH_INPUT"
    COMMISSION_DISPATCH_INPUT=""

    staging_receipt="$(mktemp "${RESULT_DIR}/.commission-dispatch-receipt.XXXXXX")"
    COMMISSION_DISPATCH_STAGING_RECEIPT="$staging_receipt"
    COMMISSION_PROVIDER_RESET_REQUIRED=true
    set +e
    ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$ssh_alias" bash -s -- \
        "$repo_path" "$EXPECTED_SHA" "$COMMISSION_PHASE" "$remote_input" > "$staging_receipt" <<'REMOTE_COMMISSIONING_DISPATCH'
set -euo pipefail
umask 077
project_dir="$1"
expected_sha="$2"
phase="$3"
input_file="$4"
state_dir="${HOME}/.local/state/neryth"
env_file="${project_dir}/.env"
compose_file="${project_dir}/docker-compose.prod.yml"
manifest_file="${state_dir}/release-image-digests.json"
deployed_file="${state_dir}/deployed-sha"
fail() { printf 'ERROR: commissioning dispatch %s\n' "${1:-unavailable}" >&2; exit 1; }
cleanup_dispatch() { rm -f -- "$input_file"; }
trap cleanup_dispatch EXIT HUP INT TERM
for ambient in COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES COMPOSE_PATH_SEPARATOR \
    DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG DOCKER_CERT_PATH DOCKER_TLS_VERIFY; do
    [ "${!ambient+x}" != x ] || fail "inherited Docker/Compose routing variable: ${ambient}"
done
[ "$project_dir" = /home/nerythdeploy/neryth ] || fail
[[ "$expected_sha" =~ ^[0-9a-f]{40}$ ]] || fail
case "$phase" in provision|activate|reset) ;; *) fail ;; esac
[ "$input_file" = "${HOME}/.local/state/neryth/.commissioning-dispatch-input-${expected_sha}-${phase}" ] || fail
[ -f "$input_file" ] && [ ! -L "$input_file" ] && [ "$(stat -c '%u' "$input_file")" = "$(id -u)" ] \
    && [ "$(stat -c '%a' "$input_file")" = 600 ] && [ "$(stat -c '%s' "$input_file")" -le 4096 ] || fail
verify_dispatch_target() {
    local images service service_id backend_id runtime_env
    [ -f "$input_file" ] && [ ! -L "$input_file" ] && [ "$(stat -c '%u' "$input_file")" = "$(id -u)" ] \
        && [ "$(stat -c '%a' "$input_file")" = 600 ] && [ "$(stat -c '%s' "$input_file")" -le 4096 ] || fail
    [ -d "$state_dir" ] && [ ! -L "$state_dir" ] && [ "$(stat -c '%u' "$state_dir")" = "$(id -u)" ] || fail
    for artifact in "$env_file" "$manifest_file" "$deployed_file"; do
        [ -f "$artifact" ] && [ ! -L "$artifact" ] || fail
        [ "$(stat -c '%u' "$artifact")" = "$(id -u)" ] && [ "$(stat -c '%a' "$artifact")" = 600 ] || fail
    done
    cd "$project_dir"
    [ "$(git rev-parse HEAD)" = "$expected_sha" ] && [ -z "$(git status --porcelain --untracked-files=no)" ] || fail
    [ "$(tr -d '[:space:]' < "$deployed_file")" = "$expected_sha" ] || fail
    images="$(jq -cer --arg sha "$expected_sha" '
      select(type == "object" and keys == ["images","sha","version"]
      and .version == 1 and .sha == $sha
      and (.images | type == "object" and keys == ["backend","frontend","worker"])
      and ([.images.backend,.images.frontend,.images.worker] | all(type == "string" and test("^sha256:[a-f0-9]{64}$"))))
      | .images
    ' "$manifest_file")" || fail
    [ "$(docker context show)" = default ] || fail
    docker context inspect default | jq -e 'type == "array" and length == 1 and .[0].Name == "default"
      and .[0].Endpoints.docker.Host == "unix:///var/run/docker.sock"
      and .[0].Endpoints.docker.SkipTLSVerify == false' >/dev/null || fail
    for service in backend worker frontend; do
        service_id="$(docker compose -f "$compose_file" ps -q "$service")"
        [ -n "$service_id" ] || fail
        [ "$(docker inspect --format '{{.Image}}' "$service_id")" = "$(jq -r --arg service "$service" '.[$service]' <<< "$images")" ] || fail
    done
    backend_id="$(docker compose -f "$compose_file" ps -q backend)"
    runtime_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$backend_id")"
    [ "$(grep -Fxc 'NODE_ENV=production' <<< "$runtime_env" || true)" -eq 1 ] || fail
    [ "$(grep -Fxc 'CUTOVER_WRITE_MODE=blocked' <<< "$runtime_env" || true)" -eq 1 ] || fail
    [ "$(grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=true' <<< "$runtime_env" || true)" -eq 1 ] || fail
}
exec 9>"/tmp/neryth-deploy.lock"
flock -w 15 9 || fail
verify_dispatch_target
# Re-read every release/runtime boundary while the canonical deploy lock is
# still held, immediately before the only SMTP-capable sink.
verify_dispatch_target
docker compose -f "$compose_file" exec -e LOG_LEVEL=error -T backend \
    node dist/scripts/dispatchCommissioningOutbox.js < "$input_file"
REMOTE_COMMISSIONING_DISPATCH
    dispatch_status=$?
    set -e
    remove_remote_commissioning_dispatch_input || {
        rm -f -- "$staging_receipt"
        fail 'Commissioning dispatch input cleanup failed closed.'
    }
    reset_remote_sendgrid_monitor_readiness || {
        rm -f -- "$staging_receipt"
        COMMISSION_DISPATCH_STAGING_RECEIPT=""
        fail 'Commissioning provider readiness reset failed closed.'
    }
    if [ "$dispatch_status" -ne 0 ]; then
        rm -f -- "$staging_receipt"
        COMMISSION_DISPATCH_STAGING_RECEIPT=""
        fail 'Commissioning outbox dispatch failed closed.'
    fi
    chmod 600 "$staging_receipt"
    jq -e --arg sha "$EXPECTED_SHA" --arg phase "$COMMISSION_PHASE" '
      type == "object" and keys == ["completedAt","eventType","expectedSha","intentIdentitySha256","kind","outboxIdentitySha256","phase","recipientIdentitySha256","schemaVersion","status"]
      and .schemaVersion == 1 and .kind == "server-switch-commissioning-outbox-dispatch"
      and .expectedSha == $sha and .phase == $phase
      and (.completedAt | type == "string" and test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$"))
      and (if $phase == "reset" then
        .status == "not-required" and .eventType == null
        and .recipientIdentitySha256 == null and .outboxIdentitySha256 == null and .intentIdentitySha256 == null
      else
        .status == "sent"
        and .eventType == (if $phase == "provision" then "TENANT_ACCESS_INVITATION" else "SECURITY_PASSWORD_RESET" end)
        and ([.recipientIdentitySha256,.outboxIdentitySha256,.intentIdentitySha256] | all(.[]; test("^[a-f0-9]{64}$")))
      end)
    ' "$staging_receipt" >/dev/null || {
        rm -f -- "$staging_receipt"
        COMMISSION_DISPATCH_STAGING_RECEIPT=""
        fail 'Commissioning dispatch receipt is invalid.'
    }
    completed_epoch="$(jq -er '.completedAt | fromdateiso8601' "$staging_receipt" 2>/dev/null || true)"
    now_epoch="$(date -u '+%s')"
    [[ "$completed_epoch" =~ ^[0-9]+$ ]] && [ "$completed_epoch" -le "$now_epoch" ] \
        && [ "$((now_epoch - completed_epoch))" -le 600 ] || {
        rm -f -- "$staging_receipt"
        COMMISSION_DISPATCH_STAGING_RECEIPT=""
        fail 'Commissioning dispatch receipt timestamp is stale or future-dated.'
    }
    mv -- "$staging_receipt" "$COMMISSION_DISPATCH_RECEIPT"
    COMMISSION_DISPATCH_STAGING_RECEIPT=""
    COMMISSION_DISPATCH_RECEIPT_SHA256="$(sha256sum "$COMMISSION_DISPATCH_RECEIPT" | awk '{print tolower($1)}')"
    [[ "$COMMISSION_DISPATCH_RECEIPT_SHA256" =~ ^[a-f0-9]{64}$ ]] ||
        fail 'Commissioning dispatch receipt digest is invalid.'
}

direct_origin_must_abort() {
    local header_value="${1:-}" output_file exit_code http_code
    output_file="$(mktemp "${RESULT_DIR}/.candidate-origin-probe.XXXXXX")"
    set +e
    if [ -n "$header_value" ]; then
        http_code="$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
            --connect-timeout 10 --max-time 20 --resolve "${hostname}:443:${target_ip}" \
            --header "X-Neryth-Origin-Attestation: ${header_value}" \
            "https://${hostname}/api/health" 2>"$output_file")"
        exit_code=$?
    else
        http_code="$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
            --connect-timeout 10 --max-time 20 --resolve "${hostname}:443:${target_ip}" \
            "https://${hostname}/api/health" 2>"$output_file")"
        exit_code=$?
    fi
    set -e
    rm -f -- "$output_file"
    [ "$exit_code" -ne 0 ] && [ "$http_code" = 000 ]
}

cloudflare_health_must_pass() {
    local header_file body_file http_code
    header_file="$(mktemp "${RESULT_DIR}/.candidate-cf-headers.XXXXXX")"
    body_file="$(mktemp "${RESULT_DIR}/.candidate-cf-body.XXXXXX")"
    if ! http_code="$(curl --silent --show-error --dump-header "$header_file" --output "$body_file" \
        --write-out '%{http_code}' --connect-timeout 10 --max-time 20 \
        "https://${hostname}/api/health")"; then
        rm -f -- "$header_file" "$body_file"
        return 1
    fi
    [ "$http_code" = 200 ] && grep -Eiq '^server:[[:space:]]*cloudflare([[:space:]]|$)' "$header_file" &&
        grep -Eiq '^cf-ray:' "$header_file"
    local result=$?
    rm -f -- "$header_file" "$body_file"
    return "$result"
}

revoke_and_attest_candidate_exception() {
    local run_result="$1" core_sha="$2" revoked_at staging valid_fingerprint
    if [ "$COMMISSION_ONLY" = true ]; then remote_candidate_access commission-revoke >/dev/null; else remote_candidate_access revoke >/dev/null; fi
    CANDIDATE_EXCEPTION_INSTALLED=false
    direct_origin_must_abort || return 1
    direct_origin_must_abort 'invalid-candidate-attestation' || return 1
    cloudflare_health_must_pass || return 1
    revoked_at="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
    staging="$(mktemp "${RESULT_DIR}/.candidate-revocation.XXXXXX")"
    if [ "$COMMISSION_ONLY" = true ]; then
        jq -n --arg sha "$EXPECTED_SHA" --arg phase "$COMMISSION_PHASE" --arg ip "$target_ip" --arg hostname "$hostname" \
            --arg sshAlias "$ssh_alias" --arg repoPath "$repo_path" --arg revokedAt "$revoked_at" \
            --arg runResult "$run_result" --arg commissionEvidenceSha256 "$COMMISSION_EVIDENCE_SHA256" \
            --arg commissionDispatchReceiptSha256 "$COMMISSION_DISPATCH_RECEIPT_SHA256" \
            --argjson recoveryKeyRevocation "$RECOVERY_KEY_SAMPLE" \
            --argjson images "$(jq -c '.images' "$MANIFEST_PATH")" '
          {schemaVersion:1, kind:"server-switch-commissioning-origin-revocation", expectedSha:$sha, phase:$phase,
           commissioning:false,
           target:{ip:$ip,hostname:$hostname,sshAlias:$sshAlias,repoPath:$repoPath}, images:$images,
           revokedAt:$revokedAt, runResult:$runResult,
           commissionEvidenceSha256:(if $commissionEvidenceSha256 == "" then null else $commissionEvidenceSha256 end),
           commissionDispatchReceiptSha256:(if $commissionDispatchReceiptSha256 == "" then null else $commissionDispatchReceiptSha256 end),
           runtime:{frontendRecreated:true,envKeysAbsent:true,sourceCidr:"127.0.0.1/32",attestation:"disabled"},
           negativeProbes:{noHeader:"CONNECTION_ABORTED",wrongHeader:"CONNECTION_ABORTED"},
           cloudflareHealth:{status:200,server:"cloudflare",cfRayPresent:true}, secretTransferRemoved:true,
           recoveryKeyRevocation:$recoveryKeyRevocation}
        ' > "$staging"
    else
        jq -n --arg sha "$EXPECTED_SHA" --arg ip "$target_ip" --arg hostname "$hostname" \
            --arg sshAlias "$ssh_alias" --arg repoPath "$repo_path" --arg revokedAt "$revoked_at" \
            --arg runResult "$run_result" --arg candidateCoreSha256 "$core_sha" \
            --argjson recoveryKeyRevocation "$RECOVERY_KEY_SAMPLE" \
            --argjson images "$(jq -c '.images' "$MANIFEST_PATH")" '
          {schemaVersion:1, kind:"server-switch-candidate-origin-revocation", expectedSha:$sha,
           commissioning:false,
           target:{ip:$ip,hostname:$hostname,sshAlias:$sshAlias,repoPath:$repoPath}, images:$images,
           revokedAt:$revokedAt, runResult:$runResult,
           candidateCoreSha256:(if $candidateCoreSha256 == "" then null else $candidateCoreSha256 end),
           runtime:{frontendRecreated:true,envKeysAbsent:true,sourceCidr:"127.0.0.1/32",attestation:"disabled"},
           negativeProbes:{noHeader:"CONNECTION_ABORTED",wrongHeader:"CONNECTION_ABORTED"},
           cloudflareHealth:{status:200,server:"cloudflare",cfRayPresent:true}, secretTransferRemoved:true,
           recoveryKeyRevocation:$recoveryKeyRevocation}
        ' > "$staging"
    fi
    chmod 600 "$staging"
    mv -- "$staging" "$REVOCATION_EVIDENCE"
    gpg --batch --armor --local-user "$signing_fingerprint" --detach-sign \
        --output "$REVOCATION_SIGNATURE" "$REVOCATION_EVIDENCE"
    valid_fingerprint="$(gpg --batch --status-fd 1 --verify "$REVOCATION_SIGNATURE" "$REVOCATION_EVIDENCE" 2>/dev/null \
        | awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" { print toupper($3); exit }')"
    [ "$valid_fingerprint" = "$signing_fingerprint" ] || return 1
    REVOCATION_COMPLETED=true
}

hostname="$(jq -er '.target.hostname' "$MANIFEST_PATH")"
validate_commissioning_evidence() {
    local phase evidence dispatch_receipt revocation signature evidence_sha dispatch_sha revocation_sha signature_sha valid revoked_at revoked_epoch previous_epoch=0 now_epoch
    local result='[]'
    now_epoch="$(date -u '+%s')"
    for phase in provision activate reset; do
        evidence="${RESULT_DIR}/commission-identity-email-${phase}-${EXPECTED_SHA}.json"
        dispatch_receipt="${RESULT_DIR}/commission-outbox-dispatch-${phase}-${EXPECTED_SHA}.json"
        revocation="${RESULT_DIR}/commission-origin-revocation-${phase}-${EXPECTED_SHA}.json"
        signature="${revocation}.asc"
        for input in "$evidence" "$dispatch_receipt" "$revocation" "$signature"; do
            [ -f "$input" ] && [ ! -L "$input" ] || fail "Commissioning ${phase} evidence is missing or unsafe."
            read -r evidence_mode evidence_owner < <(file_mode_and_owner "$input")
            [ "$evidence_owner" = "$(id -u)" ] && [ "$evidence_mode" = 600 ] || fail "Commissioning ${phase} evidence metadata is unsafe."
        done
        valid="$(gpg --batch --status-fd 1 --verify "$signature" "$revocation" 2>/dev/null | awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" {print toupper($3); exit}')"
        [ "$valid" = "$signing_fingerprint" ] || fail "Commissioning ${phase} revocation signature is invalid."
        evidence_sha="$(sha256sum "$evidence" | awk '{print tolower($1)}')"
        dispatch_sha="$(sha256sum "$dispatch_receipt" | awk '{print tolower($1)}')"
        revocation_sha="$(sha256sum "$revocation" | awk '{print tolower($1)}')"
        signature_sha="$(sha256sum "$signature" | awk '{print tolower($1)}')"
        jq -e --arg sha "$EXPECTED_SHA" --arg phase "$phase" --arg ip "$target_ip" --arg host "$hostname" --arg evidenceSha "$evidence_sha" '
          .schema_version == 1 and .kind == "identity-email-commissioning" and .mode == "live" and .phase == $phase and .status == "passed" and .release_sha == $sha
        ' "$evidence" >/dev/null || fail "Commissioning ${phase} result binding is invalid."
        jq -e --arg sha "$EXPECTED_SHA" --arg phase "$phase" '
          type == "object" and .schemaVersion == 1 and .kind == "server-switch-commissioning-outbox-dispatch"
          and .expectedSha == $sha and .phase == $phase
          and (.completedAt | type == "string" and test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$"))
          and (if $phase == "reset" then .status == "not-required" and .eventType == null
               else .status == "sent" and .eventType == (if $phase == "provision" then "TENANT_ACCESS_INVITATION" else "SECURITY_PASSWORD_RESET" end) end)
        ' "$dispatch_receipt" >/dev/null || fail "Commissioning ${phase} dispatch receipt is invalid."
        jq -e --arg sha "$EXPECTED_SHA" --arg phase "$phase" --arg ip "$target_ip" --arg host "$hostname" --arg evidenceSha "$evidence_sha" --arg dispatchSha "$dispatch_sha" --argjson recovery "$RECOVERY_KEY_SAMPLE" --argjson images "$(jq -c '.images' "$MANIFEST_PATH")" '
          .schemaVersion == 1 and .kind == "server-switch-commissioning-origin-revocation" and .expectedSha == $sha and .phase == $phase
          and .commissioning == false
          and .target.ip == $ip and .target.hostname == $host and .runResult == ("PASSED_COMMISSIONING_" + $phase)
          and .images == $images and .commissionEvidenceSha256 == $evidenceSha
          and .commissionDispatchReceiptSha256 == $dispatchSha and .recoveryKeyRevocation == $recovery
          and .runtime == {frontendRecreated:true,envKeysAbsent:true,sourceCidr:"127.0.0.1/32",attestation:"disabled"}
          and .negativeProbes == {noHeader:"CONNECTION_ABORTED",wrongHeader:"CONNECTION_ABORTED"}
          and .cloudflareHealth == {status:200,server:"cloudflare",cfRayPresent:true} and .secretTransferRemoved == true
        ' "$revocation" >/dev/null || fail "Commissioning ${phase} revocation binding is invalid."
        revoked_at="$(jq -er '.revokedAt' "$revocation")" || fail "Commissioning ${phase} revocation timestamp is invalid."
        revoked_epoch="$(jq -nr --arg value "$revoked_at" '$value | fromdateiso8601' 2>/dev/null || true)"
        [[ "$revoked_epoch" =~ ^[0-9]+$ ]] && [ "$revoked_epoch" -le "$now_epoch" ] && [ "$((now_epoch - revoked_epoch))" -le 86400 ] && [ "$revoked_epoch" -ge "$previous_epoch" ] || fail "Commissioning ${phase} revocation time is stale, future, or out of order."
        previous_epoch="$revoked_epoch"
        result="$(jq -c --arg phase "$phase" --arg evidenceSha "$evidence_sha" --arg revocationSha "$revocation_sha" --arg signatureSha "$signature_sha" --arg revokedAt "$revoked_at" \
          '. + [{phase:$phase,evidenceSha256:$evidenceSha,revocationEvidenceSha256:$revocationSha,revocationSignatureSha256:$signatureSha,revokedAt:$revokedAt}]' <<< "$result")"
    done
    printf '%s\n' "$result"
}
COMMISSIONING_PHASES_JSON='[]'
if [ "$COMMISSION_ONLY" = false ]; then
    COMMISSIONING_PHASES_JSON="$(validate_commissioning_evidence)"
fi
install_candidate_exception

if [ "$COMMISSION_ONLY" = true ]; then
    COMMISSION_BASE_URL='https://app.neryth.com' \
    COMMISSION_CANDIDATE_MANIFEST="$MANIFEST_PATH" \
    COMMISSION_CANDIDATE_EXPECTED_SHA="$EXPECTED_SHA" \
    COMMISSION_CANDIDATE_ORIGIN_ATTESTATION="$origin_attestation" \
        node "${SCRIPT_DIR}/commission-identity-email.mjs" \
            --mode live --phase "$COMMISSION_PHASE" --output "$commission_output" >/dev/null
    [ -f "$commission_output" ] && [ ! -L "$commission_output" ] ||
        fail 'Commissioning evidence is missing or unsafe.'
    read -r commission_mode commission_owner < <(file_mode_and_owner "$commission_output")
    [ "$commission_owner" = "$(id -u)" ] && [ "$commission_mode" = 600 ] ||
        fail 'Commissioning evidence must be owner-owned and 0600.'
    jq -e --arg sha "$EXPECTED_SHA" --arg phase "$COMMISSION_PHASE" '
      type == "object"
      and .schema_version == 1
      and .kind == "identity-email-commissioning"
      and .mode == "live"
      and .phase == $phase
      and .status == "passed"
      and .release_sha == $sha
    ' "$commission_output" >/dev/null || fail 'Commissioning evidence phase, status, or release binding is invalid.'
    dispatch_commissioning_outbox
    COMMISSION_EVIDENCE_SHA256="$(sha256sum "$commission_output" | awk '{print tolower($1)}')"
    [[ "$COMMISSION_EVIDENCE_SHA256" =~ ^[a-f0-9]{64}$ ]] || fail 'Commissioning evidence digest is invalid.'
    RUN_RESULT="PASSED_COMMISSIONING_${COMMISSION_PHASE}"
    revoke_and_attest_candidate_exception "$RUN_RESULT" '' ||
        fail 'Commissioning candidate origin exception revocation or negative/public probe proof failed.'
    printf 'SERVER_SWITCH_COMMISSIONING phase=%s release=%s result=PASSED_REVOKED\n' \
        "$COMMISSION_PHASE" "$EXPECTED_SHA"
    exit 0
fi

sample_resources() {
    local sample_started_epoch sample_index=0 next_sample_epoch now_epoch
    sample_started_epoch="$(date -u '+%s')"
    while [ ! -e "$STOP_FILE" ]; do
        sample="$(ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$ssh_alias" bash -s -- \
            "$repo_path" "$EXPECTED_SHA" <<'REMOTE_CANDIDATE_SAMPLE'
set -euo pipefail
project_dir="$1"
expected_sha="$2"
fail() { printf 'ERROR: candidate sample %s\n' "$1" >&2; exit 1; }
for ambient in COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES COMPOSE_PATH_SEPARATOR \
    DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG DOCKER_CERT_PATH DOCKER_TLS_VERIFY; do
    [ "${!ambient+x}" != x ] || fail "inherited Docker/Compose routing variable: ${ambient}"
done
verify_local_docker_daemon() {
    local context metadata
    context="$(docker context show 2>/dev/null)" || fail 'Docker context cannot be resolved'
    [ "$context" = default ] || fail 'Docker context is not the canonical local default'
    metadata="$(docker context inspect default 2>/dev/null)" || fail 'Docker default context cannot be inspected'
    jq -e 'type == "array" and length == 1 and .[0].Name == "default"
      and .[0].Endpoints.docker.Host == "unix:///var/run/docker.sock"
      and .[0].Endpoints.docker.SkipTLSVerify == false' <<< "$metadata" >/dev/null ||
      fail 'Docker default context is not bound to the canonical local Unix socket'
}
verify_local_docker_daemon
[ "$project_dir" = '/home/nerythdeploy/neryth' ] || fail 'repository path is not canonical'
cd "$project_dir"
./scripts/sample-server-switch-candidate-resources.sh --expected-sha "$expected_sha"
REMOTE_CANDIDATE_SAMPLE
)" || return 1
        jq -e '.schemaVersion == 1 and .kind == "server-switch-candidate-resource-sample"' <<<"$sample" >/dev/null || return 1
        printf '%s\n' "$sample" >> "$resource_result"
        sample_index=$((sample_index + 1))
        next_sample_epoch=$((sample_started_epoch + sample_index * 15))
        now_epoch="$(date -u '+%s')"
        while [ "$now_epoch" -lt "$next_sample_epoch" ]; do
            [ ! -e "$STOP_FILE" ] || return 0
            sleep 1
            now_epoch="$(date -u '+%s')"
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
candidate_created_epoch="$(jq -er '.createdAt | fromdateiso8601' "$receipt")" || fail 'Candidate receipt timestamp is invalid.'
last_commission_epoch="$(jq -er '.[-1].revokedAt | fromdateiso8601' <<< "$COMMISSIONING_PHASES_JSON")" || fail 'Commissioning phase chronology is invalid.'
[ "$last_commission_epoch" -le "$candidate_created_epoch" ] || fail 'Commissioning phases must predate the candidate receipt.'
jq --argjson recoveryKeyRevocation "$RECOVERY_KEY_SAMPLE" --argjson commissioning "$COMMISSIONING_PHASES_JSON" \
    '. + {recoveryKeyRevocation:$recoveryKeyRevocation,commissioning:($commissioning | map(del(.revokedAt)))}' \
    "$receipt" > "${receipt}.recovery"
chmod 600 "${receipt}.recovery"
mv -- "${receipt}.recovery" "$receipt"
CANDIDATE_CORE_SHA256="$(jq -cS '.' "$receipt" | sha256sum | awk '{print tolower($1)}')"
RUN_RESULT="PASS"
revoke_and_attest_candidate_exception "$RUN_RESULT" "$CANDIDATE_CORE_SHA256" ||
    fail 'Candidate origin exception revocation or negative/public probe proof failed.'
revocation_evidence_sha256="$(sha256sum "$REVOCATION_EVIDENCE" | awk '{print tolower($1)}')"
revocation_signature_sha256="$(sha256sum "$REVOCATION_SIGNATURE" | awk '{print tolower($1)}')"
receipt_staging="$(mktemp "${RESULT_DIR}/.candidate-receipt.XXXXXX")"
jq --arg coreSha "$CANDIDATE_CORE_SHA256" \
   --arg evidenceSha "$revocation_evidence_sha256" \
   --arg signatureSha "$revocation_signature_sha256" \
   --arg revokedAt "$(jq -er '.revokedAt' "$REVOCATION_EVIDENCE")" \
   '. + {revocation:{candidateCoreSha256:$coreSha,evidenceSha256:$evidenceSha,signatureSha256:$signatureSha,revokedAt:$revokedAt}}' \
   "$receipt" > "$receipt_staging"
chmod 600 "$receipt_staging"
mv -- "$receipt_staging" "$receipt"
gpg --batch --armor --local-user "$signing_fingerprint" --detach-sign --output "$signature" "$receipt"
valid_fingerprint="$(gpg --batch --status-fd 1 --verify "$signature" "$receipt" 2>/dev/null \
    | awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" { print toupper($3); exit }')"
[ "$valid_fingerprint" = "$signing_fingerprint" ] || fail 'Candidate receipt signature fingerprint mismatch.'

printf 'SERVER_SWITCH_CANDIDATE mode=apply release=%s target=%s result=PASS receipt=%s signature=%s revocation=%s revocation_signature=%s\n' \
    "$EXPECTED_SHA" "$target_ip" "$receipt" "$signature" "$REVOCATION_EVIDENCE" "$REVOCATION_SIGNATURE"
