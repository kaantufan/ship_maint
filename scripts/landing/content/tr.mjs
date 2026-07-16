const trPages = Object.freeze({
  home: Object.freeze({
    title: 'Neryth | Bakım operasyonları',
    description: 'Farklı sektörlerdeki bakım ekipleri için daha net bir çalışma alanı.',
    eyebrow: 'Bakım operasyonları',
    heading: 'Bakım operasyonu, sektörünüze göre şekillenir.',
    intro: 'Bakım işlerini ekipleriniz için daha görünür ve düzenli hale getirin.',
  }),
  product: Object.freeze({
    title: 'Ürün | Neryth',
    description: 'Planlama, saha çalışmaları ve operasyon görünürlüğü için Neryth’i inceleyin.',
    eyebrow: 'Ürün',
    heading: 'Bakım işi, tek üründe.',
    intro: 'Planlama, saha çalışmaları ve operasyon görünürlüğü aynı ürün deneyiminde buluşur.',
  }),
  solutions: Object.freeze({
    title: 'Çözümler | Neryth',
    description: 'Neryth’in desteklediği sektörleri inceleyin.',
    eyebrow: 'Çözümler',
    heading: 'Sektörünüze uygun bir bakım yaklaşımı.',
    intro: 'Sektörünüzü bulun ve ürünü ekibiniz için değerlendirin.',
  }),
  pricing: Object.freeze({
    title: 'Fiyatlandırma | Neryth',
    description: 'Ekibiniz için uygun kapsamı konuşun.',
    eyebrow: 'Fiyatlandırma',
    heading: 'Ekibiniz için uygun kapsamı konuşalım.',
    intro: 'Fiyatlandırma, görüşmede netleştirilen kapsama göre paylaşılır.',
  }),
  resources: Object.freeze({
    title: 'Kaynaklar | Neryth',
    description: 'Ürün, çözümler ve fiyatlandırma hakkında kısa bir genel bakış.',
    eyebrow: 'Kaynaklar',
    heading: 'Neryth’i değerlendirmek için kısa ve net kaynaklar.',
    intro: 'İhtiyacınıza en yakın başlıktan başlayın.',
  }),
  about: Object.freeze({
    title: 'Hakkımızda | Neryth',
    description: 'Bakım ekipleri için daha net bir çalışma alanı.',
    eyebrow: 'Hakkımızda',
    heading: 'Bakım ekipleri için daha net bir çalışma alanı.',
    intro: 'Neryth, bakım işlerini planlamayı, koordine etmeyi ve gözden geçirmeyi kolaylaştırmak için geliştiriliyor.',
  }),
  contact: Object.freeze({
    title: 'İletişim | Neryth',
    description: 'Neryth’i görmek ve sorularınızı konuşmak için bir görüşme isteyin.',
    eyebrow: 'İletişim',
    heading: 'Neryth’in ekibinize uygunluğunu birlikte değerlendirelim.',
    intro: 'Kısa bir e-posta ile başlayın ve gizli ya da kişisel bilgi eklemeyin.',
  }),
});

function trSector({ name, proofLine, imageKey = null, href }) {
  return Object.freeze({
    name,
    proofLine,
    imageKey,
    href,
  });
}

const trSectorAtlas = Object.freeze({
  default: trSector({ name: 'Genel', proofLine: 'Neryth’i bakım ekipleri için inceleyin.', href: '/tr/cozumler/#sector-default' }),
  maritime: trSector({ name: 'Denizcilik', proofLine: 'Denizcilik yaklaşımını inceleyin.', href: '/tr/cozumler/#sector-maritime' }),
  aviation: trSector({ name: 'Havacılık', proofLine: 'Havacılık yaklaşımını inceleyin.', href: '/tr/cozumler/#sector-aviation' }),
  manufacturing: trSector({ name: 'Üretim', proofLine: 'Üretim yaklaşımını inceleyin.', href: '/tr/cozumler/#sector-manufacturing' }),
  facility: trSector({ name: 'Tesis Yönetimi', proofLine: 'Tesis yönetimi yaklaşımını inceleyin.', href: '/tr/cozumler/#sector-facility' }),
  transportation: trSector({ name: 'Ulaşım', proofLine: 'Ulaşım yaklaşımını inceleyin.', href: '/tr/cozumler/#sector-transportation' }),
  energy: trSector({ name: 'Enerji', proofLine: 'Enerji yaklaşımını inceleyin.', href: '/tr/cozumler/#sector-energy' }),
  telecommunications: trSector({ name: 'Telekomünikasyon', proofLine: 'Telekomünikasyon yaklaşımını inceleyin.', href: '/tr/cozumler/#sector-telecommunications' }),
  agriculture: trSector({ name: 'Tarım', proofLine: 'Tarım yaklaşımını inceleyin.', href: '/tr/cozumler/#sector-agriculture' }),
  construction: trSector({ name: 'İnşaat', proofLine: 'İnşaat yaklaşımını inceleyin.', href: '/tr/cozumler/#sector-construction' }),
  water: trSector({ name: 'Su ve Atık Su', proofLine: 'Su ve atık su yaklaşımını inceleyin.', href: '/tr/cozumler/#sector-water' }),
});

const trProduct = Object.freeze({
  kicker: 'Ürün alanları',
  lead: 'Bakım işinin ortak görünümü.',
  modules: Object.freeze([
    Object.freeze({ name: 'Planlama' }),
    Object.freeze({ name: 'Saha' }),
    Object.freeze({ name: 'Ekip' }),
    Object.freeze({ name: 'Görünürlük' }),
  ]),
  ctaTitle: 'Neryth’in ekibinize uygunluğunu değerlendirin.',
  ctaBody: 'Gizli bilgi paylaşmadan ihtiyaçlarınızı konuşmak için bizimle iletişime geçin.',
});

const trPricing = Object.freeze({
  badge: 'Fiyatlandırma',
  scopeNote: 'Fiyatlandırma görüşme sırasında paylaşılır.',
  factorsKicker: 'Değerlendirme',
  factorsTitle: 'Önce uygunluğu netleştirin.',
  factorsLead: 'Önceliklerinizi ve ürünü yüksek seviyede konuşuruz.',
  factors: Object.freeze([
    Object.freeze({ title: 'İhtiyaç', body: 'Bakım sorununu yüksek seviyede paylaşın.' }),
    Object.freeze({ title: 'Ürün', body: 'Neryth’in ekibinize uygunluğunu inceleyin.' }),
    Object.freeze({ title: 'Sonraki adım', body: 'Uygunluk varsa kapsam ve fiyatlandırma net paylaşılır.' }),
  ]),
  ctaKicker: 'Sonraki adım',
  ctaTitle: 'Neryth’i birlikte değerlendirelim.',
  ctaBody: 'Ürün uygunluğunu konuşmak için görüşme isteyin.',
  ctaLabel: 'E-posta oluştur',
});

const trResources = Object.freeze({
  introNote: 'Neryth hakkında kısa bir genel bakış.',
  routesKicker: 'İnceleme yolları',
  routesTitle: 'İhtiyacınıza en yakın başlıktan başlayın.',
  routesLead: 'Ürün, çözümler ve fiyatlandırma.',
  routeLinks: Object.freeze([
    Object.freeze({ route: 'product', label: 'Ürün özeti' }),
    Object.freeze({ route: 'solutions', label: 'Çözümler' }),
    Object.freeze({ route: 'pricing', label: 'Fiyatlandırma' }),
  ]),
  faqKicker: 'Sık sorulan sorular',
  faqTitle: 'Değerlendirme öncesi üç kısa yanıt.',
  faqs: Object.freeze([
    Object.freeze({ title: 'Neryth kimler için?', body: 'Bakım çalışmalarını ortak bir çalışma alanında yönetmek isteyen ekipler için.' }),
    Object.freeze({ title: 'Sektörüm listede değilse?', body: 'Uygunluğu görüşmede birlikte değerlendirebiliriz.' }),
    Object.freeze({ title: 'Nasıl başlayabilirim?', body: 'Neryth’i inceleyin ve ekibimizle görüşme isteyin.' }),
  ]),
});

const trAbout = Object.freeze({
  quoteLabel: 'Ürün yaklaşımı',
  quote: 'Bakım işi bütün ekip için net olmalı.',
  quoteCaption: 'Neryth ürün ilkesi',
  principlesKicker: 'Üç ürün ilkesi',
  principlesTitle: 'Sade, faydalı, ekip odaklı.',
  principlesLead: 'Bakım ekiplerinin günlük işini merkeze alıyoruz.',
  principles: Object.freeze([
    Object.freeze({ title: 'Günlük işe yakın', body: 'Önce işin kendisini anlayın.' }),
    Object.freeze({ title: 'Açık ve anlaşılır', body: 'Gereksiz karmaşayı azaltın.' }),
    Object.freeze({ title: 'Ekip odaklı', body: 'Bakım işi için ortak bir görünümü destekleyin.' }),
  ]),
  ctaKicker: 'Ürünü değerlendirin',
  ctaTitle: 'Ürünü inceleyin.',
  ctaBody: 'Neryth’in ekibinize nasıl yardımcı olabileceğini konuşalım.',
  ctaLabel: 'E-posta oluştur',
});

const trContact = Object.freeze({
  primaryCta: 'E-posta oluştur',
  draftKicker: 'E-posta taslağı',
  draftTitle: 'Kısa bir özet yeterli.',
  draftBody: 'Bağlantı, kendi e-posta uygulamanızda düzenleyebileceğiniz bir taslak açar.',
  prompts: Object.freeze(['Sektör', 'Genel bakım ihtiyacı']),
  note: 'Gizli bilgi, kişisel veri, varlık kimliği veya olay ayrıntısı eklemeyin.',
});

export const tr = Object.freeze({
  locale: 'tr',
  direction: 'ltr',
  languageName: 'Türkçe',
  alternateLanguageName: 'English',
  sectorAtlas: trSectorAtlas,
  product: trProduct,
  pricing: trPricing,
  resources: trResources,
  about: trAbout,
  contact: trContact,
  home: Object.freeze({
    hero: Object.freeze({
      eyebrow: 'Bakım operasyonları',
      title: 'Bakım operasyonu, sektörünüze göre şekillenir.',
      body: 'Bakım işlerini ekipleriniz için daha görünür ve düzenli hale getirin.',
      primary: 'Görüşme isteyin',
      secondary: 'Neryth’i inceleyin',
    }),
    field: Object.freeze({ title: 'Bakım ekipleri için daha net bir görünüm.', items: ['Planlama', 'Saha', 'Görünürlük'] }),
    sectors: Object.freeze({ title: 'Desteklenen sektörleri inceleyin.', atlasTitle: 'Sektörünüzü bulun.', featured: ['Denizcilik', 'Havacılık', 'Üretim', 'Enerji', 'Su ve Atık Su'] }),
    proof: Object.freeze({ title: 'Ürünü inceleyin.', body: 'Neryth’i kendi hızınızda inceleyin.', items: Object.freeze(['Planlama', 'Saha', 'Görünürlük']) }),
    closing: Object.freeze({ title: 'Neryth’in ekibinize uygunluğunu değerlendirin.', primary: 'E-posta oluştur', secondary: 'Neryth’i inceleyin' }),
  }),
  nav: Object.freeze({ product: 'Ürün', sectors: 'Çözümler', pricing: 'Fiyatlandırma', resources: 'Kaynaklar', about: 'Hakkımızda', login: 'Giriş', contact: 'Görüşme isteyin', menu: 'Menüyü aç', close: 'Menüyü kapat', navigationLabel: 'Ana navigasyon', drawerLabel: 'Mobil navigasyon', languageLabel: 'Dil seçimi' }),
  footer: Object.freeze({ statement: 'Bakım ekipleri için daha net bir çalışma alanı.', emailLabel: 'Ekibe e-posta gönderin', email: 'sales@neryth.com', copyright: 'Neryth | 2026', note: 'Ürünü ve desteklenen sektörleri inceleyin.' }),
  actions: Object.freeze({ learnMore: 'Ürünü incele', contact: 'E-posta oluştur', appLogin: 'Neryth’e giriş yap' }),
  pages: trPages,
});
