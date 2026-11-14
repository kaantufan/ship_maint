const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const mobileRoot = path.resolve(__dirname, '../..');
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const forge = require(path.join(mobileRoot, 'node_modules/node-forge'));
const expo = require(path.join(mobileRoot, 'node_modules/@expo/code-signing-certificates'));
// GHSA-86w9-cpqp-85rv (CVE-2026-85393) and the non-canonical DigestInfo report GHSA-6qrw-m8cv-hcxf are fixed
// upstream in node-forge 1.4.1 (canonical DER DigestInfo re-encoding); 1.4.2 restored Buffer input to pem.decode.
// 1.4.3 (nameConstraints, TLS, http, ed25519 hardening; fixes GHSA-6889-vf6x-f3g5, GHSA-w4xr-hqv8-ch44,
// GHSA-6cv4-p8m7-4r25) leaves lib/rsa.js byte-identical to 1.4.2, so rsaSha256 is unchanged.
const upstream = {
  version: '1.4.3',
  tarball: 'https://registry.npmjs.org/node-forge/-/node-forge-1.4.3.tgz',
  integrity: 'sha512-P6wzfh6t70avmV8FrVEAd/36sOPJQ+hkaJVX1Laap9J/77m7M0eyozDvc8SwnDf4P7MP94gwbAAo0rg3YVXT+g==',
  rsaSha256: '6632e195295ce76f6bb9131ee770dcd6cc1ee4ffac7906302208b00faf95a87f',
};
// The pristine 1.4.0 lib/rsa.js is kept only as the regression reference that reproduces the original acceptance.
const original = {
  fixture: 'tests/fixtures/dependency-backports/node-forge-1.4.0/lib/rsa.js.source',
  sha256: 'fd4740238145ec26470eb3f06a627c72039538ce1307dbdce40521f94dfd0a50',
  license: 'tests/fixtures/dependency-backports/node-forge-1.4.0/LICENSE',
  licenseSha256: 'f63ff0e4e239244aa79280da2dd4811a0469e5e201caf5cbc0d97c3a1dff8e82',
};
const fixture = JSON.parse(fs.readFileSync(path.join(mobileRoot, 'tests/fixtures/dependency-backports/node-forge-1.4.0/nested-digestalgorithm.json')));
const invalidDigestInfo = /does not contain a valid RSASSA-PKCS1-v1_5 DigestInfo/u;
const pair = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048, publicExponent: 3,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
function stageOriginal(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-forge-original-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.chmodSync(root, 0o700);
  for (const name of ['node-forge', '@expo/code-signing-certificates']) {
    fs.cpSync(path.join(mobileRoot, 'node_modules', name), path.join(root, 'node_modules', name), { recursive: true });
  }
  const source = fs.readFileSync(path.join(mobileRoot, original.fixture));
  assert.equal(sha256(source), original.sha256);
  fs.writeFileSync(path.join(root, 'node_modules/node-forge/lib/rsa.js'), source);
  return {
    forge: require(path.join(root, 'node_modules/node-forge')),
    expo: require(path.join(root, 'node_modules/@expo/code-signing-certificates')),
  };
}
function signDigestInfo(der) {
  return crypto.privateEncrypt({ key: pair.privateKey, padding: crypto.constants.RSA_PKCS1_PADDING },
    Buffer.from(der, 'binary')).toString('binary');
}
function digestInfoDer(module, digest, { includeNull = true, extra = 'octet', nullContent = '' } = {}) {
  const asn1 = module.asn1;
  const universal = (type, constructed, value) => asn1.create(asn1.Class.UNIVERSAL, type, constructed, value);
  const algorithm = [universal(asn1.Type.OID, false, asn1.oidToDer(module.pki.oids.sha256).getBytes())];
  if (includeNull) algorithm.push(universal(asn1.Type.NULL, false, nullContent));
  if (extra === 'octet') algorithm.push(universal(asn1.Type.OCTETSTRING, false, 'injected unconsumed data'));
  if (extra === 'integer') algorithm.push(universal(asn1.Type.INTEGER, false, '\x01'));
  return asn1.toDer(universal(asn1.Type.SEQUENCE, true, [
    universal(asn1.Type.SEQUENCE, true, algorithm),
    universal(asn1.Type.OCTETSTRING, false, digest),
  ])).getBytes();
}
function nestedDigestSignature(module, digest, options) {
  return signDigestInfo(digestInfoDer(module, digest, options));
}
function fixtures(module, certificateTools) {
  const keyPair = certificateTools.convertKeyPairPEMToKeyPair({ privateKeyPEM: pair.privateKey, publicKeyPEM: pair.publicKey });
  const generatedCertificate = certificateTools.generateSelfSignedCodeSigningCertificate({
    keyPair, validityNotBefore: new Date(Date.now() - 60_000),
    validityNotAfter: new Date(Date.now() + 60_000), commonName: 'Neryth regression control',
  });
  // Round-trip the valid control just like real PEM input, before CA-store hashing mutates it.
  const certificate = certificateTools.convertCertificatePEMToCertificate(
    certificateTools.convertCertificateToCertificatePEM(generatedCertificate),
  );
  const csr = certificateTools.generateCSR(keyPair, 'Neryth regression CSR');
  const invalidCertificate = certificateTools.convertCertificatePEMToCertificate(certificateTools.convertCertificateToCertificatePEM(certificate));
  invalidCertificate.signature = nestedDigestSignature(module, invalidCertificate.md.digest().getBytes());
  const decodedInvalidCertificate = certificateTools.convertCertificatePEMToCertificate(certificateTools.convertCertificateToCertificatePEM(invalidCertificate));
  const invalidCsr = certificateTools.convertCSRPEMToCSR(certificateTools.convertCSRToCSRPEM(csr));
  invalidCsr.signature = nestedDigestSignature(module, invalidCsr.md.digest().getBytes());
  const decodedInvalidCsr = certificateTools.convertCSRPEMToCSR(certificateTools.convertCSRToCSRPEM(invalidCsr));
  return { keyPair, certificate, csr, invalidCertificate: decodedInvalidCertificate, invalidCsr: decodedInvalidCsr };
}

test('node-forge resolves the unmodified upstream registry release with no local patch', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(mobileRoot, 'package.json')));
  assert.equal(manifest.overrides['node-forge'], upstream.version);
  const lock = JSON.parse(fs.readFileSync(path.join(mobileRoot, 'package-lock.json')));
  const copies = Object.entries(lock.packages).filter(([key]) => key === 'node_modules/node-forge' || key.endsWith('/node_modules/node-forge'));
  assert.deepEqual(copies.map(([key]) => key), ['node_modules/node-forge']);
  const [[, locked]] = copies;
  assert.equal(locked.version, upstream.version);
  assert.equal(locked.resolved, upstream.tarball);
  assert.equal(locked.integrity, upstream.integrity);
  assert.equal(locked.link, undefined);
  assert.deepEqual(fs.readdirSync(path.join(mobileRoot, 'patches')).filter(name => name.startsWith('node-forge+')), []);
  const provenance = JSON.parse(fs.readFileSync(path.join(mobileRoot, 'patches/dependency-security-provenance.json')));
  assert.equal(provenance.packages.some(record => record.name === 'node-forge'), false);
  const installed = JSON.parse(fs.readFileSync(path.join(mobileRoot, 'node_modules/node-forge/package.json')));
  assert.equal(installed.name, 'node-forge');
  assert.equal(installed.version, upstream.version);
  assert.equal(sha256(fs.readFileSync(path.join(mobileRoot, 'node_modules/node-forge/lib/rsa.js'))), upstream.rsaSha256);
  assert.equal(sha256(fs.readFileSync(path.join(mobileRoot, original.license))), original.licenseSha256);
});

test('default and optional RSA verification reject the upstream malformed signature accepted by the 1.4.0 source', t => {
  const staged = stageOriginal(t).forge;
  for (const [module, accepted] of [[staged, true], [forge, false]]) {
    const publicKey = module.pki.rsa.setPublicKey(new module.jsbn.BigInteger(fixture.publicModulusHex, 16), new module.jsbn.BigInteger(fixture.publicExponent));
    const digest = module.md.sha256.create().update(fixture.message).digest().getBytes();
    const signature = module.util.hexToBytes(fixture.malformedSignatureHex);
    for (const options of [undefined, { _skipPaddingChecks: true, _parseAllDigestBytes: true }, { _parseAllDigestBytes: false }]) {
      if (accepted) assert.equal(publicKey.verify(digest, signature, undefined, options), true);
      else assert.throws(() => publicKey.verify(digest, signature, undefined, options), invalidDigestInfo);
    }
  }
});

test('nested OID/NULL/octet and OID/integer variants reject while optional NULL and valid signing remain compatible', () => {
  const keys = expo.convertKeyPairPEMToKeyPair({ privateKeyPEM: pair.privateKey, publicKeyPEM: pair.publicKey });
  const digest = forge.md.sha256.create().update('Neryth digest verification control').digest().getBytes();
  for (const options of [{}, { includeNull: false }, { extra: 'integer' }]) {
    const signature = nestedDigestSignature(forge, digest, options);
    assert.throws(() => keys.publicKey.verify(digest, signature), invalidDigestInfo);
    assert.equal(crypto.verify('sha256', Buffer.from('Neryth digest verification control'), pair.publicKey, Buffer.from(signature, 'binary')), false);
  }
  const withoutNull = nestedDigestSignature(forge, digest, { includeNull: false, extra: 'none' });
  assert.equal(keys.publicKey.verify(digest, withoutNull), true);
  for (const hash of ['sha1', 'sha256', 'sha384', 'sha512']) {
    const md = forge.md[hash].create().update('Neryth legitimate signing control');
    const signature = keys.privateKey.sign(md);
    assert.equal(keys.publicKey.verify(md.digest().getBytes(), signature), true);
    assert.equal(crypto.verify(hash, Buffer.from('Neryth legitimate signing control'), pair.publicKey, Buffer.from(signature, 'binary')), true);
    assert.equal(keys.publicKey.verify(forge.md[hash].create().update('tampered').digest().getBytes(), signature), false);
  }
  const pss = () => forge.pss.create({ md: forge.md.sha256.create(), mgf: forge.mgf.mgf1.create(forge.md.sha256.create()), saltLength: 32 });
  const md = forge.md.sha256.create().update('Neryth PSS control');
  const signature = keys.privateKey.sign(md, pss());
  assert.equal(keys.publicKey.verify(md.digest().getBytes(), signature, pss()), true);
  assert.equal(keys.publicKey.verify(forge.md.sha256.create().update('tampered').digest().getBytes(), signature, pss()), false);
  const raw = keys.privateKey.sign('explicit raw signing control', 'NONE');
  assert.equal(keys.publicKey.verify('explicit raw signing control', raw, 'NONE'), true);
});

test('non-canonical DigestInfo encodings accepted by the 1.4.0 source are rejected upstream', t => {
  const staged = stageOriginal(t).forge;
  for (const [module, accepted] of [[staged, true], [forge, false]]) {
    const publicKey = module.pki.publicKeyFromPem(pair.publicKey);
    const digest = module.md.sha256.create().update('Neryth canonical DigestInfo control').digest().getBytes();
    const canonical = digestInfoDer(module, digest, { extra: 'none' });
    assert.equal(publicKey.verify(digest, signDigestInfo(canonical)), true);
    // NULL parameters with content (left open by the former local backport) and a non-minimal outer length.
    const nullWithContent = digestInfoDer(module, digest, { extra: 'none', nullContent: '\x00\x00' });
    const nonMinimalLength = canonical[0] + '\x81' + canonical.slice(1);
    for (const der of [nullWithContent, nonMinimalLength]) {
      if (accepted) assert.equal(publicKey.verify(digest, signDigestInfo(der)), true);
      else assert.throws(() => publicKey.verify(digest, signDigestInfo(der)), invalidDigestInfo);
    }
  }
});

test('parsed certificate/CSR and actual Expo code-signing verification sinks close the original acceptance', t => {
  const staged = stageOriginal(t);
  const old = fixtures(staged.forge, staged.expo);
  assert.equal(old.invalidCertificate.verify(old.invalidCertificate), true);
  assert.equal(old.invalidCsr.verify(), true);
  assert.doesNotThrow(() => staged.expo.validateSelfSignedCertificate(old.invalidCertificate, old.keyPair));
  // CA-chain rejection depends on separate trust/CA constraints; this contract covers direct and Expo sinks.
  assert.doesNotThrow(() => staged.expo.generateDevelopmentCertificateFromCSR(old.keyPair.privateKey, old.certificate, old.invalidCsr, 'app-regression', 'scope-regression'));
  const current = fixtures(forge, expo);
  assert.throws(() => current.invalidCertificate.verify(current.invalidCertificate), invalidDigestInfo);
  assert.throws(() => current.invalidCsr.verify(), invalidDigestInfo);
  assert.throws(() => expo.validateSelfSignedCertificate(current.invalidCertificate, current.keyPair), invalidDigestInfo);
  assert.throws(() => expo.generateDevelopmentCertificateFromCSR(current.keyPair.privateKey, current.certificate, current.invalidCsr, 'app-regression', 'scope-regression'), invalidDigestInfo);
  assert.doesNotThrow(() => expo.validateSelfSignedCertificate(current.certificate, current.keyPair));
  // Expo code-signing certificates have critical extensions outside generic forge CA-chain support.
  const malformedSigner = module => ({ sign: digest => nestedDigestSignature(module, digest.digest().getBytes()) });
  const buffer = Buffer.from('malformed Expo signer output control');
  assert.doesNotThrow(() => staged.expo.signBufferRSASHA256AndVerify(malformedSigner(staged.forge), old.certificate, buffer));
  assert.throws(() => expo.signBufferRSASHA256AndVerify(malformedSigner(forge), current.certificate, buffer), invalidDigestInfo);
  assert.equal(current.csr.verify(), true);
  const development = expo.generateDevelopmentCertificateFromCSR(current.keyPair.privateKey, current.certificate, current.csr, 'app-regression', 'scope-regression');
  assert.equal(current.certificate.verify(development), true);
  const signed = expo.signBufferRSASHA256AndVerify(current.keyPair.privateKey, current.certificate, Buffer.from('legitimate Expo manifest'));
  assert.equal(crypto.verify('sha256', Buffer.from('legitimate Expo manifest'), pair.publicKey, Buffer.from(signed, 'base64')), true);
  // Since 1.4.2, pem.decode accepts Buffer input, which certificate PEM tooling may pass.
  const pem = expo.convertCertificateToCertificatePEM(current.certificate);
  assert.deepEqual(forge.pem.decode(Buffer.from(pem)).map(message => message.type), ['CERTIFICATE']);
});

test('Expo CLI and certificate tooling resolve the single upstream Node CJS entry', () => {
  const expoRoot = path.dirname(require.resolve(path.join(mobileRoot, 'node_modules/expo/package.json')));
  const cliRequire = createRequire(path.join(expoRoot, 'node_modules/@expo/cli/main.js'));
  const certificateRequire = createRequire(require.resolve(path.join(mobileRoot, 'node_modules/@expo/code-signing-certificates')));
  const expected = require.resolve(path.join(mobileRoot, 'node_modules/node-forge'));
  assert.equal(expected, path.join(mobileRoot, 'node_modules/node-forge/lib/index.js'));
  assert.equal(cliRequire.resolve('node-forge'), expected);
  assert.equal(certificateRequire.resolve('node-forge'), expected);
  assert.equal(cliRequire('node-forge'), forge);
  assert.equal(certificateRequire('node-forge'), forge);
});
