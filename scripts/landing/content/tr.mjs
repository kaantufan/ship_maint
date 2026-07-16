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

const trUniversalCapabilities = Object.freeze([]);

const trSectorModuleLabels = Object.freeze({});

const sectorAvailability = Object.freeze({ universal: 'all-sectors', sectorDependent: 'sector-dependent' });

function trSector({ name, proofLine, terms, moduleIds = [], imageKey = null, href }) {
  return Object.freeze({
    name,
    proofLine,
    terms: Object.freeze(terms),
    universalCapabilities: trUniversalCapabilities,
    sectorDependentModules: Object.freeze(moduleIds.map((id) => Object.freeze({ id, label: trSectorModuleLabels[id] }))),
    availability: sectorAvailability,
    imageKey,
    href,
  });
}

const trSectorAtlas = Object.freeze({
  default: trSector({ name: 'Genel', proofLine: 'Neryth’i genel bakım ekipleri için inceleyin.', terms: [], href: '/tr/cozumler/#sector-default' }),
  maritime: trSector({ name: 'Denizcilik', proofLine: 'Neryth’i denizcilik bakım ekipleri için inceleyin.', terms: [], href: '/tr/cozumler/#sector-maritime' }),
  aviation: trSector({ name: 'Havacılık', proofLine: 'Neryth’i havacılık bakım ekipleri için inceleyin.', terms: [], href: '/tr/cozumler/#sector-aviation' }),
  manufacturing: trSector({ name: 'Üretim', proofLine: 'Neryth’i üretim bakım ekipleri için inceleyin.', terms: [], href: '/tr/cozumler/#sector-manufacturing' }),
  facility: trSector({ name: 'Tesis Yönetimi', proofLine: 'Neryth’i tesis yönetimi ekipleri için inceleyin.', terms: [], href: '/tr/cozumler/#sector-facility' }),
  transportation: trSector({ name: 'Ulaşım', proofLine: 'Neryth’i ulaşım bakım ekipleri için inceleyin.', terms: [], href: '/tr/cozumler/#sector-transportation' }),
  energy: trSector({ name: 'Enerji', proofLine: 'Neryth’i enerji bakım ekipleri için inceleyin.', terms: [], href: '/tr/cozumler/#sector-energy' }),
  telecommunications: trSector({ name: 'Telekomünikasyon', proofLine: 'Neryth’i telekomünikasyon bakım ekipleri için inceleyin.', terms: [], href: '/tr/cozumler/#sector-telecommunications' }),
  agriculture: trSector({ name: 'Tarım', proofLine: 'Neryth’i tarım bakım ekipleri için inceleyin.', terms: [], href: '/tr/cozumler/#sector-agriculture' }),
  construction: trSector({ name: 'İnşaat', proofLine: 'Neryth’i inşaat bakım ekipleri için inceleyin.', terms: [], href: '/tr/cozumler/#sector-construction' }),
  water: trSector({ name: 'Su ve Atık Su', proofLine: 'Neryth’i su ve atık su bakım ekipleri için inceleyin.', terms: [], href: '/tr/cozumler/#sector-water' }),
});

const trProduct = Object.freeze({
  kicker: 'Ürün alanları',
  lead: 'Bakım işinin ortak görünümü.',
  viewLabel: 'Ürün görünümü',
  proofStrip: Object.freeze(['Planlama', 'Saha', 'Görünürlük']),
  modules: Object.freeze([
    Object.freeze({ name: 'İş emirleri', title: 'Bakım işlerini görünür tutun.', body: 'Ekiplerin ortak görünüm üzerinden ilerlemesini sağlayın.' }),
    Object.freeze({ name: 'Planlama', title: 'Ekip planını net tutun.', body: 'Planlı işleri tek yerde inceleyin.' }),
    Object.freeze({ name: 'Kontroller', title: 'Saha kayıtlarını düzenli tutun.', body: 'Kontrolleri ekip için görünür hale getirin.' }),
    Object.freeze({ name: 'Malzemeler', title: 'Bakım ihtiyaçlarını takip edin.', body: 'Malzeme görünümünü işe yakın tutun.' }),
    Object.freeze({ name: 'Operasyon desteği', title: 'Bakım sorularını netleştirin.', body: 'Önemli noktaları ekibinizle gözden geçirin.' }),
    Object.freeze({ name: 'Görünürlük', title: 'Operasyonu daha net görün.', body: 'Ekip iletişimini ortak görünümle destekleyin.' }),
    Object.freeze({ name: 'Saha', title: 'Saha çalışmasını görünür tutun.', body: 'Ekiplerin güncel kayıt üzerinden ilerlemesini sağlayın.' }),
    Object.freeze({ name: 'Sektör uyumu', title: 'Neryth’i bağlamınız için değerlendirin.', body: 'Ürünü ekibiniz için inceleyin.' }),
  ]),
  proofTitle: 'Neryth ürün görünümünü inceleyin.',
  proofLead: 'Ürün alanları arasında kendi hızınızda ilerleyin.',
  proofTabs: Object.freeze([
    Object.freeze({ id: 'work-orders', label: 'İş emirleri', title: 'Bakım işleri', body: 'Planlanan ve tamamlanan işleri görünür tutun.' }),
    Object.freeze({ id: 'operations-support', label: 'Asistan', title: 'Operasyon desteği', body: 'Önemli bakım sorularını netleştirin.' }),
    Object.freeze({ id: 'checks', label: 'Kontroller', title: 'Saha kontrolleri', body: 'Saha kayıtlarını düzenli tutun.' }),
    Object.freeze({ id: 'summaries', label: 'Özetler', title: 'Operasyon görünümü', body: 'Operasyonu daha net görün.' }),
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
    workOrder: Object.freeze({ title: 'Bakım işlerini görünür tutun.', states: ['Güncel iş', 'Planlı iş', 'Ekip görünümü'] }),
    assistant: Object.freeze({ title: 'Bakım sorularını netleştirin.', citation: 'Ekip incelemesi' }),
    trust: Object.freeze({ title: 'Ekibiniz için ortak bir bakış.', items: ['Planlama', 'Saha', 'Ekip'] }),
    proof: Object.freeze({ title: 'Ürünü inceleyin.', body: 'Neryth’i kendi hızınızda inceleyin.', items: Object.freeze(['Planlama', 'Saha', 'Görünürlük']) }),
    closing: Object.freeze({ title: 'Neryth’in ekibinize uygunluğunu değerlendirin.', primary: 'E-posta oluştur', secondary: 'Neryth’i inceleyin' }),
  }),
  nav: Object.freeze({ product: 'Ürün', sectors: 'Çözümler', pricing: 'Fiyatlandırma', resources: 'Kaynaklar', about: 'Hakkımızda', login: 'Giriş', contact: 'Görüşme isteyin', menu: 'Menüyü aç', close: 'Menüyü kapat', navigationLabel: 'Ana navigasyon', drawerLabel: 'Mobil navigasyon', languageLabel: 'Dil seçimi' }),
  footer: Object.freeze({ statement: 'Bakım ekipleri için daha net bir çalışma alanı.', emailLabel: 'Ekibe e-posta gönderin', email: 'sales@neryth.com', copyright: 'Neryth | 2026', note: 'Ürünü ve desteklenen sektörleri inceleyin.' }),
  actions: Object.freeze({ learnMore: 'Ürünü incele', contact: 'E-posta oluştur', appLogin: 'Neryth’e giriş yap' }),
  pages: trPages,
});
