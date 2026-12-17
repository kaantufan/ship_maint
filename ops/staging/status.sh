#!/usr/bin/env bash
# Read-only overview: staging containers, live containers, memory, host load, live health.
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"
ensure_deploy_user "$@"
need_cmd docker

echo "== host =="
echo "  load: $(cut -d' ' -f1-3 /proc/loadavg)   $(awk '/MemTotal/ {t=$2} /MemAvailable/ {a=$2} END {printf "mem available %d MB of %d MB", a/1024, t/1024}' /proc/meminfo)   disk free: $(df -h --output=avail / | tail -n1 | tr -d ' ')"

echo "== staging (${STG_PROJECT}) =="
docker ps -a --filter "label=com.docker.compose.project=${STG_PROJECT}" \
    --format '  {{.Names}}\t{{.State}}\t{{.Status}}\t{{.Ports}}' | column -t -s $'\t' || true
if [ -f "$ENV_FILE" ]; then
    echo "  allowed peers: $(env_get ALLOW_IP)   candidate: ${CANDIDATE_SHA:0:12}   captured mails: $(dc exec -T mailcatch sh -c 'ls /mail/*.eml 2>/dev/null | wc -l' 2>/dev/null || echo '?')"
fi

if [ -f "$ENV_FILE" ]; then echo "  clamav signatures: $(clamav_sig_age)"; fi

echo "== live (${LIVE_PROJECT}) =="
docker ps -a --filter "label=com.docker.compose.project=${LIVE_PROJECT}" \
    --format '  {{.Names}}\t{{.State}}\t{{.Status}}' | column -t -s $'\t'
live_backend="$(docker ps -q --filter "label=com.docker.compose.project=${LIVE_PROJECT}" --filter 'label=com.docker.compose.service=backend' | head -n1)"
if [ -n "$live_backend" ]; then
    echo "  live backend health (docker): $(docker inspect --format '{{.State.Health.Status}}' "$live_backend")"
    # One read-only request to the live backend's own liveness endpoint; changes nothing.
    echo "  live /api/health/live: $(docker exec "$live_backend" wget -q -O - --timeout=5 http://localhost:3001/api/health/live 2>/dev/null | head -c 160 || echo 'no answer')"
fi

echo "== memory (one sample) =="
docker stats --no-stream --format '  {{.Name}}\t{{.MemUsage}}\t{{.MemPerc}}\t{{.CPUPerc}}' | column -t -s $'\t'
echo "== staging image/volume sizes =="
docker image ls --format '  {{.Repository}}:{{.Tag}}\t{{.Size}}' | grep -E 'neryth-staging-' | column -t -s $'\t' || true
