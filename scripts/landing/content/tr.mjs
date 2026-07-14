const trPages = Object.freeze({
  home: Object.freeze({
    title: 'Neryth — Tesis bazlı bakım operasyonu',
    description: 'İş emirleri, planlı bakım, stok, kılavuzlar ve raporlar; tesisin sektör ön ayarı ve rol izinleriyle düzenlenen tek çalışma alanında.',
    eyebrow: 'Bakım operasyonları',
    heading: 'Bakım operasyonu, tesisinizin sektörüne göre şekillenir.',
    intro: 'İş emirleri, planlı bakım, stok, kılavuzlar ve raporlar aynı çalışma alanında; görünüm ve yetkiler tesisin sektör ön ayarına göre düzenlenir.',
  }),
  product: Object.freeze({
    title: 'Ürün — Neryth bakım akışları',
    description: 'İş emirlerinden raporlamaya uzanan temel bakım akışlarını ve sektöre bağlı modülleri tek ürün görünümünde inceleyin.',
    eyebrow: 'Ürün',
    heading: 'Bakım operasyonunun temel akışları, tek platformda.',
    intro: 'İş emirleri, planlı bakım, kontrol listeleri, stok, kılavuzlar ve raporlar ortak bir kayıt düzeninde çalışır.',
  }),
  solutions: Object.freeze({
    title: 'Çözümler — Neryth sektör ön ayarları',
    description: 'Neryth’in 11 sektör için tesis bazında sunduğu terminoloji ve başlangıç bağlamlarını inceleyin.',
    eyebrow: 'Çözümler · 11 sektör',
    heading: 'Her tesis için sektörüne uygun bir başlangıç.',
    intro: 'Sektör ön ayarı, tesisin kullandığı terminoloji ve ilgili çalışma bağlamı için başlangıç sağlar; temel kayıt disiplini aynı kalır.',
  }),
  pricing: Object.freeze({
    title: 'Fiyatlandırma — Neryth özel beta',
    description: 'Özel beta kapsamı; tesis sayısı, operasyon kapsamı ve devreye alma ihtiyaçları birlikte değerlendirilerek fiyatlandırılır.',
    eyebrow: 'Fiyatlandırma',
    heading: 'Fiyatlandırma özel beta kapsamında belirleniyor.',
    intro: 'Özel beta fiyatlandırması tesis sayısı, operasyon kapsamı ve devreye alma ihtiyaçlarına göre vaka bazında belirlenir.',
  }),
  resources: Object.freeze({
    title: 'Kaynaklar — Neryth’i değerlendirin',
    description: 'Ürün özeti, sektör matrisi, özel beta fiyatlandırma durumu ve sık sorulan sorular için kısa bağlantılar.',
    eyebrow: 'Kaynaklar',
    heading: 'Neryth’i değerlendirmek için kısa ve net kaynaklar.',
    intro: 'Ürün kapsamını, sektör ön ayarlarını ve özel beta yaklaşımını mevcut sayfalardan inceleyin.',
  }),
  about: Object.freeze({
    title: 'Hakkımızda — Neryth kayıt disiplini',
    description: 'Neryth, bakım ekiplerinin tesis, rol ve sektör bağlamını koruyarak ortak bir kayıt düzeninde çalışmasına odaklanır.',
    eyebrow: 'Hakkımızda',
    heading: 'Bakım operasyonları için daha tutarlı bir kayıt düzeni.',
    intro: 'Neryth; sahadaki kayıt, planlama ve operasyon görünümünün aynı bağlamı paylaşması için tasarlanır.',
  }),
  contact: Object.freeze({
    title: 'İletişim — Neryth özel beta',
    description: 'Tesisinizden bir bakım senaryosunu paylaşın; Neryth’i yaklaşık 20 dakikalık ürün turu hedefiyle değerlendirelim.',
    eyebrow: 'İletişim',
    heading: 'Neryth’i kendi tesis senaryonuzla inceleyin.',
    intro: 'Sektörünüzü, tesis sayınızı ve ele almak istediğiniz bakım senaryosunu e-posta taslağıyla paylaşın.',
  }),
});

const trUniversalCapabilities = Object.freeze([
  Object.freeze({ id: 'WORK_ORDERS', label: 'İş emirleri' }),
  Object.freeze({ id: 'CHECKLIST', label: 'Kontrol listeleri' }),
  Object.freeze({ id: 'INVENTORY', label: 'Stok' }),
  Object.freeze({ id: 'MANUALS', label: 'Kılavuzlar' }),
]);

const trSectorModuleLabels = Object.freeze({
  FLEET: 'Filo',
  CERTIFICATES: 'Sertifikalar',
  SURVEYS: 'Sörveyler',
  COMPLIANCE: 'Uyum',
});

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
  default: trSector({ name: 'Genel', proofLine: 'Genel tesis, varlık ve iş emri terminolojisi için başlangıç bağlamı.', terms: ['Tesis', 'Varlık', 'İş emri'], href: '/tr/cozumler/#sector-default' }),
  maritime: trSector({ name: 'Denizcilik', proofLine: 'Gemi, ekipman, iş ve mürettebat terminolojisini kullanan tesis bağlamı.', terms: ['Gemi', 'İş', 'Mürettebat'], moduleIds: ['FLEET', 'CERTIFICATES', 'SURVEYS', 'COMPLIANCE'], href: '/tr/cozumler/#sector-maritime' }),
  aviation: trSector({ name: 'Havacılık', proofLine: 'Hava aracı, komponent, görev ve mekanik terminolojisini kullanan tesis bağlamı.', terms: ['Hava aracı', 'Görev', 'Mekanik'], moduleIds: ['FLEET', 'CERTIFICATES', 'COMPLIANCE'], href: '/tr/cozumler/#sector-aviation' }),
  manufacturing: trSector({ name: 'Üretim', proofLine: 'Fabrika, üretim hattı ve makine terminolojisini kullanan tesis bağlamı.', terms: ['Fabrika', 'Üretim hattı', 'Makine'], href: '/tr/cozumler/#sector-manufacturing' }),
  facility: trSector({ name: 'Tesis Yönetimi', proofLine: 'Mülk, bölge, varlık ve iş emri terminolojisini kullanan tesis bağlamı.', terms: ['Mülk', 'Bölge', 'Varlık'], href: '/tr/cozumler/#sector-facility' }),
  transportation: trSector({ name: 'Ulaşım', proofLine: 'Araç, sistem, servis emri ve mekanik terminolojisini kullanan tesis bağlamı.', terms: ['Araç', 'Servis emri', 'Mekanik'], moduleIds: ['FLEET'], href: '/tr/cozumler/#sector-transportation' }),
  energy: trSector({ name: 'Enerji', proofLine: 'İstasyon, ünite, ekipman ve saha mühendisi terminolojisini kullanan tesis bağlamı.', terms: ['İstasyon', 'Ünite', 'Saha mühendisi'], moduleIds: ['CERTIFICATES', 'COMPLIANCE'], href: '/tr/cozumler/#sector-energy' }),
  telecommunications: trSector({ name: 'Telekomünikasyon', proofLine: 'Saha, ağ, ekipman ve saha teknisyeni terminolojisini kullanan tesis bağlamı.', terms: ['Saha', 'Ağ', 'Saha teknisyeni'], href: '/tr/cozumler/#sector-telecommunications' }),
  agriculture: trSector({ name: 'Tarım', proofLine: 'Çiftlik, bölüm, ekipman ve operatör terminolojisini kullanan tesis bağlamı.', terms: ['Çiftlik', 'Bölüm', 'Operatör'], href: '/tr/cozumler/#sector-agriculture' }),
  construction: trSector({ name: 'İnşaat', proofLine: 'Proje sahası, bölge, ekipman ve operatör terminolojisini kullanan tesis bağlamı.', terms: ['Proje sahası', 'Bölge', 'Operatör'], href: '/tr/cozumler/#sector-construction' }),
  water: trSector({ name: 'Su ve Atık Su', proofLine: 'Tesis, proses, ekipman ve operatör terminolojisini kullanan tesis bağlamı.', terms: ['Tesis', 'Proses', 'Operatör'], moduleIds: ['CERTIFICATES', 'COMPLIANCE'], href: '/tr/cozumler/#sector-water' }),
});

const trProduct = Object.freeze({
  kicker: 'Ürün kapsamı',
  lead: 'Bakım kaydını oluşturan sekiz yetenek grubu.',
  syntheticLabel: 'Sentetik demo verisi',
  proofStrip: Object.freeze(['11 sektör', '6 rol', '10 aktif arayüz dili', 'Özel beta']),
  modules: Object.freeze([
    Object.freeze({ name: 'İş emirleri & SLA', title: 'Durum ve SLA hedefi aynı kayıtta.', body: 'Açılış, öncelik, sorumlu, durum ve SLA hedefi iş emrinde izlenir; bildirimler ilgili değişiklikleri ekibe taşır. Teknisyen önerileri tamamlanmış iş geçmişine dayanabilir; atama kullanıcı kontrolündedir.' }),
    Object.freeze({ name: 'Planlı bakım', title: 'Plan ve gerçekleşen iş birbirine bağlı.', body: 'Zaman, çalışma saati veya elle girilen sayaç değerleri bakım planını destekler; fiziksel ölçümler kullanıcılar tarafından kaydedilir.' }),
    Object.freeze({ name: 'Kontrol listeleri', title: 'Saha girdileri ortak bir yapıda.', body: 'Metin, sayı, evet-hayır, açılır seçim, fotoğraf ve imza alanları bakım kaydında birlikte kullanılabilir.' }),
    Object.freeze({ name: 'Stok & BOM', title: 'Parça kullanımı varlık bağlamını korur.', body: 'Stok kayıtları, varlık parça listeleri ve iş emri üzerindeki parça hareketleri aynı operasyon bağlamında izlenir.' }),
    Object.freeze({ name: 'Kılavuzlar & AI destekli arama', title: 'İlgili kaynak bağlamı yanıtla birlikte görünür.', body: 'Arama, tesis kapsamındaki kılavuz ve belge pasajlarını kullanabilir; ilgili kaynak bağlamı kullanıcıya gösterilebilir.' }),
    Object.freeze({ name: 'Raporlar & dışa aktarma', title: 'Operasyon verisi değerlendirilebilir çıktılara dönüşür.', body: 'Analitik ve raporlama görünümü, uygun veriler için PDF, CSV ve JSON çıktıları sunar.' }),
    Object.freeze({ name: 'Mobil saha araçları', title: 'Saha akışları duyarlı web arayüzünde.', body: 'Duyarlı web deneyimi; QR ile kayda gitme, fotoğraf çekme ve fotoğraf yükleme adımlarını destekler.' }),
    Object.freeze({ name: 'Sektöre bağlı modüller', title: 'İlgili yetenekler tesis sektörüne göre açılır.', body: 'Sektöre bağlı olarak filo, sertifika ve uyum kayıtları ile uygun alanlarda survey akışları kullanılabilir. Mevcut sertifika uyarı eşiği 30 gündür.' }),
  ]),
  proofTitle: 'Dört ürün akışı, kullanıcı kontrolünde.',
  proofLead: 'Aşağıdaki örneklerin tamamı sentetik demo verisidir.',
  proofTabs: Object.freeze([
    Object.freeze({ id: 'work-orders', label: 'İş emirleri', title: 'WO-DEMO-2041', body: 'Öncelik, durum, sorumlu ve SLA hedefi aynı sentetik iş emri kaydında gösterilir.' }),
    Object.freeze({ id: 'manual-assistant', label: 'Kılavuz asistanı', title: 'MAN-DEMO-001', body: 'Tesis kapsamındaki sentetik pasaj ve ilgili kaynak bağlamı birlikte gösterilir.' }),
    Object.freeze({ id: 'checklist', label: 'Kontrol listesi', title: 'CHK-DEMO-118', body: 'Metin, sayı, evet-hayır, seçim, fotoğraf ve imza alanları sentetik örnekte yer alır.' }),
    Object.freeze({ id: 'reports', label: 'Raporlar', title: 'RPT-DEMO-032', body: 'Sentetik bakım verisinin PDF, CSV ve JSON çıktı seçenekleri gösterilir.' }),
  ]),
  ctaTitle: 'Tesis senaryonuzu birlikte değerlendirelim.',
  ctaBody: 'Özel beta ürün turu için sektörünüzü, tesis sayınızı ve bakım senaryonuzu e-postayla paylaşın.',
});

const trPricing = Object.freeze({
  badge: 'Özel beta',
  scopeNote: 'Herkese açık bir fiyat tablosu bulunmuyor.',
  factorsKicker: 'Değerlendirme çerçevesi',
  factorsTitle: 'Kapsam üç temel girdiye göre ele alınır.',
  factorsLead: 'Her değerlendirme mevcut özel beta kapsamı içinde vaka bazında yapılır.',
  factors: Object.freeze([
    Object.freeze({ title: 'Tesis sayısı', body: 'Değerlendirmeye dahil edilecek tesislerin sayısı ve yapısı.' }),
    Object.freeze({ title: 'Operasyon kapsamı', body: 'Ele alınacak bakım akışları ve sektöre bağlı ihtiyaçlar.' }),
    Object.freeze({ title: 'Devreye alma ihtiyaçları', body: 'Başlangıç verisi, kullanıcı rolleri ve uygulama sırası.' }),
  ]),
  ctaKicker: 'Özel beta',
  ctaTitle: 'Tesis bağlamınızı paylaşın.',
  ctaBody: 'Kapsamı birlikte değerlendirmek için kısa bir e-posta taslağı oluşturun.',
  ctaLabel: 'E-posta oluştur',
});

const trResources = Object.freeze({
  introNote: 'Bu sayfadaki bağlantılar yalnızca mevcut yerel ürün içeriğine gider.',
  routesKicker: 'Değerlendirme yolları',
  routesTitle: 'Temel kapsamı üç kısa durakta inceleyin.',
  routesLead: 'Ürün yetenekleri, sektör ön ayarları ve özel beta fiyatlandırma durumu.',
  routeLinks: Object.freeze([
    Object.freeze({ route: 'product', label: 'Ürün özeti' }),
    Object.freeze({ route: 'solutions', label: 'Sektör matrisi' }),
    Object.freeze({ route: 'pricing', label: 'Özel beta fiyatlandırma durumu' }),
  ]),
  faqKicker: 'Sık sorulan sorular',
  faqTitle: 'Değerlendirme öncesi net noktalar.',
  faqs: Object.freeze([
    Object.freeze({ title: 'Özel beta ne anlama geliyor?', body: 'Ürün kapsamı ve devreye alma yaklaşımı her tesis senaryosu için birlikte değerlendirilir.' }),
    Object.freeze({ title: 'Ürün kapsamını nereden inceleyebilirim?', body: 'Ürün sayfası sekiz yetenek grubunu ve dört sentetik örnek akışı gösterir.' }),
    Object.freeze({ title: 'Sektör ön ayarı nasıl uygulanır?', body: 'Ön ayar şirket yerine tesis bazında seçilir ve terminoloji için başlangıç bağlamı sağlar.' }),
    Object.freeze({ title: 'Fiyat nasıl belirlenir?', body: 'Tesis sayısı, operasyon kapsamı ve devreye alma ihtiyaçları özel beta içinde vaka bazında ele alınır.' }),
  ]),
});

const trAbout = Object.freeze({
  quoteLabel: 'Ürün yaklaşımı',
  quote: 'Bakım kaydı, sahadan rapora kadar aynı tesis bağlamını korumalı.',
  quoteCaption: 'Neryth ürün ilkesi',
  principlesKicker: 'Üç ürün ilkesi',
  principlesTitle: 'Tutarlı kayıt düzeninin dayanakları.',
  principlesLead: 'Ürün kararları tesis bağlamını, rol sınırlarını ve sahada uygulanabilirliği korumaya odaklanır.',
  principles: Object.freeze([
    Object.freeze({ title: 'Tesis bağlamı', body: 'Sektör ön ayarı ve ilgili terminoloji şirket geneline değil, her tesise uygulanır.' }),
    Object.freeze({ title: 'Rol sınırları', body: 'Kullanıcıların gördüğü ve değiştirebildiği alanlar görev kapsamına göre ayrılır.' }),
    Object.freeze({ title: 'Sahadan başlayan kayıt', body: 'Elle girilen ölçüm, fotoğraf ve imza bakım kaydının parçası olarak korunur.' }),
  ]),
  ctaKicker: 'Ürünü değerlendirin',
  ctaTitle: 'Kendi tesis senaryonuzla başlayın.',
  ctaBody: 'Yaklaşık 20 dakikalık ürün turu hedefiyle tek bir bakım senaryosunu birlikte inceleyelim.',
  ctaLabel: 'E-posta oluştur',
});

const trContact = Object.freeze({
  primaryCta: 'E-posta oluştur',
  draftKicker: 'E-posta taslağı',
  draftTitle: 'Üç kısa bilgi yeterli.',
  draftBody: 'Bağlantı, kendi e-posta uygulamanızda düzenleyebileceğiniz bir taslak açar.',
  prompts: Object.freeze(['Sektör', 'Tesis sayısı', 'Ele alınacak bakım senaryosu']),
  note: 'Ürün turu için yaklaşık 20 dakika hedeflenir; kapsam tesis senaryosuna göre değişebilir.',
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
      eyebrow: '11 sektör · 6 rol · Özel beta',
      title: 'Bakım operasyonu, tesisinizin sektörüne göre şekillenir.',
      body: 'İş emirleri, planlı bakım, stok, kılavuzlar ve raporlar aynı çalışma alanında; görünüm ve yetkiler tesisin sektör ön ayarına göre düzenlenir.',
      primary: 'Özel beta demosu talep et',
      secondary: 'Ürünü incele',
    }),
    field: Object.freeze({ title: 'Değer, bakım kaydının bağlamında görünür.', items: ['Sektöre göre kurulum', 'İzlenebilir kayıt', 'Mobil, QR ve fotoğraf desteği'] }),
    sectors: Object.freeze({ title: '11 sektör, tesis bazlı ön ayarlar.', atlasTitle: '11 sektörün tesis bağlamları.', featured: ['Denizcilik', 'Havacılık', 'Üretim', 'Enerji', 'Su ve Atık Su'] }),
    workOrder: Object.freeze({ title: 'Tek iş emri, aynı kayıt zinciri.', states: ['İş emri açıldı', 'SLA hedefi görünür', 'Kontrol listesi alanları tamamlandı', 'Fotoğraf kayda eklendi', 'Rapor çıktısı oluşturuldu'] }),
    ai: Object.freeze({ title: 'Kılavuz ve belge bağlamı görünür.', citation: 'MAN-DEMO-001 · Sentetik kaynak bağlamı' }),
    trust: Object.freeze({ title: 'Tesis ve rol izinleri görünür.', items: ['Şirket', 'Tesis', 'Rol'] }),
    proof: Object.freeze({ title: 'Özel beta, vaka bazında değerlendirme.', body: 'Tesis sayısı, operasyon kapsamı ve devreye alma ihtiyaçları birlikte ele alınır.', items: Object.freeze(['11 sektör', '6 rol', '10 aktif arayüz dili', 'Özel beta']) }),
    closing: Object.freeze({ title: 'Tesis senaryonuzu yaklaşık 20 dakikalık ürün turunda konuşalım.', primary: 'E-posta oluştur', secondary: 'Ürünü incele' }),
  }),
  nav: Object.freeze({ product: 'Ürün', sectors: 'Çözümler', security: 'Yetki sınırı', pricing: 'Fiyatlandırma', resources: 'Kaynaklar', about: 'Hakkımızda', login: 'Giriş', demo: 'Demo talep et', menu: 'Menüyü aç', close: 'Menüyü kapat', navigationLabel: 'Ana navigasyon', drawerLabel: 'Mobil navigasyon', languageLabel: 'Dil seçimi' }),
  footer: Object.freeze({ statement: 'Tesis bazlı sektör ön ayarlarıyla bakım operasyonu. Özel beta.', emailLabel: 'Ekibe e-posta gönderin', email: 'sales@neryth.com', copyright: 'Neryth · 2026', note: 'Ürün kapsamı tesis senaryosuyla birlikte değerlendirilir.' }),
  actions: Object.freeze({ learnMore: 'Ürünü incele', contact: 'E-posta oluştur', appLogin: 'Neryth’e giriş yap' }),
  pages: trPages,
});
