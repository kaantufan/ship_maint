import assert from 'node:assert/strict';
import test from 'node:test';
import { auditLandingHeaders, inspectLandingHeaders } from './header-audit.mjs';

const secureHeaders = new Headers({
  'content-security-policy': "default-src 'none'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; img-src 'self'; font-src 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'accelerometer=(), autoplay=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()',
});

test('header audit accepts the strict landing security contract', () => {
  assert.deepEqual(inspectLandingHeaders(secureHeaders), []);
});

test('header audit reports missing CSP and browser capability boundaries', () => {
  const findings = inspectLandingHeaders(new Headers({
    'content-security-policy': "script-src 'self'; base-uri 'self'; img-src 'self' data:",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'unsafe-url',
  }));
  assert.ok(findings.some(({ detail }) => /base-uri/.test(detail)));
  assert.ok(findings.some(({ detail }) => /frame-ancestors/.test(detail)));
  assert.ok(findings.some(({ detail }) => /geolocation/.test(detail)));
  assert.ok(findings.some(({ header }) => header === 'referrer-policy'));
});

test('header audit is read-only, refuses unsafe remote protocols, and does not follow redirects', async () => {
  await assert.rejects(() => auditLandingHeaders('http://example.com/'), /requires HTTPS/);
  await assert.rejects(() => auditLandingHeaders('https://user:pass@example.com/'), /credentials/);
  let options;
  const result = await auditLandingHeaders('https://neryth.com/test#ignored', {
    fetchImpl: async (_url, received) => {
      options = received;
      return new Response('', { status: 200, headers: secureHeaders });
    },
  });
  assert.equal(options.method, 'GET');
  assert.equal(options.redirect, 'manual');
  assert.equal(result.result, 'PASS');
  assert.equal(result.target, 'https://neryth.com/test');
});

test('header audit records a network failure as a release HOLD report', async () => {
  const result = await auditLandingHeaders('https://neryth.com/', {
    fetchImpl: async () => { throw new TypeError('network unavailable'); },
  });
  assert.equal(result.result, 'HOLD');
  assert.equal(result.status, null);
  assert.match(result.findings[0].detail, /network unavailable/);
});
