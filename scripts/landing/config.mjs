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
    source: 'pages/home.html', styles: ['css/v6.css', 'css/widgets.css'], scripts: ['js/widget-scenarios.js', 'js/widgets.js'],
    titleTr: 'Neryth, Tesis bazlı bakım operasyonu',
    titleEn: "Neryth, Maintenance operations shaped around each facility's sector",
    descriptionTr: 'İş emirleri, planlı bakım, stok, kılavuzlar ve raporlama; tesisinizin sektör ön ayarıyla tek çalışma düzeninde. Özel beta.',
    descriptionEn: 'Work orders, planned maintenance, inventory, manuals, and reporting in one operating rhythm shaped by each facility’s sector preset. Private beta.',
  }),
  product: page({
    source: 'pages/product.html', styles: ['css/v6.css', 'css/pages.css', 'css/widgets.css', 'css/tour.css'], scripts: ['js/widget-scenarios.js', 'js/tour.js'],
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
  'hero.jpg': '31c818210fa772b6064e5526442e300e56743fcd21e02234d1f217b66ca8f6b1',
  'manifesto.jpg': 'a9b4733caab474558727fd4cd7568eb886e4b1228053f8eedc73733adc41deea',
  'end-frame.jpg': 'ca4f464721da387d89bc24cce5dfaa785dfee0c2a53f37115c8b6f9997425c36',
  'roles/product-engineering.jpg': '46d434c851f940da550fb3f033922f5a3251b6e27a95ed61989935e547ec45aa',
  'roles/product-strategy.jpg': '2b32af7fcb121a443f2cc093aefe2e8dc186ae9dcdeff4789a0cf9f18cebac90',
  'sectors/denizcilik.jpg': 'c3336b4294d2df13421d068344d976b557b97c6629e3aa2edf752184afae2399',
  'sectors/enerji.jpg': 'b34114e15dea3988bcd57ea0e8e2a1030a4f3b428633b95a5f0bcfea483d5e2b',
  'sectors/genel.jpg': '2f3649f03f156331dd0bcc60845a823799f162312aab36bcd0b53a169fac18cc',
  'sectors/havacilik.jpg': 'd287689d92a162544d55d50975cf0461ee072c22ee208ef2bada9ea51e05aa55',
  'sectors/insaat.jpg': '2e004b3d021241ed480fe9b484e2ea0a66c0fce9a9e3eaa798384f5af8d812f2',
  'sectors/lojistik.jpg': 'aa5ebb6a0164edc32b49c401d44a9f32d88c6efa1d744d1db4e4a404289a8298',
  'sectors/su-atik.jpg': 'c433680710904af4c5db20073da641a2a62176c82637c138c0ca6ff28c9370ff',
  'sectors/tarim.jpg': '585c3255bde09127dd462c498a9f1ec94e56d159738c04ab9c2f9f569d98f4a2',
  'sectors/telekom.jpg': '5bf9cd0688b67bd9b8ff96d2e0426316d8b65672a3672308720daaf6633301ac',
  'sectors/tesis.jpg': 'eaeef4e7062419f06d7a32876c2deec9654925f8fb759fe21900a0bdc92ff1cc',
  'sectors/uretim.jpg': '45cdc0ee1049d11556218ebead4af61615b9b1285e0a57981acefd95d07b7932',
});

export const SOCIAL_IMAGE_ALTS = Object.freeze({
  tr: 'Liman sahası ve rafineri, yumuşak şafak ışığında',
  en: 'Port facilities and refinery in soft dawn light',
});

// Compatibility exports for the shared binary-inspection helpers used by the
// release scanner. V6.1 ships only the approved originals above; it does not
// generate a derivative media matrix.
export const MEDIA_WIDTHS = Object.freeze([]);
export const MEDIA_CONTRACT = Object.freeze([]);
