'use strict';

const fs = require('node:fs');
const path = require('node:path');
const ts = require('../backend/node_modules/typescript');

const AUTHORITY = 'backend/src/services/documentMalwareScanService.ts';
const MIGRATION = 'backend/prisma/migrations/20260814170000_document_malware_scan_authority/migration.sql';
const SAFE_LITERAL_STATES = new Set(['NOT_SCANNED', 'PENDING']);
const READ_ONLY_ASSIGNMENT_ALLOWLIST = new Map([
  ['backend/src/workers/documentWorker.ts', 1],
  ['backend/src/services/surveyService.ts', 1],
  ['backend/src/services/complianceService.ts', 1],
  // Reconciliation selects CLEAN and non-terminal backlog states but delegates
  // every terminal write to documentMalwareScanService.
  ['backend/src/services/documentMalwareReconciliationService.ts', 3],
]);
const WRITE_METHODS = new Set(['create', 'createMany', 'update', 'updateMany', 'upsert']);

function propertyName(node) {
  if (ts.isIdentifier(node) || ts.isStringLiteral(node)) return node.text;
  return null;
}

function isSafeStatusInitializer(node) {
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (ts.isAsExpression(node)) return isSafeStatusInitializer(node.expression);
  return ts.isStringLiteral(node) && SAFE_LITERAL_STATES.has(node.text);
}

function analyzeTypeScript(source, fileName = 'source.ts') {
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const bindings = new Map();
  const functions = new Map();
  let terminalAssignments = 0;

  const collect = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      bindings.set(node.name.text, node.initializer);
      if (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) {
        functions.set(node.name.text, node.initializer);
      }
    }
    if (ts.isFunctionDeclaration(node) && node.name) functions.set(node.name.text, node);
    if (
      ts.isPropertyAssignment(node)
      && propertyName(node.name) === 'malwareScanStatus'
      && !isSafeStatusInitializer(node.initializer)
    ) terminalAssignments += 1;
    if (ts.isShorthandPropertyAssignment(node) && node.name.text === 'malwareScanStatus') {
      terminalAssignments += 1;
    }
    ts.forEachChild(node, collect);
  };
  collect(sourceFile);

  const expressionTainted = (node, seen = new Set()) => {
    if (!node || seen.has(node)) return false;
    seen.add(node);
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) {
      return expressionTainted(node.expression, seen);
    }
    if (ts.isIdentifier(node)) {
      return expressionTainted(bindings.get(node.text), seen);
    }
    if (ts.isObjectLiteralExpression(node)) {
      return node.properties.some((property) => {
        if (ts.isPropertyAssignment(property)) {
          if (propertyName(property.name) === 'malwareScanStatus') {
            return !isSafeStatusInitializer(property.initializer);
          }
          return expressionTainted(property.initializer, seen);
        }
        if (ts.isShorthandPropertyAssignment(property)) {
          return property.name.text === 'malwareScanStatus'
            || expressionTainted(bindings.get(property.name.text), seen);
        }
        return ts.isSpreadAssignment(property) && expressionTainted(property.expression, seen);
      });
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const fn = functions.get(node.expression.text);
      if (!fn) return false;
      let tainted = false;
      const inspectReturn = (child) => {
        if (ts.isReturnStatement(child) && expressionTainted(child.expression, seen)) tainted = true;
        ts.forEachChild(child, inspectReturn);
      };
      inspectReturn(fn);
      return tainted;
    }
    if (ts.isConditionalExpression(node)) {
      return expressionTainted(node.whenTrue, seen) || expressionTainted(node.whenFalse, seen);
    }
    return false;
  };

  let taintedWrites = 0;
  const writePayloadTainted = (argument) => {
    if (!argument) return false;
    if (ts.isIdentifier(argument)) return writePayloadTainted(bindings.get(argument.text));
    if (!ts.isObjectLiteralExpression(argument)) return false;
    return argument.properties.some((property) => {
      if (ts.isPropertyAssignment(property)) {
        const name = propertyName(property.name);
        return ['data', 'create', 'update'].includes(name)
          && expressionTainted(property.initializer);
      }
      if (ts.isShorthandPropertyAssignment(property)) {
        return property.name.text === 'data'
          && expressionTainted(bindings.get(property.name.text));
      }
      return false;
    });
  };
  const inspectWrites = (node) => {
    if (
      ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && WRITE_METHODS.has(node.expression.name.text)
    ) {
      const receiver = node.expression.expression.getText(sourceFile);
      if (/(?:^|\.)document$/.test(receiver)) {
        const argument = node.arguments[0];
        if (writePayloadTainted(argument)) taintedWrites += 1;
      }
    }
    ts.forEachChild(node, inspectWrites);
  };
  inspectWrites(sourceFile);
  return { terminalAssignments, taintedWrites };
}

function countTerminalDataWrites(source) {
  return analyzeTypeScript(source).terminalAssignments;
}

function countSqlTerminalWrites(source) {
  const direct = source.match(/\bset\s+"?malwareScanStatus"?\s*=\s*'(?:clean|infected|failed)'/gi) || [];
  const dynamic = source.match(/\bupdate\s+"?documents"?[\s\S]{0,4000}?\bset\b[\s\S]{0,2000}?"?malwareScanStatus"?\s*=\s*\$\{/gi) || [];
  return direct.length + dynamic.length;
}

function walk(root, relative = '') {
  const result = [];
  for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
    const child = path.join(relative, entry.name);
    if (entry.isDirectory()) result.push(...walk(root, child));
    else result.push(child.split(path.sep).join('/'));
  }
  return result;
}

function checkDocumentScanWriterAuthority(root) {
  const files = [
    ...walk(path.join(root, 'backend/src')).map((file) => `backend/src/${file}`),
    ...walk(path.join(root, 'backend/prisma/migrations')).map((file) => `backend/prisma/migrations/${file}`),
  ].filter((file) => /\.(?:ts|sql)$/.test(file));
  const report = { authority: 0, migration: 0, tests: 0, violations: [] };
  for (const file of files) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    const analysis = file.endsWith('.sql')
      ? { terminalAssignments: countSqlTerminalWrites(source), taintedWrites: 0 }
      : analyzeTypeScript(source, file);
    const writes = analysis.terminalAssignments;
    if (writes === 0 && analysis.taintedWrites === 0) continue;
    if (file === AUTHORITY) report.authority += writes;
    else if (file === MIGRATION) report.migration += writes;
    else if (/\.(?:test|spec)\.[cm]?ts$/.test(file) || file.includes('/__tests__/')) report.tests += writes;
    else {
      const allowedReads = READ_ONLY_ASSIGNMENT_ALLOWLIST.get(file) || 0;
      const unexpectedAssignments = Math.abs(writes - allowedReads);
      const violationCount = Math.max(unexpectedAssignments, analysis.taintedWrites);
      if (violationCount > 0) report.violations.push({ file, writes: violationCount });
    }
  }
  return report;
}

if (require.main === module) {
  const report = checkDocumentScanWriterAuthority(path.resolve(__dirname, '..'));
  if (report.violations.length > 0) {
    process.stderr.write(`${JSON.stringify(report)}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`document scan writer authority: PASS (${report.authority} authority, ${report.migration} migration reset, ${report.tests} test fixtures)\n`);
  }
}

module.exports = {
  analyzeTypeScript,
  checkDocumentScanWriterAuthority,
  countSqlTerminalWrites,
  countTerminalDataWrites,
};
