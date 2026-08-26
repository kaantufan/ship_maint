const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('pins the Expo SDK 57 biometric module and native config plugin', () => {
  const pkg = require(path.join(root, 'package.json'));
  const app = require(path.join(root, 'app.json')).expo;
  assert.equal(pkg.dependencies['expo-local-authentication'], '~57.0.2');
  assert.equal(app.plugins.filter((entry) =>
    (Array.isArray(entry) ? entry[0] : entry) === 'expo-local-authentication'
  ).length, 1);
});

test('keeps device-secure fallback aliases distinct from user-presence aliases', () => {
  const source = read('src/security/biometricVault.ts');
  assert.match(source, /fallback-vault/);
  assert.match(source, /presence-vault/);
  assert.match(source, /fallback-signing/);
  assert.match(source, /presence-signing/);
  assert.match(source, /passwordFallbackAllowed/);
  assert.match(source, /disableDeviceFallback: true/);
  assert.match(source, /biometricsSecurityLevel: 'strong'/);
  assert.doesNotMatch(source, /console\.|logger\./);
});

test('contains no hardcoded user-facing biometric prompt in the security layer', () => {
  const source = read('src/security/biometricVault.ts');
  assert.match(source, /promptMessage: copy\.promptMessage/);
  assert.match(source, /cancelLabel: copy\.cancelLabel/);
  assert.doesNotMatch(source, /Unlock Neryth|Use biometrics|Cancel biometric/);
});
