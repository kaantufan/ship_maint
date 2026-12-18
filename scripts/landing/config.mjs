export const SITE_ORIGIN = 'https://neryth.com';
export const APP_ORIGIN = 'https://app.neryth.com';
export const SALES_EMAIL = 'support.neryth@gmail.com';

export const FOUNDING_TEAM = Object.freeze([
  Object.freeze({ name: 'Kaan Tufan', role: 'product-engineering', legalOperator: true }),
  Object.freeze({ name: 'Berk Akçakaya', role: 'marketing-growth', legalOperator: false }),
]);

export const LEGAL_OPERATOR = Object.freeze({
  name: 'Kaan Tufan',
  tradingName: 'Neryth',
  country: 'Türkiye',
  status: 'individual-operator',
});

export const LOCALES = Object.freeze([
  Object.freeze({ id: 'tr', languageName: 'Türkçe', direction: 'ltr', prefix: '/tr/' }),
  Object.freeze({ id: 'en', languageName: 'English', direction: 'ltr', prefix: '/en/' }),
]);

export const ROUTES = Object.freeze([
  Object.freeze({ id: 'home', tr: '/tr/', en: '/en/' }),
  Object.freeze({ id: 'product', tr: '/tr/urun/', en: '/en/product/' }),
  Object.freeze({ id: 'solutions', tr: '/tr/cozumler/', en: '/en/solutions/' }),
  Object.freeze({ id: 'pricing', tr: '/tr/fiyatlandirma/', en: '/en/pricing/' }),
  Object.freeze({ id: 'resources', tr: '/tr/kaynaklar/', en: '/en/resources/' }),
  Object.freeze({ id: 'about', tr: '/tr/hakkimizda/', en: '/en/about/' }),
  Object.freeze({ id: 'contact', tr: '/tr/iletisim/', en: '/en/contact/' }),
  Object.freeze({ id: 'mobile', tr: '/tr/mobil/', en: '/en/mobile/' }),
]);

// Pages that only the prebuilt opening experience (scripts/landing/experience/) provides: the three sector pages. They are public,
// indexable pages like the ROUTES above (sitemap, hreflang, SEO check), but their bytes come from the pinned package, not from v61-source.
// The home pages (ROUTES 'home') are provided by the same package. Its screen document is noindex and in no route table.
export const EXPERIENCE_ROUTES = Object.freeze([
  Object.freeze({ id: 'sector-manufacturing', tr: '/tr/sektorler/uretim/', en: '/en/sectors/manufacturing/' }),
  Object.freeze({ id: 'sector-water', tr: '/tr/sektorler/su/', en: '/en/sectors/water/' }),
  Object.freeze({ id: 'sector-energy', tr: '/tr/sektorler/enerji/', en: '/en/sectors/energy/' }),
]);
export const EXPERIENCE_SCREEN_DOCUMENT = '/tr/ekran/';

// Chrome-less copies of three legal documents for the mobile apps: the same text without
// site navigation, product or pricing links. They are noindex, canonical to the normal page
// and absent from the sitemap, so they are not part of ROUTES.
export const APP_LEGAL_ROUTES = Object.freeze([
  Object.freeze({ id: 'privacy', tr: '/tr/legal/app/gizlilik/', en: '/en/legal/app/privacy/' }),
  Object.freeze({ id: 'terms', tr: '/tr/legal/app/kullanim-kosullari/', en: '/en/legal/app/terms/' }),
  Object.freeze({ id: 'account-deletion', tr: '/tr/legal/app/hesap-silme/', en: '/en/legal/app/account-deletion/' }),
]);

export const GATEWAY_ROUTES = Object.freeze([
  Object.freeze({ path: '/', noindex: true }),
  Object.freeze({ path: '/landing.html', noindex: true }),
]);

export const LEGACY_REDIRECTS = Object.freeze([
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

export const AVAILABILITY_CONTRACT = Object.freeze({
  stage: 'open-free-plan',
  pricing: 'list-prices-published',
  selfServeSignup: true,
});

const page = ({ source, styles, scripts = [], titleTr, titleEn, descriptionTr, descriptionEn }) => Object.freeze({
  source,
  styles: Object.freeze(styles),
  scripts: Object.freeze(scripts),
  metadata: Object.freeze({
    tr: Object.freeze({ title: titleTr, description: descriptionTr }),
    en: Object.freeze({ title: titleEn, description: descriptionEn }),
  }),
});

// Single source of truth for page metadata: this table (title, description) and
// the page bodies in v61-source/pages/*.html. scripts/landing/content/{en,tr}.mjs
// belong to the retired template set and are not published.
export const V61_PAGES = Object.freeze({
  home: page({
    source: 'pages/home.html', styles: ['css/v6.css', 'css/motion.css'],
    titleTr: 'Neryth | Planlı bakım yönetimi yazılımı',
    titleEn: 'Neryth | Planned maintenance management software',
    descriptionTr: 'Gemi, fabrika, santral ve pompa istasyonlarında bakımı takvime ve çalışma saatine göre planlayın; iş emirlerini, sertifikaları ve yedek parçayı tek sistemde yönetin.',
    descriptionEn: 'Plan maintenance by calendar and running hours for vessels, factories, power plants and pump stations; manage work orders, certificates and spare parts in one system.',
  }),
  product: page({
    source: 'pages/product.html', styles: ['css/v6.css', 'css/pages.css', 'css/motion.css'],
    titleTr: 'Gemi bakım yazılımı özellikleri | Neryth', titleEn: 'Ship maintenance software features | Neryth',
    descriptionTr: 'İş emirleri, planlı bakım, kontrol listeleri, yedek parça, sertifika ve klas sörvey takibi; gemideki ve ofisteki teknik ekip için tek çalışma alanında.',
    descriptionEn: 'Jobs, planned maintenance, checklists, spares, certificates and class surveys in one workspace for technical teams on board and ashore.',
  }),
  solutions: page({
    source: 'pages/solutions.html', styles: ['css/v6.css', 'css/pages.css', 'css/motion.css'],
    titleTr: 'Filo tipleri: koster, römorkör, feribot, yat | Neryth', titleEn: 'Fleet types: coasters, tugs, ferries, yachts | Neryth',
    descriptionTr: 'Koster ve kuru yük gemileri, römorkör ve iş tekneleri, feribot ve yolcu gemileri ve yatlar için gemi bazında planlı bakım, sertifika ve yedek parça.',
    descriptionEn: 'Per-vessel planned maintenance, certificates and spares for coasters and dry cargo ships, tugs and workboats, ferries and passenger vessels, and yachts.',
  }),
  pricing: page({
    source: 'pages/pricing.html', styles: ['css/v6.css', 'css/pages.css', 'css/motion.css'],
    titleTr: 'Fiyatlandırma ve ücretsiz paket | Neryth', titleEn: 'Pricing and Free plan | Neryth',
    descriptionTr: 'Ekibinize göre aylık paketler: Starter ve Professional; gemi sayısı fiyatı değiştirmez. Bir gemi için kartsız Free paketle ya da filonuzda 30 günlük ücretsiz pilotla başlayın.',
    descriptionEn: 'Monthly plans by team size: Starter and Professional, at the same price for any number of vessels. Start on the cardless Free plan for one vessel, or a free 30-day pilot on your fleet.',
  }),
  resources: page({
    source: 'pages/resources.html', styles: ['css/v6.css', 'css/pages.css', 'css/motion.css'],
    titleTr: 'Gemi bakım ekipleri için yanıtlar | Neryth', titleEn: 'Answers for ship maintenance teams | Neryth',
    descriptionTr: 'Planlı bakım, klas sörveyi, sertifika, yedek parça ve Free paket hakkında gemi işletmecileri ve teknik ekipler için yanıtlar.',
    descriptionEn: 'Answers on planned maintenance, class surveys, certificates, spare parts and the Free plan, for ship managers and technical teams.',
  }),
  about: page({
    source: 'pages/about.html', styles: ['css/v6.css', 'css/pages.css', 'css/motion.css'],
    titleTr: 'Hakkımızda | Neryth bakım yazılımı ekibi', titleEn: 'About Neryth | Maintenance software team',
    descriptionTr: 'Neryth, Türkiye’de küçük bir ekip tarafından, gemideki ve ofisteki teknik ekibe bakım işlerinin net bir kaydını sunmak için geliştiriliyor.',
    descriptionEn: 'Neryth is built by a small team in Türkiye to give the technical team on board and in the office a clearer record of maintenance work.',
  }),
  contact: page({
    source: 'pages/contact.html', styles: ['css/v6.css', 'css/pages.css', 'css/motion.css'],
    titleTr: 'İletişim | Tanıtım görüşmesi isteyin | Neryth', titleEn: 'Contact | Request a walkthrough | Neryth',
    descriptionTr: 'Filonuzu ve mevcut bakım sürecinizi anlatın. Tanıtım görüşmesiyle başlayalım; isterseniz tüm filonuzda 30 günlük ücretsiz pilotla deneyin.',
    descriptionEn: 'Tell us about your fleet and current maintenance process. We start with a walkthrough, and you can try Neryth free for 30 days on your whole fleet.',
  }),
  mobile: page({
    source: 'pages/mobile.html', styles: ['css/v6.css', 'css/pages.css', 'css/motion.css'],
    titleTr: 'Mobil uygulama | Android ve iPhone | Neryth', titleEn: 'Mobile app | Android and iPhone | Neryth',
    descriptionTr: 'Gemideki ekip için Neryth mobil uygulaması. Android pilot sürümünü doğrudan indirin; iPhone için Apple TestFlight davetini isteyin.',
    descriptionEn: 'The Neryth mobile app for the crew on board. Download the Android pilot build directly, or ask for an Apple TestFlight invitation for iPhone.',
  }),
});

// Title and description of the experience's sector pages. The pinned HTML must carry exactly these (seo-check).
const experiencePage = ({ titleTr, titleEn, descriptionTr, descriptionEn }) => Object.freeze({
  metadata: Object.freeze({
    tr: Object.freeze({ title: titleTr, description: descriptionTr }),
    en: Object.freeze({ title: titleEn, description: descriptionEn }),
  }),
});
export const EXPERIENCE_PAGES = Object.freeze({
  'sector-manufacturing': experiencePage({
    titleTr: 'Fabrikalar için planlı bakım yazılımı | Neryth', titleEn: 'Planned maintenance software for factories | Neryth',
    descriptionTr: 'Makinelerin bakımını takvime ve çalışma saatine göre planlayın; iş emirlerini, kontrol listelerini ve yedek parçayı fabrika bazında tek sistemde yönetin.',
    descriptionEn: 'Plan machine maintenance by calendar and running hours; manage work orders, checklists and spare parts for each plant in one system.',
  }),
  'sector-water': experiencePage({
    titleTr: 'Su ve atık su tesisleri için bakım yazılımı | Neryth', titleEn: 'Maintenance software for water utilities | Neryth',
    descriptionTr: 'Pompa istasyonu ve arıtma tesisi bakımını takvime ve çalışma saatine göre planlayın; iş emirlerini, kontrol listelerini ve yedek parçayı tek sistemde yönetin.',
    descriptionEn: 'Plan maintenance for pump stations and treatment plants by calendar and running hours; manage work orders, checklists and spare parts in one system.',
  }),
  'sector-energy': experiencePage({
    titleTr: 'Enerji santralleri için planlı bakım yazılımı | Neryth', titleEn: 'Planned maintenance software for power plants | Neryth',
    descriptionTr: 'Türbin ve jeneratör bakımını takvime ve çalışma saatine göre planlayın; iş emirlerini, kontrol listelerini ve yedek parçayı santral bazında tek sistemde yönetin.',
    descriptionEn: 'Plan turbine and generator maintenance by calendar and running hours; manage work orders, checklists and spare parts for each plant in one system.',
  }),
});

// Sitemap lastmod for the commercial pages: the date each page's public content
// last changed. Committed here (never read from the clock) so builds stay
// reproducible; bump the entry when the page copy changes. Legal pages use the
// effectiveDate of their own document instead.
export const PAGE_LASTMOD = Object.freeze({
  home: '2026-12-18',
  product: '2026-12-01',
  solutions: '2026-12-01',
  pricing: '2026-12-17',
  resources: '2026-12-17',
  about: '2026-12-01',
  contact: '2026-12-01',
  mobile: '2026-11-14',
  'sector-manufacturing': '2026-12-18',
  'sector-water': '2026-12-18',
  'sector-energy': '2026-12-18',
});

// The one place that describes the downloadable Android pilot build. The mobile
// pages, their download link and the SEO allow-list are all derived from it, and
// the build fails when a rendered page disagrees. For a new build: copy the APK
// to the host (docs/audit/_raw/mobile-download-deploy.md), then change the
// fileName, version, build, sizeBytes and sha256 here and rebuild the landing.
// The APK itself is never part of landing_page/ or the image.
export const MOBILE_APP = Object.freeze({
  android: Object.freeze({
    fileName: 'neryth-cmms-1.0.0-2.apk',
    version: '1.0.0',
    build: 2,
    sizeBytes: 122268647,
    sha256: '0c71a7d2665707304ec1177c32afd9f79011b4ff0681109711ac5118a5caa7f4',
    minAndroid: 10,
  }),
});

// English fragment ids for the Turkish fleet-type anchors on the solutions page (SEO-21). Turkish pages keep the Turkish ids.
export const SECTOR_ANCHORS_EN = Object.freeze({
  'kuru-yuk': 'dry-cargo',
  romorkor: 'tugs',
  yolcu: 'passenger',
  yat: 'yachts',
});

export const APPROVED_V61_IMAGES = Object.freeze({
  'hero.jpg': '31c818210fa772b6064e5526442e300e56743fcd21e02234d1f217b66ca8f6b1',
  'manifesto.jpg': 'a9b4733caab474558727fd4cd7568eb886e4b1228053f8eedc73733adc41deea',
  'end-frame.jpg': 'ca4f464721da387d89bc24cce5dfaa785dfee0c2a53f37115c8b6f9997425c36',
  'roles/product-engineering.jpg': '46d434c851f940da550fb3f033922f5a3251b6e27a95ed61989935e547ec45aa',
  'roles/product-strategy.jpg': '2b32af7fcb121a443f2cc093aefe2e8dc186ae9dcdeff4789a0cf9f18cebac90',
  'sectors/denizcilik.jpg': 'c3336b4294d2df13421d068344d976b557b97c6629e3aa2edf752184afae2399',
});

// Pixel size of the approved hero photograph used as the share image (verified in build.test.mjs).
export const SOCIAL_IMAGE_SIZE = Object.freeze({ width: 1500, height: 837 });

export const SOCIAL_IMAGE_ALTS = Object.freeze({
  tr: 'Liman sahası ve rafineri, yumuşak şafak ışığında',
  en: 'Port facilities and refinery in soft dawn light',
});

// Compatibility exports for the shared binary-inspection helpers used by the
// release scanner. V6.1 ships only the approved originals above; it does not
// generate a derivative media matrix.
export const MEDIA_WIDTHS = Object.freeze([]);
export const MEDIA_CONTRACT = Object.freeze([]);
