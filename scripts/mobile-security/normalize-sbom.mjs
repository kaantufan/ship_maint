#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { verifySessionFenceProvenance } from './neryth-session-fence-provenance.mjs';

const repositoryRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));

function identityFromReference(reference) {
  if (typeof reference !== 'string') return null;
  const separator = reference.lastIndexOf('@');
  if (separator <= 0 || separator === reference.length - 1) return null;
  return { name: reference.slice(0, separator), version: reference.slice(separator + 1) };
}

function canonicalPurl(identity) {
  const encodedName = identity.name.startsWith('@') ? `%40${identity.name.slice(1)}` : identity.name;
  return `pkg:npm/${encodedName}@${identity.version}`;
}

function packageNameFromLockPath(path, value) {
  if (typeof value?.name === 'string' && value.name.length > 0) return value.name;
  if (path.startsWith('vendor/')) return path.slice('vendor/'.length);
  const marker = 'node_modules/';
  const index = path.lastIndexOf(marker);
  return index >= 0 ? path.slice(index + marker.length) : null;
}

function installedNameFromLockPath(path) {
  if (path.startsWith('vendor/')) return path.slice('vendor/'.length);
  const marker = 'node_modules/';
  const index = path.lastIndexOf(marker);
  return index >= 0 ? path.slice(index + marker.length) : null;
}

async function allowedNamesByReference() {
  const result = new Map();
  for (const relativePath of ['mobile/package-lock.json', 'shared/package-lock.json']) {
    const lock = JSON.parse(await readFile(resolve(repositoryRoot, relativePath), 'utf8'));
    for (const [path, value] of Object.entries(lock.packages ?? {})) {
      if (value?.link === true || typeof value?.version !== 'string') continue;
      if (!path) {
        if (typeof value?.name === 'string' && value.name.length > 0) {
          const reference = `${value.name}@${value.version}`;
          const names = result.get(reference) ?? new Set();
          names.add(value.name);
          if (value.name.startsWith('@')) names.add(value.name.split('/').at(-1));
          result.set(reference, names);
        }
        continue;
      }
      const packageName = packageNameFromLockPath(path, value);
      const installedName = installedNameFromLockPath(path);
      if (!packageName || !installedName) continue;
      const reference = `${packageName}@${value.version}`;
      const names = result.get(reference) ?? new Set();
      names.add(packageName);
      if (packageName.startsWith('@')) names.add(packageName.split('/').at(-1));
      names.add(installedName);
      result.set(reference, names);
    }
  }
  return result;
}

function stableArray(values) {
  const byValue = new Map();
  for (const value of values) byValue.set(JSON.stringify(value), value);
  return [...byValue.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([, value]) => value);
}

function mergeComponents(existing, candidate, identity) {
  if (existing.type !== candidate.type) throw new Error(`component ${candidate['bom-ref']} has conflicting types`);
  const merged = { ...existing, name: identity.name, version: identity.version, purl: canonicalPurl(identity) };
  const arrayKeys = new Set([
    ...Object.entries(existing).filter(([, value]) => Array.isArray(value)).map(([key]) => key),
    ...Object.entries(candidate).filter(([, value]) => Array.isArray(value)).map(([key]) => key),
  ]);
  for (const key of arrayKeys) merged[key] = stableArray([...(existing[key] ?? []), ...(candidate[key] ?? [])]);
  const canonicalKeys = new Set(['name', 'version', 'purl', 'scope', ...arrayKeys]);
  for (const key of new Set([...Object.keys(existing), ...Object.keys(candidate)])) {
    if (canonicalKeys.has(key)) continue;
    if (existing[key] === undefined) merged[key] = candidate[key];
    else if (candidate[key] !== undefined
      && JSON.stringify(existing[key]) !== JSON.stringify(candidate[key])) {
      throw new Error(`component ${candidate['bom-ref']} has conflicting ${key}`);
    }
  }
  if (existing.scope === 'required' || candidate.scope === 'required') merged.scope = 'required';
  else if (existing.scope === 'optional' || candidate.scope === 'optional') merged.scope = 'optional';
  return merged;
}

export async function normalizeMobileSbom(path) {
  const raw = await readFile(resolve(path), 'utf8');
  if (Buffer.byteLength(raw, 'utf8') > 100 * 1024 * 1024) throw new Error('SBOM exceeds the 100 MiB normalization bound');
  const document = JSON.parse(raw);
  if (!Array.isArray(document.components) || !Array.isArray(document.dependencies)) {
    throw new Error('CycloneDX components and dependencies must be arrays');
  }

  const allowedNames = await allowedNamesByReference();
  const localModule = await verifySessionFenceProvenance(repositoryRoot);
  const components = new Map();
  for (const component of document.components) {
    const reference = component?.['bom-ref'];
    const identity = identityFromReference(reference);
    if (!identity) throw new Error('CycloneDX component has an invalid bom-ref');
    if (component.version !== identity.version || component.purl !== canonicalPurl(identity)) {
      throw new Error(`component ${reference} conflicts with its npm identity`);
    }
    const isReviewedLocalModule = reference === `${localModule.name}@${localModule.version}`;
    if (!allowedNames.get(reference)?.has(component.name) && !(isReviewedLocalModule && component.name === localModule.name)) {
      throw new Error(`component ${reference} uses an unreviewed installed package name`);
    }
    let canonical = { ...component, name: identity.name, version: identity.version, purl: canonicalPurl(identity) };
    if (isReviewedLocalModule) {
      const propertyName = 'neryth:source-tree-sha256';
      const existing = (component.properties ?? []).filter((property) => property?.name === propertyName);
      if (existing.some((property) => property.value !== localModule.treeSha256)) {
        throw new Error(`component ${reference} has a conflicting local source hash`);
      }
      canonical = {
        ...canonical,
        properties: [...(component.properties ?? []).filter((property) => property?.name !== propertyName),
          { name: propertyName, value: localModule.treeSha256 }],
      };
    }
    const existing = components.get(reference);
    components.set(reference, existing ? mergeComponents(existing, canonical, identity) : canonical);
  }

  const dependencies = new Map();
  for (const entry of document.dependencies) {
    if (typeof entry?.ref !== 'string' || !Array.isArray(entry.dependsOn)) {
      throw new Error('CycloneDX dependency entry is invalid');
    }
    const targets = dependencies.get(entry.ref) ?? new Set();
    for (const target of entry.dependsOn) {
      if (typeof target !== 'string' || target.length === 0) throw new Error(`dependency ${entry.ref} has an invalid target`);
      targets.add(target);
    }
    dependencies.set(entry.ref, targets);
  }

  document.components = [...components.values()].sort((left, right) => left['bom-ref'].localeCompare(right['bom-ref']));
  document.dependencies = [...dependencies.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([ref, targets]) => ({ ref, dependsOn: [...targets].sort() }));
  return document;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const path = process.argv[2];
  if (!path) {
    console.error('Usage: normalize-sbom.mjs RAW_MOBILE_SBOM.cdx.json');
    process.exit(2);
  }
  try {
    const normalized = await normalizeMobileSbom(path);
    process.stdout.write(`${JSON.stringify(normalized, null, 2)}\n`);
  } catch (error) {
    console.error(`FAIL: ${error.message}`);
    process.exit(1);
  }
}
