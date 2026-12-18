// Dashboard asset view ("3D room") audit for branch feat/pano-3b-1218, run against staging from inside the stack:
//   ./browse.sh pano.mjs
// Headless Chromium (puppeteer-core from the candidate image, no GPU). Text output only: PASS / FAIL / SKIP per step, exit code 1 on any FAIL.
// Part A (API, in-page fetch with the session cookie + double-submit CSRF header, like uifix.mjs): GET /api/dashboard/systems-status
//   (400 / 200 shape / 404) and the system `kind` field (PUT /api/systems/:id: valid, invalid, empty, non-ADMIN role).
// Part B (UI, ADMIN): dashboard asset view, "waiting for you" list, work order opens at the top, type select on the facility page.
// The 3D scene may not open without a GPU: the component then falls back to the 2D plan + a "3D could not be opened" note.
// Both outcomes PASS; the PASS line says which one it was. Screenshots: pano-*.png in the shots dir (volume neryth-staging_shots).
// Login = one in-page POST /api/auth/login with the documented dummy Turnstile token (flows.mjs fallback path), one session per role,
// each logged out at its end. UI language is pinned to English (localStorage i18nextLng + --lang) like uifix.mjs / kareler.mjs;
// selectors are ids, hrefs, roles and test ids, English text is read only where noted.
// Side effects (staging test data only): system kinds of ONE facility are rewritten and left typed (dizel, jenset, pompa, kazan on
// its first four systems); no other write. Re-runnable: the freshness check flips the kind first if it already holds the target value.
// Rate limit: about 25 API calls + 4 page loads + 1 login per role; a 429 fails the step with a hint (wait out the window, re-run).
// No secrets are printed. Not covered: second-tenant isolation (the test users file has one company).
import { existsSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { users, STG_URL, DUMMY_TURNSTILE, puppeteer, ensureShots, step, skip, expect, failures, sleep } from './lib.mjs';

const STATES = ['overdue', 'soon', 'ok'];
// Same members as SYSTEM_KINDS in backend/src/middleware/validators.ts: the type select offers exactly these plus "not set".
const SYSTEM_KINDS = [
  'dizel', 'jenset', 'motor', 'disli', 'pompa', 'yangin', 'kompresor', 'separator', 'dtank', 'ytank',
  'esanjor', 'kazan', 'chiller', 'ahu', 'pano', 'trafo', 'nasel', 'konveyor', 'palanga',
];
const ROOM = 'section[aria-labelledby="dashboard-room-title"]';
const WAITING = 'section[aria-labelledby="dashboard-waiting-title"]';
const DESK = { width: 1440, height: 900, deviceScaleFactor: 1 };
const PHONE = { width: 390, height: 844, deviceScaleFactor: 1 }; // same desktop session, only the viewport changes (phone-UA logins hit DEVICE_LIMIT)

class Stop extends Error {} // setup failed, the remaining steps cannot run
const info = (msg) => console.log(`INFO  ${msg}`);
const oneLine = (e) => String((e && e.message) || e).split('\n')[0].slice(0, 300);
process.on('unhandledRejection', (e) => info(`unhandledRejection - ${oneLine(e)}`));
process.on('uncaughtException', (e) => info(`uncaughtException - ${oneLine(e)}`));

const dir = ensureShots();
console.log(`pano: ${STG_URL}`);
console.log(`screenshots: ${dir} (volume neryth-staging_shots)`);

let browser;
try {
  browser = await puppeteer().launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    headless: true,
    acceptInsecureCerts: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--ignore-certificate-errors', '--lang=en-US'],
  });
} catch (e) {
  console.log(`FAIL  launch - cannot start Chromium: ${oneLine(e)}`);
  process.exit(1);
}

// Written into localStorage before page scripts (key format = frontend/src/lib/principalStorage.ts): tour done, greeting skipped,
// English, rail open, and the facility the checks were prepared for (store: facilityStore.hydrateForPrincipal reads it back).
function preseed(ids) {
  try {
    const key = (ns) => ['neryth:principal:v1', encodeURIComponent(ns), encodeURIComponent(ids.companyId), encodeURIComponent(ids.userId)].join(':');
    localStorage.setItem(key('onboarding'), JSON.stringify({ isComplete: true, stepIndex: 0 }));
    localStorage.setItem(key('assistant-greeting:skip'), 'true');
    localStorage.setItem(key('facility-selection'), JSON.stringify({ currentFacilityId: ids.facility.id, currentFacility: ids.facility }));
    localStorage.setItem('i18nextLng', 'en');
    localStorage.setItem('sidebar-collapsed', 'false');
  } catch { /* storage denied: tour/greeting/facility may differ */ }
}

const s5xx = []; // every 5xx seen by any session, never reset
const errCode = (r) => (r.json && r.json.error && typeof r.json.error === 'object' ? r.json.error.code : null);
const http = (r) => `HTTP ${r.status}${errCode(r) ? ` ${errCode(r)}` : ''}${r.status === 429 ? ' (rate limit: wait out the window and re-run)' : ''}`;
const ok2xx = (r) => r.status >= 200 && r.status < 300;

// Authenticated JSON call from inside the page (cookie session + double-submit CSRF header, like the SPA).
const call = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const t = (document.cookie.match(/(?:^|; )csrf-token=([^;]+)/) || [])[1];
  const res = await fetch(p, {
    method: m,
    headers: { ...(b ? { 'Content-Type': 'application/json' } : {}), ...(t ? { 'X-CSRF-Token': decodeURIComponent(t) } : {}) },
    body: b ? JSON.stringify(b) : undefined,
  });
  let json = null; try { json = await res.json(); } catch { /* not JSON */ }
  return { status: res.status, json };
}, method, path, body || null);

// One browser context + one in-page API login. Console errors are collected per session; 5xx go to the shared list.
async function openSession(u) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.setDefaultNavigationTimeout(30_000);
  await page.setViewport(DESK);
  const issues = { console: [] };
  page.on('console', (m) => { if (m.type() === 'error') issues.console.push(m.text().slice(0, 160)); });
  page.on('pageerror', (e) => issues.console.push(`pageerror: ${String(e.message).slice(0, 160)}`));
  page.on('response', (r) => { if (r.status() >= 500) s5xx.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); });
  await page.goto(`${STG_URL}/login`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  const login = await page.evaluate(async (email, password, token) => {
    const res = await fetch('/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: email, password, turnstileToken: token }),
    });
    let j = null; try { j = await res.json(); } catch { /* not JSON */ }
    const e = j && j.error;
    return {
      status: res.status, code: e && typeof e === 'object' ? e.code : null,
      user: j && j.data && j.data.user ? { id: j.data.user.id, companyId: j.data.user.companyId } : null,
    };
  }, u.email, u.password, DUMMY_TURNSTILE);
  if (login.status !== 200 || !login.user) {
    await context.close().catch(() => {});
    throw new Error(`login ${u.role}: HTTP ${login.status} ${login.code || ''}${login.status === 429 ? ' (rate limit: wait out the window and re-run)' : ''}${login.status === 409 ? ' (device limit)' : ''}`);
  }
  return { page, context, issues, user: login.user, role: u.role };
}

async function closeSession(h) {
  await Promise.race([call(h.page, 'POST', '/api/auth/logout').catch(() => null), sleep(5000)]); // frees the device slot
  await h.context.close().catch(() => {});
}

const until = async (page, what, ms, fn, ...args) => {
  try { await page.waitForFunction(fn, { timeout: ms }, ...args); } catch { throw new Error(`${what} (waited ${ms / 1000} s)`); }
};

async function gotoApp(page, path) {
  await page.goto(STG_URL + path, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  try { await page.waitForSelector('#main-content', { timeout: 20_000 }); } catch {
    const at = await page.evaluate(() => location.pathname).catch(() => '?');
    throw new Error(String(at).startsWith('/login') ? `session lost: ${path} redirected to /login` : `#main-content not found at ${at}`);
  }
  await page.waitForNetworkIdle({ idleTime: 700, timeout: 8000, concurrency: 2 }).catch(() => {}); // long-lived connections do not block
}

// Two animation frames, then the room skeleton gone (best effort): used after a viewport change.
const settle = async (page) => {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))).catch(() => {});
  await page.waitForFunction((sel) => !document.querySelector(`${sel} .skeleton`), { timeout: 5000 }, ROOM).catch(() => {});
};

async function shot(page, name) {
  try { await page.screenshot({ path: `${dir}/${name}` }); info(`shot - ${name}`); } catch (e) { info(`shot ${name} failed - ${oneLine(e)}`); }
}

// ======================================================================================================================
let admin = null;
let fac = null; // facility the whole run uses
let sys = []; // its systems [{id, name}], name order
let target = null; // sys[0]
let current = []; // systems-status rows after the last write
const callAdmin = (method, path, body) => call(admin.page, method, path, body);
const statusPath = (id) => `/api/dashboard/systems-status${id ? `?facilityId=${encodeURIComponent(id)}` : ''}`;
const put = (id, kind) => callAdmin('PUT', `/api/systems/${id}`, { kind });
async function statusRows() {
  const r = await callAdmin('GET', statusPath(fac.id));
  expect(r.status === 200, `systems-status ${http(r)}`);
  return r.json.data.systems;
}
const kindOf = (rows, id) => (rows.find((s) => s.id === id) || {}).kind;

try {
  // ---- A. API ----
  const ready = await step('A0 ADMIN login + pick a facility with systems', async () => {
    admin = await openSession(users.ADMIN);
    const r = await callAdmin('GET', '/api/facilities');
    expect(r.status === 200 && Array.isArray(r.json && r.json.data), `GET /api/facilities ${http(r)}`);
    const count = (f) => (f.systems || []).length;
    fac = r.json.data.find((f) => count(f) >= 4) || r.json.data.find((f) => count(f) > 0);
    expect(fac, `no facility with systems among ${r.json.data.length}`);
    sys = [...fac.systems].sort((a, b) => String(a.name).localeCompare(String(b.name)));
    target = sys[0];
    return `${r.json.data.length} facilit(ies); using one with ${sys.length} system(s)`;
  });
  if (!ready) throw new Stop();

  await step('A1 systems-status without facilityId -> 400 FACILITY_REQUIRED', async () => {
    const r = await callAdmin('GET', statusPath());
    expect(r.status === 400 && errCode(r) === 'FACILITY_REQUIRED', http(r));
  });

  await step('A2 systems-status for own facility -> 200, systems[] items have id,name,kind,overdue,soon,state', async () => {
    const r = await callAdmin('GET', statusPath(fac.id));
    expect(r.status === 200, http(r));
    const list = r.json && r.json.data && r.json.data.systems;
    expect(Array.isArray(list), 'data.systems is not an array');
    expect(list.length > 0, 'data.systems is empty although the facility has systems');
    for (const s of list) {
      for (const k of ['id', 'name', 'kind', 'overdue', 'soon', 'state']) expect(k in s, `item ${s.id} has no "${k}"`);
      expect(STATES.includes(s.state), `item ${s.id} state "${s.state}" not in ${STATES.join('|')}`);
      expect(Number.isInteger(s.overdue) && Number.isInteger(s.soon), `item ${s.id} overdue/soon are not integers`);
    }
    current = list;
    const by = STATES.map((st) => `${st}=${list.filter((s) => s.state === st).length}`).join(' ');
    return `${list.length} system(s); ${by}; typed=${list.filter((s) => s.kind).length}`;
  });

  await step('A3 systems-status for an unknown facility UUID -> 404 FACILITY_NOT_FOUND', async () => {
    const r = await callAdmin('GET', statusPath(randomUUID()));
    expect(r.status === 404 && errCode(r) === 'FACILITY_NOT_FOUND', http(r));
  });

  await step('A4 PUT kind=dizel -> 2xx; systems-status shows "dizel" at once (no cache)', async () => {
    if (kindOf(current, target.id) === 'dizel') { // re-run: flip first so the freshness check is real
      const pre = await put(target.id, 'motor');
      expect(ok2xx(pre), `precondition PUT motor ${http(pre)}`);
    }
    const r = await put(target.id, 'dizel');
    expect(ok2xx(r), `PUT ${http(r)}`);
    const seen = kindOf(await statusRows(), target.id);
    expect(seen === 'dizel', `systems-status kind=${JSON.stringify(seen)} right after the PUT`);
  });

  await step('A5a PUT kind="gecersiz" -> 400', async () => {
    const r = await put(target.id, 'gecersiz');
    expect(r.status === 400, `PUT ${http(r)}`);
  });

  await step('A5b PUT kind=0 -> 400, and both rejected writes left kind "dizel" in place', async () => {
    const r = await put(target.id, 0);
    expect(r.status === 400, `PUT ${http(r)}`);
    const seen = kindOf(await statusRows(), target.id);
    expect(seen === 'dizel', `kind is ${JSON.stringify(seen)} after the rejected writes (0 must not clear it)`);
  });

  await step('A5c PUT kind="" -> 2xx and systems-status kind null', async () => {
    const r = await put(target.id, '');
    expect(ok2xx(r), `PUT ${http(r)}`);
    const seen = kindOf(await statusRows(), target.id);
    expect(seen === null, `kind is ${JSON.stringify(seen)}, expected null`);
  });

  await step('A5d restore kinds on the first four systems (dizel, jenset, pompa, kazan) and read them back', async () => {
    const want = ['dizel', 'jenset', 'pompa', 'kazan'].slice(0, sys.length);
    for (const [i, kind] of want.entries()) {
      const r = await put(sys[i].id, kind);
      expect(ok2xx(r), `PUT ${kind} ${http(r)}`);
    }
    current = await statusRows();
    for (const [i, kind] of want.entries()) expect(kindOf(current, sys[i].id) === kind, `system #${i} kind is ${JSON.stringify(kindOf(current, sys[i].id))}, expected ${kind}`);
    return `${want.join(', ')}; untyped left: ${current.filter((s) => !s.kind).length}`;
  });

  // requireRole('ADMIN') on PUT /systems/:id -> 403 INSUFFICIENT_ROLE for anything below ADMIN (backend/src/routes/systems.ts).
  const low = ['TECHNICIAN', 'VIEWER', 'MANAGER', 'REQUESTER'].map((role) => users[role]).find(Boolean);
  if (!low) skip('A6 non-ADMIN PUT kind -> 403', 'no such test user');
  else {
    await step(`A6 ${low.role} PUT kind -> 403 INSUFFICIENT_ROLE, kind unchanged`, async () => {
      const h = await openSession(low);
      try {
        const r = await call(h.page, 'PUT', `/api/systems/${target.id}`, { kind: 'chiller' });
        expect(r.status === 403 && errCode(r) === 'INSUFFICIENT_ROLE', `PUT ${http(r)}`);
      } finally { await closeSession(h); }
      const seen = kindOf(await statusRows(), target.id);
      expect(seen === 'dizel', `kind is ${JSON.stringify(seen)} after the refused write`);
    });
  }
  skip('A7 other tenant: own facility id from the first tenant -> 404', 'no such test user (test-users.json has a single company)');

  // ---- B. UI (ADMIN, same session) ----
  await admin.page.evaluateOnNewDocument(preseed, {
    companyId: admin.user.companyId,
    userId: admin.user.id,
    facility: { id: fac.id, name: fac.name, sector: fac.sector, isActive: true },
  });
  admin.issues.console.length = 0; // login page and the expected 4xx of part A do not count
  const page = admin.page;

  await step('B1 dashboard: asset view section, 3D canvas or plan + note, no endless skeleton', async () => {
    await gotoApp(page, '/');
    await until(page, 'asset view section not rendered', 20_000, (sel) => !!document.querySelector(sel), ROOM);
    await until(page, 'skeleton still shown in the asset view', 15_000, (sel) => { const s = document.querySelector(sel); return !!s && !s.querySelector('.skeleton'); }, ROOM);
    const s = await page.evaluate((sel) => {
      const sec = document.querySelector(sel);
      const holder = sec.querySelector('[data-testid="room-canvas"]');
      const canvas = holder && !holder.hidden ? holder.querySelector('canvas') : null;
      return {
        title: ((sec.querySelector('#dashboard-room-title') || {}).textContent || '').trim(),
        holder: !!holder, hidden: !!(holder && holder.hidden), canvas: canvas ? `${canvas.width}x${canvas.height}` : null,
        note: !!sec.querySelector('[role="status"]'), alert: !!sec.querySelector('[role="alert"]'),
        plan: !!sec.querySelector('svg[focusable="false"][viewBox]'),
      };
    }, ROOM);
    expect(s.title.includes(fac.name), `heading is "${s.title}", expected the prepared facility "${fac.name}" (facility preselection ignored?)`);
    expect(!s.alert, 'asset view shows its error state (systems-status did not load)');
    expect(s.holder, 'no room canvas holder: empty state shown although the facility has systems');
    let mode;
    if (s.canvas) mode = `3D canvas ${s.canvas} (WebGL worked)`;
    else {
      expect(s.hidden && s.plan, 'neither a 3D canvas nor the 2D plan is shown');
      expect(s.note, 'plan is shown without the "3D unavailable" note (role=status)');
      mode = '2D plan (Kroki) + "3D unavailable" note (no WebGL here)';
    }
    await shot(page, 'pano-1440x900.png');
    return `${mode}; heading ok`;
  });

  const untyped = current.filter((s) => !s.kind).length;
  if (untyped === 0) skip('B2 untyped strip + "Choose type" button for ADMIN', 'every system of the facility has a type');
  else {
    await step('B2 untyped strip with the right count + "Choose type" link to the facility page (ADMIN)', async () => {
      const s = await page.evaluate((sel, href) => {
        const link = document.querySelector(`${sel} a[href="${href}"]`);
        const p = link && link.parentElement && link.parentElement.querySelector('p');
        const m = p && /(\d+)\s*$/.exec(p.textContent.trim()); // EN "<systems> without a type: N"
        const r = link && link.getBoundingClientRect();
        return { link: !!link, text: p ? p.textContent.trim() : null, count: m ? Number(m[1]) : null, visible: !!r && r.width > 0 && r.height > 0 };
      }, ROOM, `/facilities/${fac.id}`);
      expect(s.link, 'no link to the facility page inside the asset view (strip button missing for ADMIN)');
      expect(s.visible, 'strip link is not visible');
      expect(s.count === untyped, `strip says ${s.count} (text "${s.text}"), systems-status has ${untyped} untyped`);
      return `"${s.text}"`;
    });
  }

  // Phone screenshot of the same dashboard (no assertion here; B6 checks the file).
  await page.setViewport(PHONE);
  await settle(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth).catch(() => '?');
  await shot(page, 'pano-390x844.png');
  info(`phone 390x844: horizontal overflow=${overflow}px`);
  await page.setViewport(DESK);
  await settle(page);

  let rows = 0;
  await step('B3a "Waiting for you" section: heading and rows or empty state, no skeleton, no error', async () => {
    await until(page, 'waiting section not rendered', 20_000, (sel) => !!document.querySelector(sel), WAITING);
    await until(page, 'skeleton still shown in the waiting list', 15_000, (sel) => !document.querySelector(`${sel} .skeleton`), WAITING);
    const w = await page.evaluate((sel) => {
      const sec = document.querySelector(sel);
      return {
        title: ((sec.querySelector('#dashboard-waiting-title') || {}).textContent || '').trim(),
        rows: sec.querySelectorAll('ul a[href^="/work-orders/"]').length, alert: !!sec.querySelector('[role="alert"]'),
        text: sec.textContent.trim().length,
      };
    }, WAITING);
    expect(w.title.length > 0, 'section has no heading');
    expect(!w.alert, 'waiting list shows its error state');
    expect(w.rows > 0 || w.text > w.title.length, 'section has neither rows nor an empty-state text');
    rows = w.rows;
    return w.rows ? `${w.rows} row(s)` : 'empty state (no rows)';
  });

  if (!rows) skip('B3b first waiting row opens /work-orders/<id> at the top (scrollY 0)', 'waiting list has no rows');
  else {
    await step('B3b scroll down, click the first waiting row -> /work-orders/<id> opens at the top (window.scrollY 0)', async () => {
      const row = await page.$(`${WAITING} ul a[href^="/work-orders/"]`);
      const href = await row.evaluate((a) => a.getAttribute('href'));
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await row.evaluate((a) => a.scrollIntoView({ block: 'center' }));
      const before = await page.evaluate(() => Math.round(window.scrollY));
      await row.click();
      await until(page, `${href} did not open`, 15_000, (h) => location.pathname === h, href);
      await page.waitForSelector('#main-content h1', { timeout: 15_000 }).catch(() => {});
      await page.waitForNetworkIdle({ idleTime: 700, timeout: 8000, concurrency: 2 }).catch(() => {}); // comments load after the first paint
      let last = 0;
      let max = 0;
      for (let i = 0; i < 6; i += 1) { // 1.5 s window: a late scroll (comment list) would show here
        last = await page.evaluate(() => Math.round(window.scrollY));
        max = Math.max(max, last);
        await sleep(250);
      }
      expect(last === 0, `window.scrollY=${last} (max ${max}) after opening ${href}; it was ${before} before the click`);
      return `scrollY before click=${before}${before === 0 ? ' (page not scrollable: weak check)' : ''}, after open=0`;
    });
  }

  await step('B4 facility page: system edit dialog has the type select (Not set + 19 kinds = 20) and its help text', async () => {
    await gotoApp(page, `/facilities/${fac.id}`);
    const toggle = await page.waitForSelector(`button[aria-controls="system-parts-${target.id}"]`, { timeout: 20_000 })
      .catch(() => { throw new Error('system row not found on the facility page'); });
    // row = [name block (toggle + type chip), history link, actions div]; actions = [add part, edit, delete]
    const edit = await toggle.evaluateHandle((el) => {
      let row = el.parentElement;
      while (row && !row.querySelector(':scope > a')) row = row.parentElement; // the row is the element that holds the history link
      const actions = row && row.lastElementChild;
      return actions && actions.tagName === 'DIV' && !actions.contains(el) ? actions.querySelectorAll('button')[1] || null : null;
    });
    const editEl = edit.asElement();
    expect(editEl, 'edit button not found in the system row (not allowed for this role?)');
    expect(await editEl.evaluate((b, name) => (b.getAttribute('aria-label') || '').includes(name), target.name), 'second action button is not the edit button of this system');
    await editEl.click();
    await page.waitForSelector('[role="dialog"] select', { timeout: 10_000 }).catch(() => { throw new Error('edit dialog with a select did not open'); });
    const d = await page.evaluate(() => {
      const sel = document.querySelector('[role="dialog"] select');
      const help = document.getElementById(sel.getAttribute('aria-describedby') || '');
      return { values: [...sel.options].map((o) => o.value), value: sel.value, help: help ? help.textContent.trim() : '' };
    });
    expect(d.values.length === SYSTEM_KINDS.length + 1, `${d.values.length} options, expected ${SYSTEM_KINDS.length + 1}`);
    expect(d.values[0] === '', `first option value is ${JSON.stringify(d.values[0])}, expected "" (Not set)`);
    expect([...d.values.slice(1)].sort().join() === [...SYSTEM_KINDS].sort().join(), 'option values differ from SYSTEM_KINDS');
    expect(d.help.length > 0, 'no help text (aria-describedby target empty)');
    expect(d.value === 'dizel', `select shows "${d.value}", the system's kind is "dizel" (dialog not prefilled?)`);
    await shot(page, 'pano-tesis-dialog-1440.png');
    await page.keyboard.press('Escape'); // never submit
    await page.waitForSelector('[role="dialog"]', { hidden: true, timeout: 5000 }).catch(() => {});
    return `${d.values.length} options, prefilled "dizel", help: "${d.help.slice(0, 60)}"`;
  });

  // The facility detail lists systems by name, then id. Before, a saved row moved and the pencil could open the wrong system.
  if (sys.length < 2) skip('B4b facility page: type chips and stable order', 'the facility has a single system');
  else {
    await step('B4b facility page: type chip per row, "set type" on an untyped row opens that system, order survives a save', async () => {
      const ids = async () => {
        const r = await callAdmin('GET', `/api/facilities/${fac.id}`);
        expect(r.status === 200 && r.json, `GET facility ${http(r)}`);
        return ((r.json.data || r.json).systems || []).map((s) => s.id);
      };
      const rowOf = (id) => `button[aria-controls="system-parts-${id}"]`;
      const chip = (id) => page.evaluate((sel) => {
        const el = document.querySelector(sel).nextElementSibling;
        return el ? { tag: el.tagName, text: el.textContent.trim(), label: el.getAttribute('aria-label') || '' } : null;
      }, rowOf(id));
      const loose = sys[1]; // "jenset" since A5d
      const before = await ids();
      let r = await put(loose.id, ''); // a save, and it leaves one system without a type
      expect(ok2xx(r), `PUT kind "" ${http(r)}`);
      try {
        const after = await ids();
        expect(after.join() === before.join(), 'the system order changed after a save');
        await gotoApp(page, `/facilities/${fac.id}`);
        await page.waitForSelector(rowOf(loose.id), { timeout: 20_000 }).catch(() => { throw new Error('system row not found on the facility page'); });
        const shown = await page.evaluate(() => [...document.querySelectorAll('button[aria-controls^="system-parts-"]')].map((b) => b.getAttribute('aria-controls').slice('system-parts-'.length)));
        expect(shown.join() === after.join(), 'the page lists the systems in another order than the API');
        const typed = await chip(target.id);
        expect(typed && typed.tag === 'SPAN' && typed.text.length > 0, `typed row: ${JSON.stringify(typed)}`);
        const untyped = await chip(loose.id);
        expect(untyped && untyped.tag === 'BUTTON' && untyped.label.includes(loose.name), `untyped row: ${JSON.stringify(untyped)}`);
        await shot(page, 'pano-tesis-satir-1440.png');
        await page.click(`${rowOf(loose.id)} + button`);
        await page.waitForSelector('[role="dialog"] select', { timeout: 10_000 }).catch(() => { throw new Error('the set-type button did not open the edit dialog'); });
        const d = await page.evaluate(() => ({ kind: document.querySelector('[role="dialog"] select').value, names: [...document.querySelectorAll('[role="dialog"] input')].map((i) => i.value) }));
        expect(d.kind === '' && d.names.includes(loose.name), `dialog has kind "${d.kind}" and inputs ${JSON.stringify(d.names)}, expected "" and "${loose.name}"`);
        await page.keyboard.press('Escape'); // never submit
        await page.waitForSelector('[role="dialog"]', { hidden: true, timeout: 5000 }).catch(() => {});
        return `order kept over a save (${after.length} systems); typed chip "${typed.text}"; untyped chip "${untyped.text}" opens its own dialog`;
      } finally {
        r = await put(loose.id, 'jenset');
        if (!ok2xx(r)) info(`restoring the kind of system #1 failed - ${http(r)}`);
      }
    });
  }

  await step('B5 no console errors and no 5xx response during the whole run', async () => {
    const c = [...new Set(admin.issues.console)];
    expect(!c.length && !s5xx.length, `console errors=${admin.issues.console.length}${c.length ? ` (${c.slice(0, 3).join(' | ')})` : ''}; 5xx=${s5xx.length}${s5xx.length ? ` (${[...new Set(s5xx)].slice(0, 3).join(' | ')})` : ''}`);
    return 'console errors=0; 5xx=0';
  });

  await step('B6 screenshots written: pano-1440x900, pano-390x844, pano-tesis-dialog-1440', async () => {
    const want = ['pano-1440x900.png', 'pano-390x844.png', 'pano-tesis-dialog-1440.png'];
    const bad = want.filter((n) => !existsSync(`${dir}/${n}`) || statSync(`${dir}/${n}`).size === 0);
    expect(!bad.length, `missing or empty: ${bad.join(', ')}`);
    return want.join(', ');
  });
} catch (e) {
  if (e instanceof Stop) info('setup failed: nothing else can run');
  else await step('unexpected script error', async () => { throw e; });
} finally {
  if (admin) await closeSession(admin).catch(() => {});
  await browser.close().catch(() => {});
}

console.log(failures() ? `RESULT: ${failures()} step(s) FAILED` : 'RESULT: all steps passed');
process.exit(failures() ? 1 : 0);
