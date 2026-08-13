#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import {
  assertRegularAndroidArtifact,
  canonicalAndroidEvidence,
  parseDecodedAndroidXml,
  readBoundedAndroidZip,
  sha256AndroidEvidence,
} from './android-release-scan.mjs';
import {
  fstatWithBoundedRetry,
  unlinkAuthenticatedCreatedPath,
} from './android-build-control.mjs';

const PACKAGE_NAME = 'com.neryth.cmms';
const NETWORK_RESOURCE = 'neryth_network_security_config';
const NETWORK_ENTRY = `res/xml/${NETWORK_RESOURCE}.xml`;
const CA_RESOURCE = 'neryth_e2e_ca';
const CA_ENTRY = `res/raw/${CA_RESOURCE}.crt`;
const BUNDLE_ENTRY = 'assets/index.android.bundle';
const MAX_DEBUG_APK_BYTES = 192 * 1024 * 1024;
const MAX_DEBUG_UNCOMPRESSED_BYTES = 512 * 1024 * 1024;
const MAX_DEBUG_BUNDLE_BYTES = 32 * 1024 * 1024;
const MAX_NATIVE_LIBRARY_BYTES = 32 * 1024 * 1024;
const JAVA = '/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home/bin/java';
const APKANALYZER = '/opt/homebrew/share/android-commandlinetools/cmdline-tools/latest/bin/apkanalyzer';
const APKANALYZER_JAR = '/opt/homebrew/share/android-commandlinetools/cmdline-tools/latest/lib/apkanalyzer-classpath.jar';
const AAPT2 = '/opt/homebrew/share/android-commandlinetools/build-tools/36.0.0/aapt2';
const TOOL_FILES = Object.freeze([
  [JAVA, '77ddcbc036c6f6261d2583725018a6a45a2385d5339deea14e53cb8d91086192'],
  [APKANALYZER, '4574a128bdb0b2787008b0bac0cbf63c52b11fb1c8c751c903f31bbc23956eb6'],
  [APKANALYZER_JAR, '6569cf37ed9481aac7b3f6f563fd6cfbe46395dd2d59885ee1174dba9bad063a'],
  [AAPT2, 'a8844d4089b442b034aed8953deee1893253053c900e03141ae7173e3edd8157'],
]);

function compareEvidencePaths(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function exactAttributes(node, expected) {
  const observed = node?.attributes ?? {};
  return canonicalAndroidEvidence(observed) === canonicalAndroidEvidence(expected);
}

function debugManifestContract(xml) {
  const root = parseDecodedAndroidXml(xml);
  const applications = root.children.filter((node) => node.name === 'application');
  if (root.name !== 'manifest' || root.attributes.package !== PACKAGE_NAME
      || applications.length !== 1) {
    throw new Error('Debug APK manifest package is invalid');
  }
  const attributes = applications[0].attributes;
  const networkReference = attributes['android:networkSecurityConfig'];
  if (attributes['android:debuggable'] !== 'true'
      || attributes['android:usesCleartextTraffic'] !== 'false'
      || !/^@ref\/0x[0-9a-f]{8}$/.test(networkReference ?? '')) {
    throw new Error('Debug APK manifest transport boundary is invalid');
  }
  return {
    package: PACKAGE_NAME,
    debuggable: true,
    usesCleartextTraffic: false,
    networkSecurityConfig: `@xml/${NETWORK_RESOURCE}`,
    packagedReference: networkReference,
  };
}

function debugNetworkContract(xml) {
  const root = parseDecodedAndroidXml(xml);
  if (root.name !== 'network-security-config' || !exactAttributes(root, {})
      || root.children.length !== 2) {
    throw new Error('Debug network security root is invalid');
  }
  const [base, overrides] = root.children;
  const baseAnchors = base?.children?.[0];
  const system = baseAnchors?.children?.[0];
  const debugAnchors = overrides?.children?.[0];
  const runCa = debugAnchors?.children?.[0];
  const packagedRunCaReference = runCa?.attributes?.src;
  if (base?.name !== 'base-config'
      || !exactAttributes(base, { cleartextTrafficPermitted: 'false' })
      || base.children.length !== 1
      || baseAnchors?.name !== 'trust-anchors' || !exactAttributes(baseAnchors, {})
      || baseAnchors.children.length !== 1
      || system?.name !== 'certificates' || !exactAttributes(system, { src: 'system' })
      || system.children.length !== 0
      || overrides?.name !== 'debug-overrides' || !exactAttributes(overrides, {})
      || overrides.children.length !== 1
      || debugAnchors?.name !== 'trust-anchors' || !exactAttributes(debugAnchors, {})
      || debugAnchors.children.length !== 1
      || runCa?.name !== 'certificates'
      || !/^@ref\/0x[0-9a-f]{8}$/.test(packagedRunCaReference ?? '')
      || !exactAttributes(runCa, { src: packagedRunCaReference })
      || runCa.children.length !== 0) {
    throw new Error('Debug network security trust boundary is invalid');
  }
  return {
    cleartextTrafficPermitted: false,
    trustAnchors: ['system'],
    debugTrustAnchors: [`@raw/${CA_RESOURCE}`],
    packagedRunCaReference,
    userCaTrusted: false,
  };
}

function resolveNetworkPath(resourcesText, packagedReference) {
  const resourceId = packagedReference.slice('@ref/'.length);
  const lines = resourcesText.split(/\r?\n/);
  const headers = lines
    .map((line, index) => ({
      index,
      match: /^\s+resource (0x[0-9a-f]{8}) xml\/([A-Za-z0-9._-]+)$/.exec(line),
    }))
    .filter(({ match }) => match?.[2] === NETWORK_RESOURCE);
  if (headers.length !== 1 || headers[0].match[1] !== resourceId) {
    throw new Error('Debug APK manifest network reference is not bound to the reviewed resource');
  }
  const files = [];
  for (let index = headers[0].index + 1; index < lines.length; index += 1) {
    if (/^\s+(?:resource|type|package)\b/.test(lines[index])) break;
    const file = /^\s+\(([^)]*)\) \(file\) (res\/xml\/[A-Za-z0-9._-]{1,96}\.xml) type=XML$/.exec(
      lines[index],
    );
    if (file) files.push({ configuration: file[1], path: file[2] });
  }
  if (files.length !== 1 || files[0].configuration !== '' || files[0].path !== NETWORK_ENTRY) {
    throw new Error('Debug APK resolves an alternate network security configuration');
  }
  return files[0].path;
}

function resolveRunCaPath(resourcesText, packagedReference) {
  const resourceId = packagedReference.slice('@ref/'.length);
  const lines = resourcesText.split(/\r?\n/);
  const headers = lines
    .map((line, index) => ({
      index,
      match: /^\s+resource (0x[0-9a-f]{8}) raw\/([A-Za-z0-9._-]+)$/.exec(line),
    }))
    .filter(({ match }) => match?.[2] === CA_RESOURCE);
  if (headers.length !== 1 || headers[0].match[1] !== resourceId) {
    throw new Error('Debug APK network config run CA reference is not bound to the reviewed resource');
  }
  const files = [];
  for (let index = headers[0].index + 1; index < lines.length; index += 1) {
    if (/^\s+(?:resource|type|package)\b/.test(lines[index])) break;
    const file = /^\s+\(([^)]*)\) \(file\) (res\/raw\/[A-Za-z0-9._-]{1,96})$/.exec(lines[index]);
    if (file) files.push({ configuration: file[1], path: file[2] });
  }
  if (files.length !== 1 || files[0].configuration !== '' || files[0].path !== CA_ENTRY) {
    throw new Error('Debug APK resolves an alternate run CA resource');
  }
  return files[0].path;
}

function defaultDecoders() {
  for (const [file, expected] of TOOL_FILES) {
    assertRegularAndroidArtifact(file, 64 * 1024 * 1024, 'Pinned Android debug scan tool');
    if (sha256AndroidEvidence(fs.readFileSync(file)) !== expected) {
      throw new Error(`Pinned Android debug scan tool changed: ${path.basename(file)}`);
    }
  }
  const environment = {
    ...process.env,
    JAVA_HOME: path.dirname(path.dirname(JAVA)),
  };
  return {
    toolchain: {
      apkanalyzerSha256: TOOL_FILES[1][1],
      aapt2Sha256: TOOL_FILES[3][1],
    },
    manifest: (apk) => execFileSync(APKANALYZER, ['manifest', 'print', apk], {
      encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, env: environment,
    }),
    resources: (apk) => execFileSync(AAPT2, ['dump', 'resources', apk], {
      encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    }),
    network: (apk, resourcePath) => execFileSync(
      APKANALYZER,
      ['resources', 'xml', '--file', resourcePath, apk],
      { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, env: environment },
    ),
  };
}

function caContract(entries, expectedCaFile) {
  assertRegularAndroidArtifact(expectedCaFile, 65_536, 'Disposable run CA');
  const expectedPem = fs.readFileSync(expectedCaFile);
  let certificate;
  try {
    certificate = new crypto.X509Certificate(expectedPem);
  } catch {
    throw new Error('Disposable run CA is not a valid X.509 certificate');
  }
  if (!certificate.ca) throw new Error('Disposable run certificate is not a CA');
  const expectedDer = certificate.raw;
  const fingerprint = certificate.fingerprint256.replaceAll(':', '').toLowerCase();
  const fingerprintColon = fingerprint.match(/../g).join(':');
  const namedCaEntries = [...entries.keys()].filter((name) => /neryth_e2e_ca/i.test(name));
  if (namedCaEntries.length !== 1 || namedCaEntries[0] !== CA_ENTRY) {
    throw new Error('Debug APK raw CA resource is missing, renamed, or duplicated');
  }
  const packagedCa = entries.get(CA_ENTRY);
  if (!packagedCa.equals(expectedPem)) throw new Error('Debug APK raw CA bytes differ from the exact run CA');
  for (const [name, bytes] of entries) {
    if (name === CA_ENTRY) continue;
    if (bytes.includes(expectedPem) || bytes.includes(expectedDer)
        || bytes.includes(Buffer.from(fingerprint))
        || bytes.includes(Buffer.from(fingerprint.toUpperCase()))
        || bytes.includes(Buffer.from(fingerprintColon))
        || bytes.includes(Buffer.from(fingerprintColon.toUpperCase()))) {
      throw new Error(`Debug APK contains a moved run CA in ${name}`);
    }
    for (const match of bytes.toString('latin1').matchAll(
      /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g,
    )) {
      try {
        if (new crypto.X509Certificate(match[0]).raw.equals(expectedDer)) {
          throw new Error(`Debug APK contains a moved run CA in ${name}`);
        }
      } catch (error) {
        if (error.message.includes('moved run CA')) throw error;
      }
    }
  }
  return { packagedCa, fingerprint };
}

function nativeLibraryContract(entries) {
  const paths = [...entries.keys()]
    .filter((name) => /^lib\/[^/]+\/[^/]+\.so$/.test(name))
    .sort(compareEvidencePaths);
  const inventory = paths.map((libraryPath) => {
    const bytes = entries.get(libraryPath);
    return {
      path: libraryPath,
      abi: libraryPath.split('/')[1],
      uncompressedSize: bytes.length,
      sha256: sha256AndroidEvidence(bytes),
    };
  });
  const abis = [...new Set(inventory.map(({ abi }) => abi))].sort();
  if (inventory.length === 0 || canonicalAndroidEvidence(abis) !== '["arm64-v8a"]'
      || inventory.some(({ path: libraryPath, abi, uncompressedSize, sha256 }) =>
        !/^lib\/arm64-v8a\/lib[A-Za-z0-9._+-]{1,124}\.so$/.test(libraryPath)
        || abi !== 'arm64-v8a' || !Number.isSafeInteger(uncompressedSize)
        || uncompressedSize < 1 || uncompressedSize > MAX_NATIVE_LIBRARY_BYTES
        || !/^[0-9a-f]{64}$/.test(sha256))) {
    throw new Error('Debug APK native libraries are not exact arm64-v8a-only evidence');
  }
  return { abis, libraryCount: inventory.length, inventory };
}

export function nativeLibraryInventoryEvidence(scan) {
  const native = scan?.semantics?.nativeLibraries;
  const inventory = native?.inventory;
  if (scan?.schemaVersion !== 1 || scan?.status !== 'PASS' || scan?.package !== PACKAGE_NAME
      || canonicalAndroidEvidence(Object.keys(native ?? {}).sort())
        !== '["abis","inventory","libraryCount"]'
      || canonicalAndroidEvidence(native?.abis) !== '["arm64-v8a"]'
      || !Number.isSafeInteger(native?.libraryCount) || native.libraryCount < 1
      || !Array.isArray(inventory) || inventory.length !== native.libraryCount) {
    throw new Error('Android debug scan native library inventory is invalid');
  }
  let previous = '';
  for (const entry of inventory) {
    if (!entry || canonicalAndroidEvidence(Object.keys(entry).sort())
          !== '["abi","path","sha256","uncompressedSize"]'
        || !/^lib\/arm64-v8a\/lib[A-Za-z0-9._+-]{1,124}\.so$/.test(entry.path ?? '')
        || entry.abi !== 'arm64-v8a' || !Number.isSafeInteger(entry.uncompressedSize)
        || entry.uncompressedSize < 1 || entry.uncompressedSize > MAX_NATIVE_LIBRARY_BYTES
        || !/^[0-9a-f]{64}$/.test(entry.sha256 ?? '')
        || compareEvidencePaths(entry.path, previous) <= 0) {
      throw new Error('Android debug scan native library inventory is invalid');
    }
    previous = entry.path;
  }
  return {
    schemaVersion: 1,
    libraries: inventory.map((entry) => ({
      path: entry.path,
      abi: entry.abi,
      uncompressedSize: entry.uncompressedSize,
      sha256: entry.sha256,
    })),
  };
}

export function inspectAndroidDebugPackage({ apk, ca, decoders }) {
  const apkStat = assertRegularAndroidArtifact(
    apk,
    MAX_DEBUG_APK_BYTES,
    'Debug APK',
  );
  const archive = readBoundedAndroidZip(apk, MAX_DEBUG_UNCOMPRESSED_BYTES);
  if (!archive.entries.has('AndroidManifest.xml')
      || !archive.entries.has(NETWORK_ENTRY)
      || !archive.entries.has(BUNDLE_ENTRY)) {
    throw new Error('Debug APK lacks its exact manifest, network, or embedded bundle entry');
  }
  const bundle = archive.entries.get(BUNDLE_ENTRY);
  if (bundle.length === 0 || bundle.length > MAX_DEBUG_BUNDLE_BYTES) {
    throw new Error('Debug APK embedded bundle is empty or oversized');
  }
  const networkEntries = [...archive.entries.keys()].filter((name) =>
    name.endsWith(`/${NETWORK_RESOURCE}.xml`));
  if (networkEntries.length !== 1 || networkEntries[0] !== NETWORK_ENTRY) {
    throw new Error('Debug APK contains an alternate network security configuration');
  }
  const { packagedCa, fingerprint } = caContract(archive.entries, ca);
  const nativeLibraries = nativeLibraryContract(archive.entries);
  const active = decoders ?? defaultDecoders();
  const manifest = active.manifest(apk);
  const manifestSemantics = debugManifestContract(manifest);
  const resources = active.resources(apk);
  const networkPath = resolveNetworkPath(
    resources,
    manifestSemantics.packagedReference,
  );
  const network = active.network(apk, networkPath);
  const networkSemantics = debugNetworkContract(network);
  resolveRunCaPath(resources, networkSemantics.packagedRunCaReference);
  const inventory = [...archive.entries]
    .sort(([left], [right]) => compareEvidencePaths(left, right))
    .map(([name, bytes]) => ({ name, bytes: bytes.length, sha256: sha256AndroidEvidence(bytes) }));
  const scan = {
    schemaVersion: 1,
    status: 'PASS',
    package: PACKAGE_NAME,
    limits: {
      maxApkBytes: MAX_DEBUG_APK_BYTES,
      maxBundleBytes: MAX_DEBUG_BUNDLE_BYTES,
      maxUncompressedBytes: MAX_DEBUG_UNCOMPRESSED_BYTES,
    },
    toolchain: active.toolchain,
    apk: {
      file: 'neryth-debug.apk',
      bytes: apkStat.size,
      sha256: sha256AndroidEvidence(archive.archive),
      entryCount: inventory.length,
      uncompressedBytes: archive.total,
      entryInventorySha256: sha256AndroidEvidence(canonicalAndroidEvidence(inventory)),
      manifestSha256: sha256AndroidEvidence(manifest),
      networkSecurityConfigSha256: sha256AndroidEvidence(network),
      runCaResourceSha256: sha256AndroidEvidence(packagedCa),
      runCaFingerprintSha256: fingerprint,
      jsBundleBytes: bundle.length,
      jsBundleSha256: sha256AndroidEvidence(bundle),
    },
    semantics: {
      manifest: manifestSemantics,
      network: networkSemantics,
      ca: { exactPath: CA_ENTRY, exactBytes: true, movedMatches: 0 },
      nativeLibraries,
    },
  };
  return { scan, manifest, network, packagedCa, bundle };
}

function removeCreatedOutput(file, identity, io) {
  let current;
  try {
    current = io.lstatSync(file);
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  if (!identity || !current.isFile() || current.isSymbolicLink()
      || current.dev !== identity.dev || current.ino !== identity.ino) {
    throw new Error('Android debug scan cannot safely remove a changed output');
  }
  io.unlinkSync(file);
}

export function writePrivateAndroidDebugOutputs(outputs, io = fs) {
  const normalized = outputs.map(([file, value]) => [file, Buffer.from(value)]);
  const names = new Set();
  for (const [file] of normalized) {
    if (!path.isAbsolute(file) || names.has(file)) {
      throw new Error('Android debug scan output path is invalid or duplicated');
    }
    names.add(file);
    const parent = io.lstatSync(path.dirname(file));
    if (!parent.isDirectory() || parent.isSymbolicLink()) {
      throw new Error('Android debug scan output parent is unsafe');
    }
    try {
      io.lstatSync(file);
      throw new Error('Android debug scan output already exists');
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }

  const created = [];
  try {
    for (const [file, value] of normalized) {
      let descriptor;
      let identity;
      let record;
      try {
        descriptor = io.openSync(
          file,
          io.constants.O_WRONLY | io.constants.O_CREAT | io.constants.O_EXCL
            | io.constants.O_NOFOLLOW,
          0o600,
        );
        record = { file, descriptor, identity, expectedBytes: value, removed: false };
        created.push(record);
        io.fchmodSync(descriptor, 0o600);
        try {
          identity = fstatWithBoundedRetry(descriptor, 'new Android debug scan output', io);
          record.identity = identity;
        } catch (error) {
          const recoveryErrors = [error];
          try {
            io.closeSync(descriptor);
            descriptor = undefined;
            record.descriptor = undefined;
          } catch (closeError) {
            recoveryErrors.push(closeError);
          }
          if (descriptor === undefined) {
            try {
              unlinkAuthenticatedCreatedPath(
                file,
                Buffer.alloc(0),
                {
                  mode: 0o600,
                  uid: typeof process.getuid === 'function' ? process.getuid() : undefined,
                },
                'created-but-unverified debug scan output',
                io,
              );
              record.removed = true;
            } catch (cleanupError) {
              recoveryErrors.push(cleanupError);
            }
          }
          throw recoveryErrors.length === 1
            ? error
            : new AggregateError(
              recoveryErrors,
              'Android debug scan could not recover a created-but-unverified output',
            );
        }
        if (!identity.isFile() || identity.size !== 0) {
          throw new Error('Android debug scan output descriptor is unsafe');
        }
        io.writeFileSync(descriptor, value);
        io.fsyncSync(descriptor);
        const written = fstatWithBoundedRetry(descriptor, 'persisted Android debug scan output', io);
        if (written.dev !== identity.dev || written.ino !== identity.ino
            || written.size !== value.length || (written.mode & 0o777) !== 0o600) {
          throw new Error('Android debug scan output write is incomplete');
        }
      } finally {
        if (descriptor !== undefined) {
          io.closeSync(descriptor);
          record.descriptor = undefined;
        }
      }
      const retained = io.lstatSync(file);
      if (!retained.isFile() || retained.isSymbolicLink()
          || retained.dev !== identity.dev || retained.ino !== identity.ino
          || retained.size !== value.length || (retained.mode & 0o777) !== 0o600
          || !io.readFileSync(file).equals(value)) {
        throw new Error('Android debug scan output differs after its durable write');
      }
    }
  } catch (error) {
    const cleanupErrors = [];
    for (const record of created.reverse()) {
      if (record.removed) continue;
      try {
        if (record.descriptor !== undefined) io.closeSync(record.descriptor);
      } catch (closeError) {
        cleanupErrors.push(closeError);
      }
      try {
        removeCreatedOutput(record.file, record.identity, io);
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        [error, ...cleanupErrors],
        'Android debug scan output cleanup failed',
        { cause: error },
      );
    }
    throw error;
  }
}

export function createAndroidDebugEvidence({ apk, ca, decoders, outputs, io = fs }) {
  const evidence = inspectAndroidDebugPackage({ apk, ca, decoders });
  writePrivateAndroidDebugOutputs([
    [outputs.manifest, evidence.manifest],
    [outputs.network, evidence.network],
    [outputs.packagedCa, evidence.packagedCa],
    [outputs.nativeInventory,
      `${canonicalAndroidEvidence(nativeLibraryInventoryEvidence(evidence.scan))}\n`],
    [outputs.bundle, evidence.bundle],
    [outputs.scan, `${canonicalAndroidEvidence(evidence.scan)}\n`],
  ], io);
  return evidence.scan;
}

export function validateAndroidDebugScan({
  apk, ca, scan, manifest, network, packagedCa, bundle, decoders,
}) {
  assertRegularAndroidArtifact(scan, 1024 * 1024, 'Android debug scan');
  const expected = JSON.parse(fs.readFileSync(scan, 'utf8'));
  const actual = inspectAndroidDebugPackage({ apk, ca, decoders });
  if (canonicalAndroidEvidence(actual.scan) !== canonicalAndroidEvidence(expected)) {
    throw new Error('Android debug scan does not match retained package evidence');
  }
  for (const [file, bytes, label] of [
    [manifest, Buffer.from(actual.manifest), 'manifest'],
    [network, Buffer.from(actual.network), 'network security config'],
    [packagedCa, actual.packagedCa, 'run CA resource'],
    [bundle, actual.bundle, 'embedded JS bundle'],
  ]) {
    const maximum = label === 'embedded JS bundle' ? MAX_DEBUG_BUNDLE_BYTES : 4 * 1024 * 1024;
    assertRegularAndroidArtifact(file, maximum, `Retained Debug APK ${label}`);
    if (!fs.readFileSync(file).equals(bytes)) {
      throw new Error(`Retained Debug APK ${label} differs from package evidence`);
    }
  }
  return actual.scan;
}

function option(arguments_, name) {
  const index = arguments_.indexOf(name);
  const value = index >= 0 ? arguments_[index + 1] : '';
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  try {
    const arguments_ = process.argv.slice(2);
    const command = arguments_.shift();
    const input = {
      apk: option(arguments_, '--apk'),
      ca: option(arguments_, '--ca'),
    };
    if (command === 'create') {
      createAndroidDebugEvidence({
        ...input,
        outputs: {
          manifest: option(arguments_, '--manifest-output'),
          network: option(arguments_, '--network-output'),
          packagedCa: option(arguments_, '--ca-output'),
          nativeInventory: option(arguments_, '--native-inventory-output'),
          bundle: option(arguments_, '--bundle-output'),
          scan: option(arguments_, '--output'),
        },
      });
    } else if (command === 'validate') {
      validateAndroidDebugScan({
        ...input,
        scan: option(arguments_, '--scan'),
        manifest: option(arguments_, '--manifest'),
        network: option(arguments_, '--network'),
        packagedCa: option(arguments_, '--packaged-ca'),
        bundle: option(arguments_, '--bundle'),
      });
    } else {
      throw new Error('Expected create or validate');
    }
  } catch (error) {
    process.stderr.write(`Android debug scan failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
