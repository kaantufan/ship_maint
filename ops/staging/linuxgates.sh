#!/usr/bin/env bash
# Runs, on Linux, the gates that cannot be measured on the Windows workstation (they need bash, jq, git and POSIX file
# modes): the root check:* scripts, the ops script tests and the backend vitest files that are red only on Windows.
# One throwaway container: no network, no docker socket, user `node`, 1 CPU; the clone is mounted read-only and the
# candidate commit is cloned inside. The tool image is the dbtests image plus Alpine's bash/jq/git/coreutils (the only
# download; down.sh removes it with the other neryth-staging-test:* tags).
# Usage: linuxgates.sh    (after dbtests.sh, which builds the test image). Prints PASS/FAIL per gate.
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"
ensure_deploy_user "$@"
[ "$#" = 0 ] || die "linuxgates.sh takes no arguments"
init_log linuxgates
wait_live_quiet
live_monitor_note
log_load "before"
need_cmd docker
GATES_IMAGE_NAME="${TEST_IMAGE_NAME}-gates4" # bump the suffix when the gates build in docker-compose.build.yml changes
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

step "live identity snapshot + preflight"
BEFORE="${TMP}/live-before.txt"; live_snapshot >"$BEFORE"
cd "$STG_DIR"
git merge-base --is-ancestor "$CANDIDATE_SHA" HEAD || die "clone HEAD does not contain the expected candidate ${CANDIDATE_SHA}"
docker image inspect "$TEST_IMAGE_NAME" >/dev/null 2>&1 || die "run dbtests.sh first: it builds ${TEST_IMAGE_NAME}"

step "tool image (test image + bash, jq, git, GNU coreutils)"
docker image inspect "$GATES_IMAGE_NAME" >/dev/null 2>&1 && log "image ${GATES_IMAGE_NAME} exists" || stg_build gates
live_guard "$BEFORE"

step "gates (serial, 1 CPU, no network; output reduced to PASS/FAIL and failing test names)"
set +e
timeout -k 30 5400 docker run --rm --init --network none --memory 3g --cpus 1 --cpu-shares 128 --oom-score-adj 500 \
    --label ops.neryth.linuxgates=1 -v "${STG_DIR}:/repo:ro" -e CANDIDATE_SHA="$CANDIDATE_SHA" -e ONLY="${ONLY:-}" \
    "$GATES_IMAGE_NAME" bash "/repo/${OPS_REL}/linuxgates-inner.sh"
RC=$?
set -e

step "live stack comparison"
log_load "end"
live_guard "$BEFORE"
[ "$RC" = "0" ] && log "LINUX GATES PASSED" || die "LINUX GATES NOT CLEAN (exit ${RC})"
