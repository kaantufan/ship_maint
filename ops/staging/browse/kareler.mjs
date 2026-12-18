// Real-app frames + layout measurements against staging, from inside the stack:
//   ./browse.sh kareler.mjs
// Headless Chromium (puppeteer-core from the candidate image). Writes 22 fixed-name PNGs (viewport only, deviceScaleFactor 1)
// into the shots dir, English UI, and prints one `OLCUM <name> {json}` line per frame (horizontal overflow, computed fonts,
// rail colours, first .btn-primary height, elements past the right edge, console / 4xx-5xx counts since login).
// Login = the real form (flows.mjs pattern), falling back to the in-page API login when the Turnstile widget gives no token.
// Role: ADMIN (the role uifix.mjs uses for every tenant-admin view), SUPER_ADMIN only if ADMIN cannot sign in.
// Phone frames are a 390x844 viewport on the SAME desktop session (a phone-UA login hit DEVICE_LIMIT in uifix.mjs).
// Side effects: one ADMIN session (logged out at the end); the new work-order dialog is opened, never submitted.
// A frame that cannot be taken is logged (NOFRAME / SKIP) and never fails the run; only a failed login (or a throwing step) does.
import { readdirSync, statSync } from 'node:fs';
import { users, STG_URL, DUMMY_TURNSTILE, puppeteer, ensureShots, step, skip, sleep, failures } from './lib.mjs';

const FRAMES = [
  '01-giris-1440', '02-giris-390', '03-pano-acik-1440', '04-pano-koyu-1440', '05-isemri-acik-1440', '06-isemri-koyu-1440',
  '07-isemri-yeni-pencere-acik-1440', '08-isemri-ayrinti-koyu-1440', '09-komut-paleti-koyu-1440', '10-ray-daraltilmis-koyu-1440',
  '11-tablo-acik-1440', '12-ayarlar-acik-1440', '13-profil-menusu-acik-1440', '14-raporlar-koyu-1440', '15-pano-acik-390',
  '16-isemri-koyu-390', '17-diger-menu-acik-390', '18-odak-dugme-acik', '19-odak-dugme-koyu', '20-pano-acik-1024',
  '21-pano-acik-125', '22-yonetici-acik-1440', '23-pano-acik-768', '24-isemri-koyu-768',
  '25-isemri-acik-1280', '26-isemri-acik-1536', '27-isemri-acik-1920', '28-cevrimdisi-acik-768', '29-cevrimdisi-acik-1440',
  '30-cevrimdisi-acik-390',
].filter((f) => !process.env.KARELER_ONLY || process.env.KARELER_ONLY.split(',').includes(f.slice(0, 2))); // subset: see kareler-cevrimdisi.mjs
const VP = { desk: [1440, 900], phone: [390, 844], tablet: [1024, 768], zoom125: [1152, 720], t768: [768, 1024], w1280: [1280, 800], w1536: [1536, 864], w1920: [1920, 1080] };

class Skip extends Error {} // route/content absent: SKIP, not a failed frame
const oneLine = (e) => String((e && e.message) || e).split('\n')[0].slice(0, 240);
const info = (msg) => console.log(`INFO  ${msg}`);
process.on('unhandledRejection', (e) => info(`unhandledRejection - ${oneLine(e)}`));
process.on('uncaughtException', (e) => info(`uncaughtException - ${oneLine(e)}`));

const dir = ensureShots();
const skipped = [];
const noFrame = [];
console.log(`kareler: ${STG_URL}`);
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
// English, rail open. Same as uifix.mjs preseed.
function preseed(ids) {
  try {
    const key = (ns) => ['neryth:principal:v1', encodeURIComponent(ns), encodeURIComponent(ids.companyId), encodeURIComponent(ids.userId)].join(':');
    localStorage.setItem(key('onboarding'), JSON.stringify({ isComplete: true, stepIndex: 0 }));
    localStorage.setItem(key('assistant-greeting:skip'), 'true');
    localStorage.setItem('i18nextLng', 'en');
    localStorage.setItem('sidebar-collapsed', 'false');
  } catch { /* storage denied: tour/greeting may show */ }
}

// Runs in the page. Selectors are tied to Layout.tsx (aside.rail, .nav-item, .nav-fill) and index.css (.btn-primary).
function probe() {
  const iw = window.innerWidth;
  const round = (n) => Math.round(n * 10) / 10;
  const cs = (el) => getComputedStyle(el);
  const fam = (el) => cs(el).fontFamily.split(',')[0].trim().replace(/^["']|["']$/g, '');
  const bg = (el) => (el ? cs(el).backgroundColor : null);
  const shown = (el) => { const r = el.getBoundingClientRect(); const s = cs(el); return r.width > 1 && r.height > 1 && s.display !== 'none' && s.visibility !== 'hidden'; };
  const h1 = [...document.querySelectorAll('h1')].find(shown) || null;
  const rail = iw >= 768 ? document.querySelector('aside.rail') : null; // the rail is a drawer below md
  const btn = document.querySelector('.btn-primary');
  const first = [];
  let n = 0;
  for (const el of document.body.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (r.right <= iw + 0.5 || r.width < 1 || r.height < 1) continue;
    if (el.closest('[inert]') || (el.parentElement && el.parentElement.closest('svg'))) continue;
    const s = cs(el);
    if (s.display === 'none' || s.visibility === 'hidden') continue;
    // inside a scroll container that itself fits the viewport (wide table, tab strip): reachable, not cut off
    let scrollable = false;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const o = cs(p).overflowX;
      if ((o === 'auto' || o === 'scroll') && p.getBoundingClientRect().right <= iw + 0.5) { scrollable = true; break; }
    }
    if (scrollable) continue;
    n += 1;
    if (first.length < 5) {
      const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 3).join('.') : '';
      first.push(el.tagName.toLowerCase() + (cls ? `.${cls}` : ''));
    }
  }
  // top bar: a control whose ink (its box plus visible descendants, so content spilling out of a shrunken box counts)
  // intersects another control's ink
  const barOverlap = [];
  const bar = document.querySelector('header');
  if (bar) {
    const ink = (el) => {
      let { left: l, top: t, right: r, bottom: b } = el.getBoundingClientRect();
      for (const c of el.querySelectorAll('*')) {
        if (!shown(c) || cs(c).opacity === '0') continue;
        const q = c.getBoundingClientRect();
        l = Math.min(l, q.left); t = Math.min(t, q.top); r = Math.max(r, q.right); b = Math.max(b, q.bottom);
      }
      return { l, t, r, b };
    };
    const tag = (el) => (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.textContent || el.tagName).trim().slice(0, 24);
    const ctl = [...bar.querySelectorAll('button, a[href], input')].filter((el) => shown(el) && !el.closest('[inert]')).map((el) => [el, ink(el)]);
    for (let i = 0; i < ctl.length; i += 1) {
      for (let j = i + 1; j < ctl.length; j += 1) {
        const [a, A] = ctl[i];
        const [c, C] = ctl[j];
        if (a.contains(c) || c.contains(a)) continue;
        const w = Math.min(A.r, C.r) - Math.max(A.l, C.l);
        const hh = Math.min(A.b, C.b) - Math.max(A.t, C.t);
        if (w > 1 && hh > 1) barOverlap.push(`${tag(a)} x ${tag(c)} ${round(w)}px`);
      }
    }
  }
  return {
    vp: [iw, window.innerHeight],
    theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
    path: location.pathname,
    hOverflow: document.documentElement.scrollWidth - iw,
    body: { font: fam(document.body), size: cs(document.body).fontSize },
    h1: h1 ? { font: fam(h1), size: cs(h1).fontSize } : null,
    rail: rail ? {
      bg: bg(rail), active: bg(rail.querySelector('.nav-item.is-active')), fill: bg(rail.querySelector('.nav-fill')),
      idle: bg(rail.querySelector('.nav-item:not(.is-active)')),
    } : null,
    btnPrimaryH: btn ? round(btn.getBoundingClientRect().height) : null,
    pastRight: { n, first },
    barOverlap,
  };
}

// One browser context per handle. Counters follow uifix.mjs (console errors, 4xx/5xx on /api/); h.anon drops the expected
// 401s of a signed-out page, and the counters are reset right after login.
async function newPage({ width, height, anon }) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.setDefaultNavigationTimeout(30_000);
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  await page.evaluateOnNewDocument(() => { try { localStorage.setItem('i18nextLng', 'en'); } catch { /* storage denied */ } });
  const h = { page, context, anon, issues: { con: 0, http: 0, asset: 0, conFirst: null, httpFirst: null } };
  const con = (t) => { h.issues.con += 1; if (!h.issues.conFirst) h.issues.conFirst = t.slice(0, 100); };
  page.on('console', (m) => { if (m.type() === 'error' && !(h.anon && /status of 401/.test(m.text()))) con(m.text()); });
  page.on('pageerror', (e) => con(`pageerror: ${e.message}`));
  page.on('response', (r) => {
    const s = r.status();
    if (s < 400) return;
    let u; try { u = new URL(r.url()); } catch { return; }
    if (u.pathname.includes('/api/')) {
      if (h.anon && s === 401) return;
      h.issues.http += 1;
      if (!h.issues.httpFirst) h.issues.httpFirst = `${s} ${r.request().method()} ${u.pathname}`;
    } else if (u.origin === new URL(STG_URL).origin) h.issues.asset += 1;
  });
  return h;
}

const apiLogin = (page, u) => page.evaluate(async (email, password, token) => {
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

// The real form, as flows.mjs uiLogin: returns the HTTP status of the login POST, or 0 if the form never sent one.
async function formLogin(page, u) {
  await page.goto(`${STG_URL}/login`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.waitForSelector('#login-identifier', { timeout: 20_000 });
  await page.type('#login-identifier', u.email);
  await page.type('#login-password', u.password);
  try {
    await page.waitForFunction(() => { const b = document.querySelector('button[type=submit]'); return b && !b.disabled; }, { timeout: 12_000 });
  } catch { return 0; } // widget did not load (no egress): the caller falls back to the in-page API login
  const [resp] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/auth/login') && r.request().method() === 'POST', { timeout: 10_000 }),
    page.click('button[type=submit]'),
  ]).catch(() => [null]);
  return resp ? resp.status() : 0;
}

let main = null; // signed-in handle
async function signIn() {
  const tried = [];
  for (const role of ['ADMIN', 'SUPER_ADMIN']) {
    const u = users[role];
    if (!u) { tried.push(`${role}: not in the test users`); continue; }
    const h = await newPage({ width: VP.desk[0], height: VP.desk[1], anon: true });
    let how = 'form';
    let status = await formLogin(h.page, u);
    let ids = null;
    if (status === 0) {
      const r = await apiLogin(h.page, u);
      status = r.status; ids = r.user; how = 'in-page API (form sent no request: Turnstile widget gave no token)';
      if (status !== 200) tried.push(`${role}: HTTP ${status} ${r.code || ''}`.trim());
    } else if (status !== 200) tried.push(`${role}: form login HTTP ${status}`);
    if (status !== 200) { await h.context.close().catch(() => {}); continue; }
    const page = h.page;
    if (how === 'form') await page.waitForFunction(() => !location.pathname.startsWith('/login'), { timeout: 15_000 }).catch(() => {});
    if (!ids) {
      ids = await page.evaluate(async () => {
        try {
          const d = (await (await fetch('/api/auth/me')).json()).data;
          return d && d.id ? { id: d.id, companyId: d.companyId || (d.company && d.company.id) } : null;
        } catch { return null; }
      });
    }
    if (ids && ids.id && ids.companyId) {
      const arg = { userId: ids.id, companyId: ids.companyId };
      await page.evaluateOnNewDocument(preseed, arg);
      await page.evaluate(preseed, arg).catch(() => {});
    } else info(`login ${role}: user/company id not found, tour and greeting are not pre-dismissed`);
    h.anon = false;
    Object.assign(h.issues, { con: 0, http: 0, asset: 0, conFirst: null, httpFirst: null }); // login-page noise does not count
    main = h;
    return `role=${role}; via ${how}`;
  }
  throw new Error(`no tenant role could sign in (${tried.join('; ')})`);
}

async function logout(h) {
  await Promise.race([
    h.page.evaluate(async () => {
      const t = (document.cookie.match(/(?:^|; )csrf-token=([^;]+)/) || [])[1];
      return (await fetch('/api/auth/logout', { method: 'POST', headers: t ? { 'X-CSRF-Token': decodeURIComponent(t) } : {} })).status;
    }).catch(() => null),
    sleep(5000),
  ]);
}

// Theme: the header toggle (real user path; its title is "Switch to <dark|light> theme"), else the key hooks/useTheme.ts stores + reload.
async function ensureTheme(h, want) {
  const { page } = h;
  const settled = () => page.waitForFunction((w) => {
    const c = document.documentElement.classList;
    return c.contains('dark') === (w === 'dark') && !c.contains('theme-switching');
  }, { timeout: 4000 }, want);
  const stored = await page.evaluate(() => localStorage.getItem('theme-preference')).catch(() => null);
  if ((stored || 'light') === want) { try { await settled(); return; } catch { /* fall through to the toggle */ } }
  const toggle = await page.$(`header button[title="Switch to ${want} theme"]`);
  if (toggle) { await toggle.click(); try { await settled(); return; } catch { /* fall through to storage */ } }
  await page.evaluate((w) => localStorage.setItem('theme-preference', w), want);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#main-content', { timeout: 25_000 });
  await settled();
}

// Navigate to an app page (full load), check the route exists for this role, apply the theme.
async function go(h, path, theme) {
  const { page } = h;
  await page.goto(STG_URL + path, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  try { await page.waitForSelector('#main-content', { timeout: 25_000 }); } catch {
    const at = await page.evaluate(() => location.pathname).catch(() => '?');
    throw new Error(String(at).startsWith('/login') ? `session lost: ${path} redirected to /login` : `#main-content not found at ${at}`);
  }
  const at = await page.evaluate(() => location.pathname + location.search);
  if (at.split('?')[0] !== path.split('?')[0]) throw new Skip(`${path} redirected to ${at} (route missing or not allowed for this role)`);
  await page.waitForSelector('#main-content h1', { timeout: 8000 }).catch(() => {});
  if (theme) await ensureTheme(h, theme);
  return at;
}

async function measure(h, name) {
  let m;
  try { m = await h.page.evaluate(probe); } catch (e) { console.log(`OLCUM ${name} ${JSON.stringify({ error: oneLine(e) })}`); return; }
  const { con, http, asset, conFirst, httpFirst } = h.issues;
  Object.assign(m, { con, http, httpAsset: asset });
  if (conFirst) m.conFirst = conFirst;
  if (httpFirst) m.httpFirst = httpFirst;
  console.log(`OLCUM ${name} ${JSON.stringify(m)}`);
}

// Settle (network quiet, fonts, 600 ms for animations; reduced motion is NOT set), measure, then write the PNG.
async function shoot(h, name, { clip } = {}) {
  const { page } = h;
  await page.mouse.move(0, 0); // no hover residue from the last click
  await page.waitForNetworkIdle({ idleTime: 500, timeout: 6000, concurrency: 2 }).catch(() => {});
  await page.evaluate(() => (document.fonts && document.fonts.ready ? Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 4000))]) : null)).catch(() => {});
  await sleep(600);
  await measure(h, name);
  const opts = { path: `${dir}/${name}.png`, type: 'png', captureBeyondViewport: false };
  if (clip) opts.clip = await clip();
  await page.screenshot(opts);
}

// One frame = one try/catch. fn(name) navigates, prepares the state and calls shoot().
async function take(id, fn) {
  const name = FRAMES.find((f) => f.startsWith(`${id}-`));
  if (!name) return; // not in this run's subset
  try {
    await fn(name);
    console.log(`SHOT  ${name}`);
  } catch (e) {
    if (e instanceof Skip) { skipped.push(name); skip(name, e.message); } else { noFrame.push(name); console.log(`NOFRAME  ${name} - ${oneLine(e)}`); }
  }
}
const setVp = (h, [width, height]) => h.page.setViewport({ width, height, deviceScaleFactor: 1 });
const plain = (path, theme) => async (name) => { await go(main, path, theme); await shoot(main, name); };

// Focus ring: reach the page's primary button with the Tab key (keyboard modality => :focus-visible), clip ~360x160 around it.
async function focusFrame(h, name, path, theme) {
  const { page } = h;
  await go(h, path, theme);
  const sel = '#main-content .btn-primary';
  if (!(await page.$(sel))) throw new Skip(`${sel} not found on ${path}`);
  await page.evaluate((s) => document.querySelector(s).setAttribute('data-kareler-focus', ''), sel);
  const title = await page.$('#main-content h1');
  if (title) await title.click().catch(() => {}); // sequential-focus start point next to the heading
  else await page.evaluate(() => document.activeElement && document.activeElement.blur());
  let fv = null;
  for (let i = 0; i < 60 && fv === null; i += 1) {
    await page.keyboard.press('Tab');
    fv = await page.evaluate(() => { const a = document.activeElement; return a && a.hasAttribute('data-kareler-focus') ? a.matches(':focus-visible') : null; });
  }
  if (fv === null) throw new Error(`Tab did not reach ${sel} within 60 presses`);
  info(`${name} - Tab reached ${sel}, :focus-visible=${fv}`);
  if (!fv) throw new Error(`${sel} is focused but :focus-visible does not match`);
  await shoot(h, name, {
    clip: () => page.evaluate(() => {
      const r = document.querySelector('[data-kareler-focus]').getBoundingClientRect();
      const W = 360; const H = 160;
      const x = Math.max(0, Math.min(window.innerWidth - W, r.left + r.width / 2 - W / 2));
      const y = Math.max(0, Math.min(window.innerHeight - H, r.top + r.height / 2 - H / 2));
      return { x: Math.round(x + window.scrollX), y: Math.round(y + window.scrollY), width: W, height: H }; // document coordinates
    }),
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// 1. Login page, signed out (own context per viewport so the logo intro plays fresh)
await step('01-02 login page, signed out (1440x900 and 390x844)', async () => {
  for (const [id, vp] of [['01', VP.desk], ['02', VP.phone]]) {
    const h = await newPage({ width: vp[0], height: vp[1], anon: true });
    await take(id, async (name) => {
      await h.page.goto(`${STG_URL}/login`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await h.page.waitForSelector('#login-identifier', { timeout: 20_000 });
      await sleep(1500); // NerythLogo state="intro" plays once after mount
      await shoot(h, name);
    });
    await h.context.close().catch(() => {});
  }
});

// 2. Sign in (ADMIN), then everything else
const signedIn = await step('login ADMIN (form, fallback in-page API)', signIn);
if (!signedIn) {
  for (const name of FRAMES.slice(2)) { skipped.push(name); skip(name, 'login failed, no signed-in frames'); }
} else {
  const h = main;

  await step('1440 light: 03 05 18 07 11 12 13', async () => {
    await setVp(h, VP.desk);
    await take('03', plain('/', 'light'));
    await take('05', plain('/work-orders', 'light'));
    await take('18', (name) => focusFrame(h, name, '/work-orders', 'light'));
    await take('07', async (name) => {
      await go(h, '/work-orders', 'light');
      const create = await h.page.$('#main-content .btn-primary');
      if (create) await create.click(); else await go(h, '/work-orders?create=true', 'light'); // same switch as uifix.mjs
      try { await h.page.waitForSelector('#modal-portal-root [role="dialog"]', { timeout: 8000 }); } catch {
        throw new Error('#modal-portal-root [role="dialog"] did not appear');
      }
      await sleep(700); // dialog open animation
      await shoot(h, name);
    });
    await take('11', async (name) => {
      let emptyTable = null;
      for (const path of ['/inventory', '/assets', '/maintenance']) {
        try { await go(h, path, 'light'); } catch (e) { if (e instanceof Skip) continue; throw e; }
        const t = await h.page.evaluate(() => ({ tables: document.querySelectorAll('#main-content table').length, rows: document.querySelectorAll('#main-content table tbody tr').length }));
        if (t.tables && t.rows) { await shoot(h, name); return; }
        if (t.tables && !emptyTable) emptyTable = path;
      }
      if (!emptyTable) throw new Skip('no #main-content table on /inventory, /assets, /maintenance');
      await go(h, emptyTable, 'light');
      info(`${name} - no table with rows found, using the empty table at ${emptyTable}`);
      await shoot(h, name);
    });
    await take('12', async (name) => {
      await go(h, '/settings', 'light');
      if (!(await h.page.$('#main-content [role="tablist"]'))) info(`${name} - no [role=tablist] on /settings (frame still taken)`);
      await shoot(h, name);
    });
    await take('13', async (name) => {
      await go(h, '/', 'light');
      const trigger = (await h.page.evaluateHandle(() => {
        const all = [...document.querySelectorAll('header button[aria-haspopup="true"]')];
        return all.find((b) => /account/i.test(b.getAttribute('aria-label') || '')) || all[0] || null;
      })).asElement();
      if (!trigger) throw new Skip('no header button[aria-haspopup="true"] (account menu)');
      await trigger.click();
      await h.page.waitForSelector('header .dropdown-glass', { visible: true, timeout: 5000 });
      await shoot(h, name);
    });
  });

  await step('1024 and 1152x720 light: 20 21', async () => {
    await setVp(h, VP.tablet);
    await take('20', plain('/', 'light'));
    await setVp(h, VP.zoom125); // CSS-zoom equivalent of 125 % on 1440x900
    await take('21', plain('/', 'light'));
    await setVp(h, VP.t768); // tablet portrait: the width where the top bar is tightest
    await take('23', plain('/', 'light'));
    await take('24', plain('/work-orders', 'dark'));
  });

  await step('390x844: 15 17 light, 16 dark', async () => {
    await setVp(h, VP.phone);
    await take('15', plain('/', 'light'));
    await take('17', async (name) => {
      await go(h, '/', 'light');
      const more = await h.page.$('nav[aria-label="Mobile bottom navigation"] button[aria-expanded]') || await h.page.$('button[aria-label="More"]');
      if (!more) throw new Skip('no bottom-nav More button');
      await more.click();
      await h.page.waitForSelector('div.dropdown-glass', { visible: true, timeout: 5000 });
      await shoot(h, name);
    });
    await take('16', plain('/work-orders', 'dark'));
  });

  await step('1440 dark: 04 06 19 08 09 10 14', async () => {
    await setVp(h, VP.desk);
    await take('04', plain('/', 'dark'));
    await take('06', plain('/work-orders', 'dark'));
    await take('19', (name) => focusFrame(h, name, '/work-orders', 'dark'));
    await take('08', async (name) => {
      await go(h, '/work-orders', 'dark');
      const href = await h.page.evaluate(() => {
        const a = [...document.querySelectorAll('#main-content a[href^="/work-orders/"]')]
          .find((x) => /^\/work-orders\/(?!new$|create$)[^/?#]+$/.test(x.getAttribute('href')));
        return a ? a.getAttribute('href') : null;
      });
      if (!href) throw new Skip('the work-order list has no row link /work-orders/<id> (empty list?)');
      await go(h, href, 'dark');
      await shoot(h, name);
    });
    await take('09', async (name) => {
      await go(h, '/', 'dark');
      const input = 'input[placeholder="Search commands..."]';
      const bar = await h.page.$('header button.searchbar');
      if (bar) await bar.click();
      try { await h.page.waitForSelector(input, { visible: true, timeout: 5000 }); } catch {
        await h.page.keyboard.down('Control'); await h.page.keyboard.press('KeyK'); await h.page.keyboard.up('Control'); // Ctrl+K fallback
        await h.page.waitForSelector(input, { visible: true, timeout: 5000 });
      }
      await shoot(h, name);
    });
    await take('10', async (name) => {
      await go(h, '/', 'dark');
      const fold = (await h.page.evaluateHandle(() => {
        const rail = document.querySelector('aside.rail');
        if (!rail) return null;
        return rail.querySelector('div.md\\:block > button') || [...rail.querySelectorAll('button')].find((b) => /collaps|expand/i.test(b.getAttribute('aria-label') || '')) || null;
      })).asElement();
      if (!fold) throw new Skip('no collapse button in aside.rail');
      await fold.click();
      try { await h.page.waitForSelector('aside.rail.sidebar-collapsed', { timeout: 5000 }); } catch { throw new Error('aside.rail.sidebar-collapsed never appeared after the click'); }
      await shoot(h, name); // no need to unfold: preseed() resets sidebar-collapsed on the next page load
    });
    await take('14', plain('/reports', 'dark'));
  });

  await step('wide light: 25 26 27; offline label: 28 29 30', async () => {
    await setVp(h, VP.w1280); // xl: the search turns from an icon into a field here
    await take('25', plain('/work-orders', 'light'));
    await setVp(h, VP.w1536); // 2xl: breadcrumb and the sync label show together
    await take('26', plain('/work-orders', 'light'));
    await setVp(h, VP.w1920);
    await take('27', plain('/work-orders', 'light'));
    // offline frames come last: their failed requests would count against every frame after them
    const offline = (path) => async (name) => {
      await go(h, path, 'light');
      // the app's network store follows navigator.onLine and the offline event; page.setOfflineMode() did not flip it in this
      // Chromium, so the state is set in the page (layout check only; the next full page load restores it)
      await h.page.evaluate(() => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
        window.dispatchEvent(new Event('offline'));
      });
      await sleep(600);
      await shoot(h, name);
    };
    await setVp(h, VP.t768);
    await take('28', offline('/work-orders'));
    await setVp(h, VP.desk);
    await take('29', offline('/work-orders'));
    await setVp(h, VP.phone);
    await take('30', offline('/'));
    await setVp(h, VP.desk);
    await h.page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {}); // back online before logout
  });

  await take('22', async () => { // flows.mjs: "Not covered: passkey/admin console"; README: "Admin console: none"
    throw new Skip('no platform-admin login path: the admin console is the SPA on host admin.<APP_DOMAIN> (not provisioned here, see README) and the test users are tenant roles only');
  });

  await logout(h);
}

// ---- summary ----
await browser.close().catch(() => {});
const files = readdirSync(dir).filter((f) => f.endsWith('.png')).sort();
const accounted = new Set([...files.map((f) => f.replace(/\.png$/, '')), ...skipped, ...noFrame]);
const missing = FRAMES.filter((f) => !accounted.has(f));
console.log(`\nKARELER SUMMARY: frames=${files.length}/${FRAMES.length} skipped=${skipped.length} noframe=${noFrame.length} steps_failed=${failures()}`);
console.log(`dir: ${dir}`);
if (skipped.length) console.log(`SKIPPED: ${skipped.join(', ')}`);
if (noFrame.length) console.log(`NOFRAME: ${noFrame.join(', ')}`);
if (missing.length) console.log(`UNACCOUNTED (script bug): ${missing.join(', ')}`);
for (const f of files) console.log(`KARE ${f} ${statSync(`${dir}/${f}`).size}`);
process.exit(failures() ? 1 : 0);
