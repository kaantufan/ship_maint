#!/usr/bin/env bash
# Pre-write rollback only: reactivate the exact legacy source from signed, host-bound evidence.

set -Eeuo pipefail
umask 077

for ambient in COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG DOCKER_CERT_PATH DOCKER_TLS_VERIFY; do
    [ "${!ambient+x}" != x ] || { printf 'ERROR: inherited Docker routing variable: %s\n' "$ambient" >&2; exit 1; }
done

MODE=""
EXPECTED_SHA=""
TARGET_SHA=""
TARGET_IP=""
DNS_ROLLBACK_RECEIPT=""
DNS_ROLLBACK_SIGNATURE=""
TARGET_BLOCKED_ATTESTATION=""
TARGET_BLOCKED_SIGNATURE=""
AUTHORIZATION=""
AUTHORIZATION_SIGNATURE=""
APPROVAL_TOKEN=""
PROJECT_DIR="${NERYTH_SOURCE_PROJECT_DIR:-/home/kaan/neryth}"
STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"
SOURCE_IP="86.105.4.3"
APPROVAL_TTL_SECONDS=900
AUTHORIZATION_TTL_SECONDS=1800
ENV_APPLIED=false
IRREVERSIBLE_WORKER_STARTED=false
CADDY_STOPPED=false
BACKUP_FILE=""
OVERRIDE_FILE=""
STAGING_FILE=""

fail() { printf 'ERROR: %s\n' "$1" >&2; exit 1; }
verify_local_docker_daemon() {
    local context metadata
    context="$(docker context show 2>/dev/null)" || fail 'Docker context cannot be resolved.'
    [ "$context" = default ] || fail 'Docker context is not the canonical local default.'
    metadata="$(docker context inspect default 2>/dev/null)" || fail 'Docker default context cannot be inspected.'
    jq -e 'type == "array" and length == 1 and .[0].Name == "default"
      and .[0].Endpoints.docker.Host == "unix:///var/run/docker.sock"
      and .[0].Endpoints.docker.SkipTLSVerify == false' <<< "$metadata" >/dev/null ||
      fail 'Docker default context is not bound to the canonical local Unix socket.'
}
usage() {
    cat <<'USAGE'
Usage: reactivate-server-switch-source.sh (--prepare|--dry-run|--apply)
  --expected-sha <source-40hex> --target-sha <target-40hex> --target-ip <ipv4>
  --dns-rollback-receipt <absolute.json> --dns-rollback-signature <absolute.asc>
  --target-blocked-attestation <absolute.json> --target-blocked-signature <absolute.asc>
  --authorization <absolute.json> [--authorization-signature <absolute.asc>]
  [--approval-token <64hex>]

--prepare writes the canonical owner-only authorization JSON after verifying signed rollback and
target-blocked evidence. Sign that JSON only on the trusted RELEASE_EVIDENCE workstation. --dry-run
verifies the returned detached signature and emits a 15-minute token. --apply consumes that token.
USAGE
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --prepare|--dry-run|--apply)
            [ -z "$MODE" ] || fail 'Choose exactly one execution mode.'
            MODE="${1#--}"
            shift
            ;;
        --expected-sha|--target-sha|--target-ip|--dns-rollback-receipt|--dns-rollback-signature|--target-blocked-attestation|--target-blocked-signature|--authorization|--authorization-signature|--approval-token)
            [ "$#" -ge 2 ] || fail "$1 requires a value."
            case "$1" in
                --expected-sha) EXPECTED_SHA="$2" ;;
                --target-sha) TARGET_SHA="$2" ;;
                --target-ip) TARGET_IP="$2" ;;
                --dns-rollback-receipt) DNS_ROLLBACK_RECEIPT="$2" ;;
                --dns-rollback-signature) DNS_ROLLBACK_SIGNATURE="$2" ;;
                --target-blocked-attestation) TARGET_BLOCKED_ATTESTATION="$2" ;;
                --target-blocked-signature) TARGET_BLOCKED_SIGNATURE="$2" ;;
                --authorization) AUTHORIZATION="$2" ;;
                --authorization-signature) AUTHORIZATION_SIGNATURE="$2" ;;
                --approval-token) APPROVAL_TOKEN="$2" ;;
            esac
            shift 2
            ;;
        *) fail "Unknown argument: $1" ;;
    esac
done

[ -n "$MODE" ] || fail 'Choose exactly one execution mode.'
[[ "$EXPECTED_SHA" =~ ^[a-f0-9]{40}$ ]] && [[ "$TARGET_SHA" =~ ^[a-f0-9]{40}$ ]] || fail 'Source and target SHA must be lowercase full 40-hex.'
node -e 'process.exit(require("node:net").isIPv4(process.argv[1]) ? 0 : 1)' "$TARGET_IP" || fail 'Target IP is invalid.'
[ "$TARGET_IP" != "$SOURCE_IP" ] || fail 'Target and source IP must differ.'
for input in "$DNS_ROLLBACK_RECEIPT" "$DNS_ROLLBACK_SIGNATURE" "$TARGET_BLOCKED_ATTESTATION" "$TARGET_BLOCKED_SIGNATURE" "$AUTHORIZATION"; do
    [[ "$input" == /* ]] || fail 'Evidence and authorization paths must be absolute.'
done
[ "$DNS_ROLLBACK_SIGNATURE" = "${DNS_ROLLBACK_RECEIPT}.asc" ] || fail 'DNS rollback signature must be the detached sibling.'
[ "$TARGET_BLOCKED_SIGNATURE" = "${TARGET_BLOCKED_ATTESTATION}.asc" ] || fail 'Target blocked signature must be the detached sibling.'
if [ "$MODE" != prepare ]; then
    [ "$AUTHORIZATION_SIGNATURE" = "${AUTHORIZATION}.asc" ] || fail 'Authorization signature must be its detached sibling.'
else
    [ -z "$AUTHORIZATION_SIGNATURE$APPROVAL_TOKEN" ] || fail 'Prepare cannot consume signature or action token.'
fi
[ "$MODE" = apply ] || [ -z "$APPROVAL_TOKEN" ] || fail 'Only apply accepts an action token.'
for command_name in docker git jq gpg sha256sum openssl flock realpath stat mktemp node; do
    command -v "$command_name" >/dev/null 2>&1 || fail "Required command is unavailable: ${command_name}."
done
verify_local_docker_daemon

ENV_FILE="${PROJECT_DIR}/.env"
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"
DEPLOYED_SHA_FILE="${STATE_DIR}/deployed-sha"
RELEASE_IMAGE_DIGESTS_FILE="${STATE_DIR}/release-image-digests.json"
APPROVAL_FILE="${STATE_DIR}/source-reactivation-approval.json"
EXPECTED_AUTHORIZATION="${STATE_DIR}/server-switch-source-reactivation-${EXPECTED_SHA}.json"
[ "$AUTHORIZATION" = "$EXPECTED_AUTHORIZATION" ] || fail 'Authorization path must be the canonical source state artifact.'
[ -d "$STATE_DIR" ] && [ ! -L "$STATE_DIR" ] && [ "$(stat -c '%u' "$STATE_DIR")" = "$(id -u)" ] || fail 'Source state directory is unsafe.'

require_private_file() {
    local path="$1" mode owner
    [ -f "$path" ] && [ ! -L "$path" ] && [ -s "$path" ] || fail 'Evidence must be a non-empty regular non-symlink file.'
    [ "$(realpath "$path")" = "$path" ] || fail 'Evidence path must already be canonical.'
    mode="$(stat -c '%a' "$path" 2>/dev/null || stat -f '%Lp' "$path")"
    owner="$(stat -c '%u' "$path" 2>/dev/null || stat -f '%u' "$path")"
    [ "$owner" = "$(id -u)" ] && [ $((8#$mode & 077)) -eq 0 ] || fail 'Evidence must be current-user-owned and owner-only.'
}

verify_signature() {
    local document="$1" signature="$2" fingerprint="$3" status actual count
    status="$(gpg --batch --status-fd 1 --verify "$signature" "$document" 2>/dev/null)" || fail 'Detached signature verification failed.'
    count="$(awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" {n++} END {print n+0}' <<< "$status")"
    actual="$(awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" {print toupper($3)}' <<< "$status")"
    [ "$count" -eq 1 ] && [ "$actual" = "$fingerprint" ] || fail 'Detached signature signer mismatch.'
}

for artifact in "$DNS_ROLLBACK_RECEIPT" "$DNS_ROLLBACK_SIGNATURE" "$TARGET_BLOCKED_ATTESTATION" "$TARGET_BLOCKED_SIGNATURE"; do require_private_file "$artifact"; done
fingerprint="$(printf '%s' "${RELEASE_EVIDENCE_SIGNING_FINGERPRINT:-}" | tr '[:lower:]' '[:upper:]')"
[[ "$fingerprint" =~ ^[0-9A-F]{40}$ ]] || fail 'Pinned RELEASE_EVIDENCE fingerprint is required.'
verify_signature "$DNS_ROLLBACK_RECEIPT" "$DNS_ROLLBACK_SIGNATURE" "$fingerprint"
verify_signature "$TARGET_BLOCKED_ATTESTATION" "$TARGET_BLOCKED_SIGNATURE" "$fingerprint"
rollback_reservation_json="$(jq -cS '.rollbackReservation' "$TARGET_BLOCKED_ATTESTATION")" ||
    fail 'Target rollback reservation binding is invalid.'

now="$(date -u +%s)"
dns_epoch="$(jq -er '.createdAt | fromdateiso8601' "$DNS_ROLLBACK_RECEIPT")" || fail 'DNS rollback timestamp is invalid.'
target_epoch="$(jq -er '.observedAt | fromdateiso8601' "$TARGET_BLOCKED_ATTESTATION")" || fail 'Target blocked timestamp is invalid.'
[ "$dns_epoch" -le "$now" ] && [ "$((now - dns_epoch))" -le 1800 ] || fail 'DNS rollback evidence is stale or future-dated.'
[ "$target_epoch" -le "$now" ] && [ "$((now - target_epoch))" -le 900 ] || fail 'Target blocked evidence is stale or future-dated.'
[ "$target_epoch" -ge "$dns_epoch" ] || fail 'Target blocked attestation must follow DNS rollback.'

jq -e --arg source "$SOURCE_IP" --arg target "$TARGET_IP" --arg targetSha "$TARGET_SHA" \
  --argjson rollbackReservation "$rollback_reservation_json" '
  .schemaVersion == 1 and .kind == "cloudflare-server-switch-dns-receipt" and .result == "PASS"
  and .direction == "rollback" and .sourceIp == $source and .targetIp == $target and .from == $target and .to == $source
  and .expectedSha == $targetSha and .zone.name == "neryth.com"
  and ([.targetBlockedBindings.attestationSha256,.targetBlockedBindings.signatureSha256]
       | all(.[]; test("^[a-f0-9]{64}$")))
  and .targetBlockedBindings.rollbackReservation == $rollbackReservation
  and ((.targetBlockedBindings.rollbackReservation.reservedAt | fromdateiso8601)
       <= (.targetBlockedBindings.observedAt | fromdateiso8601))
  and ((.targetBlockedBindings.observedAt | fromdateiso8601) <= (.createdAt | fromdateiso8601))
  and (.recordsAfter | map({id,name}) | sort_by(.name)) == ([
    {id:"216c5c628b29b8958d7de3db35a6b704",name:"admin.neryth.com"},
    {id:"ed475d224790ff3232f91e9dddef8608",name:"app.neryth.com"},
    {id:"ce7f1e4a8a5928ec6ecf57e87776648d",name:"neryth.com"},
    {id:"b7c987cd3a56113ffceb8051e3f78ac2",name:"www.neryth.com"}] | sort_by(.name))
  and (.recordsAfter | length == 4 and all(.[]; .type == "A" and .content == $source and .proxied == true and .ttl == 1))
  and (.verification.nameservers | length >= 2 and all(.[]; test("^[a-z0-9-]+\\.ns\\.cloudflare\\.com$")))
  and .verification.publicResolver == "1.1.1.1"
  and ((.verification.authoritative | keys) == ["admin.neryth.com","app.neryth.com","neryth.com","www.neryth.com"])
  and ((.verification.public | keys) == ["admin.neryth.com","app.neryth.com","neryth.com","www.neryth.com"])
' "$DNS_ROLLBACK_RECEIPT" >/dev/null || fail 'Signed DNS rollback receipt is invalid.'
jq -e --arg target "$TARGET_IP" --arg targetSha "$TARGET_SHA" --argjson rollbackReservation "$rollback_reservation_json" '
  type == "object"
  and keys == ["candidateOriginRevoked","images","kind","observedAt","result","rollbackReservation","schemaVersion","target","targetWriteBoundary","writeBoundaryMarkerAbsent","writeMode"]
  and .schemaVersion == 1 and .kind == "server-switch-target-blocked-attestation" and .result == "PASS"
  and .target.ip == $target and .target.expectedSha == $targetSha
  and .writeMode == "blocked" and .targetWriteBoundary == "not-crossed"
  and .writeBoundaryMarkerAbsent == true and .candidateOriginRevoked == true
  and .rollbackReservation == $rollbackReservation
  and .rollbackReservation.path == "/home/nerythdeploy/.local/state/neryth/server-switch-prewrite-rollback-reservation.json"
  and (.rollbackReservation.nonce | test("^[a-f0-9]{64}$"))
  and (.rollbackReservation.sha256 | test("^[a-f0-9]{64}$"))
  and ((.rollbackReservation.reservedAt | fromdateiso8601) <= (.observedAt | fromdateiso8601))
  and (.rollbackReservation.targetHostIdentitySha256 | test("^[a-f0-9]{64}$"))
  and (.images | keys == ["backend","frontend","worker"] and all(.[]; test("^sha256:[a-f0-9]{64}$")))
' "$TARGET_BLOCKED_ATTESTATION" >/dev/null || fail 'Signed target blocked attestation is invalid.'

exec 9>"/tmp/neryth-deploy.lock"
flock -n 9 || fail 'A deploy or source reactivation is already running.'
cd "$PROJECT_DIR"
for artifact in "$ENV_FILE" "$DEPLOYED_SHA_FILE" "$RELEASE_IMAGE_DIGESTS_FILE"; do require_private_file "$artifact"; done
[ "$(git rev-parse HEAD)" = "$EXPECTED_SHA" ] && [ "$(tr -d '[:space:]' < "$DEPLOYED_SHA_FILE")" = "$EXPECTED_SHA" ] || fail 'Source release identity mismatch.'
[ -z "$(git status --porcelain --untracked-files=no)" ] || fail 'Source tracked checkout is dirty.'
[ "$(grep -Ec '^CUTOVER_WRITE_MODE=blocked$' "$ENV_FILE" || true)" -eq 1 ] && [ "$(grep -Ec '^CUTOVER_WRITE_MODE=' "$ENV_FILE" || true)" -eq 1 ] || fail 'Source is not exactly blocked.'
images="$(jq -cer --arg sha "$EXPECTED_SHA" 'select(.version == 1 and .sha == $sha) | .images | select(keys == ["backend","frontend","worker"]) | select(all(.[]; test("^sha256:[a-f0-9]{64}$")))' "$RELEASE_IMAGE_DIGESTS_FILE")" || fail 'Source release image manifest is invalid.'
service_image() { docker inspect --format '{{.Image}}' "$(docker compose -f "$COMPOSE_FILE" ps -q "$1")"; }
for service in backend frontend worker; do [ "$(service_image "$service")" = "$(jq -r --arg service "$service" '.[$service]' <<< "$images")" ] || fail "Source ${service} image drifted."; done
for service in backend worker; do docker compose -f "$COMPOSE_FILE" exec -T "$service" node -e 'process.exit(process.env.CUTOVER_WRITE_MODE === "blocked" ? 0 : 1)' || fail "Source ${service} is not blocked."; done
hostname_value="$(hostname -f 2>/dev/null || hostname)"
machine_id_sha="$(sha256sum /etc/machine-id | awk '{print tolower($1)}')"
env_sha="$(sha256sum "$ENV_FILE" | awk '{print tolower($1)}')"
manifest_sha="$(sha256sum "$RELEASE_IMAGE_DIGESTS_FILE" | awk '{print tolower($1)}')"
procedure_sha="$(sha256sum "$(realpath "$0")" | awk '{print tolower($1)}')"
dns_sha="$(sha256sum "$DNS_ROLLBACK_RECEIPT" | awk '{print tolower($1)}')"
dns_signature_sha="$(sha256sum "$DNS_ROLLBACK_SIGNATURE" | awk '{print tolower($1)}')"
target_sha256="$(sha256sum "$TARGET_BLOCKED_ATTESTATION" | awk '{print tolower($1)}')"
target_signature_sha="$(sha256sum "$TARGET_BLOCKED_SIGNATURE" | awk '{print tolower($1)}')"
target_ssh_alias="$(jq -er '.target.sshAlias | select(test("^[A-Za-z0-9._-]+$"))' "$TARGET_BLOCKED_ATTESTATION")" ||
    fail 'Target blocked SSH alias is invalid.'
target_repo_path="$(jq -er '.target.repoPath' "$TARGET_BLOCKED_ATTESTATION")"
target_ssh_host="$(ssh -G "$target_ssh_alias" 2>/dev/null | awk '$1 == "hostname" {print $2; exit}')"
[ "$target_ssh_host" = "$TARGET_IP" ] || fail 'Pinned target SSH alias no longer resolves to the exact target IP.'

if [ "$MODE" = prepare ]; then
    [ ! -e "$AUTHORIZATION" ] && [ ! -e "${AUTHORIZATION}.asc" ] || fail 'Authorization output already exists.'
    created_at="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
    expires_epoch="$((now + AUTHORIZATION_TTL_SECONDS))"
    expires_at="$(date -u -r "$expires_epoch" '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || date -u -d "@${expires_epoch}" '+%Y-%m-%dT%H:%M:%SZ')"
    staging="$(mktemp "${STATE_DIR}/.source-reactivation.XXXXXX")"
    jq -n --arg createdAt "$created_at" --arg expiresAt "$expires_at" --arg nonce "$(openssl rand -hex 32)" \
      --arg signer "$fingerprint" --arg sourceIp "$SOURCE_IP" --arg sourceSha "$EXPECTED_SHA" --arg hostname "$hostname_value" \
      --arg machineId "$machine_id_sha" --arg envSha "$env_sha" --arg manifestSha "$manifest_sha" --arg procedureSha "$procedure_sha" \
      --arg targetIp "$TARGET_IP" --arg targetSha "$TARGET_SHA" --arg targetEvidenceSha "$target_sha256" --arg targetSignatureSha "$target_signature_sha" \
      --arg dnsReceiptSha "$dns_sha" --arg dnsSignatureSha "$dns_signature_sha" --argjson images "$images" \
      --argjson rollbackReservation "$rollback_reservation_json" '
      {schemaVersion:1,kind:"server-switch-source-reactivation-authorization",decision:"PRE_WRITE_ROLLBACK",
       createdAt:$createdAt,expiresAt:$expiresAt,nonce:$nonce,evidenceSignerFingerprint:$signer,
       source:{ip:$sourceIp,expectedSha:$sourceSha,hostname:$hostname,machineIdSha256:$machineId,images:$images,
               envSha256:$envSha,releaseManifestSha256:$manifestSha,procedureSha256:$procedureSha},
       target:{ip:$targetIp,expectedSha:$targetSha,blockedAttestationSha256:$targetEvidenceSha,
               blockedSignatureSha256:$targetSignatureSha,rollbackReservation:$rollbackReservation},
       cloudflareRollback:{receiptSha256:$dnsReceiptSha,signatureSha256:$dnsSignatureSha},
       constraints:{simultaneousWritesForbidden:true,targetWriteBoundary:"not-crossed",targetWriteMode:"blocked"}}
    ' > "$staging"
    chmod 600 "$staging"
    mv -- "$staging" "$AUTHORIZATION"
    printf 'SOURCE_REACTIVATION_PREPARED source=%s target=%s result=PASS authorization=%s\n' "$EXPECTED_SHA" "$TARGET_SHA" "$AUTHORIZATION"
    exit 0
fi

require_private_file "$AUTHORIZATION"
require_private_file "$AUTHORIZATION_SIGNATURE"
verify_signature "$AUTHORIZATION" "$AUTHORIZATION_SIGNATURE" "$fingerprint"
authorization_created="$(jq -er '.createdAt | fromdateiso8601' "$AUTHORIZATION")" || fail 'Authorization timestamp is invalid.'
authorization_expires="$(jq -er '.expiresAt | fromdateiso8601' "$AUTHORIZATION")" || fail 'Authorization expiry is invalid.'
[ "$authorization_expires" -eq "$((authorization_created + AUTHORIZATION_TTL_SECONDS))" ] && [ "$authorization_created" -le "$now" ] && [ "$now" -le "$authorization_expires" ] || fail 'Authorization is stale or has an invalid lifetime.'
jq -e --arg signer "$fingerprint" --arg sourceIp "$SOURCE_IP" --arg sourceSha "$EXPECTED_SHA" --arg hostname "$hostname_value" \
  --arg machineId "$machine_id_sha" --arg envSha "$env_sha" --arg manifestSha "$manifest_sha" --arg procedureSha "$procedure_sha" \
  --arg targetIp "$TARGET_IP" --arg targetSha "$TARGET_SHA" --arg targetEvidenceSha "$target_sha256" --arg targetSignatureSha "$target_signature_sha" \
  --arg dnsReceiptSha "$dns_sha" --arg dnsSignatureSha "$dns_signature_sha" --argjson images "$images" \
  --argjson rollbackReservation "$rollback_reservation_json" '
  .schemaVersion == 1 and .kind == "server-switch-source-reactivation-authorization" and .decision == "PRE_WRITE_ROLLBACK"
  and .evidenceSignerFingerprint == $signer and (.nonce | test("^[a-f0-9]{64}$"))
  and .source == {ip:$sourceIp,expectedSha:$sourceSha,hostname:$hostname,machineIdSha256:$machineId,images:$images,
                  envSha256:$envSha,releaseManifestSha256:$manifestSha,procedureSha256:$procedureSha}
  and .target == {ip:$targetIp,expectedSha:$targetSha,blockedAttestationSha256:$targetEvidenceSha,
                  blockedSignatureSha256:$targetSignatureSha,rollbackReservation:$rollbackReservation}
  and .cloudflareRollback == {receiptSha256:$dnsReceiptSha,signatureSha256:$dnsSignatureSha}
  and .constraints == {simultaneousWritesForbidden:true,targetWriteBoundary:"not-crossed",targetWriteMode:"blocked"}
' "$AUTHORIZATION" >/dev/null || fail 'Authorization is not bound to the current source runtime and signed rollback evidence.'
authorization_sha="$(sha256sum "$AUTHORIZATION" | awk '{print tolower($1)}')"
authorization_signature_sha="$(sha256sum "$AUTHORIZATION_SIGNATURE" | awk '{print tolower($1)}')"

verify_live_target_reservation() {
    local phase="$1" sample
    sample="$(ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$target_ssh_alias" bash -s -- \
        "$target_repo_path" "$TARGET_SHA" "$TARGET_IP" "$phase" \
        "$(jq -er '.target.hostname' "$TARGET_BLOCKED_ATTESTATION")" \
        "$(jq -er '.rollbackReservation.path' "$TARGET_BLOCKED_ATTESTATION")" \
        "$(jq -er '.rollbackReservation.nonce' "$TARGET_BLOCKED_ATTESTATION")" \
        "$(jq -er '.rollbackReservation.sha256' "$TARGET_BLOCKED_ATTESTATION")" \
        "$(jq -er '.rollbackReservation.reservedAt' "$TARGET_BLOCKED_ATTESTATION")" \
        "$(jq -er '.rollbackReservation.targetHostIdentitySha256' "$TARGET_BLOCKED_ATTESTATION")" <<'REMOTE_ROLLBACK_RESERVATION_READBACK'
set -euo pipefail
project_dir="$1"; expected_sha="$2"; target_ip="$3"; phase="$4"; expected_hostname="$5"
expected_path="$6"; expected_nonce="$7"; expected_digest="$8"; expected_reserved_at="$9"
expected_host_identity="${10}"
state_dir="${HOME}/.local/state/neryth"
reservation="${state_dir}/server-switch-prewrite-rollback-reservation.json"
marker="${state_dir}/server-switch-write-boundary-crossed.json"
env_file="${project_dir}/.env"
deployed_file="${state_dir}/deployed-sha"
fail() { printf 'ERROR: live target rollback reservation %s\n' "$1" >&2; exit 1; }
case "$phase" in pre-source-writer|post-source-writer) ;; *) fail 'phase is invalid' ;; esac
[ "$project_dir" = '/home/nerythdeploy/neryth' ] || fail 'repository path is not canonical'
[ "$expected_path" = "$reservation" ] || fail 'reservation path is not canonical'
exec 9>"/tmp/neryth-deploy.lock"
flock -n 9 || fail 'target deploy or cutover mutation is running'
[ ! -e "$marker" ] && [ ! -L "$marker" ] || fail 'target write boundary has crossed'
[ -f "$reservation" ] && [ ! -L "$reservation" ] && [ -s "$reservation" ] || fail 'reservation is missing or unsafe'
[ "$(stat -c '%u' "$reservation")" = "$(id -u)" ] && [ "$(stat -c '%a' "$reservation")" = 400 ] ||
  fail 'reservation must be deploy-user-owned and 0400'
[ "$(sha256sum "$reservation" | awk '{print tolower($1)}')" = "$expected_digest" ] || fail 'reservation digest changed'
[ -f "$env_file" ] && [ ! -L "$env_file" ] && [ "$(stat -c '%u' "$env_file")" = "$(id -u)" ] &&
  [ "$(stat -c '%a' "$env_file")" = 600 ] || fail 'target environment is unsafe'
[ "$(grep -Ec '^CUTOVER_WRITE_MODE=blocked$' "$env_file" || true)" -eq 1 ] &&
  [ "$(grep -Ec '^CUTOVER_WRITE_MODE=' "$env_file" || true)" -eq 1 ] || fail 'target is no longer blocked'
[ -f "$deployed_file" ] && [ ! -L "$deployed_file" ] &&
  [ "$(tr -d '[:space:]' < "$deployed_file")" = "$expected_sha" ] || fail 'target release changed'
hostname_value="$(hostname -f 2>/dev/null || hostname)"
hostname_value="$(printf '%s' "$hostname_value" | tr '[:upper:]' '[:lower:]')"
[ "$hostname_value" = "$expected_hostname" ] || fail 'target hostname changed'
machine_id="$(tr -d '[:space:]' < /etc/machine-id | tr '[:upper:]' '[:lower:]')"
[[ "$machine_id" =~ ^[a-f0-9]{32}$ ]] || fail 'target machine identity is invalid'
host_identity="$(printf '%s\n%s\n%s\n' "$machine_id" "$hostname_value" "$expected_sha" | sha256sum | awk '{print tolower($1)}')"
[ "$host_identity" = "$expected_host_identity" ] || fail 'target host identity changed'
jq -e --arg sha "$expected_sha" --arg ip "$target_ip" --arg hostIdentity "$expected_host_identity" \
  --arg repoPath "$project_dir" --arg nonce "$expected_nonce" --arg reservedAt "$expected_reserved_at" '
  type == "object"
  and keys == ["kind","nonce","repoPath","reservedAt","schemaVersion","status","targetHostIdentitySha256","targetIp","targetReleaseSha"]
  and .schemaVersion == 1 and .kind == "server-switch-prewrite-rollback-reservation" and .status == "reserved"
  and .targetReleaseSha == $sha and .targetIp == $ip and .targetHostIdentitySha256 == $hostIdentity
  and .repoPath == $repoPath and .nonce == $nonce and .reservedAt == $reservedAt
' "$reservation" >/dev/null || fail 'reservation content changed'
jq -nc --arg phase "$phase" --arg sha "$expected_sha" --arg digest "$expected_digest" --arg nonce "$expected_nonce" \
  '{schemaVersion:1,kind:"server-switch-live-rollback-reservation",result:"PASS",phase:$phase,
    targetReleaseSha:$sha,reservationSha256:$digest,reservationNonce:$nonce}'
REMOTE_ROLLBACK_RESERVATION_READBACK
)" || fail "Pinned target rollback reservation ${phase} read-back failed."
    jq -e --arg phase "$phase" --arg sha "$TARGET_SHA" \
      --arg digest "$(jq -er '.rollbackReservation.sha256' "$TARGET_BLOCKED_ATTESTATION")" \
      --arg nonce "$(jq -er '.rollbackReservation.nonce' "$TARGET_BLOCKED_ATTESTATION")" '
      .schemaVersion == 1 and .kind == "server-switch-live-rollback-reservation" and .result == "PASS"
      and .phase == $phase and .targetReleaseSha == $sha
      and .reservationSha256 == $digest and .reservationNonce == $nonce
    ' <<< "$sample" >/dev/null || fail 'Pinned target rollback reservation read-back contract is invalid.'
}

if [ "$MODE" = dry-run ]; then
    token="$(openssl rand -hex 32)"
    issued_at="$(date -u +%s)"
    staging="$(mktemp "${STATE_DIR}/.source-reactivation-approval.XXXXXX")"
    jq -n --arg token "$token" --arg sourceSha "$EXPECTED_SHA" --arg targetSha "$TARGET_SHA" --arg targetIp "$TARGET_IP" \
      --arg authorizationSha "$authorization_sha" --arg authorizationSignatureSha "$authorization_signature_sha" \
      --arg envSha "$env_sha" --arg manifestSha "$manifest_sha" --argjson issuedAt "$issued_at" --argjson expiresAt "$((issued_at + APPROVAL_TTL_SECONDS))" '
      {version:1,token:$token,sourceSha:$sourceSha,targetSha:$targetSha,targetIp:$targetIp,
       authorizationSha256:$authorizationSha,authorizationSignatureSha256:$authorizationSignatureSha,
       envSha256:$envSha,releaseManifestSha256:$manifestSha,issuedAtEpoch:$issuedAt,expiresAtEpoch:$expiresAt}
    ' > "$staging"
    chmod 600 "$staging"
    mv -- "$staging" "$APPROVAL_FILE"
    printf 'SOURCE_REACTIVATION_DRY_RUN source=%s target=%s result=PASS\n' "$EXPECTED_SHA" "$TARGET_SHA"
    printf 'APPROVAL_TOKEN=%s\n' "$token"
    exit 0
fi

[[ "$APPROVAL_TOKEN" =~ ^[a-f0-9]{64}$ ]] || fail 'Apply requires the token from a fresh signed dry-run.'
require_private_file "$APPROVAL_FILE"
jq -e --arg token "$APPROVAL_TOKEN" --arg sourceSha "$EXPECTED_SHA" --arg targetSha "$TARGET_SHA" --arg targetIp "$TARGET_IP" \
  --arg authorizationSha "$authorization_sha" --arg authorizationSignatureSha "$authorization_signature_sha" \
  --arg envSha "$env_sha" --arg manifestSha "$manifest_sha" --argjson now "$now" --argjson ttl "$APPROVAL_TTL_SECONDS" '
  .version == 1 and .token == $token and .sourceSha == $sourceSha and .targetSha == $targetSha and .targetIp == $targetIp
  and .authorizationSha256 == $authorizationSha and .authorizationSignatureSha256 == $authorizationSignatureSha
  and .envSha256 == $envSha and .releaseManifestSha256 == $manifestSha
  and .expiresAtEpoch == (.issuedAtEpoch + $ttl) and .issuedAtEpoch <= $now and $now <= .expiresAtEpoch
' "$APPROVAL_FILE" >/dev/null || fail 'Source reactivation action approval is stale or does not match current evidence.'
rm -f -- "$APPROVAL_FILE"

wait_health() {
    local service="$1" id status
    for _ in $(seq 1 24); do
        id="$(docker compose -f "$COMPOSE_FILE" ps -q "$service" 2>/dev/null || true)"
        status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || true)"
        [ -n "$id" ] && [ "$status" = healthy ] && return 0
        sleep 5
    done
    return 1
}
rollback_pre_worker() {
    [ "$ENV_APPLIED" = true ] || return 0
    install -m 600 "$BACKUP_FILE" "$ENV_FILE"
    docker compose -f "$COMPOSE_FILE" -f "$OVERRIDE_FILE" up -d --no-deps --force-recreate backend worker >/dev/null
    wait_health backend && wait_health worker
    docker compose -f "$COMPOSE_FILE" start caddy >/dev/null
    CADDY_STOPPED=false
    ENV_APPLIED=false
}
on_exit() {
    local status="$?"
    set +e
    if [ "$status" -ne 0 ] && [ "$ENV_APPLIED" = true ] && [ "$IRREVERSIBLE_WORKER_STARTED" = false ]; then
        rollback_pre_worker || printf 'CRITICAL: source rollback failed; keep both origins blocked.\n' >&2
    elif [ "$status" -ne 0 ] && [ "$IRREVERSIBLE_WORKER_STARTED" = true ]; then
        printf 'CRITICAL: source worker crossed the write boundary; keep Caddy fenced and forward-fix.\n' >&2
    fi
    rm -f -- "$STAGING_FILE" "$OVERRIDE_FILE"
}
trap on_exit EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
BACKUP_FILE="${STATE_DIR}/env-before-source-reactivation-${EXPECTED_SHA:0:12}-$(date -u +%Y%m%dT%H%M%SZ).env"
install -m 600 "$ENV_FILE" "$BACKUP_FILE"
OVERRIDE_FILE="$(mktemp "${STATE_DIR}/.source-reactivation-images.XXXXXX.yml")"
cat > "$OVERRIDE_FILE" <<EOF
services:
  backend:
    image: $(jq -r '.backend' <<< "$images")
  worker:
    image: $(jq -r '.worker' <<< "$images")
EOF
chmod 600 "$OVERRIDE_FILE"
verify_live_target_reservation pre-source-writer
docker compose -f "$COMPOSE_FILE" stop caddy worker >/dev/null
CADDY_STOPPED=true
STAGING_FILE="$(mktemp "${PROJECT_DIR}/.env.source-reactivation.XXXXXX")"
awk '/^CUTOVER_WRITE_MODE=/ {print "CUTOVER_WRITE_MODE=enabled"; next} {print}' "$ENV_FILE" > "$STAGING_FILE"
chmod 600 "$STAGING_FILE"
mv -- "$STAGING_FILE" "$ENV_FILE"
STAGING_FILE=''
ENV_APPLIED=true
docker compose -f "$COMPOSE_FILE" -f "$OVERRIDE_FILE" up -d --no-deps --force-recreate backend >/dev/null
wait_health backend || fail 'Source backend did not become healthy while public edge remained fenced.'
docker compose -f "$COMPOSE_FILE" exec -T backend node -e 'process.exit(process.env.CUTOVER_WRITE_MODE === "enabled" ? 0 : 1)' || fail 'Source backend did not enter enabled mode.'
IRREVERSIBLE_WORKER_STARTED=true
docker compose -f "$COMPOSE_FILE" -f "$OVERRIDE_FILE" up -d --no-deps --force-recreate worker >/dev/null
wait_health worker || fail 'Source worker did not become healthy after the write boundary.'
docker compose -f "$COMPOSE_FILE" exec -T worker node -e 'process.exit(process.env.CUTOVER_WRITE_MODE === "enabled" ? 0 : 1)' || fail 'Source worker did not enter enabled mode.'
[ "$(service_image backend)" = "$(jq -r '.backend' <<< "$images")" ] && [ "$(service_image worker)" = "$(jq -r '.worker' <<< "$images")" ] || fail 'Source runtime image identity changed.'
verify_live_target_reservation post-source-writer
docker compose -f "$COMPOSE_FILE" start caddy >/dev/null
CADDY_STOPPED=false
ENV_APPLIED=false
printf 'SOURCE_REACTIVATION_APPLY source=%s target=%s result=PASS backup=%s\n' "$EXPECTED_SHA" "$TARGET_SHA" "$BACKUP_FILE"
