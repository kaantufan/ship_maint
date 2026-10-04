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
  local matches
  matches="$(docker ps -a --filter "name=^/${container_name}$" --format '{{.Names}}')" || return 1
  [[ -n "$matches" ]] || return 0
  [[ "$matches" == "$container_name" ]] || mobile_e2e_die "ambiguous container inventory for $container_name"
  mobile_e2e_assert_container_owned "$container_name" "$run_nonce" || return 1
  docker rm --force --volumes "$container_name" >/dev/null || return 1
  matches="$(docker ps -a --filter "name=^/${container_name}$" --format '{{.Names}}')" || return 1
  [[ -z "$matches" ]] || mobile_e2e_die "container $container_name remained after removal"
}

mobile_e2e_pid_identity() {
  local pid="$1"
  local expected_fragment="$2"
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || mobile_e2e_die 'invalid owned PID'
  kill -0 "$pid" >/dev/null 2>&1 || return 1
  local command started pgid token
  command="$(ps -p "$pid" -o command= 2>/dev/null)" || return 1
  started="$(ps -p "$pid" -o lstart= 2>/dev/null)" || return 1
  pgid="$(ps -p "$pid" -o pgid= 2>/dev/null | tr -d ' ')" || return 1
  [[ "$command" == *"$expected_fragment"* && -n "$started" && "$pgid" =~ ^[1-9][0-9]*$ ]] \
    || mobile_e2e_die "owned PID identity mismatch for $pid"
  token="$(printf '%s\0%s\0%s\0%s' "$pid" "$pgid" "$started" "$command" | shasum -a 256 | awk '{print $1}')" || return 1
  [[ "$token" =~ ^[0-9a-f]{64}$ ]] || mobile_e2e_die 'owned PID start token is invalid'
  printf '%s:%s\n' "$pgid" "$token"
}

mobile_e2e_stop_pid() {
  local pid="$1"
  local expected_identity="$2"
  local expected_fragment="$3"
  [[ -n "$pid" ]] || return 0
  if ! mobile_e2e_pid_is_alive "$pid"; then
    wait "$pid" 2>/dev/null || true
    return 0
  fi
  local observed
  observed="$(mobile_e2e_pid_identity "$pid" "$expected_fragment")" || return 1
  [[ "$observed" == "$expected_identity" ]] || mobile_e2e_die "refusing to stop reused or mismatched PID $pid"
  kill -TERM "$pid" >/dev/null 2>&1 || return 1
  for _ in {1..40}; do
    if ! mobile_e2e_pid_is_alive "$pid"; then
      wait "$pid" 2>/dev/null || true
      ! mobile_e2e_pid_is_alive "$pid"
      return
    fi
    sleep 0.1
  done
  observed="$(mobile_e2e_pid_identity "$pid" "$expected_fragment")" || return 1
  [[ "$observed" == "$expected_identity" ]] || mobile_e2e_die "owned PID identity changed before KILL for $pid"
  kill -KILL "$pid" >/dev/null 2>&1 || return 1
  for _ in {1..40}; do
    if ! mobile_e2e_pid_is_alive "$pid"; then
      wait "$pid" 2>/dev/null || true
      ! mobile_e2e_pid_is_alive "$pid"
      return
    fi
    sleep 0.1
  done
  mobile_e2e_die "owned PID $pid remained alive after KILL"
}

mobile_e2e_pid_is_alive() {
  local pid="$1"
  kill -0 "$pid" >/dev/null 2>&1 || return 1
  local state
  state="$(ps -p "$pid" -o state= 2>/dev/null)" || return 0
  [[ "${state// /}" != Z* ]]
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
  rm -rf -- "$real_root" || return 1
  [[ ! -e "$real_root" && ! -L "$real_root" ]] || mobile_e2e_die 'run root remained after exact cleanup'
}

mobile_e2e_inventory_owned_containers() {
  local run_nonce="$1"
  docker ps -a --filter "label=com.neryth.mobile-e2e.run=$run_nonce" --format '{{.Names}}'
}

mobile_e2e_failpoint() {
  local phase="$1"
  if [[ "${NERYTH_MOBILE_E2E_FAIL_AFTER:-}" == "$phase" ]]; then
    mobile_e2e_die "injected failure after $phase"
  fi
}

mobile_e2e_cleanup_exit_status() {
  local status
  for status in "$@"; do
    [[ "$status" =~ ^[0-9]+$ && "$status" -eq 0 ]] || return 1
  done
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
