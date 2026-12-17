// Sample headless-browser run against staging, from inside the stack (service "browser", Chromium from the app image).
//   1. every role: UI login -> dashboard -> logout (+ console/network error counts, screenshot)
//   2. password reset through the captured mail, twice (second pass restores the fixed test password)
//   3. self-registration -> captured verification mail -> link opens
// Not covered: invitation join (needs the personnel API), passkey/admin console (see README).
import { step, skip, expect, api, login, users, spec, failures, puppeteer, ensureShots, sleep, STG_URL, DUMMY_TURNSTILE,
  mailList, waitMail, mailRaw, linkFromMail } from './lib.mjs';

const dir = ensureShots();
console.log(`screenshots: ${dir} (volume neryth-staging_shots)`);
const browser = await puppeteer().launch({
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  headless: true,
  acceptInsecureCerts: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--ignore-certificate-errors'],
});

async function newPage(tag) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  const issues = { console: [], http: [] };
  page.on('console', (m) => { if (m.type() === 'error') issues.console.push(m.text().slice(0, 140)); });
  page.on('pageerror', (e) => issues.console.push('pageerror: ' + String(e.message).slice(0, 140)));
  page.on('response', (r) => { if (r.status() >= 400 && r.url().includes('/api/')) issues.http.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  return { page, context, issues, tag };
}

async function uiLogin(page, u) {
  await page.goto(`${STG_URL}/login`, { waitUntil: 'networkidle2', timeout: 45_000 });
  await page.waitForSelector('#login-identifier', { timeout: 20_000 });
  await page.type('#login-identifier', u.email);
  await page.type('#login-password', u.password);
  try {
    await page.waitForFunction(() => { const b = document.querySelector('button[type=submit]'); return b && !b.disabled; }, { timeout: 25_000 });
  } catch { return 0; /* widget did not load (no egress from the stack): the caller falls back to the in-page API login */ }
  const [resp] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/auth/login') && r.request().method() === 'POST', { timeout: 10_000 }),
    page.click('button[type=submit]'),
  ]).catch(() => [null]); // no request left the form: it holds the submit until the Turnstile widget yields a token
  return resp ? resp.status() : 0;
}

for (const role of Object.keys(users)) {
  const u = users[role];
  const { page, context, issues } = await newPage(role);
  await step(`${role}: UI login -> dashboard -> logout`, async () => {
    let status = await uiLogin(page, u);
    let how = 'UI';
    if (status !== 200) {
      // Widget did not produce a token (no egress to challenges.cloudflare.com?): fall back to an in-page API login.
      status = await page.evaluate(async (email, password, token) => (await fetch('/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: email, password, turnstileToken: token }),
      })).status, u.email, u.password, DUMMY_TURNSTILE);
      how = 'API fallback (Turnstile widget gave no token)';
    }
    expect(status === 200, `login HTTP ${status}`);
    await page.goto(`${STG_URL}/`, { waitUntil: 'networkidle2', timeout: 45_000 });
    await sleep(1500);
    const info = await page.evaluate(() => ({ url: location.pathname, text: document.body.innerText.length, title: document.title }));
    expect(!info.url.startsWith('/login'), `still on ${info.url}`);
    expect(info.text > 150, `dashboard looks empty (${info.text} chars)`);
    await page.screenshot({ path: `${dir}/${role}.png` });
    const me = await page.evaluate(async () => { const r = await fetch('/api/auth/me'); return { s: r.status, j: await r.json().catch(() => null) }; });
    expect(me.s === 200, `/api/auth/me ${me.s}`);
    // logout is CSRF-protected (double-submit): send the readable csrf-token cookie back as the header, like the SPA does
    const out = await page.evaluate(async () => {
      const t = (document.cookie.match(/(?:^|; )csrf-token=([^;]+)/) || [])[1];
      return (await fetch('/api/auth/logout', { method: 'POST', headers: t ? { 'X-CSRF-Token': decodeURIComponent(t) } : {} })).status;
    });
    const after = await page.evaluate(async () => (await fetch('/api/auth/me')).status);
    expect(after === 401, `after logout /api/auth/me is ${after} (logout API ${out})`);
    return `${how}; path=${info.url}; console errors=${issues.console.length}; 4xx/5xx api=${issues.http.length}`
      + (issues.console[0] ? `; first console: ${issues.console[0]}` : '')
      + (issues.http[0] ? `; first http: ${issues.http[0]}` : '');
  });
  await context.close();
}

// ---- password reset through captured mail (TECHNICIAN), twice so the fixed password is restored ----
const tech = users.TECHNICIAN;
async function resetCycle(fromPassword, toPassword) {
  const before = (await mailList(tech.email)).length;
  const r = await api('/api/auth/forgot-password', { method: 'POST', body: { email: tech.email } });
  expect(r.status === 200, `forgot-password HTTP ${r.status}`);
  const mail = await waitMail(tech.email, before, 90_000, /reset/i);
  const link = linkFromMail(await mailRaw(mail.n), /\/reset-password\?token=/);
  const token = new URL(link).searchParams.get('token');
  const rr = await api('/api/auth/reset-password', { method: 'POST', body: { token, newPassword: toPassword } });
  expect(rr.status === 200, `reset-password HTTP ${rr.status}`);
  const old = await login(tech, fromPassword);
  expect(old.status >= 400, `old password still works (HTTP ${old.status})`);
  const fresh = await login(tech, toPassword);
  expect(fresh.status === 200, `login with new password HTTP ${fresh.status}`);
}
const temp = 'Stg-Temp-Reset-2026-z9';
await step('password reset: request -> mail link -> new password -> login', () => resetCycle(tech.password, temp));
await step('password reset again: restore the fixed test password', () => resetCycle(temp, tech.password));

// ---- self-registration -> verification mail ----
// Must equal SELF_REGISTRATION_LEGAL_VERSIONS in backend/src/config/selfRegistration.ts (terms and privacy are both '2026-12-17' in release/aday-1217).
const LEGAL_VERSION = '2026-12-17';
const stamp = Date.now().toString(36);
const regEmail = `stg-reg-${stamp}@staging.neryth.test`;
await step('self-registration: API accepts, verification mail captured, link opens', async () => {
  const r = await api('/api/register', {
    method: 'POST',
    body: {
      email: regEmail, name: 'Stg Registrant', companyName: `Stg Reg ${stamp}`, subdomain: `stgreg${stamp}`.slice(0, 30),
      acceptedTerms: true, acceptedPrivacy: true, termsVersion: LEGAL_VERSION, privacyVersion: LEGAL_VERSION, turnstileToken: DUMMY_TURNSTILE,
    },
  });
  expect(r.status === 202, `HTTP ${r.status} ${JSON.stringify(r.json && r.json.error || '').slice(0, 100)} (mount path or legal versions may differ)`);
  const mail = await waitMail(regEmail, 0);
  const link = linkFromMail(await mailRaw(mail.n), /\/verify-email\?token=/);
  const { page, context } = await newPage('register');
  const resp = await page.goto(link, { waitUntil: 'networkidle2', timeout: 45_000 });
  await page.screenshot({ path: `${dir}/registration-verify.png` });
  await context.close();
  expect(resp && resp.status() < 400, `verify link HTTP ${resp && resp.status()}`);
  return `mail #${mail.n}; verify page rendered`;
});
skip('registration -> login of the new tenant', `known limitation: the new tenant's host is <code>.neryth.com, not ${spec.loginUrl}`);
skip('invitation -> join', 'not implemented in this sample (needs the personnel invitation API)');

await browser.close();
console.log(failures() ? `RESULT: ${failures()} step(s) FAILED` : 'RESULT: all steps passed');
process.exit(failures() ? 1 : 0);
