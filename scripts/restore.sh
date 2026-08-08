#!/usr/bin/env bash
# Retired legacy restore entrypoint. Production restore must remain inside the
# signed, exact-SHA, write-fenced server-switch workflow.

set -euo pipefail
umask 077

usage() {
    printf 'scripts/restore.sh is permanently retired and performs no restore.\n'
    printf 'Artifact retrieval only: ./scripts/restore-offsite.sh <set-id>\n'
    printf 'Signed fenced target restore: ./scripts/server-switch-db-transfer.sh --restore-target --expected-sha <40hex> --checkpoint <absolute.json> [--apply]\n'
    printf 'See docs/runbooks/server-switch-runbook.md for approval and rollback boundaries.\n'
}

if [ "${1:-}" = --help ] || [ "${1:-}" = -h ]; then
    usage
    exit 0
fi

printf 'ERROR: legacy direct database restore is disabled; no data was changed.\n' >&2
usage >&2
exit 78
