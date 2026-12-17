#!/usr/bin/env bash
# Shared helpers for the staging scripts. Sourced, never executed. Defines functions and constants only.
# Rules every script follows: never print a secret, never touch the live compose project (neryth),
# never touch ufw/iptables, never pull an image, never run `docker builder prune` or `docker system prune`.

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
# The release candidate (feat/paket-fiyat). up.sh refuses to build anything that does not contain it.
CANDIDATE_SHA="7ee7435eeccf6f0263e6e09887dfd2c88e0ca31f"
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
        exec runuser -u "$STG_USER" -- env "STG_DIR=$STG_DIR" bash "$0" "$@"
    fi
    die "run as ${STG_USER} (or root, which drops to ${STG_USER}); current user: $(id -un)"
}

# Output goes to the terminal and to a 0600 log; survives `nohup`. Secrets are never printed, so the log is safe.
init_log() {
    umask 077
    mkdir -p "$LOG_DIR"
    chmod 700 "$LOG_DIR"
    LOGFILE="${LOG_DIR}/$1-$(date -u +%Y%m%dT%H%M%SZ).log"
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
    docker volume ls -q | grep -E '^neryth_' | sort | while read -r v; do docker volume inspect --format 'volume {{.Name}} {{.CreatedAt}}' "$v"; done || true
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
valid_peer() { # IPv4/IPv6 address or CIDR; deliberately strict, no hostnames
    [[ "$1" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}(/[0-9]{1,2})?$ ]] || [[ "$1" =~ ^[0-9a-fA-F:]+(/[0-9]{1,3})?$ ]]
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
    mv "$tmp" "$f"
}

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
