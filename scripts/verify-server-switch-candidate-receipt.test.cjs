const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const runtimeProducer = require('./produce-admin-control-plane-runtime-acceptance.cjs');

const script = path.join(__dirname, 'verify-server-switch-candidate-receipt.sh');
const sha = 'a'.repeat(40);
function runtimeObservation(observedAt) {
  const environment = { aiEnabled: 'true', aiProvider: 'openai', chatModel: 'gpt-4o-mini',
    embeddingModel: 'text-embedding-3-small', embeddingDimensions: '1536', openaiBaseUrl: '',
    smtpHost: 'smtp.gmail.com', smtpPort: '587', smtpSecure: 'false', sendgridEnabled: 'false',
    sendgridWebhookEnabled: 'false', storageProvider: 'local', localStorageProductionEnabled: 'true' };
  return { schemaVersion: 1, kind: 'neryth-admin-runtime-observation', releaseSha: sha,
    targetDatabase: 'neryth_cutover_rehearsal', targetContextSha256: 'e'.repeat(64), observedAt,
    provenance: { repoHead: sha, repoClean: true, installReceiptSha256: '1'.repeat(64),
      backendImageId: `sha256:${'2'.repeat(64)}`, backendImageDigest: `neryth-app@sha256:${'3'.repeat(64)}`,
      frontendImageId: `sha256:${'f'.repeat(64)}`, frontendSourceRevision: sha,
      daemonId: 'daemon-1234', daemonServerVersion: '27.1.1', daemonRootDigest: '4'.repeat(64),
      backendImageIdAfter: `sha256:${'2'.repeat(64)}`,
      backendImageDigestAfter: `neryth-app@sha256:${'3'.repeat(64)}`,
      frontendImageIdAfter: `sha256:${'f'.repeat(64)}`, frontendSourceRevisionAfter: sha,
      daemonIdAfter: 'daemon-1234' },
    runtimeEnvironment: environment, runtimeEnvironmentAfter: { ...environment },
    billing: { provider: 'openai', accountScope: 'authenticated-owner-account', autoRechargeEnabled: false,
      observedAt, captureSha256: '0'.repeat(64), attestationSha256: '5'.repeat(64) },
    aiProbe: { chat: { provider: 'openai', requestedModel: 'gpt-4o-mini', observedModel: 'gpt-4o-mini',
      responseIdSha256: '6'.repeat(64), completedAt: observedAt },
    embedding: { provider: 'openai', requestedModel: 'text-embedding-3-small',
      observedModel: 'text-embedding-3-small', vectorDimensions: 1536,
      responseIdSha256: '7'.repeat(64), completedAt: observedAt } },
    malware: { containerHealth: 'healthy', engineVersion: '1.4.3', signatureVersion: '27123',
      signatureAgeSeconds: 60, safeScanResult: 'OK', eicarScanResult: 'FOUND' },
    monitor: { exactShaAndImages: true, database: true, redis: true, backend: true, worker: true,
      frontend: true, queues: true, resources: true, originPolicy: true, backupFresh: true },
    backupRestore: { backupKind: 'runtime-acceptance', backupManifestSha256: 'a'.repeat(64),
      manifestSignatureVerified: true, databaseCiphertextSha256: 'b'.repeat(64),
      databaseCiphertextVerified: true, uploadsCiphertextSha256: 'c'.repeat(64),
      uploadsCiphertextVerified: true, disposableDatabaseCreated: true,
      disposableDatabaseIdentitySha256: 'd'.repeat(64),
      sourceAdminDigest: '8'.repeat(64), restoredAdminDigest: '8'.repeat(64),
      disposableDatabaseDropped: true, restoreLogSha256: 'e'.repeat(64),
      attestationSha256: '9'.repeat(64) },
    zeros: { bullRunnable: 0, pgbossRunnable: 0, redisKeys: 0, uploadFiles: 0,
      providerActiveIncidents: 0, providerIncidents: 0, providerSignals: 0 } };
}
function fixture(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-candidate-receipt-'));
  fs.chmodSync(dir, 0o700);
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { mode: 0o700 });
  const knownHosts = path.join(dir, 'known-hosts');
  const identity = path.join(dir, 'neryth-identity');
  fs.writeFileSync(identity, 'fixture-private-key-never-used\n', { mode: 0o600 });
  fs.writeFileSync(path.join(bin, 'node'), `#!/bin/sh
case "$1" in
  *.cjs) exec ${process.execPath} "$@" ;;
esac
case "$2" in
  *isIPv4*) exit 0 ;;
  *node:https*) /bin/date -u '+%Y-%m-%dT%H:%M:%SZ' ;;
  *) exec ${process.execPath} "$@" ;;
esac
`, { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh
[ "\${HOME-}" = /var/empty ] || { printf 'hostile HOME reached ssh\n' >&2; exit 91; }
case " $* " in *" -F /dev/null "*) ;; *) printf 'fixed SSH config missing: %s\n' "$*" >&2; exit 92 ;; esac
case " $* " in *" -i ${identity} "*) ;; *) printf 'fixed SSH identity missing: %s\n' "$*" >&2; exit 93 ;; esac
case " $* " in *" -p 22 -l nerythdeploy -- 203.0.113.44 "*) ;; *) printf 'fixed SSH target missing: %s\n' "$*" >&2; exit 94 ;; esac
case " $* " in *" neryth-candidate "*) printf 'alias reached ssh\n' >&2; exit 93 ;; esac
case " $* " in
*" -G "*)
  printf '%s\\n' \
    'hostname 203.0.113.44' 'user nerythdeploy' 'port 22' \
    'proxycommand none' 'proxyjump none' 'permitlocalcommand no' 'localcommand none' \
    'stricthostkeychecking true' 'userknownhostsfile ${path.join(dir, 'known-hosts')}' \
    'identitiesonly yes' 'identityagent none' \
    'controlmaster no' 'controlpath none' 'controlpersist no' 'clearallforwardings yes'
  exit 0
  ;;
esac
case " $* " in
  *"export-server-switch-candidate-evidence --preflight"*)
    /bin/cat '${path.join(dir, 'runtime-authority-preflight.json')}'
    exit 0
    ;;
esac
printf '%s\\n' '{"schemaVersion":1,"kind":"server-switch-candidate-resource-sample","releaseSha":"${sha}","images":{"backend":"sha256:${'b'.repeat(64)}","frontend":"sha256:${'c'.repeat(64)}","worker":"sha256:${'d'.repeat(64)}"}}'
`, { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'ssh-keygen'), `#!/bin/sh
case " $* " in
  *" -Y verify "*)
    signature=''
    while [ "$#" -gt 0 ]; do [ "$1" = -s ] && { signature="$2"; shift 2; continue; }; shift; done
    expected="$(tr -d '[:space:]' < "$signature")"
    observed="$(/usr/bin/shasum -a 256 | awk '{print $1}')"
    [ "$expected" = "$observed" ]
    ;;
  *) printf '256 SHA256:${'A'.repeat(43)} candidate (ED25519)\n' ;;
esac
`, { mode: 0o700 });
  fs.writeFileSync(knownHosts, '203.0.113.44 ssh-ed25519 QUFBQQ==\n', { mode: 0o600 });
  const receipt = path.join(dir, 'receipt.json');
  const signature = path.join(dir, 'receipt.json.sig');
  const allowedSigners = path.join(dir, 'allowed-signers');
  fs.writeFileSync(allowedSigners, 'neryth-server-switch-candidate-v1 ssh-ed25519 QUFBQQ==\n', { mode: 0o600 });
  const installAllowedSigners = path.join(dir, 'install-allowed-signers');
  const commissionAllowedSigners = path.join(dir, 'commission-allowed-signers');
  const runtimeAllowedSigners = path.join(dir, 'runtime-allowed-signers');
  fs.writeFileSync(installAllowedSigners,
    'neryth-runtime-acceptance-installer-v1 ssh-ed25519 QkJCQg==\n', { mode: 0o600 });
  fs.writeFileSync(commissionAllowedSigners,
    'neryth-runtime-authority-commission-v1 ssh-ed25519 RERERA==\n', { mode: 0o600 });
  fs.writeFileSync(runtimeAllowedSigners,
    'neryth-admin-runtime-acceptance-v1 ssh-ed25519 Q0NDQw==\n', { mode: 0o600 });
  const createdAt = overrides.createdAt || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
  const writeJson = (name, value) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, `${JSON.stringify(value)}\n`, { mode: 0o600 });
    return file;
  };
  const install = { schemaVersion: 1, kind: 'neryth-runtime-acceptance-install', releaseSha: sha,
    sourceRoot: `/srv/neryth-rehearsals/${sha}/source`, sourceTree: 'b'.repeat(40), installedAt: createdAt,
    files: {
      producer: { path: '/usr/local/libexec/neryth-gate/produce-admin-control-plane-runtime-acceptance.cjs',
        sha256: '1'.repeat(64), bytes: 100 },
      observer: { path: '/usr/local/libexec/neryth-gate/neryth-admin-runtime-observer.cjs',
        sha256: '1'.repeat(64), bytes: 100 },
      sampler: { path: '/usr/local/libexec/neryth-gate/sample-server-switch-candidate-resources.sh',
        sha256: '2'.repeat(64), bytes: 200 },
    } };
  const installReceipt = writeJson('runtime-acceptance-install.json', install);
  const installReceiptBytes = fs.readFileSync(installReceipt);
  const installSignature = path.join(dir, 'runtime-acceptance-install.json.sig');
  fs.writeFileSync(installSignature, hash(installReceiptBytes), { mode: 0o600 });
  fs.copyFileSync(installAllowedSigners, path.join(dir, 'runtime-acceptance-install.allowed_signers'));
  fs.chmodSync(path.join(dir, 'runtime-acceptance-install.allowed_signers'), 0o600);
  const authorities = [
    ['samplerWrapper', '/usr/local/libexec/neryth-gate/run-server-switch-candidate-resource-sample', 0o500],
    ['samplerWrapperInternal', '/usr/local/libexec/neryth-gate/run-server-switch-candidate-resource-sample.cjs', 0o500],
    ['originGuard', '/usr/local/libexec/neryth-gate/server-switch-origin-guard', 0o500],
    ['originGuardInternal', '/usr/local/libexec/neryth-gate/server-switch-origin-guard.cjs', 0o500],
    ['evidenceExporter', '/usr/local/libexec/neryth-gate/export-server-switch-candidate-evidence', 0o500],
    ['evidenceExporterInternal', '/usr/local/libexec/neryth-gate/export-server-switch-candidate-evidence.cjs', 0o500],
    ['runtimeFinalizer', '/usr/local/libexec/neryth-gate/finalize-admin-runtime-acceptance-signature', 0o500],
    ['runtimeFinalizerInternal', '/usr/local/libexec/neryth-gate/finalize-admin-runtime-acceptance-signature.cjs', 0o500],
    ['sudoers', '/etc/sudoers.d/neryth-server-switch-candidate', 0o440],
    ['composeConfig', '/usr/local/libexec/neryth-gate/docker-compose.prod.yml', 0o600],
    ['dockerConfig', '/etc/neryth/docker-cli/config.json', 0o600],
    ['adminTransfer', '/usr/local/libexec/neryth-admin-control-plane-transfer', 0o500],
    ['adminTransferInternal', '/usr/local/libexec/neryth-gate/neryth-admin-control-plane-transfer.cjs', 0o500],
    ['adminSudoers', '/etc/sudoers.d/neryth-admin-control-plane-transfer', 0o440],
    ['commission-trust', '/etc/neryth/runtime-authority-commission.allowed_signers', 0o600],
    ['fixtureWrapper', '/usr/local/libexec/neryth-gate/run-server-switch-candidate-fixture', 0o500],
    ['fixtureWrapperInternal', '/usr/local/libexec/neryth-gate/run-server-switch-candidate-fixture.cjs', 0o500],
    ['fixtureContract', '/usr/local/libexec/neryth-gate/server-switch-candidate-fixture-contract.cjs', 0o500],
  ].map(([kind, artifactPath, mode], index) => ({ kind, path: artifactPath,
    sha256: (index + 1).toString(16).padStart(64, '0'), bytes: 100 + index, mode }));
  const commissionTrustBytes = fs.readFileSync(commissionAllowedSigners);
  Object.assign(authorities.find((item) => item.kind === 'commission-trust'),
    { sha256: hash(commissionTrustBytes), bytes: commissionTrustBytes.length });
  const fixtureContractBytes = fs.readFileSync(path.join(__dirname, 'server-switch-candidate-fixture-contract.cjs'));
  Object.assign(authorities.find((item) => item.kind === 'fixtureContract'),
    { sha256: hash(fixtureContractBytes), bytes: fixtureContractBytes.length });
  const artifacts = [...authorities, ...Array.from({ length: 14 }, (_, index) => ({
    kind: `extra-${index}`, path: `/etc/neryth/extra-${index}`,
    sha256: (index + 20).toString(16).padStart(64, '0'), bytes: 300 + index, mode: 0o600,
  }))];
  const installReceiptSha256 = hash(installReceiptBytes);
  const moveAuthority = { platform: 'linux', path: '/usr/bin/mv', realPath: '/usr/bin/mv',
    sha256: 'e'.repeat(64), bytes: 1024, mode: 0o755, uid: 0, gid: 0,
    dev: '1', ino: '2', nlink: 1, noReplaceMechanism: 'gnu-mv-n-renameat2-noreplace',
    noReplaceProbe: 'PASS_DESTINATION_INSERTION_RACE' };
  const plan = { schemaVersion: 1, kind: 'neryth-runtime-authority-commission-plan', releaseSha: sha,
    sourceTree: install.sourceTree, installReceiptSha256, moveAuthority, artifacts };
  const commissionId = hash(Buffer.from(`${JSON.stringify(plan)}\n`));
  const commission = { schemaVersion: 1, kind: 'neryth-runtime-authority-commission', releaseSha: sha,
    sourceTree: install.sourceTree, installReceiptSha256, commissionId, installedAt: createdAt,
    moveAuthority, artifacts };
  const commissionReceipt = writeJson('runtime-authority-commission.json', commission);
  const commissionSignature = path.join(dir, 'runtime-authority-commission.json.sig');
  fs.writeFileSync(commissionSignature, hash(fs.readFileSync(commissionReceipt)), { mode: 0o600 });
  fs.copyFileSync(commissionAllowedSigners, path.join(dir, 'runtime-authority-commission.allowed_signers'));
  fs.chmodSync(path.join(dir, 'runtime-authority-commission.allowed_signers'), 0o600);
  const commissionPreflight = writeJson('runtime-authority-preflight.json', {
    schemaVersion: 1, kind: 'neryth-runtime-authority-preflight', tool: 'evidence-exporter',
    releaseSha: sha, sourceTree: install.sourceTree, installReceiptSha256, commissionId,
    commissionReceiptSha256: hash(fs.readFileSync(commissionReceipt)), artifactCount: 32, artifacts, ready: true,
  });
  const runtimeNames = { provenance: 'runtime-provenance.evidence.json', ai: 'runtime-ai.evidence.json',
    emailStorage: 'runtime-email-storage.evidence.json', malware: 'runtime-malware.evidence.json',
    monitor: 'runtime-monitor-zero-incidents.evidence.json',
    backupRestore: 'runtime-backup-restore.evidence.json' };
  const observation = runtimeObservation(createdAt);
  const runtimeArtifactValues = runtimeProducer.buildArtifacts(observation);
  const runtimeArtifacts = Object.entries(runtimeNames).map(([kind, filename]) => {
    const file = writeJson(filename, runtimeArtifactValues[kind]);
    const bytes = fs.readFileSync(file);
    return { kind, path: `/var/lib/neryth/admin-control-plane-cutover/${filename}`,
      sha256: hash(bytes), bytes: bytes.length };
  });
  const runtimeReceiptValue = runtimeProducer.buildReceipt(observation, runtimeArtifactValues, {
    artifactPaths: Object.fromEntries(Object.entries(runtimeNames).map(([kind, filename]) =>
      [kind, `/var/lib/neryth/admin-control-plane-cutover/${filename}`])),
    observerBinding: { path: '/usr/local/libexec/neryth-gate/neryth-admin-runtime-observer.cjs',
      sourceSha256: 'f'.repeat(64), installedSha256: 'f'.repeat(64), bytes: 42 },
    signaturePath: '/var/lib/neryth/admin-control-plane-cutover/runtime-acceptance.json.sig' });
  const runtimeReceipt = writeJson('runtime-acceptance.json', runtimeReceiptValue);
  const runtimeSignature = path.join(dir, 'runtime-acceptance.json.sig');
  fs.writeFileSync(runtimeSignature, hash(fs.readFileSync(runtimeReceipt)), { mode: 0o600 });
  fs.copyFileSync(runtimeAllowedSigners, path.join(dir, 'runtime-acceptance.allowed_signers'));
  fs.chmodSync(path.join(dir, 'runtime-acceptance.allowed_signers'), 0o600);
  const requestMaterial = { schemaVersion: 1, kind: 'neryth-admin-runtime-acceptance-signing-request',
    releaseSha: sha, targetDatabase: runtimeReceiptValue.targetDatabase,
    targetContextSha256: runtimeReceiptValue.targetContextSha256,
    receiptPath: '/var/lib/neryth/admin-control-plane-cutover/runtime-acceptance.json',
    signaturePath: '/var/lib/neryth/admin-control-plane-cutover/runtime-acceptance.json.sig',
    receiptSha256: hash(fs.readFileSync(runtimeReceipt)), principal: 'neryth-admin-runtime-acceptance-v1',
    namespace: 'neryth-admin-runtime-acceptance', createdAt };
  const runtimeSigningRequest = { ...requestMaterial,
    challengeSha256: hash(Buffer.from(`${JSON.stringify(requestMaterial)}\n`)) };
  writeJson('runtime-acceptance.json.signing-request.json', runtimeSigningRequest);
  const runtimeSignatureSha256 = hash(fs.readFileSync(runtimeSignature));
  const finalization = { schemaVersion: 1, kind: 'neryth-admin-runtime-acceptance-signature-finalization',
    releaseSha: sha, receiptSha256: requestMaterial.receiptSha256,
    challengeSha256: runtimeSigningRequest.challengeSha256, principal: requestMaterial.principal,
    namespace: requestMaterial.namespace, signatureSha256: runtimeSignatureSha256,
    signatureVerified: true, noPrivateKeyOnHost: true };
  const runtimeFinalization = writeJson('runtime-acceptance.signature-finalization.json', finalization);
  const runtimeJournal = writeJson('runtime-acceptance.json.sig.finalization-journal.json', {
    schemaVersion: 1, kind: 'neryth-runtime-signature-finalization-journal', releaseSha: sha,
    receiptSha256: requestMaterial.receiptSha256, challengeSha256: runtimeSigningRequest.challengeSha256,
    signatureSha256: runtimeSignatureSha256,
  });
  const fixtureJournal = writeJson(`candidate-fixture-journal-${sha}.json`, {
    expectedSha: sha, runNonce: '3'.repeat(32), stateDigest: '2'.repeat(64),
    requestSha256: 'e'.repeat(64), journalDigest: 'd'.repeat(64) });
  const fixtureCleanupReceipt = writeJson(`candidate-fixture-cleanup-receipt-${sha}.json`, {
    schemaVersion: 1, kind: 'server-switch-candidate-fixture-cleanup', expectedSha: sha,
    result: 'CLEAN' });
  const fixtureCleanupIntent = writeJson(`candidate-fixture-journal-${sha}.json.cleanup-intent.json`, {
    expectedSha: sha, runNonce: '3'.repeat(32), stateDigest: '2'.repeat(64),
    requestSha256: 'e'.repeat(64), journalDigest: 'd'.repeat(64),
    cleanupReceiptSha256: hash(fs.readFileSync(fixtureCleanupReceipt)), state: 'cleanup-proven' });
  writeJson(`candidate-fixture-journal-${sha}.json.terminal.json`, {
    schemaVersion: 2, kind: 'server-switch-candidate-fixture-terminal', state: 'candidate-published' });
  fs.writeFileSync(receipt, JSON.stringify({
    schemaVersion: 1,
    kind: 'server-switch-candidate-gate',
    profile: 'server-switch-candidate-100vu',
    result: 'PASS',
    expectedSha: sha,
    createdAt,
    target: {
      origin: 'https://app.neryth.com', hostname: 'app.neryth.com', ip: '203.0.113.44', sourceIp: '192.0.2.10', sshAlias: 'fixed-target-no-config',
      deployUser: 'nerythdeploy', repoPath: `/srv/neryth-rehearsals/${sha}/source`,
      stateDir: '/home/nerythdeploy/.local/state/neryth',
      knownHostsFile: knownHosts, hostKeyFingerprint: `SHA256:${'A'.repeat(43)}`,
    },
    images: {
      backend: `sha256:${'b'.repeat(64)}`,
      frontend: `sha256:${'c'.repeat(64)}`,
      worker: `sha256:${'d'.repeat(64)}`,
    },
    schedule: { vus: 100, soakDurationSeconds: 1800, observedRunDurationMs: 1830000, hostOverride: true },
    metrics: { iterations: 120000, p95Ms: 220, failureRate: 0.001, httpFailureRate: 0.001, responses429: 0, droppedIterations: 0 },
    hostile: { tenantAttempts: 1, tenantFailures: 0, tenantDeleteAttempts: 1, tenantDeleteFailures: 0,
      authorizedTenantDeleteAttempts: 1, authorizedTenantDeleteFailures: 0,
      facilityAttempts: 1, facilityFailures: 0, rbacAttempts: 1, rbacFailures: 0 },
    network: { ownerIpv4: '198.51.100.23', samples: 120, observedSpanSeconds: 1805, maxGapSeconds: 16 },
    resources: {
      samples: 120, observedSpanSeconds: 1805, maxLoad1PerCore: 0.4,
      maxMemoryUsedPercent: 60, maxDiskUsedPercent: 50, maxContainerMemoryUsedPercent: 40,
      dependencyImages: { db: `sha256:${'e'.repeat(64)}`, redis: `sha256:${'f'.repeat(64)}`,
        clamav: `sha256:${'0'.repeat(64)}` },
    },
    evidence: {
      fixtureAttestationSha256: '1'.repeat(64), fixtureObservationSha256: '9'.repeat(64),
      fixtureObservedAt: createdAt, fixtureStateDigest: '2'.repeat(64),
      fixtureRunNonce: '3'.repeat(32), requestSha256: 'e'.repeat(64),
      fixtureCleanupReceiptSha256: hash(fs.readFileSync(fixtureCleanupReceipt)),
      fixtureCleanupIntentSha256: hash(fs.readFileSync(fixtureCleanupIntent)),
      fixtureJournalSha256: hash(fs.readFileSync(fixtureJournal)), fixtureTerminalRequired: true,
      originApplyReceiptSha256: '5'.repeat(64), originActiveObservationSha256: 'a'.repeat(64),
      originActiveObservedAt: createdAt, originOriginalConfigSha256: '6'.repeat(64),
      originOverrideConfigSha256: '7'.repeat(64), originRestoreReceiptSha256: '8'.repeat(64),
      commissionPreflightSha256: hash(fs.readFileSync(commissionPreflight)),
      commissionReceiptSha256: hash(fs.readFileSync(commissionReceipt)), commissionId,
      commissionReceiptSignatureSha256: hash(fs.readFileSync(commissionSignature)),
      commissionTrustSha256: hash(commissionTrustBytes),
      installReceiptSha256, installReceiptSignatureSha256: hash(fs.readFileSync(installSignature)),
      installTrustSha256: hash(fs.readFileSync(installAllowedSigners)),
      originAuthority: { sourceTree: install.sourceTree, installReceiptSha256, commissionId,
        commissionReceiptSha256: hash(fs.readFileSync(commissionReceipt)) },
      commissionedAuthorities: authorities,
      runtimeAcceptanceReceiptSha256: hash(fs.readFileSync(runtimeReceipt)),
      runtimeAcceptanceSignatureSha256: hash(fs.readFileSync(runtimeSignature)),
      runtimeAcceptanceSigningRequestSha256: hash(fs.readFileSync(path.join(dir,
        'runtime-acceptance.json.signing-request.json'))),
      runtimeAcceptanceSignatureFinalizationSha256: hash(fs.readFileSync(runtimeFinalization)),
      runtimeAcceptanceFinalizationJournalSha256: hash(fs.readFileSync(runtimeJournal)),
      runtimeAcceptanceArtifacts: runtimeArtifacts.map(({ kind, sha256, bytes }) => ({ kind, sha256, bytes })),
      ownerIpv4: '198.51.100.23',
    },
    inputs: { manifestSha256: 'e'.repeat(64), loadResultSha256: 'e'.repeat(64),
      resourceEvidenceSha256: 'e'.repeat(64), ownerIpv4EvidenceSha256: 'e'.repeat(64) },
  }), { mode: 0o600 });
  fs.writeFileSync(signature, crypto.createHash('sha256').update(fs.readFileSync(receipt)).digest('hex'), { mode: 0o600 });
  const fixtureValidator = path.join(dir, 'fixture-validator.cjs');
  fs.writeFileSync(fixtureValidator, '#!/usr/bin/env node\nprocess.exit(0);\n', { mode: 0o700 });
  let harnessSource = fs.readFileSync(script, 'utf8')
    .replace('CONTRACT="${SCRIPT_DIR}/server-switch-candidate-contract.cjs"',
      `CONTRACT='${path.join(__dirname, 'server-switch-candidate-contract.cjs')}'`)
    .replace('FIXTURE_TOOL="${SCRIPT_DIR}/server-switch-candidate-fixture.cjs"',
      `FIXTURE_TOOL='${fixtureValidator}'`)
    .replace("readonly TOOL_ROOT='/usr/local/libexec/neryth-gate'", `readonly TOOL_ROOT='${bin}'`)
    .replace("readonly SSH_BIN='/usr/bin/ssh'", `readonly SSH_BIN='${path.join(bin, 'ssh')}'`)
    .replace("readonly SSH_IDENTITY='/Users/kaantufan/.ssh/neryth'", `readonly SSH_IDENTITY='${identity}'`)
    .replace("readonly SSH_KEYGEN_BIN='/usr/bin/ssh-keygen'", `readonly SSH_KEYGEN_BIN='${path.join(bin, 'ssh-keygen')}'`)
    .replace(/assert_immutable_tool\(\) \{[\s\S]*?\n\}\n\nassert_owner_only_file/, 'assert_immutable_tool() { return 0; }\n\nassert_owner_only_file')
    .replace(/assert_release_source_authority\(\) \{[\s\S]*?\n\}\n\nwhile \[/,
      'assert_release_source_authority() { return 0; }\n\nwhile [')
    .replace(/assert_pinned_toolchain\(\) \{[\s\S]*?\n\}(?=\n\nrun_node)/,
      'assert_pinned_toolchain() { return 0; }');
  const harness = path.join(dir, 'verify-harness.sh');
  fs.writeFileSync(harness, harnessSource, { mode: 0o700 });
  return { dir, bin, receipt, signature, allowedSigners, installAllowedSigners, commissionAllowedSigners,
    runtimeAllowedSigners, harness };
}

function replaceReceipt(item, mutate, resign = true) {
  const value = JSON.parse(fs.readFileSync(item.receipt, 'utf8'));
  mutate(value);
  fs.writeFileSync(item.receipt, JSON.stringify(value), { mode: 0o600 });
  if (resign) fs.writeFileSync(item.signature,
    crypto.createHash('sha256').update(fs.readFileSync(item.receipt)).digest('hex'), { mode: 0o600 });
}

function cleanEnvironment(extra = {}) {
  const environment = { ...process.env, ...extra };
  for (const name of ['SSH_AUTH_SOCK', 'SSH_ASKPASS', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
    'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy']) delete environment[name];
  return environment;
}

function run(item, targetIp = '203.0.113.44') {
  return spawnSync('bash', [item.harness, '--expected-sha', sha, '--target-ip', targetIp,
    '--receipt', item.receipt, '--signature', item.signature], {
    encoding: 'utf8',
    env: cleanEnvironment({
      PATH: `${item.bin}:${process.env.PATH}`,
      RELEASE_EVIDENCE_ALLOWED_SIGNERS: item.allowedSigners,
      RUNTIME_INSTALL_ALLOWED_SIGNERS: item.installAllowedSigners,
      RUNTIME_COMMISSION_ALLOWED_SIGNERS: item.commissionAllowedSigners,
      ADMIN_RUNTIME_ACCEPTANCE_ALLOWED_SIGNERS: item.runtimeAllowedSigners,
    }),
  });
}

test('fresh exact signed receipt satisfies the read-only DNS gate', () => {
  const result = run(fixture());
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /result=PASS/);
});

test('previously signed candidate without retained terminal authority is never a DNS gate PASS', () => {
  const missing = fixture();
  fs.unlinkSync(path.join(missing.dir, `candidate-fixture-journal-${sha}.json.terminal.json`));
  const missingResult = run(missing);
  assert.notEqual(missingResult.status, 0);
  assert.match(missingResult.stderr, /terminal artifact|absolute regular file/i);

  const legacy = fixture();
  replaceReceipt(legacy, (value) => {
    delete value.evidence.fixtureCleanupIntentSha256;
    delete value.evidence.fixtureJournalSha256;
    delete value.evidence.fixtureTerminalRequired;
  });
  const legacyResult = run(legacy);
  assert.notEqual(legacyResult.status, 0);
  assert.match(legacyResult.stderr, /DNS gate|terminal/i);
});

test('receipt gate rejects target drift and stale evidence', () => {
  const targetResult = run(fixture(), '203.0.113.45');
  assert.notEqual(targetResult.status, 0);
  assert.match(targetResult.stderr, /does not satisfy the DNS gate/);

  const stale = fixture({ createdAt: '2026-01-01T00:00:00Z' });
  const staleResult = run(stale);
  assert.notEqual(staleResult.status, 0);
  assert.match(staleResult.stderr, /stale or future-dated/);
});

test('receipt gate source pins every release threshold and signature fingerprint', () => {
  const source = fs.readFileSync(script, 'utf8');
  assert.ok(source.startsWith('#!/bin/bash\n'));
  for (const required of [
    '-Y verify', 'neryth-server-switch-candidate', 'soakDurationSeconds == 1800', 'p95Ms < 400', 'failureRate < 0.005',
    'responses429 == 0', 'droppedIterations == 0', 'tenantFailures == 0',
    'facilityFailures == 0', 'rbacFailures == 0', 'maxLoad1PerCore < 0.85',
    'StrictHostKeyChecking=yes', 'Live candidate SHA/image IDs differ',
    'fixtureCleanupReceiptSha256', 'originRestoreReceiptSha256', 'fixtureRunNonce', 'requestSha256',
    'authorizedTenantDeleteFailures',
    'ownerIpv4EvidenceSha256', 'maxGapSeconds <= 30',
    'runtimeAcceptanceReceiptSha256', 'runtimeAcceptanceSignatureSha256', 'runtimeAcceptanceArtifacts',
    'runtimeAcceptanceSigningRequestSha256', 'runtimeAcceptanceSignatureFinalizationSha256',
    '/usr/local/libexec/neryth-gate', 'UserKnownHostsFile', 'ProxyJump=none',
    'IdentitiesOnly=yes', 'direct origin returned HTTP',
    '--verify-install', 'REMOTE_SAMPLER_WRAPPER', 'sudo -n ${REMOTE_SAMPLER_WRAPPER}',
    'assert_release_source_authority', 'hash-object --no-filters', 'status --porcelain=v1',
    'scripts/verify-server-switch-candidate-receipt.sh', 'rev-parse --verify "${EXPECTED_SHA}:${release_path}"',
    'ControlMaster=no', 'ControlPath=none', 'ControlPersist=no', 'ClearAllForwardings=yes',
    'RUNTIME_INSTALL_ALLOWED_SIGNERS', 'RUNTIME_COMMISSION_ALLOWED_SIGNERS',
    'ADMIN_RUNTIME_ACCEPTANCE_ALLOWED_SIGNERS',
    'neryth-runtime-acceptance-installer-v1', 'neryth-runtime-acceptance-install',
    'neryth-admin-runtime-acceptance-v1', 'neryth-admin-runtime-acceptance',
    'runtime-authority-commission.json', 'validate-external-bundles',
    'commissionReceiptSha256', 'commissionId', 'commissionedAuthorities',
    'commissionReceiptSignatureSha256', 'commissionTrustSha256', 'installTrustSha256',
    'neryth-runtime-authority-commission-v1', 'neryth-runtime-authority-commission',
    'readonly GIT_BIN="${TOOL_ROOT}/git"', '["git","k6","node"]',
  ]) assert.ok(source.includes(required), required);
});

test('modified standalone verifier bytes cannot match the expected Git blob authority', (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-verifier-drift-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const modified = path.join(temp, 'verify.sh');
  fs.writeFileSync(modified, `${fs.readFileSync(script, 'utf8')}\n# attacker drift\n`, { mode: 0o700 });
  const fallbackGit = '/Users/kaantufan/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback/git';
  const git = fs.existsSync(fallbackGit) ? fallbackGit : 'git';
  const expected = spawnSync(git, ['-C', path.resolve(__dirname, '..'), 'rev-parse',
    'HEAD:scripts/verify-server-switch-candidate-receipt.sh'], { encoding: 'utf8' });
  assert.equal(expected.status, 0, expected.stderr);
  const observed = spawnSync(git, ['hash-object', '--no-filters', modified], { encoding: 'utf8' });
  assert.equal(observed.status, 0, observed.stderr);
  assert.notEqual(observed.stdout.trim(), expected.stdout.trim());
});

test('receipt gate rejects unsigned, missing, and malformed fixture/origin evidence', () => {
  const unsigned = fixture();
  fs.unlinkSync(unsigned.signature);
  assert.notEqual(run(unsigned).status, 0);

  const missing = fixture();
  replaceReceipt(missing, (value) => { delete value.evidence.originRestoreReceiptSha256; });
  const missingResult = run(missing);
  assert.notEqual(missingResult.status, 0);
  assert.match(missingResult.stderr, /does not satisfy the DNS gate/);

  const wrongHash = fixture();
  replaceReceipt(wrongHash, (value) => { value.evidence.fixtureCleanupReceiptSha256 = 'wrong-hash'; });
  const wrongHashResult = run(wrongHash);
  assert.notEqual(wrongHashResult.status, 0);
  assert.match(wrongHashResult.stderr, /does not satisfy the DNS gate/);

  const wrongNonce = fixture();
  replaceReceipt(wrongNonce, (value) => { value.evidence.fixtureRunNonce = '3'.repeat(31); });
  const wrongNonceResult = run(wrongNonce);
  assert.notEqual(wrongNonceResult.status, 0);
  assert.match(wrongNonceResult.stderr, /does not satisfy the DNS gate/);
});

test('signature binds valid-looking evidence hashes and run nonce against post-sign mutation', () => {
  const item = fixture();
  replaceReceipt(item, (value) => {
    value.evidence.fixtureCleanupReceiptSha256 = '9'.repeat(64);
    value.evidence.fixtureRunNonce = 'a'.repeat(32);
    value.evidence.requestSha256 = 'f'.repeat(64);
  }, false);
  const result = run(item);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /signature verification failed/);
});

test('standalone verifier never evaluates alias config and uses only the fixed SSH authority', () => {
  const item = fixture();
  const ssh = path.join(item.bin, 'ssh');
  fs.writeFileSync(ssh, fs.readFileSync(ssh, 'utf8').replace('controlmaster no', 'controlmaster yes'),
    { mode: 0o700 });
  const result = run(item);
  assert.equal(result.status, 0, result.stderr);
});

test('standalone verifier pins no-config target user port identity known-hosts and minimal HOME', () => {
  const item = fixture();
  const result = run(item);
  assert.equal(result.status, 0, result.stderr);
  const source = fs.readFileSync(script, 'utf8');
  for (const required of ['-F /dev/null', "readonly SSH_IDENTITY='/Users/kaantufan/.ssh/neryth'",
    '-p 22 -l nerythdeploy -- "$TARGET_IP"', "HOME='/var/empty'", 'PasswordAuthentication=no',
    'KbdInteractiveAuthentication=no', 'PreferredAuthentications=publickey']) {
    assert.ok(source.includes(required), required);
  }
  assert.ok(!source.includes('"$SSH_BIN" -G'));
});

test('standalone verifier independently rejects forged installer and runtime signatures', () => {
  const commission = fixture();
  const commissionSignature = path.join(commission.dir, 'runtime-authority-commission.json.sig');
  fs.writeFileSync(commissionSignature, '0'.repeat(64), { mode: 0o600 });
  replaceReceipt(commission, (value) => {
    value.evidence.commissionReceiptSignatureSha256 = crypto.createHash('sha256')
      .update(fs.readFileSync(commissionSignature)).digest('hex');
  });
  const commissionResult = run(commission);
  assert.notEqual(commissionResult.status, 0);
  assert.match(commissionResult.stderr, /commission receipt SSH signature verification failed/i);

  const install = fixture();
  const installSignature = path.join(install.dir, 'runtime-acceptance-install.json.sig');
  fs.writeFileSync(installSignature, '0'.repeat(64), { mode: 0o600 });
  replaceReceipt(install, (value) => {
    value.evidence.installReceiptSignatureSha256 = crypto.createHash('sha256')
      .update(fs.readFileSync(installSignature)).digest('hex');
  });
  const installResult = run(install);
  assert.notEqual(installResult.status, 0);
  assert.match(installResult.stderr, /install receipt SSH signature verification failed/i);

  const runtime = fixture();
  const runtimeSignature = path.join(runtime.dir, 'runtime-acceptance.json.sig');
  fs.writeFileSync(runtimeSignature, '0'.repeat(64), { mode: 0o600 });
  replaceReceipt(runtime, (value) => {
    value.evidence.runtimeAcceptanceSignatureSha256 = crypto.createHash('sha256')
      .update(fs.readFileSync(runtimeSignature)).digest('hex');
  });
  const runtimeResult = run(runtime);
  assert.notEqual(runtimeResult.status, 0);
  assert.match(runtimeResult.stderr, /runtime acceptance receipt SSH signature verification failed/i);
});

test('standalone verifier rejects runtime semantic drift even with a freshly resigned candidate receipt', () => {
  const item = fixture();
  const request = path.join(item.dir, 'runtime-acceptance.json.signing-request.json');
  const value = JSON.parse(fs.readFileSync(request, 'utf8'));
  value.challengeSha256 = '0'.repeat(64);
  fs.writeFileSync(request, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  replaceReceipt(item, (receipt) => {
    receipt.evidence.runtimeAcceptanceSigningRequestSha256 = crypto.createHash('sha256')
      .update(fs.readFileSync(request)).digest('hex');
  });
  const result = run(item);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /external bundle semantics|challenge/i);
});
