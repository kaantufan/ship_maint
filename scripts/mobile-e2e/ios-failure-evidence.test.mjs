import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

test('iOS Maestro failure keeps its exit verdict and writes bounded allowlisted stage metadata', (t) => {
  const source = read('scripts/mobile-e2e/run-ios-simulator.sh');
  const start = source.indexOf('run_maestro() {');
  const end = source.indexOf('\n\nrun_maestro offline', start);
  assert.ok(start >= 0 && end > start);
  const runMaestro = source.slice(start, end);
  const temp = fs.mkdtempSync('/private/tmp/neryth-ios-failure-contract-');
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const native = path.join(temp, 'native');
  fs.mkdirSync(path.join(native, 'maestro-debug'), { recursive: true, mode: 0o700 });
  const script = path.join(temp, 'harness.sh');
  fs.writeFileSync(script, `#!/bin/bash
set -euo pipefail
native_dir="$1/native"
repository_root="$2"
script_dir="$2/scripts/mobile-e2e"
simulator_udid='AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE'
ios_sign_in_verified=0
run_ios_logged_step() { return 23; }
maestro() { return 0; }
${runMaestro}
run_maestro offline 01-offline-submit.yaml 'P0 offline submit'
`, { mode: 0o700 });
  const result = spawnSync('/bin/bash', [script, temp, root], { encoding: 'utf8' });
  assert.equal(result.status, 23, `${result.stderr}${result.stdout}`);
  const stage = JSON.parse(fs.readFileSync(path.join(native, 'maestro-ios-failure-stage.json'), 'utf8'));
  assert.deepEqual(stage, { schemaVersion: 1, stage: 'offline', exitCode: 23 });
  assert.ok(fs.statSync(path.join(native, 'maestro-ios-failure-stage.json')).size <= 1024);
  assert.equal(fs.existsSync(path.join(native, 'maestro-ios-failure.png')), false,
    'a failing sign-in flow must not retain an unverified screen');
  assert.doesNotMatch(JSON.stringify(stage), /password|secret|fixture|\n/);
});

test('parent only retains bounded non-symlink iOS failure artifacts before private-root cleanup', () => {
  const parent = read('scripts/mobile-e2e/run-local.sh');
  const stage = parent.indexOf('maestro-ios-failure-stage.json:maestro-failure-stage.json');
  const screenshot = parent.indexOf('local failure_screenshot=');
  const removal = parent.indexOf('mobile_e2e_remove_run_root');
  assert.ok(stage > 0 && screenshot > stage && removal > screenshot);
  assert.match(parent, /-f "\$source_file" && ! -L "\$source_file" && "\$\(stat -f '%z' "\$source_file"\)" -le 1024/);
  assert.match(parent, /"\$\(stat -f '%z' "\$failure_screenshot"\)" -le 8388608/);
  assert.match(parent, /redact-evidence\.mjs" --input "\$source_file" --output "\$artifact_dir\/\$target_name"/);
  assert.match(parent, /cp "\$failure_screenshot" "\$artifact_dir\/maestro-failure\.png"/);
});

test('meter checkpoint is run-owned, post-input, and preserves the exact value assertion', () => {
  const runner = read('scripts/mobile-e2e/run-ios-simulator.sh');
  const flow = read('mobile/e2e/maestro/01-offline-submit.yaml');
  const parent = read('scripts/mobile-e2e/run-local.sh');
  assert.ok(runner.includes('--test-output-dir "$native_dir/maestro-debug/$stage"'));
  const input = flow.indexOf('- setClipboard: "${MAESTRO_E2E_METER_READING}"');
  const capture = flow.indexOf('takeScreenshot: ios-meter-checkpoint');
  const assertion = flow.indexOf('text: "^${MAESTRO_E2E_METER_READING}$"', capture);
  assert.ok(input > 0 && capture > input && assertion > capture);
  assert.match(parent, /-f "\$meter_screenshot" && ! -L "\$meter_screenshot"/);
  assert.ok(parent.includes('"$(stat -f \'%z\' "$meter_screenshot")" -le 8388608'));
});

test('iOS meter fixture confirms consumed paste before clearing only the public clipboard', () => {
  const flow = read('mobile/e2e/maestro/01-offline-submit.yaml');
  const paste = '- runFlow:\n    when:\n      platform: iOS\n    commands:\n      - setClipboard: "${MAESTRO_E2E_METER_READING}"\n      - pasteText\n';
  const position = flow.indexOf(paste);
  assert.ok(position > flow.indexOf('- eraseText\n'), 'iOS must paste the exact fixture after clearing the field');
  const consumed = flow.indexOf('text: "^${MAESTRO_E2E_METER_READING}$"\n            enabled: true\n          timeout: 10000', position);
  const clear = flow.indexOf('- setClipboard: "NERYTH_E2E_CLIPBOARD_CLEARED"', position + paste.length);
  assert.ok(consumed > position && clear > consumed, 'iOS must observe the complete enabled value before clearing the public fixture');
  assert.ok(flow.includes('- runFlow:\n    when:\n      platform: Android\n    commands:\n      - inputText: ${MAESTRO_E2E_METER_READING}\n'));
});

test('iOS exact meter readback follows keyboard dismissal and bounded field visibility', () => {
  const flow = read('mobile/e2e/maestro/01-offline-submit.yaml');
  const input = flow.indexOf('- eraseText\n');
  const capture = flow.indexOf('takeScreenshot: ios-meter-checkpoint', input);
  const dismissal = flow.indexOf('id: dismiss-keyboard', input);
  const visibleField = flow.indexOf('id: meter-input', dismissal);
  const assertions = [...flow.matchAll(/- assertVisible:\n    id: meter-input\n    text: "\^\$\{MAESTRO_E2E_METER_READING\}\$"/g)].map((match) => match.index);
  assert.equal(assertions.length, 1, 'the final exact-value assertion must remain unique');
  assert.ok(input < dismissal && dismissal < visibleField && visibleField < capture && capture < assertions[0],
    'the post-dismissal exact assertion and screenshot must remain after the synchronization checkpoint');
});

test('iOS meter screenshots use a relative filename under the explicit stage output directory', () => {
  const runner = read('scripts/mobile-e2e/run-ios-simulator.sh');
  const flow = read('mobile/e2e/maestro/01-offline-submit.yaml');
  const parent = read('scripts/mobile-e2e/run-local.sh');
  assert.ok(flow.includes('takeScreenshot: ios-meter-checkpoint\n'));
  assert.doesNotMatch(flow, /takeScreenshot:.*\$\{|takeScreenshot:.*\//);
  assert.ok(runner.includes('--test-output-dir "$native_dir/maestro-debug/$stage"'));
  assert.ok(parent.includes('local meter_screenshot="$native_dir/maestro-debug/offline/P0 offline submit/takeScreenshot/ios-meter-checkpoint.png"'));
});

for (const kind of ['present', 'symlink', 'oversized', 'wrong-flow']) {
  test(`iOS checkpoint retention is fixed-path and bounded for ${kind}`, (t) => {
    const source = read('scripts/mobile-e2e/run-local.sh');
    const start = source.indexOf('      local meter_screenshot=');
    const end = source.indexOf('\n    elif [[ "$native_platform"', start);
    assert.ok(start >= 0 && end > start);
    const temp = fs.mkdtempSync('/private/tmp/neryth-ios-meter-retention-');
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const capture = path.join(temp, 'native/maestro-debug/offline/P0 offline submit/takeScreenshot/ios-meter-checkpoint.png');
    const artifacts = path.join(temp, 'artifacts');
    fs.mkdirSync(path.dirname(capture), { recursive: true, mode: 0o700 });
    fs.mkdirSync(artifacts, { mode: 0o700 });
    if (kind === 'symlink') {
      const target = path.join(temp, 'unrelated.png');
      fs.writeFileSync(target, 'unrelated');
      fs.symlinkSync(target, capture);
    } else if (kind === 'oversized') {
      fs.writeFileSync(capture, '');
      fs.truncateSync(capture, 8388609);
    } else if (kind === 'wrong-flow') {
      fs.writeFileSync(path.join(temp, 'native/ios-meter-checkpoint.png'), 'wrong flow');
    } else fs.writeFileSync(capture, 'synthetic image');
    const script = path.join(temp, 'harness.sh');
    fs.writeFileSync(script, `#!/bin/bash
set -euo pipefail
native_dir="$1/native"
artifact_dir="$1/artifacts"
artifact_status=0
retain_checkpoint() {
${source.slice(start, end)}
}
retain_checkpoint
exit "$artifact_status"
`, { mode: 0o700 });
    const result = spawnSync('/bin/bash', [script, temp], { encoding: 'utf8' });
    assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
    const retained = path.join(artifacts, 'ios-meter-checkpoint.png');
    assert.equal(fs.existsSync(retained), kind === 'present');
    if (kind === 'present') {
      assert.equal(fs.readFileSync(retained, 'utf8'), 'synthetic image');
      assert.equal(fs.statSync(retained).mode & 0o777, 0o600);
    }
    if (kind === 'symlink') assert.equal(fs.readFileSync(path.join(temp, 'unrelated.png'), 'utf8'), 'unrelated');
  });
}

for (const stageName of ['offline', 'relaunch']) {
  test(`iOS ${stageName} invocation binds its screenshot output to the private stage directory`, (t) => {
    const source = read('scripts/mobile-e2e/run-ios-simulator.sh');
    const start = source.indexOf('run_maestro() {');
    const end = source.indexOf('\n\nrun_maestro offline', start);
    assert.ok(start >= 0 && end > start);
    const temp = fs.mkdtempSync('/private/tmp/neryth-ios-screenshot-argv-');
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const native = path.join(temp, 'native with spaces');
    fs.mkdirSync(native, { mode: 0o700 });
    const script = path.join(temp, 'harness.sh');
    fs.writeFileSync(script, `#!/bin/bash
set -euo pipefail
native_dir="$1/native with spaces"
repository_root="$2"
script_dir="$2/scripts/mobile-e2e"
simulator_udid='AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE'
ios_sign_in_verified=0
export MAESTRO_ARGS_FILE="$1/arguments.json"
run_ios_logged_step() { shift 3; "$@"; }
maestro() {
  node -e 'require("node:fs").writeFileSync(process.env.MAESTRO_ARGS_FILE, JSON.stringify(process.argv.slice(1)))' "$@"
  return 23
}
${source.slice(start, end)}
run_maestro "$3" example.yaml 'Example flow'
`, { mode: 0o700 });
    const result = spawnSync('/bin/bash', [script, temp, root, stageName], { encoding: 'utf8' });
    assert.equal(result.status, 23, `${result.stderr}${result.stdout}`);
    const args = JSON.parse(fs.readFileSync(path.join(temp, 'arguments.json'), 'utf8'));
    assert.equal(args.filter((arg) => arg === '--test-output-dir').length, 1);
    assert.equal(args[args.indexOf('--test-output-dir') + 1], path.join(native, 'maestro-debug', stageName));
    assert.equal(args[args.indexOf('--output') + 1], path.join(native, `maestro-${stageName}.xml`));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(native, 'maestro-ios-failure-stage.json'), 'utf8')),
      { schemaVersion: 1, stage: stageName, exitCode: 23 });
  });
}
