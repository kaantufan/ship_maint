'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DATA_OBJECT = /\bdata\s*:\s*\{/g;
const STATUS_PROPERTY = /\bmalwareScanStatus\s*:\s*([^,\n\r}]+)/g;
const SQL_TERMINAL_WRITE = /\bSET\s+"malwareScanStatus"\s*=\s*'(?:CLEAN|INFECTED|FAILED)'/g;
const AUTHORITY = 'backend/src/services/documentMalwareScanService.ts';
const MIGRATION = 'backend/prisma/migrations/20260814170000_document_malware_scan_authority/migration.sql';

function matchingBrace(source, start) {
  let depth = 0;
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  let escaped = false;
  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];
    if (lineComment) {
      if (char === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === '*' && next === '/') { blockComment = false; index += 1; }
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '/' && next === '/') { lineComment = true; index += 1; continue; }
    if (char === '/' && next === '*') { blockComment = true; index += 1; continue; }
    if (char === "'" || char === '"' || char === '`') { quote = char; continue; }
    if (char === '{') depth += 1;
    if (char === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function countTerminalDataWrites(source) {
  const writeOffsets = new Set();
  DATA_OBJECT.lastIndex = 0;
  for (let match = DATA_OBJECT.exec(source); match; match = DATA_OBJECT.exec(source)) {
    const start = source.indexOf('{', match.index);
    const end = matchingBrace(source, start);
    if (end < 0) continue;
    const body = source.slice(start + 1, end);
    STATUS_PROPERTY.lastIndex = 0;
    for (let property = STATUS_PROPERTY.exec(body); property; property = STATUS_PROPERTY.exec(body)) {
      const value = property[1].trim();
      const literal = /^(['"])([^'"]+)\1(?:\s+as\s+const)?$/.exec(value);
      if (literal && (literal[2] === 'NOT_SCANNED' || literal[2] === 'PENDING')) continue;
      writeOffsets.add(start + 1 + property.index);
    }
  }
  return writeOffsets.size;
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
    const writes = file.endsWith('.sql')
      ? (source.match(SQL_TERMINAL_WRITE) || []).length
      : countTerminalDataWrites(source);
    if (writes === 0) continue;
    if (file === AUTHORITY) report.authority += writes;
    else if (file === MIGRATION) report.migration += writes;
    else if (/\.(?:test|spec)\.[cm]?ts$/.test(file) || file.includes('/__tests__/')) report.tests += writes;
    else report.violations.push({ file, writes });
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

module.exports = { checkDocumentScanWriterAuthority, countTerminalDataWrites };
