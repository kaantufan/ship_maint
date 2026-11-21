#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { approvedAuditExceptions, validateAuditRemediation } from './validate-npm-audit-exception.mjs';

const root = resolve(new URL('../..', import.meta.url).pathname);
const policy = JSON.parse(readFileSync(resolve(root, 'docs/mobile-v1/security/dependency-exceptions.json'), 'utf8'));
const packageManifest = JSON.parse(readFileSync(resolve(root, 'mobile/package.json'), 'utf8'));
const lockRaw = readFileSync(resolve(root, 'mobile/package-lock.json'));
const lock = JSON.parse(lockRaw.toString('utf8'));
const auditResult = spawnSync('npm', ['--prefix', 'mobile', 'audit', '--json'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
assert.ok([0, 1].includes(auditResult.status), auditResult.stderr);
const audit = JSON.parse(auditResult.stdout);

const cleanAudit = { vulnerabilities: {}, metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 } } };
const [deepmerge, glob, minimatch] = approvedAuditExceptions;
const beforeExpiry = Date.parse('2026-11-15T00:00:00.000Z');
const approvedMessage = /only the approved audit exceptions/u;

test('live audit is accepted only through the approved exceptions', () => {
  const result = validateAuditRemediation({ policy, packageManifest, lockRaw, lock, audit, now: beforeExpiry });
  assert.equal(result.remediationId, 'NERYTH-MOB-DEP-001-REMEDIATED');
  assert.deepEqual(approvedAuditExceptions.map((exception) => exception.advisory),
    ['GHSA-gcqx-w48m-w2h4', 'GHSA-3g3m-2fjr-6pw4', 'GHSA-g3hv-75wg-m249']);
  for (const name of Object.keys(audit.vulnerabilities)) {
    assert.ok(approvedAuditExceptions.some((exception) => exception.findings.includes(name)), name);
  }
  assert.deepEqual(result.exceptionIds, result.auditFindings ? approvedAuditExceptions.map((exception) => exception.id) : []);
});

test('a clean audit still passes and reports no exception in use', () => {
  const result = validateAuditRemediation({ policy, packageManifest, lockRaw, lock, audit: cleanAudit, now: beforeExpiry });
  assert.equal(result.auditFindings, 0);
  assert.deepEqual(result.exceptionIds, []);
});

test('the exceptions fail closed on expiry, scope, advisory, severity, and lock drift', () => {
  const validate = (overrides) => validateAuditRemediation({ policy, packageManifest, lockRaw, lock, audit, now: beforeExpiry, ...overrides });
  assert.throws(() => validate({ now: Date.parse('2027-01-06T00:00:00.000Z') }), /GLOB-ABORT-NO-IN-MAJOR-FIX expired on 2027-01-05/u);
  assert.throws(() => validate({ now: Date.parse('2027-02-01T00:00:00.000Z') }), /expired on 2027-01-31/u);
  assert.throws(() => validate({ policy: { ...policy, exceptions: [{ ...deepmerge, expires: '2099-01-01' }, glob, minimatch] } }), approvedMessage);
  assert.throws(() => validate({ policy: { ...policy, exceptions: [deepmerge] } }), approvedMessage);
  assert.throws(() => validate({ policy: { ...policy, exceptions: [] } }), approvedMessage);

  const foreignFinding = globalThis.structuredClone(audit);
  foreignFinding.vulnerabilities['unreviewed-low'] = { name: 'unreviewed-low', severity: 'low', via: ['deepmerge'] };
  foreignFinding.metadata.vulnerabilities.low += 1;
  foreignFinding.metadata.vulnerabilities.total += 1;
  assert.throws(() => validate({ audit: foreignFinding }), /unreviewed-low is not covered/u);

  const foreignAdvisory = globalThis.structuredClone(audit);
  foreignAdvisory.vulnerabilities.deepmerge.via.push({ name: 'deepmerge', severity: 'low', url: 'https://github.com/advisories/GHSA-0000-0000-0000' });
  assert.throws(() => validate({ audit: foreignAdvisory }), /advisory outside its approved exception/u);

  // A low-only exception cannot absorb a finding that escalates to moderate.
  const escalated = globalThis.structuredClone(audit);
  escalated.vulnerabilities.deepmerge.severity = 'moderate';
  escalated.metadata.vulnerabilities.low -= 1;
  escalated.metadata.vulnerabilities.moderate += 1;
  assert.throws(() => validate({ audit: escalated }), /deepmerge is not covered/u);

  // No exception ever covers a high finding.
  const high = globalThis.structuredClone(audit);
  high.vulnerabilities.minimatch.severity = 'high';
  high.metadata.vulnerabilities.moderate -= 1;
  high.metadata.vulnerabilities.high = 1;
  assert.throws(() => validate({ audit: high }), /minimatch is not covered/u);

  const secondCopy = globalThis.structuredClone(lock);
  secondCopy.packages['node_modules/jest-config/node_modules/deepmerge'] = { ...lock.packages['node_modules/deepmerge'] };
  assert.throws(() => validate({ lock: secondCopy }), /reviewed registry deepmerge lock copies/u);
  const globDrift = globalThis.structuredClone(lock);
  globDrift.packages['node_modules/glob'] = { ...lock.packages['node_modules/glob'], version: '13.0.5' };
  assert.throws(() => validate({ lock: globDrift }), /reviewed registry glob lock copies/u);
});

test('advisory, exception, lock, override, and registry-integrity drift each fail closed', () => {
  const injectedAudit = globalThis.structuredClone(audit);
  injectedAudit.vulnerabilities['unreviewed-high'] = { name: 'unreviewed-high', severity: 'high', via: [] };
  injectedAudit.metadata.vulnerabilities.high = 1;
  injectedAudit.metadata.vulnerabilities.total = 1;
  assert.throws(() => validateAuditRemediation({ policy, packageManifest, lockRaw, lock, audit: injectedAudit, now: beforeExpiry }), /unreviewed-high is not covered/u);
  assert.throws(() => validateAuditRemediation({ policy: { ...policy, exceptions: ['GHSA-0000-0000-0000'] }, packageManifest, lockRaw, lock, audit, now: beforeExpiry }), approvedMessage);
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
