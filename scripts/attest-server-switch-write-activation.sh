#!/usr/bin/env bash
# Create the short-lived, exact-state activation evidence immediately before enabling writes.

set -Eeuo pipefail
umask 077

EXPECTED_SHA=""
TARGET_IP=""
SSH_ALIAS=""
POST_DNS_SOAK=""
POST_DNS_SOAK_SIGNATURE=""
TOKEN_ENV_FILE=""
OUTPUT=""
AUTH_FILE=""
STAGING_DIR=""
TRANSFER_PAYLOAD=""
PUBLISH_LOCK=""

fail() { printf 'ERROR: %s\n' "$1" >&2; exit 1; }
usage() {
    printf 'Usage: %s --expected-sha <40hex> --target-ip <ipv4> --ssh-alias <alias> --post-dns-soak <json> --post-dns-soak-signature <asc> --token-env-file <env> --output <json>\n' "$0"
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --expected-sha|--target-ip|--ssh-alias|--post-dns-soak|--post-dns-soak-signature|--token-env-file|--output)
            [ "$#" -ge 2 ] || fail "$1 requires a value"
            case "$1" in
                --expected-sha) EXPECTED_SHA="$2" ;;
                --target-ip) TARGET_IP="$2" ;;
                --ssh-alias) SSH_ALIAS="$2" ;;
                --post-dns-soak) POST_DNS_SOAK="$2" ;;
                --post-dns-soak-signature) POST_DNS_SOAK_SIGNATURE="$2" ;;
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
for command_name in base64 curl gpg jq node openssl realpath sha256sum ssh stat; do
    command -v "$command_name" >/dev/null 2>&1 || fail "Required command is unavailable: ${command_name}"
done
[ "$POST_DNS_SOAK_SIGNATURE" = "${POST_DNS_SOAK}.asc" ] ||
    fail 'Post-DNS soak signature must be the detached .asc sibling'
for path in "$POST_DNS_SOAK" "$POST_DNS_SOAK_SIGNATURE" "$TOKEN_ENV_FILE" "$OUTPUT"; do
    [[ "$path" == /* ]] || fail 'Artifact paths must be absolute'
done
[ ! -e "$OUTPUT" ] && [ ! -L "$OUTPUT" ] && [ ! -e "${OUTPUT}.asc" ] && [ ! -L "${OUTPUT}.asc" ] ||
    fail 'Write-activation output already exists'

require_private_file() {
    local path="$1" canonical owner mode
    [ -f "$path" ] && [ ! -L "$path" ] && [ -s "$path" ] ||
        fail 'Input must be a non-empty regular non-symlink file'
    canonical="$(realpath "$path")" || fail 'Input path cannot be canonicalized'
    [ "$canonical" = "$path" ] || fail 'Input path must already be canonical'
    owner="$(stat -c '%u' "$path" 2>/dev/null || stat -f '%u' "$path")"
    mode="$(stat -c '%a' "$path" 2>/dev/null || stat -f '%Lp' "$path")"
    [ "$owner" = "$(id -u)" ] && [ $((8#$mode & 077)) -eq 0 ] ||
        fail 'Input must be current-user-owned and owner-only'
}
require_private_parent() {
    local parent canonical owner mode
    parent="$(dirname "$1")"
    [ -d "$parent" ] && [ ! -L "$parent" ] || fail 'Output parent is unsafe'
    canonical="$(realpath "$parent")" || fail 'Output parent cannot be canonicalized'
    [ "$canonical" = "$parent" ] || fail 'Output path must not contain symlink or dot-segment traversal'
    owner="$(stat -c '%u' "$parent" 2>/dev/null || stat -f '%u' "$parent")"
    mode="$(stat -c '%a' "$parent" 2>/dev/null || stat -f '%Lp' "$parent")"
    [ "$owner" = "$(id -u)" ] && [ $((8#$mode & 077)) -eq 0 ] ||
        fail 'Output parent must be current-user-owned and owner-only'
}
require_private_file "$POST_DNS_SOAK"
require_private_file "$POST_DNS_SOAK_SIGNATURE"
require_private_file "$TOKEN_ENV_FILE"
require_private_parent "$OUTPUT"
PUBLISH_LOCK="${OUTPUT}.publish-lock"
mkdir -- "$PUBLISH_LOCK" 2>/dev/null || fail 'Write-activation output publication is already in progress'
chmod 700 "$PUBLISH_LOCK"

cleanup() {
    [ -z "$AUTH_FILE" ] || rm -f -- "$AUTH_FILE"
    [ -z "$TRANSFER_PAYLOAD" ] || rm -f -- "$TRANSFER_PAYLOAD"
    [ -z "$STAGING_DIR" ] || rm -rf -- "$STAGING_DIR"
    [ -z "$PUBLISH_LOCK" ] || rmdir -- "$PUBLISH_LOCK" 2>/dev/null || true
}
trap cleanup EXIT HUP INT TERM

[ "$(grep -Ec '^DNS_API_TOKEN=' "$TOKEN_ENV_FILE" || true)" -eq 1 ] ||
    fail 'Duplicate or malformed DNS_API_TOKEN entry'
dns_api_token="$(sed -n 's/^DNS_API_TOKEN=//p' "$TOKEN_ENV_FILE")"
[[ "$dns_api_token" =~ ^[A-Za-z0-9_-]+$ ]] && [ "${#dns_api_token}" -ge 20 ] && [ "${#dns_api_token}" -le 256 ] ||
    fail 'Token env file must contain one plain canonical DNS_API_TOKEN entry'
AUTH_FILE="$(mktemp "$(dirname "$OUTPUT")/.write-activation-cloudflare-auth.XXXXXX")"
printf 'Authorization: Bearer %s\n' "$dns_api_token" > "$AUTH_FILE"
chmod 600 "$AUTH_FILE"
unset dns_api_token

fingerprint="$(printf '%s' "${RELEASE_EVIDENCE_SIGNING_FINGERPRINT:-}" | tr '[:lower:]' '[:upper:]')"
[[ "$fingerprint" =~ ^[0-9A-F]{40}$ ]] || fail 'Pinned RELEASE_EVIDENCE fingerprint is required'
gpg --batch --list-secret-keys "$fingerprint" >/dev/null 2>&1 ||
    fail 'Pinned RELEASE_EVIDENCE private key is unavailable'
signature_status="$(gpg --batch --status-fd 1 --verify "$POST_DNS_SOAK_SIGNATURE" "$POST_DNS_SOAK" 2>/dev/null)" ||
    fail 'Signed post-DNS soak verification failed'
valid_count="$(awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" {n++} END {print n+0}' <<< "$signature_status")"
valid_fingerprint="$(awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" {print toupper($3)}' <<< "$signature_status")"
[ "$valid_count" -eq 1 ] && [ "$valid_fingerprint" = "$fingerprint" ] ||
    fail 'Signed post-DNS soak signer mismatch'

post_dns_soak_sha="$(sha256sum "$POST_DNS_SOAK" | awk '{print tolower($1)}')"
post_dns_soak_signature_sha="$(sha256sum "$POST_DNS_SOAK_SIGNATURE" | awk '{print tolower($1)}')"
now_epoch="$(date -u +%s)"
jq -e --arg sha "$EXPECTED_SHA" --arg ip "$TARGET_IP" '
  type == "object"
  and keys == ["candidateOriginRevoked","cloudflareDnsInventory","cloudflareHealth","commissioning","commissioningEvidenceSetSha256","dns","durationSeconds","images","kind","maxSampleGapSeconds","monitor","observedAt","observedFrom","result","rollbackReservationAbsent","sampleCount","schemaVersion","target","targetWriteBoundary","writeBoundaryMarkerAbsent","writeMode"]
  and .schemaVersion == 1 and .kind == "server-switch-post-dns-soak-attestation" and .result == "PASS"
  and .target.ip == $ip and .target.expectedSha == $sha
  and .target.repoPath == "/home/nerythdeploy/neryth"
  and (.target.hostname | test("^[a-z0-9.-]+$"))
  and (.target.machineIdSha256 | test("^[a-f0-9]{64}$"))
  and (.target.hostIdentitySha256 | test("^[a-f0-9]{64}$"))
  and (.images | keys == ["backend","frontend","worker"] and all(.[]; test("^sha256:[a-f0-9]{64}$")))
  and .writeMode == "blocked" and .commissioning == false
  and .targetWriteBoundary == "not-crossed" and .writeBoundaryMarkerAbsent == true
  and .rollbackReservationAbsent == true and .candidateOriginRevoked == true
  and .cloudflareHealth == {status:200,server:"cloudflare",cfRayPresent:true}
  and .dns.direction == "cutover" and .dns.from == "86.105.4.3" and .dns.to == $ip
  and .observedFrom == .dns.signatureVerifiedAt
  and (.monitor | keys == ["completedAt","completedEpoch","sha","sha256","status"])
  and .monitor.status == "passed" and .monitor.sha == $sha
  and (.monitor.sha256 | test("^[a-f0-9]{64}$"))
  and ((.monitor.completedAt | fromdateiso8601) == .monitor.completedEpoch)
  and (.durationSeconds | type == "number" and floor == . and . >= 3600)
  and (.sampleCount | type == "number" and floor == . and . >= 2)
  and (.maxSampleGapSeconds | type == "number" and floor == . and . >= 0 and . <= 120)
  and .sampleCount >= ((.durationSeconds / 120) | ceil)
  and (.cloudflareDnsInventory | keys == ["records","sha256","zoneId"])
  and (.cloudflareDnsInventory.zoneId | test("^[a-f0-9]{32}$"))
  and (.cloudflareDnsInventory.records | length == 4)
  and (.cloudflareDnsInventory.records | map({id,name}) | sort_by(.name)) == ([
    {id:"216c5c628b29b8958d7de3db35a6b704",name:"admin.neryth.com"},
    {id:"ed475d224790ff3232f91e9dddef8608",name:"app.neryth.com"},
    {id:"ce7f1e4a8a5928ec6ecf57e87776648d",name:"neryth.com"},
    {id:"b7c987cd3a56113ffceb8051e3f78ac2",name:"www.neryth.com"}] | sort_by(.name))
  and (.cloudflareDnsInventory.records | all(.[]; .type == "A" and .content == $ip and .proxied == true and .ttl == 1))
' "$POST_DNS_SOAK" >/dev/null || fail 'Signed post-DNS soak contract is invalid'
soak_inventory="$(jq -cS '.cloudflareDnsInventory.records' "$POST_DNS_SOAK")"
soak_inventory_sha="$(printf '%s\n' "$soak_inventory" | sha256sum | awk '{print tolower($1)}')"
[ "$soak_inventory_sha" = "$(jq -er '.cloudflareDnsInventory.sha256' "$POST_DNS_SOAK")" ] ||
    fail 'Signed post-DNS soak inventory digest is invalid'
soak_observed_at="$(jq -er '.observedAt' "$POST_DNS_SOAK")" || fail 'Post-DNS soak timestamp is invalid'
soak_observed_epoch="$(jq -er '.observedAt | fromdateiso8601' "$POST_DNS_SOAK")" ||
    fail 'Post-DNS soak timestamp is invalid'
soak_observed_from_epoch="$(jq -er '.observedFrom | fromdateiso8601' "$POST_DNS_SOAK")" ||
    fail 'Post-DNS soak start timestamp is invalid'
soak_duration="$(jq -er '.durationSeconds' "$POST_DNS_SOAK")"
[ "$soak_observed_epoch" -eq "$((soak_observed_from_epoch + soak_duration))" ] ||
    fail 'Post-DNS soak duration does not match its timestamps'
[ "$soak_observed_epoch" -le "$now_epoch" ] && [ "$((now_epoch - soak_observed_epoch))" -le 900 ] ||
    fail 'Signed post-DNS soak is stale or future-dated'

zone_id="$(jq -er '.cloudflareDnsInventory.zoneId' "$POST_DNS_SOAK")"
expected_records='[
  {"id":"216c5c628b29b8958d7de3db35a6b704","name":"admin.neryth.com"},
  {"id":"ed475d224790ff3232f91e9dddef8608","name":"app.neryth.com"},
  {"id":"ce7f1e4a8a5928ec6ecf57e87776648d","name":"neryth.com"},
  {"id":"b7c987cd3a56113ffceb8051e3f78ac2","name":"www.neryth.com"}
]'
ssh_host="$(ssh -G "$SSH_ALIAS" 2>/dev/null | awk '$1 == "hostname" {print $2; exit}')"
[ "$ssh_host" = "$TARGET_IP" ] || fail 'Pinned SSH alias does not resolve to the exact target IP'
ssh_user="$(ssh -G "$SSH_ALIAS" 2>/dev/null | awk '$1 == "user" {print $2; exit}')"
[ "$ssh_user" = nerythdeploy ] || fail 'Pinned SSH alias must use the exact nerythdeploy target user'

target_sample="$(ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$SSH_ALIAS" bash -s -- \
    '/home/nerythdeploy/neryth' "$EXPECTED_SHA" "$TARGET_IP" "$SSH_ALIAS" <<'REMOTE_WRITE_ACTIVATION_SAMPLE'
set -Eeuo pipefail
umask 077
project_dir="$1"; expected_sha="$2"; target_ip="$3"; ssh_alias="$4"
state_dir="${HOME}/.local/state/neryth"
env_file="${project_dir}/.env"; compose_file="${project_dir}/docker-compose.prod.yml"
manifest="${state_dir}/release-image-digests.json"; deployed="${state_dir}/deployed-sha"
marker="${state_dir}/server-switch-write-boundary-crossed.json"
reservation="${state_dir}/server-switch-prewrite-rollback-reservation.json"
fail() { printf 'ERROR: write-activation target sample %s\n' "$1" >&2; exit 1; }
for ambient in COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES COMPOSE_PATH_SEPARATOR \
    DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG DOCKER_CERT_PATH DOCKER_TLS_VERIFY; do
  [ "${!ambient+x}" != x ] || fail "inherited Docker/Compose routing variable: ${ambient}"
done
context="$(docker context show 2>/dev/null)" || fail 'Docker context cannot be resolved'
[ "$context" = default ] || fail 'Docker context is not the canonical local default'
metadata="$(docker context inspect default 2>/dev/null)" || fail 'Docker default context cannot be inspected'
jq -e 'type == "array" and length == 1 and .[0].Name == "default"
  and .[0].Endpoints.docker.Host == "unix:///var/run/docker.sock"
  and .[0].Endpoints.docker.SkipTLSVerify == false' <<< "$metadata" >/dev/null ||
  fail 'Docker default context is not bound to the canonical local Unix socket'
exec 9>"/tmp/neryth-deploy.lock"
flock -n 9 || fail 'deploy lock is busy'
[ "$project_dir" = '/home/nerythdeploy/neryth' ] || fail 'repository path is not canonical'
[ ! -e "$marker" ] && [ ! -L "$marker" ] || fail 'write boundary marker exists'
[ ! -e "$reservation" ] && [ ! -L "$reservation" ] || fail 'rollback reservation exists'
for file in "$env_file" "$manifest" "$deployed"; do
  [ -f "$file" ] && [ ! -L "$file" ] && [ "$(stat -c '%u' "$file")" = "$(id -u)" ] && [ "$(stat -c '%a' "$file")" = 600 ] ||
    fail "unsafe required file: ${file}"
done
[ "$(grep -Ec '^CUTOVER_WRITE_MODE=' "$env_file" || true)" -eq 1 ]
[ "$(grep -Fxc 'CUTOVER_WRITE_MODE=blocked' "$env_file" || true)" -eq 1 ]
[ "$(grep -Ec '^CUTOVER_CONTROL_PLANE_COMMISSIONING=' "$env_file" || true)" -eq 1 ]
[ "$(grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false' "$env_file" || true)" -eq 1 ]
[ "$(grep -Ec '^SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=' "$env_file" || true)" -eq 0 ]
[ "$(grep -Ec '^SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=' "$env_file" || true)" -eq 0 ]
cd "$project_dir"
[ "$(git rev-parse HEAD)" = "$expected_sha" ] && [ -z "$(git status --porcelain --untracked-files=no)" ]
[ "$(tr -d '[:space:]' < "$deployed")" = "$expected_sha" ]
images="$(jq -cer --arg sha "$expected_sha" '.version == 1 and .sha == $sha
  | .images | select(keys == ["backend","frontend","worker"] and all(.[]; test("^sha256:[a-f0-9]{64}$")))' "$manifest")"
for service in backend worker; do
  service_id="$(docker compose -f "$compose_file" ps -q "$service")"; [ -n "$service_id" ]
  service_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$service_id")"
  [ "$(grep -Ec '^CUTOVER_WRITE_MODE=' <<< "$service_env" || true)" -eq 1 ]
  [ "$(grep -Fxc 'CUTOVER_WRITE_MODE=blocked' <<< "$service_env" || true)" -eq 1 ]
  [ "$(docker inspect --format '{{.Image}}' "$service_id")" = "$(jq -r --arg service "$service" '.[$service]' <<< "$images")" ]
done
backend_id="$(docker compose -f "$compose_file" ps -q backend)"
backend_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$backend_id")"
[ "$(grep -Ec '^CUTOVER_CONTROL_PLANE_COMMISSIONING=' <<< "$backend_env" || true)" -eq 1 ]
[ "$(grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false' <<< "$backend_env" || true)" -eq 1 ]
frontend_id="$(docker compose -f "$compose_file" ps -q frontend)"; [ -n "$frontend_id" ]
[ "$(docker inspect --format '{{.Image}}' "$frontend_id")" = "$(jq -r '.frontend' <<< "$images")" ]
frontend_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$frontend_id")"
[ "$(grep -Fxc 'SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=127.0.0.1/32' <<< "$frontend_env" || true)" -eq 1 ]
[ "$(grep -Fxc 'SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=neryth-candidate-origin-access-disabled' <<< "$frontend_env" || true)" -eq 1 ]
hostname_value="$(hostname -f 2>/dev/null || hostname)"; hostname_value="$(printf '%s' "$hostname_value" | tr '[:upper:]' '[:lower:]')"
machine_id="$(tr -d '[:space:]' < /etc/machine-id | tr '[:upper:]' '[:lower:]')"
[[ "$machine_id" =~ ^[a-f0-9]{32}$ ]] || fail 'machine identity is invalid'
host_identity="$(printf '%s\n%s\n%s\n' "$machine_id" "$hostname_value" "$expected_sha" | sha256sum | awk '{print tolower($1)}')"
sampled_epoch="$(date -u +%s)"
sampled_at="$(node -e 'process.stdout.write(new Date(Number(process.argv[1]) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"))' "$sampled_epoch")"
jq -nc --arg sha "$expected_sha" --arg ip "$target_ip" --arg sshAlias "$ssh_alias" \
  --arg hostname "$hostname_value" --arg machineSha "$(sha256sum /etc/machine-id | awk '{print tolower($1)}')" \
  --arg hostIdentity "$host_identity" --arg sampledAt "$sampled_at" --argjson sampledEpoch "$sampled_epoch" \
  --argjson images "$images" '
  {target:{ip:$ip,expectedSha:$sha,hostname:$hostname,machineIdSha256:$machineSha,
    hostIdentitySha256:$hostIdentity,sshAlias:$sshAlias,repoPath:"/home/nerythdeploy/neryth"},
   sampledAt:$sampledAt,sampledEpoch:$sampledEpoch,images:$images,writeMode:"blocked",commissioning:false,
   targetWriteBoundary:"not-crossed",writeBoundaryMarkerAbsent:true,rollbackReservationAbsent:true,
   candidateOriginRevoked:true}
'
REMOTE_WRITE_ACTIVATION_SAMPLE
)" || fail 'Fresh target write-activation sample failed'

# The provider read-back is intentionally last. Its completion time becomes the
# signed observation time so a slow SSH sample cannot make stale DNS state look fresh.
cloudflare_response="$(curl --fail-with-body --silent --show-error --request GET --connect-timeout 5 --max-time 10 \
    --header "@$AUTH_FILE" "https://api.cloudflare.com/client/v4/zones/${zone_id}/dns_records?type=A&per_page=100")" ||
    fail 'Cloudflare DNS activation read-back request failed'
dns_sampled_epoch="$(date -u +%s)"
dns_sampled_at="$(node -e 'process.stdout.write(new Date(Number(process.argv[1]) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"))' "$dns_sampled_epoch")"
jq -e '.success == true and (.errors | length == 0)' <<< "$cloudflare_response" >/dev/null ||
    fail 'Cloudflare DNS activation read-back returned an unsuccessful response'
dns_records="$(jq -cS '.result | sort_by(.name) | map({id,name,type,content,proxied,ttl})' <<< "$cloudflare_response")"
jq -e --arg ip "$TARGET_IP" --argjson expected "$expected_records" '
  length == 4 and map({id,name}) == ($expected | sort_by(.name))
  and all(.[]; .type == "A" and .content == $ip and .proxied == true and .ttl == 1)
' <<< "$dns_records" >/dev/null || fail 'Cloudflare DNS activation inventory drifted'
dns_inventory_sha="$(printf '%s\n' "$dns_records" | sha256sum | awk '{print tolower($1)}')"
[ "$dns_inventory_sha" = "$soak_inventory_sha" ] ||
    fail 'Cloudflare DNS activation inventory differs from the signed post-DNS soak inventory'

soak_target="$(jq -cS '.target' "$POST_DNS_SOAK")"
soak_images="$(jq -cS '.images' "$POST_DNS_SOAK")"
jq -e --arg sha "$EXPECTED_SHA" --arg ip "$TARGET_IP" --arg sshAlias "$SSH_ALIAS" \
    --argjson soakTarget "$soak_target" --argjson soakImages "$soak_images" --argjson now "$dns_sampled_epoch" '
  type == "object"
  and keys == ["candidateOriginRevoked","commissioning","images","rollbackReservationAbsent","sampledAt","sampledEpoch","target","targetWriteBoundary","writeBoundaryMarkerAbsent","writeMode"]
  and .target == $soakTarget and .target.ip == $ip and .target.expectedSha == $sha and .target.sshAlias == $sshAlias
  and .images == $soakImages
  and .writeMode == "blocked" and .commissioning == false and .targetWriteBoundary == "not-crossed"
  and .writeBoundaryMarkerAbsent == true and .rollbackReservationAbsent == true and .candidateOriginRevoked == true
  and (.sampledEpoch | type == "number" and floor == . and . <= $now and ($now - .) <= 15)
  and ((.sampledAt | fromdateiso8601) == .sampledEpoch)
' <<< "$target_sample" >/dev/null || fail 'Fresh target write-activation sample contract is invalid'

nonce="$(openssl rand -hex 32)" || fail 'Write-activation nonce generation failed'
[[ "$nonce" =~ ^[a-f0-9]{64}$ ]] || fail 'Write-activation nonce must be random lowercase 64-hex'
observed_epoch="$dns_sampled_epoch"
expires_epoch="$((observed_epoch + 60))"
observed_at="$dns_sampled_at"
expires_at="$(node -e 'process.stdout.write(new Date(Number(process.argv[1]) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"))' "$expires_epoch")"

STAGING_DIR="$(mktemp -d "$(dirname "$OUTPUT")/.write-activation.XXXXXX")"
staged_attestation="${STAGING_DIR}/attestation.json"
staged_signature="${STAGING_DIR}/attestation.json.asc"
jq -n -S --arg expectedSha "$EXPECTED_SHA" --arg targetIp "$TARGET_IP" --arg nonce "$nonce" \
  --arg observedAt "$observed_at" --arg expiresAt "$expires_at" \
  --arg soakAttestationSha "$post_dns_soak_sha" --arg soakSignatureSha "$post_dns_soak_signature_sha" \
  --arg soakObservedAt "$soak_observed_at" --arg zoneId "$zone_id" --arg dnsInventorySha "$dns_inventory_sha" \
  --argjson records "$dns_records" --argjson sample "$target_sample" '
  {schemaVersion:1,kind:"server-switch-write-activation-attestation",result:"PASS",
   expectedSha:$expectedSha,targetIp:$targetIp,nonce:$nonce,observedAt:$observedAt,expiresAt:$expiresAt,
   postDnsSoak:{attestationSha256:$soakAttestationSha,signatureSha256:$soakSignatureSha,observedAt:$soakObservedAt},
   cloudflareDnsInventory:{zoneId:$zoneId,sampledAt:$observedAt,sha256:$dnsInventorySha,records:$records},
   target:$sample.target,images:$sample.images,writeMode:"blocked",commissioning:false,
   targetWriteBoundary:"not-crossed",writeBoundaryMarkerAbsent:true,rollbackReservationAbsent:true,
   candidateOriginRevoked:true}
' > "$staged_attestation"
chmod 600 "$staged_attestation"
gpg --batch --armor --local-user "$fingerprint" --detach-sign --output "$staged_signature" "$staged_attestation"
chmod 600 "$staged_signature"
generated_status="$(gpg --batch --status-fd 1 --verify "$staged_signature" "$staged_attestation" 2>/dev/null)" ||
    fail 'Write-activation signature read-back failed'
[ "$(awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" {n++} END {print n+0}' <<< "$generated_status")" -eq 1 ] &&
  [ "$(awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" {print toupper($3)}' <<< "$generated_status")" = "$fingerprint" ] ||
    fail 'Write-activation signature read-back signer mismatch'

attestation_sha="$(sha256sum "$staged_attestation" | awk '{print tolower($1)}')"
signature_sha="$(sha256sum "$staged_signature" | awk '{print tolower($1)}')"
TRANSFER_PAYLOAD="$(mktemp "$(dirname "$OUTPUT")/.write-activation-transfer.XXXXXX")"
jq -n --rawfile attestation "$staged_attestation" --rawfile signature "$staged_signature" '
  {attestationBase64:($attestation | @base64),signatureBase64:($signature | @base64)}
' > "$TRANSFER_PAYLOAD"
chmod 600 "$TRANSFER_PAYLOAD"

# This program is intentionally expanded by the remote shell, not by this workstation shell.
# shellcheck disable=SC2016
remote_transfer_script='set -Eeuo pipefail
umask 077
expected_sha="$1"; nonce="$2"; attestation_sha="$3"; signature_sha="$4"; release_fingerprint="$5"
state_dir="${HOME}/.local/state/neryth"
canonical="${state_dir}/server-switch-write-activation-evidence"
boundary_marker="${state_dir}/server-switch-write-boundary-crossed.json"
rollback_reservation="${state_dir}/server-switch-prewrite-rollback-reservation.json"
staging=""
fail() { printf "ERROR: write-activation transfer %s\n" "$1" >&2; exit 1; }
cleanup() { [ -z "$staging" ] || rm -rf -- "$staging"; }
trap cleanup EXIT HUP INT TERM
exec 9>/tmp/neryth-deploy.lock
flock -x 9
[ -d "$state_dir" ] && [ ! -L "$state_dir" ] && [ "$(stat -c "%u" "$state_dir")" = "$(id -u)" ] || fail "state directory is unsafe"
[ ! -e "$boundary_marker" ] && [ ! -L "$boundary_marker" ] || fail "write boundary is already crossed"
[ ! -e "$rollback_reservation" ] && [ ! -L "$rollback_reservation" ] || fail "rollback reservation is active"
[ "$(grep -Ec "^CUTOVER_WRITE_MODE=" /home/nerythdeploy/neryth/.env || true)" -eq 1 ] &&
  [ "$(grep -Fxc "CUTOVER_WRITE_MODE=blocked" /home/nerythdeploy/neryth/.env || true)" -eq 1 ] || fail "target write mode is not exactly blocked"
[ "$(grep -Ec "^CUTOVER_CONTROL_PLANE_COMMISSIONING=" /home/nerythdeploy/neryth/.env || true)" -eq 1 ] &&
  [ "$(grep -Fxc "CUTOVER_CONTROL_PLANE_COMMISSIONING=false" /home/nerythdeploy/neryth/.env || true)" -eq 1 ] || fail "target commissioning state is not exactly false"
if [ -e "$canonical" ] || [ -L "$canonical" ]; then
  [ -d "$canonical" ] && [ ! -L "$canonical" ] &&
    [ "$(stat -c "%u" "$canonical")" = "$(id -u)" ] && [ "$(stat -c "%a" "$canonical")" = 700 ] ||
      fail "existing canonical activation directory is unsafe"
  existing_attestation="${canonical}/attestation.json"
  existing_signature="${canonical}/attestation.json.asc"
  [ "$(find "$canonical" -mindepth 1 -maxdepth 1 -printf "%f\n" | LC_ALL=C sort)" = "$(printf "attestation.json\nattestation.json.asc")" ] ||
    fail "existing canonical activation directory has unexpected entries"
  for existing_file in "$existing_attestation" "$existing_signature"; do
    [ -f "$existing_file" ] && [ ! -L "$existing_file" ] &&
      [ "$(stat -c "%u" "$existing_file")" = "$(id -u)" ] &&
      [ "$(stat -c "%a" "$existing_file")" = 600 ] &&
      [ "$(stat -c "%h" "$existing_file")" = 1 ] || fail "existing canonical activation file is unsafe"
  done
  existing_status="$(gpg --batch --status-fd 1 --verify "$existing_signature" "$existing_attestation" 2>/dev/null)" ||
    fail "existing canonical activation signature is invalid"
  [ "$(awk "\$1 == \"[GNUPG:]\" && \$2 == \"VALIDSIG\" {n++} END {print n+0}" <<< "$existing_status")" -eq 1 ] &&
    [ "$(awk "\$1 == \"[GNUPG:]\" && \$2 == \"VALIDSIG\" {print toupper(\$3)}" <<< "$existing_status")" = "$release_fingerprint" ] ||
      fail "existing canonical activation signer mismatch"
  existing_nonce="$(jq -er ".nonce | select(type == \"string\")" "$existing_attestation")" || fail "existing activation nonce is invalid"
  existing_expires_at="$(jq -er ".expiresAt | select(type == \"string\")" "$existing_attestation")" || fail "existing activation expiry is invalid"
  [[ "$existing_nonce" =~ ^[a-f0-9]{64}$ ]] || fail "existing activation nonce is invalid"
  existing_expires_epoch="$(date -u -d "$existing_expires_at" +%s 2>/dev/null)" || fail "existing activation expiry is invalid"
  [ "$existing_expires_epoch" -lt "$(date -u +%s)" ] || fail "canonical activation evidence is still live"
  expired="${state_dir}/server-switch-write-activation-expired-${existing_nonce}"
  [ ! -e "$expired" ] && [ ! -L "$expired" ] || fail "expired activation audit already exists"
  mv -T -n -- "$canonical" "$expired"
  [ ! -e "$canonical" ] && [ -d "$expired" ] && [ ! -L "$expired" ] || fail "expired activation archival lost its no-clobber race"
fi
staging="$(mktemp -d "${state_dir}/.write-activation-transfer.XXXXXX")"
payload="${staging}/payload.json"; cat > "$payload"; chmod 600 "$payload"
jq -e "type == \"object\" and keys == [\"attestationBase64\",\"signatureBase64\"] and all(.[]; type == \"string\")" "$payload" >/dev/null || fail "transfer payload is invalid"
jq -r .attestationBase64 "$payload" | base64 -d > "${staging}/attestation.json"
jq -r .signatureBase64 "$payload" | base64 -d > "${staging}/attestation.json.asc"
chmod 600 "${staging}/attestation.json" "${staging}/attestation.json.asc"
[ "$(sha256sum "${staging}/attestation.json" | awk "{print tolower(\$1)}")" = "$attestation_sha" ] || fail "attestation digest mismatch"
[ "$(sha256sum "${staging}/attestation.json.asc" | awk "{print tolower(\$1)}")" = "$signature_sha" ] || fail "signature digest mismatch"
jq -e --arg sha "$expected_sha" --arg nonce "$nonce" ".expectedSha == \$sha and .nonce == \$nonce and .commissioning == false" "${staging}/attestation.json" >/dev/null || fail "attestation binding mismatch"
rm -f -- "$payload"
[ ! -e "$canonical" ] && [ ! -L "$canonical" ] || fail "canonical activation evidence appeared during transfer"
mv -T -n -- "$staging" "$canonical"
[ ! -e "$staging" ] && [ -d "$canonical" ] && [ ! -L "$canonical" ] || fail "canonical activation evidence publication lost its no-clobber race"
staging=""
printf "SERVER_SWITCH_WRITE_ACTIVATION_TRANSFER attestation_sha256=%s signature_sha256=%s result=PASS\n" "$attestation_sha" "$signature_sha"'
transfer_result="$(ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$SSH_ALIAS" bash -c "$remote_transfer_script" -- \
    "$EXPECTED_SHA" "$nonce" "$attestation_sha" "$signature_sha" "$fingerprint" < "$TRANSFER_PAYLOAD")" ||
    fail 'Canonical write-activation evidence transfer failed'
[ "$transfer_result" = "SERVER_SWITCH_WRITE_ACTIVATION_TRANSFER attestation_sha256=${attestation_sha} signature_sha256=${signature_sha} result=PASS" ] ||
    fail 'Canonical write-activation evidence transfer acknowledgement is invalid'

[ ! -e "$OUTPUT" ] && [ ! -L "$OUTPUT" ] && [ ! -e "${OUTPUT}.asc" ] && [ ! -L "${OUTPUT}.asc" ] ||
    fail 'Write-activation output appeared during publication'
mv -n -- "$staged_signature" "${OUTPUT}.asc"
[ ! -e "$staged_signature" ] || fail 'Write-activation signature publication lost its no-clobber race'
if ! mv -n -- "$staged_attestation" "$OUTPUT" || [ -e "$staged_attestation" ]; then
    [ "$(sha256sum "${OUTPUT}.asc" | awk '{print tolower($1)}')" != "$signature_sha" ] || rm -f -- "${OUTPUT}.asc"
    fail 'Write-activation attestation publication lost its no-clobber race'
fi
rm -rf -- "$STAGING_DIR"
STAGING_DIR=""
printf 'SERVER_SWITCH_WRITE_ACTIVATION release=%s target=%s observed_at=%s expires_at=%s result=PASS attestation=%s signature=%s\n' \
    "$EXPECTED_SHA" "$TARGET_IP" "$observed_at" "$expires_at" "$OUTPUT" "${OUTPUT}.asc"
