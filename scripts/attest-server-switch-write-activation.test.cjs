#!/usr/bin/env node

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const script = path.join(__dirname, 'attest-server-switch-write-activation.sh');
const expectedSha = 'a'.repeat(40);
const targetIp = '203.0.113.44';
const releaseFingerprint = 'B'.repeat(40);
const nowEpoch = 200_000;
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileSha = (file) => sha(fs.readFileSync(file));
const iso = (epoch) => new Date(epoch * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const compactSorted = (value) => {
  const result = spawnSync('jq', ['-cS', '.'], { input: JSON.stringify(value), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};

const recordDefs = [
  ['216c5c628b29b8958d7de3db35a6b704', 'admin.neryth.com'],
  ['ed475d224790ff3232f91e9dddef8608', 'app.neryth.com'],
  ['ce7f1e4a8a5928ec6ecf57e87776648d', 'neryth.com'],
  ['b7c987cd3a56113ffceb8051e3f78ac2', 'www.neryth.com'],
];
const records = recordDefs.map(([id, name]) => ({ id, name, type: 'A', content: targetIp, proxied: true, ttl: 1 }));
const images = {
  backend: `sha256:${'8'.repeat(64)}`,
  frontend: `sha256:${'9'.repeat(64)}`,
  worker: `sha256:${'a'.repeat(64)}`,
};
const target = {
  ip: targetIp,
  expectedSha,
  hostname: 'target.example',
  machineIdSha256: '6'.repeat(64),
  hostIdentitySha256: '7'.repeat(64),
  sshAlias: 'neryth-candidate',
  repoPath: '/home/nerythdeploy/neryth',
};
const expiredCanonical = (nonce = 'd'.repeat(64)) => ({
  schemaVersion: 1,
  kind: 'server-switch-write-activation-attestation',
  result: 'PASS',
  expectedSha,
  nonce,
  observedAt: iso(nowEpoch - 120),
  expiresAt: iso(nowEpoch - 60),
  commissioning: false,
});

function executable(file, body) {
  fs.writeFileSync(file, body, { mode: 0o700 });
}

function fixture(t, mutateSoak = undefined) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-write-activation-')));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { mode: 0o700 });
  const token = 'secret-cloudflare-token-123456789';
  const tokenFile = path.join(dir, 'cloudflare.env');
  fs.writeFileSync(tokenFile, `DNS_API_TOKEN=${token}\n`, { mode: 0o600 });
  const inventory = compactSorted(records);
  const soak = {
    schemaVersion: 1,
    kind: 'server-switch-post-dns-soak-attestation',
    result: 'PASS',
    observedFrom: iso(nowEpoch - 3_700),
    observedAt: iso(nowEpoch - 100),
    durationSeconds: 3_600,
    sampleCount: 60,
    maxSampleGapSeconds: 60,
    dns: {
      receiptSha256: '1'.repeat(64), signatureSha256: '2'.repeat(64),
      receiptCreatedAt: iso(nowEpoch - 3_800), signatureVerifiedAt: iso(nowEpoch - 3_700),
      direction: 'cutover', from: '86.105.4.3', to: targetIp,
    },
    cloudflareDnsInventory: { zoneId: 'c'.repeat(32), sha256: sha(`${inventory}\n`), records },
    commissioningEvidenceSetSha256: '3'.repeat(64),
    target,
    images,
    writeMode: 'blocked',
    commissioning: false,
    targetWriteBoundary: 'not-crossed',
    writeBoundaryMarkerAbsent: true,
    rollbackReservationAbsent: true,
    candidateOriginRevoked: true,
    cloudflareHealth: { status: 200, server: 'cloudflare', cfRayPresent: true },
    monitor: {
      status: 'passed', sha: expectedSha, completedAt: iso(nowEpoch - 120),
      completedEpoch: nowEpoch - 120, sha256: '4'.repeat(64),
    },
  };
  mutateSoak?.(soak);
  const soakFile = path.join(dir, 'post-dns-soak.json');
  fs.writeFileSync(soakFile, `${JSON.stringify(soak)}\n`, { mode: 0o600 });
  fs.writeFileSync(`${soakFile}.asc`, `signed:${fileSha(soakFile)}\n`, { mode: 0o600 });
  const output = path.join(dir, 'activation.json');
  const canonical = path.join(dir, 'remote-canonical');
  const argvLog = path.join(dir, 'argv.log');

  executable(path.join(bin, 'date'), `#!/bin/sh
if [ "$1" = "-u" ] && [ "$2" = "+%s" ]; then printf '${nowEpoch}\\n'; else /bin/date "$@"; fi
`);
  executable(path.join(bin, 'openssl'), `#!/bin/sh
[ "$1" = rand ] && [ "$2" = -hex ] && [ "$3" = 32 ] || exit 2
printf '${'e'.repeat(64)}\\n'
`);
  executable(path.join(bin, 'gpg'), `#!/usr/bin/env node
const crypto = require('node:crypto');
const fs = require('node:fs');
const args = process.argv.slice(2);
const digest = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
if (args.includes('--list-secret-keys')) process.exit(0);
if (args.includes('--detach-sign')) {
  const output = args[args.indexOf('--output') + 1];
  const input = args[args.length - 1];
  fs.writeFileSync(output, 'signed:' + digest(input) + '\\n', { mode: 0o600 });
  process.exit(0);
}
if (args.includes('--verify')) {
  const at = args.indexOf('--verify');
  const signature = args[at + 1];
  const input = args[at + 2];
  const expected = 'signed:' + digest(input);
  const actual = fs.readFileSync(signature, 'utf8').trim();
  if (actual !== expected || process.env.FAKE_GPG_VERIFY_FAIL === '1') process.exit(1);
  process.stdout.write('[GNUPG:] VALIDSIG ${releaseFingerprint} 1970-01-02 100000 4 0 1 10 00 ${releaseFingerprint}\\n');
  process.exit(0);
}
process.exit(2);
`);
  executable(path.join(bin, 'curl'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(argvLog)}, 'curl ' + JSON.stringify(args) + '\\n');
let records = ${JSON.stringify(records)};
switch (process.env.FAKE_CF_MODE) {
  case 'drift': records[0].content = '86.105.4.3'; break;
  case 'duplicate': records[1] = { ...records[0] }; break;
  case 'extra': records.push({ id: '${'f'.repeat(32)}', name: 'extra.neryth.com', type: 'A', content: '${targetIp}', proxied: true, ttl: 1 }); break;
}
process.stdout.write(JSON.stringify({ success: true, errors: [], result: records }));
`);
  executable(path.join(bin, 'ssh'), `#!/usr/bin/env node
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(argvLog)}, 'ssh ' + JSON.stringify(args) + '\\n');
if (args[0] === '-G') {
  process.stdout.write('hostname ${targetIp}\\nuser nerythdeploy\\n');
  process.exit(0);
}
const input = fs.readFileSync(0);
const separator = args.lastIndexOf('--');
const positionalCount = separator === -1 ? 0 : args.length - separator - 1;
if (args.includes('-s') && positionalCount === 4) {
  const mode = process.env.FAKE_SSH_MODE || '';
  if (['commission_missing', 'commission_duplicate', 'blocked_missing', 'blocked_duplicate'].includes(mode)) {
    process.stderr.write('remote exact-one runtime check failed\\n');
    process.exit(1);
  }
  const sampleTarget = { ...${JSON.stringify(target)} };
  if (mode === 'target_mismatch') sampleTarget.ip = '203.0.113.99';
  process.stdout.write(JSON.stringify({
    target: sampleTarget,
    sampledAt: '${iso(nowEpoch)}', sampledEpoch: ${nowEpoch}, images: ${JSON.stringify(images)},
    writeMode: 'blocked', commissioning: mode === 'commission_true', targetWriteBoundary: 'not-crossed',
    writeBoundaryMarkerAbsent: true, rollbackReservationAbsent: true, candidateOriginRevoked: true,
  }) + '\\n');
  process.exit(0);
}
if (process.env.FAKE_TRANSFER_FAIL === '1') {
  process.stderr.write('injected transfer failure\\n');
  process.exit(1);
}
const expectedSha = args[separator + 1];
const nonce = args[separator + 2];
const attestationSha = args[separator + 3];
const signatureSha = args[separator + 4];
const fingerprint = args[separator + 5];
const attestation = Buffer.from(args[separator + 6], 'base64');
const signature = Buffer.from(args[separator + 7], 'base64');
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
if (digest(attestation) !== attestationSha || digest(signature) !== signatureSha) process.exit(2);
const receipt = JSON.parse(attestation.toString('utf8'));
if (receipt.expectedSha !== expectedSha || receipt.nonce !== nonce || receipt.commissioning !== false) process.exit(3);
if (fs.existsSync(${JSON.stringify(canonical)})) {
  const oldAttestationPath = ${JSON.stringify(path.join(canonical, 'attestation.json'))};
  const oldSignaturePath = ${JSON.stringify(path.join(canonical, 'attestation.json.asc'))};
  const oldAttestation = fs.readFileSync(oldAttestationPath);
  const oldSignature = fs.readFileSync(oldSignaturePath, 'utf8').trim();
  const oldReceipt = JSON.parse(oldAttestation.toString('utf8'));
  if (fingerprint !== ${JSON.stringify(releaseFingerprint)} || oldSignature !== 'signed:' + digest(oldAttestation)) process.exit(4);
  if (Date.parse(oldReceipt.expiresAt) >= ${nowEpoch * 1000}) {
    process.stderr.write('canonical activation evidence is still live\\n');
    process.exit(5);
  }
  fs.renameSync(${JSON.stringify(canonical)}, path.join(${JSON.stringify(dir)}, 'server-switch-write-activation-expired-' + oldReceipt.nonce));
}
fs.mkdirSync(${JSON.stringify(canonical)}, { mode: 0o700 });
fs.writeFileSync(${JSON.stringify(path.join(canonical, 'attestation.json'))}, attestation, { mode: 0o600 });
fs.writeFileSync(${JSON.stringify(path.join(canonical, 'attestation.json.asc'))}, signature, { mode: 0o600 });
process.stdout.write('SERVER_SWITCH_WRITE_ACTIVATION_TRANSFER attestation_sha256=' + attestationSha + ' signature_sha256=' + signatureSha + ' result=PASS\\n');
`);

  return { dir, bin, token, tokenFile, soakFile, output, canonical, argvLog };
}

function run(item, extraEnv = {}, output = item.output) {
  return spawnSync('bash', [script,
    '--expected-sha', expectedSha,
    '--target-ip', targetIp,
    '--ssh-alias', 'neryth-candidate',
    '--post-dns-soak', item.soakFile,
    '--post-dns-soak-signature', `${item.soakFile}.asc`,
    '--token-env-file', item.tokenFile,
    '--output', output,
  ], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${item.bin}:${process.env.PATH}`,
      RELEASE_EVIDENCE_SIGNING_FINGERPRINT: releaseFingerprint,
      ...extraEnv,
    },
  });
}

test('write-activation attester shell parses and embeds all exact-one target gates', () => {
  const source = fs.readFileSync(script, 'utf8');
  const syntax = spawnSync('bash', ['-n', script], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);
  assert.match(source, /flock -n 9/);
  assert.match(source, /grep -Ec '\^CUTOVER_WRITE_MODE='/);
  assert.match(source, /grep -Fxc 'CUTOVER_WRITE_MODE=blocked'/);
  assert.match(source, /grep -Ec '\^CUTOVER_CONTROL_PLANE_COMMISSIONING='/);
  assert.match(source, /grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false'/);
  assert.match(source, /grep -Ec '\^SERVER_SWITCH_CANDIDATE_SOURCE_CIDR='/);
  assert.match(source, /grep -Ec '\^SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION='/);
  assert.match(source, /server-switch-write-boundary-crossed\.json/);
  assert.match(source, /server-switch-prewrite-rollback-reservation\.json/);
  assert.match(source, /git status --porcelain --untracked-files=no/);
  assert.match(source, /release-image-digests\.json/);
  assert.match(source, /select\(\.version == 1 and \.sha == \$sha\)[\s\S]*\| \.images/);
  assert.match(source, /sampled_at="\$\(date -u -d "@\$\{sampled_epoch\}" '\+%Y-%m-%dT%H:%M:%SZ'\)"/);
  assert.match(source, /server-switch-write-activation-expired-/);
  assert.match(source, /existing canonical activation signature is invalid/);
  assert.match(source, /existing canonical activation signer mismatch/);
  assert.match(source, /canonical activation evidence is still live/);
  assert.match(source, /flock -x 9/);
  assert.ok(source.indexOf('target_sample="$(ssh') < source.indexOf('cloudflare_response="$(curl'));
  assert.match(source, /dns_sampled_epoch=.*date -u \+%s/);
  assert.match(source, /observed_epoch="\$dns_sampled_epoch"/);
});

test('fresh exact provider and target state creates an exact 60-second signed activation snapshot', (t) => {
  const item = fixture(t);
  const result = run(item);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const receipt = JSON.parse(fs.readFileSync(item.output, 'utf8'));
  assert.deepEqual(Object.keys(receipt).sort(), [
    'candidateOriginRevoked', 'cloudflareDnsInventory', 'commissioning', 'expectedSha', 'expiresAt', 'images',
    'kind', 'nonce', 'observedAt', 'postDnsSoak', 'result', 'rollbackReservationAbsent', 'schemaVersion',
    'target', 'targetIp', 'targetWriteBoundary', 'writeBoundaryMarkerAbsent', 'writeMode',
  ].sort());
  assert.equal(receipt.schemaVersion, 1);
  assert.equal(receipt.kind, 'server-switch-write-activation-attestation');
  assert.equal(receipt.result, 'PASS');
  assert.equal(receipt.expectedSha, expectedSha);
  assert.equal(receipt.target.hostIdentitySha256, target.hostIdentitySha256);
  assert.deepEqual(receipt.images, images);
  assert.equal(receipt.commissioning, false);
  assert.match(receipt.nonce, /^[a-f0-9]{64}$/);
  assert.equal(Date.parse(receipt.expiresAt) - Date.parse(receipt.observedAt), 60_000);
  assert.equal(receipt.cloudflareDnsInventory.records.length, 4);
  assert.equal(receipt.cloudflareDnsInventory.sampledAt, receipt.observedAt);
  assert.equal(receipt.cloudflareDnsInventory.sha256, sha(`${compactSorted(records)}\n`));
  assert.equal(receipt.postDnsSoak.attestationSha256, fileSha(item.soakFile));
  assert.equal(receipt.postDnsSoak.signatureSha256, fileSha(`${item.soakFile}.asc`));
  assert.equal(fs.statSync(item.output).mode & 0o777, 0o600);
  assert.equal(fs.statSync(`${item.output}.asc`).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(path.join(item.canonical, 'attestation.json')), true);
  assert.equal(fileSha(path.join(item.canonical, 'attestation.json')), fileSha(item.output));
  assert.equal(fileSha(path.join(item.canonical, 'attestation.json.asc')), fileSha(`${item.output}.asc`));
  const logs = `${result.stdout}${result.stderr}${fs.readFileSync(item.argvLog, 'utf8')}`;
  assert.doesNotMatch(logs, new RegExp(item.token));
  assert.doesNotMatch(fs.readFileSync(item.argvLog, 'utf8'), /DNS_API_TOKEN/);
});

test('stale post-DNS soak fails before provider or target access', (t) => {
  const item = fixture(t, (soak) => {
    soak.observedFrom = iso(nowEpoch - 5_000);
    soak.observedAt = iso(nowEpoch - 1_400);
    soak.dns.signatureVerifiedAt = soak.observedFrom;
  });
  const result = run(item);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /stale or future-dated/);
  assert.equal(fs.existsSync(item.output), false);
  assert.equal(fs.existsSync(item.argvLog), false);
});

test('tampered soak or detached signature is rejected before provider access', async (t) => {
  await t.test('attestation tamper', () => {
    const item = fixture(t);
    fs.appendFileSync(item.soakFile, ' ');
    const result = run(item);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /verification failed/);
    assert.equal(fs.existsSync(item.argvLog), false);
  });
  await t.test('signature tamper', () => {
    const item = fixture(t);
    fs.writeFileSync(`${item.soakFile}.asc`, 'tampered\n', { mode: 0o600 });
    const result = run(item);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /verification failed/);
    assert.equal(fs.existsSync(item.argvLog), false);
  });
});

for (const mode of ['drift', 'duplicate', 'extra']) {
  test(`Cloudflare ${mode} fails closed without activation evidence`, (t) => {
    const item = fixture(t);
    const result = run(item, { FAKE_CF_MODE: mode });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /inventory drifted/);
    assert.equal(fs.existsSync(item.output), false);
    assert.equal(fs.existsSync(item.canonical), false);
  });
}

for (const mode of ['target_mismatch', 'commission_true', 'commission_missing', 'commission_duplicate', 'blocked_missing', 'blocked_duplicate']) {
  test(`target runtime ${mode} fails closed`, (t) => {
    const item = fixture(t);
    const result = run(item, { FAKE_SSH_MODE: mode });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /target write-activation sample|sample contract/);
    assert.equal(fs.existsSync(item.output), false);
    assert.equal(fs.existsSync(item.canonical), false);
  });
}

test('existing output and symlink output are rejected before external access', async (t) => {
  await t.test('existing regular file', () => {
    const item = fixture(t);
    fs.writeFileSync(item.output, 'owned\n', { mode: 0o600 });
    const result = run(item);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /already exists/);
    assert.equal(fs.readFileSync(item.output, 'utf8'), 'owned\n');
    assert.equal(fs.existsSync(item.argvLog), false);
  });
  await t.test('symlink', () => {
    const item = fixture(t);
    const victim = path.join(item.dir, 'victim');
    fs.writeFileSync(victim, 'owned\n', { mode: 0o600 });
    fs.symlinkSync(victim, item.output);
    const result = run(item);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /already exists/);
    assert.equal(fs.readFileSync(victim, 'utf8'), 'owned\n');
    assert.equal(fs.existsSync(item.argvLog), false);
  });
});

test('transfer failure publishes neither local nor target canonical evidence and never leaks secrets', (t) => {
  const item = fixture(t);
  const result = run(item, { FAKE_TRANSFER_FAIL: '1' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /transfer failed/);
  assert.equal(fs.existsSync(item.output), false);
  assert.equal(fs.existsSync(`${item.output}.asc`), false);
  assert.equal(fs.existsSync(item.canonical), false);
  const logs = `${result.stdout}${result.stderr}${fs.readFileSync(item.argvLog, 'utf8')}`;
  assert.doesNotMatch(logs, new RegExp(item.token));
});

test('expired canonical evidence is signature-checked and atomically archived before a fresh snapshot', (t) => {
  const item = fixture(t);
  const old = expiredCanonical();
  fs.mkdirSync(item.canonical, { mode: 0o700 });
  const oldBytes = Buffer.from(`${JSON.stringify(old)}\n`);
  fs.writeFileSync(path.join(item.canonical, 'attestation.json'), oldBytes, { mode: 0o600 });
  fs.writeFileSync(path.join(item.canonical, 'attestation.json.asc'), `signed:${sha(oldBytes)}\n`, { mode: 0o600 });

  const result = run(item);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const archived = path.join(item.dir, `server-switch-write-activation-expired-${old.nonce}`);
  assert.equal(fs.existsSync(archived), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(archived, 'attestation.json'), 'utf8')), old);
  assert.equal(JSON.parse(fs.readFileSync(path.join(item.canonical, 'attestation.json'), 'utf8')).nonce, 'e'.repeat(64));
});

test('a still-live canonical snapshot cannot be replaced', (t) => {
  const item = fixture(t);
  const old = { ...expiredCanonical(), expiresAt: iso(nowEpoch + 30) };
  fs.mkdirSync(item.canonical, { mode: 0o700 });
  const oldBytes = Buffer.from(`${JSON.stringify(old)}\n`);
  fs.writeFileSync(path.join(item.canonical, 'attestation.json'), oldBytes, { mode: 0o600 });
  fs.writeFileSync(path.join(item.canonical, 'attestation.json.asc'), `signed:${sha(oldBytes)}\n`, { mode: 0o600 });

  const result = run(item);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /still live|transfer failed/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(item.canonical, 'attestation.json'), 'utf8')), old);
  assert.equal(fs.existsSync(item.output), false);
});
