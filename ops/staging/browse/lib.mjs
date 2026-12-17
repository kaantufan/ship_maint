// Helpers for the staging browser/smoke scripts. Runs inside the candidate backend image (compose service "browser").
// Text output only: one PASS/FAIL line per step. Screenshots stay in the neryth-staging_shots volume.
import { readFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

export const STG_URL = process.env.STG_URL || 'https://staging.neryth.com:8443';
export const MAIL_URL = process.env.STG_MAIL_URL || `${STG_URL}/__stg_mail`;
export const DUMMY_TURNSTILE = 'XXXX.DUMMY.TOKEN.XXXX';
export const spec = JSON.parse(readFileSync(process.env.TEST_USERS_FILE || '/opt/staging/test-users.json', 'utf8'));
export const users = Object.fromEntries(spec.users.map((u) => [u.role, u]));
export const shotsDir = `${process.env.SHOTS_DIR || '/shots'}/${new Date().toISOString().replace(/[:.]/g, '-')}`;
export const puppeteer = () => createRequire('/app/backend/package.json')('puppeteer-core');

let failed = 0;
export const failures = () => failed;
export async function step(name, fn) {
  const t0 = Date.now();
  try {
    const note = await fn();
    console.log(`PASS  ${name} (${Date.now() - t0} ms)${note ? ' - ' + note : ''}`);
    return true;
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name} (${Date.now() - t0} ms) - ${error && error.message ? error.message : error}`);
    return false;
  }
}
export function skip(name, why) { console.log(`SKIP  ${name} - ${why}`); }
export function ensureShots() { mkdirSync(shotsDir, { recursive: true }); return shotsDir; }
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export function expect(cond, msg) { if (!cond) throw new Error(msg); }

// ---- HTTP helpers (plain fetch; TLS verification is off for the self-signed staging CA) ----
export async function api(path, { method = 'GET', body, cookie } = {}) {
  const res = await fetch(STG_URL + path, {
    method,
    headers: {
      Origin: STG_URL,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  let json = null;
  try { json = await res.clone().json(); } catch { /* not JSON */ }
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return { status: res.status, json, setCookies, headers: res.headers };
}
export const cookieHeader = (setCookies) => setCookies.map((c) => c.split(';')[0]).join('; ');
export const login = (u, password = u.password) =>
  api('/api/auth/login', { method: 'POST', body: { identifier: u.email, password, turnstileToken: DUMMY_TURNSTILE } });

// ---- captured mail ----
export async function mailList(to) {
  const res = await fetch(`${MAIL_URL}/list${to ? `?to=${encodeURIComponent(to)}` : ''}`);
  if (!res.ok) throw new Error(`mail list HTTP ${res.status}`);
  return res.json();
}
export async function mailRaw(n) {
  const res = await fetch(`${MAIL_URL}/msg/${n}`);
  if (!res.ok) throw new Error(`mail ${n} HTTP ${res.status}`);
  return res.text();
}
// subjectRe: other mails (e.g. "New device login detected") reach the same recipient in the same outbox batch.
export async function waitMail(to, afterCount, timeoutMs = 90_000, subjectRe = /./) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const rows = (await mailList(to)).slice(afterCount).filter((row) => subjectRe.test(row.subject || ''));
    if (rows.length) return rows[rows.length - 1];
    await sleep(2000);
  }
  throw new Error(`no new mail for ${to} within ${timeoutMs / 1000}s (worker/outbox running? ./mail.sh list)`);
}
export function decodeMail(raw) {
  let text = raw.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  for (const m of raw.matchAll(/Content-Transfer-Encoding: base64\r?\n\r?\n([A-Za-z0-9+/=\r\n]+)/gi)) {
    text += '\n' + Buffer.from(m[1].replace(/\s+/g, ''), 'base64').toString('utf8');
  }
  return text;
}
export function linkFromMail(raw, pathRe) {
  const body = decodeMail(raw);
  const re = new RegExp(`https://staging\\.neryth\\.com:8443(${pathRe.source})[^\\s"'<>)]*`, 'i');
  const m = re.exec(body);
  if (!m) throw new Error(`no ${pathRe} link in mail`);
  return m[0].replace(/&amp;/g, '&');
}
