#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
repository_root="$(cd "$script_dir/../.." && pwd -P)"
# shellcheck source=lib.sh
source "$script_dir/lib.sh"

bounded_command_runner="$repository_root/scripts/lib/run-bounded-command.sh"
[[ -f "$bounded_command_runner" && ! -L "$bounded_command_runner" ]] \
  || mobile_e2e_die 'iOS E2E requires the repository bounded command runner'

run_ios_logged_step() {
  local label="$1" timeout_seconds="$2" log="$3" status
  shift 3
  if /bin/bash "$bounded_command_runner" "$timeout_seconds" "$@" >"$log" 2>&1; then
    return 0
  else
    status="$?"
  fi
  printf 'iOS %s failed (exit %s); run-owned log retained\n' "$label" "$status" >&2
  return "$status"
}

required_env=(
  NERYTH_MOBILE_E2E_RUN_ROOT NERYTH_MOBILE_E2E_RUN_NONCE
  NERYTH_MOBILE_E2E_SOURCE_COMMIT NERYTH_MOBILE_E2E_MANIFEST
  NERYTH_MOBILE_E2E_CA_CERT_FILE NERYTH_MOBILE_E2E_GATEWAY_PORT
  NERYTH_MOBILE_E2E_UPLOAD_ORIGIN NERYTH_MOBILE_E2E_NATIVE_STARTED_AT
  NERYTH_MOBILE_E2E_DEVICE_PROFILE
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
[[ "$NERYTH_MOBILE_E2E_DEVICE_PROFILE" =~ ^(phone|tablet)$ ]] \
  || mobile_e2e_die 'iOS native E2E device profile is invalid'

native_dir="$NERYTH_MOBILE_E2E_RUN_ROOT/native"
identity_path="$native_dir/simulator.json"
mkdir -m 700 "$native_dir" "$native_dir/maestro-debug"
umask 077
ios_debug_tmp="$(node "$script_dir/native-metro-cache.mjs" "$NERYTH_MOBILE_E2E_RUN_ROOT" "$NERYTH_MOBILE_E2E_RUN_NONCE" ios-debug)"
[[ ! -e "$repository_root/mobile/ios" && ! -L "$repository_root/mobile/ios" ]] \
  || mobile_e2e_die 'native E2E requires an absent generated mobile/ios tree'

runtime_identifier="$(xcrun simctl list runtimes -j | node -e '
let data=""; process.stdin.on("data", (chunk) => data += chunk).on("end", () => {
  const candidates = JSON.parse(data).runtimes.filter((value) => value.isAvailable && /^com\.apple\.CoreSimulator\.SimRuntime\.iOS-/.test(value.identifier));
  candidates.sort((left, right) => right.version.localeCompare(left.version, undefined, { numeric: true }));
  if (candidates.length === 0) process.exit(2);
  process.stdout.write(candidates[0].identifier);
});')"
if [[ "$NERYTH_MOBILE_E2E_DEVICE_PROFILE" == 'phone' ]]; then
  device_type='com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro'
else
  device_type='com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M5-12GB'
fi
xcrun simctl list devicetypes -j | node -e '
let data=""; process.stdin.on("data",(chunk)=>data+=chunk).on("end",()=>{
 const value=JSON.parse(data); if(!value.devicetypes.some((item)=>item.identifier===process.argv[1]))process.exit(2);
});' "$device_type" || mobile_e2e_die 'requested iOS simulator device type is unavailable'
simulator_name="Neryth-Mobile-E2E-${NERYTH_MOBILE_E2E_DEVICE_PROFILE}-${NERYTH_MOBILE_E2E_RUN_NONCE:0:12}"
simulator_udid="$(xcrun simctl create "$simulator_name" "$device_type" "$runtime_identifier")"
[[ "$simulator_udid" =~ ^[0-9A-F]{8}-[0-9A-F-]{27}$ ]] || mobile_e2e_die 'simctl returned an invalid owned UDID'
node - "$identity_path" "$simulator_udid" "$simulator_name" "$runtime_identifier" "$device_type" <<'NODE'
const fs = require('node:fs');
const value = {
  schemaVersion: 2, runNonce: process.env.NERYTH_MOBILE_E2E_RUN_NONCE,
  deviceProfile: process.env.NERYTH_MOBILE_E2E_DEVICE_PROFILE,
  udid: process.argv[3], name: process.argv[4], runtime: process.argv[5], deviceType: process.argv[6],
};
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

# Prepare only the newly owned phone/tablet profile before reading fixture credentials.
# Settings navigation and switch placement were inspected on both exact iOS 26.5 profiles.
# Password-manager-on integration remains a separate, unverified coverage gate.
java_prefix="$(brew --prefix openjdk@17)"
export JAVA_HOME="$java_prefix/libexec/openjdk.jdk/Contents/Home"
export PATH="$java_prefix/bin:$PATH"
# Disable optional CLI telemetry only in this disposable runner and its children.
export MAESTRO_CLI_NO_ANALYTICS=1
run_ios_logged_step 'AutoFillOFF device setup' 720 "$native_dir/autofill-setup.log" \
  node "$script_dir/ios-autofill-setup.mjs" "$NERYTH_MOBILE_E2E_RUN_ROOT" "$NERYTH_MOBILE_E2E_RUN_NONCE"

cd "$repository_root/mobile"
printf '{"schemaVersion":1,"runNonce":"%s","relativePath":"mobile/ios"}\n' \
  "$NERYTH_MOBILE_E2E_RUN_NONCE" >"$native_dir/generated-ios.json"
chmod 600 "$native_dir/generated-ios.json"
EXPO_NO_GIT_STATUS=1 run_ios_logged_step 'CNG prebuild' 600 "$native_dir/prebuild.log" \
  npx expo prebuild --clean --platform ios --no-install
cd ios
run_ios_logged_step 'CocoaPods install' 1200 "$native_dir/pods.log" pod install
# CocoaPods may remove .xcode.env.updates. Create the run-owned override only
# afterwards so the template's Debug SKIP_BUNDLING=1 cannot suppress the bundle.
node "$script_dir/ios-embedded-bundle-control.mjs" "$repository_root" \
  "$NERYTH_MOBILE_E2E_RUN_ROOT" "$NERYTH_MOBILE_E2E_RUN_NONCE"

export EXPO_PUBLIC_NERYTH_API_ORIGIN="https://127.0.0.1:$NERYTH_MOBILE_E2E_GATEWAY_PORT/"
export EXPO_PUBLIC_NERYTH_E2E_ATTACHMENT_ORIGIN="$NERYTH_MOBILE_E2E_UPLOAD_ORIGIN"
export EXPO_PUBLIC_NERYTH_E2E_SENTINEL='NERYTH_DISPOSABLE_MOBILE_E2E'
export EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK='NERYTH_DISPOSABLE_SIMULATOR_UNLOCK'
export EXPO_PUBLIC_NERYTH_IOS_E2E_EMBEDDED_DEBUG='NERYTH_DISPOSABLE_IOS_EMBEDDED_DEBUG'
export NERYTH_MOBILE_E2E_IOS_BUNDLE_SENTINEL='NERYTH_DISPOSABLE_IOS_EMBEDDED_BUNDLE_BUILD'
export FORCE_BUNDLING=1
export RCT_NO_LAUNCH_PACKAGER=1

# Keep package readers outside shared caches and bind every Xcode invocation
# to the same run-owned paths. Resolve separately to identify SwiftPM stalls.
mkdir -m 700 "$native_dir/SourcePackages" "$native_dir/PackageCache"
xcode_arguments=(
  -workspace NerythCMMS.xcworkspace -scheme NerythCMMS
  -configuration Debug -sdk iphonesimulator -destination "id=$simulator_udid"
  -derivedDataPath "$native_dir/DerivedData"
  -clonedSourcePackagesDirPath "$native_dir/SourcePackages"
  -packageCachePath "$native_dir/PackageCache"
  -disablePackageRepositoryCache CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=-
  DEVELOPMENT_TEAM= CODE_SIGN_STYLE=Manual PROVISIONING_PROFILE_SPECIFIER= TMPDIR="$ios_debug_tmp"
)
run_ios_logged_step 'SwiftPM resolution' 600 "$native_dir/xcode-package-resolution.log" \
  xcodebuild "${xcode_arguments[@]}" -resolvePackageDependencies
run_ios_logged_step 'Xcode build settings' 180 "$native_dir/xcode-build-settings.log" \
  xcodebuild "${xcode_arguments[@]}" -showBuildSettings
if ! run_ios_logged_step 'Debug Simulator build' 2400 "$native_dir/xcodebuild.log" \
  xcodebuild "${xcode_arguments[@]}" build; then
  tail -c 4194304 "$native_dir/xcodebuild.log" >"$native_dir/xcodebuild-tail.log"
  mobile_e2e_die 'Debug Simulator xcodebuild failed; bounded redacted tail retained'
fi
tail -c 4194304 "$native_dir/xcodebuild.log" >"$native_dir/xcodebuild-tail.log"

app_path="$native_dir/DerivedData/Build/Products/Debug-iphonesimulator/NerythCMMS.app"
[[ -d "$app_path" && ! -L "$app_path" && -f "$app_path/NerythCMMS" && -f "$app_path/main.jsbundle" && -s "$app_path/main.jsbundle" ]] \
  || mobile_e2e_die 'embedded Debug Simulator application is incomplete'
node "$script_dir/verify-embedded-config.mjs" --bundle "$app_path/main.jsbundle" \
  --config "$NERYTH_MOBILE_E2E_RUN_ROOT/config.json" --manifest "$NERYTH_MOBILE_E2E_MANIFEST" \
  --nonce "$NERYTH_MOBILE_E2E_RUN_NONCE" --platform ios
plutil -extract CFBundleIdentifier raw "$app_path/Info.plist" | grep -Fx 'com.neryth.cmms' >/dev/null
[[ -f "$app_path/PrivacyInfo.xcprivacy" ]] || mobile_e2e_die 'native privacy manifest is missing from the application'
run_ios_logged_step 'Simulator signing verification' 45 "$native_dir/simulator-signing.log" \
  node "$script_dir/verify-ios-simulator-signing.mjs" "$app_path" com.neryth.cmms
xcrun simctl install "$simulator_udid" "$app_path"
phase_failpoint after-app-install

# Diagnose cold embedded startup before any fixture credentials reach the UI.
# Both attempts at each size are mandatory; this is not retry-until-success.
for startup_font in large accessibility-extra-extra-extra-large; do
  xcrun simctl ui "$simulator_udid" content_size "$startup_font"
  [[ "$(xcrun simctl ui "$simulator_udid" content_size)" == "$startup_font" ]] \
    || mobile_e2e_die 'owned simulator content size did not match the startup probe'
  if run_ios_logged_step 'public embedded startup probe' 300 "$native_dir/ios-startup-$startup_font.log" \
    maestro --device "$simulator_udid" test --no-ansi --format JUNIT \
      --output "$native_dir/ios-startup-$startup_font.xml" \
      --test-output-dir "$native_dir/ios-startup-probe-$startup_font" \
      "$repository_root/mobile/e2e/maestro/00-ios-startup-probe.yaml"; then
    node "$script_dir/evidence-receipt.mjs" maestro-junit \
      --input "$native_dir/ios-startup-$startup_font.xml" \
      --output "$native_dir/ios-startup-$startup_font-summary.json" \
      --expected-flow 'P0 public iOS embedded startup probe'
    printf 'public startup probe font=%s status=PASS launches=2\n' "$startup_font" >>"$native_dir/ios-startup-probe.log"
  else
    printf 'public startup probe font=%s status=FAILED\n' "$startup_font" >>"$native_dir/ios-startup-probe.log"
    node "$script_dir/ios-ui-state.mjs" "$NERYTH_MOBILE_E2E_RUN_ROOT" "$NERYTH_MOBILE_E2E_RUN_NONCE" \
      >>"$native_dir/ios-startup-probe.log" 2>/dev/null || true
    mobile_e2e_die 'public embedded startup probe failed before credential input'
  fi
done
xcrun simctl ui "$simulator_udid" content_size large
[[ "$(xcrun simctl ui "$simulator_udid" content_size)" == large ]] \
  || mobile_e2e_die 'owned simulator baseline content size did not restore'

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
[[ "$(maestro --version)" == '2.8.0' ]] || mobile_e2e_die 'Maestro version is not the probed 2.8.0'

run_maestro() {
  local stage="$1" flow="$2" expected_flow="$3" status
  if run_ios_logged_step "Maestro $stage" 900 "$native_dir/maestro-$stage.raw.log" \
    maestro test --udid "$simulator_udid" --no-ansi --format JUNIT \
    --output "$native_dir/maestro-$stage.xml" \
    --test-output-dir "$native_dir/maestro-debug/$stage" \
    --debug-output "$native_dir/maestro-debug/$stage" --flatten-debug-output \
    "$repository_root/mobile/e2e/maestro/$flow"; then
    :
  else
    status="$?"
    # Failure metadata is allowlisted and contains no Maestro output.
    node - "$native_dir/maestro-ios-failure-stage.json" "$stage" "$status" <<'NODE' || true
const fs = require('node:fs');
const stages = ['offline', 'relaunch', 'reconnect', 'account', 'multi-work', 'multipart-checkpoint', 'multipart-conflict', 'approval', 'device-delivery', 'accessibility'];
const [, , output, stage, exitCode] = process.argv;
if (!stages.includes(stage) || !/^[0-9]{1,3}$/.test(exitCode)) process.exit(2);
fs.writeFileSync(output, `${JSON.stringify({ schemaVersion: 1, stage, exitCode: Number(exitCode) })}\n`, { mode: 0o600, flag: 'wx' });
NODE
    node "$script_dir/ios-ui-state.mjs" "${NERYTH_MOBILE_E2E_RUN_ROOT:-}" "${NERYTH_MOBILE_E2E_RUN_NONCE:-}" \
      >>"$native_dir/maestro-$stage.raw.log" 2>/dev/null || true
    node "$script_dir/ios-settings-state.mjs" "${NERYTH_MOBILE_E2E_RUN_ROOT:-}" "${NERYTH_MOBILE_E2E_RUN_NONCE:-}" \
      >>"$native_dir/maestro-$stage.raw.log" 2>/dev/null || true
    # The offline flow performs sign-in; do not screenshot that flow on failure.
    if [[ "${ios_sign_in_verified:-0}" == 1 && -n "$simulator_udid" ]]; then
      run_ios_logged_step 'failure screenshot' 30 "$native_dir/maestro-ios-failure-screenshot.log" \
        xcrun simctl io "$simulator_udid" screenshot "$native_dir/maestro-ios-failure.png" >/dev/null || true
    fi
    return "$status"
  fi
  [[ "$stage" != 'offline' ]] || ios_sign_in_verified=1
  node "$script_dir/evidence-receipt.mjs" maestro-junit \
    --input "$native_dir/maestro-$stage.xml" --output "$native_dir/maestro-$stage-summary.json" \
    --expected-flow "$expected_flow"
}

run_maestro offline 01-offline-submit.yaml 'P0 offline submit'
phase_failpoint after-offline-submit
run_maestro relaunch 02-relaunch-recovery.yaml 'P0 durable relaunch recovery'
phase_failpoint after-relaunch
run_maestro reconnect 03-reconnect-applied.yaml 'P0 reconnect to immutable applied receipt'
run_maestro account 04-account-read-only-privacy.yaml 'P1 account read-only privacy recovery'
# Retain only fixed diagnostic enums before the next actor remounts settings.
node "$script_dir/ios-settings-state.mjs" "${NERYTH_MOBILE_E2E_RUN_ROOT:-}" "${NERYTH_MOBILE_E2E_RUN_NONCE:-}" \
  >>"$native_dir/maestro-account.raw.log" 2>/dev/null || true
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
xcrun simctl ui "$simulator_udid" content_size accessibility-extra-extra-extra-large
run_maestro accessibility 09-a11y-rtl-tablet.yaml 'P1 accessibility RTL and responsive layout'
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
  "$app_binary_sha" "$bundle_sha" "$privacy_sha" "$xcode_version" "$fixture_source_sha" "$device_type" <<'NODE'
const fs = require('node:fs');
const value = {
  schemaVersion: 2,
  status: 'PASS',
  sourceCommit: process.env.NERYTH_MOBILE_E2E_SOURCE_COMMIT,
  nativeStartedAt: process.env.NERYTH_MOBILE_E2E_NATIVE_STARTED_AT,
  platform: 'IOS_SIMULATOR',
  deviceProfile: process.env.NERYTH_MOBILE_E2E_DEVICE_PROFILE,
  application: {
    bundleIdentifier: 'com.neryth.cmms', configuration: 'Debug', embeddedBundle: true,
    binarySha256: process.argv[6], jsBundleSha256: process.argv[7], privacyManifestSha256: process.argv[8],
  },
  simulator: {
    udid: process.argv[3], name: process.argv[4], runtime: process.argv[5],
    deviceType: process.argv[11], deviceProfile: process.env.NERYTH_MOBILE_E2E_DEVICE_PROFILE, owned: true,
  },
  toolchain: { xcode: process.argv[9], maestro: '2.8.0', javaMajor: 17 },
  cameraFixture: { sourceSha256: process.argv[10], expectedSanitizedSha256: process.env.NERYTH_MOBILE_E2E_EXPECTED_ATTACHMENT_SHA256, exifExpected: false },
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
    physicalDeviceClaimed: false, storeReleaseClaimed: false,
    plaintextCameraCacheEmpty: true, transportMarkerCleared: true,
  },
};
fs.writeFileSync(process.argv[2], `${JSON.stringify(value)}\n`, { mode: 0o600, flag: 'wx' });
NODE
