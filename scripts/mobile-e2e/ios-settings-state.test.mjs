import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { captureIosSettingsState, projectSettingsJournal } from './ios-settings-state.mjs';

const nonce = '0123456789abcdef0123456789abcdef';
const runRoot = `/private/tmp/neryth-mobile-e2e.${nonce}`;
const udid = '01234567-89AB-CDEF-0123-456789ABCDEF';
const runtime = 'com.apple.CoreSimulator.SimRuntime.iOS-26-5';
const deviceType = 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro';
const name = `Neryth-Mobile-E2E-phone-${nonce.slice(0, 12)}`;
const appId = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
const container = `/private/tmp/CoreSimulator/Devices/${udid}/data/Containers/Data/Application/${appId}`;
const cache = `${container}/Library/Caches`;
const journalPath = `${cache}/neryth-disposable-settings-diagnostics-v1.json`;
const journal = Buffer.from(JSON.stringify({ version: 1, events: [{ event: 'MOUNT' }, { event: 'LOCALE_PRESS' }] }));
const identity = { schemaVersion: 2, runNonce: nonce, deviceProfile: 'phone', udid, name, runtime, deviceType };
const inventory = { devices: { [runtime]: [{ udid, name, deviceTypeIdentifier: deviceType, state: 'Booted', isAvailable: true }] } };
const directoryStat = (mode = 0o700) => ({ dev: 1, ino: 4, uid: process.getuid?.() ?? 501, mode, nlink: 2, size: 0, isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false });
const fileStat = (overrides = {}) => ({ dev: 1, ino: 9, uid: process.getuid?.() ?? 501, mode: 0o100600, nlink: 1, size: journal.length, isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false, ...overrides });

function fixture(options = {}) {
  const calls = [];
  const fd = 71;
  const fileBytes = options.bytes ?? journal;
  const identityBytes = Buffer.from(JSON.stringify(identity));
  let openedPath;
  let fileFstatCount = 0;
  const physicalPrefixes = ['/private', '/private/tmp', '/private/tmp/CoreSimulator', '/private/tmp/CoreSimulator/Devices',
    `/private/tmp/CoreSimulator/Devices/${udid}`, `${container.slice(0, container.lastIndexOf('/'))}`,
    container, `${container}/Library`, cache];
  const fsImpl = {
    constants: fs.constants,
    lstatSync(target) {
      calls.push(['lstat', target]);
      if (options.symlinkPath === target) return { ...directoryStat(), isSymbolicLink: () => true };
      if (target === runRoot || target === `${runRoot}/native`) return directoryStat();
      if (target === `${runRoot}/native/simulator.json`) return fileStat({ mode: 0o100600, size: identityBytes.length });
      if (target === journalPath) return fileStat({ mode: 0o100644, ...(options.journalStat ?? {}), size: options.reportedSize ?? fileBytes.length });
      if (target === cache && options.cacheStat) return { ...directoryStat(), ...options.cacheStat };
      if (physicalPrefixes.includes(target) || target === `/private/tmp/CoreSimulator/Devices/${udid}/data`
          || target.startsWith(`/private/tmp/CoreSimulator/Devices/${udid}/data/`)) return directoryStat();
      throw new Error('missing');
    },
    realpathSync(target) { return options.realPath?.(target) ?? target; },
    openSync(target, flags) { calls.push(['open', target, flags]); if (options.openError) throw options.openError; openedPath = target; return fd; },
    fstatSync() {
      if (openedPath === journalPath) {
        fileFstatCount++;
        if (options.fdRace && fileFstatCount > 1) return fileStat({ size: fileBytes.length, ino: 10, mode: 0o100644 });
      }
      return options.fdStat ?? fileStat({ size: openedPath === journalPath ? fileBytes.length : identityBytes.length, mode: openedPath === journalPath ? 0o100644 : 0o100600 });
    },
    readSync(_fd, output, _offset, _length, position) {
      if (options.readError && openedPath === journalPath) throw options.readError;
      const source = openedPath === journalPath ? fileBytes : identityBytes;
      return source.copy(output, 0, position ?? 0, Math.min(source.length, output.length));
    },
    closeSync(value) { calls.push(['close', value]); },
  };
  const spawn = (_command, args, config) => {
    calls.push(['spawn', _command, [...args], config]);
    if (args[1] === 'list') return { status: 0, signal: null, error: null, stdout: Buffer.from(JSON.stringify(options.inventory ?? inventory)) };
    if (args[1] === 'get_app_container') return {
      status: options.containerStatus ?? 0, signal: null, error: null,
      stdout: Buffer.from(options.containerOutput ?? `${container}\n`),
    };
    throw new Error('unexpected command');
  };
  return { io: fsImpl, spawn, calls, run: () => captureIosSettingsState(runRoot, nonce, { io: fsImpl, spawn }) };
}

test('projects only the exact bounded fixed-event journal schema', () => {
  assert.deepEqual(projectSettingsJournal(journal), ['MOUNT', 'LOCALE_PRESS']);
  for (const bytes of [
    Buffer.from('{"version":1,"events":[{"event":"MOUNT","payload":"private"}]}'),
    Buffer.from('{"version":1,"events":[],"private":"payload"}'),
    Buffer.from(JSON.stringify({ version: 1, events: Array.from({ length: 33 }, () => ({ event: 'MOUNT' })) })),
  ]) assert.throws(() => projectSettingsJournal(bytes));
});

test('accepts logout enums and rejects private extras with the closed schema', () => {
  const events = ['LOGOUT_PRESS_IN', 'LOGOUT_PRESS', 'LOGOUT_INVOKED', 'LOGOUT_RESOLVED', 'LOGOUT_REJECTED'];
  assert.deepEqual(projectSettingsJournal(Buffer.from(JSON.stringify({ version: 1, events: events.map((event) => ({ event })) }))), events);
  assert.throws(() => projectSettingsJournal(Buffer.from(JSON.stringify({ version: 1, events: [{ event: 'LOGOUT_REJECTED', error: 'private' }] }))));
});

test('successful account flow captures fixed logout events before another actor remounts settings', () => {
  const runner = fs.readFileSync(new URL('./run-ios-simulator.sh', import.meta.url), 'utf8');
  const account = runner.indexOf("run_maestro account 04-account-read-only-privacy.yaml");
  const capture = runner.indexOf('node "$script_dir/ios-settings-state.mjs"', account);
  const nextActor = runner.indexOf('run_maestro multi-work', account);
  assert.ok(account >= 0 && capture > account && nextActor > capture);
  assert.match(runner.slice(capture, nextActor), /maestro-account\.raw\.log/u);
});

test('full collector validates inventory then captures exact owned settings state without Maestro', () => {
  const f = fixture();
  assert.deepEqual(f.run(), { schemaVersion: 1, event: 'ios_settings_state', status: 'CAPTURED', events: ['MOUNT', 'LOCALE_PRESS'] }, JSON.stringify(f.calls));
  const commands = f.calls.filter((call) => call[0] === 'spawn');
  assert.deepEqual(commands.map((call) => [call[1], ...call[2]]), [
    ['xcrun', 'simctl', 'list', 'devices', '-j'], ['xcrun', 'simctl', 'get_app_container', udid, 'com.neryth.cmms', 'data'],
  ]);
  assert.ok(commands.every((call) => call[3].timeout === 15000));
  assert.deepEqual(commands.map((call) => call[3].maxBuffer), [1024 * 1024, 4096]);
  const journalOpen = f.calls.find((call) => call[0] === 'open' && call[1] === journalPath);
  assert.ok((journalOpen[2] & fs.constants.O_NOFOLLOW) !== 0);
  assert.ok((journalOpen[2] & fs.constants.O_NONBLOCK) !== 0);
  assert.deepEqual(f.calls.filter((call) => call[0] === 'close'), [['close', 71], ['close', 71]]);
});

test('rejects foreign live simulator identity before container lookup', () => {
  const f = fixture({ inventory: { devices: { [runtime]: [{ ...inventory.devices[runtime][0], state: 'Shutdown' }] } } });
  assert.equal(f.run().status, 'UNAVAILABLE');
  assert.deepEqual(f.calls.filter((call) => call[0] === 'spawn').map((call) => call[2]), [['simctl', 'list', 'devices', '-j']]);
});

test('rejects malformed/noncanonical container paths and nonzero tool output before journal access', () => {
  for (const options of [
    { containerOutput: '/tmp/foreign/path\n' },
    { containerOutput: `${container}/../other\n` },
    { containerStatus: 1, containerOutput: `${container}\n` },
  ]) {
    const f = fixture(options);
    assert.equal(f.run().status, 'UNAVAILABLE');
    assert.equal(f.calls.some((call) => call[0] === 'open' && call[1] === journalPath), false);
  }
});

test('rejects symlink parents and hard-linked journal before opening its descriptor', () => {
  for (const options of [
    { symlinkPath: `${container}/Library` },
    { journalStat: { nlink: 2 } },
  ]) {
    const f = fixture(options);
    assert.equal(f.run().status, 'UNAVAILABLE');
    assert.equal(f.calls.some((call) => call[0] === 'open' && call[1] === journalPath), false);
  }
});

test('rejects a foreign-owned or writable cache parent before opening journal bytes', () => {
  for (const cacheStat of [
    { uid: (process.getuid?.() ?? 1) + 1 },
    { mode: 0o100777 },
  ]) {
    const f = fixture({ cacheStat });
    assert.equal(f.run().status, 'UNAVAILABLE');
    assert.equal(f.calls.some((call) => call[0] === 'open' && call[1] === journalPath), false);
  }
});

test('rejects fd identity races, oversize journals, and descriptor read failures without leaking payloads', () => {
  for (const options of [
    { fdRace: true },
    { reportedSize: 8193 },
    { readError: new Error('PRIVATE_PAYLOAD') },
  ]) {
    const f = fixture(options);
    const output = f.run();
    assert.deepEqual(output, { schemaVersion: 1, event: 'ios_settings_state', status: 'UNAVAILABLE', events: [] });
    assert.equal(JSON.stringify(output).includes('PRIVATE_PAYLOAD'), false);
    assert.equal(f.calls.filter((call) => call[0] === 'close').length, options.reportedSize ? 1 : 2);
  }
});
