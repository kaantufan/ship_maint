#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
repository_root="$(cd "$script_dir/../.." && pwd -P)"
# shellcheck source-path=SCRIPTDIR
# shellcheck source=lib.sh
source "$script_dir/lib.sh"

required_env=(
  NERYTH_MOBILE_E2E_RUN_ROOT NERYTH_MOBILE_E2E_RUN_NONCE
  NERYTH_MOBILE_E2E_SOURCE_COMMIT NERYTH_MOBILE_E2E_MANIFEST
  NERYTH_MOBILE_E2E_CA_CERT_FILE NERYTH_MOBILE_E2E_GATEWAY_PORT
  NERYTH_MOBILE_E2E_UPLOAD_ORIGIN NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME
  NERYTH_MOBILE_E2E_CAPABILITY_SECRET_FILE
  NERYTH_MOBILE_E2E_NATIVE_STARTED_AT
  NERYTH_MOBILE_E2E_EXPECTED_ATTACHMENT_SHA256 NERYTH_MOBILE_E2E_NATIVE_PLATFORM
  NERYTH_MOBILE_E2E_DEVICE_PROFILE
)
for name in "${required_env[@]}"; do
  [[ -n "${!name:-}" ]] || mobile_e2e_die "missing Android E2E environment: $name"
done
[[ "$NERYTH_MOBILE_E2E_RUN_ROOT" == "/private/tmp/neryth-mobile-e2e.$NERYTH_MOBILE_E2E_RUN_NONCE" \
    && "$NERYTH_MOBILE_E2E_RUN_NONCE" =~ ^[0-9a-f]{32,64}$ ]] \
  || mobile_e2e_die 'Android E2E run root is not run-owned'
[[ "$(git -C "$repository_root" rev-parse HEAD)" == "$NERYTH_MOBILE_E2E_SOURCE_COMMIT" \
    && -z "$(git -C "$repository_root" status --porcelain=v1 --untracked-files=all)" ]] \
  || mobile_e2e_die 'Android E2E requires the unchanged clean source commit'
[[ ! -e "$repository_root/mobile/android" && ! -L "$repository_root/mobile/android" ]] \
  || mobile_e2e_die 'Android E2E requires an absent generated mobile/android tree'

fixture_path="$repository_root/mobile/e2e/fixtures/android-camera-v1.json"
# shellcheck disable=SC2016
fixture_expected_sha="$(node -e '
const value=require(process.argv[1]);
if(value.schemaVersion!==1||!/^[0-9a-f]{64}$/.test(value.expectedSanitizedSha256)||value.exifExpected!==false)process.exit(2);
process.stdout.write(value.expectedSanitizedSha256);' "$fixture_path")" \
  || mobile_e2e_die 'camera expectedSanitizedSha256 is invalid'
[[ "$fixture_expected_sha" == "$NERYTH_MOBILE_E2E_EXPECTED_ATTACHMENT_SHA256" ]] \
  || mobile_e2e_die 'camera sanitized fixture hash does not match the parent run contract'
[[ "$NERYTH_MOBILE_E2E_NATIVE_PLATFORM" == 'ANDROID_EMULATOR' ]] \
  || mobile_e2e_die 'Android E2E native platform contract is invalid'
[[ "$NERYTH_MOBILE_E2E_DEVICE_PROFILE" =~ ^(phone|tablet)$ ]] \
  || mobile_e2e_die 'Android E2E device profile is invalid'
[[ -f "$NERYTH_MOBILE_E2E_CAPABILITY_SECRET_FILE" && ! -L "$NERYTH_MOBILE_E2E_CAPABILITY_SECRET_FILE" ]] \
  || mobile_e2e_die 'Android E2E capability secret file is unsafe'
capability_secret="$(<"$NERYTH_MOBILE_E2E_CAPABILITY_SECRET_FILE")" \
  || mobile_e2e_die 'Android E2E capability secret could not be read'
[[ "$capability_secret" =~ ^[0-9a-f]{64}$ ]] \
  || mobile_e2e_die 'Android E2E capability secret is invalid'
camera_hash_status='PASS'
if [[ "$fixture_expected_sha" == '0000000000000000000000000000000000000000000000000000000000000000' ]]; then
  [[ "${NERYTH_MOBILE_E2E_CAMERA_HASH_DISCOVERY:-}" == 'NERYTH_DISPOSABLE_ANDROID_CAMERA_HASH_DISCOVERY' ]] \
    || mobile_e2e_die 'camera expectedSanitizedSha256 is still the zero placeholder'
  camera_hash_status='EXPECTED_HASH_UNPINNED'
elif [[ -n "${NERYTH_MOBILE_E2E_CAMERA_HASH_DISCOVERY:-}" ]]; then
  mobile_e2e_die 'camera hash discovery sentinel is forbidden after the fixture hash is pinned'
fi

sdk_root='/opt/homebrew/share/android-commandlinetools'
java_home='/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home'
adb_binary="$sdk_root/platform-tools/adb"
emulator_binary="$sdk_root/emulator/emulator"
avdmanager_binary="$sdk_root/cmdline-tools/latest/bin/avdmanager"
apkanalyzer_binary="$sdk_root/cmdline-tools/latest/bin/apkanalyzer"
qemu_binary="$sdk_root/emulator/qemu/darwin-aarch64/qemu-system-aarch64"
export ANDROID_HOME="$sdk_root"
export ANDROID_SDK_ROOT="$sdk_root"
export JAVA_HOME="$java_home"
export PATH="$sdk_root/cmdline-tools/latest/bin:$sdk_root/platform-tools:$sdk_root/emulator:$java_home/bin:$PATH"
mobile_e2e_require_node_22
[[ "$(node --version)" == 'v22.13.0' ]] || mobile_e2e_die 'Android E2E requires Node 22.13.0'
java -version 2>&1 | head -1 | rg -F '17.' >/dev/null || mobile_e2e_die 'Android E2E requires JDK 17'
bounded_command_runner="$repository_root/scripts/lib/run-bounded-command.sh"
[[ -f "$bounded_command_runner" && ! -L "$bounded_command_runner" ]] \
  || mobile_e2e_die 'Android E2E requires the repository bounded command runner'
android_adb_timeout_seconds=30
android_boot_timeout_seconds=180
maestro_timeout_seconds=900
run_bounded_process() {
  /bin/bash "$bounded_command_runner" "$@"
}
run_android_command() {
  run_bounded_process "$android_adb_timeout_seconds" "$adb_binary" "$@"
}
run_android_command_with_timeout() {
  local timeout_seconds="$1"
  shift
  run_bounded_process "$timeout_seconds" "$adb_binary" "$@"
}
run_maestro_command() {
  run_bounded_process "$maestro_timeout_seconds" maestro "$@"
}
read_android_application_pid() {
  local raw_pid
  raw_pid="$(run_android_command -s "$serial" shell pidof com.neryth.cmms 2>/dev/null | tr -d '\r\n')" || return 1
  [[ "$raw_pid" =~ ^[1-9][0-9]{0,9}$ ]] || return 1
  printf '%s\n' "$raw_pid"
}
for executable in "$adb_binary" "$emulator_binary" "$avdmanager_binary" "$apkanalyzer_binary" "$qemu_binary"; do
  [[ -x "$executable" && ! -L "$executable" ]] || mobile_e2e_die "Android tool is missing or unsafe: $executable"
done
for package in \
  'platforms;android-36' \
  'build-tools;36.0.0' \
  'system-images;android-36;google_apis;arm64-v8a' \
  'ndk;27.1.12297006' \
  'cmake;3.30.5'; do
  "$sdk_root/cmdline-tools/latest/bin/sdkmanager" --sdk_root="$sdk_root" --list_installed \
    | rg -F "$package" >/dev/null || mobile_e2e_die "missing pinned Android package: $package"
done
[[ "$(run_maestro_command --version)" == '2.8.0' ]] || mobile_e2e_die 'Maestro version is not the probed 2.8.0'

native_dir="$NERYTH_MOBILE_E2E_RUN_ROOT/native"
identity_path="$native_dir/android-emulator.json"
cleanup_path="$native_dir/android-emulator-cleanup.json"
generated_marker="$native_dir/generated-android.json"
generated_cleanup="$native_dir/generated-android-cleanup.json"
build_lock_acquire="$native_dir/android-build-lock-acquire.json"
build_lock_bind="$native_dir/android-build-lock-bind.json"
avd_home="$NERYTH_MOBILE_E2E_RUN_ROOT/android-avd"
export ANDROID_AVD_HOME="$avd_home"
avd_name="neryth_e2e_${NERYTH_MOBILE_E2E_RUN_NONCE}_${NERYTH_MOBILE_E2E_DEVICE_PROFILE}"
if [[ "$NERYTH_MOBILE_E2E_DEVICE_PROFILE" == 'phone' ]]; then avd_device='pixel_8'; else avd_device='pixel_tablet'; fi
avd_path="$avd_home/$avd_name.avd"
mkdir -m 700 "$native_dir" "$native_dir/maestro-debug"
umask 077
node - "$sdk_root" "$native_dir/android-sdk-inventory.json" <<'NODE'
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const sdkRoot = process.argv[2];
const entries = [
  ['platforms;android-36', 'platforms/android-36/source.properties'],
  ['build-tools;36.0.0', 'build-tools/36.0.0/source.properties'],
  ['system-images;android-36;google_apis;arm64-v8a', 'system-images/android-36/google_apis/arm64-v8a/source.properties'],
  ['ndk;27.1.12297006', 'ndk/27.1.12297006/source.properties'],
  ['cmake;3.30.5', 'cmake/3.30.5/source.properties'],
].map(([packageId, relativePath]) => {
  const file = path.join(sdkRoot, relativePath);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) throw new Error(`Unsafe Android SDK metadata: ${packageId}`);
  const bytes = fs.readFileSync(file);
  const revision = bytes.toString('utf8').match(/^Pkg\.Revision\s*=\s*(.+)$/m)?.[1]?.trim();
  if (!revision) throw new Error(`Missing Android SDK revision: ${packageId}`);
  return { packageId, revision, sourcePropertiesSha256: crypto.createHash('sha256').update(bytes).digest('hex') };
});
fs.writeFileSync(process.argv[3], `${JSON.stringify({ schemaVersion: 1, sdkRoot, entries })}\n`, {
  mode: 0o600,
  flag: 'wx',
});
NODE
printf '{"schemaVersion":1,"runNonce":"%s","relativePath":"mobile/android"}\n' \
  "$NERYTH_MOBILE_E2E_RUN_NONCE" >"$generated_marker"
chmod 600 "$generated_marker"

cleanup_started=0
build_lock_acquired=0
release_android_build_lock() {
  local attempt
  local fallback_bounded_command_runner="${bounded_command_runner:-$script_dir/../lib/run-bounded-command.sh}"
  local fallback_android_adb_timeout_seconds="${android_adb_timeout_seconds:-30}"
  local release_status=1
  local release_lock_operation='release-'
  release_lock_operation+='run-lock'
  android_adb_timeout_seconds="${android_adb_timeout_seconds:-30}"
  for attempt in 1 2 3; do
    printf 'Android build lock authenticated release attempt %s/3\n' "$attempt" \
      >>"$native_dir/android-cleanup.log"
    if declare -F run_bounded_process >/dev/null 2>&1; then
      if run_bounded_process "$android_adb_timeout_seconds" node \
        "$script_dir/android-build-control.mjs" release-run-lock \
        "$repository_root" "$NERYTH_MOBILE_E2E_RUN_ROOT" "$NERYTH_MOBILE_E2E_RUN_NONCE" \
        "$$" "$NERYTH_MOBILE_E2E_SOURCE_COMMIT" \
        >>"$native_dir/android-cleanup.log" 2>&1; then
        release_status=0
      else
        release_status=1
      fi
    elif /bin/bash "$fallback_bounded_command_runner" "$fallback_android_adb_timeout_seconds" node \
      "$script_dir/android-build-control.mjs" "$release_lock_operation" \
      "$repository_root" "$NERYTH_MOBILE_E2E_RUN_ROOT" "$NERYTH_MOBILE_E2E_RUN_NONCE" \
      "$$" "$NERYTH_MOBILE_E2E_SOURCE_COMMIT" \
      >>"$native_dir/android-cleanup.log" 2>&1; then
      release_status=0
    else
      release_status=1
    fi
    if [[ "$release_status" -eq 0 ]]; then
      if [[ ! -e "$repository_root/mobile/.neryth-android-e2e.lock" \
          && ! -L "$repository_root/mobile/.neryth-android-e2e.lock" \
          && ! -e "$native_dir/android-build-control.lock" \
          && ! -L "$native_dir/android-build-control.lock" \
          && ! -e "$native_dir/android-build-target.json" \
          && ! -L "$native_dir/android-build-target.json" ]]; then
        return 0
      fi
      printf 'Android build lock release returned success with residual state\n' \
        >>"$native_dir/android-cleanup.log"
      return 1
    fi
  done
  printf 'Android build lock authenticated release exhausted 3/3 attempts\n' \
    >>"$native_dir/android-cleanup.log"
  return 1
}

cleanup_android_emulator() {
  local attempt
  for attempt in 1 2 3; do
    printf 'Android emulator authenticated cleanup attempt %s/3\n' "$attempt" \
      >>"$native_dir/android-cleanup.log"
    if run_bounded_process "$android_adb_timeout_seconds" node \
      "$script_dir/android-emulator-control.mjs" cleanup "$identity_path" \
      >"$cleanup_path" 2>>"$native_dir/android-cleanup.log"; then
      return 0
    fi
  done
  printf 'Android emulator authenticated cleanup exhausted 3/3 attempts\n' \
    >>"$native_dir/android-cleanup.log"
  return 1
}

cleanup_generated_android_tree() {
  local attempt
  for attempt in 1 2 3; do
    printf 'Generated Android authenticated cleanup attempt %s/3\n' "$attempt" \
      >>"$native_dir/android-cleanup.log"
    if run_bounded_process "$android_adb_timeout_seconds" node \
      "$script_dir/generated-android-control.mjs" cleanup "$repository_root" "$generated_marker" \
      >"$generated_cleanup" 2>>"$native_dir/android-cleanup.log"; then
      if [[ ! -e "$repository_root/mobile/android" && ! -L "$repository_root/mobile/android" ]]; then
        return 0
      fi
      printf 'Generated Android cleanup returned success with residual state\n' \
        >>"$native_dir/android-cleanup.log"
    fi
  done
  printf 'Generated Android authenticated cleanup exhausted 3/3 attempts\n' \
    >>"$native_dir/android-cleanup.log"
  return 1
}

cleanup() {
  local original_status="$1"
  [[ "$cleanup_started" == 0 ]] || return "$original_status"
  cleanup_started=1
  set +e
  local emulator_status=0 native_tree_status=0 build_lock_status=0
  cleanup_android_emulator || emulator_status=1
  cleanup_generated_android_tree || native_tree_status=1
  if [[ "$build_lock_acquired" == 1 ]]; then
    release_android_build_lock || build_lock_status=1
  else
    run_bounded_process "$android_adb_timeout_seconds" node \
      "$script_dir/android-build-control.mjs" recover-acquire-failure \
      "$repository_root" "$NERYTH_MOBILE_E2E_RUN_ROOT" "$NERYTH_MOBILE_E2E_RUN_NONCE" \
      "$$" "$NERYTH_MOBILE_E2E_SOURCE_COMMIT" \
      >>"$native_dir/android-cleanup.log" 2>&1 || build_lock_status=1
  fi
  if [[ "$emulator_status" -ne 0 || "$native_tree_status" -ne 0 || "$build_lock_status" -ne 0 ]]; then
    printf 'Android cleanup failed: emulator=%s nativeTree=%s buildLock=%s\n' \
      "$emulator_status" "$native_tree_status" "$build_lock_status" >&2
  fi
  if [[ "$original_status" -ne 0 || "$emulator_status" -ne 0 || "$native_tree_status" -ne 0 \
      || "$build_lock_status" -ne 0 ]]; then return 1; fi
  return 0
}
trap 'original_status=$?; trap - EXIT; cleanup "$original_status"; exit $?' EXIT
trap 'exit 130' INT TERM

node "$script_dir/android-build-control.mjs" acquire-run-lock \
  "$repository_root" "$NERYTH_MOBILE_E2E_RUN_ROOT" "$NERYTH_MOBILE_E2E_RUN_NONCE" \
  "$$" "$NERYTH_MOBILE_E2E_SOURCE_COMMIT" >"$build_lock_acquire"
build_lock_acquired=1

# Bind the generated Android tree to the exact locked Expo CNG inputs before
# prebuild. The receipt carries this run-scoped output so package/template
# drift cannot be hidden behind a successful Gradle build.
node "$script_dir/android-build-template-provenance.mjs" "$repository_root" \
  >"$native_dir/android-build-template-provenance.json"
chmod 600 "$native_dir/android-build-template-provenance.json"
node "$script_dir/evidence-receipt.mjs" android-package-provenance \
  --repository "$repository_root" --output "$native_dir/android-package-provenance.json" \
  || mobile_e2e_die 'Android package provenance is not the exact locked and patched result'

phase_failpoint() {
  local expected="$1"
  if [[ "${NERYTH_MOBILE_E2E_FAIL_AFTER:-}" == "$expected" ]]; then
    mobile_e2e_die "injected disposable Android failure after $expected"
  fi
}

run_android_logged_step() {
  local label="$1" log="$2" timeout_seconds=600 status
  shift 2
  case "$label" in
    'Debug Gradle build'|'Release Gradle build') timeout_seconds=2400 ;;
  esac
  if run_bounded_process "$timeout_seconds" "$@" >"$log" 2>&1; then
    return 0
  else
    status="$?"
  fi
  printf 'Android %s failed (exit %s); bounded log tail follows\n' "$label" "$status" >&2
  tail -c 4194304 "$log" >&2 || true
  return "$status"
}

ca_fingerprint="$(openssl x509 -in "$NERYTH_MOBILE_E2E_CA_CERT_FILE" -noout -fingerprint -sha256 \
  | sed 's/^sha256 Fingerprint=//I;s/://g' | tr '[:upper:]' '[:lower:]')"
[[ "$ca_fingerprint" =~ ^[0-9a-f]{64}$ ]] || mobile_e2e_die 'Android E2E CA fingerprint is invalid'
run_ca_cert_file="$NERYTH_MOBILE_E2E_CA_CERT_FILE"
harness_provenance_url="${NERYTH_MOBILE_E2E_UPLOAD_ORIGIN%/}/__neryth_e2e/provenance"
record_harness_marker() {
  local actor="$1" phase_name="$2" state="$3"
  case "$actor:$phase_name" in
    native-maestro:offline|native-maestro:relaunch|native-maestro:reconnect|native-maestro:account|\
      native-maestro:multi-work|native-maestro:multipart-checkpoint|native-maestro:multipart-conflict|\
      native-maestro:approval|native-maestro:device-delivery|native-maestro:accessibility) ;; \
    *) return 2 ;;
  esac
  case "$state" in
    start|complete|failed) ;; *) return 2 ;;
  esac
  curl --silent --fail --connect-timeout 2 --max-time 5 --noproxy '*' \
    --cacert "$run_ca_cert_file" \
    --resolve "$NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME:$NERYTH_MOBILE_E2E_GATEWAY_PORT:127.0.0.1" \
    --header 'content-type: application/json' \
    --data-binary "{\"actor\":\"$actor\",\"phase\":\"$phase_name\",\"state\":\"$state\"}" \
    --header @- "$harness_provenance_url" >/dev/null 2>/dev/null \
    <<<"x-neryth-e2e-control-secret: $capability_secret"
}

export EXPO_PUBLIC_NERYTH_API_ORIGIN="https://127.0.0.1:$NERYTH_MOBILE_E2E_GATEWAY_PORT/"
export EXPO_PUBLIC_NERYTH_E2E_ATTACHMENT_ORIGIN="$NERYTH_MOBILE_E2E_UPLOAD_ORIGIN"
export EXPO_PUBLIC_NERYTH_E2E_SENTINEL='NERYTH_DISPOSABLE_MOBILE_E2E'
export EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK='NERYTH_DISPOSABLE_SIMULATOR_UNLOCK'
export EXPO_PUBLIC_NERYTH_ANDROID_E2E_EMBEDDED_DEBUG='NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG'
export NERYTH_MOBILE_E2E_ANDROID_CA_SENTINEL='NERYTH_DISPOSABLE_ANDROID_API36_CA'
export NERYTH_MOBILE_E2E_ANDROID_BUNDLE_SENTINEL='NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE_BUILD'

android_debug_tmp="$(node "$script_dir/native-metro-cache.mjs" "$NERYTH_MOBILE_E2E_RUN_ROOT" "$NERYTH_MOBILE_E2E_RUN_NONCE" android-debug)"
TMPDIR="$android_debug_tmp" run_android_logged_step 'Debug CNG prebuild' "$native_dir/android-debug-prebuild.log" \
  /bin/bash -c 'cd "$1" && EXPO_NO_GIT_STATUS=1 npx expo prebuild --clean --platform android --no-install' \
  _ "$repository_root/mobile"
node "$script_dir/evidence-receipt.mjs" verify-android-package-provenance \
  --repository "$repository_root" --provenance "$native_dir/android-package-provenance.json" \
  || mobile_e2e_die 'Android package provenance changed during Debug CNG prebuild'
node "$script_dir/android-build-control.mjs" bind-build-target \
  "$repository_root/mobile/android/app/build.gradle" \
  "$repository_root" "$NERYTH_MOBILE_E2E_RUN_ROOT" "$NERYTH_MOBILE_E2E_RUN_NONCE" \
  "$$" "$NERYTH_MOBILE_E2E_SOURCE_COMMIT" >"$build_lock_bind"
node "$script_dir/android-build-control.mjs" enable-embedded-debug \
  "$repository_root/mobile/android/app/build.gradle" \
  "$repository_root" "$NERYTH_MOBILE_E2E_RUN_ROOT" "$NERYTH_MOBILE_E2E_RUN_NONCE" \
  "$$" "$NERYTH_MOBILE_E2E_SOURCE_COMMIT" >"$native_dir/android-debug-bundle-control.json"
debug_main_config="$repository_root/mobile/android/app/src/main/res/xml/neryth_network_security_config.xml"
debug_overlay_config="$repository_root/mobile/android/app/src/debug/res/xml/neryth_network_security_config.xml"
debug_ca_resource="$repository_root/mobile/android/app/src/debug/res/raw/neryth_e2e_ca.crt"
debug_manifest="$repository_root/mobile/android/app/src/main/AndroidManifest.xml"
rg -F 'android:usesCleartextTraffic="false"' "$debug_manifest" >/dev/null
rg -F 'android:networkSecurityConfig="@xml/neryth_network_security_config"' "$debug_manifest" >/dev/null
rg -F 'certificates src="system"' "$debug_main_config" >/dev/null
rg -F 'certificates src="@raw/neryth_e2e_ca"' "$debug_overlay_config" >/dev/null
if rg -F 'src="user"' "$debug_main_config" "$debug_overlay_config" >/dev/null; then
  mobile_e2e_die 'Android Debug network config trusts the user certificate store'
fi
cmp -s "$NERYTH_MOBILE_E2E_CA_CERT_FILE" "$debug_ca_resource" \
  || mobile_e2e_die 'generated Android debug CA is not the exact run CA'
cp "$debug_overlay_config" "$native_dir/android-debug-network-security.cng.xml"
cp "$debug_ca_resource" "$native_dir/android-debug-ca.cng.crt"
chmod 600 "$native_dir/android-debug-network-security.cng.xml" "$native_dir/android-debug-ca.cng.crt"
phase_failpoint after-android-cng

NODE_BINARY="$(command -v node)"
export NODE_BINARY
TMPDIR="$android_debug_tmp" run_android_logged_step 'Debug Gradle build' "$native_dir/android-debug-gradle.log" \
  /bin/bash -c 'cd "$1" && ./gradlew --no-daemon --stacktrace -PreactNativeArchitectures=arm64-v8a app:assembleDebug' \
  _ "$repository_root/mobile/android"
node "$script_dir/evidence-receipt.mjs" verify-android-package-provenance \
  --repository "$repository_root" --provenance "$native_dir/android-package-provenance.json" \
  || mobile_e2e_die 'Android package provenance changed during Debug Gradle build'
debug_apk_source="$repository_root/mobile/android/app/build/outputs/apk/debug/app-debug.apk"
debug_apk="$native_dir/neryth-debug.apk"
[[ -f "$debug_apk_source" && ! -L "$debug_apk_source" ]] || mobile_e2e_die 'Android Debug APK is missing'
cp "$debug_apk_source" "$debug_apk"
chmod 600 "$debug_apk"
node "$script_dir/android-debug-scan.mjs" create \
  --apk "$debug_apk" \
  --ca "$run_ca_cert_file" \
  --manifest-output "$native_dir/android-debug-manifest.xml" \
  --network-output "$native_dir/android-debug-network-security.xml" \
  --ca-output "$native_dir/android-debug-ca.crt" \
  --native-inventory-output "$native_dir/android-native-libs-sha256.json" \
  --bundle-output "$native_dir/index.android.bundle" \
  --output "$native_dir/android-debug-scan.json"
[[ -s "$native_dir/index.android.bundle" ]] || mobile_e2e_die 'Android Debug scanner emitted no embedded JS bundle'
node "$script_dir/verify-embedded-config.mjs" --bundle "$native_dir/index.android.bundle" \
  --config "$NERYTH_MOBILE_E2E_RUN_ROOT/config.json" --manifest "$NERYTH_MOBILE_E2E_MANIFEST" \
  --nonce "$NERYTH_MOBILE_E2E_RUN_NONCE" --platform android

for marker in NERYTH_DISPOSABLE_MOBILE_E2E NERYTH_DISPOSABLE_SIMULATOR_UNLOCK \
  NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG; do
  rg -a -F "$marker" "$native_dir/index.android.bundle" >/dev/null \
    || mobile_e2e_die "Android Debug embedded bundle is missing exact E2E marker: $marker"
done

unset EXPO_PUBLIC_NERYTH_E2E_SENTINEL EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK
unset EXPO_PUBLIC_NERYTH_ANDROID_E2E_EMBEDDED_DEBUG
unset EXPO_PUBLIC_NERYTH_IOS_E2E_EMBEDDED_DEBUG NERYTH_MOBILE_E2E_IOS_BUNDLE_SENTINEL
unset NERYTH_MOBILE_E2E_ANDROID_CA_SENTINEL NERYTH_MOBILE_E2E_ANDROID_BUNDLE_SENTINEL
unset NERYTH_MOBILE_E2E_CA_CERT_FILE
android_release_tmp="$(node "$script_dir/native-metro-cache.mjs" "$NERYTH_MOBILE_E2E_RUN_ROOT" "$NERYTH_MOBILE_E2E_RUN_NONCE" android-release)"
TMPDIR="$android_release_tmp" run_android_logged_step 'Release CNG prebuild' "$native_dir/android-release-prebuild.log" \
  /bin/bash -c 'cd "$1" && NODE_ENV=production EXPO_NO_GIT_STATUS=1 npx expo prebuild --clean --platform android --no-install' \
  _ "$repository_root/mobile"
node "$script_dir/evidence-receipt.mjs" verify-android-package-provenance \
  --repository "$repository_root" --provenance "$native_dir/android-package-provenance.json" \
  || mobile_e2e_die 'Android package provenance changed during Release CNG prebuild'
release_manifest_source="$repository_root/mobile/android/app/src/main/AndroidManifest.xml"
release_config="$repository_root/mobile/android/app/src/main/res/xml/neryth_network_security_config.xml"
rg -F 'android:usesCleartextTraffic="false"' "$release_manifest_source" >/dev/null
rg -F 'android:networkSecurityConfig="@xml/neryth_network_security_config"' "$release_manifest_source" >/dev/null
rg -F 'certificates src="system"' "$release_config" >/dev/null
if rg -F 'debug-overrides' "$release_config" >/dev/null; then
  mobile_e2e_die 'release CNG retained Android debug overrides'
fi
if rg -F 'src="user"' "$release_config" >/dev/null; then
  mobile_e2e_die 'release CNG trusts the Android user certificate store'
fi
[[ ! -e "$repository_root/mobile/android/app/src/debug/res/raw/neryth_e2e_ca.crt" ]] \
  || mobile_e2e_die 'release CNG retained the disposable debug CA'
TMPDIR="$android_release_tmp" run_android_logged_step 'Release Gradle build' "$native_dir/android-release-gradle.log" \
  /bin/bash -c 'cd "$1" && NODE_ENV=production ./gradlew --no-daemon --stacktrace -PreactNativeArchitectures=arm64-v8a app:assembleRelease app:bundleRelease' \
  _ "$repository_root/mobile/android"
node "$script_dir/evidence-receipt.mjs" verify-android-package-provenance \
  --repository "$repository_root" --provenance "$native_dir/android-package-provenance.json" \
  || mobile_e2e_die 'Android package provenance changed during Release Gradle build'
release_apk_source="$repository_root/mobile/android/app/build/outputs/apk/release/app-release.apk"
release_aab_source="$repository_root/mobile/android/app/build/outputs/bundle/release/app-release.aab"
[[ -f "$release_apk_source" && -f "$release_aab_source" ]] \
  || mobile_e2e_die 'unsigned Android release boundary artifacts are missing'
cp "$release_apk_source" "$native_dir/neryth-release-boundary.apk"
cp "$release_aab_source" "$native_dir/neryth-release-boundary.aab"
chmod 600 "$native_dir/neryth-release-boundary.apk" "$native_dir/neryth-release-boundary.aab"
node "$script_dir/android-release-scan.mjs" create \
  --apk "$native_dir/neryth-release-boundary.apk" \
  --aab "$native_dir/neryth-release-boundary.aab" \
  --ca "$run_ca_cert_file" \
  --decoder-source "$script_dir/NerythAabXmlDecoder.java" \
  --output "$native_dir/android-release-scan.json"
"$apkanalyzer_binary" manifest print "$native_dir/neryth-release-boundary.apk" \
  >"$native_dir/android-release-manifest.xml"
rg -F 'package="com.neryth.cmms"' "$native_dir/android-release-manifest.xml" >/dev/null
rg -F 'android:usesCleartextTraffic="false"' "$native_dir/android-release-manifest.xml" >/dev/null
unzip -p "$native_dir/neryth-release-boundary.apk" assets/index.android.bundle \
  >"$native_dir/index.android.release.bundle"
[[ -s "$native_dir/index.android.release.bundle" ]] \
  || mobile_e2e_die 'release boundary APK has no embedded JS bundle'
if rg -a -F 'NERYTH_DISPOSABLE_ANDROID_API36_CA' \
  "$native_dir/neryth-release-boundary.apk" "$native_dir/neryth-release-boundary.aab" >/dev/null; then
  mobile_e2e_die 'release boundary contains the Android CA sentinel'
fi
for marker in NERYTH_DISPOSABLE_MOBILE_E2E NERYTH_DISPOSABLE_SIMULATOR_UNLOCK \
  NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE_BUILD \
  NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE NERYTH_DISPOSABLE_IOS_EMBEDDED_DEBUG \
  NERYTH_DISPOSABLE_IOS_EMBEDDED_BUNDLE_BUILD EXPO_PUBLIC_NERYTH_IOS_E2E_EMBEDDED_DEBUG \
  NERYTH_MOBILE_E2E_IOS_BUNDLE_SENTINEL; do
  if rg -a -F "$marker" "$native_dir/index.android.release.bundle" >/dev/null; then
    mobile_e2e_die "release boundary contains disposable marker: $marker"
  fi
done
if unzip -Z1 "$native_dir/neryth-release-boundary.apk" | rg -F 'neryth_e2e_ca' >/dev/null; then
  mobile_e2e_die 'release APK contains the disposable Android CA resource'
fi
if unzip -Z1 "$native_dir/neryth-release-boundary.aab" | rg -F 'neryth_e2e_ca' >/dev/null; then
  mobile_e2e_die 'release AAB contains the disposable Android CA resource'
fi
cp "$release_config" "$native_dir/android-release-network-security.xml"
chmod 600 "$native_dir/android-release-network-security.xml"

port="$(node -e '
const nonce=process.argv[1];
const slots=16;
const value=Number.parseInt(nonce.slice(0,8),16)%slots;
process.stdout.write(String(5554+(value*2)));' "$NERYTH_MOBILE_E2E_RUN_NONCE")"
[[ "$port" =~ ^[0-9]+$ && "$port" -ge 5554 && "$port" -le 5584 && $((port % 2)) -eq 0 ]] \
  || mobile_e2e_die 'derived Android emulator port is invalid'
serial="emulator-$port"
for candidate_port in "$port" "$((port + 1))"; do
  if /usr/sbin/lsof -nP -iTCP:"$candidate_port" -sTCP:LISTEN 2>/dev/null | tail -n +2 | rg . >/dev/null; then
    mobile_e2e_die "Android emulator port collision: $candidate_port"
  fi
done

adb_server_owned=false
if ! /bin/ps -axo command= | awk -v adb="$adb_binary" 'index($0, adb) == 1 { found=1 } END { exit(found ? 0 : 1) }'; then
  adb_server_owned=true
fi
mkdir -m 700 "$avd_home"
printf '{"schemaVersion":2,"runNonce":"%s","deviceProfile":"%s","avdName":"%s","avdPath":"%s"}\n' \
  "$NERYTH_MOBILE_E2E_RUN_NONCE" "$NERYTH_MOBILE_E2E_DEVICE_PROFILE" "$avd_name" "$avd_path" >"$avd_home/.neryth-owned.json"
chmod 600 "$avd_home/.neryth-owned.json"
node - "$identity_path" "$NERYTH_MOBILE_E2E_RUN_NONCE" "$NERYTH_MOBILE_E2E_RUN_ROOT" \
  "$sdk_root" "$adb_binary" "$emulator_binary" "$avd_name" "$avd_home" "$avd_path" \
  "$port" "$serial" "$adb_server_owned" <<'NODE'
const fs = require('node:fs');
const value = {
  schemaVersion: 2,
  runNonce: process.argv[3], runRoot: process.argv[4], sdkRoot: process.argv[5],
  deviceProfile: process.env.NERYTH_MOBILE_E2E_DEVICE_PROFILE,
  adbBinary: process.argv[6], emulatorBinary: process.argv[7], avdName: process.argv[8],
  avdHome: process.argv[9], avdPath: process.argv[10], port: Number(process.argv[11]),
  serial: process.argv[12], emulatorPid: null, emulatorProcessIdentity: null,
  adbServerOwned: process.argv[13] === 'true',
};
fs.writeFileSync(process.argv[2], `${JSON.stringify(value)}\n`, { mode: 0o600, flag: 'wx' });
NODE
run_android_command start-server >/dev/null
if run_android_command devices | tail -n +2 | awk '{print $1}' | rg -Fx "$serial" >/dev/null; then
  mobile_e2e_die 'derived Android emulator serial is already in use'
fi
printf 'no\n' | "$avdmanager_binary" create avd \
  --name "$avd_name" \
  --package 'system-images;android-36;google_apis;arm64-v8a' \
  --device "$avd_device" \
  --path "$avd_path" >"$native_dir/android-avd-create.log" 2>&1
phase_failpoint after-android-avd

"$emulator_binary" "@$avd_name" -port "$port" -no-snapshot -no-boot-anim \
  -no-audio -camera-back emulated -camera-front none -gpu host \
  >"$native_dir/android-emulator.log" 2>&1 &
emulator_pid="$!"
emulator_command=''
for _ in {1..100}; do
  emulator_command="$(ps -p "$emulator_pid" -o command= 2>/dev/null || true)"
  [[ "$emulator_command" == "$qemu_binary @$avd_name "* ]] && break
  kill -0 "$emulator_pid" >/dev/null 2>&1 \
    || mobile_e2e_die 'Android emulator exited before its QEMU identity stabilized'
  sleep 0.05
done
[[ "$emulator_command" == "$qemu_binary @$avd_name "* ]] \
  || mobile_e2e_die 'Android emulator QEMU identity did not stabilize'
emulator_pid_identity="$(mobile_e2e_pid_identity "$emulator_pid" "$qemu_binary")"
emulator_process_digest="${emulator_pid_identity#*:}"
node - "$identity_path" "$emulator_pid" "$emulator_process_digest" <<'NODE'
const fs = require('node:fs');
const file = process.argv[2];
const value = JSON.parse(fs.readFileSync(file, 'utf8'));
value.emulatorPid = Number(process.argv[3]);
value.emulatorProcessIdentity = process.argv[4];
const temporary = `${file}.tmp`;
fs.writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: 'wx' });
fs.renameSync(temporary, file);
NODE
phase_failpoint after-android-emulator

run_android_command -s "$serial" wait-for-device
wait_for_android_boot() {
  local deadline_seconds=$((SECONDS + android_boot_timeout_seconds))
  local remaining probe_timeout boot_completed=0
  while (( SECONDS < deadline_seconds )); do
    remaining=$((deadline_seconds - SECONDS))
    (( remaining > 0 )) || break
    probe_timeout="$android_adb_timeout_seconds"
    (( remaining < probe_timeout )) && probe_timeout="$remaining"
    if [[ "$(run_android_command_with_timeout "$probe_timeout" -s "$serial" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" == '1' ]]; then
      boot_completed=1
      break
    fi
    kill -0 "$emulator_pid" >/dev/null 2>&1 || mobile_e2e_die 'Android emulator exited during boot'
    sleep 0.5
  done
  [[ "$boot_completed" == 1 ]] \
    || mobile_e2e_die "Android API 36 emulator did not finish booting within ${android_boot_timeout_seconds}s aggregate deadline"
}
wait_for_android_boot
guest_api="$(run_android_command -s "$serial" shell getprop ro.build.version.sdk | tr -d '\r')"
guest_abi="$(run_android_command -s "$serial" shell getprop ro.product.cpu.abi | tr -d '\r')"
guest_avd="$(run_android_command -s "$serial" emu avd name | tr -d '\r' | head -1)"
[[ "$guest_api" == '36' && "$guest_abi" == 'arm64-v8a' && "$guest_avd" == "$avd_name" ]] \
  || mobile_e2e_die 'Android emulator API, ABI, or AVD identity mismatch'
run_android_command -s "$serial" reverse --remove-all >/dev/null
run_android_command -s "$serial" reverse "tcp:$NERYTH_MOBILE_E2E_GATEWAY_PORT" \
  "tcp:$NERYTH_MOBILE_E2E_GATEWAY_PORT"
expected_reverse="tcp:$NERYTH_MOBILE_E2E_GATEWAY_PORT tcp:$NERYTH_MOBILE_E2E_GATEWAY_PORT"
reverse_list="$(run_android_command -s "$serial" reverse --list | tr -d '\r')"
if [[ "$reverse_list" != "$expected_reverse" && "$reverse_list" != "$serial $expected_reverse" \
    && ! "$reverse_list" =~ ^host-[1-9][0-9]*\ tcp:${NERYTH_MOBILE_E2E_GATEWAY_PORT}\ tcp:${NERYTH_MOBILE_E2E_GATEWAY_PORT}$ ]]; then
  mobile_e2e_die 'Android reverse transport receipt did not bind the exact gateway port'
fi
printf '%s\n' "$expected_reverse" >"$native_dir/android-adb-reverse.txt"
phase_failpoint after-android-reverse

run_android_command -s "$serial" install -r -t "$debug_apk" >"$native_dir/android-install.log"
[[ "$(run_android_command -s "$serial" shell pm path com.neryth.cmms | tr -d '\r')" == package:* ]] \
  || mobile_e2e_die 'Neryth Android package was not installed on the exact emulator'
phase_failpoint after-android-install

maestro_environment="$native_dir/maestro-environment"
node - "$NERYTH_MOBILE_E2E_MANIFEST" "$maestro_environment" <<'NODE'
const crypto = require('node:crypto');
const fs = require('node:fs');
const manifest = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const fixture = manifest.fixture;
const scenarios = fixture.scenarios;
if (manifest.schemaVersion !== 2) throw new Error('Fixture manifest schema v2 is required');
const eventBytes = crypto.createHash('sha256').update(`${manifest.runNonce}\0android-push-control`).digest().subarray(0, 16);
eventBytes[6] = (eventBytes[6] & 15) | 64; eventBytes[8] = (eventBytes[8] & 63) | 128;
const hex = eventBytes.toString('hex');
const eventId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
const payload = encodeURIComponent(JSON.stringify({
  protocolVersion: 2, eventId, eventType: 'RECORD_CHANGED',
  deepLinkHint: { target: 'WORK_ORDER', recordId: fixture.workOrderId },
}));
const values = {
  MAESTRO_E2E_WORKSPACE: manifest.companyId,
  MAESTRO_E2E_IDENTIFIER: fixture.emails.technician,
  MAESTRO_E2E_READ_ONLY_WORKSPACE: fixture.accounts.readOnly.companyId,
  MAESTRO_E2E_READ_ONLY_IDENTIFIER: fixture.accounts.readOnly.email,
  MAESTRO_E2E_PRIVACY_WORKSPACE: fixture.accounts.privacy.companyId,
  MAESTRO_E2E_PRIVACY_IDENTIFIER: fixture.accounts.privacy.email,
  MAESTRO_E2E_PRIVACY_DELETION_REQUEST_ID: fixture.accounts.privacy.deletionRequestId,
  MAESTRO_E2E_CONFLICT_IDENTIFIER: fixture.emails.otherTechnician,
  MAESTRO_E2E_MANAGER_IDENTIFIER: fixture.emails.manager,
  MAESTRO_E2E_BASELINE_FACILITY_ID: fixture.facilityId,
  MAESTRO_E2E_SECONDARY_FACILITY_ID: scenarios.multiWork.facilityId,
  MAESTRO_E2E_UNAUTHORIZED_FACILITY_ID: fixture.scope.unauthorizedFacilityId,
  MAESTRO_E2E_BASELINE_WORK_ORDER_ID: fixture.workOrderId,
  MAESTRO_E2E_MULTI_WORK_ORDER_1_ID: scenarios.multiWork.workOrderIds[0],
  MAESTRO_E2E_MULTI_WORK_ORDER_2_ID: scenarios.multiWork.workOrderIds[1],
  MAESTRO_E2E_UNAUTHORIZED_WORK_ORDER_ID: fixture.scope.unauthorizedFacilityWorkOrderId,
  MAESTRO_E2E_OTHER_PRINCIPAL_WORK_ORDER_ID: fixture.scope.otherPrincipalWorkOrderId,
  MAESTRO_E2E_DECOY_WORK_ORDER_ID: fixture.scope.decoyWorkOrderId,
  MAESTRO_E2E_MULTIPART_CONFLICT_WORK_ORDER_ID: scenarios.multipartConflict.workOrderId,
  MAESTRO_E2E_APPROVAL_WORK_ORDER_ID: scenarios.approval.workOrderId,
  MAESTRO_E2E_REVOKE_TARGET_DEVICE_ID: scenarios.deviceRevocation.targetDeviceId,
  MAESTRO_E2E_DEVICE_PROFILE: process.env.NERYTH_MOBILE_E2E_DEVICE_PROFILE,
  MAESTRO_E2E_ANDROID_PUSH_LINK: `neryth://e2e/push?sentinel=NERYTH_DISPOSABLE_ANDROID_PUSH_CONTROL&payload=${payload}`,
};
const safe = /^[A-Za-z0-9@._:+%?=&\/-]+$/;
if (Object.values(values).some((value) => typeof value !== 'string' || !safe.test(value))) throw new Error('Unsafe Maestro fixture value');
fs.writeFileSync(process.argv[3], Object.entries(values).map(([key, value]) => `export ${key}='${value}'`).join('\n') + '\n', { mode: 0o600, flag: 'wx' });
NODE
# shellcheck disable=SC1090
source "$maestro_environment"
password="$(<"$NERYTH_MOBILE_E2E_RUN_ROOT/secrets/audit_password")"
export MAESTRO_E2E_PASSWORD="$password"
export MAESTRO_E2E_METER_READING='101'

run_maestro() {
  local stage="$1" flow="$2" expected_flow="$3"
  local application_pid='' post_failure_application_pid='' pid_attribution='PID_UNAVAILABLE'
  local lifecycle_reset=1 flow_path="$repository_root/mobile/e2e/maestro/$flow" flow_scan_status
  local baseline_tombstones='' tombstone_listing='' tombstone_content=''
  local baseline_logcat='' logcat_output='' baseline_exit_info='' exit_info_output=''
  local baseline_tombstones_status='UNAVAILABLE' baseline_logcat_status='UNAVAILABLE'
  local baseline_exit_info_status='UNAVAILABLE'
  local tombstone_status='UNAVAILABLE' application_exit_info_status='UNAVAILABLE' logcat_status='UNAVAILABLE'
  if [[ -f "$flow_path" && ! -L "$flow_path" ]]; then
    if rg -q -- '(^|[[:space:]-])(launchApp|stopApp|clearState)(:|[[:space:]]|$)' "$flow_path"; then
      lifecycle_reset=1
    else
      flow_scan_status=$?
      if [[ "$flow_scan_status" -eq 1 ]]; then
        lifecycle_reset=0
      else
        mobile_e2e_die "Android Maestro flow lifecycle scan failed: $flow"
      fi
    fi
  fi
  if [[ -n "${harness_provenance_url:-}" ]]; then
    record_harness_marker native-maestro "$stage" start \
      || mobile_e2e_die 'Android Maestro start provenance could not be recorded'
  fi
  if application_pid="$(read_android_application_pid)"; then
    pid_attribution='PID_BOUND'
    if baseline_tombstones="$(
      run_android_command -s "$serial" shell ls -t /data/tombstones/tombstone_\* 2>>"$native_dir/android-cleanup.log" \
        | tr -d '\r'
    )"; then
      baseline_tombstones_status='CAPTURED'
    else
      baseline_tombstones_status='FAILED'
    fi
    if baseline_logcat="$(
      run_android_command -s "$serial" logcat --pid="$application_pid" -d -t 4000 \
        2>>"$native_dir/android-cleanup.log" | tail -c 4194304
    )"; then
      baseline_logcat_status='CAPTURED'
    else
      baseline_logcat_status='FAILED'
    fi
    if baseline_exit_info="$(
      run_android_command -s "$serial" shell dumpsys activity exit-info com.neryth.cmms \
        2>>"$native_dir/android-cleanup.log" | tail -c 4194304
    )"; then
      baseline_exit_info_status='CAPTURED'
    else
      baseline_exit_info_status='FAILED'
    fi
  fi
  if ! run_maestro_command --device "$serial" test --no-ansi --format JUNIT \
      --output "$native_dir/maestro-android-$stage.xml" \
      --debug-output "$native_dir/maestro-debug/android-$stage" --flatten-debug-output \
      "$repository_root/mobile/e2e/maestro/$flow" >"$native_dir/maestro-android-$stage.raw.log" 2>&1; then
    run_android_command -s "$serial" exec-out screencap -p \
      >"$native_dir/maestro-android-failure.png" 2>>"$native_dir/android-cleanup.log" || true
    if run_android_command -s "$serial" shell uiautomator dump \
        /sdcard/neryth-maestro-failure.xml >/dev/null 2>>"$native_dir/android-cleanup.log"; then
      run_android_command -s "$serial" exec-out cat /sdcard/neryth-maestro-failure.xml \
        >"$native_dir/maestro-android-failure-ui.xml" 2>>"$native_dir/android-cleanup.log" || true
      run_android_command -s "$serial" shell rm -f /sdcard/neryth-maestro-failure.xml \
        >>"$native_dir/android-cleanup.log" 2>&1 || true
    fi
    if post_failure_application_pid="$(read_android_application_pid)"; then
      if [[ -z "$application_pid" ]]; then
        post_failure_application_pid=''
        pid_attribution='PID_UNAVAILABLE'
      elif [[ "$post_failure_application_pid" != "$application_pid" ]]; then
        pid_attribution='PID_MISMATCH'
      else
        pid_attribution='PID_BOUND'
      fi
    elif [[ -n "$application_pid" ]]; then
      post_failure_application_pid=''
      pid_attribution='PID_POST_UNAVAILABLE'
    else
      post_failure_application_pid=''
      pid_attribution='PID_UNAVAILABLE'
    fi
    if [[ -z "$application_pid" ]]; then
      printf 'NERYTH_MOBILE_LOGCAT_UNAVAILABLE_NO_APPLICATION_PID\n' \
        >"$native_dir/android-failure-logcat.raw.log"
      logcat_status='UNAVAILABLE'
    elif logcat_output="$(
      run_android_command -s "$serial" logcat --pid="$application_pid" -d -t 4000 \
        2>>"$native_dir/android-cleanup.log" | tail -c 4194304
    )"; then
      if [[ -z "$logcat_output" ]]; then
        printf 'NERYTH_MOBILE_LOGCAT_EMPTY\n' >"$native_dir/android-failure-logcat.raw.log"
        logcat_status='EMPTY'
      elif [[ "$baseline_logcat_status" != 'CAPTURED' ]]; then
        printf '%s\n' "$logcat_output" >"$native_dir/android-failure-logcat.raw.log"
        logcat_status='AMBIGUOUS'
      elif [[ "$logcat_output" == "$baseline_logcat" ]]; then
        printf 'NERYTH_MOBILE_LOGCAT_STALE_NO_NEW_RECORD\n' \
          >"$native_dir/android-failure-logcat.raw.log"
        logcat_status='AMBIGUOUS'
      elif printf '%s\n' "$logcat_output" \
          | rg -q -- "(^|[[:space:]])${application_pid}[[:space:]]"; then
        printf '%s\n' "$logcat_output" >"$native_dir/android-failure-logcat.raw.log"
        logcat_status='CAPTURED'
      else
        printf '%s\n' "$logcat_output" >"$native_dir/android-failure-logcat.raw.log"
        logcat_status='AMBIGUOUS'
      fi
    else
      printf 'NERYTH_MOBILE_LOGCAT_CAPTURE_FAILED\n' \
        >"$native_dir/android-failure-logcat.raw.log"
      logcat_status='FAILED'
    fi
    if [[ -z "$application_pid" || "$baseline_tombstones_status" != 'CAPTURED' ]]; then
      printf 'NERYTH_MOBILE_TOMBSTONE_UNAVAILABLE_NO_ATTRIBUTABLE_BASELINE\n' \
        >"$native_dir/android-failure-tombstone.raw.log"
      tombstone_status='UNAVAILABLE'
    elif tombstone_listing="$(
      run_android_command -s "$serial" shell ls -t /data/tombstones/tombstone_\* 2>>"$native_dir/android-cleanup.log" \
        | tr -d '\r'
    )"; then
      local tombstone_seen=0 tombstone_mismatch=0 tombstone_capture_failed=0 tombstone_captured=0
      while IFS= read -r tombstone_path; do
        [[ -n "$tombstone_path" ]] || continue
        if [[ ! "$tombstone_path" =~ ^/data/tombstones/tombstone_[0-9]+$ ]]; then
          tombstone_mismatch=1
          continue
        fi
        if printf '%s\n' "$baseline_tombstones" | rg -F -x -q -- "$tombstone_path"; then
          tombstone_mismatch=1
          continue
        fi
        tombstone_seen=1
        if tombstone_content="$(
          run_android_command -s "$serial" shell cat "$tombstone_path" \
            2>>"$native_dir/android-cleanup.log" | tail -c 4194304
        )"; then
          if printf '%s\n' "$tombstone_content" \
              | rg -q -- "(^|[^0-9])pid[=:][[:space:]]*${application_pid}([^0-9]|$)"; then
            printf '%s\n' "$tombstone_content" >"$native_dir/android-failure-tombstone.raw.log"
            tombstone_status='CAPTURED'
            tombstone_captured=1
            break
          fi
          tombstone_mismatch=1
        else
          tombstone_capture_failed=1
        fi
      done <<<"$tombstone_listing"
      if [[ "$tombstone_captured" == 0 ]]; then
        if [[ "$tombstone_mismatch" == 1 || "$tombstone_seen" == 1 ]]; then
          printf 'NERYTH_MOBILE_TOMBSTONE_AMBIGUOUS_NO_CURRENT_PID_MATCH\n' \
            >"$native_dir/android-failure-tombstone.raw.log"
          tombstone_status='AMBIGUOUS'
        elif [[ "$tombstone_capture_failed" == 1 ]]; then
          printf 'NERYTH_MOBILE_TOMBSTONE_CAPTURE_FAILED\n' \
            >"$native_dir/android-failure-tombstone.raw.log"
          tombstone_status='FAILED'
        else
          printf 'NERYTH_MOBILE_TOMBSTONE_UNAVAILABLE\n' \
            >"$native_dir/android-failure-tombstone.raw.log"
          tombstone_status='UNAVAILABLE'
        fi
      fi
    else
      printf 'NERYTH_MOBILE_TOMBSTONE_CAPTURE_FAILED\n' >"$native_dir/android-failure-tombstone.raw.log"
      tombstone_status='FAILED'
    fi
    if [[ -z "$application_pid" || "$baseline_exit_info_status" != 'CAPTURED' ]]; then
      printf 'NERYTH_MOBILE_APPLICATION_EXIT_INFO_UNAVAILABLE_NO_ATTRIBUTABLE_BASELINE\n' \
        >"$native_dir/android-failure-application-exit-info.raw.log"
      application_exit_info_status='UNAVAILABLE'
    elif exit_info_output="$(
      run_android_command -s "$serial" shell dumpsys activity exit-info com.neryth.cmms \
        2>>"$native_dir/android-cleanup.log" | tail -c 4194304
    )"; then
      if [[ -z "$exit_info_output" ]]; then
        printf 'NERYTH_MOBILE_APPLICATION_EXIT_INFO_EMPTY\n' \
          >"$native_dir/android-failure-application-exit-info.raw.log"
        application_exit_info_status='EMPTY'
      elif [[ "$exit_info_output" == "$baseline_exit_info" ]]; then
        printf 'NERYTH_MOBILE_APPLICATION_EXIT_INFO_STALE_NO_NEW_RECORD\n' \
          >"$native_dir/android-failure-application-exit-info.raw.log"
        application_exit_info_status='AMBIGUOUS'
      elif printf '%s\n' "$exit_info_output" \
          | rg -q -- "(^|[^0-9])pid[=:][[:space:]]*${application_pid}([^0-9]|$)" \
          && printf '%s\n' "$exit_info_output" | rg -q -F -- 'com.neryth.cmms'; then
        printf '%s\n' "$exit_info_output" >"$native_dir/android-failure-application-exit-info.raw.log"
        application_exit_info_status='CAPTURED'
      else
        printf '%s\n' "$exit_info_output" \
          >"$native_dir/android-failure-application-exit-info.raw.log"
        application_exit_info_status='AMBIGUOUS'
      fi
    else
      printf 'NERYTH_MOBILE_APPLICATION_EXIT_INFO_CAPTURE_FAILED\n' \
        >"$native_dir/android-failure-application-exit-info.raw.log"
      application_exit_info_status='FAILED'
    fi
    if [[ "$lifecycle_reset" == 1 ]]; then
      pid_attribution='PID_LIFECYCLE_UNBOUND'
    fi
    if [[ "$pid_attribution" == 'PID_MISMATCH'
        || "$pid_attribution" == 'PID_POST_UNAVAILABLE'
        || "$pid_attribution" == 'PID_LIFECYCLE_UNBOUND' ]]; then
      [[ "$logcat_status" == 'CAPTURED' ]] && logcat_status='AMBIGUOUS'
      [[ "$tombstone_status" == 'CAPTURED' ]] && tombstone_status='AMBIGUOUS'
      [[ "$application_exit_info_status" == 'CAPTURED' ]] && application_exit_info_status='AMBIGUOUS'
    fi
    node - "$native_dir/maestro-android-failure-stage.json" "$stage" \
      "$application_pid" "$post_failure_application_pid" "$pid_attribution" \
      "$tombstone_status" "$application_exit_info_status" "$logcat_status" <<'NODE'
const fs = require('node:fs');
const statuses = {
  tombstone: { artifact: 'android-failure-tombstone.redacted.log', status: process.argv[7] },
  applicationExitInfo: { artifact: 'android-failure-application-exit-info.redacted.log', status: process.argv[8] },
  logcat: { artifact: 'android-failure-logcat.redacted.log', status: process.argv[9] },
};
const values = Object.values(statuses).map(({ status }) => status);
const captured = values.filter((status) => status === 'CAPTURED').length;
const status = captured === values.length ? 'CAPTURED'
  : captured > 0 ? 'PARTIAL' : values.includes('FAILED') ? 'FAILED'
    : values.includes('AMBIGUOUS') ? 'AMBIGUOUS' : 'UNAVAILABLE';
const pid = (value) => /^[1-9][0-9]{0,9}$/.test(value) ? Number(value) : null;
fs.writeFileSync(process.argv[2], `${JSON.stringify({
  schemaVersion: 1,
  stage: process.argv[3],
  crashAttestation: {
    schemaVersion: 1, status, redacted: true,
    applicationPid: pid(process.argv[4]), postFailureApplicationPid: pid(process.argv[5]),
    pidAttribution: process.argv[6], sources: statuses,
  },
})}\n`, { mode: 0o600, flag: 'wx' });
NODE
    if [[ -n "${harness_provenance_url:-}" ]]; then
      record_harness_marker native-maestro "$stage" failed || true
    fi
    printf 'Android Maestro %s failed; bounded log tail follows\n' "$stage" >&2
    tail -c 4194304 "$native_dir/maestro-android-$stage.raw.log" >&2 || true
    return 1
  fi
  if ! node "$script_dir/evidence-receipt.mjs" maestro-junit \
      --input "$native_dir/maestro-android-$stage.xml" \
      --output "$native_dir/maestro-android-$stage-summary.json" \
      --expected-flow "$expected_flow"; then
    if [[ -n "${harness_provenance_url:-}" ]]; then
      record_harness_marker native-maestro "$stage" failed || true
    fi
    return 1
  fi
  if [[ -n "${harness_provenance_url:-}" ]]; then
    record_harness_marker native-maestro "$stage" complete \
      || mobile_e2e_die 'Android Maestro completion provenance could not be recorded'
  fi
}

run_maestro offline 01-offline-submit.yaml 'P0 offline submit'
phase_failpoint after-android-offline
run_maestro relaunch 02-relaunch-recovery.yaml 'P0 durable relaunch recovery'
phase_failpoint after-android-relaunch
run_maestro reconnect 03-reconnect-applied.yaml 'P0 reconnect to immutable applied receipt'
run_maestro account 04-account-read-only-privacy.yaml 'P1 account read-only privacy recovery'
run_maestro multi-work 05-multi-work-facility.yaml 'P1 multi work and facility isolation'
run_maestro multipart-checkpoint 06a-multipart-checkpoint.yaml 'P1 multipart checkpoint before relaunch'
(cd "$repository_root" && npm --prefix backend run --silent mobile:e2e:fixture:inject-version-conflict) \
  >"$native_dir/conflict-injection.json"
node "$script_dir/evidence-receipt.mjs" conflict-injection \
  --input "$native_dir/conflict-injection.json" \
  --manifest "$NERYTH_MOBILE_E2E_MANIFEST" \
  || mobile_e2e_die 'guarded conflict injection receipt is invalid'
run_maestro multipart-conflict 06b-relaunch-conflict.yaml 'P1 multipart relaunch and conflict recovery'
run_maestro approval 07-supervisor-approval.yaml 'P1 supervisor operational approval'
run_maestro device-delivery 08-device-deep-link-push.yaml 'P1 device deep link and push recovery'
run_android_command -s "$serial" shell settings put system font_scale 2.0
[[ "$(run_android_command -s "$serial" shell settings get system font_scale | tr -d '\r')" == '2.0' ]] \
  || mobile_e2e_die 'Android 200 percent font scale was not applied'
run_maestro accessibility 09-a11y-rtl-tablet.yaml 'P1 accessibility RTL and responsive layout'
run_android_command -s "$serial" exec-out screencap -p >"$native_dir/android-final.png"
[[ -s "$native_dir/android-final.png" ]] || mobile_e2e_die 'Android final screenshot is empty'
node -e 'const fs=require("node:fs");const v=fs.readFileSync(process.argv[1]);if(v.length<8||!v.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))process.exit(2)' \
  "$native_dir/android-final.png" || mobile_e2e_die 'Android final screenshot is not a PNG'
phase_failpoint after-android-native-attachment

if ! run_android_command -s "$serial" shell run-as com.neryth.cmms find cache \
  -name neryth-disposable-mobile-e2e-capture.jpg -print \
  >"$native_dir/android-cache-inventory.txt" 2>"$native_dir/android-cache-inventory.stderr.log"; then
  mobile_e2e_die 'Android application cache inspection failed'
fi
if tr -d '\r' <"$native_dir/android-cache-inventory.txt" | rg . >/dev/null; then
  mobile_e2e_die 'plaintext camera fixture remains in the Android application cache'
fi
if ! run_android_command -s "$serial" shell run-as com.neryth.cmms find files \
  -name .neryth-disposable-mobile-e2e-transport-fault -print \
  >"$native_dir/android-files-inventory.txt" 2>"$native_dir/android-files-inventory.stderr.log"; then
  mobile_e2e_die 'Android application files inspection failed'
fi
if tr -d '\r' <"$native_dir/android-files-inventory.txt" | rg . >/dev/null; then
  mobile_e2e_die 'transport fault marker remained after Android online recovery'
fi

debug_apk_sha="$(shasum -a 256 "$debug_apk" | awk '{print $1}')"
bundle_sha="$(shasum -a 256 "$native_dir/index.android.bundle" | awk '{print $1}')"
bundle_bytes="$(wc -c <"$native_dir/index.android.bundle" | tr -d '[:space:]')"
debug_manifest_sha="$(shasum -a 256 "$native_dir/android-debug-manifest.xml" | awk '{print $1}')"
debug_network_sha="$(shasum -a 256 "$native_dir/android-debug-network-security.xml" | awk '{print $1}')"
debug_ca_resource_sha="$(shasum -a 256 "$native_dir/android-debug-ca.crt" | awk '{print $1}')"
debug_scan_sha="$(shasum -a 256 "$native_dir/android-debug-scan.json" | awk '{print $1}')"
native_libraries_inventory_sha="$(shasum -a 256 "$native_dir/android-native-libs-sha256.json" | awk '{print $1}')"
sdk_inventory_sha="$(shasum -a 256 "$native_dir/android-sdk-inventory.json" | awk '{print $1}')"
release_scan_sha="$(shasum -a 256 "$native_dir/android-release-scan.json" | awk '{print $1}')"
reverse_sha="$(shasum -a 256 "$native_dir/android-adb-reverse.txt" | awk '{print $1}')"
avd_config_sha="$(shasum -a 256 "$avd_path/config.ini" | awk '{print $1}')"
template_provenance_sha="$(shasum -a 256 "$native_dir/android-build-template-provenance.json" | awk '{print $1}')"
cp "$avd_path/config.ini" "$native_dir/android-avd-config.ini"
chmod 600 "$native_dir/android-avd-config.ini"
screenshot_sha="$(shasum -a 256 "$native_dir/android-final.png" | awk '{print $1}')"
fixture_source_sha="$(node -e 'const v=require(process.argv[1]);process.stdout.write(v.sourceSha256)' "$fixture_path")"
node - "$native_dir/native-summary.json" "$serial" "$avd_name" "$port" "$guest_api" "$guest_abi" \
  "$debug_apk_sha" "$bundle_sha" "$bundle_bytes" "$debug_manifest_sha" "$debug_network_sha" "$native_libraries_inventory_sha" "$sdk_inventory_sha" \
  "$debug_ca_resource_sha" "$ca_fingerprint" "$debug_scan_sha" "$native_dir/android-release-scan.json" "$release_scan_sha" \
  "$reverse_sha" "$avd_config_sha" "$screenshot_sha" "$fixture_source_sha" "$template_provenance_sha" \
  "$camera_hash_status" <<'NODE'
const fs = require('node:fs');
const releaseScan = JSON.parse(fs.readFileSync(process.argv[18], 'utf8'));
const value = {
  schemaVersion: 2, status: process.argv[25], sourceCommit: process.env.NERYTH_MOBILE_E2E_SOURCE_COMMIT,
  nativeStartedAt: process.env.NERYTH_MOBILE_E2E_NATIVE_STARTED_AT, platform: 'ANDROID_EMULATOR',
  deviceProfile: process.env.NERYTH_MOBILE_E2E_DEVICE_PROFILE,
  application: {
    package: 'com.neryth.cmms', configuration: 'Debug', embeddedBundle: true,
    nativeAbis: ['arm64-v8a'],
    apkSha256: process.argv[8], jsBundleSha256: process.argv[9], jsBundleBytes: Number(process.argv[10]),
    manifestSha256: process.argv[11], networkSecurityConfigSha256: process.argv[12],
    nativeLibrariesInventorySha256: process.argv[13], debugPackageScanSha256: process.argv[17],
  },
  emulator: {
    serial: process.argv[3], name: process.argv[4], port: Number(process.argv[5]),
    api: Number(process.argv[6]), abi: process.argv[7], owned: true,
    deviceProfile: process.env.NERYTH_MOBILE_E2E_DEVICE_PROFILE, configSha256: process.argv[21],
  },
  toolchain: {
    androidSdkRoot: process.env.ANDROID_SDK_ROOT, androidSdkInventorySha256: process.argv[14],
    maestro: '2.8.0', javaMajor: 17, node: '22.13.0',
    androidAdbTimeoutSeconds: 30, androidBootTimeoutSeconds: 180, maestroTimeoutSeconds: 900,
    androidTemplateProvenanceSha256: process.argv[24],
  },
  debugTrust: {
    cleartext: false, userCaTrusted: false, runCaResourceSha256: process.argv[15],
    runCaFingerprintSha256: process.argv[16],
  },
  releaseBoundary: {
    nonStoreBoundaryOnly: true, releaseCredentialClaimed: false, cleartext: false, debugCaPresent: false,
    releaseScanSha256: process.argv[19], manifestSha256: releaseScan.apk.manifestSha256,
    networkSecurityConfigSha256: releaseScan.apk.networkSecurityConfigSha256,
    aabManifestSha256: releaseScan.aab.manifestSha256,
    aabNetworkSecurityConfigSha256: releaseScan.aab.networkSecurityConfigSha256,
    jsBundleSha256: releaseScan.apk.jsBundleSha256,
    apkSha256: releaseScan.apk.sha256, aabSha256: releaseScan.aab.sha256,
  },
  connectivity: { gatewayHost: '127.0.0.1', reverseReceiptSha256: process.argv[20] },
  cameraFixture: {
    sourceSha256: process.argv[23],
    expectedSanitizedSha256: process.env.NERYTH_MOBILE_E2E_EXPECTED_ATTACHMENT_SHA256,
    exifExpected: false,
  },
  stages: [
    ['offline', 'P0 offline submit'],
    ['relaunch', 'P0 durable relaunch recovery'],
    ['reconnect', 'P0 reconnect to immutable applied receipt'],
    ['account', 'P1 account read-only privacy recovery'],
    ['multi-work', 'P1 multi work and facility isolation'],
    ['multipart-checkpoint', 'P1 multipart checkpoint before relaunch'],
    ['multipart-conflict', 'P1 multipart relaunch and conflict recovery'],
    ['approval', 'P1 supervisor operational approval'],
    ['device-delivery', 'P1 device deep link and push recovery'],
    ['accessibility', 'P1 accessibility RTL and responsive layout'],
  ].map(([stage, flow]) => ({ stage, flow, status: 'PASS' })),
  accessibility: { fontScale: 2, locales: ['en', 'tr', 'ar'], rtl: true, lightDark: true },
  boundaries: {
    airplaneModeClaimed: false, biometricAuthenticationClaimed: false,
    physicalDeviceClaimed: false, storeReleaseClaimed: false, physicalCameraClaimed: false,
    plaintextCameraCacheEmpty: true, transportMarkerCleared: true,
    finalScreenshotSha256: process.argv[22],
  },
};
fs.writeFileSync(process.argv[2], `${JSON.stringify(value)}\n`, { mode: 0o600, flag: 'wx' });
NODE
