import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const directory = path.dirname(new URL(import.meta.url).pathname);
const repository = path.resolve(directory, '../..');
const read = (relative) => fs.readFileSync(path.join(repository, relative), 'utf8');

test('native runner keeps secrets out of argv and binds all three persistent fault stages', () => {
  const runner = read('scripts/mobile-e2e/run-ios-simulator.sh');
  const offlineFlow = read('mobile/e2e/maestro/01-offline-submit.yaml');
  const relaunchFlow = read('mobile/e2e/maestro/02-relaunch-recovery.yaml');
  const flows = [
    offlineFlow,
    relaunchFlow,
    read('mobile/e2e/maestro/03-reconnect-applied.yaml'),
  ].join('\n');
  assert.doesNotMatch(runner, /-e\s+[^\n]*PASSWORD/);
  assert.match(runner, /export MAESTRO_E2E_PASSWORD=/);
  assert.match(flows, /\$\{MAESTRO_E2E_PASSWORD\}/);
  assert.match(flows, /state=offline/);
  assert.match(flows, /stopApp/);
  assert.match(flows, /clearState: false/);
  assert.match(flows, /state=online/);
  assert.match(flows, /receipt-APPLIED/);
  assert.match(offlineFlow, /text: Load embedded bundle/);
  assert.match(relaunchFlow, /text: Load embedded bundle/);
  assert.ok(
    offlineFlow.indexOf('text: Load embedded bundle') < offlineFlow.indexOf('id: production-sign-in'),
    'the development client must load the retained embedded bundle before app assertions',
  );
  assert.ok(
    relaunchFlow.indexOf('text: Load embedded bundle') < relaunchFlow.indexOf('id: secure-unlock-action'),
    'a cold relaunch must reload the retained embedded bundle before recovery assertions',
  );
  for (const sequence of [
    /id: sign-in-workspace[\s\S]*?inputText: \$\{MAESTRO_E2E_WORKSPACE\}[\s\S]*?- hideKeyboard[\s\S]*?id: sign-in-identifier/,
    /id: sign-in-identifier[\s\S]*?inputText: \$\{MAESTRO_E2E_IDENTIFIER\}[\s\S]*?- hideKeyboard[\s\S]*?id: sign-in-password/,
    /id: sign-in-password[\s\S]*?inputText: \$\{MAESTRO_E2E_PASSWORD\}[\s\S]*?- hideKeyboard[\s\S]*?id: sign-in-submit/,
  ]) assert.match(offlineFlow, sequence);
});

test('parent lifecycle owns exact simulator and generated CNG cleanup before run-root removal', () => {
  const runner = read('scripts/mobile-e2e/run-local.sh');
  const simulatorCleanup = runner.indexOf('simulator-control.mjs" cleanup');
  const cngCleanup = runner.indexOf('generated-ios-control.mjs" cleanup');
  const rootRemoval = runner.indexOf('mobile_e2e_remove_run_root');
  assert.ok(simulatorCleanup > 0 && cngCleanup > simulatorCleanup && rootRemoval > cngCleanup);
  for (const failpoint of [
    'after-simulator-create', 'after-simulator-cert', 'after-app-install',
    'after-offline-submit', 'after-relaunch', 'after-native-attachment',
  ]) assert.match(read('scripts/mobile-e2e/run-ios-simulator.sh'), new RegExp(failpoint));
  assert.match(read('scripts/mobile-e2e/simulator-control.mjs'), /Neryth-Mobile-E2E-/);
  assert.doesNotMatch(read('scripts/mobile-e2e/simulator-control.mjs'), /delete unavailable|delete all|erase all/);
  assert.match(read('scripts/mobile-e2e/run-ios-simulator.sh'), /tail -c 4194304 .*xcodebuild\.log/);
  assert.match(runner, /xcodebuild-tail\.log:xcodebuild-tail\.redacted\.log/);
});

test('parent pins audited disposable images and cleanup supports empty secret argv on Bash 3', () => {
  const runner = read('scripts/mobile-e2e/run-local.sh');
  assert.match(
    runner,
    /pg_image_id='sha256:1d533553fefe4f12e5d80c7b80622ba0c382abb5758856f52983d8789179f0fb'/,
  );
  assert.match(
    runner,
    /redis_image_id='sha256:6ab0b6e7381779332f97b8ca76193e45b0756f38d4c0dcda72dbb3c32061ab99'/,
  );
  assert.equal(
    runner.split('"${redactor_secret_args[@]+"${redactor_secret_args[@]}"}"').length - 1,
    6,
  );
  const emptyArray = spawnSync('/bin/bash', [
    '-c',
    'set -u; redactor_secret_args=(); printf ok "${redactor_secret_args[@]+"${redactor_secret_args[@]}"}"',
  ], { encoding: 'utf8' });
  assert.equal(emptyArray.status, 0, emptyArray.stderr);
  assert.equal(emptyArray.stdout, 'ok');
  const populatedArray = spawnSync('/bin/bash', [
    '-c',
    'set -u; redactor_secret_args=(--secret-file /tmp/one --secret-file /tmp/two); printf "<%s>" "${redactor_secret_args[@]+"${redactor_secret_args[@]}"}"',
  ], { encoding: 'utf8' });
  assert.equal(populatedArray.status, 0, populatedArray.stderr);
  assert.equal(populatedArray.stdout, '<--secret-file></tmp/one><--secret-file></tmp/two>');
  assert.match(runner, /npm --prefix backend run --silent mobile:e2e:fixture:verify-zero/);
  assert.match(
    runner,
    /android-emulator-control\.mjs" "\$android_cleanup_command"[\s\S]{0,220}2>>"\$backend_log"/,
  );
  assert.match(runner, /android_cleanup_command='verify-cleanup'/);
  assert.match(runner, /run-android-emulator\.sh" >>"\$backend_log" 2>&1/);
  assert.match(runner, /run-ios-simulator\.sh" >>"\$backend_log" 2>&1/);
  const androidRunner = read('scripts/mobile-e2e/run-android-emulator.sh');
  assert.equal(androidRunner.split("run_android_logged_step '").length - 1, 4);
  assert.match(androidRunner, /tail -c 4194304 "\$log" >&2/);
  assert.match(androidRunner, /maestro-android-failure-ui\.xml/);
  assert.match(androidRunner, /maestro-android-failure\.png/);
  assert.match(androidRunner, /pidof com\.neryth\.cmms/);
  assert.match(androidRunner, /application_pid.*\^\[1-9\]\[0-9\]\{0,9\}\$/s);
  assert.match(androidRunner, /logcat --pid="\$application_pid" -d -t 4000/);
  assert.match(androidRunner, /tail -c 4194304/);
  assert.match(androidRunner, /NERYTH_MOBILE_LOGCAT_(?:APP_PID_UNAVAILABLE|CAPTURE_FAILED|NO_MATCH)/);
  assert.match(androidRunner, /android-failure-logcat\.raw\.log/);
  assert.match(runner, /maestro-android-failure-ui\.xml:maestro-failure-ui\.xml/);
  assert.match(runner, /maestro-android-failure\.png:maestro-failure\.png/);
  assert.match(runner, /android-failure-logcat\.raw\.log:android-failure-logcat\.redacted\.log/);
});

test('parent selects exactly one native platform and cleans Android ownership before removing the run root', () => {
  const runner = read('scripts/mobile-e2e/run-local.sh');
  const androidCleanup = runner.indexOf('android-emulator-control.mjs" "$android_cleanup_command"');
  const androidTreeCleanup = runner.indexOf('generated-android-control.mjs" cleanup');
  const rootRemoval = runner.indexOf('mobile_e2e_remove_run_root');
  assert.ok(androidCleanup > 0 && androidTreeCleanup > androidCleanup && rootRemoval > androidTreeCleanup);
  assert.match(
    runner,
    /if \[\[ "\$native_device_status" -eq 0 && "\$native_tree_status" -eq 0 && "\$process_status" -eq 0 \]\]; then[\s\S]*?mobile_e2e_remove_run_root[\s\S]*?else[\s\S]*?Preserving the private run root/,
  );
  assert.match(runner, /--ios-simulator\|--android-emulator/);
  assert.match(runner, /native_platform='NONE'/);
  assert.match(runner, /nativePlatform: process\.env\.NERYTH_MOBILE_E2E_NATIVE_PLATFORM === 'NONE'/);
  assert.match(runner, /NERYTH_DISPOSABLE_ANDROID_CAMERA_HASH_DISCOVERY/);
  assert.match(runner, /actual verified hash is preserved in the FAILED receipt/);
  const diagnosticPending = runner.indexOf('camera_hash_diagnostic_pending=1');
  const postgresRace = runner.indexOf('NERYTH_MOBILE_PUSH_RACE_TEST_DATABASE_URL');
  const diagnosticFailure = runner.indexOf("phase='native-camera-hash-unpinned'");
  const success = runner.lastIndexOf("run_status='PASS'");
  assert.ok(diagnosticPending > 0 && postgresRace > diagnosticPending
    && diagnosticFailure > postgresRace && success > diagnosticFailure);
  assert.doesNotMatch(
    runner.slice(diagnosticPending, postgresRace),
    /mobile_e2e_die 'Android camera sanitized hash is unpinned/,
  );
  const hostile = spawnSync('bash', [
    path.join(directory, 'run-local.sh'), '--ios-simulator', '--android-emulator',
  ], { encoding: 'utf8' });
  assert.notEqual(hostile.status, 0);
  assert.match(hostile.stderr, /at most one exact native platform flag/);
});

test('Android canonical evidence retains exact debug and release packages and their package-derived scans', () => {
  const runner = read('scripts/mobile-e2e/run-local.sh');
  for (const artifact of [
    'android-debug-scan.json', 'index.android.bundle', 'neryth-debug.apk',
    'android-release-scan.json', 'neryth-release-boundary.apk', 'neryth-release-boundary.aab',
  ]) {
    const escaped = artifact.replaceAll('.', '\\.');
    assert.match(runner, new RegExp(`${escaped}:${escaped}`));
  }
  const androidRunner = read('scripts/mobile-e2e/run-android-emulator.sh');
  const debugScan = androidRunner.indexOf('android-debug-scan.mjs" create');
  const markerCheck = androidRunner.indexOf('for marker in NERYTH_DISPOSABLE_MOBILE_E2E');
  assert.ok(debugScan > 0 && markerCheck > debugScan);
  assert.match(androidRunner.slice(debugScan, markerCheck), /--bundle-output "\$native_dir\/index\.android\.bundle"/);
  assert.doesNotMatch(androidRunner.slice(0, markerCheck), /unzip -p[^\n]*index\.android\.bundle/);
});

test('generated CNG cleanup deletes only a marked, ignored, run-owned mobile/ios tree', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-native-tree-'));
  try {
    fs.mkdirSync(path.join(root, 'mobile', 'ios'), { recursive: true });
    fs.writeFileSync(path.join(root, '.gitignore'), 'mobile/ios/\n');
    fs.writeFileSync(path.join(root, 'mobile', 'ios', 'partial-prebuild'), 'owned');
    execFileSync('git', ['init', '-q'], { cwd: root });
    const marker = path.join(root, 'marker.json');
    fs.writeFileSync(marker, JSON.stringify({ schemaVersion: 1, runNonce: 'a'.repeat(32), relativePath: 'mobile/ios' }));
    const result = JSON.parse(execFileSync(process.execPath, [
      path.join(directory, 'generated-ios-control.mjs'), 'cleanup', root, marker,
    ], { encoding: 'utf8' }));
    assert.equal(result.status, 'DELETED');
    assert.equal(fs.existsSync(path.join(root, 'mobile', 'ios')), false);

    fs.mkdirSync(path.join(root, 'mobile', 'ios'), { recursive: true });
    fs.writeFileSync(marker, JSON.stringify({ schemaVersion: 1, runNonce: 'wrong', relativePath: 'mobile/ios' }));
    const hostile = spawnSync(process.execPath, [
      path.join(directory, 'generated-ios-control.mjs'), 'cleanup', root, marker,
    ], { encoding: 'utf8' });
    assert.notEqual(hostile.status, 0);
    assert.equal(fs.existsSync(path.join(root, 'mobile', 'ios')), true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('disposable gateway certificate uses an actual CA and covers Android loopback', (t) => {
  const nonce = crypto.randomBytes(16).toString('hex');
  const root = `/private/tmp/neryth-mobile-e2e.${nonce}`;
  fs.mkdirSync(root, { mode: 0o700 });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync(path.join(directory, 'generate-certs.sh'), [root, 'neryth-cert-contract.local']);
  const ca = new crypto.X509Certificate(fs.readFileSync(path.join(root, 'tls/ca.cert.pem')));
  const leaf = new crypto.X509Certificate(fs.readFileSync(path.join(root, 'tls/leaf.cert.pem')));
  assert.equal(ca.ca, true);
  assert.match(leaf.subjectAltName, /DNS:neryth-cert-contract\.local/);
  assert.match(leaf.subjectAltName, /IP Address:127\.0\.0\.1/);
});
