#!/usr/bin/env bash
# Reserve pre-write rollback on the target and produce a signed current blocked attestation.

set -euo pipefail
umask 077

EXPECTED_SHA=""
TARGET_IP=""
SSH_ALIAS=""
OUTPUT=""

fail() { printf 'ERROR: %s\n' "$1" >&2; exit 1; }
while [ "$#" -gt 0 ]; do
    case "$1" in
        --expected-sha|--target-ip|--ssh-alias|--output)
            [ "$#" -ge 2 ] || fail "$1 requires a value."
            case "$1" in
                --expected-sha) EXPECTED_SHA="$2" ;;
                --target-ip) TARGET_IP="$2" ;;
                --ssh-alias) SSH_ALIAS="$2" ;;
                --output) OUTPUT="$2" ;;
            esac
            shift 2
            ;;
        *) fail "Unknown argument: $1" ;;
    esac
done

[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || fail 'Expected SHA must be lowercase 40-hex.'
node -e 'process.exit(require("node:net").isIPv4(process.argv[1]) ? 0 : 1)' "$TARGET_IP" || fail 'Target IP is invalid.'
[[ "$SSH_ALIAS" =~ ^[A-Za-z0-9._-]+$ ]] || fail 'Pinned SSH alias is invalid.'
[[ "$OUTPUT" == /* ]] || fail 'Output path must be absolute.'
[ ! -e "$OUTPUT" ] && [ ! -e "${OUTPUT}.asc" ] || fail 'Attestation output already exists.'
parent="$(dirname "$OUTPUT")"
[ -d "$parent" ] && [ ! -L "$parent" ] || fail 'Output parent is unsafe.'
mode="$(stat -c '%a' "$parent" 2>/dev/null || stat -f '%Lp' "$parent")"
owner="$(stat -c '%u' "$parent" 2>/dev/null || stat -f '%u' "$parent")"
[ "$owner" = "$(id -u)" ] && [ $((8#$mode & 077)) -eq 0 ] || fail 'Output parent must be current-user-owned and owner-only.'
ssh_host="$(ssh -G "$SSH_ALIAS" 2>/dev/null | awk '$1 == "hostname" {print $2; exit}')"
[ "$ssh_host" = "$TARGET_IP" ] || fail 'Pinned SSH alias does not resolve to the exact target IP.'
fingerprint="$(printf '%s' "${RELEASE_EVIDENCE_SIGNING_FINGERPRINT:-}" | tr '[:lower:]' '[:upper:]')"
[[ "$fingerprint" =~ ^[0-9A-F]{40}$ ]] || fail 'Pinned release-evidence signing fingerprint is required.'
gpg --batch --list-secret-keys "$fingerprint" >/dev/null 2>&1 || fail 'Pinned release-evidence private key is unavailable.'

sample="$(ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$SSH_ALIAS" bash -s -- \
    '/home/nerythdeploy/neryth' "$EXPECTED_SHA" "$TARGET_IP" "$SSH_ALIAS" <<'REMOTE_TARGET_BLOCKED'
set -euo pipefail
umask 077
project_dir="$1"
expected_sha="$2"
target_ip="$3"
ssh_alias="$4"
state_dir="${HOME}/.local/state/neryth"
env_file="${project_dir}/.env"
compose_file="${project_dir}/docker-compose.prod.yml"
manifest_file="${state_dir}/release-image-digests.json"
deployed_file="${state_dir}/deployed-sha"
write_boundary_marker="${state_dir}/server-switch-write-boundary-crossed.json"
rollback_reservation="${state_dir}/server-switch-prewrite-rollback-reservation.json"
reservation_staging=''
fail() { printf 'ERROR: target blocked reservation %s\n' "$1" >&2; exit 1; }
cleanup_remote() { [ -z "$reservation_staging" ] || rm -f -- "$reservation_staging"; }
trap cleanup_remote EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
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
[[ "$ssh_alias" =~ ^[A-Za-z0-9._-]+$ ]]
exec 9>"/tmp/neryth-deploy.lock"
flock -n 9
[ ! -e "$write_boundary_marker" ] && [ ! -L "$write_boundary_marker" ]
[ -d "$state_dir" ] && [ ! -L "$state_dir" ] && [ "$(stat -c '%u' "$state_dir")" = "$(id -u)" ] ||
  fail 'state directory is missing or unsafe'
for file in "$env_file" "$manifest_file" "$deployed_file"; do
  [ -f "$file" ] && [ ! -L "$file" ] && [ "$(stat -c '%u' "$file")" = "$(id -u)" ] && [ "$(stat -c '%a' "$file")" = 600 ]
done
[ "$(grep -Ec '^CUTOVER_WRITE_MODE=blocked$' "$env_file" || true)" -eq 1 ]
[ "$(grep -Ec '^CUTOVER_WRITE_MODE=' "$env_file" || true)" -eq 1 ]
[ "$(grep -Ec '^SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=' "$env_file" || true)" -eq 0 ]
[ "$(grep -Ec '^SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=' "$env_file" || true)" -eq 0 ]
cd "$project_dir"
[ "$(git rev-parse HEAD)" = "$expected_sha" ]
[ -z "$(git status --porcelain --untracked-files=no)" ]
[ "$(tr -d '[:space:]' < "$deployed_file")" = "$expected_sha" ]
images="$(jq -cer --arg sha "$expected_sha" '
  select(.version == 1 and .sha == $sha)
  | .images
  | select(keys == ["backend","frontend","worker"])
  | select(all(.[]; test("^sha256:[a-f0-9]{64}$")))
' "$manifest_file")"
for service in backend worker; do
  docker compose -f "$compose_file" exec -T "$service" node -e \
    'process.exit(process.env.CUTOVER_WRITE_MODE === "blocked" ? 0 : 1)'
done
for service in backend frontend worker; do
  id="$(docker compose -f "$compose_file" ps -q "$service")"
  [ -n "$id" ]
  [ "$(docker inspect --format '{{.Image}}' "$id")" = "$(jq -r --arg service "$service" '.[$service]' <<< "$images")" ]
done
frontend_id="$(docker compose -f "$compose_file" ps -q frontend)"
frontend_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$frontend_id")"
grep -Fxq 'SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=127.0.0.1/32' <<< "$frontend_env"
grep -Fxq 'SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=neryth-candidate-origin-access-disabled' <<< "$frontend_env"
hostname_value="$(hostname -f 2>/dev/null || hostname)"
hostname_value="$(printf '%s' "$hostname_value" | tr '[:upper:]' '[:lower:]')"
machine_id="$(tr -d '[:space:]' < /etc/machine-id | tr '[:upper:]' '[:lower:]')"
[[ "$machine_id" =~ ^[a-f0-9]{32}$ ]] || fail 'machine identity is invalid'
machine_id_sha="$(sha256sum /etc/machine-id | awk '{print tolower($1)}')"
host_identity_sha="$(printf '%s\n%s\n%s\n' "$machine_id" "$hostname_value" "$expected_sha" | sha256sum | awk '{print tolower($1)}')"
validate_reservation() {
  local owner mode now reserved_epoch
  [ -f "$rollback_reservation" ] && [ ! -L "$rollback_reservation" ] && [ -s "$rollback_reservation" ] ||
    fail 'rollback reservation is missing or unsafe'
  owner="$(stat -c '%u' "$rollback_reservation")"
  mode="$(stat -c '%a' "$rollback_reservation")"
  [ "$owner" = "$(id -u)" ] && [ "$mode" = 400 ] || fail 'rollback reservation must be deploy-user-owned and 0400'
  jq -e --arg sha "$expected_sha" --arg ip "$target_ip" --arg hostIdentity "$host_identity_sha" \
    --arg repoPath "$project_dir" '
    type == "object"
    and keys == ["kind","nonce","repoPath","reservedAt","schemaVersion","status","targetHostIdentitySha256","targetIp","targetReleaseSha"]
    and .schemaVersion == 1 and .kind == "server-switch-prewrite-rollback-reservation" and .status == "reserved"
    and .targetReleaseSha == $sha and .targetIp == $ip and .targetHostIdentitySha256 == $hostIdentity
    and .repoPath == $repoPath and (.nonce | test("^[a-f0-9]{64}$"))
  ' "$rollback_reservation" >/dev/null || fail 'rollback reservation is tampered or belongs to another target'
  reserved_epoch="$(jq -er '.reservedAt | fromdateiso8601' "$rollback_reservation")" ||
    fail 'rollback reservation timestamp is invalid'
  now="$(date -u +%s)"
  [ "$reserved_epoch" -le "$now" ] || fail 'rollback reservation is future-dated'
}
if [ -e "$rollback_reservation" ] || [ -L "$rollback_reservation" ]; then
  validate_reservation
else
  reservation_staging="$(mktemp "${state_dir}/.server-switch-rollback-reservation.XXXXXX")"
  reservation_nonce="$(openssl rand -hex 32)"
  [[ "$reservation_nonce" =~ ^[a-f0-9]{64}$ ]] || fail 'rollback reservation nonce generation failed'
  jq -n -S --arg sha "$expected_sha" --arg ip "$target_ip" --arg hostIdentity "$host_identity_sha" \
    --arg repoPath "$project_dir" --arg reservedAt "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" \
    --arg nonce "$reservation_nonce" '
    {schemaVersion:1,kind:"server-switch-prewrite-rollback-reservation",status:"reserved",
     targetReleaseSha:$sha,targetIp:$ip,targetHostIdentitySha256:$hostIdentity,repoPath:$repoPath,
     reservedAt:$reservedAt,nonce:$nonce}
  ' > "$reservation_staging"
  chmod 400 "$reservation_staging"
  ln "$reservation_staging" "$rollback_reservation" || fail 'could not atomically publish rollback reservation'
  rm -f -- "$reservation_staging"
  reservation_staging=''
  validate_reservation
fi
reservation_sha="$(sha256sum "$rollback_reservation" | awk '{print tolower($1)}')"
reservation_nonce="$(jq -er '.nonce' "$rollback_reservation")"
reservation_reserved_at="$(jq -er '.reservedAt' "$rollback_reservation")"
[ ! -e "$write_boundary_marker" ] && [ ! -L "$write_boundary_marker" ]
jq -nc --arg sha "$expected_sha" --arg ip "$target_ip" --arg hostname "$hostname_value" \
  --arg sshAlias "$ssh_alias" --arg repoPath "$project_dir" \
  --arg machineIdSha "$machine_id_sha" --arg observedAt "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" --argjson images "$images" \
  --arg reservationPath "$rollback_reservation" --arg reservationNonce "$reservation_nonce" \
  --arg reservationSha "$reservation_sha" --arg reservationReservedAt "$reservation_reserved_at" \
  --arg targetHostIdentity "$host_identity_sha" '
  {schemaVersion:1,kind:"server-switch-target-blocked-attestation",result:"PASS",observedAt:$observedAt,
   target:{ip:$ip,expectedSha:$sha,hostname:$hostname,machineIdSha256:$machineIdSha,sshAlias:$sshAlias,repoPath:$repoPath},images:$images,
   writeMode:"blocked",targetWriteBoundary:"not-crossed",writeBoundaryMarkerAbsent:true,candidateOriginRevoked:true,
   rollbackReservation:{path:$reservationPath,nonce:$reservationNonce,sha256:$reservationSha,
     reservedAt:$reservationReservedAt,targetHostIdentitySha256:$targetHostIdentity}}
'
REMOTE_TARGET_BLOCKED
)" || fail 'Pinned target blocked read-back failed.'
jq -e --arg sha "$EXPECTED_SHA" --arg ip "$TARGET_IP" --arg sshAlias "$SSH_ALIAS" '
  type == "object"
  and keys == ["candidateOriginRevoked","images","kind","observedAt","result","rollbackReservation","schemaVersion","target","targetWriteBoundary","writeBoundaryMarkerAbsent","writeMode"]
  and .schemaVersion == 1 and .kind == "server-switch-target-blocked-attestation" and .result == "PASS"
  and .target.ip == $ip and .target.expectedSha == $sha
  and (.target.hostname | test("^[a-z0-9.-]+$")) and (.target.machineIdSha256 | test("^[a-f0-9]{64}$"))
  and .target.sshAlias == $sshAlias and .target.repoPath == "/home/nerythdeploy/neryth"
  and .writeMode == "blocked" and .targetWriteBoundary == "not-crossed" and .writeBoundaryMarkerAbsent == true
  and .candidateOriginRevoked == true
  and .rollbackReservation.path == "/home/nerythdeploy/.local/state/neryth/server-switch-prewrite-rollback-reservation.json"
  and (.rollbackReservation.nonce | test("^[a-f0-9]{64}$"))
  and (.rollbackReservation.sha256 | test("^[a-f0-9]{64}$"))
  and ((.rollbackReservation.reservedAt | fromdateiso8601) <= (.observedAt | fromdateiso8601))
  and (.rollbackReservation.targetHostIdentitySha256 | test("^[a-f0-9]{64}$"))
  and (.images | keys == ["backend","frontend","worker"] and all(.[]; test("^sha256:[a-f0-9]{64}$")))
' <<< "$sample" >/dev/null || fail 'Target blocked sample contract is invalid.'
printf '%s\n' "$sample" > "$OUTPUT"
chmod 600 "$OUTPUT"
gpg --batch --armor --local-user "$fingerprint" --detach-sign --output "${OUTPUT}.asc" "$OUTPUT"
valid_fingerprint="$(gpg --batch --status-fd 1 --verify "${OUTPUT}.asc" "$OUTPUT" 2>/dev/null |
  awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" {print toupper($3); exit}')"
[ "$valid_fingerprint" = "$fingerprint" ] || fail 'Target blocked signature read-back mismatch.'
printf 'SERVER_SWITCH_TARGET_BLOCKED release=%s target=%s result=PASS attestation=%s signature=%s\n' \
  "$EXPECTED_SHA" "$TARGET_IP" "$OUTPUT" "${OUTPUT}.asc"
