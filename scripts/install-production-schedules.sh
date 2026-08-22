#!/usr/bin/env bash
# Install systemd schedules for monitor, nightly backup, hourly WAL archive,
# daily bounded local PITR, and weekly off-site PITR base backups.

set -euo pipefail
umask 077

MODE=""
PROJECT_DIR=""
RUN_AS=""
STATE_DIR=""

usage() {
    echo "Usage: $0 --dry-run|--apply --project-dir /absolute/neryth --run-as USER [--state-dir /home/USER/.local/state/neryth]"
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --dry-run) [ -z "$MODE" ] || { usage >&2; exit 2; }; MODE=dry-run ;;
        --apply) [ -z "$MODE" ] || { usage >&2; exit 2; }; MODE=apply ;;
        --project-dir) [ "$#" -ge 2 ] || { usage >&2; exit 2; }; PROJECT_DIR="$2"; shift ;;
        --run-as) [ "$#" -ge 2 ] || { usage >&2; exit 2; }; RUN_AS="$2"; shift ;;
        --state-dir) [ "$#" -ge 2 ] || { usage >&2; exit 2; }; STATE_DIR="$2"; shift ;;
        -h|--help) usage; exit 0 ;;
        *) usage >&2; exit 2 ;;
    esac
    shift
done

[ -n "$MODE" ] && [ -n "$PROJECT_DIR" ] && [ -n "$RUN_AS" ] || { usage >&2; exit 2; }
STATE_DIR="${STATE_DIR:-/home/${RUN_AS}/.local/state/neryth}"
EXPECTED_STATE_DIR="/home/${RUN_AS}/.local/state/neryth"
if [ "$MODE" = apply ] && [ "$STATE_DIR" != "$EXPECTED_STATE_DIR" ]; then
    echo "State directory must match the deploy scripts' canonical per-user state path: ${EXPECTED_STATE_DIR}." >&2
    exit 2
fi
[[ "$PROJECT_DIR" =~ ^/[A-Za-z0-9._/-]+$ ]] && [[ "$PROJECT_DIR" != *".."* ]] || {
    echo "Project directory must be an absolute whitespace-free safe path." >&2
    exit 2
}
[[ "$STATE_DIR" =~ ^/[A-Za-z0-9._/-]+$ ]] && [[ "$STATE_DIR" != *".."* ]] || {
    echo "State directory must be an absolute whitespace-free safe path." >&2
    exit 2
}
[[ "$RUN_AS" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || { echo "Run user is invalid." >&2; exit 2; }
[ -d "$PROJECT_DIR" ] && [ ! -L "$PROJECT_DIR" ] || { echo "Project directory is missing or a symlink." >&2; exit 1; }
for script in monitor.sh backup.sh wal-archive.sh pitr-local-rotate.sh pitr-base-backup.sh; do
    [ -x "${PROJECT_DIR}/scripts/${script}" ] && [ ! -L "${PROJECT_DIR}/scripts/${script}" ] || {
        echo "Required executable is missing or unsafe: scripts/${script}" >&2
        exit 1
    }
done
[ -f "${PROJECT_DIR}/docker-compose.prod.yml" ] && [ ! -L "${PROJECT_DIR}/docker-compose.prod.yml" ] || {
    echo "Production compose file is missing or unsafe." >&2
    exit 1
}

ENV_FILE="${PROJECT_DIR}/.env"
[ -f "$ENV_FILE" ] && [ ! -L "$ENV_FILE" ] || { echo 'Production .env is missing or unsafe.' >&2; exit 1; }
env_mode=$(stat -c '%a' "$ENV_FILE" 2>/dev/null || stat -f '%Lp' "$ENV_FILE")
[ "$env_mode" = 600 ] || { echo 'Production .env mode must be 0600.' >&2; exit 1; }
for required_line in NODE_ENV=production ALERT_EMAIL_REQUIRED=true SENTRY_CRON_MONITOR_REQUIRED=true INDEPENDENT_UPTIME_REQUIRED=true; do
    grep -Fxq "$required_line" "$ENV_FILE" || { echo "Production .env is missing a required fail-closed setting." >&2; exit 1; }
done

marker_epoch() {
    local path="$1"
    jq -er '.completed_epoch | select(type == "number" and . > 0 and floor == .)' "$path" 2>/dev/null
}

require_fresh_marker() {
    local label="$1" path="$2" max_age="$3" now epoch age
    [ -f "$path" ] && [ ! -L "$path" ] || { echo "${label} evidence is missing or unsafe." >&2; return 1; }
    epoch=$(marker_epoch "$path") || { echo "${label} evidence is invalid." >&2; return 1; }
    now=$(date -u +%s)
    age=$((now - epoch))
    [ "$age" -ge 0 ] && [ "$age" -le "$max_age" ] || { echo "${label} evidence is stale." >&2; return 1; }
}

validate_commissioning_evidence() {
    local expected_sha
    command -v jq >/dev/null 2>&1 || { echo 'jq is required for commissioning evidence.' >&2; return 1; }
    expected_sha=$(git -C "$PROJECT_DIR" rev-parse HEAD 2>/dev/null || true)
    [[ "$expected_sha" =~ ^[a-f0-9]{40}$ ]] || { echo 'Project HEAD is not a full release SHA.' >&2; return 1; }
    [ -f "${STATE_DIR}/deployed-sha" ] && [ ! -L "${STATE_DIR}/deployed-sha" ] || return 1
    [ "$(tr -d '[:space:]' < "${STATE_DIR}/deployed-sha")" = "$expected_sha" ] || {
        echo 'Deployed SHA evidence does not match project HEAD.' >&2
        return 1
    }
    jq -e --arg sha "$expected_sha" '.sha == $sha' "${STATE_DIR}/release-image-digests.json" >/dev/null 2>&1 || {
        echo 'Release image evidence is missing or does not match project HEAD.' >&2
        return 1
    }
    require_fresh_marker 'Nightly backup' "${STATE_DIR}/last-backup.json" 93600
    jq -e '.offsite_committed == true' "${STATE_DIR}/last-backup.json" >/dev/null || {
        echo 'Nightly backup evidence is not committed off-site.' >&2
        return 1
    }
    require_fresh_marker 'WAL archive' "${STATE_DIR}/last-wal-archive.json" 3900
    require_fresh_marker 'Local PITR rotation' "${STATE_DIR}/last-pitr-local.json" 93600
    require_fresh_marker 'PITR base' "${STATE_DIR}/last-pitr-base.json" 691200
    require_fresh_marker 'Monitor success' "${STATE_DIR}/last-monitor-success.json" 600
    jq -e --arg sha "$expected_sha" '.status == "passed" and .sha == $sha' \
        "${STATE_DIR}/last-monitor-success.json" >/dev/null || return 1
    require_fresh_marker 'Alert delivery' "${STATE_DIR}/last-alert-delivery-test.json" 86400
    jq -e --arg sha "$expected_sha" \
        '.status == "passed" and .channel_delivery == "operator-confirmed" and .sha == $sha and (.receipt_sha256 | test("^[a-f0-9]{64}$"))' \
        "${STATE_DIR}/last-alert-delivery-test.json" >/dev/null || return 1
}

validate_commissioning_evidence

if [ "$MODE" = dry-run ]; then
    echo "DRY RUN: commissioning evidence is green; install monitor every 5m, WAL hourly, backup nightly, local PITR daily, off-site PITR base weekly for ${RUN_AS}; state=${STATE_DIR}."
    echo "DRY RUN: require an already configured local mail transport before production alerting."
    exit 0
fi

[ "$(id -u)" -eq 0 ] || { echo "--apply must run as root." >&2; exit 1; }
id "$RUN_AS" >/dev/null 2>&1 || { echo "Run user does not exist." >&2; exit 1; }
project_owner=$(stat -c '%U' "$PROJECT_DIR" 2>/dev/null || stat -f '%Su' "$PROJECT_DIR")
[ "$project_owner" = "$RUN_AS" ] || { echo "Project directory must be owned by the run user." >&2; exit 1; }
env_owner=$(stat -c '%U' "$ENV_FILE" 2>/dev/null || stat -f '%Su' "$ENV_FILE")
[ "$env_owner" = "$RUN_AS" ] || { echo "Production .env must be owned by the run user." >&2; exit 1; }
if [ "${ALERT_EMAIL_REQUIRED:-true}" = true ] \
    && ! command -v mail >/dev/null 2>&1 \
    && ! command -v sendmail >/dev/null 2>&1; then
    echo "A configured local mail transport is required before schedules can be enabled." >&2
    exit 1
fi
if [ -L "$STATE_DIR" ] || { [ -e "$STATE_DIR" ] && [ ! -d "$STATE_DIR" ]; }; then
    echo "State directory is unsafe." >&2
    exit 1
fi
install -d -m 700 -o "$RUN_AS" -g "$RUN_AS" "$STATE_DIR"

STAGING=$(mktemp -d /etc/systemd/system/.neryth-schedules.XXXXXX)
BACKUP=$(mktemp -d /etc/systemd/system/.neryth-schedules-backup.XXXXXX)
UNIT_NAMES=(
    neryth-monitor.service neryth-monitor.timer
    neryth-wal-archive.service neryth-wal-archive.timer
    neryth-backup.service neryth-backup.timer
    neryth-pitr-local.service neryth-pitr-local.timer
    neryth-pitr-base.service neryth-pitr-base.timer
)
COMMITTED=false
INSTALL_ATTEMPTED=false
TIMER_NAMES=(neryth-monitor.timer neryth-wal-archive.timer neryth-backup.timer neryth-pitr-local.timer neryth-pitr-base.timer)

cleanup() {
    if [ "$COMMITTED" != true ] && [ "$INSTALL_ATTEMPTED" = true ]; then
        for timer in "${TIMER_NAMES[@]}"; do
            systemctl disable --now "$timer" >/dev/null 2>&1 || true
        done
        for unit in "${UNIT_NAMES[@]}"; do
            if [ -f "${BACKUP}/${unit}" ]; then
                install -m 644 -o root -g root "${BACKUP}/${unit}" "/etc/systemd/system/${unit}"
            elif [ -f "/etc/systemd/system/${unit}" ]; then
                rm -f -- "/etc/systemd/system/${unit}"
            fi
        done
        systemctl daemon-reload >/dev/null 2>&1 || true
        for timer in "${TIMER_NAMES[@]}"; do
            if [ -f "${BACKUP}/${timer}.was-enabled" ]; then
                systemctl enable "$timer" >/dev/null 2>&1 || true
            fi
            if [ -f "${BACKUP}/${timer}.was-active" ]; then
                systemctl start "$timer" >/dev/null 2>&1 || true
            fi
        done
    fi
    rm -rf -- "$STAGING" "$BACKUP"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

write_service() {
    local unit="$1" description="$2" command="$3"
    printf '%s\n' \
        '[Unit]' \
        "Description=${description}" \
        'After=docker.service network-online.target' \
        'Wants=network-online.target' \
        '' \
        '[Service]' \
        'Type=oneshot' \
        "User=${RUN_AS}" \
        "Group=${RUN_AS}" \
        "WorkingDirectory=${PROJECT_DIR}" \
        "Environment=NERYTH_STATE_DIR=${STATE_DIR}" \
        "ExecStart=${PROJECT_DIR}/scripts/${command}" \
        'UMask=0077' \
        'NoNewPrivileges=true' \
        'PrivateTmp=true' \
        > "${STAGING}/${unit}"
}

write_timer() {
    local unit="$1" description="$2" schedule="$3" service="$4" randomized="$5"
    printf '%s\n' \
        '[Unit]' \
        "Description=${description}" \
        '' \
        '[Timer]' \
        "OnCalendar=${schedule}" \
        'Persistent=true' \
        "RandomizedDelaySec=${randomized}" \
        'AccuracySec=1s' \
        "Unit=${service}" \
        '' \
        '[Install]' \
        'WantedBy=timers.target' \
        > "${STAGING}/${unit}"
}

write_service neryth-monitor.service 'Neryth production health monitor' 'monitor.sh'
write_timer neryth-monitor.timer 'Run Neryth monitor every five minutes' '*:0/5' neryth-monitor.service 10
write_service neryth-wal-archive.service 'Neryth encrypted WAL archive' 'wal-archive.sh --archive'
write_timer neryth-wal-archive.timer 'Archive Neryth WAL hourly' '*-*-* *:05:00 UTC' neryth-wal-archive.service 30
write_service neryth-backup.service 'Neryth signed nightly backup' 'backup.sh'
write_timer neryth-backup.timer 'Run Neryth nightly backup' '*-*-* 00:30:00 UTC' neryth-backup.service 120
write_service neryth-pitr-local.service 'Neryth bounded local PITR rotation' 'pitr-local-rotate.sh --rotate'
write_timer neryth-pitr-local.timer 'Rotate local Neryth PITR daily' '*-*-* 23:30:00 UTC' neryth-pitr-local.service 120
write_service neryth-pitr-base.service 'Neryth encrypted PITR base backup' 'pitr-base-backup.sh'
write_timer neryth-pitr-base.timer 'Run Neryth weekly PITR base backup' 'Sat *-*-* 22:30:00 UTC' neryth-pitr-base.service 300

for unit in "${UNIT_NAMES[@]}"; do
    [ -s "${STAGING}/${unit}" ] || { echo "Generated unit is empty: ${unit}" >&2; exit 1; }
    if [ -f "/etc/systemd/system/${unit}" ]; then
        cp -p -- "/etc/systemd/system/${unit}" "${BACKUP}/${unit}"
    fi
done
for timer in "${TIMER_NAMES[@]}"; do
    systemctl is-enabled --quiet "$timer" 2>/dev/null && touch "${BACKUP}/${timer}.was-enabled"
    systemctl is-active --quiet "$timer" 2>/dev/null && touch "${BACKUP}/${timer}.was-active"
done
INSTALL_ATTEMPTED=true
for unit in "${UNIT_NAMES[@]}"; do
    install -m 644 -o root -g root "${STAGING}/${unit}" "/etc/systemd/system/${unit}"
done
systemd-analyze verify "${UNIT_NAMES[@]/#//etc/systemd/system/}" >/dev/null
systemctl daemon-reload
systemctl enable --now \
    neryth-monitor.timer neryth-wal-archive.timer neryth-backup.timer neryth-pitr-local.timer neryth-pitr-base.timer
for timer in neryth-monitor.timer neryth-wal-archive.timer neryth-backup.timer neryth-pitr-local.timer neryth-pitr-base.timer; do
    systemctl is-enabled --quiet "$timer"
    systemctl is-active --quiet "$timer"
done
COMMITTED=true
echo "Neryth production schedules installed and active."
