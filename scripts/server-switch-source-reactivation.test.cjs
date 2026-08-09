#!/usr/bin/env node

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const attester = path.join(__dirname, 'attest-server-switch-target-blocked.sh');
const reactivator = path.join(__dirname, 'reactivate-server-switch-source.sh');

test('target attestation is pinned, signed, blocked and proves the candidate exception is absent', () => {
  const source = fs.readFileSync(attester, 'utf8');
  assert.match(source, /ssh -G "\$SSH_ALIAS"/);
  assert.match(source, /\[ "\$ssh_host" = "\$TARGET_IP" \]/);
  assert.match(source, /StrictHostKeyChecking=yes/);
  assert.match(source, /CUTOVER_WRITE_MODE=blocked/);
  assert.match(source, /SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=127\.0\.0\.1\/32/);
  assert.match(source, /SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=neryth-candidate-origin-access-disabled/);
  assert.match(source, /targetWriteBoundary:"not-crossed"/);
  assert.match(source, /writeBoundaryMarkerAbsent:true/);
  assert.match(source, /server-switch-write-boundary-crossed\.json/);
  assert.match(source, /server-switch-prewrite-rollback-reservation\.json/);
  assert.match(source, /chmod 400 "\$reservation_staging"/);
  assert.match(source, /ln "\$reservation_staging" "\$rollback_reservation"/);
  assert.match(source, /rollbackReservation:\{path:\$reservationPath/);
  assert.match(source, /inherited Docker\/Compose routing variable/);
  assert.match(source, /docker context show/);
  assert.match(source, /docker context inspect default/);
  assert.match(source, /unix:\/\/\/var\/run\/docker\.sock/);
  assert.match(source, /SkipTLSVerify == false/);
  assert.equal((source.match(/\[ ! -e "\$write_boundary_marker" \] && \[ ! -L "\$write_boundary_marker" \]/g) || []).length, 2);
  assert.match(source, /\/tmp\/neryth-deploy\.lock/);
  assert.match(source, /candidateOriginRevoked:true/);
  assert.match(source, /docker inspect --format '\{\{\.Image\}\}'/);
  assert.match(source, /--detach-sign/);
  assert.match(source, /VALIDSIG/);
});

test('target attester refuses a live one-way boundary marker before signing', (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-target-attester-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  const output = path.join(dir, 'target-blocked.json');
  const marker = path.join(dir, 'server-switch-write-boundary-crossed.json');
  const payload = path.join(dir, 'ssh-payload.sh');
  fs.mkdirSync(bin);
  fs.writeFileSync(marker, '{}\n', { mode: 0o400 });
  fs.writeFileSync(path.join(bin, 'gpg'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh
if [ "${'$'}1" = -G ]; then printf 'hostname 203.0.113.44\\n'; exit 0; fi
cat > ${JSON.stringify(payload)}
grep -Fq 'server-switch-write-boundary-crossed.json' ${JSON.stringify(payload)}
[ -e ${JSON.stringify(marker)} ] && exit 1
exit 99
`, { mode: 0o755 });
  const result = spawnSync('bash', [attester,
    '--expected-sha', '0123456789abcdef0123456789abcdef01234567',
    '--target-ip', '203.0.113.44', '--ssh-alias', 'neryth-candidate', '--output', output,
  ], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      RELEASE_EVIDENCE_SIGNING_FINGERPRINT: 'B'.repeat(40),
    },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Pinned target blocked read-back failed/);
  const remotePayload = fs.readFileSync(payload, 'utf8');
  assert.equal((remotePayload.match(/\[ ! -e "\$write_boundary_marker" \] && \[ ! -L "\$write_boundary_marker" \]/g) || []).length, 2);
  assert.equal(fs.existsSync(output), false);
  assert.equal(fs.existsSync(`${output}.asc`), false);
});

test('target attester remote readback rejects ambient Docker routing before target access', () => {
  const source = fs.readFileSync(attester, 'utf8');
  const match = source.match(/<<'REMOTE_TARGET_BLOCKED'\n([\s\S]*?)\nREMOTE_TARGET_BLOCKED/);
  assert.ok(match);
  const result = spawnSync('bash', ['-s', '--', '/home/nerythdeploy/neryth',
    '0123456789abcdef0123456789abcdef01234567', '203.0.113.44', 'neryth-candidate'], {
    input: match[1], encoding: 'utf8',
    env: { ...process.env, DOCKER_CONTEXT: 'shadow-context' },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /inherited Docker\/Compose routing variable: DOCKER_CONTEXT/);
});

test('source reactivation binds exact signed DNS and target evidence to host, runtime and procedure', () => {
  const source = fs.readFileSync(reactivator, 'utf8');
  assert.match(source, /docker context show/);
  assert.match(source, /docker context inspect default/);
  assert.match(source, /unix:\/\/\/var\/run\/docker\.sock/);
  assert.match(source, /SkipTLSVerify == false/);
  assert.match(source, /--prepare\|--dry-run\|--apply/);
  assert.match(source, /PRE_WRITE_ROLLBACK/);
  assert.match(source, /machineIdSha256:\$machineId/);
  assert.match(source, /procedureSha256:\$procedureSha/);
  assert.match(source, /blockedAttestationSha256:\$targetEvidenceSha/);
  assert.match(source, /blockedSignatureSha256:\$targetSignatureSha/);
  assert.match(source, /receiptSha256:\$dnsReceiptSha/);
  assert.match(source, /signatureSha256:\$dnsSignatureSha/);
  assert.match(source, /simultaneousWritesForbidden:true/);
  assert.match(source, /targetWriteBoundary:"not-crossed"/);
  assert.match(source, /rollbackReservation:\$rollbackReservation/);
  assert.match(source, /writeBoundaryMarkerAbsent == true/);
  assert.match(source, /targetWriteMode:"blocked"/);
  assert.match(source, /AUTHORIZATION_TTL_SECONDS=1800/);
  assert.match(source, /APPROVAL_TTL_SECONDS=900/);
  for (const id of [
    '216c5c628b29b8958d7de3db35a6b704', 'ed475d224790ff3232f91e9dddef8608',
    'ce7f1e4a8a5928ec6ecf57e87776648d', 'b7c987cd3a56113ffceb8051e3f78ac2',
  ]) assert.ok(source.includes(id));
  assert.match(source, /publicResolver == "1\.1\.1\.1"/);
});

test('source writer start is fenced by pinned live target reservation read-back and persistence proof', () => {
  const source = fs.readFileSync(reactivator, 'utf8');
  assert.match(source, /StrictHostKeyChecking=yes/);
  assert.match(source, /server-switch-prewrite-rollback-reservation\.json/);
  assert.match(source, /\[ -f "\$reservation" \] && \[ ! -L "\$reservation" \]/);
  assert.match(source, /\[ "\$\(stat -c '%a' "\$reservation"\)" = 400 \]/);
  const pre = source.indexOf('verify_live_target_reservation pre-source-writer');
  const envMutation = source.indexOf('mv -- "$STAGING_FILE" "$ENV_FILE"');
  const workerStart = source.lastIndexOf('force-recreate worker');
  const post = source.indexOf('verify_live_target_reservation post-source-writer');
  const edgeRestore = source.lastIndexOf('start caddy');
  for (const index of [pre, envMutation, workerStart, post, edgeRestore]) assert.notEqual(index, -1);
  assert.ok(pre < envMutation);
  assert.ok(workerStart < post);
  assert.ok(post < edgeRestore);
});

test('source apply fences public traffic and worker before enabling the backend write boundary', () => {
  const source = fs.readFileSync(reactivator, 'utf8');
  const stopEdgeAndWorker = source.indexOf('stop caddy worker');
  const replaceEnv = source.indexOf('mv -- "$STAGING_FILE" "$ENV_FILE"');
  const startBackend = source.lastIndexOf('force-recreate backend');
  const proveBackendEnabled = source.indexOf('backend node -e');
  const boundary = source.indexOf('IRREVERSIBLE_WORKER_STARTED=true');
  const startWorker = source.lastIndexOf('force-recreate worker');
  const restoreEdge = source.lastIndexOf('start caddy');
  for (const index of [stopEdgeAndWorker, replaceEnv, startBackend, proveBackendEnabled, boundary, startWorker, restoreEdge]) {
    assert.notEqual(index, -1);
  }
  assert.ok(stopEdgeAndWorker < replaceEnv);
  assert.ok(replaceEnv < startBackend);
  assert.ok(startBackend < proveBackendEnabled);
  assert.ok(proveBackendEnabled < boundary);
  assert.ok(boundary < startWorker);
  assert.ok(startWorker < restoreEdge);
  assert.match(source, /rollback_pre_worker/);
  assert.match(source, /keep Caddy fenced and forward-fix/);
});

test('ambient Docker routing is rejected before any action', () => {
  const result = spawnSync('bash', [reactivator, '--apply'], {
    encoding: 'utf8',
    env: { ...process.env, DOCKER_HOST: 'tcp://hostile.invalid:2375' },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /inherited Docker routing variable: DOCKER_HOST/);
  assert.doesNotMatch(result.stdout + result.stderr, /SOURCE_REACTIVATION_(PREPARED|DRY_RUN|APPLY)/);
});
