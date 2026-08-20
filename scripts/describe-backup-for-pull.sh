#!/bin/bash
# Emit only non-secret metadata for the exact latest encrypted backup set.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
# shellcheck source=scripts/lib/backup-manifest.sh
source "${SCRIPT_DIR}/lib/backup-manifest.sh"
if [ -f "${PROJECT_DIR}/.env" ]; then
    # shellcheck source=/dev/null
    source "${PROJECT_DIR}/.env"
fi
[ "${BACKUP_OFFSITE_MODE:-}" = owner-mac-pull ] || {
    echo "Owner Mac pull mode is not active." >&2
    exit 1
}

STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"
MARKER_PATH="${STATE_DIR}/last-backup.json"
if [ -L "$MARKER_PATH" ] || [ ! -s "$MARKER_PATH" ]; then
    echo "Backup freshness marker is unavailable." >&2
    exit 1
fi
if ! jq -e '
    .version == 2
      and ((.offsite_committed == false and .offsite_provider == "owner-mac-pull-pending")
        or (.offsite_committed == true and .offsite_provider == "owner-mac-encrypted-pull"))' \
    "$MARKER_PATH" >/dev/null; then
    echo "Backup off-site state is invalid." >&2
    exit 1
fi

SET_ID=$(jq -er '.set_id | select(type == "string")' "$MARKER_PATH")
MANIFEST_SHA256=$(jq -er '.manifest_sha256 | select(type == "string")' "$MARKER_PATH")
SOURCE_SHA=$(jq -er '.source_sha | select(type == "string")' "$MARKER_PATH")
SIGNING_FINGERPRINT=$(jq -er '.signing_fingerprint | select(type == "string")' "$MARKER_PATH")
OFFSITE_COMMITTED=$(jq -r '.offsite_committed' "$MARKER_PATH")
OFFSITE_PROVIDER=$(jq -er '.offsite_provider | select(type == "string")' "$MARKER_PATH")
RECOVERY_ACK_BODY_SHA256=""
# A rollout-compatible v2 marker committed by the retired unsigned entrypoint
# is not proof of the new recovery authority. Advertise it as pending so the
# owner Mac re-verifies and upgrades it with a signed acknowledgement.
if [ "$OFFSITE_COMMITTED" = true ]; then
    if jq -e 'has("owner_mac_recovery_ack")' "$MARKER_PATH" >/dev/null; then
        verify_owner_mac_recovery_evidence latest >/dev/null || {
            echo "Committed owner-Mac recovery evidence failed cryptographic verification." >&2
            exit 1
        }
        RECOVERY_ACK_BODY_SHA256=$(jq -er \
            '.owner_mac_recovery_ack.body_sha256 | select(type == "string")' "$MARKER_PATH")
    else
        OFFSITE_COMMITTED=false
        OFFSITE_PROVIDER=owner-mac-pull-pending
    fi
fi
backup_manifest_validate_set_id "$SET_ID" || { echo "Unsafe backup set id." >&2; exit 1; }
[[ "$MANIFEST_SHA256" =~ ^[0-9a-f]{64}$ ]] || { echo "Invalid manifest hash." >&2; exit 1; }
[[ "$SOURCE_SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "Invalid source SHA." >&2; exit 1; }
[[ "$SIGNING_FINGERPRINT" =~ ^([A-F0-9]{40}|[A-F0-9]{64})$ ]] || {
    echo "Invalid signing fingerprint." >&2
    exit 1
}

BACKUP_DIR="${PROJECT_DIR}/backups"
DB_NAME="db_${SET_ID}.dump.gpg"
UPLOADS_NAME="uploads_${SET_ID}.tar.gz.gpg"
MANIFEST_NAME="backup_${SET_ID}.manifest.json"
SIGNATURE_NAME="${MANIFEST_NAME}.asc"
for file_name in "$DB_NAME" "$UPLOADS_NAME" "$MANIFEST_NAME" "$SIGNATURE_NAME"; do
    file_path="${BACKUP_DIR}/${file_name}"
    if [ -L "$file_path" ] || [ ! -s "$file_path" ]; then
        echo "Backup set is incomplete or unsafe." >&2
        exit 1
    fi
done
if [ "$(_backup_manifest_sha256 "${BACKUP_DIR}/${MANIFEST_NAME}")" != "$MANIFEST_SHA256" ]; then
    echo "Backup manifest hash drifted." >&2
    exit 1
fi
verify_backup_manifest \
    "${BACKUP_DIR}/${MANIFEST_NAME}" "${BACKUP_DIR}/${SIGNATURE_NAME}" \
    "$SIGNING_FINGERPRINT" "$SET_ID" \
    "${BACKUP_DIR}/${DB_NAME}" "${BACKUP_DIR}/${UPLOADS_NAME}" >/dev/null

jq -cnS \
    --arg setId "$SET_ID" \
    --arg manifestSha256 "$MANIFEST_SHA256" \
    --arg sourceSha "$SOURCE_SHA" \
    --arg signingFingerprint "$SIGNING_FINGERPRINT" \
    --argjson offsiteCommitted "$OFFSITE_COMMITTED" \
    --arg offsiteProvider "$OFFSITE_PROVIDER" \
    --arg recoveryAckBodySha256 "$RECOVERY_ACK_BODY_SHA256" \
    --arg database "$DB_NAME" \
    --arg uploads "$UPLOADS_NAME" \
    --arg manifest "$MANIFEST_NAME" \
    --arg signature "$SIGNATURE_NAME" \
    '{version:2,set_id:$setId,manifest_sha256:$manifestSha256,source_sha:$sourceSha,signing_fingerprint:$signingFingerprint,offsite_committed:$offsiteCommitted,offsite_provider:$offsiteProvider,files:{database:$database,uploads:$uploads,manifest:$manifest,signature:$signature}}
      + (if $offsiteCommitted then {recovery_ack_body_sha256:$recoveryAckBodySha256} else {} end)'
