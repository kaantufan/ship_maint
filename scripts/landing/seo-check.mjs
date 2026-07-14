import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_ORIGIN, GATEWAY_ROUTES, LEGACY_REDIRECTS, MEDIA_CONTRACT, ROUTES, SITE_ORIGIN } from './config.mjs';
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

function localFileForPath(rootDir, pathname) {
  const relative = pathname.replace(/^\/+/, '');
  if (!relative) return path.join(rootDir, 'index.html');
  return pathname.endsWith('/') ? path.join(rootDir, relative, 'index.html') : path.join(rootDir, relative);
}

function elementIds(html) {
  return new Set([...html.matchAll(/\bid="([^"]+)"/gi)].map((match) => decodeHtml(match[1])));
}

async function assertLocalReference(rootDir, value, sourceFile, { fragment = false, base = SITE_ORIGIN } = {}) {
  if (!value || value.startsWith('mailto:') || value.startsWith('tel:')) return;
  let url;
  try {
    url = new URL(value, base);
  } catch {
    throw new Error(`SEO check failed: ${sourceFile} contains an invalid URL: ${value}`);
  }
  if (url.origin === APP_ORIGIN) return;
  assert(url.origin === SITE_ORIGIN, `${sourceFile} contains an external reference: ${value}`);
  const target = localFileForPath(rootDir, url.pathname);
  let details;
  try {
    details = await stat(target);
  } catch {
    throw new Error(`SEO check failed: ${sourceFile} reference is missing: ${value}`);
  }
  assert(details.isFile(), `${sourceFile} reference is not a file: ${value}`);
  if (fragment && url.hash) {
    assert(/\.html$/i.test(target), `${sourceFile} fragment points at a non-HTML asset: ${value}`);
    const targetHtml = await readFile(target, 'utf8');
    assert(elementIds(targetHtml).has(decodeURIComponent(url.hash.slice(1))), `${sourceFile} fragment target is missing: ${value}`);
  }
}

async function assertPageReferences(rootDir, html, file) {
  const base = linkValue(html, (candidate) => candidate.rel === 'canonical') || SITE_ORIGIN;
  for (const anchor of allTags(html, 'a')) await assertLocalReference(rootDir, anchor.href, file, { fragment: true, base });
  for (const element of [...allTags(html, 'img'), ...allTags(html, 'script')]) await assertLocalReference(rootDir, element.src, file);
  for (const source of allTags(html, 'source')) {
    for (const candidate of String(source.srcset ?? '').split(',').map((entry) => entry.trim().split(/\s+/)[0]).filter(Boolean)) {
      await assertLocalReference(rootDir, candidate, file);
    }
  }
  for (const link of allTags(html, 'link')) {
    if (link.href?.startsWith('/')) await assertLocalReference(rootDir, link.href, file);
  }
}

function jpegDimensions(bytes, label) {
  assert(bytes[0] === 0xff && bytes[1] === 0xd8, `${label} is not a JPEG`);
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) { offset += 1; continue; }
    const marker = bytes[offset + 1];
    if (marker === 0xd9 || marker === 0xda) break;
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > bytes.length) break;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) };
    }
    offset += length + 2;
  }
  throw new Error(`SEO check failed: ${label} has no JPEG dimensions`);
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
  const releaseHoldingLegal = approvedDocuments(LEGAL_DOCUMENTS).length === 0;
  if (releaseHoldingLegal) assert(routes.length === 7, 'pre-approval public route manifest must contain exactly seven commercial pairs');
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
    assert(alternates.get('x-default') === `${SITE_ORIGIN}/`, `${file} has an incorrect x-default hreflang`);

    assert(metaValue(html, 'og:title', 'property') === title, `${file} has an incorrect og:title`);
    assert(metaValue(html, 'og:description', 'property') === description, `${file} has an incorrect og:description`);
    assert(metaValue(html, 'og:url', 'property') === expected, `${file} has an incorrect og:url`);
    const socialImage = metaValue(html, 'og:image', 'property');
    assert(socialImage.startsWith(`${SITE_ORIGIN}/`), `${file} og:image must use the site origin`);
    await assertLocalAsset(rootDir, new URL(socialImage).pathname, `${file} og:image`);
    assert(/\/assets\/social-card\.[a-f0-9]{10}\.jpg$/.test(new URL(socialImage).pathname), `${file} must use the hashed 1200x630 JPEG social card`);
    const expectedSocialAlt = MEDIA_CONTRACT.find((media) => media.id === 'social-card')?.alt?.[locale];
    assert(metaValue(html, 'og:image:alt', 'property') === expectedSocialAlt, `${file} has an incorrect localized og:image:alt`);
    assert(metaValue(html, 'twitter:card', 'name') === 'summary_large_image', `${file} has no large social card`);
    assert(metaValue(html, 'twitter:title', 'name') === title, `${file} has an incorrect twitter:title`);
    assert(metaValue(html, 'twitter:description', 'name') === description, `${file} has an incorrect twitter:description`);
    assert(metaValue(html, 'twitter:image', 'name') === socialImage, `${file} has an incorrect twitter:image`);
    assert(metaValue(html, 'twitter:image:alt', 'name') === expectedSocialAlt, `${file} has an incorrect localized twitter:image:alt`);
    assert(allTags(html, 'h1').length === 1, `${file} must contain exactly one h1`);
    assert(linkValue(html, (candidate) => candidate.rel === 'icon') === '/favicon.ico', `${file} must reference /favicon.ico`);
    assert(linkValue(html, (candidate) => candidate.rel === 'manifest') === '/site.webmanifest', `${file} must reference /site.webmanifest`);
    await assertPageReferences(rootDir, html, file);

    sitemapExpected.add(expected);
    if (route.id === 'home' && locale === 'tr') homepage = { html, file };
  }

  assert(homepage, 'Turkish homepage was not checked');
  assertStructuredData(homepage.html, homepage.file);

  const socialImage = metaValue(homepage.html, 'og:image', 'property');
  const socialBytes = await readFile(path.join(rootDir, new URL(socialImage).pathname.replace(/^\/+/, '')));
  const socialDimensions = jpegDimensions(socialBytes, 'social card');
  assert(socialDimensions.width === 1200 && socialDimensions.height === 630, 'social card must be 1200x630');

  const robots = await readFile(path.join(rootDir, 'robots.txt'), 'utf8');
  assert(/^User-agent:\s*\*$/m.test(robots), 'robots.txt must declare all user agents');
  assert(/^Allow:\s*\/$/m.test(robots), 'robots.txt must allow the public root');
  assert(new RegExp(`^Sitemap:\\s*${SITE_ORIGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/sitemap\\.xml$`, 'm').test(robots), 'robots.txt must name the canonical sitemap');

  const sitemap = await readFile(path.join(rootDir, 'sitemap.xml'), 'utf8');
  const sitemapUrls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => decodeHtml(match[1]));
  assert(new Set(sitemapUrls).size === sitemapUrls.length, 'sitemap.xml contains duplicate URLs');
  assert(new Set(sitemapUrls).size === sitemapExpected.size, 'sitemap.xml route count differs from generated routes');
  for (const url of sitemapUrls) assert(sitemapExpected.has(url), `sitemap.xml contains an ungenerated route: ${url}`);
  if (releaseHoldingLegal) assert(sitemapUrls.length === 14, 'pre-approval sitemap must contain exactly 14 commercial URLs');
  for (const gateway of GATEWAY_ROUTES) assert(!sitemapUrls.includes(`${SITE_ORIGIN}${gateway.path}`), `sitemap.xml must omit gateway ${gateway.path}`);
  for (const redirect of LEGACY_REDIRECTS) assert(!sitemapUrls.includes(`${SITE_ORIGIN}${redirect.from}`), `sitemap.xml must omit compatibility route ${redirect.from}`);

  for (const gateway of GATEWAY_ROUTES) {
    const gatewayFile = localFileForPath(rootDir, gateway.path);
    const html = await readFile(gatewayFile, 'utf8');
    assert(metaValue(html, 'robots', 'name') === 'noindex,follow', `${gateway.path} gateway must be noindex`);
    const links = allTags(html, 'a').map((anchor) => anchor.href).sort();
    assert(JSON.stringify(links) === JSON.stringify(['/en/', '/tr/']), `${gateway.path} gateway must expose only the two locale links`);
    const gatewayStyles = allTags(html, 'link').filter((link) => link.rel === 'stylesheet');
    assert(gatewayStyles.length === 1 && gatewayStyles[0].href?.startsWith('/assets/gateway.'), `${gateway.path} gateway must use one self-hosted hashed stylesheet`);
    await assertLocalAsset(rootDir, gatewayStyles[0].href, `${gateway.path} gateway stylesheet`);
    assert(allTags(html, 'script').length === 1 && allTags(html, 'script')[0].src?.startsWith('/assets/gateway.'), `${gateway.path} gateway must use one external hashed script`);
    assert(!/<script\b(?![^>]*\bsrc=)/i.test(html), `${gateway.path} gateway contains inline executable script`);
  }

  for (const redirect of LEGACY_REDIRECTS) {
    const file = localFileForPath(rootDir, redirect.from);
    const html = await readFile(file, 'utf8');
    assert(metaValue(html, 'robots', 'name') === 'noindex,follow', `${redirect.from} compatibility route must be noindex`);
    assert(linkValue(html, (candidate) => candidate.rel === 'canonical') === `${SITE_ORIGIN}${redirect.to}`, `${redirect.from} compatibility canonical is wrong`);
    const refresh = allTags(html, 'meta').find((candidate) => candidate['http-equiv']?.toLowerCase() === 'refresh')?.content;
    assert(refresh === `0;url=${redirect.to}`, `${redirect.from} compatibility redirect target is wrong`);
  }

  const manifest = JSON.parse(await readFile(path.join(rootDir, 'site.webmanifest'), 'utf8'));
  assert(manifest.name === 'Neryth' && manifest.short_name === 'Neryth', 'web manifest brand name is incorrect');
  assert(manifest.start_url === '/tr/' && manifest.scope === '/', 'web manifest start/scope is incorrect');
  assert(Array.isArray(manifest.icons) && manifest.icons.length >= 2, 'web manifest must contain self-hosted icons');
  for (const icon of manifest.icons) await assertLocalAsset(rootDir, icon.src, 'web manifest icon');
  await assertLocalAsset(rootDir, '/favicon.ico', 'favicon');

  return Object.freeze({ pages: pages.length, routes: routes.length, sitemapUrls: sitemapUrls.length, titles: titles.size, descriptions: descriptions.size, appOrigin: APP_ORIGIN });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await checkSeo(process.argv[2] ? path.resolve(process.argv[2]) : defaultRoot);
  console.log(`Landing SEO: PASS (${result.pages} pages, ${result.sitemapUrls} sitemap URLs)`);
}
