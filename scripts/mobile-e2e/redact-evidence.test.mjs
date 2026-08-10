import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { redactEvidence, redactEvidenceFile, validateRedactedEvidence } from './redact-evidence.mjs';

test('structured redactor removes headers, JSON, query, Prisma and multiline credentials', () => {
  const secret = 'ExactSecretAa1!_0123456789';
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJtb2JpbGUtdGVzdCJ9.abcdefghijklmnopqrstuvwxyz0123456789ABCDE';
  const input = [
    `Authorization: Bearer ${jwt}`,
    `{"password" : "${secret}", "accessToken":"${jwt}"}`,
    `Prisma error data: { refresh_token = '${secret}' }`,
    `https://neryth.local/upload?cap=${encodeURIComponent(secret)}&expires=1`,
    `secret:\n  "${secret}"`,
    `Bearer ${jwt}`,
    'Authorization: Bearer= aaa.bbb.ccc',
    'password":"SecretAa1!',
    'accessToken":"aaa.bbb.ccc"',
    'PrismaClientKnownRequestError metadata={"refreshToken":"aaa.bbb.ccc"}',
    'https://neryth.local/upload?signature=aaa.bbb.ccc&token=SecretAa1!',
    `/private/tmp/neryth-mobile-e2e.${'a'.repeat(32)}/storage`,
    'backend/src/__tests__/integration/mobile-push-revocation.postgres.test.ts',
  ].join('\n');
  const output = redactEvidence(input, [secret, 'aaa.bbb.ccc', 'SecretAa1!']);
  validateRedactedEvidence(output, [secret, 'aaa.bbb.ccc', 'SecretAa1!']);
  assert.doesNotMatch(output, new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(output, /eyJhbGci/);
  assert.doesNotMatch(output, /aaa\.bbb\.ccc|SecretAa1!/);
  assert.match(output, new RegExp(`${'a'.repeat(32)}/storage`));
  assert.doesNotMatch(output, /mobile-push-revocation\.postgres\.test\.ts/);
  assert.match(output, /REDACTED/);
});

test('redaction preserves hash-bound mobile and shared source inventory identifiers', () => {
  const identity = {
    commit: 'a'.repeat(40),
    files: [
      { path: 'mobile/scripts/verify-e2e-release-boundary.cjs', sha256: 'b'.repeat(64) },
      { path: 'mobile/src/app/(tabs)/index.tsx', sha256: 'c'.repeat(64) },
      { path: 'shared/types/mobile/contracts.ts', sha256: 'd'.repeat(64) },
    ],
    tree: 'e'.repeat(40),
  };
  const canonical = (value) => JSON.stringify(value, (_key, nested) => {
    if (!nested || Array.isArray(nested) || typeof nested !== 'object') return nested;
    return Object.fromEntries(Object.entries(nested).sort(([left], [right]) => left.localeCompare(right)));
  });
  const sourceSha256 = crypto.createHash('sha256').update(canonical(identity)).digest('hex');
  const input = JSON.stringify({ ...identity, sourceSha256 });
  const output = redactEvidence(input, [], new Set(identity.files.map((file) => file.path)));
  assert.equal(output, input);
  assert.doesNotMatch(output, /REDACTED/);
  const { sourceSha256: observedHash, ...observedIdentity } = JSON.parse(output);
  assert.equal(crypto.createHash('sha256').update(canonical(observedIdentity)).digest('hex'), observedHash);
});

test('redaction does not trust arbitrary path-shaped high entropy outside an inventory path field', () => {
  const secretPath = `mobile/${'AbCdEf0123456789'.repeat(4)}/credential`;
  const legitimatePath = 'mobile/scripts/verify-e2e-release-boundary.cjs';
  const output = redactEvidence(JSON.stringify({
    path: legitimatePath,
    diagnostic: secretPath,
  }), [], new Set([legitimatePath]));
  validateRedactedEvidence(output, [], new Set([legitimatePath]));
  assert.match(output, new RegExp(legitimatePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(output, new RegExp(secretPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(output, /REDACTED_HIGH_ENTROPY/);
});

test('redaction preserves only schema-labelled hex identities and rejects unknown hex secrets', () => {
  const unknown = crypto.randomBytes(32).toString('hex');
  const commit = crypto.randomBytes(20).toString('hex');
  const digest = crypto.randomBytes(32).toString('hex');
  const output = redactEvidence([
    unknown,
    JSON.stringify({ diagnostic: unknown, commit, sourceSha256: digest, pgImage: `postgres@sha256:${digest}` }),
  ].join('\n'));
  validateRedactedEvidence(output);
  assert.doesNotMatch(output, new RegExp(unknown, 'g'));
  assert.match(output, new RegExp(`"commit":"${commit}"`));
  assert.match(output, new RegExp(`"sourceSha256":"${digest}"`));
  assert.match(output, new RegExp(`"pgImage":"postgres@sha256:${digest}"`));
  assert.throws(() => validateRedactedEvidence(`unknown=${unknown}`), /High-entropy/);
});

test('file redaction preserves only paths bound by a valid source inventory self-hash', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-redactor-inventory-'));
  try {
    const identity = {
      commit: 'a'.repeat(40),
      tree: 'b'.repeat(40),
      pgImage: 'postgres@sha256:' + 'c'.repeat(64),
      redisImage: 'redis@sha256:' + 'd'.repeat(64),
      files: [{ path: 'mobile/scripts/verify-e2e-release-boundary.cjs', bytes: 10, mode: '644', sha256: 'e'.repeat(64) }],
    };
    const canonical = (value) => {
      if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
      if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
      return JSON.stringify(value);
    };
    const inventory = {
      schemaVersion: 1,
      ...identity,
      sourceSha256: crypto.createHash('sha256').update(canonical(identity)).digest('hex'),
    };
    const input = path.join(root, 'source-inventory.json');
    const output = path.join(root, 'redacted.json');
    fs.writeFileSync(input, JSON.stringify(inventory), { mode: 0o600 });
    redactEvidenceFile(input, output);
    assert.deepEqual(JSON.parse(fs.readFileSync(output, 'utf8')), inventory);

    const invalidInput = path.join(root, 'not-source-inventory.json');
    const invalidOutput = path.join(root, 'invalid-redacted.json');
    fs.writeFileSync(invalidInput, JSON.stringify(inventory), { mode: 0o600 });
    redactEvidenceFile(invalidInput, invalidOutput);
    assert.match(fs.readFileSync(invalidOutput, 'utf8'), /REDACTED_HIGH_ENTROPY/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('file redaction fails closed on oversized input and never leaves an output', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-redactor-'));
  try {
    const input = path.join(root, 'large.log');
    const output = path.join(root, 'redacted.log');
    fs.writeFileSync(input, Buffer.alloc((8 * 1024 * 1024) + 1, 65), { mode: 0o600 });
    assert.throws(() => redactEvidenceFile(input, output), /bounded size/);
    assert.equal(fs.existsSync(output), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
