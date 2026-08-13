const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const mobileRoot = path.resolve(__dirname, '../..');
const repositoryRoot = path.resolve(mobileRoot, '..');
const packageJson = require(path.join(mobileRoot, 'package.json'));
const lockfile = require(path.join(mobileRoot, 'package-lock.json'));

test('clean mobile installs build the gitignored shared runtime without lifecycle recursion', () => {
  assert.match(packageJson.scripts['ensure:shared'], /shared\/node_modules\/zod\/package\.json/);
  assert.match(packageJson.scripts['ensure:shared'], /npm ci --prefix \.\.\/shared --ignore-scripts/);
  assert.equal(packageJson.scripts['build:shared'], 'npm run ensure:shared && npm --prefix ../shared run build');
  assert.equal(packageJson.scripts.prepare, 'npm run build:shared');
  assert.doesNotMatch(packageJson.scripts['ensure:shared'], /npm\s+run\s+(?:prepare|build:shared)/);
  assert.doesNotMatch(packageJson.scripts['build:shared'], /npm\s+(?:ci|install|run prepare)/);
  assert.equal(lockfile.packages[''].scripts?.prepare, undefined, 'lockfile root scripts are sourced from package.json');
  assert.equal(lockfile.packages['../shared'].name, '@neryth/shared');
});

test('every mobile gate that resolves shared runtime has a build pre-hook', () => {
  for (const script of [
    'start',
    'android',
    'ios',
    'typecheck',
    'lint',
    'test',
    'test:unit',
    'test:component',
    'test:kernel',
    'test:contract',
  ]) {
    assert.equal(packageJson.scripts[`pre${script}`], 'npm run build:shared', `missing pre-hook for ${script}`);
  }
  assert.equal(packageJson.scripts.preprebuild, 'npm run build:shared');
});

test('shared source and compiler entrypoints required by the build hook are tracked inputs', () => {
  assert.ok(fs.existsSync(path.join(repositoryRoot, 'shared/tsconfig.json')));
  assert.ok(fs.existsSync(path.join(repositoryRoot, 'shared/types/mobile/index.ts')));
  assert.ok(fs.existsSync(path.join(mobileRoot, 'node_modules/typescript/bin/tsc')));
});
