#!/bin/sh
# Compatibility tombstone for the former unsigned owner-Mac acknowledgement.
# Recovery acknowledgement authority now accepts only a bounded, canonical,
# detached-Ed25519-signed envelope on the dedicated entrypoint's stdin.

set -eu
umask 077

case "${1:-}" in
    --help|-h)
        printf '%s\n' \
            'Unsigned owner-Mac acknowledgement has been retired.' \
            'Use scripts/acknowledge-owner-mac-recovery.sh with a signed envelope on stdin.'
        exit 0
        ;;
esac

printf '%s\n' \
    'ERROR: unsigned acknowledgement is disabled; a signed owner-Mac recovery acknowledgement is required.' >&2
exit 64
