#!/usr/bin/env bash
# Record the operator's out-of-band confirmation that a production test alert
# reached the real on-call channel. The receipt itself stays outside the repo;
# only its SHA-256 digest is retained.

set -euo pipefail
umask 077

MODE=""
EXPECTED_SHA=""
RECEIPT_SHA256=""
APPROVAL=""
STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"

usage() {
    echo "Usage: $0 --dry-run|--apply --expected-sha FULL_SHA --receipt-sha256 SHA256 [--approval CONFIRM_MONITOR_ALERT_DELIVERED]"
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --dry-run|--apply) [ -z "$MODE" ] || { usage >&2; exit 2; }; MODE="${1#--}" ;;
        --expected-sha) EXPECTED_SHA="${2:-}"; shift ;;
        --receipt-sha256) RECEIPT_SHA256="${2:-}"; shift ;;
        --approval) APPROVAL="${2:-}"; shift ;;
        -h|--help) usage; exit 0 ;;
        *) usage >&2; exit 2 ;;
    esac
    shift
done

[ -n "$MODE" ] || { usage >&2; exit 2; }
[[ "$EXPECTED_SHA" =~ ^[a-f0-9]{40}$ ]] || { echo 'expected SHA must be full lowercase hex.' >&2; exit 2; }
[[ "$RECEIPT_SHA256" =~ ^[a-f0-9]{64}$ ]] || { echo 'receipt digest must be lowercase SHA-256.' >&2; exit 2; }
[ -d "$STATE_DIR" ] && [ ! -L "$STATE_DIR" ] || { echo 'state directory is missing or unsafe.' >&2; exit 1; }
[ "$(stat -c '%a' "$STATE_DIR" 2>/dev/null || stat -f '%Lp' "$STATE_DIR")" = 700 ] || {
    echo 'state directory mode must be 0700.' >&2
    exit 1
}
[ -f "${STATE_DIR}/deployed-sha" ] && [ ! -L "${STATE_DIR}/deployed-sha" ] || {
    echo 'deployed SHA marker is missing or unsafe.' >&2
    exit 1
}
[ "$(tr -d '[:space:]' < "${STATE_DIR}/deployed-sha")" = "$EXPECTED_SHA" ] || {
    echo 'deployed SHA does not match the alert evidence.' >&2
    exit 1
}

if [ "$MODE" = dry-run ]; then
    echo "DRY RUN: record a redacted alert-delivery receipt bound to ${EXPECTED_SHA}."
    exit 0
fi
[ "$APPROVAL" = CONFIRM_MONITOR_ALERT_DELIVERED ] || {
    echo 'apply requires action-time approval CONFIRM_MONITOR_ALERT_DELIVERED.' >&2
    exit 2
}
marker="${STATE_DIR}/last-alert-delivery-test.json"
[ ! -e "$marker" ] && [ ! -L "$marker" ] || {
    echo 'alert evidence already exists; preserve it and use a fresh state directory or explicit retention workflow.' >&2
    exit 1
}
temporary=$(mktemp "${STATE_DIR}/.last-alert-delivery-test.XXXXXX")
trap 'rm -f -- "$temporary"' EXIT
jq -cn --arg sha "$EXPECTED_SHA" --arg receipt_sha256 "$RECEIPT_SHA256" \
    --arg completed_at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --argjson completed_epoch "$(date -u +%s)" \
    '{version:1,status:"passed",channel_delivery:"operator-confirmed",sha:$sha,receipt_sha256:$receipt_sha256,completed_at:$completed_at,completed_epoch:$completed_epoch}' \
    > "$temporary"
chmod 600 "$temporary"
mv -n -- "$temporary" "$marker"
temporary=""
echo 'Alert delivery evidence recorded without receipt content.'
