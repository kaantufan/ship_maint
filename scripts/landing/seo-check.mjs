import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_ORIGIN, ROUTES, SITE_ORIGIN } from './config.mjs';
import { LEGAL_DOCUMENTS } from './content/claims.mjs';
import { approvedDocuments, approvedLegalRoutes } from './claims-check.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const defaultRoot = path.join(projectRoot, 'landing_page');
const ENTITY_MAP = Object.freeze({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" });

function decodeHtml(value) {
  return String(value).replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => ENTITY_MAP[entity] ?? entity);
}

function parseAttributes(tag) {
  const attributes = {};
  for (const match of tag.matchAll(/([:\w-]+)\s*=\s*"([^"]*)"/g)) attributes[match[1].toLowerCase()] = decodeHtml(match[2]);
  return attributes;
}

function allTags(html, tagName) {
  return [...html.matchAll(new RegExp(`<${tagName}\\b[^>]*>`, 'gi'))].map((match) => parseAttributes(match[0]));
}

function metaValue(html, key, attribute) {
  const tag = allTags(html, 'meta').find((candidate) => candidate[attribute] === key);
  return tag?.content || '';
}

function linkValue(html, predicate) {
  const tag = allTags(html, 'link').find(predicate);
  return tag?.href || '';
}

function routeFiles() {
  const legalRoutes = approvedLegalRoutes(approvedDocuments(LEGAL_DOCUMENTS));
  return [...ROUTES, ...legalRoutes];
}

function routePath(route, locale) {
  return locale === 'tr' ? route.tr : route.en;
}

function outputFile(rootDir, route, locale) {
  const href = routePath(route, locale).replace(/^\//, '');
  return path.join(rootDir, href.endsWith('/') ? `${href}index.html` : href);
}

function expectedCanonical(route, locale) {
  return `${SITE_ORIGIN}${routePath(route, locale)}`;
}

function assert(condition, message) {
  if (!condition) throw new Error(`SEO check failed: ${message}`);
}

async function assertLocalAsset(rootDir, href, label) {
  assert(href.startsWith('/'), `${label} must be a root-relative self-hosted path`);
  const relative = href.replace(/^\/+/, '');
  assert(!relative.split('/').includes('..'), `${label} contains traversal`);
  try {
    const details = await stat(path.join(rootDir, relative));
    assert(details.isFile(), `${label} is not a file: ${href}`);
  } catch {
    throw new Error(`SEO check failed: ${label} is missing: ${href}`);
  }
}

function assertStructuredData(html, file) {
  const scripts = [...html.matchAll(/<script\s+type="application\/ld\+json">([\s\S]*?)<\/script>/gi)];
  // JSON-LD is optional here. If a future approved graph is added, validate it
  // against the same no-invented-claims contract instead of silently accepting
  // ratings, offers, prices, addresses, or people counts.
  if (scripts.length === 0) return;
  assert(scripts.length === 1, `${file} must contain at most one homepage JSON-LD graph`);
  let graph;
  try {
    graph = JSON.parse(scripts[0][1]);
  } catch {
    throw new Error(`SEO check failed: ${file} has invalid JSON-LD`);
  }
  const nodes = Array.isArray(graph['@graph']) ? graph['@graph'] : [graph];
  const allowedTypes = new Set(['Organization', 'WebSite', 'SoftwareApplication']);
  for (const node of nodes) {
    assert(allowedTypes.has(node?.['@type']), `${file} contains an unapproved JSON-LD type`);
    for (const forbidden of ['aggregateRating', 'offers', 'price', 'address', 'employee', 'review']) {
      assert(!(forbidden in node), `${file} contains unverified JSON-LD field: ${forbidden}`);
    }
  }
  assert(nodes.some((node) => node?.['@type'] === 'Organization'), `${file} JSON-LD is missing Organization`);
  assert(nodes.some((node) => node?.['@type'] === 'WebSite'), `${file} JSON-LD is missing WebSite`);
}

export async function checkSeo(rootDir = defaultRoot) {
  const routes = routeFiles();
  const pages = routes.flatMap((route) => ['tr', 'en'].map((locale) => ({ route, locale })));
  const titles = new Map();
  const descriptions = new Map();
  const sitemapExpected = new Set();
  let homepage;

  for (const { route, locale } of pages) {
    const filePath = outputFile(rootDir, route, locale);
    const file = path.relative(rootDir, filePath).replaceAll(path.sep, '/');
    let html;
    try {
      html = await readFile(filePath, 'utf8');
    } catch {
      throw new Error(`SEO check failed: generated route is missing: ${file}`);
    }
    const title = decodeHtml(html.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '').trim();
    const description = metaValue(html, 'description', 'name').trim();
    const canonical = linkValue(html, (candidate) => candidate.rel === 'canonical');
    const expected = expectedCanonical(route, locale);
    assert(title.length > 0, `${file} has no title`);
    assert(description.length > 0, `${file} has no description`);
    assert(!titles.has(title), `${file} duplicates title from ${titles.get(title)}`);
    assert(!descriptions.has(description), `${file} duplicates description from ${descriptions.get(description)}`);
    titles.set(title, file);
    descriptions.set(description, file);
    assert(canonical === expected, `${file} canonical must be ${expected}`);

    const alternates = new Map(allTags(html, 'link')
      .filter((candidate) => candidate.rel === 'alternate' && candidate.hreflang)
      .map((candidate) => [candidate.hreflang, candidate.href]));
    assert(alternates.get(locale) === expected, `${file} is missing its reciprocal ${locale} hreflang`);
    assert(alternates.get(locale === 'tr' ? 'en' : 'tr') === expectedCanonical(route, locale === 'tr' ? 'en' : 'tr'), `${file} has an incorrect reciprocal hreflang`);
    assert(alternates.get('x-default') === expectedCanonical(route, 'tr'), `${file} has an incorrect x-default hreflang`);

    assert(metaValue(html, 'og:title', 'property') === title, `${file} has an incorrect og:title`);
    assert(metaValue(html, 'og:description', 'property') === description, `${file} has an incorrect og:description`);
    assert(metaValue(html, 'og:url', 'property') === expected, `${file} has an incorrect og:url`);
    const socialImage = metaValue(html, 'og:image', 'property');
    assert(socialImage.startsWith(`${SITE_ORIGIN}/`), `${file} og:image must use the site origin`);
    await assertLocalAsset(rootDir, new URL(socialImage).pathname, `${file} og:image`);
    assert(metaValue(html, 'twitter:card', 'name') === 'summary_large_image', `${file} has no large social card`);
    assert(metaValue(html, 'twitter:title', 'name') === title, `${file} has an incorrect twitter:title`);
    assert(metaValue(html, 'twitter:description', 'name') === description, `${file} has an incorrect twitter:description`);
    assert(metaValue(html, 'twitter:image', 'name') === socialImage, `${file} has an incorrect twitter:image`);
    assert(allTags(html, 'h1').length === 1, `${file} must contain exactly one h1`);
    assert(linkValue(html, (candidate) => candidate.rel === 'icon') === '/favicon.ico', `${file} must reference /favicon.ico`);
    assert(linkValue(html, (candidate) => candidate.rel === 'manifest') === '/site.webmanifest', `${file} must reference /site.webmanifest`);

    sitemapExpected.add(expected);
    if (route.id === 'home' && locale === 'tr') homepage = { html, file };
  }

  assert(homepage, 'Turkish homepage was not checked');
  assertStructuredData(homepage.html, homepage.file);

  const robots = await readFile(path.join(rootDir, 'robots.txt'), 'utf8');
  assert(/^User-agent:\s*\*$/m.test(robots), 'robots.txt must declare all user agents');
  assert(/^Allow:\s*\/$/m.test(robots), 'robots.txt must allow the public root');
  assert(new RegExp(`^Sitemap:\\s*${SITE_ORIGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/sitemap\\.xml$`, 'm').test(robots), 'robots.txt must name the canonical sitemap');

  const sitemap = await readFile(path.join(rootDir, 'sitemap.xml'), 'utf8');
  const sitemapUrls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => decodeHtml(match[1]));
  assert(new Set(sitemapUrls).size === sitemapUrls.length, 'sitemap.xml contains duplicate URLs');
  assert(new Set(sitemapUrls).size === sitemapExpected.size, 'sitemap.xml route count differs from generated routes');
  for (const url of sitemapUrls) assert(sitemapExpected.has(url), `sitemap.xml contains an ungenerated route: ${url}`);

  const manifest = JSON.parse(await readFile(path.join(rootDir, 'site.webmanifest'), 'utf8'));
  assert(manifest.name === 'Neryth' && manifest.short_name === 'Neryth', 'web manifest brand name is incorrect');
  assert(manifest.start_url === '/landing.html' && manifest.scope === '/', 'web manifest start/scope is incorrect');
  assert(Array.isArray(manifest.icons) && manifest.icons.length >= 2, 'web manifest must contain self-hosted icons');
  for (const icon of manifest.icons) await assertLocalAsset(rootDir, icon.src, 'web manifest icon');
  await assertLocalAsset(rootDir, '/favicon.ico', 'favicon');

  return Object.freeze({ pages: pages.length, routes: routes.length, sitemapUrls: sitemapUrls.length, titles: titles.size, descriptions: descriptions.size, appOrigin: APP_ORIGIN });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await checkSeo(process.argv[2] ? path.resolve(process.argv[2]) : defaultRoot);
  console.log(`Landing SEO: PASS (${result.pages} pages, ${result.sitemapUrls} sitemap URLs)`);
}
