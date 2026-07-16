import { APP_ORIGIN, ROUTES, SALES_EMAIL, SITE_ORIGIN, SOCIAL_IMAGE_ALTS } from '../config.mjs';
import { escapeHtml } from '../escape-html.mjs';

function route(id) {
  const value = ROUTES.find((candidate) => candidate.id === id);
  if (!value) throw new Error(`Unknown V6.1 route: ${id}`);
  return value;
}

function href(id, locale, fragment = '') {
  const value = route(id);
  const pathname = locale === 'en' ? value.en : value.tr;
  return `${pathname}${fragment ? `#${fragment}` : ''}`;
}

function bilingual(tr, en) {
  return `<span class="L-tr">${tr}</span><span class="L-en">${en}</span>`;
}

function currentAttribute(routeId, candidate) {
  return routeId === candidate ? ' aria-current="page"' : '';
}

function renderLanguageSwitch(locale, routeId, extraClass = '') {
  const current = route(routeId);
  return `<div class="lang lang-switch${extraClass ? ` ${extraClass}` : ''}" role="group" aria-label="${locale === 'tr' ? 'Dil seçimi' : 'Language selection'}">
        <a href="${escapeHtml(current.tr)}" hreflang="tr" lang="tr"${locale === 'tr' ? ' class="on" aria-current="page"' : ''}>TR</a>
        <a href="${escapeHtml(current.en)}" hreflang="en" lang="en"${locale === 'en' ? ' class="on" aria-current="page"' : ''}>EN</a>
      </div>`;
}

function renderHeader({ locale, routeId }) {
  const product = href('product', locale);
  const solutions = href('solutions', locale);
  const pricing = href('pricing', locale);
  const resources = href('resources', locale);
  const about = href('about', locale);
  const contact = href('contact', locale);
  const home = href('home', locale);
  const appLogin = `${APP_ORIGIN}/login`;
  const sectorLinks = [
    ['denizcilik', 'Denizcilik', 'Maritime', 'Sektörü inceleyin', 'Explore sector'],
    ['havacilik', 'Havacılık', 'Aviation', 'Sektörü inceleyin', 'Explore sector'],
    ['uretim', 'Üretim', 'Manufacturing', 'Sektörü inceleyin', 'Explore sector'],
    ['tesis', 'Tesis Yönetimi', 'Facility Management', 'Sektörü inceleyin', 'Explore sector'],
    ['lojistik', 'Ulaşım', 'Transportation', 'Sektörü inceleyin', 'Explore sector'],
    ['enerji', 'Enerji', 'Energy', 'Sektörü inceleyin', 'Explore sector'],
    ['telekom', 'Telekomünikasyon', 'Telecommunications', 'Sektörü inceleyin', 'Explore sector'],
    ['tarim', 'Tarım', 'Agriculture', 'Sektörü inceleyin', 'Explore sector'],
    ['insaat', 'İnşaat', 'Construction', 'Sektörü inceleyin', 'Explore sector'],
    ['su-atik', 'Su ve Atık Su', 'Water and Wastewater', 'Sektörü inceleyin', 'Explore sector'],
  ];
  const dropdown = sectorLinks.map(([id, tr, en, metaTr, metaEn]) => `            <a href="${solutions}#${id}"><span>${bilingual(tr, en)}</span><span class="meta">${bilingual(metaTr, metaEn)}</span></a>`).join('\n');
  const noJsLinks = [
    [product, 'Ürün', 'Product'], [solutions, 'Çözümler', 'Solutions'], [pricing, 'Fiyatlandırma', 'Pricing'],
    [resources, 'Kaynaklar', 'Resources'], [about, 'Hakkımızda', 'About'], [contact, 'İletişim', 'Contact'],
  ].map(([target, tr, en]) => `<a href="${target}">${bilingual(tr, en)}</a>`).join('')
    + `<a href="${appLogin}">${bilingual('Panele giriş', 'Open dashboard')}</a>`;

  return `<nav class="nav" aria-label="${locale === 'tr' ? 'Ana navigasyon' : 'Primary navigation'}">
  <div class="nav-row">
    <a href="${home}" class="brand"${currentAttribute(routeId, 'home')}>NERYTH ${bilingual('Bakım Platformu', 'Maintenance Platform').replace('class="L-tr"', 'class="tag L-tr"').replace('class="L-en"', 'class="tag L-en"')}</a>
    <ul class="nav-links">
      <li><a href="${product}"${currentAttribute(routeId, 'product')}>${bilingual('Ürün', 'Product')}</a></li>
      <li>
        <button type="button" aria-haspopup="true" aria-expanded="false"${currentAttribute(routeId, 'solutions')}>
          ${bilingual('Çözümler', 'Solutions')}
          <svg class="caret" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>
        </button>
        <div class="dd" role="menu">
          <div class="dd-head">
            ${bilingual('Sektörler', 'Sectors').replace('class="L-tr"', 'class="t L-tr"').replace('class="L-en"', 'class="t L-en"')}
            <a href="${solutions}" class="lnk">${bilingual('Tümü', 'All')} →</a>
          </div>
          <div class="dd-grid">
${dropdown}
          </div>
        </div>
      </li>
      <li><a href="${pricing}"${currentAttribute(routeId, 'pricing')}>${bilingual('Fiyatlandırma', 'Pricing')}</a></li>
      <li><a href="${resources}"${currentAttribute(routeId, 'resources')}>${bilingual('Kaynaklar', 'Resources')}</a></li>
      <li><a href="${about}"${currentAttribute(routeId, 'about')}>${bilingual('Hakkımızda', 'About')}</a></li>
    </ul>
    <div class="nav-cta">
      ${renderLanguageSwitch(locale, routeId)}
      <a href="${appLogin}" class="lnk nav-login">${bilingual('Giriş', 'Log in')}</a>
      <a href="${contact}" class="btn btn-accent">${bilingual('Görüşme isteyin', 'Request a conversation')} <span class="ar">→</span></a>
      <button class="nav-burger" id="burger" type="button" aria-label="${locale === 'tr' ? 'Menü' : 'Menu'}" aria-controls="drawer" aria-expanded="false">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>
      </button>
    </div>
  </div>
  <details class="nojs-nav"><summary>${bilingual('Menü', 'Menu')}</summary><div class="nojs-nav-links">${noJsLinks}${renderLanguageSwitch(locale, routeId)}</div></details>
</nav>
<aside class="drawer" id="drawer" aria-hidden="true" aria-label="${locale === 'tr' ? 'Menü' : 'Menu'}">
  <a href="${product}">${bilingual('Ürün', 'Product')}</a>
  <button type="button" class="acc">${bilingual('Çözümler', 'Solutions')}<span class="ar">+</span></button>
  <div class="sub">
    <a href="${solutions}#denizcilik">${bilingual('Denizcilik', 'Maritime')}</a>
    <a href="${solutions}#havacilik">${bilingual('Havacılık', 'Aviation')}</a>
    <a href="${solutions}#uretim">${bilingual('Üretim', 'Manufacturing')}</a>
    <a href="${solutions}">${bilingual('Tümü (11)', 'All (11)')}</a>
  </div>
  <a href="${pricing}">${bilingual('Fiyatlandırma', 'Pricing')}</a>
  <a href="${resources}">${bilingual('Kaynaklar', 'Resources')}</a>
  <a href="${about}">${bilingual('Hakkımızda', 'About')}</a>
  <div class="drawer-foot">
    ${renderLanguageSwitch(locale, routeId)}
    <a href="${appLogin}" class="lnk nav-login">${bilingual('Panele giriş', 'Open dashboard')} →</a>
    <a href="${contact}" class="btn btn-accent">${bilingual('Görüşme isteyin', 'Request a conversation')}</a>
  </div>
</aside>`;
}

function renderFooter({ locale, routeId }) {
  const product = href('product', locale);
  const solutions = href('solutions', locale);
  const about = href('about', locale);
  const contact = href('contact', locale);
  const appLogin = `${APP_ORIGIN}/login`;
  return `<footer class="foot" data-screen-label="Footer">
  <div class="rail">
    <div class="foot-grid">
      <div class="foot-brand">
        <div class="b">NERYTH</div>
        <p class="pitch">${bilingual('Bakım ekipleri için ortak çalışma alanı.', 'A shared workspace for maintenance teams.')}</p>
        <div class="foot-news">
          <div class="lab">${bilingual('Ürün notları', 'Product notes')}</div>
          <a class="lnk" href="mailto:${SALES_EMAIL}?subject=%C3%9Cr%C3%BCn%20notlar%C4%B1%20%2F%20Product%20notes">${bilingual('E-posta ile bilgi isteyin', 'Ask for updates by e-mail')} →</a>
        </div>
      </div>
      <div class="foot-col"><h5>${bilingual('Ürün', 'Product')}</h5><ul>
        <li><a href="${product}">${bilingual('Genel bakış', 'Overview')}</a></li>
        <li><a href="${product}#moduller">${bilingual('İş emirleri', 'Work orders')}</a></li>
        <li><a href="${product}#moduller">${bilingual('Planlı bakım', 'PM &amp; calendar')}</a></li>
        <li><a href="${product}#moduller">${bilingual('Parça &amp; stok', 'Parts &amp; inventory')}</a></li>
      </ul></div>
      <div class="foot-col"><h5>${bilingual('Çözümler', 'Solutions')}</h5><ul>
        <li><a href="${solutions}#denizcilik">${bilingual('Denizcilik', 'Maritime')}</a></li>
        <li><a href="${solutions}#uretim">${bilingual('Üretim', 'Manufacturing')}</a></li>
        <li><a href="${solutions}#enerji">${bilingual('Enerji', 'Energy')}</a></li>
        <li><a href="${solutions}">${bilingual('Tüm sektörler', 'All sectors')}</a></li>
      </ul></div>
      <div class="foot-col"><h5>${bilingual('Şirket', 'Company')}</h5><ul>
        <li><a href="${about}">${bilingual('Hakkımızda', 'About')}</a></li>
        <li><a href="${contact}">${bilingual('İletişim', 'Contact')}</a></li>
        <li><a href="${appLogin}">${bilingual('Panele giriş', 'Open dashboard')}</a></li>
      </ul></div>
      <div class="foot-col foot-col--release"><h5>${bilingual('Yayın', 'Release')}</h5><ul>
        <li><span>${bilingual('Özel beta', 'Private beta')}</span></li>
        <li><span>${bilingual('Ticari sayfalar', 'Commercial pages')}</span></li>
      </ul></div>
    </div>
    <div class="foot-strip">
      <span>© 2026 NERYTH</span>
      ${renderLanguageSwitch(locale, routeId)}
    </div>
  </div>
</footer>`;
}

function asset(assetMap, key) {
  const value = assetMap[key];
  if (!value) throw new Error(`Missing V6.1 asset: ${key}`);
  return `/${value}`;
}

export function renderV61Layout({ locale, routeId, metadata, body, assetMap, styles, scripts }) {
  const current = route(routeId);
  const canonicalPath = locale === 'tr' ? current.tr : current.en;
  const title = metadata.title;
  const description = metadata.description;
  const socialImage = `${SITE_ORIGIN}${asset(assetMap, 'img/hero.jpg')}`;
  const styleLinks = styles.map((file) => `  <link rel="stylesheet" href="${asset(assetMap, file)}">`).join('\n');
  const pageScripts = scripts.map((file) => `  <script src="${asset(assetMap, file)}" defer></script>`).join('\n');
  const favicon = asset(assetMap, 'generated/favicon.ico');
  const displayFont = asset(assetMap, 'fonts/neryth-display-latin-ext.woff2');
  const sansFont = asset(assetMap, 'fonts/neryth-sans-latin-ext.woff2');
  const monoFont = asset(assetMap, 'fonts/neryth-mono-latin-ext.woff2');
  return `<!doctype html>
<html lang="${locale}" data-lang="${locale}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#FBF8F1">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <link rel="canonical" href="${SITE_ORIGIN}${canonicalPath}">
  <link rel="alternate" hreflang="tr" href="${SITE_ORIGIN}${current.tr}">
  <link rel="alternate" hreflang="en" href="${SITE_ORIGIN}${current.en}">
  <link rel="alternate" hreflang="x-default" href="${SITE_ORIGIN}/">
  <meta property="og:type" content="website">
  <meta property="og:locale" content="${locale === 'tr' ? 'tr_TR' : 'en_US'}">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:url" content="${SITE_ORIGIN}${canonicalPath}">
  <meta property="og:image" content="${socialImage}">
  <meta property="og:image:alt" content="${escapeHtml(SOCIAL_IMAGE_ALTS[locale])}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escapeHtml(title)}">
  <meta name="twitter:description" content="${escapeHtml(description)}">
  <meta name="twitter:image" content="${socialImage}">
  <meta name="twitter:image:alt" content="${escapeHtml(SOCIAL_IMAGE_ALTS[locale])}">
  <link rel="icon" href="${favicon}">
  <link rel="manifest" href="/site.webmanifest">
  <link rel="preload" href="${displayFont}" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="${sansFont}" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="${monoFont}" as="font" type="font/woff2" crossorigin>
${styleLinks}
  <script src="${asset(assetMap, 'js/bootstrap.js')}"></script>
</head>
<body data-page="${escapeHtml(routeId)}">
<a class="skip-link" href="#main-content">${locale === 'tr' ? 'Ana içeriğe geç' : 'Skip to main content'}</a>
${renderHeader({ locale, routeId })}
${body}
${renderFooter({ locale, routeId })}
  <script src="${asset(assetMap, 'js/v6.js')}" defer></script>
${pageScripts}
</body>
</html>
`;
}

export function counterpartPath(routeId, locale) {
  const value = route(routeId);
  return locale === 'tr' ? value.en : value.tr;
}
