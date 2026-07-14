export const SITE_ORIGIN = 'https://neryth.com';
export const APP_ORIGIN = 'https://app.neryth.com';
export const SALES_EMAIL = 'sales@neryth.com';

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
  stage: 'private-beta',
  pricing: 'case-by-case',
  selfServeSignup: false,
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

export const V61_PAGES = Object.freeze({
  home: page({
    source: 'pages/home.html', styles: ['css/v6.css', 'css/widgets.css'], scripts: ['js/widgets.js'],
    titleTr: 'Neryth, Tesis bazlı bakım operasyonu',
    titleEn: "Neryth, Maintenance operations shaped around each facility's sector",
    descriptionTr: 'İş emirleri, planlı bakım, stok, kılavuzlar ve raporlama; tesisinizin sektör ön ayarıyla tek çalışma düzeninde. Özel beta.',
    descriptionEn: 'Work orders, planned maintenance, inventory, manuals, and reporting in one operating rhythm shaped by each facility’s sector preset. Private beta.',
  }),
  product: page({
    source: 'pages/product.html', styles: ['css/v6.css', 'css/pages.css', 'css/widgets.css', 'css/tour.css'], scripts: ['js/tour.js'],
    titleTr: 'Ürün — Neryth, Temel bakım akışları', titleEn: 'Product — Neryth, Core maintenance workflows',
    descriptionTr: 'İş emirleri, planlı bakım, checklist, stok/BOM, kılavuz araması, raporlama, mobil saha araçları ve sektöre bağlı yetenekler. Özel beta.',
    descriptionEn: 'Work orders, planned maintenance, checklists, inventory and BOM, manual search, reporting, mobile field tools, and sector-dependent capabilities. Private beta.',
  }),
  solutions: page({
    source: 'pages/solutions.html', styles: ['css/v6.css'],
    titleTr: 'Çözümler — Neryth, Her tesis için sektörüne uygun başlangıç', titleEn: 'Solutions — Neryth, A sector-aware starting point for every facility',
    descriptionTr: '11 sektör için terminoloji ve temel bakım akışları. Sektöre bağlı yeteneklerin kapsamı özel beta görüşmesinde netleştirilir.',
    descriptionEn: 'Terminology and core maintenance workflows for 11 sectors. The scope of sector-dependent capabilities is clarified during the private beta review.',
  }),
  pricing: page({
    source: 'pages/pricing.html', styles: ['css/v6.css', 'css/pages.css'],
    titleTr: 'Fiyatlandırma — Neryth, Özel beta', titleEn: 'Pricing — Neryth, Private beta',
    descriptionTr: 'Neryth fiyatlandırması özel beta kapsamında tesis sayısı, operasyon kapsamı ve katılım koşulları birlikte değerlendirilerek belirlenir.',
    descriptionEn: 'Neryth pricing is determined during private beta by reviewing facility count, operational scope, and participation conditions together.',
  }),
  resources: page({
    source: 'pages/resources.html', styles: ['css/v6.css', 'css/pages.css'],
    titleTr: 'Kaynaklar — Neryth, Değerlendirme notları', titleEn: 'Resources — Neryth, Clear evaluation resources',
    descriptionTr: 'Neryth’i değerlendirmek için ürün özeti, sektör matrisi, özel beta ve fiyatlandırma durumu ile sık sorulan sorular.',
    descriptionEn: 'A product summary, sector matrix, private beta and pricing status, and frequently asked questions for evaluating Neryth.',
  }),
  about: page({
    source: 'pages/about.html', styles: ['css/v6.css', 'css/pages.css'],
    titleTr: 'Hakkımızda — Neryth, Tutarlı kayıt düzeni', titleEn: 'About — Neryth, A consistent system of record',
    descriptionTr: 'Neryth, tablo-mesaj döngüsünü geride bırakmak isteyen bakım ekipleri için. Sahadaki teknisyen ve masadaki yönetici aynı yerde çalışır.',
    descriptionEn: 'Neryth is for maintenance teams ready to leave spreadsheet-and-message loops behind. Field technicians and desk-based managers work in the same place.',
  }),
  contact: page({
    source: 'pages/contact.html', styles: ['css/v6.css', 'css/pages.css'],
    titleTr: 'İletişim — Neryth, Tesis senaryonuzu inceleyelim', titleEn: 'Contact — Neryth, Evaluate your facility scenario',
    descriptionTr: 'Tesisinizden kısa bir senaryo paylaşın; Neryth’i ürün incelemesinde birlikte değerlendirelim.',
    descriptionEn: 'Share a short scenario from your facility and evaluate Neryth together in a product review.',
  }),
});

export const APPROVED_V61_IMAGES = Object.freeze({
  'hero.jpg': '04bc5e289918935009e3e25dbdef1968b6f9daf3edc06fd3052fde54ea8503ef',
  'manifesto.jpg': '3482556f3f27eaa5b4f10ee74b14b7455251bb312805009a187707ba3c94caae',
  'end-frame.jpg': 'f10e2b0481c413f4f6b9c0bb57bc50e8ae56afafa45ba46a6e1e0a4f7bfe1049',
  'sectors/denizcilik.jpg': '55f54534d8b513cc7105b659a72de4e38bfd3bd4c81ef843faeeaed584c5b87b',
  'sectors/enerji.jpg': 'ff1e7bcd57dee6938d265b2e6c91f14143f52eadbfb8c007cbaf38efd9074a33',
  'sectors/havacilik.jpg': '953d4cf0e3026ea3232f18184792d1a8253f18625ebc205e4153ade30d4797bd',
  'sectors/insaat.jpg': 'd98d597c99b17daef74792e90ec2bf76a7d97772829f1cadfc6497c4867a0bc2',
  'sectors/su-atik.jpg': 'b4539ed7c8ccb80ede53e83a3aa10a07d5739a867c7528d99e17eaabb94e3fed',
  'sectors/telekom.jpg': 'ff21b67590c34cd100fa42760c34e260d2acaf81c9a210d147865719990f623e',
  'sectors/uretim.jpg': 'ca22ef8809a155b50333e3c0ab5cc2ac2dd6cb062ac2c72d87444cca193cfd9c',
});

export const SOCIAL_IMAGE_ALTS = Object.freeze({
  tr: 'Liman sahası ve rafineri, alacakaranlıkta',
  en: 'Port facilities and refinery at dusk',
});

// Compatibility exports for the shared binary-inspection helpers used by the
// release scanner. V6.1 ships only the approved originals above; it does not
// generate a derivative media matrix.
export const MEDIA_WIDTHS = Object.freeze([]);
export const MEDIA_CONTRACT = Object.freeze([]);
