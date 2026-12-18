import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED_PERMISSIONS = Object.freeze([
  'accelerometer', 'autoplay', 'camera', 'display-capture', 'geolocation',
  'gyroscope', 'magnetometer', 'microphone', 'payment', 'usb',
]);
const STRICT_REFERRER_POLICIES = new Set(['no-referrer', 'same-origin', 'strict-origin', 'strict-origin-when-cross-origin']);
const REQUIRED_CSP = Object.freeze(new Map([
  ['default-src', ["'none'"]],
  ['script-src', ["'self'"]],
  ['style-src', ["'self'"]],
  ['img-src', ["'self'"]],
  ['font-src', ["'self'"]],
  ['connect-src', ["'self'"]],
  ['object-src', ["'none'"]],
  ['base-uri', ["'none'"]],
  ['frame-ancestors', ["'self'"]],
  ['frame-src', ["'self'"]],
  ['form-action', ["'none'"]],
  ['manifest-src', ["'self'"]],
]));

function parseCsp(value) {
  const directives = new Map();
  const duplicates = new Set();
  for (const directive of String(value ?? '').split(';').map((part) => part.trim()).filter(Boolean)) {
    const [name, ...tokens] = directive.split(/\s+/);
    const normalizedName = name.toLowerCase();
    if (directives.has(normalizedName)) duplicates.add(normalizedName);
    else directives.set(normalizedName, tokens);
  }
  return Object.freeze({ directives, duplicates });
}

function exactDirective(csp, name, tokens) {
  const actual = csp.directives.get(name) ?? [];
  return actual.length === tokens.length && tokens.every((token) => actual.includes(token));
}

function parsePermissionsPolicy(value) {
  const declarations = new Map();
  const malformed = [];
  for (const raw of String(value ?? '').split(',').map((part) => part.trim()).filter(Boolean)) {
    const match = raw.match(/^([a-z0-9-]+)\s*=\s*(\([^)]*\)|\*)$/i);
    if (!match) {
      malformed.push(raw);
      continue;
    }
    const feature = match[1].toLowerCase();
    const values = declarations.get(feature) ?? [];
    values.push(match[2].replace(/\s+/g, ''));
    declarations.set(feature, values);
  }
  return Object.freeze({ declarations, malformed });
}

function validateAuditUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Invalid landing audit URL: ${value}`);
  }
  if (url.username || url.password) throw new Error('Landing header audit URL must not contain credentials');
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '::1';
  if ((!local && url.protocol !== 'https:') || (local && !['http:', 'https:'].includes(url.protocol))) {
    throw new Error('Landing header audit requires HTTPS except for localhost');
  }
  url.hash = '';
  return url;
}

export function inspectLandingHeaders(headers) {
  const findings = [];
  const cspValue = headers.get('content-security-policy') ?? '';
  const csp = parseCsp(cspValue);
  if (cspValue.includes(',')) findings.push({ severity: 'high', header: 'content-security-policy', detail: 'multiple CSP policies are forbidden' });
  for (const directive of csp.duplicates) {
    findings.push({ severity: 'high', header: 'content-security-policy', detail: `${directive} must be declared exactly once` });
  }
  for (const name of csp.directives.keys()) {
    if (!REQUIRED_CSP.has(name)) findings.push({ severity: 'high', header: 'content-security-policy', detail: `unsupported directive ${name}` });
  }
  for (const [name, tokens] of REQUIRED_CSP) {
    if (!exactDirective(csp, name, tokens)) findings.push({ severity: 'high', header: 'content-security-policy', detail: `${name} must be exactly ${tokens.join(' ')}` });
  }
  // the opening experience frames its own screen document; nothing else may frame the site
  if (headers.get('x-frame-options')?.toUpperCase() !== 'SAMEORIGIN') findings.push({ severity: 'high', header: 'x-frame-options', detail: 'SAMEORIGIN is required' });
  if (headers.get('x-content-type-options')?.toLowerCase() !== 'nosniff') findings.push({ severity: 'medium', header: 'x-content-type-options', detail: 'nosniff is required' });
  const referrerPolicy = headers.get('referrer-policy')?.toLowerCase() ?? '';
  if (!STRICT_REFERRER_POLICIES.has(referrerPolicy)) findings.push({ severity: 'medium', header: 'referrer-policy', detail: 'a strict referrer policy is required' });
  const permissions = parsePermissionsPolicy(headers.get('permissions-policy')?.toLowerCase() ?? '');
  for (const declaration of permissions.malformed) {
    findings.push({ severity: 'medium', header: 'permissions-policy', detail: `malformed declaration: ${declaration}` });
  }
  for (const [feature, values] of permissions.declarations) {
    if (values.length !== 1) findings.push({ severity: 'medium', header: 'permissions-policy', detail: `${feature} must be declared exactly once` });
    if (values.some((value) => value !== '()')) findings.push({ severity: 'medium', header: 'permissions-policy', detail: `${feature} must deny every origin with ()` });
  }
  for (const feature of REQUIRED_PERMISSIONS) {
    const declarations = permissions.declarations.get(feature) ?? [];
    if (declarations.length !== 1 || declarations[0] !== '()') {
      findings.push({ severity: 'medium', header: 'permissions-policy', detail: `${feature}=() is required` });
    }
  }
  return Object.freeze(findings.map((finding) => Object.freeze(finding)));
}

export async function auditLandingHeaders(target, { timeoutMs = 20_000, fetchImpl = globalThis.fetch } = {}) {
  const url = validateAuditUrl(target);
  const controller = new globalThis.AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  let currentUrl = url;
  let redirectFinding;
  try {
    for (let redirectCount = 0; redirectCount <= 5; redirectCount += 1) {
      response = await fetchImpl(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'user-agent': 'Neryth-Landing-Header-Audit/1.0' },
      });
      if (response.status < 300 || response.status >= 400) break;
      const location = response.headers.get('location');
      if (!location) {
        redirectFinding = { severity: 'high', header: 'location', detail: `HTTP ${response.status} redirect has no Location header` };
        break;
      }
      let nextUrl;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        redirectFinding = { severity: 'high', header: 'location', detail: `HTTP ${response.status} has an invalid redirect target` };
        break;
      }
      if (nextUrl.origin !== url.origin || nextUrl.username || nextUrl.password) {
        redirectFinding = { severity: 'high', header: 'location', detail: `cross-origin redirect is forbidden: ${nextUrl.origin}` };
        break;
      }
      if (redirectCount === 5) {
        redirectFinding = { severity: 'high', header: 'location', detail: 'more than five redirects are forbidden' };
        break;
      }
      await response.body?.cancel?.();
      currentUrl = nextUrl;
    }
  } catch (error) {
    const detail = error?.name === 'AbortError'
      ? `request timed out after ${timeoutMs}ms`
      : `request failed: ${error?.message ?? String(error)}`;
    return Object.freeze({
      auditedAt: new Date().toISOString(),
      target: url.toString(),
      finalTarget: currentUrl.toString(),
      status: null,
      result: 'HOLD',
      findings: Object.freeze([Object.freeze({ severity: 'high', header: 'network', detail })]),
      headers: Object.freeze({}),
    });
  } finally {
    clearTimeout(timer);
  }
  await response.body?.cancel?.();
  const findings = inspectLandingHeaders(response.headers);
  const statusFinding = response.status >= 200 && response.status < 300
    ? []
    : [{ severity: 'high', header: 'status', detail: `unexpected HTTP status ${response.status}` }];
  const combined = Object.freeze([...(redirectFinding ? [redirectFinding] : []), ...statusFinding, ...findings].map((finding) => Object.freeze(finding)));
  return Object.freeze({
    auditedAt: new Date().toISOString(),
    target: url.toString(),
    finalTarget: currentUrl.toString(),
    status: response.status,
    result: combined.length === 0 ? 'PASS' : 'HOLD',
    findings: combined,
    headers: Object.freeze(Object.fromEntries([...response.headers.entries()].sort(([left], [right]) => left.localeCompare(right)))),
  });
}

function parseCli() {
  const target = process.argv[2];
  if (!target || target.startsWith('--')) throw new Error('Usage: node scripts/landing/header-audit.mjs <url> [--report <path>]');
  const reportIndex = process.argv.indexOf('--report');
  return { target, report: reportIndex === -1 ? null : process.argv[reportIndex + 1] };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { target, report } = parseCli();
  const result = await auditLandingHeaders(target);
  if (report) {
    const reportPath = path.resolve(report);
    await mkdir(path.dirname(reportPath), { recursive: true });
    await writeFile(reportPath, `${JSON.stringify(result, null, 2)}\n`);
  }
  console.log(`Landing header audit: ${result.result} (${result.target}, HTTP ${result.status ?? 'unavailable'}, ${result.findings.length} findings)`);
  for (const finding of result.findings) console.log(`- ${finding.severity.toUpperCase()} ${finding.header}: ${finding.detail}`);
  if (result.result !== 'PASS') process.exitCode = 1;
}
