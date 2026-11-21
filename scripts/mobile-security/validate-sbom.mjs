#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { verifySessionFenceProvenance } from './neryth-session-fence-provenance.mjs';

const supportedSpecVersions = new Set(['1.5', '1.6', '1.7']);
const repositoryRoot = resolve(new URL('../..', import.meta.url).pathname);

function packageNameFromLockPath(path, value) {
  if (typeof value?.name === 'string' && value.name.length > 0) return value.name;
  if (path.startsWith('vendor/')) return path.slice('vendor/'.length);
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

function platformAllows(value) {
  const matches = (rules, current) => {
    if (!Array.isArray(rules) || rules.length === 0) return true;
    const denied = rules.filter((rule) => typeof rule === 'string' && rule.startsWith('!')).map((rule) => rule.slice(1));
    const allowed = rules.filter((rule) => typeof rule === 'string' && !rule.startsWith('!'));
    return !denied.includes(current) && (allowed.length === 0 || allowed.includes(current));
  };
  const linuxLibc = process.platform === 'linux'
    ? (process.report?.getReport?.()?.header?.glibcVersionRuntime ? 'glibc' : 'musl')
    : null;
  return matches(value?.os, process.platform)
    && matches(value?.cpu, process.arch)
    && (linuxLibc === null || matches(value?.libc, linuxLibc));
}

function resolvePackageEntry(lock, fromPath, dependencyName) {
  let current = fromPath;
  while (true) {
    const candidate = current ? `${current}/node_modules/${dependencyName}` : `node_modules/${dependencyName}`;
    const entry = lock.packages[candidate];
    if (entry) {
      if (entry.link === true) {
        const linked = lock.packages[entry.resolved];
        return linked ? { path: entry.resolved, value: linked, linkPath: candidate } : null;
      }
      return { path: candidate, value: entry, linkPath: null };
    }
    const nestedMarker = current.lastIndexOf('/node_modules/');
    if (nestedMarker >= 0) {
      current = current.slice(0, nestedMarker);
    } else if (current.startsWith('node_modules/') || current.startsWith('vendor/')) {
      current = '';
    } else {
      return null;
    }
  }
}

function dependencyDeclarations(value, includeDev) {
  const declarations = new Map();
  const add = (record, kind) => {
    for (const name of Object.keys(record ?? {})) declarations.set(name, kind);
  };
  add(value?.dependencies, 'required');
  if (includeDev) add(value?.devDependencies, 'dev');
  add(value?.optionalDependencies, 'optional');
  for (const name of Object.keys(value?.peerDependencies ?? {})) {
    const optionalPeer = value?.peerDependenciesMeta?.[name]?.optional === true;
    if (!declarations.has(name)) declarations.set(name, optionalPeer ? 'peer-optional' : 'peer');
  }
  return declarations;
}

async function expectedLockContract() {
  const required = new Set();
  const allowed = new Set();
  const edges = new Map();
  const localModule = await verifySessionFenceProvenance(repositoryRoot);
  const localIdentity = `${localModule.name}@${localModule.version}`;
  for (const [lockPath, includeRoot] of [
    [`${repositoryRoot}/mobile/package-lock.json`, false],
    [`${repositoryRoot}/shared/package-lock.json`, true],
  ]) {
    const lock = JSON.parse(await readFile(lockPath, 'utf8'));
    if (!lock || ![2, 3].includes(lock.lockfileVersion) || lock.packages === null || typeof lock.packages !== 'object') {
      throw new Error(`${lockPath} is not a supported package-lock v2/v3 document`);
    }
    const rootPackage = lock.packages[''];
    if (!rootPackage || typeof rootPackage.name !== 'string' || typeof rootPackage.version !== 'string') throw new Error(`${lockPath} root package identity is invalid`);
    const rootIdentity = `${rootPackage.name}@${rootPackage.version}`;
    for (const [path, value] of Object.entries(lock.packages)) {
      if (path === '' && !includeRoot) continue;
      if (value?.link === true) continue;
      const identity = packageIdentity(path, value);
      if (!identity) continue;
      allowed.add(identity);
      if (value?.optional !== true) required.add(identity);
    }
    for (const [path, value] of Object.entries(lock.packages)) {
      if (value?.link === true || path.startsWith('../')) continue;
      const sourceIdentity = path === ''
        ? rootIdentity
        : path === localModule.lockPath ? localIdentity : packageIdentity(path, value);
      if (!sourceIdentity) continue;
      const sourceEdges = edges.get(sourceIdentity) ?? new Set();
      for (const [dependencyName, kind] of dependencyDeclarations(value, path === '')) {
        const resolutionPath = path === localModule.lockPath ? 'node_modules/neryth-session-fence' : path;
        const resolved = resolvePackageEntry(lock, resolutionPath, dependencyName);
        const mayBeAbsent = kind === 'optional' || kind === 'peer-optional';
        if (!resolved) {
          if (!mayBeAbsent) throw new Error(`${lockPath} cannot resolve ${kind} edge ${sourceIdentity} -> ${dependencyName}`);
          continue;
        }
        if (!platformAllows(resolved.value)) {
          if (!mayBeAbsent && resolved.value?.optional !== true) throw new Error(`${lockPath} required edge ${sourceIdentity} -> ${dependencyName} is not valid on this platform`);
          continue;
        }
        const targetIdentity = packageIdentity(
          resolved.path,
          typeof resolved.value?.name === 'string' ? resolved.value : { ...resolved.value, name: dependencyName },
        );
        if (!targetIdentity) {
          if (!mayBeAbsent) throw new Error(`${lockPath} cannot identify ${kind} edge ${sourceIdentity} -> ${dependencyName}`);
          continue;
        }
        sourceEdges.add(targetIdentity);
      }
      edges.set(sourceIdentity, sourceEdges);
    }
  }
  required.add(localIdentity);
  allowed.add(localIdentity);
  return { required, allowed, edges, localModule };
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
    const { required, allowed, edges, localModule } = await expectedLockContract();
    const actual = new Set([root?.['bom-ref'], ...componentRefs]);
    const localIdentity = `${localModule.name}@${localModule.version}`;
    const localComponents = components.filter((component) => component?.['bom-ref'] === localIdentity);
    if (localComponents.length !== 1) errors.push('CycloneDX must contain exactly one reviewed local session-fence component');
    for (const component of localComponents) {
      const sourceHash = (component.properties ?? []).filter((property) => property?.name === 'neryth:source-tree-sha256');
      if (component.name !== localModule.name || sourceHash.length !== 1 || sourceHash[0]?.value !== localModule.treeSha256) {
        errors.push('CycloneDX local session-fence component does not bind the reviewed source tree hash');
      }
    }
    const missing = [...required].filter((identity) => !actual.has(identity));
    if (missing.length > 0) errors.push(`CycloneDX omits ${missing.length} mobile/shared lockfile package identity(s); first missing: ${missing.slice(0, 3).join(', ')}`);
    const unexpected = componentRefs.filter((identity) => !allowed.has(identity));
    if (unexpected.length > 0) errors.push(`CycloneDX contains ${unexpected.length} component(s) absent from the mobile/shared lockfiles; first unexpected: ${unexpected.slice(0, 3).join(', ')}`);
    for (const [sourceRef, declaredTargets] of edges) {
      if (!actual.has(sourceRef)) continue;
      const expectedTargets = new Set([...declaredTargets].filter((identity) => actual.has(identity)));
      const entry = dependencyEntries.find((dependency) => dependency?.ref === sourceRef);
      const actualDirect = new Set(entry?.dependsOn ?? []);
      const missingDirect = [...expectedTargets].filter((identity) => !actualDirect.has(identity));
      const unexpectedDirect = [...actualDirect].filter((identity) => !expectedTargets.has(identity));
      if (missingDirect.length > 0 || unexpectedDirect.length > 0) {
        const edgeKind = sourceRef === root?.['bom-ref'] || sourceRef === '@neryth/shared@1.0.0' ? 'direct' : 'transitive';
        errors.push(`CycloneDX ${edgeKind} dependency graph drift for ${sourceRef}; missing ${missingDirect.slice(0, 3).join(', ') || 'none'}; unexpected ${unexpectedDirect.slice(0, 3).join(', ') || 'none'}`);
      }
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
