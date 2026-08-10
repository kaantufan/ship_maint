const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  AndroidConfig,
  withAndroidManifest,
  withDangerousMod,
} = require('expo/config-plugins');

const MODE_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
const ANDROID_CA_SENTINEL = 'NERYTH_DISPOSABLE_ANDROID_API36_CA';
const RUN_NONCE = /^[0-9a-f]{32,64}$/;
const MAIN_CONFIG_NAME = 'neryth_network_security_config';
const DEBUG_CA_NAME = 'neryth_e2e_ca';

const MAIN_NETWORK_SECURITY_CONFIG = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false">
    <trust-anchors>
      <certificates src="system" />
    </trust-anchors>
  </base-config>
</network-security-config>
`;

const DEBUG_NETWORK_SECURITY_CONFIG = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false">
    <trust-anchors>
      <certificates src="system" />
    </trust-anchors>
  </base-config>
  <debug-overrides>
    <trust-anchors>
      <certificates src="@raw/${DEBUG_CA_NAME}" />
    </trust-anchors>
  </debug-overrides>
</network-security-config>
`;

function requireOwnedPath(target, kind, mode) {
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink() || (kind === 'directory' ? !stat.isDirectory() : !stat.isFile())) {
    throw new Error(`Neryth Android E2E ${kind} is unsafe`);
  }
  if ((stat.mode & 0o777) !== mode) {
    throw new Error(`Neryth Android E2E ${kind} must have mode ${mode.toString(8)}`);
  }
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
    throw new Error(`Neryth Android E2E ${kind} is not owned by the current user`);
  }
  if (fs.realpathSync(target) !== target) {
    throw new Error(`Neryth Android E2E ${kind} must use its canonical path`);
  }
  return stat;
}

function resolveDebugTrustEnvironment(env = process.env) {
  const values = {
    mode: env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL,
    androidCaMode: env.NERYTH_MOBILE_E2E_ANDROID_CA_SENTINEL,
    nonce: env.NERYTH_MOBILE_E2E_RUN_NONCE,
    runRoot: env.NERYTH_MOBILE_E2E_RUN_ROOT,
    caFile: env.NERYTH_MOBILE_E2E_CA_CERT_FILE,
  };
  const activationValues = [values.mode, values.androidCaMode, values.caFile];
  if (activationValues.every((value) => value === undefined || value === '')) {
    return { enabled: false };
  }
  if (values.mode !== MODE_SENTINEL || values.androidCaMode !== ANDROID_CA_SENTINEL) {
    throw new Error('Neryth Android E2E debug trust requires both exact sentinels');
  }
  if (!RUN_NONCE.test(values.nonce ?? '')) {
    throw new Error('Neryth Android E2E run nonce is invalid');
  }
  const expectedRoot = `/private/tmp/neryth-mobile-e2e.${values.nonce}`;
  if (values.runRoot !== expectedRoot || !path.isAbsolute(values.runRoot)) {
    throw new Error('Neryth Android E2E run root is not run-owned');
  }
  requireOwnedPath(values.runRoot, 'directory', 0o700);
  const expectedCaFile = path.join(values.runRoot, 'certs', 'ca-cert.pem');
  if (values.caFile !== expectedCaFile || !path.isAbsolute(values.caFile)) {
    throw new Error('Neryth Android E2E CA path is outside the exact run root');
  }
  const caStat = requireOwnedPath(values.caFile, 'CA file', 0o600);
  if (caStat.size < 256 || caStat.size > 65_536) {
    throw new Error('Neryth Android E2E CA file has an invalid size');
  }
  const caBytes = fs.readFileSync(values.caFile);
  let certificate;
  try {
    certificate = new crypto.X509Certificate(caBytes);
  } catch {
    throw new Error('Neryth Android E2E CA file is not a valid X.509 certificate');
  }
  if (!certificate.ca) {
    throw new Error('Neryth Android E2E certificate is not a CA');
  }
  const now = Date.now();
  if (Number.isNaN(Date.parse(certificate.validFrom)) || Number.isNaN(Date.parse(certificate.validTo))
      || now < Date.parse(certificate.validFrom) || now > Date.parse(certificate.validTo)) {
    throw new Error('Neryth Android E2E CA certificate is outside its validity window');
  }
  return {
    enabled: true,
    caFile: values.caFile,
    caFingerprintSha256: certificate.fingerprint256.replaceAll(':', '').toLowerCase(),
    runNonce: values.nonce,
  };
}

function removeOwnedDebugResources(platformProjectRoot) {
  const debugXml = path.join(
    platformProjectRoot,
    'app/src/debug/res/xml',
    `${MAIN_CONFIG_NAME}.xml`,
  );
  const debugCa = path.join(
    platformProjectRoot,
    'app/src/debug/res/raw',
    `${DEBUG_CA_NAME}.crt`,
  );
  for (const target of [debugXml, debugCa]) {
    if (!fs.existsSync(target)) continue;
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error('Neryth Android E2E refuses to replace an unsafe debug resource');
    }
    fs.unlinkSync(target);
  }
}

function ensureOwnedResourceDirectory(platformProjectRoot, resourceDirectory) {
  fs.mkdirSync(resourceDirectory, { recursive: true });
  const root = fs.realpathSync(platformProjectRoot);
  const resolved = fs.realpathSync(resourceDirectory);
  if (!resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error('Neryth Android network resource directory escaped the generated project');
  }
  let current = resourceDirectory;
  while (current !== platformProjectRoot) {
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error('Neryth Android network resource directory is unsafe');
    }
    current = path.dirname(current);
  }
}

function writeOwnedResource(target, contents, options) {
  if (fs.existsSync(target)) {
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error('Neryth Android network resource target is unsafe');
    }
  }
  fs.writeFileSync(target, contents, options);
}

function writeNetworkSecurityResources(platformProjectRoot, debugTrust) {
  const mainDirectory = path.join(platformProjectRoot, 'app/src/main/res/xml');
  ensureOwnedResourceDirectory(platformProjectRoot, mainDirectory);
  writeOwnedResource(
    path.join(mainDirectory, `${MAIN_CONFIG_NAME}.xml`),
    MAIN_NETWORK_SECURITY_CONFIG,
  );
  removeOwnedDebugResources(platformProjectRoot);
  if (!debugTrust.enabled) return;

  const debugXmlDirectory = path.join(platformProjectRoot, 'app/src/debug/res/xml');
  const debugRawDirectory = path.join(platformProjectRoot, 'app/src/debug/res/raw');
  ensureOwnedResourceDirectory(platformProjectRoot, debugXmlDirectory);
  ensureOwnedResourceDirectory(platformProjectRoot, debugRawDirectory);
  writeOwnedResource(
    path.join(debugXmlDirectory, `${MAIN_CONFIG_NAME}.xml`),
    DEBUG_NETWORK_SECURITY_CONFIG,
    { mode: 0o600 },
  );
  fs.copyFileSync(
    debugTrust.caFile,
    path.join(debugRawDirectory, `${DEBUG_CA_NAME}.crt`),
    fs.constants.COPYFILE_EXCL,
  );
  fs.chmodSync(path.join(debugRawDirectory, `${DEBUG_CA_NAME}.crt`), 0o600);
}

function withNerythAndroidNetworkSecurity(config) {
  config = withAndroidManifest(config, (mod) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    application.$['android:usesCleartextTraffic'] = 'false';
    application.$['android:networkSecurityConfig'] = `@xml/${MAIN_CONFIG_NAME}`;
    return mod;
  });
  config = withDangerousMod(config, ['android', (mod) => {
    const debugTrust = resolveDebugTrustEnvironment();
    writeNetworkSecurityResources(mod.modRequest.platformProjectRoot, debugTrust);
    return mod;
  }]);
  return config;
}

module.exports = withNerythAndroidNetworkSecurity;
module.exports.ANDROID_CA_SENTINEL = ANDROID_CA_SENTINEL;
module.exports.DEBUG_CA_NAME = DEBUG_CA_NAME;
module.exports.DEBUG_NETWORK_SECURITY_CONFIG = DEBUG_NETWORK_SECURITY_CONFIG;
module.exports.MAIN_CONFIG_NAME = MAIN_CONFIG_NAME;
module.exports.MAIN_NETWORK_SECURITY_CONFIG = MAIN_NETWORK_SECURITY_CONFIG;
module.exports.MODE_SENTINEL = MODE_SENTINEL;
module.exports.resolveDebugTrustEnvironment = resolveDebugTrustEnvironment;
module.exports.writeNetworkSecurityResources = writeNetworkSecurityResources;
