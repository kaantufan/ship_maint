import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GATEWAY_ROUTES, ROUTES, SITE_ORIGIN, SOCIAL_IMAGE_ALTS, V61_PAGES } from './config.mjs';
import { approvedDocuments, approvedLegalRoutes } from './claims-check.mjs';
import { LEGAL_DOCUMENTS } from './content/claims.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const defaultRoot = path.join(repoRoot, 'landing_page');
const APPROVED_LEGAL_DOCUMENTS = Object.freeze(approvedDocuments(LEGAL_DOCUMENTS));
const PUBLIC_ROUTES = Object.freeze([...ROUTES, ...approvedLegalRoutes(APPROVED_LEGAL_DOCUMENTS)]);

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

async function assertLocalLinks({ rootDir, body, pagePath, routePaths }) {
  for (const match of body.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>/gi)) {
    const raw = match[1].replaceAll('&amp;', '&');
    if (/^(?:mailto:|tel:)/i.test(raw)) continue;
    const url = new URL(raw, `${SITE_ORIGIN}${pagePath}`);
    if (url.origin !== SITE_ORIGIN) continue;
    if (!routePaths.has(url.pathname)) fail(`${pagePath} links to a non-canonical public route: ${url.pathname}`);
    if (!url.hash) continue;
    const target = await readFile(path.join(rootDir, outputPath(url.pathname)), 'utf8');
    const id = decodeURIComponent(url.hash.slice(1));
    if (!new RegExp(`\\bid="${escapePattern(id)}"`).test(target)) fail(`${pagePath} fragment target is missing: ${url.pathname}${url.hash}`);
  }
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
      const expected = V61_PAGES[route.id]?.metadata[locale] ?? (legalDocument && {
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
      if (link(body, 'alternate', 'x-default') !== `${SITE_ORIGIN}/`) fail(`${pagePath} x-default is incorrect`);
      if (decodeHtml(meta(body, 'property', 'og:title')) !== title || decodeHtml(meta(body, 'property', 'og:description')) !== description) fail(`${pagePath} Open Graph copy drifted`);
      if (meta(body, 'property', 'og:url') !== `${SITE_ORIGIN}${pagePath}`) fail(`${pagePath} Open Graph URL drifted`);
      if (!/^https:\/\/neryth\.com\/assets\/hero\.[a-f0-9]{10}\.jpg$/.test(meta(body, 'property', 'og:image') ?? '')) fail(`${pagePath} Open Graph image is not the approved hashed hero`);
      if (meta(body, 'property', 'og:image:alt') !== SOCIAL_IMAGE_ALTS[locale]) fail(`${pagePath} localized og:image:alt drifted`);
      if (meta(body, 'name', 'twitter:image:alt') !== SOCIAL_IMAGE_ALTS[locale]) fail(`${pagePath} localized twitter:image:alt drifted`);
      if ((body.match(/<h1\b/gi) ?? []).length !== 1) fail(`${pagePath} must contain one H1`);
      await assertLocalLinks({ rootDir, body, pagePath, routePaths });
      pages += 1;
    }
  }

  for (const gateway of GATEWAY_ROUTES) {
    const body = await readFile(path.join(rootDir, gateway.path === '/' ? 'index.html' : gateway.path.slice(1)), 'utf8');
    if (!/<meta name="robots" content="noindex,follow">/i.test(body)) fail(`${gateway.path} gateway must be noindex`);
    if (/<script(?![^>]*\bsrc=)/i.test(body)) fail(`${gateway.path} gateway contains inline executable script`);
    if ((body.match(/<script\b[^>]*\bsrc="\/assets\/gateway\.[a-f0-9]{10}\.js"[^>]*>/gi) ?? []).length !== 1) fail(`${gateway.path} gateway must load one external hashed script`);
  }

  const sitemap = await readFile(path.join(rootDir, 'sitemap.xml'), 'utf8');
  const urls = new Set([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]));
  const expectedUrls = new Set([...routePaths].map((entry) => `${SITE_ORIGIN}${entry}`));
  if (urls.size !== expectedUrls.size || [...expectedUrls].some((url) => !urls.has(url))) fail('sitemap routes are incomplete or unexpected');
  return Object.freeze({ pages, sitemapUrls: urls.size });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rootDir = process.argv[2] ? path.resolve(process.argv[2]) : defaultRoot;
  const result = await checkSeo(rootDir);
  console.log(`Landing SEO: PASS (${result.pages} pages, ${result.sitemapUrls} sitemap URLs)`);
}
