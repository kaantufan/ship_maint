#!/usr/bin/env bash
# Observe the cutover target blocked for a full hour after verifying the signed DNS receipt.

set -Eeuo pipefail
umask 077

EXPECTED_SHA=""
TARGET_IP=""
SSH_ALIAS=""
DNS_RECEIPT=""
DNS_SIGNATURE=""
CANDIDATE_RECEIPT=""
TOKEN_ENV_FILE=""
OUTPUT=""
SOAK_SECONDS=3600
POLL_SECONDS=60
MAX_SAMPLE_GAP_SECONDS=120
AUTH_FILE=""
STAGING=""

fail() { printf 'ERROR: %s\n' "$1" >&2; exit 1; }
usage() {
    printf 'Usage: %s --expected-sha <40hex> --target-ip <ipv4> --ssh-alias <alias> --dns-receipt <json> --dns-signature <asc> --candidate-receipt <json> --token-env-file <env> --output <json>\n' "$0"
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --expected-sha|--target-ip|--ssh-alias|--dns-receipt|--dns-signature|--candidate-receipt|--token-env-file|--output)
            [ "$#" -ge 2 ] || fail "$1 requires a value"
            case "$1" in
                --expected-sha) EXPECTED_SHA="$2" ;;
                --target-ip) TARGET_IP="$2" ;;
                --ssh-alias) SSH_ALIAS="$2" ;;
                --dns-receipt) DNS_RECEIPT="$2" ;;
                --dns-signature) DNS_SIGNATURE="$2" ;;
                --candidate-receipt) CANDIDATE_RECEIPT="$2" ;;
                --token-env-file) TOKEN_ENV_FILE="$2" ;;
                --output) OUTPUT="$2" ;;
            esac
            shift 2
            ;;
        -h|--help) usage; exit 0 ;;
        *) fail "Unknown argument: $1" ;;
    esac
done

[[ "$EXPECTED_SHA" =~ ^[a-f0-9]{40}$ ]] || fail 'Expected SHA must be lowercase 40-hex'
node -e 'process.exit(require("node:net").isIPv4(process.argv[1]) && process.argv[1].split(".").every((part) => String(Number(part)) === part) ? 0 : 1)' \
    "$TARGET_IP" || fail 'Target IP must be canonical IPv4'
[[ "$SSH_ALIAS" =~ ^[A-Za-z0-9._-]+$ ]] || fail 'Pinned SSH alias is invalid'
for command_name in curl gpg jq node realpath sha256sum sleep ssh stat; do
    command -v "$command_name" >/dev/null 2>&1 || fail "Required command is unavailable: ${command_name}"
done
[ "$DNS_SIGNATURE" = "${DNS_RECEIPT}.asc" ] || fail 'DNS signature must be the detached .asc sibling'
for path in "$DNS_RECEIPT" "$DNS_SIGNATURE" "$CANDIDATE_RECEIPT" "$TOKEN_ENV_FILE" "$OUTPUT"; do
    [[ "$path" == /* ]] || fail 'Artifact paths must be absolute'
done
[ ! -e "$OUTPUT" ] && [ ! -L "$OUTPUT" ] && [ ! -e "${OUTPUT}.asc" ] && [ ! -L "${OUTPUT}.asc" ] ||
    fail 'Post-DNS soak output already exists'

require_private_file() {
    local path="$1" canonical owner mode
    [ -f "$path" ] && [ ! -L "$path" ] && [ -s "$path" ] || fail 'Input must be a non-empty regular non-symlink file'
    canonical="$(realpath "$path")" || fail 'Input path cannot be canonicalized'
    [ "$canonical" = "$path" ] || fail 'Input path must already be canonical'
    owner="$(stat -c '%u' "$path" 2>/dev/null || stat -f '%u' "$path")"
    mode="$(stat -c '%a' "$path" 2>/dev/null || stat -f '%Lp' "$path")"
    [ "$owner" = "$(id -u)" ] && [ $((8#$mode & 077)) -eq 0 ] || fail 'Input must be current-user-owned and owner-only'
}
require_private_parent() {
    local parent canonical owner mode
    parent="$(dirname "$1")"
    [ -d "$parent" ] && [ ! -L "$parent" ] || fail 'Output parent is unsafe'
    canonical="$(realpath "$parent")" || fail 'Output parent cannot be canonicalized'
    [ "$canonical" = "$parent" ] || fail 'Output path must not contain symlink or dot-segment traversal'
    owner="$(stat -c '%u' "$parent" 2>/dev/null || stat -f '%u' "$parent")"
    mode="$(stat -c '%a' "$parent" 2>/dev/null || stat -f '%Lp' "$parent")"
    [ "$owner" = "$(id -u)" ] && [ $((8#$mode & 077)) -eq 0 ] || fail 'Output parent must be current-user-owned and owner-only'
}
require_private_file "$DNS_RECEIPT"
require_private_file "$DNS_SIGNATURE"
require_private_file "$CANDIDATE_RECEIPT"
require_private_file "$TOKEN_ENV_FILE"
require_private_parent "$OUTPUT"

cleanup() {
    [ -z "$AUTH_FILE" ] || rm -f -- "$AUTH_FILE"
    [ -z "$STAGING" ] || rm -f -- "$STAGING"
}
trap cleanup EXIT HUP INT TERM
[ "$(grep -Ec '^DNS_API_TOKEN=' "$TOKEN_ENV_FILE" || true)" -eq 1 ] || fail 'Duplicate or malformed DNS_API_TOKEN entry'
dns_api_token="$(sed -n 's/^DNS_API_TOKEN=//p' "$TOKEN_ENV_FILE")"
[[ "$dns_api_token" =~ ^[A-Za-z0-9_-]+$ ]] && [ "${#dns_api_token}" -ge 20 ] && [ "${#dns_api_token}" -le 256 ] ||
    fail 'Token env file must contain one plain canonical DNS_API_TOKEN entry'
AUTH_FILE="$(mktemp "$(dirname "$OUTPUT")/.post-dns-cloudflare-auth.XXXXXX")"
printf 'Authorization: Bearer %s\n' "$dns_api_token" > "$AUTH_FILE"
chmod 600 "$AUTH_FILE"
unset dns_api_token

fingerprint="$(printf '%s' "${RELEASE_EVIDENCE_SIGNING_FINGERPRINT:-}" | tr '[:lower:]' '[:upper:]')"
[[ "$fingerprint" =~ ^[0-9A-F]{40}$ ]] || fail 'Pinned RELEASE_EVIDENCE fingerprint is required'
gpg --batch --list-secret-keys "$fingerprint" >/dev/null 2>&1 || fail 'Pinned RELEASE_EVIDENCE private key is unavailable'
signature_status="$(gpg --batch --status-fd 1 --verify "$DNS_SIGNATURE" "$DNS_RECEIPT" 2>/dev/null)" ||
    fail 'Signed DNS receipt verification failed'
valid_count="$(awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" {n++} END {print n+0}' <<< "$signature_status")"
valid_fingerprint="$(awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" {print toupper($3)}' <<< "$signature_status")"
[ "$valid_count" -eq 1 ] && [ "$valid_fingerprint" = "$fingerprint" ] || fail 'Signed DNS receipt signer mismatch'

dns_receipt_sha="$(sha256sum "$DNS_RECEIPT" | awk '{print tolower($1)}')"
dns_signature_sha="$(sha256sum "$DNS_SIGNATURE" | awk '{print tolower($1)}')"
candidate_receipt_sha="$(sha256sum "$CANDIDATE_RECEIPT" | awk '{print tolower($1)}')"
dns_created_at="$(jq -er '.createdAt' "$DNS_RECEIPT")" || fail 'DNS receipt timestamp is invalid'
dns_created_epoch="$(jq -er '.createdAt | fromdateiso8601' "$DNS_RECEIPT")" || fail 'DNS receipt timestamp is invalid'
signature_verified_epoch="$(date -u +%s)"
[ "$dns_created_epoch" -le "$signature_verified_epoch" ] &&
    [ "$((signature_verified_epoch - dns_created_epoch))" -le 86400 ] || fail 'DNS receipt is stale or future-dated'
signature_verified_at="$(node -e 'process.stdout.write(new Date(Number(process.argv[1]) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"))' "$signature_verified_epoch")"

jq -e --arg sha "$EXPECTED_SHA" --arg ip "$TARGET_IP" --arg candidateReceiptSha "$candidate_receipt_sha" '
  type == "object"
  and keys == ["candidateBindings","createdAt","direction","expectedSha","from","inventorySha256","kind","recordsAfter","recordsBefore","result","schemaVersion","sourceIp","targetBlockedBindings","targetIp","to","verification","zone"]
  and .schemaVersion == 1 and .kind == "cloudflare-server-switch-dns-receipt" and .result == "PASS"
  and .expectedSha == $sha and .direction == "cutover" and .sourceIp == "86.105.4.3" and .targetIp == $ip
  and .from == "86.105.4.3" and .to == $ip and .zone.name == "neryth.com"
  and .candidateBindings.receiptSha256 == $candidateReceiptSha
  and .targetBlockedBindings == {attestationSha256:"",signatureSha256:"",observedAt:"",
    rollbackReservation:{path:"",nonce:"",sha256:"",reservedAt:"",targetHostIdentitySha256:""}}
  and (.recordsBefore | length == 4 and all(.[]; .type == "A" and .content == "86.105.4.3" and .proxied == true and .ttl == 1))
  and (.recordsAfter | length == 4 and all(.[]; .type == "A" and .content == $ip and .proxied == true and .ttl == 1))
  and (.verification.nameservers | length >= 2)
  and .verification.publicResolver == "1.1.1.1"
' "$DNS_RECEIPT" >/dev/null || fail 'DNS receipt is not an exact cutover receipt for this release and target'
zone_id="$(jq -er '.zone.id | select(test("^[a-f0-9]{32}$"))' "$DNS_RECEIPT")" || fail 'DNS receipt zone ID is invalid'
expected_records='[
  {"id":"216c5c628b29b8958d7de3db35a6b704","name":"admin.neryth.com"},
  {"id":"ed475d224790ff3232f91e9dddef8608","name":"app.neryth.com"},
  {"id":"ce7f1e4a8a5928ec6ecf57e87776648d","name":"neryth.com"},
  {"id":"b7c987cd3a56113ffceb8051e3f78ac2","name":"www.neryth.com"}
]'
sample_cloudflare_inventory() {
    local response records
    response="$(curl --fail-with-body --silent --show-error --request GET --connect-timeout 10 --max-time 30 \
        --header "@$AUTH_FILE" "https://api.cloudflare.com/client/v4/zones/${zone_id}/dns_records?type=A&per_page=100")" ||
        fail 'Cloudflare DNS read-back request failed during soak'
    jq -e '.success == true and (.errors | length == 0)' <<< "$response" >/dev/null ||
        fail 'Cloudflare DNS read-back returned an unsuccessful response during soak'
    records="$(jq -cS '.result | sort_by(.name) | map({id,name,type,content,proxied,ttl})' <<< "$response")"
    jq -e --arg ip "$TARGET_IP" --argjson expected "$expected_records" '
      length == 4 and map({id,name}) == ($expected | sort_by(.name))
      and all(.[]; .type == "A" and .content == $ip and .proxied == true and .ttl == 1)
    ' <<< "$records" >/dev/null || fail 'Cloudflare DNS inventory drifted during the blocked soak'
    printf '%s\n' "$records"
}

commissioning_dir="$(dirname "$CANDIDATE_RECEIPT")"
jq -e '.commissioning | type == "array" and length == 3 and map(.phase) == ["provision","activate","reset"]' \
    "$CANDIDATE_RECEIPT" >/dev/null || fail 'Candidate commissioning bindings are invalid'
commissioning_set_sha="$({
  for phase in provision activate reset; do
    evidence="${commissioning_dir}/commission-identity-email-${phase}-${EXPECTED_SHA}.json"
    revocation="${commissioning_dir}/commission-origin-revocation-${phase}-${EXPECTED_SHA}.json"
    revocation_signature="${revocation}.asc"
    require_private_file "$evidence"
    require_private_file "$revocation"
    require_private_file "$revocation_signature"
    status="$(gpg --batch --status-fd 1 --verify "$revocation_signature" "$revocation" 2>/dev/null)" ||
        fail "Commissioning ${phase} revocation signature is invalid"
    [ "$(awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" {n++} END {print n+0}' <<< "$status")" -eq 1 ] &&
      [ "$(awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" {print toupper($3)}' <<< "$status")" = "$fingerprint" ] ||
        fail "Commissioning ${phase} signer mismatch"
    evidence_sha="$(sha256sum "$evidence" | awk '{print tolower($1)}')"
    revocation_sha="$(sha256sum "$revocation" | awk '{print tolower($1)}')"
    revocation_signature_sha="$(sha256sum "$revocation_signature" | awk '{print tolower($1)}')"
    jq -e --arg sha "$EXPECTED_SHA" --arg phase "$phase" '
      .schemaVersion == 1 and .kind == "server-switch-commissioning-origin-revocation"
      and .expectedSha == $sha and .phase == $phase and .commissioning == false
    ' "$revocation" >/dev/null || fail "Commissioning ${phase} revocation contract is invalid"
    jq -e --arg phase "$phase" --arg evidenceSha "$evidence_sha" --arg revocationSha "$revocation_sha" \
      --arg signatureSha "$revocation_signature_sha" '
      .commissioning[] | select(.phase == $phase)
      | .evidenceSha256 == $evidenceSha and .revocationEvidenceSha256 == $revocationSha
        and .revocationSignatureSha256 == $signatureSha
    ' "$CANDIDATE_RECEIPT" >/dev/null || fail "Commissioning ${phase} digest binding is invalid"
    printf '%s  %s\n' "$evidence_sha" "$(basename "$evidence")"
    printf '%s  %s\n' "$revocation_sha" "$(basename "$revocation")"
    printf '%s  %s\n' "$revocation_signature_sha" "$(basename "$revocation_signature")"
  done
} | sha256sum | awk '{print tolower($1)}')"

ssh_host="$(ssh -G "$SSH_ALIAS" 2>/dev/null | awk '$1 == "hostname" {print $2; exit}')"
[ "$ssh_host" = "$TARGET_IP" ] || fail 'Pinned SSH alias does not resolve to the exact target IP'
ssh_user="$(ssh -G "$SSH_ALIAS" 2>/dev/null | awk '$1 == "user" {print $2; exit}')"
[ "$ssh_user" = nerythdeploy ] || fail 'Pinned SSH alias must use the exact nerythdeploy target user'

sample_target() {
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$SSH_ALIAS" bash -s -- \
    '/home/nerythdeploy/neryth' "$EXPECTED_SHA" "$TARGET_IP" "$SSH_ALIAS" <<'REMOTE_POST_DNS_SAMPLE'
set -Eeuo pipefail
umask 077
project_dir="$1"; expected_sha="$2"; target_ip="$3"; ssh_alias="$4"
state_dir="${HOME}/.local/state/neryth"
env_file="${project_dir}/.env"; compose_file="${project_dir}/docker-compose.prod.yml"
manifest="${state_dir}/release-image-digests.json"; deployed="${state_dir}/deployed-sha"
monitor="${state_dir}/last-monitor-success.json"
marker="${state_dir}/server-switch-write-boundary-crossed.json"
reservation="${state_dir}/server-switch-prewrite-rollback-reservation.json"
fail() { printf 'ERROR: post-DNS target sample %s\n' "$1" >&2; exit 1; }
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
exec 9>"/tmp/neryth-deploy.lock"
flock -n 9 || fail 'deploy lock is busy'
[ ! -e "$marker" ] && [ ! -L "$marker" ] || fail 'write boundary marker exists'
[ ! -e "$reservation" ] && [ ! -L "$reservation" ] || fail 'rollback reservation exists'
[ -d "$state_dir" ] && [ ! -L "$state_dir" ] && [ "$(stat -c '%u' "$state_dir")" = "$(id -u)" ] ||
  fail 'state directory is unsafe'
for file in "$env_file" "$manifest" "$deployed"; do
  [ -f "$file" ] && [ ! -L "$file" ] && [ "$(stat -c '%u' "$file")" = "$(id -u)" ] && [ "$(stat -c '%a' "$file")" = 600 ] ||
    fail "unsafe required file: ${file}"
done
monitor_wait_deadline="$(($(date -u +%s) + 30))"
monitor_snapshot=''
while :; do
  if [ -f "$monitor" ] && [ ! -L "$monitor" ] \
      && [ "$(stat -c '%u' "$monitor" 2>/dev/null || true)" = "$(id -u)" ] \
      && [ "$(stat -c '%a' "$monitor" 2>/dev/null || true)" = 600 ]; then
    monitor_snapshot="$(cat -- "$monitor" 2>/dev/null || true)"
    [ -n "$monitor_snapshot" ] && break
  fi
  [ "$(date -u +%s)" -lt "$monitor_wait_deadline" ] ||
    fail 'monitor marker did not return within the bounded scheduled-run window'
  sleep 1
done
[ "$(grep -Ec '^CUTOVER_WRITE_MODE=blocked$' "$env_file" || true)" -eq 1 ]
[ "$(grep -Ec '^CUTOVER_WRITE_MODE=' "$env_file" || true)" -eq 1 ]
[ "$(grep -Ec '^SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=' "$env_file" || true)" -eq 0 ]
[ "$(grep -Ec '^SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=' "$env_file" || true)" -eq 0 ]
[ "$(grep -Ec '^CUTOVER_CONTROL_PLANE_COMMISSIONING=' "$env_file" || true)" -eq 1 ]
[ "$(grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false' "$env_file" || true)" -eq 1 ]
cd "$project_dir"
[ "$(git rev-parse HEAD)" = "$expected_sha" ] && [ -z "$(git status --porcelain --untracked-files=no)" ]
[ "$(tr -d '[:space:]' < "$deployed")" = "$expected_sha" ]
images="$(jq -cer --arg sha "$expected_sha" 'select(.version == 1 and .sha == $sha)
  | .images | select(keys == ["backend","frontend","worker"] and all(.[]; test("^sha256:[a-f0-9]{64}$")))' "$manifest")"
for service in backend worker; do
  docker compose -f "$compose_file" exec -T "$service" node -e \
    'process.exit(process.env.CUTOVER_WRITE_MODE === "blocked" ? 0 : 1)' < /dev/null
done
for service in backend frontend worker; do
  id="$(docker compose -f "$compose_file" ps -q "$service")"; [ -n "$id" ]
  [ "$(docker inspect --format '{{.Image}}' "$id")" = "$(jq -r --arg service "$service" '.[$service]' <<< "$images")" ]
done
backend_id="$(docker compose -f "$compose_file" ps -q backend)"
backend_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$backend_id")"
[ "$(grep -Ec '^CUTOVER_CONTROL_PLANE_COMMISSIONING=' <<< "$backend_env" || true)" -eq 1 ]
[ "$(grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false' <<< "$backend_env" || true)" -eq 1 ]
frontend_id="$(docker compose -f "$compose_file" ps -q frontend)"
frontend_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$frontend_id")"
grep -Fxq 'SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=127.0.0.1/32' <<< "$frontend_env"
grep -Fxq 'SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=neryth-candidate-origin-access-disabled' <<< "$frontend_env"
now="$(date -u +%s)"
jq -e --arg sha "$expected_sha" --argjson now "$now" '
  type == "object" and keys == ["completed_at","completed_epoch","sha","status","version"]
  and .version == 1 and .status == "passed" and .sha == $sha
  and (.completed_epoch | type == "number" and floor == . and . <= $now and ($now - .) <= 600)
  and ((.completed_at | fromdateiso8601) == .completed_epoch)
' <<< "$monitor_snapshot" >/dev/null || fail 'monitor marker is not fresh, passed and exact-SHA-bound'
headers="$(curl --silent --show-error --max-time 20 --dump-header - --output /dev/null 'https://app.neryth.com/api/health' | tr -d '\r')" ||
  fail 'Cloudflare health request failed'
http_code="$(awk 'toupper($1) ~ /^HTTP\// {code=$2} END {print code}' <<< "$headers")"
[ "$http_code" = 200 ] && grep -Eiq '^server:[[:space:]]*cloudflare([[:space:]]|$)' <<< "$headers" &&
  grep -Eiq '^cf-ray:' <<< "$headers" || fail 'Cloudflare health is not healthy and proxied'
hostname_value="$(hostname -f 2>/dev/null || hostname)"; hostname_value="$(printf '%s' "$hostname_value" | tr '[:upper:]' '[:lower:]')"
machine_id="$(tr -d '[:space:]' < /etc/machine-id | tr '[:upper:]' '[:lower:]')"
[[ "$machine_id" =~ ^[a-f0-9]{32}$ ]] || fail 'machine identity is invalid'
host_identity="$(printf '%s\n%s\n%s\n' "$machine_id" "$hostname_value" "$expected_sha" | sha256sum | awk '{print tolower($1)}')"
jq -nc --arg sha "$expected_sha" --arg ip "$target_ip" --arg sshAlias "$ssh_alias" \
  --arg hostname "$hostname_value" --arg machineSha "$(sha256sum /etc/machine-id | awk '{print tolower($1)}')" \
  --arg hostIdentity "$host_identity" --argjson images "$images" \
  --arg monitorCompletedAt "$(jq -er '.completed_at' <<< "$monitor_snapshot")" \
  --argjson monitorCompletedEpoch "$(jq -er '.completed_epoch' <<< "$monitor_snapshot")" \
  --arg monitorSha "$(jq -cS . <<< "$monitor_snapshot" | sha256sum | awk '{print tolower($1)}')" '
  {target:{ip:$ip,expectedSha:$sha,hostname:$hostname,machineIdSha256:$machineSha,
     hostIdentitySha256:$hostIdentity,sshAlias:$sshAlias,repoPath:"/home/nerythdeploy/neryth"},images:$images,
   writeMode:"blocked",targetWriteBoundary:"not-crossed",writeBoundaryMarkerAbsent:true,
   rollbackReservationAbsent:true,candidateOriginRevoked:true,commissioning:false,
   cloudflareHealth:{status:200,server:"cloudflare",cfRayPresent:true},
   monitor:{status:"passed",sha:$sha,completedAt:$monitorCompletedAt,
     completedEpoch:$monitorCompletedEpoch,sha256:$monitorSha}}
'
REMOTE_POST_DNS_SAMPLE
}

sample_count=0
max_sample_gap=0
last_sample_epoch="$signature_verified_epoch"
last_sample=''
final_dns_records=''
while :; do
    final_dns_records="$(sample_cloudflare_inventory)" || fail 'Cloudflare DNS inventory sample failed; soak evidence was not produced'
    last_sample="$(sample_target)" || fail 'Post-DNS target sample failed; soak evidence was not produced'
    sample_epoch="$(date -u +%s)"
    jq -e --arg sha "$EXPECTED_SHA" --arg ip "$TARGET_IP" --arg sshAlias "$SSH_ALIAS" --argjson now "$sample_epoch" '
      type == "object" and keys == ["candidateOriginRevoked","cloudflareHealth","commissioning","images","monitor","rollbackReservationAbsent","target","targetWriteBoundary","writeBoundaryMarkerAbsent","writeMode"]
      and (.target | keys == ["expectedSha","hostIdentitySha256","hostname","ip","machineIdSha256","repoPath","sshAlias"])
      and .target.ip == $ip and .target.expectedSha == $sha and .target.sshAlias == $sshAlias
      and .target.repoPath == "/home/nerythdeploy/neryth"
      and (.target.hostname | test("^[a-z0-9.-]+$"))
      and (.target.machineIdSha256 | test("^[a-f0-9]{64}$"))
      and (.target.hostIdentitySha256 | test("^[a-f0-9]{64}$"))
      and (.images | keys == ["backend","frontend","worker"] and all(.[]; test("^sha256:[a-f0-9]{64}$")))
      and .writeMode == "blocked" and .targetWriteBoundary == "not-crossed"
      and .writeBoundaryMarkerAbsent == true and .rollbackReservationAbsent == true
      and .candidateOriginRevoked == true
      and .commissioning == false
      and .cloudflareHealth == {status:200,server:"cloudflare",cfRayPresent:true}
      and (.monitor | keys == ["completedAt","completedEpoch","sha","sha256","status"])
      and .monitor.status == "passed" and .monitor.sha == $sha
      and (.monitor.sha256 | test("^[a-f0-9]{64}$"))
      and (.monitor.completedEpoch | type == "number" and floor == . and . <= $now and ($now - .) <= 600)
      and ((.monitor.completedAt | fromdateiso8601) == .monitor.completedEpoch)
    ' <<< "$last_sample" >/dev/null || fail 'Post-DNS target sample contract is invalid'
    [ "$sample_epoch" -ge "$last_sample_epoch" ] || fail 'Clock moved backwards during post-DNS soak'
    gap="$((sample_epoch - last_sample_epoch))"
    [ "$gap" -le "$MAX_SAMPLE_GAP_SECONDS" ] || fail 'Post-DNS sample gap exceeded the fail-closed bound'
    [ "$gap" -le "$max_sample_gap" ] || max_sample_gap="$gap"
    last_sample_epoch="$sample_epoch"
    sample_count="$((sample_count + 1))"
    duration="$((sample_epoch - signature_verified_epoch))"
    [ "$duration" -lt "$SOAK_SECONDS" ] || break
    sleep "$POLL_SECONDS"
done
[ "$duration" -ge "$SOAK_SECONDS" ] && [ "$sample_count" -ge 2 ] || fail 'Post-DNS soak was shorter than 3600 seconds'
observed_at="$(node -e 'process.stdout.write(new Date(Number(process.argv[1]) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"))' "$sample_epoch")"
final_dns_inventory_sha="$(printf '%s\n' "$final_dns_records" | sha256sum | awk '{print tolower($1)}')"

STAGING="$(mktemp "$(dirname "$OUTPUT")/.post-dns-soak.XXXXXX")"
jq -n -S --arg observedFrom "$signature_verified_at" --arg observedAt "$observed_at" \
  --argjson durationSeconds "$duration" --argjson sampleCount "$sample_count" --argjson maxSampleGapSeconds "$max_sample_gap" \
  --arg dnsReceiptSha "$dns_receipt_sha" --arg dnsSignatureSha "$dns_signature_sha" \
  --arg dnsCreatedAt "$dns_created_at" --arg commissioningSetSha "$commissioning_set_sha" \
  --arg zoneId "$zone_id" --arg dnsInventorySha "$final_dns_inventory_sha" --argjson dnsRecords "$final_dns_records" \
  --argjson sample "$last_sample" '
  {schemaVersion:1,kind:"server-switch-post-dns-soak-attestation",result:"PASS",
   observedFrom:$observedFrom,observedAt:$observedAt,durationSeconds:$durationSeconds,
   sampleCount:$sampleCount,maxSampleGapSeconds:$maxSampleGapSeconds,
   dns:{receiptSha256:$dnsReceiptSha,signatureSha256:$dnsSignatureSha,receiptCreatedAt:$dnsCreatedAt,
     signatureVerifiedAt:$observedFrom,direction:"cutover",from:"86.105.4.3",to:$sample.target.ip},
   cloudflareDnsInventory:{zoneId:$zoneId,sha256:$dnsInventorySha,records:$dnsRecords},
   commissioningEvidenceSetSha256:$commissioningSetSha,
   target:$sample.target,images:$sample.images,writeMode:$sample.writeMode,commissioning:false,
   targetWriteBoundary:$sample.targetWriteBoundary,writeBoundaryMarkerAbsent:$sample.writeBoundaryMarkerAbsent,
   rollbackReservationAbsent:$sample.rollbackReservationAbsent,candidateOriginRevoked:$sample.candidateOriginRevoked,
   cloudflareHealth:$sample.cloudflareHealth,monitor:$sample.monitor}
' > "$STAGING"
chmod 600 "$STAGING"
mv -- "$STAGING" "$OUTPUT"
STAGING=""
gpg --batch --armor --local-user "$fingerprint" --detach-sign --output "${OUTPUT}.asc" "$OUTPUT"
verify_status="$(gpg --batch --status-fd 1 --verify "${OUTPUT}.asc" "$OUTPUT" 2>/dev/null)" ||
    fail 'Post-DNS soak signature read-back failed'
[ "$(awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" {print toupper($3)}' <<< "$verify_status")" = "$fingerprint" ] ||
    fail 'Post-DNS soak signature read-back signer mismatch'
printf 'SERVER_SWITCH_POST_DNS_SOAK release=%s target=%s duration=%s samples=%s result=PASS attestation=%s signature=%s\n' \
    "$EXPECTED_SHA" "$TARGET_IP" "$duration" "$sample_count" "$OUTPUT" "${OUTPUT}.asc"
