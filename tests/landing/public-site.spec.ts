import { expect, test } from '@playwright/test';

const PUBLIC_ROUTES = [
  '/landing.html',
  '/urun.html',
  '/cozumler.html',
  '/fiyatlandirma.html',
  '/kaynaklar.html',
  '/hakkimizda.html',
  '/iletisim.html',
  '/en/',
  '/en/product.html',
  '/en/sectors.html',
  '/en/pricing.html',
  '/en/resources.html',
  '/en/about.html',
  '/en/contact.html',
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

test('the 14-route public matrix renders one visible main heading without overflow', async ({ page }) => {
  for (const route of PUBLIC_ROUTES) {
    await page.goto(route, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('main')).toBeVisible();
    await expect(page.locator('h1')).toHaveCount(1);
    const metrics = await inspectViewport(page);
    expect(metrics.scrollWidth, `${route} has horizontal overflow`).toBeLessThanOrEqual(metrics.clientWidth + 1);
    expect(metrics.controls, `${route} has a viewport-crossing control`).toEqual([]);
  }
});

test('the static server maps the root, emits production CSP, and rejects traversal', async ({ request }) => {
  const root = await request.get('/');
  expect(root.status()).toBe(200);
  expect(root.headers()['content-security-policy']).toContain("default-src 'self'");
  expect(root.headers()['x-content-type-options']).toBe('nosniff');
  expect(await root.text()).toContain('<html lang="tr">');

  const traversal = await request.get('/%2e%2e%2fpackage.json');
  expect(traversal.status()).toBe(403);
  expect(await traversal.text()).not.toContain('"scripts"');
});

test('sector atlas exposes all sectors and supports APG arrow navigation', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) < 768, 'desktop APG tabs are replaced by the mobile sector select');
  await page.goto('/cozumler.html');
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
  await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Home');
  await expect(tabs.first()).toBeFocused();
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
});

test('all sector panels remain crawlable without JavaScript', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('/cozumler.html');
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
  await source.goto('/landing.html');
  const hrefs = await source.locator('.sector-atlas--compact .sector-feature-card').evaluateAll((cards) => cards.map((card) => card.getAttribute('href')));
  expect(hrefs).toHaveLength(5);
  for (const href of hrefs) {
    expect(href).toMatch(/^\/cozumler\.html#sector-panel-[a-z-]+$/);
    const target = await context.newPage();
    await target.goto(href!);
    const panel = target.locator(`[id="${new URL(href!, 'http://127.0.0.1:4176').hash.slice(1)}"]`);
    await expect(panel).toBeVisible();
    await expect.poll(() => target.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await target.close();
  }
  await context.close();
});

test('sector deep links activate and scroll the selected panel into view', async ({ page }) => {
  await page.goto('/cozumler.html#sector-water');
  const panel = page.locator('[data-sector-panel="water"]');
  await expect(panel).toBeVisible();
  await expect(page.locator('[data-sector-tab="water"]')).toHaveAttribute('aria-selected', 'true');
  const viewport = page.viewportSize();
  await expect.poll(async () => (await panel.boundingBox())?.y ?? Number.POSITIVE_INFINITY).toBeGreaterThanOrEqual(0);
  await expect.poll(async () => (await panel.boundingBox())?.y ?? Number.POSITIVE_INFINITY).toBeLessThan(viewport?.height ?? 0);
});

test('skip link and mobile navigation preserve keyboard focus', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/landing.html');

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
});

test('static navigation and content remain available when JavaScript is disabled', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto('/landing.html');
  await expect(page.locator('html')).not.toHaveAttribute('data-js', 'true');
  await expect(page.locator('.site-nav')).toBeVisible();
  await expect(page.locator('.site-nav a[href]')).toHaveCount(9);
  await expect(page.locator('main')).toBeVisible();
  await expect(page.locator('footer')).toBeVisible();
  await context.close();
});

test('product proof keeps the two role journeys synthetic and on the app origin', async ({ page }) => {
  await page.goto('/urun.html');
  await expect(page.locator('[data-product-journey="technician"] [data-product-step]')).toHaveCount(4);
  await expect(page.locator('[data-product-journey="manager"] [data-product-step]')).toHaveCount(4);
  await expect(page.locator('[data-capture-domain="app.neryth.com"]')).toHaveCount(8);
  await expect(page.locator('body')).not.toContainText(/\blive\b/i);
  await expect(page.locator('body')).not.toContainText(/neryth\.app|app\.neryth\.io/i);
});

test('home sector teaser links to the full atlas', async ({ page }) => {
  await page.goto('/landing.html');
  await expect(page.locator('.sector-atlas--compact .sector-feature-card')).toHaveCount(5);
  await expect(page.locator('.sector-atlas--compact a[href="/cozumler.html"]')).toHaveCount(1);
});

test('desktop chrome exposes one visible language switch', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) < 912, 'mobile and tablet language switch lives in the drawer');
  await page.goto('/landing.html');
  await expect(page.locator('.site-header .language-link:visible')).toHaveCount(1);
});

test('contact route uses a truthful email channel without fake form or phone', async ({ page }) => {
  await page.goto('/iletisim.html');
  await expect(page.locator('form')).toHaveCount(0);
  const demoLink = page.locator('.page-intro--contact a[href^="mailto:sales@neryth.com"]');
  await expect(demoLink.first()).toBeVisible();
  await expect(demoLink.first()).toHaveAttribute('href', /subject=Neryth(%20|\+)Demo(%20|\+)Talebi/);
  await expect(page.locator('a[href*="5555555555"]')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(/newsletter|telefon|phone/i);
});

test('pricing route states private beta without fabricated tiers or renewal claims', async ({ page }) => {
  await page.goto('/fiyatlandirma.html');
  await expect(page.locator('.beta-badge')).toContainText('Özel beta');
  await expect(page.locator('.honest-scope__item')).toHaveCount(3);
  await expect(page.locator('body')).toContainText('Kapsam ve fiyat');
  await expect(page.locator('body')).not.toContainText(/\/ay|indirim|otomatik yenileme|coming soon|placeholder/i);
  await expect(page.locator('body')).not.toContainText(/€\s?\d|\$\s?\d|₺\s?\d/);
});

test('resources route contains only real local evaluator destinations', async ({ page }) => {
  await page.goto('/kaynaklar.html');
  const links = page.locator('.resource-path__list a');
  await expect(links).toHaveCount(3);
  for (let index = 0; index < 3; index += 1) {
    const href = await links.nth(index).getAttribute('href');
    expect(href).toMatch(/^\/(?:urun|cozumler|fiyatlandirma)\.html$/);
  }
  await expect(page.locator('body')).not.toContainText(/coming soon|placeholder|yakında|çok yakında/i);
});

test('resources evaluator links keep labels readable at the narrow mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/kaynaklar.html');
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

test('about route is a typographic narrative without synthetic people or corporate claims', async ({ page }) => {
  await page.goto('/hakkimizda.html');
  await expect(page.locator('.about-quote blockquote')).toBeVisible();
  await expect(page.locator('.about-principles__list > li')).toHaveCount(3);
  await expect(page.locator('img, picture, address')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(/\b(?:Ltd\.?|A\.Ş\.?|Inc\.?)\b|ofis adresi|office address/i);
});

test('login always resolves to the production application host', async ({ page }) => {
  await page.goto('/landing.html');
  await expect(page.locator('a[href="https://app.neryth.com/login"]').first()).toHaveAttribute('href', 'https://app.neryth.com/login');
});
