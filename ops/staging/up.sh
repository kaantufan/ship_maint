#!/usr/bin/env bash
# Build and start the isolated staging stack (compose project neryth-staging) next to the live one.
#
#   nohup bash /home/nerythdeploy/neryth-staging/ops/staging/up.sh ALLOW_IP=<YOUR_IP> >/dev/null 2>&1 &
#   (progress: tail -f /home/nerythdeploy/neryth-staging-logs/up-*.log)
#
# Options (KEY=value): ALLOW_IP=<ip[,ip...]> (required first time; kept in .env afterwards)
#                      REBUILD=1  rebuild images even if the tags exist     SKIP_SMOKE=1  skip the HTTP smoke test
# Idempotent: re-running keeps generated secrets and data, rebuilds nothing that exists, re-applies config.
# Never touches: the live compose project, ufw, iptables, DNS, Cloudflare, `docker builder prune`, `docker system prune`.
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"
ensure_deploy_user "$@"

ALLOW_IP_ARG="" REBUILD="${REBUILD:-0}" SKIP_SMOKE="${SKIP_SMOKE:-0}"
for arg in "$@"; do
    case "$arg" in
        ALLOW_IP=*) ALLOW_IP_ARG="${arg#ALLOW_IP=}" ;;
        REBUILD=*) REBUILD="${arg#REBUILD=}" ;;
        SKIP_SMOKE=*) SKIP_SMOKE="${arg#SKIP_SMOKE=}" ;;
        *) die "unknown argument: $arg" ;;
    esac
done
[ "$SCRIPT_DIR" = "${STG_DIR}/${OPS_REL}" ] || die "run this script from the staging clone (${STG_DIR}/${OPS_REL}), not from ${SCRIPT_DIR}"
init_log up
START_EPOCH="$(date +%s)"

# ------------------------------------------------------------------------------------------------
step "preflight (read-only host checks)"
for c in docker git openssl python3 curl awk sed grep diff nice ionice; do need_cmd "$c"; done
docker info >/dev/null 2>&1 || die "cannot talk to docker as $(id -un) (docker group?)"
docker compose version >/dev/null 2>&1 || die "docker compose v2 plugin missing"
[ "$STG_DIR" != "$LIVE_DIR" ] || die "STG_DIR equals LIVE_DIR; refusing"
[ -d "$LIVE_DIR" ] || warn "live directory ${LIVE_DIR} not found (only used for read-only comparisons)"
load1="$(cut -d' ' -f1 /proc/loadavg)"
mem_avail_mb="$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)"
disk_free_gb="$(df -BG --output=avail / | tail -n1 | tr -dc '0-9')"
log "load(1m)=${load1}  MemAvailable=${mem_avail_mb} MB  disk free=${disk_free_gb} GB"
awk -v l="$load1" 'BEGIN { exit !(l > 2.5) }' && die "load average ${load1} is high for a 4-core live host; try again when it is quiet"
[ "$mem_avail_mb" -ge 6500 ] || die "only ${mem_avail_mb} MB available; staging needs ~5 GB plus build headroom"
[ "$disk_free_gb" -ge 20 ] || die "only ${disk_free_gb} GB free; staging needs ~15 GB (images, build cache, volumes)"
# Base images must already be local: nothing in this toolkit pulls from a registry.
for img in node:22.13.0-alpine caddy:2.11.4-alpine; do
    docker image inspect "$img" >/dev/null 2>&1 || die "base image ${img} is not on this host; this toolkit never pulls images"
done
LIVE_BEFORE="${LOG_DIR}/live-before-$(date -u +%Y%m%dT%H%M%SZ).txt"
live_snapshot >"$LIVE_BEFORE"
chmod 600 "$LIVE_BEFORE"
log "live identity snapshot saved: ${LIVE_BEFORE} ($(wc -l <"$LIVE_BEFORE") lines)"

# ------------------------------------------------------------------------------------------------
step "source: staging clone ${STG_DIR}"
[ -d "${STG_DIR}/.git" ] || die "${STG_DIR} is not a git clone (see README 'First run')"
cd "$STG_DIR"
[ "$(git rev-parse --show-toplevel)" = "$STG_DIR" ] || die "unexpected git toplevel"
if [ "${UP_REEXEC:-0}" != "1" ]; then
    git fetch --quiet origin "$OPS_BRANCH"
    before="$(git rev-parse HEAD)"
    git merge --ff-only --quiet FETCH_HEAD || die "clone cannot fast-forward to origin/${OPS_BRANCH} (local changes?)"
    if [ "$before" != "$(git rev-parse HEAD)" ]; then
        log "clone updated ${before:0:12} -> $(git rev-parse --short=12 HEAD); restarting up.sh with the new scripts"
        UP_REEXEC=1 exec bash "${SCRIPT_DIR}/up.sh" "$@"
    fi
fi
git merge-base --is-ancestor "$CANDIDATE_SHA" HEAD || die "HEAD does not contain the release candidate ${CANDIDATE_SHA}"
extra="$(git diff --name-only "$CANDIDATE_SHA" HEAD | grep -v "^${OPS_REL}/" || true)"
[ -z "$extra" ] || die "HEAD differs from the candidate outside ${OPS_REL}/ (would build something else):"$'\n'"$extra"
[ -z "$(git status --porcelain)" ] || die "clone has uncommitted changes; refusing to build"
log "HEAD $(git rev-parse --short=12 HEAD) = candidate ${CANDIDATE_SHA:0:12} + ${OPS_REL}/ only; application code is byte-identical to the candidate"

# ------------------------------------------------------------------------------------------------
step "staging .env (generated on this host, mode 0600, never printed)"
umask 077
[ -f "$ENV_FILE" ] || : >"$ENV_FILE"
chmod 600 "$ENV_FILE"
if [ -n "$ALLOW_IP_ARG" ]; then
    IFS=',' read -ra _peers <<<"$ALLOW_IP_ARG"
    for p in "${_peers[@]}"; do valid_peer "$p" || die "ALLOW_IP entry is not an IP/CIDR: $p"; done
    env_set ALLOW_IP "$ALLOW_IP_ARG"
fi
ALLOW_IP_VALUE="$(env_get ALLOW_IP)"
[ -n "$ALLOW_IP_VALUE" ] || die "ALLOW_IP=<your public IP> is required on the first run"
env_set STG_SHA "$CANDIDATE_SHA"
env_set APP_IMAGE "$APP_IMAGE_NAME"
env_set FRONTEND_IMAGE "$FRONTEND_IMAGE_NAME"
env_set POSTGRES_DB neryth_staging
env_set POSTGRES_USER postgres
env_set APP_DB_USER neryth_app
for k in POSTGRES_PASSWORD APP_DB_PASSWORD REDIS_PASSWORD JWT_SECRET ADMIN_JWT_SECRET ADMIN_SESSION_HMAC_SECRET \
         SECRET_ENCRYPTION_KEY SIGNED_URL_SECRET SELF_REGISTRATION_HMAC_SECRET EMAIL_DELIVERY_CORRELATION_SECRET SMTP_PASS; do
    env_ensure_secret "$k" 32
done
# Existing images of the live stack (read-only inspect of the live containers' image IDs): guarantees no registry pull.
for pair in "db:DB_IMAGE" "redis:REDIS_IMAGE" "clamav:CLAMAV_IMAGE"; do
    svc="${pair%%:*}"; key="${pair##*:}"
    cid="$(docker ps -aq --filter "label=com.docker.compose.project=${LIVE_PROJECT}" --filter "label=com.docker.compose.service=${svc}" | head -n1)"
    [ -n "$cid" ] || die "live ${svc} container not found; cannot reuse its image"
    # Give the already-present image a staging-owned extra tag (same image ID, no pull, nothing copied) so compose
    # never has to resolve a bare image ID. `down.sh` removes only this extra tag; the live container keeps the image.
    tag="neryth-staging-${svc}:${SHA12}"
    docker tag "$(docker inspect --format '{{.Image}}' "$cid")" "$tag"
    env_set "$key" "$tag"
done
if [ -z "$(env_get STAGING_SUBNET)" ]; then
    subnet="$(pick_free_subnet)" || die "no free 172.29.x.0/24 subnet found"
    base="${subnet%.0/24}"
    env_set STAGING_SUBNET "$subnet"
    env_set STAGING_GATEWAY "${base}.1"
    env_set STAGING_FRONTEND_IP "${base}.10"
    env_set STAGING_TOOLS_IP "${base}.50"
fi
log "network ${STG_PROJECT}_net subnet $(env_get STAGING_SUBNET); allowed client IP(s): ${ALLOW_IP_VALUE}"
log "image refs: app=${APP_IMAGE_NAME} frontend=${FRONTEND_IMAGE_NAME}; db/redis/clamav reuse the live images (extra local tags)"

# ------------------------------------------------------------------------------------------------
step "Caddy allow-list + compose isolation audit (before anything is built or started)"
write_allow_file "$ALLOW_IP_VALUE"
warn_out="$(dc --profile tools config --quiet 2>&1 >/dev/null || true)"
if printf '%s' "$warn_out" | grep -qi 'not set\|variable'; then die "compose reports unset variables (names withheld): fix .env"; fi
compose_audit
if docker network inspect "${STG_PROJECT}_net" >/dev/null 2>&1; then log "network ${STG_PROJECT}_net exists (re-run)"; fi

# ------------------------------------------------------------------------------------------------
step "build images (sequential, low priority; BuildKit cache is shared with live but only ever added to)"
export DOCKER_BUILDKIT=1
build() { # name, tag, args...
    local name="$1" tag="$2"; shift 2
    if [ "$REBUILD" != "1" ] && docker image inspect "$tag" >/dev/null 2>&1; then log "image ${tag} exists, skipping ${name} (REBUILD=1 to force)"; return 0; fi
    log "building ${name} -> ${tag}"
    ionice -c3 nice -n 19 docker build --pull=false -t "$tag" "$@" "$STG_DIR"
}
build app "$APP_IMAGE_NAME" -f Dockerfile.backend --target production --build-arg "NERYTH_RELEASE_SHA=${CANDIDATE_SHA}"
build spa "$SPA_IMAGE_NAME" -f Dockerfile.frontend --target builder \
    --build-arg "NERYTH_RELEASE_SHA=${CANDIDATE_SHA}" --build-arg VITE_API_URL= --build-arg VITE_SOCKET_URL= --build-arg VITE_SENTRY_DSN= \
    --build-arg VITE_TURNSTILE_SITE_KEY=1x00000000000000000000AA --build-arg VITE_ENABLE_BRANDING=false \
    --build-arg VITE_ENABLE_CUSTOM_DOMAINS=false --build-arg VITE_AI_ENABLED=false
build frontend "$FRONTEND_IMAGE_NAME" -f "${OPS_REL}/Dockerfile.frontend.staging" --build-arg "SPA_IMAGE=${SPA_IMAGE_NAME}" --build-arg "NERYTH_RELEASE_SHA=${CANDIDATE_SHA}"
live_guard "$LIVE_BEFORE"

# ------------------------------------------------------------------------------------------------
step "database + redis + clamav + mailcatch"
dc up -d db redis mailcatch clamav
wait_healthy() { # service timeout_s
    local svc="$1" limit="$2" end cid st
    end=$(( $(date +%s) + limit ))
    while [ "$(date +%s)" -lt "$end" ]; do
        cid="$(dc ps -q "$svc" | head -n1)"
        st="$([ -n "$cid" ] && docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" || echo none)"
        [ "$st" = "healthy" ] && { log "${svc}: healthy"; return 0; }
        sleep 3
    done
    return 1
}
wait_healthy db 120 || die "db did not become healthy"
wait_healthy redis 60 || die "redis did not become healthy"
wait_healthy mailcatch 60 || die "mailcatch did not become healthy"

provision_roles() {
    APP_DB_USER="$(env_get APP_DB_USER)" APP_DB_PASSWORD="$(env_get APP_DB_PASSWORD)" \
        dc exec -T -e APP_DB_USER -e APP_DB_PASSWORD db \
        psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U "$(env_get POSTGRES_USER)" -d "$(env_get POSTGRES_DB)" \
        <"${SCRIPT_DIR}/sql/provision-roles.sql" >/dev/null
}
step "database roles, migrations (prisma migrate deploy with the candidate image), roles again"
provision_roles
log "roles provisioned (before migrations)"
dc run --rm --no-deps -T migrate 2>&1 | grep -Ev 'password|PASSWORD' | tail -n 25
provision_roles
log "grants re-applied after migrations"

step "test data (tenant 'staging', 2 facilities incl. maritime, 6 role users, equipment, work orders, checklists)"
dc run --rm --no-deps -T seed 2>&1 | grep -E '^\[seed\]' || die "seed produced no result line (see log)"

# ------------------------------------------------------------------------------------------------
step "start backend, worker, frontend"
dc up -d backend worker frontend
wait_healthy backend 240 || die "backend not healthy; inspect: docker compose -p ${STG_PROJECT} logs --tail 80 backend (secrets are not logged)"
wait_healthy frontend 120 || die "frontend (Caddy) not healthy; check ops/staging/Caddyfile.staging and generated/allow.caddy"
if wait_healthy worker 180; then :; else warn "worker not healthy yet (usually waiting for ClamAV's first signature download); login does not depend on it, uploads and e-mail do"; fi
wait_healthy clamav 240 || warn "clamav not healthy yet (first start downloads ~300 MB of signatures); re-check with status.sh"

# ------------------------------------------------------------------------------------------------
step "access gate check from this server (must be refused)"
gate_fail=0
for target in 127.0.0.1 "$(hostname -I | awk '{print $1}')"; do
    [ -n "$target" ] || continue
    code="$(curl -ks -o /dev/null -w '%{http_code}' --max-time 8 --resolve "${STG_HOST}:${STG_PORT}:${target}" "${STG_URL}/" 2>/dev/null || true)"
    if [ "$code" = "000" ] || [ -z "$code" ]; then
        log "peer ${target}: connection aborted by Caddy (expected)"
    else
        warn "peer ${target} received HTTP ${code}: the allow-list did NOT stop this source"
        gate_fail=1
    fi
done
if [ "$gate_fail" = "1" ]; then
    dc stop frontend
    die "ACCESS GATE FAILED; frontend stopped so nothing is exposed. Check generated/allow.caddy and the Caddyfile."
fi

if [ "$SKIP_SMOKE" != "1" ]; then
    step "HTTP smoke test from the in-stack tools container (allowed peer)"
    dc run --rm --no-deps -T browser /opt/staging/browse/smoke.mjs || warn "smoke test reported failures (details above); stack is up, investigate before testing"
fi

# ------------------------------------------------------------------------------------------------
step "final checks"
live_guard "$LIVE_BEFORE"
dc ps --format 'table {{.Service}}\t{{.State}}\t{{.Health}}\t{{.Ports}}'
log "memory (docker stats, one sample):"
docker stats --no-stream --format '    {{.Name}}: {{.MemUsage}}' $(dc ps -q) 2>/dev/null || true
live_health="$(docker inspect --format '{{.State.Health.Status}}' "$(docker ps -q --filter "label=com.docker.compose.project=${LIVE_PROJECT}" --filter 'label=com.docker.compose.service=backend' | head -n1)" 2>/dev/null || echo unknown)"
log "live backend health (docker): ${live_health}"
print_firewall_evidence

cat <<EOF

================ STAGING IS UP ($(( $(date +%s) - START_EPOCH )) s) ================
  URL            : ${STG_URL}   (name resolution on the client: --host-resolver-rules="MAP ${STG_HOST} <server public IP>")
  Allowed peers  : ${ALLOW_IP_VALUE}  (change: ops/staging/allow-ip.sh <ip[,ip]>)
  Test users     : ops/staging/test-users.json  (6 roles, stg-<role>@staging.neryth.test)
  Captured mail  : ops/staging/mail.sh list | show <n> | link <n>     or  ${STG_URL}/__stg_mail/list
  Browser tests  : ops/staging/browse.sh flows.mjs   (runs inside the stack, text output)
  Status / stop  : ops/staging/status.sh   |   ops/staging/down.sh
  Log            : ${LOGFILE}
EOF
print_firewall_hint "$ALLOW_IP_VALUE"
