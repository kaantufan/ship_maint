#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = resolve(new URL('../..', import.meta.url).pathname);
const policyPath = resolve(repositoryRoot, 'docs/mobile-v1/security/dependency-exceptions.json');
const lockPath = resolve(repositoryRoot, 'mobile/package-lock.json');
const expectedPolicyKeys = [
  'schemaVersion', 'id', 'owner', 'created', 'expires', 'scope', 'packages', 'advisories',
  'mobileLockSha256', 'resolvedChain', 'requiredHardening', 'reason', 'exitCriteria', 'renewal',
];
const expectedAdvisories = [
  'https://github.com/advisories/GHSA-5p2g-fcmc-qvqq',
  'https://github.com/advisories/GHSA-w3rx-r6r6-pgpr',
];
const expectedChain = [
  ['node_modules/expo', '57.0.10'],
  ['node_modules/@expo/metro', '56.0.0'],
  ['node_modules/metro', '0.84.4'],
  ['node_modules/image-size', '1.2.1'],
];
const expectedHardening = [
  'mobile/metro.config.cjs',
  'mobile/scripts/verify-bundled-assets.cjs',
  'mobile/scripts/bundled-assets.manifest.json',
  'mobile/tests/contracts/asset-hardening.contract.test.cjs',
];

function exactKeys(value, expected, path) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${path} must be an object`);
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) throw new Error(`${path} contains missing or unknown fields`);
}

function collectAdvisories(audit, vulnerabilityName) {
  const advisories = new Map();
  const missingReferences = new Set();
  const visit = (name, visiting) => {
    if (visiting.has(name)) return;
    const vulnerability = audit.vulnerabilities?.[name];
    if (!vulnerability) {
      missingReferences.add(name);
      return;
    }
    const next = new Set(visiting).add(name);
    for (const via of vulnerability.via ?? []) {
      if (typeof via === 'string') visit(via, next);
      else if (via && typeof via === 'object') advisories.set(via.url, via);
      else missingReferences.add(String(via));
    }
  };
  visit(vulnerabilityName, new Set());
  return { advisories, missingReferences };
}

export function validateAuditException({ policy, lockRaw, lock, audit, now = new Date() }) {
  const errors = [];
  try { exactKeys(policy, expectedPolicyKeys, 'dependency exception'); } catch (error) { errors.push(error.message); }
  if (policy.schemaVersion !== 1 || policy.id !== 'NERYTH-MOB-DEP-001') errors.push('dependency exception identity must be NERYTH-MOB-DEP-001 schema v1');
  if (policy.owner !== 'Neryth mobile platform maintainer (Kaan Tufan)') errors.push('dependency exception must retain the named accountable owner');
  if (policy.created !== '2026-08-09' || policy.expires !== '2026-09-08') errors.push('dependency exception dates must retain the approved 30-day window');
  const expiry = Date.parse(`${policy.expires}T00:00:00.000Z`);
  if (!Number.isFinite(expiry) || now.getTime() >= expiry) errors.push('dependency exception is expired; fail closed until renewed or removed');
  if (policy.scope !== 'Metro build-time image metadata parsing only; no runtime application exception') errors.push('dependency exception scope drifted beyond Metro build-time parsing');
  if (JSON.stringify(policy.packages) !== JSON.stringify(['image-size@1.2.1'])) errors.push('dependency exception package list must contain only image-size@1.2.1');
  if (JSON.stringify(policy.advisories) !== JSON.stringify(expectedAdvisories)) errors.push('dependency exception advisory list drifted');
  if (JSON.stringify(policy.requiredHardening) !== JSON.stringify(expectedHardening)) errors.push('dependency exception hardening file list drifted');
  const lockDigest = createHash('sha256').update(lockRaw).digest('hex');
  if (policy.mobileLockSha256 !== lockDigest) errors.push(`dependency exception lock digest drifted: expected ${policy.mobileLockSha256}, received ${lockDigest}`);
  if (!lock || lock.lockfileVersion !== 3 || typeof lock.packages !== 'object') errors.push('mobile package-lock must remain a v3 package graph');
  if (!Array.isArray(policy.resolvedChain) || policy.resolvedChain.length !== expectedChain.length) errors.push('dependency exception resolved chain length drifted');
  for (const [index, [path, version]] of expectedChain.entries()) {
    try { exactKeys(policy.resolvedChain?.[index], ['path', 'version'], `resolvedChain[${index}]`); } catch (error) { errors.push(error.message); }
    if (policy.resolvedChain?.[index]?.path !== path || policy.resolvedChain?.[index]?.version !== version) errors.push(`dependency exception resolved chain drifted at ${path}`);
    if (lock.packages?.[path]?.version !== version) errors.push(`mobile lock resolved ${path} at ${lock.packages?.[path]?.version ?? 'missing'}, expected ${version}`);
  }
  if (lock.packages?.['node_modules/expo']?.dependencies?.['@expo/metro'] !== '~56.0.0') errors.push('Expo to @expo/metro dependency edge drifted');
  if (lock.packages?.['node_modules/@expo/metro']?.dependencies?.metro !== '0.84.4') errors.push('@expo/metro to metro dependency edge drifted');
  if (lock.packages?.['node_modules/metro']?.dependencies?.['image-size'] !== '^1.0.2') errors.push('Metro to image-size dependency edge drifted');
  if (lock.packages?.['node_modules/uuid']?.version !== '11.1.1') errors.push('mobile uuid override must resolve exactly 11.1.1');

  const highOrCritical = Object.entries(audit.vulnerabilities ?? {})
    .filter(([, vulnerability]) => ['high', 'critical'].includes(vulnerability?.severity));
  const expectedHigh = Number(audit.metadata?.vulnerabilities?.high ?? Number.NaN);
  const expectedCritical = Number(audit.metadata?.vulnerabilities?.critical ?? Number.NaN);
  if (expectedCritical !== 0) errors.push(`mobile audit contains ${expectedCritical} critical finding(s)`);
  if (expectedHigh !== highOrCritical.length) errors.push('mobile audit high metadata does not match the vulnerability graph');
  if (highOrCritical.length === 0) errors.push('image-size exception is stale because no high/critical audit path remains; remove the exception');
  const observedAdvisories = new Set();
  for (const [name] of highOrCritical) {
    const { advisories, missingReferences } = collectAdvisories(audit, name);
    if (missingReferences.size > 0) errors.push(`${name} contains unresolved audit via reference(s): ${[...missingReferences].join(', ')}`);
    if (advisories.size === 0) errors.push(`${name} does not terminate in a concrete advisory`);
    for (const [url, advisory] of advisories) {
      observedAdvisories.add(url);
      if (!expectedAdvisories.includes(url) || advisory.name !== 'image-size' || advisory.dependency !== 'image-size' || advisory.severity !== 'high') {
        errors.push(`${name} reaches unapproved high/critical advisory ${url ?? 'missing'}`);
      }
    }
  }
  if (JSON.stringify([...observedAdvisories].sort()) !== JSON.stringify([...expectedAdvisories].sort())) errors.push('mobile audit advisory roots do not exactly match the two reviewed image-size findings');
  if (errors.length > 0) throw new Error(errors.join('; '));
  return { exceptionId: policy.id, expires: policy.expires, highPaths: highOrCritical.length, lockDigest };
}

async function main() {
  const [policyRaw, lockRaw] = await Promise.all([readFile(policyPath, 'utf8'), readFile(lockPath)]);
  const policy = JSON.parse(policyRaw);
  const lock = JSON.parse(lockRaw.toString('utf8'));
  for (const file of expectedHardening) await readFile(resolve(repositoryRoot, file));
  const auditResult = spawnSync('npm', ['--prefix', 'mobile', 'audit', '--json'], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (![0, 1].includes(auditResult.status) || !auditResult.stdout) throw new Error(`npm audit did not return parseable evidence: ${(auditResult.stderr || '').trim()}`);
  const result = validateAuditException({ policy, lockRaw, lock, audit: JSON.parse(auditResult.stdout) });
  const assetValidation = spawnSync(process.execPath, [resolve(repositoryRoot, 'mobile/scripts/verify-bundled-assets.cjs')], { cwd: repositoryRoot, encoding: 'utf8' });
  if (assetValidation.status !== 0) throw new Error(`asset verifier failed: ${(assetValidation.stderr || assetValidation.stdout).trim()}`);
  const hostileTests = spawnSync(process.execPath, ['--test', resolve(repositoryRoot, 'mobile/tests/contracts/asset-hardening.contract.test.cjs')], { cwd: repositoryRoot, encoding: 'utf8' });
  if (hostileTests.status !== 0) throw new Error(`asset hardening hostile tests failed: ${(hostileTests.stderr || hostileTests.stdout).trim()}`);
  console.log(`PASS: ${result.exceptionId} permits only ${result.highPaths} image-size-derived audit path(s); expires ${result.expires}; lock ${result.lockDigest}; uuid 11.1.1; Metro/asset hostile gates passed`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); } catch (error) { console.error(`FAIL: ${error.message}`); process.exit(1); }
}
