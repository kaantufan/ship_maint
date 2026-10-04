'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { isPublicAddress, resolveAllowedHost } = require('./ai-eval-egress-proxy.cjs');

test('rejects private, loopback, link-local, documentation and mapped addresses', () => {
  for (const address of [
    '0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.1.1',
    '172.16.0.1', '192.0.2.1', '192.168.1.1', '198.18.0.1',
    '198.51.100.1', '203.0.113.1', '224.0.0.1', '::', '::1', 'fc00::1',
    'fd00::1', 'fe80::1', 'ff02::1', '100::1', '64:ff9b:1::1',
    '192.31.196.1', '192.52.193.1', '192.88.99.1', '192.175.48.1',
    '2001:db8::1', '2001:0::1', '2001:1ff:ffff::1', '2002::1',
    '2620:4f:8000::1', '3fff::1', '3fff:fff:ffff::1', '5f00::1',
    '::ffff:8.8.8.8',
  ]) assert.equal(isPublicAddress(address), false, address);
  assert.equal(isPublicAddress('8.8.8.8'), true);
  assert.equal(isPublicAddress('2606:4700:4700::1111'), true);
});

test('fails closed when any DNS answer is non-public', async () => {
  await assert.rejects(resolveAllowedHost(async (host, options) => {
    assert.equal(host, 'api.openai.com');
    assert.deepEqual(options, { all: true, verbatim: true });
    return [
      { address: '8.8.8.8', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ];
  }), /non-public/u);
});

test('binds one DNS answer and does not perform a second rebindable lookup', async () => {
  let calls = 0;
  const result = await resolveAllowedHost(async () => {
    calls += 1;
    return calls === 1
      ? [{ address: '8.8.8.8', family: 4 }]
      : [{ address: '127.0.0.1', family: 4 }];
  });
  assert.deepEqual(result, { address: '8.8.8.8', family: 4 });
  assert.equal(calls, 1);
});
