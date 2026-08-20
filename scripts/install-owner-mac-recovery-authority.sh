#!/bin/sh
# Install exactly one owner-Mac Ed25519 public acknowledgement authority.

set -eu
umask 077
unset BASH_ENV ENV CDPATH GLOBIGNORE NODE_OPTIONS NODE_PATH LD_PRELOAD DYLD_INSERT_LIBRARIES

[ "$#" -eq 0 ] || {
    echo "Usage: install-owner-mac-recovery-authority.sh < owner-mac-key.pub" >&2
    exit 2
}
[ "$(/usr/bin/id -u)" -eq 0 ] || {
    echo "❌ Owner-Mac recovery authority installation requires root." >&2
    exit 1
}
[ "$(/usr/bin/uname -s)" = Linux ] || {
    echo "❌ Owner-Mac recovery server authority installs only on Linux." >&2
    exit 1
}

SCRIPT_DIR=$(/usr/bin/dirname -- "$0")
SCRIPT_DIR=$(unset CDPATH; cd -- "$SCRIPT_DIR" && /bin/pwd -P)
AUTHORITY_DIR=/etc/neryth
AUTHORITY_PATH=/etc/neryth/owner-mac-recovery-allowed-signers
TEMP_PATH=""
cleanup() { [ -z "$TEMP_PATH" ] || /usr/bin/rm -f -- "$TEMP_PATH"; }
trap cleanup EXIT HUP INT TERM

ALLOWED_LINE=$(/usr/bin/env -i HOME=/root PATH=/usr/bin:/bin \
    /usr/bin/node "${SCRIPT_DIR}/lib/owner-mac-recovery-contract.cjs" render-allowed-signer)
ALLOWED_LINE="${ALLOWED_LINE}
"

if [ -L "$AUTHORITY_DIR" ]; then
    echo "❌ Recovery authority directory must not be a symlink." >&2
    exit 1
fi
/usr/bin/mkdir -p -- "$AUTHORITY_DIR"
/usr/bin/chown root:root "$AUTHORITY_DIR"
/bin/chmod 755 "$AUTHORITY_DIR"

if [ -e "$AUTHORITY_PATH" ] || [ -L "$AUTHORITY_PATH" ]; then
    [ -f "$AUTHORITY_PATH" ] && [ ! -L "$AUTHORITY_PATH" ] \
        && [ "$(/usr/bin/stat -c '%u' "$AUTHORITY_PATH")" = 0 ] \
        && [ "$(/usr/bin/stat -c '%a' "$AUTHORITY_PATH")" = 644 ] \
        && [ "$(/usr/bin/stat -c '%h' "$AUTHORITY_PATH")" = 1 ] \
        && [ "$(/usr/bin/cat "$AUTHORITY_PATH")
" = "$ALLOWED_LINE" ] || {
            echo "❌ Existing recovery authority differs or is unsafe; rotation is a separate procedure." >&2
            exit 1
        }
    echo "✅ Exact owner-Mac recovery authority is already installed."
    exit 0
fi

TEMP_PATH=$(/usr/bin/mktemp "${AUTHORITY_DIR}/.owner-mac-recovery-allowed-signers.XXXXXX")
/usr/bin/printf '%s' "$ALLOWED_LINE" > "$TEMP_PATH"
/usr/bin/chown root:root "$TEMP_PATH"
/bin/chmod 644 "$TEMP_PATH"
/bin/sync -d "$TEMP_PATH"
/usr/bin/ln "$TEMP_PATH" "$AUTHORITY_PATH" || {
    echo "❌ Recovery authority destination appeared concurrently." >&2
    exit 1
}
/usr/bin/rm -f -- "$TEMP_PATH"
TEMP_PATH=""
/bin/sync -d "$AUTHORITY_DIR"
trap - EXIT HUP INT TERM
echo "✅ Owner-Mac Ed25519 recovery acknowledgement authority installed."
