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
const IMAGE_ID = `sha256:${'1'.repeat(64)}`;
const IMAGE_DIGEST = `neryth-app@sha256:${'2'.repeat(64)}`;

function intendedObject(type, objectPath) {
  return { type, path: objectPath, sha256: null, bytes: 0, mode: type === 'file' ? 0o600 : 0,
    dev: null, ino: null, nlink: 0, state: 'intended' };
}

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
  assert.match(source, /--finalize-signatures/);
  assert.match(source, /--export-sign-request/);
  assert.doesNotMatch(source, /\/usr\/local\/libexec\/neryth-admin-control-plane-sign|SIGNER_PATH/);
});

test('signature finalization and export are bounded additions, never ambiguous mutation modes', () => {
  const source = fs.readFileSync(script, 'utf8');
  const verifierSource = fs.readFileSync(path.join(__dirname,
    'verify-admin-control-plane-cutover-receipt.cjs'), 'utf8');
  assert.match(source, /--request-id/);
  assert.match(source, /--finalize-signatures/);
  assert.match(source, /--export-sign-request/);
  assert.match(verifierSource, /neryth-admin-control-plane-plan-signature-finalization/);
  assert.match(verifierSource, /neryth-admin-control-plane-receipt-signature-finalization/);
  assert.doesNotMatch(verifierSource, /ADMIN_CONTROL_PLANE_SIGNATURES mode=/);
  for (const args of [
    ['--export-sign-request', '--request-id', 'bad'],
    ['--finalize-signatures', '--capture-hostinger', '--expected-sha', SHA],
    ['--capture-hostinger', '--expected-sha', SHA, '--finalize-signatures', '--export-sign-request'],
    ['--export-sign-payload', '--request-id', 'a'.repeat(64), '--payload-index', '16'],
    ['--export-sign-payload', '--export-sign-request', '--request-id', 'a'.repeat(64), '--payload-index', '0'],
    ['--stage-signature', '--export-sign-request', '--request-id', 'a'.repeat(64), '--payload-index', '0'],
    ['--stage-signature', '--request-id', 'a'.repeat(64), '--payload-index', '99'],
    ['--capture-hostinger', '--expected-sha', SHA, '--payload-index', '0'],
  ]) {
    const result = spawnSync('/bin/bash', [script, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 2, args.join(' '));
  }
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

test('approval token binds canonical config, recipient and exact measured cluster identities', () => {
  const plan = contract.makePlan({ mode: 'prepare-target', releaseSha: SHA,
    migrationManifestDigest: 'b'.repeat(64), targetDatabase: 'neryth_cutover_rehearsal',
    inputDigest: 'c'.repeat(64), configDigest: 'd'.repeat(64),
    recipientFingerprint: 'e'.repeat(40), recipientDigest: 'f'.repeat(64),
    clusterIdentities: { hostinger: '1'.repeat(64), datahost: '2'.repeat(64), target: '3'.repeat(64) },
    nonce: '4'.repeat(64) });
  const token = contract.approvalToken(plan);
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.notEqual(contract.approvalToken({ ...plan, targetDatabase: 'neryth_cutover_final' }), token);
  assert.notEqual(contract.approvalToken({ ...plan, mode: 'assemble-target' }), token);
  assert.notEqual(contract.approvalToken({ ...plan, configDigest: '5'.repeat(64) }), token);
  assert.notEqual(contract.approvalToken({ ...plan, recipientDigest: '6'.repeat(64) }), token);
  assert.notEqual(contract.approvalToken({ ...plan,
    clusterIdentities: { ...plan.clusterIdentities, hostinger: '7'.repeat(64) } }), token);
});

test('recipient authority pins one primary fingerprint while allowing its encryption subkey', () => {
  const primary = 'a'.repeat(40);
  const subkey = 'b'.repeat(40);
  const inspection = `pub:-:255:22:key:0:0::::::\nfpr:::::::::${primary}:\nsub:-:255:18:sub:0:0::::::\nfpr:::::::::${subkey}:\n`;
  assert.equal(contract.parseRecipientFingerprint(inspection), primary);
  assert.throws(() => contract.parseRecipientFingerprint(`${inspection}pub:-:255:22:key2:0:0::::::\nfpr:::::::::${'c'.repeat(40)}:\n`), /exactly one/i);
});

test('immutable migration runner ignores poisoned host prisma and pins a hardened image process', (t) => {
  const root = privateDir(t);
  const passwordPath = path.join(root, 'owner-password');
  fs.writeFileSync(passwordPath, 'this-is-a-test-owner-password', { mode: 0o600 });
  const poisoned = path.join(root, 'backend/node_modules/.bin/prisma');
  fs.mkdirSync(path.dirname(poisoned), { recursive: true });
  fs.writeFileSync(poisoned, 'POISONED_LOCAL_PRISMA');
  const calls = [];
  contract.runImmutableMigration({
    targetDatabase: 'neryth_cutover_rehearsal',
    target: { host: '127.0.0.1', port: 5432, user: 'postgres', passwordPath },
    migrationImage: { id: IMAGE_ID, digest: IMAGE_DIGEST, user: '1000:1000' },
  }, 'neryth_cutover_rehearsal', {
    expectedUid: process.getuid(),
    spawnSync(command, argv, options) {
      calls.push({ command, argv, options: { ...options,
        input: Buffer.isBuffer(options.input) ? Buffer.from(options.input) : options.input } });
      if (argv[0] === 'image' && argv[1] === 'inspect') return { status: 0, stdout: `${JSON.stringify({
        Id: IMAGE_ID, RepoDigests: [IMAGE_DIGEST], Config: { User: 'node' },
      })}\n`, stderr: '' };
      if (argv[0] === 'info') return { status: 0, stdout: `${JSON.stringify({
        ID: 'daemon-a', ServerVersion: '27.1.1', DockerRootDir: '/var/lib/docker',
      })}\n`, stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    },
  });
  const run = calls.find((call) => call.argv[0] === 'run');
  assert.ok(run);
  assert.equal(run.command, '/usr/bin/docker');
  for (const required of ['--pull', 'never', '--read-only', '--security-opt', 'no-new-privileges',
    '--cap-drop', 'ALL', '--user', '1000:1000', IMAGE_ID]) assert.ok(run.argv.includes(required), required);
  assert.ok(run.argv.includes('-i'));
  assert.equal(run.argv.includes('--env'), false);
  assert.equal(Buffer.from(run.options.input).toString('utf8'), 'this-is-a-test-owner-password');
  assert.deepEqual(run.options.env, contract.minimalEnvironment());
  assert.equal(JSON.stringify(run.options.env).includes('DATABASE_URL'), false);
  assert.equal(run.argv.some((arg) => arg.includes('node_modules/.bin/prisma') && arg.includes(root)), false);
  assert.equal(run.argv.some((arg) => arg.includes('this-is-a-test-owner-password')), false);
  assert.equal(fs.readFileSync(poisoned, 'utf8'), 'POISONED_LOCAL_PRISMA');
});

test('journal is durable before mutation, one-time, and preserves unrelated files', (t) => {
  const directory = privateDir(t);
  const unrelated = path.join(directory, 'unrelated');
  fs.writeFileSync(unrelated, 'keep-me', { mode: 0o600 });
  const journalPath = path.join(directory, 'journal.json');
  const journal = contract.newJournal({ mode: 'prepare-target', releaseSha: SHA,
    approvalTokenHash: 'b'.repeat(64),
    ownedObjects: [intendedObject('database', 'neryth_cutover_rehearsal')] });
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
  const owned = intendedObject('schema', 'cutover_stage_deadbeef');
  const program = `const c=require(${JSON.stringify(modulePath)});`
    + `const j=c.newJournal({mode:'assemble-target',releaseSha:'${SHA}',approvalTokenHash:'${'b'.repeat(64)}',ownedObjects:[${JSON.stringify(owned)}]});`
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
      const owned = mode === 'prepare-target'
        ? intendedObject('database', 'neryth_cutover_rehearsal')
        : intendedObject('file', `/tmp/cutover-owned-${modeIndex}`);
      const program = `const c=require(${JSON.stringify(modulePath)});`
        + `const j=c.newJournal({mode:${JSON.stringify(mode)},releaseSha:'${SHA}',approvalTokenHash:'${String(modeIndex + 1).repeat(64)}',ownedObjects:[${JSON.stringify(owned)}]});`
        + `c.writeExclusiveDurable(${JSON.stringify(journalPath)},c.canonicalBytes(j));process.kill(process.pid,${JSON.stringify(signal)});`;
      const result = spawnSync(process.execPath, ['-e', program]);
      assert.equal(result.signal, signal, `${mode} ${signal}`);
      assert.equal(contract.readJournal(journalPath, { expectedUid: process.getuid() }).phase, 'intent-durable');
    }
  }
});

test('recovery removes only an exact bound inode while unbound partial files are preserved', (t) => {
  const directory = privateDir(t);
  const empty = path.join(directory, 'empty-owned');
  const partial = path.join(directory, 'partial-owned');
  fs.writeFileSync(empty, '', { mode: 0o600 });
  fs.writeFileSync(partial, 'partial', { mode: 0o600 });
  assert.throws(() => contract.removeExactOwnedFile(intendedObject('file', empty),
    { expectedUid: process.getuid() }), /exact published|durably bound|foreign/i);
  assert.equal(fs.existsSync(empty), true);
  const partialRecord = contract.bindOwnedFileRecord(partial, { expectedUid: process.getuid() });
  assert.equal(contract.removeExactOwnedFile(partialRecord, { expectedUid: process.getuid() }), true);
  assert.equal(contract.removeExactOwnedFile(partialRecord, { expectedUid: process.getuid() }), false);
  const pending = contract.newJournal({ mode: 'capture-hostinger', releaseSha: SHA,
    approvalTokenHash: 'b'.repeat(64),
    ownedObjects: [intendedObject('file', '/tmp/exact-owned')] });
  const recovered = contract.markJournalRecovered(pending);
  assert.equal(recovered.phase, 'recovered');
  assert.equal(recovered.cleanupStatus, 'VERIFIED');
  assert.deepEqual(contract.markJournalRecovered(recovered), recovered);
});

test('kill recovery requires a fresh approval token before a successful retry', () => {
  const base = { mode: 'assemble-target', releaseSha: SHA, migrationManifestDigest: '1'.repeat(64),
    targetDatabase: 'neryth_cutover_rehearsal', inputDigest: '2'.repeat(64), configDigest: '3'.repeat(64),
    recipientFingerprint: '4'.repeat(40), recipientDigest: '5'.repeat(64),
    clusterIdentities: { hostinger: '6'.repeat(64), datahost: '7'.repeat(64), target: '8'.repeat(64) } };
  const first = contract.makePlan({ ...base, nonce: '9'.repeat(64) });
  const recovered = contract.markJournalRecovered(contract.newJournal({ mode: first.mode, releaseSha: SHA,
    approvalTokenHash: contract.sha256(Buffer.from(contract.approvalToken(first))),
    ownedObjects: [intendedObject('admintarget', 'neryth_cutover_rehearsal')] }));
  assert.equal(recovered.phase, 'recovered');
  const second = contract.makePlan({ ...base, nonce: 'a'.repeat(64) });
  assert.notEqual(contract.approvalToken(first), contract.approvalToken(second));
  let workflow = contract.initialWorkflowState(SHA, base.migrationManifestDigest);
  workflow = contract.advanceWorkflow(workflow, 'capture-hostinger', 'b'.repeat(64));
  workflow = contract.advanceWorkflow(workflow, 'capture-datahost', 'c'.repeat(64));
  workflow = contract.advanceWorkflow(workflow, 'prepare-target', 'd'.repeat(64));
  assert.doesNotThrow(() => contract.advanceWorkflow(workflow, 'assemble-target', 'e'.repeat(64)));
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

test('post-capture source mutations and source swaps fail reattestation', () => {
  const snapshot = {
    clusterIdentityDigest: '1'.repeat(64), schemaDigest: '2'.repeat(64),
    freezeEvidenceDigest: '3'.repeat(64),
    evidence: {
      admin_users: { count: 2, setDigest: '4'.repeat(64) },
      admin_webauthn_credentials: { count: 3, setDigest: '5'.repeat(64) },
      admin_recovery_codes: { count: 4, setDigest: '6'.repeat(64) },
      admin_audit_logs: { count: 5, setDigest: '7'.repeat(64) },
      god_audit_logs: { count: 6, setDigest: '8'.repeat(64) },
    },
  };
  assert.doesNotThrow(() => contract.assertSourceReattestation(snapshot, globalThis.structuredClone(snapshot), 'Hostinger'));
  for (const table of Object.keys(snapshot.evidence)) {
    const changed = globalThis.structuredClone(snapshot); changed.evidence[table].setDigest = '9'.repeat(64);
    assert.throws(() => contract.assertSourceReattestation(snapshot, changed, 'Hostinger'), /reattest|changed/i, table);
  }
  const swapped = globalThis.structuredClone(snapshot); swapped.clusterIdentityDigest = 'a'.repeat(64);
  assert.throws(() => contract.assertSourceReattestation(snapshot, swapped, 'Hostinger'), /identity|reattest/i);
});

test('production operation contract pins fresh DB, migration, transaction, role and empty-state gates', () => {
  const source = fs.readFileSync(path.join(__dirname, 'verify-admin-control-plane-cutover-receipt.cjs'), 'utf8');
  for (const required of [
    "TEMPLATE template0 ENCODING 'UTF8' OWNER postgres", "['migrate','deploy']",
    'BEGIN ISOLATION LEVEL SERIALIZABLE', "lock_timeout='10s'", "statement_timeout='5min'",
    'admin_sessions', 'platform_provider_states', 'senderDisabled', 'monitorReady',
    'REVOKE ALL ON SCHEMA public FROM PUBLIC', 'CREATE SCHEMA IF NOT EXISTS pgboss',
    'WITH RECURSIVE role_memberships', 'exactAclAllowlist', 'tenant/application zero scan', 'fresh Redis evidence',
    'candidate uploads directory is not empty',
  ]) assert.ok(source.includes(required), required);
  assert.equal(source.includes('setval('), false);
  assert.doesNotMatch(source, /GRANT EXECUTE ON ALL FUNCTIONS/i);
  assert.doesNotMatch(source, /GRANT CONNECT ON DATABASE/i);
  assert.doesNotMatch(source, /\/usr\/bin\/npm|npm exec|--prefix.*backend/i);
  assert.match(source, /NOT_IMPLEMENTED[^\n]*reverse/i);
});

test('role gate rejects inherited predefined roles before creation and scans every user ACL before receipt', () => {
  const preflight = contract.buildPreMutationRoleSafetySql({ appRole: 'neryth_app' });
  for (const dangerous of [
    'pg_execute_server_program', 'pg_write_all_data', 'pg_read_all_data',
    'pg_read_server_files', 'pg_write_server_files', 'pg_signal_backend',
  ]) assert.ok(preflight.includes(dangerous), dangerous);
  assert.match(preflight, /count\(\*\)\s*=\s*2/i);
  assert.match(preflight, /app_tenant_role/);
  assert.match(preflight, /NOT m\.admin_option AND m\.inherit_option/);
  assert.match(preflight, /role_memberships/i);

  const finalGate = contract.buildRoleEvidenceSql({
    appRole: 'neryth_app', allowedFunctionSignatures: [],
  });
  for (const required of [
    'pg_default_acl', 'pg_attribute', 'pg_type', 'pg_namespace',
    'information_schema', 'pg_toast', 'pg_temp', 'defaclnamespace',
    "nspname IN ('public','pgboss')", "nspname NOT IN ('public','pgboss')",
  ]) assert.ok(finalGate.includes(required), required);
  assert.match(finalGate, /grantee\s*=\s*0|grantee<>|grantee\s+NOT\s+IN/i);
  assert.match(finalGate, /is_grantable/i);
  assert.match(finalGate, /defaclobjtype::text/);

  const source = fs.readFileSync(path.join(__dirname, 'verify-admin-control-plane-cutover-receipt.cjs'), 'utf8');
  assert.match(source, /ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC/);
  assert.match(source, /ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE USAGE ON TYPES FROM PUBLIC/);
  assert.match(source, /ALTER DEFAULT PRIVILEGES FOR ROLE \$\{quoteIdentifier\(config\.appRole\)\} REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC/);
  const prepare = source.slice(source.indexOf('function prepareTarget('), source.indexOf('function decryptCapture('));
  assert.ok(prepare.indexOf('assertPreMutationRoleSafety') >= 0);
  assert.ok(prepare.indexOf('assertPreMutationRoleSafety') < prepare.indexOf('CREATE DATABASE'));
  const verify = source.slice(source.indexOf('function verifyTarget('), source.indexOf('function controlArguments('));
  assert.ok(verify.includes('roleEvidence'));
});

test('hostile role evidence fails closed for inherited or default-ACL privilege escalation', () => {
  const safePreflight = {
    exactMembership: true, safeAttributes: true, dangerousPredefinedRoles: 0,
  };
  assert.deepEqual(contract.validatePreMutationRoleSafety(safePreflight), safePreflight);
  for (const hostile of [
    { ...safePreflight, exactMembership: false },
    { ...safePreflight, safeAttributes: false },
    { ...safePreflight, dangerousPredefinedRoles: 1 },
  ]) assert.throws(() => contract.validatePreMutationRoleSafety(hostile), /role|membership|predefined/i);

  const safeFinal = {
    leastPrivilege: true, publicSchemaRevoked: true, connectRevoked: true,
    writersBlocked: true, recursiveMembershipSafe: true, noUnexpectedOwnership: true,
    exactAclAllowlist: true, pgbossProvisioned: true, privilegeDigest: 'a'.repeat(64),
  };
  assert.deepEqual(contract.validateRoleEvidence(safeFinal), safeFinal);
  for (const key of ['recursiveMembershipSafe', 'noUnexpectedOwnership', 'exactAclAllowlist']) {
    assert.throws(() => contract.validateRoleEvidence({ ...safeFinal, [key]: false }),
      /role|ownership|ACL|privilege/i, key);
  }
});
