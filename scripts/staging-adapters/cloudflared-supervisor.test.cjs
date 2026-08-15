'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');

const {
  ARGUMENTS,
  observeChild,
  parseArguments,
  terminateChild,
  waitForReadiness,
} = require('./cloudflared-supervisor.cjs');

function childProcess(pid = 4242) {
  const child = new EventEmitter();
  child.pid = pid;
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => false;
  return child;
}

test('cloudflared supervisor accepts only its exact fixed argument vector', () => {
  const values = [
    '20260815T120000Z-test', 'a'.repeat(40), 'b'.repeat(64), 'c'.repeat(64),
    '/private/var/tmp/neryth-staging/manifest.json',
    '/private/var/tmp/neryth-staging/journal.json', 'd'.repeat(64),
  ];
  const argv = ARGUMENTS.flatMap((name, index) => [name, values[index]]);
  assert.deepEqual(Object.values(parseArguments(argv)), values);
  assert.throws(() => parseArguments([...argv, '--endpoint', 'https://evil.invalid']),
    /exact fixed argument vector/);
});

test('cloudflared readiness requires both a live HA connection and exact public health', async () => {
  const child = childProcess();
  const context = { executionConfig: { cloudflaredConnector: {
    metricsPort: 22080, hostname: 'neryth-staging-test.example.com',
  } } };
  const urls = [];
  const readiness = await waitForReadiness(context, child, {
    request: async (url) => {
      urls.push(url);
      if (url.includes('/metrics')) return {
        status: 200, bytes: Buffer.from('cloudflared_tunnel_ha_connections{conn_index="0"} 1\n'),
      };
      return { status: 200, bytes: Buffer.from('{"status":"alive"}\n') };
    },
    sleep: async () => {},
  });
  assert.deepEqual(urls, [
    'http://127.0.0.1:22080/metrics',
    'https://neryth-staging-test.example.com/api/health/live',
  ]);
  assert.match(readiness.metricsSha256, /^[0-9a-f]{64}$/);
  assert.match(readiness.publicHealthSha256, /^[0-9a-f]{64}$/);
});

test('cloudflared termination escalates TERM-ignoring child to bounded SIGKILL', async () => {
  const child = childProcess();
  const signals = [];
  child.kill = (signal) => {
    signals.push(signal);
    if (signal === 'SIGKILL') {
      child.signalCode = 'SIGKILL';
      child.emit('exit', null, 'SIGKILL');
    }
    return true;
  };
  const terminal = observeChild(child);
  const result = await terminateChild(child, terminal, {
    sleep: async () => {}, terminationGraceMilliseconds: 1,
  });
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
  assert.equal(result.escalated, true);
  assert.deepEqual(result.terminal, { status: null, signal: 'SIGKILL' });
});

test('cloudflared termination fails closed on signal failure or child identity drift', async () => {
  const failed = childProcess(5001);
  failed.kill = () => false;
  await assert.rejects(() => terminateChild(failed, observeChild(failed), {
    sleep: async () => {}, terminationGraceMilliseconds: 1,
  }), /SIGTERM delivery failed/);

  const drifted = childProcess(5002);
  drifted.kill = () => true;
  let sleeps = 0;
  await assert.rejects(() => terminateChild(drifted, observeChild(drifted), {
    sleep: async () => { sleeps += 1; if (sleeps === 1) drifted.pid = 6002; },
    terminationGraceMilliseconds: 1,
  }), /identity changed before SIGKILL/);
});
