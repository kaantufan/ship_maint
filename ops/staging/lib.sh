#!/usr/bin/env bash
# Shared helpers for the staging scripts. Sourced, never executed. Defines functions and constants only.
# Rules every script follows: never print a secret, never touch the live compose project (neryth),
# never change ufw/iptables (only read NERYTH-INGRESS counters), never pull an unpinned image (builds fetch digest-pinned bases only), never run `docker builder prune` or `docker system prune`.

STG_USER="${STG_USER:-nerythdeploy}"
STG_HOME="${STG_HOME:-/home/${STG_USER}}"
STG_DIR="${STG_DIR:-${STG_HOME}/neryth-staging}"
LIVE_DIR="${LIVE_DIR:-${STG_HOME}/neryth}"
LOG_DIR="${LOG_DIR:-${STG_HOME}/neryth-staging-logs}"
STG_PROJECT="neryth-staging"
LIVE_PROJECT="neryth"
STG_HOST="staging.neryth.com"
STG_PORT="8443"
STG_URL="https://${STG_HOST}:${STG_PORT}"
# The combined release candidate (release/aday-1217: old candidate 7ee7435e + 17 fixes + landing site).
# up.sh/dbtests.sh refuse to build anything that does not contain it. Override only with EXPECTED_CANDIDATE=<full 40-hex sha>.
EXPECTED_CANDIDATE="${EXPECTED_CANDIDATE:-ba17257783420f8af491a70c2412cf17a79b9de8}"
[[ "$EXPECTED_CANDIDATE" =~ ^[0-9a-f]{40}$ ]] || { echo "EXPECTED_CANDIDATE must be a full 40-hex sha" >&2; exit 1; }
CANDIDATE_SHA="$EXPECTED_CANDIDATE"
OPS_BRANCH="ops/staging-20261217"
OPS_REL="ops/staging"
COMPOSE_REL="${OPS_REL}/docker-compose.staging.yml"
ENV_FILE="${STG_DIR}/.env"
SHA12="${CANDIDATE_SHA:0:12}"
APP_IMAGE_NAME="neryth-staging-app:${SHA12}"
FRONTEND_IMAGE_NAME="neryth-staging-frontend:${SHA12}"
SPA_IMAGE_NAME="neryth-staging-spa:${SHA12}"
TEST_IMAGE_NAME="neryth-staging-test:${SHA12}"
STEP_NO=0
LOGFILE=""

ts() { date -u +%H:%M:%S; }
log() { printf '[%s] %s\n' "$(ts)" "$*"; }
step() { STEP_NO=$((STEP_NO + 1)); printf '\n[%s] == step %s: %s\n' "$(ts)" "$STEP_NO" "$*"; }
die() { printf '[%s] FAIL: %s\n' "$(ts)" "$*" >&2; exit 1; }
warn() { printf '[%s] WARN: %s\n' "$(ts)" "$*" >&2; }
need_cmd() { command -v "$1" >/dev/null 2>&1 || die "required command not found: $1"; }

# Everything runs as the deploy user (docker group, owns the clone). Root is re-exec'd down.
ensure_deploy_user() {
    if [ "$(id -un)" = "$STG_USER" ]; then return 0; fi
    if [ "$(id -u)" = "0" ]; then
        # HOME/XDG/DOCKER_CONFIG are set here, in one place: runuser keeps root's HOME otherwise (git and docker then
        # read/write /root). Every other variable the scripts read is passed through the same env list.
        exec runuser -u "$STG_USER" -- env "HOME=$STG_HOME" "XDG_CONFIG_HOME=$STG_HOME/.config" "XDG_CACHE_HOME=$STG_HOME/.cache" \
            "DOCKER_CONFIG=$STG_HOME/.docker" "STG_DIR=$STG_DIR" "ALLOW_IP=${ALLOW_IP:-}" "REBUILD=${REBUILD:-}" "SKIP_SMOKE=${SKIP_SMOKE:-}" \
            "KEEP_CLONE=${KEEP_CLONE:-}" "IGNORE_LIVE_BUSY=${IGNORE_LIVE_BUSY:-}" "ONLY=${ONLY:-}" "EXPECTED_CANDIDATE=$EXPECTED_CANDIDATE" bash "$0" "$@"
    fi
    die "run as ${STG_USER} (or root, which drops to ${STG_USER}); current user: $(id -un)"
}

# Output goes to the terminal and to a 0600 log; survives `nohup`. Secrets are never printed, so the log is safe.
init_log() {
    local old_umask
    old_umask="$(umask)"
    umask 077
    mkdir -p "$LOG_DIR"
    chmod 700 "$LOG_DIR"
    LOGFILE="${LOG_DIR}/$1-$(date -u +%Y%m%dT%H%M%SZ).log"
    : >>"$LOGFILE" # created here, under umask 077, before tee opens it
    chmod 600 "$LOGFILE"
    umask "$old_umask" # only the log is private; git checkouts and generated bind-mount files must stay readable for uid 1000
    exec > >(tee -a "$LOGFILE") 2>&1
    trap 'rc=$?; printf "[%s] FAIL at line %s (exit %s) -- see %s\n" "$(ts)" "$LINENO" "$rc" "$LOGFILE" >&2' ERR
    log "log file: ${LOGFILE}"
}

dc() {
    docker compose -p "$STG_PROJECT" --project-directory "$STG_DIR" \
        -f "${STG_DIR}/${COMPOSE_REL}" --env-file "$ENV_FILE" "$@"
}

# ---- .env helpers (values are never echoed) ----
env_get() { [ -f "$ENV_FILE" ] || return 0; sed -n "s/^${1}=//p" "$ENV_FILE" | tail -n1; }
env_set() {
    local tmp
    tmp="$(mktemp "${ENV_FILE}.XXXXXX")"
    chmod 600 "$tmp"
    { grep -v "^${1}=" "$ENV_FILE" 2>/dev/null || true; printf '%s=%s\n' "$1" "$2"; } >"$tmp"
    mv "$tmp" "$ENV_FILE"
}
env_ensure_secret() { [ -n "$(env_get "$1")" ] || env_set "$1" "$(openssl rand -hex "${2:-32}")"; }

# ---- live-stack identity snapshot (read-only docker queries) ----
live_snapshot() {
    local ids
    ids="$(docker ps -aq --filter "label=com.docker.compose.project=${LIVE_PROJECT}" | sort)"
    [ -n "$ids" ] || die "no containers found for live compose project '${LIVE_PROJECT}'; is this the right host?"
    # shellcheck disable=SC2086
    docker inspect --format 'container {{.Name}} id={{.Id}} image={{.Image}} started={{.State.StartedAt}} restarts={{.RestartCount}} status={{.State.Status}}' $ids | sort
    docker image ls --no-trunc --format 'image {{.Repository}}:{{.Tag}} {{.ID}}' | grep -E '^image (neryth-app|neryth-frontend|neryth-rollback-[a-z]+):' | sort || true
    docker volume ls -q | grep -E '^neryth_' | sort | while read -r v; do docker volume inspect --format 'volume {{.Name}} {{.CreatedAt}}' "$v" </dev/null; done || true
    docker network ls --filter "label=com.docker.compose.project=${LIVE_PROJECT}" --format 'network {{.Name}} {{.ID}}' | sort
}
live_resources_file() { # kind name lines for audit_compose.py
    local f="$1"
    {
        docker ps -a --filter "label=com.docker.compose.project=${LIVE_PROJECT}" --format 'container {{.Names}}'
        docker volume ls -q | grep -E '^neryth_' | sed 's/^/volume /' || true
        docker network ls --filter "label=com.docker.compose.project=${LIVE_PROJECT}" --format 'network {{.Name}}'
        docker image ls --format 'image {{.Repository}}:{{.Tag}}' | grep -E '^image (neryth-app|neryth-frontend|neryth-rollback-)' || true
    } >"$f"
}
live_guard() { # $1 = snapshot file taken before
    local after
    after="$(mktemp)"
    live_snapshot >"$after"
    if ! diff -u "$1" "$after" >&2; then
        rm -f "$after"
        die "LIVE STACK CHANGED while a staging script was running. STOP. Do not run anything else; compare the diff above and check 'docker ps' by hand."
    fi
    rm -f "$after"
    log "live stack unchanged (container IDs, image IDs, start times, restart counts, volumes, networks)"
}

# ---- compose model audit (secrets never printed) ----
compose_audit() {
    local live_file
    live_file="$(mktemp)"
    live_resources_file "$live_file"
    if ! dc --profile tools config --format json | python3 "${STG_DIR}/${OPS_REL}/audit_compose.py" "$STG_DIR" "$live_file"; then
        rm -f "$live_file"
        die "compose audit found collisions or unsafe settings (see FAIL lines above); nothing was started"
    fi
    rm -f "$live_file"
    log "compose audit passed"
}

caddy_peers() { # comma list -> space list for the Caddyfile
    printf '%s' "$1" | tr ',' ' '
}
# One peer = a single IPv4 address (or /32) or an IPv6 address with prefix 64..128. No hostnames, no 0.0.0.0/0, no ::/0,
# no newlines or spaces, no loopback/multicast/unspecified. python3 does the parsing (it is on the server; pick_free_subnet needs it too).
valid_peer() {
    [ -n "${1:-}" ] || return 1
    case "$1" in *[[:space:]]*) return 1 ;; esac
    python3 - "$1" <<'PY'
import ipaddress, sys
try:
    n = ipaddress.ip_network(sys.argv[1], strict=True)
except ValueError:
    sys.exit(1)
if n.network_address.is_unspecified or n.network_address.is_loopback or n.network_address.is_multicast:
    sys.exit(1)
sys.exit(0 if (n.version == 4 and n.prefixlen == 32) or (n.version == 6 and n.prefixlen >= 64) else 1)
PY
}
# Validates EVERY comma-separated entry of a list ($1), also rejects newlines/empty entries. Prints the offending entry on failure.
valid_peer_list() {
    local list="$1" entry
    [ -n "$list" ] || { echo "(empty list)"; return 1; }
    case "$list" in *[[:space:]]*) echo "(list contains whitespace or a newline)"; return 1 ;; esac
    while IFS= read -r entry; do
        valid_peer "$entry" </dev/null || { printf '%s' "$entry"; return 1; }
    done < <(printf '%s\n' "$list" | tr ',' '\n')
}
write_allow_file() { # $1 = comma list of allowed client peers
    local list="$1" f tmp tools_ip
    tools_ip="$(env_get STAGING_TOOLS_IP)"
    [ -n "$tools_ip" ] || die "STAGING_TOOLS_IP missing from .env"
    f="${STG_DIR}/${OPS_REL}/generated/allow.caddy"
    tmp="${f}.tmp"
    {
        echo '# generated by up.sh/allow-ip.sh -- do not edit by hand'
        echo 'route {'
        printf '\t@staging_denied not remote_ip %s %s\n' "$(caddy_peers "$list")" "$tools_ip"
        printf '\tabort @staging_denied\n'
        echo '}'
    } >"$tmp"
    chmod 644 "$tmp" # Caddy (uid 1000) must read it even when the caller's umask is 077
    mv "$tmp" "$f"
}

# ---- the live server is busy? (review O7) ----
# The live deploy.sh and the backup / PITR / WAL-archive units are the work that must not be slowed down or
# starved of memory. Wait up to 10 minutes for them, then stop with a clear message (IGNORE_LIVE_BUSY=1 skips the wait).
# The lock file is opened read-only: creating files in /tmp under another user's name could trip fs.protected_regular
# for the live deploy.sh, which does `exec 9>/tmp/neryth-deploy.lock`.
LIVE_LOCK="/tmp/neryth-deploy.lock"
LIVE_UNITS="neryth-backup neryth-pitr-local neryth-pitr-base neryth-wal-archive"
live_busy_reason() {
    local u st
    if command -v flock >/dev/null 2>&1 && [ -r "$LIVE_LOCK" ] && ( exec 8<"$LIVE_LOCK"; ! flock -n -s 8 ); then
        echo "the live deploy.sh holds ${LIVE_LOCK}"; return 0
    fi
    if command -v systemctl >/dev/null 2>&1; then
        for u in $LIVE_UNITS; do
            st="$(systemctl show -p ActiveState --value "${u}.service" 2>/dev/null || true)"
            case "$st" in activating | active) echo "systemd unit ${u}.service is ${st}"; return 0 ;; esac
        done
    fi
    return 1
}
wait_live_quiet() {
    local waited=0 why
    if [ "${IGNORE_LIVE_BUSY:-}" = "1" ]; then warn "IGNORE_LIVE_BUSY=1: not checking whether the live server is busy"; return 0; fi
    while why="$(live_busy_reason)"; do
        if [ "$waited" -ge 600 ]; then
            die "live server still busy after 10 minutes (${why}). Nothing was started. Run again when it is quiet (or IGNORE_LIVE_BUSY=1 if you know better)."
        fi
        log "live server busy: ${why}; waiting (${waited}s of 600s)"
        sleep 20; waited=$((waited + 20))
    done
    log "live server quiet (no deploy lock, no backup/PITR/WAL-archive unit running)"
}
# Informational only: a red monitor is not a reason to stop, but you should know before adding load.
live_monitor_note() {
    local last="${LIVE_DIR}/logs/monitor.log"
    if [ -r "$last" ]; then
        if tail -n 3 "$last" | grep -q "All checks passed"; then log "live monitor: last lines show 'All checks passed'"
        else warn "live monitor is NOT green in its last 3 lines (${last}); staging adds load, so check the live stack first"; fi
    else
        warn "cannot read ${last}; live monitor state unknown"
    fi
}
# Plain `docker build` needs the buildx CLI plugin for BuildKit and this host has none. `docker compose build` (what the
# live deploy.sh uses) brings its own builder client; docker-compose.build.yml holds the build-only definitions.
stg_build() { # $1 = service in docker-compose.build.yml (app | spa | frontend | dbtest | dbtest-psql | gates)
    APP_IMAGE_NAME="$APP_IMAGE_NAME" SPA_IMAGE_NAME="$SPA_IMAGE_NAME" FRONTEND_IMAGE_NAME="$FRONTEND_IMAGE_NAME" \
    TEST_IMAGE_NAME="$TEST_IMAGE_NAME" CANDIDATE_SHA="$CANDIDATE_SHA" DOCKER_BUILDKIT=1 \
        ionice -c3 nice -n 19 docker compose -p "$STG_PROJECT" --env-file /dev/null \
        -f "${STG_DIR}/${OPS_REL}/docker-compose.build.yml" build "$1"
}
# Age of the staging clamd's signature database (clamdscan --version prints "ClamAV <engine>/<db>/<build date>"); one line, never fails.
clamav_sig_age() {
    local line d t
    line="$(dc exec -T clamav clamdscan --version 2>/dev/null | head -n1 || true)"
    d="${line#*/}"; d="${d#*/}"
    t="$(date -u -d "$d" +%s 2>/dev/null)" || { echo "unreadable (${line:-no answer})"; return 0; }
    echo "$(( ($(date +%s) - t) / 3600 )) h old (built ${d}; the product refuses scans above 72 h)"
}
log_load() { log "load: $(cut -d' ' -f1-3 /proc/loadavg)   $(free -m | awk '/^Mem:/ {printf "mem used %s MB, available %s MB", $3, $7}')  [$1]"; }

# What the operator must add by hand. Printed only; this toolkit never changes iptables/ufw.
print_firewall_hint() {
    local peers="$1" p
    echo
    echo "  HOST FIREWALL (not touched by these scripts). NERYTH-INGRESS drops everything except 80/443 on the"
    echo "  public interface, so the staging port stays closed to the world until you add ONE rule per allowed IP."
    echo "  The chain runs in DOCKER-USER (after DNAT): --dport would see the CONTAINER port, so the rule matches the"
    echo "  ORIGINAL destination port via conntrack. The container itself listens on 8443, never on 80/443."
    echo "  Replace <IF> with the public interface used in 'iptables -S NERYTH-INGRESS' (the -i value):"
    for p in $(caddy_peers "$peers"); do
        case "$p" in *:*) continue ;; esac
        echo "    add    : iptables -I NERYTH-INGRESS 1 -i <IF> -p tcp -s ${p} -m conntrack --ctorigdstport ${STG_PORT} -j RETURN"
        echo "    remove : iptables -D NERYTH-INGRESS -i <IF> -p tcp -s ${p} -m conntrack --ctorigdstport ${STG_PORT} -j RETURN"
    done
    echo "  IPv6: no rule on purpose (ip6tables keeps DROP); staging is IPv4-only."
    echo "  Lifetime: neryth-docker-firewall flushes and rebuilds NERYTH-INGRESS ('-F') whenever it runs (boot or"
    echo "  'systemctl restart neryth-docker-firewall'), so the rule is gone after a reboot. neryth-host-baseline only"
    echo "  checks that the DOCKER-USER/FORWARD jumps exist, so the extra rule raises no daily-audit deviation."
}

# Chain counters + port mapping: the closest in-host evidence of what the firewall will do (a hairpin test proves nothing).
print_firewall_evidence() {
    log "published port mapping (docker compose port frontend 8443):"
    dc port frontend 8443 2>/dev/null | sed 's/^/    /' || true
    if command -v iptables >/dev/null 2>&1; then
        log "NERYTH-INGRESS counters (read-only):"
        { iptables -L NERYTH-INGRESS -n -v --line-numbers 2>/dev/null \
            || sudo -n iptables -L NERYTH-INGRESS -n -v --line-numbers 2>/dev/null \
            || echo "(cannot read iptables as $(id -un); run as root: iptables -L NERYTH-INGRESS -n -v --line-numbers)"; } | sed 's/^/    /'
    fi
}

# Prints a /24 inside 172.29.0.0/16 that overlaps no existing docker network.
pick_free_subnet() {
    python3 - <<'PY'
import ipaddress, subprocess, sys
used = []
ids = subprocess.run(["docker", "network", "ls", "-q"], capture_output=True, text=True, check=True).stdout.split()
if ids:
    out = subprocess.run(["docker", "network", "inspect", "--format", "{{range .IPAM.Config}}{{.Subnet}} {{end}}"] + ids,
                         capture_output=True, text=True, check=True).stdout.split()
    used = [ipaddress.ip_network(x, strict=False) for x in out if ":" not in x]
for third in [250] + list(range(251, 256)) + list(range(200, 250)):
    cand = ipaddress.ip_network("172.29.%d.0/24" % third)
    if not any(cand.overlaps(u) for u in used):
        print(cand)
        sys.exit(0)
sys.exit(1)
PY
}
