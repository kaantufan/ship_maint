#!/usr/bin/env bash
# Atomically switch the production write gate for one already-deployed exact SHA.

set -Eeuo pipefail
umask 077

for ambient_docker_variable in \
    COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES COMPOSE_PATH_SEPARATOR \
    DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG DOCKER_CERT_PATH DOCKER_TLS_VERIFY; do
    if [ "${!ambient_docker_variable+x}" = x ]; then
        printf 'ERROR: refusing inherited Docker/Compose routing variable: %s\n' "$ambient_docker_variable" >&2
        exit 1
    fi
done

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
COMPOSE_FILE="$PROJECT_DIR/docker-compose.prod.yml"
COMPOSE_PROJECT_NAME="$(basename "$PROJECT_DIR" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9_-]//g')"
[[ "$COMPOSE_PROJECT_NAME" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || {
    printf 'ERROR: canonical Compose project identity is unsafe or empty\n' >&2
    exit 1
}
export COMPOSE_PROJECT_NAME
ENV_FILE="$PROJECT_DIR/.env"
STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"
HOST_IDENTITY_FILE="${NERYTH_SERVER_SWITCH_HOST_IDENTITY_FILE:-/etc/machine-id}"
DEPLOYED_SHA_FILE="$STATE_DIR/deployed-sha"
RELEASE_IMAGE_DIGESTS_FILE="$STATE_DIR/release-image-digests.json"
APPROVAL_REQUEST_FILE="$STATE_DIR/cutover-write-mode-approval.json"
WRITE_BOUNDARY_MARKER="$STATE_DIR/server-switch-write-boundary-crossed.json"
ROLLBACK_RESERVATION="$STATE_DIR/server-switch-prewrite-rollback-reservation.json"
WRITE_ACTIVATION_DIR="$STATE_DIR/server-switch-write-activation-evidence"
WRITE_ACTIVATION_ATTESTATION="$WRITE_ACTIVATION_DIR/attestation.json"
WRITE_ACTIVATION_SIGNATURE="$WRITE_ACTIVATION_DIR/attestation.json.asc"
APPROVAL_TTL_SECONDS=900
EVIDENCE_MAX_AGE_SECONDS=86400
EXPECTED_SHA=""
REQUESTED_MODE=""
EXECUTION_MODE=""
APPROVAL_TOKEN=""
TARGET_IP=""
TARGET_RESTORE_EVIDENCE=""
TARGET_RESTORE_SIGNATURE=""
CANDIDATE_RECEIPT=""
CANDIDATE_SIGNATURE=""
CANDIDATE_REVOCATION_EVIDENCE=""
CANDIDATE_REVOCATION_SIGNATURE=""
CLOUDFLARE_DNS_RECEIPT=""
CLOUDFLARE_DNS_SIGNATURE=""
POST_DNS_SOAK_ATTESTATION=""
POST_DNS_SOAK_SIGNATURE=""
RECOVERY_KEY_REVOCATION_RECEIPT=""
RECOVERY_KEY_REVOCATION_DIGEST=""
TARGET_RESTORE_EVIDENCE_SHA256=""
TARGET_RESTORE_SIGNATURE_SHA256=""
CANDIDATE_RECEIPT_SHA256=""
CANDIDATE_SIGNATURE_SHA256=""
CANDIDATE_REVOCATION_EVIDENCE_SHA256=""
CANDIDATE_REVOCATION_SIGNATURE_SHA256=""
CLOUDFLARE_DNS_RECEIPT_SHA256=""
CLOUDFLARE_DNS_SIGNATURE_SHA256=""
POST_DNS_SOAK_ATTESTATION_SHA256=""
POST_DNS_SOAK_SIGNATURE_SHA256=""
WRITE_ACTIVATION_ATTESTATION_SHA256=""
WRITE_ACTIVATION_SIGNATURE_SHA256=""
WRITE_ACTIVATION_NONCE=""
WRITE_ACTIVATION_EXPIRES_AT=""
WRITE_ACTIVATION_CONSUMED_DIR=""
COMMISSIONING_EVIDENCE_SET_SHA256=""
RECOVERY_KEY_REVOCATION_RECEIPT_SHA256=""
RECOVERY_KEY_REVOCATION_DIGEST_SHA256=""
BACKUP_FILE=""
STAGING_FILE=""
APPROVAL_STAGING=""
APPROVAL_REQUEST_SHA256=""
WRITE_BOUNDARY_STAGING=""
CUTOVER_OVERRIDE_FILE=""
ENV_APPLIED=false
ROLLBACK_RUNNING=false
FRONTEND_STOPPED=false
IRREVERSIBLE_ACTIVATION_STARTED=false

fail() { printf 'ERROR: %s\n' "$1" >&2; exit 1; }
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
usage() {
    printf 'Usage: %s (--dry-run|--apply) --mode blocked|enabled --expected-sha <full-40-char-sha> [--approval-token <64-hex>]\n' "$0"
    printf 'Target enabled mode additionally requires signed restore, candidate, candidate-revocation, Cloudflare DNS, post-DNS soak and canonical write-activation artifacts.\n'
}

validate_ipv4() {
    local value="$1" octet extra
    local -a octets
    IFS=. read -r -a octets <<< "$value"
    [ "${#octets[@]}" -eq 4 ] || return 1
    for octet in "${octets[@]}"; do
        [[ "$octet" =~ ^(0|[1-9][0-9]{0,2})$ ]] || return 1
        [ "$octet" -le 255 ] || return 1
    done
    IFS=. read -r _ _ _ _ extra <<< "$value"
    [ -z "${extra:-}" ]
}

require_private_artifact() {
    local artifact="$1" mode owner canonical
    [[ "$artifact" == /* ]] || fail 'Cutover evidence artifacts must use absolute paths'
    [ -f "$artifact" ] && [ ! -L "$artifact" ] && [ -s "$artifact" ] ||
        fail 'Cutover evidence artifacts must be non-empty regular non-symlink files'
    canonical="$(realpath "$artifact")" || fail 'Cutover evidence artifact path is not canonical'
    [ "$canonical" = "$artifact" ] || fail 'Cutover evidence artifact paths must not traverse symlinks or dot segments'
    mode="$(stat -c '%a' "$artifact" 2>/dev/null || stat -f '%Lp' "$artifact")" ||
        fail 'Cutover evidence artifact mode is unavailable'
    owner="$(stat -c '%u' "$artifact" 2>/dev/null || stat -f '%u' "$artifact")" ||
        fail 'Cutover evidence artifact owner is unavailable'
    [ "$owner" = "$(id -u)" ] || fail 'Cutover evidence artifacts must be deploy-user-owned'
    [ $((8#$mode & 077)) -eq 0 ] || fail 'Cutover evidence artifacts must be owner-only'
}

verify_exact_signature() {
    local signed_file="$1" signature_file="$2" expected="$3" status count actual
    status="$(gpg --batch --status-fd 1 --verify "$signature_file" "$signed_file" 2>/dev/null)" ||
        fail 'Cutover evidence signature verification failed'
    count="$(awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" { count += 1 } END { print count + 0 }' <<< "$status")"
    actual="$(awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" { print toupper($3) }' <<< "$status")"
    [ "$count" -eq 1 ] && [ "$actual" = "$expected" ] ||
        fail 'Cutover evidence signature fingerprint mismatch'
}

key_components() {
    local kind="$1" fingerprint="$2"
    if [ "$kind" = secret ]; then
        gpg --batch --with-colons --fixed-list-mode --fingerprint --list-secret-keys "$fingerprint" 2>/dev/null |
            awk -F: '$1 == "fpr" {print toupper($10)}' || true
    else
        gpg --batch --with-colons --fixed-list-mode --fingerprint --list-keys "$fingerprint" 2>/dev/null |
            awk -F: '$1 == "fpr" {print toupper($10)}' || true
    fi
}

key_component_count() {
    if [ -z "$1" ]; then printf '0\n'; else grep -c . <<< "$1"; fi
}

has_exact_key_component() {
    [ "$(grep -Fxc "$1" <<< "$2" || true)" -eq 1 ]
}

verify_recovery_key_revocation() {
    local set_id="$1" release_fingerprint="$2" restore_evidence_sha="$3" restore_signature_sha="$4"
    local source_signer recovery_recipient recovery_subkey target_signer hostname_value machine_id host_identity_sha
    local source_public source_secret recovery_public recovery_secret target_public target_secret release_public release_secret
    local target_secret_count recorded_digest revoked_epoch now configured_source_signer source_pin_count
    RECOVERY_KEY_REVOCATION_RECEIPT="${STATE_DIR}/server-switch-recovery-key-revocation-${set_id}.json"
    RECOVERY_KEY_REVOCATION_DIGEST="${RECOVERY_KEY_REVOCATION_RECEIPT}.sha256"
    require_private_artifact "$RECOVERY_KEY_REVOCATION_RECEIPT"
    require_private_artifact "$RECOVERY_KEY_REVOCATION_DIGEST"
    RECOVERY_KEY_REVOCATION_RECEIPT_SHA256="$(sha256sum "$RECOVERY_KEY_REVOCATION_RECEIPT" | awk '{print tolower($1)}')"
    RECOVERY_KEY_REVOCATION_DIGEST_SHA256="$(sha256sum "$RECOVERY_KEY_REVOCATION_DIGEST" | awk '{print tolower($1)}')"
    recorded_digest="$(awk 'NF == 2 {print tolower($1) " " $2}' "$RECOVERY_KEY_REVOCATION_DIGEST")"
    [ "$recorded_digest" = "$RECOVERY_KEY_REVOCATION_RECEIPT_SHA256 $(basename "$RECOVERY_KEY_REVOCATION_RECEIPT")" ] ||
        fail 'Recovery-key revocation digest sibling is invalid'
    source_pin_count="$(grep -Ec '^WAL_LEGACY_SOURCE_SIGNING_FINGERPRINT=' "$ENV_FILE" || true)"
    [ "$source_pin_count" -eq 1 ] || fail 'Target configuration must contain exactly one source backup signer pin'
    configured_source_signer="$(sed -n 's/^WAL_LEGACY_SOURCE_SIGNING_FINGERPRINT=//p' "$ENV_FILE" | tr '[:lower:]' '[:upper:]')"
    [[ "$configured_source_signer" =~ ^[0-9A-F]{40}$ ]] ||
        fail 'Configured source backup signer must be a full 40-hex fingerprint'
    jq -e --arg sha "$EXPECTED_SHA" --arg setId "$set_id" --arg releaseSigner "$release_fingerprint" \
        --arg restoreEvidenceSha "$restore_evidence_sha" --arg restoreSignatureSha "$restore_signature_sha" '
      type == "object"
      and keys == ["backup_set_id","commissioning","host_identity_sha256","kind","readback","recovery_encryption_subkey_fingerprint","recovery_encryption_subkey_keygrip","recovery_recipient_fingerprint","release_evidence_signer_fingerprint","revoked_at","source_backup_signer_fingerprint","status","target_backup_signer_fingerprint","target_release_sha","target_restore_evidence_sha256","target_restore_signature_sha256","version","write_mode"]
      and .version == 1 and .kind == "server-switch-recovery-key-revocation" and .status == "passed"
      and .target_release_sha == $sha and .backup_set_id == $setId
      and .target_restore_evidence_sha256 == $restoreEvidenceSha and .target_restore_signature_sha256 == $restoreSignatureSha
      and .write_mode == "blocked" and .commissioning == false
      and .release_evidence_signer_fingerprint == $releaseSigner
      and (.recovery_encryption_subkey_keygrip | test("^[0-9A-F]{40}$"))
      and ([.source_backup_signer_fingerprint,.recovery_recipient_fingerprint,.recovery_encryption_subkey_fingerprint,
            .target_backup_signer_fingerprint,.release_evidence_signer_fingerprint] as $fps
           | all($fps[]; test("^[0-9A-F]{40}$")) and (($fps | unique | length) == 5))
      and .readback == {source_backup_secret_components_before:.readback.source_backup_secret_components_before,
        source_backup_secret_components_remaining:0,recovery_secret_components_remaining:0,
        target_backup_secret_components_present:.readback.target_backup_secret_components_present,
        release_evidence_secret_components_remaining:0,source_backup_public_key_present:true,
        recovery_public_key_present:true,recovery_encryption_public_subkey_present:true,
        target_backup_public_key_present:true,release_evidence_public_key_present:true}
      and (.readback.target_backup_secret_components_present | type == "number" and . > 0 and floor == .)
      and (.readback.source_backup_secret_components_before | type == "number" and . >= 0 and floor == .)
    ' "$RECOVERY_KEY_REVOCATION_RECEIPT" >/dev/null || fail 'Recovery-key revocation receipt schema or trust roles are invalid'
    revoked_epoch="$(jq -er '.revoked_at | fromdateiso8601' "$RECOVERY_KEY_REVOCATION_RECEIPT")" ||
        fail 'Recovery-key revocation timestamp is invalid'
    now="$(date -u +%s)"
    [ "$revoked_epoch" -le "$now" ] && [ "$((now - revoked_epoch))" -le "$EVIDENCE_MAX_AGE_SECONDS" ] ||
        fail 'Recovery-key revocation receipt is stale or future-dated'
    hostname_value="$(hostname -f 2>/dev/null || hostname)"
    hostname_value="$(printf '%s' "$hostname_value" | tr '[:upper:]' '[:lower:]')"
    [[ "$HOST_IDENTITY_FILE" == /* ]] && [ -f "$HOST_IDENTITY_FILE" ] && [ ! -L "$HOST_IDENTITY_FILE" ] ||
        fail 'Target machine identity file is invalid'
    machine_id="$(tr -d '[:space:]' < "$HOST_IDENTITY_FILE" | tr '[:upper:]' '[:lower:]')"
    [[ "$machine_id" =~ ^[a-f0-9]{32}$ ]] || fail 'Target machine identity is invalid'
    host_identity_sha="$(printf '%s\n%s\n%s\n' "$machine_id" "$hostname_value" "$EXPECTED_SHA" | sha256sum | awk '{print tolower($1)}')"
    [ "$(jq -er '.host_identity_sha256' "$RECOVERY_KEY_REVOCATION_RECEIPT")" = "$host_identity_sha" ] ||
        fail 'Recovery-key revocation receipt is not bound to this target host'
    source_signer="$(jq -er '.source_backup_signer_fingerprint' "$RECOVERY_KEY_REVOCATION_RECEIPT")"
    [ "$source_signer" = "$configured_source_signer" ] ||
        fail 'Configured source backup signer does not match the revocation receipt'
    recovery_recipient="$(jq -er '.recovery_recipient_fingerprint' "$RECOVERY_KEY_REVOCATION_RECEIPT")"
    recovery_subkey="$(jq -er '.recovery_encryption_subkey_fingerprint' "$RECOVERY_KEY_REVOCATION_RECEIPT")"
    target_signer="$(jq -er '.target_backup_signer_fingerprint' "$RECOVERY_KEY_REVOCATION_RECEIPT")"
    [ "$(sed -n 's/^BACKUP_SIGNING_FINGERPRINT=//p' "$ENV_FILE" | tr '[:lower:]' '[:upper:]')" = "$target_signer" ] ||
        fail 'Current target backup signer does not match the revocation receipt'
    [ "$(sed -n 's/^BACKUP_GPG_RECIPIENT=//p' "$ENV_FILE" | tr '[:lower:]' '[:upper:]')" = "$recovery_recipient" ] ||
        fail 'Current recovery recipient does not match the revocation receipt'
    [ "$(sed -n 's/^BACKUP_GPG_ENCRYPTION_SUBKEY_FINGERPRINT=//p' "$ENV_FILE" | tr '[:lower:]' '[:upper:]')" = "$recovery_subkey" ] ||
        fail 'Current recovery encryption subkey does not match the revocation receipt'
    source_public="$(key_components public "$source_signer")"; source_secret="$(key_components secret "$source_signer")"
    recovery_public="$(key_components public "$recovery_recipient")"; recovery_secret="$(key_components secret "$recovery_recipient")"
    target_public="$(key_components public "$target_signer")"; target_secret="$(key_components secret "$target_signer")"
    release_public="$(key_components public "$release_fingerprint")"; release_secret="$(key_components secret "$release_fingerprint")"
    [ "$(key_component_count "$source_secret")" -eq 0 ] && [ "$(key_component_count "$recovery_secret")" -eq 0 ] &&
        [ "$(key_component_count "$release_secret")" -eq 0 ] || fail 'Forbidden secret key material exists on the target'
    target_secret_count="$(key_component_count "$target_secret")"
    [ "$target_secret_count" -gt 0 ] || fail 'Target backup signer secret is absent'
    has_exact_key_component "$source_signer" "$source_public" &&
        has_exact_key_component "$recovery_recipient" "$recovery_public" &&
        has_exact_key_component "$recovery_subkey" "$recovery_public" &&
        has_exact_key_component "$target_signer" "$target_public" &&
        has_exact_key_component "$target_signer" "$target_secret" &&
        has_exact_key_component "$release_fingerprint" "$release_public" ||
        fail 'Required public key or target backup signer secret is absent'
    [ "$target_secret_count" -eq "$(jq -er '.readback.target_backup_secret_components_present' "$RECOVERY_KEY_REVOCATION_RECEIPT")" ] ||
        fail 'Target backup signer secret count changed after recovery-key revocation'
}

validate_existing_write_boundary_marker() {
    local mode owner host_identity_sha now
    [ -f "$WRITE_BOUNDARY_MARKER" ] && [ ! -L "$WRITE_BOUNDARY_MARKER" ] && [ -s "$WRITE_BOUNDARY_MARKER" ] ||
        fail 'Write-boundary marker is unsafe; keep public traffic fenced'
    mode="$(stat -c '%a' "$WRITE_BOUNDARY_MARKER" 2>/dev/null || stat -f '%Lp' "$WRITE_BOUNDARY_MARKER")"
    owner="$(stat -c '%u' "$WRITE_BOUNDARY_MARKER" 2>/dev/null || stat -f '%u' "$WRITE_BOUNDARY_MARKER")"
    [ "$owner" = "$(id -u)" ] && [ "$mode" = 400 ] ||
        fail 'Write-boundary marker must be deploy-user-owned and immutable mode 0400'
    host_identity_sha="$(jq -er '.host_identity_sha256 | select(test("^[a-f0-9]{64}$"))' "$RECOVERY_KEY_REVOCATION_RECEIPT")" ||
        fail 'Current target host identity is unavailable for write-boundary validation'
    now="$(date -u +%s)"
    [[ "$now" =~ ^[1-9][0-9]*$ ]] || fail 'Could not establish write-boundary verification time'
    jq -e --arg sha "$EXPECTED_SHA" --arg targetIp "$TARGET_IP" --arg hostIdentitySha "$host_identity_sha" \
        --argjson now "$now" --arg targetRestoreEvidenceSha "$TARGET_RESTORE_EVIDENCE_SHA256" \
        --arg targetRestoreSignatureSha "$TARGET_RESTORE_SIGNATURE_SHA256" \
        --arg candidateReceiptSha "$CANDIDATE_RECEIPT_SHA256" --arg candidateSignatureSha "$CANDIDATE_SIGNATURE_SHA256" \
        --arg candidateRevocationEvidenceSha "$CANDIDATE_REVOCATION_EVIDENCE_SHA256" \
        --arg candidateRevocationSignatureSha "$CANDIDATE_REVOCATION_SIGNATURE_SHA256" \
        --arg cloudflareDnsReceiptSha "$CLOUDFLARE_DNS_RECEIPT_SHA256" \
        --arg cloudflareDnsSignatureSha "$CLOUDFLARE_DNS_SIGNATURE_SHA256" \
        --arg postDnsSoakAttestationSha "$POST_DNS_SOAK_ATTESTATION_SHA256" \
        --arg postDnsSoakSignatureSha "$POST_DNS_SOAK_SIGNATURE_SHA256" \
        --arg writeActivationAttestationSha "$WRITE_ACTIVATION_ATTESTATION_SHA256" \
        --arg writeActivationSignatureSha "$WRITE_ACTIVATION_SIGNATURE_SHA256" \
        --arg writeActivationNonce "$WRITE_ACTIVATION_NONCE" \
        --arg commissioningEvidenceSetSha "$COMMISSIONING_EVIDENCE_SET_SHA256" \
        --arg recoveryReceiptSha "$RECOVERY_KEY_REVOCATION_RECEIPT_SHA256" \
        --arg recoveryDigestSha "$RECOVERY_KEY_REVOCATION_DIGEST_SHA256" '
      type == "object"
      and keys == ["approvalRequestSha256","crossedAt","evidence","hostIdentitySha256","kind","status","targetIp","targetReleaseSha","version","workerStartState","writeMode"]
      and .version == 1 and .kind == "server-switch-write-boundary-crossed" and .status == "crossed"
      and .targetReleaseSha == $sha and .writeMode == "enabled" and .workerStartState == "pending"
      and .targetIp == $targetIp and .hostIdentitySha256 == $hostIdentitySha
      and (.approvalRequestSha256 | test("^[a-f0-9]{64}$"))
      and ((.crossedAt | fromdateiso8601) as $crossed | $crossed <= $now)
      and .evidence == {
        targetRestoreEvidenceSha256:$targetRestoreEvidenceSha,targetRestoreSignatureSha256:$targetRestoreSignatureSha,
        candidateReceiptSha256:$candidateReceiptSha,candidateSignatureSha256:$candidateSignatureSha,
        candidateRevocationEvidenceSha256:$candidateRevocationEvidenceSha,
        candidateRevocationSignatureSha256:$candidateRevocationSignatureSha,
        cloudflareDnsReceiptSha256:$cloudflareDnsReceiptSha,cloudflareDnsSignatureSha256:$cloudflareDnsSignatureSha,
        postDnsSoakAttestationSha256:$postDnsSoakAttestationSha,postDnsSoakSignatureSha256:$postDnsSoakSignatureSha,
        writeActivationAttestationSha256:$writeActivationAttestationSha,
        writeActivationSignatureSha256:$writeActivationSignatureSha,writeActivationNonce:$writeActivationNonce,
        commissioningEvidenceSetSha256:$commissioningEvidenceSetSha,
        recoveryKeyRevocationReceiptSha256:$recoveryReceiptSha,recoveryKeyRevocationDigestSha256:$recoveryDigestSha
      }
    ' "$WRITE_BOUNDARY_MARKER" >/dev/null || fail 'Write-boundary marker is tampered or belongs to another release'
}

publish_write_boundary_marker() {
    local crossed_at host_identity_sha
    if [ -e "$WRITE_BOUNDARY_MARKER" ] || [ -L "$WRITE_BOUNDARY_MARKER" ]; then
        validate_existing_write_boundary_marker
        return 0
    fi
    host_identity_sha="$(jq -er '.host_identity_sha256 | select(test("^[a-f0-9]{64}$"))' "$RECOVERY_KEY_REVOCATION_RECEIPT")" ||
        fail 'Current target host identity is unavailable for the write-boundary marker'
    crossed_at="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
    WRITE_BOUNDARY_STAGING="$(mktemp "$STATE_DIR/.server-switch-write-boundary.XXXXXX")"
    jq -n -S --arg sha "$EXPECTED_SHA" --arg targetIp "$TARGET_IP" --arg crossedAt "$crossed_at" \
        --arg hostIdentitySha "$host_identity_sha" --arg approvalSha "$APPROVAL_REQUEST_SHA256" \
        --arg targetRestoreEvidenceSha "$TARGET_RESTORE_EVIDENCE_SHA256" \
        --arg targetRestoreSignatureSha "$TARGET_RESTORE_SIGNATURE_SHA256" \
        --arg candidateReceiptSha "$CANDIDATE_RECEIPT_SHA256" --arg candidateSignatureSha "$CANDIDATE_SIGNATURE_SHA256" \
        --arg candidateRevocationEvidenceSha "$CANDIDATE_REVOCATION_EVIDENCE_SHA256" \
        --arg candidateRevocationSignatureSha "$CANDIDATE_REVOCATION_SIGNATURE_SHA256" \
        --arg cloudflareDnsReceiptSha "$CLOUDFLARE_DNS_RECEIPT_SHA256" \
        --arg cloudflareDnsSignatureSha "$CLOUDFLARE_DNS_SIGNATURE_SHA256" \
        --arg postDnsSoakAttestationSha "$POST_DNS_SOAK_ATTESTATION_SHA256" \
        --arg postDnsSoakSignatureSha "$POST_DNS_SOAK_SIGNATURE_SHA256" \
        --arg writeActivationAttestationSha "$WRITE_ACTIVATION_ATTESTATION_SHA256" \
        --arg writeActivationSignatureSha "$WRITE_ACTIVATION_SIGNATURE_SHA256" \
        --arg writeActivationNonce "$WRITE_ACTIVATION_NONCE" \
        --arg commissioningEvidenceSetSha "$COMMISSIONING_EVIDENCE_SET_SHA256" \
        --arg recoveryReceiptSha "$RECOVERY_KEY_REVOCATION_RECEIPT_SHA256" \
        --arg recoveryDigestSha "$RECOVERY_KEY_REVOCATION_DIGEST_SHA256" '
      {version:1,kind:"server-switch-write-boundary-crossed",status:"crossed",targetReleaseSha:$sha,
       targetIp:$targetIp,hostIdentitySha256:$hostIdentitySha,crossedAt:$crossedAt,writeMode:"enabled",
       workerStartState:"pending",approvalRequestSha256:$approvalSha,
       evidence:{targetRestoreEvidenceSha256:$targetRestoreEvidenceSha,targetRestoreSignatureSha256:$targetRestoreSignatureSha,
         candidateReceiptSha256:$candidateReceiptSha,candidateSignatureSha256:$candidateSignatureSha,
         candidateRevocationEvidenceSha256:$candidateRevocationEvidenceSha,
         candidateRevocationSignatureSha256:$candidateRevocationSignatureSha,
         cloudflareDnsReceiptSha256:$cloudflareDnsReceiptSha,cloudflareDnsSignatureSha256:$cloudflareDnsSignatureSha,
         postDnsSoakAttestationSha256:$postDnsSoakAttestationSha,postDnsSoakSignatureSha256:$postDnsSoakSignatureSha,
         writeActivationAttestationSha256:$writeActivationAttestationSha,
         writeActivationSignatureSha256:$writeActivationSignatureSha,writeActivationNonce:$writeActivationNonce,
         commissioningEvidenceSetSha256:$commissioningEvidenceSetSha,
         recoveryKeyRevocationReceiptSha256:$recoveryReceiptSha,recoveryKeyRevocationDigestSha256:$recoveryDigestSha}}
    ' > "$WRITE_BOUNDARY_STAGING"
    chmod 400 "$WRITE_BOUNDARY_STAGING"
    ln "$WRITE_BOUNDARY_STAGING" "$WRITE_BOUNDARY_MARKER" ||
        fail 'Could not atomically publish the non-overwriting write-boundary marker'
    rm -f -- "$WRITE_BOUNDARY_STAGING"
    WRITE_BOUNDARY_STAGING=""
    validate_existing_write_boundary_marker
}

verify_commissioning_evidence_set() {
    local release_fingerprint="$1" directory phase evidence revocation signature
    local evidence_sha revocation_sha signature_sha
    directory="$(dirname "$CANDIDATE_RECEIPT")"
    [ "$directory" = "$STATE_DIR" ] || fail 'Candidate and commissioning evidence must use the canonical state directory'
    jq -e '
      .commissioning | type == "array" and length == 3
      and map(.phase) == ["provision","activate","reset"]
      and all(.[]; keys == ["evidenceSha256","phase","revocationEvidenceSha256","revocationSignatureSha256"]
        and ([.evidenceSha256,.revocationEvidenceSha256,.revocationSignatureSha256]
          | all(test("^[a-f0-9]{64}$"))))
    ' "$CANDIDATE_RECEIPT" >/dev/null || fail 'Candidate receipt commissioning bindings are invalid'
    COMMISSIONING_EVIDENCE_SET_SHA256="$({
      for phase in provision activate reset; do
        evidence="${directory}/commission-identity-email-${phase}-${EXPECTED_SHA}.json"
        revocation="${directory}/commission-origin-revocation-${phase}-${EXPECTED_SHA}.json"
        signature="${revocation}.asc"
        require_private_artifact "$evidence"
        require_private_artifact "$revocation"
        require_private_artifact "$signature"
        verify_exact_signature "$revocation" "$signature" "$release_fingerprint"
        evidence_sha="$(sha256sum "$evidence" | awk '{print tolower($1)}')"
        revocation_sha="$(sha256sum "$revocation" | awk '{print tolower($1)}')"
        signature_sha="$(sha256sum "$signature" | awk '{print tolower($1)}')"
        jq -e --arg sha "$EXPECTED_SHA" --arg phase "$phase" '
          .schema_version == 1 and .kind == "identity-email-commissioning" and .mode == "live"
          and .phase == $phase and .status == "passed" and .release_sha == $sha
        ' "$evidence" >/dev/null || fail "Commissioning ${phase} evidence contract is invalid"
        jq -e --arg sha "$EXPECTED_SHA" --arg ip "$TARGET_IP" --arg phase "$phase" --arg evidenceSha "$evidence_sha" '
          .schemaVersion == 1 and .kind == "server-switch-commissioning-origin-revocation"
          and .expectedSha == $sha and .phase == $phase and .target.ip == $ip
          and .commissioning == false
          and .runResult == ("PASSED_COMMISSIONING_" + $phase) and .commissionEvidenceSha256 == $evidenceSha
        ' "$revocation" >/dev/null || fail "Commissioning ${phase} revocation contract is invalid"
        jq -e --arg phase "$phase" --arg evidenceSha "$evidence_sha" --arg revocationSha "$revocation_sha" \
          --arg signatureSha "$signature_sha" '
          .commissioning[] | select(.phase == $phase)
          | .evidenceSha256 == $evidenceSha and .revocationEvidenceSha256 == $revocationSha
            and .revocationSignatureSha256 == $signatureSha
        ' "$CANDIDATE_RECEIPT" >/dev/null || fail "Commissioning ${phase} receipt digest binding is invalid"
        printf '%s  %s\n' "$evidence_sha" "$(basename "$evidence")"
        printf '%s  %s\n' "$revocation_sha" "$(basename "$revocation")"
        printf '%s  %s\n' "$signature_sha" "$(basename "$signature")"
      done
    } | sha256sum | awk '{print tolower($1)}')"
    [[ "$COMMISSIONING_EVIDENCE_SET_SHA256" =~ ^[a-f0-9]{64}$ ]] ||
        fail 'Commissioning evidence set digest could not be established'
}

verify_post_dns_soak_evidence() {
    local release_fingerprint="$1" release_images="$2" now observed_from observed_at duration
    local dns_created signature_verified monitor_epoch attested_monitor_epoch host_identity_sha headers http_code inventory_sha
    local monitor_file="${STATE_DIR}/last-monitor-success.json"

    [ "$POST_DNS_SOAK_SIGNATURE" = "${POST_DNS_SOAK_ATTESTATION}.asc" ] ||
        fail 'Post-DNS soak signature must be the detached .asc sibling of its attestation'
    require_private_artifact "$POST_DNS_SOAK_ATTESTATION"
    require_private_artifact "$POST_DNS_SOAK_SIGNATURE"
    verify_exact_signature "$POST_DNS_SOAK_ATTESTATION" "$POST_DNS_SOAK_SIGNATURE" "$release_fingerprint"
    POST_DNS_SOAK_ATTESTATION_SHA256="$(sha256sum "$POST_DNS_SOAK_ATTESTATION" | awk '{print tolower($1)}')"
    POST_DNS_SOAK_SIGNATURE_SHA256="$(sha256sum "$POST_DNS_SOAK_SIGNATURE" | awk '{print tolower($1)}')"
    host_identity_sha="$(jq -er '.host_identity_sha256 | select(test("^[a-f0-9]{64}$"))' "$RECOVERY_KEY_REVOCATION_RECEIPT")" ||
        fail 'Current target host identity is unavailable for post-DNS soak verification'

    jq -e --arg sha "$EXPECTED_SHA" --arg ip "$TARGET_IP" --arg projectDir "$PROJECT_DIR" \
        --arg hostIdentity "$host_identity_sha" --argjson images "$release_images" \
        --arg dnsReceiptSha "$CLOUDFLARE_DNS_RECEIPT_SHA256" \
        --arg dnsSignatureSha "$CLOUDFLARE_DNS_SIGNATURE_SHA256" \
        --arg dnsCreatedAt "$(jq -er '.createdAt' "$CLOUDFLARE_DNS_RECEIPT")" \
        --arg zoneId "$(jq -er '.zone.id' "$CLOUDFLARE_DNS_RECEIPT")" \
        --arg commissioningEvidenceSetSha "$COMMISSIONING_EVIDENCE_SET_SHA256" '
      type == "object"
      and keys == ["candidateOriginRevoked","cloudflareDnsInventory","cloudflareHealth","commissioning","commissioningEvidenceSetSha256","dns","durationSeconds","images","kind","maxSampleGapSeconds","monitor","observedAt","observedFrom","result","rollbackReservationAbsent","sampleCount","schemaVersion","target","targetWriteBoundary","writeBoundaryMarkerAbsent","writeMode"]
      and .schemaVersion == 1 and .kind == "server-switch-post-dns-soak-attestation" and .result == "PASS"
      and .target.ip == $ip and .target.expectedSha == $sha and .target.repoPath == $projectDir
      and .target.hostIdentitySha256 == $hostIdentity
      and (.target.hostname | test("^[a-z0-9.-]+$"))
      and (.target.machineIdSha256 | test("^[a-f0-9]{64}$"))
      and (.target.sshAlias | test("^[A-Za-z0-9._-]+$"))
      and .images == $images
      and .writeMode == "blocked" and .targetWriteBoundary == "not-crossed"
      and .writeBoundaryMarkerAbsent == true and .rollbackReservationAbsent == true
      and .candidateOriginRevoked == true
      and .commissioning == false
      and .commissioningEvidenceSetSha256 == $commissioningEvidenceSetSha
      and .cloudflareHealth == {status:200,server:"cloudflare",cfRayPresent:true}
      and (.cloudflareDnsInventory | keys == ["records","sha256","zoneId"])
      and .cloudflareDnsInventory.zoneId == $zoneId
      and (.cloudflareDnsInventory.sha256 | test("^[a-f0-9]{64}$"))
      and (.cloudflareDnsInventory.records | length == 4)
      and (.cloudflareDnsInventory.records | map({id,name}) | sort_by(.name)) == ([
        {id:"216c5c628b29b8958d7de3db35a6b704",name:"admin.neryth.com"},
        {id:"ed475d224790ff3232f91e9dddef8608",name:"app.neryth.com"},
        {id:"ce7f1e4a8a5928ec6ecf57e87776648d",name:"neryth.com"},
        {id:"b7c987cd3a56113ffceb8051e3f78ac2",name:"www.neryth.com"}] | sort_by(.name))
      and (.cloudflareDnsInventory.records | all(.[]; .type == "A" and .content == $ip and .proxied == true and .ttl == 1))
      and .dns == {receiptSha256:$dnsReceiptSha,signatureSha256:$dnsSignatureSha,
        receiptCreatedAt:$dnsCreatedAt,signatureVerifiedAt:.dns.signatureVerifiedAt,
        direction:"cutover",from:"86.105.4.3",to:$ip}
      and .observedFrom == .dns.signatureVerifiedAt
      and (.monitor | keys == ["completedAt","completedEpoch","sha","sha256","status"])
      and .monitor.status == "passed" and .monitor.sha == $sha
      and (.monitor.sha256 | test("^[a-f0-9]{64}$"))
      and (.monitor.completedEpoch | type == "number" and floor == .)
      and ((.monitor.completedAt | fromdateiso8601) == .monitor.completedEpoch)
      and (.durationSeconds | type == "number" and floor == .)
      and (.sampleCount | type == "number" and floor == . and . >= 2)
      and (.maxSampleGapSeconds | type == "number" and floor == . and . >= 0 and . <= 120)
      and .sampleCount >= ((.durationSeconds / 120) | ceil)
    ' "$POST_DNS_SOAK_ATTESTATION" >/dev/null || fail 'Signed post-DNS soak attestation is invalid'
    inventory_sha="$(jq -cS '.cloudflareDnsInventory.records' "$POST_DNS_SOAK_ATTESTATION" | sha256sum | awk '{print tolower($1)}')"
    [ "$inventory_sha" = "$(jq -er '.cloudflareDnsInventory.sha256' "$POST_DNS_SOAK_ATTESTATION")" ] ||
        fail 'Post-DNS Cloudflare inventory digest is invalid'

    now="$(date -u +%s)"
    observed_from="$(jq -er '.observedFrom | fromdateiso8601' "$POST_DNS_SOAK_ATTESTATION")" ||
        fail 'Post-DNS soak start timestamp is invalid'
    observed_at="$(jq -er '.observedAt | fromdateiso8601' "$POST_DNS_SOAK_ATTESTATION")" ||
        fail 'Post-DNS soak observation timestamp is invalid'
    dns_created="$(jq -er '.dns.receiptCreatedAt | fromdateiso8601' "$POST_DNS_SOAK_ATTESTATION")" ||
        fail 'Post-DNS receipt timestamp is invalid'
    signature_verified="$(jq -er '.dns.signatureVerifiedAt | fromdateiso8601' "$POST_DNS_SOAK_ATTESTATION")" ||
        fail 'Post-DNS signature verification timestamp is invalid'
    duration="$(jq -er '.durationSeconds' "$POST_DNS_SOAK_ATTESTATION")"
    [ "$dns_created" -le "$signature_verified" ] && [ "$signature_verified" -eq "$observed_from" ] &&
        [ "$observed_from" -le "$observed_at" ] || fail 'Post-DNS soak timestamps are misordered'
    [ "$duration" -eq "$((observed_at - observed_from))" ] && [ "$duration" -ge 3600 ] ||
        fail 'Post-DNS blocked soak must span at least 3600 seconds from the verified DNS signature'
    [ "$observed_at" -le "$now" ] && [ "$((now - observed_at))" -le 900 ] ||
        fail 'Post-DNS soak attestation is stale or future-dated'
    [ "$((now - observed_from))" -le "$EVIDENCE_MAX_AGE_SECONDS" ] ||
        fail 'Post-DNS soak start is stale'
    attested_monitor_epoch="$(jq -er '.monitor.completedEpoch' "$POST_DNS_SOAK_ATTESTATION")"
    [ "$attested_monitor_epoch" -le "$observed_at" ] && [ "$((observed_at - attested_monitor_epoch))" -le 600 ] ||
        fail 'Post-DNS soak monitor snapshot is stale or future-dated'

    require_private_artifact "$monitor_file"
    jq -e --arg sha "$EXPECTED_SHA" '
      type == "object" and keys == ["completed_at","completed_epoch","sha","status","version"]
      and .version == 1 and .status == "passed" and .sha == $sha
      and (.completed_epoch | type == "number" and floor == .)
      and ((.completed_at | fromdateiso8601) == .completed_epoch)
    ' "$monitor_file" >/dev/null || fail 'Current live monitor evidence is invalid'
    monitor_epoch="$(jq -er '.completed_epoch' "$monitor_file")"
    [ "$monitor_epoch" -le "$now" ] && [ "$((now - monitor_epoch))" -le 600 ] ||
        fail 'Current live monitor evidence is stale or future-dated'
    if [ -e "$WRITE_BOUNDARY_MARKER" ] || [ -L "$WRITE_BOUNDARY_MARKER" ]; then
        validate_existing_write_boundary_marker
    fi
    [ ! -e "$ROLLBACK_RESERVATION" ] && [ ! -L "$ROLLBACK_RESERVATION" ] ||
        fail 'Post-DNS soak cannot be used after rollback has been reserved'

    headers="$(curl --silent --show-error --max-time 20 --dump-header - --output /dev/null \
        'https://app.neryth.com/api/health' | tr -d '\r')" || fail 'Live Cloudflare health read-back failed'
    http_code="$(awk 'toupper($1) ~ /^HTTP\// {code=$2} END {print code}' <<< "$headers")"
    [ "$http_code" = 200 ] && grep -Eiq '^server:[[:space:]]*cloudflare([[:space:]]|$)' <<< "$headers" &&
        grep -Eiq '^cf-ray:' <<< "$headers" || fail 'Live Cloudflare health read-back is not healthy and proxied'
}

verify_write_activation_evidence() {
    local release_fingerprint="$1" release_images="$2" now observed_epoch expires_epoch
    local owner mode host_identity_sha expected_target expected_records inventory_sha

    [ -d "$WRITE_ACTIVATION_DIR" ] && [ ! -L "$WRITE_ACTIVATION_DIR" ] ||
        fail 'Canonical write-activation evidence directory is missing or unsafe'
    owner="$(stat -c '%u' "$WRITE_ACTIVATION_DIR" 2>/dev/null || stat -f '%u' "$WRITE_ACTIVATION_DIR")" ||
        fail 'Write-activation evidence directory owner is unavailable'
    mode="$(stat -c '%a' "$WRITE_ACTIVATION_DIR" 2>/dev/null || stat -f '%Lp' "$WRITE_ACTIVATION_DIR")" ||
        fail 'Write-activation evidence directory mode is unavailable'
    [ "$owner" = "$(id -u)" ] && [ "$mode" = 700 ] ||
        fail 'Write-activation evidence directory must be deploy-user-owned mode 0700'
    require_private_artifact "$WRITE_ACTIVATION_ATTESTATION"
    require_private_artifact "$WRITE_ACTIVATION_SIGNATURE"
    [ "$(stat -c '%a' "$WRITE_ACTIVATION_ATTESTATION" 2>/dev/null || stat -f '%Lp' "$WRITE_ACTIVATION_ATTESTATION")" = 600 ] &&
        [ "$(stat -c '%a' "$WRITE_ACTIVATION_SIGNATURE" 2>/dev/null || stat -f '%Lp' "$WRITE_ACTIVATION_SIGNATURE")" = 600 ] ||
        fail 'Write-activation evidence files must be mode 0600'
    verify_exact_signature "$WRITE_ACTIVATION_ATTESTATION" "$WRITE_ACTIVATION_SIGNATURE" "$release_fingerprint"

    WRITE_ACTIVATION_ATTESTATION_SHA256="$(sha256sum "$WRITE_ACTIVATION_ATTESTATION" | awk '{print tolower($1)}')"
    WRITE_ACTIVATION_SIGNATURE_SHA256="$(sha256sum "$WRITE_ACTIVATION_SIGNATURE" | awk '{print tolower($1)}')"
    WRITE_ACTIVATION_NONCE="$(jq -er '.nonce | select(test("^[a-f0-9]{64}$"))' "$WRITE_ACTIVATION_ATTESTATION")" ||
        fail 'Write-activation nonce is invalid'
    WRITE_ACTIVATION_EXPIRES_AT="$(jq -er '.expiresAt' "$WRITE_ACTIVATION_ATTESTATION")" ||
        fail 'Write-activation expiry is invalid'
    host_identity_sha="$(jq -er '.host_identity_sha256 | select(test("^[a-f0-9]{64}$"))' "$RECOVERY_KEY_REVOCATION_RECEIPT")" ||
        fail 'Current target host identity is unavailable for write activation'
    expected_target="$(jq -cS '.target' "$POST_DNS_SOAK_ATTESTATION")"
    expected_records="$(jq -cS '.cloudflareDnsInventory.records' "$POST_DNS_SOAK_ATTESTATION")"

    jq -e --arg sha "$EXPECTED_SHA" --arg ip "$TARGET_IP" --arg projectDir "$PROJECT_DIR" \
        --arg hostIdentity "$host_identity_sha" --argjson images "$release_images" \
        --argjson target "$expected_target" --argjson records "$expected_records" \
        --arg soakAttestationSha "$POST_DNS_SOAK_ATTESTATION_SHA256" \
        --arg soakSignatureSha "$POST_DNS_SOAK_SIGNATURE_SHA256" \
        --arg soakObservedAt "$(jq -er '.observedAt' "$POST_DNS_SOAK_ATTESTATION")" \
        --arg zoneId "$(jq -er '.cloudflareDnsInventory.zoneId' "$POST_DNS_SOAK_ATTESTATION")" '
      type == "object"
      and keys == ["candidateOriginRevoked","cloudflareDnsInventory","commissioning","expectedSha","expiresAt","images","kind","nonce","observedAt","postDnsSoak","result","rollbackReservationAbsent","schemaVersion","target","targetIp","targetWriteBoundary","writeBoundaryMarkerAbsent","writeMode"]
      and .schemaVersion == 1 and .kind == "server-switch-write-activation-attestation" and .result == "PASS"
      and .expectedSha == $sha and .targetIp == $ip and .target == $target
      and .target.expectedSha == $sha and .target.ip == $ip and .target.repoPath == $projectDir
      and .target.hostIdentitySha256 == $hostIdentity and .images == $images
      and .writeMode == "blocked" and .commissioning == false
      and .targetWriteBoundary == "not-crossed" and .writeBoundaryMarkerAbsent == true
      and .rollbackReservationAbsent == true and .candidateOriginRevoked == true
      and (.nonce | test("^[a-f0-9]{64}$"))
      and .postDnsSoak == {attestationSha256:$soakAttestationSha,signatureSha256:$soakSignatureSha,observedAt:$soakObservedAt}
      and (.cloudflareDnsInventory | keys == ["records","sampledAt","sha256","zoneId"])
      and .cloudflareDnsInventory.zoneId == $zoneId
      and .cloudflareDnsInventory.sampledAt == .observedAt
      and .cloudflareDnsInventory.records == $records
      and (.cloudflareDnsInventory.sha256 | test("^[a-f0-9]{64}$"))
      and (.cloudflareDnsInventory.records | length == 4)
      and (.cloudflareDnsInventory.records | map({id,name}) | sort_by(.name)) == ([
        {id:"216c5c628b29b8958d7de3db35a6b704",name:"admin.neryth.com"},
        {id:"ed475d224790ff3232f91e9dddef8608",name:"app.neryth.com"},
        {id:"ce7f1e4a8a5928ec6ecf57e87776648d",name:"neryth.com"},
        {id:"b7c987cd3a56113ffceb8051e3f78ac2",name:"www.neryth.com"}] | sort_by(.name))
      and (.cloudflareDnsInventory.records | all(.[]; .type == "A" and .content == $ip and .proxied == true and .ttl == 1))
    ' "$WRITE_ACTIVATION_ATTESTATION" >/dev/null || fail 'Signed write-activation attestation is invalid'
    inventory_sha="$(jq -cS '.cloudflareDnsInventory.records' "$WRITE_ACTIVATION_ATTESTATION" | sha256sum | awk '{print tolower($1)}')"
    [ "$inventory_sha" = "$(jq -er '.cloudflareDnsInventory.sha256' "$WRITE_ACTIVATION_ATTESTATION")" ] ||
        fail 'Write-activation Cloudflare inventory digest is invalid'

    now="$(date -u +%s)"
    observed_epoch="$(jq -er '.observedAt | fromdateiso8601' "$WRITE_ACTIVATION_ATTESTATION")" ||
        fail 'Write-activation observation timestamp is invalid'
    expires_epoch="$(jq -er '.expiresAt | fromdateiso8601' "$WRITE_ACTIVATION_ATTESTATION")" ||
        fail 'Write-activation expiry timestamp is invalid'
    [ "$expires_epoch" -eq "$((observed_epoch + 60))" ] ||
        fail 'Write-activation validity window must be exactly 60 seconds'
    [ "$observed_epoch" -le "$now" ] && [ "$now" -le "$expires_epoch" ] ||
        fail 'Write-activation evidence is stale or future-dated'
}

consume_write_activation_evidence() {
    local consumed_at consumed_marker consumed_staging
    WRITE_ACTIVATION_CONSUMED_DIR="${STATE_DIR}/server-switch-write-activation-consumed-${WRITE_ACTIVATION_NONCE}"
    [ ! -e "$WRITE_ACTIVATION_CONSUMED_DIR" ] && [ ! -L "$WRITE_ACTIVATION_CONSUMED_DIR" ] ||
        fail 'Write-activation nonce has already been consumed'
    mv -T -n -- "$WRITE_ACTIVATION_DIR" "$WRITE_ACTIVATION_CONSUMED_DIR"
    [ ! -e "$WRITE_ACTIVATION_DIR" ] && [ -d "$WRITE_ACTIVATION_CONSUMED_DIR" ] && [ ! -L "$WRITE_ACTIVATION_CONSUMED_DIR" ] ||
        fail 'Could not atomically consume the write-activation evidence'
    WRITE_ACTIVATION_DIR="$WRITE_ACTIVATION_CONSUMED_DIR"
    WRITE_ACTIVATION_ATTESTATION="$WRITE_ACTIVATION_DIR/attestation.json"
    WRITE_ACTIVATION_SIGNATURE="$WRITE_ACTIVATION_DIR/attestation.json.asc"
    consumed_at="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
    consumed_marker="$WRITE_ACTIVATION_DIR/consumed.json"
    consumed_staging="$(mktemp "$WRITE_ACTIVATION_DIR/.consumed.XXXXXX")"
    jq -n -S --arg sha "$EXPECTED_SHA" --arg nonce "$WRITE_ACTIVATION_NONCE" \
        --arg attestationSha "$WRITE_ACTIVATION_ATTESTATION_SHA256" \
        --arg signatureSha "$WRITE_ACTIVATION_SIGNATURE_SHA256" --arg consumedAt "$consumed_at" \
        --arg approvalSha "$APPROVAL_REQUEST_SHA256" \
        '{version:1,kind:"server-switch-write-activation-consumption",status:"consumed",expectedSha:$sha,
          nonce:$nonce,attestationSha256:$attestationSha,signatureSha256:$signatureSha,
          approvalRequestSha256:$approvalSha,consumedAt:$consumedAt}' > "$consumed_staging"
    chmod 400 "$consumed_staging"
    ln "$consumed_staging" "$consumed_marker" || fail 'Could not publish write-activation consumption marker'
    rm -f -- "$consumed_staging"
    [ "$(stat -c '%a' "$consumed_marker" 2>/dev/null || stat -f '%Lp' "$consumed_marker")" = 400 ] ||
        fail 'Write-activation consumption marker mode is unsafe'
}

verify_enable_evidence() {
    local release_fingerprint now restore_epoch recovery_epoch candidate_epoch revoked_epoch dns_epoch set_id expected_restore_path release_images
    local candidate_core_sha256 revocation_evidence_sha256 revocation_signature_sha256 expected_source_ip

    validate_ipv4 "$TARGET_IP" || fail 'Enabled cutover target IP must be an exact canonical IPv4 address'
    [ "$TARGET_RESTORE_SIGNATURE" = "${TARGET_RESTORE_EVIDENCE}.asc" ] ||
        fail 'Target restore signature must be the detached .asc sibling of its evidence'
    [ "$CANDIDATE_SIGNATURE" = "${CANDIDATE_RECEIPT}.asc" ] ||
        fail 'Candidate signature must be the detached .asc sibling of its receipt'
    [ "$CANDIDATE_REVOCATION_SIGNATURE" = "${CANDIDATE_REVOCATION_EVIDENCE}.asc" ] ||
        fail 'Candidate revocation signature must be the detached .asc sibling of its evidence'
    [ "$CLOUDFLARE_DNS_SIGNATURE" = "${CLOUDFLARE_DNS_RECEIPT}.asc" ] ||
        fail 'Cloudflare DNS signature must be the detached .asc sibling of its receipt'
    for artifact in "$TARGET_RESTORE_EVIDENCE" "$TARGET_RESTORE_SIGNATURE" "$CANDIDATE_RECEIPT" "$CANDIDATE_SIGNATURE" \
        "$CANDIDATE_REVOCATION_EVIDENCE" "$CANDIDATE_REVOCATION_SIGNATURE" "$CLOUDFLARE_DNS_RECEIPT" "$CLOUDFLARE_DNS_SIGNATURE" \
        "$POST_DNS_SOAK_ATTESTATION" "$POST_DNS_SOAK_SIGNATURE"; do
        require_private_artifact "$artifact"
    done

    release_fingerprint="$(printf '%s' "${RELEASE_EVIDENCE_SIGNING_FINGERPRINT:-}" | tr '[:lower:]' '[:upper:]')"
    [[ "$release_fingerprint" =~ ^[0-9A-F]{40}$ ]] ||
        fail 'RELEASE_EVIDENCE_SIGNING_FINGERPRINT must pin the full release-evidence signer fingerprint'
    verify_exact_signature "$TARGET_RESTORE_EVIDENCE" "$TARGET_RESTORE_SIGNATURE" "$release_fingerprint"
    verify_exact_signature "$CANDIDATE_RECEIPT" "$CANDIDATE_SIGNATURE" "$release_fingerprint"
    verify_exact_signature "$CANDIDATE_REVOCATION_EVIDENCE" "$CANDIDATE_REVOCATION_SIGNATURE" "$release_fingerprint"
    verify_exact_signature "$CLOUDFLARE_DNS_RECEIPT" "$CLOUDFLARE_DNS_SIGNATURE" "$release_fingerprint"

    now="$(date -u +%s)"
    [[ "$now" =~ ^[1-9][0-9]*$ ]] || fail 'Could not establish cutover evidence verification time'
    restore_epoch="$(jq -er '.restored_at | fromdateiso8601' "$TARGET_RESTORE_EVIDENCE")" ||
        fail 'Target restore evidence timestamp is invalid'
    candidate_epoch="$(jq -er '.createdAt | fromdateiso8601' "$CANDIDATE_RECEIPT")" ||
        fail 'Candidate receipt timestamp is invalid'
    revoked_epoch="$(jq -er '.revokedAt | fromdateiso8601' "$CANDIDATE_REVOCATION_EVIDENCE")" ||
        fail 'Candidate revocation timestamp is invalid'
    dns_epoch="$(jq -er '.createdAt | fromdateiso8601' "$CLOUDFLARE_DNS_RECEIPT")" ||
        fail 'Cloudflare DNS receipt timestamp is invalid'
    [ "$restore_epoch" -le "$now" ] && [ "$((now - restore_epoch))" -le "$EVIDENCE_MAX_AGE_SECONDS" ] ||
        fail 'Target restore evidence is stale or future-dated'
    [ "$candidate_epoch" -le "$now" ] && [ "$((now - candidate_epoch))" -le "$EVIDENCE_MAX_AGE_SECONDS" ] ||
        fail 'Candidate receipt is stale or future-dated'
    [ "$revoked_epoch" -le "$now" ] && [ "$((now - revoked_epoch))" -le "$EVIDENCE_MAX_AGE_SECONDS" ] ||
        fail 'Candidate revocation evidence is stale or future-dated'
    [ "$dns_epoch" -le "$now" ] && [ "$((now - dns_epoch))" -le "$EVIDENCE_MAX_AGE_SECONDS" ] ||
        fail 'Cloudflare DNS receipt is stale or future-dated'
    [ "$candidate_epoch" -ge "$restore_epoch" ] ||
        fail 'Candidate receipt must postdate the verified target restore'
    [ "$revoked_epoch" -ge "$candidate_epoch" ] || fail 'Candidate revocation must postdate the candidate receipt core'
    [ "$dns_epoch" -ge "$revoked_epoch" ] || fail 'Cloudflare DNS cutover must postdate candidate-origin revocation'

    set_id="$(jq -er '.backup_set_id | select(test("^predeploy_[0-9]{8}_[0-9]{6}$"))' "$TARGET_RESTORE_EVIDENCE")" ||
        fail 'Target restore evidence backup set is invalid'
    expected_restore_path="${STATE_DIR}/server-switch-target-${set_id}.json"
    [ "$TARGET_RESTORE_EVIDENCE" = "$expected_restore_path" ] ||
        fail 'Target restore evidence must be the canonical artifact in the current state directory'
    jq -e --arg sha "$EXPECTED_SHA" --arg releaseFingerprint "$release_fingerprint" '
      type == "object"
      and keys == ["application_readiness","backup_set_id","counts","evidence_signing_requirement","existing_secret_encryption","identity_invalidation","kind","protected_media_migration","release_sha","restored_at","source_backup_manifest_sha256","source_checkpoint_sha256","source_release_sha","version","write_mode"]
      and .version == 4 and .kind == "server-switch-target-restore"
      and .release_sha == $sha and .write_mode == "blocked"
      and (.source_release_sha | test("^[a-f0-9]{40}$"))
      and (.backup_set_id | test("^predeploy_[0-9]{8}_[0-9]{6}$"))
      and (.source_checkpoint_sha256 | test("^[a-f0-9]{64}$"))
      and (.source_backup_manifest_sha256 | test("^[a-f0-9]{64}$"))
      and .evidence_signing_requirement == {scheme:"openpgp-detached",fingerprint:$releaseFingerprint}
      and .application_readiness == "passed" and .protected_media_migration == "passed"
      and (.counts | keys == ["admin_users","companies","documents","facilities","migration_rows","photos","users","work_orders"])
      and ([.counts[]] | all(type == "number" and . >= 0 and floor == .))
      and (.identity_invalidation | keys == ["access_tokens","admin_sessions","counts_and_epoch_hash","device_sessions","refresh_tokens"])
      and .identity_invalidation.access_tokens == "security_version_epoch_verified"
      and .identity_invalidation.refresh_tokens == "zero_active"
      and .identity_invalidation.device_sessions == "zero_active"
      and .identity_invalidation.admin_sessions == "zero_active"
      and (.identity_invalidation.counts_and_epoch_hash
        | keys == ["active_admin_sessions","active_device_sessions","active_refresh_tokens","admin_access_epochs_below_initial","identity_epoch_sha256","inactive_device_sessions","revoked_admin_sessions","revoked_refresh_tokens","total_admin_users","total_users","user_access_epochs_below_cutover"])
      and ([.identity_invalidation.counts_and_epoch_hash.active_admin_sessions,
            .identity_invalidation.counts_and_epoch_hash.active_device_sessions,
            .identity_invalidation.counts_and_epoch_hash.active_refresh_tokens,
            .identity_invalidation.counts_and_epoch_hash.admin_access_epochs_below_initial,
            .identity_invalidation.counts_and_epoch_hash.user_access_epochs_below_cutover] | all(. == 0))
      and ([.identity_invalidation.counts_and_epoch_hash.inactive_device_sessions,
            .identity_invalidation.counts_and_epoch_hash.revoked_admin_sessions,
            .identity_invalidation.counts_and_epoch_hash.revoked_refresh_tokens,
            .identity_invalidation.counts_and_epoch_hash.total_admin_users,
            .identity_invalidation.counts_and_epoch_hash.total_users]
           | all(type == "number" and . >= 0 and floor == .))
      and (.identity_invalidation.counts_and_epoch_hash.identity_epoch_sha256 | test("^[a-f0-9]{64}$"))
      and (.existing_secret_encryption
        | keys == ["externalIntegrationsEncrypted","kind","plaintextRemaining","version","webhookSubscriptionsEncrypted"])
      and .existing_secret_encryption.version == 1
      and .existing_secret_encryption.kind == "existing-secret-encryption"
      and .existing_secret_encryption.plaintextRemaining == 0
      and ([.existing_secret_encryption.externalIntegrationsEncrypted,
            .existing_secret_encryption.webhookSubscriptionsEncrypted]
           | all(type == "number" and . >= 0 and floor == .))
    ' "$TARGET_RESTORE_EVIDENCE" >/dev/null || fail 'Target restore evidence schema or security proof is invalid'

    TARGET_RESTORE_EVIDENCE_SHA256="$(sha256sum "$TARGET_RESTORE_EVIDENCE" | awk '{print tolower($1)}')"
    TARGET_RESTORE_SIGNATURE_SHA256="$(sha256sum "$TARGET_RESTORE_SIGNATURE" | awk '{print tolower($1)}')"
    verify_recovery_key_revocation "$set_id" "$release_fingerprint" \
        "$TARGET_RESTORE_EVIDENCE_SHA256" "$TARGET_RESTORE_SIGNATURE_SHA256"
    recovery_epoch="$(jq -er '.revoked_at | fromdateiso8601' "$RECOVERY_KEY_REVOCATION_RECEIPT")"
    [ "$recovery_epoch" -ge "$restore_epoch" ] && [ "$recovery_epoch" -le "$candidate_epoch" ] ||
        fail 'Recovery-key revocation must follow restore and predate the candidate gate'

    release_images="$(jq -c '.images' "$RELEASE_IMAGE_DIGESTS_FILE")"
    verify_commissioning_evidence_set "$release_fingerprint"
    candidate_core_sha256="$(jq -cS 'del(.revocation)' "$CANDIDATE_RECEIPT" | sha256sum | awk '{print tolower($1)}')"
    revocation_evidence_sha256="$(sha256sum "$CANDIDATE_REVOCATION_EVIDENCE" | awk '{print tolower($1)}')"
    revocation_signature_sha256="$(sha256sum "$CANDIDATE_REVOCATION_SIGNATURE" | awk '{print tolower($1)}')"
    jq -e --arg sha "$EXPECTED_SHA" --arg ip "$TARGET_IP" \
        --arg projectDir "$PROJECT_DIR" --arg stateDir "$STATE_DIR" --argjson images "$release_images" \
        --arg coreSha "$candidate_core_sha256" --arg revocationEvidenceSha "$revocation_evidence_sha256" \
        --arg revocationSignatureSha "$revocation_signature_sha256" \
        --arg revokedAt "$(jq -er '.revokedAt' "$CANDIDATE_REVOCATION_EVIDENCE")" \
        --arg recoveryReceiptSha "$RECOVERY_KEY_REVOCATION_RECEIPT_SHA256" \
        --arg recoveryDigestSha "$RECOVERY_KEY_REVOCATION_DIGEST_SHA256" \
        --arg recoverySetId "$set_id" --arg recoveryRevokedAt "$(jq -er '.revoked_at' "$RECOVERY_KEY_REVOCATION_RECEIPT")" \
        --arg recoveryHostId "$(jq -er '.host_identity_sha256' "$RECOVERY_KEY_REVOCATION_RECEIPT")" \
        --arg sourceSigner "$(jq -er '.source_backup_signer_fingerprint' "$RECOVERY_KEY_REVOCATION_RECEIPT")" \
        --arg recoveryRecipient "$(jq -er '.recovery_recipient_fingerprint' "$RECOVERY_KEY_REVOCATION_RECEIPT")" \
        --arg recoverySubkey "$(jq -er '.recovery_encryption_subkey_fingerprint' "$RECOVERY_KEY_REVOCATION_RECEIPT")" \
        --arg recoverySubkeyKeygrip "$(jq -er '.recovery_encryption_subkey_keygrip' "$RECOVERY_KEY_REVOCATION_RECEIPT")" \
        --arg targetSigner "$(jq -er '.target_backup_signer_fingerprint' "$RECOVERY_KEY_REVOCATION_RECEIPT")" \
        --arg releaseSigner "$release_fingerprint" \
        --argjson sourceSecretsBefore "$(jq -er '.readback.source_backup_secret_components_before' "$RECOVERY_KEY_REVOCATION_RECEIPT")" \
        --argjson targetSecrets "$(jq -er '.readback.target_backup_secret_components_present' "$RECOVERY_KEY_REVOCATION_RECEIPT")" '
      type == "object"
      and keys == ["commissioning","createdAt","expectedSha","hostile","images","inputs","kind","metrics","profile","recoveryKeyRevocation","resources","result","revocation","schedule","schemaVersion","target","workload"]
      and .schemaVersion == 1 and .kind == "server-switch-candidate-gate"
      and .profile == "server-switch-candidate-100vu" and .result == "PASS" and .expectedSha == $sha
      and (.target | keys == ["deployUser","hostname","ip","origin","repoPath","sshAlias","stateDir"])
      and .target.ip == $ip and .target.deployUser == "nerythdeploy"
      and .target.repoPath == $projectDir and .target.stateDir == $stateDir
      and (.target.sshAlias | type == "string" and test("^[A-Za-z0-9._-]+$"))
      and (.target.hostname | type == "string" and test("^[a-z0-9.-]+$"))
      and (.target.origin == ("https://" + .target.hostname) or .target.origin == ("https://" + .target.hostname + "/"))
      and .images == $images
      and .workload == {virtualUsers:100,soakDurationSeconds:1800,staticPaths:["/","/login"],apiHealthVirtualUser:0,apiHealthEveryIterations:10}
      and (.schedule | keys == ["hostOverride","observedRunDurationMs","soakDurationSeconds","vus"])
      and .schedule.vus == 100 and .schedule.soakDurationSeconds == 1800
      and .schedule.observedRunDurationMs >= 1800000 and .schedule.hostOverride == true
      and (.metrics | keys == ["droppedIterations","failureRate","httpFailureRate","iterations","p95Ms","responses429"])
      and (.metrics.iterations | type == "number" and floor == . and . > 0)
      and .metrics.p95Ms < 400 and .metrics.failureRate < 0.005 and .metrics.httpFailureRate < 0.005
      and .metrics.responses429 == 0 and .metrics.droppedIterations == 0
      and (.hostile | keys == ["facilityAttempts","facilityFailures","rbacAttempts","rbacFailures","tenantAttempts","tenantFailures"])
      and .hostile.tenantAttempts == 1 and .hostile.tenantFailures == 0
      and .hostile.facilityAttempts == 1 and .hostile.facilityFailures == 0
      and .hostile.rbacAttempts == 1 and .hostile.rbacFailures == 0
      and (.resources | keys == ["maxContainerMemoryUsedPercent","maxDiskUsedPercent","maxLoad1PerCore","maxMemoryUsedPercent","observedSpanSeconds","samples"])
      and .resources.samples >= 118 and .resources.observedSpanSeconds >= 1780
      and .resources.maxLoad1PerCore < 0.85 and .resources.maxMemoryUsedPercent < 85
      and .resources.maxDiskUsedPercent < 80 and .resources.maxContainerMemoryUsedPercent < 80
      and (.inputs | keys == ["loadResultSha256","manifestSha256","resourceEvidenceSha256"])
      and ([.inputs[]] | all(type == "string" and test("^[a-f0-9]{64}$")))
      and (.commissioning | type == "array" and length == 3 and map(.phase) == ["provision","activate","reset"])
      and .recoveryKeyRevocation == {receiptSha256:$recoveryReceiptSha,digestSha256:$recoveryDigestSha,
        backupSetId:$recoverySetId,revokedAt:$recoveryRevokedAt,hostIdentitySha256:$recoveryHostId,
        sourceBackupSignerFingerprint:$sourceSigner,recoveryRecipientFingerprint:$recoveryRecipient,
        recoveryEncryptionSubkeyFingerprint:$recoverySubkey,recoveryEncryptionSubkeyKeygrip:$recoverySubkeyKeygrip,targetBackupSignerFingerprint:$targetSigner,
        releaseEvidenceSignerFingerprint:$releaseSigner,
        readback:{sourceBackupSecretComponentsBefore:$sourceSecretsBefore,sourceBackupSecretComponentsRemaining:0,
          recoverySecretComponentsRemaining:0,
          targetBackupSecretComponentsPresent:$targetSecrets,releaseEvidenceSecretComponentsRemaining:0,
          sourceBackupPublicKeyPresent:true,recoveryPublicKeyPresent:true,recoveryEncryptionPublicSubkeyPresent:true,
          targetBackupPublicKeyPresent:true,releaseEvidencePublicKeyPresent:true}}
      and .revocation == {candidateCoreSha256:$coreSha,evidenceSha256:$revocationEvidenceSha,
                          revokedAt:$revokedAt,signatureSha256:$revocationSignatureSha}
    ' "$CANDIDATE_RECEIPT" >/dev/null || fail 'Candidate receipt schema, target, runtime, or 100 VU proof is invalid'

    jq -e --arg sha "$EXPECTED_SHA" --arg ip "$TARGET_IP" --arg projectDir "$PROJECT_DIR" \
        --arg coreSha "$candidate_core_sha256" --arg revokedAt "$(jq -er '.revocation.revokedAt' "$CANDIDATE_RECEIPT")" \
        --argjson images "$release_images" --argjson recoveryKeyRevocation "$(jq -c '.recoveryKeyRevocation' "$CANDIDATE_RECEIPT")" '
      type == "object"
      and keys == ["candidateCoreSha256","cloudflareHealth","commissioning","expectedSha","images","kind","negativeProbes","recoveryKeyRevocation","revokedAt","runResult","runtime","schemaVersion","secretTransferRemoved","target"]
      and .schemaVersion == 1 and .kind == "server-switch-candidate-origin-revocation"
      and .commissioning == false
      and .expectedSha == $sha and .target.ip == $ip and .target.repoPath == $projectDir and .images == $images
      and .candidateCoreSha256 == $coreSha and .revokedAt == $revokedAt and .runResult == "PASS"
      and .runtime == {frontendRecreated:true,envKeysAbsent:true,sourceCidr:"127.0.0.1/32",attestation:"disabled"}
      and .negativeProbes == {noHeader:"CONNECTION_ABORTED",wrongHeader:"CONNECTION_ABORTED"}
      and .cloudflareHealth == {status:200,server:"cloudflare",cfRayPresent:true}
      and .secretTransferRemoved == true
      and .recoveryKeyRevocation == $recoveryKeyRevocation
    ' "$CANDIDATE_REVOCATION_EVIDENCE" >/dev/null || fail 'Candidate origin revocation evidence is invalid'

    [ "$(grep -Ec '^SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=' "$ENV_FILE" || true)" -eq 0 ] ||
        fail 'Candidate source CIDR remains configured in current target .env'
    [ "$(grep -Ec '^SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=' "$ENV_FILE" || true)" -eq 0 ] ||
        fail 'Candidate origin attestation remains configured in current target .env'
    frontend_runtime_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$(docker compose -f "$COMPOSE_FILE" ps -q frontend)")" ||
        fail 'Current frontend environment cannot prove candidate-origin revocation'
    grep -Fxq 'SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=127.0.0.1/32' <<< "$frontend_runtime_env" ||
        fail 'Current frontend candidate source CIDR is not disabled'
    grep -Fxq 'SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=neryth-candidate-origin-access-disabled' <<< "$frontend_runtime_env" ||
        fail 'Current frontend candidate attestation is not disabled'

    expected_source_ip='86.105.4.3'
    jq -e --arg sha "$EXPECTED_SHA" --arg targetIp "$TARGET_IP" --arg sourceIp "$expected_source_ip" \
        --arg candidateReceiptSha "$(sha256sum "$CANDIDATE_RECEIPT" | awk '{print tolower($1)}')" \
        --arg candidateSignatureSha "$(sha256sum "$CANDIDATE_SIGNATURE" | awk '{print tolower($1)}')" \
        --arg revocationEvidenceSha "$revocation_evidence_sha256" --arg revocationSignatureSha "$revocation_signature_sha256" \
        --arg recoveryReceiptSha "$RECOVERY_KEY_REVOCATION_RECEIPT_SHA256" \
        --arg recoveryDigestSha "$RECOVERY_KEY_REVOCATION_DIGEST_SHA256" '
      type == "object"
      and keys == ["candidateBindings","createdAt","direction","expectedSha","from","inventorySha256","kind","recordsAfter","recordsBefore","result","schemaVersion","sourceIp","targetBlockedBindings","targetIp","to","verification","zone"]
      and .schemaVersion == 1 and .kind == "cloudflare-server-switch-dns-receipt" and .result == "PASS"
      and .expectedSha == $sha and .direction == "cutover" and .sourceIp == $sourceIp and .targetIp == $targetIp
      and .from == $sourceIp and .to == $targetIp and .zone.name == "neryth.com"
      and (.zone.id | test("^[a-f0-9]{32}$")) and (.inventorySha256 | test("^[a-f0-9]{64}$"))
      and .candidateBindings == {receiptSha256:$candidateReceiptSha,signatureSha256:$candidateSignatureSha,
        revocationEvidenceSha256:$revocationEvidenceSha,revocationSignatureSha256:$revocationSignatureSha,
        recoveryKeyReceiptSha256:$recoveryReceiptSha,recoveryKeyDigestSha256:$recoveryDigestSha}
      and .targetBlockedBindings == {attestationSha256:"",signatureSha256:"",observedAt:"",
        rollbackReservation:{path:"",nonce:"",sha256:"",reservedAt:"",targetHostIdentitySha256:""}}
      and (.recordsBefore | length == 4)
      and (.recordsAfter | length == 4)
      and (.recordsBefore | map({id,name}) | sort_by(.name)) == ([
        {id:"216c5c628b29b8958d7de3db35a6b704",name:"admin.neryth.com"},
        {id:"ed475d224790ff3232f91e9dddef8608",name:"app.neryth.com"},
        {id:"ce7f1e4a8a5928ec6ecf57e87776648d",name:"neryth.com"},
        {id:"b7c987cd3a56113ffceb8051e3f78ac2",name:"www.neryth.com"}] | sort_by(.name))
      and (.recordsBefore | all(.[]; .type == "A" and .content == $sourceIp and .proxied == true and .ttl == 1))
      and (.recordsAfter | map({id,name}) | sort_by(.name)) == (.recordsBefore | map({id,name}) | sort_by(.name))
      and (.recordsAfter | all(.[]; .type == "A" and .content == $targetIp and .proxied == true and .ttl == 1))
      and (.verification.nameservers | length >= 2 and all(.[]; test("^[a-z0-9-]+\\.ns\\.cloudflare\\.com$")))
      and .verification.publicResolver == "1.1.1.1"
      and ((.verification.authoritative | keys) == ["admin.neryth.com","app.neryth.com","neryth.com","www.neryth.com"])
      and ((.verification.public | keys) == ["admin.neryth.com","app.neryth.com","neryth.com","www.neryth.com"])
      and ([.verification.authoritative[],.verification.public[]] | all(type == "array" and length >= 1))
      and ([.verification.authoritative[][],.verification.public[][]]
           | all(type == "string" and test("^([0-9]{1,3}\\.){3}[0-9]{1,3}$") and . != $sourceIp and . != $targetIp))
    ' "$CLOUDFLARE_DNS_RECEIPT" >/dev/null || fail 'Cloudflare DNS cutover receipt is invalid'

    CANDIDATE_RECEIPT_SHA256="$(sha256sum "$CANDIDATE_RECEIPT" | awk '{print tolower($1)}')"
    CANDIDATE_SIGNATURE_SHA256="$(sha256sum "$CANDIDATE_SIGNATURE" | awk '{print tolower($1)}')"
    CANDIDATE_REVOCATION_EVIDENCE_SHA256="$revocation_evidence_sha256"
    CANDIDATE_REVOCATION_SIGNATURE_SHA256="$revocation_signature_sha256"
    CLOUDFLARE_DNS_RECEIPT_SHA256="$(sha256sum "$CLOUDFLARE_DNS_RECEIPT" | awk '{print tolower($1)}')"
    CLOUDFLARE_DNS_SIGNATURE_SHA256="$(sha256sum "$CLOUDFLARE_DNS_SIGNATURE" | awk '{print tolower($1)}')"
    verify_post_dns_soak_evidence "$release_fingerprint" "$release_images"
    verify_write_activation_evidence "$release_fingerprint" "$release_images"
}

service_image() {
    local id
    id="$(docker compose -f "$COMPOSE_FILE" ps -q "$1")"
    [ -n "$id" ] || return 1
    docker inspect --format '{{.Image}}' "$id"
}

service_cutover_mode_matches() {
    docker compose -f "$COMPOSE_FILE" exec -T "$1" node -e \
        'process.exit(process.env.CUTOVER_WRITE_MODE === process.argv[1] ? 0 : 1)' "$2"
}

verify_commissioning_disabled_live() {
    local backend_id backend_env
    [ "$(grep -Ec '^CUTOVER_CONTROL_PLANE_COMMISSIONING=' "$ENV_FILE" || true)" -eq 1 ] || return 1
    [ "$(grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false' "$ENV_FILE" || true)" -eq 1 ] || return 1
    backend_id="$(docker compose -f "$COMPOSE_FILE" ps -q backend)"
    [ -n "$backend_id" ] || return 1
    backend_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$backend_id")" || return 1
    [ "$(grep -Ec '^CUTOVER_CONTROL_PLANE_COMMISSIONING=' <<< "$backend_env" || true)" -eq 1 ] || return 1
    [ "$(grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false' <<< "$backend_env" || true)" -eq 1 ]
}

wait_for_service_health() {
    local service="$1"
    local attempt id status
    for attempt in $(seq 1 12); do
        id="$(docker compose -f "$COMPOSE_FILE" ps -q "$service" 2>/dev/null || true)"
        status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || true)"
        if [ -n "$id" ] && [ "$status" = healthy ]; then
            if [ "$service" != backend ] || docker compose -f "$COMPOSE_FILE" exec -T backend \
                wget --quiet --tries=1 --spider http://localhost:3001/api/health/live; then
                return 0
            fi
        fi
        sleep 5
    done
    return 1
}

pinned_compose_up() {
    docker compose -f "$COMPOSE_FILE" -f "$CUTOVER_OVERRIDE_FILE" \
        up -d --no-deps --force-recreate "$@"
}

restore_public_edge() {
    if [ "$FRONTEND_STOPPED" = true ]; then
        docker compose -f "$COMPOSE_FILE" start frontend >/dev/null || return 1
        FRONTEND_STOPPED=false
    fi
}

verify_runtime_identity() {
    [ "$(service_image backend)" = "$BACKEND_IMAGE_BEFORE" ] || return 1
    [ "$(service_image worker)" = "$WORKER_IMAGE_BEFORE" ] || return 1
    [ "$(service_image frontend)" = "$FRONTEND_IMAGE_BEFORE" ] || return 1
    [ "$(tr -d '[:space:]' < "$DEPLOYED_SHA_FILE")" = "$EXPECTED_SHA" ] || return 1
    [ "$(sha256sum "$RELEASE_IMAGE_DIGESTS_FILE" | awk '{print $1}')" = "$RELEASE_MANIFEST_SHA_BEFORE" ] || return 1
}

verify_pre_worker_identity() {
    [ "$(service_image backend)" = "$BACKEND_IMAGE_BEFORE" ] || return 1
    [ "$(service_image frontend)" = "$FRONTEND_IMAGE_BEFORE" ] || return 1
    [ "$(tr -d '[:space:]' < "$DEPLOYED_SHA_FILE")" = "$EXPECTED_SHA" ] || return 1
    [ "$(sha256sum "$RELEASE_IMAGE_DIGESTS_FILE" | awk '{print $1}')" = "$RELEASE_MANIFEST_SHA_BEFORE" ] || return 1
}

wait_for_local_health() {
    if wait_for_service_health backend && wait_for_service_health worker; then
            return 0
    fi
    return 1
}

rollback_env() {
    local rollback_stage
    [ "$ENV_APPLIED" = true ] || return 0
    [ "$ROLLBACK_RUNNING" = false ] || return 1
    ROLLBACK_RUNNING=true
    printf 'Write-mode validation failed; restoring the owner-only environment backup.\n' >&2
    rollback_stage="$(mktemp "$PROJECT_DIR/.env.rollback.XXXXXX")" || return 1
    install -m 600 "$BACKUP_FILE" "$rollback_stage" || return 1
    mv -- "$rollback_stage" "$ENV_FILE" || return 1
    ENV_APPLIED=false
    pinned_compose_up backend worker >/dev/null || return 1
    wait_for_local_health || return 1
    service_cutover_mode_matches backend "$CURRENT_MODE" || return 1
    service_cutover_mode_matches worker "$CURRENT_MODE" || return 1
    verify_runtime_identity || return 1
    restore_public_edge || return 1
    printf 'Environment and backend/worker runtime rolled back successfully.\n' >&2
}

cleanup() {
    [ -z "$STAGING_FILE" ] || rm -f -- "$STAGING_FILE"
    [ -z "$APPROVAL_STAGING" ] || rm -f -- "$APPROVAL_STAGING"
    [ -z "$WRITE_BOUNDARY_STAGING" ] || rm -f -- "$WRITE_BOUNDARY_STAGING"
    [ -z "$CUTOVER_OVERRIDE_FILE" ] || rm -f -- "$CUTOVER_OVERRIDE_FILE"
}

on_exit() {
    local status="$1"
    set +e
    if [ "$status" -ne 0 ] && [ "$ENV_APPLIED" = true ] && [ "$IRREVERSIBLE_ACTIVATION_STARTED" = false ]; then
        if ! rollback_env; then
            printf 'CRITICAL: environment rollback could not be proven; keep writes blocked and inspect %s without deleting it.\n' "$BACKUP_FILE" >&2
        fi
    elif [ "$status" -ne 0 ] && [ "$IRREVERSIBLE_ACTIVATION_STARTED" = true ]; then
        printf 'CRITICAL: enabled activation crossed the worker-write boundary; do not roll back automatically. Keep the public edge fenced and forward-fix.\n' >&2
    elif [ "$status" -ne 0 ] && [ "$FRONTEND_STOPPED" = true ]; then
        if ! restore_public_edge; then
            printf 'CRITICAL: public edge could not be restored after a pre-mutation failure.\n' >&2
        fi
    fi
    cleanup
}

trap 'on_exit $?' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

while [ "$#" -gt 0 ]; do
    case "$1" in
        --dry-run|--apply)
            [ -z "$EXECUTION_MODE" ] || fail 'choose exactly one of --dry-run or --apply'
            EXECUTION_MODE="${1#--}"
            shift
            ;;
        --mode)
            [ "$#" -ge 2 ] || fail '--mode requires blocked or enabled'
            [ -z "$REQUESTED_MODE" ] || fail 'duplicate --mode'
            REQUESTED_MODE="$2"
            shift 2
            ;;
        --expected-sha)
            [ "$#" -ge 2 ] || fail '--expected-sha requires a value'
            [ -z "$EXPECTED_SHA" ] || fail 'duplicate --expected-sha'
            EXPECTED_SHA="$2"
            shift 2
            ;;
        --approval-token)
            [ "$#" -ge 2 ] || fail '--approval-token requires a value'
            [ -z "$APPROVAL_TOKEN" ] || fail 'duplicate --approval-token'
            APPROVAL_TOKEN="$2"
            shift 2
            ;;
        --target-ip)
            [ "$#" -ge 2 ] || fail '--target-ip requires a value'
            [ -z "$TARGET_IP" ] || fail 'duplicate --target-ip'
            TARGET_IP="$2"
            shift 2
            ;;
        --target-restore-evidence)
            [ "$#" -ge 2 ] || fail '--target-restore-evidence requires a value'
            [ -z "$TARGET_RESTORE_EVIDENCE" ] || fail 'duplicate --target-restore-evidence'
            TARGET_RESTORE_EVIDENCE="$2"
            shift 2
            ;;
        --target-restore-signature)
            [ "$#" -ge 2 ] || fail '--target-restore-signature requires a value'
            [ -z "$TARGET_RESTORE_SIGNATURE" ] || fail 'duplicate --target-restore-signature'
            TARGET_RESTORE_SIGNATURE="$2"
            shift 2
            ;;
        --candidate-receipt)
            [ "$#" -ge 2 ] || fail '--candidate-receipt requires a value'
            [ -z "$CANDIDATE_RECEIPT" ] || fail 'duplicate --candidate-receipt'
            CANDIDATE_RECEIPT="$2"
            shift 2
            ;;
        --candidate-signature)
            [ "$#" -ge 2 ] || fail '--candidate-signature requires a value'
            [ -z "$CANDIDATE_SIGNATURE" ] || fail 'duplicate --candidate-signature'
            CANDIDATE_SIGNATURE="$2"
            shift 2
            ;;
        --candidate-revocation-evidence)
            [ "$#" -ge 2 ] || fail '--candidate-revocation-evidence requires a value'
            [ -z "$CANDIDATE_REVOCATION_EVIDENCE" ] || fail 'duplicate --candidate-revocation-evidence'
            CANDIDATE_REVOCATION_EVIDENCE="$2"
            shift 2
            ;;
        --candidate-revocation-signature)
            [ "$#" -ge 2 ] || fail '--candidate-revocation-signature requires a value'
            [ -z "$CANDIDATE_REVOCATION_SIGNATURE" ] || fail 'duplicate --candidate-revocation-signature'
            CANDIDATE_REVOCATION_SIGNATURE="$2"
            shift 2
            ;;
        --cloudflare-dns-receipt)
            [ "$#" -ge 2 ] || fail '--cloudflare-dns-receipt requires a value'
            [ -z "$CLOUDFLARE_DNS_RECEIPT" ] || fail 'duplicate --cloudflare-dns-receipt'
            CLOUDFLARE_DNS_RECEIPT="$2"
            shift 2
            ;;
        --cloudflare-dns-signature)
            [ "$#" -ge 2 ] || fail '--cloudflare-dns-signature requires a value'
            [ -z "$CLOUDFLARE_DNS_SIGNATURE" ] || fail 'duplicate --cloudflare-dns-signature'
            CLOUDFLARE_DNS_SIGNATURE="$2"
            shift 2
            ;;
        --post-dns-soak-attestation)
            [ "$#" -ge 2 ] || fail '--post-dns-soak-attestation requires a value'
            [ -z "$POST_DNS_SOAK_ATTESTATION" ] || fail 'duplicate --post-dns-soak-attestation'
            POST_DNS_SOAK_ATTESTATION="$2"
            shift 2
            ;;
        --post-dns-soak-signature)
            [ "$#" -ge 2 ] || fail '--post-dns-soak-signature requires a value'
            [ -z "$POST_DNS_SOAK_SIGNATURE" ] || fail 'duplicate --post-dns-soak-signature'
            POST_DNS_SOAK_SIGNATURE="$2"
            shift 2
            ;;
        -h|--help) usage; exit 0 ;;
        *) fail 'unknown argument' ;;
    esac
done

[ -n "$EXECUTION_MODE" ] || fail 'choose exactly one of --dry-run or --apply'
[ "$EXECUTION_MODE" = apply ] || [ -z "$APPROVAL_TOKEN" ] || fail '--approval-token is valid only with --apply'
case "$REQUESTED_MODE" in blocked|enabled) ;; *) fail '--mode must be exactly blocked or enabled' ;; esac
if [ "$REQUESTED_MODE" = enabled ]; then
    [ -n "$TARGET_IP" ] && [ -n "$TARGET_RESTORE_EVIDENCE" ] && [ -n "$TARGET_RESTORE_SIGNATURE" ] && \
        [ -n "$CANDIDATE_RECEIPT" ] && [ -n "$CANDIDATE_SIGNATURE" ] && \
        [ -n "$CANDIDATE_REVOCATION_EVIDENCE" ] && [ -n "$CANDIDATE_REVOCATION_SIGNATURE" ] && \
        [ -n "$CLOUDFLARE_DNS_RECEIPT" ] && [ -n "$CLOUDFLARE_DNS_SIGNATURE" ] && \
        [ -n "$POST_DNS_SOAK_ATTESTATION" ] && [ -n "$POST_DNS_SOAK_SIGNATURE" ] ||
        fail 'enabled mode requires signed target restore, candidate, origin-revocation, Cloudflare DNS and post-DNS soak evidence arguments'
elif [ -n "$TARGET_IP$TARGET_RESTORE_EVIDENCE$TARGET_RESTORE_SIGNATURE$CANDIDATE_RECEIPT$CANDIDATE_SIGNATURE$CANDIDATE_REVOCATION_EVIDENCE$CANDIDATE_REVOCATION_SIGNATURE$CLOUDFLARE_DNS_RECEIPT$CLOUDFLARE_DNS_SIGNATURE$POST_DNS_SOAK_ATTESTATION$POST_DNS_SOAK_SIGNATURE" ]; then
    fail 'cutover evidence arguments are valid only with --mode enabled'
fi
EXPECTED_SHA="$(printf '%s' "$EXPECTED_SHA" | tr '[:upper:]' '[:lower:]')"
[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || fail '--expected-sha must be a full 40-character SHA'
command -v flock >/dev/null 2>&1 || fail 'flock is required'
command -v jq >/dev/null 2>&1 || fail 'jq is required'
command -v sha256sum >/dev/null 2>&1 || fail 'sha256sum is required'
command -v openssl >/dev/null 2>&1 || fail 'openssl is required'
command -v realpath >/dev/null 2>&1 || fail 'realpath is required'
if [ "$REQUESTED_MODE" = enabled ]; then
    command -v gpg >/dev/null 2>&1 || fail 'gpg is required to verify cutover evidence'
    command -v curl >/dev/null 2>&1 || fail 'curl is required to re-read live Cloudflare health'
fi
verify_local_docker_daemon
[ -d "$STATE_DIR" ] && [ ! -L "$STATE_DIR" ] || fail 'state directory is missing or unsafe'
[ "$(stat -c '%u' "$STATE_DIR")" = "$(id -u)" ] || fail 'state directory must be deploy-user-owned'
[ ! -L "$STATE_DIR/cutover-write-mode.lock" ] || fail 'cutover lock path must not be a symlink'
exec 9>"/tmp/neryth-deploy.lock"
flock -n 9 || fail 'a production deploy or cutover mode change is already running'
exec 8>"$STATE_DIR/cutover-write-mode.lock"
flock -n 8 || fail 'another cutover write-mode change is running'
if [ "$REQUESTED_MODE" = enabled ] && { [ -e "$ROLLBACK_RESERVATION" ] || [ -L "$ROLLBACK_RESERVATION" ]; }; then
    fail 'A durable pre-write rollback reservation exists; target enable is forbidden. Keep both sides fenced and escalate as an incident'
fi

cd "$PROJECT_DIR"
[ -f "$ENV_FILE" ] && [ ! -L "$ENV_FILE" ] || fail '.env must be a regular non-symlink file'
[ "$(stat -c '%u' "$ENV_FILE")" = "$(id -u)" ] || fail '.env must be deploy-user-owned'
[ "$(stat -c '%a' "$ENV_FILE")" = 600 ] || fail '.env mode must be 0600'
[ -f "$DEPLOYED_SHA_FILE" ] && [ ! -L "$DEPLOYED_SHA_FILE" ] || fail 'deployed marker is missing or unsafe'
[ "$(stat -c '%u' "$DEPLOYED_SHA_FILE")" = "$(id -u)" ] || fail 'deployed marker must be deploy-user-owned'
[ "$(stat -c '%a' "$DEPLOYED_SHA_FILE")" = 600 ] || fail 'deployed marker mode must be 0600'
[ "$(tr -d '[:space:]' < "$DEPLOYED_SHA_FILE")" = "$EXPECTED_SHA" ] || fail 'deployed marker does not match --expected-sha'
[ -f "$RELEASE_IMAGE_DIGESTS_FILE" ] && [ ! -L "$RELEASE_IMAGE_DIGESTS_FILE" ] || fail 'release image manifest is missing or unsafe'
[ "$(stat -c '%u' "$RELEASE_IMAGE_DIGESTS_FILE")" = "$(id -u)" ] || fail 'release image manifest must be deploy-user-owned'
[ "$(stat -c '%a' "$RELEASE_IMAGE_DIGESTS_FILE")" = 600 ] || fail 'release image manifest mode must be 0600'
jq -e --arg sha "$EXPECTED_SHA" '
  type == "object" and
  keys == ["images", "sha", "version"] and
  .version == 1 and
  .sha == $sha and
  (.images | type == "object" and keys == ["backend", "frontend", "worker"]) and
  ([.images.backend, .images.worker, .images.frontend] |
    all(type == "string" and test("^sha256:[0-9a-f]{64}$")))
' "$RELEASE_IMAGE_DIGESTS_FILE" >/dev/null || fail 'release image manifest is malformed or does not match --expected-sha'
[ "$(git rev-parse HEAD)" = "$EXPECTED_SHA" ] || fail 'checkout does not match --expected-sha'
[ -z "$(git status --porcelain --untracked-files=no)" ] || fail 'tracked working tree is dirty'

BACKEND_IMAGE_BEFORE="$(service_image backend)" || fail 'backend container identity is unavailable'
WORKER_IMAGE_BEFORE="$(service_image worker)" || fail 'worker container identity is unavailable'
FRONTEND_IMAGE_BEFORE="$(service_image frontend)" || fail 'frontend container identity is unavailable'
[ "$BACKEND_IMAGE_BEFORE" = "$(jq -er '.images.backend' "$RELEASE_IMAGE_DIGESTS_FILE")" ] || fail 'backend runtime image does not match the release image manifest'
[ "$WORKER_IMAGE_BEFORE" = "$(jq -er '.images.worker' "$RELEASE_IMAGE_DIGESTS_FILE")" ] || fail 'worker runtime image does not match the release image manifest'
[ "$FRONTEND_IMAGE_BEFORE" = "$(jq -er '.images.frontend' "$RELEASE_IMAGE_DIGESTS_FILE")" ] || fail 'frontend runtime image does not match the release image manifest'
CUTOVER_OVERRIDE_FILE="$(mktemp "$STATE_DIR/.cutover-images.XXXXXX.yml")"
cat > "$CUTOVER_OVERRIDE_FILE" <<EOF
services:
  backend:
    image: $BACKEND_IMAGE_BEFORE
  worker:
    image: $WORKER_IMAGE_BEFORE
EOF
chmod 600 "$CUTOVER_OVERRIDE_FILE"
RELEASE_MANIFEST_SHA_BEFORE="$(sha256sum "$RELEASE_IMAGE_DIGESTS_FILE" | awk '{print $1}')"
ENV_SHA_BEFORE="$(sha256sum "$ENV_FILE" | awk '{print $1}')"

KEY_COUNT="$(grep -Ec '^CUTOVER_WRITE_MODE=' "$ENV_FILE" || true)"
[ "$KEY_COUNT" -eq 1 ] || fail '.env must contain exactly one canonical CUTOVER_WRITE_MODE entry; duplicate or missing keys are forbidden'
CURRENT_MODE="$(sed -n 's/^CUTOVER_WRITE_MODE=//p' "$ENV_FILE")"
case "$CURRENT_MODE" in blocked|enabled) ;; *) fail 'current CUTOVER_WRITE_MODE is invalid' ;; esac
service_cutover_mode_matches backend "$CURRENT_MODE" || fail 'backend runtime write mode does not match .env'
service_cutover_mode_matches worker "$CURRENT_MODE" || fail 'worker runtime write mode does not match .env'
if [ "$REQUESTED_MODE" = enabled ]; then
    verify_commissioning_disabled_live ||
        fail 'Current .env and backend runtime must each contain exactly one disabled commissioning flag'
    verify_enable_evidence
fi
if [ "$CURRENT_MODE" = "$REQUESTED_MODE" ]; then
    if [ "$REQUESTED_MODE" = enabled ]; then
        if [ ! -e "$WRITE_BOUNDARY_MARKER" ] && [ ! -L "$WRITE_BOUNDARY_MARKER" ]; then
            fail 'Target is already enabled without the durable write-boundary marker; keep public traffic fenced and treat this as an incident'
        fi
        validate_existing_write_boundary_marker
    fi
    printf '%s: CUTOVER_WRITE_MODE is already %s for %s; no restart required.\n' "$EXECUTION_MODE" "$REQUESTED_MODE" "$EXPECTED_SHA"
    exit 0
fi

if [ "$EXECUTION_MODE" = dry-run ]; then
    [ ! -L "$APPROVAL_REQUEST_FILE" ] || fail 'approval request path must not be a symlink'
    APPROVAL_TOKEN="$(openssl rand -hex 32)"
    [[ "$APPROVAL_TOKEN" =~ ^[0-9a-f]{64}$ ]] || fail 'could not generate a valid approval token'
    APPROVAL_ISSUED_AT="$(date -u +%s)"
    [[ "$APPROVAL_ISSUED_AT" =~ ^[1-9][0-9]*$ ]] || fail 'could not establish approval issue time'
    APPROVAL_EXPIRES_AT="$((APPROVAL_ISSUED_AT + APPROVAL_TTL_SECONDS))"
    APPROVAL_STAGING="$(mktemp "$STATE_DIR/.cutover-write-mode-approval.XXXXXX")"
    jq -n \
        --arg token "$APPROVAL_TOKEN" \
        --arg sha "$EXPECTED_SHA" \
        --arg requestedMode "$REQUESTED_MODE" \
        --arg currentMode "$CURRENT_MODE" \
        --arg targetIp "$TARGET_IP" \
        --arg envSha256 "$ENV_SHA_BEFORE" \
        --arg releaseManifestSha256 "$RELEASE_MANIFEST_SHA_BEFORE" \
        --arg targetRestoreEvidenceSha256 "$TARGET_RESTORE_EVIDENCE_SHA256" \
        --arg targetRestoreSignatureSha256 "$TARGET_RESTORE_SIGNATURE_SHA256" \
        --arg candidateReceiptSha256 "$CANDIDATE_RECEIPT_SHA256" \
        --arg candidateSignatureSha256 "$CANDIDATE_SIGNATURE_SHA256" \
        --arg candidateRevocationEvidenceSha256 "$CANDIDATE_REVOCATION_EVIDENCE_SHA256" \
        --arg candidateRevocationSignatureSha256 "$CANDIDATE_REVOCATION_SIGNATURE_SHA256" \
        --arg cloudflareDnsReceiptSha256 "$CLOUDFLARE_DNS_RECEIPT_SHA256" \
        --arg cloudflareDnsSignatureSha256 "$CLOUDFLARE_DNS_SIGNATURE_SHA256" \
        --arg postDnsSoakAttestationSha256 "$POST_DNS_SOAK_ATTESTATION_SHA256" \
        --arg postDnsSoakSignatureSha256 "$POST_DNS_SOAK_SIGNATURE_SHA256" \
        --arg writeActivationAttestationSha256 "$WRITE_ACTIVATION_ATTESTATION_SHA256" \
        --arg writeActivationSignatureSha256 "$WRITE_ACTIVATION_SIGNATURE_SHA256" \
        --arg writeActivationNonce "$WRITE_ACTIVATION_NONCE" \
        --arg writeActivationExpiresAt "$WRITE_ACTIVATION_EXPIRES_AT" \
        --arg commissioningEvidenceSetSha256 "$COMMISSIONING_EVIDENCE_SET_SHA256" \
        --arg recoveryKeyRevocationReceiptSha256 "$RECOVERY_KEY_REVOCATION_RECEIPT_SHA256" \
        --arg recoveryKeyRevocationDigestSha256 "$RECOVERY_KEY_REVOCATION_DIGEST_SHA256" \
        --argjson issuedAtEpoch "$APPROVAL_ISSUED_AT" \
        --argjson expiresAtEpoch "$APPROVAL_EXPIRES_AT" \
        '{version: 6, token: $token, sha: $sha, requestedMode: $requestedMode,
          currentMode: $currentMode, targetIp: $targetIp, envSha256: $envSha256,
          releaseManifestSha256: $releaseManifestSha256,
          targetRestoreEvidenceSha256: $targetRestoreEvidenceSha256,
          targetRestoreSignatureSha256: $targetRestoreSignatureSha256,
          candidateReceiptSha256: $candidateReceiptSha256,
          candidateSignatureSha256: $candidateSignatureSha256,
          candidateRevocationEvidenceSha256: $candidateRevocationEvidenceSha256,
          candidateRevocationSignatureSha256: $candidateRevocationSignatureSha256,
          cloudflareDnsReceiptSha256: $cloudflareDnsReceiptSha256,
          cloudflareDnsSignatureSha256: $cloudflareDnsSignatureSha256,
          postDnsSoakAttestationSha256: $postDnsSoakAttestationSha256,
          postDnsSoakSignatureSha256: $postDnsSoakSignatureSha256,
          writeActivationAttestationSha256: $writeActivationAttestationSha256,
          writeActivationSignatureSha256: $writeActivationSignatureSha256,
          writeActivationNonce: $writeActivationNonce,
          writeActivationExpiresAt: $writeActivationExpiresAt,
          commissioningEvidenceSetSha256: $commissioningEvidenceSetSha256,
          recoveryKeyRevocationReceiptSha256: $recoveryKeyRevocationReceiptSha256,
          recoveryKeyRevocationDigestSha256: $recoveryKeyRevocationDigestSha256,
          issuedAtEpoch: $issuedAtEpoch, expiresAtEpoch: $expiresAtEpoch}' \
        > "$APPROVAL_STAGING"
    chmod 600 "$APPROVAL_STAGING"
    mv -- "$APPROVAL_STAGING" "$APPROVAL_REQUEST_FILE"
    printf 'DRY_RUN_OK: runtime and exact-release preflight passed; no environment or service mutation was performed.\n'
    printf 'APPROVAL_TOKEN=%s\n' "$APPROVAL_TOKEN"
    printf 'After fresh action-time owner approval, run --apply with this token within %s seconds.\n' "$APPROVAL_TTL_SECONDS"
    exit 0
fi

[[ "$APPROVAL_TOKEN" =~ ^[0-9a-f]{64}$ ]] || fail '--apply requires the 64-hex token from a fresh --dry-run'
[ -f "$APPROVAL_REQUEST_FILE" ] && [ ! -L "$APPROVAL_REQUEST_FILE" ] || fail 'fresh dry-run approval request is missing or unsafe'
[ "$(stat -c '%u' "$APPROVAL_REQUEST_FILE")" = "$(id -u)" ] || fail 'approval request must be deploy-user-owned'
[ "$(stat -c '%a' "$APPROVAL_REQUEST_FILE")" = 600 ] || fail 'approval request mode must be 0600'
APPROVAL_NOW="$(date -u +%s)"
APPROVAL_ISSUED_AT="$(jq -er '.issuedAtEpoch' "$APPROVAL_REQUEST_FILE")" || fail 'approval request issue time is invalid'
APPROVAL_EXPIRES_AT="$(jq -er '.expiresAtEpoch' "$APPROVAL_REQUEST_FILE")" || fail 'approval request expiry is invalid'
APPROVAL_REQUEST_SHA256="$(sha256sum "$APPROVAL_REQUEST_FILE" | awk '{print tolower($1)}')"
[[ "$APPROVAL_NOW" =~ ^[1-9][0-9]*$ ]] && [[ "$APPROVAL_ISSUED_AT" =~ ^[1-9][0-9]*$ ]] && \
    [[ "$APPROVAL_EXPIRES_AT" =~ ^[1-9][0-9]*$ ]] || fail 'approval request timestamps are invalid'
[ "$APPROVAL_EXPIRES_AT" -eq "$((APPROVAL_ISSUED_AT + APPROVAL_TTL_SECONDS))" ] || fail 'approval request TTL is invalid'
[ "$APPROVAL_ISSUED_AT" -le "$APPROVAL_NOW" ] && [ "$APPROVAL_NOW" -le "$APPROVAL_EXPIRES_AT" ] || fail 'approval request is stale or from the future'
jq -e \
    --arg token "$APPROVAL_TOKEN" \
    --arg sha "$EXPECTED_SHA" \
    --arg requestedMode "$REQUESTED_MODE" \
    --arg currentMode "$CURRENT_MODE" \
    --arg targetIp "$TARGET_IP" \
    --arg envSha256 "$ENV_SHA_BEFORE" \
    --arg releaseManifestSha256 "$RELEASE_MANIFEST_SHA_BEFORE" \
    --arg targetRestoreEvidenceSha256 "$TARGET_RESTORE_EVIDENCE_SHA256" \
    --arg targetRestoreSignatureSha256 "$TARGET_RESTORE_SIGNATURE_SHA256" \
    --arg candidateReceiptSha256 "$CANDIDATE_RECEIPT_SHA256" \
    --arg candidateSignatureSha256 "$CANDIDATE_SIGNATURE_SHA256" \
    --arg candidateRevocationEvidenceSha256 "$CANDIDATE_REVOCATION_EVIDENCE_SHA256" \
    --arg candidateRevocationSignatureSha256 "$CANDIDATE_REVOCATION_SIGNATURE_SHA256" \
    --arg cloudflareDnsReceiptSha256 "$CLOUDFLARE_DNS_RECEIPT_SHA256" \
    --arg cloudflareDnsSignatureSha256 "$CLOUDFLARE_DNS_SIGNATURE_SHA256" \
    --arg postDnsSoakAttestationSha256 "$POST_DNS_SOAK_ATTESTATION_SHA256" \
    --arg postDnsSoakSignatureSha256 "$POST_DNS_SOAK_SIGNATURE_SHA256" \
    --arg writeActivationAttestationSha256 "$WRITE_ACTIVATION_ATTESTATION_SHA256" \
    --arg writeActivationSignatureSha256 "$WRITE_ACTIVATION_SIGNATURE_SHA256" \
    --arg writeActivationNonce "$WRITE_ACTIVATION_NONCE" \
    --arg writeActivationExpiresAt "$WRITE_ACTIVATION_EXPIRES_AT" \
    --arg commissioningEvidenceSetSha256 "$COMMISSIONING_EVIDENCE_SET_SHA256" \
    --arg recoveryKeyRevocationReceiptSha256 "$RECOVERY_KEY_REVOCATION_RECEIPT_SHA256" \
    --arg recoveryKeyRevocationDigestSha256 "$RECOVERY_KEY_REVOCATION_DIGEST_SHA256" \
    'type == "object" and
     keys == ["candidateReceiptSha256", "candidateRevocationEvidenceSha256", "candidateRevocationSignatureSha256", "candidateSignatureSha256", "cloudflareDnsReceiptSha256", "cloudflareDnsSignatureSha256", "commissioningEvidenceSetSha256", "currentMode", "envSha256", "expiresAtEpoch", "issuedAtEpoch", "postDnsSoakAttestationSha256", "postDnsSoakSignatureSha256", "recoveryKeyRevocationDigestSha256", "recoveryKeyRevocationReceiptSha256", "releaseManifestSha256", "requestedMode", "sha", "targetIp", "targetRestoreEvidenceSha256", "targetRestoreSignatureSha256", "token", "version", "writeActivationAttestationSha256", "writeActivationExpiresAt", "writeActivationNonce", "writeActivationSignatureSha256"] and
     .version == 6 and .token == $token and .sha == $sha and
     .requestedMode == $requestedMode and .currentMode == $currentMode and
     .targetIp == $targetIp and .envSha256 == $envSha256 and
     .releaseManifestSha256 == $releaseManifestSha256 and
     .targetRestoreEvidenceSha256 == $targetRestoreEvidenceSha256 and
     .targetRestoreSignatureSha256 == $targetRestoreSignatureSha256 and
     .candidateReceiptSha256 == $candidateReceiptSha256 and
     .candidateSignatureSha256 == $candidateSignatureSha256 and
     .candidateRevocationEvidenceSha256 == $candidateRevocationEvidenceSha256 and
     .candidateRevocationSignatureSha256 == $candidateRevocationSignatureSha256 and
     .cloudflareDnsReceiptSha256 == $cloudflareDnsReceiptSha256 and
     .cloudflareDnsSignatureSha256 == $cloudflareDnsSignatureSha256 and
     .postDnsSoakAttestationSha256 == $postDnsSoakAttestationSha256 and
     .postDnsSoakSignatureSha256 == $postDnsSoakSignatureSha256 and
     .writeActivationAttestationSha256 == $writeActivationAttestationSha256 and
     .writeActivationSignatureSha256 == $writeActivationSignatureSha256 and
     .writeActivationNonce == $writeActivationNonce and
     .writeActivationExpiresAt == $writeActivationExpiresAt and
     .commissioningEvidenceSetSha256 == $commissioningEvidenceSetSha256 and
     .recoveryKeyRevocationReceiptSha256 == $recoveryKeyRevocationReceiptSha256 and
     .recoveryKeyRevocationDigestSha256 == $recoveryKeyRevocationDigestSha256 and
     (.issuedAtEpoch | type == "number" and floor == .) and
     (.expiresAtEpoch | type == "number" and floor == .)' \
    "$APPROVAL_REQUEST_FILE" >/dev/null || fail 'approval request does not match the exact dry-run state'
[ "$(sha256sum "$ENV_FILE" | awk '{print $1}')" = "$ENV_SHA_BEFORE" ] || fail '.env changed after the approved dry-run'
[ "$(sha256sum "$RELEASE_IMAGE_DIGESTS_FILE" | awk '{print $1}')" = "$RELEASE_MANIFEST_SHA_BEFORE" ] || fail 'release image manifest changed after the approved dry-run'
if [ "$REQUESTED_MODE" = enabled ]; then
    verify_write_activation_evidence \
        "$(printf '%s' "${RELEASE_EVIDENCE_SIGNING_FINGERPRINT:-}" | tr '[:lower:]' '[:upper:]')" \
        "$(jq -c '.images' "$RELEASE_IMAGE_DIGESTS_FILE")"
    [ "$(sha256sum "$TARGET_RESTORE_EVIDENCE" | awk '{print tolower($1)}')" = "$TARGET_RESTORE_EVIDENCE_SHA256" ] ||
        fail 'target restore evidence changed after verification'
    [ "$(sha256sum "$TARGET_RESTORE_SIGNATURE" | awk '{print tolower($1)}')" = "$TARGET_RESTORE_SIGNATURE_SHA256" ] ||
        fail 'target restore signature changed after verification'
    [ "$(sha256sum "$CANDIDATE_RECEIPT" | awk '{print tolower($1)}')" = "$CANDIDATE_RECEIPT_SHA256" ] ||
        fail 'candidate receipt changed after verification'
    [ "$(sha256sum "$CANDIDATE_SIGNATURE" | awk '{print tolower($1)}')" = "$CANDIDATE_SIGNATURE_SHA256" ] ||
        fail 'candidate signature changed after verification'
    [ "$(sha256sum "$CANDIDATE_REVOCATION_EVIDENCE" | awk '{print tolower($1)}')" = "$CANDIDATE_REVOCATION_EVIDENCE_SHA256" ] ||
        fail 'candidate revocation evidence changed after verification'
    [ "$(sha256sum "$CANDIDATE_REVOCATION_SIGNATURE" | awk '{print tolower($1)}')" = "$CANDIDATE_REVOCATION_SIGNATURE_SHA256" ] ||
        fail 'candidate revocation signature changed after verification'
    [ "$(sha256sum "$CLOUDFLARE_DNS_RECEIPT" | awk '{print tolower($1)}')" = "$CLOUDFLARE_DNS_RECEIPT_SHA256" ] ||
        fail 'Cloudflare DNS receipt changed after verification'
    [ "$(sha256sum "$CLOUDFLARE_DNS_SIGNATURE" | awk '{print tolower($1)}')" = "$CLOUDFLARE_DNS_SIGNATURE_SHA256" ] ||
        fail 'Cloudflare DNS signature changed after verification'
    [ "$(sha256sum "$POST_DNS_SOAK_ATTESTATION" | awk '{print tolower($1)}')" = "$POST_DNS_SOAK_ATTESTATION_SHA256" ] ||
        fail 'post-DNS soak attestation changed after verification'
    [ "$(sha256sum "$POST_DNS_SOAK_SIGNATURE" | awk '{print tolower($1)}')" = "$POST_DNS_SOAK_SIGNATURE_SHA256" ] ||
        fail 'post-DNS soak signature changed after verification'
    [ "$(sha256sum "$WRITE_ACTIVATION_ATTESTATION" | awk '{print tolower($1)}')" = "$WRITE_ACTIVATION_ATTESTATION_SHA256" ] ||
        fail 'write-activation attestation changed after verification'
    [ "$(sha256sum "$WRITE_ACTIVATION_SIGNATURE" | awk '{print tolower($1)}')" = "$WRITE_ACTIVATION_SIGNATURE_SHA256" ] ||
        fail 'write-activation signature changed after verification'
    [ "$(sha256sum "$RECOVERY_KEY_REVOCATION_RECEIPT" | awk '{print tolower($1)}')" = "$RECOVERY_KEY_REVOCATION_RECEIPT_SHA256" ] ||
        fail 'recovery-key revocation receipt changed after verification'
    [ "$(sha256sum "$RECOVERY_KEY_REVOCATION_DIGEST" | awk '{print tolower($1)}')" = "$RECOVERY_KEY_REVOCATION_DIGEST_SHA256" ] ||
        fail 'recovery-key revocation digest changed after verification'
    verify_commissioning_disabled_live ||
        fail 'Commissioning flag changed after the approved dry-run'
fi
[ "$(service_image backend)" = "$BACKEND_IMAGE_BEFORE" ] || fail 'backend runtime image changed after the approved dry-run'
[ "$(service_image worker)" = "$WORKER_IMAGE_BEFORE" ] || fail 'worker runtime image changed after the approved dry-run'
[ "$(service_image frontend)" = "$FRONTEND_IMAGE_BEFORE" ] || fail 'frontend runtime image changed after the approved dry-run'
rm -f -- "$APPROVAL_REQUEST_FILE"
if [ "$REQUESTED_MODE" = enabled ]; then
    consume_write_activation_evidence
fi

BACKUP_FILE="$(mktemp "$STATE_DIR/env-before-cutover-${EXPECTED_SHA:0:12}-$(date -u +%Y%m%dT%H%M%SZ).env.XXXXXX")" ||
    fail 'could not allocate a unique owner-only environment backup'
[ -f "$BACKUP_FILE" ] && [ ! -L "$BACKUP_FILE" ] || fail 'environment backup path is unsafe'
install -m 600 "$ENV_FILE" "$BACKUP_FILE"

# Fence public traffic before changing the runtime. On enabled activation the
# worker is also stopped, so every reversible postcheck completes before any
# external request or queued job can commit against the new mode.
docker compose -f "$COMPOSE_FILE" stop frontend >/dev/null
FRONTEND_STOPPED=true
if [ "$REQUESTED_MODE" = enabled ]; then
    docker compose -f "$COMPOSE_FILE" stop worker >/dev/null
fi

STAGING_FILE="$(mktemp "$PROJECT_DIR/.env.cutover.XXXXXX")"
awk -v mode="$REQUESTED_MODE" '
  /^CUTOVER_WRITE_MODE=/ { print "CUTOVER_WRITE_MODE=" mode; next }
  { print }
' "$ENV_FILE" > "$STAGING_FILE"
chmod 600 "$STAGING_FILE"
mv -- "$STAGING_FILE" "$ENV_FILE"
STAGING_FILE=""
ENV_APPLIED=true

pinned_compose_up backend >/dev/null
wait_for_service_health backend || fail 'backend did not become locally healthy after mode change'
service_cutover_mode_matches backend "$REQUESTED_MODE" || fail 'backend runtime write mode did not apply'
if [ "$REQUESTED_MODE" = enabled ]; then
    verify_commissioning_disabled_live || fail 'Backend commissioning flag is not disabled after write-mode activation'
fi
verify_pre_worker_identity || fail 'runtime identity changed before worker activation'

if [ "$REQUESTED_MODE" = enabled ]; then
    # Publish the durable one-way boundary before the first enabled worker start.
    # From this point source reactivation remains forbidden even if worker start fails.
    publish_write_boundary_marker
    IRREVERSIBLE_ACTIVATION_STARTED=true
fi
pinned_compose_up worker >/dev/null
wait_for_service_health worker || fail 'worker did not become locally healthy after mode change'
service_cutover_mode_matches worker "$REQUESTED_MODE" || fail 'worker runtime write mode did not apply'
verify_runtime_identity || fail 'runtime identity changed during cutover switch'
restore_public_edge || fail 'public edge could not be restored after validated activation'

ENV_APPLIED=false
printf 'CUTOVER_WRITE_MODE=%s is healthy at exact release %s. Backup: %s\n' "$REQUESTED_MODE" "$EXPECTED_SHA" "$BACKUP_FILE"
