#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readHermesRuntimeConfig } from './hermes-runtime-config.mjs';

const fail = (code) => { throw new Error(code); };
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const errors = new Set(['PACKAGED_CONFIG_INPUT_INVALID', 'PACKAGED_CONFIG_REPRESENTATION_UNSUPPORTED',
  'PACKAGED_API_ORIGIN_MISMATCH', 'PACKAGED_ATTACHMENT_ORIGIN_MISMATCH', 'PACKAGED_CONFIG_AMBIGUOUS']);

function read(file, maximum) {
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink()) fail('PACKAGED_CONFIG_INPUT_INVALID');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino
        || stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0
        || stat.size === 0 || stat.size > maximum) fail('PACKAGED_CONFIG_INPUT_INVALID');
    return fs.readFileSync(fd);
  } finally { fs.closeSync(fd); }
}

export function verifyEmbeddedConfig({ bundle, config, manifest, nonce, platform }) {
  if (!/^[0-9a-f]{32,64}$/.test(nonce ?? '') || !['android', 'ios'].includes(platform)) fail('PACKAGED_CONFIG_INPUT_INVALID');
  const configBytes = read(config, 64 * 1024);
  const manifestBytes = read(manifest, 1024 * 1024);
  const expected = JSON.parse(configBytes);
  const fixture = JSON.parse(manifestBytes);
  const nativePlatform = platform === 'android' ? 'ANDROID_EMULATOR' : 'IOS_SIMULATOR';
  if (!expected || expected.schemaVersion !== 1 || expected.runNonce !== nonce
      || !fixture || fixture.schemaVersion !== 2 || fixture.runNonce !== nonce
      || expected.nativePlatform !== nativePlatform || fixture.nativePlatform !== nativePlatform
      || !Number.isInteger(expected.gatewayPort) || expected.gatewayPort < 1024 || expected.gatewayPort > 65535
      || expected.apiOrigin !== `https://127.0.0.1:${expected.gatewayPort}/`
      || typeof expected.uploadHostname !== 'string'
      || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+local$/.test(expected.uploadHostname)
      || expected.uploadHostname.length > 253
      || fixture.uploadHostname !== expected.uploadHostname
      || fixture.uploadOrigin !== `https://${expected.uploadHostname}:${expected.gatewayPort}/`) fail('PACKAGED_CONFIG_INPUT_INVALID');
  const bytes = read(bundle, 64 * 1024 * 1024);
  const embedded = readHermesRuntimeConfig(bytes);
  // Compare the actual factory/Expo-env binding before inventory ambiguity so
  // the retained stale package produces the specific origin mismatch result.
  if (embedded.apiOrigin !== expected.apiOrigin) fail('PACKAGED_API_ORIGIN_MISMATCH');
  if (embedded.attachmentOrigin !== fixture.uploadOrigin) fail('PACKAGED_ATTACHMENT_ORIGIN_MISMATCH');
  const apis = embedded.strings.filter((value) => /^https:\/\/127\.0\.0\.1:\d+\/$/.test(value));
  const uploads = embedded.strings.filter((value) => /^https:\/\/[^/]+\.local:\d+\/$/.test(value));
  if (apis.length !== 1 || apis[0] !== expected.apiOrigin
      || uploads.length !== 1 || uploads[0] !== fixture.uploadOrigin) fail('PACKAGED_CONFIG_AMBIGUOUS');
  return { status: 'VERIFIED', format: embedded.format,
    bundleSha256: hash(bytes), configSha256: hash(configBytes), manifestSha256: hash(manifestBytes) };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const args = process.argv.slice(2);
    const input = {};
    for (let index = 0; index < args.length; index += 2) {
      const key = args[index]?.slice(2);
      if (!args[index]?.startsWith('--') || !['bundle', 'config', 'manifest', 'nonce', 'platform'].includes(key)
          || !args[index + 1] || Object.hasOwn(input, key)) fail('PACKAGED_CONFIG_INPUT_INVALID');
      input[key] = args[index + 1];
    }
    if (Object.keys(input).length !== 5) fail('PACKAGED_CONFIG_INPUT_INVALID');
    process.stdout.write(`${JSON.stringify(verifyEmbeddedConfig(input))}\n`);
  } catch (error) {
    // Never expose parser/native paths, environment values, fixture identities,
    // credentials, bundle contents or arbitrary exception text.
    process.stderr.write(`${errors.has(error.message) ? error.message : 'PACKAGED_CONFIG_INPUT_INVALID'}\n`);
    process.exitCode = 1;
  }
}
