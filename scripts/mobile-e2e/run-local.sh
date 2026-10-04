#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
repository_root="$(cd "$script_dir/../.." && pwd -P)"
# shellcheck source=lib.sh
source "$script_dir/lib.sh"

android_control_timeout_seconds=30
bounded_command_runner="$repository_root/scripts/lib/run-bounded-command.sh"
[[ -f "$bounded_command_runner" && ! -L "$bounded_command_runner" ]] \
  || mobile_e2e_die 'Mobile E2E requires the repository bounded command runner'
run_bounded_process() {
  /bin/bash "$bounded_command_runner" "$@"
}
run_android_control() {
  run_bounded_process "$android_control_timeout_seconds" node "$script_dir/android-emulator-control.mjs" "$@"
}

capture_sync_state() {
  local status
  if (cd "$repository_root/backend" && run_bounded_process 30 node \
    node_modules/ts-node/dist/bin.js prisma/mobile-e2e-fixture.ts sync-state) \
      >"$sync_state.tmp" 2>/dev/null; then
    mv "$sync_state.tmp" "$sync_state"
  else
    status="$?"
    rm -f "$sync_state.tmp"
    printf '{"schemaVersion":1,"status":"UNAVAILABLE","exitCode":%s}\n' "$status" >"$sync_state"
  fi
}

pg_image_id='sha256:1d533553fefe4f12e5d80c7b80622ba0c382abb5758856f52983d8789179f0fb'
redis_image_id='sha256:6ab0b6e7381779332f97b8ca76193e45b0756f38d4c0dcda72dbb3c32061ab99'

if [[ "${1:-}" == '--help' ]]; then
  printf 'usage: run-local.sh [--ios-simulator|--android-emulator] --device-profile [phone|tablet]\nEnvironment: NERYTH_MOBILE_E2E_FAIL_AFTER=<phase>\n'
  exit 0
fi
native_mode=0
native_platform='NONE'
device_profile='NONE'
while [[ $# -gt 0 ]]; do
  case "$1" in
    --ios-simulator|--android-emulator)
      [[ "$native_mode" == 0 ]] || mobile_e2e_die 'run-local.sh accepts at most one exact native platform flag'
      native_mode=1
      [[ "$1" == '--ios-simulator' ]] && native_platform='IOS_SIMULATOR' || native_platform='ANDROID_EMULATOR'
      shift
      ;;
    --device-profile)
      [[ "$device_profile" == 'NONE' && $# -ge 2 ]] \
        || mobile_e2e_die 'device profile must be exactly phone or tablet'
      [[ "$2" =~ ^(phone|tablet)$ ]] || mobile_e2e_die 'device profile must be exactly phone or tablet'
      device_profile="$2"
      shift 2
      ;;
    *) mobile_e2e_die 'run-local.sh accepts one native platform and one device profile flag' ;;
  esac
done
if [[ "$native_mode" == 1 && "$device_profile" == 'NONE' ]]; then device_profile='phone'; fi
[[ "$native_mode" == 1 || "$device_profile" == 'NONE' ]] \
  || mobile_e2e_die 'device profile requires a native platform'

cd "$repository_root"
mobile_e2e_require_node_22
start_commit="$(git rev-parse --verify HEAD)"
start_tree="$(git rev-parse --verify 'HEAD^{tree}')"
[[ "$start_commit" =~ ^[0-9a-f]{40}$ && "$start_tree" =~ ^[0-9a-f]{40}$ ]] \
  || mobile_e2e_die 'Mobile E2E requires a committed Git source cut'
[[ -z "$(git status --porcelain=v1 --untracked-files=all)" ]] \
  || mobile_e2e_die 'Mobile E2E immutable evidence requires a clean committed worktree'
export NERYTH_MOBILE_E2E_SOURCE_COMMIT="$start_commit"
export NERYTH_MOBILE_E2E_SOURCE_TREE="$start_tree"
export NERYTH_MOBILE_E2E_NATIVE_MODE="$native_mode"
export NERYTH_MOBILE_E2E_NATIVE_PLATFORM="$native_platform"
export NERYTH_MOBILE_E2E_DEVICE_PROFILE="$device_profile"

run_nonce="$(openssl rand -hex 16)"
run_root="/private/tmp/neryth-mobile-e2e.$run_nonce"
pg_name="neryth-mobile-e2e-pg-$run_nonce"
redis_name="neryth-mobile-e2e-redis-$run_nonce"
api_pid=''
gateway_pid=''
api_pid_identity=''
gateway_pid_identity=''
fixture_created=0
cleanup_started=0
camera_hash_diagnostic_pending=0
run_status='FAILED'
phase='initialize'
manifest_path="$run_root/manifest.json"
backend_log="$run_root/backend.log"
gateway_log="$run_root/gateway.log"
verification_log="$run_root/verification.json"
cleanup_log="$run_root/cleanup.json"
source_inventory="$run_root/source-inventory.json"
config_path="$run_root/config.json"
scope_before="$run_root/scope-before.json"
scope_after="$run_root/scope-after.json"
sync_state="$run_root/sync-state.json"
postgres_race_raw="$run_root/postgres-race.raw.json"
postgres_race_summary="$run_root/postgres-race.json"
process_identity_path="$run_root/process-identity.json"
native_dir="$run_root/native"
native_summary="$native_dir/native-summary.json"
native_db_verification="$native_dir/native-db-verification.json"
simulator_identity="$native_dir/simulator.json"
simulator_cleanup="$native_dir/simulator-cleanup.json"
generated_ios_marker="$native_dir/generated-ios.json"
generated_ios_cleanup="$native_dir/generated-ios-cleanup.json"
android_emulator_identity="$native_dir/android-emulator.json"
android_emulator_cleanup="$native_dir/android-emulator-cleanup.json"
generated_android_marker="$native_dir/generated-android.json"
generated_android_cleanup="$native_dir/generated-android-cleanup.json"
native_stage_ids=(offline relaunch reconnect account multi-work multipart-checkpoint multipart-conflict approval device-delivery accessibility)
native_stage_flows=(
  'P0 offline submit'
  'P0 durable relaunch recovery'
  'P0 reconnect to immutable applied receipt'
  'P1 account read-only privacy recovery'
  'P1 multi work and facility isolation'
  'P1 multipart checkpoint before relaunch'
  'P1 multipart relaunch and conflict recovery'
  'P1 supervisor operational approval'
  'P1 device deep link and push recovery'
  'P1 accessibility RTL and responsive layout'
)

mkdir -m 700 "$run_root"
mkdir -m 700 "$run_root/secrets" "$run_root/storage"
umask 077
: > "$manifest_path"
: > "$backend_log"
printf 'Mobile E2E gateway lifecycle initialized; process not started\n' > "$gateway_log"
: > "$verification_log"
: > "$cleanup_log"
printf '{"schemaVersion":1,"status":"NOT_REQUESTED"}\n' >"$sync_state"
chmod 600 "$manifest_path" "$backend_log" "$gateway_log" "$verification_log" "$cleanup_log"

cleanup() {
  local original_status="$1"
  [[ "$cleanup_started" == 0 ]] || return "$original_status"
  cleanup_started=1
  set +e
  local primary_phase="$phase" cleanup_phase='complete'
  local process_status=0 scope_status=0 fixture_cleanup_status=0 verify_zero_status=0
  local docker_log_status=0 container_status=0 inventory_status=0 source_status=0
  local redaction_status=0 artifact_status=0 run_root_status=0 validator_status=0
  local maestro_summary_validation_status=0
  local native_device_status=0 native_tree_status=0
  if [[ "$native_platform" == 'IOS_SIMULATOR' ]]; then
    mkdir -p "$native_dir" || native_device_status=1
    chmod 700 "$native_dir" 2>/dev/null || native_device_status=1
    node "$script_dir/simulator-control.mjs" cleanup "$simulator_identity" \
      >"$simulator_cleanup" 2>>"$cleanup_log" || native_device_status=1
    node "$script_dir/generated-ios-control.mjs" cleanup "$repository_root" "$generated_ios_marker" \
      >"$generated_ios_cleanup" 2>>"$cleanup_log" || native_tree_status=1
  elif [[ "$native_platform" == 'ANDROID_EMULATOR' ]]; then
    mkdir -p "$native_dir" || native_device_status=1
    chmod 700 "$native_dir" 2>/dev/null || native_device_status=1
    local android_cleanup_command='cleanup'
    local -a android_cleanup_args=("$android_emulator_identity")
    if [[ -s "$android_emulator_cleanup" ]]; then
      android_cleanup_command='verify-cleanup'
      android_cleanup_args+=("$android_emulator_cleanup")
    fi
    if run_android_control "$android_cleanup_command" \
      "${android_cleanup_args[@]}" >"$android_emulator_cleanup.outer" 2>>"$backend_log"; then
      mv "$android_emulator_cleanup.outer" "$android_emulator_cleanup" || native_device_status=1
    else
      native_device_status=1
    fi
    if run_bounded_process "$android_control_timeout_seconds" node \
      "$script_dir/generated-android-control.mjs" cleanup "$repository_root" "$generated_android_marker" \
      >"$generated_android_cleanup.outer" 2>>"$backend_log"; then
      mv "$generated_android_cleanup.outer" "$generated_android_cleanup" || native_tree_status=1
    else
      native_tree_status=1
    fi
    [[ ! -e "$repository_root/mobile/android" && ! -L "$repository_root/mobile/android" ]] || native_tree_status=1
  fi
  if ! mobile_e2e_stop_pid "$gateway_pid" "$gateway_pid_identity" 'https-gateway.mjs'; then process_status=1; fi
  if ! mobile_e2e_stop_pid "$api_pid" "$api_pid_identity" 'dist/index.js'; then process_status=1; fi
  if [[ -n "$gateway_pid" ]] && kill -0 "$gateway_pid" >/dev/null 2>&1; then process_status=1; fi
  if [[ -n "$api_pid" ]] && kill -0 "$api_pid" >/dev/null 2>&1; then process_status=1; fi
  if [[ "$fixture_created" == 1 ]]; then
    if [[ "$original_status" -ne 0 && "$native_platform" != 'NONE' ]]; then
      capture_sync_state || artifact_status=1
    fi
    (cd "$repository_root" && npm --prefix backend run --silent mobile:e2e:fixture:scope-state >"$scope_after" 2>>"$backend_log")
    scope_status="$?"
    if [[ "$scope_status" -eq 0 ]] && ! cmp -s "$scope_before" "$scope_after"; then scope_status=1; fi
    if [[ "$scope_status" -eq 0 && -s "$verification_log" ]]; then
      node "$script_dir/evidence-receipt.mjs" finalize-scope --verification "$verification_log" \
        >>"$backend_log" 2>&1 || scope_status=1
    elif [[ "$scope_status" -eq 0 && "$primary_phase" == 'complete' ]]; then
      scope_status=1
    fi
    (cd "$repository_root" && npm --prefix backend run mobile:e2e:fixture:cleanup >/dev/null 2>>"$backend_log")
    fixture_cleanup_status="$?"
    (cd "$repository_root" && npm --prefix backend run --silent mobile:e2e:fixture:verify-zero >"$cleanup_log" 2>>"$backend_log")
    verify_zero_status="$?"
    if [[ "${NERYTH_MOBILE_E2E_TEST_CLEANUP_FAILURE:-}" == 'NERYTH_DISPOSABLE_CLEANUP_FAILURE' ]]; then
      fixture_cleanup_status=97
      printf 'injected disposable cleanup status: 97\n' >>"$cleanup_log"
    fi
  fi
  local present
  present="$(docker ps -a --filter "name=^/${pg_name}$" --format '{{.Names}}')"
  if [[ "$?" -ne 0 ]]; then docker_log_status=1
  elif [[ "$present" == "$pg_name" ]] && ! docker logs "$pg_name" --tail 100 >>"$backend_log" 2>&1; then docker_log_status=1; fi
  present="$(docker ps -a --filter "name=^/${redis_name}$" --format '{{.Names}}')"
  if [[ "$?" -ne 0 ]]; then docker_log_status=1
  elif [[ "$present" == "$redis_name" ]] && ! docker logs "$redis_name" --tail 50 >>"$backend_log" 2>&1; then docker_log_status=1; fi
  mobile_e2e_remove_container "$redis_name" "$run_nonce" || container_status=1
  mobile_e2e_remove_container "$pg_name" "$run_nonce" || container_status=1
  local residual
  residual="$(mobile_e2e_inventory_owned_containers "$run_nonce" 2>>"$cleanup_log")"
  inventory_status="$?"
  if [[ "$inventory_status" -eq 0 && -n "$residual" ]]; then
    printf 'run-owned containers remain: %s\n' "$residual" >>"$cleanup_log"
    inventory_status=1
  fi

  node "$script_dir/evidence-receipt.mjs" verify-source \
    --repository "$repository_root" --inventory "$source_inventory" \
    --commit "$start_commit" --tree "$start_tree" \
    --pg-image "$pg_image_id" --redis-image "$redis_image_id" >>"$cleanup_log" 2>&1
  source_status="$?"

  local artifact_root artifact_dir
  artifact_root='/private/tmp/neryth-mobile-e2e-reports'
  if [[ -n "${NERYTH_MOBILE_E2E_ARTIFACT_ROOT:-}" && "$NERYTH_MOBILE_E2E_ARTIFACT_ROOT" != "$artifact_root" ]]; then
    artifact_status=1
  fi
  artifact_dir="$artifact_root/$start_commit/$run_nonce"
  if [[ "$artifact_status" -eq 0 ]]; then
    for directory in "$artifact_root" "$artifact_root/$start_commit"; do
      if [[ -L "$directory" ]]; then artifact_status=1; break; fi
      mkdir -p "$directory" || { artifact_status=1; break; }
      chmod 700 "$directory" || { artifact_status=1; break; }
      [[ -d "$directory" && ! -L "$directory" ]] || { artifact_status=1; break; }
    done
  fi
  if [[ "$artifact_status" -eq 0 ]]; then
    mkdir -m 700 "$artifact_dir" || artifact_status=1
  fi

  local -a redactor_secret_args=()
  local secret_file
  for secret_file in "$run_root/secrets/postgres_password" "$run_root/secrets/capability_secret" \
      "$run_root/secrets/jwt_secret" "$run_root/secrets/audit_password" \
      "$run_root/secrets/admin_jwt_secret" "$run_root/secrets/admin_session_hmac_secret"; do
    [[ -f "$secret_file" && ! -L "$secret_file" ]] && redactor_secret_args+=(--secret-file "$secret_file")
  done
  if [[ "$artifact_status" -eq 0 ]]; then
    node "$script_dir/redact-evidence.mjs" --input "$backend_log" --output "$artifact_dir/backend.redacted.log" "${redactor_secret_args[@]+"${redactor_secret_args[@]}"}" \
      || redaction_status=1
    node "$script_dir/redact-evidence.mjs" --input "$gateway_log" --output "$artifact_dir/gateway.redacted.log" "${redactor_secret_args[@]+"${redactor_secret_args[@]}"}" \
      || redaction_status=1
    for copy_spec in \
      "$verification_log:verification.json" "$cleanup_log:cleanup.json" "$source_inventory:source-inventory.json" \
      "$manifest_path:manifest.json" "$config_path:config.json" "$scope_before:scope-before.json" "$scope_after:scope-after.json" \
      "$sync_state:sync-state.json" \
      "$postgres_race_summary:postgres-race.json"; do
      local source_file="${copy_spec%%:*}" target_name="${copy_spec#*:}"
      if [[ ( "$target_name" == 'manifest.json' || "$target_name" == 'verification.json' ) \
          && -f "$source_file" && ! -L "$source_file" \
          && ! -s "$source_file" && "$primary_phase" != 'complete' ]]; then
        continue
      fi
      if [[ -f "$source_file" && ! -L "$source_file" ]]; then
        node "$script_dir/redact-evidence.mjs" --input "$source_file" --output "$artifact_dir/$target_name" "${redactor_secret_args[@]+"${redactor_secret_args[@]}"}" \
          || redaction_status=1
      elif [[ "$primary_phase" == 'complete' ]]; then
        artifact_status=1
      fi
    done
    if [[ "$native_platform" != 'ANDROID_EMULATOR' ]]; then
      if [[ -f "$process_identity_path" && ! -L "$process_identity_path" ]]; then
        node "$script_dir/redact-evidence.mjs" --input "$process_identity_path" \
          --output "$artifact_dir/process-identity.json" "${redactor_secret_args[@]+"${redactor_secret_args[@]}"}" || redaction_status=1
      elif [[ "$primary_phase" == 'complete' ]]; then
        artifact_status=1
      fi
    fi
    if [[ "$native_platform" == 'IOS_SIMULATOR' ]]; then
      for copy_spec in \
        "$native_summary:native-summary.json" "$native_db_verification:native-db-verification.json" \
        "$native_dir/conflict-injection.json:conflict-injection.json" \
        "$simulator_identity:simulator.json" "$simulator_cleanup:simulator-cleanup.json" \
        "$generated_ios_cleanup:generated-ios-cleanup.json" \
        "$native_dir/xcode-build-settings.log:xcode-build-settings.redacted.log" \
        "$native_dir/xcode-package-resolution.log:xcode-package-resolution.redacted.log" \
        "$native_dir/xcodebuild-tail.log:xcodebuild-tail.redacted.log" \
        "$native_dir/simulator-signing.log:simulator-signing.redacted.log" \
        "$native_dir/autofill-setup.log:ios-autofill-setup.redacted.log" \
        "$native_dir/ios-startup-probe.log:ios-startup-probe.redacted.log" \
        "$native_dir/ios-startup-large.log:ios-startup-large.redacted.log" \
        "$native_dir/ios-startup-accessibility-extra-extra-extra-large.log:ios-startup-accessibility.redacted.log" \
        "$native_dir/autofill-setup/result.json:ios-autofill-setup.json" \
        "$native_dir/autofill-setup/before.json:ios-autofill-before.json" \
        "$native_dir/autofill-setup/after.json:ios-autofill-after.json" \
        "$native_dir/autofill-setup/after-reopen.json:ios-autofill-after-reopen.json" \
        "$native_dir/prebuild.log:prebuild.redacted.log" "$native_dir/pods.log:pods.redacted.log"; do
        local source_file="${copy_spec%%:*}" target_name="${copy_spec#*:}"
        if [[ -f "$source_file" && ! -L "$source_file" ]]; then
          node "$script_dir/redact-evidence.mjs" --input "$source_file" --output "$artifact_dir/$target_name" "${redactor_secret_args[@]+"${redactor_secret_args[@]}"}" \
            || redaction_status=1
        elif [[ "$primary_phase" == 'complete' ]]; then
          artifact_status=1
        fi
      done
      local native_stage
      for native_stage in "${native_stage_ids[@]}"; do
        for copy_spec in \
          "$native_dir/maestro-$native_stage.xml:maestro-$native_stage.xml" \
          "$native_dir/maestro-$native_stage.raw.log:maestro-$native_stage.redacted.log"; do
          local source_file="${copy_spec%%:*}" target_name="${copy_spec#*:}"
          if [[ -f "$source_file" && ! -L "$source_file" ]]; then
            node "$script_dir/redact-evidence.mjs" --input "$source_file" --output "$artifact_dir/$target_name" "${redactor_secret_args[@]+"${redactor_secret_args[@]}"}" \
              || redaction_status=1
          elif [[ "$primary_phase" == 'complete' ]]; then artifact_status=1; fi
        done
      done
      for copy_spec in "$native_dir/ios-final.png:ios-final.png" \
        "$native_dir/autofill-setup/after-reopen.png:ios-autofill-after-reopen.png"; do
        local source_file="${copy_spec%%:*}" target_name="${copy_spec#*:}"
        if [[ -f "$source_file" && ! -L "$source_file" ]]; then
          cp "$source_file" "$artifact_dir/$target_name" || artifact_status=1
          chmod 600 "$artifact_dir/$target_name" || artifact_status=1
        elif [[ "$primary_phase" == 'complete' ]]; then
          artifact_status=1
        fi
      done
      for copy_spec in \
        "$native_dir/maestro-ios-failure-stage.json:maestro-failure-stage.json"; do
        local source_file="${copy_spec%%:*}" target_name="${copy_spec#*:}"
        if [[ -f "$source_file" && ! -L "$source_file" && "$(stat -f '%z' "$source_file")" -le 1024 ]]; then
          node "$script_dir/redact-evidence.mjs" --input "$source_file" --output "$artifact_dir/$target_name" "${redactor_secret_args[@]+"${redactor_secret_args[@]}"}" \
            || redaction_status=1
        fi
      done
      local failure_screenshot="$native_dir/maestro-ios-failure.png"
      if [[ -f "$failure_screenshot" && ! -L "$failure_screenshot" \
          && "$(stat -f '%z' "$failure_screenshot")" -le 8388608 ]]; then
        cp "$failure_screenshot" "$artifact_dir/maestro-failure.png" || artifact_status=1
        chmod 600 "$artifact_dir/maestro-failure.png" || artifact_status=1
      fi
      local meter_screenshot="$native_dir/maestro-debug/offline/P0 offline submit/takeScreenshot/ios-meter-checkpoint.png"
      if [[ -f "$meter_screenshot" && ! -L "$meter_screenshot" \
          && "$(stat -f '%z' "$meter_screenshot")" -le 8388608 ]]; then
        cp "$meter_screenshot" "$artifact_dir/ios-meter-checkpoint.png" || artifact_status=1
        chmod 600 "$artifact_dir/ios-meter-checkpoint.png" || artifact_status=1
      fi
    elif [[ "$native_platform" == 'ANDROID_EMULATOR' ]]; then
      for copy_spec in \
        "$native_summary:native-summary.json" "$native_db_verification:native-db-verification.json" \
        "$native_dir/conflict-injection.json:conflict-injection.json" \
        "$android_emulator_identity:android-emulator.json" \
        "$android_emulator_cleanup:android-emulator-cleanup.json" \
        "$generated_android_cleanup:generated-android-cleanup.json" \
        "$native_dir/android-build-template-provenance.json:android-build-template-provenance.json" \
        "$native_dir/android-sdk-inventory.json:android-sdk-inventory.json" \
        "$native_dir/android-debug-manifest.xml:android-debug-manifest.xml" \
        "$native_dir/android-native-libs-sha256.json:android-native-libs-sha256.json" \
        "$native_dir/android-adb-reverse.txt:android-adb-reverse.txt" \
        "$native_dir/android-debug-network-security.xml:android-debug-network-security.xml"; do
        local source_file="${copy_spec%%:*}" target_name="${copy_spec#*:}"
        if [[ -f "$source_file" && ! -L "$source_file" ]]; then
          node "$script_dir/redact-evidence.mjs" --input "$source_file" --output "$artifact_dir/$target_name" "${redactor_secret_args[@]+"${redactor_secret_args[@]}"}" \
            || redaction_status=1
        elif [[ "$primary_phase" == 'complete' ]]; then
          artifact_status=1
        fi
      done
      local native_stage
      for native_stage in "${native_stage_ids[@]}"; do
        for copy_spec in \
          "$native_dir/maestro-android-$native_stage.xml:maestro-$native_stage.xml" \
          "$native_dir/maestro-android-$native_stage.raw.log:maestro-$native_stage.redacted.log"; do
          local source_file="${copy_spec%%:*}" target_name="${copy_spec#*:}"
          if [[ -f "$source_file" && ! -L "$source_file" ]]; then
            node "$script_dir/redact-evidence.mjs" --input "$source_file" --output "$artifact_dir/$target_name" "${redactor_secret_args[@]+"${redactor_secret_args[@]}"}" \
              || redaction_status=1
          elif [[ "$primary_phase" == 'complete' ]]; then artifact_status=1; fi
        done
      done
      for copy_spec in \
        "$native_dir/maestro-android-failure-stage.json:maestro-failure-stage.json" \
        "$native_dir/maestro-android-failure-ui.xml:maestro-failure-ui.xml" \
        "$native_dir/android-failure-tombstone.raw.log:android-failure-tombstone.redacted.log" \
        "$native_dir/android-failure-application-exit-info.raw.log:android-failure-application-exit-info.redacted.log" \
        "$native_dir/android-failure-logcat.raw.log:android-failure-logcat.redacted.log"; do
        local source_file="${copy_spec%%:*}" target_name="${copy_spec#*:}"
        if [[ -f "$source_file" && ! -L "$source_file" ]]; then
          node "$script_dir/redact-evidence.mjs" --input "$source_file" --output "$artifact_dir/$target_name" "${redactor_secret_args[@]+"${redactor_secret_args[@]}"}" \
            || redaction_status=1
        fi
      done
      for copy_spec in \
        "$native_dir/android-debug-ca.crt:android-debug-ca.crt" \
        "$native_dir/android-avd-config.ini:android-avd-config.ini" \
        "$native_dir/android-final.png:android-final.png" \
        "$native_dir/android-debug-scan.json:android-debug-scan.json" \
        "$native_dir/index.android.bundle:index.android.bundle" \
        "$native_dir/neryth-debug.apk:neryth-debug.apk" \
        "$native_dir/android-release-scan.json:android-release-scan.json" \
        "$native_dir/neryth-release-boundary.apk:neryth-release-boundary.apk" \
        "$native_dir/neryth-release-boundary.aab:neryth-release-boundary.aab" \
        "$native_dir/android-package-provenance.json:android-package-provenance.json"; do
        local source_file="${copy_spec%%:*}" target_name="${copy_spec#*:}"
        if [[ -f "$source_file" && ! -L "$source_file" ]]; then
          cp "$source_file" "$artifact_dir/$target_name" || artifact_status=1
          chmod 600 "$artifact_dir/$target_name" || artifact_status=1
        elif [[ "$primary_phase" == 'complete' ]]; then
          artifact_status=1
        fi
      done
      local source_file="$native_dir/maestro-android-failure.png"
      if [[ -f "$source_file" && ! -L "$source_file" ]]; then
        cp "$source_file" "$artifact_dir/maestro-failure.png" || artifact_status=1
        chmod 600 "$artifact_dir/maestro-failure.png" || artifact_status=1
      fi
    fi
    if [[ "$native_platform" == 'IOS_SIMULATOR' || "$native_platform" == 'ANDROID_EMULATOR' ]]; then
      local maestro_stage expected_flow redacted_junit stage_index
      for stage_index in "${!native_stage_ids[@]}"; do
        maestro_stage="${native_stage_ids[$stage_index]}"
        expected_flow="${native_stage_flows[$stage_index]}"
        redacted_junit="$artifact_dir/maestro-$maestro_stage.xml"
        if [[ -f "$redacted_junit" && ! -L "$redacted_junit" ]]; then
          if ! node "$script_dir/evidence-receipt.mjs" maestro-junit-cleanup \
            --input "$redacted_junit" \
            --output "$artifact_dir/maestro-$maestro_stage-summary.json" \
            --expected-flow "$expected_flow"; then
            maestro_summary_validation_status=1
          fi
        elif [[ "$primary_phase" == 'complete' ]]; then
          artifact_status=1
        fi
      done
    fi
  fi
  [[ "$maestro_summary_validation_status" -eq 0 ]] || redaction_status=1

  local manifest_sha='0' config_sha='0' source_sha='0' scope_sha='0'
  [[ -f "$manifest_path" ]] && manifest_sha="$(shasum -a 256 "$manifest_path" | awk '{print $1}')"
  [[ -f "$artifact_dir/config.json" ]] && config_sha="$(shasum -a 256 "$artifact_dir/config.json" | awk '{print $1}')"
  [[ -f "$source_inventory" ]] && source_sha="$(node -e 'const fs=require("fs");process.stdout.write(JSON.parse(fs.readFileSync(process.argv[1],"utf8")).sourceSha256)' "$source_inventory" 2>/dev/null)"
  if [[ -f "$artifact_dir/scope-before.json" && -f "$artifact_dir/scope-after.json" ]] \
      && cmp -s "$artifact_dir/scope-before.json" "$artifact_dir/scope-after.json"; then
    scope_sha="$(shasum -a 256 "$artifact_dir/scope-before.json" | awk '{print $1}')"
  fi
  [[ "$manifest_sha" =~ ^[0-9a-f]{64}$ && "$config_sha" =~ ^[0-9a-f]{64}$ \
      && "$source_sha" =~ ^[0-9a-f]{64}$ && "$scope_sha" =~ ^[0-9a-f]{64}$ ]] \
    || artifact_status=1

  if [[ "$native_device_status" -eq 0 && "$native_tree_status" -eq 0 && "$process_status" -eq 0 ]]; then
    mobile_e2e_remove_run_root "$run_root" "$repository_root" || run_root_status=1
    [[ ! -e "$run_root" && ! -L "$run_root" ]] || run_root_status=1
  else
    printf 'Preserving the private run root because owned runtime cleanup could not be attested\n' \
      >>"$cleanup_log"
    run_root_status=1
  fi
  if [[ -n "$gateway_pid" ]] && kill -0 "$gateway_pid" >/dev/null 2>&1; then process_status=1; fi
  if [[ -n "$api_pid" ]] && kill -0 "$api_pid" >/dev/null 2>&1; then process_status=1; fi
  residual="$(mobile_e2e_inventory_owned_containers "$run_nonce" 2>/dev/null)"
  [[ "$?" -eq 0 && -z "$residual" ]] || inventory_status=1
  [[ -z "$(git -C "$repository_root" status --porcelain=v1 --untracked-files=all 2>/dev/null)"
      && "$(git -C "$repository_root" rev-parse HEAD 2>/dev/null)" == "$start_commit"
      && "$(git -C "$repository_root" rev-parse 'HEAD^{tree}' 2>/dev/null)" == "$start_tree" ]] || source_status=1

  if ! mobile_e2e_cleanup_exit_status "$original_status" "$native_device_status" "$native_tree_status" "$process_status" "$scope_status" \
      "$fixture_cleanup_status" "$verify_zero_status" "$docker_log_status" "$container_status" \
      "$inventory_status" "$source_status" "$redaction_status" "$artifact_status" "$run_root_status"; then
    run_status='FAILED'
  fi
  if ! mobile_e2e_cleanup_exit_status "$native_device_status" "$native_tree_status" "$process_status" "$scope_status" "$fixture_cleanup_status" \
      "$verify_zero_status" "$docker_log_status" "$container_status" "$inventory_status" \
      "$source_status" "$redaction_status" "$artifact_status" "$run_root_status"; then
    cleanup_phase='cleanup-failed'
  fi

  if [[ "$artifact_status" -eq 0 ]]; then
    local pg_passed=0 pg_total=0 pg_failed=1
    local native_receipt='{"requested":false,"platform":null,"deviceProfile":null,"status":"NOT_REQUESTED"}'
    if [[ -f "$artifact_dir/postgres-race.json" ]]; then
      pg_passed="$(node -e 'const v=require(process.argv[1]);process.stdout.write(String(v.passed))' "$artifact_dir/postgres-race.json" 2>/dev/null)"
      pg_total="$(node -e 'const v=require(process.argv[1]);process.stdout.write(String(v.total))' "$artifact_dir/postgres-race.json" 2>/dev/null)"
      pg_failed="$(node -e 'const v=require(process.argv[1]);process.stdout.write(String(v.failed))' "$artifact_dir/postgres-race.json" 2>/dev/null)"
    fi
    if [[ "$native_mode" == 1 ]]; then
      native_receipt="{\"requested\":true,\"platform\":\"$native_platform\",\"deviceProfile\":\"$device_profile\",\"status\":\"FAILED\"}"
      if [[ -f "$artifact_dir/native-summary.json" && -f "$artifact_dir/native-db-verification.json" \
          && "$(node -e 'const a=require(process.argv[1]),d=require(process.argv[2]);process.stdout.write(a.status === "PASS" && d.status === "PASS" ? "PASS" : "FAILED")' "$artifact_dir/native-summary.json" "$artifact_dir/native-db-verification.json" 2>/dev/null)" == 'PASS' \
          && "$native_device_status" -eq 0 && "$native_tree_status" -eq 0 ]]; then
        native_receipt="{\"requested\":true,\"platform\":\"$native_platform\",\"deviceProfile\":\"$device_profile\",\"status\":\"PASS\"}"
      fi
    fi
    printf '{"runNonce":"%s","status":"%s","primaryPhase":"%s","cleanupPhase":"%s","commit":"%s","tree":"%s","sourceSha256":"%s","manifestSha256":"%s","configSha256":"%s","scopeDigestSha256":"%s","pgImage":"%s","redisImage":"%s","sourceVerified":%s,"redactionValidated":%s,"native":%s,"postgresRace":{"passed":%s,"total":%s,"failed":%s},"cleanupStatuses":{"process":%s,"scope":%s,"fixture":%s,"verifyZero":%s,"dockerLogs":%s,"container":%s,"inventory":%s,"source":%s,"redaction":%s,"artifact":%s,"runRoot":%s,"nativeDevice":%s,"nativeTree":%s}}\n' \
      "$run_nonce" "$run_status" "$primary_phase" "$cleanup_phase" "$start_commit" "$start_tree" \
      "$source_sha" "$manifest_sha" "$config_sha" "$scope_sha" "$pg_image_id" "$redis_image_id" \
      "$([[ "$source_status" -eq 0 ]] && printf true || printf false)" \
      "$([[ "$redaction_status" -eq 0 ]] && printf true || printf false)" \
      "$native_receipt" "$pg_passed" "$pg_total" "$pg_failed" "$process_status" "$scope_status" "$fixture_cleanup_status" \
      "$verify_zero_status" "$docker_log_status" "$container_status" "$inventory_status" "$source_status" \
      "$redaction_status" "$artifact_status" "$run_root_status" "$native_device_status" "$native_tree_status" >"$artifact_dir/run-metadata.json"
    chmod 600 "$artifact_dir/run-metadata.json"
    node "$script_dir/evidence-receipt.mjs" create-receipt --metadata "$artifact_dir/run-metadata.json" \
      --artifact-dir "$artifact_dir" --output "$artifact_dir/receipt.json" || validator_status=1
    if [[ "$validator_status" -eq 0 ]]; then
      local receipt_validation_args=()
      [[ "$run_status" == 'PASS' ]] && receipt_validation_args+=(--require-pass)
      node "$script_dir/evidence-receipt.mjs" validate-receipt --receipt "$artifact_dir/receipt.json" \
        --artifact-dir "$artifact_dir" --expected-commit "$start_commit" \
        "${receipt_validation_args[@]+"${receipt_validation_args[@]}"}" || validator_status=1
    fi
    if [[ "$validator_status" -ne 0 ]]; then
      rm -f "$artifact_dir/receipt.json"
      run_status='FAILED'
      cleanup_phase='cleanup-failed'
    fi
  else
    validator_status=1
  fi

  if [[ "$run_status" != 'PASS' || "$validator_status" -ne 0 ]]; then
    printf 'mobile E2E failed; redacted evidence: %s\n' "$artifact_dir" >&2
    return 1
  else
    printf 'mobile E2E PASS; redacted evidence: %s\n' "$artifact_dir"
  fi
  return 0
}
trap 'original_status=$?; trap - EXIT; cleanup "$original_status"; exit $?' EXIT
trap 'exit 130' INT TERM

node "$script_dir/evidence-receipt.mjs" capture-source \
  --repository "$repository_root" --output "$source_inventory" \
  --commit "$start_commit" --tree "$start_tree" \
  --pg-image "$pg_image_id" --redis-image "$redis_image_id"

if [[ -n "${NERYTH_MOBILE_E2E_TEST_CLEANUP_FAILURE:-}"
    && "${NERYTH_MOBILE_E2E_TEST_CLEANUP_FAILURE}" != 'NERYTH_DISPOSABLE_CLEANUP_FAILURE' ]]; then
  mobile_e2e_die 'invalid disposable cleanup failure sentinel'
fi

phase='toolchain'
command -v docker >/dev/null || mobile_e2e_die 'Docker is required'
[[ "$(docker context show)" == 'colima' ]] || mobile_e2e_die 'Expected the isolated colima Docker context'

for image_id in "$pg_image_id" "$redis_image_id"; do
  observed="$(docker image inspect "$image_id" --format '{{.Id}} {{.Os}}/{{.Architecture}}')"
  [[ "$observed" == "$image_id linux/arm64" ]] || mobile_e2e_die "cached image identity mismatch: $image_id"
done

postgres_password="$(openssl rand -hex 32)"
capability_secret="$(openssl rand -hex 32)"
jwt_secret="$(openssl rand -hex 32)"
audit_password="$(openssl rand -base64 24 | tr -d '\n=/+')Aa1!"
printf '%s\n' "$postgres_password" >"$run_root/secrets/postgres_password"
printf '%s\n' "$capability_secret" >"$run_root/secrets/capability_secret"
printf '%s\n' "$jwt_secret" >"$run_root/secrets/jwt_secret"
printf '%s\n' "$audit_password" >"$run_root/secrets/audit_password"
chmod 600 "$run_root/secrets"/*

database_name="neryth_mobile_push_race_${run_nonce:0:12}"
printf 'POSTGRES_DB=%s\nPOSTGRES_USER=neryth_e2e\nPOSTGRES_PASSWORD=%s\n' \
  "$database_name" "$postgres_password" >"$run_root/secrets/postgres.env"
chmod 600 "$run_root/secrets/postgres.env"
docker run -d --name "$pg_name" \
  --label "com.neryth.mobile-e2e.run=$run_nonce" \
  --tmpfs /var/lib/postgresql/data:rw,noexec,nosuid,size=2g \
  --env-file "$run_root/secrets/postgres.env" \
  -p 127.0.0.1::5432 "$pg_image_id" >/dev/null
mobile_e2e_assert_container_owned "$pg_name" "$run_nonce"
phase='postgres-started'
mobile_e2e_failpoint after-postgres

docker run -d --name "$redis_name" \
  --label "com.neryth.mobile-e2e.run=$run_nonce" \
  --tmpfs /data:rw,noexec,nosuid,size=256m \
  -p 127.0.0.1::6379 "$redis_image_id" redis-server --save '' --appendonly no >/dev/null
mobile_e2e_assert_container_owned "$redis_name" "$run_nonce"
phase='redis-started'
mobile_e2e_failpoint after-redis

pg_port="$(mobile_e2e_wait_container_port "$pg_name" 5432)"
redis_port="$(mobile_e2e_wait_container_port "$redis_name" 6379)"
for _ in {1..200}; do
  [[ "$(docker inspect --format '{{.State.Running}}' "$pg_name" 2>/dev/null)" == 'true' ]] \
    || mobile_e2e_die 'Disposable PostgreSQL exited during startup'
  if docker logs "$pg_name" 2>&1 | rg -Fq 'PostgreSQL init process complete; ready for start up.' \
      && docker exec "$pg_name" pg_isready -U neryth_e2e -d "$database_name" >/dev/null 2>&1; then
    break
  fi
  sleep 0.1
done
docker exec "$pg_name" pg_isready -U neryth_e2e -d "$database_name" >/dev/null
for _ in {1..100}; do
  [[ "$(docker inspect --format '{{.State.Running}}' "$redis_name" 2>/dev/null)" == 'true' ]] \
    || mobile_e2e_die 'Disposable Redis exited during startup'
  [[ "$(docker exec "$redis_name" redis-cli ping 2>/dev/null || true)" == 'PONG' ]] && break
  sleep 0.1
done
[[ "$(docker exec "$redis_name" redis-cli ping 2>/dev/null)" == 'PONG' ]] || mobile_e2e_die 'Disposable Redis did not become ready'
phase='services-ready'

export DATABASE_URL="postgresql://neryth_e2e:$postgres_password@127.0.0.1:$pg_port/$database_name?schema=public"
export DIRECT_URL="$DATABASE_URL"
export NODE_ENV=development
export ALLOW_AUDIT_FIXTURE=NERYTH_DISPOSABLE_AUDIT
export NERYTH_MOBILE_E2E_MODE=NERYTH_DISPOSABLE_MOBILE_E2E
export NERYTH_MOBILE_E2E_RUN_NONCE="$run_nonce"
export NERYTH_MOBILE_E2E_MANIFEST="$manifest_path"
export NERYTH_MOBILE_E2E_STORAGE_ROOT="$run_root/storage"
export NERYTH_MOBILE_E2E_CAPABILITY_SECRET_FILE="$run_root/secrets/capability_secret"
export AUDIT_USER_PASSWORD="$audit_password"
export REDIS_HOST=127.0.0.1
export REDIS_PORT="$redis_port"
export RUN_BULLMQ_WORKERS=false
export JWT_SECRET="$jwt_secret"
export ADMIN_JWT_SECRET="$(openssl rand -hex 32)"
export ADMIN_SESSION_HMAC_SECRET="$(openssl rand -hex 32)"
printf '%s\n' "$ADMIN_JWT_SECRET" >"$run_root/secrets/admin_jwt_secret"
printf '%s\n' "$ADMIN_SESSION_HMAC_SECRET" >"$run_root/secrets/admin_session_hmac_secret"
chmod 600 "$run_root/secrets/admin_jwt_secret" "$run_root/secrets/admin_session_hmac_secret"

phase='backend-build'
npm --prefix backend run build >>"$backend_log" 2>&1
phase='backend-built'
phase='database-migrate'
npm --prefix backend run db:migrate:deploy >>"$backend_log" 2>&1
phase='database-migrated'
mobile_e2e_failpoint after-migration

phase='database-fingerprint'
export AUDIT_DB_FINGERPRINT="$(npm --prefix backend run --silent mobile:e2e:fixture:fingerprint)"
phase='database-fingerprinted'
export AUDIT_COMPANY_ID="$(node -e 'const c=require("crypto"),n=process.env.NERYTH_MOBILE_E2E_RUN_NONCE,b=c.createHash("sha256").update(`${n}\0company`).digest().subarray(0,16);b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;const h=b.toString("hex");process.stdout.write(`${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`)')"

local_hostname="$(scutil --get LocalHostName 2>/dev/null || true)"
[[ "$local_hostname" =~ ^[A-Za-z0-9-]+$ ]] || local_hostname='neryth-mobile-e2e'
# Bind every consumer to the same canonical ASCII hostname before creating URLs or certificates.
local_hostname="$(printf '%s' "$local_hostname" | LC_ALL=C tr '[:upper:]' '[:lower:]')"
export NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME="${local_hostname}.local"
export NERYTH_MOBILE_E2E_GATEWAY_PORT="$(mobile_e2e_reserve_port)"
export NERYTH_MOBILE_E2E_BACKEND_PORT="$(mobile_e2e_reserve_port)"
export NERYTH_MOBILE_E2E_UPLOAD_ORIGIN="https://$NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME:$NERYTH_MOBILE_E2E_GATEWAY_PORT/"
export PORT="$NERYTH_MOBILE_E2E_BACKEND_PORT"
export MOBILE_ATTACHMENT_UPLOAD_HOSTS="$NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME"
export ALLOWED_ORIGINS="$NERYTH_MOBILE_E2E_UPLOAD_ORIGIN"

phase='certificates-generate'
"$script_dir/generate-certs.sh" "$run_root" "$NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME" >/dev/null
if [[ "$native_platform" == 'ANDROID_EMULATOR' ]]; then
  mkdir -m 700 "$run_root/certs"
  cp "$run_root/tls/ca.cert.pem" "$run_root/certs/ca-cert.pem"
  chmod 600 "$run_root/certs/ca-cert.pem"
  export NERYTH_MOBILE_E2E_CA_CERT_FILE="$run_root/certs/ca-cert.pem"
else
  export NERYTH_MOBILE_E2E_CA_CERT_FILE="$run_root/tls/ca.cert.pem"
fi
export NERYTH_MOBILE_E2E_TLS_CERT_FILE="$run_root/tls/leaf.cert.pem"
export NERYTH_MOBILE_E2E_TLS_KEY_FILE="$run_root/tls/leaf.key.pem"

harness_provenance_url="${NERYTH_MOBILE_E2E_UPLOAD_ORIGIN%/}/__neryth_e2e/provenance"
record_harness_marker() {
  local actor="$1" phase_name="$2" state="$3"
  local control_secret
  case "$actor:$phase_name" in
    verifier:protocol-verification|native-maestro:offline|native-maestro:relaunch|native-maestro:reconnect|\
      native-maestro:account|native-maestro:multi-work|native-maestro:multipart-checkpoint|\
      native-maestro:multipart-conflict|native-maestro:approval|native-maestro:device-delivery|\
      native-maestro:accessibility) ;; \
    *) mobile_e2e_die 'invalid disposable harness provenance actor or phase' ;;
  esac
  case "$state" in
    start|complete|failed) ;; *) mobile_e2e_die 'invalid disposable harness provenance state' ;;
  esac
  [[ -f "$NERYTH_MOBILE_E2E_CAPABILITY_SECRET_FILE" && ! -L "$NERYTH_MOBILE_E2E_CAPABILITY_SECRET_FILE" ]] \
    || return 1
  control_secret="$(<"$NERYTH_MOBILE_E2E_CAPABILITY_SECRET_FILE")" \
    || return 1
  [[ "$control_secret" =~ ^[0-9a-f]{64}$ ]] || return 1
  curl --silent --fail --connect-timeout 2 --max-time 5 --noproxy '*' \
    --cacert "$NERYTH_MOBILE_E2E_CA_CERT_FILE" \
    --resolve "$NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME:$NERYTH_MOBILE_E2E_GATEWAY_PORT:127.0.0.1" \
    --header 'content-type: application/json' \
    --data-binary "{\"actor\":\"$actor\",\"phase\":\"$phase_name\",\"state\":\"$state\"}" \
    --header @- "$harness_provenance_url" >/dev/null 2>/dev/null \
    <<<"x-neryth-e2e-control-secret: $control_secret"
}
node - "$config_path" <<'NODE'
const fs = require('node:fs');
const normalizeUploadHostname = (value) => value.toLowerCase().replace(/\.$/, '');
const config = {
  schemaVersion: 1,
  runNonce: process.env.NERYTH_MOBILE_E2E_RUN_NONCE,
  commit: process.env.NERYTH_MOBILE_E2E_SOURCE_COMMIT,
  tree: process.env.NERYTH_MOBILE_E2E_SOURCE_TREE,
  databaseName: new URL(process.env.DATABASE_URL).pathname.slice(1),
  uploadHostname: normalizeUploadHostname(process.env.NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME),
  gatewayPort: Number(process.env.NERYTH_MOBILE_E2E_GATEWAY_PORT),
  backendPort: Number(process.env.NERYTH_MOBILE_E2E_BACKEND_PORT),
  apiOrigin: `https://127.0.0.1:${process.env.NERYTH_MOBILE_E2E_GATEWAY_PORT}/`,
  nativePlatform: process.env.NERYTH_MOBILE_E2E_NATIVE_PLATFORM === 'NONE'
    ? null
    : process.env.NERYTH_MOBILE_E2E_NATIVE_PLATFORM,
  deviceProfile: process.env.NERYTH_MOBILE_E2E_DEVICE_PROFILE === 'NONE'
    ? null
    : process.env.NERYTH_MOBILE_E2E_DEVICE_PROFILE,
};
fs.writeFileSync(process.argv[2], `${JSON.stringify(config)}\n`, { mode: 0o600, flag: 'wx' });
NODE
mobile_e2e_failpoint after-certificates
phase='certificates-created'

phase='fixture-create'
npm --prefix backend run mobile:e2e:fixture:create >/dev/null
fixture_created=1
phase='fixture-created'
node - "$manifest_path" "$config_path" <<'NODE'
const fs = require('node:fs');
const manifest = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const config = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const nativePlatforms = ['NONE', 'IOS_SIMULATOR', 'ANDROID_EMULATOR'];
const nativePlatform = process.env.NERYTH_MOBILE_E2E_NATIVE_PLATFORM;
const normalizedUploadHostname = process.env.NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME
  .toLowerCase().replace(/\.$/, '');
if (!nativePlatforms.includes(nativePlatform)) throw new Error('Disposable native platform readback is invalid');
const normalizedNativePlatform = nativePlatform === 'NONE' ? null : nativePlatform;
const normalizedDeviceProfile = process.env.NERYTH_MOBILE_E2E_DEVICE_PROFILE === 'NONE'
  ? null
  : process.env.NERYTH_MOBILE_E2E_DEVICE_PROFILE;
const databaseUrl = new URL(process.env.DATABASE_URL);
const expectedConfig = {
  schemaVersion: 1,
  runNonce: process.env.NERYTH_MOBILE_E2E_RUN_NONCE,
  commit: process.env.NERYTH_MOBILE_E2E_SOURCE_COMMIT,
  tree: process.env.NERYTH_MOBILE_E2E_SOURCE_TREE,
  databaseName: databaseUrl.pathname.slice(1),
  uploadHostname: normalizedUploadHostname,
  gatewayPort: Number(process.env.NERYTH_MOBILE_E2E_GATEWAY_PORT),
  backendPort: Number(process.env.NERYTH_MOBILE_E2E_BACKEND_PORT),
  apiOrigin: `https://127.0.0.1:${process.env.NERYTH_MOBILE_E2E_GATEWAY_PORT}/`,
  nativePlatform: normalizedNativePlatform,
  deviceProfile: normalizedDeviceProfile,
};
const expectedConfigKeys = Object.keys(expectedConfig).sort();
if (!config || typeof config !== 'object' || Array.isArray(config)
    || JSON.stringify(Object.keys(config).sort()) !== JSON.stringify(expectedConfigKeys)
    || Object.entries(expectedConfig).some(([key, value]) => config[key] !== value)) {
  throw new Error('Disposable fixture config does not match the active environment');
}
const expectedUploadOrigin = new URL(process.env.NERYTH_MOBILE_E2E_UPLOAD_ORIGIN).toString();
const expectedStorageRoot = fs.realpathSync(process.env.NERYTH_MOBILE_E2E_STORAGE_ROOT);
const requiredScenarios = ['baseline', 'multiWork', 'multipartConflict', 'approval', 'deviceRevocation', 'nativeVerification'];
if (manifest.schemaVersion !== 2 || manifest.runNonce !== process.env.NERYTH_MOBILE_E2E_RUN_NONCE
    || manifest.companyId !== process.env.AUDIT_COMPANY_ID || !uuid.test(manifest.companyId)
    || manifest.databaseFingerprint !== process.env.AUDIT_DB_FINGERPRINT
    || manifest.nativePlatform !== nativePlatform
    || manifest.uploadHostname !== normalizedUploadHostname
    || manifest.uploadOrigin !== expectedUploadOrigin
    || manifest.storageRoot !== expectedStorageRoot
    || !manifest.fixture || !manifest.fixture.accounts?.readOnly || !manifest.fixture.accounts?.privacy
    || !manifest.fixture.scenarios || requiredScenarios.some((name) => !(name in manifest.fixture.scenarios))
    || !['baseline', 'multipartConflict', 'approval'].every(
      (name) => manifest.fixture.scenarios.nativeVerification[name],
    )) throw new Error('Disposable fixture manifest schema v2 or identity readback is incomplete');
NODE
npm --prefix backend run --silent mobile:e2e:fixture:prove-foreign-cleanup-rejection >>"$backend_log" 2>&1
phase='fixture-hostile-cleanup-verified'
npm --prefix backend run --silent mobile:e2e:fixture:scope-state >"$scope_before"
(cd "$repository_root/backend" && npx ts-node --files prisma/mobile-e2e-fixture.ts verify-exact-persistence) >>"$backend_log" 2>&1
printf 'rollback-only actual-schema exact JSON persistence probe: PASS\n' >>"$backend_log"
phase='fixture-exact-persistence-verified'
mobile_e2e_failpoint after-fixture

cd "$repository_root/backend"
node dist/index.js >>"$backend_log" 2>&1 &
api_pid="$!"
api_pid_identity="$(mobile_e2e_pid_identity "$api_pid" 'dist/index.js')"
cd "$repository_root"
phase='backend-started'
mobile_e2e_failpoint after-backend
node "$script_dir/https-gateway.mjs" >>"$gateway_log" 2>&1 &
gateway_pid="$!"
gateway_pid_identity="$(mobile_e2e_pid_identity "$gateway_pid" 'https-gateway.mjs')"
node - "$process_identity_path" "$api_pid" "$api_pid_identity" "$gateway_pid" "$gateway_pid_identity" <<'NODE'
const fs = require('node:fs');
const parse = (pid, identity) => {
  const [pgid, startToken] = identity.split(':');
  if (!/^[1-9][0-9]*$/.test(pid) || !/^[1-9][0-9]*$/.test(pgid) || !/^[0-9a-f]{64}$/.test(startToken)) {
    throw new Error('Disposable process identity is invalid');
  }
  return { pid: Number(pid), pgid: Number(pgid), startToken };
};
fs.writeFileSync(process.argv[2], `${JSON.stringify({
  schemaVersion: 1,
  backend: parse(process.argv[3], process.argv[4]),
  gateway: parse(process.argv[5], process.argv[6]),
})}\n`, { mode: 0o600, flag: 'wx' });
NODE
phase='gateway-started'
mobile_e2e_failpoint after-gateway

for _ in {1..120}; do
  if curl --silent --fail "http://127.0.0.1:$NERYTH_MOBILE_E2E_BACKEND_PORT/api/health/ready" >/dev/null 2>&1; then break; fi
  kill -0 "$api_pid" >/dev/null 2>&1 || mobile_e2e_die 'Disposable backend exited during startup'
  sleep 0.25
done
curl --silent --fail "http://127.0.0.1:$NERYTH_MOBILE_E2E_BACKEND_PORT/api/health/ready" >/dev/null
for _ in {1..40}; do
  if curl --silent --fail --cacert "$NERYTH_MOBILE_E2E_CA_CERT_FILE" \
    --resolve "$NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME:$NERYTH_MOBILE_E2E_GATEWAY_PORT:127.0.0.1" \
    "${NERYTH_MOBILE_E2E_UPLOAD_ORIGIN%/}/api/health/live" >/dev/null 2>&1; then break; fi
  kill -0 "$gateway_pid" >/dev/null 2>&1 || mobile_e2e_die 'Disposable HTTPS gateway exited during startup'
  sleep 0.25
done
curl --silent --fail --cacert "$NERYTH_MOBILE_E2E_CA_CERT_FILE" \
  --resolve "$NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME:$NERYTH_MOBILE_E2E_GATEWAY_PORT:127.0.0.1" \
  "${NERYTH_MOBILE_E2E_UPLOAD_ORIGIN%/}/api/health/live" >/dev/null
mobile_e2e_failpoint after-readiness
phase='runtime-ready'

record_harness_marker verifier protocol-verification start
if node "$script_dir/verify-backend.mjs" >"$verification_log"; then
  record_harness_marker verifier protocol-verification complete
else
  verifier_status="$?"
  record_harness_marker verifier protocol-verification failed || true
  exit "$verifier_status"
fi
phase='protocol-verified'
mobile_e2e_failpoint after-attachment

if [[ "$native_mode" == 1 ]]; then
  export NERYTH_MOBILE_E2E_RUN_ROOT="$run_root"
  export NERYTH_MOBILE_E2E_NATIVE_STARTED_AT="$(date -u '+%Y-%m-%dT%H:%M:%S.000Z')"
  export NERYTH_MOBILE_E2E_EXPECTED_READING=101
  case "$native_platform" in
    IOS_SIMULATOR) camera_fixture_name='ios-camera-v1.json' ;;
    ANDROID_EMULATOR) camera_fixture_name='android-camera-v1.json' ;;
    *) mobile_e2e_die 'native camera fixture platform is unsupported' ;;
  esac
  export NERYTH_MOBILE_E2E_EXPECTED_ATTACHMENT_SHA256="$(node -e 'const v=require(process.argv[1]);if(v.schemaVersion!==1||!/^[0-9a-f]{64}$/.test(v.expectedSanitizedSha256)||v.exifExpected!==false)process.exit(2);process.stdout.write(v.expectedSanitizedSha256)' "$repository_root/mobile/e2e/fixtures/$camera_fixture_name")"
  if [[ "$native_platform" == 'ANDROID_EMULATOR' \
      && "$NERYTH_MOBILE_E2E_EXPECTED_ATTACHMENT_SHA256" == '0000000000000000000000000000000000000000000000000000000000000000' ]]; then
    export NERYTH_MOBILE_E2E_CAMERA_HASH_DISCOVERY='NERYTH_DISPOSABLE_ANDROID_CAMERA_HASH_DISCOVERY'
  else
    unset NERYTH_MOBILE_E2E_CAMERA_HASH_DISCOVERY
  fi
  phase='native-device'
  if [[ "$native_platform" == 'IOS_SIMULATOR' ]]; then
    "$script_dir/run-ios-simulator.sh" >>"$backend_log" 2>&1
  else
    "$script_dir/run-android-emulator.sh" >>"$backend_log" 2>&1
  fi
  phase='native-ui-applied'
  for native_scenario in baseline multipartConflict approval; do
    printf 'native scenario=%s verifier=START\n' "$native_scenario" >>"$backend_log"
    if NERYTH_MOBILE_E2E_NATIVE_SCENARIO="$native_scenario" \
      npm --prefix backend run --silent mobile:e2e:fixture:verify-native \
      >"$native_dir/native-db-$native_scenario.json"; then
      printf 'native scenario=%s verifier=PASS\n' "$native_scenario" >>"$backend_log"
    else
      verifier_status="$?"
      printf 'native scenario=%s verifier=FAILED\n' "$native_scenario" >>"$backend_log"
      exit "$verifier_status"
    fi
  done
  node "$script_dir/evidence-receipt.mjs" native-scenarios \
    --manifest "$manifest_path" \
    --baseline "$native_dir/native-db-baseline.json" \
    --multipart-conflict "$native_dir/native-db-multipartConflict.json" \
    --approval "$native_dir/native-db-approval.json" \
    --output "$native_db_verification"
  phase='native-database-verified'
  if [[ "$NERYTH_MOBILE_E2E_EXPECTED_ATTACHMENT_SHA256" == '0000000000000000000000000000000000000000000000000000000000000000' ]]; then
    [[ "$native_platform" == 'ANDROID_EMULATOR' \
        && "$(node -e 'const v=require(process.argv[1]);process.stdout.write(v.status)' "$native_db_verification")" == 'EXPECTED_HASH_UNPINNED' ]] \
      || mobile_e2e_die 'zero camera hash diagnostic did not produce exact Android database evidence'
    camera_hash_diagnostic_pending=1
  fi
fi

(cd "$repository_root/backend" && \
  NERYTH_MOBILE_PUSH_RACE_TEST_DATABASE_URL="$DATABASE_URL" \
  npx vitest run src/__tests__/integration/mobile-push-revocation.postgres.test.ts \
    --reporter=json --outputFile="$postgres_race_raw") >>"$backend_log" 2>&1
node "$script_dir/evidence-receipt.mjs" postgres-race \
  --input "$postgres_race_raw" --output "$postgres_race_summary"
phase='postgres-race-verified'
mobile_e2e_failpoint after-integration

if [[ "$camera_hash_diagnostic_pending" == 1 ]]; then
  phase='native-camera-hash-unpinned'
  mobile_e2e_die 'Android camera sanitized hash is unpinned; actual verified hash is preserved in the FAILED receipt'
fi

run_status='PASS'
phase='complete'
