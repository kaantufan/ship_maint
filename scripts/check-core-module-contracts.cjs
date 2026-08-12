#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const defaultMatrix = path.join(root, 'docs/reports/neryth-prod-12aug/core-module-contract-matrix.md');
const matrixIndex = process.argv.indexOf('--matrix');
const matrixPath = matrixIndex >= 0 ? process.argv[matrixIndex + 1] : defaultMatrix;
const required = ['Module', 'Backend route', 'Frontend consumer', 'Role floor', 'Feature gate', 'Facility requirement', 'Audit/transition contract', 'Test surface', 'Status'];
const statuses = new Set(['IMPLEMENTED', 'PARTIAL', 'GAP_REPORTED']);
const forbidden = /automatic billing|automatic payment|whatsapp business|sensor|edge device|telemetry ingest|telemetry processing|ocr/i;

function fail(message) {
  console.error(`CORE_MODULE_CONTRACTS_FAILED: ${message}`);
  process.exit(1);
}

if (!matrixPath || !fs.existsSync(matrixPath)) fail(`matrix not found: ${matrixPath || '(missing)'}`);
const source = fs.readFileSync(matrixPath, 'utf8');
const table = source.split('\n').filter((line) => line.trim().startsWith('|'));
if (table.length < 3) fail('matrix must contain a header and at least one row');
const header = table[0].split('|').slice(1, -1).map((value) => value.trim());
for (const field of required) if (!header.includes(field)) fail(`missing column: ${field}`);
const indexes = Object.fromEntries(required.map((field) => [field, header.indexOf(field)]));
const rows = table.slice(2).map((line, lineIndex) => {
  const values = line.split('|').slice(1, -1).map((value) => value.trim());
  if (values.length !== header.length) fail(`row ${lineIndex + 3} has ${values.length} columns; expected ${header.length}`);
  return values;
});
if (rows.length < 10) fail('matrix must inventory at least ten core modules');
const seen = new Set();
for (const [offset, row] of rows.entries()) {
  const line = offset + 3;
  const module = row[indexes.Module];
  if (!module || seen.has(module)) fail(`row ${line} has a missing or duplicate module`);
  seen.add(module);
  for (const field of required) if (!row[indexes[field]]) fail(`row ${line} missing ${field}`);
  if (!statuses.has(row[indexes.Status])) fail(`row ${line} has invalid status ${row[indexes.Status]}`);
  if (forbidden.test(row.join(' | '))) fail(`row ${line} introduces an excluded capability`);
  for (const field of ['Backend route', 'Frontend consumer', 'Test surface']) {
    for (const candidate of row[indexes[field]].split(',').map((value) => value.trim().replace(/[`]/g, ''))) {
      if (!candidate || candidate === 'none') continue;
      const absolute = path.join(root, candidate);
      if (!fs.existsSync(absolute)) fail(`row ${line} references missing ${field}: ${candidate}`);
    }
  }
}
console.log(`CORE_MODULE_CONTRACTS_OK rows=${rows.length} statuses=${[...new Set(rows.map((row) => row[indexes.Status]))].join(',')}`);
