'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const script = path.join(__dirname, 'server-switch-admin-control-plane-transfer.sh');
const contract = require('./verify-admin-control-plane-cutover-receipt.cjs');
const SHA = 'a'.repeat(40);

function privateDir(t) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-admin-cutover-')));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('entrypoint exposes only the six fixed modes and never repurposes legacy transfer', () => {
  const source = fs.readFileSync(script, 'utf8');
  for (const mode of contract.MODES) assert.match(source, new RegExp(`--${mode}`));
  assert.doesNotMatch(source, /server-switch-db-transfer\.sh/);
  assert.doesNotMatch(source, /eval|bash\s+-c|sh\s+-c/);
  assert.match(source, /\/usr\/bin\/node/);
  assert.match(source, /set -euo pipefail/);
});

test('help is read-only and malformed or ambiguous modes fail before delegation', () => {
  const help = spawnSync('/bin/bash', [script, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--capture-hostinger/);
  for (const args of [[], ['--capture-hostinger', '--capture-datahost'], ['--wat'], ['--verify-target', '--expected-sha', 'bad']]) {
    const result = spawnSync('/bin/bash', [script, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
  }
});

test('migration manifest is canonical, ordered, SHA-bound and detects drift', (t) => {
  const root = privateDir(t);
  fs.mkdirSync(path.join(root, 'backend/prisma/migrations/20260821000200_b'), { recursive: true });
  fs.mkdirSync(path.join(root, 'backend/prisma/migrations/20260821000100_a'), { recursive: true });
  fs.writeFileSync(path.join(root, 'backend/prisma/migrations/20260821000200_b/migration.sql'), 'SELECT 2;\n');
  fs.writeFileSync(path.join(root, 'backend/prisma/migrations/20260821000100_a/migration.sql'), 'SELECT 1;\n');
  const manifest = contract.buildMigrationManifest(root, SHA);
  assert.deepEqual(manifest.entries.map((entry) => entry.migrationName), ['20260821000100_a', '20260821000200_b']);
  assert.match(manifest.digest, /^[a-f0-9]{64}$/);
  fs.writeFileSync(path.join(root, 'backend/prisma/migrations/20260821000100_a/migration.sql'), 'SELECT 9;\n');
  assert.notEqual(contract.buildMigrationManifest(root, SHA).digest, manifest.digest);
});

test('approval token binds exact mode, SHA, manifest, target and input digests', () => {
  const plan = contract.makePlan({ mode: 'prepare-target', releaseSha: SHA,
    migrationManifestDigest: 'b'.repeat(64), targetDatabase: 'neryth_cutover_rehearsal',
    inputDigest: 'c'.repeat(64), nonce: 'd'.repeat(64) });
  const token = contract.approvalToken(plan);
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.notEqual(contract.approvalToken({ ...plan, targetDatabase: 'neryth_cutover_final' }), token);
  assert.notEqual(contract.approvalToken({ ...plan, mode: 'assemble-target' }), token);
});

test('journal is durable before mutation, one-time, and preserves unrelated files', (t) => {
  const directory = privateDir(t);
  const unrelated = path.join(directory, 'unrelated');
  fs.writeFileSync(unrelated, 'keep-me', { mode: 0o600 });
  const journalPath = path.join(directory, 'journal.json');
  const journal = contract.newJournal({ mode: 'prepare-target', releaseSha: SHA,
    approvalTokenHash: 'b'.repeat(64), ownedObjects: ['database:neryth_cutover_rehearsal'] });
  contract.writeExclusiveDurable(journalPath, contract.canonicalBytes(journal));
  const observed = contract.readJournal(journalPath, { expectedUid: process.getuid() });
  assert.equal(observed.phase, 'intent-durable');
  assert.equal(fs.readFileSync(unrelated, 'utf8'), 'keep-me');
  assert.throws(() => contract.writeExclusiveDurable(journalPath, contract.canonicalBytes(journal)), /occupied|exists/i);
});

test('SIGKILL after durable intent leaves a recoverable canonical journal', { skip: process.platform === 'win32' }, (t) => {
  const directory = privateDir(t);
  const journalPath = path.join(directory, 'death.json');
  const modulePath = path.join(__dirname, 'verify-admin-control-plane-cutover-receipt.cjs');
  const program = `const c=require(${JSON.stringify(modulePath)});`
    + `const j=c.newJournal({mode:'assemble-target',releaseSha:'${SHA}',approvalTokenHash:'${'b'.repeat(64)}',ownedObjects:['schema:stage_deadbeef']});`
    + `c.writeExclusiveDurable(${JSON.stringify(journalPath)},c.canonicalBytes(j));process.kill(process.pid,'SIGKILL');`;
  const result = spawnSync(process.execPath, ['-e', program]);
  assert.equal(result.signal, 'SIGKILL');
  assert.equal(contract.readJournal(journalPath, { expectedUid: process.getuid() }).phase, 'intent-durable');
});

test('SIGTERM and SIGKILL preserve durable intent at every fixed mutation boundary', { skip: process.platform === 'win32' }, (t) => {
  const directory = privateDir(t);
  const modulePath = path.join(__dirname, 'verify-admin-control-plane-cutover-receipt.cjs');
  for (const [modeIndex, mode] of contract.MODES.entries()) {
    for (const signal of ['SIGTERM', 'SIGKILL']) {
      const journalPath = path.join(directory, `${mode}-${signal}.json`);
      const owned = mode === 'prepare-target' ? 'database:neryth_cutover_rehearsal' : `file:/tmp/cutover-owned-${modeIndex}`;
      const program = `const c=require(${JSON.stringify(modulePath)});`
        + `const j=c.newJournal({mode:${JSON.stringify(mode)},releaseSha:'${SHA}',approvalTokenHash:'${String(modeIndex + 1).repeat(64)}',ownedObjects:[${JSON.stringify(owned)}]});`
        + `c.writeExclusiveDurable(${JSON.stringify(journalPath)},c.canonicalBytes(j));process.kill(process.pid,${JSON.stringify(signal)});`;
      const result = spawnSync(process.execPath, ['-e', program]);
      assert.equal(result.signal, signal, `${mode} ${signal}`);
      assert.equal(contract.readJournal(journalPath, { expectedUid: process.getuid() }).phase, 'intent-durable');
    }
  }
});

test('target/source swaps and database-name injection fail closed', () => {
  for (const name of ['neryth', 'hostinger_source', 'x;DROP DATABASE neryth', '../neryth', 'NERYTH_CUTOVER_FINAL']) {
    assert.throws(() => contract.assertTargetDatabase(name, ['neryth', 'legacy_neryth']), /target database/i);
  }
  assert.equal(contract.assertTargetDatabase('neryth_cutover_final', ['neryth', 'legacy_neryth']), 'neryth_cutover_final');
});

test('ambient preload, Docker and shell-function injections are rejected while PATH is ignored', () => {
  assert.doesNotThrow(() => contract.assertSafeAmbientEnvironment({ PATH: '/tmp/evil' }));
  for (const key of ['NODE_OPTIONS', 'BASH_ENV', 'ENV', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'BASH_FUNC_psql%%']) {
    assert.throws(() => contract.assertSafeAmbientEnvironment({ [key]: 'evil' }), /ambient environment/i, key);
  }
  assert.deepEqual(contract.minimalEnvironment(), { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' });
});

test('capture contract has stable explicit columns and no provider/session source path', () => {
  assert.deepEqual(Object.keys(contract.CAPTURE_COLUMNS), [
    'admin_users', 'admin_webauthn_credentials', 'admin_recovery_codes',
    'admin_audit_logs', 'god_audit_logs',
  ]);
  for (const columns of Object.values(contract.CAPTURE_COLUMNS)) {
    assert.ok(columns.length > 2);
    assert.ok(columns.every((column) => /^[A-Za-z][A-Za-z0-9]*$/.test(column)));
  }
  assert.equal(JSON.stringify(contract.CAPTURE_COLUMNS).includes('platform_provider'), false);
  assert.equal(JSON.stringify(contract.CAPTURE_COLUMNS).includes('admin_sessions'), false);
});

test('mode order and replay are rejected by the journal state machine', () => {
  let state = contract.initialWorkflowState(SHA, 'b'.repeat(64));
  assert.throws(() => contract.advanceWorkflow(state, 'assemble-target', 'c'.repeat(64)), /mode order/i);
  state = contract.advanceWorkflow(state, 'capture-hostinger', 'c'.repeat(64));
  assert.throws(() => contract.advanceWorkflow(state, 'capture-hostinger', 'c'.repeat(64)), /replay|mode order/i);
  for (const [mode, digest] of [['capture-datahost', 'd'], ['prepare-target', 'e'], ['assemble-target', 'f'], ['verify-target', '1'], ['prepare-reverse-rollback', '2']]) {
    state = contract.advanceWorkflow(state, mode, digest.repeat(64));
  }
  assert.equal(state.completedModes.length, 6);
});

test('provider insert/copy and DataHost audit union are absent from production source', () => {
  const source = fs.readFileSync(path.join(__dirname, 'verify-admin-control-plane-cutover-receipt.cjs'), 'utf8');
  assert.doesNotMatch(source, /INSERT\s+INTO\s+["']?platform_provider_/i);
  assert.doesNotMatch(source, /COPY\s+[^\n]*platform_provider_/i);
  assert.doesNotMatch(source, /datahost[^\n]{0,80}(admin_audit_logs|god_audit_logs)/i);
});

test('production operation contract pins fresh DB, migration, transaction, role and empty-state gates', () => {
  const source = fs.readFileSync(path.join(__dirname, 'verify-admin-control-plane-cutover-receipt.cjs'), 'utf8');
  for (const required of [
    "TEMPLATE template0 ENCODING 'UTF8' OWNER postgres", "'prisma', 'migrate', 'deploy'",
    'BEGIN ISOLATION LEVEL SERIALIZABLE', "lock_timeout='10s'", "statement_timeout='5min'",
    'admin_sessions', 'platform_provider_states', 'senderDisabled', 'monitorReady',
    'REVOKE ALL ON SCHEMA public FROM PUBLIC', 'CREATE SCHEMA IF NOT EXISTS pgboss',
    'GRANT CONNECT ON DATABASE', 'tenant/application zero scan', 'fresh Redis evidence',
    'candidate uploads directory is not empty',
  ]) assert.ok(source.includes(required), required);
  assert.equal(source.includes('setval('), false);
});
