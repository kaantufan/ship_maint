const assert = require('node:assert/strict');
const { existsSync, readdirSync, statSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const sourceRoot = path.join(root, 'src');
const full = readConfig('tsconfig.json');
const production = readConfig('tsconfig.build.json');

function readConfig(name) {
  const parsed = ts.getParsedCommandLineOfConfigFile(path.join(root, name), {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic(diagnostic) {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    },
  });
  assert.ok(parsed, `Unable to read ${name}`);
  assert.equal(parsed.errors.length, 0,
    parsed.errors.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')).join('\n'));
  return parsed;
}

function isTestPath(file) {
  return /(^|\/)__tests__(\/|$)|\.(test|spec)\.[^/]+$/.test(file.replace(/\\/g, '/'));
}

function compilerOptions(config) {
  // This path identifies the config itself; it does not change compilation.
  const { configFilePath, ...options } = config.options;
  return options;
}

function filesUnder(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? filesUnder(file) : [file];
  });
}

test('production configuration preserves compiler options and every non-test root', () => {
  assert.deepEqual(compilerOptions(production), compilerOptions(full));
  const expected = full.fileNames.filter((file) => !isTestPath(file)).sort();
  assert.deepEqual([...production.fileNames].sort(), expected);
  assert.ok(full.fileNames.some(isTestPath), 'Full typecheck must retain the test root files');
  assert.ok(production.fileNames.length > 0, 'Production root files must remain present');
  console.log(JSON.stringify({
    fullRootFiles: full.fileNames.length,
    productionRootFiles: production.fileNames.length,
    excludedTestFiles: full.fileNames.length - production.fileNames.length,
  }));
});

test('production source graph cannot import test-only source files', () => {
  const program = ts.createProgram(production.fileNames, production.options);
  const importedTests = program.getSourceFiles()
    .map((source) => path.relative(sourceRoot, source.fileName))
    .filter((file) => !path.isAbsolute(file) && file !== '..' && !file.startsWith(`..${path.sep}`))
    .filter(isTestPath);
  assert.deepEqual(importedTests, [], 'Runtime imports must not pull test helpers into production');
});

test('compiled artifacts retain runtime entrypoints and exclude all test output', () => {
  for (const entrypoint of ['index.ts', 'workers/index.ts', 'scripts/bootstrapPlatformAdmin.ts']) {
    assert.ok(production.fileNames.includes(path.join(sourceRoot, entrypoint)),
      `Production configuration must retain ${entrypoint}`);
  }

  let checkedOutputs = 0;
  for (const source of production.fileNames.filter((file) => !/\.d\.[cm]?ts$/.test(file))) {
    for (const output of ts.getOutputFileNames(production, source, !ts.sys.useCaseSensitiveFileNames)) {
      assert.ok(existsSync(output) && statSync(output).isFile(),
        `Missing production artifact: ${path.relative(root, output)}`);
      checkedOutputs += 1;
    }
  }
  const outputRoot = production.options.outDir;
  assert.ok(outputRoot && existsSync(outputRoot), 'Production output directory must exist');
  const testArtifacts = filesUnder(outputRoot)
    .map((file) => path.relative(outputRoot, file))
    .filter(isTestPath);
  assert.deepEqual(testArtifacts, [], 'Stale or newly emitted test artifacts must not ship');
  console.log(JSON.stringify({ checkedOutputs, testArtifacts: testArtifacts.length }));
});

