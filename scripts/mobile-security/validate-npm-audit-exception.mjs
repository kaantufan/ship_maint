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
  ['node_modules/expo', '57.0.31'],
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
// The accepted audit exceptions are pinned here, not just in the policy file,
// so widening one needs a reviewed validator change. Each covers one advisory
// with no in-major fix, the exact lock copies of its package, and the exact
// findings it propagates to; high and critical findings are never accepted.
const owner = 'Neryth mobile platform maintainer (Kaan Tufan)';
const glob7Integrity = 'sha512-nFR0zLpU2YCaRxwoCJvL6UvCH2JFyFVIvwTLsIf21AuHlMskA1hhTdk+LlYJtOlYt9v6dvszD2BGRqBL+iQK9Q==';
const minimatch10Integrity = 'sha512-vpLQEs+VLCr1nU0BXS07maYoFwlDAH0gngQuuttxIwutDFEMHq2blX+8vpgxDdK3J1PwjCJiep77OitTZ4Ll1A==';
const expoGlobFindings = ['@expo/cli', '@expo/config', '@expo/config-plugins', '@expo/fingerprint', '@expo/metro-config', 'expo'];
const deepFreeze = (value) => {
  for (const nested of Object.values(value)) if (nested && typeof nested === 'object') deepFreeze(nested);
  return Object.freeze(value);
};
export const approvedAuditExceptions = deepFreeze([{
  id: 'NERYTH-MOB-DEP-002-DEEPMERGE-NO-FIX',
  owner,
  approved: '2026-10-29',
  expires: '2027-01-31',
  advisory: 'GHSA-gcqx-w48m-w2h4',
  severity: 'low',
  package: 'deepmerge',
  lockCopies: [{ path: 'node_modules/deepmerge', version: '4.3.1', integrity: 'sha512-3sUqbMEc77XqpdNO7FRyRog+eW3ph+GYCbj+rK+uYyRMuwsVy0rMiVtPn+QJlKFvWP/1PYpapqYn0Me2knFn+A==' }],
  scope: 'Expo config/prebuild and Jest tooling only (@expo/config, jest-config); absent from the shipped iOS bundle source map',
  findings: ['@expo/config', '@jest/core', '@testing-library/react-native', 'create-jest', 'deepmerge', 'expo-router',
    'jest', 'jest-cli', 'jest-config', 'jest-expo', 'jest-watch-typeahead'],
  reason: 'No deepmerge release outside the advisory range exists (4.3.1 is the latest); 4.1.x predates the inherited-key guard',
  reviewCondition: 'Remove when a deepmerge release outside >=4.2.0 <=4.3.1 is published or on the expiry date, whichever is first',
}, {
  id: 'NERYTH-MOB-DEP-003-GLOB-ABORT-NO-IN-MAJOR-FIX',
  owner,
  approved: '2026-11-05',
  expires: '2027-01-05',
  advisory: 'GHSA-3g3m-2fjr-6pw4',
  severity: 'moderate',
  package: 'glob',
  lockCopies: [
    { path: 'node_modules/@jest/reporters/node_modules/glob', version: '7.2.3', integrity: glob7Integrity },
    { path: 'node_modules/glob', version: '13.0.6', integrity: 'sha512-Wjlyrolmm8uDpm/ogGyXZXb1Z+Ca2B8NbJwqBVg0axK9GbBeoS7yGV6vjXnYdGm6X53iehEuxxbyiKp8QmN4Vw==' },
    { path: 'node_modules/jest-config/node_modules/glob', version: '7.2.3', integrity: glob7Integrity },
    { path: 'node_modules/jest-runtime/node_modules/glob', version: '7.2.3', integrity: glob7Integrity },
    { path: 'node_modules/test-exclude/node_modules/glob', version: '7.2.3', integrity: glob7Integrity },
  ],
  scope: 'Expo CLI/config/fingerprint file discovery over developer-controlled patterns; absent from the shipped iOS bundle source map',
  findings: [...expoGlobFindings, 'glob'],
  reason: 'Fixed only in glob 14.0.2, a new major that the pinned Expo SDK 57 tooling does not declare (it requires ^13); the AbortSignal path needs caller-supplied cancellation',
  reviewCondition: 'Remove when Expo SDK 57 tooling accepts a glob release outside >=9.0.0 <=14.0.1 or on the expiry date, whichever is first',
}, {
  id: 'NERYTH-MOB-DEP-004-MINIMATCH-GLOBPARTS-NO-IN-MAJOR-FIX',
  owner,
  approved: '2026-11-05',
  expires: '2027-01-05',
  advisory: 'GHSA-g3hv-75wg-m249',
  severity: 'moderate',
  package: 'minimatch',
  lockCopies: [
    { path: 'node_modules/@expo/fingerprint/node_modules/minimatch', version: '10.2.6', integrity: minimatch10Integrity },
    { path: 'node_modules/@typescript-eslint/typescript-estree/node_modules/minimatch', version: '10.2.6', integrity: minimatch10Integrity },
    { path: 'node_modules/glob/node_modules/minimatch', version: '10.2.6', integrity: minimatch10Integrity },
    { path: 'node_modules/minimatch', version: '3.1.5', integrity: 'sha512-VgjWUsnnT6n+NUk6eZq77zeFdpW2LWDzP6zFGrCbHXiYNul5Dzqk2HHQ5uFH2DNW5Xbp8+jVzaeNt94ssEEl4w==' },
  ],
  scope: 'Expo tooling and typescript-eslint pattern matching over developer-controlled globs; absent from the shipped iOS bundle source map',
  findings: [...expoGlobFindings, '@typescript-eslint/eslint-plugin', '@typescript-eslint/parser', '@typescript-eslint/type-utils',
    '@typescript-eslint/typescript-estree', '@typescript-eslint/utils', 'eslint-config-expo', 'eslint-plugin-expo', 'glob', 'minimatch'],
  reason: 'Fixed only in minimatch 11.0.1, a new major (with a new transitive dependency) that Expo SDK 57 and typescript-eslint do not declare; amplification needs attacker-controlled patterns',
  reviewCondition: 'Remove when the Expo and typescript-eslint chains accept a minimatch release outside >=7.0.0 <11.0.1 or on the expiry date, whichever is first',
}]);

const severityRank = { low: 1, moderate: 2 };

function exceptionExpired(exception, now) {
  return !(now <= Date.parse(`${exception.expires}T23:59:59.999Z`));
}

function auditFindingErrors(audit, exceptions) {
  const vulnerabilities = audit?.vulnerabilities;
  const totals = audit?.metadata?.vulnerabilities ?? {};
  if (!vulnerabilities || typeof vulnerabilities !== 'object' || Array.isArray(vulnerabilities)
    || ['info', 'low', 'moderate', 'high', 'critical', 'total'].some((severity) => !Number.isInteger(totals[severity]))) {
    return ['mobile audit must be completely clean with explicit numeric zero severity totals'];
  }
  const entries = Object.entries(vulnerabilities);
  const errors = [];
  for (const [name, entry] of entries) {
    const covering = exceptions.filter((exception) => exception.findings.includes(name));
    const allowedRank = Math.max(0, ...covering.map((exception) => severityRank[exception.severity]));
    if (!covering.length || entry?.name !== name || !(severityRank[entry?.severity] <= allowedRank) || !Array.isArray(entry?.via)) {
      errors.push(`mobile audit finding ${name} is not covered by an approved exception`);
      continue;
    }
    for (const via of entry.via) {
      const coveredAdvisory = via && typeof via === 'object' && covering.some((exception) => via.name === exception.package
        && via.severity === exception.severity && via.url === `https://github.com/advisories/${exception.advisory}`);
      if (!(typeof via === 'string' ? Object.hasOwn(vulnerabilities, via) : coveredAdvisory)) {
        errors.push(`mobile audit finding ${name} carries an advisory outside its approved exception`);
      }
    }
  }
  const count = (severity) => entries.filter(([, entry]) => entry?.severity === severity).length;
  if (['info', 'high', 'critical'].some((severity) => totals[severity] !== 0)
    || totals.low !== count('low') || totals.moderate !== count('moderate') || totals.total !== entries.length) {
    errors.push('mobile audit totals must match only approved low and moderate findings');
  }
  return errors;
}

function exactKeys(value, expected, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || JSON.stringify(Object.keys(value).sort()) !== JSON.stringify([...expected].sort())) {
    throw new Error(`${label} contains missing or unknown fields`);
  }
}

export function validateAuditRemediation({ policy, packageManifest, lockRaw, lock, audit, now = Date.now() }) {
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
  if (policy?.schemaVersion !== 4 || !Array.isArray(policy?.exceptions)
    || JSON.stringify(policy.exceptions) !== JSON.stringify(approvedAuditExceptions)) {
    errors.push('dependency policy may contain only the approved audit exceptions');
  }
  for (const exception of approvedAuditExceptions) {
    if (exceptionExpired(exception, now)) errors.push(`audit exception ${exception.id} expired on ${exception.expires}`);
    const name = exception.package;
    const copies = Object.entries(lock?.packages ?? {})
      .filter(([path]) => path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`))
      .map(([path, entry]) => ({ path, version: entry?.version, integrity: entry?.link === true ? 'link' : entry?.integrity }))
      .sort((left, right) => left.path.localeCompare(right.path));
    if (JSON.stringify(copies) !== JSON.stringify(exception.lockCopies)) {
      errors.push(`audit exception ${exception.id} requires exactly the reviewed registry ${name} lock copies`);
    }
  }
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
  errors.push(...auditFindingErrors(audit, approvedAuditExceptions));
  if (errors.length) throw new Error(errors.join('; '));
  const auditFindings = Object.keys(audit.vulnerabilities).length;
  return {
    remediationId: remediation.id, lockDigest, auditFindings, integrity,
    exceptionIds: auditFindings ? approvedAuditExceptions.map((exception) => exception.id) : [],
  };
}

async function main() {
  const [policyRaw, packageRaw, lockRaw] = await Promise.all([readFile(policyPath, 'utf8'), readFile(packagePath, 'utf8'), readFile(lockPath)]);
  for (const control of expectedControls) await readFile(resolve(repositoryRoot, control));
  const auditResult = spawnSync('npm', ['--prefix', 'mobile', 'audit', '--json'], { cwd: repositoryRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  // npm audit exits 1 whenever any finding exists; the findings themselves are
  // judged by validateAuditRemediation, so only a crash or empty output fails here.
  if (![0, 1].includes(auditResult.status) || !auditResult.stdout) throw new Error(`npm audit is not parseable: ${(auditResult.stderr || '').trim()}`);
  const result = validateAuditRemediation({ policy: JSON.parse(policyRaw), packageManifest: JSON.parse(packageRaw), lockRaw, lock: JSON.parse(lockRaw), audit: JSON.parse(auditResult.stdout) });
  const assetValidation = spawnSync(process.execPath, [resolve(repositoryRoot, 'mobile/scripts/verify-bundled-assets.cjs')], { cwd: repositoryRoot, encoding: 'utf8' });
  if (assetValidation.status !== 0) throw new Error(`asset verifier failed: ${(assetValidation.stderr || assetValidation.stdout).trim()}`);
  const tests = spawnSync(process.execPath, ['--test', resolve(repositoryRoot, 'mobile/tests/contracts/asset-hardening.contract.test.cjs'), resolve(repositoryRoot, 'mobile/tests/contracts/image-size-remediation.contract.test.cjs')], { cwd: repositoryRoot, encoding: 'utf8' });
  if (tests.status !== 0) throw new Error(`image parser compatibility tests failed: ${(tests.stderr || tests.stdout).trim()}`);
  const covered = result.exceptionIds.length ? ` covered by ${result.exceptionIds.join(', ')}` : '';
  console.log(`PASS: ${result.remediationId}; ${result.auditFindings} audit findings${covered}; lock ${result.lockDigest}; official registry artifact, Metro and asset tests passed`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); } catch (error) { console.error(`FAIL: ${error.message}`); process.exit(1); }
}
