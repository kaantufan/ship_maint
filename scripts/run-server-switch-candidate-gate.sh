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
RECOVERY_KEY_SAMPLE=""
STOP_FILE=""
SAMPLER_PID=""
K6_PID=""
CANDIDATE_EXCEPTION_INSTALLED=false
REVOCATION_COMPLETED=false
REVOCATION_EVIDENCE=""
REVOCATION_SIGNATURE=""
CANDIDATE_CORE_SHA256=""
RUN_RESULT="FAILED_BEFORE_RECEIPT"

usage() {
    cat <<'USAGE'
Usage: run-server-switch-candidate-gate.sh (--dry-run | --apply) --expected-sha <40hex> --manifest <absolute.json> --result-dir <absolute-directory>
  --recovery-key-revocation-receipt <absolute-target-state-json>

--dry-run performs local contract/tool/SSH-target checks only. --apply requires:
  SERVER_SWITCH_ACTION_APPROVAL=RUN_SERVER_SWITCH_CANDIDATE_LOAD:<expected-sha>
  RELEASE_EVIDENCE_SIGNING_FINGERPRINT=<40hex GPG signing fingerprint>
  NERYTH_CANDIDATE_SOURCE_CIDR=<single-public-ipv4>/32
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
    if [ "$CANDIDATE_EXCEPTION_INSTALLED" = true ] && [ "$REVOCATION_COMPLETED" = false ]; then
        if ! revoke_and_attest_candidate_exception "$RUN_RESULT" "$CANDIDATE_CORE_SHA256"; then
            printf 'CRITICAL: candidate origin exception revocation could not be proven; DNS and write enable are forbidden.\n' >&2
            status=1
        fi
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
        -h|--help)
            usage
            exit 0
            ;;
        *) fail "Unknown argument: $1" ;;
    esac
done

[ -n "$MODE" ] || fail 'Choose exactly one of --dry-run or --apply.'
[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || fail 'Expected SHA must be lowercase 40-hex.'
for path_value in "$MANIFEST_PATH" "$RESULT_DIR" "$RECOVERY_KEY_REVOCATION_RECEIPT"; do
    [[ "$path_value" == /* ]] || fail 'Manifest and result-dir paths must be absolute.'
done

for command_name in node jq k6 ssh gpg curl sha256sum; do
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
  and keys == ["backup_set_id","commissioning","host_identity_sha256","kind","readback","recovery_encryption_subkey_fingerprint","recovery_recipient_fingerprint","release_evidence_signer_fingerprint","revoked_at","source_backup_signer_fingerprint","status","target_backup_signer_fingerprint","target_release_sha","target_restore_evidence_sha256","target_restore_signature_sha256","version","write_mode"]
  and .version == 1 and .kind == "server-switch-recovery-key-revocation" and .status == "passed"
  and .target_release_sha == $sha and .write_mode == "blocked" and .commissioning == false
  and (.backup_set_id | test("^predeploy_[0-9]{8}_[0-9]{6}$"))
  and (.host_identity_sha256 | test("^[a-f0-9]{64}$"))
  and (.target_restore_evidence_sha256 | test("^[a-f0-9]{64}$"))
  and (.target_restore_signature_sha256 | test("^[a-f0-9]{64}$"))
  and ([.source_backup_signer_fingerprint,.recovery_recipient_fingerprint,.recovery_encryption_subkey_fingerprint,.target_backup_signer_fingerprint,.release_evidence_signer_fingerprint] as $fps
       | all($fps[]; test("^[0-9A-F]{40}$")) and (($fps | unique | length) == 5))
  and .release_evidence_signer_fingerprint == $releaseSigner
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
  --argjson sourceSecretsBefore "$(jq -er '.readback.source_backup_secret_components_before' "$receipt")" '
  {receiptSha256:$receiptSha,digestSha256:$digestSha,backupSetId:.backup_set_id,revokedAt:.revoked_at,
   hostIdentitySha256:.host_identity_sha256,sourceBackupSignerFingerprint:.source_backup_signer_fingerprint,
   recoveryRecipientFingerprint:.recovery_recipient_fingerprint,recoveryEncryptionSubkeyFingerprint:.recovery_encryption_subkey_fingerprint,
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

[ "${SERVER_SWITCH_ACTION_APPROVAL:-}" = "RUN_SERVER_SWITCH_CANDIDATE_LOAD:${EXPECTED_SHA}" ] ||
    fail 'Live candidate load requires the exact action-time approval token.'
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
case "$action" in install|revoke) ;; *) fail 'action is invalid' ;; esac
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

candidate_cidr=''
candidate_attestation=''
if [ "$action" = install ]; then
    [ -f "$secret_file" ] && [ ! -L "$secret_file" ] || fail 'owner-only candidate secret transfer is missing'
    [ "$(stat -c '%u' "$secret_file")" = "$(id -u)" ] && [ "$(stat -c '%a' "$secret_file")" = 600 ] ||
        fail 'candidate secret transfer metadata is unsafe'
    mapfile -t candidate_values < "$secret_file"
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
awk '
  !/^SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=/ &&
  !/^SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=/ { print }
' "$env_file" > "$staging"
if [ "$action" = install ]; then
    printf 'SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=%s\n' "$candidate_cidr" >> "$staging"
    printf 'SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=%s\n' "$candidate_attestation" >> "$staging"
fi
chmod 600 "$staging"
mv -- "$staging" "$env_file"
staging=''
rm -f -- "$secret_file"
docker compose -f "$compose_file" up -d --no-deps --force-recreate frontend >/dev/null
frontend_id="$(docker compose -f "$compose_file" ps -q frontend)"
[ -n "$frontend_id" ] || fail 'frontend container is unavailable'
for _ in $(seq 1 24); do
    frontend_status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$frontend_id")"
    [ "$frontend_status" = healthy ] && break
    sleep 5
done
[ "${frontend_status:-}" = healthy ] || fail 'frontend did not become healthy'
[ "$(docker inspect --format '{{.Image}}' "$frontend_id")" = "$frontend_image" ] || fail 'frontend image drifted'
runtime_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$frontend_id")"
if [ "$action" = install ]; then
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
    remote_candidate_access install >/dev/null
}

direct_origin_must_abort() {
    local header_value="${1:-}" output_file exit_code http_code
    output_file="$(mktemp "${RESULT_DIR}/.candidate-origin-probe.XXXXXX")"
    set +e
    if [ -n "$header_value" ]; then
        http_code="$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
            --connect-timeout 10 --max-time 20 --resolve "${hostname}:443:${target_ip}" \
            --header "X-Neryth-Origin-Attestation: ${header_value}" \
            "https://${hostname}/api/v1/health" 2>"$output_file")"
        exit_code=$?
    else
        http_code="$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
            --connect-timeout 10 --max-time 20 --resolve "${hostname}:443:${target_ip}" \
            "https://${hostname}/api/v1/health" 2>"$output_file")"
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
        "https://${hostname}/api/v1/health")"; then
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
    remote_candidate_access revoke >/dev/null || return 1
    CANDIDATE_EXCEPTION_INSTALLED=false
    direct_origin_must_abort || return 1
    direct_origin_must_abort 'invalid-candidate-attestation' || return 1
    cloudflare_health_must_pass || return 1
    revoked_at="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
    staging="$(mktemp "${RESULT_DIR}/.candidate-revocation.XXXXXX")"
    jq -n --arg sha "$EXPECTED_SHA" --arg ip "$target_ip" --arg hostname "$hostname" \
        --arg sshAlias "$ssh_alias" --arg repoPath "$repo_path" --arg revokedAt "$revoked_at" \
        --arg runResult "$run_result" --arg candidateCoreSha256 "$core_sha" \
        --argjson recoveryKeyRevocation "$RECOVERY_KEY_SAMPLE" \
        --argjson images "$(jq -c '.images' "$MANIFEST_PATH")" '
      {schemaVersion:1, kind:"server-switch-candidate-origin-revocation", expectedSha:$sha,
       target:{ip:$ip,hostname:$hostname,sshAlias:$sshAlias,repoPath:$repoPath}, images:$images,
       revokedAt:$revokedAt, runResult:$runResult,
       candidateCoreSha256:(if $candidateCoreSha256 == "" then null else $candidateCoreSha256 end),
       runtime:{frontendRecreated:true,envKeysAbsent:true,sourceCidr:"127.0.0.1/32",attestation:"disabled"},
       negativeProbes:{noHeader:"CONNECTION_ABORTED",wrongHeader:"CONNECTION_ABORTED"},
       cloudflareHealth:{status:200,server:"cloudflare",cfRayPresent:true}, secretTransferRemoved:true,
       recoveryKeyRevocation:$recoveryKeyRevocation}
    ' > "$staging"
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
install_candidate_exception

sample_resources() {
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
jq --argjson recoveryKeyRevocation "$RECOVERY_KEY_SAMPLE" '. + {recoveryKeyRevocation:$recoveryKeyRevocation}' \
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
