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
const provenancePath = resolve(repositoryRoot, 'mobile/vendor/image-size/PROVENANCE.json');
const expectedAdvisories = ['GHSA-w3rx-r6r6-pgpr', 'GHSA-5p2g-fcmc-qvqq'];
const expectedChain = [
  ['node_modules/expo', '57.0.16'],
  ['node_modules/@expo/metro', '56.0.2'],
  ['node_modules/@expo/metro/node_modules/metro', '0.84.5'],
  ['node_modules/metro', '0.84.4'],
  ['vendor/image-size', '2.0.3-neryth.0'],
];
const expectedControls = [
  'mobile/vendor/image-size/PROVENANCE.json',
  'mobile/metro.config.cjs',
  'mobile/scripts/verify-bundled-assets.cjs',
  'mobile/scripts/bundled-assets.manifest.json',
  'mobile/tests/contracts/asset-hardening.contract.test.cjs',
  'mobile/tests/contracts/image-size-remediation.contract.test.cjs',
];

function exactKeys(value, expected, path) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${path} must be an object`);
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) throw new Error(`${path} contains missing or unknown fields`);
}

export function validateAuditRemediation({ policy, packageManifest, lockRaw, lock, provenance, audit }) {
  const errors = [];
  try { exactKeys(policy, ['schemaVersion', 'exceptions', 'remediation'], 'dependency policy'); } catch (error) { errors.push(error.message); }
  if (policy.schemaVersion !== 2) errors.push('dependency policy must use schema v2');
  if (!Array.isArray(policy.exceptions) || policy.exceptions.length !== 0) errors.push('dependency policy must contain zero audit exceptions');
  const remediation = policy.remediation;
  try {
    exactKeys(remediation, [
      'id', 'owner', 'remediated', 'scope', 'package', 'upstreamVersion', 'advisories',
      'mobileLockSha256', 'patchedTreeSha256', 'resolvedChain', 'requiredControls', 'strategy',
    ], 'dependency remediation');
  } catch (error) { errors.push(error.message); }
  if (remediation?.id !== 'NERYTH-MOB-DEP-001-REMEDIATED') errors.push('dependency remediation identity drifted');
  if (remediation?.owner !== 'Neryth mobile platform maintainer (Kaan Tufan)') errors.push('dependency remediation must retain the named accountable owner');
  if (remediation?.remediated !== '2026-08-12') errors.push('dependency remediation date drifted');
  if (remediation?.scope !== 'Metro build-time image metadata parsing; no shipped application runtime parser') errors.push('dependency remediation scope drifted');
  if (remediation?.package !== 'image-size@2.0.3-neryth.0' || remediation?.upstreamVersion !== '1.2.1') errors.push('dependency remediation package identity drifted');
  if (JSON.stringify(remediation?.advisories) !== JSON.stringify(expectedAdvisories)) errors.push('dependency remediation advisory list drifted');
  if (JSON.stringify(remediation?.requiredControls) !== JSON.stringify(expectedControls)) errors.push('dependency remediation control list drifted');

  const lockDigest = createHash('sha256').update(lockRaw).digest('hex');
  if (remediation?.mobileLockSha256 !== lockDigest) errors.push(`dependency remediation lock digest drifted: expected ${remediation?.mobileLockSha256}, received ${lockDigest}`);
  if (!lock || lock.lockfileVersion !== 3 || typeof lock.packages !== 'object') errors.push('mobile package-lock must remain a v3 package graph');
  if (packageManifest?.dependencies?.['image-size'] !== 'file:vendor/image-size') errors.push('mobile must declare the vendored image-size build dependency');
  if (packageManifest?.overrides?.['image-size'] !== '$image-size') errors.push('Metro image-size must use the direct vendored dependency override');
  if (lock.packages?.['']?.dependencies?.['image-size'] !== 'file:vendor/image-size') errors.push('mobile lock root is not bound to the vendored image-size package');
  if (lock.packages?.['node_modules/image-size']?.link !== true || lock.packages?.['node_modules/image-size']?.resolved !== 'vendor/image-size') errors.push('installed image-size lock link does not resolve to vendor/image-size');
  if (!Array.isArray(remediation?.resolvedChain) || remediation.resolvedChain.length !== expectedChain.length) errors.push('dependency remediation chain length drifted');
  for (const [index, [path, version]] of expectedChain.entries()) {
    try { exactKeys(remediation?.resolvedChain?.[index], ['path', 'version'], `resolvedChain[${index}]`); } catch (error) { errors.push(error.message); }
    if (remediation?.resolvedChain?.[index]?.path !== path || remediation?.resolvedChain?.[index]?.version !== version) errors.push(`dependency remediation chain drifted at ${path}`);
    if (lock.packages?.[path]?.version !== version) errors.push(`mobile lock resolved ${path} at ${lock.packages?.[path]?.version ?? 'missing'}, expected ${version}`);
  }
  if (lock.packages?.['node_modules/expo']?.dependencies?.['@expo/metro'] !== '~56.0.2') errors.push('Expo to @expo/metro dependency edge drifted');
  if (lock.packages?.['node_modules/@expo/metro']?.dependencies?.metro !== '0.84.5') errors.push('@expo/metro to Metro dependency edge drifted');
  if (lock.packages?.['node_modules/@expo/metro/node_modules/metro']?.dependencies?.['image-size'] !== undefined) errors.push('Expo Metro must not reintroduce the image-size parser');
  if (lock.packages?.['node_modules/metro']?.dependencies?.['image-size'] !== '^1.0.2') errors.push('React Native Metro image-size compatibility edge drifted');
  if (lock.packages?.['vendor/image-size']?.license !== 'MIT' || lock.packages?.['vendor/image-size']?.dependencies?.queue !== '6.0.2') errors.push('vendored image-size runtime package metadata drifted');
  if (lock.packages?.['node_modules/uuid']?.version !== '11.1.1') errors.push('mobile uuid override must resolve exactly 11.1.1');

  if (provenance?.fork?.version !== '2.0.3-neryth.0' || provenance?.upstream?.version !== '1.2.1') errors.push('vendored image-size provenance identity drifted');
  if (provenance?.upstream?.license !== 'MIT' || provenance?.upstream?.tarballSha256 !== '8d49e2e64cb3a52fec74d0ef9434069facae41a03833a6caec51c2d0da1c873d') errors.push('vendored image-size upstream provenance drifted');
  if (provenance?.securityPatch?.patchedTreeSha256 !== remediation?.patchedTreeSha256) errors.push('vendored image-size patched tree digest drifted from policy');
  if (JSON.stringify(provenance?.securityPatch?.advisories) !== JSON.stringify(expectedAdvisories)) errors.push('vendored image-size advisory provenance drifted');

  const vulnerabilities = Object.entries(audit.vulnerabilities ?? {});
  const totals = audit.metadata?.vulnerabilities ?? {};
  if (vulnerabilities.length !== 0 || Number(totals.total) !== 0 || Number(totals.high) !== 0 || Number(totals.critical) !== 0) {
    errors.push(`mobile audit must be completely clean, received ${Number(totals.total ?? Number.NaN)} finding(s)`);
  }
  if (errors.length > 0) throw new Error(errors.join('; '));
  return { remediationId: remediation.id, lockDigest, auditFindings: vulnerabilities.length };
}

async function main() {
  const [policyRaw, packageRaw, lockRaw, provenanceRaw] = await Promise.all([
    readFile(policyPath, 'utf8'), readFile(packagePath, 'utf8'), readFile(lockPath), readFile(provenancePath, 'utf8'),
  ]);
  const policy = JSON.parse(policyRaw);
  const packageManifest = JSON.parse(packageRaw);
  const lock = JSON.parse(lockRaw.toString('utf8'));
  const provenance = JSON.parse(provenanceRaw);
  for (const file of expectedControls) await readFile(resolve(repositoryRoot, file));
  const auditResult = spawnSync('npm', ['--prefix', 'mobile', 'audit', '--json'], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (auditResult.status !== 0 || !auditResult.stdout) throw new Error(`npm audit is not clean or parseable: ${(auditResult.stderr || '').trim()}`);
  const result = validateAuditRemediation({ policy, packageManifest, lockRaw, lock, provenance, audit: JSON.parse(auditResult.stdout) });
  const assetValidation = spawnSync(process.execPath, [resolve(repositoryRoot, 'mobile/scripts/verify-bundled-assets.cjs')], { cwd: repositoryRoot, encoding: 'utf8' });
  if (assetValidation.status !== 0) throw new Error(`asset verifier failed: ${(assetValidation.stderr || assetValidation.stdout).trim()}`);
  const hostileTests = spawnSync(process.execPath, ['--test', resolve(repositoryRoot, 'mobile/tests/contracts/asset-hardening.contract.test.cjs'), resolve(repositoryRoot, 'mobile/tests/contracts/image-size-remediation.contract.test.cjs')], { cwd: repositoryRoot, encoding: 'utf8' });
  if (hostileTests.status !== 0) throw new Error(`image parser hostile tests failed: ${(hostileTests.stderr || hostileTests.stdout).trim()}`);
  console.log(`PASS: ${result.remediationId}; ${result.auditFindings} audit findings; lock ${result.lockDigest}; vendored parser, Metro and asset hostile gates passed`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); } catch (error) { console.error(`FAIL: ${error.message}`); process.exit(1); }
}
