'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const signer = require('./owner-mac-sign-admin-control-plane-request.cjs');
const verifier = require('./verify-admin-control-plane-cutover-receipt.cjs');

const SHA = 'a'.repeat(40);
const H = (character) => character.repeat(64);

function privateDir(t) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-owner-sign-')));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function requestFor(payloadBytes) {
  const body = {
    schemaVersion: 1,
    kind: 'neryth-admin-control-plane-sign-request',
    releaseSha: SHA,
    mode: 'capture-datahost',
    purpose: 'receipt',
    namespace: 'neryth-admin-control-plane-cutover',
    principal: 'neryth-admin-cutover-v1',
    createdAt: '2026-08-21T10:00:00Z',
    expiresAt: '2026-08-22T10:00:00Z',
    authorityDigest: H('b'),
    journalPath: '/var/lib/neryth/admin-control-plane-cutover/02-capture-datahost.receipt.signing-journal.json',
    payloads: [{ kind: 'mode-receipt', path: '/var/lib/neryth/admin-control-plane-cutover/02-capture-datahost.receipt.json',
      sha256: signer.sha256(payloadBytes), bytes: payloadBytes.length,
      signaturePath: '/var/lib/neryth/admin-control-plane-cutover/02-capture-datahost.receipt.json.sig' }],
  };
  return signer.withRequestId(body);
}

test('owner tool verifies the exact remote request and payload before local signing', (t) => {
  const root = privateDir(t);
  const output = path.join(root, 'out');
  const key = path.join(root, 'admin_signing_key');
  fs.writeFileSync(key, 'PRIVATE TEST KEY', { mode: 0o600 });
  const payload = Buffer.from('{"safe":true}\n');
  const request = requestFor(payload);
  const calls = [];
  const result = signer.fetchAndSign({ requestId: request.requestId, expectedSha: SHA,
    keyPath: key, outputRoot: output, nowMs: Date.parse('2026-08-21T10:01:00Z') }, {
    assertFixedSshAuthority() {},
    run(command, argv, options = {}) {
      calls.push({ command, argv: [...argv], input: options.input });
      if (command === '/usr/bin/ssh') {
        if (argv.includes('--export-sign-request')) return { status: 0, stdout: signer.canonicalBytes(request), stderr: Buffer.alloc(0) };
        if (argv.includes('--export-sign-payload')) return { status: 0, stdout: payload, stderr: Buffer.alloc(0) };
        const payloadIndex = Number(argv.at(-1));
        return { status: 0, stdout: signer.canonicalBytes({ schemaVersion: 1,
          kind: 'neryth-admin-control-plane-signature-staged', requestId: request.requestId,
          payloadIndex, signatureSha256: signer.sha256(options.input) }), stderr: Buffer.alloc(0) };
      }
      if (command === '/usr/bin/ssh-keygen') {
        const input = argv.at(-1);
        fs.writeFileSync(`${input}.sig`, 'detached-signature', { mode: 0o600 });
        return { status: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
      }
      throw new Error(`unexpected command ${command}`);
    },
  });
  assert.equal(result.requestId, request.requestId);
  assert.equal(fs.readdirSync(result.stagingDirectory).sort().join(','), '000.sig');
  assert.equal(calls.filter((call) => call.command === '/usr/bin/ssh-keygen').length, 1);
  assert.ok(calls.every((call) => !call.argv.some((arg) => arg.includes('PRIVATE TEST KEY'))));
  const remoteCalls = calls.filter((call) => call.command === '/usr/bin/ssh');
  assert.ok(remoteCalls.every((call) => !call.argv.includes(key)), 'private key path must never cross SSH/SCP');
  assert.ok(remoteCalls.filter((call) => call.argv.includes('--stage-signature'))
    .every((call) => !Buffer.from(call.input).includes(Buffer.from('PRIVATE TEST KEY'))));
  assert.equal(calls.some((call) => call.command === '/usr/bin/scp'), false);
  for (const call of remoteCalls) {
    for (const option of ['-F', '/dev/null', 'ControlMaster=no', 'ControlPath=none',
      'ControlPersist=no', 'StrictHostKeyChecking=yes', 'ProxyCommand=none', 'ProxyJump=none',
      'PermitLocalCommand=no', 'ClearAllForwardings=yes']) assert.ok(call.argv.includes(option), option);
    assert.ok(call.argv.includes('/usr/bin/sudo'));
    const sudoIndex = call.argv.indexOf('/usr/bin/sudo');
    assert.deepEqual(call.argv.slice(sudoIndex, sudoIndex + 3), ['/usr/bin/sudo', '-n',
      '/usr/local/libexec/neryth-admin-control-plane-transfer']);
    assert.equal(call.argv.includes('/usr/bin/env'), false);
  }
});

test('owner tool fails closed on stale, wrong-host, tampered and extra request data', (t) => {
  const root = privateDir(t);
  const key = path.join(root, 'key');
  fs.writeFileSync(key, 'test', { mode: 0o600 });
  const payload = Buffer.from('ciphertext');
  const request = requestFor(payload);
  assert.throws(() => signer.parseArguments(['--host', 'bad host', '--request-id', request.requestId,
    '--key', key, '--output-root', root]), /usage/i);
  const stale = { ...request, createdAt: '2026-08-18T10:00:00Z', expiresAt: '2026-08-19T10:00:00Z' };
  assert.throws(() => signer.validateRequest(stale, { expectedRequestId: request.requestId,
    nowMs: Date.parse('2026-08-21T10:01:00Z') }), /request id|stale|expired/i);
  const tampered = globalThis.structuredClone(request);
  tampered.payloads[0].sha256 = H('c');
  assert.throws(() => signer.validateRequest(tampered, { expectedRequestId: request.requestId,
    nowMs: Date.parse('2026-08-21T10:01:00Z') }), /request id|binding/i);
});

test('owner output is no-replace and never contains private-key bytes', (t) => {
  const root = privateDir(t);
  const output = path.join(root, 'out');
  const key = path.join(root, 'key');
  fs.writeFileSync(key, 'ULTRA_PRIVATE_KEY_MATERIAL', { mode: 0o600 });
  const payload = Buffer.from('ciphertext');
  const request = requestFor(payload);
  const dependencies = { assertFixedSshAuthority() {}, run(command, argv, options = {}) {
    if (command === '/usr/bin/ssh') {
      if (argv.includes('--export-sign-request')) return { status: 0, stdout: signer.canonicalBytes(request), stderr: Buffer.alloc(0) };
      if (argv.includes('--export-sign-payload')) return { status: 0, stdout: payload, stderr: Buffer.alloc(0) };
      return { status: 0, stdout: signer.canonicalBytes({ schemaVersion: 1,
        kind: 'neryth-admin-control-plane-signature-staged', requestId: request.requestId,
        payloadIndex: Number(argv.at(-1)), signatureSha256: signer.sha256(options.input) }) };
    }
    fs.writeFileSync(`${argv.at(-1)}.sig`, 'signature', { mode: 0o600 }); return { status: 0 };
  } };
  signer.fetchAndSign({ requestId: request.requestId, expectedSha: SHA,
    keyPath: key, outputRoot: output, nowMs: Date.parse('2026-08-21T10:01:00Z') }, dependencies);
  assert.throws(() => signer.fetchAndSign({ requestId: request.requestId, expectedSha: SHA,
    keyPath: key, outputRoot: output, nowMs: Date.parse('2026-08-21T10:01:00Z') }, dependencies), /exists|occupied/i);
  const files = fs.readdirSync(output, { recursive: true });
  for (const file of files) {
    const absolute = path.join(output, file);
    if (fs.statSync(absolute).isFile()) assert.doesNotMatch(fs.readFileSync(absolute, 'utf8'), /ULTRA_PRIVATE/);
  }
});

test('owner tool rejects a same-size payload changed after request export', (t) => {
  const root = privateDir(t);
  const key = path.join(root, 'key');
  fs.writeFileSync(key, 'test-key', { mode: 0o600 });
  const payload = Buffer.from('ciphertext-A');
  const request = requestFor(payload);
  assert.throws(() => signer.fetchAndSign({ requestId: request.requestId, expectedSha: SHA,
    keyPath: key, outputRoot: path.join(root, 'out'), nowMs: Date.parse('2026-08-21T10:01:00Z') }, {
    assertFixedSshAuthority() {},
    run(command, argv) {
      if (command === '/usr/bin/ssh') return argv.includes('--export-sign-request')
        ? { status: 0, stdout: signer.canonicalBytes(request), stderr: Buffer.alloc(0) }
        : { status: 0, stdout: Buffer.from('ciphertext-B'), stderr: Buffer.alloc(0) };
      throw new Error('signer must never run after payload tamper');
    },
  }), /payload digest/i);
});

test('fixed SSH authority ignores hostile config, multiplexing, proxy and local-command surfaces', () => {
  const argv = signer.fixedSshArguments(['--export-sign-request', '--request-id', 'a'.repeat(64)]);
  assert.deepEqual(argv.slice(0, 2), ['-F', '/dev/null']);
  for (const exact of ['BatchMode=yes', 'IdentitiesOnly=yes', 'IdentityAgent=none',
    'ControlMaster=no', 'ControlPath=none', 'ControlPersist=no', 'StrictHostKeyChecking=yes',
    'UserKnownHostsFile=/Users/kaantufan/.ssh/neryth-hostinger-186.240.150.172.known_hosts',
    'ProxyCommand=none', 'ProxyJump=none', 'PermitLocalCommand=no', 'LocalCommand=none',
    'ClearAllForwardings=yes', 'RequestTTY=no', 'PasswordAuthentication=no',
    'KbdInteractiveAuthentication=no', 'PreferredAuthentications=publickey']) {
    assert.ok(argv.includes(exact), exact);
  }
  assert.ok(argv.includes('/Users/kaantufan/.ssh/neryth'));
  assert.ok(argv.includes('186.240.150.172'));
  assert.ok(argv.includes('nerythdeploy'));
  assert.ok(argv.includes('/usr/bin/sudo'));
  const sudoIndex = argv.indexOf('/usr/bin/sudo');
  assert.deepEqual(argv.slice(sudoIndex, sudoIndex + 3), ['/usr/bin/sudo', '-n',
    '/usr/local/libexec/neryth-admin-control-plane-transfer']);
  assert.equal(argv.includes('/usr/bin/env'), false);
  assert.equal(argv.some((argument) => /ProxyCommand=evil|ControlMaster=auto|LocalCommand=evil/.test(argument)), false);
  assert.throws(() => signer.fixedSshArguments(['--request-id', 'a'.repeat(64), '$(touch /tmp/pwned)']),
    /remote signing arguments/i);
});

test('owner validates verifier-produced mode-exact requests and rejects hostile extra payloads', () => {
  const fixedRoot = '/var/lib/neryth/admin-control-plane-cutover';
  const createdAt = '2026-08-21T10:00:00Z';
  const expiresAt = '2026-08-22T10:00:00Z';
  const nowMs = Date.parse('2026-08-21T10:01:00Z');
  const artifactBytes = new Map(Object.keys(verifier.CAPTURE_COLUMNS).map((table) => [
    `${fixedRoot}/${table}.jsonl.gpg`, Buffer.from(`cipher-${table}`),
  ]));
  const artifacts = [...artifactBytes].map(([artifactPath, bytes]) => ({
    kind: `${path.basename(artifactPath, '.jsonl.gpg').replaceAll('_', '-')}-ciphertext`,
    path: artifactPath, sha256: verifier.sha256(bytes), bytes: bytes.length,
  }));
  const receiptBytes = Buffer.from('{"receipt":true}\n');

  for (const [index, mode] of verifier.MODES.entries()) {
    const receipt = { mode, artifacts: mode === 'capture-hostinger' ? artifacts : [] };
    const payloads = verifier.pendingSigningPayloads(receipt, receiptBytes,
      (file) => artifactBytes.get(file));
    const prefix = `${String(index + 1).padStart(2, '0')}-${mode}`;
    const request = verifier.makeOffHostSigningRequest({ releaseSha: SHA, mode,
      purpose: 'receipt', authorityDigest: H('b'), createdAt, expiresAt,
      journalPath: `${fixedRoot}/${prefix}.receipt.signing-journal.json`, payloads,
    });
    assert.equal(signer.validateRequest(request, { expectedRequestId: request.requestId, nowMs }), request);
    assert.equal(request.payloads.length, mode === 'capture-hostinger' ? 6 : 1, mode);
  }

  const hostile = verifier.makeOffHostSigningRequest({ releaseSha: SHA, mode: 'verify-target',
    purpose: 'receipt', authorityDigest: H('c'), createdAt, expiresAt,
    journalPath: `${fixedRoot}/05-verify-target.receipt.signing-journal.json`,
    payloads: [{ kind: artifacts[0].kind, path: artifacts[0].path,
      bytes: artifactBytes.get(artifacts[0].path) },
    { kind: 'mode-receipt', path: `${fixedRoot}/05-verify-target.receipt.json`, bytes: receiptBytes }],
  });
  assert.throws(() => signer.validateRequest(hostile,
    { expectedRequestId: hostile.requestId, nowMs }), /artifact count|payload set/i);
});

test('release-A installed signer rejects a release-B request before key or downstream signing work', (t) => {
  const root = privateDir(t);
  const output = path.join(root, 'out');
  const key = path.join(root, 'admin_signing_key');
  fs.writeFileSync(key, 'PRIVATE TEST KEY', { mode: 0o600 });
  const payload = Buffer.from('{"safe":true}\n');
  const sameRequest = requestFor(payload);
  const requestBody = Object.fromEntries(Object.entries(sameRequest)
    .filter(([name]) => name !== 'requestId'));
  requestBody.releaseSha = 'b'.repeat(40);
  const crossReleaseRequest = signer.withRequestId(requestBody);
  assert.throws(() => signer.validateRequest(crossReleaseRequest, {
    expectedRequestId: crossReleaseRequest.requestId, expectedSha: SHA,
    nowMs: Date.parse('2026-08-21T10:01:00Z'),
  }), /release|expected SHA/i);

  const calls = [];
  assert.throws(() => signer.fetchAndSign({ requestId: crossReleaseRequest.requestId,
    expectedSha: SHA, keyPath: key, outputRoot: output,
    nowMs: Date.parse('2026-08-21T10:01:00Z') }, {
    assertFixedSshAuthority() {},
    run(command, argv) {
      calls.push({ command, argv: [...argv] });
      if (command === '/usr/bin/ssh' && argv.includes('--export-sign-request')) {
        return { status: 0, stdout: signer.canonicalBytes(crossReleaseRequest), stderr: Buffer.alloc(0) };
      }
      throw new Error('release mismatch reached forbidden payload, key, signature, or staging work');
    },
  }), /release|expected SHA/i);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].argv.includes('--export-sign-request'));
  assert.equal(fs.existsSync(output), false);
});

test('checkout admin signer is data-only and direct invocation refuses before private-key access', () => {
  const direct = require('node:child_process').spawnSync(process.execPath,
    [require.resolve('./owner-mac-sign-admin-control-plane-request.cjs'), '--request-id', H('a'),
      '--key', '/does/not/exist/private-key', '--output-root', '/does/not/exist/output'],
    { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' } });
  assert.equal(direct.status, 1);
  assert.match(direct.stderr, /fixed root-owned launcher/i);
  assert.doesNotMatch(direct.stderr, /ENOENT|private single-link/i);
});
