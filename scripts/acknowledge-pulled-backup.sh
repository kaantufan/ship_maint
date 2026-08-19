#!/bin/bash
# Mark one exact encrypted backup set as off-site only after the owner Mac has
# pulled and independently verified its signed manifest and ciphertext bytes.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
# shellcheck source=scripts/lib/backup-manifest.sh
source "${SCRIPT_DIR}/lib/backup-manifest.sh"

usage() {
    echo "Usage: $0 --set-id <scheduled_|predeploy_YYYYMMDD_HHMMSS> --manifest-sha256 <64hex> --source-sha <40hex>" >&2
}

SET_ID=""
MANIFEST_SHA256=""
SOURCE_SHA=""
while [ "$#" -gt 0 ]; do
    case "$1" in
        --set-id) [ "$#" -ge 2 ] || { usage; exit 2; }; SET_ID="$2"; shift 2 ;;
        --manifest-sha256) [ "$#" -ge 2 ] || { usage; exit 2; }; MANIFEST_SHA256="$2"; shift 2 ;;
        --source-sha) [ "$#" -ge 2 ] || { usage; exit 2; }; SOURCE_SHA="$2"; shift 2 ;;
        *) usage; exit 2 ;;
    esac
done

backup_manifest_validate_set_id "$SET_ID" || { usage; exit 2; }
[[ "$MANIFEST_SHA256" =~ ^[0-9a-f]{64}$ ]] || { usage; exit 2; }
[[ "$SOURCE_SHA" =~ ^[0-9a-f]{40}$ ]] || { usage; exit 2; }

if [ -f "${PROJECT_DIR}/.env" ]; then
    # shellcheck source=/dev/null
    source "${PROJECT_DIR}/.env"
fi
if [ "${BACKUP_OFFSITE_MODE:-}" != owner-mac-pull ]; then
    echo "❌ Off-site acknowledgement requires BACKUP_OFFSITE_MODE=owner-mac-pull." >&2
    exit 1
fi
[[ "${BACKUP_SIGNING_FINGERPRINT:-}" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]] || {
    echo "❌ BACKUP_SIGNING_FINGERPRINT is not pinned." >&2
    exit 1
}
BACKUP_SIGNING_FINGERPRINT=$(printf '%s' "$BACKUP_SIGNING_FINGERPRINT" | tr '[:lower:]' '[:upper:]')

BACKUP_DIR="${PROJECT_DIR}/backups"
STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"
MARKER_PATH="${STATE_DIR}/last-backup.json"
OFFSITE_MARKER_PATH="${STATE_DIR}/last-offsite-backup.json"
DB_PATH="${BACKUP_DIR}/db_${SET_ID}.dump.gpg"
UPLOADS_PATH="${BACKUP_DIR}/uploads_${SET_ID}.tar.gz.gpg"
MANIFEST_PATH="${BACKUP_DIR}/backup_${SET_ID}.manifest.json"
SIGNATURE_PATH="${MANIFEST_PATH}.asc"

command -v flock >/dev/null 2>&1 || { echo "❌ flock is required." >&2; exit 1; }
exec 8>"${BACKUP_DIR}/.backup.lock"
flock 8

for input_path in "$MARKER_PATH" "$DB_PATH" "$UPLOADS_PATH" "$MANIFEST_PATH" "$SIGNATURE_PATH"; do
    if [ -L "$input_path" ] || [ ! -f "$input_path" ] || [ ! -s "$input_path" ]; then
        echo "❌ Backup acknowledgement input is missing, empty, or symlinked." >&2
        exit 1
    fi
done

DEPLOYED_SHA_PATH="${STATE_DIR}/deployed-sha"
if [ -L "$DEPLOYED_SHA_PATH" ] || [ ! -s "$DEPLOYED_SHA_PATH" ]; then
    echo "❌ Backup acknowledgement requires the deployed-release marker." >&2
    exit 1
fi
DEPLOYED_SHA_OWNER=$(stat -c '%u' "$DEPLOYED_SHA_PATH" 2>/dev/null || stat -f '%u' "$DEPLOYED_SHA_PATH")
DEPLOYED_SHA_MODE=$(stat -c '%a' "$DEPLOYED_SHA_PATH" 2>/dev/null || stat -f '%Lp' "$DEPLOYED_SHA_PATH")
DEPLOYED_SHA_NLINK=$(stat -c '%h' "$DEPLOYED_SHA_PATH" 2>/dev/null || stat -f '%l' "$DEPLOYED_SHA_PATH")
if [ "$DEPLOYED_SHA_OWNER" != "$(id -u)" ] || [ "$DEPLOYED_SHA_MODE" != 600 ] || [ "$DEPLOYED_SHA_NLINK" != 1 ]; then
    echo "❌ Deployed-release marker ownership or mode is unsafe." >&2
    exit 1
fi
CURRENT_SOURCE_SHA=$(tr -d '[:space:]' < "$DEPLOYED_SHA_PATH")
if [ "$CURRENT_SOURCE_SHA" != "$SOURCE_SHA" ]; then
    echo "❌ Backup source SHA no longer matches the deployed release." >&2
    exit 1
fi
if [ "$(_backup_manifest_sha256 "$MANIFEST_PATH")" != "$MANIFEST_SHA256" ]; then
    echo "❌ Pulled manifest hash does not match the live backup set." >&2
    exit 1
fi
verify_backup_manifest \
    "$MANIFEST_PATH" "$SIGNATURE_PATH" "$BACKUP_SIGNING_FINGERPRINT" \
    "$SET_ID" "$DB_PATH" "$UPLOADS_PATH" >/dev/null

if ! jq -e \
    --arg setId "$SET_ID" \
    --arg manifestSha256 "$MANIFEST_SHA256" \
    --arg sourceSha "$SOURCE_SHA" \
    --arg signingFingerprint "$BACKUP_SIGNING_FINGERPRINT" \
    '.version == 2
      and .set_id == $setId
      and .manifest_sha256 == $manifestSha256
      and .source_sha == $sourceSha
      and .signing_fingerprint == $signingFingerprint
      and ((.offsite_committed == false and .offsite_provider == "owner-mac-pull-pending")
        or (.offsite_committed == true and .offsite_provider == "owner-mac-encrypted-pull"))' \
    "$MARKER_PATH" >/dev/null; then
    echo "❌ Freshness marker does not describe this exact pending pull." >&2
    exit 1
fi

MARKER_TEMP=""
OFFSITE_MARKER_TEMP=""
cleanup_marker_temps() {
    [ -z "$MARKER_TEMP" ] || rm -f -- "$MARKER_TEMP"
    [ -z "$OFFSITE_MARKER_TEMP" ] || rm -f -- "$OFFSITE_MARKER_TEMP"
}
trap cleanup_marker_temps EXIT

publish_offsite_marker() {
    local source_path=$1
    OFFSITE_MARKER_TEMP=$(mktemp "${STATE_DIR}/.last-offsite-backup.XXXXXX")
    jq -cS . "$source_path" > "$OFFSITE_MARKER_TEMP"
    chmod 600 "$OFFSITE_MARKER_TEMP"
    mv -f -- "$OFFSITE_MARKER_TEMP" "$OFFSITE_MARKER_PATH"
    OFFSITE_MARKER_TEMP=""
}

if jq -e '.offsite_committed == true and .offsite_provider == "owner-mac-encrypted-pull"' \
    "$MARKER_PATH" >/dev/null; then
    publish_offsite_marker "$MARKER_PATH"
    echo "✅ Exact owner Mac off-site acknowledgement already committed."
    exit 0
fi

ACKNOWLEDGED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
ACKNOWLEDGED_EPOCH=$(date -u +%s)
MARKER_TEMP=$(mktemp "${STATE_DIR}/.last-backup-ack.XXXXXX")
jq -cS \
    --arg acknowledgedAt "$ACKNOWLEDGED_AT" \
    --argjson acknowledgedEpoch "$ACKNOWLEDGED_EPOCH" \
    '.offsite_committed = true
      | .offsite_provider = "owner-mac-encrypted-pull"
      | .offsite_acknowledged_at = $acknowledgedAt
      | .offsite_acknowledged_epoch = $acknowledgedEpoch' \
    "$MARKER_PATH" > "$MARKER_TEMP"
chmod 600 "$MARKER_TEMP"
publish_offsite_marker "$MARKER_TEMP"
mv -f -- "$MARKER_TEMP" "$MARKER_PATH"
MARKER_TEMP=""
trap - EXIT

echo "✅ Exact encrypted backup set acknowledged off-site on the owner Mac."
