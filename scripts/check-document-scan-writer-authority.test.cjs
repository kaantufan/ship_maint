'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { checkDocumentScanWriterAuthority } = require('./check-document-scan-writer-authority.cjs');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-scan-writer-'));
  for (const directory of [
    'backend/src/services', 'backend/src/routes', 'backend/src/__tests__',
    'backend/prisma/migrations/20260814170000_document_malware_scan_authority',
  ]) fs.mkdirSync(path.join(root, directory), { recursive: true });
  fs.writeFileSync(path.join(root, 'backend/src/services/documentMalwareScanService.ts'),
    "write({ data: { malwareScanStatus: 'CLEAN' } });\n");
  fs.writeFileSync(path.join(root, 'backend/src/__tests__/fixture.test.ts'),
    "write({ data: { malwareScanStatus: 'INFECTED' } });\n");
  fs.writeFileSync(path.join(root, 'backend/prisma/migrations/20260814170000_document_malware_scan_authority/migration.sql'),
    "UPDATE documents SET \"malwareScanStatus\" = 'FAILED';\n");
  return root;
}

test('categorizes the authority, migration and test fixtures', () => {
  const root = fixture();
  try {
    assert.deepEqual(checkDocumentScanWriterAuthority(root), {
      authority: 1, migration: 1, tests: 1, violations: [],
    });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('rejects terminal writes in routes or adjacent services', () => {
  const root = fixture();
  try {
    fs.writeFileSync(path.join(root, 'backend/src/routes/unsafe.ts'),
      "await db.document.update({data:{malwareScanStatus:'CLEAN'}});\n");
    assert.deepEqual(checkDocumentScanWriterAuthority(root).violations, [
      { file: 'backend/src/routes/unsafe.ts', writes: 1 },
    ]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('rejects dynamic terminal writers even when the data object is deliberately large', () => {
  const root = fixture();
  try {
    fs.writeFileSync(path.join(root, 'backend/src/services/unsafe.ts'),
      `await db.document.update({data:{padding:'${'x'.repeat(2000)}',malwareScanStatus:result.status}});\n`);
    assert.deepEqual(checkDocumentScanWriterAuthority(root).violations, [
      { file: 'backend/src/services/unsafe.ts', writes: 1 },
    ]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('rejects variable, spread, helper-return and alternate document writers', () => {
  for (const [label, source] of [
    ['variable', "const data={malwareScanStatus:'CLEAN'}; await db.document.update({data});\n"],
    ['spread', "const terminal={malwareScanStatus:'INFECTED'}; await db.document.update({data:{...terminal}});\n"],
    ['helper', "function terminal(){return {malwareScanStatus:'FAILED'}}; await db.document.create({data:terminal()});\n"],
    ['upsert', "const data={malwareScanStatus:result.status}; await db.document.upsert({create:data,update:data});\n"],
  ]) {
    const root = fixture();
    try {
      fs.writeFileSync(path.join(root, 'backend/src/services/unsafe.ts'), source);
      assert.deepEqual(checkDocumentScanWriterAuthority(root).violations, [
        { file: 'backend/src/services/unsafe.ts', writes: 1 },
      ], label);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
});

test('does not let a read-only assignment allowance hide a reconciliation writer', () => {
  const root = fixture();
  try {
    fs.writeFileSync(
      path.join(root, 'backend/src/services/documentMalwareReconciliationService.ts'),
      `const clean={malwareScanStatus:'CLEAN'};
       const backlog={malwareScanStatus:{in:['NOT_SCANNED']}};
       const remaining={malwareScanStatus:{in:['FAILED']}};
       await db.document.update({data:{malwareScanStatus:'INFECTED'}});\n`,
    );
    assert.deepEqual(checkDocumentScanWriterAuthority(root).violations, [
      { file: 'backend/src/services/documentMalwareReconciliationService.ts', writes: 1 },
    ]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('rejects case and whitespace variants of raw SQL terminal writes', () => {
  const root = fixture();
  try {
    fs.writeFileSync(path.join(root, 'backend/prisma/migrations/unsafe.sql'),
      "update documents\nSeT malwareScanStatus = 'cLeAn';\n");
    assert.deepEqual(checkDocumentScanWriterAuthority(root).violations, [
      { file: 'backend/prisma/migrations/unsafe.sql', writes: 1 },
    ]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
