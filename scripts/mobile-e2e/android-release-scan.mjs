#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const PACKAGE_NAME = 'com.neryth.cmms';
const NETWORK_RESOURCE = 'neryth_network_security_config';
const MAX_APK_BYTES = 192 * 1024 * 1024;
const MAX_AAB_BYTES = 112 * 1024 * 1024;
const MAX_PACKAGE_TOTAL_BYTES = MAX_APK_BYTES + MAX_AAB_BYTES;
const MAX_ENTRY_BYTES = 32 * 1024 * 1024;
const MAX_APK_UNCOMPRESSED_BYTES = 192 * 1024 * 1024;
const MAX_AAB_UNCOMPRESSED_BYTES = 320 * 1024 * 1024;
const MAX_AGGREGATE_UNCOMPRESSED_BYTES = MAX_APK_UNCOMPRESSED_BYTES + MAX_AAB_UNCOMPRESSED_BYTES;
const MAX_ENTRY_COMPRESSION_RATIO = 20;
const MAX_ENTRIES = 2_000;
const MARKERS = Object.freeze([
  'NERYTH_DISPOSABLE_MOBILE_E2E',
  'NERYTH_DISPOSABLE_SIMULATOR_UNLOCK',
  'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG',
  'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE_BUILD',
  'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE',
  'NERYTH_DISPOSABLE_IOS_EMBEDDED_DEBUG',
  'NERYTH_DISPOSABLE_IOS_EMBEDDED_BUNDLE_BUILD',
  'EXPO_PUBLIC_NERYTH_IOS_E2E_EMBEDDED_DEBUG',
  'NERYTH_MOBILE_E2E_IOS_BUNDLE_SENTINEL',
]);
const JAVA = '/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home/bin/java';
const JAVAC = '/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home/bin/javac';
const APKANALYZER = '/opt/homebrew/share/android-commandlinetools/cmdline-tools/latest/bin/apkanalyzer';
const APKANALYZER_JAR = '/opt/homebrew/share/android-commandlinetools/cmdline-tools/latest/lib/apkanalyzer-classpath.jar';
const AAPT2 = '/opt/homebrew/share/android-commandlinetools/build-tools/36.0.0/aapt2';
const TOOL_FILES = Object.freeze([
  [JAVA, '77ddcbc036c6f6261d2583725018a6a45a2385d5339deea14e53cb8d91086192'],
  [JAVAC, 'b76ea6e6b00b3496160640e1e2b8c5c052d619949b734a7b26d6bd00ed87f57f'],
  [APKANALYZER, '4574a128bdb0b2787008b0bac0cbf63c52b11fb1c8c751c903f31bbc23956eb6'],
  [APKANALYZER_JAR, '6569cf37ed9481aac7b3f6f563fd6cfbe46395dd2d59885ee1174dba9bad063a'],
  [AAPT2, 'a8844d4089b442b034aed8953deee1893253053c900e03141ae7173e3edd8157'],
  ['/Users/kaantufan/.gradle/caches/modules-2/files-2.1/com.android.tools.build/bundletool/1.17.1/267feb0f9bcff527cdf35a3544d77ad4d3e636dd/bundletool-1.17.1.jar', '392fd3b099bd82b116c8772ab8fc4139984a91108a643f8dfc9ee29648818ad8'],
  ['/Users/kaantufan/.gradle/caches/modules-2/files-2.1/com.android.tools.build/aapt2-proto/8.7.3-12006047/605bc2d642e5812469ff0333df1b65ead289ccd8/aapt2-proto-8.7.3-12006047.jar', 'b32f7d4b2975ac9ee7f06054c18f1fea9da045dc1a61ff436ecf543480036302'],
  ['/Users/kaantufan/.gradle/caches/modules-2/files-2.1/com.google.auto.value/auto-value-annotations/1.6.2/ed193d86e0af90cc2342aedbe73c5d86b03fa09b/auto-value-annotations-1.6.2.jar', 'b48b04ddba40e8ac33bf036f06fc43995fc5084bd94bdaace807ce27d3bea3fb'],
  ['/Users/kaantufan/.gradle/caches/modules-2/files-2.1/com.google.errorprone/error_prone_annotations/2.18.0/89b684257096f548fa39a7df9fdaa409d4d4df91/error_prone_annotations-2.18.0.jar', '9e6814cb71816988a4fd1b07a993a8f21bb7058d522c162b1de849e19bea54ae'],
  ['/Users/kaantufan/.gradle/caches/modules-2/files-2.1/com.google.guava/guava/32.0.1-jre/6e5d51a72d142f2d40a57dfb897188b36a95b489/guava-32.0.1-jre.jar', 'bd7fa227591fb8509677d0d1122cf95158f3b8a9f45653f58281d879f6dc48c5'],
  ['/Users/kaantufan/.gradle/caches/modules-2/files-2.1/com.google.guava/failureaccess/1.0.1/1dcf1de382a0bf95a3d8b0849546c88bac1292c9/failureaccess-1.0.1.jar', 'a171ee4c734dd2da837e4b16be9df4661afab72a41adaf31eb84dfdaf936ca26'],
  ['/Users/kaantufan/.gradle/caches/modules-2/files-2.1/com.google.guava/listenablefuture/9999.0-empty-to-avoid-conflict-with-guava/b421526c5f297295adef1c886e5246c39d4ac629/listenablefuture-9999.0-empty-to-avoid-conflict-with-guava.jar', 'b372a037d4230aa57fbeffdef30fd6123f9c0c2db85d0aced00c91b974f33f99'],
  ['/Users/kaantufan/.gradle/caches/modules-2/files-2.1/com.google.code.findbugs/jsr305/3.0.2/25ea2e8b0c338a877313bd4672d3fe056ea78f0d/jsr305-3.0.2.jar', '766ad2a0783f2687962c8ad74ceecc38a28b9f72a2d085ee438b7813e928d0c7'],
  ['/Users/kaantufan/.gradle/caches/modules-2/files-2.1/org.checkerframework/checker-qual/3.33.0/de2b60b62da487644fc11f734e73c8b0b431238f/checker-qual-3.33.0.jar', 'e316255bbfcd9fe50d165314b85abb2b33cb2a66a93c491db648e498a82c2de1'],
  ['/Users/kaantufan/.gradle/caches/modules-2/files-2.1/com.google.j2objc/j2objc-annotations/2.8/c85270e307e7b822f1086b93689124b89768e273/j2objc-annotations-2.8.jar', 'f02a95fa1a5e95edb3ed859fd0fb7df709d121a35290eff8b74dce2ab7f4d6ed'],
  ['/Users/kaantufan/.gradle/caches/modules-2/files-2.1/com.google.protobuf/protobuf-java/3.22.3/fdee98b8f6abab73f146a4edb4c09e56f8278d03/protobuf-java-3.22.3.jar', '59d388ea6a2d2d76ae8efff7fd4d0c60c6f0f464c3d3ab9be8e5add092975708'],
  ['/Users/kaantufan/.gradle/caches/modules-2/files-2.1/com.google.protobuf/protobuf-java-util/3.22.3/749cd4fe8ab52f37bc186193802ba19f5b284647/protobuf-java-util-3.22.3.jar', 'c615f76879dc5c303e4df5b94a6afa39534058c7545db2d483fd95d9f63c8bfe'],
  ['/Users/kaantufan/.gradle/caches/modules-2/files-2.1/com.google.code.gson/gson/2.10.1/b3add478d4382b78ea20b1671390a858002feb6c/gson-2.10.1.jar', '4241c14a7727c34feea6507ec801318a3d4a90f070e4525681079fb94ee4c593'],
  ['/Users/kaantufan/.gradle/caches/modules-2/files-2.1/com.google.dagger/dagger/2.28.3/10d83810ef9e19714116ed518896c90c6606d633/dagger-2.28.3.jar', 'f1dd23f8ae34a8e91366723991ead0d6499d1a3e9163ce550c200b02d76a872b'],
  ['/Users/kaantufan/.gradle/caches/modules-2/files-2.1/javax.inject/javax.inject/1/6975da39a7040257bd51d21a231b76c915872d38/javax.inject-1.jar', '91c77044a50c481636c32d916fd89c9118a72195390452c81065080f957de7ff'],
  ['/Users/kaantufan/.gradle/caches/modules-2/files-2.1/org.bitbucket.b_c/jose4j/0.9.5/e4ca26802488e6f16e24558d74ac8775a955fdd3/jose4j-0.9.5.jar', '808fb3166f3e67dad9811c331029ab1681242fd52b735bc3f33f281167fcc72e'],
  ['/Users/kaantufan/.gradle/caches/modules-2/files-2.1/org.slf4j/slf4j-api/1.7.30/b5a4b6d16ab13e34a88fae84c35cd5d68cac922c/slf4j-api-1.7.30.jar', 'cdba07964d1bb40a0761485c6b1e8c2f8fd9eb1d19c53928ac0d7f9510105c57'],
]);
const AAPT_PROTO = TOOL_FILES.find(([file]) => file.includes('/aapt2-proto/'))[0];
const PROTOBUF = TOOL_FILES.find(([file]) => file.includes('/protobuf-java/'))[0];
const BUNDLETOOL_FILES = TOOL_FILES.filter(([file]) => file.endsWith('.jar') && file !== APKANALYZER_JAR);
const BUNDLETOOL_CLASSPATH = BUNDLETOOL_FILES.map(([file]) => file).join(':');

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function sha256(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function assertRegular(file, maximum, label) {
  let stat;
  try { stat = fs.lstatSync(file); } catch { throw new Error(`${label} is missing`); }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.size > maximum) throw new Error(`${label} is unsafe or oversized`);
  return stat;
}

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

function zipEntries(file, maximumUncompressedBytes) {
  const archive = fs.readFileSync(file);
  let eocd = -1;
  for (let offset = archive.length - 22; offset >= Math.max(0, archive.length - 65_557); offset -= 1) {
    if (archive.readUInt32LE(offset) === 0x06054b50) { eocd = offset; break; }
  }
  if (eocd < 0 || eocd + 22 + archive.readUInt16LE(eocd + 20) !== archive.length) throw new Error('Release package ZIP footer is invalid');
  const count = archive.readUInt16LE(eocd + 10);
  const centralBytes = archive.readUInt32LE(eocd + 12);
  const centralOffset = archive.readUInt32LE(eocd + 16);
  if (archive.readUInt16LE(eocd + 4) !== 0 || archive.readUInt16LE(eocd + 6) !== 0
      || archive.readUInt16LE(eocd + 8) !== count || count === 0 || count > MAX_ENTRIES
      || centralOffset + centralBytes !== eocd) throw new Error('Release package ZIP is multi-disk, ZIP64, or malformed');
  const entries = new Map();
  let offset = centralOffset;
  let total = 0;
  for (let index = 0; index < count; index += 1) {
    if (archive.readUInt32LE(offset) !== 0x02014b50) throw new Error('Release package central directory is malformed');
    const flags = archive.readUInt16LE(offset + 8);
    const method = archive.readUInt16LE(offset + 10);
    const expectedCrc = archive.readUInt32LE(offset + 16);
    const compressed = archive.readUInt32LE(offset + 20);
    const uncompressed = archive.readUInt32LE(offset + 24);
    const nameLength = archive.readUInt16LE(offset + 28);
    const extraLength = archive.readUInt16LE(offset + 30);
    const commentLength = archive.readUInt16LE(offset + 32);
    const external = archive.readUInt32LE(offset + 38);
    const localOffset = archive.readUInt32LE(offset + 42);
    const name = archive.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    if ((flags & 1) !== 0 || ![0, 8].includes(method) || uncompressed > MAX_ENTRY_BYTES
        || (uncompressed > 0 && (compressed === 0
          || uncompressed > compressed * MAX_ENTRY_COMPRESSION_RATIO))
        || !name || name.includes('\\') || name.includes('\0') || path.posix.isAbsolute(name)
        || path.posix.normalize(name) !== name || name.split('/').includes('..') || entries.has(name)
        || ((external >>> 16) & 0o170000) === 0o120000) throw new Error('Release package contains an unsafe ZIP entry');
    if (archive.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('Release package local entry is malformed');
    const localFlags = archive.readUInt16LE(localOffset + 6);
    const localMethod = archive.readUInt16LE(localOffset + 8);
    const localCrc = archive.readUInt32LE(localOffset + 14);
    const localCompressed = archive.readUInt32LE(localOffset + 18);
    const localUncompressed = archive.readUInt32LE(localOffset + 22);
    const localNameLength = archive.readUInt16LE(localOffset + 26);
    const localExtraLength = archive.readUInt16LE(localOffset + 28);
    const localName = archive.subarray(localOffset + 30, localOffset + 30 + localNameLength).toString('utf8');
    if (localName !== name || localFlags !== flags || localMethod !== method
        || ((flags & 8) === 0 && (localCrc !== expectedCrc
          || localCompressed !== compressed || localUncompressed !== uncompressed))) {
      throw new Error('Release package local and central entries disagree');
    }
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    const compressedBytes = archive.subarray(dataOffset, dataOffset + compressed);
    if (compressedBytes.length !== compressed) throw new Error('Release package entry exceeds its archive');
    const bytes = method === 0 ? Buffer.from(compressedBytes) : zlib.inflateRawSync(compressedBytes, { maxOutputLength: MAX_ENTRY_BYTES });
    if (bytes.length !== uncompressed || crc32(bytes) !== expectedCrc) throw new Error('Release package entry digest is invalid');
    total += bytes.length;
    if (total > maximumUncompressedBytes) throw new Error('Release package uncompressed content exceeds its bound');
    entries.set(name, bytes);
    offset += 46 + nameLength + extraLength + commentLength;
  }
  if (offset !== eocd) throw new Error('Release package central directory length is inconsistent');
  return { archive, entries, total };
}

function decodeEntities(value) {
  if (/&(?!amp;|quot;|apos;|lt;|gt;)/.test(value)) throw new Error('Decoded package XML contains an unsupported entity');
  return value.replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
}
function parseXml(xml) {
  let source = xml.trim().replace(/^<\?xml\s[^?]*\?>\s*/i, '');
  if (/<!|<\?/.test(source)) throw new Error('Decoded package XML contains an unsafe declaration');
  const root = { children: [] };
  const stack = [root];
  let cursor = 0;
  const tags = source.matchAll(/<([^>]+)>/g);
  for (const match of tags) {
    if (source.slice(cursor, match.index).trim()) throw new Error('Decoded package XML contains text');
    const token = match[1].trim();
    cursor = match.index + match[0].length;
    if (token.startsWith('/')) {
      const name = token.slice(1).trim();
      if (stack.length < 2 || stack.at(-1).name !== name) throw new Error('Decoded package XML closing tag is inconsistent');
      stack.pop();
      continue;
    }
    const selfClosing = token.endsWith('/');
    const body = selfClosing ? token.slice(0, -1).trim() : token;
    const nameMatch = /^([A-Za-z_][A-Za-z0-9_.:-]*)([\s\S]*)$/.exec(body);
    if (!nameMatch) throw new Error('Decoded package XML tag is invalid');
    const node = { name: nameMatch[1], attributes: {}, children: [] };
    let attributes = nameMatch[2];
    while (attributes.trim()) {
      const attribute = /^\s+([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*("([^"]*)"|'([^']*)')([\s\S]*)$/.exec(attributes);
      if (!attribute || Object.hasOwn(node.attributes, attribute[1])) throw new Error('Decoded package XML attribute is invalid');
      node.attributes[attribute[1]] = decodeEntities(attribute[3] ?? attribute[4]);
      attributes = attribute[5];
    }
    stack.at(-1).children.push(node);
    if (!selfClosing) stack.push(node);
  }
  if (source.slice(cursor).trim() || stack.length !== 1 || root.children.length !== 1) throw new Error('Decoded package XML structure is invalid');
  return root.children[0];
}

function manifestContract(xml, platform) {
  const root = parseXml(xml);
  const applications = root.children.filter((node) => node.name === 'application');
  if (root.name !== 'manifest' || root.attributes.package !== PACKAGE_NAME || applications.length !== 1) throw new Error('Release manifest package is invalid');
  const attributes = applications[0].attributes;
  const networkReference = attributes['android:networkSecurityConfig'];
  const validNetworkReference = platform === 'apk'
    ? networkReference === `@xml/${NETWORK_RESOURCE}` || /^@ref\/0x[0-9a-f]{8}$/.test(networkReference)
    : networkReference === `@xml/${NETWORK_RESOURCE}`;
  if (!['false', undefined].includes(attributes['android:debuggable'])
      || attributes['android:usesCleartextTraffic'] !== 'false' || !validNetworkReference) {
    throw new Error('Release manifest transport boundary is invalid');
  }
  return {
    package: PACKAGE_NAME, debuggable: false, usesCleartextTraffic: false,
    networkSecurityConfig: `@xml/${NETWORK_RESOURCE}`, packagedReference: networkReference,
  };
}
function networkContract(xml) {
  const root = parseXml(xml);
  if (root.name !== 'network-security-config' || Object.keys(root.attributes).length !== 0 || root.children.length !== 1) throw new Error('Release network security root is invalid');
  const base = root.children[0];
  const anchors = base.children[0];
  const certificates = anchors?.children?.[0];
  if (base.name !== 'base-config' || base.attributes.cleartextTrafficPermitted !== 'false'
      || Object.keys(base.attributes).length !== 1 || base.children.length !== 1
      || anchors?.name !== 'trust-anchors' || Object.keys(anchors.attributes).length !== 0 || anchors.children.length !== 1
      || certificates?.name !== 'certificates' || certificates.attributes.src !== 'system'
      || Object.keys(certificates.attributes).length !== 1 || certificates.children.length !== 0) throw new Error('Release network security trust boundary is invalid');
  return { cleartextTrafficPermitted: false, trustAnchors: ['system'], debugOverrides: false, userOrRawTrust: false };
}

function entryInventory(packageEvidence, ca) {
  const inventory = [];
  const caPem = fs.readFileSync(ca);
  const certificate = new crypto.X509Certificate(caPem);
  const caDer = certificate.raw;
  const fingerprint = certificate.fingerprint256.replaceAll(':', '').toLowerCase();
  const fingerprintColon = fingerprint.match(/../g).join(':');
  for (const [name, bytes] of [...packageEvidence.entries].sort(([left], [right]) => left.localeCompare(right))) {
    if (MARKERS.some((marker) => bytes.includes(Buffer.from(marker)))) throw new Error(`Release package contains disposable marker in ${name}`);
    if (/neryth_e2e_ca/i.test(name) || bytes.includes(caPem) || bytes.includes(caDer)
        || bytes.includes(Buffer.from(fingerprint)) || bytes.includes(Buffer.from(fingerprint.toUpperCase()))
        || bytes.includes(Buffer.from(fingerprintColon)) || bytes.includes(Buffer.from(fingerprintColon.toUpperCase()))) {
      throw new Error(`Release package contains the disposable run CA in ${name}`);
    }
    for (const match of bytes.toString('latin1').matchAll(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g)) {
      try {
        if (new crypto.X509Certificate(match[0]).raw.equals(caDer)) throw new Error(`Release package contains a moved disposable run CA in ${name}`);
      } catch (error) {
        if (error.message.includes('moved disposable')) throw error;
      }
    }
    inventory.push({ name, bytes: bytes.length, sha256: sha256(bytes) });
  }
  return { entryCount: inventory.length, uncompressedBytes: packageEvidence.total, entryInventorySha256: sha256(canonical(inventory)), caFingerprintSha256: fingerprint };
}

function defaultDecoders(decoderSource, workParent) {
  for (const [file, digest] of TOOL_FILES) {
    assertRegular(file, 64 * 1024 * 1024, 'Pinned Android release scan tool');
    if (sha256(fs.readFileSync(file)) !== digest) throw new Error(`Pinned Android release scan tool changed: ${path.basename(file)}`);
  }
  assertRegular(decoderSource, 64 * 1024, 'AAB XML decoder source');
  const parent = workParent ?? os.tmpdir();
  const parentStat = fs.lstatSync(parent);
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) throw new Error('AAB XML decoder work parent is unsafe');
  const temporary = fs.mkdtempSync(path.join(parent, '.neryth-aab-xml-'));
  fs.chmodSync(temporary, 0o700);
  try {
    execFileSync(JAVAC, ['-cp', `${AAPT_PROTO}:${PROTOBUF}`, '-d', temporary, decoderSource], { stdio: 'pipe', maxBuffer: 4 * 1024 * 1024 });
  } catch (error) {
    fs.rmSync(temporary, { recursive: true });
    throw error;
  }
  const decodeAabEntry = (bytes) => {
    const input = path.join(temporary, `${crypto.randomBytes(16).toString('hex')}.pb`);
    fs.writeFileSync(input, bytes, { mode: 0o600, flag: 'wx' });
    return execFileSync(JAVA, ['-cp', `${temporary}:${AAPT_PROTO}:${PROTOBUF}`, 'NerythAabXmlDecoder', input], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  };
  const apkanalyzer = (arguments_) => execFileSync(APKANALYZER, arguments_, {
    encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, JAVA_HOME: path.dirname(path.dirname(JAVA)) },
  });
  const resolveApkNetwork = (apk, manifest) => {
    const packagedReference = manifestContract(manifest, 'apk').packagedReference;
    if (!/^@ref\/0x[0-9a-f]{8}$/.test(packagedReference)) {
      throw new Error('Release APK manifest lacks its packaged network resource reference');
    }
    const resourceId = packagedReference.slice('@ref/'.length);
    const resources = execFileSync(AAPT2, ['dump', 'resources', apk], {
      encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    }).split(/\r?\n/);
    const headers = resources
      .map((line, index) => ({ index, match: /^\s+resource (0x[0-9a-f]{8}) xml\/([A-Za-z0-9._-]+)$/.exec(line) }))
      .filter(({ match }) => match?.[2] === NETWORK_RESOURCE);
    if (headers.length !== 1 || headers[0].match[1] !== resourceId) {
      throw new Error('Release APK manifest network reference is not bound to the reviewed resource');
    }
    const files = [];
    for (let index = headers[0].index + 1; index < resources.length; index += 1) {
      if (/^\s+(?:resource|type|package)\b/.test(resources[index])) break;
      const file = /^\s+\(([^)]*)\) \(file\) (res\/[A-Za-z0-9._-]{1,96}\.xml) type=XML$/.exec(resources[index]);
      if (file) files.push({ configuration: file[1], path: file[2] });
    }
    if (files.length !== 1 || files[0].configuration !== '') {
      throw new Error('Release APK resolves an alternate network security configuration');
    }
    return apkanalyzer(['resources', 'xml', '--file', files[0].path, apk]);
  };
  return {
    toolchain: {
      apkanalyzerSha256: TOOL_FILES[2][1], aapt2Sha256: TOOL_FILES[4][1], bundletoolVersion: '1.17.1',
      bundletoolClasspathSha256: sha256(canonical(BUNDLETOOL_FILES)),
      aabXmlDecoderSha256: sha256(fs.readFileSync(decoderSource)),
    },
    apkManifest: (apk) => apkanalyzer(['manifest', 'print', apk]),
    apkNetwork: resolveApkNetwork,
    aabManifest: (aab) => execFileSync(JAVA, ['-cp', BUNDLETOOL_CLASSPATH, 'com.android.tools.build.bundletool.BundleToolMain', 'dump', 'manifest', `--bundle=${aab}`, '--module=base'], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }),
    aabNetwork: (_aab, bytes) => decodeAabEntry(bytes),
    cleanup: () => fs.rmSync(temporary, { recursive: true }),
  };
}

export function scanAndroidReleasePackages({ apk, aab, ca, decoderSource, decoders }) {
  const apkStat = assertRegular(apk, MAX_APK_BYTES, 'Release APK');
  const aabStat = assertRegular(aab, MAX_AAB_BYTES, 'Release AAB');
  assertRegular(ca, 64 * 1024, 'Disposable run CA');
  if (apkStat.size + aabStat.size > MAX_PACKAGE_TOTAL_BYTES) throw new Error('Release packages exceed the aggregate evidence bound');
  const apkZip = zipEntries(apk, MAX_APK_UNCOMPRESSED_BYTES);
  const aabZip = zipEntries(aab, MAX_AAB_UNCOMPRESSED_BYTES);
  if (apkZip.total + aabZip.total > MAX_AGGREGATE_UNCOMPRESSED_BYTES) {
    throw new Error('Release packages exceed the aggregate uncompressed evidence bound');
  }
  const active = decoders ?? defaultDecoders(decoderSource, path.dirname(apk));
  try {
    const apkBundle = apkZip.entries.get('assets/index.android.bundle');
    const aabBundle = aabZip.entries.get('base/assets/index.android.bundle');
    const aabNetworkBytes = aabZip.entries.get(`base/res/xml/${NETWORK_RESOURCE}.xml`);
    if (!apkBundle || !aabBundle || !aabNetworkBytes
        || !aabZip.entries.has('base/manifest/AndroidManifest.xml')) throw new Error('Release packages lack exact base manifest, network, or bundle entries');
    const apkNetworkEntries = [...apkZip.entries.keys()].filter((name) => name.endsWith(`/${NETWORK_RESOURCE}.xml`));
    const networkEntries = [...aabZip.entries.keys()].filter((name) => name.endsWith(`/${NETWORK_RESOURCE}.xml`));
    const manifestEntries = [...aabZip.entries.keys()].filter((name) => /\/manifest\/AndroidManifest\.xml$/.test(name));
    if (apkNetworkEntries.length > 1
        || apkNetworkEntries.some((name) => name !== `res/xml/${NETWORK_RESOURCE}.xml`)
        || networkEntries.length !== 1 || manifestEntries.length !== 1) {
      throw new Error('Release package contains an alternate manifest or network security configuration');
    }
    const apkManifest = active.apkManifest(apk);
    const apkNetwork = active.apkNetwork(apk, apkManifest);
    const aabManifest = active.aabManifest(aab);
    const aabNetwork = active.aabNetwork(aab, aabNetworkBytes);
    manifestContract(apkManifest, 'apk');
    manifestContract(aabManifest, 'aab');
    networkContract(apkNetwork);
    networkContract(aabNetwork);
    const bundleSha = sha256(apkBundle);
    if (bundleSha !== sha256(aabBundle)) throw new Error('Release APK and AAB embedded bundles differ');
    const apkInventory = entryInventory(apkZip, ca);
    const aabInventory = entryInventory(aabZip, ca);
    if (apkInventory.caFingerprintSha256 !== aabInventory.caFingerprintSha256) throw new Error('Release package CA scan identity differs');
    return {
      schemaVersion: 1, status: 'PASS', package: PACKAGE_NAME,
      limits: {
        maxApkBytes: MAX_APK_BYTES, maxAabBytes: MAX_AAB_BYTES,
        maxAggregatePackageBytes: MAX_PACKAGE_TOTAL_BYTES,
        maxApkUncompressedBytes: MAX_APK_UNCOMPRESSED_BYTES,
        maxAabUncompressedBytes: MAX_AAB_UNCOMPRESSED_BYTES,
        maxAggregateUncompressedBytes: MAX_AGGREGATE_UNCOMPRESSED_BYTES,
        maxEntryCompressionRatio: MAX_ENTRY_COMPRESSION_RATIO,
        maxEntries: MAX_ENTRIES, maxEntryBytes: MAX_ENTRY_BYTES,
      },
      disposable: { markers: MARKERS, runCaFingerprintSha256: apkInventory.caFingerprintSha256, markerMatches: 0, runCaMatches: 0 },
      toolchain: active.toolchain,
      apk: { file: 'neryth-release-boundary.apk', bytes: apkStat.size, sha256: sha256(apkZip.archive), ...apkInventory, manifestSha256: sha256(apkManifest), networkSecurityConfigSha256: sha256(apkNetwork), jsBundleSha256: bundleSha },
      aab: { file: 'neryth-release-boundary.aab', bytes: aabStat.size, sha256: sha256(aabZip.archive), ...aabInventory, manifestSha256: sha256(aabManifest), networkSecurityConfigSha256: sha256(aabNetwork), jsBundleSha256: bundleSha },
      semantics: { apkManifest: manifestContract(apkManifest, 'apk'), aabManifest: manifestContract(aabManifest, 'aab'), apkNetwork: networkContract(apkNetwork), aabNetwork: networkContract(aabNetwork) },
    };
  } finally { active.cleanup?.(); }
}

function writePrivateJson(file, value) {
  const descriptor = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(descriptor, `${canonical(value)}\n`); fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
}

export {
  assertRegular as assertRegularAndroidArtifact,
  canonical as canonicalAndroidEvidence,
  parseXml as parseDecodedAndroidXml,
  sha256 as sha256AndroidEvidence,
  zipEntries as readBoundedAndroidZip,
};
export function validateAndroidReleaseScan({ apk, aab, ca, decoderSource, scan, decoders }) {
  assertRegular(scan, 1024 * 1024, 'Android release scan');
  const expected = JSON.parse(fs.readFileSync(scan, 'utf8'));
  const actual = scanAndroidReleasePackages({ apk, aab, ca, decoderSource, decoders });
  if (canonical(actual) !== canonical(expected)) throw new Error('Android release scan does not match retained package evidence');
  return actual;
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
    const input = { apk: option(arguments_, '--apk'), aab: option(arguments_, '--aab'), ca: option(arguments_, '--ca'), decoderSource: option(arguments_, '--decoder-source') };
    if (command === 'create') writePrivateJson(option(arguments_, '--output'), scanAndroidReleasePackages(input));
    else if (command === 'validate') validateAndroidReleaseScan({ ...input, scan: option(arguments_, '--scan') });
    else throw new Error('Expected create or validate');
  } catch (error) {
    process.stderr.write(`Android release scan failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
