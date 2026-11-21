const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const mobileRoot = path.resolve(__dirname, '../..');
const repositoryRoot = path.resolve(mobileRoot, '..');
const packageJson = require(path.join(mobileRoot, 'package.json'));
const lockfile = require(path.join(mobileRoot, 'package-lock.json'));
const ts = require(path.join(mobileRoot, 'node_modules/typescript'));

function parseSource(absolutePath) {
  return ts.createSourceFile(
    absolutePath,
    fs.readFileSync(absolutePath, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    absolutePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

function importedNames(sourceFile, moduleName) {
  const names = new Set();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement)
      || !ts.isStringLiteral(statement.moduleSpecifier)
      || statement.moduleSpecifier.text !== moduleName) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) names.add(element.propertyName?.text ?? element.name.text);
  }
  return names;
}

function assertNamedImports(relativePath, expectedNames) {
  const sourceFile = parseSource(path.join(mobileRoot, relativePath));
  const names = importedNames(sourceFile, '@neryth/shared/mobile');
  for (const expectedName of expectedNames) {
    assert.ok(names.has(expectedName), `${relativePath} must import shared ${expectedName}`);
  }
}

function zodObjectPropertySets(sourceFile) {
  const namespaces = new Set();
  const objectFactories = new Set();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement)
      || !ts.isStringLiteral(statement.moduleSpecifier)
      || statement.moduleSpecifier.text !== 'zod') continue;
    const clause = statement.importClause;
    if (clause?.name) namespaces.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        const imported = element.propertyName?.text ?? element.name.text;
        if (imported === 'z') namespaces.add(element.name.text);
        if (imported === 'object' || imported === 'strictObject') objectFactories.add(element.name.text);
      }
    }
  }

  const shapes = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const expression = node.expression;
      const namespaceFactory = ts.isPropertyAccessExpression(expression)
        && ts.isIdentifier(expression.expression)
        && namespaces.has(expression.expression.text)
        && (expression.name.text === 'object' || expression.name.text === 'strictObject');
      const namedFactory = ts.isIdentifier(expression) && objectFactories.has(expression.text);
      const shape = node.arguments[0];
      if ((namespaceFactory || namedFactory) && shape && ts.isObjectLiteralExpression(shape)) {
        const properties = new Set();
        for (const property of shape.properties) {
          if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) continue;
          const name = property.name;
          if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) properties.add(name.text);
        }
        shapes.push(properties);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return shapes;
}

function assertNoLocalWireShapes(relativePath) {
  const sourceFile = parseSource(path.join(mobileRoot, relativePath));
  const forbiddenShapes = [
    ['accessToken', 'refreshToken', 'tokenType', 'expiresInSeconds'],
    ['workspaceToken', 'expiresInSeconds', 'next'],
    ['challenge', 'challengeToken', 'integrityVerification'],
    ['principal', 'facilities', 'authorizationRevision', 'protocolSupport'],
    ['lease', 'leaseToken', 'authorizationRevision'],
    ['uploadId', 'expiresAt', 'parts'],
    ['descriptor', 'multipartIntent', 'initializationStatus', 'retryable'],
    ['protocolVersion', 'schemaVersion', 'batchId', 'status', 'operations'],
    ['attachmentId', 'state', 'scannerStatus', 'available'],
  ];
  for (const properties of zodObjectPropertySets(sourceFile)) {
    for (const forbidden of forbiddenShapes) {
      assert.ok(
        !forbidden.every((name) => properties.has(name)),
        `${relativePath} recreates shared wire fields: ${forbidden.join(', ')}`,
      );
    }
  }
}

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
    'MobileLoginV2ResponseSchema',
    'MobilePrivacyLoginResponseSchema',
    'MobileTokenResponseSchema',
    'MobileRefreshResponseSchema',
    'MobileRefreshV2ResponseSchema',
    'MobileMeResponseSchema',
    'MobileMeV2ResponseSchema',
    'MobileBootstrapResponseSchema',
    'MobileBootstrapV2ResponseSchema',
    'MobileLeaseResponseSchema',
    'MobileLeaseV2ResponseSchema',
    'MobileAccountAccessRevisionSchema',
    'MobileDeviceRegistrationResponseSchema',
    'MobileDeviceRevocationResponseSchema',
    'MobileAttachmentInitResponseSchema',
    'MobileAttachmentCompleteResponseSchema',
    'MobileSyncBatchReceiptResponseSchema',
    'MOBILE_CURRENT_PROTOCOL_VERSION',
    'MOBILE_MINIMUM_PROTOCOL_VERSION',
    'MOBILE_SCHEMA_VERSION',
    'mobileExpectedEntityType',
  ]) {
    assert.ok(sharedMobile[exportName], `missing shared mobile export ${exportName}`);
  }
  assert.equal(sharedMobile.mobileExpectedEntityType('WORK_ORDER_START'), 'WorkOrder');
  assert.equal(sharedMobile.mobileExpectedEntityType('UNKNOWN'), null);
  assert.equal(sharedMobile.MOBILE_CURRENT_PROTOCOL_VERSION, 2);
  assert.equal(sharedMobile.MOBILE_MINIMUM_PROTOCOL_VERSION, 1);
  assert.equal(sharedMobile.MOBILE_SCHEMA_VERSION, 1);
});

test('production consumers import shared wire authorities and do not recreate their Zod shapes', () => {
  const consumerPaths = [
    'src/api/client.ts',
    'src/auth/session.ts',
    'src/evidence/upload.ts',
    'src/runtime/attachmentTransport.ts',
    'src/runtime/authGateway.ts',
    'src/sync/authorization.ts',
  ];
  for (const relativePath of consumerPaths) assertNoLocalWireShapes(relativePath);

  assertNamedImports('src/api/client.ts', [
    'MOBILE_CURRENT_PROTOCOL_VERSION',
    'MOBILE_MINIMUM_PROTOCOL_VERSION',
    'MOBILE_SCHEMA_VERSION',
    'MobileAttachmentCompleteResponseSchema',
    'MobileAttachmentInitResponseSchema',
    'MobileBootstrapResponseSchema',
    'MobileSyncBatchReceiptResponseSchema',
  ]);
  assertNamedImports('src/auth/session.ts', ['MobileLoginV2ResponseSchema', 'MobileRefreshV2ResponseSchema']);
  assertNamedImports('src/evidence/upload.ts', [
    'MobileAttachmentCompleteResponseSchema',
    'MobileAttachmentInitResponse',
    'MobileAttachmentCompleteResponse',
    'MobileMultipartIntent',
  ]);
  assertNamedImports('src/runtime/attachmentTransport.ts', [
    'MobileAttachmentCompleteResponse',
    'MobileAttachmentInitResponse',
    'MobileMultipartIntent',
  ]);
  assertNamedImports('src/runtime/authGateway.ts', [
    'MobileChallengeResponseSchema',
    'MobileLoginV2ResponseSchema',
    'MobileRefreshV2ResponseSchema',
    'MobileWorkspaceResponseSchema',
  ]);
  assertNamedImports('src/sync/authorization.ts', ['mobileExpectedEntityType']);
  assertNamedImports('src/sync/journal.ts', ['MOBILE_CURRENT_PROTOCOL_VERSION']);

  const backendProtocolPath = path.join(repositoryRoot, 'backend/src/services/mobileSyncProtocol.ts');
  const backendProtocol = fs.readFileSync(backendProtocolPath, 'utf8');
  assert.ok(importedNames(parseSource(backendProtocolPath), '@neryth/shared/mobile').has('mobileExpectedEntityType'));
  for (const constantName of ['MOBILE_CURRENT_PROTOCOL_VERSION', 'MOBILE_MINIMUM_PROTOCOL_VERSION', 'MOBILE_SCHEMA_VERSION']) {
    assert.ok(importedNames(parseSource(backendProtocolPath), '@neryth/shared/mobile').has(constantName));
  }
  assert.doesNotMatch(backendProtocol, /const\s+MOBILE_OPERATION_ENTITY_TYPES\s*=/);

  const journal = fs.readFileSync(path.join(mobileRoot, 'src/sync/journal.ts'), 'utf8');
  assert.doesNotMatch(journal, /input\.protocolVersion\s*!==\s*2/);
});
