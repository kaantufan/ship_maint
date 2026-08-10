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
  assert.match(output, /backend\/src\/__tests__\/integration\/mobile-push-revocation\.postgres\.test\.ts/);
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
  const output = redactEvidence(input);
  assert.equal(output, input);
  assert.doesNotMatch(output, /REDACTED/);
  const { sourceSha256: observedHash, ...observedIdentity } = JSON.parse(output);
  assert.equal(crypto.createHash('sha256').update(canonical(observedIdentity)).digest('hex'), observedHash);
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
