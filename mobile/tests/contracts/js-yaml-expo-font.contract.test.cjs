'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { join, resolve } = require('node:path');
const test = require('node:test');

const mobileRoot = resolve(__dirname, '../..');
const fromMobile = createRequire(join(mobileRoot, 'package.json'));
const manifest = JSON.parse(readFileSync(join(mobileRoot, 'package.json'), 'utf8'));
const expoPackagePath = fromMobile.resolve('expo/package.json');

function dependencyPackage(from, name) {
  const entry = from.resolve(name);
  const packageJson = from.resolve(`${name}/package.json`);
  return { entry, metadata: JSON.parse(readFileSync(packageJson, 'utf8')) };
}

test('Expo font is declared directly at the SDK bundled patch level', () => {
  const expo = JSON.parse(readFileSync(expoPackagePath, 'utf8'));
  const bundled = JSON.parse(readFileSync(join(resolve(expoPackagePath, '..'), 'bundledNativeModules.json'), 'utf8'));
  assert.equal(manifest.dependencies['expo-font'], bundled['expo-font']);
  assert.equal(bundled['expo-font'], '~57.0.4');
  assert.equal(dependencyPackage(fromMobile, 'expo-font').metadata.version, '57.0.4');
  assert.equal(expo.version, '57.0.25');
});

test('each locked js-yaml major stays on its fixed compatible release and preserves its API', () => {
  const rootYaml = dependencyPackage(fromMobile, 'js-yaml');
  const nycConfig = dependencyPackage(fromMobile, '@istanbuljs/load-nyc-config');
  const fromNycConfig = createRequire(nycConfig.entry);
  const nestedYaml = dependencyPackage(fromNycConfig, 'js-yaml');

  assert.equal(rootYaml.metadata.version, '4.3.2');
  assert.equal(nestedYaml.metadata.version, '3.15.2');
  const v4 = fromMobile('js-yaml');
  assert.equal(v4.load('value: 4').value, 4);
  assert.throws(() => v4.load('value: 4\nvalue: 5'), /duplicated mapping key/u);

  const v3 = fromNycConfig('js-yaml');
  assert.equal(v3.load('value: 3').value, 3);
  assert.equal(v3.safeLoad('value: 3').value, 3);
});
