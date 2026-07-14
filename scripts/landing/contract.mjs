import {
  AVAILABILITY_CONTRACT,
  GATEWAY_ROUTES,
  LEGACY_REDIRECTS,
  LOCALES,
  MEDIA_CONTRACT,
  MEDIA_WIDTHS,
  ROUTES,
} from './config.mjs';
import { approvedClaims, legalReleaseGate } from './claims-check.mjs';
import { LEGAL_DOCUMENTS, LEGAL_ROUTE_DEFINITIONS, PUBLIC_CLAIMS } from './content/claims.mjs';
import { en } from './content/en.mjs';
import { tr } from './content/tr.mjs';

const PAGE_FIELDS = Object.freeze(['title', 'description', 'eyebrow', 'heading', 'intro']);
const PAGE_IDS = Object.freeze(['home', 'product', 'solutions', 'pricing', 'resources', 'about', 'contact']);
const LANGUAGE_FIELDS = Object.freeze(['locale', 'direction', 'languageName', 'alternateLanguageName', 'sectorAtlas', 'product', 'pricing', 'resources', 'about', 'contact', 'home', 'nav', 'footer', 'actions', 'pages']);
const SECTOR_IDS = Object.freeze(['default', 'maritime', 'aviation', 'manufacturing', 'facility', 'transportation', 'energy', 'telecommunications', 'agriculture', 'construction', 'water']);
const UNIVERSAL_CAPABILITY_IDS = Object.freeze(['WORK_ORDERS', 'CHECKLIST', 'INVENTORY', 'MANUALS']);
const SECTOR_DEPENDENT_MATRIX = Object.freeze({
  default: Object.freeze([]),
  maritime: Object.freeze(['FLEET', 'CERTIFICATES', 'SURVEYS', 'COMPLIANCE']),
  aviation: Object.freeze(['FLEET', 'CERTIFICATES', 'COMPLIANCE']),
  manufacturing: Object.freeze([]),
  facility: Object.freeze([]),
  transportation: Object.freeze(['FLEET']),
  energy: Object.freeze(['CERTIFICATES', 'COMPLIANCE']),
  telecommunications: Object.freeze([]),
  agriculture: Object.freeze([]),
  construction: Object.freeze([]),
  water: Object.freeze(['CERTIFICATES', 'COMPLIANCE']),
});
const EXPECTED_LEGACY_REDIRECTS = Object.freeze([
  Object.freeze({ from: '/urun.html', to: '/tr/urun/', locale: 'tr', noindex: true }),
  Object.freeze({ from: '/cozumler.html', to: '/tr/cozumler/', locale: 'tr', noindex: true }),
  Object.freeze({ from: '/fiyatlandirma.html', to: '/tr/fiyatlandirma/', locale: 'tr', noindex: true }),
  Object.freeze({ from: '/kaynaklar.html', to: '/tr/kaynaklar/', locale: 'tr', noindex: true }),
  Object.freeze({ from: '/hakkimizda.html', to: '/tr/hakkimizda/', locale: 'tr', noindex: true }),
  Object.freeze({ from: '/iletisim.html', to: '/tr/iletisim/', locale: 'tr', noindex: true }),
  Object.freeze({ from: '/en/product.html', to: '/en/product/', locale: 'en', noindex: true }),
  Object.freeze({ from: '/en/sectors.html', to: '/en/solutions/', locale: 'en', noindex: true }),
  Object.freeze({ from: '/en/pricing.html', to: '/en/pricing/', locale: 'en', noindex: true }),
  Object.freeze({ from: '/en/resources.html', to: '/en/resources/', locale: 'en', noindex: true }),
  Object.freeze({ from: '/en/about.html', to: '/en/about/', locale: 'en', noindex: true }),
  Object.freeze({ from: '/en/contact.html', to: '/en/contact/', locale: 'en', noindex: true }),
]);
const EXPECTED_LEGAL_ROUTES = Object.freeze([
  Object.freeze({ id: 'privacy', tr: '/tr/gizlilik/', en: '/en/privacy/', required: true }),
  Object.freeze({ id: 'terms', tr: '/tr/kullanim-kosullari/', en: '/en/terms/', required: true }),
  Object.freeze({ id: 'cookies', tr: '/tr/cerez-politikasi/', en: '/en/cookies/', required: true }),
  Object.freeze({ id: 'security', tr: '/tr/guvenlik/', en: '/en/security/', required: true }),
  Object.freeze({ id: 'dpa', tr: '/tr/dpa/', en: '/en/dpa/', required: true }),
]);
const AVAILABILITY_STAGES = new Set(['private-beta']);
const PRICING_STAGES = new Set(['case-by-case']);
const SAFE_CONTENT_ID = /^[a-z][a-z0-9-]*$/;
const MEDIA_ASSET_IDS = Object.freeze(['home-hero', 'product-field', ...SECTOR_IDS.map((id) => `sector-${id}`), 'social-card']);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireString(value, label) {
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error(`${label} must be a non-empty string`);
  return value;
}

function requireExactObject(value, label, fields) {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  const actualFields = Object.keys(value).sort();
  const expectedFields = [...fields].sort();
  if (actualFields.length !== expectedFields.length || actualFields.some((field, index) => field !== expectedFields[index])) {
    throw new Error(`${label} must contain exactly: ${fields.join(', ')}`);
  }
  return value;
}

function requireStringObject(value, label, fields) {
  const record = requireExactObject(value, label, fields);
  for (const field of fields) requireString(record[field], `${label}.${field}`);
  return record;
}

function requireMixedObject(value, label, fields, stringFields) {
  const record = requireExactObject(value, label, fields);
  for (const field of stringFields) requireString(record[field], `${label}.${field}`);
  return record;
}

function requireStringArray(value, label, exactLength) {
  if (!Array.isArray(value) || value.length !== exactLength) throw new Error(`${label} must contain exactly ${exactLength} strings`);
  value.forEach((entry, index) => requireString(entry, `${label}[${index}]`));
  return value;
}

function requireRecordArray(value, label, exactLength, fields) {
  if (!Array.isArray(value) || value.length !== exactLength) throw new Error(`${label} must contain exactly ${exactLength} objects`);
  return value.map((entry, index) => requireStringObject(entry, `${label}[${index}]`, fields));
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
    const pages = requireExactObject(content[locale]?.pages, `page contract ${locale}`, PAGE_IDS);
    for (const route of routes) {
      requireStringObject(pages[route.id], `page contract ${route.id}:${locale}`, PAGE_FIELDS);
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
    if (value.length === 0) {
      if (path.endsWith('.sectorDependentModules')) return;
      throw new Error(`content contract ${path} must not be empty`);
    }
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

function validateLanguageSingletons(language, locale) {
  const path = `content contract ${locale}`;
  requireMixedObject(language, path, LANGUAGE_FIELDS, ['locale', 'direction', 'languageName', 'alternateLanguageName']);
  requireStringObject(language.nav, `${path}.nav`, ['product', 'sectors', 'security', 'pricing', 'resources', 'about', 'login', 'demo', 'menu', 'close', 'navigationLabel', 'drawerLabel', 'languageLabel']);
  requireStringObject(language.footer, `${path}.footer`, ['statement', 'emailLabel', 'email', 'copyright', 'note']);
  requireStringObject(language.actions, `${path}.actions`, ['learnMore', 'contact', 'appLogin']);

  const homePath = `${path}.home`;
  requireExactObject(language.home, homePath, ['hero', 'field', 'sectors', 'workOrder', 'ai', 'trust', 'proof', 'closing']);
  requireStringObject(language.home.hero, `${homePath}.hero`, ['eyebrow', 'title', 'body', 'primary', 'secondary']);
  requireMixedObject(language.home.field, `${homePath}.field`, ['title', 'items'], ['title']);
  requireMixedObject(language.home.sectors, `${homePath}.sectors`, ['title', 'atlasTitle', 'featured'], ['title', 'atlasTitle']);
  requireMixedObject(language.home.workOrder, `${homePath}.workOrder`, ['title', 'states'], ['title']);
  requireStringObject(language.home.ai, `${homePath}.ai`, ['title', 'citation']);
  requireMixedObject(language.home.trust, `${homePath}.trust`, ['title', 'items'], ['title']);
  requireMixedObject(language.home.proof, `${homePath}.proof`, ['title', 'body', 'items'], ['title', 'body']);
  requireStringObject(language.home.closing, `${homePath}.closing`, ['title', 'primary', 'secondary']);

  const productFields = ['kicker', 'lead', 'syntheticLabel', 'proofStrip', 'modules', 'proofTitle', 'proofLead', 'proofTabs', 'ctaTitle', 'ctaBody'];
  requireMixedObject(language.product, `${path}.product`, productFields, ['kicker', 'lead', 'syntheticLabel', 'proofTitle', 'proofLead', 'ctaTitle', 'ctaBody']);

  const pricingFields = ['badge', 'scopeNote', 'factorsKicker', 'factorsTitle', 'factorsLead', 'factors', 'ctaKicker', 'ctaTitle', 'ctaBody', 'ctaLabel'];
  requireMixedObject(language.pricing, `${path}.pricing`, pricingFields, ['badge', 'scopeNote', 'factorsKicker', 'factorsTitle', 'factorsLead', 'ctaKicker', 'ctaTitle', 'ctaBody', 'ctaLabel']);

  const resourceFields = ['introNote', 'routesKicker', 'routesTitle', 'routesLead', 'routeLinks', 'faqKicker', 'faqTitle', 'faqs'];
  requireMixedObject(language.resources, `${path}.resources`, resourceFields, ['introNote', 'routesKicker', 'routesTitle', 'routesLead', 'faqKicker', 'faqTitle']);

  const aboutFields = ['quoteLabel', 'quote', 'quoteCaption', 'principlesKicker', 'principlesTitle', 'principlesLead', 'principles', 'ctaKicker', 'ctaTitle', 'ctaBody', 'ctaLabel'];
  requireMixedObject(language.about, `${path}.about`, aboutFields, ['quoteLabel', 'quote', 'quoteCaption', 'principlesKicker', 'principlesTitle', 'principlesLead', 'ctaKicker', 'ctaTitle', 'ctaBody', 'ctaLabel']);

  const contactFields = ['primaryCta', 'draftKicker', 'draftTitle', 'draftBody', 'prompts', 'note'];
  requireMixedObject(language.contact, `${path}.contact`, contactFields, ['primaryCta', 'draftKicker', 'draftTitle', 'draftBody', 'note']);
}

function validateHomeCollections(language, locale) {
  requireStringArray(language.home?.field?.items, `content contract ${locale}.home.field.items`, 3);
  requireStringArray(language.home?.sectors?.featured, `content contract ${locale}.home.sectors.featured`, 5);
  requireStringArray(language.home?.workOrder?.states, `content contract ${locale}.home.workOrder.states`, 5);
  requireStringArray(language.home?.trust?.items, `content contract ${locale}.home.trust.items`, 3);
  requireStringArray(language.home?.proof?.items, `content contract ${locale}.home.proof.items`, 4);
}

function validateProductCollections(language, locale) {
  const path = `content contract ${locale}.product`;
  requireStringArray(language.product?.proofStrip, `${path}.proofStrip`, 4);
  requireRecordArray(language.product?.modules, `${path}.modules`, 8, ['name', 'title', 'body']);
  const tabs = requireRecordArray(language.product?.proofTabs, `${path}.proofTabs`, 4, ['id', 'label', 'title', 'body']);
  const ids = new Set();
  for (const [index, tab] of tabs.entries()) {
    if (!SAFE_CONTENT_ID.test(tab.id) || ids.has(tab.id)) throw new Error(`${path}.proofTabs[${index}].id must be unique and URL-safe`);
    ids.add(tab.id);
  }
}

function validatePricingCollections(language, locale) {
  requireRecordArray(language.pricing?.factors, `content contract ${locale}.pricing.factors`, 3, ['title', 'body']);
}

function validateResourceCollections(language, locale) {
  const path = `content contract ${locale}.resources`;
  const routeLinks = requireRecordArray(language.resources?.routeLinks, `${path}.routeLinks`, 3, ['route', 'label']);
  const routeIds = routeLinks.map(({ route }) => route);
  if (new Set(routeIds).size !== routeIds.length || routeIds.some((route) => !['product', 'solutions', 'pricing'].includes(route))) {
    throw new Error(`${path}.routeLinks must use unique approved local routes`);
  }
  requireRecordArray(language.resources?.faqs, `${path}.faqs`, 4, ['title', 'body']);
}

function validateAboutCollections(language, locale) {
  requireRecordArray(language.about?.principles, `content contract ${locale}.about.principles`, 3, ['title', 'body']);
}

function validateContactCollections(language, locale) {
  requireStringArray(language.contact?.prompts, `content contract ${locale}.contact.prompts`, 3);
}

function validateSectorCollections(language, locale) {
  const atlas = language.sectorAtlas;
  const path = `content contract ${locale}.sectorAtlas`;
  if (!isRecord(atlas)) throw new Error(`${path} must be an object`);
  const actualIds = Object.keys(atlas).sort();
  const expectedIds = [...SECTOR_IDS].sort();
  if (actualIds.length !== expectedIds.length || actualIds.some((id, index) => id !== expectedIds[index])) {
    throw new Error(`${path} must contain the exact 11 sector entries`);
  }
  for (const id of SECTOR_IDS) {
    const sectorPath = `${path}.${id}`;
    const sector = atlas[id];
    if (!isRecord(sector)) throw new Error(`${sectorPath} must be an object`);
    const fields = ['name', 'proofLine', 'terms', 'universalCapabilities', 'sectorDependentModules', 'availability', 'imageKey', 'href'];
    const actualFields = Object.keys(sector).sort();
    const expectedFields = [...fields].sort();
    if (actualFields.length !== expectedFields.length || actualFields.some((field, index) => field !== expectedFields[index])) {
      throw new Error(`${sectorPath} must contain exactly: ${fields.join(', ')}`);
    }
    requireString(sector.name, `${sectorPath}.name`);
    requireString(sector.proofLine, `${sectorPath}.proofLine`);
    requireStringArray(sector.terms, `${sectorPath}.terms`, 3);
    const universalCapabilities = sector.universalCapabilities;
    if (!Array.isArray(universalCapabilities) || universalCapabilities.length !== UNIVERSAL_CAPABILITY_IDS.length) {
      throw new Error(`${sectorPath}.universalCapabilities must mirror the approved universal capability set`);
    }
    universalCapabilities.forEach((capability, index) => {
      requireStringObject(capability, `${sectorPath}.universalCapabilities[${index}]`, ['id', 'label']);
      if (capability.id !== UNIVERSAL_CAPABILITY_IDS[index]) {
        throw new Error(`${sectorPath}.universalCapabilities must mirror the approved universal capability set`);
      }
    });
    const expectedSectorModules = SECTOR_DEPENDENT_MATRIX[id];
    if (!Array.isArray(sector.sectorDependentModules) || sector.sectorDependentModules.length !== expectedSectorModules.length) {
      throw new Error(`${sectorPath}.sectorDependentModules must mirror the gated feature matrix`);
    }
    sector.sectorDependentModules.forEach((module, index) => {
      requireStringObject(module, `${sectorPath}.sectorDependentModules[${index}]`, ['id', 'label']);
      if (module.id !== expectedSectorModules[index]) {
        throw new Error(`${sectorPath}.sectorDependentModules must mirror the gated feature matrix`);
      }
    });
    const availability = requireStringObject(sector.availability, `${sectorPath}.availability`, ['universal', 'sectorDependent']);
    if (availability.universal !== 'all-sectors' || availability.sectorDependent !== 'sector-dependent') {
      throw new Error(`${sectorPath}.availability has an unsupported value`);
    }
    if (sector.imageKey !== null) requireString(sector.imageKey, `${sectorPath}.imageKey`);
    const expectedHref = locale === 'tr' ? `/tr/cozumler/#sector-${id}` : `/en/solutions/#sector-${id}`;
    if (sector.href !== expectedHref) throw new Error(`${sectorPath}.href must match its canonical localized sector route`);
  }
}

function validateContent(content, localeIds) {
  for (const locale of localeIds) {
    const language = content[locale];
    if (!isRecord(language)) throw new Error(`content contract ${locale} is missing`);
    validateLanguageSingletons(language, locale);
    validateHomeCollections(language, locale);
    validateProductCollections(language, locale);
    validatePricingCollections(language, locale);
    validateResourceCollections(language, locale);
    validateAboutCollections(language, locale);
    validateContactCollections(language, locale);
    validateSectorCollections(language, locale);
    validateContentNode(language, locale);
  }
}

function validateAvailability(availability) {
  if (!isRecord(availability) || !AVAILABILITY_STAGES.has(availability.stage)) throw new Error('availability contract has an invalid stage');
  const allowedFields = ['stage', 'pricing', 'selfServeSignup', 'walkthroughMinutesTarget', 'walkthroughTiming'];
  const actualFields = Object.keys(availability).sort();
  const expectedFields = [...allowedFields].sort();
  if (actualFields.length !== expectedFields.length || actualFields.some((field, index) => field !== expectedFields[index])) {
    throw new Error('availability contract contains an unsupported field');
  }
  if (!PRICING_STAGES.has(availability.pricing)) throw new Error('availability contract has an invalid pricing state');
  if (availability.selfServeSignup !== false) throw new Error('availability contract selfServeSignup must be false');
  if (availability.walkthroughMinutesTarget !== 20) throw new Error('availability contract walkthroughMinutesTarget must be 20');
  if (availability.walkthroughTiming !== 'approximate') throw new Error('availability contract walkthroughTiming must be approximate');
  return availability.stage;
}

function validateMedia(media, localeIds) {
  if (!Array.isArray(media) || media.length !== MEDIA_ASSET_IDS.length) throw new Error('media contract requires the exact approved asset set');
  const ids = new Set();
  for (const entry of media) {
    const id = requireString(entry?.id, 'media contract id');
    if (ids.has(id)) throw new Error(`media contract has duplicate id: ${id}`);
    ids.add(id);
    if (!MEDIA_ASSET_IDS.includes(id)) throw new Error(`media contract has an unsupported id: ${id}`);
    const expectedFields = id === 'social-card'
      ? ['id', 'source', 'classification', 'approval', 'aspectRatio', 'intrinsic', 'safeCrop', 'sources', 'alt']
      : ['id', 'source', 'classification', 'approval', 'aspectRatio', 'intrinsic', 'safeCrop', 'sizes', 'sources', 'alt'];
    requireExactObject(entry, `media contract ${id}`, expectedFields);
    if (entry.source !== 'openai-imagegen' || entry.classification !== 'representative-ai-photo' || entry.approval !== 'approved') throw new Error(`media contract ${id} has an unapproved source classification`);
    const expectedRatio = id === 'home-hero' ? '16 / 9' : id === 'social-card' ? '40 / 21' : '4 / 3';
    if (entry.aspectRatio !== expectedRatio) throw new Error(`media contract ${id} aspect ratio is invalid`);
    const expectedIntrinsic = id === 'home-hero' ? [1500, 844] : id === 'social-card' ? [1200, 630] : [1500, 1125];
    requireExactObject(entry.intrinsic, `media contract ${id} intrinsic`, ['width', 'height']);
    if (entry.intrinsic.width !== expectedIntrinsic[0] || entry.intrinsic.height !== expectedIntrinsic[1]) throw new Error(`media contract ${id} intrinsic dimensions are invalid`);
    requireString(entry.safeCrop, `media contract ${id} safeCrop`);
    if (id !== 'social-card') requireString(entry.sizes, `media contract ${id} sizes`);
    if (!isRecord(entry.sources)) throw new Error(`media contract ${id} requires sources`);
    const formats = id === 'social-card' ? ['jpeg'] : ['avif', 'webp', 'jpeg'];
    const actualFormats = Object.keys(entry.sources).sort();
    if (actualFormats.length !== formats.length || actualFormats.some((format, index) => format !== formats.slice().sort()[index])) {
      throw new Error(`media contract ${id} has an unsupported source format`);
    }
    const paths = new Set();
    for (const format of formats) {
      const sources = entry.sources[format];
      const expectedWidths = id === 'social-card' ? [1200] : MEDIA_WIDTHS;
      if (!Array.isArray(sources) || sources.length !== expectedWidths.length) throw new Error(`media contract ${id} ${format} source set is incomplete`);
      sources.forEach((source, index) => {
        if (!isRecord(source)) throw new Error(`media contract ${id} source must be an object`);
        const actualFields = Object.keys(source).sort();
        if (actualFields.join(',') !== 'path,width') throw new Error(`media contract ${id} source has unsupported fields`);
        if (!Number.isInteger(source.width) || source.width !== expectedWidths[index]) throw new Error(`media contract ${id} ${format} source width is invalid`);
        const sourcePath = requireString(source.path, `media contract ${id} source path`);
        if (sourcePath.startsWith('/') || sourcePath.includes('..') || /^https?:/i.test(sourcePath) || paths.has(sourcePath)) throw new Error(`media contract ${id} source is unsafe or duplicated`);
        const extension = format === 'jpeg' ? 'jpg' : format;
        const expectedPath = id === 'social-card' ? 'meta/social-card.jpg' : `media/${id}-${source.width}.${extension}`;
        if (sourcePath !== expectedPath) throw new Error(`media contract ${id} ${format} source path is invalid`);
        paths.add(sourcePath);
      });
    }
    requireExactObject(entry.alt, `media contract ${id} alt`, localeIds);
    for (const locale of localeIds) requireString(entry.alt[locale], `media contract ${id} alt:${locale}`);
  }
  for (const id of MEDIA_ASSET_IDS) if (!ids.has(id)) throw new Error(`media contract is missing approved asset: ${id}`);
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
  if (redirects.length !== EXPECTED_LEGACY_REDIRECTS.length) throw new Error('redirect contract does not cover the exact legacy route matrix');
  const expectedBySource = new Map(EXPECTED_LEGACY_REDIRECTS.map((redirect) => [redirect.from, redirect]));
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
  requireExactObject(legal, 'legal contract', ['definitions', 'documents', 'claims']);
  if (!Array.isArray(legal.definitions) || !Array.isArray(legal.documents) || !Array.isArray(legal.claims)) throw new Error('legal contract is invalid');
  if (legal.definitions.length !== EXPECTED_LEGAL_ROUTES.length) throw new Error('legal contract must contain the exact five required route definitions');
  const expectedById = new Map(EXPECTED_LEGAL_ROUTES.map((definition) => [definition.id, definition]));
  const ids = new Set();
  const paths = new Set();
  for (const definition of legal.definitions) {
    requireExactObject(definition, `legal contract ${definition?.id ?? 'unknown'}`, ['id', 'tr', 'en', 'required']);
    const id = requireString(definition.id, 'legal contract id');
    if (ids.has(id)) throw new Error(`legal contract has duplicate id: ${id}`);
    const expected = expectedById.get(id);
    if (!expected || definition.tr !== expected.tr || definition.en !== expected.en || definition.required !== true) {
      throw new Error(`legal contract differs from the exact required route matrix: ${id}`);
    }
    ids.add(id);
    for (const locale of ['tr', 'en']) {
      const routePath = requireString(definition[locale], `legal contract ${definition.id}:${locale}`);
      if (!routePath.startsWith(`/${locale}/`) || !routePath.endsWith('/') || canonicalPaths.has(routePath) || paths.has(routePath)) throw new Error(`legal contract route is invalid: ${definition.id}:${locale}`);
      paths.add(routePath);
    }
  }
  if ([...expectedById.keys()].some((id) => !ids.has(id))) throw new Error('legal contract is missing a required route definition');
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
