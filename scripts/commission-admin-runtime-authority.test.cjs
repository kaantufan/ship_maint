'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const runtime = require('./produce-admin-control-plane-runtime-acceptance.cjs');
const cutover = require('./verify-admin-control-plane-cutover-receipt.cjs');
const commissioner = require('./commission-admin-runtime-authority.cjs');

const SHA = 'a'.repeat(40);
const TREE = 'b'.repeat(40);

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-runtime-commission-')));
  fs.chmodSync(root, 0o700);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = (relative, mode = 0o700) => {
    const value = path.join(root, relative);
    fs.mkdirSync(value, { recursive: true, mode });
    fs.chmodSync(value, mode);
    return value;
  };
  const sourceRoot = directory('source');
  const scripts = directory('source/scripts');
  const commissionerBytes = fs.readFileSync(require.resolve('./commission-admin-runtime-authority.cjs'));
  const producerBytes = fs.readFileSync(require.resolve('./produce-admin-control-plane-runtime-acceptance.cjs'));
  const samplerBytes = Buffer.from('#!/bin/sh\nexit 0\n');
  const adminTransferBytes = Buffer.from('#!/bin/bash\nexit 0\n');
  const adminVerifierBytes = Buffer.from("'use strict';\n");
  const fixtureSourceBytes = Buffer.from("'use strict';\nmodule.exports = {};\n");
  const composeBytes = Buffer.from(`services:
  db:
    image: pgvector/pgvector:0.8.1-pg16@sha256:${'1'.repeat(64)}
    restart: always
    healthcheck: {}
  backend:
    image: neryth-app
    restart: always
    healthcheck: {}
  redis:
    image: redis:7-alpine
    restart: always
    healthcheck: {}
`);
  fs.writeFileSync(path.join(scripts, 'produce-admin-control-plane-runtime-acceptance.cjs'), producerBytes,
    { mode: 0o600 });
  fs.writeFileSync(path.join(scripts, 'commission-admin-runtime-authority.cjs'), commissionerBytes,
    { mode: 0o600 });
  fs.writeFileSync(path.join(scripts, 'sample-server-switch-candidate-resources.sh'), samplerBytes,
    { mode: 0o500 });
  fs.writeFileSync(path.join(scripts, 'server-switch-admin-control-plane-transfer.sh'),
    adminTransferBytes, { mode: 0o500 });
  fs.writeFileSync(path.join(scripts, 'verify-admin-control-plane-cutover-receipt.cjs'),
    adminVerifierBytes, { mode: 0o600 });
  fs.writeFileSync(path.join(scripts, 'server-switch-candidate-fixture-contract.cjs'),
    fixtureSourceBytes, { mode: 0o600 });
  fs.writeFileSync(path.join(sourceRoot, 'docker-compose.prod.yml'), composeBytes, { mode: 0o600 });
  const gate = directory('dest/gate', 0o755);
  const state = directory('dest/state');
  const etc = directory('dest/etc', 0o755);
  const journals = directory('dest/journals');
  const stagingRoot = directory('staging');
  const ownerStagingRoot = directory('owner-staging');
  const dockerConfigRoot = directory('dest/docker-config');
  const originStateRoot = directory('dest/origin-state');
  const layout = {
    commissioner: path.join(gate, 'commissioner.cjs'), producer: path.join(gate, 'producer.cjs'),
    observer: path.join(gate, 'observer.cjs'), sampler: path.join(gate, 'sampler.sh'),
    installReceipt: path.join(state, 'runtime-acceptance-install.json'),
    installSignature: path.join(state, 'runtime-acceptance-install.json.sig'),
    commissionReceipt: path.join(state, 'runtime-authority-commission.json'),
    commissionSignature: path.join(state, 'runtime-authority-commission.json.sig'),
    billingReceipt: path.join(state, 'openai-billing-readback.json'),
    recoveryReceipt: path.join(state, 'owner-mac-backup-restore.json'), stagingRoot,
    cutoverConfig: path.join(etc, 'admin-control-plane-cutover.json'),
    cutoverRecipient: path.join(etc, 'admin-control-plane-recipient.asc'),
    samplerWrapper: path.join(gate, 'sampler-wrapper'),
    samplerWrapperInternal: path.join(gate, 'sampler-wrapper.cjs'),
    originGuard: path.join(gate, 'origin-guard'), originGuardInternal: path.join(gate, 'origin-guard.cjs'),
    evidenceExporter: path.join(gate, 'exporter'), evidenceExporterInternal: path.join(gate, 'exporter.cjs'),
    runtimeFinalizer: path.join(gate, 'finalizer'), runtimeFinalizerInternal: path.join(gate, 'finalizer.cjs'),
    adminTransfer: path.join(gate, 'admin-transfer'),
    adminTransferInternal: path.join(gate, 'admin-transfer.cjs'),
    fixtureWrapper: path.join(gate, 'candidate-fixture'),
    fixtureWrapperInternal: path.join(gate, 'candidate-fixture.cjs'),
    fixtureContract: path.join(gate, 'candidate-fixture-contract.cjs'),
    composeConfig: path.join(gate, 'docker-compose.prod.yml'),
    dockerConfig: path.join(dockerConfigRoot, 'config.json'), sudoers: path.join(etc, 'sudoers'),
    adminSudoers: path.join(etc, 'admin-sudoers'),
    originStateRoot, fixtureStateRoot: directory('dest/fixture-state'), dockerConfigRoot,
    journalRoot: path.join(journals, 'runtime-authority-journal'), sourceRoot: () => sourceRoot,
    ownerStagingRoot, ownerJournalRoot: path.join(journals, 'runtime-owner-attestation-import-journal'),
  };
  const authorities = Object.fromEntries(Object.entries(commissioner.AUTHORITIES).map(([kind, value]) =>
    [kind, { ...value, trustRoot: path.join(etc, `${kind}.allowed_signers`) }]));
  fs.writeFileSync(layout.commissioner, commissionerBytes, { mode: 0o500 });
  const originalAuthorities = commissioner.AUTHORITIES;
  // The production authority constants remain fixed. The test fixture maps their destination paths
  // in the receipt after staging, while staging filenames/principals/namespaces remain production-exact.
  const trustBytes = {};
  let index = 1;
  for (const [kind, authority] of Object.entries(originalAuthorities)) {
    const publicKey = Buffer.from(`key-${index}`).toString('base64'); index += 1;
    trustBytes[kind] = Buffer.from(`${authority.principal} ssh-ed25519 ${publicKey}\n`);
    fs.writeFileSync(path.join(stagingRoot, authority.stagingName), trustBytes[kind], { mode: 0o600 });
  }
  fs.writeFileSync(authorities.install.trustRoot, trustBytes.install, { mode: 0o600 });
  fs.writeFileSync(authorities.commission.trustRoot, trustBytes.commission, { mode: 0o600 });
  // preflight consumes fixed AUTHORITIES destinations, so make a layout-compatible root mapping by
  // temporarily using production-looking destination parents only through an injected plan transform.
  const receipt = { schemaVersion: 1, kind: 'neryth-runtime-acceptance-install', releaseSha: SHA,
    sourceRoot, sourceTree: TREE, installedAt: '2026-08-21T10:00:00Z',
    files: {
      producer: { path: layout.producer, sha256: runtime.sha256(producerBytes), bytes: producerBytes.length },
      observer: { path: layout.observer, sha256: runtime.sha256(producerBytes), bytes: producerBytes.length },
      sampler: { path: layout.sampler, sha256: runtime.sha256(samplerBytes), bytes: samplerBytes.length },
    } };
  fs.writeFileSync(path.join(stagingRoot, 'runtime-acceptance-install.json'), runtime.canonicalBytes(receipt),
    { mode: 0o600 });
  fs.writeFileSync(path.join(stagingRoot, 'runtime-acceptance-install.json.sig'), 'sshsig\n', { mode: 0o600 });
  const cutoverConfig = { schemaVersion: 1, targetDatabase: 'neryth_cutover_rehearsal',
    sourceDatabaseNames: ['neryth_hostinger_admin', 'neryth_datahost_admin'], appRole: 'neryth_app',
    hostinger: { host: 'hostinger.internal', port: 5432, database: 'neryth_hostinger_admin',
      user: 'neryth_reader', passwordPath: '/run/secrets/neryth/hostinger-password' },
    datahost: { host: 'datahost.internal', port: 5432, database: 'neryth_datahost_admin',
      user: 'neryth_reader', passwordPath: '/run/secrets/neryth/datahost-password' },
    target: { host: '127.0.0.1', port: 5432, adminDatabase: 'postgres',
      user: 'neryth_owner', passwordPath: '/run/secrets/neryth/target-password' },
    migrationImage: { id: `sha256:${'1'.repeat(64)}`,
      digest: `registry.example/neryth@sha256:${'2'.repeat(64)}`, user: '10001:10001' },
    allowedFunctionSignatures: [], encryptionRecipientPath: layout.cutoverRecipient,
    uploadsPath: '/srv/neryth/uploads',
    redis: { host: '127.0.0.1', port: 6379, user: 'neryth_app',
      passwordPath: '/run/secrets/neryth/redis-password' } };
  fs.writeFileSync(path.join(stagingRoot, 'admin-control-plane-cutover.json'),
    runtime.canonicalBytes(cutoverConfig), { mode: 0o600 });
  fs.writeFileSync(path.join(stagingRoot, 'admin-control-plane-cutover.json.sig'), 'config-sshsig\n',
    { mode: 0o600 });
  fs.writeFileSync(path.join(stagingRoot, 'admin-control-plane-recipient.asc'),
    '-----BEGIN PGP PUBLIC KEY BLOCK-----\nZmFrZQ==\n-----END PGP PUBLIC KEY BLOCK-----\n', { mode: 0o600 });
  fs.writeFileSync(path.join(stagingRoot, 'admin-control-plane-recipient.asc.sig'), 'recipient-sshsig\n',
    { mode: 0o600 });
  return { root, sourceRoot, scripts, commissionerBytes, producerBytes, samplerBytes, composeBytes,
    adminTransferBytes, adminVerifierBytes, fixtureSourceBytes,
    stagingRoot, ownerStagingRoot,
    layout, authorities, cutoverConfig,
    receipt, repository: () => TREE, verifySignature: () => true,
    validateRecipient: () => ({ fingerprint: 'f'.repeat(40), sha256: 'e'.repeat(64) }) };
}

test('commissioning layout consumes the runtime producer contract and separates every authority', () => {
  assert.equal(commissioner.LAYOUT.producer, runtime.PRODUCER_PATH);
  assert.equal(commissioner.LAYOUT.observer, runtime.OBSERVER_PATH);
  assert.equal(commissioner.LAYOUT.sampler, runtime.SAMPLER_PATH);
  assert.equal(commissioner.LAYOUT.installReceipt, runtime.INSTALL_RECEIPT_PATH);
  assert.equal(commissioner.LAYOUT.billingReceipt, runtime.BILLING_RECEIPT_PATH);
  assert.equal(commissioner.LAYOUT.recoveryReceipt, runtime.BACKUP_RECEIPT_PATH);
  assert.equal(commissioner.LAYOUT.runtimeFinalizer, runtime.SIGNATURE_FINALIZER_PATH);
  assert.equal(commissioner.AUTHORITIES.runtime.principal, runtime.SIGNING_PRINCIPAL);
  assert.equal(commissioner.AUTHORITIES.runtime.namespace, runtime.SIGNING_NAMESPACE);
  assert.equal(commissioner.AUTHORITIES.runtime.trustRoot, runtime.TRUST_ROOT_PATH);
  assert.equal(commissioner.AUTHORITIES.billing.trustRoot, runtime.BILLING_TRUST_ROOT_PATH);
  assert.equal(commissioner.AUTHORITIES.recovery.trustRoot, runtime.BACKUP_TRUST_ROOT_PATH);
  assert.equal(commissioner.LAYOUT.cutoverConfig, cutover.CONFIG_PATH);
  assert.equal(commissioner.AUTHORITIES.cutover.trustRoot, cutover.TRUST_ROOT_PATH);
  const authorities = Object.values(commissioner.AUTHORITIES);
  assert.equal(new Set(authorities.map((value) => value.principal)).size, authorities.length);
  assert.equal(new Set(authorities.map((value) => value.namespace)).size, authorities.length);
  assert.equal(new Set(authorities.map((value) => value.trustRoot)).size, authorities.length);
  assert.doesNotMatch(fs.readFileSync(require.resolve('./commission-admin-runtime-authority.cjs'), 'utf8'),
    /require\(['"]\.\/produce-admin-control-plane-runtime-acceptance\.cjs['"]\)/);
});

test('R6 hostile: commission binds the exact atomic move inode and no-replace semantic probe', () => {
  const binding = commissioner.measureAtomicMoveAuthority();
  assert.equal(binding.path, process.platform === 'linux' ? '/usr/bin/mv' : '/bin/mv');
  assert.equal(binding.realPath, binding.path);
  assert.equal(binding.noReplaceProbe, 'PASS_DESTINATION_INSERTION_RACE');
  assert.match(binding.dev, /^\d+$/); assert.match(binding.ino, /^\d+$/);
  assert.doesNotThrow(() => commissioner.validateAtomicMoveAuthority(binding, binding));
  assert.throws(() => commissioner.validateAtomicMoveAuthority(
    { ...binding, sha256: '0'.repeat(64) }, binding), /binding drifted/i);
});

test('R7 hostile: commission proves destination insertion after precheck and binds the mechanism', () => {
  assert.equal(typeof commissioner.probeAtomicMoveDestinationInsertionRace, 'function');
  const measured = commissioner.measureAtomicMoveAuthority(process.platform);
  assert.equal(measured.noReplaceProbe, 'PASS_DESTINATION_INSERTION_RACE');
  assert.equal(measured.noReplaceMechanism, process.platform === 'linux'
    ? 'gnu-mv-n-renameat2-noreplace' : 'bsd-mv-n-exclusive-rename');
  for (const [implementation, filename] of [[runtime,
    './produce-admin-control-plane-runtime-acceptance.cjs'], [cutover,
    './verify-admin-control-plane-cutover-receipt.cjs']]) {
    assert.ok(implementation);
    const source = fs.readFileSync(require.resolve(filename), 'utf8');
    assert.match(source, /afterDestinationPrecheck/);
  }
});

test('commission accepts GNU mv -n status 1 only when the foreign destination is preserved', () => {
  assert.equal(commissioner.probeAtomicMoveDestinationInsertionRace(
    process.platform === 'linux' ? '/usr/bin/mv' : '/bin/mv',
    () => ({ status: 1 })), 'PASS_DESTINATION_INSERTION_RACE');
  assert.throws(() => commissioner.probeAtomicMoveDestinationInsertionRace(
    process.platform === 'linux' ? '/usr/bin/mv' : '/bin/mv',
    () => ({ status: 2 })), /destination-insertion race probe failed/i);
});

test('CLI is fixed to the exact release source and never accepts private-key material', () => {
  const privateKeyMarker = ['-----BEGIN OPENSSH ', 'PRIVATE KEY-----\n'].join('');
  assert.deepEqual(commissioner.parseCli(['--preflight', '--expected-sha', SHA,
    '--staging-root', '/var/lib/neryth/runtime-authority-staging']), {
    mode: 'preflight', expectedSha: SHA, stagingRoot: '/var/lib/neryth/runtime-authority-staging',
  });
  assert.throws(() => commissioner.parseCli(['--apply', '--expected-sha', SHA,
    '--private-key', '/root/id_ed25519']), /Usage|private/i);
  assert.throws(() => commissioner.parseAllowedSigner(`principal ${privateKeyMarker}`),
    /public|private/i);
  assert.equal(commissioner.parseAllowedSigner(
    'neryth-openai-billing-readback-v1 ssh-ed25519 QUFBQQ==\n',
  ).principal, 'neryth-openai-billing-readback-v1');
  assert.deepEqual(commissioner.parseCli(['--import-owner-attestations', '--expected-sha', SHA,
    '--staging-root', commissioner.LAYOUT.ownerStagingRoot]), {
    mode: 'import-owner-attestations', expectedSha: SHA,
    stagingRoot: commissioner.LAYOUT.ownerStagingRoot,
  });
});

test('installed commissioner bytes must equal the exact release source before any root operation', (t) => {
  const value = fixture(t);
  assert.doesNotThrow(() => commissioner.assertInstalledCommissioner(SHA, value.layout,
    process.getuid(), value.layout.commissioner));
  fs.chmodSync(value.layout.commissioner, 0o600);
  fs.writeFileSync(value.layout.commissioner, 'drift\n', { mode: 0o500 });
  fs.chmodSync(value.layout.commissioner, 0o500);
  assert.throws(() => commissioner.assertInstalledCommissioner(SHA, value.layout,
    process.getuid(), value.layout.commissioner), /differs|release source/i);
});

test('preflight binds exact source tree and producer/observer/sampler bytes before any install', (t) => {
  const value = fixture(t);
  const plan = commissioner.preflightCommission({ expectedSha: SHA, stagingRoot: value.stagingRoot,
    layout: value.layout, expectedUid: process.getuid(), nowMs: Date.parse('2026-08-21T10:00:30Z'),
    repository: value.repository, verifySignature: value.verifySignature,
    validateRecipient: value.validateRecipient, authorities: value.authorities });
  assert.equal(plan.sourceTree, TREE);
  assert.equal(plan.artifacts.find((item) => item.kind === 'producer').bytes.equals(value.producerBytes), true);
  assert.equal(plan.artifacts.find((item) => item.kind === 'observer').bytes.equals(value.producerBytes), true);
  assert.equal(plan.artifacts.find((item) => item.kind === 'sampler').bytes.equals(value.samplerBytes), true);
  assert.equal(plan.artifacts.find((item) => item.kind === 'composeConfig').bytes.equals(value.composeBytes), true);
  for (const kind of ['samplerWrapper', 'samplerWrapperInternal', 'originGuard', 'originGuardInternal',
    'evidenceExporter', 'evidenceExporterInternal', 'runtimeFinalizer', 'runtimeFinalizerInternal',
    'adminTransfer', 'adminTransferInternal', 'fixtureWrapper', 'fixtureWrapperInternal',
    'sudoers', 'adminSudoers']) {
    assert.equal(Buffer.isBuffer(plan.generated[kind]) && plan.generated[kind].length > 0, true, kind);
  }
  for (const kind of ['samplerWrapperInternal', 'originGuardInternal',
    'evidenceExporterInternal', 'runtimeFinalizerInternal', 'adminTransferInternal',
    'fixtureWrapperInternal']) {
    assert.doesNotThrow(() => new vm.Script(plan.generated[kind].toString().replace(/^#![^\n]*\n/, '')),
      `${kind} syntax`);
    assert.match(plan.generated[kind].toString(), /runtime-authority-commission\.json/);
    assert.match(plan.generated[kind].toString(), /function cVerify\(sha\)/);
    assert.match(plan.generated[kind].toString(), /neryth-runtime-authority-commission-plan/);
    assert.match(plan.generated[kind].toString(), /\/usr\/bin\/ssh-keygen/);
    assert.match(plan.generated[kind].toString(), /neryth-runtime-authority-commission-v1/);
    assert.match(plan.generated[kind].toString(), /runtime-authority-commission\.json\.sig/);
  }
  for (const kind of ['samplerWrapper', 'originGuard', 'evidenceExporter', 'runtimeFinalizer',
    'adminTransfer', 'fixtureWrapper']) {
    assert.equal(spawnSync('/bin/sh', ['-n'], { input: plan.generated[kind] }).status, 0, `${kind} shell syntax`);
  }
  assert.match(plan.generated.sudoers.toString(), /NOPASSWD: NOSETENV:/);
  assert.match(plan.generated.adminSudoers.toString(), /NOPASSWD: NOSETENV:/);
  assert.doesNotMatch(plan.generated.sudoers.toString(), /\/bin\/cat|SSH_CONNECTION|\s\*\s*$/m);
  if (fs.existsSync('/usr/sbin/visudo')) {
    for (const kind of ['sudoers', 'adminSudoers']) {
      const sudoersCheck = path.join(value.root, `${kind}-check`);
      fs.writeFileSync(sudoersCheck, plan.generated[kind], { mode: 0o440 });
      const checked = spawnSync('/usr/sbin/visudo', ['-c', '-f', sudoersCheck],
        { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' } });
      assert.equal(checked.status, 0, checked.stderr || checked.stdout);
    }
  }
  assert.match(plan.generated.originGuardInternal.toString(), /\/usr\/bin\/ss/);
  assert.match(plan.generated.originGuardInternal.toString(), /\/proc\/.*\/fd/);
  assert.match(plan.generated.originGuardInternal.toString(), /ino:/);
  assert.match(plan.generated.originGuardInternal.toString(), /exact sshd child ancestor/);
  assert.match(plan.generated.originGuardInternal.toString(), /sourceTree:authority\.receipt\.sourceTree/);
  assert.match(plan.generated.originGuardInternal.toString(), /load\(n,v,authority\)/);
  assert.doesNotMatch(plan.generated.originGuardInternal.toString(), /SSH_CONNECTION/);
  assert.match(plan.generated.originGuardInternal.toString(), /HOME:'\/var\/empty'/);
  assert.match(plan.generated.originGuardInternal.toString(), /DOCKER_CONFIG:DC/);
  assert.match(plan.generated.samplerWrapperInternal.toString(), /HOME=\/var\/empty/);
  assert.doesNotMatch(plan.generated.samplerWrapperInternal.toString(), /\.docker\/cli-plugins/);
  const samplerInternal = plan.generated.samplerWrapperInternal.toString();
  assert.match(samplerInternal,
    /docker\(\['ps','--no-trunc','--filter','label=com\.docker\.compose\.project=neryth','--filter','label=com\.docker\.compose\.service=frontend','--filter','status=running','--format','\{\{\.ID\}\}'\]\)/);
  assert.doesNotMatch(samplerInternal, /docker\(\['compose'/);
  assert.match(samplerInternal, /\['image','inspect',rows\[0\]\.Image\]/);
  assert.match(samplerInternal, /org\.opencontainers\.image\.revision/);
  assert.match(samplerInternal, /frontend OCI revision does not match expected release/);
  assert.match(samplerInternal, /sample\.images\.frontend === after\.imageId/);
  assert.match(samplerInternal, /frontend\.sourceRevision === after\.sourceRevision/);
  assert.match(samplerInternal, /frontend image authority changed during sample/);
  assert.doesNotMatch(samplerInternal, /stdio:'inherit'/);
  assert.match(plan.generated.originGuardInternal.toString(), /'origin-guard'/);
  const originInternal = plan.generated.originGuardInternal.toString();
  assert.doesNotMatch(originInternal, /PROJECT=path\.dirname\(COMPOSE\)/);
  assert.match(originInternal, /DC="([^"]+)",DC_FILE="\1\/config\.json"/);
  assert.match(originInternal, /safeFile\(DC_FILE,0o600\)/);
  assert.doesNotMatch(originInternal, /safeFile\(DC,0o600\)/);
  assert.match(originInternal,
    /docker\(\['ps','--no-trunc','--filter','label=com\.docker\.compose\.project=neryth','--filter','label=com\.docker\.compose\.service=frontend','--filter','status=running','--format','\{\{\.ID\}\}'\]\)/);
  assert.doesNotMatch(originInternal, /docker\(\['compose'/);
  assert.doesNotMatch(originInternal, /PROJECT='\/home\/nerythdeploy\/neryth'/);
  assert.match(originInternal, /if\(!fs\.existsSync\(n\.journal\)\)/);
  assert.match(originInternal, /function absentSnapshot\(n,id\)/);
  assert.match(originInternal, /stateResidues:fs\.readdirSync\(ROOT\)/);
  assert.match(originInternal, /watchdogTimerLoadState:unitLoad/);
  assert.match(originInternal, /containerTempExists:containerPathExists/);
  assert.match(originInternal, /function directAbort\(\)/);
  assert.match(originInternal, /neryth-origin-direct-abort-proof/);
  assert.match(originInternal, /production Caddy authority changed during absent recovery/);
  assert.match(originInternal, /return common\(s,'recover',authority,\{expectedActiveConfigSha256:expected,activeConfigSha256:observed,overrideRemoved:true,watchdogActive:false,productionConfigRestored:true\}\)/);
  assert.match(plan.generated.evidenceExporterInternal.toString(), /'evidence-exporter'/);
  assert.match(plan.generated.runtimeFinalizerInternal.toString(), /'runtime-signature-finalizer'/);
  const fixtureInternal = plan.generated.fixtureWrapperInternal.toString();
  assert.match(fixtureInternal, /\/srv\/neryth-rehearsals\//);
  assert.match(fixtureInternal, /source is dirty/);
  assert.match(fixtureInternal, /org\.opencontainers\.image\.revision/);
  assert.match(fixtureInternal, /com\.docker\.compose\.config-hash/);
  assert.match(fixtureInternal, /'CREATING'/);
  assert.match(fixtureInternal, /'CLEANING'/);
  assert.match(fixtureInternal, /'RECOVERING'/);
  assert.match(fixtureInternal, /O_EXCL\|fs\.constants\.O_NOFOLLOW/);
  assert.match(fixtureInternal, /fixture wrapper stdin is forbidden/);
  assert.match(fixtureInternal, /buildPostAuthorizedDeleteSql/);
  assert.match(fixtureInternal, /Module=require\('node:module'\)/);
  assert.match(fixtureInternal, /_compile\(bytes\.toString\('utf8'\),CONTRACT\)/);
  assert.doesNotMatch(fixtureInternal, /require\(CONTRACT\)/);
  assert.match(fixtureInternal, /foreignWorkOrderIdSha256/);
  assert.match(fixtureInternal, /postAuthorizedDeleteForeignTenantRowExists:true,adminDeleteAuthorized:true/);
  assert.match(fixtureInternal, /\/usr\/bin\/docker/);
  assert.doesNotMatch(fixtureInternal, /docker\s+compose|\.docker\/cli-plugins|SSH_CONNECTION/);
  for (const mode of ['preflight', 'create', 'observe', 'cleanup', 'recover']) {
    assert.match(plan.generated.sudoers.toString(), new RegExp(`candidate-fixture.*\\^${mode} `));
  }
  for (const name of ['commission-receipt', 'commission-signature', 'commission-trust',
    'install-receipt', 'install-signature', 'install-trust',
    'runtime-signature', 'runtime-finalization-journal']) {
    assert.match(plan.generated.evidenceExporterInternal.toString(), new RegExp(name));
    assert.match(plan.generated.sudoers.toString(), new RegExp(name));
  }
  assert.equal(plan.artifacts.find((item) => item.kind === 'cutover-config').path,
    value.layout.cutoverConfig);
  assert.equal(plan.artifacts.find((item) => item.kind === 'cutover-recipient').path,
    value.layout.cutoverRecipient);
  assert.equal(plan.artifacts.find((item) => item.kind === 'adminTransfer').path,
    value.layout.adminTransfer);
  assert.equal(plan.artifacts.find((item) => item.kind === 'adminTransferInternal').path,
    value.layout.adminTransferInternal);
  assert.equal(plan.artifacts.find((item) => item.kind === 'adminSudoers').path,
    value.layout.adminSudoers);
  assert.equal(plan.artifacts.find((item) => item.kind === 'fixtureWrapper').path,
    value.layout.fixtureWrapper);
  assert.equal(plan.artifacts.find((item) => item.kind === 'fixtureWrapperInternal').path,
    value.layout.fixtureWrapperInternal);
  assert.equal(plan.artifacts.find((item) => item.kind === 'fixtureContract').path,
    value.layout.fixtureContract);
  assert.equal(plan.artifacts.find((item) => item.kind === 'fixtureContract').bytes
    .equals(value.fixtureSourceBytes), true);
  assert.equal(plan.artifacts.find((item) => item.kind === 'commission-trust').path,
    value.authorities.commission.trustRoot);
  assert.equal(plan.artifacts.length, 32);
  assert.equal(plan.recipientFingerprint, 'f'.repeat(40));
});

test('pre-arm recovery failpoints reject every partial or foreign residue and permit only exact absence', () => {
  const clean = {
    journalExists: false,
    overrideExists: false,
    stateResidues: [],
    containerTempExists: false,
    watchdogTimerLoadState: 'not-found',
    watchdogServiceLoadState: 'not-found',
  };
  assert.equal(commissioner.assertOriginAbsentRecoveryState(clean), true);
  const failpoints = [
    ['after-override-before-journal', { overrideExists: true }],
    ['journal-without-override', { journalExists: true }],
    ['journal-publication-temp-only', { stateResidues: [SHA + '-' + '1'.repeat(32) + '.journal.json.new-deadbeef'] }],
    ['container-override-temp-only', { containerTempExists: true }],
    ['watchdog-timer-only', { watchdogTimerLoadState: 'loaded' }],
    ['watchdog-service-only', { watchdogServiceLoadState: 'loaded' }],
  ];
  for (const [name, drift] of failpoints) {
    assert.throws(() => commissioner.assertOriginAbsentRecoveryState({ ...clean, ...drift }),
      /partial|residue/i, name);
  }
});

test('root sampler provenance rejects stale markers, stale OCI revisions, and image swaps', () => {
  const imageId = 'sha256:' + '2'.repeat(64);
  const before = { containerId: '1'.repeat(64), imageId, sourceRevision: SHA };
  const after = { ...before };
  const frontend = { imageId, sourceRevision: SHA, memoryUsedPercent: 17.5,
    running: true, healthy: true, restartCount: 0 };
  const sample = { releaseSha: SHA, images: { backend: 'sha256:' + '3'.repeat(64),
    worker: 'sha256:' + '4'.repeat(64), frontend: imageId },
  containers: { backend: {}, worker: {}, frontend } };
  assert.equal(commissioner.assertFrontendSampleProvenance({ sample, expectedSha: SHA,
    before, after }), true);
  assert.throws(() => commissioner.assertFrontendSampleProvenance({
    sample: { ...sample, images: { ...sample.images, frontend: 'sha256:' + '5'.repeat(64) } },
    expectedSha: SHA, before, after,
  }), /identity|provenance/i);
  assert.throws(() => commissioner.assertFrontendSampleProvenance({
    sample, expectedSha: SHA, before, after: { ...after, sourceRevision: 'b'.repeat(40) },
  }), /authority|revision/i);
  assert.throws(() => commissioner.assertFrontendSampleProvenance({
    sample, expectedSha: SHA, before,
    after: { ...after, containerId: '6'.repeat(64), imageId: 'sha256:' + '7'.repeat(64) },
  }), /changed|authority/i);
  assert.throws(() => commissioner.assertFrontendSampleProvenance({
    sample: { ...sample, containers: { ...sample.containers,
      frontend: { ...frontend, restartCount: 1 } } },
    expectedSha: SHA, before, after,
  }), /provenance/i);
});

test('fixture compose authority requires exact image, always-restart, and health bindings', () => {
  const valid = Buffer.from(`services:
  db:
    image: db@sha256:${'1'.repeat(64)}
    restart: always
    healthcheck: {}
  backend:
    image: neryth-app
    restart: "always"
    healthcheck:
  redis:
    image: redis:7-alpine
    restart: always
    healthcheck: {}
`);
  assert.deepEqual(commissioner.parseFixtureComposeBindings(valid), {
    db: { image: `db@sha256:${'1'.repeat(64)}`, restart: 'always', healthcheck: true },
    backend: { image: 'neryth-app', restart: 'always', healthcheck: true },
    redis: { image: 'redis:7-alpine', restart: 'always', healthcheck: true },
  });
  assert.throws(() => commissioner.parseFixtureComposeBindings(
    Buffer.from(valid.toString().replace('    healthcheck: {}\n  backend:', '  backend:'))),
  /health|db|binding/i);
  assert.throws(() => commissioner.parseFixtureComposeBindings(
    Buffer.from(valid.toString().replace('restart: always', 'restart: unless-stopped'))),
  /restart|db|binding/i);
});

test('cutover public configuration rejects path drift and private recipient material', (t) => {
  const value = fixture(t);
  assert.deepEqual(commissioner.validateCutoverConfig(value.cutoverConfig, value.layout),
    value.cutoverConfig);
  const drifted = globalThis.structuredClone(value.cutoverConfig);
  drifted.encryptionRecipientPath = '/tmp/operator-selected-recipient.asc';
  assert.throws(() => commissioner.validateCutoverConfig(drifted, value.layout), /recipient|path/i);
  assert.throws(() => commissioner.validatePublicRecipient(
    Buffer.from('-----BEGIN PGP PRIVATE KEY BLOCK-----\nforbidden\n-----END PGP PRIVATE KEY BLOCK-----\n')),
  /public|private/i);
});

test('cutover configuration accepts equal database names only on distinct source endpoints', (t) => {
  const value = fixture(t);
  const sameDatabaseName = globalThis.structuredClone(value.cutoverConfig);
  sameDatabaseName.sourceDatabaseNames = ['neryth', 'neryth'];
  sameDatabaseName.hostinger.database = 'neryth';
  sameDatabaseName.datahost.database = 'neryth';
  assert.deepEqual(commissioner.validateCutoverConfig(sameDatabaseName, value.layout),
    sameDatabaseName);

  const sameEndpoint = globalThis.structuredClone(sameDatabaseName);
  sameEndpoint.hostinger.host = 'DB.EXAMPLE.COM';
  sameEndpoint.datahost.host = 'db.example.com.';
  sameEndpoint.datahost.port = sameEndpoint.hostinger.port;
  assert.throws(() => commissioner.validateCutoverConfig(sameEndpoint, value.layout),
    /source database|endpoint|identity/i);
});

function options(value, extra = {}) {
  return { expectedSha: SHA, stagingRoot: value.stagingRoot, layout: value.layout,
    authorities: value.authorities, expectedUid: process.getuid(),
    nowMs: Date.parse('2026-08-21T10:00:30Z'), repository: value.repository,
    verifySignature: value.verifySignature, verifyCommissionSignature: value.verifySignature,
    validateRecipient: value.validateRecipient, ...extra };
}

function stageSignedCommission(value) {
  const plan = commissioner.preflightCommission(options(value));
  fs.writeFileSync(path.join(value.stagingRoot, 'runtime-authority-commission.json'),
    plan.authorityReceiptBytes, { mode: 0o600 });
  fs.writeFileSync(path.join(value.stagingRoot, 'runtime-authority-commission.json.sig'),
    'commission-sshsig\n', { mode: 0o600 });
  return plan;
}

function commissionOptions(value, extra = {}) {
  if (!fs.existsSync(path.join(value.stagingRoot, 'runtime-authority-commission.json'))) {
    stageSignedCommission(value);
  }
  return options(value, extra);
}

test('apply requires the exact owner-signed commission receipt and its distinct SSHSIG authority', (t) => {
  {
    const value = fixture(t);
    const plan = stageSignedCommission(value);
    const drifted = globalThis.structuredClone(plan.authorityReceipt);
    drifted.commissionId = '0'.repeat(64);
    fs.writeFileSync(path.join(value.stagingRoot, 'runtime-authority-commission.json'),
      runtime.canonicalBytes(drifted), { mode: 0o600 });
    assert.throws(() => commissioner.commissionAuthority(options(value)), /differs from the exact plan/i);
  }
  {
    const value = fixture(t);
    stageSignedCommission(value);
    let verified = 0;
    const result = commissioner.commissionAuthority(options(value, {
      verifyCommissionSignature: ({ bytes, signaturePath, trustRootPath, authority }) => {
        assert.equal(bytes.equals(fs.readFileSync(path.join(value.stagingRoot,
          'runtime-authority-commission.json'))), true);
        assert.equal(signaturePath, path.join(value.stagingRoot,
          'runtime-authority-commission.json.sig'));
        assert.equal(trustRootPath, path.join(value.stagingRoot, authority.stagingName));
        assert.equal(authority.principal, 'neryth-runtime-authority-commission-v1');
        assert.equal(authority.namespace, 'neryth-runtime-authority-commission');
        verified += 1;
      },
    }));
    assert.equal(result.status, 'PASS');
    assert.equal(verified, 1);
    assert.equal(fs.readFileSync(value.layout.commissionSignature, 'utf8'), 'commission-sshsig\n');
  }
});

test('commissioning is durable, no-replace, and idempotently revalidates a completed journal', (t) => {
  const value = fixture(t);
  const first = commissioner.commissionAuthority(commissionOptions(value));
  assert.equal(first.status, 'PASS');
  assert.equal(first.recovered, false);
  assert.equal(first.artifactCount, 32);
  assert.equal(fs.readFileSync(value.layout.producer).equals(value.producerBytes), true);
  assert.equal(fs.readFileSync(value.layout.observer).equals(value.producerBytes), true);
  assert.equal(fs.readFileSync(value.layout.sampler).equals(value.samplerBytes), true);
  assert.equal(fs.statSync(value.layout.producer).mode & 0o777, 0o500);
  assert.equal(fs.statSync(value.layout.installReceipt).mode & 0o777, 0o600);
  assert.equal(first.commissionReceipt, value.layout.commissionReceipt);
  assert.equal(first.commissionSignature, value.layout.commissionSignature);
  assert.equal(fs.statSync(value.layout.commissionReceipt).mode & 0o777, 0o600);
  assert.equal(fs.statSync(value.layout.commissionReceipt).nlink, 1);
  const commissionReceiptBytes = fs.readFileSync(value.layout.commissionReceipt);
  const commissionReceipt = JSON.parse(commissionReceiptBytes);
  assert.equal(Buffer.from(`${JSON.stringify(commissionReceipt)}\n`).equals(commissionReceiptBytes), true);
  assert.deepEqual(Object.keys(commissionReceipt), ['schemaVersion', 'kind', 'releaseSha', 'sourceTree',
    'installReceiptSha256', 'commissionId', 'installedAt', 'moveAuthority', 'artifacts']);
  assert.equal(commissionReceipt.moveAuthority.path,
    process.platform === 'linux' ? '/usr/bin/mv' : '/bin/mv');
  assert.equal(commissionReceipt.moveAuthority.noReplaceProbe, 'PASS_DESTINATION_INSERTION_RACE');
  assert.equal(commissionReceipt.kind, 'neryth-runtime-authority-commission');
  assert.equal(commissionReceipt.installReceiptSha256,
    runtime.sha256(fs.readFileSync(value.layout.installReceipt)));
  assert.equal(commissionReceipt.artifacts.length, 32);
  assert.equal(new Set(commissionReceipt.artifacts.map((artifact) => artifact.kind)).size, 32);
  assert.equal(new Set(commissionReceipt.artifacts.map((artifact) => artifact.path)).size, 32);
  const commissionPlan = { schemaVersion: 1, kind: 'neryth-runtime-authority-commission-plan',
    releaseSha: commissionReceipt.releaseSha, sourceTree: commissionReceipt.sourceTree,
    installReceiptSha256: commissionReceipt.installReceiptSha256,
    moveAuthority: commissionReceipt.moveAuthority,
    artifacts: commissionReceipt.artifacts };
  assert.equal(commissionReceipt.commissionId, runtime.sha256(runtime.canonicalBytes(commissionPlan)));
  assert.equal(fs.readdirSync(first.journalDirectory).length, 33);
  const replay = commissioner.commissionAuthority(commissionOptions(value));
  assert.equal(replay.status, 'PASS');
  assert.equal(replay.recovered, true);
  assert.equal(replay.commissionId, first.commissionId);
});

test('crash between exclusive install and journal append is safely adopted only when bytes and metadata match', (t) => {
  const value = fixture(t);
  let crashed = false;
  assert.throws(() => commissioner.commissionAuthority(commissionOptions(value, { checkpoint: ({ artifact }) => {
    if (!crashed && artifact === 'producer') { crashed = true; throw new Error('simulated crash'); }
  } })), /simulated crash/);
  assert.equal(fs.readFileSync(value.layout.producer).equals(value.producerBytes), true);
  const recovered = commissioner.commissionAuthority(commissionOptions(value));
  assert.equal(recovered.status, 'PASS');
  assert.equal(recovered.recovered, true);
  assert.equal(fs.readdirSync(recovered.journalDirectory).length, 33);
});

test('publication recovers partial temp and linked-pair crash windows without exposing partial final bytes', (t) => {
  {
    const value = fixture(t);
    const plan = commissioner.preflightCommission(options(value));
    const producer = plan.artifacts.find((artifact) => artifact.kind === 'producer');
    const temp = commissioner.publicationTempPath(producer.path, producer.bytes, producer.mode);
    fs.writeFileSync(temp, producer.bytes.subarray(0, 7), { mode: producer.mode });
    const result = commissioner.commissionAuthority(commissionOptions(value));
    assert.equal(result.status, 'PASS');
    assert.equal(fs.existsSync(temp), false);
    assert.equal(fs.readFileSync(producer.path).equals(producer.bytes), true);
    assert.equal(fs.statSync(producer.path).nlink, 1);
  }
  {
    const value = fixture(t);
    const plan = commissioner.preflightCommission(options(value));
    const producer = plan.artifacts.find((artifact) => artifact.kind === 'producer');
    const temp = commissioner.publicationTempPath(producer.path, producer.bytes, producer.mode);
    fs.writeFileSync(temp, producer.bytes, { mode: producer.mode });
    fs.linkSync(temp, producer.path);
    assert.equal(fs.statSync(producer.path).nlink, 2);
    const result = commissioner.commissionAuthority(commissionOptions(value));
    assert.equal(result.status, 'PASS');
    assert.equal(fs.existsSync(temp), false);
    assert.equal(fs.readFileSync(producer.path).equals(producer.bytes), true);
    assert.equal(fs.statSync(producer.path).nlink, 1);
  }
});

test('precreated drift, writable parent, symlink, hardlink, extra staging, and reused keys fail closed', (t) => {
  {
    const value = fixture(t);
    fs.writeFileSync(value.layout.producer, 'wrong\n', { mode: 0o500 });
    assert.throws(() => commissioner.commissionAuthority(commissionOptions(value)), /bytes drifted|collision/i);
  }
  {
    const value = fixture(t);
    fs.chmodSync(path.dirname(value.layout.producer), 0o777);
    assert.throws(() => commissioner.commissionAuthority(commissionOptions(value)), /directory.*unsafe/i);
  }
  {
    const value = fixture(t);
    fs.symlinkSync(path.join(value.scripts, 'produce-admin-control-plane-runtime-acceptance.cjs'),
      value.layout.producer);
    assert.throws(() => commissioner.commissionAuthority(commissionOptions(value)), /unsafe|symlink|authority/i);
  }
  {
    const value = fixture(t);
    fs.linkSync(path.join(value.scripts, 'produce-admin-control-plane-runtime-acceptance.cjs'),
      path.join(value.scripts, 'hardlink.cjs'));
    assert.throws(() => commissioner.preflightCommission(options(value)), /single-link/i);
  }
  {
    const value = fixture(t);
    fs.writeFileSync(path.join(value.stagingRoot, 'owner-private-key'), 'forbidden\n', { mode: 0o600 });
    assert.throws(() => commissioner.preflightCommission(options(value)), /inventory|forbidden/i);
  }
  {
    const value = fixture(t);
    const install = commissioner.AUTHORITIES.install;
    const billing = commissioner.AUTHORITIES.billing;
    const key = fs.readFileSync(path.join(value.stagingRoot, install.stagingName), 'utf8').trim().split(/\s+/)[2];
    fs.writeFileSync(path.join(value.stagingRoot, billing.stagingName),
      `${billing.principal} ssh-ed25519 ${key}\n`, { mode: 0o600 });
    assert.throws(() => commissioner.preflightCommission(options(value)), /distinct/i);
  }
  {
    const value = fixture(t);
    fs.writeFileSync(path.join(value.stagingRoot, commissioner.AUTHORITIES.install.stagingName),
      `${commissioner.AUTHORITIES.install.principal} ssh-ed25519 QUFBQQ==\n`, { mode: 0o600 });
    assert.throws(() => commissioner.preflightCommission(options(value)), /trust anchor/i);
  }
});

function bindOwnerEvidence(values) {
  const root = '/Users/kaantufan/.neryth/runtime-acceptance';
  const derivedAttestationProjection = (receipt) => {
    const projected = JSON.parse(JSON.stringify(receipt));
    delete projected.evidenceBundleSha256;
    delete projected.evidenceBundle.derivedJournal;
    return projected;
  };
  let ino = 100;
  const binding = (name, digest, bytes = 64) => ({ path: `${root}/${name}`, sha256: digest,
    bytes, mode: 0o600, dev: 1, ino: ino += 1, nlink: 1 });
  const journalBinding = (mode, nonce, outputs, attestation) => {
    const derivedRoot = `${root}/derived-${SHA}-${nonce}`;
    const value = { schemaVersion: 1, kind: 'neryth-owner-derived-evidence-journal',
      releaseSha: SHA, requestNonce: nonce, mode, derivedRoot, state: 'terminal',
      outputs: outputs.map(([kind, output]) => ({ kind, ...output, state: 'published' })),
      terminalPlanSha256: runtime.sha256(runtime.canonicalBytes(
        derivedAttestationProjection(attestation))),
      attestation: derivedAttestationProjection(attestation) };
    const bytes = runtime.canonicalBytes(value);
    return { ...binding(`derived-${SHA}-${nonce}/derived-evidence.journal.json`,
      runtime.sha256(bytes), bytes.length), state: 'terminal', value };
  };
  let billingBundle = { schemaVersion: 1, kind: 'neryth-openai-billing-evidence-bundle',
    releaseSha: SHA, requestNonce: values.billing.requestNonce, observedAt: values.billing.observedAt,
    capture: binding(`derived-${SHA}-${values.billing.requestNonce}/openai-billing-capture.json`, values.billing.captureSha256),
    captureValue: { schemaVersion: 1, kind: 'neryth-authenticated-openai-billing-capture',
      releaseSha: SHA, observedAt: values.billing.observedAt, provider: 'openai',
      accountScope: 'authenticated-owner-account', sessionState: 'authenticated',
      settingsSurface: 'billing-overview', autoRechargeState: 'disabled' },
    providerTranscript: { schemaVersion: 1, kind: 'neryth-openai-provider-command-transcript',
      command: '/usr/bin/curl', argvSha256: '1'.repeat(64), responseSha256: '2'.repeat(64),
      responseBytes: 128, credentialConfigSha256: '5'.repeat(64),
      organizationIdSha256: '3'.repeat(64), requestIdSha256: '4'.repeat(64), status: 0 },
    exportRoot: `${root}/exports/billing-${values.billing.requestNonce}` };
  values.billing.evidenceBundle = billingBundle;
  billingBundle = { ...billingBundle, derivedJournal: journalBinding('billing',
    values.billing.requestNonce, [['billingCapture', billingBundle.capture]], values.billing) };
  delete values.billing.evidenceBundle;
  values.billing.evidenceBundleSha256 = runtime.sha256(runtime.canonicalBytes(billingBundle));
  values.billing.evidenceBundle = billingBundle;
  const restoreSteps = [['manifest-signature-verified', '/usr/bin/ssh-keygen'],
    ['gpg-secret-key-receipt-measured', '/opt/neryth/bin/gpg'],
    ['database-ciphertext-decrypted', '/opt/neryth/bin/gpg'],
    ['database-archive-verified', '/opt/neryth/bin/pg_restore'],
    ['uploads-ciphertext-decrypted', '/opt/neryth/bin/gpg'],
    ['uploads-archive-verified', '/usr/bin/tar'], ['before-database-create', '/opt/neryth/bin/psql'],
    ['database-created', '/opt/neryth/bin/createdb'],
    ['database-ownership-marker-written', '/opt/neryth/bin/psql'],
    ['database-created-identity-measured', '/opt/neryth/bin/psql'],
    ['database-restored', '/opt/neryth/bin/pg_restore'],
    ['database-identity-measured', '/opt/neryth/bin/psql'],
    ['admin-five-table-aggregate-measured', '/opt/neryth/bin/psql'],
    ['before-database-drop', '/opt/neryth/bin/psql'],
    ['database-dropped', '/opt/neryth/bin/dropdb'],
    ['database-drop-confirmed', '/opt/neryth/bin/psql']]
    .map(([kind, command]) => ({ kind, command, argvSha256: '1'.repeat(64), status: 0,
      stdinSha256: '2'.repeat(64), stdoutSha256: '3'.repeat(64), stdoutBytes: 0,
      stderrSha256: '4'.repeat(64) }));
  const files = {
    manifest: binding('backup-manifest.json', values.recovery.backupManifestSha256),
    manifestSignature: binding('backup-manifest.json.sig', '8'.repeat(64)),
    backupTrustRoot: binding('backup-manifest.allowed_signers', '9'.repeat(64)),
    restoreAuthority: binding('restore-authority.json', 'b'.repeat(64)),
    pgpass: binding('restore.pgpass', 'c'.repeat(64)),
    databaseCiphertext: binding('database.tar.zst.gpg', values.recovery.databaseCiphertextSha256),
    uploadsCiphertext: binding('uploads.tar.zst.gpg', values.recovery.uploadsCiphertextSha256),
    disposableDatabaseIdentity: binding(`derived-${SHA}-${values.recovery.requestNonce}/disposable-database-identity.json`,
      values.recovery.disposableDatabaseIdentitySha256),
    restoreLog: binding(`derived-${SHA}-${values.recovery.requestNonce}/restore-log.json`, values.recovery.restoreLogSha256),
    restoreDatabaseJournal: null,
  };
  const restoreDatabaseLifecycle = { schemaVersion: 1,
    kind: 'neryth-owner-restore-database-lifecycle', releaseSha: SHA,
    requestNonce: values.recovery.requestNonce, clusterSystemIdentifier: '123456789',
    databaseName: `${values.recovery.targetDatabase}_${values.recovery.requestNonce.slice(0, 16)}`,
    databaseOwner: 'neryth_restore',
    ownershipMarker: `neryth-owner-restore:${SHA}:${values.recovery.requestNonce}`,
    preexisting: 'absent', databaseOid: 42, state: 'dropped' };
  files.restoreDatabaseJournal = binding(
    `derived-${SHA}-${values.recovery.requestNonce}/restore-database-lifecycle.journal.json`,
    runtime.sha256(runtime.canonicalBytes(restoreDatabaseLifecycle)));
  let recoveryBundle = { schemaVersion: 1, kind: 'neryth-owner-mac-backup-evidence-bundle',
    releaseSha: SHA, requestNonce: values.recovery.requestNonce, observedAt: values.recovery.observedAt,
    targetDatabase: values.recovery.targetDatabase, files,
    manifest: { releaseSha: SHA, targetDatabase: values.recovery.targetDatabase,
      sourceAdminDigest: values.recovery.sourceAdminDigest,
      databaseCiphertext: { sha256: values.recovery.databaseCiphertextSha256 },
      uploadsCiphertext: { sha256: values.recovery.uploadsCiphertextSha256 } },
    disposableDatabaseIdentity: { identityDigest: values.recovery.disposableDatabaseIdentitySha256,
      restoredAdminDigest: values.recovery.restoredAdminDigest },
    restoreLog: { releaseSha: SHA },
    restoreDatabaseLifecycle,
    execution: { schemaVersion: 1, kind: 'neryth-owner-mac-fixed-restore-transcript',
      databaseIdentitySha256: values.recovery.disposableDatabaseIdentitySha256,
      adminAggregateSha256: values.recovery.restoredAdminDigest,
      restoreAuthoritySha256: files.restoreAuthority.sha256, pgpassSha256: files.pgpass.sha256,
      trustRootSha256: files.backupTrustRoot.sha256,
      manifestSignatureSha256: files.manifestSignature.sha256, databaseDropped: true,
      steps: restoreSteps },
    exportRoot: `${root}/exports/recovery-${values.recovery.requestNonce}` };
  values.recovery.evidenceBundle = recoveryBundle;
  recoveryBundle = { ...recoveryBundle, derivedJournal: journalBinding('recovery',
    values.recovery.requestNonce,
    [['disposableDatabaseIdentity', files.disposableDatabaseIdentity],
      ['restoreLog', files.restoreLog]], values.recovery) };
  delete values.recovery.evidenceBundle;
  values.recovery.evidenceBundleSha256 = runtime.sha256(runtime.canonicalBytes(recoveryBundle));
  values.recovery.evidenceBundle = recoveryBundle;
  return values;
}

function stageOwnerAttestations(value, mutate = () => {}) {
  const values = bindOwnerEvidence({
    billing: { schemaVersion: 1, kind: 'neryth-openai-billing-readback',
      releaseSha: SHA, requestNonce: 'd'.repeat(64), observedAt: '2026-08-21T10:00:10Z', provider: 'openai',
      accountScope: 'authenticated-owner-account', authenticated: true,
      settingsSurface: 'billing-overview', autoRechargeEnabled: false, captureSha256: '1'.repeat(64) },
    recovery: { schemaVersion: 1, kind: 'neryth-owner-mac-backup-restore',
      releaseSha: SHA, requestNonce: 'e'.repeat(64), observedAt: '2026-08-21T10:00:10Z', targetDatabase: 'neryth_cutover_rehearsal',
    backupKind: 'runtime-acceptance', backupManifestSha256: '2'.repeat(64),
    manifestSignatureVerified: true, databaseCiphertextSha256: '3'.repeat(64),
    databaseCiphertextVerified: true, uploadsCiphertextSha256: '4'.repeat(64),
    uploadsCiphertextVerified: true, disposableDatabaseCreated: true,
    disposableDatabaseIdentitySha256: '5'.repeat(64), sourceAdminDigest: '6'.repeat(64),
      restoredAdminDigest: '6'.repeat(64), disposableDatabaseDropped: true,
      restoreLogSha256: '7'.repeat(64) },
  });
  mutate(values);
  for (const [kind, name] of [['billing', 'openai-billing-readback'],
    ['recovery', 'owner-mac-backup-restore']]) {
    fs.writeFileSync(path.join(value.ownerStagingRoot, `${name}.json`), runtime.canonicalBytes(values[kind]),
      { mode: 0o600 });
    fs.writeFileSync(path.join(value.ownerStagingRoot, `${name}.json.sig`), `${kind}-sshsig\n`, { mode: 0o600 });
  }
}

test('fresh owner SSHSIG attestations import to fixed root-owned runtime paths with a separate crash journal', (t) => {
  const value = fixture(t);
  commissioner.commissionAuthority(commissionOptions(value));
  stageOwnerAttestations(value);
  let verified = 0;
  const importOptions = { expectedSha: SHA, stagingRoot: value.ownerStagingRoot, layout: value.layout,
    authorities: value.authorities, expectedUid: process.getuid(),
    nowMs: Date.parse('2026-08-21T10:00:30Z'), verifySignature: ({ authority }) => {
      assert.ok(['neryth-openai-billing-readback', 'neryth-owner-mac-recovery'].includes(authority.namespace));
      verified += 1;
    }, verifyCommissionSignature: () => true, verifyInstall: () => true };
  const imported = commissioner.importOwnerAttestations(importOptions);
  assert.equal(imported.status, 'PASS');
  assert.equal(imported.targetDatabase, 'neryth_cutover_rehearsal');
  assert.equal(imported.artifactCount, 4);
  assert.equal(imported.recovered, false);
  assert.equal(verified, 2);
  assert.equal(fs.statSync(value.layout.billingReceipt).mode & 0o777, 0o600);
  assert.equal(fs.statSync(value.layout.recoveryReceipt).mode & 0o777, 0o600);
  assert.equal(fs.readdirSync(imported.journalDirectory).length, 5);
  const replay = commissioner.importOwnerAttestations(importOptions);
  assert.equal(replay.recovered, true);
  assert.equal(replay.commissionId, imported.commissionId);
});

test('owner import rejects stale/auto-recharge-enabled or non-exact staging and never replaces drift', (t) => {
  {
    const value = fixture(t);
    commissioner.commissionAuthority(commissionOptions(value));
    stageOwnerAttestations(value, (items) => { items.billing.autoRechargeEnabled = true; });
    assert.throws(() => commissioner.preflightOwnerAttestations({ expectedSha: SHA,
      stagingRoot: value.ownerStagingRoot, layout: value.layout, authorities: value.authorities,
      expectedUid: process.getuid(), nowMs: Date.parse('2026-08-21T10:00:30Z'),
      verifySignature: () => true, verifyCommissionSignature: () => true,
      verifyInstall: () => true }), /billing|recharge/i);
  }
  {
    const value = fixture(t);
    commissioner.commissionAuthority(commissionOptions(value));
    stageOwnerAttestations(value);
    fs.writeFileSync(path.join(value.ownerStagingRoot, 'private-key'), 'forbidden\n', { mode: 0o600 });
    assert.throws(() => commissioner.preflightOwnerAttestations({ expectedSha: SHA,
      stagingRoot: value.ownerStagingRoot, layout: value.layout, authorities: value.authorities,
      expectedUid: process.getuid(), nowMs: Date.parse('2026-08-21T10:00:30Z'),
      verifySignature: () => true, verifyCommissionSignature: () => true,
      verifyInstall: () => true }), /inventory/i);
  }
  {
    const value = fixture(t);
    commissioner.commissionAuthority(commissionOptions(value));
    stageOwnerAttestations(value);
    fs.writeFileSync(value.authorities.billing.trustRoot,
      `${value.authorities.billing.principal} ssh-ed25519 QUFBQQ==\n`, { mode: 0o600 });
    assert.throws(() => commissioner.preflightOwnerAttestations({ expectedSha: SHA,
      stagingRoot: value.ownerStagingRoot, layout: value.layout, authorities: value.authorities,
      expectedUid: process.getuid(), nowMs: Date.parse('2026-08-21T10:00:30Z'),
      verifySignature: () => true, verifyCommissionSignature: () => true,
      verifyInstall: () => true }), /installed runtime authority bytes drifted/i);
  }
  {
    const value = fixture(t);
    commissioner.commissionAuthority(commissionOptions(value));
    stageOwnerAttestations(value);
    fs.writeFileSync(value.layout.billingReceipt, 'drift\n', { mode: 0o600 });
    assert.throws(() => commissioner.importOwnerAttestations({ expectedSha: SHA,
      stagingRoot: value.ownerStagingRoot, layout: value.layout, authorities: value.authorities,
      expectedUid: process.getuid(), nowMs: Date.parse('2026-08-21T10:00:30Z'),
      verifySignature: () => true, verifyCommissionSignature: () => true,
      verifyInstall: () => true }), /drift|collision/i);
  }
});
