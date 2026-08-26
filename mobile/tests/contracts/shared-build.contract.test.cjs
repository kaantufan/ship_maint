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

test('built shared mobile runtime owns response schemas and operation mapping', async () => {
  const sharedMobile = await import(path.join(repositoryRoot, 'shared/dist/types/mobile/index.js'));
  for (const exportName of [
    'MobileWorkspaceResponseSchema',
    'MobileChallengeResponseSchema',
    'MobileLoginResponseSchema',
    'MobileRefreshResponseSchema',
    'MobileMeResponseSchema',
    'MobileBootstrapResponseSchema',
    'MobileLeaseResponseSchema',
    'MobileDeviceRegistrationResponseSchema',
    'MobileDeviceRevocationResponseSchema',
    'MobileAttachmentInitResponseSchema',
    'MobileSyncBatchReceiptResponseSchema',
    'mobileExpectedEntityType',
  ]) {
    assert.ok(sharedMobile[exportName], `missing shared mobile export ${exportName}`);
  }
  assert.equal(sharedMobile.mobileExpectedEntityType('WORK_ORDER_START'), 'WorkOrder');
  assert.equal(sharedMobile.mobileExpectedEntityType('UNKNOWN'), null);
});

test('production consumers do not recreate shared mobile wire schemas or operation mapping', () => {
  const sources = [
    'src/api/client.ts',
    'src/runtime/authGateway.ts',
    'src/sync/authorization.ts',
  ].map((relativePath) => fs.readFileSync(path.join(mobileRoot, relativePath), 'utf8'));
  const backendProtocol = fs.readFileSync(path.join(repositoryRoot, 'backend/src/services/mobileSyncProtocol.ts'), 'utf8');

  for (const source of sources) {
    assert.doesNotMatch(source, /const\s+(?:WorkspaceResponseSchema|ChallengeResponseSchema|RefreshResponseSchema|LeaseResponseSchema|BootstrapResponseSchema|MultipartIntentSchema|AttachmentInitResponseSchema|BatchReceiptWireSchema)\s*=/);
    assert.doesNotMatch(source, /const\s+MOBILE_OPERATION_ENTITY_TYPES\s*=/);
  }
  assert.doesNotMatch(backendProtocol, /const\s+MOBILE_OPERATION_ENTITY_TYPES\s*=/);
});
