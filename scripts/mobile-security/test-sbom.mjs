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

try {
  const valid = spawnSync('node', [validator, validPath], { cwd: root, encoding: 'utf8' });
  assert.equal(valid.status, 0, valid.stderr || valid.stdout);

  const canonicalComponent = original.components.find((component) => component['bom-ref'] === 'metro@0.84.4');
  const canonicalDependency = original.dependencies.find((dependency) => dependency.ref === canonicalComponent?.['bom-ref']);
  assert.ok(canonicalComponent && canonicalDependency, 'fixture must contain the reviewed Metro component and dependency');
  const duplicatePath = join(temporary, 'duplicate-input.cdx.json');
  writeFileSync(duplicatePath, JSON.stringify({
    ...original,
    components: [...original.components, { ...canonicalComponent, name: 'metro-alias' }],
    dependencies: [...original.dependencies, { ...canonicalDependency }],
  }));
  const normalized = spawnSync('node', [normalizer, duplicatePath], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 100 * 1024 * 1024,
  });
  assert.equal(normalized.status, 0, normalized.stderr || normalized.stdout);
  const normalizedDocument = JSON.parse(normalized.stdout);
  assert.equal(normalizedDocument.components.length, original.components.length);
  assert.equal(normalizedDocument.dependencies.length, original.dependencies.length);
  const normalizedPath = join(temporary, 'normalized.cdx.json');
  writeFileSync(normalizedPath, normalized.stdout, { mode: 0o600 });
  const normalizedValidation = spawnSync('node', [validator, normalizedPath], { cwd: root, encoding: 'utf8' });
  assert.equal(normalizedValidation.status, 0, normalizedValidation.stderr || normalizedValidation.stdout);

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

  console.log('PASS: lock-bound CycloneDX accepted; missing, unlocked, direct/transitive graph-drifted, identity-drifted, and overwrite cases fail closed');
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
