import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import { scanAndroidReleasePackages, validateAndroidReleaseScan } from './android-release-scan.mjs';

const MANIFEST = '<?xml version="1.0"?><manifest package="com.neryth.cmms"><application android:debuggable="false" android:usesCleartextTraffic="false" android:networkSecurityConfig="@xml/neryth_network_security_config"/></manifest>';
const NETWORK = '<?xml version="1.0"?><network-security-config><base-config cleartextTrafficPermitted="false"><trust-anchors><certificates src="system"/></trust-anchors></base-config></network-security-config>';

const CRC_TABLE = new Uint32Array(256).map((_value, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit += 1) crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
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
  for (const [name, value, method = 0] of entries) {
    const nameBytes = Buffer.from(name);
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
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

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-release-scan-'));
  fs.chmodSync(root, 0o700);
  const apk = path.join(root, 'release.apk');
  const aab = path.join(root, 'release.aab');
  const ca = path.join(root, 'ca.pem');
  const key = path.join(root, 'ca.key');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '1',
    '-subj', '/CN=Neryth scan test CA', '-addext', 'basicConstraints=critical,CA:TRUE',
    '-keyout', key, '-out', ca,
  ], { stdio: 'ignore' });
  fs.rmSync(key);
  const bundle = 'production-release-bundle';
  const apkEntries = [
    ['AndroidManifest.xml', 'compiled-apk-manifest'],
    ['res/xml/neryth_network_security_config.xml', 'compiled-apk-network'],
    ['assets/index.android.bundle', bundle],
  ];
  const aabEntries = [
    ['base/manifest/AndroidManifest.xml', 'compiled-aab-manifest'],
    ['base/res/xml/neryth_network_security_config.xml', 'compiled-aab-network'],
    ['base/assets/index.android.bundle', bundle],
  ];
  storedZip(apk, apkEntries);
  storedZip(aab, aabEntries);
  const xml = { apkManifest: MANIFEST, apkNetwork: NETWORK, aabManifest: MANIFEST, aabNetwork: NETWORK };
  const decoders = {
    toolchain: {
      apkanalyzerSha256: 'a'.repeat(64), bundletoolVersion: '1.17.1',
      bundletoolClasspathSha256: 'b'.repeat(64), aabXmlDecoderSha256: 'c'.repeat(64),
    },
    apkManifest: () => xml.apkManifest,
    apkNetwork: () => xml.apkNetwork,
    aabManifest: () => xml.aabManifest,
    aabNetwork: () => xml.aabNetwork,
  };
  return { root, apk, aab, ca, apkEntries, aabEntries, xml, decoders };
}

test('release scan binds independent APK and AAB manifests, networks, bundles and entry inventories', () => {
  const state = fixture();
  try {
    const scan = scanAndroidReleasePackages(state);
    assert.equal(scan.status, 'PASS');
    assert.equal(
      scan.limits.maxAggregatePackageBytes,
      scan.limits.maxApkBytes + scan.limits.maxAabBytes,
    );
    assert.equal(
      scan.limits.maxAggregateUncompressedBytes,
      scan.limits.maxApkUncompressedBytes + scan.limits.maxAabUncompressedBytes,
    );
    assert.equal(scan.apk.jsBundleSha256, scan.aab.jsBundleSha256);
    assert.equal(scan.semantics.apkNetwork.cleartextTrafficPermitted, false);
    assert.equal(scan.semantics.aabManifest.debuggable, false);
    const scanFile = path.join(state.root, 'scan.json');
    fs.writeFileSync(scanFile, JSON.stringify(scan), { mode: 0o600 });
    assert.equal(validateAndroidReleaseScan({ ...state, scan: scanFile }).status, 'PASS');
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('release scan rejects a missing AAB and fake package-bound scan hashes', () => {
  const state = fixture();
  try {
    const scan = scanAndroidReleasePackages(state);
    const scanFile = path.join(state.root, 'scan.json');
    scan.apk.sha256 = 'f'.repeat(64);
    fs.writeFileSync(scanFile, JSON.stringify(scan), { mode: 0o600 });
    assert.throws(() => validateAndroidReleaseScan({ ...state, scan: scanFile }), /does not match/);
    fs.rmSync(state.aab);
    assert.throws(() => scanAndroidReleasePackages(state), /AAB/);
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('release scan rejects a marker in either package and a renamed or moved exact run CA', () => {
  for (const target of ['apk', 'aab']) {
    const state = fixture();
    try {
      const entries = target === 'apk' ? state.apkEntries : state.aabEntries;
      storedZip(state[target], [...entries, ['assets/renamed.dat', 'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG']]);
      assert.throws(() => scanAndroidReleasePackages(state), /disposable marker/);
    } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
  }
  for (const encoding of ['pem', 'der', 'fingerprint']) {
    const state = fixture();
    try {
      const pem = fs.readFileSync(state.ca);
      const parsed = new crypto.X509Certificate(pem);
      const certificate = encoding === 'pem' ? pem : encoding === 'der' ? parsed.raw : parsed.fingerprint256;
      storedZip(state.aab, [...state.aabEntries, [`base/res/raw/innocent_${encoding}.bin`, certificate]]);
      assert.throws(() => scanAndroidReleasePackages(state), /run CA/);
    } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
  }
});

test('release scan rejects iOS embedded controls inside stored and compressed APK or AAB entries', () => {
  const markers = [
    'NERYTH_DISPOSABLE_IOS_EMBEDDED_DEBUG',
    'NERYTH_DISPOSABLE_IOS_EMBEDDED_BUNDLE_BUILD',
    'EXPO_PUBLIC_NERYTH_IOS_E2E_EMBEDDED_DEBUG',
    'NERYTH_MOBILE_E2E_IOS_BUNDLE_SENTINEL',
  ];
  for (const target of ['apk', 'aab']) {
    const state = fixture();
    try {
      const entries = target === 'apk' ? state.apkEntries : state.aabEntries;
      for (const marker of markers) {
        for (const method of [0, 8]) {
          storedZip(state[target], [...entries, ['assets/renamed.dat', marker, method]]);
          assert.throws(() => scanAndroidReleasePackages(state), /disposable marker/,
            `${target}: ${marker}, ZIP method ${method}`);
        }
      }
    } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
  }
});

test('release scan rejects AAB cleartext, wrong package, bundle drift and alternate network variants', () => {
  const cases = [
    (state) => { state.xml.aabNetwork = NETWORK.replace('false', 'true'); },
    (state) => { state.xml.aabManifest = MANIFEST.replace('com.neryth.cmms', 'com.attacker.decoy'); },
    (state) => { storedZip(state.aab, state.aabEntries.map(([name, bytes]) => [name, name.endsWith('index.android.bundle') ? 'different' : bytes])); },
    (state) => { storedZip(state.aab, [...state.aabEntries, ['base/res/xml-v35/neryth_network_security_config.xml', 'alternate']]); },
    (state) => { storedZip(state.apk, [...state.apkEntries, ['res/xml-v35/neryth_network_security_config.xml', 'alternate']]); },
  ];
  for (const mutate of cases) {
    const state = fixture();
    try { mutate(state); assert.throws(() => scanAndroidReleasePackages(state)); }
    finally { fs.rmSync(state.root, { recursive: true, force: true }); }
  }
});

test('release scan fails closed on an oversized package before parsing', () => {
  const state = fixture();
  try {
    fs.truncateSync(state.apk, (192 * 1024 * 1024) + 1);
    assert.throws(() => scanAndroidReleasePackages(state), /oversized/);
    storedZip(state.apk, state.apkEntries);
    fs.truncateSync(state.apk, 180 * 1024 * 1024);
    fs.truncateSync(state.aab, 109 * 1024 * 1024);
    assert.throws(
      () => scanAndroidReleasePackages(state),
      (error) => {
        assert.doesNotMatch(error.message, /aggregate evidence bound/);
        return true;
      },
    );
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('release scan rejects excessive entry count and decompression ratio', () => {
  const countState = fixture();
  try {
    storedZip(countState.apk, Array.from({ length: 2_001 }, (_value, index) => [
      `assets/count-${index}.txt`,
      'x',
    ]));
    assert.throws(() => scanAndroidReleasePackages(countState), /ZIP64, or malformed/);
  } finally { fs.rmSync(countState.root, { recursive: true, force: true }); }

  const ratioState = fixture();
  try {
    storedZip(ratioState.aab, [
      ...ratioState.aabEntries,
      ['base/assets/compression-ratio.bin', Buffer.alloc(1024 * 1024), 8],
    ]);
    assert.throws(() => scanAndroidReleasePackages(ratioState), /unsafe ZIP entry/);
  } finally { fs.rmSync(ratioState.root, { recursive: true, force: true }); }
});
