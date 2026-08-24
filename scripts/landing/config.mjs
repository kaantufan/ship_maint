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
  stage: 'public-evaluation',
  pricing: 'public-hypothesis',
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

export const V61_PAGES = Object.freeze({
  home: page({
    source: 'pages/home.html', styles: ['css/v6.css', 'css/motion.css'],
    titleTr: 'Neryth | Bakım ekipleri için ortak çalışma alanı',
    titleEn: 'Neryth | A shared workspace for maintenance teams',
    descriptionTr: 'Bakım işlerini planlayın, ilerlemeyi görün ve ekiplerinizi aynı çalışma alanında buluşturun.',
    descriptionEn: 'Plan maintenance work, see progress, and bring teams together in one workspace.',
  }),
  product: page({
    source: 'pages/product.html', styles: ['css/v6.css', 'css/pages.css', 'css/motion.css'],
    titleTr: 'Ürün | Neryth bakım çalışma alanı', titleEn: 'Product | Neryth maintenance workspace',
    descriptionTr: 'Bakım işlerini planlamak, koordine etmek ve gözden geçirmek için Neryth’i inceleyin.',
    descriptionEn: 'Explore Neryth for planning, coordinating, and reviewing maintenance work.',
  }),
  solutions: page({
    source: 'pages/solutions.html', styles: ['css/v6.css', 'css/motion.css'],
    titleTr: 'Çözümler | Neryth sektörleri', titleEn: 'Solutions | Neryth sectors',
    descriptionTr: 'Neryth’in desteklediği sektörleri keşfedin ve ekibiniz için uygunluğu konuşun.',
    descriptionEn: 'Discover the sectors Neryth supports and discuss the fit for your team.',
  }),
  pricing: page({
    source: 'pages/pricing.html', styles: ['css/v6.css', 'css/pages.css', 'css/motion.css'],
    titleTr: 'Fiyatlandırma | Neryth', titleEn: 'Pricing | Neryth',
    descriptionTr: '30 günlük Evaluation ile Starter, Team, Pro ve Enterprise paketlerinin kapsamlarını karşılaştırın; ücretler daha sonra duyurulacaktır.',
    descriptionEn: 'Compare the scope of the 30-day Evaluation and the Starter, Team, Pro, and Enterprise plans; pricing will be announced later.',
  }),
  resources: page({
    source: 'pages/resources.html', styles: ['css/v6.css', 'css/pages.css', 'css/motion.css'],
    titleTr: 'Kaynaklar | Neryth’i inceleyin', titleEn: 'Resources | Explore Neryth',
    descriptionTr: 'Neryth’i değerlendirmek için ürün, çözümler ve fiyatlandırma sayfalarını inceleyin.',
    descriptionEn: 'Review the product, solutions, and pricing pages to evaluate Neryth.',
  }),
  about: page({
    source: 'pages/about.html', styles: ['css/v6.css', 'css/pages.css', 'css/motion.css'],
    titleTr: 'Hakkımızda | Neryth', titleEn: 'About | Neryth',
    descriptionTr: 'Neryth, bakım ekiplerinin daha net ve bağlantılı çalışmasına yardımcı olmak için geliştiriliyor.',
    descriptionEn: 'Neryth is being built to help maintenance teams work with greater clarity and continuity.',
  }),
  contact: page({
    source: 'pages/contact.html', styles: ['css/v6.css', 'css/pages.css', 'css/motion.css'],
    titleTr: 'İletişim | Neryth ile görüşün', titleEn: 'Contact | Talk with Neryth',
    descriptionTr: 'Neryth’i değerlendirmek için ekibimizle bir görüşme isteyin.',
    descriptionEn: 'Request a conversation with our team to evaluate Neryth.',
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
