#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const MAX_BINARY = 512 * 1024 * 1024;
const MAX_COMMANDS = 1024 * 1024;
const MAX_PLIST = 65536;
const reject = (code) => { throw new Error(code); };
const malformed = () => reject('IOS_SIMULATOR_MACHO_UNSUPPORTED');

// Only pinned Xcode's thin, little-endian 64-bit simulator executable layout
// is supported. Universal, legacy-platform and unknown CPU formats fail closed.
export function simulatorEntitlementSection(header, commands, fileSize) {
  if (header.length !== 32 || header.readUInt32LE(0) !== 0xfeedfacf
      || ![0x0100000c, 0x01000007].includes(header.readUInt32LE(4))
      || header.readUInt32LE(12) !== 2 || fileSize < 32 || fileSize > MAX_BINARY) malformed();
  const count = header.readUInt32LE(16);
  const size = header.readUInt32LE(20);
  if (count < 1 || count > 512 || size > MAX_COMMANDS || size !== commands.length
      || 32 + size > fileSize) malformed();
  const name = (bytes) => bytes.toString('utf8').replace(/\0+$/, '');
  const safeNumber = (bytes, offset) => {
    const value = bytes.readBigUInt64LE(offset);
    if (value > BigInt(MAX_BINARY)) malformed();
    return Number(value);
  };
  let offset = 0;
  let platformCount = 0;
  let section;
  for (let index = 0; index < count; index += 1) {
    if (offset + 8 > commands.length) malformed();
    const command = commands.readUInt32LE(offset);
    const length = commands.readUInt32LE(offset + 4);
    if (length < 8 || length % 8 !== 0 || offset + length > commands.length) malformed();
    const bytes = commands.subarray(offset, offset + length);
    if (command === 0x32) { // LC_BUILD_VERSION / PLATFORM_IOSSIMULATOR
      if (length < 24 || length !== 24 + bytes.readUInt32LE(20) * 8) malformed();
      if (++platformCount !== 1 || bytes.readUInt32LE(8) !== 7) reject('IOS_SIMULATOR_PLATFORM_INVALID');
    } else if ([0x24, 0x25, 0x2f, 0x30].includes(command)) {
      reject('IOS_SIMULATOR_PLATFORM_INVALID');
    } else if (command === 0x19) { // LC_SEGMENT_64 and section_64
      if (length < 72) malformed();
      const sections = bytes.readUInt32LE(64);
      if (sections > 128 || length !== 72 + sections * 80) malformed();
      const segment = name(bytes.subarray(8, 24));
      const fileOffset = safeNumber(bytes, 40);
      const fileLength = safeNumber(bytes, 48);
      if (fileOffset + fileLength > fileSize) malformed();
      for (let item = 0; item < sections; item += 1) {
        const start = 72 + item * 80;
        if (name(bytes.subarray(start, start + 16)) !== '__entitlements') continue;
        if (section || segment !== '__TEXT'
            || name(bytes.subarray(start + 16, start + 32)) !== '__TEXT') malformed();
        const length = safeNumber(bytes, start + 40);
        const offset = bytes.readUInt32LE(start + 48);
        const address = bytes.readBigUInt64LE(start + 32);
        const segmentAddress = bytes.readBigUInt64LE(24);
        if (length < 1 || length > MAX_PLIST || offset < 32 + size
            || offset < fileOffset || offset + length > fileOffset + fileLength
            || offset + length > fileSize || bytes.readUInt32LE(start + 64) !== 0
            || address - segmentAddress !== BigInt(offset - fileOffset)
            || address + BigInt(length) > segmentAddress + bytes.readBigUInt64LE(32)) malformed();
        section = { offset, length };
      }
    }
    offset += length;
  }
  if (offset !== size) malformed();
  if (platformCount !== 1) reject('IOS_SIMULATOR_PLATFORM_INVALID');
  if (!section) reject('IOS_SIMULATOR_ENTITLEMENTS_MISSING');
  return section;
}

function tool(command, args, input, timeout = 5000) {
  const result = spawnSync(command, args, { input, encoding: 'utf8', timeout,
    maxBuffer: 1024 * 1024, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });
  if (result.error || result.status !== 0) reject('IOS_SIMULATOR_VERIFICATION_FAILED');
  return { stdout: result.stdout, stderr: result.stderr };
}

function readOwned(file, action) {
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink() || before.uid !== process.getuid()
      || (before.mode & 0o022) !== 0 || before.size > MAX_BINARY) reject('IOS_SIMULATOR_INPUT_INVALID');
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(descriptor);
    if (stat.dev !== before.dev || stat.ino !== before.ino || stat.size !== before.size) reject('IOS_SIMULATOR_INPUT_INVALID');
    const read = (offset, length) => {
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length)
          || offset < 0 || length < 0 || offset + length > stat.size) malformed();
      const bytes = Buffer.alloc(length);
      if (fs.readSync(descriptor, bytes, 0, length, offset) !== length) malformed();
      return bytes;
    };
    return action(read, stat.size);
  } finally {
    fs.closeSync(descriptor);
  }
}

function plist(bytes) {
  if (bytes.length < 1 || bytes.length > MAX_PLIST) reject('IOS_SIMULATOR_PLIST_INVALID');
  try { return JSON.parse(tool('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', '-'], bytes).stdout); }
  catch { reject('IOS_SIMULATOR_PLIST_INVALID'); }
}

export function verifySimulatorApplicationIdentifier(bytes, expectedBundleId) {
  const text = bytes.toString('utf8');
  // Accept Xcode XML only; encoded/duplicate keys and XML extension constructs
  // could give different readers different dictionary identities.
  if (!Buffer.from(text).equals(bytes) || !text.startsWith('<?xml') || /&|<!--|<!\[CDATA\[|<!ENTITY/.test(text)
      || (text.match(/<key>\s*application-identifier\s*<\/key>/g) ?? []).length !== 1) {
    reject('IOS_SIMULATOR_ENTITLEMENTS_INVALID');
  }
  const value = plist(bytes)?.['application-identifier'];
  if (typeof value !== 'string' || !/^[A-Z0-9]{10}\./.test(value)
      || value.slice(11) !== expectedBundleId) reject('IOS_SIMULATOR_APPLICATION_ID_MISMATCH');
}

export function verifyAdHocSignatureInfo(text, expectedBundleId) {
  for (const [key, expected] of [['Signature', 'adhoc'], ['Identifier', expectedBundleId], ['TeamIdentifier', 'not set']]) {
    const values = text.split(/\r?\n/).filter((line) => line.startsWith(`${key}=`));
    if (values.length !== 1 || values[0] !== `${key}=${expected}`) reject('IOS_SIMULATOR_ADHOC_SIGNATURE_REQUIRED');
  }
}

export function verifyIosSimulatorSigning(appPath, expectedBundleId) {
  if (process.platform !== 'darwin' || typeof appPath !== 'string'
      || !path.isAbsolute(appPath) || path.resolve(appPath) !== appPath
      // eslint-disable-next-line no-control-regex -- Reject ASCII control characters in application paths.
      || /[\x00-\x1f\x7f]/.test(appPath) || typeof expectedBundleId !== 'string'
      || expectedBundleId.length > 255 || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+){2,}$/.test(expectedBundleId)) {
    reject('IOS_SIMULATOR_INPUT_INVALID');
  }
  const app = fs.lstatSync(appPath);
  if (!app.isDirectory() || app.isSymbolicLink() || app.uid !== process.getuid()
      || (app.mode & 0o022) !== 0 || fs.realpathSync(appPath) !== appPath
      || fs.existsSync(path.join(appPath, 'embedded.mobileprovision'))) reject('IOS_SIMULATOR_INPUT_INVALID');
  const info = readOwned(path.join(appPath, 'Info.plist'), (read, size) => {
    if (size > MAX_PLIST) reject('IOS_SIMULATOR_PLIST_INVALID');
    return plist(read(0, size));
  });
  if (info.CFBundleIdentifier !== expectedBundleId || info.CFBundleSupportedPlatforms?.length !== 1
      || info.CFBundleSupportedPlatforms[0] !== 'iPhoneSimulator' || info.DTPlatformName !== 'iphonesimulator'
      || typeof info.CFBundleExecutable !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(info.CFBundleExecutable)) {
    reject('IOS_SIMULATOR_BUNDLE_METADATA_INVALID');
  }
  tool('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--all-architectures', appPath], undefined, 30000);
  const signature = tool('/usr/bin/codesign', ['--display', '--verbose=4', appPath]);
  verifyAdHocSignatureInfo(signature.stderr, expectedBundleId);
  readOwned(path.join(appPath, info.CFBundleExecutable), (read, size) => {
    const header = read(0, 32);
    const commandSize = header.readUInt32LE(20);
    if (commandSize > MAX_COMMANDS) malformed();
    const section = simulatorEntitlementSection(header, read(32, commandSize), size);
    verifySimulatorApplicationIdentifier(read(section.offset, section.length), expectedBundleId);
  });
  return { status: 'VERIFIED', platform: 'IOS_SIMULATOR', signingMode: 'AD_HOC', embeddedApplicationIdentifier: 'MATCHED' };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    if (process.argv.length !== 4) reject('IOS_SIMULATOR_INPUT_INVALID');
    process.stdout.write(`${JSON.stringify(verifyIosSimulatorSigning(...process.argv.slice(2)))}\n`);
  } catch (error) {
    process.stderr.write(`${/^IOS_SIMULATOR_[A-Z_]+$/.test(error.message) ? error.message : 'IOS_SIMULATOR_VERIFICATION_FAILED'}\n`);
    process.exitCode = 1;
  }
}
