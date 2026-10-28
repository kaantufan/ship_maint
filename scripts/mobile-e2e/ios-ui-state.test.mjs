import test from 'node:test';
import assert from 'node:assert/strict';
import { projectHierarchy, captureIosUiState } from './ios-ui-state.mjs';

const tree = (id, children = []) => ({ attributes: { 'resource-id': id, text: 'secret text', value: 'secret value' }, children });

test('projects only known resource IDs and never UI payload', () => {
  assert.deepEqual(projectHierarchy(Buffer.from(JSON.stringify(tree('secret', [tree('account-access-panel'), tree('tab-label-more')])))),
    ['account-access-panel', 'tab-label-more']);
});

test('projects only the closed sign-out action IDs without UI payload', () => {
  assert.deepEqual(projectHierarchy(Buffer.from(JSON.stringify(tree('sign-out', [tree('more-action-error')])))),
    ['more-action-error', 'sign-out']);
  assert.deepEqual(projectHierarchy(Buffer.from(JSON.stringify(tree('sign-out-private')))), []);
  // A displaced sign-out tap that armed the adjacent deletion form is visible by fixed ID only.
  assert.deepEqual(projectHierarchy(Buffer.from(JSON.stringify(tree('deletion-form', [tree('arm-deletion')])))),
    ['arm-deletion', 'deletion-form']);
  assert.deepEqual(projectHierarchy(Buffer.from(JSON.stringify(tree('deletion-current-password')))), []);
});

test('startup projection records only exact public launcher labels and protection state IDs', () => {
  const input = tree('screen-protection-retry', [
    { attributes: { text: 'Load embedded bundle', value: 'PRIVATE_SENTINEL' }, children: [] },
    { attributes: { accessibilityText: 'Log in to view updates' }, children: [] },
    { attributes: { text: 'PRIVATE_SENTINEL Load embedded bundle' }, children: [] },
  ]);
  const output = projectHierarchy(Buffer.from(JSON.stringify(input)));
  assert.deepEqual(output, ['public-label:embedded-bundle', 'public-label:expo-updates-sign-in', 'screen-protection-retry']);
  assert.doesNotMatch(JSON.stringify(output), /PRIVATE_SENTINEL|secret text|secret value/);
});

test('adds finite value-safe meter diagnostics and treats duplicate targets as ambiguous', () => {
  const sentinel = 'DO_NOT_SERIALIZE_malicious-secret';
  const input = tree('meter-input'); input.attributes.value = '101';
  input.children = [tree('settings-locale-en'), tree('settings-theme-dark')];
  input.children[0].attributes.text = 'radio button, checked';
  input.children[0].attributes.enabled = true; input.children[0].attributes.checked = false;
  input.children[1].attributes.accessibilityText = sentinel;
  input.children[1].attributes.enabled = 'yes'; input.children[1].attributes.checked = true;
  input.children.push(tree('meter-input'), tree(sentinel, [tree('settings-theme-light', [tree('x')])]));
  input.children[3].children = [tree('settings-theme-light'), tree('settings-theme-light')];
  const output = JSON.stringify(projectHierarchy(Buffer.from(JSON.stringify(input))));
  assert.deepEqual(JSON.parse(output), [
    'meter-input', 'meter-input:AMBIGUOUS', 'settings-locale-en:ACCESSIBILITYTEXT_ABSENT',
    'settings-locale-en:ATTR_CHECKED_INVALID', 'settings-locale-en:ATTR_ENABLED_INVALID',
    'settings-locale-en:NODE_CHECKED_ABSENT', 'settings-locale-en:NODE_ENABLED_ABSENT',
    'settings-locale-en:TEXT_CHECKED', 'settings-locale-en:VALUE_OTHER', 'settings-theme-dark:ACCESSIBILITYTEXT_OTHER',
    'settings-theme-dark:ATTR_CHECKED_INVALID', 'settings-theme-dark:ATTR_ENABLED_INVALID',
    'settings-theme-dark:NODE_CHECKED_ABSENT',
    'settings-theme-dark:NODE_ENABLED_ABSENT', 'settings-theme-dark:TEXT_OTHER',
    'settings-theme-dark:VALUE_OTHER', 'settings-theme-light:AMBIGUOUS',
  ]);
  assert.equal(output.includes(sentinel), false);
});

test('meter distinguishes exact fixture, other, empty, and absent native attributes', () => {
  for (const [attributes, expected] of [
    [{ value: '101' }, 'VALUE_EXACT_PUBLIC_FIXTURE'], [{ text: 'private-value' }, 'TEXT_OTHER'],
    [{ accessibilityText: '' }, 'ACCESSIBILITYTEXT_EMPTY'], [{}, 'ACCESSIBILITYTEXT_ABSENT'],
  ]) {
    const node = { attributes: { 'resource-id': 'meter-input', ...attributes }, children: [] };
    assert.ok(projectHierarchy(Buffer.from(JSON.stringify(node))).includes(`meter-input:${expected}`));
  }
});

test('meter diagnostics allowlist only the cleared public marker and bounded numeric OTHER', () => {
  for (const [value, expected] of [
    ['NERYTH_E2E_CLIPBOARD_CLEARED', 'CLIPBOARD_CLEARED'],
    ['12.5', 'NUMERIC_OTHER'],
    ['METER_PRIVATE_SENTINEL', 'OTHER'],
    ['1'.repeat(100), 'OTHER'],
  ]) {
    const output = JSON.stringify(projectHierarchy(Buffer.from(JSON.stringify({
      attributes: { 'resource-id': 'meter-input', value }, children: [],
    }))));
    assert.ok(output.includes(`meter-input:VALUE_${expected}`));
    assert.equal(output.includes(value), false, 'diagnostics must never serialize actual input');
  }
});

test('diagnoses each meter field independently and marks wrong types invalid without serializing payload', () => {
  const sentinel = 'METER_PRIVATE_SENTINEL';
  const attributes = { 'resource-id': 'meter-input', text: '101', value: 'ordinary label',
    accessibilityText: '', hint: sentinel, unexpected: { leak: sentinel } };
  const output = JSON.stringify(projectHierarchy(Buffer.from(JSON.stringify({ attributes, children: [] }))));
  assert.deepEqual(JSON.parse(output), ['meter-input', 'meter-input:ACCESSIBILITYTEXT_EMPTY',
    'meter-input:TEXT_EXACT_PUBLIC_FIXTURE', 'meter-input:VALUE_OTHER']);
  assert.equal(output.includes(sentinel), false);
  for (const bad of [null, 101, { nested: sentinel }]) {
    const invalid = JSON.stringify(projectHierarchy(Buffer.from(JSON.stringify({
      attributes: { 'resource-id': 'meter-input', text: bad }, children: [] }))));
    assert.deepEqual(JSON.parse(invalid), ['meter-input', 'meter-input:ACCESSIBILITYTEXT_ABSENT',
      'meter-input:TEXT_INVALID', 'meter-input:VALUE_ABSENT']);
    assert.equal(invalid.includes(sentinel), false);
  }
});

test('settings diagnoses text fields and node booleans separately from string attributes', () => {
  const sentinel = 'SETTINGS_PRIVATE_SENTINEL';
  const node = { attributes: { 'resource-id': 'settings-locale-en', text: 'radio button, checked',
    value: '', accessibilityText: sentinel, enabled: 'true', checked: 'false', privateKey: sentinel },
  enabled: true, checked: false, children: [] };
  const output = JSON.stringify(projectHierarchy(Buffer.from(JSON.stringify(node))));
  assert.deepEqual(JSON.parse(output), ['settings-locale-en:ACCESSIBILITYTEXT_OTHER',
    'settings-locale-en:ATTR_CHECKED_FALSE', 'settings-locale-en:ATTR_ENABLED_TRUE',
    'settings-locale-en:NODE_CHECKED_FALSE', 'settings-locale-en:NODE_ENABLED_TRUE',
    'settings-locale-en:TEXT_CHECKED', 'settings-locale-en:VALUE_EMPTY']);
  assert.equal(output.includes(sentinel), false);
});

test('rejects malformed and bounded hierarchy input', () => {
  for (const bytes of [Buffer.from('{'), Buffer.alloc(1024 * 1024 + 1), Buffer.from(JSON.stringify(tree('x', [null])))])
    assert.throws(() => projectHierarchy(bytes));
  let deep = tree('x'); for (let i = 0; i < 66; i++) deep = tree('x', [deep]);
  assert.throws(() => projectHierarchy(Buffer.from(JSON.stringify(deep))));
});

test('wrong ownership rejects before any command', () => {
  let called = false;
  const result = captureIosUiState('/private/tmp/wrong', 'a'.repeat(32), { spawn: () => { called = true; } });
  assert.equal(result.status, 'UNAVAILABLE'); assert.equal(called, false);
});

function ownedFixture() {
  const nonce = 'a'.repeat(32); const root = `/private/tmp/neryth-mobile-e2e.${nonce}`;
  const identity = { schemaVersion: 2, runNonce: nonce, deviceProfile: 'phone',
    udid: 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE', name: `Neryth-Mobile-E2E-phone-${nonce.slice(0, 12)}`,
    runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
    deviceType: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro' };
  const files = new Map([[`${root}/native/simulator.json`, JSON.stringify(identity)]]);
  const io = {
    lstatSync(file) { const isFile = file === `${root}/native/simulator.json`;
      return { isSymbolicLink: () => false, isDirectory: () => !isFile,
        isFile: () => isFile, uid: process.getuid(), mode: isFile ? 0o100600 : 0o40700, size: 300 }; },
    realpathSync: (file) => file, readFileSync: (file) => files.get(file),
  };
  return { root, nonce, identity, io };
}

test('failed command returns unavailable without exposing command output', () => {
  const { root, nonce, io } = ownedFixture();
  let calls = 0;
  const result = captureIosUiState(root, nonce, {
    io, spawn: () => { calls += 1; return { status: 1, stdout: Buffer.from('private hierarchy'), stderr: Buffer.from('secret') }; },
  });
  assert.equal(calls, 1);
  assert.deepEqual(result, { schemaVersion: 1, event: 'ios_ui_state', status: 'UNAVAILABLE', states: [] });
});

test('owned live simulator projects only allowlisted states through two bounded commands', () => {
  const { root, nonce, identity, io } = ownedFixture();
  const calls = [];
  const inventory = { devices: { [identity.runtime]: [{ udid: identity.udid, name: identity.name,
    deviceTypeIdentifier: identity.deviceType, state: 'Booted', isAvailable: true }] } };
  const result = captureIosUiState(root, nonce, { io, spawn: (command, args, options) => {
    calls.push({ command, args, options });
    return { status: 0, stdout: Buffer.from(JSON.stringify(command === 'xcrun' ? inventory
      : tree('unrelated-secret-id', [tree('secure-unlock-gate'), tree('secure-unlock-action'),
        { attributes: { 'resource-id': 'meter-input', value: '101' }, children: [] },
        { attributes: { 'resource-id': 'settings-locale-en', checked: 'true' }, checked: true, children: [] }])))};
  } });
  assert.deepEqual(result, { schemaVersion: 1, event: 'ios_ui_state', status: 'CAPTURED',
    states: ['meter-input', 'meter-input:ACCESSIBILITYTEXT_ABSENT', 'meter-input:TEXT_ABSENT',
      'meter-input:VALUE_EXACT_PUBLIC_FIXTURE', 'secure-unlock-action', 'secure-unlock-gate',
      'settings-locale-en:ACCESSIBILITYTEXT_ABSENT', 'settings-locale-en:ATTR_CHECKED_TRUE',
      'settings-locale-en:ATTR_ENABLED_ABSENT', 'settings-locale-en:NODE_CHECKED_TRUE',
      'settings-locale-en:NODE_ENABLED_ABSENT', 'settings-locale-en:TEXT_ABSENT',
      'settings-locale-en:VALUE_ABSENT'] });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].args, ['--device', identity.udid, 'hierarchy', '--no-reinstall-driver']);
  for (const call of calls) {
    assert.ok(call.options.timeout > 0 && call.options.timeout <= 90000);
    assert.equal(call.options.maxBuffer, 1024 * 1024);
    assert.deepEqual(call.options.stdio, ['ignore', 'pipe', 'ignore']);
  }
});
