#!/usr/bin/env bash
# Revalidate the signed external candidate gate immediately before DNS mutation.

set -euo pipefail
umask 077

EXPECTED_SHA=""
TARGET_IP=""
RECEIPT=""
SIGNATURE=""
REVOCATION_EVIDENCE=""
REVOCATION_SIGNATURE=""
COMMISSIONING_EVIDENCE_DIR=""

fail() {
    printf 'ERROR: %s\n' "$1" >&2
    exit 1
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --expected-sha|--target-ip|--receipt|--signature|--revocation-evidence|--revocation-signature|--commissioning-evidence-dir)
            [ "$#" -ge 2 ] || fail "$1 requires a value."
            case "$1" in
                --expected-sha) EXPECTED_SHA="$2" ;;
                --target-ip) TARGET_IP="$2" ;;
                --receipt) RECEIPT="$2" ;;
                --signature) SIGNATURE="$2" ;;
                --revocation-evidence) REVOCATION_EVIDENCE="$2" ;;
                --revocation-signature) REVOCATION_SIGNATURE="$2" ;;
                --commissioning-evidence-dir) COMMISSIONING_EVIDENCE_DIR="$2" ;;
            esac
            shift 2
            ;;
        *) fail "Unknown argument: $1" ;;
    esac
done

[[ "$COMMISSIONING_EVIDENCE_DIR" == /* ]] && [ -d "$COMMISSIONING_EVIDENCE_DIR" ] && [ ! -L "$COMMISSIONING_EVIDENCE_DIR" ] || fail 'Commissioning evidence directory must be an absolute non-symlink directory.'

[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || fail 'Expected SHA must be lowercase 40-hex.'
node -e 'process.exit(require("node:net").isIP(process.argv[1]) ? 0 : 1)' "$TARGET_IP" || fail 'Target IP is invalid.'
for input in "$RECEIPT" "$SIGNATURE" "$REVOCATION_EVIDENCE" "$REVOCATION_SIGNATURE"; do
    [[ "$input" == /* ]] && [ -f "$input" ] && [ ! -L "$input" ] || fail 'Receipt and signature must be absolute regular files.'
    stat_result=''
    if ! stat_result="$(stat -c '%a %u' "$input" 2>/dev/null)"; then
        stat_result="$(stat -f '%Lp %u' "$input" 2>/dev/null)" || fail 'Unable to verify receipt file metadata.'
    fi
    read -r mode owner <<< "$stat_result"
    [ "$owner" = "$(id -u)" ] || fail 'Receipt and signature must be owned by the current user.'
    (( (8#$mode & 8#077) == 0 )) || fail 'Receipt and signature must not grant group or other permissions.'
done
[ "$SIGNATURE" = "${RECEIPT}.asc" ] || fail 'Candidate signature must be the detached .asc sibling.'
[ "$REVOCATION_SIGNATURE" = "${REVOCATION_EVIDENCE}.asc" ] || fail 'Revocation signature must be the detached .asc sibling.'

fingerprint="$(printf '%s' "${RELEASE_EVIDENCE_SIGNING_FINGERPRINT:-}" | tr '[:lower:]' '[:upper:]')"
[[ "$fingerprint" =~ ^[0-9A-F]{40}$ ]] || fail 'Pinned evidence signing fingerprint is required.'
valid_fingerprint="$(gpg --batch --status-fd 1 --verify "$SIGNATURE" "$RECEIPT" 2>/dev/null \
    | awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" { print toupper($3); exit }')"
[ "$valid_fingerprint" = "$fingerprint" ] || fail 'Candidate receipt signature fingerprint mismatch.'
valid_revocation_fingerprint="$(gpg --batch --status-fd 1 --verify "$REVOCATION_SIGNATURE" "$REVOCATION_EVIDENCE" 2>/dev/null \
    | awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" { print toupper($3); exit }')"
[ "$valid_revocation_fingerprint" = "$fingerprint" ] || fail 'Candidate revocation signature fingerprint mismatch.'

now_epoch="$(date -u '+%s')"
created_epoch="$(jq -er '.createdAt | fromdateiso8601' "$RECEIPT")" || fail 'Candidate receipt timestamp is invalid.'
age=$((now_epoch - created_epoch))
[ "$age" -ge 0 ] && [ "$age" -le 86400 ] || fail 'Candidate receipt is stale or future-dated.'
revoked_epoch="$(jq -er '.revokedAt | fromdateiso8601' "$REVOCATION_EVIDENCE")" || fail 'Candidate revocation timestamp is invalid.'
revocation_age=$((now_epoch - revoked_epoch))
[ "$revocation_age" -ge 0 ] && [ "$revocation_age" -le 86400 ] || fail 'Candidate revocation evidence is stale or future-dated.'
[ "$revoked_epoch" -ge "$created_epoch" ] || fail 'Candidate revocation must postdate the candidate receipt core.'
recovery_revoked_epoch="$(jq -er '.recoveryKeyRevocation.revokedAt | fromdateiso8601' "$RECEIPT")" ||
    fail 'Recovery-key revocation timestamp is invalid.'
[ "$recovery_revoked_epoch" -le "$created_epoch" ] && [ "$((now_epoch - recovery_revoked_epoch))" -le 86400 ] ||
    fail 'Recovery-key revocation must be fresh and predate the candidate gate.'
candidate_core_sha256="$(jq -cS 'del(.revocation)' "$RECEIPT" | sha256sum | awk '{print tolower($1)}')"
revocation_evidence_sha256="$(sha256sum "$REVOCATION_EVIDENCE" | awk '{print tolower($1)}')"
revocation_signature_sha256="$(sha256sum "$REVOCATION_SIGNATURE" | awk '{print tolower($1)}')"

commissioning_expected='["provision","activate","reset"]'
jq -e --argjson expected "$commissioning_expected" '
  (.commissioning | type == "array" and length == 3 and map(.phase) == $expected)
  and (.commissioning | all(.[]; (keys == ["evidenceSha256","phase","revocationEvidenceSha256","revocationSignatureSha256"])
       and ([.evidenceSha256,.revocationEvidenceSha256,.revocationSignatureSha256] | all(test("^[a-f0-9]{64}$")))))
' "$RECEIPT" >/dev/null || fail 'Candidate receipt commissioning bindings are invalid.'
previous_phase_epoch=0
for phase in provision activate reset; do
  phase_evidence="${COMMISSIONING_EVIDENCE_DIR}/commission-identity-email-${phase}-${EXPECTED_SHA}.json"
  phase_revocation="${COMMISSIONING_EVIDENCE_DIR}/commission-origin-revocation-${phase}-${EXPECTED_SHA}.json"
  phase_signature="${phase_revocation}.asc"
  for input in "$phase_evidence" "$phase_revocation" "$phase_signature"; do
    [ -f "$input" ] && [ ! -L "$input" ] || fail "Commissioning ${phase} artifact is missing or unsafe."
    phase_stat=''
    phase_stat="$(stat -c '%a %u' "$input" 2>/dev/null || stat -f '%Lp %u' "$input" 2>/dev/null)" || fail "Commissioning ${phase} artifact metadata is unreadable."
    read -r phase_mode phase_owner <<< "$phase_stat"
    [ "$phase_owner" = "$(id -u)" ] && [ "$phase_mode" = 600 ] || fail "Commissioning ${phase} artifact metadata is unsafe."
  done
  phase_fingerprint="$(gpg --batch --status-fd 1 --verify "$phase_signature" "$phase_revocation" 2>/dev/null | awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" {print toupper($3); exit}')"
  [ "$phase_fingerprint" = "$fingerprint" ] || fail "Commissioning ${phase} signature fingerprint mismatch."
  phase_evidence_sha="$(sha256sum "$phase_evidence" | awk '{print tolower($1)}')"
  phase_revocation_sha="$(sha256sum "$phase_revocation" | awk '{print tolower($1)}')"
  phase_signature_sha="$(sha256sum "$phase_signature" | awk '{print tolower($1)}')"
  jq -e --arg sha "$EXPECTED_SHA" --arg phase "$phase" --arg ip "$TARGET_IP" --arg evidenceSha "$phase_evidence_sha" \
    --arg revocationSha "$phase_revocation_sha" --arg signatureSha "$phase_signature_sha" '
      .schema_version == 1 and .kind == "identity-email-commissioning" and .mode == "live" and .phase == $phase and .status == "passed" and .release_sha == $sha
    ' "$phase_evidence" >/dev/null || fail "Commissioning ${phase} evidence contract is invalid."
  phase_revoked_at="$(jq -er '.revokedAt' "$phase_revocation")" || fail "Commissioning ${phase} revocation timestamp is invalid."
  phase_revoked_epoch="$(jq -nr --arg value "$phase_revoked_at" '$value | fromdateiso8601' 2>/dev/null || true)"
  [[ "$phase_revoked_epoch" =~ ^[0-9]+$ ]] && [ "$phase_revoked_epoch" -le "$now_epoch" ] && [ "$((now_epoch - phase_revoked_epoch))" -le 86400 ] && [ "$phase_revoked_epoch" -ge "$previous_phase_epoch" ] && [ "$phase_revoked_epoch" -le "$created_epoch" ] || fail "Commissioning ${phase} revocation timestamp is stale, future, or out of order."
  previous_phase_epoch="$phase_revoked_epoch"
  jq -e --arg sha "$EXPECTED_SHA" --arg phase "$phase" --arg ip "$TARGET_IP" --arg evidenceSha "$phase_evidence_sha" --argjson images "$(jq -c '.images' "$RECEIPT")" --argjson recovery "$(jq -c '.recoveryKeyRevocation' "$RECEIPT")" '
    .schemaVersion == 1 and .kind == "server-switch-commissioning-origin-revocation" and .expectedSha == $sha and .phase == $phase
    and .commissioning == false
    and .target.ip == $ip and .runResult == ("PASSED_COMMISSIONING_" + $phase) and .commissionEvidenceSha256 == $evidenceSha
    and .images == $images and .recoveryKeyRevocation == $recovery
    and .runtime == {frontendRecreated:true,envKeysAbsent:true,sourceCidr:"127.0.0.1/32",attestation:"disabled"}
    and .negativeProbes == {noHeader:"CONNECTION_ABORTED",wrongHeader:"CONNECTION_ABORTED"}
    and .cloudflareHealth == {status:200,server:"cloudflare",cfRayPresent:true} and .secretTransferRemoved == true
  ' "$phase_revocation" >/dev/null || fail "Commissioning ${phase} revocation contract is invalid."
  jq -e --arg phase "$phase" --arg evidenceSha "$phase_evidence_sha" --arg revocationSha "$phase_revocation_sha" --arg signatureSha "$phase_signature_sha" '
    .commissioning[] | select(.phase == $phase) | .evidenceSha256 == $evidenceSha and .revocationEvidenceSha256 == $revocationSha and .revocationSignatureSha256 == $signatureSha
  ' "$RECEIPT" >/dev/null || fail "Commissioning ${phase} receipt digest binding is invalid."
done

jq -e --arg sha "$EXPECTED_SHA" --arg ip "$TARGET_IP" --arg releaseSigner "$fingerprint" \
  --arg coreSha "$candidate_core_sha256" \
  --arg revocationEvidenceSha "$revocation_evidence_sha256" \
  --arg revocationSignatureSha "$revocation_signature_sha256" \
  --arg revokedAt "$(jq -er '.revokedAt' "$REVOCATION_EVIDENCE")" '
  .schemaVersion == 1
  and .kind == "server-switch-candidate-gate"
  and .profile == "server-switch-candidate-100vu"
  and .result == "PASS"
  and .expectedSha == $sha
  and .target.ip == $ip
  and (.target.sshAlias | type == "string" and test("^[A-Za-z0-9._-]+$"))
  and .target.deployUser == "nerythdeploy"
  and .target.repoPath == "/home/nerythdeploy/neryth"
  and .target.stateDir == "/home/nerythdeploy/.local/state/neryth"
  and .schedule.vus == 100
  and .schedule.soakDurationSeconds == 1800
  and .schedule.observedRunDurationMs >= 1800000
  and .schedule.hostOverride == true
  and .metrics.p95Ms < 400
  and .metrics.failureRate < 0.005
  and .metrics.httpFailureRate < 0.005
  and .metrics.responses429 == 0
  and .metrics.droppedIterations == 0
  and .hostile.tenantAttempts == 1 and .hostile.tenantFailures == 0
  and .hostile.facilityAttempts == 1 and .hostile.facilityFailures == 0
  and .hostile.rbacAttempts == 1 and .hostile.rbacFailures == 0
  and .resources.samples >= 118
  and .resources.observedSpanSeconds >= 1780
  and .resources.maxLoad1PerCore < 0.85
  and .resources.maxMemoryUsedPercent < 85
  and .resources.maxDiskUsedPercent < 80
  and .resources.maxContainerMemoryUsedPercent < 80
  and (.images | keys | sort) == (["backend", "frontend", "worker"] | sort)
  and (.images | all(.[]; type == "string" and test("^sha256:[a-f0-9]{64}$")))
  and (.recoveryKeyRevocation | keys == ["backupSetId","digestSha256","hostIdentitySha256","readback","receiptSha256","recoveryEncryptionSubkeyFingerprint","recoveryEncryptionSubkeyKeygrip","recoveryRecipientFingerprint","releaseEvidenceSignerFingerprint","revokedAt","sourceBackupSignerFingerprint","targetBackupSignerFingerprint"])
  and ([.recoveryKeyRevocation.receiptSha256,.recoveryKeyRevocation.digestSha256,.recoveryKeyRevocation.hostIdentitySha256]
       | all(.[]; test("^[a-f0-9]{64}$")))
  and (.recoveryKeyRevocation.backupSetId | test("^predeploy_[0-9]{8}_[0-9]{6}$"))
  and ([.recoveryKeyRevocation.sourceBackupSignerFingerprint,.recoveryKeyRevocation.recoveryRecipientFingerprint,
        .recoveryKeyRevocation.recoveryEncryptionSubkeyFingerprint,.recoveryKeyRevocation.targetBackupSignerFingerprint,
        .recoveryKeyRevocation.releaseEvidenceSignerFingerprint] as $fps
       | all($fps[]; test("^[0-9A-F]{40}$")) and (($fps | unique | length) == 5))
  and .recoveryKeyRevocation.releaseEvidenceSignerFingerprint == $releaseSigner
  and (.recoveryKeyRevocation.recoveryEncryptionSubkeyKeygrip | test("^[0-9A-F]{40}$"))
  and (.recoveryKeyRevocation.readback.sourceBackupSecretComponentsBefore | type == "number" and . >= 0 and floor == .)
  and .recoveryKeyRevocation.readback.sourceBackupSecretComponentsRemaining == 0
  and .recoveryKeyRevocation.readback.recoverySecretComponentsRemaining == 0
  and .recoveryKeyRevocation.readback.releaseEvidenceSecretComponentsRemaining == 0
  and (.recoveryKeyRevocation.readback.targetBackupSecretComponentsPresent | type == "number" and . > 0 and floor == .)
  and ([.recoveryKeyRevocation.readback.sourceBackupPublicKeyPresent,
        .recoveryKeyRevocation.readback.recoveryPublicKeyPresent,
        .recoveryKeyRevocation.readback.recoveryEncryptionPublicSubkeyPresent,
        .recoveryKeyRevocation.readback.targetBackupPublicKeyPresent,
        .recoveryKeyRevocation.readback.releaseEvidencePublicKeyPresent] | all(.[]; . == true))
  and (.revocation | keys == ["candidateCoreSha256","evidenceSha256","revokedAt","signatureSha256"])
  and .revocation.candidateCoreSha256 == $coreSha
  and .revocation.evidenceSha256 == $revocationEvidenceSha
  and .revocation.signatureSha256 == $revocationSignatureSha
  and .revocation.revokedAt == $revokedAt
' \
  "$RECEIPT" >/dev/null || fail 'Candidate receipt does not satisfy the DNS gate.'

receipt_images="$(jq -c '.images' "$RECEIPT")"
recovery_key_sample="$(jq -cS '.recoveryKeyRevocation' "$RECEIPT")"
jq -e --arg sha "$EXPECTED_SHA" --arg ip "$TARGET_IP" --arg coreSha "$candidate_core_sha256" \
  --arg revokedAt "$(jq -er '.revocation.revokedAt' "$RECEIPT")" --argjson images "$receipt_images" \
  --argjson recoveryKeyRevocation "$recovery_key_sample" '
  type == "object"
  and keys == ["candidateCoreSha256","cloudflareHealth","commissioning","expectedSha","images","kind","negativeProbes","recoveryKeyRevocation","revokedAt","runResult","runtime","schemaVersion","secretTransferRemoved","target"]
  and .schemaVersion == 1 and .kind == "server-switch-candidate-origin-revocation"
  and .commissioning == false
  and .expectedSha == $sha and .target.ip == $ip and .images == $images
  and .candidateCoreSha256 == $coreSha and .revokedAt == $revokedAt and .runResult == "PASS"
  and .runtime == {frontendRecreated:true,envKeysAbsent:true,sourceCidr:"127.0.0.1/32",attestation:"disabled"}
  and .negativeProbes == {noHeader:"CONNECTION_ABORTED",wrongHeader:"CONNECTION_ABORTED"}
  and .cloudflareHealth == {status:200,server:"cloudflare",cfRayPresent:true}
  and .secretTransferRemoved == true
  and .recoveryKeyRevocation == $recoveryKeyRevocation
' "$REVOCATION_EVIDENCE" >/dev/null || fail 'Candidate revocation evidence contract is invalid.'

ssh_alias="$(jq -er '.target.sshAlias' "$RECEIPT")"
repo_path="$(jq -er '.target.repoPath' "$RECEIPT")"
ssh_host="$(ssh -G "$ssh_alias" 2>/dev/null | awk '$1 == "hostname" { print $2; exit }')"
[ "$ssh_host" = "$TARGET_IP" ] || fail 'Pinned SSH alias no longer resolves to the signed target IP.'
revocation_runtime="$(ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$ssh_alias" bash -s -- \
    "$repo_path" "$EXPECTED_SHA" \
    "$(jq -er '.recoveryKeyRevocation.backupSetId' "$RECEIPT")" \
    "$(jq -er '.recoveryKeyRevocation.receiptSha256' "$RECEIPT")" \
    "$(jq -er '.recoveryKeyRevocation.digestSha256' "$RECEIPT")" \
    "$(jq -er '.recoveryKeyRevocation.hostIdentitySha256' "$RECEIPT")" \
    "$(jq -er '.recoveryKeyRevocation.sourceBackupSignerFingerprint' "$RECEIPT")" \
    "$(jq -er '.recoveryKeyRevocation.recoveryRecipientFingerprint' "$RECEIPT")" \
    "$(jq -er '.recoveryKeyRevocation.recoveryEncryptionSubkeyFingerprint' "$RECEIPT")" \
    "$(jq -er '.recoveryKeyRevocation.recoveryEncryptionSubkeyKeygrip' "$RECEIPT")" \
    "$(jq -er '.recoveryKeyRevocation.targetBackupSignerFingerprint' "$RECEIPT")" \
    "$(jq -er '.recoveryKeyRevocation.releaseEvidenceSignerFingerprint' "$RECEIPT")" <<'REMOTE_REVOCATION_READBACK'
set -euo pipefail
project_dir="$1"
expected_sha="$2"
set_id="$3"
expected_recovery_receipt_sha="$4"
expected_recovery_digest_sha="$5"
expected_host_identity_sha="$6"
source_signer="$7"
recovery_recipient="$8"
recovery_subkey="$9"
recovery_subkey_keygrip="${10}"
target_signer="${11}"
release_signer="${12}"
state_dir="${HOME}/.local/state/neryth"
env_file="${project_dir}/.env"
manifest_file="${state_dir}/release-image-digests.json"
deployed_file="${state_dir}/deployed-sha"
recovery_receipt="${state_dir}/server-switch-recovery-key-revocation-${set_id}.json"
recovery_digest="${recovery_receipt}.sha256"
fail() { printf 'ERROR: current candidate readback %s\n' "$1" >&2; exit 1; }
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
has_component() { [ "$(grep -Fxc "$1" <<< "$2" || true)" -eq 1 ]; }
count_components() { if [ -z "$1" ]; then printf '0\n'; else grep -c . <<< "$1"; fi; }
[ "$project_dir" = "/home/nerythdeploy/neryth" ]
[ -f "$recovery_receipt" ] && [ ! -L "$recovery_receipt" ] && [ "$(stat -c '%u' "$recovery_receipt")" = "$(id -u)" ] && [ "$(stat -c '%a' "$recovery_receipt")" = 600 ]
[ -f "$recovery_digest" ] && [ ! -L "$recovery_digest" ] && [ "$(stat -c '%u' "$recovery_digest")" = "$(id -u)" ] && [ "$(stat -c '%a' "$recovery_digest")" = 600 ]
actual_recovery_receipt_sha="$(sha256sum "$recovery_receipt" | awk '{print tolower($1)}')"
actual_recovery_digest_sha="$(sha256sum "$recovery_digest" | awk '{print tolower($1)}')"
[ "$actual_recovery_receipt_sha" = "$expected_recovery_receipt_sha" ] && [ "$actual_recovery_digest_sha" = "$expected_recovery_digest_sha" ]
[ "$(awk 'NF == 2 {print tolower($1) " " $2}' "$recovery_digest")" = "$actual_recovery_receipt_sha $(basename "$recovery_receipt")" ]
[ "$(jq -er '.host_identity_sha256' "$recovery_receipt")" = "$expected_host_identity_sha" ]
jq -e --arg sha "$expected_sha" --arg setId "$set_id" --arg sourceSigner "$source_signer" \
  --arg recoveryRecipient "$recovery_recipient" --arg recoverySubkey "$recovery_subkey" --arg recoverySubkeyKeygrip "$recovery_subkey_keygrip" \
  --arg targetSigner "$target_signer" --arg releaseSigner "$release_signer" '
  type == "object"
  and keys == ["backup_set_id","commissioning","host_identity_sha256","kind","readback","recovery_encryption_subkey_fingerprint","recovery_encryption_subkey_keygrip","recovery_recipient_fingerprint","release_evidence_signer_fingerprint","revoked_at","source_backup_signer_fingerprint","status","target_backup_signer_fingerprint","target_release_sha","target_restore_evidence_sha256","target_restore_signature_sha256","version","write_mode"]
  and .version == 1 and .kind == "server-switch-recovery-key-revocation" and .status == "passed"
  and .target_release_sha == $sha and .backup_set_id == $setId and .write_mode == "blocked" and .commissioning == false
  and .source_backup_signer_fingerprint == $sourceSigner and .recovery_recipient_fingerprint == $recoveryRecipient
  and .recovery_encryption_subkey_fingerprint == $recoverySubkey and .target_backup_signer_fingerprint == $targetSigner
  and .recovery_encryption_subkey_keygrip == $recoverySubkeyKeygrip
  and (.recovery_encryption_subkey_keygrip | test("^[0-9A-F]{40}$"))
  and .release_evidence_signer_fingerprint == $releaseSigner
  and .readback == {source_backup_secret_components_before:.readback.source_backup_secret_components_before,
    source_backup_secret_components_remaining:0,recovery_secret_components_remaining:0,
    target_backup_secret_components_present:.readback.target_backup_secret_components_present,
    release_evidence_secret_components_remaining:0,source_backup_public_key_present:true,
    recovery_public_key_present:true,recovery_encryption_public_subkey_present:true,
    target_backup_public_key_present:true,release_evidence_public_key_present:true}
  and (.readback.source_backup_secret_components_before | type == "number" and . >= 0 and floor == .)
  and (.readback.target_backup_secret_components_present | type == "number" and . > 0 and floor == .)
' "$recovery_receipt" >/dev/null
[ "$(sed -n 's/^BACKUP_SIGNING_FINGERPRINT=//p' "$env_file" | tr '[:lower:]' '[:upper:]')" = "$target_signer" ]
[ "$(sed -n 's/^BACKUP_GPG_RECIPIENT=//p' "$env_file" | tr '[:lower:]' '[:upper:]')" = "$recovery_recipient" ]
[ "$(sed -n 's/^BACKUP_GPG_ENCRYPTION_SUBKEY_FINGERPRINT=//p' "$env_file" | tr '[:lower:]' '[:upper:]')" = "$recovery_subkey" ]
source_public="$(components public "$source_signer")"; source_secret="$(components secret "$source_signer")"
recovery_public="$(components public "$recovery_recipient")"; recovery_secret="$(components secret "$recovery_recipient")"
target_public="$(components public "$target_signer")"; target_secret="$(components secret "$target_signer")"
release_public="$(components public "$release_signer")"; release_secret="$(components secret "$release_signer")"
[ "$(count_components "$source_secret")" -eq 0 ] && [ "$(count_components "$recovery_secret")" -eq 0 ] && [ "$(count_components "$release_secret")" -eq 0 ]
[ "$(count_components "$target_secret")" -gt 0 ]
has_component "$source_signer" "$source_public" && has_component "$recovery_recipient" "$recovery_public" &&
  has_component "$recovery_subkey" "$recovery_public" && has_component "$target_signer" "$target_public" &&
  has_component "$target_signer" "$target_secret" && has_component "$release_signer" "$release_public"
[ -f "$env_file" ] && [ ! -L "$env_file" ] && [ "$(stat -c '%u' "$env_file")" = "$(id -u)" ] && [ "$(stat -c '%a' "$env_file")" = 600 ]
[ "$(grep -Ec '^SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=' "$env_file" || true)" -eq 0 ]
[ "$(grep -Ec '^SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=' "$env_file" || true)" -eq 0 ]
[ "$(grep -Ec '^CUTOVER_CONTROL_PLANE_COMMISSIONING=' "$env_file" || true)" -eq 1 ]
[ "$(grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false' "$env_file" || true)" -eq 1 ]
[ "$(tr -d '[:space:]' < "$deployed_file")" = "$expected_sha" ]
cd "$project_dir"
[ "$(git rev-parse HEAD)" = "$expected_sha" ]
frontend_image="$(jq -er --arg sha "$expected_sha" 'select(.version == 1 and .sha == $sha) | .images.frontend | select(test("^sha256:[a-f0-9]{64}$"))' "$manifest_file")"
backend_image="$(jq -er --arg sha "$expected_sha" 'select(.version == 1 and .sha == $sha) | .images.backend | select(test("^sha256:[a-f0-9]{64}$"))' "$manifest_file")"
frontend_id="$(docker compose -f docker-compose.prod.yml ps -q frontend)"
[ -n "$frontend_id" ] && [ "$(docker inspect --format '{{.Image}}' "$frontend_id")" = "$frontend_image" ]
runtime_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$frontend_id")"
grep -Fxq 'SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=127.0.0.1/32' <<< "$runtime_env"
grep -Fxq 'SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=neryth-candidate-origin-access-disabled' <<< "$runtime_env"
backend_id="$(docker compose -f docker-compose.prod.yml ps -q backend)"
[ -n "$backend_id" ] && [ "$(docker inspect --format '{{.Image}}' "$backend_id")" = "$backend_image" ]
backend_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$backend_id")"
[ "$(grep -Ec '^CUTOVER_CONTROL_PLANE_COMMISSIONING=' <<< "$backend_env" || true)" -eq 1 ]
[ "$(grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false' <<< "$backend_env" || true)" -eq 1 ]
jq -nc --arg sha "$expected_sha" --arg frontendImage "$frontend_image" --arg backendImage "$backend_image" \
  --arg observedAt "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" \
  '{schemaVersion:1,kind:"server-switch-candidate-origin-revocation-runtime",expectedSha:$sha,
    frontendImage:$frontendImage,backendImage:$backendImage,commissioning:false,
    sourceCidr:"127.0.0.1/32",attestation:"disabled",envKeysAbsent:true,observedAt:$observedAt}'
REMOTE_REVOCATION_READBACK
)" || fail 'Current target recovery-key revocation proof failed.'
jq -e --arg sha "$EXPECTED_SHA" --arg frontendImage "$(jq -er '.images.frontend' "$RECEIPT")" \
  --arg backendImage "$(jq -er '.images.backend' "$RECEIPT")" '
  type == "object"
  and keys == ["attestation","backendImage","commissioning","envKeysAbsent","expectedSha","frontendImage","kind","observedAt","schemaVersion","sourceCidr"]
  and .schemaVersion == 1 and .kind == "server-switch-candidate-origin-revocation-runtime"
  and .expectedSha == $sha and .frontendImage == $frontendImage and .backendImage == $backendImage
  and .commissioning == false
  and .sourceCidr == "127.0.0.1/32" and .attestation == "disabled" and .envKeysAbsent == true
' <<< "$revocation_runtime" >/dev/null || fail 'Current target runtime has not proven candidate-origin revocation.'
live_sample="$(ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$ssh_alias" bash -s -- \
    "$repo_path" "$EXPECTED_SHA" <<'REMOTE_CANDIDATE_SAMPLE'
set -euo pipefail
project_dir="$1"
expected_sha="$2"
fail() { printf 'ERROR: live candidate sample %s\n' "$1" >&2; exit 1; }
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
env_file="${project_dir}/.env"
[ -f "$env_file" ] && [ ! -L "$env_file" ]
[ "$(grep -Ec '^CUTOVER_CONTROL_PLANE_COMMISSIONING=' "$env_file" || true)" -eq 1 ]
[ "$(grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false' "$env_file" || true)" -eq 1 ]
backend_id="$(docker compose -f docker-compose.prod.yml ps -q backend)"; [ -n "$backend_id" ]
backend_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$backend_id")"
[ "$(grep -Ec '^CUTOVER_CONTROL_PLANE_COMMISSIONING=' <<< "$backend_env" || true)" -eq 1 ]
[ "$(grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false' <<< "$backend_env" || true)" -eq 1 ]
sample="$(./scripts/sample-server-switch-candidate-resources.sh --expected-sha "$expected_sha")"
jq -c '. + {commissioning:false}' <<< "$sample"
REMOTE_CANDIDATE_SAMPLE
)" ||
    fail 'Live candidate release/image read-back failed.'
jq -e --arg sha "$EXPECTED_SHA" --argjson images "$receipt_images" '
  .schemaVersion == 1
  and .kind == "server-switch-candidate-resource-sample"
  and .releaseSha == $sha
  and .images == $images
  and .commissioning == false
' <<<"$live_sample" >/dev/null || fail 'Live candidate SHA/image IDs differ from the signed receipt.'

printf 'SERVER_SWITCH_CANDIDATE_RECEIPT release=%s target=%s age_seconds=%s revocation_age_seconds=%s result=PASS\n' \
    "$EXPECTED_SHA" "$TARGET_IP" "$age" "$revocation_age"
