'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const packageJson = require(path.join(__dirname, '..', 'package.json'));
const packageLock = require(path.join(__dirname, '..', 'package-lock.json'));

const EXPECTED_PUPPETEER = Object.freeze({
  version: '25.15.0',
  integrity: 'sha512-DEk7S2tlBDp4+iXdnHjFmMofoqVftlz1JO4eyE+oBSiQIfIVTYq8hWF1EsjmRvD49chxGX3oKQT5hX2dnIIDdg==',
});

const EXPECTED_BROWSERS = Object.freeze({
  version: '3.2.5',
  integrity: 'sha512-UoCo3Pynbm37aLEEoydSiG+t24ui7sLD40+07CKxzxNy4PpSowJMkvlLIiV67XjP1lMVynhQVnuwlTABqBH8LQ==',
});

test('pins the provenance-bound Puppeteer dependency pair', () => {
  const root = packageLock.packages[''];
  const puppeteer = packageLock.packages['node_modules/puppeteer-core'];
  const browsers = packageLock.packages['node_modules/@puppeteer/browsers'];

  assert.equal(packageJson.dependencies['puppeteer-core'], EXPECTED_PUPPETEER.version);
  assert.equal(root.dependencies['puppeteer-core'], EXPECTED_PUPPETEER.version);
  assert.equal(puppeteer.version, EXPECTED_PUPPETEER.version);
  assert.equal(puppeteer.integrity, EXPECTED_PUPPETEER.integrity);
  assert.equal(puppeteer.dependencies['@puppeteer/browsers'], EXPECTED_BROWSERS.version);
  assert.equal(browsers.version, EXPECTED_BROWSERS.version);
  assert.equal(browsers.integrity, EXPECTED_BROWSERS.integrity);
});

test('keeps extract-zip outside the reproducible dependency graph', () => {
  const browsers = packageLock.packages['node_modules/@puppeteer/browsers'];

  assert.equal(browsers.dependencies['extract-zip'], undefined);
  assert.equal(packageLock.packages['node_modules/extract-zip'], undefined);

  const extractZipPackages = Object.keys(packageLock.packages)
    .filter((packagePath) => packagePath.endsWith('/node_modules/extract-zip'));
  assert.deepEqual(extractZipPackages, []);
});
