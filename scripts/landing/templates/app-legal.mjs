import { APP_LEGAL_ROUTES, SALES_EMAIL, SITE_ORIGIN } from '../config.mjs';
import { LEGAL_ROUTE_DEFINITIONS } from '../content/claims.mjs';
import { escapeHtml } from '../escape-html.mjs';
import { renderLegalPage } from './legal.mjs';

function asset(assetMap, key) {
  const value = assetMap[key];
  if (!value) throw new Error(`Missing app legal asset: ${key}`);
  return `/${value}`;
}

const LABELS = Object.freeze({
  tr: { language: 'Dil seçimi', support: 'Destek' },
  en: { language: 'Language selection', support: 'Support' },
});

/**
 * Chrome-less copy of an approved legal document for the mobile apps. The legal
 * text is rendered by the same function as the normal page; only the frame
 * differs: no site navigation, product, pricing or contact-form links, no call
 * to action, no script. Links inside the text point at sibling in-app copies
 * and are dropped when no such copy exists.
 */
export function renderAppLegalPage({ locale, route, document, claims, assetMap }) {
  const normal = LEGAL_ROUTE_DEFINITIONS.find((definition) => definition.id === route.id);
  if (!normal) throw new Error(`Unknown app legal route: ${route.id}`);
  const labels = LABELS[locale];
  const hrefFor = (routeId, target) => APP_LEGAL_ROUTES.find((candidate) => candidate.id === routeId)?.[target];
  const body = renderLegalPage({ document, claims, locale, hrefFor });
  const title = `${document.title} | Neryth`;
  return `<!doctype html>
<html lang="${locale}" data-lang="${locale}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#1E2532">
  <meta name="color-scheme" content="dark">
  <meta name="robots" content="noindex,follow">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(document.description)}">
  <link rel="canonical" href="${SITE_ORIGIN}${normal[locale]}">
  <link rel="icon" href="${asset(assetMap, 'generated/favicon.ico')}" sizes="32x32">
  <link rel="stylesheet" href="${asset(assetMap, 'css/v6.css')}">
  <link rel="stylesheet" href="${asset(assetMap, 'css/pages.css')}">
</head>
<body data-page="app-legal-${escapeHtml(route.id)}" class="app-legal">
<header class="app-legal-bar">
  <span class="app-legal-brand">NERYTH</span>
  <div class="lang lang-switch" role="group" aria-label="${labels.language}">
    <a href="${escapeHtml(route.tr)}" hreflang="tr" lang="tr"${locale === 'tr' ? ' class="on" aria-current="page"' : ''}>TR</a>
    <a href="${escapeHtml(route.en)}" hreflang="en" lang="en"${locale === 'en' ? ' class="on" aria-current="page"' : ''}>EN</a>
  </div>
</header>
<main id="main-content" tabindex="-1">${body}</main>
<footer class="app-legal-foot"><a href="mailto:${SALES_EMAIL}">${labels.support}: ${SALES_EMAIL}</a></footer>
</body>
</html>
`;
}
