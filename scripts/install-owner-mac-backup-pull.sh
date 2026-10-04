#!/bin/bash
# Install the zero-cost encrypted production-backup puller as a user LaunchAgent.

set -Eeuo pipefail
umask 077
unset BASH_ENV ENV CDPATH GLOBIGNORE NODE_OPTIONS NODE_PATH LD_PRELOAD DYLD_INSERT_LIBRARIES DYLD_LIBRARY_PATH DYLD_FRAMEWORK_PATH
PATH=/usr/bin:/bin
export PATH

refuse() {
    echo "❌ $*" >&2
    exit 1
}

if [ "$#" -ne 2 ] || [ "$1" != --signer-fingerprint ] \
    || [[ ! "$2" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]]; then
    echo "Usage: install-owner-mac-backup-pull.sh --signer-fingerprint <full-40-or-64-hex>" >&2
    exit 2
fi
SIGNER_FINGERPRINT=$(printf '%s' "$2" | /usr/bin/tr '[:lower:]' '[:upper:]')

if [ "$(/usr/bin/uname -s)" != Darwin ] || [ "$(/usr/bin/id -u)" -eq 0 ]; then
    refuse "Owner Mac backup pull installation requires a non-root macOS user."
fi
[[ "$HOME" =~ ^/Users/[A-Za-z0-9._-]+$ ]] || refuse "Owner Mac HOME path is outside the fixed user contract."

OWNER_UID=$(/usr/bin/id -u)
BACKUP_ROOT="${NERYTH_OWNER_OFFSITE_BACKUP_ROOT:-${HOME}/NerythOffsiteBackups}"
if [[ "$BACKUP_ROOT" != /* || "$BACKUP_ROOT" = */ || "$BACKUP_ROOT" = *//* ]] \
    || [[ "$BACKUP_ROOT" =~ (^|/)\.\.?(/|$) ]] \
    || [[ "$BACKUP_ROOT" = *$'\n'* || "$BACKUP_ROOT" = *$'\r'* ]]; then
    refuse "Owner off-site backup root must be an absolute real directory."
fi
backup_root_ancestor=$BACKUP_ROOT
while :; do
    if [ -L "$backup_root_ancestor" ] \
        || { [ -e "$backup_root_ancestor" ] && [ ! -d "$backup_root_ancestor" ]; }; then
        refuse "Owner off-site backup root must be an absolute real directory."
    fi
    [ "$backup_root_ancestor" = / ] && break
    backup_root_ancestor=$(/usr/bin/dirname "$backup_root_ancestor")
done
case "$0" in
    /*) INSTALLER_PATH=$0 ;;
    *) INSTALLER_PATH="$(/bin/pwd -P)/$0" ;;
esac
SCRIPT_DIR="$INSTALLER_PATH"
SCRIPT_DIR=$(/usr/bin/dirname "$SCRIPT_DIR")
SCRIPT_DIR=$(unset CDPATH; cd -- "$SCRIPT_DIR" && /bin/pwd -P)
INSTALL_ROOT="${HOME}/Library/Application Support/NerythBackupPull"
GENERATIONS_ROOT="${INSTALL_ROOT}/generations"
SIGNER_AUTHORITY_PATH="${INSTALL_ROOT}/backup-signing-fingerprint"
RECOVERY_ROOT="${HOME}/Library/Application Support/NerythBackupRecovery"
RECOVERY_ACK_SIGNING_KEY="${RECOVERY_ROOT}/owner-mac-recovery-ack-ed25519"
LOG_DIR="${HOME}/Library/Logs/Neryth"
PLIST_DIRECTORY="${HOME}/Library/LaunchAgents"
PLIST_PATH="${PLIST_DIRECTORY}/com.neryth.owner-backup-pull.plist"
LABEL=com.neryth.owner-backup-pull
DOMAIN="gui/${OWNER_UID}"
NODE_BIN=/opt/neryth/owner-mac-recovery/toolchains/v1/bin/node
INSTALL_LOCK="${INSTALL_ROOT}/.install.lock"
TRANSACTION_JOURNAL="${INSTALL_ROOT}/.install-transaction-v1"
TRANSACTION_JOURNAL_TEMP="${INSTALL_ROOT}/.install-transaction-v1.pending"
AUTHORITY_STAGING="${INSTALL_ROOT}/.backup-signing-fingerprint.pending"
ACK_KEY_STAGING="${RECOVERY_ROOT}/.owner-mac-recovery-ack-key.pending"
PLIST_STAGING="${PLIST_DIRECTORY}/.neryth-backup-pull.transaction"
OLD_PLIST_STAGING="${INSTALL_ROOT}/.previous-launch-agent.transaction"

INSTALL_LOCK_HELD=false
GENERATION_STAGING=""
SIGNER_AUTHORITY_TEMP=""
SIGNER_AUTHORITY_CREATED=false
ACK_KEY_ATTEMPTED=false
RECOVERY_PUBLIC_PROBE=""
PLIST_TEMP=""
OLD_PLIST_BACKUP=""
OLD_PLIST_PRESENT=false
OLD_JOB_PRESENT=false
OLD_JOB_STOPPED=false
PLIST_ACTIVATED=false
NEW_JOB_BOOTSTRAPPED=false
NEW_PLIST_SHA=""
TRANSACTION_COMMITTED=false

safe_user_directory() {
    local directory=$1
    if [ -L "$directory" ]; then
        refuse "LaunchAgent installation directory must not be a symlink."
    fi
    /bin/mkdir -p "$directory"
    [ -d "$directory" ] && [ ! -L "$directory" ] \
        && [ "$(/usr/bin/stat -f '%u' "$directory")" = "$OWNER_UID" ] \
        || refuse "LaunchAgent installation directory ownership is unsafe."
    /bin/chmod 700 "$directory"
}

safe_private_file() {
    local file=$1 expected_mode=$2
    [ -f "$file" ] && [ ! -L "$file" ] \
        && [ "$(/usr/bin/stat -f '%u' "$file")" = "$OWNER_UID" ] \
        && [ "$(/usr/bin/stat -f '%Lp' "$file")" = "$expected_mode" ] \
        && [ "$(/usr/bin/stat -f '%l' "$file")" = 1 ]
}

safe_private_directory() {
    local directory=$1
    [ -d "$directory" ] && [ ! -L "$directory" ] \
        && [ "$(/usr/bin/stat -f '%u' "$directory")" = "$OWNER_UID" ] \
        && [ "$(/usr/bin/stat -f '%Lp' "$directory")" = 700 ]
}

sha256_file() {
    local digest
    digest=$(/usr/bin/shasum -a 256 "$1") || return 1
    digest=${digest%% *}
    [[ "$digest" =~ ^[0-9a-f]{64}$ ]] || return 1
    printf '%s\n' "$digest"
}

fsync_directory() {
    /usr/bin/env -i HOME="$HOME" PATH=/usr/bin:/bin \
        "$NODE_BIN" -e 'const fs=require("node:fs");const fd=fs.openSync(process.argv[1],fs.constants.O_RDONLY);try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}' \
        "$1" >/dev/null
}

fsync_file() {
    /usr/bin/env -i HOME="$HOME" PATH=/usr/bin:/bin \
        "$NODE_BIN" -e 'const fs=require("node:fs");const fd=fs.openSync(process.argv[1],fs.constants.O_RDONLY);try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}' \
        "$1" >/dev/null
}

remove_safe_transaction_file() {
    local file=$1 expected_mode=$2 expected_sha=${3:-}
    if [ ! -e "$file" ] && [ ! -L "$file" ]; then
        return 0
    fi
    safe_private_file "$file" "$expected_mode" || return 1
    if [ -n "$expected_sha" ] && [ "$(sha256_file "$file")" != "$expected_sha" ]; then
        return 1
    fi
    /bin/rm -f -- "$file"
}

release_install_lock() {
    if [ "$INSTALL_LOCK_HELD" = true ] && [ -d "$INSTALL_LOCK" ] && [ ! -L "$INSTALL_LOCK" ] \
        && safe_private_file "${INSTALL_LOCK}/owner" 600 \
        && [ "$(/usr/bin/tr -d '\n' < "${INSTALL_LOCK}/owner")" = "$$" ]; then
        /bin/rm -f -- "${INSTALL_LOCK}/owner"
        /bin/rmdir -- "$INSTALL_LOCK" 2>/dev/null || true
    fi
    INSTALL_LOCK_HELD=false
}

safe_transaction_file_with_links() {
    local file=$1 expected_mode=$2 expected_links=$3 expected_sha=$4
    [ -f "$file" ] && [ ! -L "$file" ] \
        && [ "$(/usr/bin/stat -f '%u' "$file")" = "$OWNER_UID" ] \
        && [ "$(/usr/bin/stat -f '%Lp' "$file")" = "$expected_mode" ] \
        && [ "$(/usr/bin/stat -f '%l' "$file")" = "$expected_links" ] \
        && [ "$(sha256_file "$file")" = "$expected_sha" ]
}

rollback_linked_pair() {
    local destination=$1 staging=$2 expected_mode=$3 expected_sha=$4
    local destination_exists=false staging_exists=false
    [ ! -e "$destination" ] && [ ! -L "$destination" ] || destination_exists=true
    [ ! -e "$staging" ] && [ ! -L "$staging" ] || staging_exists=true
    if [ "$destination_exists" = true ] && [ "$staging_exists" = true ]; then
        safe_transaction_file_with_links "$destination" "$expected_mode" 2 "$expected_sha" \
            && safe_transaction_file_with_links "$staging" "$expected_mode" 2 "$expected_sha" \
            && [ "$(/usr/bin/stat -f '%d:%i' "$destination")" \
                = "$(/usr/bin/stat -f '%d:%i' "$staging")" ] \
            || return 1
        /bin/rm -f -- "$destination"
        /bin/rm -f -- "$staging"
    elif [ "$destination_exists" = true ]; then
        safe_transaction_file_with_links "$destination" "$expected_mode" 1 "$expected_sha" || return 1
        /bin/rm -f -- "$destination"
    elif [ "$staging_exists" = true ]; then
        safe_transaction_file_with_links "$staging" "$expected_mode" 1 "$expected_sha" || return 1
        /bin/rm -f -- "$staging"
    fi
}

parse_transaction_journal() {
    local line extra
    safe_private_file "$TRANSACTION_JOURNAL" 600 || refuse "Owner-Mac transaction journal is unsafe."
    exec 9<"$TRANSACTION_JOURNAL"
    IFS= read -r line <&9 && [ "$line" = version=1 ] \
        || refuse "Owner-Mac transaction journal version is invalid."
    IFS= read -r line <&9 && [[ "$line" =~ ^installer_pid=([1-9][0-9]*)$ ]] \
        || refuse "Owner-Mac transaction journal PID is invalid."
    IFS= read -r line <&9 && [[ "$line" =~ ^signer_fingerprint=([A-F0-9]{40}|[A-F0-9]{64})$ ]] \
        || refuse "Owner-Mac transaction signer is invalid."
    IFS= read -r line <&9 && [[ "$line" =~ ^generation_digest=([a-f0-9]{64})$ ]] \
        || refuse "Owner-Mac transaction generation is invalid."
    IFS= read -r line <&9 && [[ "$line" =~ ^old_plist_present=(true|false)$ ]] \
        || refuse "Owner-Mac transaction old plist state is invalid."
    TX_OLD_PLIST_PRESENT=${line#old_plist_present=}
    IFS= read -r line <&9 && [[ "$line" =~ ^old_job_present=(true|false)$ ]] \
        || refuse "Owner-Mac transaction old job state is invalid."
    TX_OLD_JOB_PRESENT=${line#old_job_present=}
    IFS= read -r line <&9 && [[ "$line" =~ ^old_plist_sha=(none|[a-f0-9]{64})$ ]] \
        || refuse "Owner-Mac transaction old plist SHA is invalid."
    TX_OLD_PLIST_SHA=${line#old_plist_sha=}
    IFS= read -r line <&9 && [[ "$line" =~ ^new_plist_sha=([a-f0-9]{64})$ ]] \
        || refuse "Owner-Mac transaction new plist SHA is invalid."
    TX_NEW_PLIST_SHA=${line#new_plist_sha=}
    IFS= read -r line <&9 && [[ "$line" =~ ^authority_created=(true|false)$ ]] \
        || refuse "Owner-Mac transaction authority state is invalid."
    TX_AUTHORITY_CREATED=${line#authority_created=}
    IFS= read -r line <&9 && [[ "$line" =~ ^authority_sha=(none|[a-f0-9]{64})$ ]] \
        || refuse "Owner-Mac transaction authority SHA is invalid."
    TX_AUTHORITY_SHA=${line#authority_sha=}
    IFS= read -r line <&9 && [[ "$line" =~ ^ack_key_created=(true|false)$ ]] \
        || refuse "Owner-Mac transaction acknowledgement-key state is invalid."
    TX_ACK_KEY_CREATED=${line#ack_key_created=}
    IFS= read -r line <&9 && [[ "$line" =~ ^ack_private_sha=(none|[a-f0-9]{64})$ ]] \
        || refuse "Owner-Mac transaction private-key SHA is invalid."
    TX_ACK_PRIVATE_SHA=${line#ack_private_sha=}
    IFS= read -r line <&9 && [[ "$line" =~ ^ack_public_sha=(none|[a-f0-9]{64})$ ]] \
        || refuse "Owner-Mac transaction public-key SHA is invalid."
    TX_ACK_PUBLIC_SHA=${line#ack_public_sha=}
    if IFS= read -r extra <&9; then
        : "$extra"
        refuse "Owner-Mac transaction journal has extra fields."
    fi
    exec 9<&-
    if [ "$TX_OLD_PLIST_PRESENT:$TX_OLD_PLIST_SHA" = false:none ]; then :
    elif [ "$TX_OLD_PLIST_PRESENT" = true ] && [ "$TX_OLD_PLIST_SHA" != none ]; then :
    else refuse "Owner-Mac transaction old plist binding is inconsistent."
    fi
    if [ "$TX_AUTHORITY_CREATED:$TX_AUTHORITY_SHA" = false:none ]; then :
    elif [ "$TX_AUTHORITY_CREATED" = true ] && [ "$TX_AUTHORITY_SHA" != none ]; then :
    else refuse "Owner-Mac transaction authority binding is inconsistent."
    fi
    if [ "$TX_ACK_KEY_CREATED:$TX_ACK_PRIVATE_SHA:$TX_ACK_PUBLIC_SHA" = false:none:none ]; then :
    elif [ "$TX_ACK_KEY_CREATED" = true ] \
        && [ "$TX_ACK_PRIVATE_SHA" != none ] && [ "$TX_ACK_PUBLIC_SHA" != none ]; then :
    else refuse "Owner-Mac transaction acknowledgement-key binding is inconsistent."
    fi
}

reconcile_transaction() {
    parse_transaction_journal
    if /bin/launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
        /bin/launchctl bootout "$DOMAIN/$LABEL" \
            || refuse "Loaded Owner-Mac LaunchAgent could not be fenced during recovery."
    fi
    if /bin/launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
        refuse "Owner-Mac LaunchAgent remained loaded after recovery fencing."
    fi

    if [ "$TX_OLD_PLIST_PRESENT" = true ]; then
        if [ -e "$PLIST_PATH" ] || [ -L "$PLIST_PATH" ]; then
            safe_private_file "$PLIST_PATH" 600 || refuse "Current LaunchAgent plist is unsafe during recovery."
            current_plist_sha=$(sha256_file "$PLIST_PATH")
            [ "$current_plist_sha" = "$TX_OLD_PLIST_SHA" ] \
                || [ "$current_plist_sha" = "$TX_NEW_PLIST_SHA" ] \
                || refuse "Current LaunchAgent plist is outside the recovery journal."
        fi
        if [ -e "$OLD_PLIST_STAGING" ] || [ -L "$OLD_PLIST_STAGING" ]; then
            safe_private_file "$OLD_PLIST_STAGING" 600 \
                && [ "$(sha256_file "$OLD_PLIST_STAGING")" = "$TX_OLD_PLIST_SHA" ] \
                || refuse "Previous LaunchAgent rollback copy is unsafe."
            /bin/mv -f -- "$OLD_PLIST_STAGING" "$PLIST_PATH"
            fsync_directory "$PLIST_DIRECTORY"
        else
            safe_private_file "$PLIST_PATH" 600 \
                && [ "$(sha256_file "$PLIST_PATH")" = "$TX_OLD_PLIST_SHA" ] \
                || refuse "Previous LaunchAgent plist cannot be recovered exactly."
        fi
    elif [ -e "$PLIST_PATH" ] || [ -L "$PLIST_PATH" ]; then
        safe_private_file "$PLIST_PATH" 600 \
            && [ "$(sha256_file "$PLIST_PATH")" = "$TX_NEW_PLIST_SHA" ] \
            || refuse "Unexpected LaunchAgent plist blocks transaction recovery."
        /bin/rm -f -- "$PLIST_PATH"
        fsync_directory "$PLIST_DIRECTORY"
    fi

    if [ "$TX_AUTHORITY_CREATED" = true ]; then
        rollback_linked_pair "$SIGNER_AUTHORITY_PATH" "$AUTHORITY_STAGING" 600 "$TX_AUTHORITY_SHA" \
            || refuse "Signer authority cannot be rolled back exactly."
        fsync_directory "$INSTALL_ROOT"
    fi
    if [ "$TX_ACK_KEY_CREATED" = true ]; then
        rollback_linked_pair "$RECOVERY_ACK_SIGNING_KEY" "$ACK_KEY_STAGING" 600 "$TX_ACK_PRIVATE_SHA" \
            || refuse "Acknowledgement private key cannot be rolled back exactly."
        rollback_linked_pair "${RECOVERY_ACK_SIGNING_KEY}.pub" "${ACK_KEY_STAGING}.pub" 644 "$TX_ACK_PUBLIC_SHA" \
            || refuse "Acknowledgement public key cannot be rolled back exactly."
        fsync_directory "$RECOVERY_ROOT"
    fi
    remove_safe_transaction_file "$PLIST_STAGING" 600 "$TX_NEW_PLIST_SHA" \
        || refuse "New LaunchAgent staging file cannot be cleaned safely."
    if [ "$TX_OLD_JOB_PRESENT" = true ]; then
        /bin/launchctl bootstrap "$DOMAIN" "$PLIST_PATH" \
            || refuse "Previous LaunchAgent could not be restored from the transaction journal."
        /bin/launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 \
            || refuse "Previous LaunchAgent restore lacked a loaded-state readback."
    fi
    /bin/rm -f -- "$TRANSACTION_JOURNAL"
    fsync_directory "$INSTALL_ROOT"
}

write_transaction_journal() {
    local old_plist_sha=${OLD_PLIST_SHA:-none}
    local authority_sha=${NEW_AUTHORITY_SHA:-none}
    local private_sha=${NEW_ACK_PRIVATE_SHA:-none}
    local public_sha=${NEW_ACK_PUBLIC_SHA:-none}
    [ ! -e "$TRANSACTION_JOURNAL" ] && [ ! -L "$TRANSACTION_JOURNAL" ] \
        && [ ! -e "$TRANSACTION_JOURNAL_TEMP" ] && [ ! -L "$TRANSACTION_JOURNAL_TEMP" ] \
        || refuse "Owner-Mac transaction journal destination is occupied."
    ( set -C; /usr/bin/printf '%s\n' \
        'version=1' \
        "installer_pid=$$" \
        "signer_fingerprint=$SIGNER_FINGERPRINT" \
        "generation_digest=$GENERATION_DIGEST" \
        "old_plist_present=$OLD_PLIST_PRESENT" \
        "old_job_present=$OLD_JOB_PRESENT" \
        "old_plist_sha=$old_plist_sha" \
        "new_plist_sha=$NEW_PLIST_SHA" \
        "authority_created=$SIGNER_AUTHORITY_CREATED" \
        "authority_sha=$authority_sha" \
        "ack_key_created=$ACK_KEY_ATTEMPTED" \
        "ack_private_sha=$private_sha" \
        "ack_public_sha=$public_sha" \
        > "$TRANSACTION_JOURNAL_TEMP" ) \
        || refuse "Owner-Mac transaction journal staging appeared concurrently."
    /bin/chmod 600 "$TRANSACTION_JOURNAL_TEMP"
    fsync_file "$TRANSACTION_JOURNAL_TEMP"
    /bin/mv -n -- "$TRANSACTION_JOURNAL_TEMP" "$TRANSACTION_JOURNAL"
    if [ -e "$TRANSACTION_JOURNAL_TEMP" ] \
        || ! safe_private_file "$TRANSACTION_JOURNAL" 600; then
        refuse "Owner-Mac transaction journal publication failed."
    fi
    fsync_directory "$INSTALL_ROOT"
}

rollback_install() {
    local status=$? rollback_failed=false
    trap - EXIT INT TERM HUP
    set +e
    if [ -e "$TRANSACTION_JOURNAL" ] || [ -L "$TRANSACTION_JOURNAL" ]; then
        if ( reconcile_transaction ); then
            case "$GENERATION_STAGING" in
                "${GENERATIONS_ROOT}/.staging."*) /bin/rm -rf -- "$GENERATION_STAGING" ;;
            esac
            release_install_lock
            exit "$status"
        fi
        echo "❌ CRITICAL: durable Owner-Mac transaction recovery failed; journal preserved." >&2
        release_install_lock
        exit 1
    fi
    if [ "$TRANSACTION_COMMITTED" = true ]; then
        release_install_lock
        exit "$status"
    fi
    if [ "$NEW_JOB_BOOTSTRAPPED" = true ]; then
        /bin/launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || rollback_failed=true
    fi
    if [ "$PLIST_ACTIVATED" = true ]; then
        if [ "$OLD_PLIST_PRESENT" = true ] && safe_private_file "$OLD_PLIST_BACKUP" 600 \
            && safe_private_file "$PLIST_PATH" 600 \
            && [ "$(sha256_file "$PLIST_PATH")" = "$NEW_PLIST_SHA" ]; then
            /bin/mv -f -- "$OLD_PLIST_BACKUP" "$PLIST_PATH" || rollback_failed=true
            OLD_PLIST_BACKUP=""
        elif [ "$OLD_PLIST_PRESENT" = false ] && safe_private_file "$PLIST_PATH" 600 \
            && [ "$(sha256_file "$PLIST_PATH")" = "$NEW_PLIST_SHA" ]; then
            /bin/rm -f -- "$PLIST_PATH" || rollback_failed=true
        else
            rollback_failed=true
        fi
    fi
    if [ "$SIGNER_AUTHORITY_CREATED" = true ] \
        && safe_private_file "$SIGNER_AUTHORITY_PATH" 600 \
        && [ "$(/usr/bin/tr -d '\n' < "$SIGNER_AUTHORITY_PATH")" = "$SIGNER_FINGERPRINT" ]; then
        /bin/rm -f -- "$SIGNER_AUTHORITY_PATH" || rollback_failed=true
        fsync_directory "$INSTALL_ROOT" >/dev/null 2>&1 || rollback_failed=true
    fi
    if [ "$ACK_KEY_ATTEMPTED" = true ]; then
        if [ -e "$RECOVERY_ACK_SIGNING_KEY" ] || [ -L "$RECOVERY_ACK_SIGNING_KEY" ]; then
            if safe_private_file "$RECOVERY_ACK_SIGNING_KEY" 600; then
                /bin/rm -f -- "$RECOVERY_ACK_SIGNING_KEY" || rollback_failed=true
            else
                rollback_failed=true
            fi
        fi
        if [ -e "${RECOVERY_ACK_SIGNING_KEY}.pub" ] || [ -L "${RECOVERY_ACK_SIGNING_KEY}.pub" ]; then
            if safe_private_file "${RECOVERY_ACK_SIGNING_KEY}.pub" 644; then
                /bin/rm -f -- "${RECOVERY_ACK_SIGNING_KEY}.pub" || rollback_failed=true
            else
                rollback_failed=true
            fi
        fi
        fsync_directory "$RECOVERY_ROOT" >/dev/null 2>&1 || rollback_failed=true
    fi
    if [ "$OLD_JOB_STOPPED" = true ] && [ "$OLD_JOB_PRESENT" = true ] \
        && safe_private_file "$PLIST_PATH" 600; then
        /bin/launchctl bootstrap "$DOMAIN" "$PLIST_PATH" >/dev/null 2>&1 || rollback_failed=true
    fi
    for temporary in "$SIGNER_AUTHORITY_TEMP" "$ACK_KEY_STAGING" "${ACK_KEY_STAGING}.pub" \
        "$RECOVERY_PUBLIC_PROBE" "$PLIST_TEMP" "$OLD_PLIST_BACKUP" "$TRANSACTION_JOURNAL_TEMP"; do
        [ -n "$temporary" ] && /bin/rm -f -- "$temporary"
    done
    case "$GENERATION_STAGING" in
        "${GENERATIONS_ROOT}/.staging."*) /bin/rm -rf -- "$GENERATION_STAGING" ;;
        "") ;;
        *) rollback_failed=true ;;
    esac
    release_install_lock
    if [ "$rollback_failed" = true ]; then
        echo "❌ CRITICAL: Owner-Mac installer rollback could not restore the prior generation exactly." >&2
        status=1
    fi
    exit "$status"
}
trap rollback_install EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

for directory in "$INSTALL_ROOT" "$GENERATIONS_ROOT" "$RECOVERY_ROOT" "$LOG_DIR" "$PLIST_DIRECTORY" "$BACKUP_ROOT"; do
    safe_user_directory "$directory"
done

# Refuse the user-writable Homebrew runtime. Task 1T must install and attest the
# complete Node/GPG/PG16 dependency closure under this root-owned path.
if [ ! -f "$NODE_BIN" ] || [ -L "$NODE_BIN" ] \
    || [ "$(/usr/bin/stat -f '%u' "$NODE_BIN")" != 0 ] \
    || [ "$(/usr/bin/stat -f '%Lp' "$NODE_BIN")" != 555 ] \
    || [ "$(/usr/bin/stat -f '%l' "$NODE_BIN")" != 1 ]; then
    refuse "Root-owned recovery tool authority is not commissioned (BLOCKED_EXTERNAL_PREREQUISITE)."
fi
node_ancestor=$(/usr/bin/dirname "$NODE_BIN")
while :; do
    [ -d "$node_ancestor" ] && [ ! -L "$node_ancestor" ] \
        && [ "$(/usr/bin/stat -f '%u' "$node_ancestor")" = 0 ] \
        || refuse "Recovery Node authority ancestor is unsafe."
    node_ancestor_mode=$(/usr/bin/stat -f '%Lp' "$node_ancestor")
    (( (8#$node_ancestor_mode & 8#022) == 0 )) || refuse "Recovery Node authority ancestor is writable."
    [ "$node_ancestor" = / ] && break
    node_ancestor=$(/usr/bin/dirname "$node_ancestor")
done

if ! /bin/mkdir "$INSTALL_LOCK" 2>/dev/null; then
    if safe_private_directory "$INSTALL_LOCK"; then
        if safe_private_file "${INSTALL_LOCK}/owner" 600; then
            stale_pid=$(/usr/bin/tr -d '\n' < "${INSTALL_LOCK}/owner")
            if [[ "$stale_pid" =~ ^[1-9][0-9]*$ ]] && ! /bin/kill -0 "$stale_pid" 2>/dev/null; then
                /bin/rm -f -- "${INSTALL_LOCK}/owner"
                /bin/rmdir -- "$INSTALL_LOCK"
                /bin/mkdir "$INSTALL_LOCK"
            else
                refuse "Another Owner-Mac installer owns the exact install lock."
            fi
        elif /bin/rmdir -- "$INSTALL_LOCK" 2>/dev/null; then
            /bin/mkdir "$INSTALL_LOCK"
        else
            refuse "Owner-Mac installer lock contains unknown crash residue."
        fi
    else
        refuse "Owner-Mac installer lock is unsafe."
    fi
fi
/bin/chmod 700 "$INSTALL_LOCK"
( set -C; printf '%s\n' "$$" > "${INSTALL_LOCK}/owner" ) 2>/dev/null \
    || refuse "Owner-Mac installer lock owner appeared concurrently."
/bin/chmod 600 "${INSTALL_LOCK}/owner"
INSTALL_LOCK_HELD=true
fsync_directory "$INSTALL_LOCK"
fsync_directory "$INSTALL_ROOT"

if [ -e "$TRANSACTION_JOURNAL" ] || [ -L "$TRANSACTION_JOURNAL" ]; then
    reconcile_transaction
else
    remove_safe_transaction_file "$TRANSACTION_JOURNAL_TEMP" 600 \
        || refuse "Partial Owner-Mac transaction journal is unsafe."
    remove_safe_transaction_file "$PLIST_STAGING" 600 \
        || refuse "Orphan Owner-Mac plist staging is unsafe."
    remove_safe_transaction_file "$OLD_PLIST_STAGING" 600 \
        || refuse "Orphan Owner-Mac rollback plist is unsafe."
    if [ -e "$AUTHORITY_STAGING" ] || [ -L "$AUTHORITY_STAGING" ]; then
        [ ! -e "$SIGNER_AUTHORITY_PATH" ] && [ ! -L "$SIGNER_AUTHORITY_PATH" ] \
            || refuse "Signer authority staging exists without its transaction journal."
        remove_safe_transaction_file "$AUTHORITY_STAGING" 600 \
            || refuse "Orphan signer authority staging is unsafe."
    fi
    if [ -e "$ACK_KEY_STAGING" ] || [ -L "$ACK_KEY_STAGING" ] \
        || [ -e "${ACK_KEY_STAGING}.pub" ] || [ -L "${ACK_KEY_STAGING}.pub" ]; then
        [ ! -e "$RECOVERY_ACK_SIGNING_KEY" ] && [ ! -L "$RECOVERY_ACK_SIGNING_KEY" ] \
            && [ ! -e "${RECOVERY_ACK_SIGNING_KEY}.pub" ] \
            && [ ! -L "${RECOVERY_ACK_SIGNING_KEY}.pub" ] \
            || refuse "Acknowledgement key staging exists without its transaction journal."
        remove_safe_transaction_file "$ACK_KEY_STAGING" 600 \
            || refuse "Orphan acknowledgement private-key staging is unsafe."
        remove_safe_transaction_file "${ACK_KEY_STAGING}.pub" 644 \
            || refuse "Orphan acknowledgement public-key staging is unsafe."
    fi
fi

SOURCE_PULL="${SCRIPT_DIR}/pull-encrypted-backup.sh"
SOURCE_MANIFEST="${SCRIPT_DIR}/lib/backup-manifest.sh"
SOURCE_CONTRACT="${SCRIPT_DIR}/lib/owner-mac-recovery-contract.cjs"
for source_file in "$SOURCE_PULL" "$SOURCE_MANIFEST" "$SOURCE_CONTRACT"; do
    [ -f "$source_file" ] && [ ! -L "$source_file" ] \
        && [ "$(/usr/bin/stat -f '%l' "$source_file")" = 1 ] \
        || refuse "Owner-Mac installer source is missing or unsafe: ${source_file##*/}"
done
PULL_SHA=$(sha256_file "$SOURCE_PULL")
MANIFEST_SHA=$(sha256_file "$SOURCE_MANIFEST")
CONTRACT_SHA=$(sha256_file "$SOURCE_CONTRACT")
GENERATION_DIGEST=$(printf 'pull=%s\nmanifest=%s\ncontract=%s\n' \
    "$PULL_SHA" "$MANIFEST_SHA" "$CONTRACT_SHA" | /usr/bin/shasum -a 256)
GENERATION_DIGEST=${GENERATION_DIGEST%% *}
[[ "$GENERATION_DIGEST" =~ ^[0-9a-f]{64}$ ]] || refuse "Owner-Mac generation digest is invalid."
GENERATION_PATH="${GENERATIONS_ROOT}/${GENERATION_DIGEST}"
GENERATION_SCRIPTS="${GENERATION_PATH}/scripts"
GENERATION_LIB="${GENERATION_SCRIPTS}/lib"

validate_generation() {
    safe_private_directory "$GENERATION_PATH" \
        && safe_private_directory "$GENERATION_SCRIPTS" \
        && safe_private_directory "$GENERATION_LIB" \
        && safe_private_file "${GENERATION_SCRIPTS}/pull-encrypted-backup.sh" 700 \
        && safe_private_file "${GENERATION_LIB}/backup-manifest.sh" 600 \
        && safe_private_file "${GENERATION_LIB}/owner-mac-recovery-contract.cjs" 600 \
        && [ "$(sha256_file "${GENERATION_SCRIPTS}/pull-encrypted-backup.sh")" = "$PULL_SHA" ] \
        && [ "$(sha256_file "${GENERATION_LIB}/backup-manifest.sh")" = "$MANIFEST_SHA" ] \
        && [ "$(sha256_file "${GENERATION_LIB}/owner-mac-recovery-contract.cjs")" = "$CONTRACT_SHA" ]
}

if [ -e "$GENERATION_PATH" ] || [ -L "$GENERATION_PATH" ]; then
    validate_generation || refuse "Existing Owner-Mac generation differs or is unsafe."
else
    GENERATION_STAGING=$(/usr/bin/mktemp -d "${GENERATIONS_ROOT}/.staging.XXXXXX")
    /bin/chmod 700 "$GENERATION_STAGING"
    /bin/mkdir -m 700 "${GENERATION_STAGING}/scripts" "${GENERATION_STAGING}/scripts/lib"
    /usr/bin/install -m 700 "$SOURCE_PULL" "${GENERATION_STAGING}/scripts/pull-encrypted-backup.sh"
    /usr/bin/install -m 600 "$SOURCE_MANIFEST" "${GENERATION_STAGING}/scripts/lib/backup-manifest.sh"
    /usr/bin/install -m 600 "$SOURCE_CONTRACT" \
        "${GENERATION_STAGING}/scripts/lib/owner-mac-recovery-contract.cjs"
    fsync_directory "${GENERATION_STAGING}/scripts/lib"
    fsync_directory "${GENERATION_STAGING}/scripts"
    fsync_directory "$GENERATION_STAGING"
    /bin/mv -n -- "$GENERATION_STAGING" "$GENERATION_PATH"
    [ ! -e "$GENERATION_STAGING" ] && [ -d "$GENERATION_PATH" ] \
        || refuse "Owner-Mac generation destination appeared concurrently."
    GENERATION_STAGING=""
    fsync_directory "$GENERATIONS_ROOT"
    validate_generation || refuse "Published Owner-Mac generation failed exact readback."
fi

/usr/bin/env -i HOME="$HOME" PATH=/usr/bin:/bin \
    "$NODE_BIN" "${GENERATION_LIB}/owner-mac-recovery-contract.cjs" ensure-local-agent >/dev/null \
    || refuse "Pinned dedicated recovery GPG agent could not be safely started or attested."

/usr/bin/env -i HOME="$HOME" PATH=/usr/bin:/bin \
    "$NODE_BIN" "${GENERATION_LIB}/owner-mac-recovery-contract.cjs" verify-local-readiness \
    --signer-fingerprint "$SIGNER_FINGERPRINT" >/dev/null \
    || refuse "Root-owned recovery tool authority or dedicated GPG keyring is not commissioned."

if [ -e "$SIGNER_AUTHORITY_PATH" ] || [ -L "$SIGNER_AUTHORITY_PATH" ]; then
    safe_private_file "$SIGNER_AUTHORITY_PATH" 600 \
        && [ "$(/usr/bin/tr -d '\n' < "$SIGNER_AUTHORITY_PATH")" = "$SIGNER_FINGERPRINT" ] \
        || refuse "Existing backup signer authority differs or is unsafe."
else
    [ ! -e "$AUTHORITY_STAGING" ] && [ ! -L "$AUTHORITY_STAGING" ] \
        || refuse "Signer authority staging destination is occupied."
    ( set -C; /usr/bin/printf '%s\n' "$SIGNER_FINGERPRINT" > "$AUTHORITY_STAGING" ) \
        || refuse "Signer authority staging appeared concurrently."
    SIGNER_AUTHORITY_TEMP=$AUTHORITY_STAGING
    /bin/chmod 600 "$SIGNER_AUTHORITY_TEMP"
    fsync_file "$SIGNER_AUTHORITY_TEMP"
    NEW_AUTHORITY_SHA=$(sha256_file "$SIGNER_AUTHORITY_TEMP")
    SIGNER_AUTHORITY_CREATED=true
fi

ACK_KEY_FOR_PROBE=$RECOVERY_ACK_SIGNING_KEY
if [ -e "$RECOVERY_ACK_SIGNING_KEY" ] || [ -L "$RECOVERY_ACK_SIGNING_KEY" ]; then
    if ! safe_private_file "$RECOVERY_ACK_SIGNING_KEY" 600 \
        || ! safe_private_file "${RECOVERY_ACK_SIGNING_KEY}.pub" 644; then
        refuse "Existing owner-Mac recovery acknowledgement key is unsafe."
    fi
else
    [ ! -e "${RECOVERY_ACK_SIGNING_KEY}.pub" ] && [ ! -L "${RECOVERY_ACK_SIGNING_KEY}.pub" ] \
        && [ ! -e "$ACK_KEY_STAGING" ] && [ ! -L "$ACK_KEY_STAGING" ] \
        && [ ! -e "${ACK_KEY_STAGING}.pub" ] && [ ! -L "${ACK_KEY_STAGING}.pub" ] \
        || refuse "Owner-Mac recovery acknowledgement key staging is occupied."
    ACK_KEY_ATTEMPTED=true
    /usr/bin/ssh-keygen -q -t ed25519 -N '' -C neryth-owner-mac-backup -f "$ACK_KEY_STAGING"
    /bin/chmod 600 "$ACK_KEY_STAGING"
    /bin/chmod 644 "${ACK_KEY_STAGING}.pub"
    fsync_file "$ACK_KEY_STAGING"
    fsync_file "${ACK_KEY_STAGING}.pub"
    fsync_directory "$RECOVERY_ROOT"
    NEW_ACK_PRIVATE_SHA=$(sha256_file "$ACK_KEY_STAGING")
    NEW_ACK_PUBLIC_SHA=$(sha256_file "${ACK_KEY_STAGING}.pub")
    ACK_KEY_FOR_PROBE=$ACK_KEY_STAGING
fi

RECOVERY_PUBLIC_PROBE=$(/usr/bin/mktemp "${RECOVERY_ROOT}/.owner-mac-recovery-public.XXXXXX")
/usr/bin/ssh-keygen -y -f "$ACK_KEY_FOR_PROBE" > "$RECOVERY_PUBLIC_PROBE" \
    || refuse "Owner-Mac recovery acknowledgement private key is not usable non-interactively."
/bin/chmod 600 "$RECOVERY_PUBLIC_PROBE"
/usr/bin/env -i HOME="$HOME" PATH=/usr/bin:/bin \
    "$NODE_BIN" "${GENERATION_LIB}/owner-mac-recovery-contract.cjs" render-allowed-signer \
    < "$RECOVERY_PUBLIC_PROBE" >/dev/null
/bin/rm -f -- "$RECOVERY_PUBLIC_PROBE"
RECOVERY_PUBLIC_PROBE=""

if [ -e "$PLIST_PATH" ] || [ -L "$PLIST_PATH" ]; then
    safe_private_file "$PLIST_PATH" 600 || refuse "Existing Owner-Mac LaunchAgent plist is unsafe."
    OLD_PLIST_PRESENT=true
    OLD_PLIST_SHA=$(sha256_file "$PLIST_PATH")
    [ ! -e "$OLD_PLIST_STAGING" ] && [ ! -L "$OLD_PLIST_STAGING" ] \
        || refuse "Previous LaunchAgent rollback destination is occupied."
    ( set -C; /bin/cat -- "$PLIST_PATH" > "$OLD_PLIST_STAGING" ) \
        || refuse "Previous LaunchAgent rollback destination appeared concurrently."
    OLD_PLIST_BACKUP=$OLD_PLIST_STAGING
    /bin/chmod 600 "$OLD_PLIST_BACKUP"
    [ "$(sha256_file "$PLIST_PATH")" = "$OLD_PLIST_SHA" ] \
        && [ "$(sha256_file "$OLD_PLIST_BACKUP")" = "$OLD_PLIST_SHA" ] \
        || refuse "Existing Owner-Mac LaunchAgent plist changed while preserving rollback."
fi
if /bin/launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
    OLD_JOB_PRESENT=true
    [ "$OLD_PLIST_PRESENT" = true ] \
        || refuse "Loaded Owner-Mac LaunchAgent has no safe rollback plist."
fi

# Preserve the selected root in both the commissioning probe and scheduled pulls.
BACKUP_ROOT_XML=$(/usr/bin/env -i HOME="$HOME" PATH=/usr/bin:/bin \
    "$NODE_BIN" -e 'process.stdout.write(process.argv[1].replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"))' \
    "$BACKUP_ROOT")
PLIST_TEMP=$PLIST_STAGING
[ ! -e "$PLIST_TEMP" ] && [ ! -L "$PLIST_TEMP" ] \
    || refuse "Owner-Mac LaunchAgent staging destination is occupied."
( set -C; /bin/cat > "$PLIST_TEMP" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>${GENERATION_SCRIPTS}/pull-encrypted-backup.sh</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/opt/neryth/owner-mac-recovery/toolchains/v1/bin:/usr/bin:/bin</string>
    <key>NERYTH_OWNER_OFFSITE_BACKUP_ROOT</key><string>${BACKUP_ROOT_XML}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>1800</integer>
  <key>StandardOutPath</key><string>${LOG_DIR}/backup-pull.log</string>
  <key>StandardErrorPath</key><string>${LOG_DIR}/backup-pull.error.log</string>
  <key>ProcessType</key><string>Background</string>
</dict>
</plist>
EOF
) || refuse "Owner-Mac LaunchAgent staging appeared concurrently."
/bin/chmod 600 "$PLIST_TEMP"
/usr/bin/plutil -lint "$PLIST_TEMP" >/dev/null
fsync_file "$PLIST_TEMP"
NEW_PLIST_SHA=$(sha256_file "$PLIST_TEMP")

write_transaction_journal

if [ "$OLD_JOB_PRESENT" = true ]; then
    /bin/launchctl bootout "$DOMAIN/$LABEL"
    OLD_JOB_STOPPED=true
fi
if [ "$ACK_KEY_ATTEMPTED" = true ]; then
    /bin/ln "$ACK_KEY_STAGING" "$RECOVERY_ACK_SIGNING_KEY" \
        || refuse "Acknowledgement private-key destination appeared concurrently."
    /bin/ln "${ACK_KEY_STAGING}.pub" "${RECOVERY_ACK_SIGNING_KEY}.pub" \
        || refuse "Acknowledgement public-key destination appeared concurrently."
    fsync_directory "$RECOVERY_ROOT"
    /bin/rm -f -- "$ACK_KEY_STAGING" "${ACK_KEY_STAGING}.pub"
    fsync_directory "$RECOVERY_ROOT"
    safe_private_file "$RECOVERY_ACK_SIGNING_KEY" 600 \
        && safe_private_file "${RECOVERY_ACK_SIGNING_KEY}.pub" 644 \
        && [ "$(sha256_file "$RECOVERY_ACK_SIGNING_KEY")" = "$NEW_ACK_PRIVATE_SHA" ] \
        && [ "$(sha256_file "${RECOVERY_ACK_SIGNING_KEY}.pub")" = "$NEW_ACK_PUBLIC_SHA" ] \
        || refuse "Published acknowledgement key failed exact readback."
fi
if [ -n "$SIGNER_AUTHORITY_TEMP" ]; then
    /bin/ln "$SIGNER_AUTHORITY_TEMP" "$SIGNER_AUTHORITY_PATH" \
        || refuse "Backup signer authority destination appeared concurrently."
    /bin/rm -f -- "$SIGNER_AUTHORITY_TEMP"
    SIGNER_AUTHORITY_TEMP=""
    safe_private_file "$SIGNER_AUTHORITY_PATH" 600 \
        && [ "$(sha256_file "$SIGNER_AUTHORITY_PATH")" = "$NEW_AUTHORITY_SHA" ] \
        || refuse "Published signer authority is unsafe."
    fsync_directory "$INSTALL_ROOT"
fi

/usr/bin/env -i HOME="$HOME" \
    PATH=/opt/neryth/owner-mac-recovery/toolchains/v1/bin:/usr/bin:/bin \
    NERYTH_OWNER_MAC_COMMISSION_FULL_VERIFY=true \
    NERYTH_OWNER_OFFSITE_BACKUP_ROOT="$BACKUP_ROOT" \
    /bin/bash "${GENERATION_SCRIPTS}/pull-encrypted-backup.sh" \
    || refuse "Owner-Mac recovery commissioning probe failed; prior LaunchAgent will be restored."

if [ "$OLD_PLIST_PRESENT" = true ]; then
    /bin/mv -f -- "$PLIST_TEMP" "$PLIST_PATH"
else
    /bin/mv -n -- "$PLIST_TEMP" "$PLIST_PATH"
    [ ! -e "$PLIST_TEMP" ] || refuse "Owner-Mac LaunchAgent plist appeared concurrently."
fi
PLIST_TEMP=""
PLIST_ACTIVATED=true
if ! safe_private_file "$PLIST_PATH" 600 \
    || [ "$(sha256_file "$PLIST_PATH")" != "$NEW_PLIST_SHA" ]; then
    refuse "Activated Owner-Mac LaunchAgent plist failed exact readback."
fi
fsync_directory "$PLIST_DIRECTORY"
/bin/launchctl bootstrap "$DOMAIN" "$PLIST_PATH"
/bin/launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 \
    || refuse "New Owner-Mac LaunchAgent lacked a loaded-state readback."
NEW_JOB_BOOTSTRAPPED=true

TRANSACTION_COMMITTED=true
/bin/rm -f -- "$TRANSACTION_JOURNAL"
fsync_directory "$INSTALL_ROOT"
trap - EXIT INT TERM HUP

[ -n "$OLD_PLIST_BACKUP" ] && /bin/rm -f -- "$OLD_PLIST_BACKUP"
OLD_PLIST_BACKUP=""
ACK_KEY_ATTEMPTED=false
SIGNER_AUTHORITY_CREATED=false
release_install_lock

echo "✅ Owner Mac encrypted-backup pull LaunchAgent installed (every 30 minutes)."
