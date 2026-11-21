const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const root = resolve(__dirname, '../../..');
const policy = JSON.parse(readFileSync(resolve(root, 'docs/mobile-v1/security/dependency-exceptions.json'), 'utf8'));
const packageManifest = JSON.parse(readFileSync(resolve(root, 'mobile/package.json'), 'utf8'));
const lockRaw = readFileSync(resolve(root, 'mobile/package-lock.json'));
const lock = JSON.parse(lockRaw.toString('utf8'));
const validatorModule = import(pathToFileURL(resolve(root, 'scripts/mobile-security/validate-npm-audit-exception.mjs')).href);

// Deterministic provenance unit input only. The production CLI and integration
// test still run actual npm audit and require every severity count to be zero.
const syntheticCleanAudit = {
  vulnerabilities: {},
  metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 } },
};
async function validate(overrides = {}) {
  const { validateAuditRemediation } = await validatorModule;
  return validateAuditRemediation({ policy, packageManifest, lockRaw, lock, audit: syntheticCleanAudit, ...overrides });
}

test('approved Expo 57.0.31 provenance accepts a synthetic zero-finding audit without an exception', async () => {
  assert.equal(packageManifest.dependencies.expo, '~57.0.31');
  assert.equal(lock.packages['node_modules/expo'].version, '57.0.31');
  assert.deepEqual(policy.exceptions.map(exception => exception.id), ['NERYTH-MOB-DEP-002-DEEPMERGE-NO-FIX', 'NERYTH-MOB-DEP-003-GLOB-ABORT-NO-IN-MAJOR-FIX', 'NERYTH-MOB-DEP-004-MINIMATCH-GLOBPARTS-NO-IN-MAJOR-FIX']);
  const result = await validate();
  assert.equal(result.lockDigest, createHash('sha256').update(lockRaw).digest('hex'));
  assert.equal(result.remediationId, 'NERYTH-MOB-DEP-001-REMEDIATED');
});

for (const version of ['57.0.30', '57.0.32']) {
  test(`rejects resolved Expo ${version} even when the altered lock digest is correctly re-pinned`, async () => {
    const alteredLock = structuredClone(lock);
    alteredLock.packages['node_modules/expo'].version = version;
    const alteredRaw = Buffer.from(JSON.stringify(alteredLock));
    const alteredPolicy = structuredClone(policy);
    alteredPolicy.remediation.mobileLockSha256 = createHash('sha256').update(alteredRaw).digest('hex');
    alteredPolicy.remediation.resolvedChain.find(entry => entry.path === 'node_modules/expo').version = version;
    await assert.rejects(() => validate({ policy: alteredPolicy, lock: alteredLock, lockRaw: alteredRaw }),
      /mobile lock resolved node_modules\/expo .* expected 57\.0\.31/u);
  });
}

test('rejects stale policy-chain metadata and whitespace-only lock changes', async () => {
  const stalePolicy = structuredClone(policy);
  stalePolicy.remediation.resolvedChain.find(entry => entry.path === 'node_modules/expo').version = '57.0.30';
  await assert.rejects(() => validate({ policy: stalePolicy }), /chain record drifted/u);
  await assert.rejects(() => validate({ lockRaw: Buffer.concat([lockRaw, Buffer.from('\n')]) }), /lock digest drifted/u);
});

test('rejects a reintroduced pre-11.1.1 uuid copy or a dropped uuid override', async () => {
  for (const uuidPath of ['node_modules/uuid', 'node_modules/xcode/node_modules/uuid']) {
    const alteredLock = structuredClone(lock);
    alteredLock.packages[uuidPath] = { version: '7.0.3' };
    const alteredRaw = Buffer.from(JSON.stringify(alteredLock));
    const alteredPolicy = structuredClone(policy);
    alteredPolicy.remediation.mobileLockSha256 = createHash('sha256').update(alteredRaw).digest('hex');
    await assert.rejects(() => validate({ policy: alteredPolicy, lock: alteredLock, lockRaw: alteredRaw }),
      /uuid override must resolve exactly 11\.1\.1/u);
  }
  const { uuid: _uuid, ...overrides } = packageManifest.overrides;
  await assert.rejects(() => validate({ packageManifest: { ...packageManifest, overrides } }),
    /uuid override must remain pinned to 11\.1\.1/u);
});

test('correct Expo provenance cannot accept a high finding or an unapproved audit exception', async () => {
  const highAudit = structuredClone(syntheticCleanAudit);
  highAudit.vulnerabilities['unreviewed-high'] = { name: 'unreviewed-high', severity: 'high', via: [] };
  highAudit.metadata.vulnerabilities.high = 1;
  highAudit.metadata.vulnerabilities.total = 1;
  await assert.rejects(() => validate({ audit: highAudit }), /unreviewed-high is not covered/u);
  await assert.rejects(() => validate({ policy: { ...policy, exceptions: ['unreviewed-high'] } }), /only the approved audit exceptions/u);
});
