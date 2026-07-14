import { expect, test } from '@playwright/test';

const PUBLIC_ROUTES = [
  '/tr/',
  '/tr/urun/',
  '/tr/cozumler/',
  '/tr/fiyatlandirma/',
  '/tr/kaynaklar/',
  '/tr/hakkimizda/',
  '/tr/iletisim/',
  '/en/',
  '/en/product/',
  '/en/solutions/',
  '/en/pricing/',
  '/en/resources/',
  '/en/about/',
  '/en/contact/',
] as const;

const LEGACY_REDIRECTS = [
  ['/urun.html', '/tr/urun/'],
  ['/cozumler.html', '/tr/cozumler/'],
  ['/fiyatlandirma.html', '/tr/fiyatlandirma/'],
  ['/kaynaklar.html', '/tr/kaynaklar/'],
  ['/hakkimizda.html', '/tr/hakkimizda/'],
  ['/iletisim.html', '/tr/iletisim/'],
  ['/en/product.html', '/en/product/'],
  ['/en/sectors.html', '/en/solutions/'],
  ['/en/pricing.html', '/en/pricing/'],
  ['/en/resources.html', '/en/resources/'],
  ['/en/about.html', '/en/about/'],
  ['/en/contact.html', '/en/contact/'],
] as const;

async function inspectViewport(page) {
  return page.evaluate(() => {
    const viewport = { width: document.documentElement.clientWidth, height: window.innerHeight };
    const visible = (element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none'
        && style.visibility !== 'hidden'
        && Number.parseFloat(style.opacity || '1') > 0
        && rect.width > 0
        && rect.height > 0;
    };
    const controls = [...document.querySelectorAll('a[href], button, input, select, textarea, [role="tab"]')]
      .filter((element) => {
        if (!visible(element)) return false;
        const rect = element.getBoundingClientRect();
        return rect.right >= -1 && rect.left <= viewport.width + 1;
      })
      .filter((element) => {
        let ancestor = element.parentElement;
        while (ancestor) {
          const style = getComputedStyle(ancestor);
          if ((style.overflowX === 'auto' || style.overflowX === 'scroll') && ancestor.scrollWidth > ancestor.clientWidth + 1) return false;
          ancestor = ancestor.parentElement;
        }
        return true;
      })
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          label: element.getAttribute('aria-label') || element.textContent?.trim().replace(/\s+/g, ' ').slice(0, 60),
          left: rect.left,
          right: rect.right,
        };
      })
      .filter((rect) => rect.left < -1 || rect.right > viewport.width + 1);
    return {
      clientWidth: viewport.width,
      scrollWidth: document.documentElement.scrollWidth,
      controls,
    };
  });
}

test('the canonical public route matrix renders one heading without viewport overflow', async ({ page }) => {
  for (const route of PUBLIC_ROUTES) {
    await page.goto(route, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('main')).toBeVisible();
    await expect(page.locator('h1')).toHaveCount(1);
    const metrics = await inspectViewport(page);
    expect(metrics.scrollWidth, `${route} has horizontal overflow`).toBeLessThanOrEqual(metrics.clientWidth + 1);
    expect(metrics.controls, `${route} has a viewport-crossing control`).toEqual([]);
  }
});

test('the server emits the production CSP and rejects traversal', async ({ request }) => {
  const root = await request.get('/');
  expect(root.status()).toBe(200);
  const headers = root.headers();
  expect(headers['content-security-policy']).toBe("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; manifest-src 'self'");
  expect(headers['permissions-policy']).toContain('camera=()');
  expect(headers['permissions-policy']).toContain('geolocation=()');
  expect(headers['referrer-policy']).toBe('no-referrer');
  expect(root.headers()['x-content-type-options']).toBe('nosniff');
  expect(await root.text()).toContain('<html lang="tr">');

  const head = await request.head('/tr/');
  expect(head.status()).toBe(200);
  expect(await head.body()).toHaveLength(0);
  const post = await request.post('/tr/');
  expect(post.status()).toBe(405);
  expect(post.headers()['allow']).toBe('GET, HEAD');

  const traversal = await request.get('/%2e%2e%2fpackage.json');
  expect(traversal.status()).toBe(403);
  expect(await traversal.text()).not.toContain('"scripts"');
});

test('canonical HTML stays compatible with the strict self-hosted CSP', async ({ request }) => {
  for (const route of PUBLIC_ROUTES) {
    const response = await request.get(route);
    expect(response.status(), `${route} did not render`).toBe(200);
    expect(response.headers()['content-security-policy']).toContain("script-src 'self'");
    const html = await response.text();
    expect(html, `${route} contains an inline script`).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
    expect(html, `${route} contains an inline style block`).not.toMatch(/<style\b/i);
    expect(html, `${route} contains an inline style attribute`).not.toMatch(/\sstyle\s*=/i);
    expect(html, `${route} contains an unapproved origin`).not.toMatch(/https?:\/\/(?!neryth\.com|app\.neryth\.com|schema\.org|www\.w3\.org)/i);
  }
});

test('browser smoke has no CSP, module, or page errors on every canonical route', async ({ page }) => {
  const failures: string[] = [];
  const externalRequests: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || /blocked|refused|CSP|module/i.test(message.text())) failures.push(`console:${message.text()}`);
  });
  page.on('pageerror', (error) => failures.push(`page:${error.message}`));
  page.on('requestfailed', (request) => failures.push(`request:${request.url()} ${request.failure()?.errorText ?? ''}`));
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin !== 'http://127.0.0.1:4176') externalRequests.push(request.url());
  });

  for (const route of PUBLIC_ROUTES) {
    await page.goto(route, { waitUntil: 'networkidle' });
    await expect(page.locator('main')).toBeVisible();
  }
  expect(failures).toEqual([]);
  expect(externalRequests).toEqual([]);
});

test('sector atlas exposes all sectors and supports APG arrow navigation', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) < 1121, 'desktop APG tabs are replaced by the mobile sector select');
  await page.goto('/tr/cozumler/');
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveCount(11);
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await tabs.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(1)).toBeFocused();
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'false');
  const controlled = await tabs.nth(1).getAttribute('aria-controls');
  await expect(controlled).toBeTruthy();
  await expect(page.locator(`#${controlled}`)).toBeVisible();
  await page.keyboard.press('End');
  await expect(tabs.last()).toBeFocused();
  await page.keyboard.press('Home');
  await expect(tabs.first()).toBeFocused();
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
});

test('all sector panels remain crawlable without JavaScript', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('/tr/cozumler/');
  const panels = page.locator('[data-sector-panel]');
  await expect(panels).toHaveCount(11);
  for (let index = 0; index < 11; index += 1) await expect(panels.nth(index)).toBeVisible();
  await expect(page.locator('.site-nav')).toBeVisible();
  await expect(page.locator('footer')).toBeVisible();
  await context.close();
});

test('featured sector links land on the matching panel without JavaScript', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const source = await context.newPage();
  await source.goto('/tr/');
  const hrefs = await source.locator('.sector-atlas--compact .sector-feature-card').evaluateAll((cards) => cards.map((card) => card.getAttribute('href')));
  expect(hrefs).toHaveLength(5);
  for (const href of hrefs) {
    expect(href).toMatch(/^\/tr\/cozumler\/#sector-panel-[a-z-]+$/);
    const target = await context.newPage();
    await target.goto(href!);
    const panelId = new URL(href!, 'http://127.0.0.1:4176').hash.slice(1);
    await expect(target.locator(`[id="${panelId}"]`)).toBeVisible();
    await target.close();
  }
  await context.close();
});

test('sector deep links activate the selected panel', async ({ page }) => {
  await page.goto('/tr/cozumler/#sector-panel-water');
  const panel = page.locator('[data-sector-panel="water"]');
  await expect(panel).toBeVisible();
  await expect(page.locator('[data-sector-tab="water"]')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('[data-sector-atlas]')).toHaveAttribute('data-enhanced', 'true');
});

test('skip link and mobile navigation preserve keyboard focus', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/tr/');

  await page.keyboard.press('Tab');
  await expect(page.locator('.skip-link')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main-content')).toBeFocused();

  const trigger = page.locator('[data-nav-trigger]');
  const drawer = page.locator('[data-nav-drawer]');
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(drawer).toBeVisible();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(drawer).toHaveAttribute('aria-modal', 'true');
  await expect(page.locator('body')).toHaveCSS('overflow', 'hidden');
  const controls = drawer.locator('a[href], button:not([disabled])');
  const first = controls.first();
  const last = controls.last();
  await expect(first).toBeFocused();
  await last.focus();
  await page.keyboard.press('Tab');
  await expect(first).toBeFocused();
  await first.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(last).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toBeFocused();
  await expect(drawer).not.toHaveAttribute('aria-modal');
  await expect(page.locator('body')).not.toHaveCSS('overflow', 'hidden');
});

test('static navigation and content remain available when JavaScript is disabled', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto('/tr/');
  await expect(page.locator('html')).not.toHaveAttribute('data-js', 'true');
  await expect(page.locator('.site-nav')).toBeVisible();
  await expect(page.locator('.site-nav a[href]')).toHaveCount(9);
  await expect(page.locator('main')).toBeVisible();
  await expect(page.locator('footer')).toBeVisible();
  await expect(page.locator('[data-footer-disclosure]')).toHaveCount(2);
  for (const disclosure of await page.locator('[data-footer-disclosure]').all()) await expect(disclosure).toHaveAttribute('open', '');
  await context.close();
});

test('every canonical route keeps its main content and chrome without JavaScript', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: testInfo.project.use.viewport });
  const page = await context.newPage();
  for (const route of PUBLIC_ROUTES) {
    await page.goto(route);
    await expect(page.locator('main')).toBeVisible();
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('.site-header')).toBeVisible();
    await expect(page.locator('.site-footer')).toBeVisible();
  }
  await context.close();
});

test('product proof stays synthetic and uses the production application origin', async ({ page }) => {
  await page.goto('/tr/urun/');
  await expect(page.locator('.product-step')).toHaveCount(8);
  await expect(page.locator('[data-product-proof-panel]')).toHaveCount(4);
  await expect(page.locator('body')).toContainText('Sentetik');
  await expect(page.locator('body')).not.toContainText(/\blive\b/i);
  await expect(page.locator('body')).not.toContainText(/neryth\.app|app\.neryth\.io/i);
  await expect(page.locator('a[href="https://app.neryth.com/login"]')).toHaveCount(4);
});

test('product tabs are user-controlled, keyboard operable, and never autoplay', async ({ page }) => {
  await page.goto('/tr/urun/');
  const tabs = page.locator('[data-product-proof-tab]');
  await expect(tabs).toHaveCount(4);
  await expect(page.locator('[data-product-proof-panel] .eyebrow')).toHaveText([
    'Sentetik demo verisi', 'Sentetik demo verisi', 'Sentetik demo verisi', 'Sentetik demo verisi',
  ]);
  await tabs.nth(1).click();
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  const selectedBeforeWait = await tabs.evaluateAll((nodes) => nodes.findIndex((node) => node.getAttribute('aria-selected') === 'true'));
  await page.waitForTimeout(700);
  const selectedAfterWait = await tabs.evaluateAll((nodes) => nodes.findIndex((node) => node.getAttribute('aria-selected') === 'true'));
  expect(selectedAfterWait).toBe(selectedBeforeWait);
  await tabs.nth(1).focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(2)).toBeFocused();
  await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('[data-product-proof-panel][data-proof-active="true"]')).toHaveCount(1);
});

test('home sector teaser links to the full canonical atlas', async ({ page }) => {
  await page.goto('/tr/');
  await expect(page.locator('.sector-atlas--compact .sector-feature-card')).toHaveCount(5);
  await expect(page.locator('.sector-atlas--compact a[href="/tr/cozumler/"]')).toHaveCount(1);
});

test('desktop chrome exposes one visible language switch', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) < 1121, 'mobile and tablet language switch lives in the drawer');
  await page.goto('/tr/');
  await expect(page.locator('.site-header .language-link:visible')).toHaveCount(1);
});

test('contact route uses a truthful editable email draft without a fake form', async ({ page }) => {
  await page.goto('/tr/iletisim/');
  await expect(page.locator('form')).toHaveCount(0);
  const demoLink = page.locator('.page-intro--contact a[href^="mailto:sales@neryth.com"]');
  await expect(demoLink.first()).toBeVisible();
  await expect(demoLink.first()).toHaveAttribute('href', /subject=Neryth(%20|\+)Demo(%20|\+)Talebi/);
  await expect(page.locator('a[href*="5555555555"]')).toHaveCount(0);
  await expect(page.locator('body')).toContainText('taslak');
});

test('all email actions use only the URL-safe central sales mailbox and collect no PII', async ({ page }) => {
  for (const route of PUBLIC_ROUTES) {
    await page.goto(route);
    await expect(page.locator('form, input, textarea, select[name], iframe')).toHaveCount(0);
    const hrefs = await page.locator('a[href^="mailto:"]').evaluateAll((links) => links.map((link) => link.getAttribute('href')));
    expect(hrefs.length, `${route} has no email action`).toBeGreaterThan(0);
    for (const href of hrefs) {
      expect(href).toMatch(/^mailto:sales@neryth\.com(?:\?|$)/);
      expect(href).not.toMatch(/[\r\n <>"']/);
      const parsed = new URL(href!.replaceAll('&amp;', '&'));
      expect(parsed.pathname).toBe('sales@neryth.com');
    }
  }
});

test('pricing route states private beta without fabricated tiers', async ({ page }) => {
  await page.goto('/tr/fiyatlandirma/');
  await expect(page.locator('.beta-badge')).toContainText('Özel beta');
  await expect(page.locator('.honest-scope__item')).toHaveCount(3);
  await expect(page.locator('body')).toContainText('Kapsam üç temel girdiye');
  await expect(page.locator('body')).not.toContainText(/\/ay|indirim|otomatik yenileme|coming soon|placeholder/i);
  await expect(page.locator('body')).not.toContainText(/€\s?\d|\$\s?\d|₺\s?\d/);
});

test('resources route contains only real local evaluator destinations', async ({ page }) => {
  await page.goto('/tr/kaynaklar/');
  const links = page.locator('.resource-path__list a');
  await expect(links).toHaveCount(3);
  for (let index = 0; index < 3; index += 1) {
    const href = await links.nth(index).getAttribute('href');
    expect(href).toMatch(/^\/tr\/(?:urun|cozumler|fiyatlandirma)\/$/);
  }
  await expect(page.locator('body')).not.toContainText(/coming soon|placeholder|yakında|çok yakında/i);
});

test('resources evaluator links keep labels readable at the narrow mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/tr/kaynaklar/');
  const metrics = await page.locator('.resource-path__list a').evaluateAll((links) => links.map((link) => {
    const spans = Array.from(link.children).map((child) => child.getBoundingClientRect());
    const linkRect = link.getBoundingClientRect();
    return {
      childCount: spans.length,
      linkWidth: linkRect.width,
      labelEnd: spans[0]?.right ?? 0,
      arrowStart: spans[1]?.left ?? 0,
      arrowEnd: spans[1]?.right ?? 0,
      linkEnd: linkRect.right,
      scrollWidth: link.scrollWidth,
      clientWidth: link.clientWidth,
    };
  }));
  expect(metrics).toHaveLength(3);
  for (const metric of metrics) {
    expect(metric.childCount).toBe(2);
    expect(metric.linkWidth).toBeGreaterThan(0);
    expect(metric.labelEnd).toBeLessThanOrEqual(metric.arrowStart + 0.5);
    expect(metric.arrowEnd).toBeLessThanOrEqual(metric.linkEnd + 0.5);
    expect(metric.scrollWidth).toBeLessThanOrEqual(metric.clientWidth);
  }
});

test('about route is a typographic narrative without synthetic identity claims', async ({ page }) => {
  await page.goto('/tr/hakkimizda/');
  await expect(page.locator('.about-quote blockquote')).toBeVisible();
  await expect(page.locator('.about-principles__list > li')).toHaveCount(3);
  await expect(page.locator('.about-quote img, .about-quote picture, .about-quote address')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(/\b(?:Ltd\.?|A\.Ş\.?|Inc\.?)\b|ofis adresi|office address/i);
});

test('login always resolves to the production application host', async ({ page }) => {
  await page.goto('/tr/');
  await expect(page.locator('a[href="https://app.neryth.com/login"]').first()).toHaveAttribute('href', 'https://app.neryth.com/login');
});

test('legacy flat routes are noindex compatibility redirects', async ({ request }) => {
  for (const [from, to] of LEGACY_REDIRECTS) {
    const response = await request.get(from);
    expect(response.status(), `${from} did not resolve`).toBe(200);
    const html = await response.text();
    expect(html).toMatch(/<meta name="robots" content="noindex,follow">/);
    expect(html).toContain(`content="0;url=${to}"`);
    expect(html).toContain(`rel="canonical" href="https://neryth.com${to}"`);
  }
});

test('unapproved legal routes and internal draft markers never reach public HTML', async ({ request }) => {
  for (const route of [
    '/tr/gizlilik/', '/en/privacy/',
    '/tr/kullanim-kosullari/', '/en/terms/',
    '/tr/cerez-politikasi/', '/en/cookies/',
    '/tr/guvenlik/', '/en/security/',
    '/tr/dpa/', '/en/dpa/',
  ]) {
    expect((await request.get(route)).status()).toBe(404);
  }
  const sitemap = await (await request.get('/sitemap.xml')).text();
  expect((sitemap.match(/<loc>/g) ?? []).length).toBe(14);
  expect(sitemap).not.toMatch(/gizlilik|privacy|kullanim-kosullari|terms|cerez-politikasi|cookies|guvenlik|security|\/dpa\//);
  for (const route of PUBLIC_ROUTES) {
    const html = await (await request.get(route)).text();
    expect(html).not.toMatch(/TODO|FIXME|legal review|internal only|neryth\.app|app\.neryth\.io/i);
    expect(html).not.toMatch(/href="\/(?:tr\/(?:gizlilik|kullanim-kosullari|cerez-politikasi|guvenlik|dpa)|en\/(?:privacy|terms|cookies|security|dpa))\//i);
  }
});

test('gateway destinations ignore query, hash, and referrer open-redirect input', async ({ browser, request }) => {
  const gatewayHtml = await (await request.get('/')).text();
  const gatewayScript = gatewayHtml.match(/<script[^>]+src="([^"]+)"/)?.[1];
  expect(gatewayScript).toMatch(/^\/assets\/gateway\.[a-f0-9]{10}\.js$/);
  const script = await (await request.get(gatewayScript!)).text();
  expect(script).not.toMatch(/document\.referrer|location\.(?:search|hash)|URLSearchParams/);
  expect(script).toContain("Object.freeze({ tr: '/tr/', en: '/en/' })");

  const context = await browser.newContext({ locale: 'tr-TR' });
  const page = await context.newPage();
  for (const route of ['/?next=https%3A%2F%2Fevil.example%2Fsteal#https://evil.example', '/landing.html?locale=javascript%3Aalert(1)#//evil.example']) {
    await page.goto(route);
    await page.waitForURL((url) => ['/tr/', '/en/'].includes(url.pathname));
    const current = new URL(page.url());
    expect(current.origin).toBe('http://127.0.0.1:4176');
    expect(['/tr/', '/en/']).toContain(current.pathname);
    expect(current.search).toBe('');
    expect(current.hash).toBe('');
  }
  await context.close();
});

test('gateway exposes two visible fixed locale links when JavaScript is disabled', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  for (const route of ['/?next=https://evil.example/', '/landing.html?next=https://evil.example/']) {
    await page.goto(route);
    await expect(page.locator('main')).toBeVisible();
    const hrefs = await page.locator('nav a').evaluateAll((links) => links.map((link) => link.getAttribute('href')).sort());
    expect(hrefs).toEqual(['/en/', '/tr/']);
    await expect(page.locator('link[rel="stylesheet"]')).toHaveAttribute('href', /^\/assets\/gateway\.[a-f0-9]{10}\.css$/);
  }
  await context.close();
});

test('canonical pages expose reciprocal locale metadata and resolvable local resources', async ({ page, request }) => {
  const pairs = [
    ['/tr/', '/en/'], ['/tr/urun/', '/en/product/'], ['/tr/cozumler/', '/en/solutions/'],
    ['/tr/fiyatlandirma/', '/en/pricing/'], ['/tr/kaynaklar/', '/en/resources/'],
    ['/tr/hakkimizda/', '/en/about/'], ['/tr/iletisim/', '/en/contact/'],
  ];
  for (const [tr, en] of pairs) {
    for (const [route, locale, counterpart] of [[tr, 'tr', en], [en, 'en', tr]] as const) {
      await page.goto(route);
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `https://neryth.com${route}`);
      await expect(page.locator(`link[rel="alternate"][hreflang="${locale}"]`)).toHaveAttribute('href', `https://neryth.com${route}`);
      await expect(page.locator(`link[rel="alternate"][hreflang="${locale === 'tr' ? 'en' : 'tr'}"]`)).toHaveAttribute('href', `https://neryth.com${counterpart}`);
      await expect(page.locator('link[rel="alternate"][hreflang="x-default"]')).toHaveAttribute('href', 'https://neryth.com/');
      for (const source of await page.locator('script[src], img[src], source[srcset], link[href^="/assets/"]').evaluateAll((nodes) => nodes.flatMap((node) => {
        const srcset = node.getAttribute('srcset');
        if (srcset) return srcset.split(',').map((entry) => entry.trim().split(/\s+/)[0]);
        return [node.getAttribute('src') || node.getAttribute('href')];
      }).filter(Boolean))) {
        expect((await request.get(source!)).status(), `${route} resource failed: ${source}`).toBe(200);
      }
    }
  }
});

test('photographs use responsive loading priorities and a failed hero preserves layout', async ({ page }) => {
  await page.goto('/tr/');
  const hero = page.locator('[data-media-asset="home-hero"] img');
  await expect(hero).toHaveAttribute('loading', 'eager');
  await expect(hero).toHaveAttribute('fetchpriority', 'high');
  for (const route of ['/tr/urun/', '/tr/cozumler/']) {
    await page.goto(route);
    const photos = page.locator('[data-media-asset] img');
    expect(await photos.count()).toBeGreaterThan(0);
    for (const image of await photos.all()) {
      await expect(image).toHaveAttribute('loading', 'lazy');
      await expect(image).toHaveAttribute('fetchpriority', 'low');
    }
  }

  await page.route('**/assets/home-hero-*.{avif,webp,jpg}', (route) => route.abort('failed'));
  await page.goto('/tr/');
  const media = page.locator('[data-hero-media]');
  await expect(media).toHaveAttribute('data-media-failed', 'true');
  const box = await media.boundingBox();
  expect(box?.width).toBeGreaterThan(0);
  expect(box?.height).toBeGreaterThan(0);
  await expect(media.locator('[data-hero-fallback]')).not.toHaveAttribute('aria-hidden');
});

test('server returns exact media and font MIME types', async ({ page, request }) => {
  await page.goto('/tr/');
  const samples = await page.evaluate(() => {
    const source = (type) => document.querySelector(`source[type="${type}"]`)?.getAttribute('srcset')?.split(',')[0].trim().split(/\s+/)[0];
    return {
      avif: source('image/avif'),
      webp: source('image/webp'),
      jpeg: source('image/jpeg'),
      font: document.querySelector('link[rel="preload"][type="font/woff2"]')?.getAttribute('href'),
    };
  });
  for (const [key, expected] of Object.entries({ avif: 'image/avif', webp: 'image/webp', jpeg: 'image/jpeg', font: 'font/woff2' })) {
    const response = await request.get(samples[key]!);
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain(expected);
    expect(response.headers()['x-content-type-options']).toBe('nosniff');
  }
});
