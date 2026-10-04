const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const mobileRoot = path.resolve(__dirname, '../..');
const forge = require(path.join(mobileRoot, 'node_modules/node-forge'));
const expo = require(path.join(mobileRoot, 'node_modules/@expo/code-signing-certificates'));
const record = JSON.parse(fs.readFileSync(path.join(mobileRoot, 'patches/dependency-security-provenance.json'))).packages.find(item => item.name === 'node-forge');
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
  for (const file of record.files) {
    fs.copyFileSync(path.join(mobileRoot, file.fixture), path.join(root, 'node_modules/node-forge', file.path));
  }
  return {
    forge: require(path.join(root, 'node_modules/node-forge')),
    expo: require(path.join(root, 'node_modules/@expo/code-signing-certificates')),
  };
}
function nestedDigestSignature(module, digest, { includeNull = true, extra = 'octet' } = {}) {
  const asn1 = module.asn1;
  const universal = (type, constructed, value) => asn1.create(asn1.Class.UNIVERSAL, type, constructed, value);
  const algorithm = [universal(asn1.Type.OID, false, asn1.oidToDer(module.pki.oids.sha256).getBytes())];
  if (includeNull) algorithm.push(universal(asn1.Type.NULL, false, ''));
  if (extra === 'octet') algorithm.push(universal(asn1.Type.OCTETSTRING, false, 'injected unconsumed data'));
  if (extra === 'integer') algorithm.push(universal(asn1.Type.INTEGER, false, '\x01'));
  const digestInfo = universal(asn1.Type.SEQUENCE, true, [
    universal(asn1.Type.SEQUENCE, true, algorithm),
    universal(asn1.Type.OCTETSTRING, false, digest),
  ]);
  return crypto.privateEncrypt({ key: pair.privateKey, padding: crypto.constants.RSA_PKCS1_PADDING },
    Buffer.from(asn1.toDer(digestInfo).getBytes(), 'binary')).toString('binary');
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

test('default and optional RSA verification reject the upstream malformed signature accepted by the published source', t => {
  const original = stageOriginal(t).forge;
  for (const [module, accepted] of [[original, true], [forge, false]]) {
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

test('parsed certificate/CSR and actual Expo code-signing verification sinks close the original acceptance', t => {
  const original = stageOriginal(t);
  const old = fixtures(original.forge, original.expo);
  assert.equal(old.invalidCertificate.verify(old.invalidCertificate), true);
  assert.equal(old.invalidCsr.verify(), true);
  assert.doesNotThrow(() => original.expo.validateSelfSignedCertificate(old.invalidCertificate, old.keyPair));
  // CA-chain rejection depends on separate trust/CA constraints; this contract covers direct and Expo sinks.
  assert.doesNotThrow(() => original.expo.generateDevelopmentCertificateFromCSR(old.keyPair.privateKey, old.certificate, old.invalidCsr, 'app-regression', 'scope-regression'));
  const current = fixtures(forge, expo);
  assert.throws(() => current.invalidCertificate.verify(current.invalidCertificate), invalidDigestInfo);
  assert.throws(() => current.invalidCsr.verify(), invalidDigestInfo);
  assert.throws(() => expo.validateSelfSignedCertificate(current.invalidCertificate, current.keyPair), invalidDigestInfo);
  assert.throws(() => expo.generateDevelopmentCertificateFromCSR(current.keyPair.privateKey, current.certificate, current.invalidCsr, 'app-regression', 'scope-regression'), invalidDigestInfo);
  assert.doesNotThrow(() => expo.validateSelfSignedCertificate(current.certificate, current.keyPair));
  // Expo code-signing certificates have critical extensions outside generic forge CA-chain support.
  const malformedSigner = module => ({ sign: digest => nestedDigestSignature(module, digest.digest().getBytes()) });
  const buffer = Buffer.from('malformed Expo signer output control');
  assert.doesNotThrow(() => original.expo.signBufferRSASHA256AndVerify(malformedSigner(original.forge), old.certificate, buffer));
  assert.throws(() => expo.signBufferRSASHA256AndVerify(malformedSigner(forge), current.certificate, buffer), invalidDigestInfo);
  assert.equal(current.csr.verify(), true);
  const development = expo.generateDevelopmentCertificateFromCSR(current.keyPair.privateKey, current.certificate, current.csr, 'app-regression', 'scope-regression');
  assert.equal(current.certificate.verify(development), true);
  const signed = expo.signBufferRSASHA256AndVerify(current.keyPair.privateKey, current.certificate, Buffer.from('legitimate Expo manifest'));
  assert.equal(crypto.verify('sha256', Buffer.from('legitimate Expo manifest'), pair.publicKey, Buffer.from(signed, 'base64')), true);
});

test('Expo CLI and certificate tooling resolve the pinned patched Node CJS entry, without claiming browser dist remediation', () => {
  const expoRoot = path.dirname(require.resolve(path.join(mobileRoot, 'node_modules/expo/package.json')));
  const cliRequire = createRequire(path.join(expoRoot, 'node_modules/@expo/cli/main.js'));
  const certificateRequire = createRequire(require.resolve(path.join(mobileRoot, 'node_modules/@expo/code-signing-certificates')));
  const expected = require.resolve(path.join(mobileRoot, 'node_modules/node-forge'));
  assert.equal(expected, path.join(mobileRoot, 'node_modules/node-forge/lib/index.js'));
  assert.equal(cliRequire.resolve('node-forge'), expected);
  assert.equal(certificateRequire.resolve('node-forge'), expected);
  assert.equal(cliRequire('node-forge'), forge);
  assert.equal(certificateRequire('node-forge'), forge);
  assert.match(JSON.parse(fs.readFileSync(path.join(mobileRoot, 'patches/dependency-security-provenance.json'))).scope, /dist browser bundles are not modified/u);
});
