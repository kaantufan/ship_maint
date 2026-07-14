import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED_PERMISSIONS = Object.freeze([
  'accelerometer', 'autoplay', 'camera', 'display-capture', 'geolocation',
  'gyroscope', 'magnetometer', 'microphone', 'payment', 'usb',
]);
const STRICT_REFERRER_POLICIES = new Set(['no-referrer', 'same-origin', 'strict-origin', 'strict-origin-when-cross-origin']);

function parseCsp(value) {
  return new Map(String(value ?? '').split(';').map((directive) => directive.trim()).filter(Boolean).map((directive) => {
    const [name, ...tokens] = directive.split(/\s+/);
    return [name.toLowerCase(), tokens];
  }));
}

function exactDirective(csp, name, tokens) {
  const actual = csp.get(name) ?? [];
  return actual.length === tokens.length && tokens.every((token) => actual.includes(token));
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
  for (const [name, tokens] of [
    ['script-src', ["'self'"]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'none'"]],
    ['frame-ancestors', ["'none'"]],
    ['img-src', ["'self'"]],
    ['font-src', ["'self'"]],
  ]) {
    if (!exactDirective(csp, name, tokens)) findings.push({ severity: 'high', header: 'content-security-policy', detail: `${name} must be exactly ${tokens.join(' ')}` });
  }
  if (headers.get('x-content-type-options')?.toLowerCase() !== 'nosniff') findings.push({ severity: 'medium', header: 'x-content-type-options', detail: 'nosniff is required' });
  const referrerPolicy = headers.get('referrer-policy')?.toLowerCase() ?? '';
  if (!STRICT_REFERRER_POLICIES.has(referrerPolicy)) findings.push({ severity: 'medium', header: 'referrer-policy', detail: 'a strict referrer policy is required' });
  const permissions = headers.get('permissions-policy')?.toLowerCase() ?? '';
  for (const feature of REQUIRED_PERMISSIONS) {
    if (!new RegExp(`(?:^|[,\\s])${feature.replace('-', '\\-')}=\\(\\)(?:$|[,\\s])`).test(permissions)) {
      findings.push({ severity: 'medium', header: 'permissions-policy', detail: `${feature}=() is required` });
    }
  }
  return Object.freeze(findings.map((finding) => Object.freeze(finding)));
}

export async function auditLandingHeaders(target, { timeoutMs = 20_000, fetchImpl = globalThis.fetch } = {}) {
  const url = validateAuditUrl(target);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: { 'user-agent': 'Neryth-Landing-Header-Audit/1.0' },
    });
  } catch (error) {
    const detail = error?.name === 'AbortError'
      ? `request timed out after ${timeoutMs}ms`
      : `request failed: ${error?.message ?? String(error)}`;
    return Object.freeze({
      auditedAt: new Date().toISOString(),
      target: url.toString(),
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
  const statusFinding = response.status >= 200 && response.status < 400
    ? []
    : [{ severity: 'high', header: 'status', detail: `unexpected HTTP status ${response.status}` }];
  const combined = Object.freeze([...statusFinding, ...findings].map((finding) => Object.freeze(finding)));
  return Object.freeze({
    auditedAt: new Date().toISOString(),
    target: url.toString(),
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
