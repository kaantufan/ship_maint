import {
  APPROVED_V61_IMAGES,
  AVAILABILITY_CONTRACT,
  FOUNDING_TEAM,
  GATEWAY_ROUTES,
  LEGAL_OPERATOR,
  LEGACY_REDIRECTS,
  LOCALES,
  ROUTES,
  V61_PAGES,
} from './config.mjs';
import { validateMobileApp } from './mobile-app.mjs';

const PAGE_IDS = Object.freeze(['home', 'product', 'solutions', 'pricing', 'resources', 'about', 'contact', 'mobile']);

function fail(message) {
  throw new Error(`Landing contract invalid: ${message}`);
}

function assertExactKeys(value, expected, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be an object`);
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    fail(`${label} keys must be exactly ${wanted.join(', ')}`);
  }
}

function assertRootPath(value, label) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.includes('\\') || value.includes('?') || value.includes('#') || value.split('/').includes('..')) {
    fail(`${label} must be a safe root-relative path`);
  }
}

function assertSourcePath(value, pattern, label) {
  if (typeof value !== 'string' || !pattern.test(value) || value.split('/').includes('..')) fail(`${label} is not an approved source path`);
}

export const LANDING_CONTRACT = Object.freeze({
  locales: LOCALES,
  routes: ROUTES,
  gateways: GATEWAY_ROUTES,
  redirects: LEGACY_REDIRECTS,
  availability: AVAILABILITY_CONTRACT,
  founders: FOUNDING_TEAM,
  operator: LEGAL_OPERATOR,
  pages: V61_PAGES,
  approvedImages: APPROVED_V61_IMAGES,
});

export function validateLandingContract(contract = LANDING_CONTRACT) {
  assertExactKeys(contract, ['locales', 'routes', 'gateways', 'redirects', 'availability', 'founders', 'operator', 'pages', 'approvedImages'], 'root');

  if (!Array.isArray(contract.locales) || contract.locales.map(({ id }) => id).join(',') !== 'tr,en') fail('locales must be tr,en');
  if (!Array.isArray(contract.routes) || contract.routes.length !== PAGE_IDS.length) fail('routes must contain eight commercial pairs');
  const routeIds = contract.routes.map(({ id }) => id);
  if (routeIds.some((id, index) => id !== PAGE_IDS[index])) fail('commercial route order is fixed');
  const routePaths = new Set();
  for (const route of contract.routes) {
    assertExactKeys(route, ['id', 'tr', 'en'], `route ${route?.id ?? 'unknown'}`);
    for (const locale of ['tr', 'en']) {
      assertRootPath(route[locale], `route ${route.id}.${locale}`);
      if (!route[locale].endsWith('/')) fail(`route ${route.id}.${locale} must be directory canonical`);
      if (routePaths.has(route[locale])) fail(`duplicate route path ${route[locale]}`);
      routePaths.add(route[locale]);
    }
    const approvedRoute = ROUTES.find((candidate) => candidate.id === route.id);
    if (!approvedRoute || route.tr !== approvedRoute.tr || route.en !== approvedRoute.en) fail(`route ${route.id} canonical paths are fixed`);
  }

  if (!Array.isArray(contract.gateways) || contract.gateways.length !== 2) fail('two locale gateways are required');
  for (const gateway of contract.gateways) {
    assertExactKeys(gateway, ['path', 'noindex'], `gateway ${gateway?.path ?? 'unknown'}`);
    assertRootPath(gateway.path, 'gateway path');
    if (gateway.noindex !== true) fail(`gateway ${gateway.path} must be noindex`);
  }
  if (contract.gateways.map(({ path }) => path).join(',') !== '/,/landing.html') fail('gateway paths are fixed');

  if (!Array.isArray(contract.redirects) || contract.redirects.length !== LEGACY_REDIRECTS.length) fail('compatibility redirect manifest is incomplete');
  const redirectSources = new Set();
  for (const redirect of contract.redirects) {
    assertExactKeys(redirect, ['from', 'to', 'locale', 'noindex'], `redirect ${redirect?.from ?? 'unknown'}`);
    assertRootPath(redirect.from, 'redirect source');
    assertRootPath(redirect.to, 'redirect destination');
    if (redirectSources.has(redirect.from)) fail(`duplicate redirect source ${redirect.from}`);
    if (!routePaths.has(redirect.to)) fail(`redirect destination is not canonical: ${redirect.to}`);
    if (!['tr', 'en'].includes(redirect.locale) || redirect.noindex !== true) fail(`redirect ${redirect.from} metadata is invalid`);
    redirectSources.add(redirect.from);
  }

  assertExactKeys(contract.availability, ['stage', 'pricing', 'selfServeSignup'], 'availability');
  if (contract.availability.stage !== 'open-free-plan' || contract.availability.pricing !== 'list-prices-published' || contract.availability.selfServeSignup !== true) {
    fail('availability must be open-free-plan with list prices published');
  }

  assertExactKeys(contract.operator, ['name', 'tradingName', 'country', 'status'], 'operator');
  if (contract.operator.name !== LEGAL_OPERATOR.name
    || contract.operator.tradingName !== LEGAL_OPERATOR.tradingName
    || contract.operator.country !== LEGAL_OPERATOR.country
    || contract.operator.status !== 'individual-operator') {
    fail('operator must remain the approved current individual operator');
  }

  if (!Array.isArray(contract.founders) || contract.founders.length !== 2) fail('founders must contain two ordered records');
  const approvedFounders = [
    ['Kaan Tufan', 'product-engineering', true],
    ['Berk Akçakaya', 'marketing-growth', false],
  ];
  const founderNames = new Set();
  for (const [index, founder] of contract.founders.entries()) {
    assertExactKeys(founder, ['name', 'role', 'legalOperator'], `founder ${index}`);
    const [approvedName, approvedRole, approvedOperator] = approvedFounders[index];
    if (founder.name !== approvedName || founder.role !== approvedRole || founder.legalOperator !== approvedOperator) {
      fail(`founder ${index} identity or role is not approved`);
    }
    if (founderNames.has(founder.name)) fail(`duplicate founder ${founder.name}`);
    founderNames.add(founder.name);
  }
  const legalFounders = contract.founders.filter(({ legalOperator }) => legalOperator === true);
  if (legalFounders.length !== 1 || legalFounders[0].name !== contract.operator.name) {
    fail('founder operator identity is ambiguous');
  }

  assertExactKeys(contract.pages, PAGE_IDS, 'pages');
  const titles = new Set();
  const descriptions = new Set();
  for (const id of PAGE_IDS) {
    const page = contract.pages[id];
    assertExactKeys(page, ['source', 'styles', 'scripts', 'metadata'], `page ${id}`);
    assertSourcePath(page.source, /^pages\/[a-z-]+\.html$/, `page ${id}.source`);
    if (!Array.isArray(page.styles) || page.styles.length === 0 || new Set(page.styles).size !== page.styles.length) fail(`page ${id}.styles must be unique and non-empty`);
    if (!Array.isArray(page.scripts) || new Set(page.scripts).size !== page.scripts.length) fail(`page ${id}.scripts must be unique`);
    for (const style of page.styles) assertSourcePath(style, /^css\/[a-z0-9-]+\.css$/, `page ${id}.style`);
    for (const script of page.scripts) assertSourcePath(script, /^js\/[a-z0-9-]+\.js$/, `page ${id}.script`);
    assertExactKeys(page.metadata, ['tr', 'en'], `page ${id}.metadata`);
    for (const locale of ['tr', 'en']) {
      assertExactKeys(page.metadata[locale], ['title', 'description'], `page ${id}.metadata.${locale}`);
      for (const field of ['title', 'description']) {
        const value = page.metadata[locale][field];
        if (typeof value !== 'string' || !value.trim()) fail(`page ${id}.metadata.${locale}.${field} is empty`);
        const registry = field === 'title' ? titles : descriptions;
        if (registry.has(value)) fail(`page ${id}.metadata.${locale}.${field} is duplicated`);
        registry.add(value);
      }
    }
  }

  if (Object.keys(contract.approvedImages).length !== 1) fail('approved image manifest must contain only the share-image photograph');
  for (const [file, hash] of Object.entries(contract.approvedImages)) {
    assertSourcePath(`img/${file}`, /^img\/(?:[a-z-]+|roles\/[a-z-]+|sectors\/[a-z-]+)\.jpg$/, `approved image ${file}`);
    if (!/^[a-f0-9]{64}$/.test(hash)) fail(`approved image ${file} has an invalid SHA-256`);
  }

  validateMobileApp();

  return Object.freeze({ locales: 2, routes: 16, pages: 8, images: 1, founders: 2, availability: contract.availability.stage });
}
