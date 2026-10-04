#!/bin/sh
# Accept one signed owner-Mac recovery acknowledgement from bounded stdin.
# No acknowledgement identity, namespace, set, hash, provider, or trust-root
# value is accepted from argv or the environment.

set +x +v
unset PS4
set -eu
umask 077
unset BASH_ENV ENV CDPATH GLOBIGNORE NODE_OPTIONS NODE_PATH LD_PRELOAD \
    DYLD_INSERT_LIBRARIES DYLD_LIBRARY_PATH

[ "$#" -eq 0 ] || {
    echo "Usage: acknowledge-owner-mac-recovery.sh < signed-envelope.json" >&2
    exit 2
}

SCRIPT_DIR=$(/usr/bin/dirname -- "$0")
SCRIPT_DIR=$(unset CDPATH; cd -- "$SCRIPT_DIR" && /bin/pwd -P)
PROJECT_DIR=$(/usr/bin/dirname -- "$SCRIPT_DIR")
BACKUP_DIR="${PROJECT_DIR}/backups"
CONTRACT_PATH="${SCRIPT_DIR}/lib/owner-mac-recovery-contract.cjs"

[ ! -L "$BACKUP_DIR" ] && [ -d "$BACKUP_DIR" ] || {
    echo "OWNER_MAC_RECOVERY_REFUSED: backup directory is unavailable or unsafe" >&2
    exit 1
}
if [ "${NERYTH_BACKUP_LOCK_HELD:-}" != v1 ]; then
    exec /usr/bin/env -i \
        HOME="${HOME}" \
        NERYTH_STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}" \
        PATH=/usr/bin:/bin \
        /usr/bin/node "$CONTRACT_PATH" run-with-backup-lock acknowledge
fi
/usr/bin/node "$CONTRACT_PATH" verify-inherited-backup-lock >/dev/null
exec /usr/bin/env -i \
    HOME="${HOME}" \
    NERYTH_STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}" \
    NERYTH_BACKUP_LOCK_HELD="${NERYTH_BACKUP_LOCK_HELD}" \
    NERYTH_BACKUP_LOCK_BINDING="${NERYTH_BACKUP_LOCK_BINDING}" \
    NERYTH_BACKUP_DIRECTORY_BINDING="${NERYTH_BACKUP_DIRECTORY_BINDING}" \
    PATH=/usr/bin:/bin \
    /usr/bin/node "$CONTRACT_PATH" acknowledge
