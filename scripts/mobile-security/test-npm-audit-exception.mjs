#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { validateAuditRemediation } from './validate-npm-audit-exception.mjs';

const root = resolve(new URL('../..', import.meta.url).pathname);
const policy = JSON.parse(readFileSync(resolve(root, 'docs/mobile-v1/security/dependency-exceptions.json'), 'utf8'));
const packageManifest = JSON.parse(readFileSync(resolve(root, 'mobile/package.json'), 'utf8'));
const lockRaw = readFileSync(resolve(root, 'mobile/package-lock.json'));
const lock = JSON.parse(lockRaw.toString('utf8'));
const auditResult = spawnSync('npm', ['--prefix', 'mobile', 'audit', '--json'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
assert.equal(auditResult.status, 0, auditResult.stderr);
const audit = JSON.parse(auditResult.stdout);

test('clean audit and official registry image-size chain are accepted without an exception', () => {
  const result = validateAuditRemediation({ policy, packageManifest, lockRaw, lock, audit });
  assert.equal(result.remediationId, 'NERYTH-MOB-DEP-001-REMEDIATED');
  assert.equal(result.auditFindings, 0);
});

test('advisory, exception, lock, override, and registry-integrity drift each fail closed', () => {
  const injectedAudit = globalThis.structuredClone(audit);
  injectedAudit.vulnerabilities['unreviewed-high'] = { name: 'unreviewed-high', severity: 'high', via: [] };
  injectedAudit.metadata.vulnerabilities.high = 1;
  injectedAudit.metadata.vulnerabilities.total = 1;
  assert.throws(() => validateAuditRemediation({ policy, packageManifest, lockRaw, lock, audit: injectedAudit }), /audit must be completely clean/u);
  assert.throws(() => validateAuditRemediation({ policy: { ...policy, exceptions: ['GHSA-0000-0000-0000'] }, packageManifest, lockRaw, lock, audit }), /zero audit exceptions/u);
  assert.throws(() => validateAuditRemediation({ policy, packageManifest, lockRaw: Buffer.concat([lockRaw, Buffer.from('\n')]), lock, audit }), /lock digest drifted/u);
  assert.throws(() => validateAuditRemediation({ policy, packageManifest: { ...packageManifest, dependencies: { ...packageManifest.dependencies, 'image-size': '1.2.1' } }, lockRaw, lock, audit }), /official image-size 2.0.3/u);
  assert.throws(() => validateAuditRemediation({ policy: { ...policy, remediation: { ...policy.remediation, registryIntegrity: 'sha512-invalid' } }, packageManifest, lockRaw, lock, audit }), /registry integrity drifted/u);
});

test('Expo Metro remains parser-free while React Native Metro stays bound to the official parser', () => {
  const expoMetroDrift = globalThis.structuredClone(lock);
  expoMetroDrift.packages['node_modules/@expo/metro/node_modules/metro'].dependencies['image-size'] = '1.2.1';
  assert.throws(
    () => validateAuditRemediation({ policy, packageManifest, lockRaw, lock: expoMetroDrift, audit }),
    /Expo Metro must not reintroduce the image-size parser/u,
  );

  const reactNativeMetroDrift = globalThis.structuredClone(lock);
  reactNativeMetroDrift.packages['node_modules/metro'].dependencies['image-size'] = '2.0.3';
  assert.throws(
    () => validateAuditRemediation({ policy, packageManifest, lockRaw, lock: reactNativeMetroDrift, audit }),
    /React Native Metro image-size compatibility edge drifted/u,
  );
});

test('malformed audit and missing policy controls cannot masquerade as a clean result', () => {
  const validate = (overrides) => validateAuditRemediation({ policy, packageManifest, lockRaw, lock, audit, ...overrides });
  for (const malformed of [{}, { vulnerabilities: {}, metadata: { vulnerabilities: {} } },
    { ...audit, metadata: { ...audit.metadata, vulnerabilities: { ...audit.metadata.vulnerabilities, total: '0' } } }]) {
    assert.throws(() => validate({ audit: malformed }), /audit must be completely clean/u);
  }
  assert.throws(() => validate({ policy: { ...policy, unreviewed: true } }), /unknown fields/u);
  for (const key of ['advisories', 'requiredControls']) {
    assert.throws(() => validate({ policy: { ...policy, remediation: { ...policy.remediation, [key]: [] } } }), /list drifted/u);
  }
  const foreign = globalThis.structuredClone(lock);
  foreign.packages['node_modules/metro/node_modules/image-size'] = { version: '1.2.1' };
  assert.throws(() => validate({ lock: foreign }), /unreviewed image-size lock copy/u);
});
