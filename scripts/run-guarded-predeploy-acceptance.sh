#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXPECTED_SHA="${NERYTH_RELEASE_EXPECTED_SHA:-}"
SUITE="${NERYTH_RELEASE_SUITE:-}"
LOAD_PROFILE="${NERYTH_RELEASE_LOAD_PROFILE:-}"
ACTIVE_LOAD_PROFILE="none"
TERM_GRACE_SECONDS=5

[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "Guarded release launcher requires an internal full SHA." >&2; exit 2; }
case "$SUITE" in focused|full|isolation|ai-rag|all) ;; *) echo "Guarded release launcher received an invalid suite." >&2; exit 2 ;; esac
case "$LOAD_PROFILE" in none|release-100vu) ;; *) echo "Guarded release launcher received an invalid load profile." >&2; exit 2 ;; esac

INITIAL_SHA="$(git -C "$ROOT_DIR" rev-parse HEAD)"
INITIAL_STATUS="$(git -C "$ROOT_DIR" status --porcelain --untracked-files=all)"
[[ "$INITIAL_SHA" == "$EXPECTED_SHA" && -z "$INITIAL_STATUS" ]] || {
  echo "Guarded release launcher requires the exact clean commit." >&2
  exit 2
}

RUN_DIR=""
early_cleanup() {
  local original_exit=$?
  trap - EXIT INT TERM
  [[ -z "$RUN_DIR" ]] || rm -rf "$RUN_DIR"
  exit "$original_exit"
}

umask 077
RUN_DIR="$(mktemp -d "${TMPDIR:-/tmp}/neryth-release-rehearsal.XXXXXX")"
trap early_cleanup EXIT
trap 'exit 130' INT TERM
chmod 700 "$RUN_DIR"
RUN_DIR_REAL="$(cd "$RUN_DIR" && pwd -P)"
case "$RUN_DIR_REAL" in "$ROOT_DIR"|"$ROOT_DIR"/*) echo "Release run directory must be repository-external." >&2; exit 2 ;; esac
RUN_DIR_MODE=""
if ! RUN_DIR_MODE="$(stat -c '%a' "$RUN_DIR" 2>/dev/null)"; then
  RUN_DIR_MODE="$(stat -f '%Lp' "$RUN_DIR" 2>/dev/null)" || {
    echo "Unable to verify release run directory mode." >&2
    exit 2
  }
fi
if [[ "$RUN_DIR_MODE" != 700 ]]; then
  echo "Release run directory is not mode 0700." >&2
  exit 2
fi

BOOTSTRAP_PATH="$RUN_DIR/runtime-bootstrap.json"
MANIFEST_PATH="$RUN_DIR/audit-launch.json"
FIXTURE_MANIFEST_PATH="$RUN_DIR/fixture-manifest.json"
PRELOAD_CONTROL_PATH="$RUN_DIR/loopback-preload-control.json"
BACKEND_LOG="$RUN_DIR/backend.log"
SIDECAR_LOG="$RUN_DIR/sidecar.log"
VITE_ENV_DIR="$RUN_DIR/vite-env"
LOAD_SENTINEL_PATH="$RUN_DIR/release-load-sentinel"
LOAD_IDENTITIES_PATH="$RUN_DIR/release-load-identities.json"
LOAD_RESULT_PATH="$RUN_DIR/release-load-result.json"
PASSWORD_RESET_RECORD_PATH="$RUN_DIR/password-reset-db.json"
POSTGRES_ID=""
POSTGRES_NAME=""
POSTGRES_VOLUME=""
REDIS_ID=""
REDIS_NAME=""
REDIS_VOLUME=""
BOOTSTRAP_LABEL=""
POSTGRES_PORT=""
REDIS_PORT=""
POSTGRES_USER=""
POSTGRES_PASSWORD=""
POSTGRES_DATABASE=""
BACKEND_PORT=""
SIDECAR_PORT=""
BACKEND_PID=""
BACKEND_PID_MARKER=""
BACKEND_LAUNCH_PID=""
BACKEND_LAUNCH_PID_MARKER=""
SIDECAR_PID=""
SIDECAR_PID_MARKER=""
SIDECAR_LAUNCH_PID=""
SIDECAR_LAUNCH_PID_MARKER=""
ACTIVE_TEST_PID=""
ACTIVE_TEST_PID_MARKER=""
ACTIVE_TEST_OWNER=""
FIXTURE_CREATED=0
CLEANUP_RUNNING=0
PASSWORD_RESET_CLEANUP_REQUIRED=0
PASSWORD_RESET_ZERO_RECEIPT="not-run"
RELEASE_TEST_CONTROL="${NERYTH_RELEASE_TEST_CONTROL:-}"

AUDIT_USER_PASSWORD="$(openssl rand -hex 24)"
AUDIT_RUN_ID="$(date -u +%Y%m%d%H%M%S)-$(openssl rand -hex 4)"
AUDIT_COMPANY_ID="codex-audit-${AUDIT_RUN_ID}"
AUDIT_EMAIL_SUFFIX="$AUDIT_RUN_ID"
AUDIT_RUN_NONCE="$(openssl rand -hex 32)"
JWT_SECRET="$(openssl rand -hex 32)"
ADMIN_JWT_SECRET="$(openssl rand -hex 32)"
ADMIN_SESSION_HMAC_SECRET="$(openssl rand -hex 32)"
TURNSTILE_SECRET_KEY="$(openssl rand -hex 32)"
TURNSTILE_USER_TOKEN="$(openssl rand -hex 32)"
TURNSTILE_SITE_KEY="local-$(openssl rand -hex 16)"
REHEARSAL_S3_ACCESS_KEY_ID="local-$(openssl rand -hex 16)"
REHEARSAL_S3_SECRET_ACCESS_KEY="$(openssl rand -hex 32)"
REHEARSAL_SIGNED_URL_SECRET="$(openssl rand -hex 32)"
REHEARSAL_SECRET_ENCRYPTION_KEY="$(openssl rand -hex 32)"
REHEARSAL_EMAIL_DELIVERY_CORRELATION_SECRET="$(openssl rand -hex 32)"
REHEARSAL_SMTP_PASS="$(openssl rand -hex 32)"
PRELOAD_RUN_SENTINEL="$(openssl rand -hex 32)"
PASSWORD_RESET_PASSWORD="$(openssl rand -hex 32)"
PASSWORD_RESET_SENTINEL="$(openssl rand -hex 32)"
RELEASE_LOAD_SENTINEL_HASH=""
RELEASE_LOAD_IDENTITIES_HASH=""
RELEASE_LOAD_DIST_DIGEST=""
RELEASE_LOAD_HOST_OS=""
RELEASE_LOAD_HOST_ARCH=""
RELEASE_LOAD_HOST_CPUS=""
RELEASE_LOAD_HOST_MEMORY_BYTES=""

random_loopback_port() {
  env -i PATH="$PATH" HOME="${HOME:-}" node -e 'const n=require("node:net");const s=n.createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'
}

is_process_descendant() {
  local current="$1"
  local ancestor="$2"
  local parent=""
  while [[ "$current" =~ ^[0-9]+$ && "$current" -gt 1 ]]; do
    [[ "$current" == "$ancestor" ]] && return 0
    parent="$(ps -o ppid= -p "$current" 2>/dev/null | tr -d ' ')"
    [[ "$parent" =~ ^[0-9]+$ ]] || return 1
    current="$parent"
  done
  return 1
}

pid_marker() {
  local identity=""
  identity="$(ps -p "$1" -o lstart= -o command= 2>/dev/null | awk '{$1=$1;print}')" || return 1
  [[ -n "$identity" ]] || return 1
  printf '%s' "$identity" | openssl dgst -sha256 | awk '{print $NF}'
}

pid_matches_marker() {
  local pid="$1"
  local marker="$2"
  [[ -n "$pid" && -n "$marker" && "$(pid_marker "$pid")" == "$marker" ]]
}

wait_for_pid_marker() {
  local pid="$1"
  local expected_command="$2"
  local command=""
  local candidate_marker=""
  for _ in $(seq 1 100); do
    process_is_alive "$pid" || return 1
    command="$(ps -o command= -p "$pid" 2>/dev/null)"
    if [[ "$command" == *"$expected_command"* ]]; then
      candidate_marker="$(pid_marker "$pid")" || return 1
      sleep 0.05
      if [[ "$candidate_marker" == "$(pid_marker "$pid")" ]]; then
        printf '%s\n' "$candidate_marker"
        return
      fi
    fi
    sleep 0.02
  done
  return 1
}

process_is_alive() {
  local pid="$1"
  kill -0 "$pid" 2>/dev/null || return 1
  [[ "$(ps -o stat= -p "$pid" 2>/dev/null | tr -d ' ')" != Z* ]]
}

listener_pid() {
  lsof -nP -iTCP@127.0.0.1:"$1" -sTCP:LISTEN -t 2>/dev/null | sort -u
}

terminate_attested_pid() {
  local pid="$1"
  local marker="$2"
  local port="$3"
  [[ -n "$pid" ]] || return 0
  process_is_alive "$pid" || return 0
  local owned_listener
  owned_listener="$(listener_pid "$port" || true)"
  if [[ "$owned_listener" != "$pid" ]] || ! pid_matches_marker "$pid" "$marker"; then
    echo "Refusing to signal an unattested process on owned port $port." >&2
    return 1
  fi
  kill -TERM "$pid" 2>/dev/null || return 1
  local deadline=$((SECONDS + TERM_GRACE_SECONDS))
  while process_is_alive "$pid" && (( SECONDS < deadline )); do sleep 0.1; done
  if process_is_alive "$pid"; then
    if ! pid_matches_marker "$pid" "$marker"; then
      echo "PID identity changed during bounded shutdown; refusing KILL." >&2
      return 1
    fi
    kill -KILL "$pid" 2>/dev/null || return 1
  fi
  for _ in $(seq 1 50); do
    process_is_alive "$pid" || return 0
    sleep 0.1
  done
  return 1
}

terminate_recorded_pid() {
  local pid="$1"
  local marker="$2"
  local actual_marker=""
  [[ -n "$pid" ]] || return 0
  process_is_alive "$pid" || return 0
  if ! pid_matches_marker "$pid" "$marker"; then
    actual_marker="$(pid_marker "$pid" 2>/dev/null || true)"
    printf 'Refusing to signal a recorded PID whose identity changed (pid=%s expected=%s actual=%s).\n' "$pid" "$marker" "$actual_marker" >&2
    return 1
  fi
  kill -TERM "$pid" 2>/dev/null || return 1
  local deadline=$((SECONDS + TERM_GRACE_SECONDS))
  while process_is_alive "$pid" && (( SECONDS < deadline )); do sleep 0.1; done
  if process_is_alive "$pid"; then
    pid_matches_marker "$pid" "$marker" || return 1
    kill -KILL "$pid" 2>/dev/null || return 1
  fi
  for _ in $(seq 1 50); do
    process_is_alive "$pid" || return 0
    sleep 0.1
  done
  return 1
}

terminate_recorded_tree() {
  local root_pid="$1"
  local root_marker="$2"
  [[ -n "$root_pid" ]] || return 0
  local descendants=""
  local candidate marker
  while IFS= read -r candidate; do
    candidate="$(echo "$candidate" | tr -d ' ')"
    [[ "$candidate" =~ ^[0-9]+$ && "$candidate" != "$root_pid" ]] || continue
    is_process_descendant "$candidate" "$root_pid" || continue
    marker="$(pid_marker "$candidate")"
    [[ -n "$marker" ]] || return 1
    descendants+="${candidate}"$'\t'"${marker}"$'\n'
  done < <(ps -axo pid=)
  terminate_recorded_pid "$root_pid" "$root_marker" || return 1
  while IFS=$'\t' read -r candidate marker; do
    [[ -n "$candidate" ]] || continue
    terminate_recorded_pid "$candidate" "$marker" || return 1
  done <<<"$descendants"
}

reap_recorded_pid() {
  local pid="$1"
  [[ -n "$pid" ]] || return 0
  process_is_alive "$pid" && return 1
  wait "$pid" 2>/dev/null || true
}

recover_bootstrap_ownership() {
  [[ -s "$BOOTSTRAP_PATH" ]] || return 0
  local recovered=""
  recovered="$(env -i PATH="$PATH" HOME="${HOME:-}" node "$ROOT_DIR/scripts/guarded-runtime-bootstrap.cjs" recover "$BOOTSTRAP_PATH")" || return 1
  local recovered_postgres_id recovered_postgres_name recovered_postgres_port recovered_postgres_user
  local recovered_postgres_password recovered_postgres_database recovered_redis_id recovered_redis_name recovered_redis_port recovered_label
  local recovered_postgres_volume recovered_redis_volume
  IFS=$'\t' read -r recovered_postgres_id recovered_postgres_name recovered_postgres_port recovered_postgres_user \
    recovered_postgres_password recovered_postgres_database recovered_redis_id recovered_redis_name recovered_redis_port recovered_label \
    recovered_postgres_volume recovered_redis_volume <<<"$recovered"
  [[ -z "$POSTGRES_ID" || "$POSTGRES_ID" == "$recovered_postgres_id" ]] || return 1
  [[ -z "$REDIS_ID" || "$REDIS_ID" == "$recovered_redis_id" ]] || return 1
  POSTGRES_ID="$recovered_postgres_id"
  POSTGRES_NAME="$recovered_postgres_name"
  POSTGRES_PORT="$recovered_postgres_port"
  POSTGRES_USER="$recovered_postgres_user"
  POSTGRES_PASSWORD="$recovered_postgres_password"
  POSTGRES_DATABASE="$recovered_postgres_database"
  REDIS_ID="$recovered_redis_id"
  REDIS_NAME="$recovered_redis_name"
  REDIS_PORT="$recovered_redis_port"
  BOOTSTRAP_LABEL="$recovered_label"
  POSTGRES_VOLUME="$recovered_postgres_volume"
  REDIS_VOLUME="$recovered_redis_volume"
}

cleanup_bootstrap_resources() {
  [[ -s "$BOOTSTRAP_PATH" ]] || return 0
  env -i PATH="$PATH" HOME="${HOME:-}" node "$ROOT_DIR/scripts/guarded-runtime-bootstrap.cjs" cleanup "$BOOTSTRAP_PATH" || return 1
  [[ ! -e "$BOOTSTRAP_PATH" ]]
}

password_reset_db_command() {
  env -i PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" \
    node "$ROOT_DIR/scripts/guarded-password-reset-db.cjs" "$1" "$PASSWORD_RESET_RECORD_PATH"
}

write_password_reset_intent() {
  [[ ! -e "$PASSWORD_RESET_RECORD_PATH" ]] || return 1
  umask 077
  printf '{"schemaVersion":1,"state":"intent","postgresId":"%s","bootstrapLabel":"%s","postgresPort":%s,"postgresUser":"%s","postgresDatabase":"%s","database":"neryth_reset_test","user":"neryth_reset_test","ack":"NERYTH_DISPOSABLE_PASSWORD_RESET","password":"%s","sentinel":"%s"}\n' \
    "$POSTGRES_ID" "$BOOTSTRAP_LABEL" "$POSTGRES_PORT" "$POSTGRES_USER" "$POSTGRES_DATABASE" \
    "$PASSWORD_RESET_PASSWORD" "$PASSWORD_RESET_SENTINEL" > "$PASSWORD_RESET_RECORD_PATH"
  chmod 600 "$PASSWORD_RESET_RECORD_PATH"
}

provision_password_reset_database() {
  [[ "$PASSWORD_RESET_PASSWORD" =~ ^[0-9a-f]{64}$ && "$PASSWORD_RESET_SENTINEL" =~ ^[0-9a-f]{64}$ ]] || return 1
  write_password_reset_intent
  PASSWORD_RESET_CLEANUP_REQUIRED=1
  password_reset_db_command create
}

cleanup_password_reset_database() {
  [[ "$PASSWORD_RESET_CLEANUP_REQUIRED" == 1 || -e "$PASSWORD_RESET_RECORD_PATH" ]] || return 0
  [[ -s "$PASSWORD_RESET_RECORD_PATH" ]] || return 1
  PASSWORD_RESET_ZERO_RECEIPT="$(password_reset_db_command drop | tail -1)" || return 1
  [[ "$PASSWORD_RESET_ZERO_RECEIPT" == "PASSWORD_RESET_DB_ZERO databases=0 roles=0" ]] || return 1
  rm -f "$PASSWORD_RESET_RECORD_PATH"
  [[ ! -e "$PASSWORD_RESET_RECORD_PATH" ]] || return 1
  PASSWORD_RESET_CLEANUP_REQUIRED=0
}

assert_recorded_pids_dead() {
  local pid
  for pid in "$ACTIVE_TEST_PID" "$SIDECAR_PID" "$SIDECAR_LAUNCH_PID" "$BACKEND_PID" "$BACKEND_LAUNCH_PID"; do
    [[ -z "$pid" ]] || ! process_is_alive "$pid" || return 1
  done
}

cleanup_active_process_group() {
  [[ -n "$ACTIVE_TEST_OWNER" && -e "$ACTIVE_TEST_OWNER" ]] || return 0
  env -i PATH="$PATH" HOME="${HOME:-}" node "$ROOT_DIR/scripts/guarded-process-group-supervisor.cjs" cleanup "$ACTIVE_TEST_OWNER"
  [[ ! -e "$ACTIVE_TEST_OWNER" ]]
}

release_test_control_action() {
  local checkpoint="$1"
  [[ -n "$RELEASE_TEST_CONTROL" ]] || return 0
  env -i PATH="$PATH" HOME="${HOME:-}" CONTROL="$RELEASE_TEST_CONTROL" EXPECTED_SHA="$EXPECTED_SHA" CHECKPOINT="$checkpoint" LOAD_PROFILE="$LOAD_PROFILE" node -e '
const fs=require("node:fs");
const stat=fs.lstatSync(process.env.CONTROL);
if(!stat.isFile()||stat.isSymbolicLink()||(stat.mode&0o777)!==0o600||(typeof process.getuid==="function"&&stat.uid!==process.getuid())) throw new Error("Release test control must be an owner-only regular file.");
const parent=fs.statSync(require("node:path").dirname(process.env.CONTROL));
if((parent.mode&0o077)!==0) throw new Error("Release test control parent must be private.");
const value=JSON.parse(fs.readFileSync(process.env.CONTROL,"utf8"));
if(value.schemaVersion!==1||value.expectedSha!==process.env.EXPECTED_SHA||!["fail","pause","threshold-fail"].includes(value.action)) throw new Error("Release test control is invalid.");
if(value.action==="threshold-fail"&&(value.checkpoint!=="active-load-test"||process.env.LOAD_PROFILE!=="release-100vu")) throw new Error("Release load threshold fault is outside its owned checkpoint.");
if(value.checkpoint===process.env.CHECKPOINT) process.stdout.write(value.action);
'
}

release_test_checkpoint() {
  local checkpoint="$1"
  local action=""
  if [[ "$#" -ge 2 ]]; then
    action="$2"
  else
    action="$(release_test_control_action "$checkpoint")" || return 1
  fi
  [[ -n "$action" ]] || return 0
  printf 'RELEASE_TEST_CHECKPOINT phase=%s action=%s\n' "$checkpoint" "$action"
  [[ "$action" != fail ]] || return 97
  [[ "$action" != threshold-fail ]] || return 0
  while true; do sleep 0.2; done
}

fixture_command() {
  local mode="$1"
  (
    cd "$ROOT_DIR/backend"
    exec env -i \
      PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" \
      NODE_ENV=production \
      ALLOW_RELEASE_REHEARSAL_FIXTURE=NERYTH_DISPOSABLE_RELEASE \
      NERYTH_RELEASE_EXPECTED_SHA="$EXPECTED_SHA" \
      DATABASE_URL="$DATABASE_URL" DIRECT_URL="$DIRECT_URL" \
      AUDIT_DB_FINGERPRINT="$AUDIT_DB_FINGERPRINT" \
      AUDIT_COMPANY_ID="$AUDIT_COMPANY_ID" \
      AUDIT_EMAIL_SUFFIX="$AUDIT_EMAIL_SUFFIX" \
      AUDIT_RUN_NONCE="$AUDIT_RUN_NONCE" \
      AUDIT_USER_PASSWORD="$AUDIT_USER_PASSWORD" \
      JWT_SECRET="$JWT_SECRET" \
      NERYTH_RELEASE_LOAD_PROFILE="$ACTIVE_LOAD_PROFILE" \
      NERYTH_RELEASE_LOAD_IDENTITIES_FILE="$LOAD_IDENTITIES_PATH" \
      NERYTH_RELEASE_LOAD_SENTINEL_HASH="$RELEASE_LOAD_SENTINEL_HASH" \
      NERYTH_RELEASE_LOAD_BACKEND_PORT="$BACKEND_PORT" \
      NERYTH_RELEASE_LOAD_DIST_DIGEST="$RELEASE_LOAD_DIST_DIGEST" \
      NERYTH_RELEASE_LOAD_HOST_OS="$RELEASE_LOAD_HOST_OS" \
      NERYTH_RELEASE_LOAD_HOST_ARCH="$RELEASE_LOAD_HOST_ARCH" \
      NERYTH_RELEASE_LOAD_HOST_CPUS="$RELEASE_LOAD_HOST_CPUS" \
      NERYTH_RELEASE_LOAD_HOST_MEMORY_BYTES="$RELEASE_LOAD_HOST_MEMORY_BYTES" \
      npx ts-node prisma/user-testing-fixture.ts "$mode"
  )
}

cleanup() {
  local original_exit=$?
  local cleanup_failed=0
  local cleanup_failures=""
  local zero_receipt="unavailable"
  [[ "$CLEANUP_RUNNING" == 0 ]] || exit "$original_exit"
  CLEANUP_RUNNING=1
  trap - EXIT INT TERM
  set +e

  record_cleanup_failure() {
    local step="$1"
    cleanup_failed=1
    cleanup_failures="${cleanup_failures:+${cleanup_failures},}${step}"
  }

  terminate_recorded_tree "$ACTIVE_TEST_PID" "$ACTIVE_TEST_PID_MARKER" || record_cleanup_failure active-tree
  terminate_attested_pid "$SIDECAR_PID" "$SIDECAR_PID_MARKER" "$SIDECAR_PORT" || record_cleanup_failure sidecar
  terminate_recorded_pid "$SIDECAR_LAUNCH_PID" "$SIDECAR_LAUNCH_PID_MARKER" || record_cleanup_failure sidecar-launcher
  terminate_attested_pid "$BACKEND_PID" "$BACKEND_PID_MARKER" "$BACKEND_PORT" || record_cleanup_failure backend
  terminate_recorded_pid "$BACKEND_LAUNCH_PID" "$BACKEND_LAUNCH_PID_MARKER" || record_cleanup_failure backend-launcher
  reap_recorded_pid "$ACTIVE_TEST_PID" || record_cleanup_failure active-reap
  reap_recorded_pid "$SIDECAR_LAUNCH_PID" || record_cleanup_failure sidecar-reap
  reap_recorded_pid "$BACKEND_LAUNCH_PID" || record_cleanup_failure backend-reap
  cleanup_active_process_group || record_cleanup_failure active-group

  if [[ "$FIXTURE_CREATED" == 1 && -n "${DATABASE_URL:-}" && -n "${AUDIT_DB_FINGERPRINT:-}" ]]; then
    fixture_command cleanup >/dev/null 2>&1 || record_cleanup_failure fixture-cleanup
    zero_receipt="$(fixture_command verify-zero 2>/dev/null | tail -1)" || record_cleanup_failure fixture-zero
  fi

  cleanup_password_reset_database || record_cleanup_failure password-reset

  rm -f "$LOAD_SENTINEL_PATH" "$LOAD_IDENTITIES_PATH" "$LOAD_RESULT_PATH"
  [[ ! -e "$LOAD_SENTINEL_PATH" && ! -e "$LOAD_IDENTITIES_PATH" && ! -e "$LOAD_RESULT_PATH" ]] || record_cleanup_failure load-secrets

  cleanup_bootstrap_resources || record_cleanup_failure bootstrap
  assert_recorded_pids_dead || record_cleanup_failure pids-dead
  for port in "$BACKEND_PORT" "$SIDECAR_PORT" "$POSTGRES_PORT" "$REDIS_PORT"; do
    [[ -z "$port" ]] || ! lsof -nP -iTCP@127.0.0.1:"$port" -sTCP:LISTEN -t >/dev/null 2>&1 || record_cleanup_failure ports-zero
  done

  if [[ "$cleanup_failed" == 0 ]]; then
    rm -rf "$RUN_DIR"
    [[ ! -e "$RUN_DIR" ]] || record_cleanup_failure run-dir
  fi
  [[ "$(git -C "$ROOT_DIR" rev-parse HEAD 2>/dev/null)" == "$INITIAL_SHA" ]] || record_cleanup_failure sha
  [[ -z "$(git -C "$ROOT_DIR" status --porcelain --untracked-files=all 2>/dev/null)" ]] || record_cleanup_failure tree

  if [[ "$cleanup_failed" == 0 ]]; then
    printf 'GUARDED_CLEANUP original_exit=%s global_zero=%s password_reset_zero=%s containers=0 owned_volumes=0 owned_ports=0 attested_pids=0 process_groups=0 load_secret_files=0 temp_files=0 recovery_record=consumed sha_unchanged=1 tree_clean=1\n' "$original_exit" "$zero_receipt" "$PASSWORD_RESET_ZERO_RECEIPT"
    exit "$original_exit"
  fi
  printf 'GUARDED_CLEANUP_FAILED original_exit=%s cleanup_exit=91 recovery_record=%s steps=%s global_zero=%s\n' "$original_exit" "$BOOTSTRAP_PATH" "$cleanup_failures" "$zero_receipt" >&2
  exit 91
}
trap cleanup EXIT
trap 'exit 130' INT TERM

if [[ "$LOAD_PROFILE" == release-100vu ]]; then
  umask 077
  openssl rand -hex 32 | tr -d '\n' > "$LOAD_SENTINEL_PATH"
  grep -Eq '^[0-9a-f]{64}$' "$LOAD_SENTINEL_PATH" || { echo "Release-load sentinel generation failed." >&2; exit 1; }
  RELEASE_LOAD_SENTINEL_HASH="$(openssl dgst -sha256 "$LOAD_SENTINEL_PATH" | awk '{print $NF}')"
  : > "$LOAD_IDENTITIES_PATH"
  : > "$LOAD_RESULT_PATH"
  chmod 600 "$LOAD_SENTINEL_PATH" "$LOAD_IDENTITIES_PATH" "$LOAD_RESULT_PATH"
fi

for control in "$BOOTSTRAP_PATH" "$MANIFEST_PATH" "$FIXTURE_MANIFEST_PATH" "$BACKEND_LOG" "$SIDECAR_LOG"; do
  : > "$control"
  chmod 600 "$control"
done
mkdir "$VITE_ENV_DIR"
chmod 700 "$VITE_ENV_DIR"
[[ -z "$(find "$VITE_ENV_DIR" -mindepth 1 -print -quit)" ]] || { echo "Release Vite env directory must be empty." >&2; exit 1; }

echo "Release rehearsal: hermetic backend and frontend build"
(
  cd "$ROOT_DIR/backend"
  env -i PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" npm run build
  cd "$ROOT_DIR/frontend"
  env -i PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" \
    NERYTH_RELEASE_VITE_ENV_DIR="$VITE_ENV_DIR" VITE_TURNSTILE_SITE_KEY="$TURNSTILE_SITE_KEY" npm run build
)
if [[ "$LOAD_PROFILE" == release-100vu ]]; then
  RELEASE_LOAD_DIST_DIGEST="$(env -i PATH="$PATH" HOME="${HOME:-}" ROOT_DIR="$ROOT_DIR" node -e '
const crypto=require("node:crypto"),fs=require("node:fs"),path=require("node:path");
const hash=crypto.createHash("sha256");
function walk(root,relative="") { for (const name of fs.readdirSync(path.join(root,relative)).sort()) { const child=path.join(relative,name); const absolute=path.join(root,child); const stat=fs.lstatSync(absolute); if(stat.isSymbolicLink()) throw new Error("dist symlink refused"); if(stat.isDirectory()) walk(root,child); else if(stat.isFile()) { hash.update(child); hash.update("\0"); hash.update(fs.readFileSync(absolute)); } } }
for(const directory of ["backend/dist","frontend/dist"]) { hash.update(directory); hash.update("\0"); walk(path.join(process.env.ROOT_DIR,directory)); }
process.stdout.write(hash.digest("hex"));
')"
  [[ "$RELEASE_LOAD_DIST_DIGEST" =~ ^[0-9a-f]{64}$ ]] || { echo "Release-load dist digest failed." >&2; exit 1; }
  IFS=$'\t' read -r RELEASE_LOAD_HOST_OS RELEASE_LOAD_HOST_ARCH RELEASE_LOAD_HOST_CPUS RELEASE_LOAD_HOST_MEMORY_BYTES < <(
    env -i PATH="$PATH" HOME="${HOME:-}" node -e 'const os=require("node:os");console.log([`${os.platform()}.${os.release()}`.toLowerCase(),os.arch().toLowerCase(),os.cpus().length,os.totalmem()].join("\t"))'
  )
  [[ "$RELEASE_LOAD_HOST_CPUS" =~ ^[0-9]+$ && "$RELEASE_LOAD_HOST_MEMORY_BYTES" =~ ^[0-9]+$ ]] || { echo "Release-load host receipt failed." >&2; exit 1; }
fi
release_test_checkpoint after-build

env -i PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" \
  node "$ROOT_DIR/scripts/guarded-runtime-bootstrap.cjs" create "$BOOTSTRAP_PATH"
release_test_checkpoint before-bootstrap-adoption
recover_bootstrap_ownership
DATABASE_URL="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@127.0.0.1:${POSTGRES_PORT}/${POSTGRES_DATABASE}?schema=public"
DIRECT_URL="$DATABASE_URL"

echo "Release rehearsal: migrate owned PostgreSQL"
(
  cd "$ROOT_DIR/backend"
  env -i PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" DATABASE_URL="$DATABASE_URL" DIRECT_URL="$DIRECT_URL" npx prisma migrate deploy
)
AUDIT_DB_FINGERPRINT="$(
  cd "$ROOT_DIR/backend"
  env -i PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" DATABASE_URL="$DATABASE_URL" DIRECT_URL="$DIRECT_URL" \
    npx ts-node prisma/user-testing-fixture.ts fingerprint | tail -1
)"
[[ "$AUDIT_DB_FINGERPRINT" =~ ^[0-9a-f]{64}$ ]] || { echo "Owned DB fingerprint is invalid." >&2; exit 1; }

BACKEND_PORT="$(random_loopback_port)"
SIDECAR_PORT="$(random_loopback_port)"
while [[ "$BACKEND_PORT" == "$SIDECAR_PORT" || "$BACKEND_PORT" == "$POSTGRES_PORT" || "$BACKEND_PORT" == "$REDIS_PORT" || "$SIDECAR_PORT" == "$POSTGRES_PORT" || "$SIDECAR_PORT" == "$REDIS_PORT" ]]; do
  SIDECAR_PORT="$(random_loopback_port)"
done

create_fixture() {
  FIXTURE_CREATED=1
  fixture_command create > "$FIXTURE_MANIFEST_PATH"
  chmod 600 "$FIXTURE_MANIFEST_PATH"
  IFS=$'\t' read -r CP4_MANAGER_EMAIL CP4_TECHNICIAN_EMAIL CP4_REQUESTER_EMAIL CP4_REQUEST_ID CP4_PURCHASE_ORDER_ID CP4_SECOND_FACILITY_ID CP4_SLA_DISABLED_ID CP4_SLA_ENABLED_ID < <(
    env -i PATH="$PATH" HOME="${HOME:-}" node -e 'const fs=require("node:fs");const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));const c=p.cp4;console.log([c.managerEmail,c.technicianEmail,c.requesterEmail,c.materialRequestId,c.purchaseOrderId,c.secondFacilityId,c.slaDisabledFacilityId,c.slaEnabledFacilityId].join("\t"))' "$FIXTURE_MANIFEST_PATH"
  )
  for value in "$CP4_MANAGER_EMAIL" "$CP4_TECHNICIAN_EMAIL" "$CP4_REQUESTER_EMAIL" "$CP4_REQUEST_ID" "$CP4_PURCHASE_ORDER_ID" "$CP4_SECOND_FACILITY_ID" "$CP4_SLA_DISABLED_ID" "$CP4_SLA_ENABLED_ID"; do
    [[ -n "$value" ]] || { echo "Bounded CP4 fixture manifest is incomplete." >&2; exit 1; }
  done
  if [[ "$ACTIVE_LOAD_PROFILE" == release-100vu ]]; then
    env -i PATH="$PATH" HOME="${HOME:-}" FIXTURE_MANIFEST_PATH="$FIXTURE_MANIFEST_PATH" IDENTITY_PATH="$LOAD_IDENTITIES_PATH" node -e '
const fs=require("node:fs");
for(const target of [process.env.FIXTURE_MANIFEST_PATH,process.env.IDENTITY_PATH]) { const stat=fs.lstatSync(target); if(!stat.isFile()||stat.isSymbolicLink()||(stat.mode&0o777)!==0o600||(typeof process.getuid==="function"&&stat.uid!==process.getuid())) throw new Error("owned fixture file invalid"); }
const fixture=JSON.parse(fs.readFileSync(process.env.FIXTURE_MANIFEST_PATH,"utf8"));
const identities=JSON.parse(fs.readFileSync(process.env.IDENTITY_PATH,"utf8"));
const expected={identities:100,assignments:100,facilities:11,workOrders:220,notifications:500,refreshTokens:0};
if(JSON.stringify(fixture.releaseLoad)!==JSON.stringify(expected)||JSON.stringify(identities.dataset)!==JSON.stringify(expected)||!Array.isArray(identities.identities)||identities.identities.length!==100) throw new Error("release-load fixture cardinality invalid");
'
    RELEASE_LOAD_IDENTITIES_HASH="$(openssl dgst -sha256 "$LOAD_IDENTITIES_PATH" | awk '{print $NF}')"
    [[ "$RELEASE_LOAD_IDENTITIES_HASH" =~ ^[0-9a-f]{64}$ ]] || { echo "Release-load identity manifest digest failed." >&2; exit 1; }
  fi
}

create_fixture

EMPTY_CWD="$RUN_DIR/empty-cwd"
mkdir "$EMPTY_CWD"
chmod 700 "$EMPTY_CWD"

write_preload_control() {
  env -i \
    PATH="$PATH" HOME="${HOME:-}" CONTROL_PATH="$PRELOAD_CONTROL_PATH" \
    EXPECTED_SHA="$EXPECTED_SHA" RUN_SENTINEL="$PRELOAD_RUN_SENTINEL" \
    BACKEND_PORT="$BACKEND_PORT" REPO_ROOT="$ROOT_DIR" \
    TURNSTILE_SECRET="$TURNSTILE_SECRET_KEY" TURNSTILE_TOKEN="$TURNSTILE_USER_TOKEN" \
    LOAD_PROFILE="$ACTIVE_LOAD_PROFILE" COMPANY_ID="$AUDIT_COMPANY_ID" RUN_NONCE="$AUDIT_RUN_NONCE" \
    DATABASE_FINGERPRINT="$AUDIT_DB_FINGERPRINT" SENTINEL_HASH="$RELEASE_LOAD_SENTINEL_HASH" IDENTITY_MANIFEST_HASH="$RELEASE_LOAD_IDENTITIES_HASH" \
    node -e '
const fs=require("node:fs");
const load=process.env.LOAD_PROFILE==="release-100vu";
const control={schemaVersion:load?2:1,expectedSha:process.env.EXPECTED_SHA,runSentinel:process.env.RUN_SENTINEL,backendPort:Number(process.env.BACKEND_PORT),repoRoot:fs.realpathSync(process.env.REPO_ROOT),turnstileAction:"user-login",turnstileHostname:"127.0.0.1",turnstileSecret:process.env.TURNSTILE_SECRET,turnstileToken:process.env.TURNSTILE_TOKEN,...(load?{backendHost:"127.0.0.1",loadProfile:"release-100vu",companyId:process.env.COMPANY_ID,runNonce:process.env.RUN_NONCE,databaseFingerprint:process.env.DATABASE_FINGERPRINT,sentinelHash:process.env.SENTINEL_HASH,loadIdentityCount:100,identityManifestHash:process.env.IDENTITY_MANIFEST_HASH}:{})};
fs.writeFileSync(process.env.CONTROL_PATH,`${JSON.stringify(control)}\n`,{flag:"wx",mode:0o600});
'
  chmod 600 "$PRELOAD_CONTROL_PATH"
}

write_backend_manifest() {
  env -i \
    PATH="$PATH" HOME="${HOME:-}" MANIFEST_PATH="$MANIFEST_PATH" \
    EXPECTED_SHA="$EXPECTED_SHA" \
    BACKEND_PID="$BACKEND_PID" BACKEND_PORT="$BACKEND_PORT" \
    AUDIT_COMPANY_ID="$AUDIT_COMPANY_ID" AUDIT_EMAIL_SUFFIX="$AUDIT_EMAIL_SUFFIX" AUDIT_RUN_NONCE="$AUDIT_RUN_NONCE" AUDIT_DB_FINGERPRINT="$AUDIT_DB_FINGERPRINT" \
    node -e '
const fs=require("node:fs");
const manifest={version:1,expectedSha:process.env.EXPECTED_SHA,backendHost:"127.0.0.1",backendPort:Number(process.env.BACKEND_PORT),frontendHost:"127.0.0.1",frontendPort:Number(process.env.BACKEND_PORT),backendPid:Number(process.env.BACKEND_PID),companyId:process.env.AUDIT_COMPANY_ID,emailSuffix:process.env.AUDIT_EMAIL_SUFFIX,runNonce:process.env.AUDIT_RUN_NONCE,databaseFingerprint:process.env.AUDIT_DB_FINGERPRINT,providerFlags:{SENDGRID_INVITATION_SMTP_ENABLED:"false",SENDGRID_EVENT_WEBHOOK_ENABLED:"false",EMAIL_DELIVERY_WEBHOOK_ENABLED:"false"},createdAt:Date.now()};
fs.writeFileSync(process.env.MANIFEST_PATH,JSON.stringify(manifest),{mode:0o600});
'
  chmod 600 "$MANIFEST_PATH"
}

start_backend() {
  local process_title="neryth-release-backend-$(openssl rand -hex 12)"
  local load_environment=()
  if [[ "$ACTIVE_LOAD_PROFILE" == release-100vu ]]; then
    load_environment=(
      NERYTH_RELEASE_LOAD_PROFILE=release-100vu
      NERYTH_RELEASE_LOAD_SENTINEL_FILE="$LOAD_SENTINEL_PATH"
      NERYTH_RELEASE_LOAD_SENTINEL_HASH="$RELEASE_LOAD_SENTINEL_HASH"
      NERYTH_RELEASE_LOAD_IDENTITIES_FILE="$LOAD_IDENTITIES_PATH"
      NERYTH_RELEASE_LOAD_IDENTITIES_HASH="$RELEASE_LOAD_IDENTITIES_HASH"
      AUDIT_COMPANY_ID="$AUDIT_COMPANY_ID"
      AUDIT_EMAIL_SUFFIX="$AUDIT_EMAIL_SUFFIX"
      AUDIT_RUN_NONCE="$AUDIT_RUN_NONCE"
      AUDIT_DB_FINGERPRINT="$AUDIT_DB_FINGERPRINT"
    )
  fi
  write_preload_control
  (
    cd "$EMPTY_CWD"
    exec env -i \
      PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" \
      NODE_ENV=production PORT="$BACKEND_PORT" \
      ALLOW_RELEASE_REHEARSAL_FIXTURE=NERYTH_DISPOSABLE_RELEASE \
      NERYTH_RELEASE_EXPECTED_SHA="$EXPECTED_SHA" NERYTH_RELEASE_RUN_SENTINEL="$PRELOAD_RUN_SENTINEL" \
      NERYTH_RELEASE_TURNSTILE_TOKEN="$TURNSTILE_USER_TOKEN" \
      NERYTH_RELEASE_CONTROL_FILE="$PRELOAD_CONTROL_PATH" \
      DATABASE_URL="$DATABASE_URL" DIRECT_URL="$DIRECT_URL" \
      REDIS_HOST=127.0.0.1 REDIS_PORT="$REDIS_PORT" REDIS_DB=0 \
      JWT_SECRET="$JWT_SECRET" ADMIN_JWT_SECRET="$ADMIN_JWT_SECRET" ADMIN_SESSION_HMAC_SECRET="$ADMIN_SESSION_HMAC_SECRET" \
      TURNSTILE_SECRET_KEY="$TURNSTILE_SECRET_KEY" TURNSTILE_EXPECTED_HOSTNAME=127.0.0.1 TURNSTILE_EXPECTED_ACTION=user-login \
      APP_URL="http://127.0.0.1:${BACKEND_PORT}" ALLOWED_ORIGINS="http://127.0.0.1:${BACKEND_PORT}" \
      APP_DOMAIN=127.0.0.1 RUN_BULLMQ_WORKERS=false \
      CUTOVER_WRITE_MODE=enabled CUTOVER_CONTROL_PLANE_COMMISSIONING=false \
      STORAGE_PROVIDER=s3 S3_BUCKET=neryth-release-app S3_REGION=local \
      S3_ENDPOINT=https://127.0.0.1:1 S3_ACCESS_KEY_ID="$REHEARSAL_S3_ACCESS_KEY_ID" \
      S3_SECRET_ACCESS_KEY="$REHEARSAL_S3_SECRET_ACCESS_KEY" B2_BUCKET=neryth-release-backup \
      SIGNED_URL_SECRET="$REHEARSAL_SIGNED_URL_SECRET" SECRET_ENCRYPTION_KEY="$REHEARSAL_SECRET_ENCRYPTION_KEY" SMTP_PASS="$REHEARSAL_SMTP_PASS" \
      EMAIL_FROM="Neryth Release Rehearsal <rehearsal@neryth.test>" \
      SENDGRID_INVITATION_SMTP_ENABLED=false SENDGRID_EVENT_WEBHOOK_ENABLED=false EMAIL_DELIVERY_WEBHOOK_ENABLED=false \
      AI_PROVIDER=ollama OLLAMA_BASE_URL="http://127.0.0.1:1" \
      GUARDED_BACKEND_PORT="$BACKEND_PORT" \
      ${load_environment[@]+"${load_environment[@]}"} \
      node --title="$process_title" -r "$ROOT_DIR/scripts/force-guarded-loopback-listen.cjs" "$ROOT_DIR/backend/dist/index.js"
  ) >>"$BACKEND_LOG" 2>&1 &
  BACKEND_LAUNCH_PID=$!
  BACKEND_LAUNCH_PID_MARKER="$(wait_for_pid_marker "$BACKEND_LAUNCH_PID" "$process_title")"
  [[ -n "$BACKEND_LAUNCH_PID_MARKER" ]] || { echo "Backend launch PID identity could not be recorded." >&2; exit 1; }
  release_test_checkpoint backend-readiness

  for _ in $(seq 1 90); do
    curl -fsS "http://127.0.0.1:${BACKEND_PORT}/api/health" >/dev/null 2>&1 && curl -fsS "http://127.0.0.1:${BACKEND_PORT}/" >/dev/null 2>&1 && break
    sleep 1
  done
  curl -fsS "http://127.0.0.1:${BACKEND_PORT}/api/health" >/dev/null
  curl -fsS "http://127.0.0.1:${BACKEND_PORT}/" >/dev/null
  BACKEND_PID="$(listener_pid "$BACKEND_PORT")"
  [[ "$(printf '%s\n' "$BACKEND_PID" | sed '/^$/d' | wc -l | tr -d ' ')" == 1 ]] || { echo "Backend port does not have exactly one listener." >&2; exit 1; }
  is_process_descendant "$BACKEND_PID" "$BACKEND_LAUNCH_PID" || { echo "Backend listener lineage attestation failed." >&2; exit 1; }
  BACKEND_PID_MARKER="$(pid_marker "$BACKEND_PID")"
  [[ -n "$BACKEND_PID_MARKER" ]] || { echo "Backend listener PID identity could not be recorded." >&2; exit 1; }
  write_backend_manifest
}

restart_attested_backend() {
  terminate_attested_pid "$BACKEND_PID" "$BACKEND_PID_MARKER" "$BACKEND_PORT"
  reap_recorded_pid "$BACKEND_LAUNCH_PID"
  BACKEND_PID=""
  BACKEND_PID_MARKER=""
  BACKEND_LAUNCH_PID=""
  BACKEND_LAUNCH_PID_MARKER=""
  start_backend
}

echo "Release rehearsal: start production backend and built SPA"
start_backend

SIDECAR_PROCESS_TITLE="neryth-release-sidecar-$(openssl rand -hex 12)"
(
  cd "$EMPTY_CWD"
  exec env -i PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" DATABASE_URL="$DATABASE_URL" \
    AUDIT_LAUNCH_MANIFEST="$MANIFEST_PATH" AUDIT_SIDECAR_PORT="$SIDECAR_PORT" \
    node --title="$SIDECAR_PROCESS_TITLE" "$ROOT_DIR/scripts/guarded-audit-sidecar.cjs"
) >"$SIDECAR_LOG" 2>&1 &
SIDECAR_LAUNCH_PID=$!
SIDECAR_LAUNCH_PID_MARKER="$(wait_for_pid_marker "$SIDECAR_LAUNCH_PID" "$SIDECAR_PROCESS_TITLE")"
[[ -n "$SIDECAR_LAUNCH_PID_MARKER" ]] || { echo "Sidecar launch PID identity could not be recorded." >&2; exit 1; }
release_test_checkpoint sidecar-readiness
for _ in $(seq 1 60); do
  [[ -n "$(listener_pid "$SIDECAR_PORT" || true)" ]] && break
  sleep 0.2
done
SIDECAR_PID="$(listener_pid "$SIDECAR_PORT")"
[[ "$(printf '%s\n' "$SIDECAR_PID" | sed '/^$/d' | wc -l | tr -d ' ')" == 1 ]] || { echo "Sidecar port does not have exactly one listener." >&2; exit 1; }
is_process_descendant "$SIDECAR_PID" "$SIDECAR_LAUNCH_PID" || { echo "Sidecar listener lineage attestation failed." >&2; exit 1; }
SIDECAR_PID_MARKER="$(pid_marker "$SIDECAR_PID")"
[[ -n "$SIDECAR_PID_MARKER" ]] || { echo "Sidecar listener PID identity could not be recorded." >&2; exit 1; }

run_playwright_phase() {
  local phase="$1"
  shift
  local raw="$RUN_DIR/${phase}-playwright-raw.json"
  local envelope="$RUN_DIR/${phase}-playwright-envelope.json"
  local runner_exit=0
  local process_title="neryth-release-supervisor-$(openssl rand -hex 12)"
  local runner_title="neryth-release-playwright-$(openssl rand -hex 12)"
  : > "$raw"
  chmod 600 "$raw"
  ACTIVE_TEST_OWNER="$RUN_DIR/${phase}-playwright-process-group.json"
  : > "$ACTIVE_TEST_OWNER"
  chmod 600 "$ACTIVE_TEST_OWNER"
  set +e
  (
    cd "$ROOT_DIR"
    exec env -i \
      PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" \
      NODE_ENV=development ALLOW_AUDIT_FIXTURE=NERYTH_DISPOSABLE_AUDIT \
      ALLOW_RELEASE_REHEARSAL_FIXTURE=NERYTH_DISPOSABLE_RELEASE \
      NERYTH_RELEASE_EXPECTED_SHA="$EXPECTED_SHA" AUDIT_LAUNCH_MANIFEST="$MANIFEST_PATH" \
      E2E_GUARDED_TURNSTILE_TOKEN="$TURNSTILE_USER_TOKEN" E2E_GUARDED_TURNSTILE_SITE_KEY="$TURNSTILE_SITE_KEY" \
      AUDIT_DB_FINGERPRINT="$AUDIT_DB_FINGERPRINT" AUDIT_COMPANY_ID="$AUDIT_COMPANY_ID" AUDIT_EMAIL_SUFFIX="$AUDIT_EMAIL_SUFFIX" AUDIT_RUN_NONCE="$AUDIT_RUN_NONCE" \
      AUDIT_ATTESTATION_URL="http://127.0.0.1:${SIDECAR_PORT}/attest" AUDIT_BACKEND_API_URL="http://127.0.0.1:${BACKEND_PORT}/api" \
      E2E_BASE_URL="http://127.0.0.1:${BACKEND_PORT}" \
      E2E_ORGANIZATION="$AUDIT_COMPANY_ID" \
      E2E_ADMIN_EMAIL="audit.admin.${AUDIT_EMAIL_SUFFIX}@neryth.test" E2E_ADMIN_PASSWORD="$AUDIT_USER_PASSWORD" \
      E2E_MANAGER_EMAIL="$CP4_MANAGER_EMAIL" E2E_MANAGER_PASSWORD="$AUDIT_USER_PASSWORD" \
      E2E_TECH_EMAIL="$CP4_TECHNICIAN_EMAIL" E2E_TECH_PASSWORD="$AUDIT_USER_PASSWORD" \
      E2E_REQUESTER_EMAIL="$CP4_REQUESTER_EMAIL" E2E_REQUESTER_PASSWORD="$AUDIT_USER_PASSWORD" \
      E2E_ENABLE_CP4_HOSTILE=1 E2E_CP4_EXPECT_PENDING_APPROVALS=1 E2E_CP4_MATERIAL_CREATE=1 \
      E2E_CP4_REQUEST_ID="$CP4_REQUEST_ID" E2E_CP4_PURCHASE_ORDER_ID="$CP4_PURCHASE_ORDER_ID" E2E_CP4_PARTIAL_RECEIPT_QUANTITY=0.5 \
      E2E_CP4_DENIED_EMAIL="$CP4_REQUESTER_EMAIL" E2E_CP4_DENIED_PASSWORD="$AUDIT_USER_PASSWORD" \
      E2E_CP4_SECOND_FACILITY_ID="$CP4_SECOND_FACILITY_ID" E2E_CP4_SLA_DISABLED_ID="$CP4_SLA_DISABLED_ID" E2E_CP4_SLA_ENABLED_ID="$CP4_SLA_ENABLED_ID" \
      SENDGRID_INVITATION_SMTP_ENABLED=false SENDGRID_EVENT_WEBHOOK_ENABLED=false EMAIL_DELIVERY_WEBHOOK_ENABLED=false \
      node --title="$process_title" "$ROOT_DIR/scripts/guarded-process-group-supervisor.cjs" run "$ACTIVE_TEST_OWNER" -- \
      node --title="$runner_title" "$ROOT_DIR/node_modules/@playwright/test/cli.js" test "$@" --workers=1 --retries=0 --forbid-only --reporter=json --output="$RUN_DIR/playwright-${phase}" > "$raw"
  ) &
  ACTIVE_TEST_PID=$!
  ACTIVE_TEST_PID_MARKER="$(wait_for_pid_marker "$ACTIVE_TEST_PID" "$process_title")"
  if [[ -z "$ACTIVE_TEST_PID_MARKER" ]]; then
    if process_is_alive "$ACTIVE_TEST_PID"; then
      runner_exit=71
    else
      wait "$ACTIVE_TEST_PID"
      runner_exit=$?
      ACTIVE_TEST_PID=""
    fi
  else
    release_test_checkpoint active-test
    runner_exit=$?
  fi
  if [[ -n "$ACTIVE_TEST_PID" ]]; then
    if [[ "$runner_exit" == 0 ]]; then
      wait "$ACTIVE_TEST_PID"
      runner_exit=$?
    else
      terminate_recorded_tree "$ACTIVE_TEST_PID" "$ACTIVE_TEST_PID_MARKER" || runner_exit=91
      reap_recorded_pid "$ACTIVE_TEST_PID" || runner_exit=91
    fi
  fi
  if ! process_is_alive "$ACTIVE_TEST_PID"; then
    ACTIVE_TEST_PID=""
    ACTIVE_TEST_PID_MARKER=""
  fi
  [[ ! -e "$ACTIVE_TEST_OWNER" ]] || runner_exit=91
  [[ "$runner_exit" == 91 ]] || ACTIVE_TEST_OWNER=""
  set -e
  [[ -s "$raw" ]] || { echo "Playwright did not produce machine-readable results for $phase." >&2; return 70; }
  node "$ROOT_DIR/scripts/verify-playwright-release-results.cjs" --wrap --raw "$raw" --output "$envelope" --expected-sha "$EXPECTED_SHA" --suite "$SUITE" --phase "$phase" --runner playwright
  node "$ROOT_DIR/scripts/verify-playwright-release-results.cjs" --manifest "$ROOT_DIR/tests/e2e/release-suite-manifest.json" --result "$envelope" --expected-sha "$EXPECTED_SHA" --suite "$SUITE" --phase "$phase"
  [[ "$runner_exit" == 0 ]] || return "$runner_exit"
}

run_vitest_phase() {
  local phase="$1"
  shift
  local raw="$RUN_DIR/${phase}-vitest-raw.json"
  local envelope="$RUN_DIR/${phase}-vitest-envelope.json"
  local runner_exit=0
  local process_title="neryth-release-supervisor-$(openssl rand -hex 12)"
  local runner_title="neryth-release-vitest-$(openssl rand -hex 12)"
  local phase_environment=()
  if [[ "$phase" == mail-state ]]; then
    phase_environment=(
      NODE_OPTIONS="--require=$ROOT_DIR/scripts/guarded-loopback-connect-only.cjs"
      NERYTH_GUARDED_TEST_NETWORK=NERYTH_DISPOSABLE_RELEASE
      NERYTH_GUARDED_LOOPBACK_PORTS="$POSTGRES_PORT"
      SENDGRID_INVITATION_SMTP_ENABLED=false
      SENDGRID_EVENT_WEBHOOK_ENABLED=false
      EMAIL_DELIVERY_WEBHOOK_ENABLED=false
      NERYTH_TENANT_INVITATION_POSTGRES_ONLY=NERYTH_GUARDED_RELEASE
      NERYTH_EMAIL_QUARANTINE_POSTGRES_ONLY=NERYTH_GUARDED_RELEASE
    )
  elif [[ "$phase" == postgres-core ]]; then
    phase_environment=(
      NODE_OPTIONS="--require=$ROOT_DIR/scripts/guarded-loopback-connect-only.cjs"
      NERYTH_GUARDED_TEST_NETWORK=NERYTH_DISPOSABLE_RELEASE
      NERYTH_GUARDED_LOOPBACK_PORTS="$POSTGRES_PORT"
      NERYTH_CP3_POSTGRES_ONLY=NERYTH_GUARDED_RELEASE
    )
  elif [[ "$phase" == isolation ]]; then
    phase_environment=(
      NODE_OPTIONS="--require=$ROOT_DIR/scripts/guarded-loopback-connect-only.cjs"
      NERYTH_GUARDED_TEST_NETWORK=NERYTH_DISPOSABLE_RELEASE
      NERYTH_GUARDED_LOOPBACK_PORTS="$POSTGRES_PORT,$BACKEND_PORT"
    )
  fi
  : > "$raw"
  chmod 600 "$raw"
  ACTIVE_TEST_OWNER="$RUN_DIR/${phase}-vitest-process-group.json"
  : > "$ACTIVE_TEST_OWNER"
  chmod 600 "$ACTIVE_TEST_OWNER"
  set +e
  (
    cd "$ROOT_DIR/backend"
    if [[ "$phase" == password-reset ]]; then
      exec env -i \
        PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" NODE_ENV=test \
        node --title="$process_title" "$ROOT_DIR/scripts/guarded-process-group-supervisor.cjs" run "$ACTIVE_TEST_OWNER" -- \
        node --title="$runner_title" "$ROOT_DIR/scripts/guarded-password-reset-phase.cjs" "$PASSWORD_RESET_RECORD_PATH" "$raw"
    else
      exec env -i \
        PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" NODE_ENV=test \
        DATABASE_URL="$DATABASE_URL" DIRECT_URL="$DIRECT_URL" \
        JWT_SECRET="$JWT_SECRET" \
        EMAIL_DELIVERY_CORRELATION_SECRET="$REHEARSAL_EMAIL_DELIVERY_CORRELATION_SECRET" \
        NERYTH_TASK5_INTEGRATION_DATABASE_URL="$DATABASE_URL" \
        NERYTH_SECURITY_OUTBOX_TEST_DATABASE_URL="$DATABASE_URL" \
        NERYTH_TASK2D_AI_TEST_DATABASE_URL="$DATABASE_URL" \
        NERYTH_TENANT_REST_ISOLATION_TEST_DATABASE_URL="$DATABASE_URL" \
        NERYTH_TENANT_REST_ISOLATION_TEST_BASE_URL="http://127.0.0.1:${BACKEND_PORT}" \
        NERYTH_TENANT_REST_ISOLATION_TURNSTILE_TOKEN="$TURNSTILE_USER_TOKEN" \
        NERYTH_TENANT_REST_ISOLATION_DISPOSABLE_GUARD=NERYTH_DISPOSABLE_RELEASE \
        NERYTH_INVENTORY_SUPPLIER_TEST_DATABASE_URL="$DATABASE_URL" \
        NERYTH_WO_COMPLETION_TEST_DATABASE_URL="$DATABASE_URL" \
        NERYTH_MR_PO_MAPPING_TEST_DATABASE_URL="$DATABASE_URL" \
        PM_TEST_DATABASE_URL="$DATABASE_URL" \
        NERYTH_PART_UPDATE_TEST_DATABASE_URL="$DATABASE_URL" \
        NERYTH_PO_CANCEL_RECEIPT_TEST_DATABASE_URL="$DATABASE_URL" \
        NERYTH_CP3_INTEGRATION_DATABASE_URL="$DATABASE_URL" \
        NERYTH_SENDGRID_MONITOR_TEST_DATABASE_URL="$DATABASE_URL" \
        NERYTH_TASK4_INTEGRATION_DATABASE_URL="$DATABASE_URL" \
        NERYTH_EMAIL_QUARANTINE_INTEGRATION_DATABASE_URL="$DATABASE_URL" \
        ${phase_environment[@]+"${phase_environment[@]}"} \
        node --title="$process_title" "$ROOT_DIR/scripts/guarded-process-group-supervisor.cjs" run "$ACTIVE_TEST_OWNER" -- \
        node --title="$runner_title" "$ROOT_DIR/backend/node_modules/vitest/vitest.mjs" run "$@" --reporter=json --outputFile="$raw"
    fi
  ) &
  ACTIVE_TEST_PID=$!
  ACTIVE_TEST_PID_MARKER="$(wait_for_pid_marker "$ACTIVE_TEST_PID" "$process_title")"
  if [[ -z "$ACTIVE_TEST_PID_MARKER" ]]; then
    if process_is_alive "$ACTIVE_TEST_PID"; then
      runner_exit=71
    else
      wait "$ACTIVE_TEST_PID"
      runner_exit=$?
      ACTIVE_TEST_PID=""
    fi
  else
    release_test_checkpoint active-test
    runner_exit=$?
  fi
  if [[ -n "$ACTIVE_TEST_PID" ]]; then
    if [[ "$runner_exit" == 0 ]]; then
      wait "$ACTIVE_TEST_PID"
      runner_exit=$?
    else
      terminate_recorded_tree "$ACTIVE_TEST_PID" "$ACTIVE_TEST_PID_MARKER" || runner_exit=91
      reap_recorded_pid "$ACTIVE_TEST_PID" || runner_exit=91
    fi
  fi
  if ! process_is_alive "$ACTIVE_TEST_PID"; then
    ACTIVE_TEST_PID=""
    ACTIVE_TEST_PID_MARKER=""
  fi
  [[ ! -e "$ACTIVE_TEST_OWNER" ]] || runner_exit=91
  [[ "$runner_exit" == 91 ]] || ACTIVE_TEST_OWNER=""
  set -e
  [[ -s "$raw" ]] || { echo "Vitest did not produce machine-readable results for $phase." >&2; return 70; }
  node "$ROOT_DIR/scripts/verify-playwright-release-results.cjs" --wrap --raw "$raw" --output "$envelope" --expected-sha "$EXPECTED_SHA" --suite "$SUITE" --phase "$phase" --runner vitest
  node "$ROOT_DIR/scripts/verify-playwright-release-results.cjs" --manifest "$ROOT_DIR/tests/e2e/release-suite-manifest.json" --result "$envelope" --expected-sha "$EXPECTED_SHA" --suite "$SUITE" --phase "$phase"
  [[ "$runner_exit" == 0 ]] || return "$runner_exit"
}

run_serial_vitest_phase() {
  local phase="$1"
  shift
  run_vitest_phase "$phase" --no-file-parallelism --maxWorkers=1 "$@"
}

run_release_load_phase() {
  local runner_exit=0
  local process_title="neryth-release-supervisor-$(openssl rand -hex 12)"
  local summary_hash=""
  local receipt=""
  local test_action=""
  local fault_environment=()
  test_action="$(release_test_control_action active-load-test)" || return 1
  if [[ "$test_action" == threshold-fail ]]; then
    fault_environment=(NERYTH_RELEASE_INTERNAL_LOAD_FAULT=threshold-fail-owned)
  fi
  ACTIVE_TEST_OWNER="$RUN_DIR/release-100vu-process-group.json"
  : > "$ACTIVE_TEST_OWNER"
  chmod 600 "$ACTIVE_TEST_OWNER"
  : > "$LOAD_RESULT_PATH"
  chmod 600 "$LOAD_RESULT_PATH"
  set +e
  (
    cd "$EMPTY_CWD"
    exec env -i \
      PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" \
      NERYTH_RELEASE_LOAD_IDENTITIES_FILE="$LOAD_IDENTITIES_PATH" \
      NERYTH_RELEASE_LOAD_SENTINEL_FILE="$LOAD_SENTINEL_PATH" \
      NERYTH_RELEASE_LOAD_RESULT_FILE="$LOAD_RESULT_PATH" \
      ${fault_environment[@]+"${fault_environment[@]}"} \
      node --title="$process_title" "$ROOT_DIR/scripts/guarded-process-group-supervisor.cjs" run "$ACTIVE_TEST_OWNER" -- \
      k6 run --quiet --no-color "$ROOT_DIR/stress-test/scripts/07-release-100vu.js"
  ) &
  ACTIVE_TEST_PID=$!
  ACTIVE_TEST_PID_MARKER="$(wait_for_pid_marker "$ACTIVE_TEST_PID" "$process_title")"
  if [[ -z "$ACTIVE_TEST_PID_MARKER" ]]; then
    if process_is_alive "$ACTIVE_TEST_PID"; then
      runner_exit=71
    else
      wait "$ACTIVE_TEST_PID"
      runner_exit=$?
      ACTIVE_TEST_PID=""
    fi
  else
    release_test_checkpoint active-load-test "$test_action"
    runner_exit=$?
  fi
  if [[ -n "$ACTIVE_TEST_PID" ]]; then
    if [[ "$runner_exit" == 0 ]]; then
      wait "$ACTIVE_TEST_PID"
      runner_exit=$?
    else
      terminate_recorded_tree "$ACTIVE_TEST_PID" "$ACTIVE_TEST_PID_MARKER" || runner_exit=91
      reap_recorded_pid "$ACTIVE_TEST_PID" || runner_exit=91
    fi
  fi
  if ! process_is_alive "$ACTIVE_TEST_PID"; then
    ACTIVE_TEST_PID=""
    ACTIVE_TEST_PID_MARKER=""
  fi
  [[ ! -e "$ACTIVE_TEST_OWNER" ]] || runner_exit=91
  [[ "$runner_exit" == 91 ]] || ACTIVE_TEST_OWNER=""
  set -e
  if [[ "$test_action" == threshold-fail ]]; then
    if [[ "$runner_exit" == 0 ]]; then
      echo "Release load threshold fault unexpectedly passed." >&2
      return 72
    fi
    printf 'RELEASE_LOAD_THRESHOLD_FAILURE status=%s\n' "$runner_exit"
    return "$runner_exit"
  fi
  [[ "$runner_exit" == 0 ]] || return "$runner_exit"
  [[ -s "$LOAD_RESULT_PATH" ]] || { echo "Release load profile did not produce a sanitized result." >&2; return 70; }
  chmod 600 "$LOAD_RESULT_PATH"
  receipt="$(env -i PATH="$PATH" HOME="${HOME:-}" RESULT_PATH="$LOAD_RESULT_PATH" EXPECTED_SHA="$EXPECTED_SHA" DIST_DIGEST="$RELEASE_LOAD_DIST_DIGEST" node -e '
const fs=require("node:fs");
const stat=fs.lstatSync(process.env.RESULT_PATH);
if(!stat.isFile()||stat.isSymbolicLink()||(stat.mode&0o777)!==0o600||(typeof process.getuid==="function"&&stat.uid!==process.getuid())) throw new Error("result ownership invalid");
const value=JSON.parse(fs.readFileSync(process.env.RESULT_PATH,"utf8"));
const m=value.metrics||{},mix=m.endpointMix||{},d=value.dataset||{},h=value.host||{},s=value.schedule||{};
if(value.schemaVersion!==1||value.profile!=="release-100vu"||value.expectedSha!==process.env.EXPECTED_SHA||value.distDigest!==process.env.DIST_DIGEST||value.claim!=="local production-built regression envelope; not capacity or SLA evidence") throw new Error("result attestation invalid");
if(d.identities!==100||d.assignments!==100||d.facilities!==11||d.workOrders!==220||d.notifications!==500||d.refreshTokens!==0) throw new Error("dataset receipt invalid");
if(s.requestWindow!=="5m"||s.schedulerDuration!=="5m10ms"||s.scheduledRps!==100||s.requestIterations!==30000) throw new Error("load schedule receipt invalid");
if(m.warmupIterations!==500||m.warmupFailures!==0||m.mainIterations!==30000||m.mainSchedulerPadding<1||m.mainSchedulerPadding>2||m.mainDropped!==0||!(m.mainP95Ms<400)||!(m.mainFailureRate<0.001)||!(m.mainHttpFailureRate<0.001)||m.main429s!==0||mix.facilities!==12000||mix.dashboard!==9000||mix.workOrders!==6000||mix.notifications!==3000) throw new Error("load thresholds invalid");
if(!/^[a-z0-9._-]+$/.test(h.os||"")||!/^[a-z0-9._-]+$/.test(h.arch||"")||!Number.isInteger(h.cpus)||h.cpus<1||!Number.isInteger(h.memoryBytes)||h.memoryBytes<1) throw new Error("host receipt invalid");
process.stdout.write([m.mainP95Ms,m.mainFailureRate,m.mainSchedulerPadding,h.os,h.arch,h.cpus,h.memoryBytes].join("\t"));
')"
  summary_hash="$(openssl dgst -sha256 "$LOAD_RESULT_PATH" | awk '{print $NF}')"
  [[ "$summary_hash" =~ ^[0-9a-f]{64}$ ]] || { echo "Release load summary digest failed." >&2; return 70; }
  local main_p95 main_failure scheduler_padding host_os host_arch host_cpus host_memory
  IFS=$'\t' read -r main_p95 main_failure scheduler_padding host_os host_arch host_cpus host_memory <<<"$receipt"
  printf 'RELEASE_LOAD_PASS claim=local-regression-envelope-not-capacity-or-sla sha=%s dist_digest=%s summary_digest=%s identities=100 facilities=11 work_orders=220 notifications=500 warmup_iterations=500 main_iterations=30000 scheduled_rps=100 duration=5m scheduler_padding=%s request_window=5m scheduler_duration=5m10ms dropped=0 p95_ms=%s failure_rate=%s http_429=0 mix=12000,9000,6000,3000 host_os=%s host_arch=%s host_cpus=%s host_memory_bytes=%s\n' \
    "$EXPECTED_SHA" "$RELEASE_LOAD_DIST_DIGEST" "$summary_hash" "$scheduler_padding" "$main_p95" "$main_failure" "$host_os" "$host_arch" "$host_cpus" "$host_memory"
}

reset_fixture() {
  fixture_command cleanup >/dev/null
  env -i PATH="$PATH" HOME="${HOME:-}" docker exec "$REDIS_ID" redis-cli FLUSHDB >/dev/null
  create_fixture
}

if [[ "$SUITE" == focused || "$SUITE" == all ]]; then
  echo "Release rehearsal phase: focused"
  run_playwright_phase focused tests/e2e/08-selected-facility-assets.spec.ts tests/e2e/09-personnel-invitation-delivery.spec.ts
fi
if [[ "$SUITE" == all ]]; then
  echo "Release rehearsal phase: fixture-reset"
  reset_fixture
  echo "Release rehearsal phase: backend-restart"
  restart_attested_backend
fi
if [[ "$SUITE" == full || "$SUITE" == all ]]; then
  echo "Release rehearsal phase: full"
  run_playwright_phase full
fi
if [[ "$SUITE" == isolation || "$SUITE" == all ]]; then
  echo "Release rehearsal phase: isolation"
  run_vitest_phase isolation src/services/emailDeliveryWebhook.integration.test.ts src/services/securityEventOutboxService.integration.test.ts src/__tests__/integration/tenant-rest-isolation.postgres.test.ts
fi
if [[ "$SUITE" == all ]]; then
  echo "Release rehearsal phase: postgres-core"
  run_serial_vitest_phase postgres-core \
    src/__tests__/integration/inventory-supplier-concurrency.postgres.test.ts \
    src/__tests__/integration/work-order-completion.postgres.test.ts \
    src/__tests__/integration/material-request-po-receipt.postgres.test.ts \
    src/__tests__/integration/pm-thresholds.postgres.test.ts \
    src/__tests__/integration/part-update.postgres.test.ts \
    src/__tests__/integration/purchase-order-cancel-receipt.postgres.test.ts \
    src/__tests__/workOrderMaterialCommandGuardMigrationContract.test.ts
  echo "Release rehearsal phase: mail-state"
  run_serial_vitest_phase mail-state \
    src/services/sendgridDeliverabilityMonitor.integration.test.ts \
    src/services/tenantAccessInvitationMigration.test.ts \
    src/services/emailSubmissionQuarantineMigration.test.ts
  echo "Release rehearsal phase: password-reset"
  provision_password_reset_database
  release_test_checkpoint password-reset-provisioned
  password_reset_db_command attest
  run_vitest_phase password-reset
  password_reset_db_command attest
  cleanup_password_reset_database
fi
if [[ "$SUITE" == ai-rag || "$SUITE" == all ]]; then
  echo "Release rehearsal phase: ai-rag"
  run_vitest_phase ai-rag src/__tests__/integration/ai-rag-security.test.ts src/__tests__/integration/ai-rag-release-gate.test.ts
fi
if [[ "$LOAD_PROFILE" == release-100vu ]]; then
  ACTIVE_LOAD_PROFILE=release-100vu
  echo "Release rehearsal phase: release-load-fixture-reset"
  reset_fixture
  echo "Release rehearsal phase: release-load-backend-restart"
  restart_attested_backend
  echo "Release rehearsal phase: release-100vu local regression envelope"
  run_release_load_phase
fi

echo "RELEASE_REHEARSAL_PASS sha=$EXPECTED_SHA suite=$SUITE load_profile=$LOAD_PROFILE"
