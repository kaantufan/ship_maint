const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('pins the Expo SDK 57 biometric module and native config plugin', () => {
  const pkg = require(path.join(root, 'package.json'));
  const app = require(path.join(root, 'app.json')).expo;
  assert.equal(pkg.dependencies['expo-local-authentication'], '~57.0.3');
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

test('routes one production controller through runtime and opaque vault open without a bypass', () => {
  const runtime = read('src/runtime/composition.ts');
  const context = read('src/runtime/context.tsx');
  const factoryStart = runtime.indexOf('export function createProductionMobileRuntime(');
  assert.ok(factoryStart >= 0);
  const factory = runtime.slice(factoryStart);
  const controllerStart = factory.indexOf('const biometricVault = new BiometricVaultController(');
  const runtimeStart = factory.indexOf('return new ProductionMobileRuntime({', controllerStart);
  assert.ok(controllerStart >= 0 && runtimeStart > controllerStart);
  const controllerWiring = factory.slice(controllerStart, runtimeStart);
  const authorityCreations = factory.match(/createVaultOpeningAuthority\(\)/g) ?? [];

  assert.equal(authorityCreations.length, 1);
  assert.match(factory, /const vaultOpeningAuthority = createVaultOpeningAuthority\(\)/);
  assert.match(controllerWiring, /new BiometricVaultController\(\s*input\.secretStore \?\? expoSecureSecretStore,[\s\S]*\{[\s\S]*vaultOpeningAuthority,[\s\S]*\},\s*\)/);
  assert.match(factory, /openVault: \(vaultInput\) => input\.openVault\(\{[\s\S]*secretStore: biometricVault,[\s\S]*vaultOpeningAuthority,[\s\S]*\}\)/);
  assert.match(factory, /return new ProductionMobileRuntime\(\{[\s\S]*biometricVault,[\s\S]*vaultOpeningAuthority,[\s\S]*secretStore: biometricVault/);
  assert.doesNotMatch(context, /e2eSecretStore \? \{ secretStore: e2eSecretStore \}/);
});

test('keeps opt-in and unlock prompts behind localized UI actions', () => {
  const tabs = read('src/app/(tabs)/_layout.tsx');
  const more = read('src/components/MorePanel.tsx');
  assert.match(tabs, /promptMessage: t\('workExecution\.biometric\.promptMessage'\)/);
  assert.match(tabs, /snapshot\.biometricState === 'INVALIDATED'/);
  assert.match(more, /testID="enable-biometrics"/);
  assert.match(more, /runtime\.enableBiometrics\(biometricPrompt\)/);
  assert.doesNotMatch(more, /useEffect\([\s\S]{0,200}enableBiometrics/);
});
