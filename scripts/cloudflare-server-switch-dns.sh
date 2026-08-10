#!/usr/bin/env bash
# Fail-closed Cloudflare origin CAS for the four fixed Neryth proxied A records.

set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
VERIFY_CANDIDATE="${SCRIPT_DIR}/verify-server-switch-candidate-receipt.sh"
ZONE_NAME="neryth.com"
SOURCE_IP="86.105.4.3"
APPROVAL_TTL_SECONDS=900
MODE=""
DIRECTION=""
EXPECTED_SHA=""
TARGET_IP=""
TOKEN_ENV_FILE=""
INVENTORY=""
RECEIPT=""
APPROVAL_TOKEN=""
CANDIDATE_RECEIPT=""
CANDIDATE_SIGNATURE=""
CANDIDATE_REVOCATION_EVIDENCE=""
CANDIDATE_REVOCATION_SIGNATURE=""
TARGET_BLOCKED_ATTESTATION=""
TARGET_BLOCKED_SIGNATURE=""
AUTH_FILE=""
TEMP_FILES=()

fail() { printf 'ERROR: %s\n' "$1" >&2; exit 1; }
usage() {
    cat <<'USAGE'
Usage: cloudflare-server-switch-dns.sh (--dry-run|--apply) --direction cutover|rollback
  --expected-sha <40hex> --target-ip <ipv4> --token-env-file <absolute-owner-only-env>
  --inventory <absolute-owner-only-json> --receipt <absolute-owner-only-json>
  [--candidate-receipt <absolute-json> --candidate-signature <absolute-asc>
   --candidate-revocation-evidence <absolute-json> --candidate-revocation-signature <absolute-asc>]
  [--target-blocked-attestation <absolute-json> --target-blocked-signature <absolute-asc>]
  [--approval-token <64hex>]

Cutover requires the two candidate artifacts. Dry-run creates an immutable inventory and a
15-minute action token. Apply performs exact per-record CAS, complete read-back, authoritative and
public DNS verification, then writes an unsigned canonical receipt plus its .sha256 sibling. Sign
the receipt only on the trusted RELEASE_EVIDENCE workstation; this script never needs that private key.
USAGE
}
cleanup() {
    local file
    for file in ${TEMP_FILES[@]+"${TEMP_FILES[@]}"}; do rm -f -- "$file"; done
    [ -z "$AUTH_FILE" ] || rm -f -- "$AUTH_FILE"
}
trap cleanup EXIT HUP INT TERM

while [ "$#" -gt 0 ]; do
    case "$1" in
        --dry-run|--apply)
            [ -z "$MODE" ] || fail 'Choose exactly one of --dry-run or --apply.'
            MODE="${1#--}"
            shift
            ;;
        --direction|--expected-sha|--target-ip|--token-env-file|--inventory|--receipt|--approval-token|--candidate-receipt|--candidate-signature|--candidate-revocation-evidence|--candidate-revocation-signature|--target-blocked-attestation|--target-blocked-signature)
            [ "$#" -ge 2 ] || fail "$1 requires a value."
            case "$1" in
                --direction) DIRECTION="$2" ;;
                --expected-sha) EXPECTED_SHA="$2" ;;
                --target-ip) TARGET_IP="$2" ;;
                --token-env-file) TOKEN_ENV_FILE="$2" ;;
                --inventory) INVENTORY="$2" ;;
                --receipt) RECEIPT="$2" ;;
                --approval-token) APPROVAL_TOKEN="$2" ;;
                --candidate-receipt) CANDIDATE_RECEIPT="$2" ;;
                --candidate-signature) CANDIDATE_SIGNATURE="$2" ;;
                --candidate-revocation-evidence) CANDIDATE_REVOCATION_EVIDENCE="$2" ;;
                --candidate-revocation-signature) CANDIDATE_REVOCATION_SIGNATURE="$2" ;;
                --target-blocked-attestation) TARGET_BLOCKED_ATTESTATION="$2" ;;
                --target-blocked-signature) TARGET_BLOCKED_SIGNATURE="$2" ;;
            esac
            shift 2
            ;;
        -h|--help) usage; exit 0 ;;
        *) fail "Unknown argument: $1" ;;
    esac
done

[ -n "$MODE" ] || fail 'Choose exactly one of --dry-run or --apply.'
case "$DIRECTION" in cutover|rollback) ;; *) fail '--direction must be cutover or rollback.' ;; esac
[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || fail 'Expected SHA must be lowercase 40-hex.'
node -e '
  const net = require("node:net");
  const value = process.argv[1];
  process.exit(net.isIPv4(value) && value.split(".").every((part) => String(Number(part)) === part) ? 0 : 1);
' "$TARGET_IP" || fail 'Target IP must be canonical IPv4.'
[ "$TARGET_IP" != "$SOURCE_IP" ] || fail 'Target IP must differ from the fixed source IP.'
for path in "$TOKEN_ENV_FILE" "$INVENTORY" "$RECEIPT"; do [[ "$path" == /* ]] || fail 'All file paths must be absolute.'; done
[ "$RECEIPT" != "$INVENTORY" ] || fail 'Inventory and receipt paths must differ.'
[ "$MODE" = apply ] || [ -z "$APPROVAL_TOKEN" ] || fail '--approval-token is valid only with --apply.'
if [ "$DIRECTION" = cutover ]; then
    [ -n "$CANDIDATE_RECEIPT" ] && [ -n "$CANDIDATE_SIGNATURE" ] && [ -n "$CANDIDATE_REVOCATION_EVIDENCE" ] &&
        [ -n "$CANDIDATE_REVOCATION_SIGNATURE" ] ||
        fail 'Cutover inventory must bind both signed candidate and origin-revocation artifacts.'
    [ -z "$TARGET_BLOCKED_ATTESTATION$TARGET_BLOCKED_SIGNATURE" ] ||
        fail 'Target-blocked attestation arguments are valid only for rollback direction.'
else
    [ -z "$CANDIDATE_RECEIPT$CANDIDATE_SIGNATURE$CANDIDATE_REVOCATION_EVIDENCE$CANDIDATE_REVOCATION_SIGNATURE" ] ||
        fail 'Candidate artifacts are valid only for cutover direction.'
    [ -n "$TARGET_BLOCKED_ATTESTATION" ] && [ -n "$TARGET_BLOCKED_SIGNATURE" ] ||
        fail 'Rollback requires a fresh signed target-blocked attestation.'
fi
for command_name in curl jq node openssl sha256sum dig stat mktemp realpath gpg ssh; do
    command -v "$command_name" >/dev/null 2>&1 || fail "Required command is unavailable: ${command_name}."
done

require_private_file() {
    local path="$1" mode owner canonical
    [ -f "$path" ] && [ ! -L "$path" ] && [ -s "$path" ] || fail 'Private artifact must be a non-empty regular non-symlink file.'
    canonical="$(realpath "$path")" || fail 'Private artifact path cannot be canonicalized.'
    [ "$canonical" = "$path" ] || fail 'Private artifact path must already be canonical.'
    mode="$(stat -c '%a' "$path" 2>/dev/null || stat -f '%Lp' "$path")"
    owner="$(stat -c '%u' "$path" 2>/dev/null || stat -f '%u' "$path")"
    [ "$owner" = "$(id -u)" ] && [ $((8#$mode & 077)) -eq 0 ] || fail 'Private artifact must be current-user-owned and owner-only.'
}

require_private_parent() {
    local path="$1" parent mode owner
    parent="$(dirname "$path")"
    [ -d "$parent" ] && [ ! -L "$parent" ] || fail 'Artifact parent must be a real directory.'
    mode="$(stat -c '%a' "$parent" 2>/dev/null || stat -f '%Lp' "$parent")"
    owner="$(stat -c '%u' "$parent" 2>/dev/null || stat -f '%u' "$parent")"
    [ "$owner" = "$(id -u)" ] && [ $((8#$mode & 077)) -eq 0 ] || fail 'Artifact parent must be current-user-owned and owner-only.'
}

require_private_file "$TOKEN_ENV_FILE"
for output in "$INVENTORY" "$RECEIPT"; do require_private_parent "$output"; done
if [ "$DIRECTION" = cutover ]; then
    require_private_file "$CANDIDATE_RECEIPT"
    require_private_file "$CANDIDATE_SIGNATURE"
    require_private_file "$CANDIDATE_REVOCATION_EVIDENCE"
    require_private_file "$CANDIDATE_REVOCATION_SIGNATURE"
    [ "$CANDIDATE_SIGNATURE" = "${CANDIDATE_RECEIPT}.asc" ] || fail 'Candidate signature must be its detached sibling.'
    [ "$CANDIDATE_REVOCATION_SIGNATURE" = "${CANDIDATE_REVOCATION_EVIDENCE}.asc" ] ||
        fail 'Candidate revocation signature must be its detached sibling.'
    [ -x "$VERIFY_CANDIDATE" ] || fail 'Candidate receipt verifier is unavailable.'
    "$VERIFY_CANDIDATE" --expected-sha "$EXPECTED_SHA" --target-ip "$TARGET_IP" \
        --receipt "$CANDIDATE_RECEIPT" --signature "$CANDIDATE_SIGNATURE" \
        --revocation-evidence "$CANDIDATE_REVOCATION_EVIDENCE" \
        --revocation-signature "$CANDIDATE_REVOCATION_SIGNATURE" \
        --commissioning-evidence-dir "$(dirname "$CANDIDATE_RECEIPT")" >/dev/null ||
        fail 'Signed candidate, current origin revocation or recovery-key readback is invalid.'
else
    require_private_file "$TARGET_BLOCKED_ATTESTATION"
    require_private_file "$TARGET_BLOCKED_SIGNATURE"
    [ "$TARGET_BLOCKED_SIGNATURE" = "${TARGET_BLOCKED_ATTESTATION}.asc" ] ||
        fail 'Target-blocked signature must be its detached sibling.'
fi

verify_target_blocked_attestation() {
    local fingerprint status count actual observed_epoch now ssh_alias ssh_host repo_path machine_id_sha
    fingerprint="$(printf '%s' "${RELEASE_EVIDENCE_SIGNING_FINGERPRINT:-}" | tr '[:lower:]' '[:upper:]')"
    [[ "$fingerprint" =~ ^[0-9A-F]{40}$ ]] || fail 'Rollback requires the pinned RELEASE_EVIDENCE fingerprint.'
    status="$(gpg --batch --status-fd 1 --verify "$TARGET_BLOCKED_SIGNATURE" "$TARGET_BLOCKED_ATTESTATION" 2>/dev/null)" ||
        fail 'Target-blocked detached signature verification failed.'
    count="$(awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" {n++} END {print n+0}' <<< "$status")"
    actual="$(awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" {print toupper($3)}' <<< "$status")"
    [ "$count" -eq 1 ] && [ "$actual" = "$fingerprint" ] || fail 'Target-blocked signature signer mismatch.'
    jq -e --arg sha "$EXPECTED_SHA" --arg ip "$TARGET_IP" '
      type == "object"
      and keys == ["candidateOriginRevoked","images","kind","observedAt","result","rollbackReservation","schemaVersion","target","targetWriteBoundary","writeBoundaryMarkerAbsent","writeMode"]
      and .schemaVersion == 1 and .kind == "server-switch-target-blocked-attestation" and .result == "PASS"
      and .target.ip == $ip and .target.expectedSha == $sha and .target.repoPath == "/home/nerythdeploy/neryth"
      and (.target.sshAlias | test("^[A-Za-z0-9._-]+$"))
      and (.target.hostname | test("^[a-z0-9.-]+$")) and (.target.machineIdSha256 | test("^[a-f0-9]{64}$"))
      and .writeMode == "blocked" and .targetWriteBoundary == "not-crossed"
      and .writeBoundaryMarkerAbsent == true and .candidateOriginRevoked == true
      and .rollbackReservation.path == "/home/nerythdeploy/.local/state/neryth/server-switch-prewrite-rollback-reservation.json"
      and (.rollbackReservation.nonce | test("^[a-f0-9]{64}$"))
      and (.rollbackReservation.sha256 | test("^[a-f0-9]{64}$"))
      and ((.rollbackReservation.reservedAt | fromdateiso8601) <= (.observedAt | fromdateiso8601))
      and (.rollbackReservation.targetHostIdentitySha256 | test("^[a-f0-9]{64}$"))
      and (.images | keys == ["backend","frontend","worker"] and all(.[]; test("^sha256:[a-f0-9]{64}$")))
    ' "$TARGET_BLOCKED_ATTESTATION" >/dev/null || fail 'Target-blocked attestation schema, SHA, IP or boundary is invalid.'
    observed_epoch="$(jq -er '.observedAt | fromdateiso8601' "$TARGET_BLOCKED_ATTESTATION")" ||
        fail 'Target-blocked attestation timestamp is invalid.'
    now="$(date -u +%s)"
    [ "$observed_epoch" -le "$now" ] && [ "$((now - observed_epoch))" -le 900 ] ||
        fail 'Target-blocked attestation is stale or future-dated.'
    ssh_alias="$(jq -er '.target.sshAlias' "$TARGET_BLOCKED_ATTESTATION")"
    repo_path="$(jq -er '.target.repoPath' "$TARGET_BLOCKED_ATTESTATION")"
    machine_id_sha="$(jq -er '.target.machineIdSha256' "$TARGET_BLOCKED_ATTESTATION")"
    ssh_host="$(ssh -G "$ssh_alias" 2>/dev/null | awk '$1 == "hostname" {print $2; exit}')"
    [ "$ssh_host" = "$TARGET_IP" ] || fail 'Target-blocked SSH alias no longer resolves to the exact target IP.'
    ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$ssh_alias" bash -s -- \
        "$repo_path" "$EXPECTED_SHA" "$machine_id_sha" \
        "$(jq -er '.images.backend' "$TARGET_BLOCKED_ATTESTATION")" \
        "$(jq -er '.images.frontend' "$TARGET_BLOCKED_ATTESTATION")" \
        "$(jq -er '.images.worker' "$TARGET_BLOCKED_ATTESTATION")" \
        "$(jq -er '.target.hostname' "$TARGET_BLOCKED_ATTESTATION")" \
        "$(jq -er '.rollbackReservation.path' "$TARGET_BLOCKED_ATTESTATION")" \
        "$(jq -er '.rollbackReservation.nonce' "$TARGET_BLOCKED_ATTESTATION")" \
        "$(jq -er '.rollbackReservation.sha256' "$TARGET_BLOCKED_ATTESTATION")" \
        "$(jq -er '.rollbackReservation.reservedAt' "$TARGET_BLOCKED_ATTESTATION")" \
        "$(jq -er '.rollbackReservation.targetHostIdentitySha256' "$TARGET_BLOCKED_ATTESTATION")" \
        "$TARGET_IP" <<'REMOTE_TARGET_BLOCKED_READBACK'
set -euo pipefail
project_dir="$1"; expected_sha="$2"; expected_machine_sha="$3"
expected_backend="$4"; expected_frontend="$5"; expected_worker="$6"
expected_hostname="$7"; expected_reservation_path="$8"; expected_reservation_nonce="$9"
expected_reservation_sha="${10}"; expected_reserved_at="${11}"; expected_host_identity="${12}"
expected_target_ip="${13}"
state_dir="${HOME}/.local/state/neryth"
env_file="${project_dir}/.env"
compose_file="${project_dir}/docker-compose.prod.yml"
marker="${state_dir}/server-switch-write-boundary-crossed.json"
reservation="${state_dir}/server-switch-prewrite-rollback-reservation.json"
manifest="${state_dir}/release-image-digests.json"
deployed="${state_dir}/deployed-sha"
fail() { printf 'ERROR: target rollback readback %s\n' "$1" >&2; exit 1; }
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
[ "$project_dir" = '/home/nerythdeploy/neryth' ]
exec 9>"/tmp/neryth-deploy.lock"
flock -n 9
[ ! -e "$marker" ] && [ ! -L "$marker" ]
[ "$expected_reservation_path" = "$reservation" ]
[ -f "$reservation" ] && [ ! -L "$reservation" ] && [ -s "$reservation" ]
[ "$(stat -c '%u' "$reservation")" = "$(id -u)" ] && [ "$(stat -c '%a' "$reservation")" = 400 ]
[ "$(sha256sum "$reservation" | awk '{print tolower($1)}')" = "$expected_reservation_sha" ]
hostname_value="$(hostname -f 2>/dev/null || hostname)"
hostname_value="$(printf '%s' "$hostname_value" | tr '[:upper:]' '[:lower:]')"
[ "$hostname_value" = "$expected_hostname" ]
machine_id="$(tr -d '[:space:]' < /etc/machine-id | tr '[:upper:]' '[:lower:]')"
host_identity="$(printf '%s\n%s\n%s\n' "$machine_id" "$hostname_value" "$expected_sha" | sha256sum | awk '{print tolower($1)}')"
[ "$host_identity" = "$expected_host_identity" ]
jq -e --arg sha "$expected_sha" --arg ip "$expected_target_ip" --arg hostIdentity "$expected_host_identity" \
  --arg repoPath "$project_dir" --arg nonce "$expected_reservation_nonce" --arg reservedAt "$expected_reserved_at" '
  type == "object"
  and keys == ["kind","nonce","repoPath","reservedAt","schemaVersion","status","targetHostIdentitySha256","targetIp","targetReleaseSha"]
  and .schemaVersion == 1 and .kind == "server-switch-prewrite-rollback-reservation" and .status == "reserved"
  and .targetReleaseSha == $sha and .targetIp == $ip and .targetHostIdentitySha256 == $hostIdentity
  and .repoPath == $repoPath and .nonce == $nonce and .reservedAt == $reservedAt
' "$reservation" >/dev/null
for artifact in "$env_file" "$manifest" "$deployed"; do
  [ -f "$artifact" ] && [ ! -L "$artifact" ] && [ "$(stat -c '%u' "$artifact")" = "$(id -u)" ] && [ "$(stat -c '%a' "$artifact")" = 600 ]
done
[ "$(sha256sum /etc/machine-id | awk '{print tolower($1)}')" = "$expected_machine_sha" ]
[ "$(tr -d '[:space:]' < "$deployed")" = "$expected_sha" ]
[ "$(grep -Ec '^CUTOVER_WRITE_MODE=blocked$' "$env_file" || true)" -eq 1 ]
[ "$(grep -Ec '^CUTOVER_WRITE_MODE=' "$env_file" || true)" -eq 1 ]
[ "$(grep -Ec '^SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=' "$env_file" || true)" -eq 0 ]
[ "$(grep -Ec '^SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=' "$env_file" || true)" -eq 0 ]
cd "$project_dir"
[ "$(git rev-parse HEAD)" = "$expected_sha" ]
[ -z "$(git status --porcelain --untracked-files=no)" ]
jq -e --arg sha "$expected_sha" --arg backend "$expected_backend" --arg frontend "$expected_frontend" --arg worker "$expected_worker" '
  .version == 1 and .sha == $sha and .images == {backend:$backend,frontend:$frontend,worker:$worker}
' "$manifest" >/dev/null
for service in backend worker; do
  docker compose -f "$compose_file" exec -T "$service" node -e 'process.exit(process.env.CUTOVER_WRITE_MODE === "blocked" ? 0 : 1)'
done
for service in backend frontend worker; do
  id="$(docker compose -f "$compose_file" ps -q "$service")"; [ -n "$id" ]
  case "$service" in backend) expected="$expected_backend" ;; frontend) expected="$expected_frontend" ;; worker) expected="$expected_worker" ;; esac
  [ "$(docker inspect --format '{{.Image}}' "$id")" = "$expected" ]
done
frontend_id="$(docker compose -f "$compose_file" ps -q frontend)"
runtime_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$frontend_id")"
grep -Fxq 'SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=127.0.0.1/32' <<< "$runtime_env"
grep -Fxq 'SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=neryth-candidate-origin-access-disabled' <<< "$runtime_env"
[ ! -e "$marker" ] && [ ! -L "$marker" ]
REMOTE_TARGET_BLOCKED_READBACK
}

if [ "$DIRECTION" = rollback ]; then
    verify_target_blocked_attestation || fail 'Current target is not eligible for pre-write DNS rollback.'
fi
[ "$(grep -Ec '^DNS_API_TOKEN=' "$TOKEN_ENV_FILE" || true)" -eq 1 ] || fail 'Duplicate or malformed DNS_API_TOKEN entry.'
dns_api_token="$(sed -n 's/^DNS_API_TOKEN=//p' "$TOKEN_ENV_FILE")"
[[ "$dns_api_token" =~ ^[A-Za-z0-9_-]+$ ]] && [ "${#dns_api_token}" -ge 20 ] && [ "${#dns_api_token}" -le 256 ] ||
    fail 'Token env file must contain exactly one plain canonical DNS_API_TOKEN entry.'
AUTH_FILE="$(mktemp "$(dirname "$INVENTORY")/.cloudflare-auth.XXXXXX")"
printf 'Authorization: Bearer %s\n' "$dns_api_token" > "$AUTH_FILE"
chmod 600 "$AUTH_FILE"
unset dns_api_token

api_call() {
    local method="$1" endpoint="$2" data_file="${3:-}" response
    response="$(mktemp "$(dirname "$INVENTORY")/.cloudflare-response.XXXXXX")"
    if [ -n "$data_file" ]; then
        curl --fail-with-body --silent --show-error --request "$method" \
            --connect-timeout 10 --max-time 30 \
            --header "@$AUTH_FILE" --header 'Content-Type: application/json' \
            --data-binary "@$data_file" "https://api.cloudflare.com/client/v4${endpoint}" > "$response" ||
            { rm -f -- "$response"; fail 'Cloudflare API request failed.'; }
    else
        curl --fail-with-body --silent --show-error --request "$method" \
            --connect-timeout 10 --max-time 30 \
            --header "@$AUTH_FILE" "https://api.cloudflare.com/client/v4${endpoint}" > "$response" ||
            { rm -f -- "$response"; fail 'Cloudflare API request failed.'; }
    fi
    jq -e '.success == true and (.errors | length == 0)' "$response" >/dev/null ||
        { rm -f -- "$response"; fail 'Cloudflare API returned an unsuccessful response.'; }
    cat "$response"
    rm -f -- "$response"
}

api_call GET '/user/tokens/verify' >/dev/null
zone_response="$(api_call GET "/zones?name=${ZONE_NAME}&status=active&per_page=2")"
zone_id="$(jq -er --arg zone "$ZONE_NAME" '.result | select(length == 1) | .[0] | select(.name == $zone and .status == "active") | .id | select(test("^[a-f0-9]{32}$"))' <<< "$zone_response")" ||
    fail 'Cloudflare zone lookup did not resolve one exact active zone.'

expected_records_json='[
  {"id":"216c5c628b29b8958d7de3db35a6b704","name":"admin.neryth.com"},
  {"id":"ed475d224790ff3232f91e9dddef8608","name":"app.neryth.com"},
  {"id":"ce7f1e4a8a5928ec6ecf57e87776648d","name":"neryth.com"},
  {"id":"b7c987cd3a56113ffceb8051e3f78ac2","name":"www.neryth.com"}
]'

fetch_records() {
    api_call GET "/zones/${zone_id}/dns_records?type=A&per_page=100" |
        jq -cS '.result | sort_by(.name) | map({id,name,type,content,proxied,ttl})'
}

validate_records() {
    local records="$1" expected_content="$2"
    jq -e --arg content "$expected_content" --argjson expected "$expected_records_json" '
      length == 4
      and map({id,name}) == ($expected | sort_by(.name))
      and all(.[]; .type == "A" and .content == $content and .proxied == true and .ttl == 1)
    ' <<< "$records" >/dev/null
}

if [ "$DIRECTION" = cutover ]; then
    expected_from="$SOURCE_IP"
    expected_to="$TARGET_IP"
else
    expected_from="$TARGET_IP"
    expected_to="$SOURCE_IP"
fi
candidate_receipt_sha256=''
candidate_signature_sha256=''
candidate_revocation_sha256=''
candidate_revocation_signature_sha256=''
recovery_key_receipt_sha256=''
recovery_key_digest_sha256=''
target_blocked_attestation_sha256=''
target_blocked_signature_sha256=''
target_blocked_observed_at=''
target_blocked_reservation_json='{"path":"","nonce":"","sha256":"","reservedAt":"","targetHostIdentitySha256":""}'
if [ "$DIRECTION" = cutover ]; then
    candidate_receipt_sha256="$(sha256sum "$CANDIDATE_RECEIPT" | awk '{print tolower($1)}')"
    candidate_signature_sha256="$(sha256sum "$CANDIDATE_SIGNATURE" | awk '{print tolower($1)}')"
    candidate_revocation_sha256="$(sha256sum "$CANDIDATE_REVOCATION_EVIDENCE" | awk '{print tolower($1)}')"
    candidate_revocation_signature_sha256="$(sha256sum "$CANDIDATE_REVOCATION_SIGNATURE" | awk '{print tolower($1)}')"
    recovery_key_receipt_sha256="$(jq -er '.recoveryKeyRevocation.receiptSha256 | select(test("^[a-f0-9]{64}$"))' "$CANDIDATE_RECEIPT")"
    recovery_key_digest_sha256="$(jq -er '.recoveryKeyRevocation.digestSha256 | select(test("^[a-f0-9]{64}$"))' "$CANDIDATE_RECEIPT")"
else
    target_blocked_attestation_sha256="$(sha256sum "$TARGET_BLOCKED_ATTESTATION" | awk '{print tolower($1)}')"
    target_blocked_signature_sha256="$(sha256sum "$TARGET_BLOCKED_SIGNATURE" | awk '{print tolower($1)}')"
    target_blocked_observed_at="$(jq -er '.observedAt' "$TARGET_BLOCKED_ATTESTATION")"
    target_blocked_reservation_json="$(jq -cS '.rollbackReservation' "$TARGET_BLOCKED_ATTESTATION")"
fi

approval_file="$(dirname "$INVENTORY")/.cloudflare-dns-${DIRECTION}-${EXPECTED_SHA}-approval.json"
[ ! -L "$approval_file" ] || fail 'Approval path must not be a symlink.'

if [ "$MODE" = dry-run ]; then
    [ ! -e "$INVENTORY" ] || fail 'Inventory already exists; refusing to overwrite it.'
    [ ! -e "$RECEIPT" ] && [ ! -e "${RECEIPT}.sha256" ] || fail 'Receipt output already exists.'
    live_records="$(fetch_records)"
    validate_records "$live_records" "$expected_from" || fail 'Live A-record inventory does not match the exact four-record CAS precondition.'
    created_at="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
    inventory_staging="$(mktemp "$(dirname "$INVENTORY")/.cloudflare-inventory.XXXXXX")"
    TEMP_FILES+=("$inventory_staging")
    jq -n --arg sha "$EXPECTED_SHA" --arg direction "$DIRECTION" --arg zone "$ZONE_NAME" \
        --arg zoneId "$zone_id" --arg sourceIp "$SOURCE_IP" --arg targetIp "$TARGET_IP" \
        --arg expectedFrom "$expected_from" --arg expectedTo "$expected_to" --arg createdAt "$created_at" \
        --arg candidateReceiptSha "$candidate_receipt_sha256" --arg candidateSignatureSha "$candidate_signature_sha256" \
        --arg candidateRevocationSha "$candidate_revocation_sha256" --arg candidateRevocationSignatureSha "$candidate_revocation_signature_sha256" \
        --arg recoveryKeyReceiptSha "$recovery_key_receipt_sha256" --arg recoveryKeyDigestSha "$recovery_key_digest_sha256" \
        --arg targetBlockedAttestationSha "$target_blocked_attestation_sha256" \
        --arg targetBlockedSignatureSha "$target_blocked_signature_sha256" --arg targetBlockedObservedAt "$target_blocked_observed_at" \
        --argjson targetBlockedReservation "$target_blocked_reservation_json" --argjson records "$live_records" '
      {schemaVersion:1,kind:"cloudflare-server-switch-dns-inventory",expectedSha:$sha,direction:$direction,
       zone:{id:$zoneId,name:$zone},sourceIp:$sourceIp,targetIp:$targetIp,expectedFrom:$expectedFrom,expectedTo:$expectedTo,
       createdAt:$createdAt,records:$records,
       candidateBindings:{receiptSha256:$candidateReceiptSha,signatureSha256:$candidateSignatureSha,
         revocationEvidenceSha256:$candidateRevocationSha,revocationSignatureSha256:$candidateRevocationSignatureSha,
         recoveryKeyReceiptSha256:$recoveryKeyReceiptSha,recoveryKeyDigestSha256:$recoveryKeyDigestSha},
       targetBlockedBindings:{attestationSha256:$targetBlockedAttestationSha,signatureSha256:$targetBlockedSignatureSha,
         observedAt:$targetBlockedObservedAt,rollbackReservation:$targetBlockedReservation}}
    ' > "$inventory_staging"
    chmod 600 "$inventory_staging"
    mv -- "$inventory_staging" "$INVENTORY"
    inventory_sha256="$(sha256sum "$INVENTORY" | awk '{print tolower($1)}')"
    action_token="$(openssl rand -hex 32)"
    issued_at="$(date -u '+%s')"
    approval_staging="$(mktemp "$(dirname "$INVENTORY")/.cloudflare-approval.XXXXXX")"
    TEMP_FILES+=("$approval_staging")
    jq -n --arg token "$action_token" --arg sha "$EXPECTED_SHA" --arg direction "$DIRECTION" \
        --arg targetIp "$TARGET_IP" --arg inventorySha "$inventory_sha256" \
        --argjson issuedAt "$issued_at" --argjson expiresAt "$((issued_at + APPROVAL_TTL_SECONDS))" '
      {version:1,token:$token,expectedSha:$sha,direction:$direction,targetIp:$targetIp,
       inventorySha256:$inventorySha,issuedAtEpoch:$issuedAt,expiresAtEpoch:$expiresAt}
    ' > "$approval_staging"
    chmod 600 "$approval_staging"
    mv -- "$approval_staging" "$approval_file"
    printf 'CLOUDFLARE_DNS_DRY_RUN direction=%s release=%s from=%s to=%s result=PASS\n' "$DIRECTION" "$EXPECTED_SHA" "$expected_from" "$expected_to"
    printf 'APPROVAL_TOKEN=%s\n' "$action_token"
    exit 0
fi

[[ "$APPROVAL_TOKEN" =~ ^[0-9a-f]{64}$ ]] || fail 'Apply requires the 64-hex token from a fresh dry-run.'
require_private_file "$INVENTORY"
require_private_file "$approval_file"
[ ! -e "$RECEIPT" ] && [ ! -e "${RECEIPT}.sha256" ] || fail 'Receipt output already exists.'
inventory_sha256="$(sha256sum "$INVENTORY" | awk '{print tolower($1)}')"
now_epoch="$(date -u '+%s')"
jq -e --arg token "$APPROVAL_TOKEN" --arg sha "$EXPECTED_SHA" --arg direction "$DIRECTION" \
    --arg targetIp "$TARGET_IP" --arg inventorySha "$inventory_sha256" --argjson now "$now_epoch" \
    --argjson ttl "$APPROVAL_TTL_SECONDS" '
  type == "object" and keys == ["direction","expectedSha","expiresAtEpoch","inventorySha256","issuedAtEpoch","targetIp","token","version"]
  and .version == 1 and .token == $token and .expectedSha == $sha and .direction == $direction
  and .targetIp == $targetIp and .inventorySha256 == $inventorySha
  and .expiresAtEpoch == (.issuedAtEpoch + $ttl) and .issuedAtEpoch <= $now and $now <= .expiresAtEpoch
' "$approval_file" >/dev/null || fail 'Action approval does not match the fresh exact DNS inventory.'
jq -e --arg sha "$EXPECTED_SHA" --arg direction "$DIRECTION" --arg zone "$ZONE_NAME" --arg zoneId "$zone_id" \
    --arg sourceIp "$SOURCE_IP" --arg targetIp "$TARGET_IP" --arg expectedFrom "$expected_from" --arg expectedTo "$expected_to" \
    --arg receiptSha "$candidate_receipt_sha256" --arg signatureSha "$candidate_signature_sha256" \
    --arg revocationSha "$candidate_revocation_sha256" --arg revocationSignatureSha "$candidate_revocation_signature_sha256" \
    --arg recoveryKeyReceiptSha "$recovery_key_receipt_sha256" --arg recoveryKeyDigestSha "$recovery_key_digest_sha256" \
    --arg targetBlockedAttestationSha "$target_blocked_attestation_sha256" \
    --arg targetBlockedSignatureSha "$target_blocked_signature_sha256" --arg targetBlockedObservedAt "$target_blocked_observed_at" \
    --argjson targetBlockedReservation "$target_blocked_reservation_json" --argjson expected "$expected_records_json" '
  .schemaVersion == 1 and .kind == "cloudflare-server-switch-dns-inventory"
  and .expectedSha == $sha and .direction == $direction and .zone == {id:$zoneId,name:$zone}
  and .sourceIp == $sourceIp and .targetIp == $targetIp and .expectedFrom == $expectedFrom and .expectedTo == $expectedTo
  and (.records | length == 4 and map({id,name}) == ($expected | sort_by(.name))
       and all(.[]; .type == "A" and .content == $expectedFrom and .proxied == true and .ttl == 1))
  and .candidateBindings == {receiptSha256:$receiptSha,signatureSha256:$signatureSha,
    revocationEvidenceSha256:$revocationSha,revocationSignatureSha256:$revocationSignatureSha,
    recoveryKeyReceiptSha256:$recoveryKeyReceiptSha,recoveryKeyDigestSha256:$recoveryKeyDigestSha}
  and .targetBlockedBindings == {attestationSha256:$targetBlockedAttestationSha,
    signatureSha256:$targetBlockedSignatureSha,observedAt:$targetBlockedObservedAt,
    rollbackReservation:$targetBlockedReservation}
' "$INVENTORY" >/dev/null || fail 'Inventory schema or exact binding is invalid.'
live_records="$(fetch_records)"
[ "$live_records" = "$(jq -cS '.records' "$INVENTORY")" ] || fail 'Live DNS changed after dry-run; CAS refused.'

put_record() {
    local id="$1" name="$2" content="$3" body response
    body="$(mktemp "$(dirname "$INVENTORY")/.cloudflare-put.XXXXXX")"
    TEMP_FILES+=("$body")
    jq -n --arg name "$name" --arg content "$content" '{type:"A",name:$name,content:$content,proxied:true,ttl:1}' > "$body"
    response="$(api_call PUT "/zones/${zone_id}/dns_records/${id}" "$body")"
    jq -e --arg id "$id" --arg name "$name" --arg content "$content" '
      .result == {id:$id,name:$name,type:"A",content:$content,proxied:true,ttl:1,
        proxiable:.result.proxiable,meta:.result.meta,comment:.result.comment,tags:.result.tags,
        created_on:.result.created_on,modified_on:.result.modified_on,settings:.result.settings}
      or (.result.id == $id and .result.name == $name and .result.type == "A" and .result.content == $content
          and .result.proxied == true and .result.ttl == 1)
    ' <<< "$response" >/dev/null
}

record_state() {
    local id="$1"
    api_call GET "/zones/${zone_id}/dns_records/${id}" | jq -cS '.result | {id,name,type,content,proxied,ttl}'
}

restore_snapshot() {
    local row id name current
    while IFS= read -r row; do
        id="$(jq -r '.id' <<< "$row")"
        name="$(jq -r '.name' <<< "$row")"
        current="$(record_state "$id")"
        if jq -e --arg from "$expected_from" '.content == $from and .proxied == true and .ttl == 1' <<< "$current" >/dev/null; then
            continue
        fi
        jq -e --arg to "$expected_to" '.content == $to and .proxied == true and .ttl == 1' <<< "$current" >/dev/null || return 1
        put_record "$id" "$name" "$expected_from" || return 1
    done < <(jq -c '.records[]' "$INVENTORY")
    validate_records "$(fetch_records)" "$expected_from"
}

mutation_failed=false
while IFS= read -r row; do
    id="$(jq -r '.id' <<< "$row")"
    name="$(jq -r '.name' <<< "$row")"
    current="$(record_state "$id")"
    if ! jq -e --arg id "$id" --arg name "$name" --arg from "$expected_from" '
        .id == $id and .name == $name and .type == "A" and .content == $from and .proxied == true and .ttl == 1
      ' <<< "$current" >/dev/null; then
        mutation_failed=true
        break
    fi
    if ! put_record "$id" "$name" "$expected_to"; then
        mutation_failed=true
        break
    fi
done < <(jq -c '.records[]' "$INVENTORY")
if [ "$mutation_failed" = true ]; then
    restore_snapshot || fail 'DNS mutation failed and exact snapshot rollback could not be proven; keep writes blocked.'
    fail 'DNS mutation failed; every changed record was restored to the approved snapshot.'
fi
after_records="$(fetch_records)"
if ! validate_records "$after_records" "$expected_to"; then
    restore_snapshot || fail 'DNS read-back failed and exact snapshot rollback could not be proven; keep writes blocked.'
    fail 'DNS read-back failed; every changed record was restored to the approved snapshot.'
fi

nameservers_json="$(dig +time=3 +tries=2 +short NS "$ZONE_NAME" | tr '[:upper:]' '[:lower:]' | sed 's/\.$//' | sort -u | jq -Rsc 'split("\n") | map(select(length > 0))')"
jq -e 'length >= 2 and all(.[]; test("^[a-z0-9-]+\\.ns\\.cloudflare\\.com$"))' <<< "$nameservers_json" >/dev/null || {
    restore_snapshot || fail 'Authoritative nameserver verification failed and rollback could not be proven.'
    fail 'Authoritative nameserver verification failed; DNS snapshot restored.'
}
authoritative_server="$(jq -r '.[0]' <<< "$nameservers_json")"
authoritative_json='{}'
public_json='{}'
for name in admin.neryth.com app.neryth.com neryth.com www.neryth.com; do
    authoritative_answers="$(dig +time=3 +tries=2 +short "@${authoritative_server}" "$name" A | sort -u | jq -Rsc 'split("\n") | map(select(length > 0))')"
    public_answers="$(dig +time=3 +tries=2 +short @1.1.1.1 "$name" A | sort -u | jq -Rsc 'split("\n") | map(select(length > 0))')"
    if ! jq -e --arg source "$SOURCE_IP" --arg target "$TARGET_IP" '
      length >= 1 and all(.[]; test("^([0-9]{1,3}\\.){3}[0-9]{1,3}$") and . != $source and . != $target)
    ' <<< "$authoritative_answers" >/dev/null || ! jq -e --arg source "$SOURCE_IP" --arg target "$TARGET_IP" '
      length >= 1 and all(.[]; test("^([0-9]{1,3}\\.){3}[0-9]{1,3}$") and . != $source and . != $target)
    ' <<< "$public_answers" >/dev/null; then
        restore_snapshot || fail 'Public DNS verification failed and rollback could not be proven.'
        fail 'Public DNS verification failed; DNS snapshot restored.'
    fi
    authoritative_json="$(jq -c --arg name "$name" --argjson values "$authoritative_answers" '. + {($name):$values}' <<< "$authoritative_json")"
    public_json="$(jq -c --arg name "$name" --argjson values "$public_answers" '. + {($name):$values}' <<< "$public_json")"
done

rm -f -- "$approval_file"
receipt_staging="$(mktemp "$(dirname "$RECEIPT")/.cloudflare-receipt.XXXXXX")"
TEMP_FILES+=("$receipt_staging")
jq -n --arg sha "$EXPECTED_SHA" --arg direction "$DIRECTION" --arg zone "$ZONE_NAME" --arg zoneId "$zone_id" \
    --arg sourceIp "$SOURCE_IP" --arg targetIp "$TARGET_IP" --arg from "$expected_from" --arg to "$expected_to" \
    --arg createdAt "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" --arg inventorySha "$inventory_sha256" \
    --arg candidateReceiptSha "$candidate_receipt_sha256" --arg candidateSignatureSha "$candidate_signature_sha256" \
    --arg candidateRevocationSha "$candidate_revocation_sha256" --arg candidateRevocationSignatureSha "$candidate_revocation_signature_sha256" \
    --arg recoveryKeyReceiptSha "$recovery_key_receipt_sha256" --arg recoveryKeyDigestSha "$recovery_key_digest_sha256" \
    --arg targetBlockedAttestationSha "$target_blocked_attestation_sha256" \
    --arg targetBlockedSignatureSha "$target_blocked_signature_sha256" --arg targetBlockedObservedAt "$target_blocked_observed_at" \
    --argjson targetBlockedReservation "$target_blocked_reservation_json" \
    --arg authoritativeServer "$authoritative_server" --argjson before "$(jq -c '.records' "$INVENTORY")" \
    --argjson after "$after_records" --argjson nameservers "$nameservers_json" \
    --argjson authoritative "$authoritative_json" --argjson public "$public_json" '
  {schemaVersion:1,kind:"cloudflare-server-switch-dns-receipt",result:"PASS",expectedSha:$sha,direction:$direction,
   zone:{id:$zoneId,name:$zone},sourceIp:$sourceIp,targetIp:$targetIp,from:$from,to:$to,createdAt:$createdAt,
   inventorySha256:$inventorySha,recordsBefore:$before,recordsAfter:$after,
   candidateBindings:{receiptSha256:$candidateReceiptSha,signatureSha256:$candidateSignatureSha,
     revocationEvidenceSha256:$candidateRevocationSha,revocationSignatureSha256:$candidateRevocationSignatureSha,
     recoveryKeyReceiptSha256:$recoveryKeyReceiptSha,recoveryKeyDigestSha256:$recoveryKeyDigestSha},
   targetBlockedBindings:{attestationSha256:$targetBlockedAttestationSha,signatureSha256:$targetBlockedSignatureSha,
     observedAt:$targetBlockedObservedAt,rollbackReservation:$targetBlockedReservation},
   verification:{nameservers:$nameservers,authoritativeServer:$authoritativeServer,authoritative:$authoritative,publicResolver:"1.1.1.1",public:$public}}
' > "$receipt_staging"
chmod 600 "$receipt_staging"
mv -- "$receipt_staging" "$RECEIPT"
receipt_sha256="$(sha256sum "$RECEIPT" | awk '{print tolower($1)}')"
printf '%s  %s\n' "$receipt_sha256" "$(basename "$RECEIPT")" > "${RECEIPT}.sha256"
chmod 600 "${RECEIPT}.sha256"
printf 'CLOUDFLARE_DNS_APPLY direction=%s release=%s from=%s to=%s result=PASS receipt=%s digest=%s\n' \
    "$DIRECTION" "$EXPECTED_SHA" "$expected_from" "$expected_to" "$RECEIPT" "${RECEIPT}.sha256"
