#!/usr/bin/env bash
# Remove the whole staging stack: containers, volumes (all data), network, staging-named images, and the clone.
#   bash /home/nerythdeploy/neryth-staging/ops/staging/down.sh            (KEEP_CLONE=1 keeps the clone and .env)
# Every removal is selected by the neryth-staging name/label and re-checked against that prefix; the live stack is
# compared before/after. Does NOT touch ufw/iptables (it prints the rule to delete) and does NOT run any prune:
# the BuildKit cache left by the staging build stays (docker builder prune could also delete live rollback cache).
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"
ensure_deploy_user "$@"
KEEP_CLONE="${KEEP_CLONE:-0}"
for arg in "$@"; do case "$arg" in KEEP_CLONE=*) KEEP_CLONE="${arg#KEEP_CLONE=}" ;; *) die "unknown argument: $arg" ;; esac; done
init_log down
need_cmd docker
ALLOW_IP_VALUE="$(env_get ALLOW_IP)"

step "live identity snapshot (before)"
BEFORE="$(mktemp)"
live_snapshot >"$BEFORE"

step "containers (label com.docker.compose.project=${STG_PROJECT})"
mapfile -t cids < <(docker ps -aq --filter "label=com.docker.compose.project=${STG_PROJECT}")
for cid in "${cids[@]}"; do
    name="$(docker inspect --format '{{.Name}}' "$cid" | sed 's#^/##')"
    [[ "$name" == ${STG_PROJECT}-* ]] || die "refusing to remove container ${name}: name does not start with ${STG_PROJECT}-"
    docker rm -f -v "$cid" >/dev/null && log "removed container ${name}"
done

step "network"
if docker network inspect "${STG_PROJECT}_net" >/dev/null 2>&1; then docker network rm "${STG_PROJECT}_net" >/dev/null && log "removed network ${STG_PROJECT}_net"; fi

step "volumes (staging data is deleted)"
while read -r v; do
    [[ "$v" == ${STG_PROJECT}_* ]] || continue
    docker volume rm "$v" >/dev/null </dev/null && log "removed volume ${v}"
done < <(docker volume ls -q)

step "images (neryth-staging-* tags only; the db/redis/clamav tags are extra names on images the live stack uses, so only the name goes)"
while read -r img; do
    [[ "$img" == neryth-staging-* ]] || continue
    docker image rm "$img" >/dev/null </dev/null && log "removed image ${img}" || warn "could not remove image ${img} (in use?); remove it by hand later: docker image rm ${img}"
done < <(docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -E '^neryth-staging-(app|frontend|spa|test|db|redis|clamav):' || true)

step "verify nothing staging-named is left, and live is untouched"
left="$( { docker ps -a --format '{{.Names}}' | grep -E "^${STG_PROJECT}-" || true
           docker volume ls -q | grep -E "^${STG_PROJECT}_" || true
           docker network ls --format '{{.Name}}' | grep -E "^${STG_PROJECT}_" || true; } )"
[ -z "$left" ] || die "leftovers: ${left}"
log "no staging containers, volumes or networks remain"
live_guard "$BEFORE"
rm -f "$BEFORE"

if [ "$KEEP_CLONE" = "1" ]; then
    log "clone kept (KEEP_CLONE=1): ${STG_DIR}"
else
    step "remove clone ${STG_DIR} (contains .env with staging-only secrets)"
    cd /
    [ "$STG_DIR" = "${STG_HOME}/neryth-staging" ] || die "unexpected STG_DIR=${STG_DIR}; not deleting"
    rm -rf --one-file-system "$STG_DIR"
    log "removed ${STG_DIR}"
fi
log "logs are kept in ${LOG_DIR} (no secrets inside)"
if [ -n "$ALLOW_IP_VALUE" ]; then
    echo; echo "  If the firewall rule was added, remove it by hand (this script never touched it):"
    print_firewall_hint "$ALLOW_IP_VALUE" | grep 'remove :'
fi
echo; echo "  Reminder: staging DNS/Cloudflare changes (if any were made later) are not part of this stack."
