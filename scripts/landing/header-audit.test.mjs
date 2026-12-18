import assert from 'node:assert/strict';
import test from 'node:test';
import { auditLandingHeaders, inspectLandingHeaders } from './header-audit.mjs';

const secureHeaders = new globalThis.Headers({
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; frame-src 'self'; form-action 'none'; manifest-src 'self'",
  'x-frame-options': 'SAMEORIGIN',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'accelerometer=(), autoplay=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()',
});

test('header audit accepts the strict landing security contract', () => {
  assert.deepEqual(inspectLandingHeaders(secureHeaders), []);
});

test('header audit reports missing CSP and browser capability boundaries', () => {
  const findings = inspectLandingHeaders(new globalThis.Headers({
    'content-security-policy': "script-src 'self'; base-uri 'self'; img-src 'self' data:",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'unsafe-url',
  }));
  assert.ok(findings.some(({ detail }) => /base-uri/.test(detail)));
  assert.ok(findings.some(({ detail }) => /frame-ancestors/.test(detail)));
  assert.ok(findings.some(({ detail }) => /geolocation/.test(detail)));
  assert.ok(findings.some(({ header }) => header === 'referrer-policy'));
});

test('header audit rejects duplicate directives and script-src override directives', () => {
  const duplicate = new globalThis.Headers(secureHeaders);
  duplicate.set(
    'content-security-policy',
    "default-src 'none'; script-src * 'unsafe-inline'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; object-src *; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; frame-src 'self'; form-action 'none'; manifest-src 'self'",
  );
  const duplicateFindings = inspectLandingHeaders(duplicate);
  assert.ok(duplicateFindings.some(({ detail }) => /script-src must be declared exactly once/.test(detail)));
  assert.ok(duplicateFindings.some(({ detail }) => /object-src must be declared exactly once/.test(detail)));

  const overrides = new globalThis.Headers(secureHeaders);
  overrides.set('content-security-policy', `${secureHeaders.get('content-security-policy')}; script-src-elem * 'unsafe-inline'; script-src-attr * 'unsafe-inline'`);
  const overrideFindings = inspectLandingHeaders(overrides);
  assert.ok(overrideFindings.some(({ detail }) => /unsupported directive script-src-elem/.test(detail)));
  assert.ok(overrideFindings.some(({ detail }) => /unsupported directive script-src-attr/.test(detail)));
});

test('header audit requires one exact deny declaration per permission', () => {
  for (const cameraPolicy of ['camera=*, camera=()', 'camera=(), camera=*']) {
    const headers = new globalThis.Headers(secureHeaders);
    headers.set(
      'permissions-policy',
      `accelerometer=(), autoplay=(), ${cameraPolicy}, display-capture=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()`,
    );
    assert.ok(inspectLandingHeaders(headers).some(({ header, detail }) => header === 'permissions-policy' && /camera/.test(detail)));
  }
});

test('header audit is read-only and refuses unsafe remote protocols', async () => {
  await assert.rejects(() => auditLandingHeaders('http://example.com/'), /requires HTTPS/);
  await assert.rejects(() => auditLandingHeaders('https://user:pass@example.com/'), /credentials/);
  let options;
  const result = await auditLandingHeaders('https://neryth.com/test#ignored', {
    fetchImpl: async (_url, received) => {
      options = received;
      return new globalThis.Response('', { status: 200, headers: secureHeaders });
    },
  });
  assert.equal(options.method, 'GET');
  assert.equal(options.redirect, 'manual');
  assert.equal(result.result, 'PASS');
  assert.equal(result.target, 'https://neryth.com/test');
});

test('header audit follows only same-origin redirects and audits the final 2xx response', async () => {
  const calls = [];
  const result = await auditLandingHeaders('https://neryth.com/start', {
    fetchImpl: async (url, options) => {
      calls.push({ url: url.toString(), options });
      if (calls.length === 1) return new globalThis.Response('', { status: 302, headers: { location: '/tr/' } });
      return new globalThis.Response('', { status: 200, headers: secureHeaders });
    },
  });
  assert.equal(result.result, 'PASS');
  assert.equal(result.status, 200);
  assert.equal(result.finalTarget, 'https://neryth.com/tr/');
  assert.deepEqual(calls.map(({ url }) => url), ['https://neryth.com/start', 'https://neryth.com/tr/']);
  assert.ok(calls.every(({ options }) => options.redirect === 'manual' && options.method === 'GET'));
});

test('header audit rejects a cross-origin redirect without requesting its target', async () => {
  let requests = 0;
  const result = await auditLandingHeaders('https://neryth.com/start', {
    fetchImpl: async () => {
      requests += 1;
      return new globalThis.Response('', { status: 302, headers: { ...Object.fromEntries(secureHeaders.entries()), location: 'https://evil.example/' } });
    },
  });
  assert.equal(requests, 1);
  assert.equal(result.result, 'HOLD');
  assert.equal(result.status, 302);
  assert.ok(result.findings.some(({ detail }) => /cross-origin redirect.*evil\.example/i.test(detail)));
});

test('header audit records a network failure as a release HOLD report', async () => {
  const result = await auditLandingHeaders('https://neryth.com/', {
    fetchImpl: async () => { throw new TypeError('network unavailable'); },
  });
  assert.equal(result.result, 'HOLD');
  assert.equal(result.status, null);
  assert.match(result.findings[0].detail, /network unavailable/);
});

test('header audit allows framing only by the same origin', () => {
  for (const [from, to, pattern] of [
    ["frame-ancestors 'self'", "frame-ancestors 'none'", /frame-ancestors must be exactly 'self'/],
    ["frame-ancestors 'self'", "frame-ancestors *", /frame-ancestors must be exactly 'self'/],
    ["frame-src 'self'", "frame-src https://evil.example", /frame-src must be exactly 'self'/],
  ]) {
    const headers = new globalThis.Headers(secureHeaders);
    headers.set('content-security-policy', secureHeaders.get('content-security-policy').replace(from, to));
    assert.ok(inspectLandingHeaders(headers).some(({ detail }) => pattern.test(detail)), to);
  }
});

test('header audit requires X-Frame-Options SAMEORIGIN, not DENY and not missing', () => {
  for (const value of ['DENY', undefined]) {
    const headers = new globalThis.Headers(secureHeaders);
    if (value) headers.set('x-frame-options', value); else headers.delete('x-frame-options');
    assert.ok(inspectLandingHeaders(headers).some(({ header }) => header === 'x-frame-options'), String(value));
  }
});
