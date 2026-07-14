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

test('both no-JavaScript gateways provide styled 44px language controls and visible keyboard focus', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  for (const route of ['/', '/landing.html']) {
    await page.goto(route);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex,follow');
    await expect(page.locator('link[rel="stylesheet"]')).toHaveAttribute('href', /^\/assets\/gateway\.[a-f0-9]{10}\.css$/);
    const links = page.locator('nav a[href]');
    await expect(links).toHaveCount(2);
    for (const link of await links.all()) {
      const box = await link.boundingBox();
      expect(box, `${route} language link has no layout box`).not.toBeNull();
      expect(box!.width, `${route} language link is narrower than 44px`).toBeGreaterThanOrEqual(44);
      expect(box!.height, `${route} language link is shorter than 44px`).toBeGreaterThanOrEqual(44);
    }
    await page.keyboard.press('Tab');
    await expect(links.first()).toBeFocused();
    await expect(links.first()).toHaveCSS('outline-style', 'solid');
    await expect(links.first()).toHaveCSS('outline-width', '3px');
    const overflow = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
    expect(overflow.scroll).toBeLessThanOrEqual(overflow.client + 1);
  }
  await context.close();
});

test('every public control has a name, valid relationships, and a 44px hit area', async ({ page }) => {
  for (const route of PUBLIC_ROUTES) {
    await page.goto(route, { waitUntil: 'domcontentloaded' });
    const audit = await page.evaluate(() => {
      const controls = [...document.querySelectorAll('a[href], button, input, select, textarea, [role="tab"]')];
      const visible = (element) => {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      };
      const accessibleName = (element) => {
        const labelledBy = element.getAttribute('aria-labelledby')
          ?.split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent?.trim())
          .filter(Boolean)
          .join(' ');
        const label = element.getAttribute('aria-label') || labelledBy || element.getAttribute('title');
        if (label?.trim()) return label.trim();
        if (element.matches('input, select, textarea')) {
          const associated = element.id ? document.querySelector(`label[for="${CSS.escape(element.id)}"]`) : null;
          if (associated?.textContent?.trim()) return associated.textContent.trim();
          if (element.getAttribute('placeholder')?.trim()) return element.getAttribute('placeholder').trim();
        }
        return element.textContent?.trim().replace(/\s+/g, ' ') || '';
      };
      const unnamed = controls.filter((element) => visible(element) && !accessibleName(element));
      const undersized = controls.filter((element) => {
        if (!visible(element)) return false;
        const rect = element.getBoundingClientRect();
        return rect.width < 44 || rect.height < 44;
      }).map((element) => ({ tag: element.tagName, text: element.textContent?.trim().slice(0, 40) }));
      const missingControls = [...document.querySelectorAll('[aria-controls]')]
        .filter((element) => !document.getElementById(element.getAttribute('aria-controls')))
        .map((element) => element.outerHTML.slice(0, 160));
      return { unnamed: unnamed.map((element) => element.outerHTML.slice(0, 160)), undersized, missingControls };
    });
    expect(audit.unnamed, `${route} contains an unnamed control`).toEqual([]);
    expect(audit.undersized, `${route} contains a control smaller than 44px`).toEqual([]);
    expect(audit.missingControls, `${route} contains a broken aria-controls reference`).toEqual([]);
  }
});

test('heading levels do not jump and this release has no forms', async ({ page }) => {
  for (const route of PUBLIC_ROUTES) {
    await page.goto(route, { waitUntil: 'domcontentloaded' });
    const headings = await page.locator('h1, h2, h3, h4, h5, h6').evaluateAll((nodes) => nodes.map((node) => Number(node.tagName.slice(1))));
    expect(headings[0], `${route} must start with h1`).toBe(1);
    for (let index = 1; index < headings.length; index += 1) {
      expect(headings[index], `${route} jumps from h${headings[index - 1]} to h${headings[index]}`).toBeLessThanOrEqual(headings[index - 1] + 1);
    }
    await expect(page.locator('form')).toHaveCount(0);
  }
});

test('hidden sector panels contain no focusable descendants', async ({ page }) => {
  await page.goto('/tr/cozumler/');
  const hiddenPanels = await page.locator('[data-sector-panel][hidden]').evaluateAll((panels) => panels.map((panel) => {
    const inert = 'inert' in panel ? panel.inert : false;
    panel.focus();
    return { inert, canReceiveFocus: document.activeElement === panel };
  }));
  expect(hiddenPanels.every(({ inert }) => inert)).toBe(true);
  expect(hiddenPanels.every(({ canReceiveFocus }) => !canReceiveFocus)).toBe(true);
});

test('recorded light-theme token pairs meet the AA text contrast threshold', async ({ page }) => {
  await page.goto('/tr/');
  const ratios = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    const parse = (value) => {
      const normalized = value.trim();
      const hex = normalized.match(/^#([0-9a-f]{6})$/i);
      if (hex) return [0, 1, 2].map((index) => Number.parseInt(hex[1].slice(index * 2, index * 2 + 2), 16) / 255);
      const rgb = normalized.match(/^rgb\(\s*([\d.]+)[, ]+\s*([\d.]+)[, ]+\s*([\d.]+)\s*\)$/i);
      return rgb ? rgb.slice(1, 4).map(Number).map((channel) => channel / 255) : null;
    };
    const luminance = (value) => {
      const channels = parse(value);
      if (!channels) return null;
      const linear = channels.map((channel) => channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
      return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
    };
    const pairs = [
      ['ink-on-paper', '--ink', '--paper'],
      ['muted-on-paper', '--ink-muted', '--paper'],
      ['petroleum-on-paper', '--petroleum', '--paper'],
      ['teal-on-paper', '--teal-link', '--paper'],
      ['amber-on-ink', '--amber', '--ink'],
    ];
    return pairs.map(([name, foreground, background]) => {
      const foregroundLum = luminance(style.getPropertyValue(foreground));
      const backgroundLum = luminance(style.getPropertyValue(background));
      return {
        name,
        ratio: foregroundLum === null || backgroundLum === null
          ? null
          : (Math.max(foregroundLum, backgroundLum) + 0.05) / (Math.min(foregroundLum, backgroundLum) + 0.05),
      };
    });
  });
  for (const pair of ratios) expect(pair.ratio, `${pair.name} could not be measured`).not.toBeNull();
  for (const pair of ratios) expect(pair.ratio, `${pair.name} is below 4.5:1`).toBeGreaterThanOrEqual(4.5);
});
