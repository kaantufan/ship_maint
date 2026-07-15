import { APP_ORIGIN, MEDIA_CONTRACT, ROUTES, SALES_EMAIL, SITE_ORIGIN } from '../config.mjs';
import { escapeHtml } from '../escape-html.mjs';
import { en } from '../content/en.mjs';
import { tr } from '../content/tr.mjs';
import { LEGAL_DOCUMENTS } from '../content/claims.mjs';
import { approvedDocuments, approvedLegalRoutes } from '../claims-check.mjs';

const CONTENT = Object.freeze({ tr, en });
const mailto = `mailto:${SALES_EMAIL}`;

function getRoute(routeId, routes = ROUTES) {
  const route = routes.find((candidate) => candidate.id === routeId);
  if (!route) throw new Error(`Unknown landing route: ${routeId}`);
  return route;
}

function routeHref(route, locale) {
  return locale === 'en' ? route.en : route.tr;
}

function absoluteRouteHref(route, locale) {
  return `${SITE_ORIGIN}${routeHref(route, locale)}`;
}

function getContent(locale, routeId, legalDocuments = []) {
  const language = CONTENT[locale];
  if (!language) throw new Error(`Unsupported landing locale: ${locale}`);
  const page = language.pages[routeId];
  if (page) return { language, page, legalDocument: null };
  const legalDocument = legalDocuments.find((document) => document.id === routeId && document.locale === locale);
  if (!legalDocument) throw new Error(`Missing ${locale} landing content for route: ${routeId}`);
  return {
    language,
    legalDocument,
    page: {
      title: legalDocument.title,
      description: legalDocument.description || legalDocument.title,
    },
  };
}

function renderAssetLink(assetMap, key, attributes) {
  const asset = assetMap?.[key];
  return asset ? `<link ${attributes} href="/${escapeHtml(asset)}">` : '';
}

function renderAssetScript(assetMap, key) {
  const asset = assetMap?.[key];
  return asset ? `<script type="module" src="/${escapeHtml(asset)}" defer></script>` : '';
}

function renderNavLink({ href, label, current = false, className = '' }) {
  const currentAttribute = current ? ' aria-current="page"' : '';
  const classes = className ? ` class="${escapeHtml(className)}"` : '';
  return `<a${classes} href="${escapeHtml(href)}"${currentAttribute}>${escapeHtml(label)}</a>`;
}

function renderNavigation({ language, locale, routeId, routes, drawer = false }) {
  const route = getRoute(routeId, routes);
  const securityRoute = getRoute('home', routes);
  const links = [
    { id: 'product', label: language.nav.product, href: routeHref(getRoute('product', routes), locale) },
    { id: 'solutions', label: language.nav.sectors, href: routeHref(getRoute('solutions', routes), locale) },
    { id: 'trust', label: language.nav.security, href: `${routeHref(securityRoute, locale)}#trust-boundary` },
    { id: 'pricing', label: language.nav.pricing, href: routeHref(getRoute('pricing', routes), locale) },
    { id: 'resources', label: language.nav.resources, href: routeHref(getRoute('resources', routes), locale) },
    { id: 'about', label: language.nav.about, href: routeHref(getRoute('about', routes), locale) },
  ];
  const list = links.map((link) => `<li>${renderNavLink({
    href: link.href,
    label: link.label,
    current: link.id === routeId,
  })}</li>`).join('');
  const login = renderNavLink({ href: `${APP_ORIGIN}/login`, label: language.nav.login, className: 'button button--quiet' });
  const demo = renderNavLink({ href: mailto, label: language.nav.demo, className: 'button button--amber' });
  const languageRoute = routeHref(route, locale === 'tr' ? 'en' : 'tr');
  const languageLink = renderNavLink({ href: languageRoute, label: language.alternateLanguageName, className: 'language-link' });
  const listClass = drawer ? 'nav-list nav-list--drawer' : 'nav-list';
  return `<ul class="${listClass}">${list}<li class="nav-list__login">${login}</li><li>${demo}</li><li>${languageLink}</li></ul>`;
}

function renderStaticHeader({ language, locale, routeId, routes, assetMap }) {
  const homeHref = routeHref(getRoute('home', routes), locale);
  const mark = assetMap?.['img/neryth-mark.svg'];
  return `<header class="site-header">
  <div class="site-header__inner container">
    <a class="brand" href="${escapeHtml(homeHref)}" aria-label="Neryth — ${escapeHtml(language.languageName)}" data-nav-background>
      ${mark ? `<img class="brand__mark" src="/${escapeHtml(mark)}" width="32" height="32" alt="">` : '<span class="brand__mark brand__mark--fallback" aria-hidden="true">N</span>'}<span class="brand__word">Neryth</span>
    </a>
    <nav class="site-nav" aria-label="${escapeHtml(language.nav.navigationLabel)}" data-nav-static data-nav-background>
      ${renderNavigation({ language, locale, routeId, routes })}
    </nav>
    <div class="site-header__actions">
      <button class="menu-button" type="button" data-nav-trigger aria-controls="site-nav-drawer" aria-expanded="false">
        <span class="menu-button__icon" aria-hidden="true"><span></span><span></span></span><span class="menu-button__label">${escapeHtml(language.nav.menu)}</span>
      </button>
    </div>
  </div>
  <div class="nav-drawer" id="site-nav-drawer" data-nav-drawer hidden role="dialog" aria-label="${escapeHtml(language.nav.drawerLabel)}">
    <div class="nav-drawer__head"><span class="eyebrow">Neryth</span><button class="menu-button menu-button--close" type="button" data-nav-close aria-label="${escapeHtml(language.nav.close)}"><span aria-hidden="true">×</span></button></div>
    <nav aria-label="${escapeHtml(language.nav.drawerLabel)}">${renderNavigation({ language, locale, routeId, routes, drawer: true })}</nav>
  </div>
</header>`;
}

function renderFooter({ language, locale, routeId, routes, legalDocuments }) {
  const route = getRoute(routeId, routes);
  const footerLinks = ['product', 'solutions', 'pricing', 'resources', 'about', 'contact'].map((id) => {
    const target = getRoute(id, routes);
    return `<li>${renderNavLink({ href: routeHref(target, locale), label: CONTENT[locale].pages[id]?.eyebrow ?? id, current: id === route.id })}</li>`;
  }).join('');
  const legalLinks = legalDocuments
    .filter((document) => document.locale === locale)
    .map((document) => {
      const target = getRoute(document.id, routes);
      return `<li class="site-footer__legal-link">${renderNavLink({ href: routeHref(target, locale), label: document.navLabel || document.title, current: document.id === route.id })}</li>`;
    }).join('');
  const alternateRoute = routeHref(route, locale === 'tr' ? 'en' : 'tr');
  const navigationTitle = locale === 'tr' ? 'Sayfalar' : 'Pages';
  const accessTitle = locale === 'tr' ? 'Erişim' : 'Access';
  return `<footer class="site-footer" data-nav-background>
  <div class="container site-footer__grid">
    <div class="site-footer__statement"><p class="eyebrow">Neryth / ${escapeHtml(language.languageName)}</p><p class="site-footer__claim">${escapeHtml(language.footer.statement)}</p><a class="text-link" href="${mailto}">${escapeHtml(language.footer.emailLabel)} <span aria-hidden="true">↗</span></a></div>
    <details class="footer-disclosure" data-footer-disclosure open>
      <summary>${escapeHtml(navigationTitle)}</summary>
      <nav class="site-footer__nav" aria-label="${escapeHtml(language.nav.navigationLabel)}"><ul>${footerLinks}${legalLinks}</ul></nav>
    </details>
    <details class="footer-disclosure" data-footer-disclosure open>
      <summary>${escapeHtml(accessTitle)}</summary>
      <div class="site-footer__aside"><a class="text-link" href="${escapeHtml(`${APP_ORIGIN}/login`)}">${escapeHtml(language.actions.appLogin)}</a><a class="text-link" href="${escapeHtml(alternateRoute)}">${escapeHtml(language.alternateLanguageName)}</a><p class="site-footer__note">${escapeHtml(language.footer.note)}</p></div>
    </details>
  </div>
  <div class="container site-footer__bottom"><small>${escapeHtml(language.footer.copyright)}</small><small>${escapeHtml(language.footer.email)}</small></div>
</footer>`;
}

export function renderLayout({ locale = 'tr', routeId = 'home', title, description, body = '', assetMap = {}, legalDocuments = LEGAL_DOCUMENTS }) {
  const normalizedLegalDocuments = approvedDocuments(legalDocuments);
  const publishedLegalRoutes = approvedLegalRoutes(normalizedLegalDocuments);
  const publishedLegalRouteIds = new Set(publishedLegalRoutes.map((route) => route.id));
  const publishedLegalDocuments = normalizedLegalDocuments.filter((document) => publishedLegalRouteIds.has(document.id));
  const routes = [...ROUTES, ...publishedLegalRoutes];
  const { language, page } = getContent(locale, routeId, publishedLegalDocuments);
  const route = getRoute(routeId, routes);
  const pageTitle = title ?? page.title;
  const pageDescription = description ?? page.description;
  const canonical = absoluteRouteHref(route, locale);
  const alternateLocale = locale === 'tr' ? 'en' : 'tr';
  const alternate = absoluteRouteHref(route, alternateLocale);
  const nav = renderStaticHeader({ language, locale, routeId, routes, assetMap });
  const footer = renderFooter({ language, locale, routeId, routes, legalDocuments: publishedLegalDocuments });
  const stylesheets = [
    renderAssetLink(assetMap, 'css/tokens.css', 'rel="stylesheet"'),
    renderAssetLink(assetMap, 'css/base.css', 'rel="stylesheet"'),
    renderAssetLink(assetMap, 'css/pages.css', 'rel="stylesheet"'),
    routeId === 'home' ? renderAssetLink(assetMap, 'css/home.css', 'rel="stylesheet"') : '',
  ].filter(Boolean).join('\n    ');
  const fontPreloads = [
    renderAssetLink(assetMap, 'fonts/neryth-display-latin-ext.woff2', 'rel="preload" as="font" type="font/woff2" crossorigin'),
    renderAssetLink(assetMap, 'fonts/neryth-sans-latin-ext.woff2', 'rel="preload" as="font" type="font/woff2" crossorigin'),
  ].filter(Boolean).join('\n    ');
  const scripts = [
    renderAssetScript(assetMap, 'js/bootstrap.js'),
    renderAssetScript(assetMap, 'js/navigation.js'),
    renderAssetScript(assetMap, 'js/experience.js'),
    routeId === 'solutions' ? renderAssetScript(assetMap, 'js/sector-atlas.js') : '',
    routeId === 'product' ? renderAssetScript(assetMap, 'js/product-tabs.js') : '',
    routeId === 'home' ? renderAssetScript(assetMap, 'js/motion.js') : '',
    routeId === 'home' ? renderAssetScript(assetMap, 'js/work-order-story.js') : '',
  ].filter(Boolean).join('\n    ');
  const socialCard = assetMap?.['meta/social-card.jpg'] || assetMap?.['social-card.jpg'];
  const socialImage = socialCard ? `${SITE_ORIGIN}/${socialCard}` : '';
  const socialImageAlt = MEDIA_CONTRACT.find((media) => media.id === 'social-card')?.alt?.[locale];
  if (!socialImageAlt) throw new Error(`Missing social-card media alt contract: ${locale}`);
  return `<!doctype html>
<html lang="${escapeHtml(language.locale)}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="description" content="${escapeHtml(pageDescription)}">
    <link rel="canonical" href="${escapeHtml(canonical)}">
    <link rel="alternate" hreflang="${escapeHtml(locale)}" href="${escapeHtml(canonical)}">
    <link rel="alternate" hreflang="${escapeHtml(alternateLocale)}" href="${escapeHtml(alternate)}">
    <link rel="alternate" hreflang="x-default" href="${escapeHtml(`${SITE_ORIGIN}/`)}">
    <link rel="icon" href="/favicon.ico" sizes="32x32">
    <link rel="manifest" href="/site.webmanifest">
    ${fontPreloads}
    ${stylesheets}
    <title>${escapeHtml(pageTitle)}</title>
    <meta property="og:type" content="website">
    <meta property="og:site_name" content="Neryth">
    <meta property="og:locale" content="${escapeHtml(locale === 'tr' ? 'tr_TR' : 'en_US')}">
    <meta property="og:title" content="${escapeHtml(pageTitle)}">
    <meta property="og:description" content="${escapeHtml(pageDescription)}">
    <meta property="og:url" content="${escapeHtml(canonical)}">
    ${socialImage ? `<meta property="og:image" content="${escapeHtml(socialImage)}">
    <meta property="og:image:alt" content="${escapeHtml(socialImageAlt)}">` : ''}
    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:title" content="${escapeHtml(pageTitle)}">
    <meta name="twitter:description" content="${escapeHtml(pageDescription)}">
    ${socialImage ? `<meta name="twitter:image" content="${escapeHtml(socialImage)}">
    <meta name="twitter:image:alt" content="${escapeHtml(socialImageAlt)}">` : ''}
  </head>
  <body>
    <a class="skip-link" href="#main-content">${escapeHtml(locale === 'tr' ? 'İçeriğe geç' : 'Skip to content')}</a>
    ${nav}
    <main id="main-content" tabindex="-1" data-nav-background>${body}</main>
    ${footer}
    ${scripts}
  </body>
</html>`;
}
