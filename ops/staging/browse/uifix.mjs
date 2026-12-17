// UI-fix verification for branch fix/ui-bulgular-1217 (tip 100467db), run against staging from inside the stack:
//   ./browse.sh uifix.mjs
// Headless Chromium (puppeteer-core from the candidate image). Text output only: PASS / FAIL / SKIP per item with the
// measured numbers; screenshots go to the neryth-staging_shots volume (file names are printed as "shot" lines).
// Login path = same as flows.mjs fallback: in-page POST /api/auth/login with the documented dummy Turnstile token
// (the real widget is not needed for these checks). Check 7 drives the real login form with a stub Turnstile widget.
// Phone logins (checks 2 and 9): on HTTP 409 DEVICE_LIMIT_REACHED the script frees slots through the app's own endpoints
// (see freeDeviceSlots) and retries once; a phone session is logged out (POST /api/auth/logout) when its step ends.
// Order of groups: 1,2,3,4,5,6,8,9,10, then 7 LAST (it locks the seeded REQUESTER account for ~15-20 min from this network).
// Side effects: creates one work order titled UIFIX-... (check 2); check 4 generates reports (the app saves each one);
// nothing else is written (check 6 must NOT create a user).
// No secrets are printed. mailto: links are never clicked.
import { users, STG_URL, DUMMY_TURNSTILE, puppeteer, ensureShots, sleep } from './lib.mjs';

// ---- expected texts (copied from frontend/src/i18n/locales/{en,tr}.json of the candidate; the image has no locale files) ----
const EXPECT = {
  en: {
    emailInUse: 'A user with this email already exists in this workspace. Find that account in the list instead of inviting again.',
    capacityNew: 'Admins, managers and technicians count toward the limit, including invited people who have not accepted yet. Requesters and viewers are free and unlimited. Inactive accounts do not count.',
    capacityOldPart: 'Pending and inactive accounts do not count',
  },
  tr: {
    // tr.json errors.ACCOUNT_LOCKED_RETRY = "<head>{{duration}}<tail>"; errors.ACCOUNT_LOCKED = the no-number fallback
    lockedHead: 'Çok fazla başarısız deneme yapıldı. ',
    lockedTail: ' sonra tekrar deneyin.',
    lockedFallback: 'Çok fazla başarısız deneme yapıldı. Daha sonra tekrar deneyin.',
    capacityNew: 'Sınıra yöneticiler, müdürler ve teknisyenler sayılır; henüz daveti kabul etmemiş bekleyen kullanıcılar da dahildir. Talep edenler ve görüntüleyiciler ücretsiz ve sınırsızdır. Pasif hesaplar sayılmaz.',
  },
};
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
const TOL = 0.5; // sub-pixel tolerance for rect comparisons

// ---- result bookkeeping ----
const results = [];
const counts = { PASS: 0, FAIL: 0, SKIP: 0 };
function rec(status, id, msg, label) {
  counts[status] += 1;
  results.push({ status, id, msg });
  console.log(`${(label || status).padEnd(4)}  ${id} - ${msg}`);
}
const pass = (id, msg) => rec('PASS', id, msg);
const fail = (id, msg) => rec('FAIL', id, msg);
const skipItem = (id, msg, label) => rec('SKIP', id, msg, label);
const chk = (id, ok, msg) => rec(ok ? 'PASS' : 'FAIL', id, msg);
const info = (id, msg) => console.log(`INFO  ${id} - ${msg}`);

class SkipError extends Error {
  constructor(msg, label = 'SKIP') { super(msg); this.label = label; }
}
const noSelector = (sel, why = '') => new SkipError(`${sel} not found${why ? ` (${why})` : ''}`, 'SKIP(selector)');
const oneLine = (e) => String((e && e.message) || e).split('\n')[0].slice(0, 300);

process.on('unhandledRejection', (e) => console.log(`INFO  unhandledRejection - ${oneLine(e)}`));
process.on('uncaughtException', (e) => console.log(`INFO  uncaughtException - ${oneLine(e)}`));

const shotDir = ensureShots();
console.log(`UIFIX start: candidate c9f03b72 against ${STG_URL}`);
console.log(`screenshots: ${shotDir} (volume neryth-staging_shots)`);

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
  console.log('UIFIX SUMMARY: pass=0 fail=1 skip=0');
  process.exit(1);
}

// One group = one numbered check. A thrown SkipError becomes SKIP, any other throw becomes FAIL (flagged as script/env error).
// Every context opened through newPage() is closed at the end of the group (the browser container has 640 MiB).
async function group(id, title, fn, limitMs = 150_000) {
  console.log(`\n=== ${id}: ${title}`);
  const g = { ctxs: [], handles: [] };
  let timer;
  try {
    await Promise.race([
      fn(g),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`group timed out after ${limitMs / 1000}s`)), limitMs); }),
    ]);
  } catch (e) {
    if (e instanceof SkipError) skipItem(id, e.message, e.label);
    else fail(id, `UNEXPECTED ERROR (script or environment, not a product measurement): ${oneLine(e)}`);
  } finally {
    clearTimeout(timer);
    for (const h of g.handles) await endMobileSession(h); // free the phone's device slot for the next step
    for (const c of g.ctxs) await c.close().catch(() => {});
  }
}

// Same as group() but for one sub-item inside a group: an error fails/skips only that item.
async function item(id, fn) {
  try { await fn(); } catch (e) {
    if (e instanceof SkipError) skipItem(id, e.message, e.label);
    else fail(id, `UNEXPECTED ERROR (script or environment): ${oneLine(e)}`);
  }
}

async function shot(page, name) {
  const file = `uifix-${name}.png`;
  try { await page.screenshot({ path: `${shotDir}/${file}` }); console.log(`INFO  shot - ${file}`); } catch { /* best effort */ }
}

async function newPage(g, { width = 1280, height = 800, mobile = false, lang = 'en' } = {}) {
  const context = await browser.createBrowserContext();
  g.ctxs.push(context);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.setDefaultNavigationTimeout(20_000);
  if (mobile) await page.setUserAgent({ userAgent: MOBILE_UA });
  await page.setViewport({ width, height, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile });
  const issues = { console: [], http: [], search: [] };
  page.on('console', (m) => { if (m.type() === 'error') issues.console.push(m.text().slice(0, 160)); });
  page.on('pageerror', (e) => issues.console.push(`pageerror: ${String(e.message).slice(0, 160)}`));
  page.on('response', (r) => {
    if (r.status() >= 400 && r.url().includes('/api/')) issues.http.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
  });
  page.on('request', (r) => {
    try {
      const u = new URL(r.url());
      if (/^\/api(\/v1)?\/search$/.test(u.pathname)) issues.search.push({ t: Date.now(), q: u.searchParams.get('q') });
    } catch { /* ignore */ }
  });
  const h = { page, issues, lang, user: null, mobile, loggedOut: false };
  g.handles.push(h);
  return h;
}

// Written into localStorage before every page script runs: tour done, greeting skipped, language, sidebar open.
// Key format = frontend/src/lib/principalStorage.ts (principalStorageKey).
function preseed(ids) {
  try {
    const key = (ns) => ['neryth:principal:v1', encodeURIComponent(ns), encodeURIComponent(ids.companyId), encodeURIComponent(ids.userId)].join(':');
    localStorage.setItem(key('onboarding'), JSON.stringify({ isComplete: true, stepIndex: 0 }));
    localStorage.setItem(key('assistant-greeting:skip'), 'true');
    localStorage.setItem('i18nextLng', ids.lang);
    localStorage.setItem('sidebar-collapsed', 'false');
  } catch { /* storage denied: tour/greeting may show */ }
}

// One in-page POST /api/auth/login (cookies land in this browser context).
const loginInPage = (page, u) => page.evaluate(async (email, password, token) => {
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

// Device limit (2 live devices per user; a login from an already known browser+OS family reuses its slot): log in once with
// the browser's own desktop UA (same family as the earlier desktop steps), remove the user's other sessions through the app's
// own endpoints, and end that temporary session too. Used only when a phone-UA login got HTTP 409.
//   GET /api/devices (list, isCurrent), POST /api/devices/:id/force-remove (frontend devicesAPI.forceRemove),
//   POST /api/auth/refresh (a removal bumps the user's authorization version, which stales the access token), POST /api/auth/logout.
async function freeDeviceSlots(page, u) {
  await page.setUserAgent({ userAgent: await browser.userAgent() });
  try {
    const r = await loginInPage(page, u);
    if (r.status !== 200) return `cleanup login with the desktop UA answered HTTP ${r.status} ${r.code || ''}; nothing removed`;
    const call = async (method, path) => {
      let x = await apiInPage(page, method, path);
      if (x.status === 401) { await apiInPage(page, 'POST', '/api/auth/refresh'); x = await apiInPage(page, method, path); }
      return x;
    };
    const list = await call('GET', '/api/devices');
    const devices = list.status === 200 && list.json && Array.isArray(list.json.data) ? list.json.data : [];
    const others = devices.filter((d) => !d.isCurrent);
    let removed = 0;
    for (const d of others) {
      const x = await call('POST', `/api/devices/${d.id}/force-remove`);
      if (x.status === 200) removed += 1;
      await apiInPage(page, 'POST', '/api/auth/refresh');
    }
    await apiInPage(page, 'POST', '/api/auth/logout'); // best effort: frees the temporary desktop session as well
    return `GET /api/devices -> HTTP ${list.status}, ${devices.length} live session(s), removed ${removed}/${others.length} other(s) via force-remove`;
  } finally {
    await page.setUserAgent({ userAgent: MOBILE_UA });
  }
}

// Maps environment problems to SKIP, anything else to an Error. A phone login that hits the device limit gets one cleanup + retry.
async function signIn(h, u, lang = 'en') {
  const { page } = h;
  await page.goto(`${STG_URL}/login`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
  let r = await loginInPage(page, u);
  if (r.status === 409 && h.mobile) {
    const note = await freeDeviceSlots(page, u);
    info(`login ${u.role}`, `phone login HTTP 409 ${r.code || ''} -> ${note}; retrying the phone login once`);
    r = await loginInPage(page, u);
  }
  if (r.status === 409) throw new SkipError(`login ${u.role}: HTTP 409 ${r.code || ''} (device limit; the automatic cleanup did not free a slot) - cannot run this check`, 'SKIP(login)');
  if (r.status === 429) throw new SkipError(`login ${u.role}: HTTP 429 ${r.code || 'rate limit'} - cannot run this check`, 'SKIP(login)');
  if (r.status !== 200 || !r.user) throw new Error(`API login for ${u.role} returned HTTP ${r.status} ${r.code || ''}`);
  h.user = r.user;
  await page.evaluateOnNewDocument(preseed, { companyId: r.user.companyId, userId: r.user.id, lang });
  h.issues.console.length = 0; h.issues.http.length = 0; h.issues.search.length = 0; // login-page noise does not count
}

// Navigate to an app page, wait for the shell, fonts and network quiet. Returns the final path+query.
async function gotoApp(page, path) {
  await page.goto(STG_URL + path, { waitUntil: 'domcontentloaded', timeout: 20_000 });
  try { await page.waitForSelector('#main-content', { timeout: 20_000 }); } catch {
    const at = await page.evaluate(() => location.pathname).catch(() => '?');
    if (String(at).startsWith('/login')) throw new Error(`session lost: ${path} redirected to /login`);
    throw noSelector('#main-content', `after loading ${path}, at ${at}`);
  }
  await page.waitForNetworkIdle({ idleTime: 700, timeout: 8000, concurrency: 2 }).catch(() => {}); // like networkidle2: long-lived connections do not block
  await page.evaluate(() => (document.fonts && document.fonts.ready ? Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 4000))]) : null)).catch(() => {});
  const at = await page.evaluate(() => location.pathname + location.search);
  if (at.startsWith('/login')) throw new Error(`session lost: ${path} redirected to ${at}`);
  return at;
}

async function need(page, sel, what = sel, ms = 20_000) {
  try { return await page.waitForSelector(sel, { timeout: ms }); } catch { throw noSelector(what); }
}

// Authenticated JSON call from inside the page (cookie session + double-submit CSRF header, like the SPA).
async function apiInPage(page, method, path, body) {
  return page.evaluate(async (m, p, b) => {
    const t = (document.cookie.match(/(?:^|; )csrf-token=([^;]+)/) || [])[1];
    const res = await fetch(p, {
      method: m,
      headers: { ...(b ? { 'Content-Type': 'application/json' } : {}), ...(t ? { 'X-CSRF-Token': decodeURIComponent(t) } : {}) },
      body: b ? JSON.stringify(b) : undefined,
    });
    let json = null; try { json = await res.json(); } catch { /* not JSON */ }
    return { status: res.status, json };
  }, method, path, body || null);
}

// Close one handle's context early (groups that open several contexts keep memory low this way).
// A phone handle logs out first (POST /api/auth/logout) so its device slot is free for the next step.
async function endMobileSession(h) {
  if (!h.mobile || !h.user || h.loggedOut) return;
  h.loggedOut = true;
  await Promise.race([apiInPage(h.page, 'POST', '/api/auth/logout').catch(() => null), sleep(5000)]);
}
const closePage = async (h) => { await endMobileSession(h); await h.page.browserContext().close().catch(() => {}); };

// ======================================================================================================================
// 1. Top bar at tablet widths (bell + account button inside the viewport, not covered, no horizontal overflow)
// ======================================================================================================================
const HEADER = 'header.header-glass';

// Runs in the page. Selectors are tied to Layout.tsx: bell = aria-haspopup=dialog, account = aria-haspopup=true,
// facility switcher = aria-haspopup=listbox, tour/search buttons by their EN aria-label/title.
function headerProbe(H) {
  const iw = window.innerWidth;
  const round = (n) => Math.round(n * 10) / 10;
  const label = (el) => (el.getAttribute('aria-label') || el.getAttribute('title') || (el.textContent || '').trim() || el.tagName).slice(0, 40);
  const describe = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const shown = r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden';
    const hit = shown ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
    return {
      name: label(el), l: round(r.left), r: round(r.right), t: round(r.top), b: round(r.bottom), w: round(r.width), shown,
      hitOk: !!hit && (hit === el || el.contains(hit)),
      hit: hit ? hit.tagName.toLowerCase() + (typeof hit.className === 'string' && hit.className ? `.${hit.className.trim().split(/\s+/)[0]}` : '') : 'none',
    };
  };
  const q = (sel) => { const el = document.querySelector(sel); return el ? describe(el) : null; };
  return {
    iw, ih: window.innerHeight, sw: document.documentElement.scrollWidth,
    bell: q(`${H} button[aria-haspopup="dialog"]`),
    account: q(`${H} button[aria-haspopup="true"]`),
    facility: q(`${H} button[aria-haspopup="listbox"]`),
    crumbs: q(`${H} nav[aria-label="Breadcrumb"]`),
    tour: q(`${H} button[aria-label="Restart tour"]`),
    palette: q(`${H} button[title^="Command Palette"]`),
    controls: [...document.querySelectorAll(`${H} button, ${H} a`)].map(describe).filter((d) => d.shown),
  };
}

// Empty list = fully inside the viewport, visible and not covered by another element.
function viewportProblems(d, iw) {
  if (!d) return ['element missing'];
  const p = [];
  if (!d.shown) p.push('not displayed (display:none or zero size)');
  if (d.l < -TOL) p.push(`left=${d.l} < 0`);
  if (d.r > iw + TOL) p.push(`right=${d.r} > innerWidth=${iw}`);
  if (d.shown && !d.hitOk) p.push(`covered by ${d.hit}`);
  return p;
}
const box = (d) => (d ? `l=${d.l} r=${d.r} w=${d.w}` : 'missing');

async function headerCheck(g, role, path, widths) {
  const h = await newPage(g, { width: widths[0], height: 800 });
  await signIn(h, users[role]);
  for (const w of widths) {
    const id = `1 ${role}@${w}`;
    await item(id, async () => {
      await h.page.setViewport({ width: w, height: 800, deviceScaleFactor: 1 });
      const at = await gotoApp(h.page, path);
      await need(h.page, HEADER, `${HEADER} (top bar)`);
      await need(h.page, `${HEADER} button[aria-haspopup="dialog"]`, 'notification bell: header button[aria-haspopup="dialog"]');
      await sleep(400); // layout settle after fonts/facility name
      const m = await h.page.evaluate(headerProbe, HEADER);
      await shot(h.page, `1-${role}-${w}`);
      info(id, `page=${at} innerWidth=${m.iw} scrollWidth=${m.sw} facility="${m.facility ? m.facility.name : '-'}" ${box(m.facility)}`);
      const bellP = viewportProblems(m.bell, m.iw);
      chk(`${id} bell`, bellP.length === 0, `bell ${box(m.bell)} innerWidth=${m.iw}${bellP.length ? ` -> ${bellP.join('; ')}` : ' inside viewport, not covered'}`);
      if (!m.account) throw noSelector(`${HEADER} button[aria-haspopup="true"] (account menu button)`, `at ${w}px`);
      const accP = viewportProblems(m.account, m.iw);
      chk(`${id} account`, accP.length === 0, `account button ${box(m.account)} innerWidth=${m.iw}${accP.length ? ` -> ${accP.join('; ')}` : ' inside viewport, not covered'}`);
      chk(`${id} h-overflow`, m.sw <= m.iw, `scrollWidth=${m.sw} ${m.sw <= m.iw ? '<=' : '>'} innerWidth=${m.iw}`);
      const out = m.controls.filter((c) => c.l < -TOL || c.r > m.iw + TOL);
      chk(`${id} all-controls`, out.length === 0, `${m.controls.length} visible header controls; outside viewport: ${out.length ? out.map((c) => `"${c.name}" l=${c.l} r=${c.r}`).join(', ') : 'none'}`);
      info(id, `breadcrumb: ${m.crumbs ? `${m.crumbs.shown ? 'visible' : 'hidden'} ${box(m.crumbs)}` : 'absent'}; tour: ${m.tour && m.tour.shown ? 'visible' : 'hidden'}; search button: ${m.palette && m.palette.shown ? 'visible' : 'hidden'}`);
      if (w === 1280 && role === 'ADMIN') info('1 ADMIN@1280 breadcrumb', m.crumbs && m.crumbs.shown ? `visible ${box(m.crumbs)} (info only)` : 'NOT visible (info only, not a failure)');
      // open the account menu
      try {
        await h.page.click(`${HEADER} button[aria-haspopup="true"]`);
        await h.page.waitForSelector(`${HEADER} button[aria-haspopup="true"][aria-expanded="true"]`, { timeout: 5000 });
        const mi = await h.page.evaluate((H) => {
          const a = document.querySelector(`${H} a[href="/account"]`);
          if (!a) return null;
          const r = a.getBoundingClientRect();
          return { l: Math.round(r.left * 10) / 10, r: Math.round(r.right * 10) / 10, w: Math.round(r.width), iw: innerWidth, dev: !!document.querySelector(`${H} a[href="/devices"]`) };
        }, HEADER);
        if (!mi) skipItem(`${id} account-menu`, 'menu opened but a[href="/account"] not found in it', 'SKIP(selector)');
        else chk(`${id} account-menu`, mi.w > 0 && mi.l >= -TOL && mi.r <= mi.iw + TOL, `menu opened; My Account link l=${mi.l} r=${mi.r} innerWidth=${mi.iw}; Sessions link present=${mi.dev}`);
        await shot(h.page, `1-${role}-${w}-menu`);
        await h.page.keyboard.press('Escape').catch(() => {});
      } catch (e) {
        fail(`${id} account-menu`, `account menu did not open after click (aria-expanded stayed false): ${oneLine(e)}; button ${box(m.account)} innerWidth=${m.iw}`);
      }
    });
  }
}

await group('1', 'Top bar at 768/820/1024/1280 (ADMIN, /settings/subscription) and 768/1024 (TECHNICIAN, /work-orders)', async (g) => {
  await headerCheck(g, 'ADMIN', '/settings/subscription', [768, 820, 1024, 1280]);
}, 170_000);
await group('1T', 'Top bar for TECHNICIAN (/work-orders: /settings/subscription is ADMIN-only)', async (g) => {
  await headerCheck(g, 'TECHNICIAN', '/work-orders', [768, 1024]);
});

// Creates an OPEN UIFIX work order through the app's API (GET /api/facilities, POST /api/work-orders) and returns its id.
let uifixWorkOrderCreated = false; // set by check 2; check 4 creates one itself when check 2 could not
async function createUifixWorkOrder(page, title) {
  const fac = await apiInPage(page, 'GET', '/api/facilities');
  const list = fac.json && (Array.isArray(fac.json) ? fac.json : fac.json.data || fac.json.facilities);
  if (fac.status !== 200 || !Array.isArray(list) || !list.length) throw new Error(`GET /api/facilities -> HTTP ${fac.status}, no facility to create a work order in`);
  const created = await apiInPage(page, 'POST', '/api/work-orders', { title, type: 'CORRECTIVE', priority: 'MEDIUM', facilityId: list[0].id, status: 'OPEN' });
  const woId = created.json && created.json.data && created.json.data.id;
  if (created.status !== 201 || !woId) throw new Error(`POST /api/work-orders -> HTTP ${created.status} ${JSON.stringify((created.json && created.json.error) || '').slice(0, 120)}`);
  uifixWorkOrderCreated = true;
  return woId;
}

// ======================================================================================================================
// 2. Phone (390x844) work-order detail: action buttons inside the viewport, no horizontal overflow
// ======================================================================================================================
// Runs in the page. Header structure (WorkOrderDetail.tsx): root > [ div(back + div(h1...)), div(action buttons) ].
function woDetailProbe() {
  const iw = window.innerWidth;
  const round = (n) => Math.round(n * 10) / 10;
  const h1 = document.querySelector('#main-content h1');
  if (!h1) return { noH1: true, iw };
  const root = h1.parentElement && h1.parentElement.parentElement && h1.parentElement.parentElement.parentElement;
  const actions = root && root.children[1];
  const btns = actions
    ? [...actions.querySelectorAll('button')].map((b) => {
      const r = b.getBoundingClientRect();
      return { name: ((b.textContent || '').trim() || b.getAttribute('aria-label') || '?').slice(0, 24), l: round(r.left), r: round(r.right), w: round(r.width), h: round(r.height) };
    }).filter((b) => b.w > 0)
    : null;
  const rh = h1.getBoundingClientRect();
  return { iw, sw: document.documentElement.scrollWidth, btns, title: { text: (h1.textContent || '').slice(0, 70), l: round(rh.left), r: round(rh.right), sw: h1.scrollWidth, cw: h1.clientWidth } };
}

await group('2', 'Phone 390x844 work-order detail (ADMIN, OPEN work order UIFIX-...)', async (g) => {
  const h = await newPage(g, { width: 390, height: 844, mobile: true });
  await signIn(h, users.ADMIN);
  const stamp = Date.now().toString(36);
  // long unbroken title on purpose: WorkOrderDetail must wrap it (break-words) instead of pushing the buttons out
  const woId = await createUifixWorkOrder(h.page, `UIFIX-${stamp}-${'W'.repeat(40)}`);
  info('2', `created work order ${String(woId).slice(0, 8)}... title=UIFIX-${stamp}-W*40 status=OPEN`);
  const at = await gotoApp(h.page, `/work-orders/${woId}`);
  await need(h.page, '#main-content h1', 'work order detail #main-content h1');
  await sleep(500);
  const m = await h.page.evaluate(woDetailProbe);
  await shot(h.page, '2-phone-wo-detail');
  if (m.noH1) throw noSelector('#main-content h1');
  if (!m.btns) throw noSelector('work-order header action container (h1 -> 3rd ancestor -> children[1])', `at ${at}`);
  if (!m.btns.length) throw noSelector('action buttons (button) inside the work-order header actions', 'ADMIN should see Edit / Start work / Cancel on an OPEN order');
  const outside = m.btns.filter((b) => b.l < -TOL || b.r > m.iw + TOL);
  chk('2 action-buttons', outside.length === 0,
    `${m.btns.length} buttons [${m.btns.map((b) => `"${b.name}" l=${b.l} r=${b.r}`).join('; ')}] innerWidth=${m.iw}${outside.length ? ` -> OUTSIDE: ${outside.map((b) => `"${b.name}" right=${b.r} > innerWidth=${m.iw}`).join(', ')}` : ' all inside'}`);
  const start = m.btns.find((b) => /start work/i.test(b.name));
  if (!start) skipItem('2 start-work', `no button with text "Start work" among [${m.btns.map((b) => b.name).join(', ')}]`, 'SKIP(selector)');
  else chk('2 start-work', start.l >= -TOL && start.r <= m.iw + TOL, `"Start work" l=${start.l} r=${start.r} w=${start.w} innerWidth=${m.iw}`);
  chk('2 h-overflow', m.sw <= m.iw, `scrollWidth=${m.sw} ${m.sw <= m.iw ? '<=' : '>'} innerWidth=${m.iw}`);
  chk('2 title-wraps', m.title.r <= m.iw + TOL && m.title.sw <= m.title.cw + 1, `h1 right=${m.title.r} innerWidth=${m.iw} scrollWidth=${m.title.sw} clientWidth=${m.title.cw}`);
}, 120_000);

// ======================================================================================================================
// 3. New work-order dialog at 1280x675: footer buttons reachable (EN and TR)
// ======================================================================================================================
// Runs in the page. Footer = parent of the dialog's primary button (cancel, save as draft, create).
function modalProbe() {
  const round = (n) => Math.round(n * 10) / 10;
  const dlg = document.querySelector('#modal-portal-root [role="dialog"]');
  if (!dlg) return { noDialog: true };
  const primary = dlg.querySelector('button.btn-primary');
  if (!primary) return { noPrimary: true };
  const footer = primary.parentElement;
  const ih = window.innerHeight;
  const hitAt = (x, y, el) => { const e = document.elementFromPoint(x, y); return !!e && (e === el || el.contains(e)); };
  const btns = [...footer.querySelectorAll('button')].map((b) => {
    const r = b.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    return {
      name: (b.textContent || '').trim().slice(0, 24), t: round(r.top), b: round(r.bottom), l: round(r.left), r: round(r.right), w: round(r.width),
      hitCenter: hitAt(cx, r.top + r.height / 2, b), hitBottom: hitAt(cx, Math.min(r.bottom - 2, ih - 1), b), disabled: b.disabled,
    };
  });
  const panel = dlg.firstElementChild ? dlg.firstElementChild.getBoundingClientRect() : null;
  return {
    iw: window.innerWidth, ih, btns, rows: new Set(btns.map((b) => Math.round(b.t / 4))).size,
    hint: !!footer.querySelector('p'), panelBottom: panel ? round(panel.bottom) : null,
  };
}

function modalVerdict(id, m) {
  const bad = m.btns.filter((b) => b.b > m.ih + TOL || b.t < -TOL || !b.hitCenter || !b.hitBottom);
  chk(id, m.btns.length === 3 && bad.length === 0,
    `innerHeight=${m.ih} footerButtons=${m.btns.length} rows=${m.rows} hint=${m.hint} panelBottom=${m.panelBottom} `
    + `${m.btns.map((b) => `"${b.name}" top=${b.t} bottom=${b.b}${b.hitCenter && b.hitBottom ? '' : ' COVERED/CLIPPED'}`).join('; ')}`
    + `${bad.length ? ` -> ${bad.map((b) => (b.b > m.ih + TOL ? `"${b.name}" bottom=${b.b} > innerHeight=${m.ih}` : `"${b.name}" not reachable`)).join(', ')}` : ''}`
    + `${m.btns.length === 3 ? '' : ' -> expected 3 footer buttons (cancel, draft, create)'}`);
}

await group('3', 'New work-order dialog 1280x675 (ADMIN, EN and TR)', async (g) => {
  for (const lang of ['en', 'tr']) {
    let h;
    await item(`3 ${lang}`, async () => {
      h = await newPage(g, { width: 1280, height: 675, lang });
      await signIn(h, users.ADMIN, lang);
      await gotoApp(h.page, '/work-orders?create=true');
      await need(h.page, '#modal-portal-root [role="dialog"] button.btn-primary', 'work-order dialog footer button: #modal-portal-root [role="dialog"] button.btn-primary');
      await sleep(700); // dialog open animation
      const m1 = await h.page.evaluate(modalProbe);
      await shot(h.page, `3-${lang}-open`);
      if (m1.noPrimary) throw noSelector('button.btn-primary inside the dialog');
      modalVerdict(`3 ${lang} initial (required-fields hint shown)`, m1);
      // type a title: hint may go away, buttons enable; the footer must still be inside the viewport
      const input = await h.page.$('#modal-portal-root [role="dialog"] input[type="text"]');
      if (!input) throw noSelector('#modal-portal-root [role="dialog"] input[type="text"] (title field)');
      await input.type('UIFIX layout probe (not submitted)');
      await sleep(300);
      const m2 = await h.page.evaluate(modalProbe);
      await shot(h.page, `3-${lang}-typed`);
      modalVerdict(`3 ${lang} after typing a title`, m2);
    });
    if (h) await closePage(h);
  }
});

// ======================================================================================================================
// 4. Reports: headers translated per report type (no raw keys), numbers: stock quantities <= 3 decimals, others <= 2
// ======================================================================================================================
const REPORT_TYPES = ['inventoryStatus', 'woSummary', 'maintenanceCost', 'slaPerformance', 'equipmentHealth'];
// A translated header starts upper-case or has spaces/brackets; a raw API key is one lower-case camelCase word.
const isRawKey = (text) => text === '' || /^[a-z][A-Za-z0-9_.]*$/.test(text);

// Copied from frontend/src/i18n/locales/{en,tr}.json report.column.* and from Reports.tsx (tip 100467db). Column labels are
// resolved per report type: with no technician rows the work-order summary falls back to { category, value } status counts,
// shown as Status / Work orders; in the inventory report category is the unit (Unit / Birim).
const REPORT_COLUMN = {
  en: { name: 'Name', assigned: 'Assigned', completed: 'Completed', avgHours: 'Avg. hours', totalCost: 'Total cost', woCount: 'Work orders', month: 'Month', cost: 'Cost', consumed: 'Consumed', remaining: 'Remaining', category: 'Unit', count: 'Items', totalValue: 'Total stock', total: 'Total', met: 'Met', compliance: 'Compliance (%)', lastFailure: 'Last failure', value: 'Value', status: 'Status' },
  tr: { name: 'Ad', assigned: 'Atanan', completed: 'Tamamlanan', avgHours: 'Ort. süre (sa)', totalCost: 'Toplam maliyet', woCount: 'İş emri', month: 'Ay', cost: 'Maliyet', consumed: 'Tüketilen', remaining: 'Kalan', category: 'Birim', count: 'Kalem', totalValue: 'Toplam stok', total: 'Toplam', met: 'Karşılanan', compliance: 'Uyum (%)', lastFailure: 'Son arıza', value: 'Değer', status: 'Durum' },
};
const COLUMN_LABEL_KEY_BY_REPORT = { WO_SUMMARY: { category: 'status', value: 'woCount' } };
const API_REPORT_TYPE = { woSummary: 'WO_SUMMARY', maintenanceCost: 'MAINTENANCE_COST', inventoryStatus: 'INVENTORY_STATUS', slaPerformance: 'SLA_PERFORMANCE', equipmentHealth: 'EQUIPMENT_HEALTH' };
const QUANTITY_COLUMNS = new Set(['consumed', 'remaining', 'totalValue']); // max 3 decimals; every other number max 2
const columnLabelFor = (lang, apiType, col) => REPORT_COLUMN[lang][COLUMN_LABEL_KEY_BY_REPORT[apiType]?.[col] ?? col] ?? col;

// Runs in the page. textContent (not innerText): the header cells are upper-cased by CSS. The page holds two tables (the
// result and the saved-reports list), so every table is returned and the script picks the result table.
function reportProbe() {
  const tables = [...document.querySelectorAll('#main-content table')].map((t) => ({
    heads: [...t.querySelectorAll('thead th')].map((th) => (th.textContent || '').trim()),
    rows: [...t.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((td) => (td.textContent || '').trim())),
  }));
  const metrics = [...document.querySelectorAll('#main-content .grid p.text-xs.mb-1')].map((p) => (p.textContent || '').trim());
  return { tables, metrics };
}

// Decimals of a formatted number cell, or null when the cell is not a plain number. EN: 1,234.56  TR: 1.234,56
function decimalsOf(text, lang) {
  if (!/^-?\d[\d.,\s]*$/.test(text)) return null;
  const sep = lang === 'tr' ? ',' : '.';
  const i = text.lastIndexOf(sep);
  return i < 0 ? 0 : text.length - i - 1;
}

await group('4', 'Reports: headers and numbers (ADMIN, EN and TR, all five report types)', async (g) => {
  for (const lang of ['en', 'tr']) {
    let h;
    let ready = false;
    await item(`4 setup/${lang}`, async () => {
      h = await newPage(g, { width: 1280, height: 800, lang });
      await signIn(h, users.ADMIN, lang);
      await gotoApp(h.page, '/reports');
      await need(h.page, '#report-type', 'report type select: #report-type');
      await need(h.page, '#main-content button.btn-accent', 'generate button: #main-content button.btn-accent');
      if (!uifixWorkOrderCreated) {
        // check 2 could not create one: the work-order summary needs at least one work order (the form has no date filter by default, so today is covered)
        try {
          const id4 = await createUifixWorkOrder(h.page, `UIFIX-${Date.now().toString(36)}-reports`);
          info(`4 setup/${lang}`, `check 2 created no work order; created UIFIX-...-reports (${String(id4).slice(0, 8)}...) via POST /api/work-orders for the work-order summary`);
        } catch (e) { info(`4 setup/${lang}`, `could not create a UIFIX work order for the summary: ${oneLine(e)}`); }
      }
      await shot(h.page, `4-${lang}-reports-page`);
      ready = true;
    });
    if (!ready) { if (h) await closePage(h); continue; }
    for (const type of REPORT_TYPES) {
      const id = `4 ${type}/${lang}`;
      await item(id, async () => {
        await h.page.select('#report-type', type);
        const [resp] = await Promise.all([
          h.page.waitForResponse((r) => r.url().includes('/api/reports/generate') && r.request().method() === 'POST', { timeout: 20_000 }),
          h.page.click('#main-content button.btn-accent'),
        ]).catch((e) => { throw new Error(`generate request did not complete: ${oneLine(e)}`); });
        if (resp.status() >= 400) throw new SkipError(`report generation answered HTTP ${resp.status()} (cannot check the table)`, 'SKIP(api)');
        // Column keys the page renders = the API rows' keys (Reports.tsx normalizeGeneratedReport): response columns first, then the rest.
        const body = await resp.json().catch(() => null);
        const d = body && typeof body === 'object' ? (body.data && typeof body.data === 'object' ? body.data : body) : null;
        const hasRows = !!d && Array.isArray(d.rows);
        const apiRows = hasRows ? d.rows.filter((r) => r && typeof r === 'object' && !Array.isArray(r)) : [];
        let columns = null;
        if (apiRows.length) {
          const derived = [...new Set(apiRows.flatMap((r) => Object.keys(r)))];
          const compat = Array.isArray(d.columns) ? d.columns.filter((c) => typeof c === 'string' && c.trim() && derived.includes(c)) : [];
          columns = [...new Set([...compat, ...derived])];
        }
        const apiType = API_REPORT_TYPE[type];
        await sleep(600); // React state update after the response
        const m = await h.page.evaluate(reportProbe);
        await shot(h.page, `4-${type}-${lang}`);
        const withHeads = m.tables.filter((t) => t.heads.length);
        info(id, `api columns=${columns ? `[${columns.join(', ')}] (${apiRows.length} rows)` : hasRows ? 'none (0 rows)' : 'not in response'}; tables on page=${withHeads.length}; metricLabels=[${m.metrics.join(' | ')}]`);
        if (hasRows && !columns) throw new SkipError(`the API returned 0 rows, so no result table is shown; metric labels=[${m.metrics.join(' | ')}]`, 'SKIP(no-data)');
        if (!withHeads.length) throw new SkipError(`no result table rendered; metric labels=[${m.metrics.join(' | ')}]`, 'SKIP(no-data)');
        const expected = columns ? columns.map((c) => columnLabelFor(lang, apiType, c)) : null;
        let table = withHeads[0];
        if (expected) {
          // result table = the one whose headers hold the most expected labels (the saved-reports list is the other table)
          const overlap = (t) => expected.filter((e) => t.heads.includes(e)).length;
          table = [...withHeads].sort((a, b) => overlap(b) - overlap(a) || Number(b.heads.length === expected.length) - Number(a.heads.length === expected.length))[0];
        }
        const heads = table.heads;
        const flatHeads = expected ? heads : withHeads.flatMap((t) => t.heads);
        const raw = flatHeads.filter(isRawKey);
        chk(`${id} headers`, raw.length === 0, `header cells: ${flatHeads.map((t) => `"${t}"`).join(', ')}${raw.length ? ` -> RAW KEY: ${raw.map((t) => `"${t}"`).join(', ')}` : ' (none raw)'}`);
        if (expected) {
          const missing = expected.filter((e) => !heads.includes(e));
          const remapped = columns.filter((c) => COLUMN_LABEL_KEY_BY_REPORT[apiType]?.[c]);
          // the shared-key label that was shown before the per-type fix (e.g. "Unit" for category in the work-order summary)
          const stale = remapped.map((c) => REPORT_COLUMN[lang][c]).filter((l) => l && !expected.includes(l) && heads.includes(l));
          chk(`${id} headers-per-type`, missing.length === 0 && stale.length === 0 && heads.length === expected.length,
            `rendered=[${heads.join(' | ')}] expected=[${expected.join(' | ')}]${remapped.length ? ` (per-type labels exercised: ${remapped.map((c) => `${c}->${columnLabelFor(lang, apiType, c)}`).join(', ')})` : ' (no per-type label column in this data)'}${missing.length ? ` -> MISSING: ${missing.join(', ')}` : ''}${stale.length ? ` -> STALE shared label shown: ${stale.join(', ')}` : ''}${heads.length === expected.length ? '' : ` -> ${heads.length} header cells, expected ${expected.length}`}`);
        }
        const rawMetric = m.metrics.filter((t) => /^[a-z][A-Za-z0-9]*[A-Z]/.test(t));
        if (m.metrics.length) chk(`${id} metric-labels`, rawMetric.length === 0, `${m.metrics.length} metric labels${rawMetric.length ? ` -> RAW: ${rawMetric.join(', ')}` : ', none raw'}`);
        // decimals per column: stock quantities (consumed, remaining, totalValue) <= 3, every other numeric cell <= 2
        const quantityLabels = new Set([REPORT_COLUMN[lang].consumed, REPORT_COLUMN[lang].remaining, REPORT_COLUMN[lang].totalValue]);
        const limitAt = (i) => ((columns ? QUANTITY_COLUMNS.has(columns[i]) : quantityLabels.has(heads[i])) ? 3 : 2);
        const nums = [];
        for (const row of table.rows) {
          row.forEach((c, i) => {
            const dec = decimalsOf(c, lang);
            if (dec !== null) nums.push({ c, dec, limit: limitAt(i), col: columns ? columns[i] : heads[i] });
          });
        }
        const bad = nums.filter((x) => x.dec > x.limit);
        const maxOf = (limit) => nums.filter((x) => x.limit === limit).reduce((a, x) => Math.max(a, x.dec), 0);
        const cellTotal = table.rows.reduce((a, r) => a + r.length, 0);
        chk(`${id} decimals`, bad.length === 0, `numeric cells=${nums.length} of ${cellTotal}; max decimals: quantity columns (limit 3)=${maxOf(3)}, other columns (limit 2)=${maxOf(2)}${bad.length ? ` -> TOO MANY: ${bad.slice(0, 6).map((x) => `${x.col}="${x.c}"(${x.dec}>${x.limit})`).join(', ')}` : ''}`);
      });
    }
    await closePage(h);
  }
}, 170_000);

// ======================================================================================================================
// 5. Ctrl+K command palette: debounced record search
// ======================================================================================================================
await group('5', 'Ctrl+K palette: typing "TEST" at 40 ms/key sends 1 (max 2) /api/search requests', async (g) => {
  const h = await newPage(g, { width: 1280, height: 800 });
  await signIn(h, users.ADMIN);
  await gotoApp(h.page, '/work-orders');
  await h.page.keyboard.down('Control');
  await h.page.keyboard.press('k');
  await h.page.keyboard.up('Control');
  try {
    await h.page.waitForFunction(() => {
      const a = document.activeElement;
      return !!a && a.tagName === 'INPUT' && !!a.closest('.fixed');
    }, { timeout: 8000 });
  } catch { throw noSelector('command palette input (focused INPUT inside .fixed) after Ctrl+K'); }
  h.issues.search.length = 0;
  const answer = h.page.waitForResponse((r) => {
    try { const u = new URL(r.url()); return /^\/api(\/v1)?\/search$/.test(u.pathname) && u.searchParams.get('q') === 'TEST'; } catch { return false; }
  }, { timeout: 12_000 }).catch(() => null);
  await h.page.keyboard.type('TEST', { delay: 40 });
  await h.page.waitForNetworkIdle({ idleTime: 900, timeout: 10_000, concurrency: 2 }).catch(() => {});
  const n = h.issues.search.length;
  const qs = h.issues.search.map((s) => s.q);
  chk('5 request-count', n >= 1 && n <= 2, `${n} /api/search request(s), q=[${qs.join(', ')}] (expected 1, at most 2)${n === 0 ? ' -> palette search never fired' : ''}${n > 2 ? ' -> NOT debounced' : ''}`);
  if (n >= 1) chk('5 last-query', qs[qs.length - 1] === 'TEST', `last request q="${qs[qs.length - 1]}" (expected the full text TEST)`);
  // the list that arrived: API answer for the final text, then what the palette shows for it
  const sr = await answer;
  let total = null;
  if (!sr) fail('5 response', 'no answer to GET /api/search?q=TEST within 12 s');
  else {
    let counts5 = '';
    try {
      const j = await sr.json();
      const d = (j && j.data) || {};
      const sizes = ['workOrders', 'facilities', 'parts', 'personnel'].map((k) => (Array.isArray(d[k]) ? d[k].length : 0));
      total = sizes.reduce((a, b) => a + b, 0);
      counts5 = ` records: workOrders=${sizes[0]} facilities=${sizes[1]} parts=${sizes[2]} personnel=${sizes[3]}`;
    } catch { /* body not readable */ }
    chk('5 response', sr.status() === 200, `GET /api/search?q=TEST -> HTTP ${sr.status()}${counts5}`);
  }
  await sleep(500);
  const res = await h.page.evaluate(() => {
    const root = (document.activeElement && document.activeElement.closest('.fixed')) || document.body;
    const text = (root.textContent || '');
    const head = [...root.querySelectorAll('p')].find((p) => /^Records/.test((p.textContent || '').trim()));
    return {
      head: !!head, searching: /Searching\.\.\./i.test(text), noRecords: /No records found|No results found/.test(text),
      items: head ? head.parentElement.querySelectorAll('button').length : 0,
    };
  });
  await shot(h.page, '5-palette');
  chk('5 results-on-screen', !res.searching && (total ? res.items > 0 : res.items > 0 || res.noRecords || !res.head),
    `searching-indicator=${res.searching} recordsSection=${res.head} recordItems=${res.items} emptyMessage=${res.noRecords} (API total=${total})`);
});

// ======================================================================================================================
// 6. Invitation 409 EMAIL_ALREADY_IN_USE shows the new message and creates nothing
// ======================================================================================================================
await group('6', 'Access Management > Create user with an existing e-mail (ADMIN)', async (g) => {
  const h = await newPage(g, { width: 1280, height: 800 });
  await signIn(h, users.ADMIN);
  const countUsers = async () => {
    const r = await apiInPage(h.page, 'GET', '/api/tenant-access');
    const rows = r.json && (Array.isArray(r.json) ? r.json : r.json.data);
    return { status: r.status, total: Array.isArray(rows) ? rows.length : null, same: Array.isArray(rows) ? rows.filter((u) => String(u.email || '').toLowerCase() === users.MANAGER.email.toLowerCase()).length : null };
  };
  const before = await countUsers();
  await gotoApp(h.page, '/access-management?create=true');
  await need(h.page, '#access-email', 'create-user form field #access-email');
  await need(h.page, '#access-name', 'create-user form field #access-name');
  await sleep(500);
  await h.page.type('#access-name', 'UIFIX Duplicate Probe');
  await h.page.type('#access-email', users.MANAGER.email);
  await h.page.select('#access-role', 'VIEWER');
  const submit = await h.page.$('#modal-portal-root form button[type="submit"]');
  if (!submit) throw noSelector('#modal-portal-root form button[type="submit"] (Create user)');
  const [resp] = await Promise.all([
    h.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/tenant-access' && r.request().method() === 'POST', { timeout: 20_000 }),
    submit.click(),
  ]).catch((e) => { throw new Error(`POST /api/tenant-access did not complete: ${oneLine(e)}`); });
  const status = resp.status();
  let code = null; try { const j = await resp.json(); code = j && j.error && j.error.code; } catch { /* not JSON */ }
  chk('6 http', status === 409, `POST /api/tenant-access -> HTTP ${status}${code ? ` ${code}` : ''} (expected 409 EMAIL_ALREADY_IN_USE)`);
  await sleep(600);
  const alerts = await h.page.evaluate(() => [...document.querySelectorAll('[role="alert"]')].map((a) => (a.textContent || '').trim()).filter(Boolean));
  await shot(h.page, '6-invite-409');
  const want = EXPECT.en.emailInUse;
  const hit = alerts.find((a) => a.includes(want));
  if (!alerts.length) skipItem('6 message', '[role="alert"] with the error text not found (checked the whole document)', 'SKIP(selector)');
  else chk('6 message', !!hit, `alerts on screen: ${alerts.map((a) => `"${a.slice(0, 140)}"`).join(' | ')}${hit ? ' -> contains accessManagement.emailAlreadyInUse' : ' -> expected text accessManagement.emailAlreadyInUse NOT shown'}`);
  const after = await countUsers();
  if (before.total === null || after.total === null) skipItem('6 no-record', `GET /api/tenant-access shape not recognised (before HTTP ${before.status}, after HTTP ${after.status})`, 'SKIP(api)');
  else chk('6 no-record', before.total === after.total && before.same === after.same, `users before=${before.total} after=${after.total}; rows with that e-mail before=${before.same} after=${after.same}`);
});

// ======================================================================================================================
// 8. Personnel page: new capacity description (EN and TR)
// ======================================================================================================================
await group('8', 'Personnel page capacity text (ADMIN, EN and TR)', async (g) => {
  for (const lang of ['en', 'tr']) {
    let h;
    await item(`8 ${lang}`, async () => {
      h = await newPage(g, { width: 1280, height: 800, lang });
      await signIn(h, users.ADMIN, lang);
      await gotoApp(h.page, '/personnel');
      const want = EXPECT[lang].capacityNew;
      const start = want.slice(0, 24);
      try {
        await h.page.waitForFunction((s) => [...document.querySelectorAll('#main-content p')].some((p) => (p.textContent || '').trim().startsWith(s)
          || /could not be loaded|yüklenemedi/i.test(p.textContent || '')), { timeout: 15_000 }, start);
      } catch { throw noSelector(`#main-content p with the capacity description ("${start}...")`, 'Personnel page did not render the capacity block in 15 s'); }
      const ps = await h.page.evaluate(() => [...document.querySelectorAll('#main-content p')].map((p) => (p.textContent || '').trim()).filter(Boolean));
      await shot(h.page, `8-personnel-${lang}`);
      const found = ps.find((t) => t === want);
      const failedLoad = ps.find((t) => /could not be loaded|yüklenemedi/i.test(t));
      if (!found && failedLoad) throw new SkipError(`capacity block shows "${failedLoad}" (subscription/usage API failed), description not rendered`, 'SKIP(api)');
      const near = ps.filter((t) => t.startsWith(start.slice(0, 8)) || /Pending|Bekleyen|count toward|sayılır/i.test(t)).slice(0, 2);
      chk(`8 ${lang} description`, !!found, found ? `new text shown (${want.length} chars)` : `new text NOT found; similar paragraphs: ${near.map((t) => `"${t.slice(0, 120)}"`).join(' | ') || 'none'}`);
      if (lang === 'en') {
        const old = ps.find((t) => t.includes(EXPECT.en.capacityOldPart));
        chk('8 en old-text-gone', !old, old ? `old sentence still shown: "${old.slice(0, 100)}"` : 'old sentence "Pending and inactive accounts do not count" absent');
      }
    });
    if (h) await closePage(h);
  }
});

// ======================================================================================================================
// 9. Phone (390x844) My Account links to Sessions (/devices)
// ======================================================================================================================
// Runs in the page: where the Sessions link is and what is at its centre point (fixed/sticky bars near the bottom are listed).
function linkHitProbe() {
  const a = document.querySelector('#main-content a[href="/devices"]');
  const r = a.getBoundingClientRect();
  const ih = window.innerHeight;
  const iw = window.innerWidth;
  const round = (n) => Math.round(n * 10) / 10;
  const cx = Math.round((r.left + r.right) / 2);
  const cy = Math.round((r.top + r.bottom) / 2);
  const desc = (el) => {
    if (!el) return 'nothing (centre is outside the viewport)';
    const cls = typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).slice(0, 3).join('.')}` : '';
    const txt = (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return `${el.tagName.toLowerCase()}${cls}${txt ? ` "${txt}"` : ''}`;
  };
  const hit = cy >= 0 && cy < ih && cx >= 0 && cx < iw ? document.elementFromPoint(cx, cy) : null;
  const bars = [];
  for (const el of document.body.querySelectorAll('*')) {
    const pos = getComputedStyle(el).position;
    if (pos !== 'fixed' && pos !== 'sticky') continue;
    const b = el.getBoundingClientRect();
    if (b.width < iw * 0.5 || b.height < 20 || b.top < ih * 0.5 || b.top >= ih) continue;
    bars.push({ name: desc(el).slice(0, 60), top: round(b.top), bottom: round(b.bottom) });
  }
  return { top: round(r.top), bottom: round(r.bottom), ih, cx, cy, hit: desc(hit), ok: !!hit && (hit === a || a.contains(hit)), bars };
}

await group('9', 'Phone 390x844: My Account > Sessions link opens /devices (TECHNICIAN)', async (g) => {
  const h = await newPage(g, { width: 390, height: 844, mobile: true });
  await signIn(h, users.TECHNICIAN);
  await gotoApp(h.page, '/account');
  const pre = await h.page.evaluate((H) => {
    const a = document.querySelector(`${H} button[aria-haspopup="true"]`);
    const r = a ? a.getBoundingClientRect() : null;
    return { accountBtnShown: !!r && r.width > 0 };
  }, HEADER);
  info('9', `header account menu button visible on phone: ${pre.accountBtnShown} (expected false: that is why the link exists)`);
  await need(h.page, '#main-content a[href="/devices"]', 'Sessions link: #main-content a[href="/devices"]');
  const m = await h.page.evaluate(() => {
    const a = document.querySelector('#main-content a[href="/devices"]');
    const r = a.getBoundingClientRect();
    return { text: (a.textContent || '').trim(), l: Math.round(r.left * 10) / 10, r: Math.round(r.right * 10) / 10, w: Math.round(r.width), h: Math.round(r.height * 10) / 10, iw: innerWidth };
  });
  await shot(h.page, '9-phone-account');
  chk('9 link', m.w > 0 && m.l >= -TOL && m.r <= m.iw + TOL && m.h >= 43.5, `"${m.text}" l=${m.l} r=${m.r} w=${m.w} h=${m.h} innerWidth=${m.iw} (touch target needs h>=44)`);
  // Measure what sits at the link's centre (phone bottom bar?), first as loaded, then after scrolling the link to the middle,
  // then at the very end of the page. Covered at first = INFO (the user can scroll); covered even at the end = FAIL.
  const say = (label, p) => info('9', `${label}: link top=${p.top} bottom=${p.bottom} innerHeight=${p.ih}; fixed/sticky bars near the bottom: ${p.bars.length ? p.bars.map((b) => `${b.name} top=${b.top} bottom=${b.bottom}`).join('; ') : 'none'}; element at link centre (${p.cx},${p.cy}): ${p.hit} -> ${p.ok ? 'link itself (clickable)' : 'NOT the link (covered)'}`);
  const first = await h.page.evaluate(linkHitProbe);
  say('as loaded (no scroll)', first);
  await h.page.evaluate(() => document.querySelector('#main-content a[href="/devices"]').scrollIntoView({ block: 'center' }));
  await sleep(300);
  let at = await h.page.evaluate(linkHitProbe);
  say('after scrollIntoView(center)', at);
  if (!at.ok) {
    await h.page.evaluate(() => {
      const a = document.querySelector('#main-content a[href="/devices"]');
      a.scrollIntoView({ block: 'end' });
      window.scrollTo(0, document.documentElement.scrollHeight);
      for (let el = a.parentElement; el; el = el.parentElement) el.scrollTop = el.scrollHeight;
    });
    await sleep(300);
    at = await h.page.evaluate(linkHitProbe);
    say('after scrolling to the very end', at);
    await shot(h.page, '9-phone-account-covered');
    if (!at.ok) { fail('9 opens', `Sessions link is covered by ${at.hit} even at the end of the page (link top=${at.top} bottom=${at.bottom}, innerHeight=${at.ih}, clicking its centre (${at.cx},${at.cy}) hits that element instead)`); return; }
  }
  const httpBefore = h.issues.http.length;
  const consoleBefore = h.issues.console.length;
  await h.page.mouse.click(at.cx, at.cy); // the point just verified to be the link
  // sample the path every 100 ms for 2 s: does /devices open and stay open, or is it redirected?
  const seq = [];
  for (let i = 0; i <= 20; i += 1) {
    const path = await h.page.evaluate(() => location.pathname).catch(() => '?');
    if (!seq.length || seq[seq.length - 1].path !== path) seq.push({ t: i * 100, path });
    await sleep(100);
  }
  if (seq[seq.length - 1].path !== '/devices' && !seq.some((x) => x.path === '/devices')) {
    await h.page.waitForFunction(() => location.pathname === '/devices', { timeout: 10_000 }).catch(() => {}); // slow route chunk
    const late = await h.page.evaluate(() => location.pathname).catch(() => '?');
    if (late !== seq[seq.length - 1].path) seq.push({ t: 'later', path: late });
  }
  const finalPath = seq[seq.length - 1].path;
  const seqText = seq.map((x) => `t=${x.t}ms ${x.path}`).join(' -> ');
  if (finalPath !== '/devices') {
    const http = h.issues.http.slice(httpBefore);
    const cons = h.issues.console.slice(consoleBefore);
    info('9', `path sequence after the click: ${seqText}`);
    info('9', `4xx/5xx API answers since the click: ${http.length ? http.join(', ') : 'none'}; console errors since the click: ${cons.length ? cons.slice(0, 3).join(' || ') : 'none'}`);
    await shot(h.page, '9-phone-after-click');
    fail('9 opens', `the link was hit (element at the click point = ${at.hit}) but the path is ${finalPath} (expected /devices); ${seq.some((x) => x.path === '/devices') ? 'it was /devices for a moment and then redirected' : 'it never was /devices'}; sequence: ${seqText}`);
    return;
  }
  info('9', `path sequence after the click: ${seqText}`);
  await h.page.waitForNetworkIdle({ idleTime: 700, timeout: 8000, concurrency: 2 }).catch(() => {});
  const d = await h.page.evaluate(() => {
    const main = document.querySelector('#main-content');
    const head = main && main.querySelector('h1, h2');
    return { len: main ? (main.innerText || '').length : 0, head: head ? (head.textContent || '').trim().slice(0, 60) : '', sw: document.documentElement.scrollWidth, iw: innerWidth };
  });
  await shot(h.page, '9-phone-devices');
  chk('9 opens', d.len > 40, `path=/devices heading="${d.head}" textLength=${d.len} scrollWidth=${d.sw} innerWidth=${d.iw}`);
});

// ======================================================================================================================
// 10. Regression at 1440x900: every top-bar item visible, no console errors, no 4xx/5xx API answers
// ======================================================================================================================
await group('10', 'Regression 1440x900 (ADMIN): top bar items, console errors, 4xx/5xx', async (g) => {
  const h = await newPage(g, { width: 1440, height: 900 });
  await signIn(h, users.ADMIN);
  await gotoApp(h.page, '/');
  await gotoApp(h.page, '/work-orders'); // dashboard has no breadcrumb by design (Breadcrumbs returns null for it)
  await need(h.page, `${HEADER} button[aria-haspopup="dialog"]`, 'notification bell: header button[aria-haspopup="dialog"]');
  await sleep(500);
  const m = await h.page.evaluate(headerProbe, HEADER);
  await shot(h.page, '10-1440');
  const items = [
    ['breadcrumb', m.crumbs, 'header nav[aria-label="Breadcrumb"]'],
    ['facility switcher', m.facility, 'header button[aria-haspopup="listbox"]'],
    ['tour button', m.tour, 'header button[aria-label="Restart tour"]'],
    ['search (Ctrl K)', m.palette, 'header button[title^="Command Palette"]'],
    ['bell', m.bell, 'header button[aria-haspopup="dialog"]'],
    ['account', m.account, 'header button[aria-haspopup="true"]'],
  ];
  for (const [name, d, sel] of items) {
    if (!d) { skipItem(`10 ${name}`, `${sel} not found`, 'SKIP(selector)'); continue; }
    const p = viewportProblems(d, m.iw);
    chk(`10 ${name}`, p.length === 0, `${box(d)} innerWidth=${m.iw}${p.length ? ` -> ${p.join('; ')}` : ' visible, inside viewport, not covered'}`);
  }
  chk('10 h-overflow', m.sw <= m.iw, `scrollWidth=${m.sw} ${m.sw <= m.iw ? '<=' : '>'} innerWidth=${m.iw}`);
  chk('10 console-errors', h.issues.console.length === 0, `${h.issues.console.length} console error(s) on / and /work-orders${h.issues.console.length ? `: ${h.issues.console.slice(0, 3).join(' || ')}` : ''}`);
  chk('10 http-4xx-5xx', h.issues.http.length === 0, `${h.issues.http.length} API answer(s) >= 400${h.issues.http.length ? `: ${[...new Set(h.issues.http)].slice(0, 5).join(', ')}` : ''}`);
});

// ======================================================================================================================
// 7. (LAST) ACCOUNT_LOCKED shown in Turkish with the wait time (errors.ACCOUNT_LOCKED_RETRY), no raw code, no English text
// ======================================================================================================================
// Runs before page scripts: stand-in for the Cloudflare widget so the real login form can be submitted without egress.
// Mirrors the options the app passes (callback / reset); token = the documented dummy token the staging shim accepts.
function turnstileStub(token) {
  const callbacks = {};
  window.turnstile = {
    render(el, opts) {
      const id = `stub-${Math.random().toString(36).slice(2)}`;
      callbacks[id] = opts && opts.callback;
      setTimeout(() => { if (callbacks[id]) callbacks[id](token); }, 0);
      return id;
    },
    reset(id) { setTimeout(() => { const f = callbacks[id] || Object.values(callbacks)[0]; if (f) f(token); }, 0); },
    getResponse() { return token; },
    remove() {},
  };
}

async function openLoginTr(g, { mock = false } = {}) {
  const h = await newPage(g, { width: 1280, height: 800, lang: 'tr' });
  await h.page.evaluateOnNewDocument((l) => { try { localStorage.setItem('i18nextLng', l); } catch { /* ignore */ } }, 'tr');
  await h.page.evaluateOnNewDocument(turnstileStub, DUMMY_TURNSTILE);
  const scripted = { message: '' }; // server message of the scripted 429; the caller changes it per case
  h.scripted = scripted;
  if (mock) {
    // The login POST is answered by the script (the real counters are not touched); everything else passes through.
    await h.page.setRequestInterception(true);
    h.page.on('request', (req) => {
      if (req.method() === 'POST' && req.url().includes('/api/auth/login')) {
        req.respond({
          status: 429, contentType: 'application/json',
          body: JSON.stringify({ success: false, error: { code: 'ACCOUNT_LOCKED', message: scripted.message } }),
        }).catch(() => {});
      } else req.continue().catch(() => {});
    });
  }
  await h.page.goto(`${STG_URL}/login`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
  try { await h.page.waitForFunction(() => document.documentElement.lang === 'tr', { timeout: 15_000 }); } catch { throw noSelector('html[lang="tr"] (Turkish locale did not load)'); }
  await need(h.page, '#login-identifier', 'login field #login-identifier');
  await need(h.page, '#login-password', 'login field #login-password');
  await need(h.page, 'main form button[type="submit"]', 'login submit: main form button[type="submit"]');
  await sleep(300); // stub token callback
  return h;
}

const alertText = (page) => page.evaluate(() => {
  const a = document.querySelector('main p[role="alert"]') || document.querySelector('[role="alert"]');
  return a ? (a.textContent || '').trim() : null;
});

// Intl may put a no-break space between number and unit; compare with plain spaces.
const normSpace = (s) => (s || '').replace(/[\s  ]+/g, ' ').trim();
// Anything of the old/English lock texts: "Too many failed attempts...", "Account temporarily locked. Try again in N minutes."
const ENGLISH_LOCK = /Too many failed|temporarily locked|Try again|attempts|\bminutes?\b|\bhours?\b/i;

// Scripted 429 cases. Source: apiError.ts lockoutWaitText (minutes from the English server message; >= 60 min -> hours,
// rounded UP; no number -> plain errors.ACCOUNT_LOCKED with no wait claimed).
const LOCK_CASES = [
  { name: '15 minutes', message: 'Account temporarily locked. Try again in 15 minutes.', part: '15 dakika', want: `${EXPECT.tr.lockedHead}15 dakika${EXPECT.tr.lockedTail}` },
  { name: '90 minutes (rounded up to hours)', message: 'Account temporarily locked. Try again in 90 minutes.', part: '2 saat', want: `${EXPECT.tr.lockedHead}2 saat${EXPECT.tr.lockedTail}` },
  { name: 'no number (fallback text)', message: 'Too many failed password attempts. Try again later.', part: null, want: EXPECT.tr.lockedFallback },
];

function lockVerdictScripted(id, text, c) {
  const got = normSpace(text);
  const rawCode = /ACCOUNT_LOCKED/.test(got);
  const english = ENGLISH_LOCK.test(got);
  const exact = got === normSpace(c.want);
  const partOk = c.part ? got.includes(c.part) : !/dakika|saat/.test(got);
  chk(id, exact && partOk && !rawCode && !english,
    `screen text: "${got.slice(0, 160)}"; expected "${c.want}"${c.part ? ` (contains "${c.part}": ${partOk})` : ` (no dakika/saat: ${partOk})`}${exact ? '' : ' -> NOT the expected tr.json text'}${rawCode ? ' -> raw code visible' : ''}${english ? ' -> English text visible' : ''}`);
}

// Real lock: the wait comes from the live server message, so only the fixed part and the duration form are checked.
function lockVerdictReal(id, text) {
  const got = normSpace(text);
  const head = normSpace(EXPECT.tr.lockedHead);
  const tail = normSpace(EXPECT.tr.lockedTail);
  const rawCode = /ACCOUNT_LOCKED/.test(got);
  const english = ENGLISH_LOCK.test(got);
  const fixedOk = got.startsWith(head) && got.endsWith(tail);
  const duration = /\d+(?:[.,]\d+)?\s(dakika|saat)\b/.exec(got);
  chk(id, !rawCode && !english && fixedOk && !!duration,
    `screen text: "${got.slice(0, 160)}"; fixed part "${head} ... ${tail}": ${fixedOk}; duration expression: ${duration ? `"${duration[0]}"` : 'NONE'}${rawCode ? ' -> raw code visible' : ''}${english ? ' -> English text visible' : ''}`);
}

await group('7', 'ACCOUNT_LOCKED message in Turkish on the real login form (REQUESTER; runs last)', async (g) => {
  // 7a: mapping only, with scripted 429 ACCOUNT_LOCKED answers (independent of real lock counters and rate limits)
  let h = null;
  let ready7a = false;
  await item('7a setup (scripted 429 answers)', async () => {
    h = await openLoginTr(g, { mock: true });
    await h.page.type('#login-identifier', users.REQUESTER.email);
    await h.page.type('#login-password', 'Wrong-Password-1');
    ready7a = true;
  });
  if (ready7a) {
    let previous = null;
    for (const c of LOCK_CASES) {
      await item(`7a ${c.name}`, async () => {
        h.scripted.message = c.message;
        // The form may clear itself after a failed attempt; refill only what is empty.
        const vals = await h.page.evaluate(() => [document.querySelector('#login-identifier')?.value || '', document.querySelector('#login-password')?.value || '']);
        if (!vals[0]) await h.page.type('#login-identifier', users.REQUESTER.email);
        if (!vals[1]) await h.page.type('#login-password', 'Wrong-Password-1');
        await sleep(500); // stub Turnstile token callback after the previous attempt
        await h.page.click('main form button[type="submit"]');
        try {
          await h.page.waitForFunction((prev) => {
            const a = document.querySelector('main p[role="alert"]');
            const t = a ? (a.textContent || '').trim() : '';
            return t !== '' && t !== prev;
          }, { timeout: 10_000 }, previous);
        } catch { throw noSelector(`main p[role="alert"] (login error line) with new text after submitting the form (case "${c.name}")`); }
        await sleep(300);
        const text = await alertText(h.page);
        previous = text;
        await shot(h.page, `7a-lock-mapping-tr-${c.part ? c.part.replace(/\s/g, '') : 'nonumber'}`);
        lockVerdictScripted(`7a ${c.name} (scripted 429)`, text, c);
      });
    }
  }
  if (h) await closePage(h);

  // 7b: real lock-out, at most 8 wrong passwords
  h = null;
  await item('7b real lock-out', async () => {
    h = await openLoginTr(g);
    await h.page.type('#login-identifier', users.REQUESTER.email);
    await h.page.type('#login-password', 'Wrong-Password-1');
    const statuses = [];
    let locked = null;
    for (let i = 1; i <= 8 && !locked; i += 1) {
      const [resp] = await Promise.all([
        h.page.waitForResponse((r) => r.url().includes('/api/auth/login') && r.request().method() === 'POST', { timeout: 15_000 }),
        h.page.click('main form button[type="submit"]'),
      ]).catch((e) => { throw new SkipError(`attempt ${i}: the form sent no login request (${oneLine(e)}); statuses so far: ${statuses.join(', ') || 'none'}`, 'SKIP(form)'); });
      const status = resp.status();
      let body = null; try { body = await resp.json(); } catch { /* not JSON */ }
      const code = body && body.error && typeof body.error === 'object' ? body.error.code : null;
      statuses.push(`${status}${code ? ` ${code}` : ''}`);
      if (status === 200) throw new Error('wrong password was accepted (HTTP 200)');
      if (status === 429) locked = { status, code, body };
      await sleep(400);
    }
    if (!locked) throw new SkipError(`no 429 within 8 wrong attempts; statuses: ${statuses.join(', ')} (lock threshold not reached from this network)`, 'SKIP(lock)');
    if (locked.code !== 'ACCOUNT_LOCKED') throw new SkipError(`HTTP 429 but code=${locked.code || 'none'} (rate limiter answered, not the account lock); body=${JSON.stringify(locked.body).slice(0, 120)}; statuses: ${statuses.join(', ')}`, 'SKIP(rate-limit)');
    pass('7b api', `HTTP 429 ACCOUNT_LOCKED after ${statuses.length} attempt(s): ${statuses.join(', ')} (REQUESTER now locked for ~15-20 min from this network)`);
    await sleep(500);
    await shot(h.page, '7b-lock-real-tr');
    lockVerdictReal('7b screen (real lock)', await alertText(h.page));
  });
});

// ---- summary ----
await browser.close().catch(() => {});
console.log(`\nUIFIX SUMMARY: pass=${counts.PASS} fail=${counts.FAIL} skip=${counts.SKIP}`);
if (counts.FAIL) {
  console.log('FAILED:');
  for (const r of results.filter((x) => x.status === 'FAIL')) console.log(`  - ${r.id}: ${r.msg}`);
}
if (counts.SKIP) {
  console.log('SKIPPED:');
  for (const r of results.filter((x) => x.status === 'SKIP')) console.log(`  - ${r.id}: ${r.msg}`);
}
process.exit(counts.FAIL ? 1 : 0);
