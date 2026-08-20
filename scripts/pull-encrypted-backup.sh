#!/bin/bash
# Pull the latest signed encrypted production backup onto the FileVault owner
# Mac, verify it locally, then acknowledge only the exact manifest hash.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=scripts/lib/backup-manifest.sh
source "${SCRIPT_DIR}/lib/backup-manifest.sh"

REMOTE_HOST=neryth
REMOTE_PROJECT=/home/kaan/neryth
TARGET_ROOT="${NERYTH_OWNER_OFFSITE_BACKUP_ROOT:-${HOME}/NerythOffsiteBackups}"
SIGNER_AUTHORITY_PATH="${HOME}/Library/Application Support/NerythBackupPull/backup-signing-fingerprint"
if [[ "$TARGET_ROOT" != /* ]] || [ -L "$TARGET_ROOT" ]; then
    echo "❌ Owner off-site backup root must be an absolute real directory." >&2
    exit 1
fi
mkdir -p "$TARGET_ROOT"
chmod 700 "$TARGET_ROOT"

if [ ! -f "$SIGNER_AUTHORITY_PATH" ] || [ -L "$SIGNER_AUTHORITY_PATH" ] \
    || [ "$(stat -f '%u' "$SIGNER_AUTHORITY_PATH")" != "$(id -u)" ] \
    || [ "$(stat -f '%Lp' "$SIGNER_AUTHORITY_PATH")" != 600 ] \
    || [ "$(stat -f '%l' "$SIGNER_AUTHORITY_PATH")" != 1 ]; then
    echo "❌ Local backup signer authority is missing or unsafe." >&2
    exit 1
fi
LOCAL_SIGNING_FINGERPRINT=$(tr -d '\n' < "$SIGNER_AUTHORITY_PATH")
[[ "$LOCAL_SIGNING_FINGERPRINT" =~ ^([A-F0-9]{40}|[A-F0-9]{64})$ ]] || {
    echo "❌ Local backup signer authority is invalid." >&2
    exit 1
}

METADATA=$(ssh "$REMOTE_HOST" /home/kaan/neryth/scripts/describe-backup-for-pull.sh)
if ! jq -e '
    .version == 2
      and ((.offsite_committed == false and .offsite_provider == "owner-mac-pull-pending")
        or (.offsite_committed == true and .offsite_provider == "owner-mac-encrypted-pull"))' \
    <<<"$METADATA" >/dev/null; then
    echo "❌ Remote backup off-site state is invalid." >&2
    exit 1
fi
SET_ID=$(jq -er '.set_id | select(type == "string")' <<<"$METADATA")
MANIFEST_SHA256=$(jq -er '.manifest_sha256 | select(type == "string")' <<<"$METADATA")
SOURCE_SHA=$(jq -er '.source_sha | select(type == "string")' <<<"$METADATA")
SIGNING_FINGERPRINT=$(jq -er '.signing_fingerprint | select(type == "string")' <<<"$METADATA")
OFFSITE_COMMITTED=$(jq -r '.offsite_committed' <<<"$METADATA")
backup_manifest_validate_set_id "$SET_ID" || { echo "❌ Remote returned an unsafe set id." >&2; exit 1; }
[[ "$MANIFEST_SHA256" =~ ^[0-9a-f]{64}$ ]] || { echo "❌ Remote manifest hash is invalid." >&2; exit 1; }
[[ "$SOURCE_SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "❌ Remote source SHA is invalid." >&2; exit 1; }
[[ "$SIGNING_FINGERPRINT" =~ ^([A-F0-9]{40}|[A-F0-9]{64})$ ]] || {
    echo "❌ Remote signing fingerprint is invalid." >&2
    exit 1
}
[ "$SIGNING_FINGERPRINT" = "$LOCAL_SIGNING_FINGERPRINT" ] || {
    echo "❌ Remote signing fingerprint differs from the pinned owner-Mac authority." >&2
    exit 1
}

for field in database uploads manifest signature; do
    file_name=$(jq -er --arg field "$field" '.files[$field] | select(type == "string")' <<<"$METADATA")
    case "$field:$file_name" in
        "database:db_${SET_ID}.dump.gpg"|\
        "uploads:uploads_${SET_ID}.tar.gz.gpg"|\
        "manifest:backup_${SET_ID}.manifest.json"|\
        "signature:backup_${SET_ID}.manifest.json.asc") ;;
        *) echo "❌ Remote backup filename contract is invalid." >&2; exit 1 ;;
    esac
done

GNUPG_HOME="${TARGET_ROOT}/.verification-gnupg"
if [ -L "$GNUPG_HOME" ]; then
    echo "❌ Backup verification keyring must not be a symlink." >&2
    exit 1
fi
mkdir -p "$GNUPG_HOME"
chmod 700 "$GNUPG_HOME"
PUBLIC_KEY_TEMP=$(mktemp "${TARGET_ROOT}/.signing-key.XXXXXX")
INCOMING_DIR=""
cleanup_pull() {
    rm -f -- "$PUBLIC_KEY_TEMP"
    case "$INCOMING_DIR" in
        "${TARGET_ROOT}/.incoming-${SET_ID}."*) rm -rf -- "$INCOMING_DIR" ;;
        "") ;;
        *) echo "❌ Refusing unsafe incoming backup cleanup path." >&2 ;;
    esac
}
trap cleanup_pull EXIT
ssh "$REMOTE_HOST" gpg --batch --armor --export "$SIGNING_FINGERPRINT" > "$PUBLIC_KEY_TEMP"
if [ ! -s "$PUBLIC_KEY_TEMP" ]; then
    echo "❌ Remote signing public key export was empty." >&2
    exit 1
fi
GNUPGHOME="$GNUPG_HOME" gpg --batch --import "$PUBLIC_KEY_TEMP" >/dev/null 2>&1
IMPORTED_FINGERPRINTS=$(GNUPGHOME="$GNUPG_HOME" gpg --batch --with-colons --fingerprint \
    --list-keys "$SIGNING_FINGERPRINT" 2>/dev/null \
    | awk -F: '$1 == "fpr" { print toupper($10) }')
if [ "$(printf '%s\n' "$IMPORTED_FINGERPRINTS" | grep -Fxc "$SIGNING_FINGERPRINT")" -ne 1 ]; then
    echo "❌ Local verification keyring does not contain the exact signer." >&2
    exit 1
fi

FINAL_DIR="${TARGET_ROOT}/${SET_ID}"
verify_local_backup_set() {
    local set_directory=$1
    if [ -L "$set_directory" ] || [ ! -d "$set_directory" ]; then
        echo "❌ Owner off-site backup set must be a real directory." >&2
        return 1
    fi
    if [ "$(stat -f '%u' "$set_directory")" != "$(id -u)" ] || [ "$(stat -f '%Lp' "$set_directory")" != 700 ]; then
        echo "❌ Owner off-site backup set ownership or mode is unsafe." >&2
        return 1
    fi
    local file_name
    for file_name in \
        "db_${SET_ID}.dump.gpg" \
        "uploads_${SET_ID}.tar.gz.gpg" \
        "backup_${SET_ID}.manifest.json" \
        "backup_${SET_ID}.manifest.json.asc"; do
        local file_path="${set_directory}/${file_name}"
        if [ -L "$file_path" ] || [ ! -f "$file_path" ] \
            || [ "$(stat -f '%u' "$file_path")" != "$(id -u)" ] \
            || [ "$(stat -f '%l' "$file_path")" != 1 ] \
            || [ "$(stat -f '%Lp' "$file_path")" != 600 ]; then
            echo "❌ Owner off-site backup file ownership or mode is unsafe." >&2
            return 1
        fi
    done
    if [ "$(_backup_manifest_sha256 "${set_directory}/backup_${SET_ID}.manifest.json")" != "$MANIFEST_SHA256" ]; then
        echo "❌ Local manifest hash does not match remote metadata." >&2
        return 1
    fi
    GNUPGHOME="$GNUPG_HOME" verify_backup_manifest \
        "${set_directory}/backup_${SET_ID}.manifest.json" \
        "${set_directory}/backup_${SET_ID}.manifest.json.asc" \
        "$SIGNING_FINGERPRINT" "$SET_ID" \
        "${set_directory}/db_${SET_ID}.dump.gpg" \
        "${set_directory}/uploads_${SET_ID}.tar.gz.gpg" >/dev/null
}

if [ -e "$FINAL_DIR" ] || [ -L "$FINAL_DIR" ]; then
    verify_local_backup_set "$FINAL_DIR"
    if [ "$OFFSITE_COMMITTED" = false ]; then
        ssh "$REMOTE_HOST" "${REMOTE_PROJECT}/scripts/acknowledge-pulled-backup.sh" \
            --set-id "$SET_ID" \
            --manifest-sha256 "$MANIFEST_SHA256" \
            --source-sha "$SOURCE_SHA"
    else
        echo "✅ Exact owner Mac off-site acknowledgement already committed."
    fi
    echo "✅ Existing encrypted backup reverified on the owner Mac: ${SET_ID}"
    exit 0
fi
INCOMING_DIR=$(mktemp -d "${TARGET_ROOT}/.incoming-${SET_ID}.XXXXXX")
chmod 700 "$INCOMING_DIR"
for file_name in \
    "db_${SET_ID}.dump.gpg" \
    "uploads_${SET_ID}.tar.gz.gpg" \
    "backup_${SET_ID}.manifest.json" \
    "backup_${SET_ID}.manifest.json.asc"; do
    scp -q "${REMOTE_HOST}:${REMOTE_PROJECT}/backups/${file_name}" "${INCOMING_DIR}/${file_name}"
    chmod 600 "${INCOMING_DIR}/${file_name}"
done

verify_local_backup_set "$INCOMING_DIR"

mv -n -- "$INCOMING_DIR" "$FINAL_DIR"
if [ -e "$INCOMING_DIR" ] || [ ! -d "$FINAL_DIR" ]; then
    echo "❌ Owner off-site destination appeared concurrently." >&2
    exit 1
fi
INCOMING_DIR=""

if [ "$OFFSITE_COMMITTED" = false ]; then
    ssh "$REMOTE_HOST" "${REMOTE_PROJECT}/scripts/acknowledge-pulled-backup.sh" \
        --set-id "$SET_ID" \
        --manifest-sha256 "$MANIFEST_SHA256" \
        --source-sha "$SOURCE_SHA"
else
    echo "✅ Exact owner Mac off-site acknowledgement already committed."
fi

echo "✅ Encrypted signed backup verified and committed on the owner Mac: ${SET_ID}"
