#!/usr/bin/env node
// Secret-safe commissioning for identity, account lifecycle, and transactional
// email. Credentials/tokens are accepted only through environment variables.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

const argv = process.argv.slice(2);
let mode = 'fixtures';
let phase = 'provision';
let outputPath = '';
for (let index = 0; index < argv.length; index += 1) {
  const argument = argv[index];
  if (argument === '--mode') mode = argv[++index] ?? '';
  else if (argument === '--phase') phase = argv[++index] ?? '';
  else if (argument === '--output') outputPath = argv[++index] ?? '';
  else if (argument === '--help') {
    console.log('Usage: commission-identity-email.mjs --mode fixtures|live [--phase provision|activate|reset] [--output PATH]');
    process.exit(0);
  } else throw new Error(`Unknown argument: ${argument}`);
}
if (!['fixtures', 'live'].includes(mode)) throw new Error('Mode must be fixtures or live.');
if (!['provision', 'activate', 'reset'].includes(phase)) throw new Error('Phase must be provision, activate, or reset.');

const projectRoot = resolve(dirname(new URL(import.meta.url).pathname), '..');
const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: projectRoot, encoding: 'utf8' }).trim();
if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Commissioning requires an exact Git SHA.');

const secretNames = [
  'COMMISSION_ADMIN_PASSWORD', 'COMMISSION_MEMBER_INITIAL_PASSWORD',
  'COMMISSION_MEMBER_CHANGED_PASSWORD', 'COMMISSION_MEMBER_RESET_PASSWORD',
  'COMMISSION_INVITATION_TOKEN', 'COMMISSION_RESET_TOKEN', 'COMMISSION_TURNSTILE_TOKEN',
];
const secretValues = secretNames.map((name) => process.env[name]).filter(Boolean);
const events = [];
const domains = new Set();

function hash(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function emailDomain(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) return null;
  return normalized.slice(normalized.lastIndexOf('@') + 1);
}

function addDomain(value) {
  const domain = emailDomain(value);
  if (domain) domains.add(domain);
}

function statusCode(body) {
  return body?.error?.code ?? body?.code ?? null;
}

function record(name, status, httpStatus, startedAt, code = null) {
  const durationMs = Date.now() - startedAt;
  events.push({
    name,
    status,
    http_status: httpStatus,
    error_code: code,
    duration_ms: durationMs,
    event_hash: hash(`${sha}:${phase}:${name}:${status}:${httpStatus}:${code ?? ''}:${durationMs}`),
  });
}

function requireEnvironment(names) {
  const missing = names.filter((name) => !process.env[name]);
  if (missing.length > 0) throw new Error(`Missing required commissioning environment: ${missing.join(', ')}`);
}

function manualAssertion(name) {
  const value = (process.env[name] ?? 'pending').toLowerCase();
  if (!['pass', 'fail', 'pending', 'not-applicable'].includes(value)) {
    throw new Error(`${name} must be pass, fail, pending, or not-applicable.`);
  }
  return value;
}

const manualAssertions = {
  inbox: manualAssertion('COMMISSION_INBOX_ASSERTION'),
  spam_folder: manualAssertion('COMMISSION_SPAM_ASSERTION'),
  spf: manualAssertion('COMMISSION_SPF_ASSERTION'),
  dkim: manualAssertion('COMMISSION_DKIM_ASSERTION'),
  dmarc: manualAssertion('COMMISSION_DMARC_ASSERTION'),
  sendgrid_feedback: manualAssertion('COMMISSION_SENDGRID_FEEDBACK_ASSERTION'),
};
const requireManualAssertions = process.env.COMMISSION_REQUIRE_MANUAL_ASSERTIONS === 'true';
const manualAssertionsPass = Object.values(manualAssertions).every((value) => value === 'pass');

let turnstileTokens = [];

function loadTurnstileTokens() {
  if (process.env.COMMISSION_TURNSTILE_TOKEN) {
    throw new Error('Live commissioning refuses the reusable COMMISSION_TURNSTILE_TOKEN; use COMMISSION_TURNSTILE_TOKENS_FILE.');
  }
  const tokenFile = process.env.COMMISSION_TURNSTILE_TOKENS_FILE ?? '';
  if (!isAbsolute(tokenFile) || !existsSync(tokenFile)) {
    throw new Error('COMMISSION_TURNSTILE_TOKENS_FILE must be an existing absolute owner-only file.');
  }
  const metadata = lstatSync(tokenFile);
  if (
    metadata.isSymbolicLink()
    || !metadata.isFile()
    || (metadata.mode & 0o077) !== 0
    || (typeof process.getuid === 'function' && metadata.uid !== process.getuid())
    || metadata.size > 64 * 1024
  ) {
    throw new Error('COMMISSION_TURNSTILE_TOKENS_FILE must be an owner-owned regular owner-only file no larger than 64 KiB.');
  }
  const tokens = readFileSync(tokenFile, 'utf8').split(/\r?\n/).filter(Boolean);
  if (
    tokens.length === 0
    || new Set(tokens).size !== tokens.length
    || tokens.some((token) => token.length < 20 || token.length > 4096 || /\s/.test(token))
  ) {
    throw new Error('Turnstile token file must contain unique single-use tokens, one per non-empty line.');
  }
  secretValues.push(...tokens);
  turnstileTokens = tokens;
}

function nextTurnstileToken() {
  const token = turnstileTokens.shift();
  if (!token) throw new Error('A fresh single-use Turnstile token is required for every login attempt.');
  return token;
}

let baseUrl = '';
let csrfCookie = '';
let csrfToken = '';

function captureCsrf(headers) {
  const raw = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : [headers.get('set-cookie')].filter(Boolean);
  for (const entry of raw) {
    const match = entry.match(/(?:^|,\s*)csrf-token=([^;\s,]+)/);
    if (match) {
      csrfToken = match[1];
      csrfCookie = `csrf-token=${csrfToken}`;
    }
  }
}

async function request(name, path, {
  method = 'POST', body, token, expectedStatus, expectedCode, minDurationMs = 0,
} = {}) {
  const startedAt = Date.now();
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  if (csrfToken && !['GET', 'HEAD'].includes(method)) {
    headers.cookie = csrfCookie;
    headers['x-csrf-token'] = csrfToken;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  let response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  captureCsrf(response.headers);
  let payload = null;
  try { payload = await response.json(); } catch { /* status remains authoritative */ }
  const code = statusCode(payload);
  const durationMs = Date.now() - startedAt;
  const statusMatches = Array.isArray(expectedStatus)
    ? expectedStatus.includes(response.status)
    : response.status === expectedStatus;
  const codeMatches = expectedCode === undefined
    || (Array.isArray(expectedCode) ? expectedCode.includes(code) : code === expectedCode);
  if (!statusMatches || !codeMatches || durationMs < minDurationMs) {
    record(name, 'failed', response.status, startedAt, code);
    throw new Error(`${name} failed its status/code contract.`);
  }
  record(name, 'passed', response.status, startedAt, code);
  return payload;
}

async function login(identifier, password, expectedStatus = 200) {
  const payload = await request(`login_${expectedStatus}`, '/api/auth/login', {
    body: {
      identifier,
      password,
      organization: process.env.COMMISSION_ORGANIZATION,
      ...(mode === 'live' ? { turnstileToken: nextTurnstileToken() } : {}),
    },
    expectedStatus,
  });
  return payload?.data?.accessToken ?? null;
}

async function runProvision() {
  requireEnvironment([
    'COMMISSION_ADMIN_IDENTIFIER', 'COMMISSION_ADMIN_PASSWORD', 'COMMISSION_ORGANIZATION',
    'COMMISSION_MEMBER_NAME', 'COMMISSION_MEMBER_EMAIL', 'COMMISSION_MEMBER_ROLE',
  ]);
  const memberRankId = process.env.COMMISSION_MEMBER_RANK_ID ?? '';
  addDomain(process.env.COMMISSION_ADMIN_IDENTIFIER);
  addDomain(process.env.COMMISSION_MEMBER_EMAIL);
  const adminToken = await login(process.env.COMMISSION_ADMIN_IDENTIFIER, process.env.COMMISSION_ADMIN_PASSWORD);
  if (!adminToken) throw new Error('Admin login did not return an in-memory access token.');
  await request('registration_disabled', '/api/register', {
    body: { email: process.env.COMMISSION_MEMBER_EMAIL, password: 'NeverSubmitted1' },
    expectedStatus: 403,
    expectedCode: 'REGISTRATION_DISABLED',
  });
  await request('legacy_personnel_create_rejected', '/api/personnel', {
    token: adminToken,
    body: { name: process.env.COMMISSION_MEMBER_NAME, email: process.env.COMMISSION_MEMBER_EMAIL },
    expectedStatus: 400,
    expectedCode: 'FIELD_MOVED_TO_TENANT_ACCESS',
  });
  const created = await request('tenant_access_create', '/api/tenant-access', {
    token: adminToken,
    body: {
      name: process.env.COMMISSION_MEMBER_NAME,
      email: process.env.COMMISSION_MEMBER_EMAIL,
      accessRole: process.env.COMMISSION_MEMBER_ROLE,
      ...(memberRankId ? { operationalRankId: memberRankId } : {}),
      facilityIds: (process.env.COMMISSION_MEMBER_FACILITY_IDS ?? '').split(',').filter(Boolean),
      partIds: [],
    },
    expectedStatus: 201,
  });
  if (!created?.data?.id) throw new Error('Tenant access creation omitted its resource id.');
  await request('tenant_access_visible', `/api/tenant-access/${encodeURIComponent(created.data.id)}`, {
    method: 'GET', token: adminToken, expectedStatus: 200,
  });
  await request('forgot_password_unknown_non_enumerating', '/api/auth/forgot-password', {
    body: { email: `missing-${Date.now()}@${emailDomain(process.env.COMMISSION_MEMBER_EMAIL)}`, organization: process.env.COMMISSION_ORGANIZATION },
    expectedStatus: 200,
    minDurationMs: 780,
  });
}

async function runActivate() {
  requireEnvironment([
    'COMMISSION_MEMBER_EMAIL', 'COMMISSION_ORGANIZATION', 'COMMISSION_INVITATION_TOKEN',
    'COMMISSION_MEMBER_INITIAL_PASSWORD', 'COMMISSION_MEMBER_CHANGED_PASSWORD',
  ]);
  addDomain(process.env.COMMISSION_MEMBER_EMAIL);
  const verified = await request('email_verification', '/api/auth/verify-email', {
    body: { token: process.env.COMMISSION_INVITATION_TOKEN }, expectedStatus: 200,
  });
  const setupToken = verified?.setupToken ?? verified?.data?.setupToken;
  if (!setupToken) throw new Error('Email verification did not return an in-memory setup token.');
  await request('set_initial_password', '/api/auth/set-password', {
    body: { setupToken, password: process.env.COMMISSION_MEMBER_INITIAL_PASSWORD }, expectedStatus: 200,
  });
  await request('verification_replay_rejected', '/api/auth/verify-email', {
    body: { token: process.env.COMMISSION_INVITATION_TOKEN }, expectedStatus: 400,
  });
  const accessToken = await login(process.env.COMMISSION_MEMBER_EMAIL, process.env.COMMISSION_MEMBER_INITIAL_PASSWORD);
  if (!accessToken) throw new Error('Member login did not return an in-memory access token.');
  await request('wrong_current_password_rejected', '/api/auth/change-password', {
    token: accessToken,
    body: { currentPassword: 'DeliberatelyWrong9', newPassword: process.env.COMMISSION_MEMBER_CHANGED_PASSWORD },
    expectedStatus: 401,
    expectedCode: ['CURRENT_PASSWORD_INVALID', 'INVALID_CREDENTIALS'],
  });
  await request('password_reuse_rejected', '/api/auth/change-password', {
    token: accessToken,
    body: { currentPassword: process.env.COMMISSION_MEMBER_INITIAL_PASSWORD, newPassword: process.env.COMMISSION_MEMBER_INITIAL_PASSWORD },
    expectedStatus: 409,
    expectedCode: 'PASSWORD_REUSE_NOT_ALLOWED',
  });
  await request('password_changed', '/api/auth/change-password', {
    token: accessToken,
    body: { currentPassword: process.env.COMMISSION_MEMBER_INITIAL_PASSWORD, newPassword: process.env.COMMISSION_MEMBER_CHANGED_PASSWORD },
    expectedStatus: 200,
  });
  await login(process.env.COMMISSION_MEMBER_EMAIL, process.env.COMMISSION_MEMBER_INITIAL_PASSWORD, 401);
  await login(process.env.COMMISSION_MEMBER_EMAIL, process.env.COMMISSION_MEMBER_CHANGED_PASSWORD, 200);
  await request('forgot_password_dispatched', '/api/auth/forgot-password', {
    body: { email: process.env.COMMISSION_MEMBER_EMAIL, organization: process.env.COMMISSION_ORGANIZATION },
    expectedStatus: 200,
    minDurationMs: 780,
  });
}

async function runReset() {
  requireEnvironment([
    'COMMISSION_MEMBER_EMAIL', 'COMMISSION_ORGANIZATION', 'COMMISSION_RESET_TOKEN',
    'COMMISSION_MEMBER_CHANGED_PASSWORD', 'COMMISSION_MEMBER_RESET_PASSWORD',
  ]);
  addDomain(process.env.COMMISSION_MEMBER_EMAIL);
  await request('password_reset', '/api/auth/reset-password', {
    body: { token: process.env.COMMISSION_RESET_TOKEN, newPassword: process.env.COMMISSION_MEMBER_RESET_PASSWORD },
    expectedStatus: 200,
  });
  await request('reset_replay_rejected', '/api/auth/reset-password', {
    body: { token: process.env.COMMISSION_RESET_TOKEN, newPassword: process.env.COMMISSION_MEMBER_RESET_PASSWORD },
    expectedStatus: 400,
    expectedCode: 'RESET_TOKEN_INVALID_OR_EXPIRED',
  });
  await login(process.env.COMMISSION_MEMBER_EMAIL, process.env.COMMISSION_MEMBER_CHANGED_PASSWORD, 401);
  await login(process.env.COMMISSION_MEMBER_EMAIL, process.env.COMMISSION_MEMBER_RESET_PASSWORD, 200);
}

function runFixtures() {
  addDomain('operator@neryth.test');
  for (const [name, httpStatus, code] of [
    ['registration_disabled', 403, 'REGISTRATION_DISABLED'],
    ['tenant_access_create', 201, null],
    ['legacy_personnel_create_rejected', 400, 'FIELD_MOVED_TO_TENANT_ACCESS'],
    ['login', 200, null],
    ['email_verification', 200, null],
    ['verification_replay_rejected', 400, null],
    ['password_reuse_rejected', 409, 'PASSWORD_REUSE_NOT_ALLOWED'],
    ['password_changed', 200, null],
    ['forgot_password_non_enumerating', 200, null],
    ['password_reset', 200, null],
    ['reset_replay_rejected', 400, 'RESET_TOKEN_INVALID_OR_EXPIRED'],
  ]) record(name, 'passed', httpStatus, Date.now(), code);
}

if (mode === 'live') {
  baseUrl = process.env.COMMISSION_BASE_URL ?? '';
  let parsed;
  try { parsed = new URL(baseUrl); } catch { throw new Error('COMMISSION_BASE_URL must be an absolute URL.'); }
  const localHttp = parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname)
    && process.env.COMMISSION_ALLOW_HTTP_LOCALHOST === 'true';
  if (parsed.protocol !== 'https:' && !localHttp) throw new Error('Live commissioning requires HTTPS.');
  // The API rejects MANAGER/TECHNICIAN invites without a personnel duty (OPERATIONAL_RANK_REQUIRED).
  if (phase === 'provision' && ['MANAGER', 'TECHNICIAN'].includes((process.env.COMMISSION_MEMBER_ROLE ?? '').trim().toUpperCase())
    && !process.env.COMMISSION_MEMBER_RANK_ID) {
    throw new Error('COMMISSION_MEMBER_RANK_ID is required when COMMISSION_MEMBER_ROLE is MANAGER or TECHNICIAN.');
  }
  if (phase === 'reset' && (!requireManualAssertions || !manualAssertionsPass)) {
    throw new Error('Live reset commissioning requires every manual mail assertion to be pass and COMMISSION_REQUIRE_MANUAL_ASSERTIONS=true.');
  }
  loadTurnstileTokens();
  baseUrl = parsed.origin;
  await request('csrf_bootstrap', '/api/health', { method: 'GET', expectedStatus: 200 });
  if (!csrfToken) throw new Error('Application did not issue a CSRF cookie.');
  if (phase === 'provision') await runProvision();
  else if (phase === 'activate') await runActivate();
  else await runReset();
} else {
  runFixtures();
}

const evidence = {
  schema_version: 1,
  kind: 'identity-email-commissioning',
  mode,
  phase,
  status: events.every((event) => event.status === 'passed')
    && (!requireManualAssertions || manualAssertionsPass) ? 'passed' : 'failed',
  release_sha: sha,
  generated_at: new Date().toISOString(),
  redacted_domains: [...domains].sort(),
  manual_assertions: manualAssertions,
  events,
};
const serialized = `${JSON.stringify(evidence, null, 2)}\n`;
for (const secret of secretValues) {
  if (secret && serialized.includes(secret)) throw new Error('Evidence redaction invariant failed.');
}
if (/Bearer\s|refreshToken|setupToken|csrf-token|@[A-Za-z0-9]/i.test(serialized)) {
  throw new Error('Evidence contains forbidden credential or address material.');
}

if (outputPath) {
  const absolute = isAbsolute(outputPath) ? outputPath : join(projectRoot, outputPath);
  const parent = dirname(absolute);
  if (!existsSync(parent) || lstatSync(parent).isSymbolicLink() || !lstatSync(parent).isDirectory()) {
    throw new Error('Evidence parent must be an existing real directory.');
  }
  if (existsSync(absolute)) throw new Error('Refusing to overwrite commissioning evidence.');
  const temporaryDirectory = mkdtempSync(join(parent, '.commissioning-'));
  try {
    const temporary = join(temporaryDirectory, 'evidence.json');
    writeFileSync(temporary, serialized, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, absolute);
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}
process.stdout.write(serialized);
if (evidence.status !== 'passed') process.exitCode = 1;
