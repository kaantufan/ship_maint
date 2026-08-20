#!/bin/sh
# Accept one signed owner-Mac recovery acknowledgement from bounded stdin.
# No acknowledgement identity, namespace, set, hash, provider, or trust-root
# value is accepted from argv or the environment.

set -eu
umask 077
unset BASH_ENV ENV CDPATH GLOBIGNORE NODE_OPTIONS NODE_PATH LD_PRELOAD DYLD_INSERT_LIBRARIES

[ "$#" -eq 0 ] || {
    echo "Usage: acknowledge-owner-mac-recovery.sh < signed-envelope.json" >&2
    exit 2
}

SCRIPT_DIR=$(/usr/bin/dirname -- "$0")
SCRIPT_DIR=$(unset CDPATH; cd -- "$SCRIPT_DIR" && /bin/pwd -P)
PROJECT_DIR=$(/usr/bin/dirname -- "$SCRIPT_DIR")
BACKUP_DIR="${PROJECT_DIR}/backups"
LOCK_PATH="${BACKUP_DIR}/.backup.lock"

[ ! -L "$BACKUP_DIR" ] && [ -d "$BACKUP_DIR" ] || {
    echo "OWNER_MAC_RECOVERY_REFUSED: backup directory is unavailable or unsafe" >&2
    exit 1
}
[ ! -L "$LOCK_PATH" ] || {
    echo "OWNER_MAC_RECOVERY_REFUSED: shared backup lock is a symlink" >&2
    exit 1
}
if [ ! -e "$LOCK_PATH" ]; then
    ( set -C; : > "$LOCK_PATH" ) 2>/dev/null || true
fi
[ -f "$LOCK_PATH" ] && [ ! -L "$LOCK_PATH" ] \
    && [ "$(/usr/bin/stat -c '%u' "$LOCK_PATH")" = "$(/usr/bin/id -u)" ] \
    && [ "$(/usr/bin/stat -c '%a' "$LOCK_PATH")" = 600 ] \
    && [ "$(/usr/bin/stat -c '%h' "$LOCK_PATH")" = 1 ] || {
        echo "OWNER_MAC_RECOVERY_REFUSED: shared backup lock ownership, mode, or link count is unsafe" >&2
        exit 1
    }

exec 8<>"$LOCK_PATH"
[ ! -L "$LOCK_PATH" ] \
    && [ "$(/usr/bin/stat -Lc '%d:%i:%u:%a:%h' "/proc/$$/fd/8")" \
        = "$(/usr/bin/stat -c '%d:%i:%u:%a:%h' "$LOCK_PATH")" ] || {
        echo "OWNER_MAC_RECOVERY_REFUSED: shared backup lock changed while opening" >&2
        exit 1
    }

# backup.sh uses this exact lock. Keeping the lock through signature
# verification and result publication makes the pending marker/artifact CAS
# indivisible with respect to every logical backup writer.
/usr/bin/flock --exclusive 8
[ ! -L "$LOCK_PATH" ] \
    && [ "$(/usr/bin/stat -Lc '%d:%i:%u:%a:%h' "/proc/$$/fd/8")" \
        = "$(/usr/bin/stat -c '%d:%i:%u:%a:%h' "$LOCK_PATH")" ] || {
        echo "OWNER_MAC_RECOVERY_REFUSED: shared backup lock changed before acknowledgement" >&2
        exit 1
    }
exec /usr/bin/env -i \
    HOME="${HOME}" \
    NERYTH_STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}" \
    PATH=/usr/bin:/bin \
    /usr/bin/node "${SCRIPT_DIR}/lib/owner-mac-recovery-contract.cjs" acknowledge
