#!/bin/bash
# backup.sh — Database + uploads backup script
# Usage: ./scripts/backup.sh [--verify-provider]
# Recommended: Add to crontab: 15 */6 * * * /path/to/scripts/backup.sh

set +x +v
unset PS4
set -euo pipefail
umask 077
unset BASH_ENV ENV CDPATH GLOBIGNORE NODE_OPTIONS NODE_PATH LD_PRELOAD \
    DYLD_INSERT_LIBRARIES DYLD_LIBRARY_PATH

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
source "${SCRIPT_DIR}/lib/backup-retention.sh"
source "${SCRIPT_DIR}/lib/b2-lifecycle.sh"
source "${SCRIPT_DIR}/lib/backup-manifest.sh"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
BACKUP_DIR="${PROJECT_DIR}/backups"
DATE=$(date +%Y%m%d_%H%M%S)
MODE=backup
CALLER_BACKUP_SOURCE_RELEASE_SHA="${BACKUP_SOURCE_RELEASE_SHA:-}"

if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "${1:-}" != --verify-provider ]; }; then
    echo "Usage: $0 [--verify-provider]" >&2
    exit 2
fi
if [ "${1:-}" = --verify-provider ]; then
    MODE=verify-provider
fi

# Load env vars
if [ -f "${PROJECT_DIR}/.env" ]; then
    source "${PROJECT_DIR}/.env"
fi
unset BASH_ENV ENV CDPATH GLOBIGNORE NODE_OPTIONS NODE_PATH LD_PRELOAD \
    DYLD_INSERT_LIBRARIES DYLD_LIBRARY_PATH
if [ "${BACKUP_SOURCE_RELEASE_SHA:-}" != "$CALLER_BACKUP_SOURCE_RELEASE_SHA" ]; then
    echo "❌ .env may not set or replace the deploy-controlled backup source SHA." >&2
    exit 1
fi
BACKUP_SOURCE_RELEASE_SHA="$CALLER_BACKUP_SOURCE_RELEASE_SHA"
readonly BACKUP_SOURCE_RELEASE_SHA

POSTGRES_USER="${POSTGRES_USER:-postgres}"
POSTGRES_DB="${POSTGRES_DB:-neryth}"
BACKUP_KIND="${BACKUP_KIND:-scheduled}"
case "$BACKUP_KIND" in
    scheduled|predeploy) ;;
    *) echo "❌ BACKUP_KIND must be scheduled or predeploy."; exit 2 ;;
esac
RETAIN_DAYS="${BACKUP_RETAIN_DAYS:-30}"
BACKUP_SCHEDULED_MAX_SETS="${BACKUP_SCHEDULED_MAX_SETS:-28}"
BACKUP_PREDEPLOY_MAX_SETS="${BACKUP_PREDEPLOY_MAX_SETS:-3}"
BACKUP_LEGACY_MAX_SETS="${BACKUP_LEGACY_MAX_SETS:-3}"
BACKUP_LOCAL_ENCRYPTION_REQUIRED="${BACKUP_LOCAL_ENCRYPTION_REQUIRED:-true}"
BACKUP_SIGNED_MANIFEST_REQUIRED="${BACKUP_SIGNED_MANIFEST_REQUIRED:-true}"
B2_REMOTE_NAME="${B2_REMOTE_NAME:-b2-backup}"
if [ -n "${BACKUP_OFFSITE_MODE:-}" ]; then
    RESOLVED_BACKUP_OFFSITE_MODE="$BACKUP_OFFSITE_MODE"
elif [ -n "${B2_BUCKET:-}" ]; then
    RESOLVED_BACKUP_OFFSITE_MODE=b2
else
    RESOLVED_BACKUP_OFFSITE_MODE=local-only
fi
case "$RESOLVED_BACKUP_OFFSITE_MODE" in
    b2|owner-mac-pull|local-only) ;;
    *) echo "❌ BACKUP_OFFSITE_MODE must be b2, owner-mac-pull, or local-only."; exit 2 ;;
esac
PRODUCTION_BACKUP_MODE=false
if [ "${NODE_ENV:-}" = production ] || [ "$RESOLVED_BACKUP_OFFSITE_MODE" = owner-mac-pull ]; then
    PRODUCTION_BACKUP_MODE=true
fi
readonly PRODUCTION_BACKUP_MODE
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"
BACKUP_SET_ID="${BACKUP_KIND}_${DATE}"
DB_BACKUP="${BACKUP_DIR}/db_${BACKUP_SET_ID}.dump"
UPLOADS_BACKUP="${BACKUP_DIR}/uploads_${BACKUP_SET_ID}.tar.gz"
DB_GPG_BACKUP="${DB_BACKUP}.gpg"
UPLOADS_GPG_BACKUP="${UPLOADS_BACKUP}.gpg"
MANIFEST_BACKUP="${BACKUP_DIR}/backup_${BACKUP_SET_ID}.manifest.json"
MANIFEST_SIGNATURE_BACKUP="${MANIFEST_BACKUP}.asc"
DB_TEMP="${BACKUP_DIR}/.db_${BACKUP_SET_ID}_$$.dump.tmp"
UPLOADS_TEMP="${BACKUP_DIR}/.uploads_${BACKUP_SET_ID}_$$.tar.gz.tmp"
GPG_DB_TEMP="${BACKUP_DIR}/.db_${BACKUP_SET_ID}_$$.dump.gpg.tmp"
GPG_UPLOADS_TEMP="${BACKUP_DIR}/.uploads_${BACKUP_SET_ID}_$$.tar.gz.gpg.tmp"
MANIFEST_TEMP="${BACKUP_DIR}/.backup_${BACKUP_SET_ID}_$$.manifest.json.tmp"
MANIFEST_SIGNATURE_TEMP="${BACKUP_DIR}/.backup_${BACKUP_SET_ID}_$$.manifest.json.asc.tmp"
RCLONE_CONTRACT_CONFIG="${BACKUP_DIR}/.rclone-contract.$$.conf"
LOCAL_SET_COMPLETE=false
BACKUP_MARKER_TEMP=""

if [ "$PRODUCTION_BACKUP_MODE" = true ]; then
    case "$RESOLVED_BACKUP_OFFSITE_MODE" in
        b2)
            if [ -z "${B2_BUCKET:-}" ]; then
                echo "❌ B2_BUCKET is required for b2 production backups." >&2
                exit 1
            fi
            if [ -z "${S3_ACCESS_KEY_ID:-}" ]; then
                echo "❌ S3_ACCESS_KEY_ID is required to prove production backup credential isolation." >&2
                exit 1
            fi
            ;;
        owner-mac-pull)
            # The bucket identity remains configured so production startup can
            # prove app/recovery separation. This mode, not an empty bucket
            # string, is the hard provider-write boundary.
            ;;
        local-only)
            echo "❌ Production backups require b2 or owner-mac-pull off-site mode." >&2
            exit 1
            ;;
    esac
fi

require_positive_integer BACKUP_RETAIN_DAYS "$RETAIN_DAYS"
require_positive_integer BACKUP_SCHEDULED_MAX_SETS "$BACKUP_SCHEDULED_MAX_SETS"
require_positive_integer BACKUP_PREDEPLOY_MAX_SETS "$BACKUP_PREDEPLOY_MAX_SETS"
require_positive_integer BACKUP_LEGACY_MAX_SETS "$BACKUP_LEGACY_MAX_SETS"
if [ "$BACKUP_LOCAL_ENCRYPTION_REQUIRED" != true ]; then
    echo "❌ BACKUP_LOCAL_ENCRYPTION_REQUIRED must remain true; plaintext backups are forbidden."
    exit 2
fi
if [ "$BACKUP_SIGNED_MANIFEST_REQUIRED" != true ]; then
    echo "❌ BACKUP_SIGNED_MANIFEST_REQUIRED must remain true; unsigned backups are forbidden."
    exit 2
fi
if ! command -v jq >/dev/null 2>&1; then
    echo "❌ jq is required for canonical backup state markers."
    exit 1
fi

resolve_backup_source_sha() {
    local requested_source_sha deployed_sha git_source_sha

    requested_source_sha="${BACKUP_SOURCE_RELEASE_SHA:-}"
    if [ -n "$requested_source_sha" ]; then
        requested_source_sha=$(printf '%s' "$requested_source_sha" | tr '[:upper:]' '[:lower:]')
        [[ "$requested_source_sha" =~ ^[0-9a-f]{40}$ ]] || {
            echo "❌ BACKUP_SOURCE_RELEASE_SHA must be a full 40-character SHA." >&2
            return 1
        }
        deployed_sha=$(read_deployed_source_sha "Explicit backup source SHA") || return 1
        if [ "$deployed_sha" != "$requested_source_sha" ]; then
            echo "❌ Explicit backup source SHA does not match the deployed release." >&2
            return 1
        fi
        printf '%s' "$requested_source_sha"
        return
    fi

    # A source-first deploy advances Git HEAD before the runtime release marker.
    # Production backups protect the durable running release, never a candidate
    # checkout that has not passed health and commit gates yet.
    if [ "$PRODUCTION_BACKUP_MODE" = true ]; then
        read_deployed_source_sha "Production backup"
        return
    fi

    git_source_sha=$(git -C "$PROJECT_DIR" rev-parse --verify 'HEAD^{commit}' 2>/dev/null || true)
    git_source_sha=$(printf '%s' "$git_source_sha" | tr '[:upper:]' '[:lower:]')
    if [[ "$git_source_sha" =~ ^[0-9a-f]{40}$ ]]; then
        printf '%s' "$git_source_sha"
        return
    fi
    printf '0%.0s' {1..40}
}

read_deployed_source_sha() {
    local label="$1"
    local deployed_sha_path deployed_sha_owner deployed_sha_mode deployed_sha_nlink deployed_sha

    deployed_sha_path="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}/deployed-sha"
    if [ -L "$deployed_sha_path" ] || [ ! -s "$deployed_sha_path" ]; then
        echo "❌ ${label} requires the deployed-release marker." >&2
        return 1
    fi
    deployed_sha_owner=$(stat -c '%u' "$deployed_sha_path" 2>/dev/null || stat -f '%u' "$deployed_sha_path")
    deployed_sha_mode=$(stat -c '%a' "$deployed_sha_path" 2>/dev/null || stat -f '%Lp' "$deployed_sha_path")
    deployed_sha_nlink=$(stat -c '%h' "$deployed_sha_path" 2>/dev/null || stat -f '%l' "$deployed_sha_path")
    if [ "$deployed_sha_owner" != "$(id -u)" ] || [ "$deployed_sha_mode" != 600 ] || [ "$deployed_sha_nlink" != 1 ]; then
        echo "❌ Deployed-release marker ownership or mode is unsafe." >&2
        return 1
    fi
    deployed_sha=$(tr -d '[:space:]' < "$deployed_sha_path")
    if [[ ! "$deployed_sha" =~ ^[0-9a-f]{40}$ ]]; then
        echo "❌ Deployed-release marker is invalid." >&2
        return 1
    fi
    printf '%s' "$deployed_sha"
}

if [ "$RESOLVED_BACKUP_OFFSITE_MODE" = b2 ]; then
    B2_REMOTE_RETAIN_DAYS="${B2_REMOTE_RETAIN_DAYS:-90}"
    require_positive_integer B2_REMOTE_RETAIN_DAYS "$B2_REMOTE_RETAIN_DAYS"
    B2_ACCOUNT_STORAGE_BUDGET_BYTES="${B2_ACCOUNT_STORAGE_BUDGET_BYTES:-9500000000}"
    require_positive_integer B2_ACCOUNT_STORAGE_BUDGET_BYTES "$B2_ACCOUNT_STORAGE_BUDGET_BYTES"
    if [ "$B2_ACCOUNT_STORAGE_BUDGET_BYTES" -gt 10000000000 ]; then
        echo "❌ B2_ACCOUNT_STORAGE_BUDGET_BYTES must not exceed the 10 GB free allowance."
        exit 2
    fi
    B2_HIDDEN_VERSION_GRACE_DAYS="${B2_HIDDEN_VERSION_GRACE_DAYS:-30}"
    require_positive_integer B2_HIDDEN_VERSION_GRACE_DAYS "$B2_HIDDEN_VERSION_GRACE_DAYS"
    if [ "$B2_HIDDEN_VERSION_GRACE_DAYS" -lt 7 ]; then
        echo "❌ B2_HIDDEN_VERSION_GRACE_DAYS must be at least 7."
        exit 2
    fi
fi

if [ "$MODE" = verify-provider ]; then
    if [ "$RESOLVED_BACKUP_OFFSITE_MODE" != b2 ] \
        || [ -z "${B2_BUCKET:-}" ] || [ -z "${S3_ACCESS_KEY_ID:-}" ]; then
        echo "❌ --verify-provider requires b2 mode, B2_BUCKET, and S3_ACCESS_KEY_ID." >&2
        exit 1
    fi
    verify_b2_backup_provider_contract \
        "$B2_REMOTE_NAME" "$B2_BUCKET" \
        "$B2_REMOTE_RETAIN_DAYS" "$B2_HIDDEN_VERSION_GRACE_DAYS" \
        "$S3_ACCESS_KEY_ID"
    echo "✅ Read-only B2 backup provider contract verified."
    exit 0
fi

if [ "${NERYTH_BACKUP_LOCK_HELD:-}" != v1 ]; then
    exec /usr/bin/node "${SCRIPT_DIR}/lib/owner-mac-recovery-contract.cjs" \
        run-with-backup-lock backup
fi
/usr/bin/node "${SCRIPT_DIR}/lib/owner-mac-recovery-contract.cjs" \
    verify-inherited-backup-lock >/dev/null
# The first inherited-lock verifier reports a clean-host commission binding directly
# to the lock parent. Do not permit later reattestation calls to alter that report.
unset NERYTH_BACKUP_DIRECTORY_BINDING_REPORT_FD

# Bind the release being protected before any dump, archive, provider write,
# or plaintext-producing operation. The read-only provider verifier above
# does not create a backup set and therefore has no source-release identity.
# During a source-first deploy bootstrap this may intentionally be the durable
# deployed marker rather than Git HEAD.
if ! command -v flock >/dev/null 2>&1; then
    echo "❌ flock is required for concurrency-safe backups."
    exit 1
fi
if [ "$BACKUP_KIND" = scheduled ]; then
    # Hold the same lock as deploy for the entire scheduled backup. A cron run
    # must neither overtake a deploy nor replace its verified predeploy marker.
    exec 9>"/tmp/neryth-deploy.lock"
    if ! flock -n 9; then
        echo "ℹ️  Scheduled backup skipped because a Neryth deploy is active."
        exit 0
    fi
fi
BACKUP_SOURCE_SHA=$(resolve_backup_source_sha)
[[ "$BACKUP_SOURCE_SHA" =~ ^[0-9a-f]{40}$ ]] || {
    echo "❌ Backup source SHA is invalid." >&2
    exit 1
}

cleanup_partial_backups() {
    rm -f -- "$DB_TEMP" "$UPLOADS_TEMP" "$GPG_DB_TEMP" "$GPG_UPLOADS_TEMP" \
        "$MANIFEST_TEMP" "$MANIFEST_SIGNATURE_TEMP" "$RCLONE_CONTRACT_CONFIG"
    if [ -n "$BACKUP_MARKER_TEMP" ]; then rm -f -- "$BACKUP_MARKER_TEMP"; fi
    if [ "$LOCAL_SET_COMPLETE" != true ]; then
        rm -f -- "$DB_BACKUP" "$UPLOADS_BACKUP" "$DB_GPG_BACKUP" "$UPLOADS_GPG_BACKUP" \
            "$MANIFEST_BACKUP" "$MANIFEST_SIGNATURE_BACKUP"
    fi
}

echo "📦 Starting ${BACKUP_KIND} backup — ${DATE}"

# Older versions created archives with the host's permissive default umask.
# Repair those files before creating or uploading another backup.
chmod 700 "${BACKUP_DIR}"
find "${BACKUP_DIR}" -maxdepth 1 -type f -exec chmod 600 {} +
trap cleanup_partial_backups EXIT

# Validate caller-controlled identities before consulting local tools, and
# validate every cryptographic dependency before creating plaintext material.
if [[ ! "${BACKUP_GPG_RECIPIENT:-}" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]]; then
    echo "❌ BACKUP_GPG_RECIPIENT must be a pinned full GPG fingerprint."
    exit 1
fi
if [[ ! "${BACKUP_SIGNING_FINGERPRINT:-}" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]]; then
    echo "❌ BACKUP_SIGNING_FINGERPRINT must be a pinned full GPG fingerprint."
    exit 1
fi
if ! command -v gpg >/dev/null 2>&1; then
    echo "❌ Encrypted local backup requires gpg."
    exit 1
fi
if ! BACKUP_ENCRYPTION_KEY_INFO=$(resolve_backup_encryption_recipient \
    "$BACKUP_GPG_RECIPIENT" "${BACKUP_GPG_ENCRYPTION_SUBKEY_FINGERPRINT:-}"); then
    echo "❌ BACKUP_GPG_RECIPIENT does not resolve to one pinned usable encryption subkey."
    exit 1
fi
IFS=$'\t' read -r _ BACKUP_ENCRYPTION_RECIPIENT_FINGERPRINT \
    <<< "$BACKUP_ENCRYPTION_KEY_INFO"
unset BACKUP_ENCRYPTION_KEY_INFO
if ! gpg --batch --list-secret-keys "$BACKUP_SIGNING_FINGERPRINT" >/dev/null 2>&1; then
    echo "❌ BACKUP_SIGNING_FINGERPRINT does not resolve to an installed signing key."
    exit 1
fi

# Database backup
echo "🗄️  Backing up database..."
docker compose -f "${COMPOSE_FILE}" exec -T db \
    pg_dump -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" --format=custom \
    > "$DB_TEMP"

if [ ! -s "$DB_TEMP" ]; then
    echo "❌ Database backup is empty."
    exit 1
fi

# Verify that PostgreSQL can parse the custom-format archive before accepting it.
docker compose -f "${COMPOSE_FILE}" exec -T db pg_restore --list \
    < "$DB_TEMP" >/dev/null

# Uploads backup
echo "📁 Backing up uploads..."
docker compose -f "${COMPOSE_FILE}" run --rm --no-deps --entrypoint /bin/sh backend \
    -ec 'tar czf - /app/uploads 2>/dev/null' \
    > "$UPLOADS_TEMP"

if [ ! -s "$UPLOADS_TEMP" ] || ! tar -tzf "$UPLOADS_TEMP" >/dev/null; then
    echo "❌ Uploads backup is empty or invalid."
    exit 1
fi

echo "🔐 Encrypting the verified local recovery set..."
gpg --batch --yes --trust-model always --encrypt -r "${BACKUP_ENCRYPTION_RECIPIENT_FINGERPRINT}!" \
    -o "$GPG_DB_TEMP" "$DB_TEMP"
gpg --batch --yes --trust-model always --encrypt -r "${BACKUP_ENCRYPTION_RECIPIENT_FINGERPRINT}!" \
    -o "$GPG_UPLOADS_TEMP" "$UPLOADS_TEMP"
if [ ! -s "$GPG_DB_TEMP" ] || [ ! -s "$GPG_UPLOADS_TEMP" ]; then
    echo "❌ GPG produced an empty encrypted backup artifact."
    exit 1
fi
if [ "$RESOLVED_BACKUP_OFFSITE_MODE" = owner-mac-pull ]; then
    create_backup_manifest \
        "$BACKUP_SET_ID" "$GPG_DB_TEMP" "$GPG_UPLOADS_TEMP" "$MANIFEST_TEMP" "$BACKUP_SOURCE_SHA"
else
    # Preserve the existing B2/local manifest bytes and restore compatibility.
    create_backup_manifest \
        "$BACKUP_SET_ID" "$GPG_DB_TEMP" "$GPG_UPLOADS_TEMP" "$MANIFEST_TEMP"
fi
sign_backup_manifest \
    "$MANIFEST_TEMP" "$MANIFEST_SIGNATURE_TEMP" "$BACKUP_SIGNING_FINGERPRINT"

mv "$GPG_DB_TEMP" "$DB_GPG_BACKUP"
mv "$GPG_UPLOADS_TEMP" "$UPLOADS_GPG_BACKUP"
mv "$MANIFEST_TEMP" "$MANIFEST_BACKUP"
mv "$MANIFEST_SIGNATURE_TEMP" "$MANIFEST_SIGNATURE_BACKUP"
rm -f -- "$DB_TEMP" "$UPLOADS_TEMP"
LOCAL_DB_ARTIFACT="$DB_GPG_BACKUP"
LOCAL_UPLOADS_ARTIFACT="$UPLOADS_GPG_BACKUP"
LOCAL_SET_COMPLETE=true

echo "✅ Database backup: ${LOCAL_DB_ARTIFACT##*/} ($(du -h "$LOCAL_DB_ARTIFACT" | cut -f1))"
echo "✅ Uploads backup: ${LOCAL_UPLOADS_ARTIFACT##*/} ($(du -h "$LOCAL_UPLOADS_ARTIFACT" | cut -f1))"
echo "✅ Local backup verified and committed owner-only."

# Apply local bounds before any provider call. A Backblaze outage, quota cap,
# or policy drift must never turn daily local recovery points into unbounded
# disk growth.
echo "🧹 Applying local backup retention..."
prune_local_backup_sets \
    "$BACKUP_DIR" "$RETAIN_DAYS" \
    "$BACKUP_SCHEDULED_MAX_SETS" \
    "$BACKUP_PREDEPLOY_MAX_SETS" \
    "$BACKUP_LEGACY_MAX_SETS"

# Off-site storage is append-only from this host. Provider lifecycle performs
# age-based hiding/deletion, and Object Lock protects the current recovery
# window. This script contains no remote delete, purge, or cleanup operation.
if [ "$RESOLVED_BACKUP_OFFSITE_MODE" = b2 ]; then
    if ! command -v rclone >/dev/null 2>&1; then
        echo "❌ B2_BUCKET is set but rclone is not installed."
        exit 1
    fi
    pin_b2_rclone_contract "$B2_REMOTE_NAME" "$RCLONE_CONTRACT_CONFIG"
    if ! verify_b2_immutable_backup_policy \
        "$B2_REMOTE_NAME" "$B2_BUCKET" \
        "$B2_REMOTE_RETAIN_DAYS" "$B2_HIDDEN_VERSION_GRACE_DAYS" \
        "$RCLONE_CONTRACT_CONFIG" "${S3_ACCESS_KEY_ID:-}"; then
        echo "❌ Off-site upload refused: immutable provider policy is not verified."
        exit 1
    fi
    if ! assert_b2_remote_storage_budget \
        "$B2_REMOTE_NAME" "$B2_BUCKET" "$RCLONE_CONTRACT_CONFIG" \
        "$B2_ACCOUNT_STORAGE_BUDGET_BYTES" \
        "$DB_GPG_BACKUP" "$UPLOADS_GPG_BACKUP" \
        "$MANIFEST_BACKUP" "$MANIFEST_SIGNATURE_BACKUP"; then
        echo "❌ Off-site upload refused: zero-cost storage budget is exhausted." >&2
        exit 1
    fi

    echo "☁️  Uploading signed encrypted set to immutable Backblaze storage..."
    command rclone --config "$RCLONE_CONTRACT_CONFIG" copyto "$DB_GPG_BACKUP" \
        "${B2_REMOTE_NAME}:${B2_BUCKET}/db/${DB_GPG_BACKUP##*/}" --progress
    command rclone --config "$RCLONE_CONTRACT_CONFIG" copyto "$UPLOADS_GPG_BACKUP" \
        "${B2_REMOTE_NAME}:${B2_BUCKET}/uploads/${UPLOADS_GPG_BACKUP##*/}" --progress
    command rclone --config "$RCLONE_CONTRACT_CONFIG" copyto "$MANIFEST_BACKUP" \
        "${B2_REMOTE_NAME}:${B2_BUCKET}/manifests/${MANIFEST_BACKUP##*/}" --progress
    # The detached signature is the final commit marker for a complete set.
    command rclone --config "$RCLONE_CONTRACT_CONFIG" copyto "$MANIFEST_SIGNATURE_BACKUP" \
        "${B2_REMOTE_NAME}:${B2_BUCKET}/manifests/${MANIFEST_SIGNATURE_BACKUP##*/}" --progress
    echo "✅ Signed encrypted off-site set committed."
elif [ "$RESOLVED_BACKUP_OFFSITE_MODE" = owner-mac-pull ]; then
    echo "ℹ️  Encrypted signed set is ready for the owner Mac pull; no paid provider upload was attempted."
else
    echo "ℹ️  Local-only backup complete; no off-site commitment is claimed."
fi

# Publish freshness only after the local set and any configured off-site commit
# marker have completed. The marker contains provenance, never credentials.
STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"
if [ -L "$STATE_DIR" ]; then
    echo "❌ Backup state directory must not be a symlink."
    exit 1
fi
mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"
BACKUP_MARKER_TEMP=$(mktemp "${STATE_DIR}/.last-backup.XXXXXX")
BACKUP_COMPLETED_EPOCH=$(date -u +%s)
BACKUP_COMPLETED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
BACKUP_MANIFEST_HASH=$(_backup_manifest_sha256 "$MANIFEST_BACKUP")
if [ "$RESOLVED_BACKUP_OFFSITE_MODE" = b2 ]; then
    BACKUP_OFFSITE_COMMITTED=true
    BACKUP_OFFSITE_PROVIDER=b2
elif [ "$RESOLVED_BACKUP_OFFSITE_MODE" = owner-mac-pull ]; then
    BACKUP_OFFSITE_COMMITTED=false
    BACKUP_OFFSITE_PROVIDER=owner-mac-pull-pending
else
    BACKUP_OFFSITE_COMMITTED=false
    BACKUP_OFFSITE_PROVIDER=local-only
fi
jq -cn \
    --arg setId "$BACKUP_SET_ID" \
    --arg kind "$BACKUP_KIND" \
    --arg completedAt "$BACKUP_COMPLETED_AT" \
    --arg manifestSha256 "$BACKUP_MANIFEST_HASH" \
    --arg sourceSha "$BACKUP_SOURCE_SHA" \
    --arg signingFingerprint "$(printf '%s' "$BACKUP_SIGNING_FINGERPRINT" | tr '[:lower:]' '[:upper:]')" \
    --arg offsiteProvider "$BACKUP_OFFSITE_PROVIDER" \
    --argjson completedEpoch "$BACKUP_COMPLETED_EPOCH" \
    --argjson offsite "$BACKUP_OFFSITE_COMMITTED" \
    '{completed_at:$completedAt,completed_epoch:$completedEpoch,kind:$kind,manifest_sha256:$manifestSha256,offsite_committed:$offsite,offsite_provider:$offsiteProvider,set_id:$setId,signing_fingerprint:$signingFingerprint,source_sha:$sourceSha,version:2}' \
    > "$BACKUP_MARKER_TEMP"
chmod 600 "$BACKUP_MARKER_TEMP"
/usr/bin/node "${SCRIPT_DIR}/lib/owner-mac-recovery-contract.cjs" \
    verify-inherited-backup-lock >/dev/null
mv -f -- "$BACKUP_MARKER_TEMP" "${STATE_DIR}/last-backup.json"
BACKUP_MARKER_TEMP=""

echo "✅ Backup workflow complete!"
