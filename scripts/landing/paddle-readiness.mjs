import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { COMMERCIAL_ADD_ONS, COMMERCIAL_OFFERS, PAID_CHECKOUT_ENABLED } from '../../shared/commercial/catalog.mjs';
import { FOUNDING_TEAM, LEGAL_OPERATOR, ROUTES, SITE_ORIGIN } from './config.mjs';
import { LEGAL_ROUTE_DEFINITIONS } from './content/claims.mjs';

export const PADDLE_READINESS_REFERENCES = Object.freeze([
  'https://www.paddle.com/help/start/account-verification/what-is-domain-verification',
  'https://www.paddle.com/seller-guides/seller-handbook',
  'https://www.paddle.com/help/start/intro-to-paddle/are-my-trial-subscriptions-compliant',
  'https://www.paddle.com/legal/refund-policy',
]);

const canonicalRoutes = Object.freeze([...ROUTES, ...LEGAL_ROUTE_DEFINITIONS].flatMap((route) => (
  ['tr', 'en'].map((locale) => Object.freeze({ id: route.id, locale, pathname: route[locale] }))
)));

// Superseded proposals (the August EUR per-vessel draft and the November USD per-workspace list) are never public.
// USD 15 left this list when it became the extra-user add-on price (the 2026-12 package catalog).
const SUPERSEDED_PROPOSAL_AMOUNT = /(?:\$|USD\s*)(?:45|100|150|180|450|1[.,\s]?000|1[.,\s]?800)\b|EUR\s*(?:149|179|249|299)\b|\b(?:149|179|249|299)\s*EUR\b|€/i;
// The published package list prices and add-on prices appear on the pricing page only; other pages point to it.
const PUBLIC_PRICE_AMOUNT = /(?:\$|USD\s*)\d|\d\s*USD\b/i;

function outputPath(pathname) {
  return `${pathname.replace(/^\//, '')}index.html`;
}

function visibleText(html) {
  return html
    .replace(/<!--[^]*?-->/g, ' ')
    .replace(/<(?:script|style)\b[^>]*>[^]*?<\/(?:script|style)\s*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&(?:quot|apos|lt|gt|nbsp);/g, ' ')
    .replace(/&#(?:x[0-9a-f]+|\d+);/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function requireMatch(value, pattern, message) {
  if (!pattern.test(value)) throw new Error(`Paddle domain readiness failed: ${message}`);
}

async function readCanonicalPages(rootDir) {
  const pages = new Map();
  for (const entry of canonicalRoutes) {
    const file = outputPath(entry.pathname);
    const html = await readFile(path.join(rootDir, file), 'utf8');
    pages.set(`${entry.id}:${entry.locale}`, Object.freeze({ ...entry, file, html, text: visibleText(html) }));
  }
  return pages;
}

function assertCanonicalAndFooter(page) {
  if (!page.html.includes(`<link rel="canonical" href="${SITE_ORIGIN}${page.pathname}">`)) {
    throw new Error(`Paddle domain readiness failed: HTTPS canonical missing for ${page.file}`);
  }
  requireMatch(page.html, /<footer class="foot"[^>]*>/, `footer missing for ${page.file}`);
  requireMatch(page.html, /data-founding-team/, `founder disclosure missing from footer for ${page.file}`);
  for (const founder of FOUNDING_TEAM) {
    if (!page.html.includes(founder.name)) throw new Error(`Paddle domain readiness failed: founder missing from ${page.file}`);
  }
  const legalPaths = page.locale === 'tr'
    ? ['/tr/gizlilik/', '/tr/kullanim-kosullari/', '/tr/iade-politikasi/']
    : ['/en/privacy/', '/en/terms/', '/en/refunds/'];
  for (const legalPath of legalPaths) {
    if (!page.html.includes(`href="${legalPath}"`)) {
      throw new Error(`Paddle domain readiness failed: footer Privacy, Terms, or Refund link missing from ${page.file}`);
    }
  }
}

function assertOperatorAndFounders(pages) {
  const terms = pages.get('terms:en');
  const privacy = pages.get('privacy:en');
  const about = pages.get('about:en');
  for (const page of [terms, privacy]) {
    if (!page.text.includes(LEGAL_OPERATOR.name) || !page.text.includes(LEGAL_OPERATOR.tradingName)) {
      throw new Error(`Paddle domain readiness failed: legal operator identity missing from ${page.file}`);
    }
    requireMatch(page.text, /current individual operator/i, `current individual operator status missing from ${page.file}`);
  }
  requireMatch(about.html, /Kaan Tufan[^]*Co-founder · Product &amp; Engineering|Co-founder · Product &amp; Engineering[^]*Kaan Tufan/, 'founder Product & Engineering role missing');
  requireMatch(about.html, /Berk Akçakaya[^]*Co-founder · Marketing &amp; Growth|Co-founder · Marketing &amp; Growth[^]*Berk Akçakaya/, 'founder Marketing & Growth role missing');
  requireMatch(terms.text, /does not make him a seller, contracting party, or data controller/i, 'founder and legal-party boundary missing');
}

function assertProductAndPricing(pages) {
  const product = pages.get('product:en');
  const pricing = pages.get('pricing:en');
  requireMatch(product.text, /maintenance/i, 'product description or feature detail missing');
  requireMatch(product.text, /checklist|photo|measurement/i, 'key product feature missing');
  requireMatch(pricing.html, /<table class="pricing-table"/, 'pricing table missing');
  const listPrices = [
    ...COMMERCIAL_OFFERS.filter(({ pricingAvailability }) => pricingAvailability === 'list_price').map(({ price }) => price),
    ...COMMERCIAL_ADD_ONS.map(({ price }) => price),
  ].flatMap((price) => [`${price.currency} ${price.monthly}`, `${price.currency} ${price.monthlyAnnual}`]);
  for (const value of ['Free', 'Starter', 'Professional', 'Enterprise', ...listPrices, 'per month', 'Prices exclude taxes', 'online card payment is not open yet']) {
    if (!pricing.text.includes(value)) throw new Error(`Paddle domain readiness failed: pricing detail missing: ${value}`);
  }
}

function assertPricesStayOnPricingPage(pages) {
  for (const page of pages.values()) {
    if (SUPERSEDED_PROPOSAL_AMOUNT.test(page.text) || (page.id !== 'pricing' && PUBLIC_PRICE_AMOUNT.test(page.text))) {
      throw new Error(`Paddle domain readiness failed: proposed public price published outside the pricing page in ${page.file}`);
    }
  }
}

function assertComplaintsAndCancellation(pages) {
  const terms = pages.get('terms:en').text;
  const refunds = pages.get('refunds:en').text;
  requireMatch(terms, /complaints and escalation/i, 'complaint policy missing');
  requireMatch(terms, /two business days/i, 'complaint acknowledgement timeline missing');
  requireMatch(terms, /ten business days/i, 'complaint response timeline missing');
  requireMatch(refunds, /manage subscription/i, 'subscription management or cancellation disclosure missing');
  requireMatch(refunds, /cancellation link/i, 'subscription cancellation path missing');
  requireMatch(refunds, /paddle\.net/i, 'Paddle buyer support channel missing');
  requireMatch(refunds, /mandatory rights/i, 'mandatory refund rights disclosure missing');
}

function assertCheckoutDisabled(pages) {
  if (PAID_CHECKOUT_ENABLED !== false) throw new Error('Paddle domain readiness failed: paid checkout must remain disabled');
  const publicHtml = [...pages.values()].map(({ html }) => html).join('\n');
  if (/(?:cdn|checkout|buy)\.paddle\.com|paddle\.js|data-price-id|pri_[a-z0-9]+/i.test(publicHtml)) {
    throw new Error('Paddle domain readiness failed: Paddle runtime or checkout identifier published while checkout is disabled');
  }
}

export async function checkPaddleDomainReadiness(rootDir) {
  if (typeof rootDir !== 'string' || rootDir.length === 0) throw new TypeError('Paddle readiness root must be a path');
  const pages = await readCanonicalPages(path.resolve(rootDir));
  if (pages.size !== 30) throw new Error('Paddle domain readiness failed: canonical page inventory is incomplete');
  for (const page of pages.values()) assertCanonicalAndFooter(page);
  assertOperatorAndFounders(pages);
  assertProductAndPricing(pages);
  assertPricesStayOnPricingPage(pages);
  assertComplaintsAndCancellation(pages);
  assertCheckoutDisabled(pages);
  return Object.freeze({
    status: 'READY_WITH_CHECKOUT_DISABLED',
    canonicalPages: pages.size,
    founders: FOUNDING_TEAM.length,
    legalOperator: LEGAL_OPERATOR.name,
  });
}
