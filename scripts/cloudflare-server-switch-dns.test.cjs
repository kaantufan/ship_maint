#!/usr/bin/env node

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const script = path.join(__dirname, 'cloudflare-server-switch-dns.sh');
const expectedSha = 'a'.repeat(40);
const sourceIp = '86.105.4.3';
const targetIp = '203.0.113.44';
const releaseFingerprint = 'B'.repeat(40);
const records = [
  ['216c5c628b29b8958d7de3db35a6b704', 'admin.neryth.com'],
  ['ed475d224790ff3232f91e9dddef8608', 'app.neryth.com'],
  ['ce7f1e4a8a5928ec6ecf57e87776648d', 'neryth.com'],
  ['b7c987cd3a56113ffceb8051e3f78ac2', 'www.neryth.com'],
];

function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-cf-dns-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.chmodSync(dir, 0o700);
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { mode: 0o700 });
  const runnableScript = path.join(dir, 'cloudflare-server-switch-dns.sh');
  fs.copyFileSync(script, runnableScript);
  fs.chmodSync(runnableScript, 0o700);
  fs.writeFileSync(path.join(dir, 'verify-server-switch-candidate-receipt.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const state = path.join(dir, 'api-state.json');
  fs.writeFileSync(state, JSON.stringify(records.map(([id, name]) => ({ id, name, type: 'A', content: sourceIp, proxied: true, ttl: 1 }))), { mode: 0o600 });
  const apiLog = path.join(dir, 'api.log');
  const failMarker = path.join(dir, 'fail-once');
  const curl = path.join(bin, 'curl');
  fs.writeFileSync(curl, `#!/usr/bin/env node
const fs = require('node:fs');
const statePath = ${JSON.stringify(state)};
const logPath = ${JSON.stringify(apiLog)};
const failMarker = ${JSON.stringify(failMarker)};
const args = process.argv.slice(2);
const url = args.find((value) => value.startsWith('https://')) || '';
const methodIndex = args.indexOf('--request');
const method = methodIndex >= 0 ? args[methodIndex + 1] : 'GET';
fs.appendFileSync(logPath, method + ' ' + url.replace(/\\?.*$/, '') + '\\n');
const ok = (result, result_info = undefined) => process.stdout.write(JSON.stringify({ success: true, errors: [], result, ...(result_info ? { result_info } : {}) }));
if (url.endsWith('/user/tokens/verify')) ok({ status: 'active' });
else if (url.includes('/zones?')) ok([{ id: '${'f'.repeat(32)}', name: 'neryth.com', status: 'active' }]);
else {
  const current = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const match = url.match(/dns_records(?:\\?[^/]*)?(?:\\/([a-f0-9]{32}))?$/);
  const id = match?.[1];
  if (!id) ok(current, { total_count: current.length });
  else if (method === 'GET') ok(current.find((item) => item.id === id));
  else {
    const dataArg = args[args.indexOf('--data-binary') + 1];
    const body = JSON.parse(fs.readFileSync(dataArg.slice(1), 'utf8'));
    if (fs.existsSync(failMarker) && body.content === '${targetIp}') {
      fs.rmSync(failMarker);
      process.stderr.write('simulated provider failure\\n');
      process.exit(22);
    }
    const index = current.findIndex((item) => item.id === id);
    current[index] = { id, ...body };
    fs.writeFileSync(statePath, JSON.stringify(current));
    ok(current[index]);
  }
}
`, { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'dig'), `#!/bin/sh
case "$*" in
  *" NS "*|*" NS") printf 'ada.ns.cloudflare.com.\\nbob.ns.cloudflare.com.\\n' ;;
  *) printf '104.21.1.1\\n172.67.1.1\\n' ;;
esac
`, { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'gpg'), `#!/bin/sh
case "$*" in
  *--verify*)
    previous=''
    for value do
      if [ "$previous" = '--verify' ]; then signature="$value"; break; fi
      previous="$value"
    done
    grep -q '^invalid' "$signature" 2>/dev/null && exit 1
    printf '[GNUPG:] VALIDSIG ${releaseFingerprint} 2026-08-09 0 4 0 1 10 00 ${releaseFingerprint}\n' ;;
esac
`, { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh
if [ "$1" = '-G' ]; then printf 'hostname ${targetIp}\n'; exit 0; fi
cat >/dev/null
[ "${'$'}{FAKE_TARGET_RESERVATION_UNSAFE:-0}" != 1 ] || exit 1
`, { mode: 0o700 });
  const tokenEnv = path.join(dir, 'cloudflare.env');
  const rawToken = 'never-print-cloudflare-token-0123456789';
  fs.writeFileSync(tokenEnv, `DNS_API_TOKEN=${rawToken}\n`, { mode: 0o600 });
  const candidateReceipt = path.join(dir, 'candidate.json');
  const candidateSignature = `${candidateReceipt}.asc`;
  const candidateRevocation = path.join(dir, 'revocation.json');
  const candidateRevocationSignature = `${candidateRevocation}.asc`;
  fs.writeFileSync(candidateReceipt, `${JSON.stringify({ recoveryKeyRevocation: {
    receiptSha256: '1'.repeat(64), digestSha256: '2'.repeat(64),
  } })}\n`, { mode: 0o600 });
  fs.writeFileSync(candidateSignature, 'candidate signature\n', { mode: 0o600 });
  fs.writeFileSync(candidateRevocation, '{}\n', { mode: 0o600 });
  fs.writeFileSync(candidateRevocationSignature, 'revocation signature\n', { mode: 0o600 });
  const targetBlockedAttestation = path.join(dir, 'target-blocked.json');
  const targetBlockedSignature = `${targetBlockedAttestation}.asc`;
  fs.writeFileSync(targetBlockedAttestation, `${JSON.stringify({
    schemaVersion: 1, kind: 'server-switch-target-blocked-attestation', result: 'PASS',
    observedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    target: {
      ip: targetIp, expectedSha, hostname: 'app.neryth.com', machineIdSha256: '3'.repeat(64),
      sshAlias: 'neryth-candidate', repoPath: '/home/nerythdeploy/neryth',
    },
    images: {
      backend: `sha256:${'b'.repeat(64)}`, frontend: `sha256:${'c'.repeat(64)}`, worker: `sha256:${'d'.repeat(64)}`,
    },
    writeMode: 'blocked', targetWriteBoundary: 'not-crossed', writeBoundaryMarkerAbsent: true,
    candidateOriginRevoked: true,
    rollbackReservation: {
      path: '/home/nerythdeploy/.local/state/neryth/server-switch-prewrite-rollback-reservation.json',
      nonce: '4'.repeat(64), sha256: '5'.repeat(64),
      reservedAt: new Date(Date.now() - 30_000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      targetHostIdentitySha256: '6'.repeat(64),
    },
  })}\n`, { mode: 0o600 });
  fs.writeFileSync(targetBlockedSignature, 'target blocked signature\n', { mode: 0o600 });
  return { dir, bin, state, apiLog, failMarker, tokenEnv, rawToken, candidateReceipt,
    candidateSignature, candidateRevocation, candidateRevocationSignature, runnableScript,
    targetBlockedAttestation, targetBlockedSignature };
}

function paths(item, suffix) {
  return { inventory: path.join(item.dir, `${suffix}-inventory.json`), receipt: path.join(item.dir, `${suffix}-receipt.json`) };
}

function run(item, mode, direction, output, token = '', extraEnv = {}) {
  const args = [item.runnableScript, `--${mode}`, '--direction', direction, '--expected-sha', expectedSha,
    '--target-ip', targetIp, '--token-env-file', item.tokenEnv,
    '--inventory', output.inventory, '--receipt', output.receipt];
  if (direction === 'cutover') args.push('--candidate-receipt', item.candidateReceipt,
    '--candidate-signature', item.candidateSignature,
    '--candidate-revocation-evidence', item.candidateRevocation,
    '--candidate-revocation-signature', item.candidateRevocationSignature);
  else args.push('--target-blocked-attestation', item.targetBlockedAttestation,
    '--target-blocked-signature', item.targetBlockedSignature);
  if (token) args.push('--approval-token', token);
  return spawnSync('bash', args, {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${item.bin}:${process.env.PATH}`,
      RELEASE_EVIDENCE_SIGNING_FINGERPRINT: releaseFingerprint, ...extraEnv },
  });
}

function approvalToken(result) {
  return result.stdout.match(/^APPROVAL_TOKEN=([a-f0-9]{64})$/m)?.[1];
}

test('cutover and rollback each require CAS-bound approval and complete four-record read-back', (t) => {
  const item = fixture(t);
  const cutover = paths(item, 'cutover');
  const dry = run(item, 'dry-run', 'cutover', cutover);
  assert.equal(dry.status, 0, dry.stderr);
  const token = approvalToken(dry);
  assert.ok(token);
  const apply = run(item, 'apply', 'cutover', cutover, token);
  assert.equal(apply.status, 0, apply.stderr);
  assert.doesNotMatch(apply.stdout + apply.stderr + fs.readFileSync(item.apiLog, 'utf8'), new RegExp(item.rawToken));
  assert.ok(JSON.parse(fs.readFileSync(item.state, 'utf8')).every((record) => record.content === targetIp));
  const receipt = JSON.parse(fs.readFileSync(cutover.receipt, 'utf8'));
  assert.equal(receipt.direction, 'cutover');
  assert.equal(receipt.recordsAfter.length, 4);
  assert.ok(receipt.recordsAfter.every((record) => record.content === targetIp && record.proxied && record.ttl === 1));
  assert.equal(fs.statSync(cutover.receipt).mode & 0o777, 0o600);
  assert.equal(fs.statSync(`${cutover.receipt}.sha256`).mode & 0o777, 0o600);

  const rollback = paths(item, 'rollback');
  const rollbackDry = run(item, 'dry-run', 'rollback', rollback);
  assert.equal(rollbackDry.status, 0, rollbackDry.stderr);
  const rollbackApply = run(item, 'apply', 'rollback', rollback, approvalToken(rollbackDry));
  assert.equal(rollbackApply.status, 0, rollbackApply.stderr);
  assert.ok(JSON.parse(fs.readFileSync(item.state, 'utf8')).every((record) => record.content === sourceIp));
  assert.equal(JSON.parse(fs.readFileSync(rollback.receipt, 'utf8')).direction, 'rollback');
  const rollbackReceipt = JSON.parse(fs.readFileSync(rollback.receipt, 'utf8'));
  assert.equal(rollbackReceipt.targetBlockedBindings.attestationSha256,
    require('node:crypto').createHash('sha256').update(fs.readFileSync(item.targetBlockedAttestation)).digest('hex'));
  assert.deepEqual(rollbackReceipt.targetBlockedBindings.rollbackReservation,
    JSON.parse(fs.readFileSync(item.targetBlockedAttestation, 'utf8')).rollbackReservation);
});

test('apply rejects live drift after dry-run without mutating any other record', (t) => {
  const item = fixture(t);
  const output = paths(item, 'drift');
  const dry = run(item, 'dry-run', 'cutover', output);
  assert.equal(dry.status, 0, dry.stderr);
  const state = JSON.parse(fs.readFileSync(item.state, 'utf8'));
  state[0].content = '203.0.113.99';
  fs.writeFileSync(item.state, JSON.stringify(state));
  const apply = run(item, 'apply', 'cutover', output, approvalToken(dry));
  assert.notEqual(apply.status, 0);
  assert.match(apply.stderr, /changed after dry-run; CAS refused/);
  assert.equal(JSON.parse(fs.readFileSync(item.state, 'utf8')).filter((record) => record.content === targetIp).length, 0);
});

test('mid-apply provider failure restores the complete approved snapshot', (t) => {
  const item = fixture(t);
  const output = paths(item, 'failure');
  const dry = run(item, 'dry-run', 'cutover', output);
  assert.equal(dry.status, 0, dry.stderr);
  fs.writeFileSync(item.failMarker, 'fail once');
  const apply = run(item, 'apply', 'cutover', output, approvalToken(dry));
  assert.notEqual(apply.status, 0);
  assert.match(apply.stderr, /every changed record was restored/);
  assert.ok(JSON.parse(fs.readFileSync(item.state, 'utf8')).every((record) => record.content === sourceIp));
  assert.equal(fs.existsSync(output.receipt), false);
});

test('rollback rejects missing, stale, tampered, symlink-unsafe or unsigned target proof before provider access', (t) => {
  const missing = fixture(t);
  const missingOutput = paths(missing, 'missing-attestation');
  const missingResult = spawnSync('bash', [missing.runnableScript, '--dry-run', '--direction', 'rollback',
    '--expected-sha', expectedSha, '--target-ip', targetIp, '--token-env-file', missing.tokenEnv,
    '--inventory', missingOutput.inventory, '--receipt', missingOutput.receipt], {
    encoding: 'utf8', env: { ...process.env, PATH: `${missing.bin}:${process.env.PATH}`,
      RELEASE_EVIDENCE_SIGNING_FINGERPRINT: releaseFingerprint },
  });
  assert.notEqual(missingResult.status, 0);
  assert.match(missingResult.stderr, /requires a fresh signed target-blocked attestation/);
  assert.equal(fs.existsSync(missing.apiLog), false);

  const stale = fixture(t);
  const staleDocument = JSON.parse(fs.readFileSync(stale.targetBlockedAttestation, 'utf8'));
  staleDocument.observedAt = '2026-01-01T00:00:00Z';
  staleDocument.rollbackReservation.reservedAt = '2025-12-31T23:59:00Z';
  fs.writeFileSync(stale.targetBlockedAttestation, `${JSON.stringify(staleDocument)}\n`, { mode: 0o600 });
  const staleResult = run(stale, 'dry-run', 'rollback', paths(stale, 'stale-attestation'));
  assert.notEqual(staleResult.status, 0);
  assert.match(staleResult.stderr, /stale or future-dated/);
  assert.equal(fs.existsSync(stale.apiLog), false);

  const tampered = fixture(t);
  const tamperedDocument = JSON.parse(fs.readFileSync(tampered.targetBlockedAttestation, 'utf8'));
  tamperedDocument.writeBoundaryMarkerAbsent = false;
  fs.writeFileSync(tampered.targetBlockedAttestation, `${JSON.stringify(tamperedDocument)}\n`, { mode: 0o600 });
  const tamperedResult = run(tampered, 'dry-run', 'rollback', paths(tampered, 'tampered-attestation'));
  assert.notEqual(tamperedResult.status, 0);
  assert.match(tamperedResult.stderr, /schema, SHA, IP or boundary is invalid/);
  assert.equal(fs.existsSync(tampered.apiLog), false);

  const reservationTampered = fixture(t);
  const reservationDocument = JSON.parse(fs.readFileSync(reservationTampered.targetBlockedAttestation, 'utf8'));
  reservationDocument.rollbackReservation.sha256 = 'not-a-digest';
  fs.writeFileSync(reservationTampered.targetBlockedAttestation, `${JSON.stringify(reservationDocument)}\n`, { mode: 0o600 });
  const reservationResult = run(reservationTampered, 'dry-run', 'rollback', paths(reservationTampered, 'reservation-tampered'));
  assert.notEqual(reservationResult.status, 0);
  assert.match(reservationResult.stderr, /schema, SHA, IP or boundary is invalid/);
  assert.equal(fs.existsSync(reservationTampered.apiLog), false);

  const symlinkUnsafe = fixture(t);
  const symlinkResult = run(symlinkUnsafe, 'dry-run', 'rollback', paths(symlinkUnsafe, 'reservation-symlink'), '', {
    FAKE_TARGET_RESERVATION_UNSAFE: '1',
  });
  assert.notEqual(symlinkResult.status, 0);
  assert.match(symlinkResult.stderr, /not eligible for pre-write DNS rollback/);
  assert.equal(fs.existsSync(symlinkUnsafe.apiLog), false);

  const unsigned = fixture(t);
  fs.writeFileSync(unsigned.targetBlockedSignature, 'invalid signature\n', { mode: 0o600 });
  const unsignedResult = run(unsigned, 'dry-run', 'rollback', paths(unsigned, 'unsigned-attestation'));
  assert.notEqual(unsignedResult.status, 0);
  assert.match(unsignedResult.stderr, /detached signature verification failed/);
  assert.equal(fs.existsSync(unsigned.apiLog), false);
});

test('source pins exact zone inventory, bearer-file handling, authoritative/public checks and no wildcard', () => {
  const source = fs.readFileSync(script, 'utf8');
  for (const [id, name] of records) {
    assert.ok(source.includes(id));
    assert.ok(source.includes(name));
  }
  assert.match(source, /length == 4/);
  assert.match(source, /--header "@\$AUTH_FILE"/);
  assert.doesNotMatch(source, /Authorization: Bearer \$dns_api_token/);
  assert.match(source, /dig \+time=3 \+tries=2 \+short "@\$\{authoritative_server\}"/);
  assert.match(source, /dig \+time=3 \+tries=2 \+short @1\.1\.1\.1/);
  assert.match(source, /--connect-timeout 10 --max-time 30/);
  assert.match(source, /restore_snapshot/);
  assert.match(source, /verify-server-switch-candidate-receipt\.sh/);
  assert.match(source, /--candidate-signature/);
  assert.match(source, /--candidate-revocation-signature/);
  assert.match(source, /--commissioning-evidence-dir "\$\(dirname "\$CANDIDATE_RECEIPT"\)"/);
  assert.match(source, /recoveryKeyReceiptSha256/);
  assert.match(source, /recoveryKeyDigestSha256/);
  assert.match(source, /--target-blocked-attestation/);
  assert.match(source, /server-switch-write-boundary-crossed\.json/);
  assert.match(source, /server-switch-prewrite-rollback-reservation\.json/);
  assert.match(source, /\[ -f "\$reservation" \] && \[ ! -L "\$reservation" \]/);
  assert.match(source, /rollbackReservation:\$targetBlockedReservation/);
  assert.match(source, /inherited Docker\/Compose routing variable/);
  assert.match(source, /docker context show/);
  assert.match(source, /docker context inspect default/);
  assert.match(source, /unix:\/\/\/var\/run\/docker\.sock/);
  assert.match(source, /SkipTLSVerify == false/);
  assert.doesNotMatch(source, /\*\.neryth\.com|api\.neryth\.com/);
});
