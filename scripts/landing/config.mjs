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
  walkthroughMinutesTarget: 20,
  walkthroughTiming: 'approximate',
});

export const MEDIA_WIDTHS = Object.freeze([480, 768, 1200, 1500]);

const mediaSources = (id) => Object.freeze({
  avif: Object.freeze(MEDIA_WIDTHS.map((width) => Object.freeze({ width, path: `media/${id}-${width}.avif` }))),
  webp: Object.freeze(MEDIA_WIDTHS.map((width) => Object.freeze({ width, path: `media/${id}-${width}.webp` }))),
  jpeg: Object.freeze(MEDIA_WIDTHS.map((width) => Object.freeze({ width, path: `media/${id}-${width}.jpg` }))),
});

const mediaAsset = ({ id, aspectRatio, width, height, safeCrop, alt, sizes }) => Object.freeze({
  id,
  source: 'openai-imagegen',
  classification: 'representative-ai-photo',
  approval: 'approved',
  aspectRatio,
  intrinsic: Object.freeze({ width, height }),
  safeCrop,
  sizes,
  sources: mediaSources(id),
  alt: Object.freeze(alt),
});

export const MEDIA_CONTRACT = Object.freeze([
  mediaAsset({ id: 'home-hero', aspectRatio: '16 / 9', width: 1500, height: 844, safeCrop: 'copy-left-subject-right', sizes: '(max-width: 48rem) 100vw, (max-width: 80rem) 52vw, 43rem', alt: { tr: 'Endüstriyel ekipmanı gün ışığında kontrol eden teknisyen', en: 'Technician inspecting industrial equipment in natural daylight' } }),
  mediaAsset({ id: 'product-field', aspectRatio: '4 / 3', width: 1500, height: 1125, safeCrop: 'center-subject', sizes: '(max-width: 48rem) 100vw, 50vw', alt: { tr: 'Ekipman durumunu telefonla belgeleyen bakım teknisyeni', en: 'Maintenance technician documenting equipment condition with a phone' } }),
  mediaAsset({ id: 'sector-default', aspectRatio: '4 / 3', width: 1500, height: 1125, safeCrop: 'center-subject', sizes: '(max-width: 48rem) 100vw, 42vw', alt: { tr: 'Endüstriyel motoru kontrol eden bakım teknisyeni', en: 'Maintenance technician inspecting an industrial motor' } }),
  mediaAsset({ id: 'sector-maritime', aspectRatio: '4 / 3', width: 1500, height: 1125, safeCrop: 'center-subject', sizes: '(max-width: 48rem) 100vw, 42vw', alt: { tr: 'Gemi makine dairesinde ekipmanı kontrol eden teknisyen', en: 'Technician inspecting equipment in a ship engine room' } }),
  mediaAsset({ id: 'sector-aviation', aspectRatio: '4 / 3', width: 1500, height: 1125, safeCrop: 'center-subject', sizes: '(max-width: 48rem) 100vw, 42vw', alt: { tr: 'Hangarda uçak iniş takımını kontrol eden teknisyen', en: 'Technician inspecting aircraft landing gear in a hangar' } }),
  mediaAsset({ id: 'sector-manufacturing', aspectRatio: '4 / 3', width: 1500, height: 1125, safeCrop: 'center-subject', sizes: '(max-width: 48rem) 100vw, 42vw', alt: { tr: 'Üretim ekipmanını kontrol eden fabrika teknisyeni', en: 'Factory technician inspecting production equipment' } }),
  mediaAsset({ id: 'sector-facility', aspectRatio: '4 / 3', width: 1500, height: 1125, safeCrop: 'center-subject', sizes: '(max-width: 48rem) 100vw, 42vw', alt: { tr: 'Mekanik odada iklimlendirme ekipmanını kontrol eden teknisyen', en: 'Technician inspecting HVAC equipment in a mechanical room' } }),
  mediaAsset({ id: 'sector-transportation', aspectRatio: '4 / 3', width: 1500, height: 1125, safeCrop: 'center-subject', sizes: '(max-width: 48rem) 100vw, 42vw', alt: { tr: 'Filo atölyesinde araç ekipmanını kontrol eden teknisyen', en: 'Technician inspecting vehicle equipment in a fleet workshop' } }),
  mediaAsset({ id: 'sector-energy', aspectRatio: '4 / 3', width: 1500, height: 1125, safeCrop: 'center-subject', sizes: '(max-width: 48rem) 100vw, 42vw', alt: { tr: 'Enerji tesisinde kapalı ekipmanı kontrol eden teknisyen', en: 'Technician inspecting closed equipment at an energy facility' } }),
  mediaAsset({ id: 'sector-telecommunications', aspectRatio: '4 / 3', width: 1500, height: 1125, safeCrop: 'center-subject', sizes: '(max-width: 48rem) 100vw, 42vw', alt: { tr: 'Baz istasyonu ekipman kabinini kontrol eden teknisyen', en: 'Technician inspecting a base-station equipment cabinet' } }),
  mediaAsset({ id: 'sector-agriculture', aspectRatio: '4 / 3', width: 1500, height: 1125, safeCrop: 'center-subject', sizes: '(max-width: 48rem) 100vw, 42vw', alt: { tr: 'Tarım ekipmanını atölyede kontrol eden teknisyen', en: 'Technician inspecting agricultural equipment in a workshop' } }),
  mediaAsset({ id: 'sector-construction', aspectRatio: '4 / 3', width: 1500, height: 1125, safeCrop: 'center-subject', sizes: '(max-width: 48rem) 100vw, 42vw', alt: { tr: 'Duran iş makinesini kontrol eden saha teknisyeni', en: 'Field technician inspecting stationary construction equipment' } }),
  mediaAsset({ id: 'sector-water', aspectRatio: '4 / 3', width: 1500, height: 1125, safeCrop: 'center-subject', sizes: '(max-width: 48rem) 100vw, 42vw', alt: { tr: 'Pompa istasyonunda vana ve pompayı kontrol eden teknisyen', en: 'Technician inspecting a valve and pump in a pump station' } }),
  Object.freeze({
    id: 'social-card',
    source: 'openai-imagegen',
    classification: 'representative-ai-photo',
    approval: 'approved',
    aspectRatio: '40 / 21',
    intrinsic: Object.freeze({ width: 1200, height: 630 }),
    safeCrop: 'hero-center-social',
    sources: Object.freeze({ jpeg: Object.freeze([Object.freeze({ width: 1200, path: 'meta/social-card.jpg' })]) }),
    alt: Object.freeze({ tr: 'Endüstriyel ekipmanı kontrol eden teknisyen', en: 'Technician inspecting industrial equipment' }),
  }),
]);
