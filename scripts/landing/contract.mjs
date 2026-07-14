import {
  AVAILABILITY_CONTRACT,
  GATEWAY_ROUTES,
  LEGACY_REDIRECTS,
  LOCALES,
  MEDIA_CONTRACT,
  ROUTES,
} from './config.mjs';
import { approvedClaims, legalReleaseGate } from './claims-check.mjs';
import { LEGAL_DOCUMENTS, LEGAL_ROUTE_DEFINITIONS, PUBLIC_CLAIMS } from './content/claims.mjs';
import { en } from './content/en.mjs';
import { tr } from './content/tr.mjs';

const PAGE_FIELDS = Object.freeze(['title', 'description', 'eyebrow', 'heading', 'intro']);
const PAGE_IDS = Object.freeze(['home', 'product', 'solutions', 'pricing', 'resources', 'about', 'contact']);
const AVAILABILITY_STAGES = new Set(['private-beta']);
const PRICING_STAGES = new Set(['case-by-case']);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireString(value, label) {
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error(`${label} must be a non-empty string`);
  return value;
}

function validateLocales(locales, content) {
  if (!Array.isArray(locales) || locales.length !== 2) throw new Error('locale contract requires tr and en');
  const ids = locales.map((locale) => requireString(locale?.id, 'locale contract id'));
  if (new Set(ids).size !== ids.length || !ids.includes('tr') || !ids.includes('en')) throw new Error('locale contract requires unique tr and en entries');
  for (const locale of locales) {
    requireString(locale.languageName, `locale contract ${locale.id} languageName`);
    if (locale.direction !== 'ltr') throw new Error(`locale contract ${locale.id} direction is unsupported`);
    if (locale.prefix !== `/${locale.id}/`) throw new Error(`locale contract ${locale.id} prefix is invalid`);
    if (content[locale.id]?.locale !== locale.id) throw new Error(`locale contract ${locale.id} content is missing`);
  }
  return ids;
}

function validateRoutes(routes, localeIds) {
  if (!Array.isArray(routes) || routes.length === 0) throw new Error('route contract requires commercial routes');
  const routeIds = new Set();
  const canonicalPaths = new Set();
  for (const route of routes) {
    const id = requireString(route?.id, 'route contract id');
    if (routeIds.has(id)) throw new Error(`route contract has duplicate id: ${id}`);
    routeIds.add(id);
    for (const locale of localeIds) {
      const routePath = requireString(route[locale], `route contract ${id}:${locale}`);
      if (!routePath.startsWith(`/${locale}/`) || !routePath.endsWith('/') || routePath.includes('..')) {
        throw new Error(`route contract ${id}:${locale} must be a locale-prefixed directory`);
      }
      if (canonicalPaths.has(routePath)) throw new Error(`route contract has duplicate path: ${routePath}`);
      canonicalPaths.add(routePath);
    }
  }
  if (PAGE_IDS.some((id) => !routeIds.has(id)) || routeIds.size !== PAGE_IDS.length) throw new Error('route contract has an invalid commercial page set');
  return { routeIds, canonicalPaths };
}

function validatePages({ routes, localeIds, content }) {
  let count = 0;
  for (const locale of localeIds) {
    for (const route of routes) {
      const page = content[locale]?.pages?.[route.id];
      if (!isRecord(page)) throw new Error(`page contract is missing ${route.id}:${locale}`);
      for (const field of PAGE_FIELDS) requireString(page[field], `page contract ${route.id}:${locale}.${field}`);
      count += 1;
    }
  }
  return count;
}

function validateContentNode(value, path) {
  if (typeof value === 'string') {
    requireString(value, `content contract ${path}`);
    return;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) throw new Error(`content contract ${path} must not be empty`);
    value.forEach((entry, index) => validateContentNode(entry, `${path}[${index}]`));
    return;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) throw new Error(`content contract ${path} must not be empty`);
    for (const [key, entry] of entries) {
      if (key === 'imageKey' && entry === null) continue;
      validateContentNode(entry, `${path}.${key}`);
    }
    return;
  }
  throw new Error(`content contract ${path} is missing or invalid`);
}

function validateContent(content, localeIds) {
  for (const locale of localeIds) {
    const language = content[locale];
    if (!isRecord(language)) throw new Error(`content contract ${locale} is missing`);
    validateContentNode(language, locale);
    if (language.product.modules.length !== 8) throw new Error(`content contract ${locale}.product.modules requires eight groups`);
    if (language.product.proofStrip.length !== 4) throw new Error(`content contract ${locale}.product.proofStrip requires four items`);
    if (language.product.proofTabs.length !== 4) throw new Error(`content contract ${locale}.product.proofTabs requires four items`);
  }
}

function validateAvailability(availability) {
  if (!isRecord(availability) || !AVAILABILITY_STAGES.has(availability.stage)) throw new Error('availability contract has an invalid stage');
  if (!PRICING_STAGES.has(availability.pricing)) throw new Error('availability contract has an invalid pricing state');
  if (typeof availability.selfServeSignup !== 'boolean') throw new Error('availability contract selfServeSignup must be boolean');
  if (!Number.isInteger(availability.walkthroughMinutesTarget) || availability.walkthroughMinutesTarget <= 0) throw new Error('availability contract walkthroughMinutesTarget must be positive');
  if (availability.walkthroughTiming !== 'approximate') throw new Error('availability contract walkthroughTiming must be approximate');
  return availability.stage;
}

function validateMedia(media, localeIds) {
  if (!Array.isArray(media) || media.length === 0) throw new Error('media contract requires entries');
  const ids = new Set();
  for (const entry of media) {
    const id = requireString(entry?.id, 'media contract id');
    if (ids.has(id)) throw new Error(`media contract has duplicate id: ${id}`);
    ids.add(id);
    if (!Array.isArray(entry.sources) || entry.sources.length === 0) throw new Error(`media contract ${id} requires sources`);
    for (const source of entry.sources) {
      requireString(source, `media contract ${id} source`);
      if (source.startsWith('/') || source.includes('..') || /^https?:/i.test(source)) throw new Error(`media contract ${id} source is unsafe`);
    }
    for (const locale of localeIds) requireString(entry.alt?.[locale], `media contract ${id} alt:${locale}`);
  }
  return ids.size;
}

function validateGateways(gateways) {
  if (!Array.isArray(gateways) || gateways.length !== 2) throw new Error('route contract requires two locale gateways');
  const paths = gateways.map((gateway) => gateway?.path);
  if (!paths.includes('/') || !paths.includes('/landing.html') || gateways.some((gateway) => gateway.noindex !== true)) {
    throw new Error('route contract gateways must be / and /landing.html with noindex');
  }
  return { count: paths.length, paths: new Set(paths) };
}

function validateRedirects(redirects, canonicalPaths, localeIds, gatewayPaths) {
  if (!Array.isArray(redirects)) throw new Error('redirect contract must be an array');
  if (redirects.length !== LEGACY_REDIRECTS.length) throw new Error('redirect contract does not cover the exact legacy route matrix');
  const expectedBySource = new Map(LEGACY_REDIRECTS.map((redirect) => [redirect.from, redirect]));
  const sources = new Set();
  for (const redirect of redirects) {
    const expected = expectedBySource.get(redirect?.from);
    if (!localeIds.includes(redirect?.locale)
      || typeof redirect.from !== 'string'
      || !redirect.from.startsWith('/')
      || !redirect.from.endsWith('.html')
      || redirect.from.includes('..')
      || sources.has(redirect.from)
      || gatewayPaths.has(redirect.from)
      || !canonicalPaths.has(redirect.to)
      || redirect.noindex !== true) {
      throw new Error('redirect contract contains an invalid compatibility redirect');
    }
    if (!expected
      || redirect.to !== expected.to
      || redirect.locale !== expected.locale
      || redirect.noindex !== expected.noindex) {
      throw new Error(`redirect contract differs from the exact legacy route matrix: ${redirect.from}`);
    }
    sources.add(redirect.from);
  }
  if ([...expectedBySource.keys()].some((source) => !sources.has(source))) throw new Error('redirect contract is missing an exact legacy route');
  return sources.size;
}

function validateLegal(legal, canonicalPaths) {
  if (!isRecord(legal) || !Array.isArray(legal.definitions) || !Array.isArray(legal.documents)) throw new Error('legal contract is invalid');
  const ids = new Set();
  const paths = new Set();
  for (const definition of legal.definitions) {
    const id = requireString(definition.id, 'legal contract id');
    if (ids.has(id)) throw new Error(`legal contract has duplicate id: ${id}`);
    ids.add(id);
    for (const locale of ['tr', 'en']) {
      const routePath = requireString(definition[locale], `legal contract ${definition.id}:${locale}`);
      if (!routePath.startsWith(`/${locale}/`) || !routePath.endsWith('/') || canonicalPaths.has(routePath) || paths.has(routePath)) throw new Error(`legal contract route is invalid: ${definition.id}:${locale}`);
      paths.add(routePath);
    }
  }
  return legalReleaseGate({ claims: legal.claims, documents: legal.documents });
}

export const LANDING_CONTRACT = Object.freeze({
  locales: LOCALES,
  content: Object.freeze({ tr, en }),
  claims: PUBLIC_CLAIMS,
  availability: AVAILABILITY_CONTRACT,
  legal: Object.freeze({ definitions: LEGAL_ROUTE_DEFINITIONS, documents: LEGAL_DOCUMENTS, claims: PUBLIC_CLAIMS }),
  media: MEDIA_CONTRACT,
  routes: ROUTES,
  gateways: GATEWAY_ROUTES,
  redirects: LEGACY_REDIRECTS,
});

export function validateLandingContract(contract = LANDING_CONTRACT) {
  if (!isRecord(contract)) throw new TypeError('landing contract must be an object');
  const localeIds = validateLocales(contract.locales, contract.content);
  const { canonicalPaths } = validateRoutes(contract.routes, localeIds);
  const pages = validatePages({ routes: contract.routes, localeIds, content: contract.content });
  validateContent(contract.content, localeIds);
  const claims = approvedClaims(contract.claims).length;
  const availability = validateAvailability(contract.availability);
  const legal = validateLegal(contract.legal, canonicalPaths);
  const media = validateMedia(contract.media, localeIds);
  const gatewayContract = validateGateways(contract.gateways);
  const redirects = validateRedirects(contract.redirects, canonicalPaths, localeIds, gatewayContract.paths);
  return Object.freeze({
    locales: Object.freeze(localeIds),
    pages,
    claims,
    availability,
    legal,
    media,
    routes: canonicalPaths.size,
    gateways: gatewayContract.count,
    redirects,
  });
}
