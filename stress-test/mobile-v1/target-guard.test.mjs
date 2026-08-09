#!/usr/bin/env node

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DNS_RECEIPT_REQUIREMENTS,
  assertNotProductionTarget,
  normalizeIpLiteral,
  parseCanonicalOrigin,
  validateDnsResolutionReceipt,
} from './target-guard.mjs';

const reviewedAt = '2026-08-09T12:00:00.000Z';
const expiresAt = '2026-08-09T13:00:00.000Z';
const now = Date.parse('2026-08-09T12:30:00.000Z');

function receipt(overrides = {}) {
  return {
    schemaVersion: 1,
    decision: 'APPROVED_SYNTHETIC_NON_PRODUCTION_TARGET',
    owner: 'mobile-load-security-owner',
    reviewedAt,
    expiresAt,
    targetOrigin: 'https://load.synthetic.invalid',
    hostname: 'load.synthetic.invalid',
    cnameChain: ['load.synthetic.invalid', 'isolated-lb.synthetic.invalid'],
    resolvedAddresses: ['192.0.2.44', '2001:db8::44'],
    reviewedRequirements: [...DNS_RECEIPT_REQUIREMENTS],
    ...overrides,
  };
}

test('terminal DNS root dots canonicalize before production denial and approval comparison', () => {
  const production = parseCanonicalOrigin('https://neryth.com.');
  assert.equal(production.origin, 'https://neryth.com');
  assert.throws(() => assertNotProductionTarget(production), /known production DNS target/u);
  assert.equal(
    parseCanonicalOrigin('https://load.synthetic.invalid.').origin,
    parseCanonicalOrigin('https://load.synthetic.invalid').origin,
  );
  assert.equal(parseCanonicalOrigin('https://abc.def').hostname, 'abc.def');
  assert.throws(() => parseCanonicalOrigin('https://load.synthetic.invalid..'), /at most one terminal root dot/u);
});

test('alternate IPv4 spellings normalize to the production address and fail closed', () => {
  for (const value of ['86.105.4.3', '0126.0151.004.003', '0x56.0x69.0x4.0x3', '1449722883']) {
    const target = parseCanonicalOrigin(`https://${value}`);
    assert.equal(target.hostname, '86.105.4.3');
    assert.throws(() => assertNotProductionTarget(target), /known production IP target/u);
  }
  assert.throws(() => parseCanonicalOrigin('https://086.105.004.003'), /ambiguous or invalid IPv4 literal/u);
});

test('IPv6 forms are canonicalized and IPv4-mapped production addresses are denied', () => {
  assert.equal(normalizeIpLiteral('0:0:0:0:0:0:0:1').address, '::1');
  assert.equal(parseCanonicalOrigin('https://[0:0:0:0:0:0:0:1]').origin, 'https://[::1]');
  const mapped = parseCanonicalOrigin('https://[::ffff:86.105.4.3]');
  assert.throws(() => assertNotProductionTarget(mapped), /known production IP target/u);
  assert.throws(() => parseCanonicalOrigin('https://[2001:::1]'), /invalid IPv6 literal/u);
});

test('external DNS receipt is exact, short-lived, canonical, and denies production-equivalent resolution', () => {
  const target = parseCanonicalOrigin('https://load.synthetic.invalid');
  assert.deepEqual(validateDnsResolutionReceipt(receipt(), target, now), { addresses: 2, cnameDepth: 2 });
  assert.throws(
    () => validateDnsResolutionReceipt(receipt({ resolvedAddresses: ['86.105.4.3'] }), target, now),
    /known production IP address/u,
  );
  assert.throws(
    () => validateDnsResolutionReceipt(receipt({ cnameChain: ['load.synthetic.invalid', 'neryth.com.'] }), target, now),
    /must be canonical|known production DNS name/u,
  );
  assert.throws(
    () => validateDnsResolutionReceipt(receipt({ resolvedAddresses: ['0126.0151.004.003'] }), target, now),
    /addresses must use canonical textual IP form/u,
  );
  assert.throws(() => validateDnsResolutionReceipt(receipt(), target, Date.parse(expiresAt)), /not currently valid/u);
});
