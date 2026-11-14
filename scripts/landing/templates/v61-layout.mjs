import { APP_ORIGIN, FOUNDING_TEAM, ROUTES, SALES_EMAIL, SECTOR_ANCHORS_EN, SITE_ORIGIN, SOCIAL_IMAGE_ALTS, SOCIAL_IMAGE_SIZE } from '../config.mjs';
import { LEGAL_ROUTE_DEFINITIONS } from '../content/claims.mjs';
import { escapeHtml } from '../escape-html.mjs';

const ALL_ROUTES = Object.freeze([...ROUTES, ...LEGAL_ROUTE_DEFINITIONS]);

function route(id) {
  const value = ALL_ROUTES.find((candidate) => candidate.id === id);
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

// Each generated page carries only its own language: the other locale's
// L-tr/L-en spans are removed (nested spans included) after the page is composed.
export function keepLocale(html, locale) {
  const dropped = locale === 'tr' ? 'L-en' : 'L-tr';
  const opening = /<span\b[^>]*>/g;
  const anySpan = /<(\/?)span\b[^>]*>/g;
  let out = '';
  let cursor = 0;
  for (;;) {
    opening.lastIndex = cursor;
    const match = opening.exec(html);
    if (!match) return out + html.slice(cursor);
    const classes = /\bclass="([^"]*)"/.exec(match[0])?.[1].split(/\s+/) ?? [];
    const end = match.index + match[0].length;
    if (!classes.includes(dropped)) {
      out += html.slice(cursor, end);
      cursor = end;
      continue;
    }
    out += html.slice(cursor, match.index);
    let depth = 1;
    anySpan.lastIndex = end;
    while (depth > 0) {
      const tag = anySpan.exec(html);
      if (!tag) throw new Error(`Unbalanced ${dropped} span`);
      depth += tag[1] ? -1 : 1;
    }
    cursor = anySpan.lastIndex;
  }
}

// English pages use English fragment ids (SEO-21); Turkish pages keep the Turkish ids.
function localizeAnchors(html, locale) {
  if (locale !== 'en') return html;
  const slugs = Object.keys(SECTOR_ANCHORS_EN).map((slug) => slug.replace('-', '\\-')).join('|');
  return html.replace(new RegExp(`(\\bid="|#)(${slugs})(?=["'\\s])`, 'g'), (match, lead, slug) => `${lead}${SECTOR_ANCHORS_EN[slug]}`);
}

const LEGAL_LABELS = Object.freeze({
  privacy: ['Gizlilik', 'Privacy'],
  terms: ['Kullanım koşulları', 'Terms'],
  'account-deletion': ['Hesap silme', 'Account deletion'],
  cookies: ['Çerezler', 'Cookies'],
  refunds: ['İadeler', 'Refunds'],
  security: ['Güvenlik', 'Security'],
  dpa: ['Veri İşleme Eki', 'DPA'],
});

const PAGE_LABELS = Object.freeze({
  home: ['Neryth', 'Neryth'],
  product: ['Ürün', 'Product'],
  solutions: ['Çözümler', 'Solutions'],
  pricing: ['Fiyatlandırma', 'Pricing'],
  resources: ['Kaynaklar', 'Resources'],
  about: ['Hakkımızda', 'About'],
  contact: ['İletişim', 'Contact'],
  mobile: ['Mobil uygulama', 'Mobile app'],
  ...LEGAL_LABELS,
});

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
    <a href="${home}" class="brand"${currentAttribute(routeId, 'home')}>NERYTH ${bilingual('Planlı Bakım', 'Planned Maintenance').replace('class="L-tr"', 'class="tag L-tr"').replace('class="L-en"', 'class="tag L-en"')}</a>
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
      <a href="${contact}" class="btn btn-accent">${bilingual('Tanıtım görüşmesi isteyin', 'Request a walkthrough')} <span class="ar">→</span></a>
      <button class="nav-burger" id="burger" type="button" aria-label="${locale === 'tr' ? 'Menü' : 'Menu'}" aria-controls="drawer" aria-expanded="false">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>
      </button>
    </div>
  </div>
  <details class="nojs-nav"><summary>${bilingual('Menü', 'Menu')}</summary><div class="nojs-nav-links">${noJsLinks}${renderLanguageSwitch(locale, routeId)}</div></details>
  <span class="nav-prog" data-drive="root" aria-hidden="true"><i></i></span>
</nav>
<aside class="drawer" id="drawer" aria-hidden="true" aria-label="${locale === 'tr' ? 'Menü' : 'Menu'}">
  <a href="${product}">${bilingual('Ürün', 'Product')}</a>
  <button type="button" class="acc">${bilingual('Çözümler', 'Solutions')}<span class="ar">+</span></button>
  <div class="sub">
    <a href="${solutions}#denizcilik">${bilingual('Denizcilik', 'Maritime')}</a>
    <a href="${solutions}#havacilik">${bilingual('Havacılık', 'Aviation')}</a>
    <a href="${solutions}#uretim">${bilingual('Üretim', 'Manufacturing')}</a>
    <a href="${solutions}">${bilingual('Tüm sektörler', 'All sectors')}</a>
  </div>
  <a href="${pricing}">${bilingual('Fiyatlandırma', 'Pricing')}</a>
  <a href="${resources}">${bilingual('Kaynaklar', 'Resources')}</a>
  <a href="${about}">${bilingual('Hakkımızda', 'About')}</a>
  <div class="drawer-foot">
    ${renderLanguageSwitch(locale, routeId)}
    <a href="${appLogin}" class="lnk nav-login">${bilingual('Panele giriş', 'Open dashboard')} →</a>
    <a href="${contact}" class="btn btn-accent">${bilingual('Tanıtım görüşmesi isteyin', 'Request a walkthrough')}</a>
  </div>
</aside>`;
}

function renderFooter({ locale, routeId }) {
  const product = href('product', locale);
  const solutions = href('solutions', locale);
  const pricing = href('pricing', locale);
  const contact = href('contact', locale);
  const mobile = href('mobile', locale);
  const legalLinks = LEGAL_ROUTE_DEFINITIONS.map((definition) => {
    const [tr, en] = LEGAL_LABELS[definition.id];
    return `<li><a href="${href(definition.id, locale)}"${currentAttribute(routeId, definition.id)}>${bilingual(tr, en)}</a></li>`;
  }).join('');
  const founderNames = FOUNDING_TEAM.map(({ name }) => escapeHtml(name)).join(' · ');
  return `<footer class="foot" data-screen-label="Footer">
  <div class="rail">
    <div class="foot-grid">
      <div class="foot-brand">
        <div class="b">NERYTH</div>
        <p class="pitch">${bilingual('Gemiler için planlı bakım yazılımı.', 'Planned maintenance software for ships.')}</p>
        <p class="foot-founders" data-founding-team>${bilingual('Co-founders', 'Co-founders')}: ${founderNames}</p>
        <div class="foot-news">
          <div class="lab">${bilingual('Ürün notları', 'Product notes')}</div>
          <a class="lnk" href="mailto:${SALES_EMAIL}?subject=%C3%9Cr%C3%BCn%20notlar%C4%B1%20%2F%20Product%20notes">${bilingual('E-posta ile bilgi isteyin', 'Ask for updates by e-mail')} →</a>
        </div>
      </div>
      <div class="foot-col"><h5>${bilingual('Sayfalar', 'Pages')}</h5><ul>
        <li><a href="${product}">${bilingual('Ürün', 'Product')}</a></li>
        <li><a href="${solutions}">${bilingual('Çözümler', 'Solutions')}</a></li>
        <li><a href="${pricing}">${bilingual('Fiyatlandırma', 'Pricing')}</a></li>
        <li><a href="${mobile}"${currentAttribute(routeId, 'mobile')}>${bilingual('Mobil uygulama', 'Mobile app')}</a></li>
        <li><a href="${contact}">${bilingual('İletişim', 'Contact')}</a></li>
      </ul></div>
      <div class="foot-col"><h5>${bilingual('Politikalar', 'Policies')}</h5><ul>${legalLinks}</ul></div>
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

// The release scanner parses this module as HTML, so the JSON-LD tag name is
// assembled from a constant instead of being written as a literal element.
const LD_TAG = 'script';

const SOFTWARE_COPY = Object.freeze({
  tr: {
    description: 'Gemiler için planlı bakım yazılımı: iş emirleri, takvime ve çalışma saatine dayalı bakım, yedek parça ve satın alma, sertifikalar ve klas sörveyleri, gemi bazında.',
    features: [
      'Kontrol listesi, fotoğraf ve imza onayı içeren iş emirleri',
      'Takvim aralığına ve çalışma saatine dayalı planlı bakım',
      'Gemi bazında ekipman ve sistem kayıtları',
      'Yedek parça stoku, malzeme talepleri ve satın alma',
      'Sertifika ve klas sörvey kayıtları; bitiş ve sörvey tarihleriyle',
      'Doküman ve kılavuz saklama',
      'Rol ve gemi bazında erişim',
      'Türkçe ve İngilizce arayüz',
    ],
  },
  en: {
    description: 'Planned maintenance software for ships: jobs, calendar and running-hour maintenance, spare parts and purchasing, certificates and class surveys, per vessel.',
    features: [
      'Work orders with checklists, photos and sign-off',
      'Planned maintenance by calendar interval and running hours',
      'Equipment and system registers per vessel',
      'Spare parts inventory, material requests and purchasing',
      'Certificate and class survey records with expiry and survey dates',
      'Document and manual storage',
      'Roles and per-vessel access',
      'English and Turkish interface',
    ],
  },
});

const ORGANIZATION_DESCRIPTION = Object.freeze({
  tr: 'Gemi işletmecileri ve gemi personeli için, önce denizcilik düşünülerek geliştirilen planlı bakım yazılımı.',
  en: 'Planned maintenance software for ship managers and crews, built maritime first.',
});

const FOUNDER_TITLES = Object.freeze({
  'product-engineering': 'Co-founder, Product & Engineering',
  'marketing-growth': 'Co-founder, Marketing & Growth',
});

function decodeText(value) {
  return value.replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function plainText(html) {
  return decodeText(html.replace(/<span class="ico">[^<]*<\/span>/g, '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

// FAQPage data is read back from the rendered question and answer markup, so the
// structured data can never drift from the text a visitor sees.
function visibleFaq(html) {
  return [...html.matchAll(/<details>\s*<summary>([\s\S]*?)<\/summary>\s*<div class="a">([\s\S]*?)<\/div>\s*<\/details>/g)]
    .map(([, question, answer]) => ({ question: plainText(question), answer: plainText(answer) }))
    .filter(({ question, answer }) => question && answer);
}

function structuredData({ locale, routeId, body, assetMap, current }) {
  const index = locale === 'tr' ? 0 : 1;
  const home = `${SITE_ORIGIN}${ROUTES[0][locale]}`;
  const pageUrl = `${SITE_ORIGIN}${current[locale]}`;
  const organization = {
    '@type': 'Organization',
    '@id': `${SITE_ORIGIN}/#organization`,
    name: 'Neryth',
    url: home,
    logo: `${SITE_ORIGIN}${asset(assetMap, 'generated/favicon-512.png')}`,
    description: ORGANIZATION_DESCRIPTION[locale],
    email: SALES_EMAIL,
    address: { '@type': 'PostalAddress', addressCountry: 'TR' },
    founder: FOUNDING_TEAM.map(({ name, role }) => ({ '@type': 'Person', name, jobTitle: FOUNDER_TITLES[role] })),
  };
  const graph = [];
  if (routeId === 'home') {
    graph.push(organization, {
      '@type': 'WebSite',
      '@id': `${SITE_ORIGIN}/#website`,
      url: home,
      name: 'Neryth',
      inLanguage: ['tr', 'en'],
      publisher: { '@id': organization['@id'] },
    });
  } else {
    graph.push({
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Neryth', item: home },
        { '@type': 'ListItem', position: 2, name: PAGE_LABELS[routeId][index], item: pageUrl },
      ],
    });
  }
  if (routeId === 'product') {
    graph.push({
      '@type': 'SoftwareApplication',
      name: 'Neryth',
      url: pageUrl,
      applicationCategory: 'BusinessApplication',
      operatingSystem: 'Web browser',
      inLanguage: ['tr', 'en'],
      description: SOFTWARE_COPY[locale].description,
      featureList: SOFTWARE_COPY[locale].features,
      publisher: { '@type': 'Organization', name: 'Neryth', url: home },
    });
  }
  const faq = visibleFaq(body);
  if (faq.length > 0) {
    graph.push({
      '@type': 'FAQPage',
      mainEntity: faq.map(({ question, answer }) => ({
        '@type': 'Question',
        name: question,
        acceptedAnswer: { '@type': 'Answer', text: answer },
      })),
    });
  }
  const json = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c');
  return `  <${LD_TAG} type="application/ld+json">${json}</${LD_TAG}>`;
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
  const favicon192 = asset(assetMap, 'generated/favicon-192.png');
  const displayFont = asset(assetMap, 'fonts/neryth-display-latin-ext.woff2');
  const sansFont = asset(assetMap, 'fonts/neryth-sans-latin-ext.woff2');
  const monoFont = asset(assetMap, 'fonts/neryth-mono-latin-ext.woff2');
  const alternateLocale = locale === 'tr' ? 'en_US' : 'tr_TR';
  const composed = keepLocale(localizeAnchors(`${renderHeader({ locale, routeId })}
${body}
${renderFooter({ locale, routeId })}`, locale), locale);
  const localizedBody = composed.slice(composed.indexOf('<main'), composed.lastIndexOf('</main>') + '</main>'.length);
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
  <link rel="alternate" hreflang="x-default" href="${SITE_ORIGIN}${current.en}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Neryth">
  <meta property="og:locale" content="${locale === 'tr' ? 'tr_TR' : 'en_US'}">
  <meta property="og:locale:alternate" content="${alternateLocale}">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:url" content="${SITE_ORIGIN}${canonicalPath}">
  <meta property="og:image" content="${socialImage}">
  <meta property="og:image:width" content="${SOCIAL_IMAGE_SIZE.width}">
  <meta property="og:image:height" content="${SOCIAL_IMAGE_SIZE.height}">
  <meta property="og:image:alt" content="${escapeHtml(SOCIAL_IMAGE_ALTS[locale])}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escapeHtml(title)}">
  <meta name="twitter:description" content="${escapeHtml(description)}">
  <meta name="twitter:image" content="${socialImage}">
  <meta name="twitter:image:alt" content="${escapeHtml(SOCIAL_IMAGE_ALTS[locale])}">
  <link rel="icon" href="${favicon}" sizes="32x32">
  <link rel="icon" type="image/png" href="${favicon192}" sizes="192x192">
  <link rel="apple-touch-icon" href="${favicon192}">
  <link rel="manifest" href="/site.webmanifest">
  <link rel="preload" href="${displayFont}" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="${sansFont}" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="${monoFont}" as="font" type="font/woff2" crossorigin>
${styleLinks}
  <script src="${asset(assetMap, 'js/bootstrap.js')}"></script>
${structuredData({ locale, routeId, body: localizedBody, assetMap, current })}
</head>
<body data-page="${escapeHtml(routeId)}">
<a class="skip-link" href="#main-content">${locale === 'tr' ? 'Ana içeriğe geç' : 'Skip to main content'}</a>
${composed}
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
