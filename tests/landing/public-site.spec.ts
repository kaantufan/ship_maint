import { expect, test } from '@playwright/test';
import { COMMERCIAL_OFFERS as CATALOG_OFFERS } from '../../shared/commercial/catalog.mjs';

type Offer = { publicName: string; pricingAvailability: string; price: { monthly: number; monthlyAnnual: number } | null };
const COMMERCIAL_OFFERS = CATALOG_OFFERS as readonly unknown[] as readonly Offer[];

const PUBLIC_ROUTES = [
  // the two home pages are the 3D opening experience (experience.spec.ts)
  '/tr/urun/', '/tr/cozumler/', '/tr/fiyatlandirma/', '/tr/kaynaklar/', '/tr/hakkimizda/', '/tr/iletisim/', '/tr/mobil/',
  '/en/product/', '/en/solutions/', '/en/pricing/', '/en/resources/', '/en/about/', '/en/contact/', '/en/mobile/',
] as const;

const LEGACY_REDIRECTS = [
  ['/urun.html', '/tr/urun/'], ['/cozumler.html', '/tr/cozumler/'], ['/fiyatlandirma.html', '/tr/fiyatlandirma/'],
  ['/kaynaklar.html', '/tr/kaynaklar/'], ['/hakkimizda.html', '/tr/hakkimizda/'], ['/iletisim.html', '/tr/iletisim/'],
  ['/en/product.html', '/en/product/'], ['/en/sectors.html', '/en/solutions/'], ['/en/pricing.html', '/en/pricing/'],
  ['/en/resources.html', '/en/resources/'], ['/en/about.html', '/en/about/'], ['/en/contact.html', '/en/contact/'],
] as const;

const LEGAL_ROUTES = [
  '/tr/gizlilik/', '/en/privacy/', '/tr/kullanim-kosullari/', '/en/terms/',
  '/tr/cerez-politikasi/', '/en/cookies/', '/tr/iade-politikasi/', '/en/refunds/',
  '/tr/guvenlik/', '/en/security/', '/tr/dpa/', '/en/dpa/',
  '/tr/hesap-silme/', '/en/account-deletion/',
] as const;

const APP_LEGAL_ROUTES = [
  '/tr/legal/app/gizlilik/', '/en/legal/app/privacy/', '/tr/legal/app/kullanim-kosullari/', '/en/legal/app/terms/',
  '/tr/legal/app/hesap-silme/', '/en/legal/app/account-deletion/',
] as const;

const CANONICAL_ROUTES = [...PUBLIC_ROUTES, ...LEGAL_ROUTES] as const;

test('all 14 regular canonical routes render one H1 without overflow, browser errors, or external requests', async ({ page, baseURL }) => {
  const failures: string[] = [];
  const external: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || /blocked|refused|CSP|module/i.test(message.text())) failures.push(message.text());
  });
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('requestfailed', (request) => failures.push(`${request.url()} ${request.failure()?.errorText ?? ''}`));
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== new URL(baseURL!).origin) external.push(request.url());
  });

  for (const route of PUBLIC_ROUTES) {
    await page.goto(route, { waitUntil: 'networkidle' });
    await expect(page.locator('main#main-content')).toBeVisible();
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('nav.nav')).toBeVisible();
    await expect(page.locator('footer.foot')).toBeVisible();
    const widths = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
    expect(widths.scroll, `${route} has horizontal overflow`).toBeLessThanOrEqual(widths.client + 1);
  }
  expect(failures).toEqual([]);
  expect(external).toEqual([]);
});

test('strict CSP, methods, traversal, and cache policy match production boundaries', async ({ request }) => {
  const root = await request.get('/');
  expect(root.status()).toBe(200);
  expect(root.headers()['content-security-policy']).toBe("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; frame-src 'self'; form-action 'none'; manifest-src 'self'");
  expect(root.headers()['permissions-policy']).toContain('camera=()');
  expect(root.headers()['referrer-policy']).toBe('no-referrer');
  expect(root.headers()['x-content-type-options']).toBe('nosniff');
  expect(root.headers()['cache-control']).toBe('no-store');
  const head = await request.head('/tr/');
  expect(head.status()).toBe(200);
  expect(await head.body()).toHaveLength(0);
  const post = await request.post('/tr/');
  expect(post.status()).toBe(405);
  expect(post.headers()['allow']).toBe('GET, HEAD');
  expect((await request.get('/%2e%2e%2fpackage.json')).status()).toBe(403);

  const html = await (await request.get('/tr/')).text();
  const asset = html.match(/(?:src|href)="(\/assets\/[^"]+(?:\.[a-f0-9]{10}|-[\w-]{8})\.(?:css|js|jpg|woff2))"/)?.[1];   // pipeline assets carry a 10-hex hash, the opening experience's bundles an 8-character one
  expect(asset).toBeTruthy();
  const assetResponse = await request.get(asset!);
  expect(assetResponse.status()).toBe(200);
  expect(assetResponse.headers()['cache-control']).toBe('public, max-age=31536000, immutable');

  const security = await request.get('/.well-known/security.txt');
  expect(security.status()).toBe(200);
  expect(security.headers()['content-type']).toContain('text/plain');
  expect(security.headers()['cache-control']).toBe('no-store');
  expect(await security.text()).toBe('Contact: mailto:support.neryth@gmail.com\nCanonical: https://neryth.com/.well-known/security.txt\nExpires: 2027-07-01T00:00:00Z\nPreferred-Languages: tr, en\n');
});

test('canonical HTML is compatible with the self-hosted CSP and contains no PII controls', async ({ request }) => {
  for (const route of PUBLIC_ROUTES) {
    const response = await request.get(route);
    const html = await response.text();
    expect(response.status()).toBe(200);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)(?![^>]*\btype="application\/ld\+json")[^>]*>/i);
    const ldBlocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    expect(ldBlocks, route).toHaveLength(1);
    expect(JSON.parse(ldBlocks[0][1])['@context']).toBe('https://schema.org');
    expect(html).not.toMatch(/<style\b|\sstyle\s*=/i);
    expect(html).not.toMatch(/<(?:form|input|select|textarea|iframe)\b/i);
    // The JSON-LD @context is a vocabulary identifier, not a request; every other absolute URL must stay on our own hosts.
    expect(html.replace('"@context":"https://schema.org"', '')).not.toMatch(/https?:\/\/(?!((?:app\.)?neryth\.com)(?=[:/"']))/i);
  }
});

test('product exposes concise static product areas without invented operational detail', async ({ page }) => {
  await page.goto('/tr/urun/');
  await expect(page.locator('[data-product-area]')).toHaveCount(4);
  await expect(page.locator('main a[href="https://app.neryth.com/register"]').first()).toContainText('Ücretsiz başlayın');
  await expect(page.locator('main [role="tabpanel"]')).toHaveCount(0);

  await page.goto('/tr/urun/');
  await expect(page.locator('[data-product-area]')).toHaveCount(4);
  await expect(page.locator('main [role="tabpanel"]')).toHaveCount(0);
  expect(await page.locator('main').innerText()).not.toMatch(/\b[A-Z]{2,5}-\d{3,}\b|\b\d+(?:\.\d+)?%\b/);
});

test('every canonical page identifies both founders while legal pages keep one current operator', async ({ page }) => {
  for (const route of CANONICAL_ROUTES) {
    await page.goto(route);
    const founders = page.locator('[data-founding-team]');
    await expect(founders).toContainText('Kaan Tufan');
    await expect(founders).toContainText('Berk Akçakaya');
  }

  await page.goto('/en/about/');
  await expect(page.locator('main')).toContainText('Co-founder · Product & Engineering');
  await expect(page.locator('main')).toContainText('Co-founder · Marketing & Growth');

  await page.goto('/en/terms/');
  await expect(page.locator('.legal-meta')).toContainText('Neryth / Kaan Tufan / Türkiye');
  await expect(page.locator('.legal-meta')).toContainText('Individual operator');
  await expect(page.locator('main')).toContainText('does not make him a seller, contracting party, or data controller');
});

test('pricing publishes the package list prices from the catalog while solutions remain navigable', async ({ page }) => {
  for (const route of ['/tr/fiyatlandirma/', '/en/pricing/']) {
    const isTurkish = route.startsWith('/tr/');
    const usd = (amount: number) => (isTurkish ? `${new Intl.NumberFormat('tr-TR').format(amount)} USD` : `USD ${new Intl.NumberFormat('en-US').format(amount)}`);
    await page.goto(route);
    await expect(page.locator('main > section')).toHaveCount(5);
    await expect(page.locator('main .hero h1')).toBeVisible();
    await expect(page.locator('main .pricing-table')).toHaveCount(2);
    await expect(page.locator('main .pricing-table th.pricing-table__plan[scope="col"]')).toHaveCount(4);
    await expect(page.locator('main .pricing-table th.pricing-table__plan').first()).toContainText('Free');
    await expect(page.locator('main .pricing-table th.pricing-table__plan').first()).toContainText(/süre sınırı yok|no time limit/);
    await expect(page.locator('main .pricing-table__actions a[href="https://app.neryth.com/register"]')).toContainText(/Ücretsiz başlayın|Start free/);
    await expect(page.locator('main')).not.toContainText(/yönetici onayı bekler|awaits administrator approval|30 günlük değerlendirme|30-day evaluation/i);
    await expect(page.locator('main')).not.toContainText(/Daha sonra duyurulacaktır|To be announced|ödeme kapalı|payment unavailable/);
    for (const offer of COMMERCIAL_OFFERS.filter(({ pricingAvailability }) => pricingAvailability === 'list_price')) {
      const column = page.locator('main .pricing-table th.pricing-table__plan')
        .filter({ has: page.locator('strong', { hasText: new RegExp(`^${offer.publicName}$`) }) });
      await expect(column.locator('.pricing-table__price')).toHaveText(usd(offer.price!.monthly));
      await expect(column.locator('.pricing-table__term')).toHaveText(isTurkish
        ? `aylık · yıllık ödemede ayda ${usd(offer.price!.monthlyAnnual)}`
        : `per month · ${usd(offer.price!.monthlyAnnual)} per month when paid annually`);
    }
    await expect(page.locator('main #examples tbody tr')).toHaveCount(4);
    // On narrow screens the amounts sit off to the right; the same swipe hint as the plan table says so.
    await expect(page.locator('main #examples .pricing-table__hint')).toHaveCount(1);
    await expect(page.locator('main')).toContainText(isTurkish ? 'Fiyatlara vergiler dahil değildir.' : 'Prices exclude taxes.');
    await expect(page.locator('main')).toContainText(isTurkish ? 'çevrimiçi kartla ödeme henüz açık değil' : 'online card payment is not open yet');
    await expect(page.locator('main .pricing-table__actions a[href$="/iletisim/"], main .pricing-table__actions a[href$="/contact/"]')).toHaveCount(3);
    await expect(page.locator('main')).not.toContainText(/EUR\s*(?:149|179|249|299)\b|\b(?:149|179|249|299)\s*EUR\b|€|USD\s*(?:45|100|180)\b/i);
    await expect(page.locator('main a[href*="paddle"], main [data-price-id]')).toHaveCount(0);
    await expect(page.locator('main .pricing-comparison')).toHaveCount(0);
    await expect(page.locator('main .outro h2')).toBeVisible();
    await expect(page.locator('.road-grid, .road-card')).toHaveCount(0);
  }

  for (const route of ['/tr/cozumler/', '/en/solutions/']) {
    await page.goto(route);
    // Four fleet types as text cards: no ship drawing or photo that fits only one of them.
    await expect(page.locator('main .mod-cell')).toHaveCount(4);
    await expect(page.locator('main .mod-cell h3')).toHaveCount(4);
    await expect(page.locator('main .sector, main .bp')).toHaveCount(0);
    // One sector on the site: no sector menu in the header or the drawer.
    await expect(page.locator('.nav .dd, .drawer .acc')).toHaveCount(0);
  }
});

test('mobile drawer and skip link preserve focus', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/tr/urun/');
  await page.keyboard.press('Tab');
  await expect(page.locator('.skip-link')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main-content')).toBeFocused();
  const trigger = page.locator('#burger');
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#drawer')).toHaveClass(/open/);
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toBeFocused();
});

test('no-JavaScript mode retains all commercial copy, navigation, and static product areas', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  for (const route of PUBLIC_ROUTES) {
    await page.goto(route);
    await expect(page.locator('main#main-content')).toBeVisible();
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('.nojs-nav')).toBeVisible();
    await expect(page.locator('footer.foot')).toBeVisible();
  }
  await page.goto('/tr/urun/');
  await expect(page.locator('[data-product-area]')).toHaveCount(4);
  for (const area of await page.locator('[data-product-area]').all()) await expect(area).toBeVisible();
  await context.close();
});

test('contact is mailto-only, URL-safe, and uses the central mailbox', async ({ page }) => {
  await page.goto('/tr/iletisim/');
  await expect(page.locator('form, input, textarea, select, iframe')).toHaveCount(0);
  expect(await page.locator('.contact-mail').evaluate((node) => getComputedStyle(node).minWidth)).toBe('0px');
  expect(await page.locator('.contact-mail h3').evaluate((node) => getComputedStyle(node).overflowWrap)).toBe('anywhere');
  const links = page.locator('a[href^="mailto:"]');
  expect(await links.count()).toBeGreaterThan(0);
  for (const href of await links.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href')))) {
    expect(href).toMatch(/^mailto:support\.neryth@gmail\.com(?:\?|$)/);
    expect(href).not.toMatch(/[\r\n <>"']/);
  }
});

test('mobile pages offer the Android pilot build from the data object and TestFlight by invitation', async ({ page, request }) => {
  const apk = '/downloads/android/neryth-cmms-1.0.0-2.apk';
  const sha256 = '0c71a7d2665707304ec1177c32afd9f79011b4ff0681109711ac5118a5caa7f4';
  for (const [route, size, pushDelivery] of [
    ['/tr/mobil/', '122,3 MB', 'Apple (APNs) ile Google (Firebase Cloud Messaging) üzerinden iletilir'],
    ['/en/mobile/', '122.3 MB', 'delivered through Apple (APNs) and Google (Firebase Cloud Messaging)'],
  ] as const) {
    await page.goto(route);
    const links = page.locator(`main a[href="${apk}"]`);
    await expect(links).toHaveCount(2);
    await expect(links.first()).toBeVisible();
    await expect(page.locator('code.app-hash')).toHaveText(sha256);
    await expect(page.locator('main')).toContainText(size);
    await expect(page.locator('main')).toContainText(pushDelivery);
    await expect(page.locator('main')).toContainText('TestFlight');
    await expect(page.locator('main ol.app-steps > li')).toHaveCount(4);
    await expect(page.locator('main a[href^="mailto:support.neryth@gmail.com?subject="]')).toHaveCount(1);
    await expect(page.locator(`footer .foot-col a[href="${route}"]`)).toHaveCount(1);
    // The APK is published by hand on the host, so the local preview has no such file.
    expect((await request.get(apk)).status()).toBe(404);
  }
  for (const route of ['/tr/urun/', '/en/product/']) {
    await page.goto(route);
    await expect(page.locator('main a[href="/tr/mobil/"], main a[href="/en/mobile/"]')).toHaveCount(1);
  }
});

test('legacy routes remain noindex while legal routes and sitemap are public', async ({ request }) => {
  for (const [from, to] of LEGACY_REDIRECTS) {
    const html = await (await request.get(from)).text();
    expect(html).toContain('<meta name="robots" content="noindex,follow">');
    expect(html).toContain(`content="0;url=${to}"`);
  }
  for (const route of LEGAL_ROUTES) {
    expect((await request.get(route)).status()).toBe(200);
  }
  const sitemap = await (await request.get('/sitemap.xml')).text();
  expect((sitemap.match(/<loc>/g) ?? []).length).toBe(36);
});

test('in-app legal copies carry the document without site navigation, pricing links or indexing', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const route of APP_LEGAL_ROUTES) {
    const response = await request.get(route);
    expect(response.status(), route).toBe(200);
    expect(await response.text()).toContain('<meta name="robots" content="noindex,follow">');
    await page.goto(route);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('nav.nav, footer.foot, .btn')).toHaveCount(0);
    await expect(page.locator('.legal-article')).toBeVisible();
    await expect(page.locator('a[href="mailto:support.neryth@gmail.com"]')).toHaveCount(1);
    const hrefs = await page.locator('a').evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));
    for (const href of hrefs) expect(href, `${route} -> ${href}`).toMatch(/^(?:mailto:|#section-|\/(?:tr|en)\/legal\/app\/)/);
    const widths = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
    expect(widths.scroll, `${route} has horizontal overflow`).toBeLessThanOrEqual(widths.client + 1);
  }
  const sitemap = await (await request.get('/sitemap.xml')).text();
  expect(sitemap).not.toContain('/legal/app/');
});

test('gateways ignore untrusted input and retain fixed links without JavaScript', async ({ browser, request }) => {
  const scriptPath = (await (await request.get('/')).text()).match(/<script[^>]+src="([^"]+)"/)?.[1];
  expect(scriptPath).toMatch(/^\/assets\/gateway\.[a-f0-9]{10}\.js$/);
  const script = await (await request.get(scriptPath!)).text();
  expect(script).not.toMatch(/referrer|location\.(?:search|hash)|URLSearchParams/);

  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  for (const route of ['/?next=https://evil.example/', '/landing.html#//evil.example']) {
    await page.goto(route);
    expect(await page.locator('nav a').evaluateAll((links) => links.map((link) => link.getAttribute('href')).sort())).toEqual(['/en/', '/tr/']);
  }
  await context.close();
});

test('all local resources resolve with exact image and font MIME types', async ({ page, request }) => {
  await page.goto('/tr/urun/');
  const resources = await page.locator('script[src], img[src], link[href^="/assets/"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('src') || node.getAttribute('href')).filter(Boolean));
  expect(resources.length).toBeGreaterThan(5);
  for (const resource of resources) expect((await request.get(resource!)).status(), resource!).toBe(200);
  // no page shows a photograph any more; the share image is the one jpeg that stays published
  expect(resources.filter((resource) => resource?.endsWith('.jpg'))).toEqual([]);
  const shareImage = await page.locator('meta[property="og:image"]').getAttribute('content');
  const jpeg = new URL(shareImage!).pathname;
  const font = resources.find((resource) => resource?.endsWith('.woff2'));
  expect((await request.get(jpeg)).headers()['content-type']).toContain('image/jpeg');
  expect((await request.get(font!)).headers()['content-type']).toContain('font/woff2');
});
