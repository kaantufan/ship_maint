import test from 'node:test';
import assert from 'node:assert/strict';
import { projectHierarchy, captureIosUiState } from './ios-ui-state.mjs';

const tree = (id, children = []) => ({ attributes: { 'resource-id': id, text: 'secret text', value: 'secret value' }, children });

test('projects only known resource IDs and never UI payload', () => {
  assert.deepEqual(projectHierarchy(Buffer.from(JSON.stringify(tree('secret', [tree('account-access-panel'), tree('tab-label-more')])))),
    ['account-access-panel', 'tab-label-more']);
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
      : tree('unrelated-secret-id', [tree('secure-unlock-gate'), tree('secure-unlock-action')]))) };
  } });
  assert.deepEqual(result, { schemaVersion: 1, event: 'ios_ui_state', status: 'CAPTURED',
    states: ['secure-unlock-action', 'secure-unlock-gate'] });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].args, ['--device', identity.udid, 'hierarchy', '--no-reinstall-driver']);
  for (const call of calls) {
    assert.ok(call.options.timeout > 0 && call.options.timeout <= 90000);
    assert.equal(call.options.maxBuffer, 1024 * 1024);
    assert.deepEqual(call.options.stdio, ['ignore', 'pipe', 'ignore']);
  }
});
