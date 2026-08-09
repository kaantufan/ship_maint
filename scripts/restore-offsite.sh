#!/bin/bash
# restore-offsite.sh — Backblaze B2'dan yedek indir ve restore et
# Usage: ./scripts/restore-offsite.sh SET_ID [--ciphertext-only]
# Example: ./scripts/restore-offsite.sh scheduled_20260716_030000

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
BACKUP_DIR="${PROJECT_DIR}/backups"

# Load .env
if [ -f "${PROJECT_DIR}/.env" ]; then
    set -a
    source "${PROJECT_DIR}/.env"
    set +a
fi

SET_ID="${1:-}"
CIPHERTEXT_ONLY=false
if [ "${2:-}" = --ciphertext-only ] && [ "$#" -eq 2 ]; then
    CIPHERTEXT_ONLY=true
elif [ "$#" -gt 1 ]; then
    echo "Usage: $0 SET_ID [--ciphertext-only]" >&2
    exit 2
fi
if [ -z "$SET_ID" ]; then
    echo "Usage: $0 SET_ID [--ciphertext-only]"
    echo ""
    echo "Examples:"
    echo "  $0 scheduled_20260716_030000"
    echo "  $0 predeploy_20260716_120000"
    echo "Legacy timestamp-only IDs remain accepted: $0 20260423_030000"
    exit 1
fi

if [[ ! "$SET_ID" =~ ^(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6}$ ]]; then
    echo "❌ SET_ID must be scheduled_YYYYMMDD_HHMMSS, predeploy_YYYYMMDD_HHMMSS, or legacy YYYYMMDD_HHMMSS."
    exit 2
fi

if [ -z "${B2_BUCKET:-}" ]; then
    echo "❌ B2_BUCKET not set in .env — cannot restore from off-site"
    exit 1
fi
B2_REMOTE_NAME="${B2_REMOTE_NAME:-b2-backup}"

if ! command -v rclone &> /dev/null; then
    echo "❌ rclone not installed. Install: curl https://rclone.org/install.sh | sudo bash"
    exit 1
fi
if ! command -v flock >/dev/null 2>&1; then
    echo "❌ flock is required for concurrency-safe off-site restores."
    exit 1
fi

if [ -L "${BACKUP_DIR}" ] || { [ -e "${BACKUP_DIR}" ] && [ ! -d "${BACKUP_DIR}" ]; }; then
    echo "❌ Backup path must be a real directory, not a symlink or non-directory."
    exit 1
fi
mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"
exec 8>"${BACKUP_DIR}/.restore.lock"
if ! flock -n 8; then
    echo "❌ Another off-site restore is already running."
    exit 1
fi

DB_OUTPUT="${BACKUP_DIR}/db_${SET_ID}.dump"
UPLOADS_OUTPUT="${BACKUP_DIR}/uploads_${SET_ID}.tar.gz"
DB_GPG_OUTPUT="${DB_OUTPUT}.gpg"
UPLOADS_GPG_OUTPUT="${UPLOADS_OUTPUT}.gpg"
MANIFEST_OUTPUT="${BACKUP_DIR}/backup_${SET_ID}.manifest.json"
SIGNATURE_OUTPUT="${MANIFEST_OUTPUT}.asc"
PRIVATE_TEMP_ROOT="${TMPDIR:-/tmp}"
if [ -L "$PRIVATE_TEMP_ROOT" ] || [ ! -d "$PRIVATE_TEMP_ROOT" ]; then
    echo "❌ Private temporary root must be a real directory."
    exit 1
fi
RESTORE_TEMP_DIR=$(mktemp -d "${PRIVATE_TEMP_ROOT%/}/neryth-offsite-restore.XXXXXX")
chmod 700 "$RESTORE_TEMP_DIR"
DB_TEMP="${RESTORE_TEMP_DIR}/database.dump"
UPLOADS_TEMP="${RESTORE_TEMP_DIR}/uploads.tar.gz"
DB_GPG_TEMP="${RESTORE_TEMP_DIR}/database.dump.gpg"
UPLOADS_GPG_TEMP="${RESTORE_TEMP_DIR}/uploads.tar.gz.gpg"
MANIFEST_TEMP="${RESTORE_TEMP_DIR}/backup.manifest.json"
SIGNATURE_TEMP="${MANIFEST_TEMP}.asc"
RESTORE_COMPLETE=false
DB_OUTPUT_CREATED=false
UPLOADS_OUTPUT_CREATED=false
DB_GPG_OUTPUT_CREATED=false
UPLOADS_GPG_OUTPUT_CREATED=false
MANIFEST_OUTPUT_CREATED=false
SIGNATURE_OUTPUT_CREATED=false
SIGNED_MANIFEST_PRESENT=false

cleanup_restore_partials() {
    case "$RESTORE_TEMP_DIR" in
        "${PRIVATE_TEMP_ROOT%/}/neryth-offsite-restore."*) rm -rf -- "$RESTORE_TEMP_DIR" ;;
        *) echo "❌ Refusing unsafe temporary restore cleanup path." >&2 ;;
    esac
    if [ "$RESTORE_COMPLETE" != true ]; then
        if [ "$DB_OUTPUT_CREATED" = true ]; then rm -f -- "$DB_OUTPUT"; fi
        if [ "$UPLOADS_OUTPUT_CREATED" = true ]; then rm -f -- "$UPLOADS_OUTPUT"; fi
        if [ "$DB_GPG_OUTPUT_CREATED" = true ]; then rm -f -- "$DB_GPG_OUTPUT"; fi
        if [ "$UPLOADS_GPG_OUTPUT_CREATED" = true ]; then rm -f -- "$UPLOADS_GPG_OUTPUT"; fi
        if [ "$MANIFEST_OUTPUT_CREATED" = true ]; then rm -f -- "$MANIFEST_OUTPUT"; fi
        if [ "$SIGNATURE_OUTPUT_CREATED" = true ]; then rm -f -- "$SIGNATURE_OUTPUT"; fi
    fi
}
trap cleanup_restore_partials EXIT

output_paths=(
    "$DB_OUTPUT" "$UPLOADS_OUTPUT" "$DB_GPG_OUTPUT" "$UPLOADS_GPG_OUTPUT"
    "$MANIFEST_OUTPUT" "$SIGNATURE_OUTPUT"
)
for output_path in "${output_paths[@]}"; do
    if [ -e "$output_path" ] || [ -L "$output_path" ]; then
        echo "❌ Refusing to overwrite existing restore artifact: ${output_path##*/}"
        exit 1
    fi
done

echo "📥 Downloading from Backblaze B2..."

# Encrypted (.gpg) vs explicitly authorized legacy plaintext restore.
REMOTE_DB_FILES=$(rclone lsf "${B2_REMOTE_NAME}:${B2_BUCKET}/db/" --files-only)
REMOTE_UPLOADS_FILES=$(rclone lsf "${B2_REMOTE_NAME}:${B2_BUCKET}/uploads/" --files-only)
DB_GPG_PRESENT=false
UPLOADS_GPG_PRESENT=false
grep -Fxq "db_${SET_ID}.dump.gpg" <<<"$REMOTE_DB_FILES" && DB_GPG_PRESENT=true
grep -Fxq "uploads_${SET_ID}.tar.gz.gpg" <<<"$REMOTE_UPLOADS_FILES" && UPLOADS_GPG_PRESENT=true

if [ "$DB_GPG_PRESENT" != "$UPLOADS_GPG_PRESENT" ]; then
    echo "❌ Off-site encrypted backup set is incomplete."
    exit 1
fi

if [ "$DB_GPG_PRESENT" = true ]; then
    if ! command -v gpg >/dev/null 2>&1; then
        echo "❌ gpg is required to restore encrypted off-site backups."
        exit 1
    fi

    BACKUP_MANIFEST_LIBRARY="${SCRIPT_DIR}/lib/backup-manifest.sh"
    if [ -L "$BACKUP_MANIFEST_LIBRARY" ] || [ ! -f "$BACKUP_MANIFEST_LIBRARY" ]; then
        echo "❌ Signed backup manifest verification library is unavailable."
        exit 1
    fi
    # shellcheck source=lib/backup-manifest.sh
    source "$BACKUP_MANIFEST_LIBRARY"

    MANIFEST_REMOTE_PATH=$(backup_manifest_remote_path "$SET_ID")
    SIGNATURE_REMOTE_PATH=$(backup_manifest_signature_remote_path "$SET_ID")
    if ! REMOTE_MANIFEST_FILES=$(rclone lsf "${B2_REMOTE_NAME}:${B2_BUCKET}/manifests/" --files-only); then
        echo "❌ Cannot enumerate signed backup manifests; refusing a downgrade to unsigned restore."
        exit 1
    fi
    MANIFEST_FILE_NAME="${MANIFEST_REMOTE_PATH#manifests/}"
    SIGNATURE_FILE_NAME="${SIGNATURE_REMOTE_PATH#manifests/}"
    MANIFEST_COUNT=$(awk -v expected="$MANIFEST_FILE_NAME" '$0 == expected { count += 1 } END { print count + 0 }' <<< "$REMOTE_MANIFEST_FILES")
    SIGNATURE_COUNT=$(awk -v expected="$SIGNATURE_FILE_NAME" '$0 == expected { count += 1 } END { print count + 0 }' <<< "$REMOTE_MANIFEST_FILES")

    if [ "$MANIFEST_COUNT" -eq 1 ] && [ "$SIGNATURE_COUNT" -eq 1 ]; then
        if [ -z "${BACKUP_SIGNING_FINGERPRINT:-}" ]; then
            echo "❌ BACKUP_SIGNING_FINGERPRINT is required to verify encrypted backup provenance."
            exit 1
        fi
        rclone copyto "${B2_REMOTE_NAME}:${B2_BUCKET}/${MANIFEST_REMOTE_PATH}" "$MANIFEST_TEMP" --progress
        rclone copyto "${B2_REMOTE_NAME}:${B2_BUCKET}/${SIGNATURE_REMOTE_PATH}" "$SIGNATURE_TEMP" --progress
        chmod 600 "$MANIFEST_TEMP" "$SIGNATURE_TEMP"
        SIGNED_MANIFEST_PRESENT=true
    elif [ "$MANIFEST_COUNT" -ne 0 ] || [ "$SIGNATURE_COUNT" -ne 0 ]; then
        echo "❌ Signed backup provenance is incomplete or duplicated; refusing mix-and-match restore."
        exit 1
    elif [ "$CIPHERTEXT_ONLY" = true ]; then
        echo "❌ Ciphertext-only retrieval requires complete signed backup provenance."
        exit 1
    elif [ "${ALLOW_UNSIGNED_ENCRYPTED_RESTORE:-false}" != true ]; then
        echo "❌ Encrypted backup has no signed manifest; legacy restore requires ALLOW_UNSIGNED_ENCRYPTED_RESTORE=true."
        exit 1
    else
        echo "⚠️  Explicitly restoring a legacy unsigned encrypted backup."
    fi

    rclone copyto "${B2_REMOTE_NAME}:${B2_BUCKET}/db/db_${SET_ID}.dump.gpg" "$DB_GPG_TEMP" --progress
    rclone copyto "${B2_REMOTE_NAME}:${B2_BUCKET}/uploads/uploads_${SET_ID}.tar.gz.gpg" "$UPLOADS_GPG_TEMP" --progress
    chmod 600 "$DB_GPG_TEMP" "$UPLOADS_GPG_TEMP"

    # Authenticity and exact ciphertext integrity are checked before either
    # archive is decrypted or any restore artifact is committed.
    if [ "$SIGNED_MANIFEST_PRESENT" = true ]; then
        verify_backup_manifest \
            "$MANIFEST_TEMP" "$SIGNATURE_TEMP" "$BACKUP_SIGNING_FINGERPRINT" \
            "$SET_ID" "$DB_GPG_TEMP" "$UPLOADS_GPG_TEMP"
    fi

    if [ "$CIPHERTEXT_ONLY" != true ]; then
        echo "🔓 Decrypting backups (requires GPG private key)..."
        gpg --batch --yes --output "$DB_TEMP" --decrypt "$DB_GPG_TEMP"
        gpg --batch --yes --output "$UPLOADS_TEMP" --decrypt "$UPLOADS_GPG_TEMP"
    fi
else
    if [ "$CIPHERTEXT_ONLY" = true ]; then
        echo "❌ Ciphertext-only retrieval refuses legacy plaintext off-site sets."
        exit 1
    fi
    if [ "${ALLOW_PLAINTEXT_OFFSITE_RESTORE:-false}" != true ]; then
        echo "❌ No encrypted set found; plaintext off-site restore requires ALLOW_PLAINTEXT_OFFSITE_RESTORE=true."
        exit 1
    fi
    DB_PLAIN_PRESENT=false
    UPLOADS_PLAIN_PRESENT=false
    grep -Fxq "db_${SET_ID}.dump" <<<"$REMOTE_DB_FILES" && DB_PLAIN_PRESENT=true
    grep -Fxq "uploads_${SET_ID}.tar.gz" <<<"$REMOTE_UPLOADS_FILES" && UPLOADS_PLAIN_PRESENT=true
    if [ "$DB_PLAIN_PRESENT" != true ] || [ "$UPLOADS_PLAIN_PRESENT" != true ]; then
        echo "❌ Off-site plaintext backup set is incomplete or missing."
        exit 1
    fi
    rclone copyto "${B2_REMOTE_NAME}:${B2_BUCKET}/db/db_${SET_ID}.dump" "$DB_TEMP" --progress
    rclone copyto "${B2_REMOTE_NAME}:${B2_BUCKET}/uploads/uploads_${SET_ID}.tar.gz" "$UPLOADS_TEMP" --progress
fi

if [ "$CIPHERTEXT_ONLY" != true ]; then
    chmod 600 "$DB_TEMP" "$UPLOADS_TEMP"
    if command -v pg_restore >/dev/null 2>&1; then
        pg_restore --list "$DB_TEMP" >/dev/null
    elif command -v docker >/dev/null 2>&1; then
        docker compose -f "${PROJECT_DIR}/docker-compose.prod.yml" exec -T db pg_restore --list < "$DB_TEMP" >/dev/null
    else
        echo "❌ pg_restore or the production Docker stack is required to validate the database archive."
        exit 1
    fi
fi

validate_uploads_archive_policy() {
    local archive_path="$1"

    # Listing is intentionally evaluated before any extraction. Only regular
    # files and directories rooted at app/uploads are accepted. Newline-bearing
    # or otherwise ambiguous names become invalid extra records and fail closed.
    if ! tar -tzf "$archive_path" | awk '
        BEGIN { count = 0 }
        {
            entry = $0
            count += 1
            if (entry != "app/uploads" && entry != "app/uploads/" && index(entry, "app/uploads/") != 1) exit 1
            if (entry ~ /^\// || entry ~ /\/\//) exit 1
            segment_count = split(entry, segments, "/")
            for (index_value = 1; index_value <= segment_count; index_value += 1) {
                if (segments[index_value] == ".." || segments[index_value] == ".") exit 1
            }
        }
        END { if (count == 0) exit 1 }
    '; then
        echo "❌ Uploads archive contains an unsafe or out-of-scope path."
        return 1
    fi

    if ! tar -tvzf "$archive_path" | awk '
        BEGIN { count = 0 }
        {
            count += 1
            entry_type = substr($1, 1, 1)
            if (entry_type != "-" && entry_type != "d") exit 1
        }
        END { if (count == 0) exit 1 }
    '; then
        echo "❌ Uploads archive contains a link or another unsafe entry type."
        return 1
    fi
}

if [ "$CIPHERTEXT_ONLY" != true ]; then
    validate_uploads_archive_policy "$UPLOADS_TEMP"
fi

commit_restore_artifact() {
    local source_path="$1"
    local destination_path="$2"
    if ! mv -n -- "$source_path" "$destination_path" || [ -e "$source_path" ]; then
        echo "❌ Restore destination appeared concurrently: ${destination_path##*/}"
        return 1
    fi
}

if [ "$DB_GPG_PRESENT" = true ]; then
    commit_restore_artifact "$DB_GPG_TEMP" "$DB_GPG_OUTPUT"
    DB_GPG_OUTPUT_CREATED=true
    commit_restore_artifact "$UPLOADS_GPG_TEMP" "$UPLOADS_GPG_OUTPUT"
    UPLOADS_GPG_OUTPUT_CREATED=true
fi
if [ "$SIGNED_MANIFEST_PRESENT" = true ]; then
    commit_restore_artifact "$MANIFEST_TEMP" "$MANIFEST_OUTPUT"
    MANIFEST_OUTPUT_CREATED=true
    commit_restore_artifact "$SIGNATURE_TEMP" "$SIGNATURE_OUTPUT"
    SIGNATURE_OUTPUT_CREATED=true
fi
if [ "$CIPHERTEXT_ONLY" != true ]; then
    commit_restore_artifact "$DB_TEMP" "$DB_OUTPUT"
    DB_OUTPUT_CREATED=true
    commit_restore_artifact "$UPLOADS_TEMP" "$UPLOADS_OUTPUT"
    UPLOADS_OUTPUT_CREATED=true
fi
RESTORE_COMPLETE=true

echo "✅ Downloaded:"
if [ "$CIPHERTEXT_ONLY" != true ]; then
    echo "   ${DB_OUTPUT}"
    echo "   ${UPLOADS_OUTPUT}"
else
    echo "   ${DB_GPG_OUTPUT}"
    echo "   ${UPLOADS_GPG_OUTPUT}"
fi
if [ "$SIGNED_MANIFEST_PRESENT" = true ]; then
    echo "   ${MANIFEST_OUTPUT}"
    echo "   ${SIGNATURE_OUTPUT}"
fi
echo ""
echo "✅ Retrieval and archive validation completed; no database or uploads volume was mutated."
echo "➡️  Legacy scripts/restore.sh is retired."
echo "   Signed target restores must use server-switch-db-transfer.sh --restore-target with its exact checkpoint and approval fence."
