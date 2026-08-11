#!/usr/bin/env node

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const script = path.join(__dirname, 'attest-server-switch-post-dns-soak.sh');
const expectedSha = 'a'.repeat(40);
const targetIp = '203.0.113.44';
const releaseFingerprint = 'B'.repeat(40);
const digest = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function runtimeFixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-post-dns-soak-')));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { mode: 0o700 });
  const executable = (name, body) => fs.writeFileSync(path.join(bin, name), body, { mode: 0o700 });
  const candidateReceipt = path.join(dir, 'candidate.json');
  const commissioning = [];
  for (const phase of ['provision', 'activate', 'reset']) {
    const evidence = path.join(dir, `commission-identity-email-${phase}-${expectedSha}.json`);
    const revocation = path.join(dir, `commission-origin-revocation-${phase}-${expectedSha}.json`);
    fs.writeFileSync(evidence, `${JSON.stringify({ phase })}\n`, { mode: 0o600 });
    fs.writeFileSync(revocation, `${JSON.stringify({
      schemaVersion: 1, kind: 'server-switch-commissioning-origin-revocation',
      expectedSha, phase, commissioning: false,
    })}\n`, { mode: 0o600 });
    fs.writeFileSync(`${revocation}.asc`, `${phase} signature\n`, { mode: 0o600 });
    commissioning.push({ phase, evidenceSha256: digest(evidence), revocationEvidenceSha256: digest(revocation),
      revocationSignatureSha256: digest(`${revocation}.asc`) });
  }
  fs.writeFileSync(candidateReceipt, `${JSON.stringify({ commissioning })}\n`, { mode: 0o600 });
  const recordDefs = [
    ['216c5c628b29b8958d7de3db35a6b704', 'admin.neryth.com'],
    ['ed475d224790ff3232f91e9dddef8608', 'app.neryth.com'],
    ['ce7f1e4a8a5928ec6ecf57e87776648d', 'neryth.com'],
    ['b7c987cd3a56113ffceb8051e3f78ac2', 'www.neryth.com'],
  ];
  const records = recordDefs.map(([id, name]) => ({ id, name, type: 'A', content: targetIp, proxied: true, ttl: 1 }));
  const sourceRecords = recordDefs.map(([id, name]) => ({ id, name, type: 'A', content: '86.105.4.3', proxied: true, ttl: 1 }));
  const dnsReceipt = path.join(dir, 'dns.json');
  const dnsCreatedAt = new Date(150_000 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const answers = Object.fromEntries(recordDefs.map(([, name]) => [name, ['104.21.1.1']]));
  fs.writeFileSync(dnsReceipt, `${JSON.stringify({
    schemaVersion: 1, kind: 'cloudflare-server-switch-dns-receipt', result: 'PASS', expectedSha,
    direction: 'cutover', zone: { id: 'c'.repeat(32), name: 'neryth.com' },
    sourceIp: '86.105.4.3', targetIp, from: '86.105.4.3', to: targetIp, createdAt: dnsCreatedAt,
    inventorySha256: 'd'.repeat(64), recordsBefore: sourceRecords, recordsAfter: records,
    candidateBindings: { receiptSha256: digest(candidateReceipt), signatureSha256: '1'.repeat(64),
      revocationEvidenceSha256: '2'.repeat(64), revocationSignatureSha256: '3'.repeat(64),
      recoveryKeyReceiptSha256: '4'.repeat(64), recoveryKeyDigestSha256: '5'.repeat(64) },
    targetBlockedBindings: { attestationSha256: '', signatureSha256: '', observedAt: '',
      rollbackReservation: { path: '', nonce: '', sha256: '', reservedAt: '', targetHostIdentitySha256: '' } },
    verification: { nameservers: ['ada.ns.cloudflare.com', 'bob.ns.cloudflare.com'],
      authoritativeServer: 'ada.ns.cloudflare.com', authoritative: answers, publicResolver: '1.1.1.1', public: answers },
  })}\n`, { mode: 0o600 });
  fs.writeFileSync(`${dnsReceipt}.asc`, 'dns signature\n', { mode: 0o600 });
  const tokenFile = path.join(dir, 'cloudflare.env');
  const token = 'secret-cloudflare-token-123456789';
  fs.writeFileSync(tokenFile, `DNS_API_TOKEN=${token}\n`, { mode: 0o600 });
  const dateState = path.join(dir, 'date-state');
  executable('date', `#!/bin/sh
value=200000
[ ! -f ${JSON.stringify(dateState)} ] || value=$(cat ${JSON.stringify(dateState)})
printf '%s\n' "$value"
printf '%s\n' $((value + 60)) > ${JSON.stringify(dateState)}
`);
  executable('sleep', '#!/bin/sh\nexit 0\n');
  executable('gpg', `#!/bin/sh
case " $* " in
  *" --detach-sign "*)
    previous=''
    for value do
      if [ "$previous" = '--output' ]; then printf 'generated signature\\n' > "$value"; exit 0; fi
      previous="$value"
    done
    exit 1 ;;
  *" --verify "*) printf '[GNUPG:] VALIDSIG ${releaseFingerprint} 1970-01-02 100000 4 0 1 10 00 ${releaseFingerprint}\n' ;;
  *" --list-secret-keys "*) exit 0 ;;
esac
`);
  executable('ssh', `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv[2] === '-G') {
  process.stdout.write('hostname ${targetIp}\\nuser nerythdeploy\\n');
  process.exit(0);
}
fs.readFileSync(0);
const now = Number(fs.readFileSync(${JSON.stringify(dateState)}, 'utf8'));
const completedEpoch = now - 60;
process.stdout.write(JSON.stringify({
  target: { ip: '${targetIp}', expectedSha: '${expectedSha}', hostname: 'target.example',
    machineIdSha256: '${'6'.repeat(64)}', hostIdentitySha256: '${'7'.repeat(64)}',
    sshAlias: 'neryth-candidate', repoPath: '/home/nerythdeploy/neryth' },
  images: { backend: 'sha256:${'8'.repeat(64)}', frontend: 'sha256:${'9'.repeat(64)}', worker: 'sha256:${'a'.repeat(64)}' },
  writeMode: 'blocked', targetWriteBoundary: 'not-crossed', writeBoundaryMarkerAbsent: true,
	  rollbackReservationAbsent: true, candidateOriginRevoked: true,
	  ...(process.env.FAKE_COMMISSIONING_SAMPLE === 'missing' ? {} : {
	    commissioning: process.env.FAKE_COMMISSIONING_SAMPLE === 'true',
	  }),
  cloudflareHealth: { status: 200, server: 'cloudflare', cfRayPresent: true },
  monitor: { status: 'passed', sha: '${expectedSha}',
    completedAt: new Date(completedEpoch * 1000).toISOString().replace(/\\.\\d{3}Z$/, 'Z'),
    completedEpoch, sha256: '${'b'.repeat(64)}' },
}) + '\\n');
`);
  const curlCount = path.join(dir, 'curl-count');
  executable('curl', `#!/usr/bin/env node
const fs = require('node:fs');
const countFile = ${JSON.stringify(curlCount)};
const count = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, 'utf8')) + 1 : 1;
fs.writeFileSync(countFile, String(count));
const records = ${JSON.stringify(records)};
if (Number(process.env.FAKE_CF_DRIFT_AT || 0) > 0 && count >= Number(process.env.FAKE_CF_DRIFT_AT)) records[0].content = '86.105.4.3';
process.stdout.write(JSON.stringify({ success: true, errors: [], result: records }));
`);
  return { dir, bin, candidateReceipt, dnsReceipt, tokenFile, token, output: path.join(dir, 'soak.json') };
}

function runRuntime(item, extraEnv = {}) {
  return spawnSync('bash', [script, '--expected-sha', expectedSha, '--target-ip', targetIp,
    '--ssh-alias', 'neryth-candidate', '--dns-receipt', item.dnsReceipt,
    '--dns-signature', `${item.dnsReceipt}.asc`, '--candidate-receipt', item.candidateReceipt,
    '--token-env-file', item.tokenFile, '--output', item.output], {
    encoding: 'utf8', env: { ...process.env, PATH: `${item.bin}:${process.env.PATH}`,
      RELEASE_EVIDENCE_SIGNING_FINGERPRINT: releaseFingerprint, ...extraEnv },
  });
}

test('post-DNS attester owns the full 3600-second observation from exact DNS signature verification', () => {
  const source = fs.readFileSync(script, 'utf8');
  assert.match(source, /^SOAK_SECONDS=3600$/m);
  assert.match(source, /^POLL_SECONDS=60$/m);
  assert.match(source, /^MAX_SAMPLE_GAP_SECONDS=120$/m);
  assert.match(source, /gpg --batch --status-fd 1 --verify "\$DNS_SIGNATURE" "\$DNS_RECEIPT"/);
  assert.match(source, /valid_count.*-eq 1/s);
  assert.match(source, /signature_verified_epoch="\$\(date -u \+%s\)"/);
  assert.ok(source.indexOf('signature_verified_epoch="$(date -u +%s)"') < source.indexOf('while :; do'));
  assert.match(source, /duration="\$\(\(sample_epoch - signature_verified_epoch\)\)"/);
  assert.match(source, /\[ "\$duration" -ge "\$SOAK_SECONDS" \]/);
  assert.match(source, /sampleCount:\$sampleCount,maxSampleGapSeconds:\$maxSampleGapSeconds/);
  assert.match(source, /signatureVerifiedAt:\$observedFrom/);
  assert.doesNotMatch(source, /signatureCreatedAt/);
});

test('every sample revalidates exact blocked runtime, images, candidate revocation, monitor and Cloudflare health', () => {
  const source = fs.readFileSync(script, 'utf8');
  assert.match(source, /flock -n 9/);
  assert.match(source, /CUTOVER_WRITE_MODE=blocked/);
  assert.match(source, /git rev-parse HEAD/);
  assert.match(source, /git status --porcelain --untracked-files=no/);
  assert.match(source, /release-image-digests\.json/);
  assert.match(source, /docker compose -f "\$compose_file" exec -T "\$service" node -e[\s\S]*< \/dev\/null/);
  assert.match(source, /docker inspect --format '\{\{\.Image\}\}'/);
  assert.match(source, /SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=127\.0\.0\.1\/32/);
  assert.match(source, /SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=neryth-candidate-origin-access-disabled/);
  assert.match(source, /grep -Ec '\^CUTOVER_CONTROL_PLANE_COMMISSIONING='/);
  assert.match(source, /grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false'/);
  assert.match(source, /last-monitor-success\.json/);
  assert.match(source, /monitor_wait_deadline="\$\(\(\$\(date -u \+%s\) \+ 30\)\)"/);
  assert.match(source, /monitor_snapshot=''/);
  assert.match(source, /monitor_snapshot="\$\(cat -- "\$monitor" 2>\/dev\/null \|\| true\)"/);
  assert.match(source, /\[ -n "\$monitor_snapshot" \] && break/);
  assert.match(source, /monitor marker did not return within the bounded scheduled-run window/);
  assert.match(source, /<<< "\$monitor_snapshot" >\/dev\/null \|\| fail 'monitor marker is not fresh/);
  assert.doesNotMatch(source, /' "\$monitor" >\/dev\/null \|\| fail 'monitor marker is not fresh/);
  assert.match(source, /\.status == "passed" and \.sha == \$sha/);
  assert.match(source, /https:\/\/app\.neryth\.com\/api\/health/);
  assert.match(source, /server:\[\[:space:\]\]\*cloudflare/);
  assert.match(source, /cf-ray:/);
});

test('post-DNS attestation is reservation-free and cannot overwrite evidence', () => {
  const source = fs.readFileSync(script, 'utf8');
  assert.match(source, /\[ ! -e "\$reservation" \] && \[ ! -L "\$reservation" \]/);
  assert.match(source, /rollbackReservationAbsent:true/);
  assert.match(source, /\[ ! -e "\$OUTPUT" \].*\[ ! -e "\$\{OUTPUT\}\.asc" \]/s);
  assert.doesNotMatch(source, /server-switch-rollback-reservation\.XXXXXX/);
  assert.doesNotMatch(source, /ln .*rollback_reservation/);
  assert.doesNotMatch(source, /openssl rand/);
});

test('post-DNS attester binds exact DNS, candidate commissioning and RELEASE signature digests', () => {
  const source = fs.readFileSync(script, 'utf8');
  assert.match(source, /dns_receipt_sha=/);
  assert.match(source, /dns_signature_sha=/);
  assert.match(source, /candidate_receipt_sha=/);
  assert.match(source, /\.candidateBindings\.receiptSha256 == \$candidateReceiptSha/);
  assert.match(source, /commission-identity-email-\$\{phase\}-\$\{EXPECTED_SHA\}\.json/);
  assert.match(source, /commission-origin-revocation-\$\{phase\}-\$\{EXPECTED_SHA\}\.json/);
  assert.match(source, /commissioning_set_sha=/);
  assert.match(source, /commissioningEvidenceSetSha256:\$commissioningSetSha/);
  assert.match(source, /--token-env-file/);
  assert.match(source, /--header "@\$AUTH_FILE"/);
  assert.match(source, /216c5c628b29b8958d7de3db35a6b704/);
  assert.match(source, /ed475d224790ff3232f91e9dddef8608/);
  assert.match(source, /ce7f1e4a8a5928ec6ecf57e87776648d/);
  assert.match(source, /b7c987cd3a56113ffceb8051e3f78ac2/);
  assert.match(source, /length == 4 and map\(\{id,name\}\)/);
  assert.match(source, /\.content == \$ip and \.proxied == true and \.ttl == 1/);
  assert.match(source, /final_dns_inventory_sha=/);
  assert.match(source, /cloudflareDnsInventory:\{zoneId:\$zoneId,sha256:\$dnsInventorySha,records:\$dnsRecords\}/);
  assert.match(source, /gpg --batch --armor --local-user "\$fingerprint" --detach-sign/);
});

test('post-DNS attester shell parses cleanly', () => {
  const result = spawnSync('bash', ['-n', script], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('post-DNS attester emits a signed hour receipt only after continuous exact DNS samples', (t) => {
  const item = runtimeFixture(t);
  const result = runRuntime(item);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const receipt = JSON.parse(fs.readFileSync(item.output, 'utf8'));
  assert.equal(receipt.durationSeconds, 3600);
  assert.equal(receipt.sampleCount, 60);
  assert.equal(receipt.maxSampleGapSeconds, 60);
  assert.equal(receipt.dns.signatureVerifiedAt, receipt.observedFrom);
  assert.equal(receipt.cloudflareDnsInventory.records.length, 4);
  assert.equal(receipt.commissioning, false);
  assert.ok(receipt.cloudflareDnsInventory.records.every((record) => record.content === targetIp));
  assert.match(receipt.cloudflareDnsInventory.sha256, /^[a-f0-9]{64}$/);
  assert.equal(fs.statSync(item.output).mode & 0o777, 0o600);
  assert.equal(fs.statSync(`${item.output}.asc`).mode & 0o077, 0);
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(item.token));
});

test('a single mid-soak Cloudflare record rollback aborts without producing evidence', (t) => {
  const item = runtimeFixture(t);
  const result = runRuntime(item, { FAKE_CF_DRIFT_AT: '3' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Cloudflare DNS inventory drifted during the blocked soak/);
  assert.equal(fs.existsSync(item.output), false);
  assert.equal(fs.existsSync(`${item.output}.asc`), false);
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(item.token));
});

test('post-DNS soak rejects true or missing commissioning state without producing evidence', (t) => {
  for (const value of ['true', 'missing']) {
    const item = runtimeFixture(t);
    const result = runRuntime(item, { FAKE_COMMISSIONING_SAMPLE: value });
    assert.notEqual(result.status, 0, value);
    assert.match(result.stderr, /Post-DNS target sample contract is invalid/, value);
    assert.equal(fs.existsSync(item.output), false, value);
  }
});
