const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '..');
const removedRootDependencies = [
  'bullmq',
  'ioredis',
  'mathjs',
  'simple-statistics',
];
const backendOwnedDependencies = ['bullmq', 'ioredis', 'mathjs'];
const embeddedBackendRuntimeImports = new Map([
  ['scripts/produce-admin-control-plane-runtime-acceptance.cjs', new Set(['ioredis'])],
]);
const executableExtensions = new Set([
  '.cjs',
  '.js',
  '.mjs',
  '.sh',
  '.ts',
  '.tsx',
]);

function readJson(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(repoRoot, relativePath), 'utf8'));
}

function collectExecutableFiles(relativePath) {
  const absolutePath = path.join(repoRoot, relativePath);
  const stat = fs.statSync(absolutePath);

  if (stat.isFile()) {
    return executableExtensions.has(path.extname(relativePath)) ? [relativePath] : [];
  }

  return fs.readdirSync(absolutePath, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules') {
      return [];
    }

    return collectExecutableFiles(path.join(relativePath, entry.name));
  });
}

function packageReferencePattern(packageName) {
  const escapedPackageName = packageName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const specifier = `${escapedPackageName}(?:/[^'"]*)?`;

  return new RegExp(
    String.raw`(?:\b(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?|\brequire\s*\(\s*|\bimport\s*\(\s*)['"]${specifier}['"]`,
    'm',
  );
}

test('root dependency boundary excludes backend-owned runtime packages', () => {
  const rootManifest = readJson('package.json');
  const rootLock = readJson('package-lock.json');
  const dependencySections = [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies',
  ];

  for (const dependencyName of removedRootDependencies) {
    for (const section of dependencySections) {
      assert.equal(
        rootManifest[section]?.[dependencyName],
        undefined,
        `${dependencyName} must not be declared in root ${section}`,
      );
      assert.equal(
        rootLock.packages?.['']?.[section]?.[dependencyName],
        undefined,
        `${dependencyName} must not be declared in the root lockfile ${section}`,
      );
    }
  }
});

test('root executable paths have no literal imports of removed dependencies', () => {
  const rootExecutableFiles = fs
    .readdirSync(repoRoot, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter((fileName) => executableExtensions.has(path.extname(fileName)));
  const files = [
    ...rootExecutableFiles,
    ...collectExecutableFiles('scripts'),
    ...collectExecutableFiles('stress-test'),
    ...collectExecutableFiles('tests'),
  ];
  const violations = [];

  for (const relativePath of files) {
    const source = fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');

    for (const dependencyName of removedRootDependencies) {
      if (packageReferencePattern(dependencyName).test(source)) {
        if (embeddedBackendRuntimeImports.get(relativePath)?.has(dependencyName)) {
          continue;
        }
        violations.push(`${relativePath}: ${dependencyName}`);
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `root executable paths still import removed dependencies:\n${violations.join('\n')}`,
  );
});

test('the sole embedded ioredis import executes inside the backend container', () => {
  const relativePath = 'scripts/produce-admin-control-plane-runtime-acceptance.cjs';
  const source = fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');

  assert.equal((source.match(/require\('ioredis'\)/g) || []).length, 1);
  assert.match(
    source,
    /function observeQueueAndProviderZeros\(backendId\) \{[\s\S]*?const script = String\.raw`[\s\S]*?require\('ioredis'\)[\s\S]*?`;[\s\S]*?parseDockerJson\(\['exec', backendId, 'node', '-e', script\]/,
  );
});

test('backend independently owns its runtime dependencies', () => {
  const backendManifest = readJson('backend/package.json');

  for (const dependencyName of backendOwnedDependencies) {
    assert.equal(
      typeof backendManifest.dependencies?.[dependencyName],
      'string',
      `backend must independently declare ${dependencyName}`,
    );
  }
});
