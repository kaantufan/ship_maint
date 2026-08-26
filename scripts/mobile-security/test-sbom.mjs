#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(new URL('../..', import.meta.url).pathname);
const source = process.argv[2];
if (!source) {
  console.error('Usage: test-sbom.mjs MOBILE_SBOM.cdx.json');
  process.exit(2);
}

const validator = join(root, 'scripts/mobile-security/validate-sbom.mjs');
const generator = join(root, 'scripts/mobile-security/generate-sbom.sh');
const normalizer = join(root, 'scripts/mobile-security/normalize-sbom.mjs');
const temporary = mkdtempSync(join(tmpdir(), 'neryth-sbom-test-'));
const validPath = join(temporary, 'valid.cdx.json');
copyFileSync(resolve(source), validPath);
const original = JSON.parse(readFileSync(validPath, 'utf8'));

function expectRejected(name, document, pattern) {
  const path = join(temporary, `${name}.cdx.json`);
  writeFileSync(path, `${JSON.stringify(document)}\n`, { mode: 0o600 });
  const result = spawnSync('node', [validator, path], { cwd: root, encoding: 'utf8' });
  assert.notEqual(result.status, 0, `${name} must fail closed`);
  assert.match(result.stderr, pattern);
}

function normalize(name, document) {
  const path = join(temporary, `${name}.raw.cdx.json`);
  writeFileSync(path, `${JSON.stringify(document)}\n`, { mode: 0o600 });
  const result = spawnSync('node', [normalizer, path], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

try {
  const valid = spawnSync('node', [validator, validPath], { cwd: root, encoding: 'utf8' });
  assert.equal(valid.status, 0, valid.stderr || valid.stdout);

  const lock = JSON.parse(readFileSync(join(root, 'mobile/package-lock.json'), 'utf8'));
  const alias = Object.entries(lock.packages).find(([path, value]) => (
    path.startsWith('node_modules/')
    && typeof value?.name === 'string'
    && typeof value?.version === 'string'
    && path.slice('node_modules/'.length) !== value.name
    && original.components.some((component) => component['bom-ref'] === `${value.name}@${value.version}`)
  ));
  assert.ok(alias, 'fixture must contain a lockfile alias for duplicate normalization');
  const [aliasPath, aliasValue] = alias;
  const aliasReference = `${aliasValue.name}@${aliasValue.version}`;
  const aliasComponent = original.components.find((component) => component['bom-ref'] === aliasReference);
  const dependencyToSplit = original.dependencies.find((entry) => entry.dependsOn.length > 0);
  assert.ok(dependencyToSplit, 'fixture must contain a dependency edge for duplicate normalization');
  const lastTarget = dependencyToSplit.dependsOn.at(-1);
  const duplicated = normalize('duplicate-lock-paths', {
    ...original,
    components: [...original.components, { ...aliasComponent, name: aliasPath.slice('node_modules/'.length), scope: 'optional' }],
    dependencies: [
      ...original.dependencies.filter((entry) => entry.ref !== dependencyToSplit.ref),
      { ...dependencyToSplit, dependsOn: dependencyToSplit.dependsOn.slice(0, -1) },
      { ref: dependencyToSplit.ref, dependsOn: [lastTarget] },
      { ref: aliasReference, dependsOn: [] },
    ],
  });
  assert.equal(new Set(duplicated.components.map((component) => component['bom-ref'])).size, duplicated.components.length);
  assert.equal(new Set(duplicated.dependencies.map((entry) => entry.ref)).size, duplicated.dependencies.length);
  assert.equal(duplicated.components.find((component) => component['bom-ref'] === aliasReference)?.name, aliasValue.name);
  const normalizedPath = join(temporary, 'duplicate-lock-paths.normalized.cdx.json');
  writeFileSync(normalizedPath, `${JSON.stringify(duplicated)}\n`, { mode: 0o600 });
  const normalizedValidation = spawnSync('node', [validator, normalizedPath], { cwd: root, encoding: 'utf8' });
  assert.equal(normalizedValidation.status, 0, normalizedValidation.stderr || normalizedValidation.stdout);

  const conflictingAliasPath = join(temporary, 'conflicting-alias.raw.cdx.json');
  writeFileSync(conflictingAliasPath, `${JSON.stringify({
    ...original,
    components: [...original.components, { ...aliasComponent, name: 'unreviewed-alias' }],
  })}\n`, { mode: 0o600 });
  const conflictingAlias = spawnSync('node', [normalizer, conflictingAliasPath], { cwd: root, encoding: 'utf8' });
  assert.notEqual(conflictingAlias.status, 0, 'normalizer must reject an alias absent from the reviewed lockfiles');
  assert.match(conflictingAlias.stderr, /unreviewed installed package name/u);

  const conflictingIdentityPath = join(temporary, 'conflicting-identity.raw.cdx.json');
  writeFileSync(conflictingIdentityPath, `${JSON.stringify({
    ...original,
    components: [...original.components, {
      ...aliasComponent,
      name: aliasPath.slice('node_modules/'.length),
      description: `${aliasComponent.description ?? ''} forged`,
    }],
  })}\n`, { mode: 0o600 });
  const conflictingIdentity = spawnSync('node', [normalizer, conflictingIdentityPath], {
    cwd: root, encoding: 'utf8',
  });
  assert.notEqual(conflictingIdentity.status, 0,
    'normalizer must reject conflicting scalar metadata for one lockfile identity');
  assert.match(conflictingIdentity.stderr, /conflicting description/u);

  const removed = original.components[0];
  expectRejected('missing-lock-component', {
    ...original,
    components: original.components.slice(1),
    dependencies: original.dependencies
      .filter((entry) => entry.ref !== removed['bom-ref'])
      .map((entry) => ({ ...entry, dependsOn: entry.dependsOn.filter((ref) => ref !== removed['bom-ref']) })),
  }, /omits .* lockfile package identity|direct dependency graph drift/u);

  const injectedRef = 'unreviewed-package@9.9.9';
  expectRejected('unlocked-component', {
    ...original,
    components: [...original.components, {
      'bom-ref': injectedRef,
      type: 'library',
      name: 'unreviewed-package',
      version: '9.9.9',
      purl: 'pkg:npm/unreviewed-package@9.9.9',
    }],
    dependencies: [...original.dependencies, { ref: injectedRef, dependsOn: [] }],
  }, /absent from the mobile\/shared lockfiles/u);

  const rootRef = original.metadata.component['bom-ref'];
  expectRejected('direct-graph-drift', {
    ...original,
    dependencies: original.dependencies.map((entry) => (
      entry.ref === rootRef ? { ...entry, dependsOn: entry.dependsOn.slice(1) } : entry
    )),
  }, /direct dependency graph drift/u);

  const transitive = original.dependencies.find((entry) => entry.ref === 'metro@0.84.4' && entry.dependsOn.includes('image-size@2.0.3-neryth.0'));
  assert.ok(transitive, 'fixture must contain the reviewed Metro to image-size transitive edge');
  expectRejected('transitive-graph-drift', {
    ...original,
    dependencies: original.dependencies.map((entry) => (
      entry.ref === transitive.ref
        ? { ...entry, dependsOn: entry.dependsOn.filter((ref) => ref !== 'image-size@2.0.3-neryth.0') }
        : entry
    )),
  }, /transitive dependency graph drift for metro@0\.84\.4/u);

  expectRejected('identity-purl-drift', {
    ...original,
    components: original.components.map((component, index) => (
      index === 0 ? { ...component, purl: 'pkg:npm/wrong@0.0.0' } : component
    )),
  }, /purl must bind its npm identity/u);

  const existingOutput = join(temporary, 'existing-output.cdx.json');
  writeFileSync(existingOutput, '{}\n', { mode: 0o600 });
  const overwrite = spawnSync('bash', [generator, existingOutput], { cwd: root, encoding: 'utf8' });
  assert.notEqual(overwrite.status, 0, 'generator must not overwrite an existing evidence path');
  assert.match(overwrite.stderr, /output must be a new non-symlink path/u);

  console.log('PASS: lock-bound CycloneDX accepted; duplicate lock paths canonicalized; missing, unlocked, direct/transitive graph-drifted, identity/alias-drifted, and overwrite cases fail closed');
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
