#!/bin/sh
set -eu

fail() {
    /bin/echo "ERROR: $1" >&2
    exit 1
}

[ "$#" -eq 3 ] || [ "$#" -eq 5 ] || [ "$#" -eq 7 ] || [ "$#" -eq 9 ] || [ "$#" -eq 11 ] || [ "$#" -eq 13 ] || [ "$#" -eq 29 ] \
    || fail 'owner runtime launcher argv is invalid'
case "${SUDO_UID-}" in
    ''|*[!0-9]*) fail 'owner runtime launcher requires a numeric sudo owner UID' ;;
esac
case "${SUDO_GID-}" in
    ''|*[!0-9]*) fail 'owner runtime launcher requires a numeric sudo owner GID' ;;
esac
[ "$SUDO_UID" -gt 0 ] || fail 'owner runtime launcher refuses root as the signing owner'

unset BASH_ENV CDPATH ENV GIT_CONFIG_COUNT GIT_CONFIG_GLOBAL GIT_CONFIG_NOSYSTEM \
    GIT_DIR GIT_WORK_TREE HOME IFS NODE_OPTIONS PATH

exec /usr/bin/env -i \
    PATH=/usr/bin:/bin \
    HOME=/var/empty \
    LANG=C \
    LC_ALL=C \
    TZ=UTC \
    NERYTH_OWNER_UID="$SUDO_UID" \
    NERYTH_OWNER_GID="$SUDO_GID" \
    /opt/neryth/bin/node \
    /opt/neryth/libexec/launch-owner-runtime-attestations.cjs \
    "$@"
