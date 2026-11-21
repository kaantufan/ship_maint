import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { redactEvidence } from './redact-evidence.mjs';
import {
  boundedRun, readAutoFillState, verifyAutoFillIdentity, setupIosAutoFill,
  validateAutoFillEvidence, MAX_COMMAND_ATTEMPTS, SETUP_BUDGET_SECONDS, SPAWN_GRACE_SECONDS,
} from './ios-autofill-setup.mjs';

const directory = path.dirname(fileURLToPath(import.meta.url));
const nonce = 'a'.repeat(32);
const runRoot = `/private/tmp/neryth-mobile-e2e.${nonce}`;
const identity = {
  schemaVersion: 2, runNonce: nonce, deviceProfile: 'phone',
  udid: 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE',
  name: 'Neryth-Mobile-E2E-phone-aaaaaaaaaaaa',
  runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
  deviceType: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro',
};
const tabletIdentity = { ...identity, deviceProfile: 'tablet',
  name: 'Neryth-Mobile-E2E-tablet-aaaaaaaaaaaa',
  deviceType: 'com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M5-12GB' };
const inventory = (ownedIdentity = identity) => ({ devices: { [ownedIdentity.runtime]: [{
  udid: ownedIdentity.udid, name: ownedIdentity.name, deviceTypeIdentifier: ownedIdentity.deviceType,
  state: 'Booted', isAvailable: true,
}] } });
const hierarchy = (on = true) => ({ attributes: {}, children: [{
  attributes: { 'resource-id': 'AutoFillToggle', value: on ? '1' : '0',
    checked: String(on), enabled: 'true', bounds: '[16,151][386,223]',
    accessibilityText: 'Parolaları ve Geçiş Anahtarlarını Otomatik Doldur' },
  checked: on, enabled: true, children: [],
}] });
const bytes = (value) => Buffer.from(JSON.stringify(value));

const tabletHierarchy = (on) => {
  const value = hierarchy(on);
  value.children[0].attributes.bounds = '[350,121][1012,173]';
  return value;
};

test('unique native AutoFill values agree with both checked states', () => {
  for (const on of [true, false]) assert.deepEqual(readAutoFillState(bytes(hierarchy(on))),
    { value: on ? '1' : '0', checked: on });
});

test('missing, ambiguous, malformed and inconsistent native controls fail closed', () => {
  const wrong = [];
  wrong.push(hierarchy()); wrong.at(-1).children = [];
  wrong.push(hierarchy()); wrong.at(-1).children.push(hierarchy().children[0]);
  for (const field of ['value', 'checked', 'enabled', 'bounds', 'accessibilityText']) {
    const value = hierarchy(); value.children[0].attributes[field] = 'invalid'; wrong.push(value);
  }
  wrong.push(hierarchy()); wrong.at(-1).children[0].checked = false;
  wrong.push(hierarchy()); wrong.at(-1).children[0].enabled = false;
  for (const value of wrong) assert.throws(() => readAutoFillState(bytes(value)), /AUTOFILL/);
  for (const value of [Buffer.alloc(0), Buffer.from('{'), Buffer.alloc(1024 * 1024 + 1)]) {
    assert.throws(() => readAutoFillState(value), /AUTOFILL/);
  }
  let deep = hierarchy(); for (let i = 0; i < 65; i++) deep = { children: [deep] };
  assert.throws(() => readAutoFillState(bytes(deep)), /AUTOFILL/);
});

test('run identity binds the exact canonical path, nonce and live owned device', () => {
  assert.doesNotThrow(() => verifyAutoFillIdentity(runRoot, nonce, identity, inventory()));
  for (const mutate of [
    (v) => { v.runNonce = 'b'.repeat(32); }, (v) => { v.name = 'User phone'; },
    (v) => { v.runtime += '-unknown'; }, (v) => { v.deviceType = 'another'; },
    (v) => { v.udid = 'booted'; }, (v) => { v.deviceProfile = 'tablet'; },
    (v) => { v.extra = true; },
  ]) {
    const value = globalThis.structuredClone(identity); mutate(value);
    assert.throws(() => verifyAutoFillIdentity(runRoot, nonce, value, inventory()), /AUTOFILL/);
  }
  for (const root of ['/tmp/user-device', `${runRoot}/..`, `${runRoot}/`]) {
    assert.throws(() => verifyAutoFillIdentity(root, nonce, identity, inventory()), /AUTOFILL/);
  }
  for (const field of ['name', 'state', 'deviceTypeIdentifier', 'isAvailable']) {
    const value = inventory(); value.devices[identity.runtime][0][field] = 'wrong';
    assert.throws(() => verifyAutoFillIdentity(runRoot, nonce, identity, value), /AUTOFILL/);
  }
  const duplicate = inventory(); duplicate.devices.other = [duplicate.devices[identity.runtime][0]];
  assert.throws(() => verifyAutoFillIdentity(runRoot, nonce, identity, duplicate), /AUTOFILL/);
});

test('tablet ownership accepts only the exact profile, device type, name, runtime and live inventory', () => {
  assert.doesNotThrow(() => verifyAutoFillIdentity(runRoot, nonce, tabletIdentity, inventory(tabletIdentity)));
  for (const mutate of [
    (v) => { v.deviceProfile = 'phone'; }, (v) => { v.deviceProfile = 'other'; },
    (v) => { v.deviceProfile = 'toString'; }, (v) => { v.deviceType = identity.deviceType; },
    (v) => { v.deviceProfile = ['tablet']; },
    (v) => { v.udid = [tabletIdentity.udid]; },
    (v) => { v.udid = '[REDACTED_ID:9af645a8fef3]'; },
    (v) => { v.deviceType = 'com.apple.CoreSimulator.SimDeviceType.iPad-mini-A17-Pro'; },
    (v) => { v.name = identity.name; }, (v) => { v.runNonce = 'b'.repeat(32); },
    (v) => { v.runtime = 'com.apple.CoreSimulator.SimRuntime.iOS-26-6'; },
  ]) {
    const hostile = globalThis.structuredClone(tabletIdentity); mutate(hostile);
    assert.throws(() => verifyAutoFillIdentity(runRoot, nonce, hostile, inventory(hostile)), /AUTOFILL/);
  }
  for (const field of ['udid', 'name', 'state', 'deviceTypeIdentifier', 'isAvailable']) {
    const live = inventory(tabletIdentity); live.devices[tabletIdentity.runtime][0][field] = 'wrong';
    assert.throws(() => verifyAutoFillIdentity(runRoot, nonce, tabletIdentity, live), /AUTOFILL/);
  }
  const duplicate = inventory(tabletIdentity);
  duplicate.devices.other = [duplicate.devices[tabletIdentity.runtime][0]];
  assert.throws(() => verifyAutoFillIdentity(runRoot, nonce, tabletIdentity, duplicate), /AUTOFILL/);
});

function fixture(t, initial = true, failure = '', processResult = null, processStage = 'flow-open', ownedIdentity = identity, now = undefined) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-autofill-test-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'native'), { mode: 0o700 });
  fs.writeFileSync(path.join(root, 'native/simulator.json'), bytes(ownedIdentity), { mode: 0o600 });
  // Map the canonical production path onto an ordinary owned test directory.
  // Pure identity tests above still exercise the unmodified exact-path check.
  const resolve = (file) => file.startsWith(runRoot) ? root + file.slice(runRoot.length) : file;
  const io = Object.create(fs);
  for (const key of ['lstatSync', 'readFileSync', 'writeFileSync', 'mkdirSync', 'openSync']) {
    io[key] = (file, ...args) => fs[key](resolve(file), ...args);
  }
  io.realpathSync = (file) => {
    const actual = fs.realpathSync(resolve(file));
    return actual.startsWith(root) ? runRoot + actual.slice(root.length) : actual;
  };
  const calls = [];
  const published = [];
  let on = initial;
  const run = (command, args, options) => {
    calls.push({ command, args, options });
    assert.ok(options.timeoutSeconds > 0 && options.timeoutSeconds <= 180);
    assert.equal(options.env.MAESTRO_E2E_PASSWORD, undefined);
    assert.equal(options.env.NERYTH_MOBILE_E2E_MANIFEST, undefined);
    assert.equal(options.env.HOME, '/preserved-user-home');
    if (command === 'xcrun' && args.includes('devices')) {
      const value = inventory(ownedIdentity);
      if (failure === 'device') value.devices[ownedIdentity.runtime][0].name = 'User-owned device';
      return bytes(value);
    }
    if (args.includes('--version')) return Buffer.from(failure === 'version' ? '2.10.0\n' : '2.8.0\n');
    if (args.includes('hierarchy')) {
      const value = ownedIdentity.deviceProfile === 'tablet' ? tabletHierarchy(on) : hierarchy(on);
      if (failure === 'ambiguous') value.children.push(hierarchy(on).children[0]);
      return bytes(value);
    }
    if (args.some((v) => v.endsWith('disable.yaml'))) {
      if (failure === 'command') throw new Error('synthetic secret must not reach public output');
      if (failure !== 'unchanged') on = false;
    }
    if (args.some((v) => v.endsWith('reopen.yaml')) && failure === 'reopened-on') on = true;
    if (command === 'xcrun' && args.includes('screenshot')) {
      const png = Buffer.alloc(24); Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(png);
      png.writeUInt32BE(1206, 16); png.writeUInt32BE(2622, 20);
      const data = failure === 'invalid-png' ? Buffer.from('not a PNG')
        : failure === 'oversized-png' ? Buffer.alloc(8 * 1024 * 1024 + 1) : png;
      if (failure === 'symlink-png' || failure === 'hardlink-png') {
        const target = path.join(root, 'unrelated.png');
        fs.writeFileSync(target, data, { mode: 0o644 }); fs.chmodSync(target, 0o644);
        if (failure === 'symlink-png') fs.symlinkSync(target, resolve(args.at(-1)));
        else fs.linkSync(target, resolve(args.at(-1)));
        return Buffer.from('OK\n');
      }
      fs.writeFileSync(resolve(args.at(-1)), data, { mode: 0o644 });
      fs.chmodSync(resolve(args.at(-1)), 0o644); // CoreSimulator ignores the caller's umask.
    }
    return Buffer.from('OK\n');
  };
  const execute = () => setupIosAutoFill(runRoot, nonce, { io,
    run: (command, args, options) => boundedRun(command, args, { ...options,
      spawn: () => {
        const injected = typeof processResult === 'function' ? processResult(options) : processResult;
        if (injected && options.stage === processStage) return injected;
        return { status: 0, signal: null, stdout: run(command, args, options), stderr: Buffer.from('private stream sentinel') };
      },
    }),
    onCommandDiagnostic: (record) => published.push(record),
    ...(now ? { now } : {}),
    environment: { PATH: '/usr/bin:/bin', JAVA_HOME: '/known/java17', HOME: '/preserved-user-home',
      MAESTRO_E2E_PASSWORD: 'must-not-pass' } });
  return { root, io, calls, execute, published };
}

test('tablet setup retains the complete bounded ON/OFF preparation and redacted readback evidence', (t) => {
  for (const initiallyOn of [true, false]) {
    const value = fixture(t, initiallyOn, '', null, 'flow-open', tabletIdentity);
    const result = value.execute();
    assert.equal(result.action, initiallyOn ? 'DISABLED' : 'ALREADY_OFF');
    assert.deepEqual(result.simulator, Object.fromEntries(
      ['udid', 'name', 'runtime', 'deviceType', 'deviceProfile'].map((key) => [key, tabletIdentity[key]])));
    assert.equal(result.coverage, 'AutoFillOFF');
    assert.equal(result.integration, 'PasswordManagerON_UNVERIFIED');
    assert.equal(value.calls.filter((call) => call.args.some((arg) => arg.endsWith('disable.yaml'))).length, Number(initiallyOn));
    assert.equal(value.calls.filter((call) => call.args.includes('hierarchy')).length, 3);
    const output = path.join(value.root, 'native/autofill-setup');
    const retained = JSON.parse(fs.readFileSync(path.join(output, 'result.json'), 'utf8'));
    assert.deepEqual(retained, result);
    const readbacks = Object.fromEntries([['before', 'before'], ['after', 'after'], ['afterReopen', 'after-reopen']]
      .map(([key, file]) => [key, Buffer.from(redactEvidence(fs.readFileSync(path.join(output, `${file}.json`), 'utf8')))]));
    const redact = (object) => JSON.parse(redactEvidence(JSON.stringify(object)));
    assert.doesNotThrow(() => validateAutoFillEvidence(redact(retained), redact(tabletIdentity), readbacks));
    assert.ok(value.calls.filter((call) => call.command === 'maestro' && call.args.includes('--device'))
      .every((call) => call.args[call.args.indexOf('--device') + 1] === tabletIdentity.udid));
    assert.doesNotMatch(JSON.stringify(value.published), /private stream sentinel|must-not-pass|AAAA/);
  }
});

test('tablet evidence rejects self-consistent unknown mappings, malformed identity and reopened ON', () => {
  const off = { value: '0', checked: false };
  const result = { schemaVersion: 1, status: 'VERIFIED',
    simulator: Object.fromEntries(['udid', 'name', 'runtime', 'deviceType', 'deviceProfile']
      .map((key) => [key, tabletIdentity[key]])),
    resourceId: 'AutoFillToggle', action: 'ALREADY_OFF', before: off, after: off, afterReopen: off,
    coverage: 'AutoFillOFF', integration: 'PasswordManagerON_UNVERIFIED' };
  const hierarchies = { before: bytes(tabletHierarchy(false)), after: bytes(tabletHierarchy(false)),
    afterReopen: bytes(tabletHierarchy(false)) };
  assert.doesNotThrow(() => validateAutoFillEvidence(result, tabletIdentity, hierarchies));
  for (const mutate of [
    (v) => { v.deviceProfile = 'phone'; }, (v) => { v.deviceProfile = 'unknown'; },
    (v) => { v.deviceProfile = 'toString'; }, (v) => { v.deviceType = identity.deviceType; },
    (v) => { v.deviceProfile = ['tablet']; },
    (v) => { v.udid = [tabletIdentity.udid]; },
    (v) => { v.udid = '[REDACTED_ID:arbitrary]'; },
    (v) => { v.deviceType = 'com.apple.CoreSimulator.SimDeviceType.iPad-mini-A17-Pro'; },
    (v) => { v.name = identity.name; }, (v) => { v.udid = 'booted'; },
    (v) => { v.runtime = 'com.apple.CoreSimulator.SimRuntime.iOS-26-6'; },
    (v) => { v.runNonce = 'b'.repeat(32); }, (v) => { v.schemaVersion = 1; },
    (v) => { v.extra = true; },
  ]) {
    const hostileIdentity = globalThis.structuredClone(tabletIdentity); mutate(hostileIdentity);
    const hostileResult = globalThis.structuredClone(result);
    for (const key of Object.keys(hostileResult.simulator)) hostileResult.simulator[key] = hostileIdentity[key];
    assert.throws(() => validateAutoFillEvidence(hostileResult, hostileIdentity, hierarchies), /AUTOFILL/);
  }
  assert.throws(() => validateAutoFillEvidence(result, tabletIdentity,
    { ...hierarchies, afterReopen: bytes(tabletHierarchy(true)) }), /AUTOFILL/);
});

test('tablet setup cannot emit verified evidence when readback reverts to ON', (t) => {
  const value = fixture(t, true, 'reopened-on', null, 'flow-open', tabletIdentity);
  assert.throws(value.execute, /^Error: IOS_AUTOFILL_SETUP_REJECTED:hierarchy-after-reopen$/);
  assert.equal(fs.existsSync(path.join(value.root, 'native/autofill-setup/result.json')), false);
});

test('CLI diagnostics preserve a version timeout with fixed metadata and no command streams', (t) => {
  const value = fixture(t, true, '', { status: 124, signal: null,
    stdout: Buffer.from('private output'), stderr: Buffer.from('private error') }, 'maestro-version');
  assert.throws(value.execute, /IOS_AUTOFILL_SETUP_REJECTED:maestro-version/);
  const records = value.published.filter((entry) => entry.stage === 'maestro-version');
  assert.deepEqual(records.map((entry) => entry.attempt), [1, 2]);
  const record = value.published.at(-1);
  assert.equal(record.event, 'ios_setup_command');
  assert.equal(record.stage, 'maestro-version');
  assert.equal(record.status, 124);
  assert.deepEqual(Object.keys(record).sort(), ['event', 'schemaVersion', 'stage', 'attempt', 'status', 'signal',
    'errorCode', 'elapsedMilliseconds', 'metadataValid'].sort());
  assert.doesNotMatch(JSON.stringify(value.published), /private output|private error|must-not-pass|AAAA/);
});

test('observed ON dispatches one bounded disable flow and requires reopened OFF', (t) => {
  const value = fixture(t); const result = value.execute();
  assert.equal(result.action, 'DISABLED');
  assert.equal(result.coverage, 'AutoFillOFF');
  assert.equal(result.integration, 'PasswordManagerON_UNVERIFIED');
  assert.equal(value.calls.filter((c) => c.args.some((v) => v.endsWith('disable.yaml'))).length, 1);
  assert.equal(value.calls.filter((c) => c.args.includes('hierarchy')).length, 3);
  const flows = value.calls.filter((c) => c.args.includes('test'));
  assert.equal(flows[0].args.includes('--no-reinstall-driver'), false);
  assert.deepEqual(flows.map((c) => [c.options.stage, c.options.timeoutSeconds]), [
    ['flow-open', 180], ['flow-disable', 180], ['flow-reopen', 180],
  ]);
  assert.ok(flows.slice(1).every((c) => c.args.includes('--no-reinstall-driver')));
  assert.ok(value.calls.filter((c) => c.args.includes('hierarchy')).every((c) => c.options.timeoutSeconds === 90));
  assert.throws(value.execute, /AUTOFILL/); // Existing output is never clobbered.
});

test('already OFF is a no-op but still requires immediate and reopened readback', (t) => {
  const value = fixture(t, false); const result = value.execute();
  assert.equal(result.action, 'ALREADY_OFF');
  assert.equal(value.calls.some((c) => c.args.some((v) => v.endsWith('disable.yaml'))), false);
  assert.equal(value.calls.filter((c) => c.args.includes('hierarchy')).length, 3);
});

test('cold Maestro version startup has a bounded allowance without relaxing exact version matching', (t) => {
  const value = fixture(t, false);
  value.execute();
  const version = value.calls.find((call) => call.args.includes('--version'));
  assert.equal(version.options.timeoutSeconds, 60);
  const wrong = fixture(t, false, 'version');
  assert.throws(wrong.execute, /IOS_AUTOFILL_SETUP_REJECTED:maestro-version/);
  assert.equal(wrong.calls.some((call) => call.args.includes('test')), false);
});

test('disposable Maestro commands disable analytics without forwarding fixture credentials or update overrides', (t) => {
  const value = fixture(t);
  value.execute();
  const commands = value.calls.filter((call) => call.command === 'maestro');
  assert.equal(commands.length, 7);
  for (const call of commands) {
    assert.equal(call.options.env.MAESTRO_CLI_NO_ANALYTICS, '1');
    assert.equal(call.options.env.MAESTRO_DISABLE_UPDATE_CHECK, undefined);
    assert.equal(call.options.env.MAESTRO_E2E_PASSWORD, undefined);
  }
  const runner = fs.readFileSync(path.join(directory, 'run-ios-simulator.sh'), 'utf8');
  const optOut = runner.indexOf('export MAESTRO_CLI_NO_ANALYTICS=1\n');
  assert.ok(optOut >= 0);
  assert.ok(optOut < runner.indexOf("run_ios_logged_step 'AutoFillOFF device setup'"));
});

test('command failure, ineffective tap and state reverting on reopen cannot emit VERIFIED', (t) => {
  for (const failure of ['command', 'unchanged', 'reopened-on']) {
    const value = fixture(t, true, failure);
    assert.throws(value.execute, (error) => {
      assert.match(error.message, /^IOS_AUTOFILL_SETUP_REJECTED:(flow-disable|hierarchy-after|hierarchy-after-reopen)$/);
      assert.doesNotMatch(error.message, /synthetic secret/);
      return true;
    });
    assert.equal(fs.existsSync(path.join(value.root, 'native/autofill-setup/result.json')), false);
  }
});

test('retained coverage and identity bind native readbacks and survive existing redaction', (t) => {
  const value = fixture(t); const result = value.execute();
  const hierarchies = { before: bytes(hierarchy(true)), after: bytes(hierarchy(false)),
    afterReopen: bytes(hierarchy(false)) };
  assert.doesNotThrow(() => validateAutoFillEvidence(result, identity, hierarchies));
  for (const mutate of [
    (v) => { v.simulator.udid = 'different'; }, (v) => { v.coverage = 'AutoFillON'; },
    (v) => { v.integration = 'VERIFIED'; }, (v) => { v.action = 'ALREADY_OFF'; },
    (v) => { v.after.value = '1'; }, (v) => { v.extra = true; },
  ]) {
    const hostile = globalThis.structuredClone(result); mutate(hostile);
    assert.throws(() => validateAutoFillEvidence(hostile, identity, hierarchies), /AUTOFILL/);
  }
  assert.throws(() => validateAutoFillEvidence(result, identity,
    { ...hierarchies, afterReopen: bytes(hierarchy(true)) }), /AUTOFILL/);
  const redact = (object) => JSON.parse(redactEvidence(JSON.stringify(object)));
  assert.doesNotThrow(() => validateAutoFillEvidence(redact(result), redact(identity),
    Object.fromEntries(Object.entries(hierarchies).map(([key, buffer]) =>
      [key, Buffer.from(redactEvidence(buffer.toString('utf8')))]))));
});

test('wrong live ownership and unprobed Maestro versions stop before Settings interaction', (t) => {
  for (const failure of ['device', 'version']) {
    const value = fixture(t, true, failure);
    assert.throws(value.execute, /^Error: IOS_AUTOFILL_SETUP_REJECTED:(device-inventory|maestro-version)$/);
    assert.equal(value.calls.some((call) => call.args.includes('test')), false);
  }
});

test('ambiguous hierarchy is retained for diagnosis and never toggles the control', (t) => {
  const value = fixture(t, true, 'ambiguous');
  assert.throws(value.execute, /IOS_AUTOFILL_SETUP_REJECTED:hierarchy-before/);
  assert.equal(value.calls.some((call) => call.args.some((arg) => arg.endsWith('disable.yaml'))), false);
  assert.ok(fs.existsSync(path.join(value.root, 'native/autofill-setup/before.json')));
  assert.equal(fs.existsSync(path.join(value.root, 'native/autofill-setup/result.json')), false);
});

test('unsafe ownership files and directories are rejected before device access', (t) => {
  for (const mutate of [
    (v) => fs.chmodSync(path.join(v.root, 'native/simulator.json'), 0o644),
    (v) => fs.chmodSync(path.join(v.root, 'native'), 0o755),
    (v) => { const p = path.join(v.root, 'native/simulator.json'); fs.renameSync(p, `${p}.real`); fs.symlinkSync(`${p}.real`, p); },
  ]) {
    const value = fixture(t); mutate(value);
    assert.throws(value.execute, /AUTOFILL/);
    assert.equal(value.calls.length, 0);
  }
});

test('setup flow uses observed ids, bounded navigation and selector-relative targets', () => {
  const read = (name) => fs.readFileSync(path.join(directory, 'ios-autofill', name), 'utf8');
  assert.match(read('open.yaml'), /extendedWaitUntil:\n {4}visible:\n {6}id: com\.apple\.settings\.general\n {4}timeout: 10000/);
  assert.match(read('open.yaml'), /waitForAnimationToEnd:\n {4}timeout: 5000\n- repeat:\n {4}times: 3\n {4}while:\n {6}visible:\n {8}id: com\.apple\.settings\.general\n {8}enabled: true\n {6}notVisible:\n {8}id: AUTOFILL\n {4}commands:\n {6}- tapOn:\n {10}id: com\.apple\.settings\.general\n {10}enabled: true\n {10}point: "20%,50%"\n {6}- waitForAnimationToEnd:\n {10}timeout: 2000\n- extendedWaitUntil:/);
  assert.match(read('open.yaml'), /extendedWaitUntil:\n {4}visible:\n {6}id: AUTOFILL\n {4}timeout: 10000\n- tapOn:\n {4}id: AUTOFILL\n- assertVisible:\n {4}id: AutoFillToggle/);
  const disable = read('disable.yaml');
  assert.match(disable, /repeat:\n {4}times: 3\n {4}while:\n {6}visible:\n {8}id: AutoFillToggle\n {8}checked: true/);
  assert.match(disable, /tapOn:\n {10}id: AutoFillToggle\n {10}checked: true\n {10}point: "90%,50%"/);
  assert.equal((disable.match(/- tapOn:/g) ?? []).length, 1);
  assert.match(disable, /waitForAnimationToEnd:\n {10}timeout: 2000/);
  assert.match(disable, /- assertVisible:\n {4}id: AutoFillToggle\n {4}checked: false\n$/);
  const reopen = read('reopen.yaml');
  assert.match(reopen, /- assertVisible:\n {4}id: AutoFillToggle\n {4}checked: false\n- repeat:\n {4}times: 3\n {4}while:\n {6}visible:\n {8}id: AutoFillToggle\n {6}notVisible:\n {8}id: AUTOFILL\n {4}commands:\n {6}- tapOn:\n {10}id: BackButton\n {10}enabled: true\n {6}- waitForAnimationToEnd:\n {10}timeout: 2000\n- extendedWaitUntil:/);
  assert.match(reopen, /extendedWaitUntil:\n {4}visible:\n {6}id: AUTOFILL\n {4}timeout: 10000\n- tapOn:\n {4}id: AUTOFILL\n- assertVisible:\n {4}id: AutoFillToggle\n {4}checked: false\n$/);
  for (const navigation of [read('open.yaml'), reopen]) {
    assert.equal((navigation.match(/- repeat:/g) ?? []).length, 1);
    assert.equal((navigation.match(/- tapOn:/g) ?? []).length, 2);
    assert.doesNotMatch(navigation, /runFlow|retry|swipe|scroll|launchApp:/);
  }
  for (const name of ['open.yaml', 'disable.yaml', 'reopen.yaml']) {
    assert.doesNotMatch(read(name), /clearState|clearKeychain|setPermissions|optional|\$\{/);
  }
});


test('simctl screenshot permissions are normalized inside the owned private directory', (t) => {
  const value = fixture(t); value.execute();
  const screenshot = path.join(value.root, 'native/autofill-setup/after-reopen.png');
  assert.equal(fs.statSync(screenshot).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(screenshot).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
});

test('invalid or oversized screenshot output cannot emit VERIFIED', (t) => {
  for (const failure of ['invalid-png', 'oversized-png']) {
    const value = fixture(t, true, failure);
    assert.throws(value.execute, /IOS_AUTOFILL_SETUP_REJECTED:screenshot/);
    assert.equal(fs.existsSync(path.join(value.root, 'native/autofill-setup/result.json')), false);
  }
});


test('screenshot permission repair never follows symbolic or shared hard links', (t) => {
  for (const failure of ['symlink-png', 'hardlink-png']) {
    const value = fixture(t, true, failure);
    assert.throws(value.execute, /IOS_AUTOFILL_SETUP_REJECTED:screenshot/);
    assert.equal(fs.statSync(path.join(value.root, 'unrelated.png')).mode & 0o777, 0o644);
    assert.equal(fs.existsSync(path.join(value.root, 'native/autofill-setup/result.json')), false);
  }
});

const diagnosticKeys = ['schemaVersion', 'stage', 'attempt', 'status', 'signal', 'errorCode', 'elapsedMilliseconds', 'metadataValid'];

test('disable and reopen deadlines still reject setup before VERIFIED evidence', (t) => {
  for (const stage of ['flow-disable', 'flow-reopen']) {
    const value = fixture(t, true, '', { status: 124, signal: null }, stage);
    assert.throws(value.execute, new RegExp(`^Error: IOS_AUTOFILL_SETUP_REJECTED:${stage}$`));
    const output = path.join(value.root, 'native/autofill-setup');
    const diagnostic = JSON.parse(fs.readFileSync(path.join(output, `command-${stage}.json`), 'utf8'));
    assert.equal(diagnostic.status, 124);
    assert.equal(diagnostic.metadataValid, true);
    assert.equal(fs.existsSync(path.join(output, 'result.json')), false);
    const nextReadback = stage === 'flow-disable' ? 'after.json' : 'after-reopen.json';
    assert.equal(fs.existsSync(path.join(output, nextReadback)), false);
  }
});

test('successful commands retain only allowlisted metadata in exclusive private files', (t) => {
  const value = fixture(t); value.execute();
  const output = path.join(value.root, 'native/autofill-setup');
  const names = fs.readdirSync(output).filter((name) => name.startsWith('command-'));
  assert.equal(names.length, 9);
  for (const name of names) {
    const file = path.join(output, name); const raw = fs.readFileSync(file, 'utf8');
    const diagnostic = JSON.parse(raw);
    assert.deepEqual(Object.keys(diagnostic), diagnosticKeys);
    assert.equal(diagnostic.schemaVersion, 1); assert.equal(diagnostic.attempt, 1);
    assert.equal(diagnostic.status, 0); assert.equal(diagnostic.signal, null);
    assert.equal(diagnostic.errorCode, null); assert.equal(diagnostic.metadataValid, true);
    assert.ok(Number.isSafeInteger(diagnostic.elapsedMilliseconds) && diagnostic.elapsedMilliseconds >= 0);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.doesNotMatch(raw, /preserved-user-home|must-not-pass|private stream sentinel|AAAAAAAA|JAVA_HOME|stdout|stderr|args|env/);
  }
});

test('deadline, maxBuffer and spawn failures retain their codes without changing failure or leaking payloads', (t) => {
  for (const outcome of [
    { status: 124, signal: null },
    { status: null, signal: 'SIGTERM', error: Object.assign(new Error('secret error message'), { code: 'ENOBUFS', path: '/secret/path' }) },
    { status: null, signal: null, error: { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', message: 'secret error message' } },
    { status: null, signal: null, error: { code: 'ENOENT', message: 'secret error message' } },
  ]) {
    const value = fixture(t, true, '', { ...outcome, stdout: Buffer.from('secret stdout'), stderr: Buffer.from('secret stderr'), env: { token: 'secret token' } });
    assert.throws(value.execute, /^Error: IOS_AUTOFILL_SETUP_REJECTED:flow-open$/);
    const output = path.join(value.root, 'native/autofill-setup');
    const raw = fs.readFileSync(path.join(output, 'command-flow-open.json'), 'utf8');
    const diagnostic = JSON.parse(raw);
    assert.equal(diagnostic.status, outcome.status); assert.equal(diagnostic.signal, outcome.signal);
    assert.equal(diagnostic.errorCode, outcome.error?.code ?? null);
    assert.equal(diagnostic.metadataValid, true);
    assert.equal(fs.existsSync(path.join(output, 'before.json')), false);
    assert.equal(fs.existsSync(path.join(output, 'result.json')), false);
    assert.doesNotMatch(raw, /secret|message|stdout|stderr|token|path|env/);
  }
});

test('invalid process metadata is sanitized and fails closed even alongside zero status', (t) => {
  for (const outcome of [
    { status: 'private status', signal: null },
    { status: 999, signal: null },
    { status: 0, signal: 'private signal' },
    { status: 0, signal: null, error: { code: 'private error code' } },
    { status: null, signal: null },
  ]) {
    const value = fixture(t, true, '', outcome);
    assert.throws(value.execute, /^Error: IOS_AUTOFILL_SETUP_REJECTED:flow-open$/);
    const raw = fs.readFileSync(path.join(value.root, 'native/autofill-setup/command-flow-open.json'), 'utf8');
    assert.equal(JSON.parse(raw).metadataValid, false);
    assert.doesNotMatch(raw, /private/);
  }
});

test('bounded process diagnostics handle thrown spawn errors and invalid elapsed clocks without stream retention', () => {
  for (const [code, expected] of [['EACCES', 'EACCES'], ['private-code', 'UNKNOWN']]) {
    let diagnostic;
    assert.throws(() => boundedRun('not-executed', ['private-arg'], { stage: 'flow-open', env: { token: 'private-env' }, timeoutSeconds: 180,
      onDiagnostic: (value) => { diagnostic = value; },
      spawn: () => { throw Object.assign(new Error('private-message'), { code }); }, now: () => 10,
    }), /IOS_AUTOFILL_SETUP_REJECTED/);
    assert.equal(diagnostic.errorCode, expected);
    assert.doesNotMatch(JSON.stringify(diagnostic), /private/);
  }
  let diagnostic;
  assert.throws(() => boundedRun('not-executed', [], { stage: 'flow-open', env: {}, timeoutSeconds: 180,
    onDiagnostic: (value) => { diagnostic = value; },
    spawn: () => ({ status: 0, signal: null }), now: () => Number.NaN,
  }), /IOS_AUTOFILL_SETUP_REJECTED/);
  assert.equal(diagnostic.elapsedMilliseconds, null); assert.equal(diagnostic.metadataValid, false);
});

test('diagnostic write failure stops setup and never emits verified evidence', (t) => {
  const value = fixture(t);
  const write = value.io.writeFileSync;
  value.io.writeFileSync = (file, ...args) => {
    if (file.endsWith('command-flow-open.json')) throw new Error('private disk failure');
    return write(file, ...args);
  };
  assert.throws(value.execute, /^Error: IOS_AUTOFILL_SETUP_REJECTED:flow-open$/);
  assert.equal(fs.existsSync(path.join(value.root, 'native/autofill-setup/result.json')), false);
});

test('injected runners cannot skip, forge or duplicate command diagnostics', (t) => {
  for (const kind of ['missing', 'extra-data', 'wrong-stage', 'invalid-elapsed', 'duplicate']) {
    const value = fixture(t);
    assert.throws(() => setupIosAutoFill(runRoot, nonce, { io: value.io,
      environment: { PATH: '/usr/bin:/bin', JAVA_HOME: '/known/java17', HOME: '/preserved-user-home' },
      run: (_command, _args, options) => {
        const diagnostic = { schemaVersion: 1, stage: options.stage, status: 0,
          signal: null, errorCode: null, elapsedMilliseconds: 1, metadataValid: true };
        if (kind === 'extra-data') diagnostic.stdout = 'private-sentinel';
        if (kind === 'wrong-stage') diagnostic.stage = 'private-stage';
        if (kind === 'invalid-elapsed') diagnostic.elapsedMilliseconds = null;
        if (kind !== 'missing') options.onDiagnostic(diagnostic);
        if (kind === 'duplicate') options.onDiagnostic(diagnostic);
        return bytes(inventory());
      },
    }), /^Error: IOS_AUTOFILL_SETUP_REJECTED:device-inventory$/);
    const output = path.join(value.root, 'native/autofill-setup');
    for (const file of fs.readdirSync(output)) {
      assert.doesNotMatch(fs.readFileSync(path.join(output, file), 'utf8'), /private-/);
    }
    assert.equal(fs.existsSync(path.join(output, 'result.json')), false);
  }
});

test('bounded runner measures elapsed time and preserves the existing deadline and buffer bound', () => {
  const clocks = [100, 180125.4]; let diagnostic;
  const output = boundedRun('maestro', ['private-arg'], { stage: 'flow-open', env: { HOME: '/private-home' }, timeoutSeconds: 180,
    onDiagnostic: (value) => { diagnostic = value; }, now: () => clocks.shift(),
    spawn: (command, args, options) => {
      assert.equal(command, '/bin/bash'); assert.equal(args[1], '180');
      assert.equal(args[2], 'maestro'); assert.equal(args[3], 'private-arg');
      assert.equal(options.maxBuffer, 1024 * 1024);
      assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
      assert.equal(options.timeout, (180 + SPAWN_GRACE_SECONDS) * 1000);
      assert.equal(options.killSignal, 'SIGKILL');
      return { status: 0, signal: null, stdout: Buffer.from('output remains available to caller'), stderr: Buffer.from('private-stderr') };
    },
  });
  assert.equal(diagnostic.elapsedMilliseconds, 180025);
  assert.equal(diagnostic.metadataValid, true);
  assert.equal(output.toString(), 'output remains available to caller');
  assert.doesNotMatch(JSON.stringify(diagnostic), /private|output remains/);
});

test('a failed Settings open is retried once with a reinstalled driver and keeps per-attempt evidence', (t) => {
  let failures = 1;
  const value = fixture(t, true, '', (options) => (options.stage === 'flow-open' && failures-- > 0
    ? { status: 1, signal: null } : null));
  const result = value.execute();
  assert.equal(result.status, 'VERIFIED');
  const opens = value.calls.filter((call) => call.args.some((arg) => arg.endsWith('/open.yaml')));
  // The failed first attempt is injected below the recording fake, so only the retry is recorded.
  assert.equal(opens.length, 1);
  assert.equal(opens[0].args.includes('--no-reinstall-driver'), false);
  assert.ok(opens[0].args.some((arg) => arg.endsWith('/open-attempt-2')));
  const output = path.join(value.root, 'native/autofill-setup');
  const first = JSON.parse(fs.readFileSync(path.join(output, 'command-flow-open.json'), 'utf8'));
  const second = JSON.parse(fs.readFileSync(path.join(output, 'command-flow-open-attempt-2.json'), 'utf8'));
  assert.deepEqual([first.attempt, first.status, second.attempt, second.status], [1, 1, 2, 0]);
  assert.ok(fs.statSync(path.join(output, 'open')).isDirectory());
  assert.deepEqual(value.published.filter((entry) => entry.stage === 'flow-open').map((entry) => entry.attempt), [1, 2]);
});

test('persistent command failures stop after the bounded attempt count', (t) => {
  for (const stage of ['flow-open', 'hierarchy-before', 'flow-reopen', 'hierarchy-after-reopen']) {
    const value = fixture(t, true, '', { status: 124, signal: null }, stage);
    assert.throws(value.execute, new RegExp(`^Error: IOS_AUTOFILL_SETUP_REJECTED:${stage}$`));
    const attempts = value.published.filter((entry) => entry.stage === stage);
    assert.equal(attempts.length, MAX_COMMAND_ATTEMPTS);
    assert.ok(attempts.every((entry) => entry.status === 124));
    assert.equal(fs.existsSync(path.join(value.root, 'native/autofill-setup/result.json')), false);
  }
});

test('the disable flow and live ownership checks are never retried', (t) => {
  for (const stage of ['flow-disable', 'device-inventory']) {
    const value = fixture(t, true, '', { status: 1, signal: null }, stage);
    assert.throws(value.execute, new RegExp(`^Error: IOS_AUTOFILL_SETUP_REJECTED:${stage}$`));
    assert.equal(value.published.filter((entry) => entry.stage === stage).length, 1);
    assert.equal(fs.existsSync(path.join(value.root, 'native/autofill-setup/after.json')), false);
  }
});

test('readback validation and diagnostic contract failures are not retried', (t) => {
  const ambiguous = fixture(t, true, 'ambiguous');
  assert.throws(ambiguous.execute, /IOS_AUTOFILL_SETUP_REJECTED:hierarchy-before/);
  assert.equal(ambiguous.calls.filter((call) => call.args.includes('hierarchy')).length, 1);
  const invalid = fixture(t, true, '', { status: 0, signal: 'private signal' });
  assert.throws(invalid.execute, /^Error: IOS_AUTOFILL_SETUP_REJECTED:flow-open$/);
  assert.equal(invalid.published.filter((entry) => entry.stage === 'flow-open').length, 1);
});

test('attempt deadlines are capped by the setup budget and an exhausted budget rejects without a retry', (t) => {
  // Each recorded command advances the fake clock; the first open consumes most of the budget.
  let clock = 0;
  const deadlines = [];
  const value = fixture(t, true, '', (options) => {
    if (options.stage !== 'flow-open') return null;
    deadlines.push(options.timeoutSeconds);
    clock += (SETUP_BUDGET_SECONDS - 40) * 1000;
    return { status: 124, signal: null };
  }, 'flow-open', identity, () => clock);
  assert.throws(value.execute, /^Error: IOS_AUTOFILL_SETUP_REJECTED:flow-open$/);
  // 40 seconds remained for the retry, so its deadline is capped below 180.
  assert.deepEqual(deadlines, [180, 40]);
  assert.equal(value.published.filter((entry) => entry.stage === 'flow-open').length, 2);
  const starved = [];
  let starvedClock = 0;
  const noRetry = fixture(t, true, '', (options) => {
    if (options.stage !== 'flow-open') return null;
    starved.push(options.timeoutSeconds);
    starvedClock += (SETUP_BUDGET_SECONDS - 10) * 1000;
    return { status: 124, signal: null };
  }, 'flow-open', identity, () => starvedClock);
  assert.throws(noRetry.execute, /^Error: IOS_AUTOFILL_SETUP_REJECTED:flow-open$/);
  // Fewer than 30 seconds remained, so no retry was started.
  assert.deepEqual(starved, [180]);
  // The first clock read starts the budget; later reads leave 100 seconds.
  const late = (remaining) => { let reads = 0; return () => (reads++ === 0 ? 0 : (SETUP_BUDGET_SECONDS - remaining) * 1000); };
  const capped = fixture(t, true, '', null, 'flow-open', identity, late(100));
  capped.execute();
  const flows = capped.calls.filter((call) => call.args.includes('test'));
  assert.ok(flows.every((call) => call.options.timeoutSeconds === 100));
  const exhausted = fixture(t, true, '', null, 'flow-open', identity, late(5));
  assert.throws(exhausted.execute, /^Error: IOS_AUTOFILL_SETUP_REJECTED:device-inventory$/);
  assert.equal(exhausted.calls.length, 0);
});

test('a detached descendant holding the output pipe cannot hold a command past its hard bound', () => {
  let diagnostic;
  const started = Date.now();
  // The command exits immediately but leaves a background process that keeps
  // the inherited stdout open, as a detached simulator driver helper can.
  assert.throws(() => boundedRun('/bin/bash', ['-c', 'sleep 8 & exit 0'], {
    stage: 'flow-open', env: { PATH: '/usr/bin:/bin' }, timeoutSeconds: 1, graceSeconds: 1,
    onDiagnostic: (entry) => { diagnostic = entry; },
  }), /IOS_AUTOFILL_SETUP_REJECTED/);
  assert.ok(Date.now() - started < 6000);
  assert.equal(diagnostic.errorCode, 'ETIMEDOUT');
  assert.equal(diagnostic.metadataValid, true);
});
