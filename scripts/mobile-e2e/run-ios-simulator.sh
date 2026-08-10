#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
repository_root="$(cd "$script_dir/../.." && pwd -P)"
# shellcheck source=lib.sh
source "$script_dir/lib.sh"

required_env=(
  NERYTH_MOBILE_E2E_RUN_ROOT NERYTH_MOBILE_E2E_RUN_NONCE
  NERYTH_MOBILE_E2E_SOURCE_COMMIT NERYTH_MOBILE_E2E_MANIFEST
  NERYTH_MOBILE_E2E_CA_CERT_FILE NERYTH_MOBILE_E2E_GATEWAY_PORT
  NERYTH_MOBILE_E2E_UPLOAD_ORIGIN NERYTH_MOBILE_E2E_NATIVE_STARTED_AT
)
for name in "${required_env[@]}"; do
  [[ -n "${!name:-}" ]] || mobile_e2e_die "missing native E2E environment: $name"
done
[[ "$NERYTH_MOBILE_E2E_RUN_ROOT" == "/private/tmp/neryth-mobile-e2e.$NERYTH_MOBILE_E2E_RUN_NONCE" \
    && "$NERYTH_MOBILE_E2E_RUN_NONCE" =~ ^[0-9a-f]{32,64}$ ]] \
  || mobile_e2e_die 'native E2E run root is not run-owned'
[[ "$(git -C "$repository_root" rev-parse HEAD)" == "$NERYTH_MOBILE_E2E_SOURCE_COMMIT" \
    && -z "$(git -C "$repository_root" status --porcelain=v1 --untracked-files=all)" ]] \
  || mobile_e2e_die 'native E2E requires the unchanged clean source commit'

native_dir="$NERYTH_MOBILE_E2E_RUN_ROOT/native"
identity_path="$native_dir/simulator.json"
mkdir -m 700 "$native_dir" "$native_dir/maestro-debug"
umask 077
[[ ! -e "$repository_root/mobile/ios" && ! -L "$repository_root/mobile/ios" ]] \
  || mobile_e2e_die 'native E2E requires an absent generated mobile/ios tree'

runtime_identifier="$(xcrun simctl list runtimes -j | node -e '
let data=""; process.stdin.on("data", (chunk) => data += chunk).on("end", () => {
  const candidates = JSON.parse(data).runtimes.filter((value) => value.isAvailable && /^com\.apple\.CoreSimulator\.SimRuntime\.iOS-/.test(value.identifier));
  candidates.sort((left, right) => right.version.localeCompare(left.version, undefined, { numeric: true }));
  if (candidates.length === 0) process.exit(2);
  process.stdout.write(candidates[0].identifier);
});')"
device_type='com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro'
simulator_name="Neryth-Mobile-E2E-${NERYTH_MOBILE_E2E_RUN_NONCE:0:12}"
simulator_udid="$(xcrun simctl create "$simulator_name" "$device_type" "$runtime_identifier")"
[[ "$simulator_udid" =~ ^[0-9A-F]{8}-[0-9A-F-]{27}$ ]] || mobile_e2e_die 'simctl returned an invalid owned UDID'
node - "$identity_path" "$simulator_udid" "$simulator_name" "$runtime_identifier" <<'NODE'
const fs = require('node:fs');
const value = { schemaVersion: 1, runNonce: process.env.NERYTH_MOBILE_E2E_RUN_NONCE, udid: process.argv[3], name: process.argv[4], runtime: process.argv[5] };
fs.writeFileSync(process.argv[2], `${JSON.stringify(value)}\n`, { mode: 0o600, flag: 'wx' });
NODE
phase_failpoint() {
  local expected="$1"
  if [[ "${NERYTH_MOBILE_E2E_FAIL_AFTER:-}" == "$expected" ]]; then
    mobile_e2e_die "injected disposable failure after $expected"
  fi
}
phase_failpoint after-simulator-create

xcrun simctl boot "$simulator_udid"
xcrun simctl bootstatus "$simulator_udid" -b
xcrun simctl keychain "$simulator_udid" reset
xcrun simctl keychain "$simulator_udid" add-root-cert "$NERYTH_MOBILE_E2E_CA_CERT_FILE"
phase_failpoint after-simulator-cert

cd "$repository_root/mobile"
printf '{"schemaVersion":1,"runNonce":"%s","relativePath":"mobile/ios"}\n' \
  "$NERYTH_MOBILE_E2E_RUN_NONCE" >"$native_dir/generated-ios.json"
chmod 600 "$native_dir/generated-ios.json"
EXPO_NO_GIT_STATUS=1 npx expo prebuild --clean --platform ios --no-install >"$native_dir/prebuild.log" 2>&1
cd ios
pod install >"$native_dir/pods.log" 2>&1

export EXPO_PUBLIC_NERYTH_API_ORIGIN="https://127.0.0.1:$NERYTH_MOBILE_E2E_GATEWAY_PORT/"
export EXPO_PUBLIC_NERYTH_E2E_ATTACHMENT_ORIGIN="$NERYTH_MOBILE_E2E_UPLOAD_ORIGIN"
export EXPO_PUBLIC_NERYTH_E2E_SENTINEL='NERYTH_DISPOSABLE_MOBILE_E2E'
export EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK='NERYTH_DISPOSABLE_SIMULATOR_UNLOCK'
export FORCE_BUNDLING=1
export RCT_NO_LAUNCH_PACKAGER=1

xcodebuild -workspace NerythCMMS.xcworkspace -scheme NerythCMMS \
  -configuration Debug -sdk iphonesimulator -destination "id=$simulator_udid" \
  -derivedDataPath "$native_dir/DerivedData" CODE_SIGNING_ALLOWED=NO \
  -showBuildSettings >"$native_dir/xcode-build-settings.log"
if ! xcodebuild -workspace NerythCMMS.xcworkspace -scheme NerythCMMS \
  -configuration Debug -sdk iphonesimulator -destination "id=$simulator_udid" \
  -derivedDataPath "$native_dir/DerivedData" CODE_SIGNING_ALLOWED=NO \
  build >"$native_dir/xcodebuild.log" 2>&1; then
  tail -c 4194304 "$native_dir/xcodebuild.log" >"$native_dir/xcodebuild-tail.log"
  mobile_e2e_die 'Debug Simulator xcodebuild failed; bounded redacted tail retained'
fi
tail -c 4194304 "$native_dir/xcodebuild.log" >"$native_dir/xcodebuild-tail.log"

app_path="$native_dir/DerivedData/Build/Products/Debug-iphonesimulator/NerythCMMS.app"
[[ -d "$app_path" && ! -L "$app_path" && -f "$app_path/NerythCMMS" && -f "$app_path/main.jsbundle" ]] \
  || mobile_e2e_die 'embedded Debug Simulator application is incomplete'
plutil -extract CFBundleIdentifier raw "$app_path/Info.plist" | grep -Fx 'com.neryth.cmms' >/dev/null
[[ -f "$app_path/PrivacyInfo.xcprivacy" ]] || mobile_e2e_die 'native privacy manifest is missing from the application'
xcrun simctl install "$simulator_udid" "$app_path"
phase_failpoint after-app-install

manifest_workspace="$(node -e 'const v=require(process.argv[1]);process.stdout.write(v.companyId)' "$NERYTH_MOBILE_E2E_MANIFEST")"
manifest_identifier="$(node -e 'const v=require(process.argv[1]);process.stdout.write(v.fixture.emails.technician)' "$NERYTH_MOBILE_E2E_MANIFEST")"
password="$(<"$NERYTH_MOBILE_E2E_RUN_ROOT/secrets/audit_password")"
export MAESTRO_E2E_WORKSPACE="$manifest_workspace"
export MAESTRO_E2E_IDENTIFIER="$manifest_identifier"
export MAESTRO_E2E_PASSWORD="$password"
export MAESTRO_E2E_METER_READING='101'
java_prefix="$(brew --prefix openjdk@17)"
export JAVA_HOME="$java_prefix/libexec/openjdk.jdk/Contents/Home"
export PATH="$java_prefix/bin:$PATH"
[[ "$(maestro --version)" == '2.8.0' ]] || mobile_e2e_die 'Maestro version is not the probed 2.8.0'

run_maestro() {
  local stage="$1" flow="$2" expected_flow="$3"
  maestro test --udid "$simulator_udid" --no-ansi --format JUNIT \
    --output "$native_dir/maestro-$stage.xml" \
    --debug-output "$native_dir/maestro-debug/$stage" --flatten-debug-output \
    "$repository_root/mobile/e2e/maestro/$flow" >"$native_dir/maestro-$stage.raw.log" 2>&1
  node "$script_dir/evidence-receipt.mjs" maestro-junit \
    --input "$native_dir/maestro-$stage.xml" --output "$native_dir/maestro-$stage-summary.json" \
    --expected-flow "$expected_flow"
}

run_maestro offline 01-offline-submit.yaml 'P0 offline submit'
phase_failpoint after-offline-submit
run_maestro relaunch 02-relaunch-recovery.yaml 'P0 durable relaunch recovery'
phase_failpoint after-relaunch
run_maestro reconnect 03-reconnect-applied.yaml 'P0 reconnect to immutable applied receipt'
xcrun simctl io "$simulator_udid" screenshot "$native_dir/ios-final.png" >/dev/null
phase_failpoint after-native-attachment

container_path="$(xcrun simctl get_app_container "$simulator_udid" com.neryth.cmms data)"
[[ "$container_path" == *"$simulator_udid"* && -d "$container_path" && ! -L "$container_path" ]] \
  || mobile_e2e_die 'native application container identity is invalid'
if find "$container_path/Library/Caches" -type f -name 'neryth-disposable-mobile-e2e-capture.jpg' -print -quit | grep -q .; then
  mobile_e2e_die 'plaintext camera fixture remains in the application cache'
fi
[[ ! -e "$container_path/Documents/.neryth-disposable-mobile-e2e-transport-fault" ]] \
  || mobile_e2e_die 'transport fault marker remained after online recovery'

app_binary_sha="$(shasum -a 256 "$app_path/NerythCMMS" | awk '{print $1}')"
bundle_sha="$(shasum -a 256 "$app_path/main.jsbundle" | awk '{print $1}')"
privacy_sha="$(shasum -a 256 "$app_path/PrivacyInfo.xcprivacy" | awk '{print $1}')"
fixture_source_sha="$(node -e 'const v=require(process.argv[1]);process.stdout.write(v.sourceSha256)' "$repository_root/mobile/e2e/fixtures/ios-camera-v1.json")"
xcode_version="$(xcodebuild -version | tr '\n' ' ' | sed 's/ $//')"
node - "$native_dir/native-summary.json" "$simulator_udid" "$simulator_name" "$runtime_identifier" \
  "$app_binary_sha" "$bundle_sha" "$privacy_sha" "$xcode_version" "$fixture_source_sha" <<'NODE'
const fs = require('node:fs');
const value = {
  schemaVersion: 1,
  status: 'PASS',
  sourceCommit: process.env.NERYTH_MOBILE_E2E_SOURCE_COMMIT,
  nativeStartedAt: process.env.NERYTH_MOBILE_E2E_NATIVE_STARTED_AT,
  platform: 'IOS_SIMULATOR',
  application: {
    bundleIdentifier: 'com.neryth.cmms', configuration: 'Debug', embeddedBundle: true,
    binarySha256: process.argv[6], jsBundleSha256: process.argv[7], privacyManifestSha256: process.argv[8],
  },
  simulator: { udid: process.argv[3], name: process.argv[4], runtime: process.argv[5], owned: true },
  toolchain: { xcode: process.argv[9], maestro: '2.8.0', javaMajor: 17 },
  cameraFixture: { sourceSha256: process.argv[10], expectedSanitizedSha256: process.env.NERYTH_MOBILE_E2E_EXPECTED_ATTACHMENT_SHA256, exifExpected: false },
  stages: { offlineSubmit: 'PASS', relaunchRecovery: 'PASS', reconnectApplied: 'PASS' },
  boundaries: { airplaneModeClaimed: false, biometricAuthenticationClaimed: false, plaintextCameraCacheEmpty: true, transportMarkerCleared: true },
};
fs.writeFileSync(process.argv[2], `${JSON.stringify(value)}\n`, { mode: 0o600, flag: 'wx' });
NODE
