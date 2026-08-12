'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const packageJson = require(path.join(__dirname, '..', 'package.json'));
const packageLock = require(path.join(__dirname, '..', 'package-lock.json'));

const EXPECTED_PUPPETEER = Object.freeze({
  version: '25.3.0',
  integrity: 'sha512-fm+wpUr2oigH1PXZvwgATrM2tYWHMDG8ASzTEe9uukCye4X5Ldx1K5BTHPFKITrIWvQQAQ256d1NpbEveBcKjA==',
});

const EXPECTED_BROWSERS = Object.freeze({
  version: '3.0.6',
  integrity: 'sha512-B/gKoqlFkzhvzsI6jo9K1cZz9o5ypviVv/xu8CwA4grZzyVwN+XfkT+tu8T1zrauuEXv6VhS2oGX+6NL95WcKA==',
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
