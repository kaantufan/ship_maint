import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_LEGAL_ROUTES, EXPERIENCE_PAGES, EXPERIENCE_ROUTES, EXPERIENCE_SCREEN_DOCUMENT, GATEWAY_ROUTES, PAGE_LASTMOD, ROUTES, SITE_ORIGIN, SOCIAL_IMAGE_ALTS, SOCIAL_IMAGE_SIZE, V61_PAGES } from './config.mjs';
import { loadExperience } from './experience.mjs';
import { approvedDocuments, approvedLegalRoutes } from './claims-check.mjs';
import { LEGAL_DOCUMENTS } from './content/claims.mjs';
import { androidHref, assertMobilePage } from './mobile-app.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const defaultRoot = path.join(repoRoot, 'landing_page');
// Same-origin files that Caddy serves from outside the generated tree, so they are not
// routes. Each entry is exact; any other /downloads/ link still fails the local-link check.
const EXTERNAL_TO_BUILD_PATHS = Object.freeze(new Set([androidHref()]));
const APPROVED_LEGAL_DOCUMENTS = Object.freeze(approvedDocuments(LEGAL_DOCUMENTS));
const PUBLIC_ROUTES = Object.freeze([...ROUTES, ...EXPERIENCE_ROUTES, ...approvedLegalRoutes(APPROVED_LEGAL_DOCUMENTS)]);

function fail(message) {
  throw new Error(`Landing SEO check failed: ${message}`);
}

function decodeHtml(value) {
  return String(value)
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function outputPath(urlPath) {
  return urlPath === '/' ? 'index.html' : `${urlPath.slice(1)}index.html`;
}

function escapePattern(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function one(body, pattern, label) {
  const matches = [...body.matchAll(pattern)];
  if (matches.length !== 1 || !matches[0][1]) fail(`${label} must appear exactly once`);
  return matches[0][1];
}

function meta(body, attribute, value) {
  const escaped = escapePattern(value);
  const first = new RegExp(`<meta\\s+${attribute}="${escaped}"\\s+content="([^"]*)"\\s*/?>`, 'i');
  const second = new RegExp(`<meta\\s+content="([^"]*)"\\s+${attribute}="${escaped}"\\s*/?>`, 'i');
  return body.match(first)?.[1] ?? body.match(second)?.[1] ?? null;
}

function link(body, rel, hreflang = null) {
  const tags = [...body.matchAll(/<link\b[^>]*>/gi)].map(([tag]) => tag);
  return tags.find((tag) => new RegExp(`\\brel="${escapePattern(rel)}"`, 'i').test(tag)
    && (!hreflang || new RegExp(`\\bhreflang="${escapePattern(hreflang)}"`, 'i').test(tag)))
    ?.match(/\bhref="([^"]+)"/i)?.[1] ?? null;
}

const TURKISH_LETTERS = /[çğıöşüÇĞİÖŞÜ]/;
const LD_PATTERN = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;

function walkKeys(value, visit) {
  if (Array.isArray(value)) value.forEach((item) => walkKeys(item, visit));
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      visit(key);
      walkKeys(child, visit);
    }
  }
}

function visibleFaq(body) {
  return [...body.matchAll(/<details>\s*<summary>([\s\S]*?)<\/summary>\s*<div class="a">([\s\S]*?)<\/div>\s*<\/details>/g)]
    .map(([, question, answer]) => [question, answer].map((html) => decodeHtml(html.replace(/<span class="ico"[^>]*>[^<]*<\/span>/g, '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()));
}

// One JSON-LD block per page, parseable, made only of the types the page supports, and never carrying invented trust data.
function assertStructuredData(body, { pagePath, route, locale }) {
  const blocks = [...body.matchAll(LD_PATTERN)];
  if (blocks.length !== 1) fail(`${pagePath} must carry exactly one JSON-LD block`);
  let data;
  try {
    data = JSON.parse(blocks[0][1]);
  } catch {
    fail(`${pagePath} JSON-LD is not valid JSON`);
  }
  if (data['@context'] !== 'https://schema.org' || !Array.isArray(data['@graph'])) fail(`${pagePath} JSON-LD must be a schema.org graph`);
  const byType = Object.fromEntries(data['@graph'].map((node) => [node['@type'], node]));
  walkKeys(data, (key) => {
    if (['aggregateRating', 'review', 'offers', 'sameAs'].includes(key)) fail(`${pagePath} JSON-LD must not carry ${key}`);
  });
  const expectedTypes = route.id === 'home' ? ['Organization', 'WebSite'] : ['BreadcrumbList'];
  if (route.id === 'product') expectedTypes.push('SoftwareApplication');
  const faq = visibleFaq(body);
  if (faq.length > 0) expectedTypes.push('FAQPage');
  const actualTypes = data['@graph'].map((node) => node['@type']);
  if (actualTypes.join() !== expectedTypes.join()) fail(`${pagePath} JSON-LD types are ${actualTypes.join('+')}, expected ${expectedTypes.join('+')}`);
  if (byType.BreadcrumbList) {
    const items = byType.BreadcrumbList.itemListElement;
    if (items.length !== 2 || items[0].item !== `${SITE_ORIGIN}${ROUTES[0][locale]}` || items[1].item !== `${SITE_ORIGIN}${route[locale]}`) fail(`${pagePath} breadcrumb URLs are wrong`);
  }
  if (byType.FAQPage) {
    const entries = byType.FAQPage.mainEntity.map((entry) => [entry.name, entry.acceptedAnswer.text]);
    if (JSON.stringify(entries) !== JSON.stringify(faq)) fail(`${pagePath} FAQPage does not match the visible questions and answers`);
  }
}

function assertImages(body, pagePath) {
  const fetchPriority = [];
  for (const [tag] of body.matchAll(/<img\b[^>]*>/gi)) {
    if (!/\swidth="\d+"/.test(tag) || !/\sheight="\d+"/.test(tag)) fail(`${pagePath} image without width and height: ${tag.slice(0, 80)}`);
    if (!/\balt="/.test(tag)) fail(`${pagePath} image without alt: ${tag.slice(0, 80)}`);
    if (/fetchpriority="high"/.test(tag)) {
      fetchPriority.push(tag);
      if (/loading="lazy"/.test(tag)) fail(`${pagePath} lazy image marked fetchpriority=high`);
    }
  }
  if (fetchPriority.length > 1) fail(`${pagePath} has more than one fetchpriority=high image`);
}

async function assertLocalLinks({ rootDir, body, pagePath, routePaths }) {
  for (const match of body.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>/gi)) {
    const raw = match[1].replaceAll('&amp;', '&');
    if (/^(?:mailto:|tel:)/i.test(raw)) continue;
    const url = new URL(raw, `${SITE_ORIGIN}${pagePath}`);
    if (url.origin !== SITE_ORIGIN || EXTERNAL_TO_BUILD_PATHS.has(url.pathname)) continue;
    if (!routePaths.has(url.pathname)) fail(`${pagePath} links to a non-canonical public route: ${url.pathname}`);
    if (!url.hash) continue;
    const target = await readFile(path.join(rootDir, outputPath(url.pathname)), 'utf8');
    const id = decodeURIComponent(url.hash.slice(1));
    if (!new RegExp(`\\bid="${escapePattern(id)}"`).test(target)) fail(`${pagePath} fragment target is missing: ${url.pathname}${url.hash}`);
  }
}

// The opening experience ships a few HTML documents besides the public routes. Every one must be a routed page, or the single screen
// document, which is noindex and in no sitemap. Anything else the package adds as HTML fails here.
export async function assertExperienceDocuments(rootDir, routePaths, experience) {
  let documents = 0;
  for (const file of experience.pins.keys()) {
    if (!/\.html?$/i.test(file)) continue;
    const pagePath = `/${file.replace(/index\.html$/, '')}`;
    documents += 1;
    if (routePaths.has(pagePath)) continue;
    if (pagePath !== EXPERIENCE_SCREEN_DOCUMENT) fail(`the experience carries an unexpected HTML document: ${file}`);
    const body = await readFile(path.join(rootDir, file), 'utf8');
    if (meta(body, 'name', 'robots') !== 'noindex') fail(`${pagePath} screen document must be noindex`);
    if (link(body, 'canonical')) fail(`${pagePath} screen document must not declare a canonical`);
  }
  for (const route of PUBLIC_ROUTES) {
    if (!EXPERIENCE_ROUTES.includes(route) && route.id !== 'home') continue;
    for (const locale of ['tr', 'en']) {
      if (!experience.pins.has(`${route[locale].slice(1)}index.html`)) fail(`${route[locale]} is not provided by the experience`);
    }
  }
  return documents;
}

// In-app legal copies: same document, no site chrome, never indexed, canonical to the normal page.
async function assertAppLegalPages(rootDir) {
  const appPaths = new Set(APP_LEGAL_ROUTES.flatMap((route) => [route.tr, route.en]));
  let pages = 0;
  for (const route of APP_LEGAL_ROUTES) {
    const normal = PUBLIC_ROUTES.find((candidate) => candidate.id === route.id);
    if (!normal) fail(`app legal route ${route.id} has no canonical public page`);
    for (const locale of ['tr', 'en']) {
      const pagePath = route[locale];
      const body = await readFile(path.join(rootDir, outputPath(pagePath)), 'utf8');
      if (!new RegExp(`<html lang="${locale}" data-lang="${locale}">`).test(body)) fail(`${pagePath} locale shell is incorrect`);
      if (!/<meta name="robots" content="noindex,follow">/i.test(body)) fail(`${pagePath} app copy must be noindex`);
      if (link(body, 'canonical') !== `${SITE_ORIGIN}${normal[locale]}`) fail(`${pagePath} canonical must point at the normal page`);
      if (/<link\b[^>]*rel="alternate"/i.test(body)) fail(`${pagePath} app copy must not declare alternates`);
      if (/<(?:nav|footer)\b[^>]*class="(?:nav|foot)"|<aside\b|<script\b/i.test(body)) fail(`${pagePath} app copy must not carry site chrome or scripts`);
      if ((body.match(/<h1\b/gi) ?? []).length !== 1) fail(`${pagePath} must contain one H1`);
      for (const [, raw] of body.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>/gi)) {
        const href = raw.replaceAll('&amp;', '&');
        if (!href.startsWith('mailto:') && !href.startsWith('#section-') && !appPaths.has(href)) fail(`${pagePath} links outside the in-app legal set: ${href}`);
      }
      pages += 1;
    }
  }
  const sitemap = await readFile(path.join(rootDir, 'sitemap.xml'), 'utf8');
  if (sitemap.includes('/legal/app/')) fail('sitemap must not list in-app legal copies');
  return pages;
}

export async function checkSeo(rootDir = defaultRoot) {
  const routePaths = new Set(PUBLIC_ROUTES.flatMap((route) => [route.tr, route.en]));
  const titles = new Map();
  const descriptions = new Map();
  let pages = 0;

  for (const route of PUBLIC_ROUTES) {
    for (const locale of ['tr', 'en']) {
      const pagePath = route[locale];
      const body = await readFile(path.join(rootDir, outputPath(pagePath)), 'utf8');
      const legalDocument = APPROVED_LEGAL_DOCUMENTS.find((document) => document.id === route.id && document.locale === locale);
      const expected = V61_PAGES[route.id]?.metadata[locale] ?? EXPERIENCE_PAGES[route.id]?.metadata[locale] ?? (legalDocument && {
        title: `${legalDocument.title} | Neryth`,
        description: legalDocument.description,
      });
      if (!expected) fail(`${pagePath} has no approved metadata source`);
      if (!new RegExp(`<html lang="${locale}" data-lang="${locale}">`).test(body)) fail(`${pagePath} locale shell is incorrect`);
      const title = decodeHtml(one(body, /<title>([^<]+)<\/title>/gi, `${pagePath} title`));
      const description = decodeHtml(meta(body, 'name', 'description'));
      if (titles.has(title)) fail(`${pagePath} duplicates title from ${titles.get(title)}`);
      if (descriptions.has(description)) fail(`${pagePath} duplicates description from ${descriptions.get(description)}`);
      titles.set(title, pagePath);
      descriptions.set(description, pagePath);
      if (title !== expected.title || description !== expected.description) fail(`${pagePath} localized title or description drifted`);

      if (link(body, 'canonical') !== `${SITE_ORIGIN}${pagePath}`) fail(`${pagePath} canonical is incorrect`);
      for (const language of ['tr', 'en']) {
        if (link(body, 'alternate', language) !== `${SITE_ORIGIN}${route[language]}`) fail(`${pagePath} ${language} alternate is incorrect`);
      }
      if (link(body, 'alternate', 'x-default') !== `${SITE_ORIGIN}${route.en}`) fail(`${pagePath} x-default must point at the English page`);
      if (/<meta\s+name="robots"/i.test(body)) fail(`${pagePath} is indexable and must not carry a robots meta tag`);
      if (decodeHtml(meta(body, 'property', 'og:title')) !== title || decodeHtml(meta(body, 'property', 'og:description')) !== description) fail(`${pagePath} Open Graph copy drifted`);
      if (meta(body, 'property', 'og:url') !== `${SITE_ORIGIN}${pagePath}`) fail(`${pagePath} Open Graph URL drifted`);
      if (!/^https:\/\/neryth\.com\/assets\/hero\.[a-f0-9]{10}\.jpg$/.test(meta(body, 'property', 'og:image') ?? '')) fail(`${pagePath} Open Graph image is not the approved hashed hero`);
      if (meta(body, 'property', 'og:image:alt') !== SOCIAL_IMAGE_ALTS[locale]) fail(`${pagePath} localized og:image:alt drifted`);
      if (meta(body, 'name', 'twitter:image:alt') !== SOCIAL_IMAGE_ALTS[locale]) fail(`${pagePath} localized twitter:image:alt drifted`);
      if (meta(body, 'property', 'og:site_name') !== 'Neryth') fail(`${pagePath} og:site_name is missing`);
      if (meta(body, 'property', 'og:locale') !== (locale === 'tr' ? 'tr_TR' : 'en_US') || meta(body, 'property', 'og:locale:alternate') !== (locale === 'tr' ? 'en_US' : 'tr_TR')) fail(`${pagePath} og:locale pair is incorrect`);
      if (meta(body, 'property', 'og:image:width') !== String(SOCIAL_IMAGE_SIZE.width) || meta(body, 'property', 'og:image:height') !== String(SOCIAL_IMAGE_SIZE.height)) fail(`${pagePath} og:image dimensions are missing`);
      if (!/^https:\/\/neryth\.com\/assets\/hero\.[a-f0-9]{10}\.jpg$/.test(meta(body, 'name', 'twitter:image') ?? '')) fail(`${pagePath} twitter:image is not the approved hashed hero`);
      for (const rel of ['icon', 'apple-touch-icon']) if (!link(body, rel)) fail(`${pagePath} is missing the ${rel} link`);
      if (!/<link rel="icon" type="image\/png" href="\/assets\/favicon-192\.[a-f0-9]{10}\.png" sizes="192x192">/.test(body)) fail(`${pagePath} is missing the 192px PNG icon`);
      if (new RegExp(`class="[^"]*\\bL-${locale === 'tr' ? 'en' : 'tr'}\\b`).test(body)) fail(`${pagePath} still ships the other language in its DOM`);
      for (const [, attribute, value] of body.matchAll(/\b(alt|aria-label)="([^"]*)"/g)) {
        if (locale === 'en' && TURKISH_LETTERS.test(decodeHtml(value))) fail(`${pagePath} English page carries Turkish ${attribute} text: ${value}`);
        if (value.includes('||')) fail(`${pagePath} carries an unresolved bilingual attribute`);
      }
      if (route.id === 'mobile') assertMobilePage(body, locale);
      assertStructuredData(body, { pagePath, route, locale });
      assertImages(body, pagePath);
      if ((body.match(/<h1\b/gi) ?? []).length !== 1) fail(`${pagePath} must contain one H1`);
      await assertLocalLinks({ rootDir, body, pagePath, routePaths });
      pages += 1;
    }
  }

  for (const gateway of GATEWAY_ROUTES) {
    const body = await readFile(path.join(rootDir, gateway.path === '/' ? 'index.html' : gateway.path.slice(1)), 'utf8');
    if (!/<meta name="robots" content="noindex,follow">/i.test(body)) fail(`${gateway.path} gateway must be noindex`);
    if (link(body, 'canonical') !== `${SITE_ORIGIN}/en/`) fail(`${gateway.path} gateway canonical must be the English home, not a locale of its own`);
    if (/<script(?![^>]*\bsrc=)/i.test(body)) fail(`${gateway.path} gateway contains inline executable script`);
    if ((body.match(/<script\b[^>]*\bsrc="\/assets\/gateway\.[a-f0-9]{10}\.js"[^>]*>/gi) ?? []).length !== 1) fail(`${gateway.path} gateway must load one external hashed script`);
  }

  const sitemap = await readFile(path.join(rootDir, 'sitemap.xml'), 'utf8');
  const entries = [...sitemap.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((match) => match[1]);
  const seen = new Set();
  for (const entry of entries) {
    const loc = entry.match(/<loc>([^<]+)<\/loc>/)?.[1];
    const pagePath = loc?.startsWith(SITE_ORIGIN) ? loc.slice(SITE_ORIGIN.length) : null;
    const route = PUBLIC_ROUTES.find((candidate) => candidate.tr === pagePath || candidate.en === pagePath);
    if (!route) fail(`sitemap lists a URL that is not a canonical public page: ${loc}`);
    if (seen.has(loc)) fail(`sitemap lists ${loc} twice`);
    seen.add(loc);
    const locale = route.tr === pagePath ? 'tr' : 'en';
    const document = APPROVED_LEGAL_DOCUMENTS.find((candidate) => candidate.id === route.id && candidate.locale === locale);
    const expectedLastmod = PAGE_LASTMOD[route.id] ?? document?.effectiveDate;
    if (entry.match(/<lastmod>([^<]+)<\/lastmod>/)?.[1] !== expectedLastmod || !/^\d{4}-\d{2}-\d{2}$/.test(expectedLastmod ?? '')) fail(`sitemap lastmod for ${loc} is missing or not the committed date`);
    const alternates = Object.fromEntries([...entry.matchAll(/<xhtml:link rel="alternate" hreflang="([^"]+)" href="([^"]+)"\/>/g)].map((match) => [match[1], match[2]]));
    const expectedAlternates = { tr: `${SITE_ORIGIN}${route.tr}`, en: `${SITE_ORIGIN}${route.en}`, 'x-default': `${SITE_ORIGIN}${route.en}` };
    if (JSON.stringify(alternates) !== JSON.stringify(expectedAlternates)) fail(`sitemap hreflang alternates for ${loc} do not match the page`);
  }
  const expectedUrls = new Set([...routePaths].map((entry) => `${SITE_ORIGIN}${entry}`));
  if (seen.size !== expectedUrls.size || [...expectedUrls].some((url) => !seen.has(url))) fail('sitemap routes are incomplete or unexpected');
  const urls = seen;
  return Object.freeze({ pages, sitemapUrls: urls.size, appLegalPages: await assertAppLegalPages(rootDir), experienceDocuments: await assertExperienceDocuments(rootDir, routePaths, await loadExperience()) });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rootDir = process.argv[2] ? path.resolve(process.argv[2]) : defaultRoot;
  const result = await checkSeo(rootDir);
  console.log(`Landing SEO: PASS (${result.pages} pages, ${result.sitemapUrls} sitemap URLs, ${result.appLegalPages} in-app legal copies)`);
}
