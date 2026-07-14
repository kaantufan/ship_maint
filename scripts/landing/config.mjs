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

export const MEDIA_CONTRACT = Object.freeze([
  Object.freeze({
    id: 'home-hero',
    sources: Object.freeze([
      'img/hero-field-mobile-768.avif',
      'img/hero-field-mobile-768.webp',
      'img/hero-field-960.avif',
      'img/hero-field-960.webp',
      'img/hero-field-1500.avif',
      'img/hero-field-1500.webp',
    ]),
    alt: Object.freeze({ tr: 'Bakım kaydını sahada oluşturan teknisyen', en: 'Technician creating a maintenance record in the field' }),
  }),
  Object.freeze({
    id: 'social-card',
    sources: Object.freeze(['meta/social-card.svg']),
    alt: Object.freeze({ tr: 'Neryth bakım operasyonları platformu', en: 'Neryth maintenance operations platform' }),
  }),
]);
