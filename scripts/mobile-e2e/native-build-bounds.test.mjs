import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const directory = path.dirname(fileURLToPath(import.meta.url));
const repository = path.resolve(directory, '../..');
const read = (name) => fs.readFileSync(path.join(directory, name), 'utf8');
const quote = (value) => `'${value.replaceAll("'", `'"'"'`)}'`;

function runStep(t, platform, command, { timeout = 5, fakeBound = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-build-bounds-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runner = read(platform === 'ios' ? 'run-ios-simulator.sh' : 'run-android-emulator.sh');
  const name = platform === 'ios' ? 'run_ios_logged_step' : 'run_android_logged_step';
  const functionSource = runner.match(new RegExp(`\n(${name}\\(\\) \\{[\\s\\S]*?\n\\})\n`))?.[1];
  assert.ok(functionSource);
  const log = path.join(root, "a quoted ' build.log");
  const deadline = path.join(root, 'deadline');
  const bound = path.join(repository, 'scripts/lib/run-bounded-command.sh');
  const prefix = fakeBound
    ? `run_bounded_process() { printf '%s' "$1" > ${quote(deadline)}; shift; "$@"; }`
    : `run_bounded_process() { /bin/bash ${quote(bound)} "$@"; }`;
  const argumentsSource = platform === 'ios'
    ? `${quote('Build')} ${timeout} ${quote(log)}`
    : `${quote(command.label ?? 'Debug CNG prebuild')} ${quote(log)}`;
  const result = spawnSync('/bin/bash', ['-c', `
set -euo pipefail
bounded_command_runner=${quote(bound)}
${prefix}
${functionSource}
${name} ${argumentsSource} /bin/bash -c ${quote(command.script)}
`], { encoding: 'utf8', timeout: 12_000 });
  return { result, output: fs.readFileSync(log, 'utf8'), deadline, root };
}

for (const platform of ['ios', 'android']) {
  test(`${platform} native build retains output and exact failure status`, (t) => {
    const failure = runStep(t, platform, { script: "printf 'compiler failed'; exit 17" });
    assert.equal(failure.result.status, 17);
    assert.equal(failure.output, 'compiler failed');
    assert.match(failure.result.stderr, /exit 17/);
  });

  test(`${platform} successful native build preserves quoted log paths`, (t) => {
    const success = runStep(t, platform, { script: "printf 'bundle built'" });
    assert.equal(success.result.status, 0);
    assert.equal(success.output, 'bundle built');
  });
}

test('iOS stalled build reaches deadline and returns the timeout status', (t) => {
  const stalled = runStep(t, 'ios', { script: "printf 'resolving'; sleep 30" }, { timeout: 1 });
  assert.equal(stalled.result.status, 124);
  // Bash may append its signal-exit diagnostic after the retained build output.
  assert.match(stalled.output, /^resolving/);
  assert.match(stalled.result.stderr, /exit 124/);
});

function runIosMaestro(t, outcome) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-maestro-bounds-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ios = read('run-ios-simulator.sh');
  const functions = ['run_ios_logged_step', 'run_maestro'].map((name) => {
    const source = ios.match(new RegExp(`\n(${name}\\(\\) \\{[\\s\\S]*?\n\\})\n`))?.[1];
    assert.ok(source);
    return source;
  }).join('\n');
  const native = path.join(root, "quoted ' native");
  fs.mkdirSync(native);
  const deadline = path.join(root, 'deadline');
  const bound = path.join(root, 'bounded.sh');
  // Keep the timeout witness at one second; successful/failing stubs need
  // startup headroom under concurrent test load. The production bound stays 900.
  fs.writeFileSync(bound, `#!/bin/bash
printf '%s' "$1" > ${quote(deadline)}
shift
exec /bin/bash ${quote(path.join(repository, 'scripts/lib/run-bounded-command.sh'))} ${outcome === 'timeout' ? 1 : 5} "$@"
`, { mode: 0o600 });
  const maestro = path.join(root, 'maestro');
  fs.writeFileSync(maestro, `#!/bin/bash
printf 'synthetic Maestro output'
printf '%s' '<testsuites><testsuite name="container" tests="1" failures="0" errors="0" skipped="0"><testcase name="P0 offline submit"/></testsuite></testsuites>' > ${quote(path.join(native, 'maestro-offline.xml'))}
${outcome === 'timeout' ? 'sleep 30' : `exit ${outcome === 'failure' ? 17 : 0}`}
`, { mode: 0o700 });
  const result = spawnSync('/bin/bash', ['-c', `
set -euo pipefail
export PATH=${quote(`${root}:${path.dirname(process.execPath)}:${process.env.PATH}`)}
bounded_command_runner=${quote(bound)}
native_dir=${quote(native)}
repository_root=${quote(repository)}
script_dir=${quote(directory)}
simulator_udid=synthetic-not-a-device
${functions}
# Conditional invocation deliberately suppresses errexit inside the function.
if run_maestro offline 01-offline-submit.yaml 'P0 offline submit'; then exit 0; else exit "$?"; fi
`], { encoding: 'utf8', timeout: 10000 });
  return { result, native, deadline };
}

for (const [outcome, status] of [['success', 0], ['failure', 17], ['timeout', 124]]) {
  test(`iOS Maestro ${outcome} retains exact status and only validates successful completion`, (t) => {
    const run = runIosMaestro(t, outcome);
    assert.equal(run.result.status, status, run.result.stderr);
    assert.equal(fs.readFileSync(run.deadline, 'utf8'), '900');
    assert.match(fs.readFileSync(path.join(run.native, 'maestro-offline.raw.log'), 'utf8'), /^synthetic Maestro output/);
    assert.ok(fs.existsSync(path.join(run.native, 'maestro-offline.xml')));
    const summary = path.join(run.native, 'maestro-offline-summary.json');
    if (outcome === 'success') {
      assert.equal(JSON.parse(fs.readFileSync(summary, 'utf8')).status, 'PASS');
    } else {
      // Even a prewritten passing XML cannot turn a failed/timed-out process green.
      assert.equal(fs.existsSync(summary), false);
      assert.match(run.result.stderr, new RegExp(`exit ${status}`));
    }
  });
}

test('Android prebuild and Gradle use bounded, distinct deadlines', (t) => {
  for (const [label, expected] of [
    ['Debug CNG prebuild', '600'], ['Release CNG prebuild', '600'],
    ['Debug Gradle build', '2400'], ['Release Gradle build', '2400'],
  ]) {
    const step = runStep(t, 'android', { label, script: 'exit 0' }, { fakeBound: true });
    assert.equal(step.result.status, 0);
    assert.equal(fs.readFileSync(step.deadline, 'utf8'), expected);
  }
});

test('every Xcode stage shares owned package paths and archives the resolver log', () => {
  const ios = read('run-ios-simulator.sh');
  assert.match(ios, /-clonedSourcePackagesDirPath "\$native_dir\/SourcePackages"/);
  assert.match(ios, /-packageCachePath "\$native_dir\/PackageCache"/);
  assert.match(ios, /-disablePackageRepositoryCache CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=-/);
  assert.equal((ios.match(/xcodebuild "\$\{xcode_arguments\[@\]\}"/g) ?? []).length, 3);
  assert.match(ios, /run_ios_logged_step 'SwiftPM resolution' 600/);
  assert.match(ios, /run_ios_logged_step 'Xcode build settings' 180/);
  assert.match(ios, /run_ios_logged_step 'Debug Simulator build' 2400/);
  assert.match(read('run-local.sh'), /xcode-package-resolution\.log:xcode-package-resolution\.redacted\.log/);
});

test('run-owned iOS bundle override follows CocoaPods and retains the completeness gate', () => {
  const ios = read('run-ios-simulator.sh');
  const pods = ios.indexOf("run_ios_logged_step 'CocoaPods install'");
  const override = ios.indexOf('node "$script_dir/ios-embedded-bundle-control.mjs"');
  const resolve = ios.indexOf("run_ios_logged_step 'SwiftPM resolution'");
  assert.ok(pods >= 0 && pods < override && override < resolve);
  assert.match(ios, /ios-embedded-bundle-control\.mjs" "\$repository_root" \\\n\s+"\$NERYTH_MOBILE_E2E_RUN_ROOT" "\$NERYTH_MOBILE_E2E_RUN_NONCE"/);
  assert.match(ios, /-s "\$app_path\/main\.jsbundle"/);
  assert.match(ios, /embedded Debug Simulator application is incomplete/);
});

test('iOS completeness gate rejects absent, empty and non-file embedded bundles', (t) => {
  const ios = read('run-ios-simulator.sh');
  const guard = ios.match(/\[\[ -d "\$app_path"[^\n]+\n\s+\|\| mobile_e2e_die 'embedded Debug Simulator application is incomplete'/)?.[0];
  assert.ok(guard);
  for (const kind of ['absent', 'empty', 'file', 'directory']) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-ios-bundle-completeness-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.writeFileSync(path.join(root, 'NerythCMMS'), 'synthetic executable');
    const bundle = path.join(root, 'main.jsbundle');
    if (kind === 'directory') fs.mkdirSync(bundle);
    else if (kind !== 'absent') fs.writeFileSync(bundle, kind === 'file' ? 'synthetic bundle' : '');
    const result = spawnSync('/bin/bash', ['-c', `
mobile_e2e_die() { printf '%s\\n' "$1" >&2; exit 1; }
app_path=${quote(root)}
${guard}
`], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, kind === 'file' ? 0 : 1);
    if (kind !== 'file') assert.match(result.stderr, /embedded Debug Simulator application is incomplete/);
  }
});

test('native builds isolate Metro caches by run and build phase', () => {
  const android = read('run-android-emulator.sh');
  const ios = read('run-ios-simulator.sh');
  for (const phase of ['android-debug', 'android-release']) {
    assert.match(android, new RegExp(`native-metro-cache\\.mjs[^\\n]+${phase}`));
  }
  assert.match(ios, /native-metro-cache\.mjs[^\n]+ios-debug/);
  assert.match(android, /TMPDIR="\$android_debug_tmp" run_android_logged_step 'Debug Gradle build'/);
  assert.match(android, /TMPDIR="\$android_release_tmp" run_android_logged_step 'Release Gradle build'/);
  assert.match(ios, /TMPDIR="\$ios_debug_tmp"/);
});

test('packaged runtime config is verified before either native app is installed', () => {
  for (const platform of ['android', 'ios']) {
    const source = read(platform === 'android' ? 'run-android-emulator.sh' : 'run-ios-simulator.sh');
    const guard = source.indexOf('node "$script_dir/verify-embedded-config.mjs"');
    const install = source.indexOf(platform === 'android' ? 'install -r' : 'xcrun simctl install');
    assert.ok(guard > 0 && install > guard, `${platform} package config guard must precede install`);
    assert.match(source, /--config "\$NERYTH_MOBILE_E2E_RUN_ROOT\/config.json"/);
    assert.match(source, /--manifest "\$NERYTH_MOBILE_E2E_MANIFEST"/);
  }
});

test('iOS keeps native Debug while selecting only its disposable embedded JS adapter', () => {
  const ios = read('run-ios-simulator.sh');
  assert.match(ios, /-configuration Debug -sdk iphonesimulator/);
  assert.match(ios, /export EXPO_PUBLIC_NERYTH_IOS_E2E_EMBEDDED_DEBUG='NERYTH_DISPOSABLE_IOS_EMBEDDED_DEBUG'/);
  assert.match(ios, /export NERYTH_MOBILE_E2E_IOS_BUNDLE_SENTINEL='NERYTH_DISPOSABLE_IOS_EMBEDDED_BUNDLE_BUILD'/);
  assert.doesNotMatch(ios, /export (?:EXPO_PUBLIC_NERYTH_ANDROID_E2E_EMBEDDED_DEBUG|NERYTH_MOBILE_E2E_ANDROID_BUNDLE_SENTINEL)=/);
  const flags = ios.indexOf("export NERYTH_MOBILE_E2E_IOS_BUNDLE_SENTINEL=");
  assert.ok(flags < ios.indexOf("run_ios_logged_step 'SwiftPM resolution'"));
});


test('simulator signing is ad-hoc, team/profile-free and verified before install', () => {
  const ios = read('run-ios-simulator.sh');
  assert.match(ios, /DEVELOPMENT_TEAM= CODE_SIGN_STYLE=Manual PROVISIONING_PROFILE_SPECIFIER=/);
  assert.doesNotMatch(ios, /CODE_SIGNING_ALLOWED=NO|-allowProvisioningUpdates/);
  const signing = ios.indexOf('verify-ios-simulator-signing.mjs');
  assert.ok(signing > ios.indexOf('app_path='));
  assert.ok(signing < ios.indexOf('xcrun simctl install'));
  assert.match(ios, /run_ios_logged_step 'Simulator signing verification' 45/);
  assert.match(ios, /"\$native_dir\/simulator-signing.log"/);
  assert.match(ios, /"\$app_path" com\.neryth\.cmms/);
  assert.match(read('run-local.sh'), /simulator-signing\.log:simulator-signing\.redacted\.log/);
});

test('owned AutoFill setup precedes fixture reads and retains separate coverage evidence', () => {
  const ios = read('run-ios-simulator.sh');
  const setup = ios.indexOf('node "$script_dir/ios-autofill-setup.mjs"');
  assert.ok(setup > ios.indexOf('phase_failpoint after-simulator-cert'));
  assert.ok(setup < ios.indexOf('cd "$repository_root/mobile"'));
  assert.ok(setup < ios.indexOf('maestro_environment='));
  assert.ok(setup < ios.indexOf('password="$('));
  assert.match(ios, /run_ios_logged_step 'AutoFillOFF device setup' 720/);
  const archive = read('run-local.sh');
  for (const file of ['result.json:ios-autofill-setup.json', 'before.json:ios-autofill-before.json',
    'after.json:ios-autofill-after.json', 'after-reopen.json:ios-autofill-after-reopen.json',
    'after-reopen.png:ios-autofill-after-reopen.png']) assert.ok(archive.includes(file));
  assert.doesNotMatch(ios, /run_maestro .*autofill/);
});
