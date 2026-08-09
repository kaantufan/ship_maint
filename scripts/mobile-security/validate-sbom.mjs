#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const supportedSpecVersions = new Set(['1.5', '1.6', '1.7']);
const repositoryRoot = resolve(new URL('../..', import.meta.url).pathname);

function packageNameFromLockPath(path, value) {
  if (typeof value?.name === 'string' && value.name.length > 0) return value.name;
  const marker = 'node_modules/';
  const index = path.lastIndexOf(marker);
  return index >= 0 ? path.slice(index + marker.length) : null;
}

function packageIdentity(path, value) {
  const name = packageNameFromLockPath(path, value);
  return name && typeof value?.version === 'string' && value.version.length > 0
    ? `${name}@${value.version}`
    : null;
}

function resolveDirectIdentity(lock, name) {
  const entry = lock.packages[`node_modules/${name}`];
  const resolved = entry?.link === true ? lock.packages[entry.resolved] : entry;
  return packageIdentity(`node_modules/${name}`, { ...resolved, name });
}

async function expectedLockContract() {
  const required = new Set();
  const allowed = new Set();
  const direct = new Map();
  for (const [lockPath, includeRoot] of [
    [`${repositoryRoot}/mobile/package-lock.json`, false],
    [`${repositoryRoot}/shared/package-lock.json`, true],
  ]) {
    const lock = JSON.parse(await readFile(lockPath, 'utf8'));
    if (!lock || ![2, 3].includes(lock.lockfileVersion) || lock.packages === null || typeof lock.packages !== 'object') {
      throw new Error(`${lockPath} is not a supported package-lock v2/v3 document`);
    }
    const rootPackage = lock.packages[''];
    const rootIdentity = `${rootPackage.name}@${rootPackage.version}`;
    const directNames = Object.keys({
      ...(rootPackage.dependencies ?? {}),
      ...(rootPackage.devDependencies ?? {}),
      ...(rootPackage.optionalDependencies ?? {}),
    });
    const directIdentities = directNames.map((name) => resolveDirectIdentity(lock, name));
    if (directIdentities.some((identity) => !identity)) throw new Error(`${lockPath} cannot resolve every direct dependency identity`);
    direct.set(rootIdentity, new Set(directIdentities));
    for (const [path, value] of Object.entries(lock.packages)) {
      if (path === '' && !includeRoot) continue;
      if (value?.link === true) continue;
      const identity = packageIdentity(path, value);
      if (!identity) continue;
      allowed.add(identity);
      if (value?.optional !== true) required.add(identity);
    }
  }
  return { required, allowed, direct };
}

export async function validateMobileSbom(path) {
  const errors = [];
  let raw;
  let document;
  try {
    raw = await readFile(resolve(path), 'utf8');
    if (Buffer.byteLength(raw, 'utf8') > 100 * 1024 * 1024) errors.push('SBOM exceeds the 100 MiB validation bound');
    document = JSON.parse(raw);
  } catch (error) {
    throw new Error(`SBOM is not readable JSON: ${error.message}`, { cause: error });
  }

  if (document.bomFormat !== 'CycloneDX') errors.push('bomFormat must be CycloneDX');
  if (!supportedSpecVersions.has(document.specVersion)) errors.push('unsupported CycloneDX specVersion');
  if (document.version !== 1) errors.push('CycloneDX document version must be 1');
  if (!/^urn:uuid:[0-9a-f-]{36}$/iu.test(document.serialNumber ?? '')) errors.push('CycloneDX serialNumber must be a UUID URN');
  if (!Array.isArray(document.components) || document.components.length === 0) errors.push('CycloneDX components must be nonempty');
  const root = document?.metadata?.component;
  if (!['application', 'library'].includes(root?.type)) errors.push('CycloneDX mobile root component type is invalid');
  if (root?.name !== 'mobile') errors.push('CycloneDX root component name must be mobile');
  if (typeof root?.version !== 'string' || root.version.length === 0) errors.push('CycloneDX root component version is required');
  if (root?.['bom-ref'] !== `@neryth/mobile@${root?.version ?? ''}`) errors.push('CycloneDX root bom-ref must bind @neryth/mobile and its version');
  if (root?.purl !== `pkg:npm/%40neryth/mobile@${root?.version ?? ''}`) errors.push('CycloneDX root purl must bind @neryth/mobile and its version');
  if (!Array.isArray(document.dependencies) || document.dependencies.length === 0) errors.push('CycloneDX dependencies must be nonempty');

  const components = Array.isArray(document.components) ? document.components : [];
  const componentRefs = components.map((component) => component?.['bom-ref']);
  if (componentRefs.some((reference) => typeof reference !== 'string' || reference.length === 0)) errors.push('every CycloneDX component requires a nonempty bom-ref');
  if (new Set(componentRefs).size !== componentRefs.length) errors.push('CycloneDX component bom-ref values must be unique');
  for (const [index, component] of components.entries()) {
    const reference = typeof component?.['bom-ref'] === 'string' ? component['bom-ref'] : '';
    const versionSeparator = reference.lastIndexOf('@');
    const identityName = versionSeparator > 0 ? reference.slice(0, versionSeparator) : '';
    const identityVersion = versionSeparator > 0 ? reference.slice(versionSeparator + 1) : '';
    const acceptedComponentNames = identityName.startsWith('@') ? new Set([identityName, identityName.split('/').at(-1)]) : new Set([identityName]);
    const expectedPurl = identityName && identityVersion
      ? `pkg:npm/${identityName.startsWith('@') ? `%40${identityName.slice(1)}` : identityName}@${identityVersion}`
      : '';
    if (!identityName || !acceptedComponentNames.has(component?.name) || component?.version !== identityVersion) errors.push(`component[${index}] bom-ref must bind its npm name and version`);
    if (!expectedPurl || component?.purl !== expectedPurl) errors.push(`component[${index}] purl must bind its npm identity`);
  }
  const dependencyEntries = Array.isArray(document.dependencies) ? document.dependencies : [];
  const dependencyRefs = dependencyEntries.map((dependency) => dependency?.ref);
  if (dependencyRefs.some((reference) => typeof reference !== 'string' || reference.length === 0)) errors.push('every CycloneDX dependency requires a nonempty ref');
  if (new Set(dependencyRefs).size !== dependencyRefs.length) errors.push('CycloneDX dependency refs must be unique');
  const knownRefs = new Set([root?.['bom-ref'], ...componentRefs]);
  for (const [index, dependency] of dependencyEntries.entries()) {
    if (!knownRefs.has(dependency?.ref)) errors.push(`dependency[${index}].ref does not resolve to the root or a component`);
    if (!Array.isArray(dependency?.dependsOn)) {
      errors.push(`dependency[${index}].dependsOn must be an array`);
      continue;
    }
    if (new Set(dependency.dependsOn).size !== dependency.dependsOn.length) errors.push(`dependency[${index}].dependsOn contains duplicates`);
    for (const reference of dependency.dependsOn) {
      if (!knownRefs.has(reference)) errors.push(`dependency[${index}] contains an unresolved dependsOn ref`);
    }
  }
  for (const reference of knownRefs) {
    if (typeof reference === 'string' && !dependencyRefs.includes(reference)) errors.push(`CycloneDX dependency graph omits ${reference}`);
  }

  try {
    const { required, allowed, direct } = await expectedLockContract();
    const actual = new Set([root?.['bom-ref'], ...componentRefs]);
    const missing = [...required].filter((identity) => !actual.has(identity));
    if (missing.length > 0) errors.push(`CycloneDX omits ${missing.length} mobile/shared lockfile package identity(s); first missing: ${missing.slice(0, 3).join(', ')}`);
    const unexpected = componentRefs.filter((identity) => !allowed.has(identity));
    if (unexpected.length > 0) errors.push(`CycloneDX contains ${unexpected.length} component(s) absent from the mobile/shared lockfiles; first unexpected: ${unexpected.slice(0, 3).join(', ')}`);
    for (const [rootRef, expectedDirect] of direct) {
      const entry = dependencyEntries.find((dependency) => dependency?.ref === rootRef);
      const actualDirect = new Set(entry?.dependsOn ?? []);
      const missingDirect = [...expectedDirect].filter((identity) => !actualDirect.has(identity));
      const unexpectedDirect = [...actualDirect].filter((identity) => !expectedDirect.has(identity));
      if (missingDirect.length > 0 || unexpectedDirect.length > 0) errors.push(`CycloneDX direct dependency graph drift for ${rootRef}`);
    }
  } catch (error) {
    errors.push(`lockfile completeness validation failed: ${error.message}`);
  }

  if (errors.length > 0) throw new Error(errors.join('; '));
  return { components: document.components.length, specVersion: document.specVersion };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const path = process.argv[2];
  if (!path) {
    console.error('Usage: validate-sbom.mjs MOBILE_SBOM.cdx.json');
    process.exit(2);
  }
  try {
    const result = await validateMobileSbom(path);
    console.log(`PASS: CycloneDX ${result.specVersion} mobile SBOM with ${result.components} component(s)`);
  } catch (error) {
    console.error(`FAIL: ${error.message}`);
    process.exit(1);
  }
}
