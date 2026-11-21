'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { Prisma } = require('@prisma/client');
const { assertOwner, digest, findPayload, DDL } = require('./jsonb-roundtrip-probe.cjs');

test('cleanup authority requires exact fresh ID, name, label and pinned image', () => {
  const nonce = 'a'.repeat(32);
  const id = 'b'.repeat(64);
  const owned = { Id: id, Name: `/neryth-jsonb-roundtrip-${nonce}`,
    Image: 'sha256:1d533553fefe4f12e5d80c7b80622ba0c382abb5758856f52983d8789179f0fb',
    Config: { Labels: { 'com.neryth.jsonb-roundtrip.run': nonce } } };
  assert.doesNotThrow(() => assertOwner(owned, nonce, id));
  for (const patch of [{ Id: 'c'.repeat(64) }, { Name: '/unrelated-user-database' }, { Image: 'postgres:latest' }, { Config: { Labels: {} } }]) {
    assert.throws(() => assertOwner({ ...owned, ...patch }, nonce, id), /PROBE_OWNERSHIP_REJECTED/);
  }
  assert.throws(() => assertOwner(owned, 'invalid', id), /PROBE_OWNERSHIP_REJECTED/);
});

test('canonical hashing preserves numeric precision and ignores only key order', () => {
  const canonical = '{"actualHours":0.013333333333333334,"expectedVersion":1}';
  assert.equal(digest({ expectedVersion: 1, actualHours: 48 / 3600 }), crypto.createHash('sha256').update(canonical).digest('hex'));
  assert.notEqual(digest({ actualHours: 0.013333333333333334 }), digest({ actualHours: 0.01333333333333333 }));
});

test('query-event observer extracts only the known synthetic payload argument', () => {
  const payload = { actualHours: 0.01333333333333333, workDescription: 'Synthetic completion' };
  assert.deepEqual(findPayload(JSON.stringify(['synthetic-id', JSON.stringify(payload), 0])), payload);
  assert.deepEqual(findPayload(JSON.stringify([payload])), payload);
  assert.throws(() => findPayload(JSON.stringify(['unrelated-value'])), /PROBE_SQL_PARAMETER_NOT_FOUND/);
});

test('mirror table covers all real generated MobileSyncOperation scalar columns', () => {
  const model = Prisma.dmmf.datamodel.models.find((value) => value.name === 'MobileSyncOperation');
  assert.ok(model);
  assert.equal(model.fields.find((value) => value.name === 'payload').type, 'Json');
  for (const field of model.fields.filter((value) => value.kind !== 'object')) {
    assert.ok(DDL.includes(`"${field.name}"`), `Missing scalar column: ${field.name}`);
  }
});

test('an unrelated output path is rejected before provisioning a container', () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'jsonb-roundtrip-probe.cjs'), '--output', '/private/tmp/unrelated-user-file.json'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), 'PROBE_PREFLIGHT_REJECTED');
});

test('captured live evidence demonstrates the pinned defect, not a passing persistence gate', { skip: !process.env.JSONB_PROBE_EVIDENCE }, () => {
  const report = JSON.parse(fs.readFileSync(process.env.JSONB_PROBE_EVIDENCE, 'utf8'));
  assert.equal(report.cleanup, 'VERIFIED');
  assert.equal(report.failure, undefined);
  assert.equal(report.prisma.client, '5.22.0');
  assert.equal(report.integrityStatus, 'MISMATCH');
  assert.equal(report.cases.length, 10);
  const mismatched = report.cases.filter((entry) => entry.accepted.sha256 !== entry.stored.sha256);
  assert.deepEqual(mismatched.map((entry) => entry.sample), [5, 7, 8]);
  for (const entry of report.cases) {
    assert.equal(entry.enginePayloadEncoding, 'object');
    assert.equal(entry.engineNumberToken, JSON.stringify(entry.accepted.actualHours));
    for (const key of ['accepted', 'engineInput', 'engineSqlParameters', 'postgresDirect', 'prismaTextParameterControl',
      'stored', 'prismaCreateReturn', 'prismaReadReturn', 'unhookedTransactionStored', 'unhookedTransactionReturn', 'prismaReadOfDirectSqlWrite']) {
      const value = entry[key];
      assert.equal(digest(JSON.parse(value.canonical)), value.sha256, key);
    }
    assert.equal(entry.accepted.sha256, entry.engineInput.sha256);
    assert.equal(entry.accepted.sha256, entry.postgresDirect.sha256);
    assert.equal(entry.accepted.sha256, entry.prismaTextParameterControl.sha256);
    assert.equal(entry.accepted.sha256, entry.prismaReadOfDirectSqlWrite.sha256);
    assert.equal(entry.accepted.sha256, entry.storedPayloadHash);
    assert.equal(entry.stored.sha256, entry.engineSqlParameters.sha256);
    assert.equal(entry.stored.sha256, entry.unhookedTransactionStored.sha256);
    assert.equal(entry.stored.sha256, entry.prismaReadReturn.sha256);
  }
});
