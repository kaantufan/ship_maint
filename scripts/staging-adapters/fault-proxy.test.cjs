'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  createConnectionRegistry,
  destroyRouteConnections,
  isPublicIpv4,
  parseSni,
  routeSniClient,
  tlsRecordLength,
} = require('./fault-proxy/fault-proxy.cjs');
const {
  ARM64_NODE_BASE,
  produce,
} = require('./fault-proxy-image.cjs');

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function clientHello(hostname) {
  const host = Buffer.from(hostname, 'ascii');
  const serverName = Buffer.alloc(2 + 1 + 2 + host.length);
  serverName.writeUInt16BE(1 + 2 + host.length, 0);
  serverName[2] = 0;
  serverName.writeUInt16BE(host.length, 3);
  host.copy(serverName, 5);
  const extension = Buffer.alloc(4 + serverName.length);
  extension.writeUInt16BE(0, 0);
  extension.writeUInt16BE(serverName.length, 2);
  serverName.copy(extension, 4);
  const body = Buffer.concat([
    Buffer.from([0x03, 0x03]), Buffer.alloc(32, 7), Buffer.from([0]),
    Buffer.from([0, 2, 0x13, 0x01]), Buffer.from([1, 0]),
    Buffer.from([extension.length >> 8, extension.length & 0xff]), extension,
  ]);
  const handshake = Buffer.alloc(4);
  handshake[0] = 1;
  handshake.writeUIntBE(body.length, 1, 3);
  const payload = Buffer.concat([handshake, body]);
  const record = Buffer.alloc(5);
  record[0] = 0x16; record[1] = 0x03; record[2] = 0x01;
  record.writeUInt16BE(payload.length, 3);
  return Buffer.concat([record, payload]);
}

test('fault proxy buffers a fragmented ClientHello, pauses the client and preserves trailing bytes', () => {
  const hostname = 'api.openai.com';
  const hello = clientHello(hostname);
  const trailing = Buffer.from('trailing-tls-record');
  const client = new EventEmitter();
  client.destroyed = false;
  client.paused = false;
  client.pause = () => { client.paused = true; };
  client.destroy = () => { client.destroyed = true; };
  let routed;
  routeSniClient({}, [{ route: 'neryth-staging-ai', sni: hostname }], client,
    (_config, route, _client, initial) => { routed = { route, initial }; });
  client.emit('data', hello.subarray(0, 4));
  assert.equal(routed, undefined);
  client.emit('data', Buffer.concat([hello.subarray(4), trailing]));
  assert.equal(client.destroyed, false);
  assert.equal(client.paused, true);
  assert.equal(tlsRecordLength(hello), hello.length);
  assert.equal(parseSni(hello), hostname);
  assert.equal(routed.route.route, 'neryth-staging-ai');
  assert.deepEqual(routed.initial, Buffer.concat([hello, trailing]));
});

test('fault proxy rejects non-public external DNS answers', () => {
  for (const address of [
    '0.0.0.0', '10.0.0.1', '100.64.0.1', '127.0.0.1', '169.254.1.1',
    '172.16.0.1', '192.168.1.1', '224.0.0.1', '255.255.255.255', '::1',
  ]) assert.equal(isPublicIpv4(address), false, address);
  assert.equal(isPublicIpv4('1.1.1.1'), true);
  assert.equal(isPublicIpv4('203.0.113.10'), true);
});

test('setting an outage can synchronously retire all preexisting route sockets', () => {
  const config = { routes: {
    ai: { route: 'neryth-staging-ai' }, storage: { route: 'neryth-staging-storage' },
  } };
  const registry = createConnectionRegistry(config);
  const events = [];
  const pair = {
    client: { destroy: () => events.push('client') },
    upstream: { destroy: () => events.push('upstream') },
  };
  registry.get('neryth-staging-ai').add(pair);
  assert.equal(destroyRouteConnections(registry, 'neryth-staging-ai'), 1);
  assert.deepEqual(events, ['client', 'upstream']);
  assert.equal(registry.get('neryth-staging-ai').size, 0);
  assert.equal(registry.get('neryth-staging-storage').size, 0);
});

test('fault-proxy image producer pins arm64 base, platform and in-image source attestation', () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'neryth-fault-proxy-test-'));
  fs.chmodSync(root, 0o700);
  const docker = path.join(root, 'docker');
  const dockerfile = path.join(root, 'Dockerfile');
  const source = path.join(root, 'fault-proxy.cjs');
  const output = path.join(root, 'fault-proxy-image.json');
  const sourceBytes = Buffer.from('#!/usr/bin/env node\nprocess.exitCode = 0;\n');
  const dockerfileBytes = Buffer.from(`FROM ${ARM64_NODE_BASE}\nCOPY --chmod=0555 fault-proxy.cjs /opt/neryth/fault-proxy.cjs\n`);
  fs.writeFileSync(docker, '#!/bin/sh\nexit 1\n', { mode: 0o555 });
  fs.writeFileSync(source, sourceBytes, { mode: 0o555 });
  fs.writeFileSync(dockerfile, dockerfileBytes, { mode: 0o600 });
  const calls = [];
  const digest = `sha256:${'7'.repeat(64)}`;
  const args = {
    expectedSha: 'a'.repeat(40), docker, dockerSha256: sha256(fs.readFileSync(docker)),
    context: 'colima-neryth-staging', dockerfile,
    dockerfileSha256: sha256(dockerfileBytes), source, sourceSha256: sha256(sourceBytes), output,
  };
  const run = (_executable, command) => {
    calls.push(command);
    if (command.includes('{{.Id}}')) return { status: 0, stdout: `${digest}\n`, stderr: '' };
    if (command.some((value) => value.includes('{{.Os}}|{{.Architecture}}'))) return {
      status: 0,
      stdout: `linux|arm64|10001:10001|["node","/opt/neryth/fault-proxy.cjs"]|\nNERYTH_FAULT_PROXY_SOURCE_SHA256=${args.sourceSha256}\n`,
      stderr: '',
    };
    if (command.includes('container') && command.includes('run')) return { status: 0, stdout: 'PASS', stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
  assert.equal(produce(args, { run }).digest, digest);
  const build = calls.find((command) => command.includes('build'));
  assert.deepEqual(build.slice(build.indexOf('build'), build.indexOf('build') + 3),
    ['build', '--platform', 'linux/arm64']);
  assert.ok(calls.some((command) => command.includes('run')
    && command.includes('--platform') && command.includes('linux/arm64')));
  const manifest = JSON.parse(fs.readFileSync(output, 'utf8'));
  assert.equal(manifest.baseImageDigest, ARM64_NODE_BASE.split('@')[1]);
  assert.equal(manifest.platform, 'linux/arm64');

  const hostile = Buffer.from('FROM node:22.13.0-alpine\n');
  fs.writeFileSync(dockerfile, hostile, { mode: 0o600 });
  assert.throws(() => produce({
    ...args, dockerfileSha256: sha256(hostile), output: path.join(root, 'hostile.json'),
  }, { run }), /not pinned to the reviewed linux\/arm64 manifest/);
});
