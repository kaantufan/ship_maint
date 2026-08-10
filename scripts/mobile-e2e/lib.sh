#!/usr/bin/env bash

mobile_e2e_die() {
  printf 'mobile E2E: %s\n' "$1" >&2
  return 1
}

mobile_e2e_require_node_22() {
  local node22_bin_dir
  node22_bin_dir="$(dirname "$(npx --yes -p node@22.13.0 which node)")"
  export PATH="$node22_bin_dir:$PATH"
  [[ "$(node --version)" == 'v22.13.0' ]] || mobile_e2e_die 'Node 22.13.0 is required'
}

mobile_e2e_container_port() {
  local container_name="$1"
  local container_port="$2"
  local binding
  binding="$(docker port "$container_name" "$container_port/tcp")" || return 1
  if [[ ! "$binding" =~ ^127\.0\.0\.1:([0-9]+)$ ]]; then
    mobile_e2e_die "container $container_name is not bound to loopback"
    return 1
  fi
  printf '%s\n' "${BASH_REMATCH[1]}"
}

mobile_e2e_wait_container_port() {
  local container_name="$1"
  local container_port="$2"
  local observed=''
  for _ in {1..50}; do
    observed="$(mobile_e2e_container_port "$container_name" "$container_port" 2>/dev/null)" && {
      printf '%s\n' "$observed"
      return 0
    }
    [[ "$(docker inspect --format '{{.State.Running}}' "$container_name" 2>/dev/null)" == 'true' ]] \
      || mobile_e2e_die "container $container_name exited before publishing its loopback port"
    sleep 0.1
  done
  mobile_e2e_die "container $container_name did not publish its loopback port"
}

mobile_e2e_reserve_port() {
  node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{process.stdout.write(String(s.address().port));s.close()})"
}

mobile_e2e_assert_container_owned() {
  local container_name="$1"
  local run_nonce="$2"
  local observed
  observed="$(docker inspect --format '{{ index .Config.Labels "com.neryth.mobile-e2e.run" }}' "$container_name" 2>/dev/null)" || return 1
  if [[ "$observed" != "$run_nonce" ]]; then
    mobile_e2e_die "container ownership mismatch for $container_name"
    return 1
  fi
}

mobile_e2e_remove_container() {
  local container_name="$1"
  local run_nonce="$2"
  if docker inspect "$container_name" >/dev/null 2>&1; then
    mobile_e2e_assert_container_owned "$container_name" "$run_nonce"
    docker rm --force "$container_name" >/dev/null
  fi
}

mobile_e2e_stop_pid() {
  local pid="$1"
  local expected_fragment="$2"
  [[ -n "$pid" ]] || return 0
  if kill -0 "$pid" >/dev/null 2>&1; then
    local command
    command="$(ps -p "$pid" -o command= 2>/dev/null || true)"
    [[ "$command" == *"$expected_fragment"* ]] || mobile_e2e_die "refusing to stop unowned PID $pid"
    kill -TERM "$pid" >/dev/null 2>&1 || true
    for _ in {1..40}; do
      kill -0 "$pid" >/dev/null 2>&1 || return 0
      sleep 0.1
    done
    kill -KILL "$pid" >/dev/null 2>&1 || true
  fi
}

mobile_e2e_remove_run_root() {
  local run_root="$1"
  local repository_root="$2"
  [[ "$run_root" =~ ^(/private)?/tmp/neryth-mobile-e2e\.[0-9a-f]{32,64}$ ]] || mobile_e2e_die 'refusing broad run-root cleanup'
  [[ -d "$run_root" && ! -L "$run_root" ]] || return 0
  local real_root real_repository
  real_root="$(cd "$run_root" && pwd -P)"
  real_repository="$(cd "$repository_root" && pwd -P)"
  [[ "$real_root" == "$run_root" && "$real_root" != "$real_repository" && "$real_root" != "$HOME" && "$real_root" != '/' ]] \
    || mobile_e2e_die 'refusing unsafe run-root cleanup'
  rm -rf -- "$real_root"
}

mobile_e2e_failpoint() {
  local phase="$1"
  if [[ "${NERYTH_MOBILE_E2E_FAIL_AFTER:-}" == "$phase" ]]; then
    mobile_e2e_die "injected failure after $phase"
  fi
}

mobile_e2e_cleanup_exit_status() {
  local original_status="$1"
  local fixture_cleanup_status="$2"
  local verify_zero_status="$3"
  local residual_status="$4"
  if [[ "$original_status" -ne 0 || "$fixture_cleanup_status" -ne 0 || "$verify_zero_status" -ne 0 || "$residual_status" -ne 0 ]]; then
    return 1
  fi
  return 0
}

mobile_e2e_write_receipt() {
  local receipt_path="$1"
  local run_nonce="$2"
  local status="$3"
  local phase="$4"
  local commit_sha="$5"
  [[ "$run_nonce" =~ ^[0-9a-f]{32,64}$ ]] || mobile_e2e_die 'refusing receipt with invalid run nonce'
  [[ "$status" == 'PASS' || "$status" == 'FAILED' || "$status" == 'HELP' ]] || mobile_e2e_die 'refusing receipt with invalid status'
  [[ "$phase" =~ ^[a-z0-9-]+$ && "$commit_sha" =~ ^([0-9a-f]{40}|precommit)$ ]] \
    || mobile_e2e_die 'refusing receipt with invalid phase or commit'
  printf '{"runNonce":"%s","status":"%s","phase":"%s","commit":"%s"}\n' \
    "$run_nonce" "$status" "$phase" "$commit_sha" >"$receipt_path"
}
