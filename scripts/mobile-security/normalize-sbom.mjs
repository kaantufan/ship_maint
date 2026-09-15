#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

function identityNames(reference) {
  const separator = reference.lastIndexOf('@');
  if (separator <= 0) return new Set();
  const name = reference.slice(0, separator);
  return name.startsWith('@') ? new Set([name, name.split('/').at(-1)]) : new Set([name]);
}

function canonicalComponents(components) {
  const byReference = new Map();
  for (const component of components) {
    const reference = component?.['bom-ref'];
    if (typeof reference !== 'string' || reference.length === 0) throw new Error('component has no bom-ref');
    const existing = byReference.get(reference);
    if (!existing) {
      byReference.set(reference, component);
      continue;
    }
    if (existing.version !== component.version || existing.purl !== component.purl || existing.type !== component.type) {
      throw new Error(`conflicting duplicate component identity: ${reference}`);
    }
    const acceptedNames = identityNames(reference);
    if (acceptedNames.has(component.name) && !acceptedNames.has(existing.name)) byReference.set(reference, component);
  }
  for (const [reference, component] of byReference) {
    if (!identityNames(reference).has(component.name)) throw new Error(`component alias has no canonical identity: ${reference}`);
  }
  return [...byReference.values()].sort((left, right) => left['bom-ref'].localeCompare(right['bom-ref']));
}

function canonicalDependencies(dependencies) {
  const byReference = new Map();
  for (const dependency of dependencies) {
    const reference = dependency?.ref;
    if (typeof reference !== 'string' || reference.length === 0) throw new Error('dependency has no ref');
    if (!Array.isArray(dependency.dependsOn)) throw new Error(`dependency has no dependsOn array: ${reference}`);
    const targets = byReference.get(reference) ?? new Set();
    for (const target of dependency.dependsOn) {
      if (typeof target !== 'string' || target.length === 0) throw new Error(`dependency has an invalid target: ${reference}`);
      targets.add(target);
    }
    byReference.set(reference, targets);
  }
  return [...byReference.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([ref, targets]) => ({ ref, dependsOn: [...targets].sort() }));
}

const source = process.argv[2];
if (!source) {
  console.error('Usage: normalize-sbom.mjs RAW_SBOM.cdx.json');
  process.exit(2);
}

try {
  const document = JSON.parse(await readFile(resolve(source), 'utf8'));
  if (!Array.isArray(document.components) || !Array.isArray(document.dependencies)) {
    throw new Error('SBOM components and dependencies must be arrays');
  }
  document.components = canonicalComponents(document.components);
  document.dependencies = canonicalDependencies(document.dependencies);
  process.stdout.write(`${JSON.stringify(document, null, 2)}\n`);
} catch (error) {
  console.error(`FAIL: ${error.message}`);
  process.exit(1);
}
