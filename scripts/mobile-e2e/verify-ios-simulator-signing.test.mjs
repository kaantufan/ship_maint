import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { simulatorEntitlementSection, verifySimulatorApplicationIdentifier,
  verifyAdHocSignatureInfo, verifyIosSimulatorSigning } from './verify-ios-simulator-signing.mjs';
import { redactEvidence } from './redact-evidence.mjs';

const id = 'com.neryth.cmms';
const xml = (value = `Z9Y8X7W6V5.${id}`) => Buffer.from(`<?xml version="1.0"?><plist version="1.0"><dict><key>application-identifier</key><string>${value}</string></dict></plist>`);
function fixture(sections = 1) {
  const header = Buffer.alloc(32);
  const commands = Buffer.alloc(24 + 72 + 80 * sections);
  const fileSize = 32 + commands.length + xml().length;
  header.writeUInt32LE(0xfeedfacf); header.writeUInt32LE(0x0100000c, 4);
  header.writeUInt32LE(2, 12); header.writeUInt32LE(2, 16); header.writeUInt32LE(commands.length, 20);
  commands.writeUInt32LE(0x32); commands.writeUInt32LE(24, 4); commands.writeUInt32LE(7, 8);
  commands.writeUInt32LE(0x19, 24); commands.writeUInt32LE(72 + 80 * sections, 28);
  commands.write('__TEXT', 32); commands.writeBigUInt64LE(BigInt(fileSize), 72);
  commands.writeBigUInt64LE(BigInt(fileSize), 56);
  commands.writeUInt32LE(sections, 88);
  for (let index = 0; index < sections; index += 1) {
    const start = 96 + index * 80;
    commands.write('__entitlements', start); commands.write('__TEXT', start + 16);
    commands.writeBigUInt64LE(BigInt(32 + commands.length), start + 32);
    commands.writeBigUInt64LE(BigInt(xml().length), start + 40);
    commands.writeUInt32LE(32 + commands.length, start + 48);
  }
  return { header, commands, fileSize, read: () => simulatorEntitlementSection(header, commands, fileSize) };
}

test('thin simulator Mach-O reads the actual bounded TEXT entitlement section', () => {
  const value = fixture();
  assert.deepEqual(value.read(), { offset: 32 + value.commands.length, length: xml().length });
  value.header.writeUInt32LE(0x01000007, 4);
  assert.doesNotThrow(value.read);
});

test('unsupported headers, load commands and section ranges fail closed', () => {
  for (const mutate of [
    (v) => v.header.writeUInt32LE(0xcafebabe),
    (v) => v.header.writeUInt32LE(12, 4),
    (v) => v.header.writeUInt32LE(6, 12),
    (v) => v.header.writeUInt32LE(513, 16),
    (v) => v.header.writeUInt32LE(0xffffffff, 20),
    (v) => v.commands.writeUInt32LE(0, 4),
    (v) => v.commands.writeUInt32LE(0xfffffff8, 4),
    (v) => v.commands.writeUInt32LE(129, 88),
    (v) => v.commands.writeBigUInt64LE(65537n, 136),
    (v) => v.commands.writeBigUInt64LE(0xffffffffffffffffn, 136),
    (v) => v.commands.writeUInt32LE(0, 144),
    (v) => v.commands.writeUInt32LE(0xffffffff, 144),
    (v) => v.commands.writeUInt32LE(1, 160),
    (v) => v.commands.writeBigUInt64LE(0n, 128),
    (v) => v.commands.write('__DATA', 32),
  ]) {
    const value = fixture(); mutate(value);
    assert.throws(value.read, /IOS_SIMULATOR_MACHO_UNSUPPORTED/);
  }
  assert.throws(fixture(2).read, /IOS_SIMULATOR_MACHO_UNSUPPORTED/);
  const value = fixture();
  assert.throws(() => simulatorEntitlementSection(value.header.subarray(0, 31), value.commands, value.fileSize));
  assert.throws(() => simulatorEntitlementSection(value.header, value.commands.subarray(0, -1), value.fileSize));
});

test('device, macOS, absent platform and absent entitlement section are rejected', () => {
  for (const platform of [0, 1, 2, 6]) {
    const value = fixture(); value.commands.writeUInt32LE(platform, 8);
    assert.throws(value.read, /IOS_SIMULATOR_PLATFORM_INVALID/);
  }
  const absentPlatform = fixture(); absentPlatform.commands.writeUInt32LE(0x24);
  assert.throws(absentPlatform.read, /IOS_SIMULATOR_PLATFORM_INVALID/);
  const mixed = fixture();
  const legacy = Buffer.alloc(16); legacy.writeUInt32LE(0x25); legacy.writeUInt32LE(16, 4);
  // Prepend the legacy platform command so rejection cannot be attributed to
  // the entitlement's shifted file offset or any later range check.
  mixed.commands = Buffer.concat([legacy, mixed.commands]);
  mixed.header.writeUInt32LE(3, 16); mixed.header.writeUInt32LE(mixed.commands.length, 20);
  assert.throws(() => simulatorEntitlementSection(mixed.header, mixed.commands, mixed.fileSize + 16),
    /IOS_SIMULATOR_PLATFORM_INVALID/);
  const missing = fixture(); missing.commands.fill(0, 96, 112); missing.commands.write('__cstring', 96);
  assert.throws(missing.read, /IOS_SIMULATOR_ENTITLEMENTS_MISSING/);
  const nonAscii = fixture(); nonAscii.commands[96] |= 0x80;
  assert.throws(nonAscii.read, /IOS_SIMULATOR_ENTITLEMENTS_MISSING/);
});

test('actual plist parsing binds only the complete application ID without hardcoded prefix',
  { skip: process.platform !== 'darwin' ? 'macOS plutil is required for this platform-tool check' : false }, () => {
  assert.doesNotThrow(() => verifySimulatorApplicationIdentifier(xml(), id));
  assert.doesNotThrow(() => verifySimulatorApplicationIdentifier(xml(`A1B2C3D4E5.${id}`), id));
  for (const value of [`Z9Y8X7W6V5.com.wrong.app`, id, `Z9Y8X7W6V5.${id}.extra`, `Z9Y8X7W6V5.*`]) {
    assert.throws(() => verifySimulatorApplicationIdentifier(xml(value), id), /IOS_SIMULATOR_APPLICATION_ID_MISMATCH/);
  }
  for (const bytes of [Buffer.alloc(0), Buffer.from('malformed'),
    Buffer.from('<?xml version="1.0"?><plist><dict></dict></plist>'),
    Buffer.from(xml().toString().replace('</dict>', '<key>application-identifier</key><string>duplicate</string></dict>')),
    Buffer.from(xml().toString().replace('application-identifier', 'application&#45;identifier')),
  ]) assert.throws(() => verifySimulatorApplicationIdentifier(bytes, id), /IOS_SIMULATOR_ENTITLEMENTS_INVALID/);
  assert.throws(() => verifySimulatorApplicationIdentifier(Buffer.from(xml().toString().replace('</plist>', '')), id),
    /IOS_SIMULATOR_PLIST_INVALID/);
});

test('canonical redaction preserves the public simulator signing result', () => {
  const result = { status: 'VERIFIED', platform: 'IOS_SIMULATOR', signingMode: 'AD_HOC',
    embeddedApplicationIdentifier: 'MATCHED' };
  assert.deepEqual(JSON.parse(redactEvidence(JSON.stringify(result))), result);
});

test('signature metadata requires exact ad-hoc identity and no signing team', () => {
  const valid = `Identifier=${id}\nSignature=adhoc\nTeamIdentifier=not set\n`;
  assert.doesNotThrow(() => verifyAdHocSignatureInfo(valid, id));
  for (const text of ['', valid.replace('adhoc', 'Developer'), valid.replace(id, 'com.wrong.app'),
    valid.replace('not set', 'A1B2C3D4E5'), `${valid}Identifier=${id}\n`]) {
    assert.throws(() => verifyAdHocSignatureInfo(text, id), /IOS_SIMULATOR_ADHOC_SIGNATURE_REQUIRED/);
  }
});

test('unsafe app and plist symlinks and malformed CLI input fail without exposing input', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-simulator-signing-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, 'Probe.app'); fs.mkdirSync(app);
  const link = path.join(root, 'link.app'); fs.symlinkSync(app, link);
  assert.throws(() => verifyIosSimulatorSigning(link, id), /IOS_SIMULATOR_INPUT_INVALID/);
  const other = path.join(root, 'preserve.plist'); fs.writeFileSync(other, 'preserved');
  fs.symlinkSync(other, path.join(app, 'Info.plist'));
  assert.throws(() => verifyIosSimulatorSigning(app, id), /IOS_SIMULATOR_INPUT_INVALID/);
  assert.equal(fs.readFileSync(other, 'utf8'), 'preserved');
  const helper = path.join(path.dirname(fileURLToPath(import.meta.url)), 'verify-ios-simulator-signing.mjs');
  const result = spawnSync(process.execPath, [helper, 'PRIVATE\nTOKEN', id], { encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 1); assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'IOS_SIMULATOR_INPUT_INVALID\n');
});
