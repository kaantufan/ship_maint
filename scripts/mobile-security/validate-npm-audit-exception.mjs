#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = resolve(new URL('../..', import.meta.url).pathname);
const policyPath = resolve(repositoryRoot, 'docs/mobile-v1/security/dependency-exceptions.json');
const packagePath = resolve(repositoryRoot, 'mobile/package.json');
const lockPath = resolve(repositoryRoot, 'mobile/package-lock.json');
const integrity = 'sha512-9BJAtVCBth+76NwqnEfWr3PiRnYhbquk6K/USuQ1GQajz5NgLzO7tNsnoNjHfO7LuftgkBf+CCH6j28hjMbIYQ==';
const chain = [
  ['node_modules/expo', '57.0.26'],
  ['node_modules/@expo/metro', '56.0.2'],
  ['node_modules/@expo/metro/node_modules/metro', '0.84.5'],
  ['node_modules/metro', '0.84.4'],
  ['node_modules/image-size', '2.0.3'],
];
const expectedAdvisories = ['GHSA-w3rx-r6r6-pgpr', 'GHSA-5p2g-fcmc-qvqq'];
const expectedControls = [
  'mobile/package-lock.json', 'mobile/metro.config.cjs',
  'mobile/scripts/verify-bundled-assets.cjs', 'mobile/scripts/bundled-assets.manifest.json',
  'mobile/tests/contracts/asset-hardening.contract.test.cjs',
  'mobile/tests/contracts/image-size-remediation.contract.test.cjs',
];
function exactKeys(value, expected, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || JSON.stringify(Object.keys(value).sort()) !== JSON.stringify([...expected].sort())) {
    throw new Error(`${label} contains missing or unknown fields`);
  }
}

export function validateAuditRemediation({ policy, packageManifest, lockRaw, lock, audit }) {
  const errors = [];
  const remediation = policy?.remediation;
  try {
    exactKeys(policy, ['schemaVersion', 'exceptions', 'remediation'], 'dependency policy');
    exactKeys(remediation, ['id', 'owner', 'remediated', 'scope', 'package', 'registryIntegrity',
      'advisories', 'mobileLockSha256', 'resolvedChain', 'requiredControls', 'strategy'], 'dependency remediation');
  } catch (error) { errors.push(error.message); }
  if (remediation?.owner !== 'Neryth mobile platform maintainer (Kaan Tufan)') errors.push('dependency remediation must retain the named accountable owner');
  if (remediation?.remediated !== '2026-09-27') errors.push('dependency remediation date drifted');
  if (remediation?.scope !== 'Metro build-time image metadata parsing; no shipped application runtime parser') errors.push('dependency remediation scope drifted');
  if (JSON.stringify(remediation?.advisories) !== JSON.stringify(expectedAdvisories)) errors.push('dependency remediation advisory list drifted');
  if (JSON.stringify(remediation?.requiredControls) !== JSON.stringify(expectedControls)) errors.push('dependency remediation control list drifted');
  if (typeof remediation?.strategy !== 'string' || !remediation.strategy.trim()) errors.push('dependency remediation strategy is missing');
  if (policy?.schemaVersion !== 2 || !Array.isArray(policy?.exceptions) || policy.exceptions.length !== 0) errors.push('dependency policy must contain zero audit exceptions');
  if (remediation?.id !== 'NERYTH-MOB-DEP-001-REMEDIATED' || remediation?.package !== 'image-size@2.0.3') errors.push('official image-size remediation identity drifted');
  if (remediation?.registryIntegrity !== integrity) errors.push('official image-size registry integrity drifted');
  const lockDigest = createHash('sha256').update(lockRaw).digest('hex');
  if (remediation?.mobileLockSha256 !== lockDigest) errors.push(`dependency remediation lock digest drifted: expected ${remediation?.mobileLockSha256}, received ${lockDigest}`);
  if (packageManifest?.dependencies?.['image-size'] !== '2.0.3') errors.push('mobile must declare official image-size 2.0.3 directly');
  if (packageManifest?.overrides?.['image-size'] !== '$image-size') errors.push('Metro image-size must use the direct official dependency override');
  if (lock?.lockfileVersion !== 3 || lock.packages?.['']?.dependencies?.['image-size'] !== '2.0.3') errors.push('mobile lock root is not bound to official image-size 2.0.3');
  const resolved = lock?.packages?.['node_modules/image-size'];
  if (resolved?.link === true || resolved?.version !== '2.0.3' || resolved?.resolved !== 'https://registry.npmjs.org/image-size/-/image-size-2.0.3.tgz' || resolved?.integrity !== integrity) errors.push('image-size lock resolution is not the verified official registry artifact');
  for (const [path, entry] of Object.entries(lock?.packages ?? {})) {
    if ((path === 'vendor/image-size') || (path.endsWith('/node_modules/image-size')
      && (entry.link === true || entry.version !== '2.0.3' || entry.integrity !== integrity))) errors.push('unreviewed image-size lock copy');
  }
  if (JSON.stringify(remediation?.resolvedChain) !== JSON.stringify(chain.map(([path, version]) => ({ path, version })))) errors.push('dependency remediation chain record drifted');
  for (const [path, version] of chain) if (lock?.packages?.[path]?.version !== version) errors.push(`mobile lock resolved ${path} at ${lock?.packages?.[path]?.version ?? 'missing'}, expected ${version}`);
  if (lock?.packages?.['node_modules/expo']?.dependencies?.['@expo/metro'] !== '~56.0.2') errors.push('Expo to @expo/metro dependency edge drifted');
  if (lock?.packages?.['node_modules/@expo/metro']?.dependencies?.metro !== '0.84.5') errors.push('@expo/metro to Metro dependency edge drifted');
  // xcode 4 no longer depends on uuid, so the lock may hold no copy at all; the
  // override stays as a guard and any locked copy must still be exactly 11.1.1.
  if (packageManifest?.overrides?.uuid !== '11.1.1') errors.push('mobile uuid override must remain pinned to 11.1.1');
  for (const [path, entry] of Object.entries(lock?.packages ?? {})) {
    if ((path === 'node_modules/uuid' || path.endsWith('/node_modules/uuid')) && entry?.version !== '11.1.1') errors.push('mobile uuid override must resolve exactly 11.1.1');
  }
  if (lock?.packages?.['node_modules/@expo/metro/node_modules/metro']?.dependencies?.['image-size'] !== undefined) errors.push('Expo Metro must not reintroduce the image-size parser');
  if (lock?.packages?.['node_modules/metro']?.dependencies?.['image-size'] !== '^1.0.2') errors.push('React Native Metro image-size compatibility edge drifted');
  const vulnerabilities = Object.entries(audit?.vulnerabilities ?? {});
  const totals = audit?.metadata?.vulnerabilities ?? {};
  if (!audit?.vulnerabilities || typeof audit.vulnerabilities !== 'object' || Array.isArray(audit.vulnerabilities)
    || vulnerabilities.length || ['info', 'low', 'moderate', 'high', 'critical', 'total'].some((severity) => totals[severity] !== 0)) {
    errors.push('mobile audit must be completely clean with explicit numeric zero severity totals');
  }
  if (errors.length) throw new Error(errors.join('; '));
  return { remediationId: remediation.id, lockDigest, auditFindings: 0, integrity };
}

async function main() {
  const [policyRaw, packageRaw, lockRaw] = await Promise.all([readFile(policyPath, 'utf8'), readFile(packagePath, 'utf8'), readFile(lockPath)]);
  for (const control of expectedControls) await readFile(resolve(repositoryRoot, control));
  const auditResult = spawnSync('npm', ['--prefix', 'mobile', 'audit', '--json'], { cwd: repositoryRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (auditResult.status !== 0 || !auditResult.stdout) throw new Error(`npm audit is not clean or parseable: ${(auditResult.stderr || '').trim()}`);
  const result = validateAuditRemediation({ policy: JSON.parse(policyRaw), packageManifest: JSON.parse(packageRaw), lockRaw, lock: JSON.parse(lockRaw), audit: JSON.parse(auditResult.stdout) });
  const assetValidation = spawnSync(process.execPath, [resolve(repositoryRoot, 'mobile/scripts/verify-bundled-assets.cjs')], { cwd: repositoryRoot, encoding: 'utf8' });
  if (assetValidation.status !== 0) throw new Error(`asset verifier failed: ${(assetValidation.stderr || assetValidation.stdout).trim()}`);
  const tests = spawnSync(process.execPath, ['--test', resolve(repositoryRoot, 'mobile/tests/contracts/asset-hardening.contract.test.cjs'), resolve(repositoryRoot, 'mobile/tests/contracts/image-size-remediation.contract.test.cjs')], { cwd: repositoryRoot, encoding: 'utf8' });
  if (tests.status !== 0) throw new Error(`image parser compatibility tests failed: ${(tests.stderr || tests.stdout).trim()}`);
  console.log(`PASS: ${result.remediationId}; ${result.auditFindings} audit findings; lock ${result.lockDigest}; official registry artifact, Metro and asset tests passed`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); } catch (error) { console.error(`FAIL: ${error.message}`); process.exit(1); }
}
