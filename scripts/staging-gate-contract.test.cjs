'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const runner = path.join(__dirname, 'staging-gate-orchestrator.sh');
const contractPath = path.join(__dirname, 'lib/staging-gate-contract.cjs');
const runtimePath = path.join(__dirname, 'lib/staging-adapter-runtime.cjs');

function source(file) {
  return fs.readFileSync(file, 'utf8');
}

test('shell boundary is dry-run-first and delegates to the local no-shell runtime', () => {
  const body = source(runner);
  assert.match(body, /^#!\/bin\/bash -p/);
  assert.match(body, /privileged Bash bootstrap is required/);
  assert.match(body, /MODE='dry-run'/);
  assert.match(body, /--rehearsal-manifest/);
  assert.match(body, /--target must be the literal value staging/);
  assert.match(body, /exec \/usr\/bin\/env -i/);
  assert.match(body, /"\$NODE_BIN" "\$RUNTIME"/);
  assert.doesNotMatch(body, /run_backup_restore_gate|blocked_external_input\(\)/);
  assert.doesNotMatch(body, /scripts\/deploy\.sh|rehearse-release\.sh|docker compose|curl |ssh /);
  assert.doesNotMatch(body, /\beval\b/);
});

test('approval v2 and rehearsal v6 form an exact approval-manifest-image-policy-application hash chain', () => {
  const body = source(contractPath);
  for (const required of [
    "value.schemaVersion === 2",
    'rehearsalManifestSha256',
    "value.schemaVersion === 6",
    "'schemaVersion', 'scope', 'run', 'source', 'image', 'runtime', 'lifecycle'",
    "'target', 'adapters', 'credentialPolicy', 'signing'",
    'manifest.image.manifestSha256',
    'imageBinding.sha256 === manifest.image.manifestSha256',
    'approval rehearsal manifest hash binding is invalid',
    'manifest.credentialPolicy.sha256',
    'credentialPolicyBinding.sha256 === manifest.credentialPolicy.sha256',
    'applicationConfig.sha256 === manifest.runtime.applicationConfig.sha256',
  ]) assert.ok(body.includes(required), required);
  assert.doesNotMatch(body, /approval\.schemaVersion\s*!==?\s*1/);
});

test('manifest/config v3 bind ordered external provider identities and expanded assertions', () => {
  const body = source(contractPath);
  for (const required of [
    "'environment', 'hostname', 'targetIp', 'stateDirectory', 'composeProject', 'cloudflareParentZone',",
    "'cloudflareAccountId', 'sentryOrganization', 'sentryRegion', 'sentryProject', 'sentryProjectId', 'externalProviders'",
    'one exact staging label below the Cloudflare parent zone',
    'rehearsal Sentry project must be staging-only',
    "target.targetIp === '127.0.0.1'",
    'exact loopback origin 127.0.0.1',
    "value.schemaVersion === 3 && value.scope === ADAPTER_CONFIG_SCOPE",
    "'sendgridControlPlaneCredential', 'sendgridInvitationSmtpCredential',",
    "'openaiAdminReadCredential', 'openaiProjectServiceAccountCredential',",
    "'r2SecretAccessKeyCredential', 'scannerWriterCredential',",
    "'hostnameScopedWafVerified', 'accountZoneVerified', 'tunnelHostnameRouteVerified'",
    "'projectIdentityVerified', 'sourceMapReadbackVerified', 'symbolicationVerified',",
    "'eventIssueRemoved', 'productionProjectExcluded'",
  ]) assert.ok(body.includes(required), required);
  assert.doesNotMatch(body, /cloudflareZone|stagingZoneVerified/);
});

test('credential engine enforces twenty-five canonical roles, internally canonical digest sets and production exclusion', () => {
  const body = source(contractPath);
  for (const required of [
    'CREDENTIAL_ROLE_KEYS',
    "hasExactKeys(value.roles, CREDENTIAL_ROLE_KEYS)",
    "hasExactKeys(sets, ['active', 'previous', 'overlap'])",
    'must be sorted and unique',
    'for (const digest of digests) global.add(digest)',
    'credential secret digest matches the forbidden production digest policy',
    "mode: 0o600",
  ]) assert.ok(body.includes(required), required);
});

test('each exact adapter config repeats the sole manifest target and forbids hidden selectors', () => {
  const body = source(contractPath);
  for (const required of [
    'ADAPTER_CONFIG_SCOPE',
    "'schemaVersion', 'scope', 'gate', 'target', 'inputs'",
    'canonicalBytes(configTarget).equals(canonicalBytes(manifestTarget))',
    'hasExactKeys(value.inputs, definition.inputKeys)',
    'exact credential-only allowlist',
    "hasExactKeys(binding, ['path', 'sha256'])",
    'adapter.inputs.map((input) => input.binding)',
    'rejectDuplicateTargetSelectors(value.inputs)',
    'parseCanonicalJson(config',
    'validateCredentialSecret',
    "'schemaVersion', 'scope', 'runId', 'gate', 'input', 'targetSha256', 'credentialClass'",
    'value.credentialClass === CREDENTIAL_CLASSES[inputKey]',
    'CREDENTIAL_CLASSES',
    'contains URL/URI/hostname/IP/DSN/resource-selector material',
    'must be 32..4096 bytes',
    'email correlation secret',
  ]) assert.ok(body.includes(required), required);
});

test('shell bootstrap pins an exact root-owned single-link Node digest with identity readback', () => {
  for (const file of [runner, path.join(__dirname, 'verify-staging-gate-receipt.sh')]) {
    const body = source(file);
    for (const required of [
      "NODE_BIN='/opt/neryth/bin/node-22.13.0'",
      "NODE_DIGEST_FILE='/opt/neryth/bin/node-22.13.0.sha256'",
      'NODE_OWNER_UID=0',
      'secure_ancestor_chain',
      '[ "$current" != / ] || break',
      '[ "$links" = 1 ]',
      'node_sha256',
      '[ "$before" = "$after" ]',
      '[ "$actual_digest" = "$expected_digest" ]',
      'attest_node_runtime',
      'process.versions.node === "22.13.0"',
    ]) assert.ok(body.includes(required), `${path.basename(file)}: ${required}`);
    assert.doesNotMatch(body, /homebrew\/opt|usr\/local\/bin\/node|\/usr\/bin\/node/);
  }
});

test('bound file contract uses bigint no-follow identity checks, current UID, exact links and modes', () => {
  const body = source(contractPath);
  for (const required of [
    "lstatSync(file, { bigint: true })",
    'fs.constants.O_NOFOLLOW',
    "fstatSync(descriptor, { bigint: true })",
    'before.uid === currentUid || (allowRootOwner && before.uid === 0n)',
    'before.nlink === 1n',
    'sameMetadata(opened, readback)',
    'sameMetadata(readback, after)',
    'realpathSync.native(file) === file',
    'assertSecureAncestorChain(file, label, options)',
    'ownerUid',
    'ancestorOwnerUid',
    'stat.uid === 0n || stat.uid === currentUid',
    'trustedStickyRoot',
    'ancestor must not permit an untrusted rename or replacement',
    'must not be group/world writable',
  ]) assert.ok(body.includes(required), required);
});

test('adapter runtime has fixed argv, minimal env, timeout and process-group cleanup with no shell', () => {
  const body = source(runtimePath);
  for (const required of [
    "'--gate', gate",
    "'--phase', phase",
    "'--run-id', runId",
    "'--source-sha', sourceSha",
    "'--rehearsal-manifest-sha256', rehearsalManifestSha256",
    "'--image-manifest-sha256', imageManifestSha256",
    "'--adapter-executable-sha256', adapterExecutableSha256",
    "'--adapter-config-sha256', adapterConfigSha256",
    "'--target-sha256', targetSha256",
    "'--rehearsal-manifest', rehearsalManifestPath",
    "'--config', configPath",
    "'--output', outputPath",
    'detached: true',
    'shell: false',
    "PATH: '/usr/bin:/bin'",
    'process.kill(-record.pgid, signal)',
    "signalProcessGroup(record, 'SIGKILL')",
    "record && !record.stableLeader",
    "commandStableBootstrap(record, 'DRAIN')",
    "commandStableBootstrap(record, 'KILL')",
    "commandStableBootstrap(record, 'EXIT')",
    "process.kill(-process.pid, 'SIGTERM')",
    "process.kill(-process.pid, 'SIGKILL')",
    'leaseNonce',
    'bootstrapExecutableSha256',
    'process.kill(-pgid, 0)',
    "if (error?.code === 'ESRCH') return false",
    "if (error?.code === 'EPERM') return true",
    'ACTIVE_ADAPTER_GROUPS.get(record.pgid) === record',
    "for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])",
    'adapter process-group cleanup readback is not empty',
    'reattestBoundFile(binding)',
    'reattestBoundFile(adapter.executable)',
    'assertGitState(options.projectRoot, options.expectedSha, contract.runtime.tools.git)',
    'env: { ...GIT_ENVIRONMENT }',
  ]) assert.ok(body.includes(required), required);
  assert.doesNotMatch(body, /\beval\b|execSync|shell:\s*true/);
  assert.doesNotMatch(body, /runAllAdapterPreflights|lifecyclePreflight|parseAdapterPreflight|validateAdapterPreflight|phase: 'preflight'/);
  assert.match(body, /invariant\(phase === 'execute', 'adapter child phase must be execute'\)/);
  assert.match(body, /lifecycle child requires a mutating phase and durable journal controller/);
});

test('receipt publication is unreachable without eight semantic PASS artifacts, cleanup and trusted signing', () => {
  const body = source(runtimePath);
  assert.match(body, /evidence\.length === GATE_DEFINITIONS\.length/);
  assert.match(body, /evidence\.status === 'PASS'/);
  assert.match(body, /validateCleanupCounts\(evidence\.cleanup/);
  assert.match(body, /validateCleanupEvidence/);
  assert.match(body, /assertTrustedSigningKey\(contract\.signing, contract\.runtime\.tools\.sshKeygen\)/);
  assert.match(body, /signReceiptBytes\(receipt\.bytes, contract\.signing, contract\.runtime\.tools\.sshKeygen\)/);
  assert.match(body, /writeExclusivePrivateFile\(receiptPath/);
  assert.match(body, /writeExclusivePrivateFile\(signaturePath/);
  assert.match(body, /releaseAllowed: false/);
  assert.match(body, /ownerReleaseApproval: \{ status: 'REQUIRED' \}/);
  assert.match(body, /mobileRelease: \{ status: 'FROZEN_EXTERNAL' \}/);
  const receiptPublish = body.indexOf("writeExclusivePrivateFile(receiptPath, receipt.bytes, 'staging receipt')");
  const finalInputs = body.indexOf('reattestFinalInputs(contract, evidence, cleanupEvidence)', receiptPublish);
  const finalGit = body.indexOf('assertGitState(options.projectRoot, options.expectedSha, contract.runtime.tools.git)', finalInputs);
  const finalSignal = body.indexOf('assertNotInterrupted()', finalGit);
  const signatureCommit = body.indexOf("writeExclusivePrivateFile(signaturePath, signature, 'staging receipt signature')", finalSignal);
  const publicationReturn = body.indexOf('return Object.freeze({ receiptPath, signaturePath, receipt: receipt.value })', signatureCommit);
  assert.ok(receiptPublish >= 0 && receiptPublish < finalInputs && finalInputs < finalGit
    && finalGit < finalSignal && finalSignal < signatureCommit && signatureCommit < publicationReturn,
  'signature must be the last terminal publication commit after receipt and all fallible checks');
  assert.doesNotMatch(body.slice(signatureCommit, publicationReturn), /reattest|assertGitState|assertNotInterrupted|removeBoundPrivateFile/);
  assert.match(body, /rollbackOwnedOutput\(receiptBinding, 'uncommitted staging receipt'\)/);
  assert.match(source(contractPath), /fsyncPrivateDirectory\(path\.dirname\(file\), `\$\{label\} rollback parent`\)/);
  assert.doesNotMatch(body, /overall\s*=\s*['"]PASS['"]|exitCode\s*===\s*0\s*\?\s*['"]PASS/);
});

test('production interfaces expose no mutation shortcut, ambient target seam or public test sentinel', () => {
  const combined = [runner, contractPath, runtimePath].map(source).join('\n');
  for (const forbidden of [
    '--force', '--skip-cleanup', '--skip-gate', '--allow-production', '--test-mode',
    'NERYTH_STAGING_GATE_TEST', 'TEST_SENTINEL', 'NERYTH_STAGING_HOSTNAME',
    'NERYTH_STAGING_TARGET_IP', 'NERYTH_STAGING_STATE_DIR',
  ]) assert.equal(combined.includes(forbidden), false, forbidden);
  assert.equal(combined.includes('/Users/kaantufan/'), false, 'production source must not contain a local-user path');
  assert.match(combined, /Ambient environment variable is forbidden/);
});

test('package aliases expose read-only preflight, verifier and the complete staging contract suite', () => {
  const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(packageJson.scripts['staging:gate:preflight'], '/bin/bash -p scripts/staging-gate-orchestrator.sh --dry-run');
  assert.equal(packageJson.scripts['verify:staging-gate'], '/bin/bash -p scripts/verify-staging-gate-receipt.sh');
  assert.equal(
    packageJson.scripts['test:staging-gate'],
    'node --test scripts/lib/staging-gate-contract.test.cjs scripts/lib/staging-adapter-runtime.test.cjs scripts/staging-gate-orchestrator.test.cjs scripts/staging-gate-contract.test.cjs scripts/verify-staging-gate-receipt.test.cjs scripts/staging-adapters/*.test.cjs',
  );
  for (const [name, command] of Object.entries(packageJson.scripts)) {
    if (!name.includes('staging-gate') && name !== 'staging:gate:preflight') continue;
    assert.doesNotMatch(command, /--execute|deploy\.sh|docker|curl|ssh\s/i, name);
  }
});

test('bound reattestation covers shared core, composition, toolchain, infrastructure and source-map served-JS equality without deploy parity claims', () => {
  const combined = [source(contractPath), source(runtimePath), source(runner)].join('\n');
  for (const required of [
    'shared core binding',
    'composition binding',
    'toolchain binding',
    'infrastructure binding',
    'source-map served-js equality',
    'failed-deploy staging transaction only',
  ]) assert.equal(combined.toLowerCase().includes(required), true, required);
  assert.doesNotMatch(combined, /deploy\.sh parity/i);
});
