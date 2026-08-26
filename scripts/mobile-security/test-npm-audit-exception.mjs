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
const provenance = JSON.parse(readFileSync(resolve(root, 'mobile/vendor/image-size/PROVENANCE.json'), 'utf8'));
const auditResult = spawnSync('npm', ['--prefix', 'mobile', 'audit', '--json'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
assert.equal(auditResult.status, 0, auditResult.stderr);
const audit = JSON.parse(auditResult.stdout);

test('clean audit and exact vendored image-size chain are accepted without an exception', () => {
  const result = validateAuditRemediation({ policy, packageManifest, lockRaw, lock, provenance, audit });
  assert.equal(result.remediationId, 'NERYTH-MOB-DEP-001-REMEDIATED');
  assert.equal(result.auditFindings, 0);
});

test('advisory, exception, lock, override, and patched-tree drift each fail closed', () => {
  const injectedAudit = globalThis.structuredClone(audit);
  injectedAudit.vulnerabilities['unreviewed-high'] = { name: 'unreviewed-high', severity: 'high', via: [] };
  injectedAudit.metadata.vulnerabilities.high = 1;
  injectedAudit.metadata.vulnerabilities.total = 1;
  assert.throws(() => validateAuditRemediation({ policy, packageManifest, lockRaw, lock, provenance, audit: injectedAudit }), /audit must be completely clean/u);
  assert.throws(() => validateAuditRemediation({ policy: { ...policy, exceptions: ['GHSA-0000-0000-0000'] }, packageManifest, lockRaw, lock, provenance, audit }), /zero audit exceptions/u);
  assert.throws(() => validateAuditRemediation({ policy, packageManifest, lockRaw: Buffer.concat([lockRaw, Buffer.from('\n')]), lock, provenance, audit }), /lock digest drifted/u);
  assert.throws(() => validateAuditRemediation({ policy, packageManifest: { ...packageManifest, overrides: { ...packageManifest.overrides, 'image-size': '1.2.1' } }, lockRaw, lock, provenance, audit }), /vendored dependency override/u);
  assert.throws(() => validateAuditRemediation({ policy, packageManifest, lockRaw, lock, provenance: { ...provenance, securityPatch: { ...provenance.securityPatch, patchedTreeSha256: '0'.repeat(64) } }, audit }), /patched tree digest drifted/u);
});

test('Expo Metro remains parser-free while React Native Metro stays bound to the vendored parser', () => {
  const expoMetroDrift = globalThis.structuredClone(lock);
  expoMetroDrift.packages['node_modules/@expo/metro/node_modules/metro'].dependencies['image-size'] = '1.2.1';
  assert.throws(
    () => validateAuditRemediation({ policy, packageManifest, lockRaw, lock: expoMetroDrift, provenance, audit }),
    /Expo Metro must not reintroduce the image-size parser/u,
  );

  const reactNativeMetroDrift = globalThis.structuredClone(lock);
  reactNativeMetroDrift.packages['node_modules/metro'].dependencies['image-size'] = '1.2.1';
  assert.throws(
    () => validateAuditRemediation({ policy, packageManifest, lockRaw, lock: reactNativeMetroDrift, provenance, audit }),
    /React Native Metro image-size compatibility edge drifted/u,
  );
});
