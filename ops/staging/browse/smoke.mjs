// HTTP-level smoke test used by up.sh (no browser). Exits non-zero on any FAIL.
import { step, expect, api, login, users, failures, cookieHeader, mailList, waitMail, DUMMY_TURNSTILE } from './lib.mjs';

await step('GET /api/health/ready', async () => {
  const r = await api('/api/health/ready');
  expect(r.status === 200, `HTTP ${r.status}`);
});
await step('GET / serves the SPA', async () => {
  const res = await fetch(process.env.STG_URL + '/');
  const html = await res.text();
  expect(res.status === 200 && html.includes('id="root"'), `HTTP ${res.status}, no #root`);
  const hsts = res.headers.get('strict-transport-security');
  return `HSTS=${hsts}`;
});
await step('mail capture API answers', async () => {
  const rows = await mailList();
  expect(Array.isArray(rows), 'not a JSON array');
  return `${rows.length} message(s) captured so far`;
});
let adminCookie = '';
await step('login ADMIN (dummy Turnstile token, cookies Secure/HttpOnly/host-only)', async () => {
  const r = await login(users.ADMIN);
  expect(r.status === 200, `HTTP ${r.status} ${JSON.stringify(r.json && (r.json.error || r.json.message) || '').slice(0, 120)}`);
  expect(r.setCookies.length > 0, 'no Set-Cookie');
  for (const c of r.setCookies) {
    expect(/;\s*Secure/i.test(c), 'cookie without Secure');
    // csrf-token is readable by design (double-submit, backend/src/middleware/csrf.ts); every other cookie must be HttpOnly
    expect(/^csrf-token=/.test(c) || /;\s*HttpOnly/i.test(c), `cookie without HttpOnly: ${c.split('=')[0]}`);
    expect(!/;\s*Domain=/i.test(c), 'cookie has a Domain attribute (would be shared with live)');
  }
  adminCookie = cookieHeader(r.setCookies);
  return `${r.setCookies.length} cookies`;
});
await step('GET /api/auth/me with the session cookie', async () => {
  const r = await api('/api/auth/me', { cookie: adminCookie });
  expect(r.status === 200, `HTTP ${r.status}`);
});
await step('wrong password is refused', async () => {
  const r = await login(users.ADMIN, 'Wrong-Password-1');
  expect(r.status >= 400 && r.status < 500, `HTTP ${r.status}`);
});
await step('a real-looking token is refused (shim only accepts the dummy token)', async () => {
  const r = await api('/api/auth/login', { method: 'POST', body: { identifier: users.ADMIN.email, password: users.ADMIN.password, turnstileToken: 'not-the-dummy-token' } });
  expect(r.status === 400, `HTTP ${r.status}`);
});
await step('forgot-password mail is captured (outbox -> SMTP -> mailcatch, .test MX shim)', async () => {
  // The app does not send a second mail while an earlier reset link is still valid, so a re-run on kept
  // data needs a user that has no reset mail yet. A real delivery is still required.
  let target = null;
  for (const u of [users.VIEWER, users.REQUESTER, users.TECHNICIAN, users.MANAGER]) {
    if (u && !(await mailList(u.email)).some((row) => /reset/i.test(row.subject || ''))) { target = u; break; }
  }
  expect(target, 'every test user already has a reset mail; run down.sh + up.sh for fresh data');
  const before = (await mailList(target.email)).length;
  const r = await api('/api/auth/forgot-password', { method: 'POST', body: { email: target.email } });
  expect(r.status === 200, `HTTP ${r.status}`);
  const mail = await waitMail(target.email, before, 90_000, /reset/i);
  return `mail #${mail.n} "${mail.subject}" (${target.role})`;
});
process.exit(failures() ? 1 : 0);
