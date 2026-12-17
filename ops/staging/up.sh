#!/usr/bin/env bash
# Build and start the isolated staging stack (compose project neryth-staging) next to the live one.
#
#   nohup bash /home/nerythdeploy/neryth-staging/ops/staging/up.sh ALLOW_IP=<YOUR_IP> >/dev/null 2>&1 &
#   (progress: tail -f /home/nerythdeploy/neryth-staging-logs/up-*.log)
#
# Options (KEY=value): ALLOW_IP=<ip[,ip...]> (required first time; kept in .env afterwards; single addresses only)
#                      REBUILD=1  rebuild images even if the tags exist     SKIP_SMOKE=1  skip the HTTP smoke test
#                      IGNORE_LIVE_BUSY=1  do not wait for live deploy / backup / PITR / WAL-archive jobs (default: wait up to 10 min)
# Builds the combined candidate EXPECTED_CANDIDATE (lib.sh; release/aday-1217) and refuses any other source tree.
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
        IGNORE_LIVE_BUSY=*) IGNORE_LIVE_BUSY="${arg#IGNORE_LIVE_BUSY=}" ;;
        ALLOW_IP=*) ALLOW_IP_ARG="${arg#ALLOW_IP=}" ;;
        REBUILD=*) REBUILD="${arg#REBUILD=}" ;;
        SKIP_SMOKE=*) SKIP_SMOKE="${arg#SKIP_SMOKE=}" ;;
        *) die "unknown argument: $arg" ;;
    esac
done
[ "$SCRIPT_DIR" = "${STG_DIR}/${OPS_REL}" ] || die "run this script from the staging clone (${STG_DIR}/${OPS_REL}), not from ${SCRIPT_DIR}"
init_log up
wait_live_quiet
live_monitor_note
START_EPOCH="$(date +%s)"

# ------------------------------------------------------------------------------------------------
step "preflight (read-only host checks)"
for c in docker git openssl python3 curl awk sed grep diff nice ionice free; do need_cmd "$c"; done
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
# Base images: this host runs the containerd image store and the live deploy.sh prunes the build cache, so
# `docker images` lists node/caddy but their content is not local ("No such image" on inspect). Every build here,
# like every live deploy, lets BuildKit fetch the base layers from the registry. That is only acceptable because
# each FROM is pinned by digest: refuse to build if any Dockerfile used below has an unpinned registry base.
for df in Dockerfile.backend Dockerfile.frontend "${OPS_REL}/Dockerfile.frontend.staging"; do
    unpinned="$(grep -E '^FROM[[:space:]]' "${STG_DIR}/${df}" | grep -v -E '@sha256:[0-9a-f]{64}' | grep -v -E '^FROM[[:space:]]+\$\{' || true)"
    [ -z "$unpinned" ] || die "${df} has a base image that is not pinned by digest: ${unpinned}"
done
log "base images are digest-pinned; BuildKit will fetch missing layers by digest (same as the live deploy build)"
log_load "preflight"
LIVE_BEFORE="${LOG_DIR}/live-before-$(date -u +%Y%m%dT%H%M%SZ).txt"
live_snapshot >"$LIVE_BEFORE"
chmod 600 "$LIVE_BEFORE"
log "live identity snapshot saved: ${LIVE_BEFORE} ($(wc -l <"$LIVE_BEFORE") lines)"

# ------------------------------------------------------------------------------------------------
step "source: staging clone ${STG_DIR}"
umask 022 # git checkouts must stay world-readable: the containers run as uid 1000 and bind-mount ops/staging/*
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
git cat-file -e "${CANDIDATE_SHA}^{commit}" 2>/dev/null || die "expected candidate ${CANDIDATE_SHA} is not in this clone (git fetch origin?); refusing to build an unknown tree"
git merge-base --is-ancestor "$CANDIDATE_SHA" HEAD || die "HEAD $(git rev-parse --short=12 HEAD) does not contain the expected candidate ${CANDIDATE_SHA}; refusing to build"
extra="$(git diff --name-only --no-renames "$CANDIDATE_SHA" HEAD | grep -v "^${OPS_REL}/" || true)"
[ -z "$extra" ] || die "HEAD differs from the candidate outside ${OPS_REL}/ (would build something else):"$'\n'"$extra"
[ -z "$(git status --porcelain)" ] || die "clone has uncommitted changes; refusing to build"
log "SOURCE TREE BUILT: HEAD $(git rev-parse HEAD)  (tree $(git rev-parse 'HEAD^{tree}' | cut -c1-12))"
log "expected candidate : ${CANDIDATE_SHA} (is an ancestor of HEAD; HEAD differs from it only under ${OPS_REL}/, so application code is byte-identical)"

# ------------------------------------------------------------------------------------------------
step "staging .env (generated on this host, mode 0600, never printed)"
(umask 077; [ -f "$ENV_FILE" ] || : >"$ENV_FILE")
chmod 600 "$ENV_FILE"
if [ -n "$ALLOW_IP_ARG" ]; then
    bad_peer="$(valid_peer_list "$ALLOW_IP_ARG")" || die "ALLOW_IP is not a list of single IP addresses (offending entry: ${bad_peer}); no /0 or wide ranges, no hostnames, no whitespace"
    env_set ALLOW_IP "$ALLOW_IP_ARG"
fi
ALLOW_IP_VALUE="$(env_get ALLOW_IP)"
[ -n "$ALLOW_IP_VALUE" ] || die "ALLOW_IP=<your public IP> is required on the first run"
bad_peer="$(valid_peer_list "$ALLOW_IP_VALUE")" || die "stored ALLOW_IP is invalid (offending entry: ${bad_peer}); run allow-ip.sh with a valid single IP"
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
step "build images (sequential; BuildKit cache is shared with live but only ever added to)"
# HONEST NOTE: nice/ionice below only lower the priority of the `docker compose build` CLI process. The build itself runs inside
# dockerd/BuildKit, which is NOT throttled by them, and the builds share CPU and disk with the live stack. What limits the
# impact is: builds run one after the other (no parallel stages from us), load is printed before and after, and the live
# monitor is checked first. Goal: do not turn the live monitor red. Watch `uptime` / the live monitor while this step runs.
log_load "before builds"
build() { # service in docker-compose.build.yml, tag
    local name="$1" tag="$2"
    if [ "$REBUILD" != "1" ] && docker image inspect "$tag" >/dev/null 2>&1; then log "image ${tag} exists, skipping ${name} (REBUILD=1 to force)"; return 0; fi
    log "building ${name} -> ${tag}"
    stg_build "$name"
    docker image inspect "$tag" >/dev/null 2>&1 || die "build of ${name} finished but image ${tag} is not there"
}
build app "$APP_IMAGE_NAME"
build spa "$SPA_IMAGE_NAME"
build frontend "$FRONTEND_IMAGE_NAME"
log_load "after builds"
live_guard "$LIVE_BEFORE"

# ------------------------------------------------------------------------------------------------
step "database + redis + clamav + mailcatch"
dc up -d db redis mailcatch
# Staging has no internet, so freshclam cannot refresh the signatures and the product then refuses every scan as
# SCANNER_SIGNATURE_STALE (downloads answer 423). Take the live clamav's database with a read-only `docker cp`.
seed_clamav_signatures() {
    local live_cid tmp
    live_cid="$(docker ps -q --filter "label=com.docker.compose.project=${LIVE_PROJECT}" --filter 'label=com.docker.compose.service=clamav' | head -n1)"
    [ -n "$live_cid" ] || { warn "live clamav container not found; staging scans will fail as SCANNER_SIGNATURE_STALE"; return 0; }
    tmp="$(mktemp -d "${STG_HOME}/clamav-sig.XXXXXX")"
    if ! docker cp "${live_cid}:/var/lib/clamav/." "$tmp"; then
        rm -rf "$tmp"; warn "docker cp from the live clamav failed; staging scans will fail as SCANNER_SIGNATURE_STALE"; return 0
    fi
    rm -rf "$tmp"/tmp.* "$tmp"/*.tmp # a freshclam update in flight on the live side leaves temporary files
    dc stop clamav >/dev/null 2>&1 || true
    dc create clamav >/dev/null # creates the named volume with the compose labels
    docker run --rm --network none --user 0 --entrypoint sh -v "${STG_PROJECT}_clamav_db:/dst" -v "${tmp}:/src:ro" "$(env_get CLAMAV_IMAGE)" \
        -c 'cp -a /src/. /dst/ && chown -R 1000:1000 /dst' || warn "could not fill the staging clamav volume"
    rm -rf "$tmp"
    log "clamav signatures copied from the live container (read-only docker cp) into ${STG_PROJECT}_clamav_db"
}
seed_clamav_signatures
dc up -d clamav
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
dc run --rm --no-deps -T migrate 2>&1 | grep -Ev 'password|PASSWORD|DETAIL|Key \(' | tail -n 25
provision_roles
log "grants re-applied after migrations"

step "test data (tenant 'staging', 2 facilities incl. maritime, 6 role users, equipment, work orders, checklists)"
dc run --rm --no-deps -T seed 2>&1 | grep -E '^\[seed\]' || die "seed produced no result line (see log)"

# ------------------------------------------------------------------------------------------------
step "start backend + frontend, then worker (the worker waits for ClamAV, which may need minutes on a first start)"
dc up -d backend frontend
wait_healthy backend 240 || die "backend not healthy; inspect: docker compose -p ${STG_PROJECT} logs --tail 80 backend (secrets are not logged)"
wait_healthy frontend 120 || die "frontend (Caddy) not healthy; check ops/staging/Caddyfile.staging and generated/allow.caddy"
if wait_healthy clamav 420; then
    age="$(clamav_sig_age)"; log "clamav signatures: ${age}"
    case "${age%% *}" in ''|*[!0-9]*) ;; *) [ "${age%% *}" -le 72 ] || warn "the copied signatures are older than the product's 72 h limit: the LIVE clamav database is stale too (real finding for live); scans stay SCANNER_SIGNATURE_STALE" ;; esac
    dc up -d worker || warn "worker did not start; retry later: docker compose -p ${STG_PROJECT} -f ${COMPOSE_REL} --env-file .env up -d worker"
    wait_healthy worker 180 || warn "worker not healthy yet; login does not depend on it, uploads and queued e-mail do"
else
    warn "clamav not healthy after 7 min (first start downloads ~300 MB of signatures); worker NOT started. Login/UI work; uploads/e-mail queue need the worker: start it later with 'dc up -d worker' once status.sh shows clamav healthy"
fi

# ------------------------------------------------------------------------------------------------
step "access gate: (a) Caddy answers TLS on ${STG_PORT}, (b) a non-allowed source is refused, (c) an allowed source gets 200"
# (a)+(b): from this server. Source address here is the host/bridge gateway, which is not on the allow-list, so Caddy must
# complete the TLS handshake (time_appconnect > 0) and then abort the request (HTTP code 000, no response at all).
FIRST_ALLOWED="$(printf '%s' "$ALLOW_IP_VALUE" | cut -d, -f1)"
gate_fail=0
for target in 127.0.0.1 "$(hostname -I | awk '{print $1}')"; do
    [ -n "$target" ] || continue
    for xff in "" "$FIRST_ALLOWED"; do
        out="$(curl -ks -o /dev/null -w '%{time_appconnect} %{http_code}' --max-time 8 --resolve "${STG_HOST}:${STG_PORT}:${target}" \
            ${xff:+-H "X-Forwarded-For: ${xff}"} "${STG_URL}/" 2>/dev/null || true)"
        tconn="${out%% *}"; code="${out##* }"
        label="${target}${xff:+ with X-Forwarded-For=<allowed ip>}"
        if ! awk -v t="${tconn:-0}" 'BEGIN { exit !(t + 0 > 0) }'; then
            die "(a) FAILED for ${label}: no TLS handshake on ${STG_PORT} (curl reported '${out}'). Caddy is not listening or the port mapping is wrong: docker compose ps / ports; nothing is exposed."
        fi
        if [ "$code" = "000" ]; then
            log "(a) handshake ok (${tconn}s), (b) refused as expected: ${label}"
        else
            warn "(b) FAILED: ${label} received HTTP ${code} after the handshake: the allow-list did NOT stop this source"
            gate_fail=1
        fi
    done
done
if [ "$gate_fail" = "1" ]; then
    dc stop frontend
    die "ACCESS GATE FAILED; frontend stopped so nothing is exposed. Check generated/allow.caddy and the Caddyfile."
fi
# (c): from the in-stack tools container (its fixed IP is always allowed). Failing here means the stack is up but unusable, so it is fatal.
if gate_c="$(dc run --rm --no-deps -T browser -e "fetch(process.env.STG_URL + '/').then(r => { console.log('HTTP ' + r.status); process.exit(r.status === 200 ? 0 : 1); }).catch(e => { console.log('ERR ' + ((e.cause && e.cause.code) || e.message)); process.exit(2); })" 2>&1)"; then
    log "(c) allowed source (tools container $(env_get STAGING_TOOLS_IP)) got: $(printf '%s' "$gate_c" | tail -n1)"
else
    die "(c) FAILED: the allowed in-stack source did not get HTTP 200 (result: $(printf '%s' "$gate_c" | tail -n1)). Caddy refuses the allow-list itself or the app is down. Look at: docker compose -p ${STG_PROJECT} logs --tail 40 frontend backend. Stack left running for inspection."
fi

if [ "$SKIP_SMOKE" != "1" ]; then
    step "HTTP smoke test from the in-stack tools container (allowed peer)"
    dc run --rm --no-deps -T browser /opt/staging/browse/smoke.mjs || warn "smoke test reported failures (details above); stack is up, investigate before testing"
fi

# ------------------------------------------------------------------------------------------------
step "final checks"
live_guard "$LIVE_BEFORE"
log_load "end of up.sh"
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
