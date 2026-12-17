#!/usr/bin/env bash
# Run a headless-Chromium script INSIDE the staging network (service "browser": candidate backend image + its Chromium).
# No port is opened for it; output is text only (PASS/FAIL per step), screenshots stay in volume neryth-staging_shots.
#   browse.sh                 -> flows.mjs (six roles login/dashboard/logout, password reset, registration mail)
#   browse.sh smoke.mjs       -> HTTP smoke
#   browse.sh my-script.mjs   -> any file you put in ops/staging/browse/ (import helpers from ./lib.mjs)
# Browser download needed: none (apk chromium + puppeteer-core are already in the image).
# Screenshots: docker run --rm -v neryth-staging_shots:/s alpine ls -R /s   |   docker cp via a throwaway container.
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"
ensure_deploy_user "$@"
script="${1:-flows.mjs}"
[[ "$script" =~ ^[A-Za-z0-9._-]+\.mjs$ ]] || die "script must be a plain file name inside ops/staging/browse/"
[ -f "${SCRIPT_DIR}/browse/${script}" ] || die "no such script: ops/staging/browse/${script}"
init_log "browse-${script%.mjs}"
frontend="$(dc ps -q frontend | head -n1)"
[ -n "$frontend" ] && [ "$(docker inspect --format '{{.State.Status}}' "$frontend")" = "running" ] || die "staging frontend is not running (run up.sh)"
# A fresh named volume is root-owned; the image runs as `node`, so screenshots failed with EACCES.
dc run --rm --no-deps -T --user 0:0 --entrypoint chown browser node:node /shots
log "running ${script} inside the stack against ${STG_URL}"
dc run --rm --no-deps -T browser "/opt/staging/browse/${script}"
