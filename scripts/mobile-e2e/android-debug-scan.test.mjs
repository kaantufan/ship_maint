import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import {
  createAndroidDebugEvidence,
  inspectAndroidDebugPackage,
  nativeLibraryInventoryEvidence,
  validateAndroidDebugScan,
} from './android-debug-scan.mjs';

const MANIFEST = '<?xml version="1.0"?><manifest package="com.neryth.cmms"><application android:debuggable="true" android:usesCleartextTraffic="false" android:networkSecurityConfig="@ref/0x7f150008"/></manifest>';
const NETWORK = '<?xml version="1.0"?><network-security-config><base-config cleartextTrafficPermitted="false"><trust-anchors><certificates src="system"/></trust-anchors></base-config><debug-overrides><trust-anchors><certificates src="@ref/0x7f110002"/></trust-anchors></debug-overrides></network-security-config>';
const RESOURCES = `
package 0 id=0x7f name=com.neryth.cmms
  type xml id=0x15 entryCount=1
    resource 0x7f150008 xml/neryth_network_security_config
      () (file) res/xml/neryth_network_security_config.xml type=XML
  type raw id=0x11 entryCount=1
    resource 0x7f110002 raw/neryth_e2e_ca
      () (file) res/raw/neryth_e2e_ca.crt
`;

const CRC_TABLE = new Uint32Array(256).map((_value, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit += 1) {
    crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
  }
  return crc >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function storedZip(file, entries) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, value] of entries) {
    const nameBytes = Buffer.from(name);
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
    const crc = crc32(bytes);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(bytes.length, 18);
    localHeader.writeUInt32LE(bytes.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    local.push(localHeader, nameBytes, bytes);
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x031e, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(bytes.length, 20);
    centralHeader.writeUInt32LE(bytes.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt32LE((0o100600 << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    central.push(centralHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + bytes.length;
  }
  const centralBytes = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBytes.length, 12);
  eocd.writeUInt32LE(offset, 16);
  fs.writeFileSync(file, Buffer.concat([...local, centralBytes, eocd]), { mode: 0o600 });
}

function zipWithDeflatedEntries(file, entries, deflatedNames) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, value] of entries) {
    const nameBytes = Buffer.from(name);
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
    const method = deflatedNames.has(name) ? 8 : 0;
    const compressedBytes = method === 8 ? zlib.deflateRawSync(bytes) : bytes;
    const crc = crc32(bytes);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressedBytes.length, 18);
    localHeader.writeUInt32LE(bytes.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    local.push(localHeader, nameBytes, compressedBytes);
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x031e, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressedBytes.length, 20);
    centralHeader.writeUInt32LE(bytes.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt32LE((0o100600 << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    central.push(centralHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + compressedBytes.length;
  }
  const centralBytes = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBytes.length, 12);
  eocd.writeUInt32LE(offset, 16);
  fs.writeFileSync(file, Buffer.concat([...local, centralBytes, eocd]), { mode: 0o600 });
}

function outputPaths(root) {
  return {
    manifest: path.join(root, 'manifest.xml'),
    network: path.join(root, 'network.xml'),
    packagedCa: path.join(root, 'packaged-ca.crt'),
    nativeInventory: path.join(root, 'native-inventory.json'),
    bundle: path.join(root, 'index.android.bundle'),
    scan: path.join(root, 'scan.json'),
  };
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-debug-scan-'));
  fs.chmodSync(root, 0o700);
  const apk = path.join(root, 'debug.apk');
  const ca = path.join(root, 'run-ca.pem');
  const key = path.join(root, 'run-ca.key');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '1',
    '-subj', '/CN=Neryth debug scan test CA',
    '-addext', 'basicConstraints=critical,CA:TRUE',
    '-keyout', key, '-out', ca,
  ], { stdio: 'ignore' });
  fs.rmSync(key);
  const caBytes = fs.readFileSync(ca);
  const entries = [
    ['AndroidManifest.xml', 'compiled-debug-manifest'],
    ['res/xml/neryth_network_security_config.xml', 'compiled-debug-network'],
    ['res/raw/neryth_e2e_ca.crt', caBytes],
    ['assets/index.android.bundle', 'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG'],
    ['lib/arm64-v8a/libneryth.so', 'arm64-native-library'],
  ];
  storedZip(apk, entries);
  const xml = { manifest: MANIFEST, network: NETWORK, resources: RESOURCES };
  const decoders = {
    toolchain: { apkanalyzerSha256: 'a'.repeat(64), aapt2Sha256: 'b'.repeat(64) },
    manifest: () => xml.manifest,
    resources: () => xml.resources,
    network: (_apk, resourcePath) => {
      assert.equal(resourcePath, 'res/xml/neryth_network_security_config.xml');
      return xml.network;
    },
  };
  return { root, apk, ca, caBytes, entries, xml, decoders };
}

test('debug scan binds packaged manifest resource table, strict trust config and exact run CA', () => {
  const state = fixture();
  try {
    const evidence = inspectAndroidDebugPackage(state);
    assert.equal(evidence.scan.status, 'PASS');
    assert.equal(evidence.scan.semantics.manifest.usesCleartextTraffic, false);
    assert.equal(evidence.scan.semantics.network.userCaTrusted, false);
    assert.equal(evidence.scan.semantics.network.packagedRunCaReference, '@ref/0x7f110002');
    assert.equal(evidence.scan.semantics.ca.exactBytes, true);
    const expectedLibrary = {
      path: 'lib/arm64-v8a/libneryth.so',
      abi: 'arm64-v8a',
      uncompressedSize: Buffer.byteLength('arm64-native-library'),
      sha256: crypto.createHash('sha256').update('arm64-native-library').digest('hex'),
    };
    assert.deepEqual(evidence.scan.semantics.nativeLibraries, {
      abis: ['arm64-v8a'], libraryCount: 1, inventory: [expectedLibrary],
    });
    assert.deepEqual(nativeLibraryInventoryEvidence(evidence.scan), {
      schemaVersion: 1, libraries: [expectedLibrary],
    });
    assert.deepEqual(evidence.packagedCa, state.caBytes);

    const scan = path.join(state.root, 'scan.json');
    const manifest = path.join(state.root, 'manifest.xml');
    const network = path.join(state.root, 'network.xml');
    const packagedCa = path.join(state.root, 'packaged-ca.crt');
    const bundle = path.join(state.root, 'index.android.bundle');
    fs.writeFileSync(scan, JSON.stringify(evidence.scan), { mode: 0o600 });
    fs.writeFileSync(manifest, evidence.manifest, { mode: 0o600 });
    fs.writeFileSync(network, evidence.network, { mode: 0o600 });
    fs.writeFileSync(packagedCa, evidence.packagedCa, { mode: 0o600 });
    fs.writeFileSync(bundle, evidence.bundle, { mode: 0o600 });
    assert.equal(validateAndroidDebugScan({
      ...state, scan, manifest, network, packagedCa, bundle,
    }).status, 'PASS');
  } finally {
    fs.rmSync(state.root, { recursive: true, force: true });
  }
});

test('debug scan emits the exact validated bundle through private transactional outputs', () => {
  const state = fixture();
  try {
    const outputs = outputPaths(state.root);
    const scan = createAndroidDebugEvidence({ ...state, outputs });
    const bundle = fs.readFileSync(outputs.bundle);
    assert.equal(bundle.toString(), 'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG');
    assert.equal(fs.statSync(outputs.bundle).mode & 0o777, 0o600);
    assert.equal(scan.apk.jsBundleBytes, bundle.length);
    assert.equal(scan.apk.jsBundleSha256, crypto.createHash('sha256').update(bundle).digest('hex'));
    assert.equal(
      validateAndroidDebugScan({
        ...state,
        scan: outputs.scan,
        manifest: outputs.manifest,
        network: outputs.network,
        packagedCa: outputs.packagedCa,
        bundle: outputs.bundle,
      }).status,
      'PASS',
    );
  } finally {
    fs.rmSync(state.root, { recursive: true, force: true });
  }
});

test('debug scan rejects unsafe bundles before creating any output', () => {
  const mutations = [
    (state) => zipWithDeflatedEntries(
      state.apk,
      state.entries.map(([name, value]) => [
        name, name === 'assets/index.android.bundle' ? Buffer.alloc(4 * 1024 * 1024) : value,
      ]),
      new Set(['assets/index.android.bundle']),
    ),
    (state) => storedZip(state.apk, state.entries.map(([name, value]) => [
      name, name === 'assets/index.android.bundle' ? Buffer.alloc((32 * 1024 * 1024) + 1) : value,
    ])),
    (state) => storedZip(state.apk, [...state.entries, [
      'assets/index.android.bundle', 'duplicate-bundle',
    ]]),
    (state) => {
      storedZip(state.apk, state.entries);
      const archive = fs.readFileSync(state.apk);
      const marker = archive.indexOf(Buffer.from('NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG'));
      archive[marker] ^= 0xff;
      fs.writeFileSync(state.apk, archive);
    },
    (state) => {
      storedZip(state.apk, state.entries);
      fs.truncateSync(state.apk, fs.statSync(state.apk).size - 1);
    },
  ];
  for (const mutate of mutations) {
    const state = fixture();
    try {
      mutate(state);
      const outputs = outputPaths(state.root);
      assert.throws(() => createAndroidDebugEvidence({ ...state, outputs }));
      assert.deepEqual(
        Object.values(outputs).filter((file) => fs.existsSync(file)),
        [],
      );
    } finally {
      fs.rmSync(state.root, { recursive: true, force: true });
    }
  }
});

test('debug scan rejects a symlink output and cleans a partial transactional write', () => {
  const symlinkState = fixture();
  try {
    const outputs = outputPaths(symlinkState.root);
    const victim = path.join(symlinkState.root, 'victim');
    fs.writeFileSync(victim, 'unchanged');
    fs.symlinkSync(victim, outputs.bundle);
    assert.throws(
      () => createAndroidDebugEvidence({ ...symlinkState, outputs }),
      /output already exists/,
    );
    assert.equal(fs.readFileSync(victim, 'utf8'), 'unchanged');
    assert.deepEqual(
      Object.values(outputs).filter((file) => file !== outputs.bundle && fs.existsSync(file)),
      [],
    );
  } finally {
    fs.rmSync(symlinkState.root, { recursive: true, force: true });
  }

  const partialState = fixture();
  try {
    const outputs = outputPaths(partialState.root);
    let writes = 0;
    const io = {
      ...fs,
      constants: fs.constants,
      writeFileSync(descriptor, value) {
        writes += 1;
        if (writes === 5) {
          fs.writeSync(descriptor, Buffer.from(value).subarray(0, 8));
          throw new Error('injected partial bundle write');
        }
        fs.writeFileSync(descriptor, value);
      },
    };
    assert.throws(
      () => createAndroidDebugEvidence({ ...partialState, outputs, io }),
      /injected partial bundle write/,
    );
    assert.deepEqual(
      Object.values(outputs).filter((file) => fs.existsSync(file)),
      [],
    );
  } finally {
    fs.rmSync(partialState.root, { recursive: true, force: true });
  }
});

test('debug scan removes a created output after persistent initial fstat failure', () => {
  const state = fixture();
  try {
    const outputs = outputPaths(state.root);
    const originalOpen = fs.openSync.bind(fs);
    const originalFstat = fs.fstatSync.bind(fs);
    let outputFd;
    let failures = 0;
    const io = {
      ...fs,
      constants: fs.constants,
      openSync(candidate, ...args) {
        const fd = originalOpen(candidate, ...args);
        if (candidate === outputs.manifest) outputFd = fd;
        return fd;
      },
      fstatSync(fd, ...args) {
        if (fd === outputFd && failures < 3) {
          failures += 1;
          const error = new Error(`injected initial manifest fstat failure ${failures}`);
          error.code = 'EIO';
          throw error;
        }
        return originalFstat(fd, ...args);
      },
    };
    assert.throws(
      () => createAndroidDebugEvidence({ ...state, outputs, io }),
      /could not identify new Android debug scan output/,
    );
    assert.equal(failures, 3, 'the bounded initial fstat window did not fail');
    assert.throws(() => originalFstat(outputFd), /EBADF/);
    assert.deepEqual(
      Object.values(outputs).filter((file) => fs.existsSync(file)),
      [],
      'created-but-unverified output survived cleanup',
    );
  } finally {
    fs.rmSync(state.root, { recursive: true, force: true });
  }
});

test('debug scan hashes a native library larger than the child-process default buffer', () => {
  const state = fixture();
  try {
    const bytes = Buffer.alloc((1024 * 1024) + 4096, 0x5a);
    storedZip(state.apk, state.entries.map(([name, value]) => [
      name,
      name === 'lib/arm64-v8a/libneryth.so' ? bytes : value,
    ]));
    const evidence = inspectAndroidDebugPackage(state);
    assert.deepEqual(evidence.scan.semantics.nativeLibraries.inventory, [{
      path: 'lib/arm64-v8a/libneryth.so',
      abi: 'arm64-v8a',
      uncompressedSize: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    }]);
  } finally {
    fs.rmSync(state.root, { recursive: true, force: true });
  }
});

test('debug scan uses deterministic code-unit ordering for mixed-case and punctuation paths', () => {
  const state = fixture();
  try {
    const libraries = [
      ['lib/arm64-v8a/liba.so', 'a'],
      ['lib/arm64-v8a/libB.so', 'B'],
      ['lib/arm64-v8a/lib_under.so', 'underscore'],
      ['lib/arm64-v8a/lib+plus.so', 'plus'],
    ];
    storedZip(state.apk, [
      ...state.entries.filter(([name]) => !name.startsWith('lib/')),
      ...libraries,
    ]);
    const evidence = inspectAndroidDebugPackage(state);
    assert.deepEqual(
      evidence.scan.semantics.nativeLibraries.inventory.map(({ path: libraryPath }) => libraryPath),
      [
        'lib/arm64-v8a/lib+plus.so',
        'lib/arm64-v8a/libB.so',
        'lib/arm64-v8a/lib_under.so',
        'lib/arm64-v8a/liba.so',
      ],
    );
    assert.deepEqual(
      nativeLibraryInventoryEvidence(evidence.scan).libraries,
      evidence.scan.semantics.nativeLibraries.inventory,
    );
    assert.doesNotMatch(
      fs.readFileSync(new URL('./android-debug-scan.mjs', import.meta.url), 'utf8'),
      /localeCompare/,
    );
  } finally {
    fs.rmSync(state.root, { recursive: true, force: true });
  }
});

test('debug scan rejects absent, mixed, x86 and 32-bit native library inventories', () => {
  const cases = [
    (state) => state.entries.filter(([name]) => !name.startsWith('lib/')),
    (state) => [...state.entries, ['lib/x86_64/libneryth.so', 'x86-native-library']],
    (state) => state.entries.map(([name, bytes]) => [
      name === 'lib/arm64-v8a/libneryth.so' ? 'lib/x86/libneryth.so' : name,
      bytes,
    ]),
    (state) => state.entries.map(([name, bytes]) => [
      name === 'lib/arm64-v8a/libneryth.so' ? 'lib/armeabi-v7a/libneryth.so' : name,
      bytes,
    ]),
    (state) => state.entries.map(([name, bytes]) => [
      name === 'lib/arm64-v8a/libneryth.so' ? 'lib/arm64-v8a/libcaf\u00e9.so' : name,
      bytes,
    ]),
    (state) => state.entries.map(([name, bytes]) => [
      name === 'lib/arm64-v8a/libneryth.so' ? 'lib/arm64-v8a/libcafe\u0301.so' : name,
      bytes,
    ]),
    (state) => state.entries.map(([name, bytes]) => [
      name === 'lib/arm64-v8a/libneryth.so' ? 'lib/arm64-v8a/lib!bang.so' : name,
      bytes,
    ]),
  ];
  for (const entries of cases) {
    const state = fixture();
    try {
      storedZip(state.apk, entries(state));
      assert.throws(
        () => inspectAndroidDebugPackage(state),
        /native libraries are not exact arm64-v8a-only/,
      );
    } finally {
      fs.rmSync(state.root, { recursive: true, force: true });
    }
  }
});

test('debug scan rejects duplicate package paths and malformed native inventory semantics', () => {
  const state = fixture();
  try {
    storedZip(state.apk, [...state.entries, ['lib/arm64-v8a/libneryth.so', 'duplicate']]);
    assert.throws(() => inspectAndroidDebugPackage(state), /unsafe ZIP entry/);

    storedZip(state.apk, state.entries);
    const evidence = inspectAndroidDebugPackage(state);
    const mutations = [
      (scan) => { scan.semantics.nativeLibraries.inventory[0].path = 'lib/x86_64/libneryth.so'; },
      (scan) => { scan.semantics.nativeLibraries.inventory[0].abi = 'x86_64'; },
      (scan) => { scan.semantics.nativeLibraries.inventory[0].uncompressedSize = 0; },
      (scan) => { scan.semantics.nativeLibraries.inventory[0].sha256 = 'f'.repeat(63); },
      (scan) => { scan.semantics.nativeLibraries.inventory[0].unexpected = true; },
      (scan) => {
        scan.semantics.nativeLibraries.inventory.push(
          globalThis.structuredClone(scan.semantics.nativeLibraries.inventory[0]),
        );
        scan.semantics.nativeLibraries.libraryCount = 2;
      },
    ];
    for (const mutate of mutations) {
      const scan = globalThis.structuredClone(evidence.scan);
      mutate(scan);
      assert.throws(
        () => nativeLibraryInventoryEvidence(scan),
        /native library inventory is invalid/,
      );
    }
  } finally {
    fs.rmSync(state.root, { recursive: true, force: true });
  }
});

test('debug scan rejects cleartext, user trust and a wrong or moved resource reference', () => {
  const cases = [
    (state) => { state.xml.manifest = MANIFEST.replace('usesCleartextTraffic="false"', 'usesCleartextTraffic="true"'); },
    (state) => { state.xml.network = NETWORK.replace('src="system"', 'src="user"'); },
    (state) => { state.xml.manifest = MANIFEST.replace('0x7f150008', '0x7f150009'); },
    (state) => { state.xml.resources = RESOURCES.replace('res/xml/neryth_network_security_config.xml', 'res/xml-v35/neryth_network_security_config.xml'); },
    (state) => { state.xml.network = NETWORK.replace('0x7f110002', '0x7f110003'); },
    (state) => { state.xml.resources = RESOURCES.replace('res/raw/neryth_e2e_ca.crt', 'res/raw-v35/neryth_e2e_ca.crt'); },
    (state) => {
      storedZip(state.apk, [
        ...state.entries,
        ['res/xml-v35/neryth_network_security_config.xml', 'alternate-network'],
      ]);
    },
  ];
  for (const mutate of cases) {
    const state = fixture();
    try {
      mutate(state);
      assert.throws(() => inspectAndroidDebugPackage(state));
    } finally {
      fs.rmSync(state.root, { recursive: true, force: true });
    }
  }
});

test('debug scan rejects absent, wrong, renamed, duplicated and moved run CA evidence', () => {
  const mutations = [
    (state) => storedZip(state.apk, state.entries.filter(([name]) =>
      name !== 'res/raw/neryth_e2e_ca.crt')),
    (state) => storedZip(state.apk, state.entries.map(([name, bytes]) => [
      name,
      name === 'res/raw/neryth_e2e_ca.crt' ? 'wrong-ca' : bytes,
    ])),
    (state) => storedZip(state.apk, state.entries.map(([name, bytes]) => [
      name === 'res/raw/neryth_e2e_ca.crt' ? 'res/raw/renamed.crt' : name,
      bytes,
    ])),
    (state) => storedZip(state.apk, [...state.entries, ['res/raw/NERYTH_E2E_CA.pem', state.caBytes]]),
    (state) => storedZip(state.apk, [...state.entries, ['assets/innocent-copy.bin', state.caBytes]]),
  ];
  for (const mutate of mutations) {
    const state = fixture();
    try {
      mutate(state);
      assert.throws(() => inspectAndroidDebugPackage(state), /CA|run CA/);
    } finally {
      fs.rmSync(state.root, { recursive: true, force: true });
    }
  }
});

test('debug scan validation rejects scan hashes and retained package-derived artifact drift', () => {
  const state = fixture();
  try {
    const evidence = inspectAndroidDebugPackage(state);
    const scan = path.join(state.root, 'scan.json');
    const manifest = path.join(state.root, 'manifest.xml');
    const network = path.join(state.root, 'network.xml');
    const packagedCa = path.join(state.root, 'packaged-ca.crt');
    const bundle = path.join(state.root, 'index.android.bundle');
    const tampered = globalThis.structuredClone(evidence.scan);
    tampered.apk.sha256 = 'f'.repeat(64);
    fs.writeFileSync(scan, JSON.stringify(tampered), { mode: 0o600 });
    fs.writeFileSync(manifest, evidence.manifest, { mode: 0o600 });
    fs.writeFileSync(network, evidence.network, { mode: 0o600 });
    fs.writeFileSync(packagedCa, evidence.packagedCa, { mode: 0o600 });
    fs.writeFileSync(bundle, evidence.bundle, { mode: 0o600 });
    assert.throws(() => validateAndroidDebugScan({
      ...state, scan, manifest, network, packagedCa, bundle,
    }), /does not match/);
    for (const mutate of [
      (value) => { value.semantics.nativeLibraries.inventory[0].path = 'lib/arm64-v8a/libother.so'; },
      (value) => { value.semantics.nativeLibraries.inventory[0].uncompressedSize += 1; },
      (value) => { value.semantics.nativeLibraries.inventory[0].sha256 = 'e'.repeat(64); },
    ]) {
      const changed = globalThis.structuredClone(evidence.scan);
      mutate(changed);
      fs.writeFileSync(scan, JSON.stringify(changed), { mode: 0o600 });
      assert.throws(() => validateAndroidDebugScan({
        ...state, scan, manifest, network, packagedCa, bundle,
      }), /does not match/);
    }
    fs.writeFileSync(scan, JSON.stringify(evidence.scan), { mode: 0o600 });
    fs.appendFileSync(network, '<!-- drift -->');
    assert.throws(() => validateAndroidDebugScan({
      ...state, scan, manifest, network, packagedCa, bundle,
    }), /differs from package evidence/);
    fs.writeFileSync(network, evidence.network);
    fs.appendFileSync(bundle, 'bundle drift');
    assert.throws(() => validateAndroidDebugScan({
      ...state, scan, manifest, network, packagedCa, bundle,
    }), /differs from package evidence/);
    fs.writeFileSync(bundle, evidence.bundle);
    storedZip(state.apk, state.entries.map(([name, bytes]) => [
      name,
      name === 'lib/arm64-v8a/libneryth.so' ? 'changed-native-library' : bytes,
    ]));
    assert.throws(() => validateAndroidDebugScan({
      ...state, scan, manifest, network, packagedCa, bundle,
    }), /does not match/);
  } finally {
    fs.rmSync(state.root, { recursive: true, force: true });
  }
});
