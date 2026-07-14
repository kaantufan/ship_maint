const trPages = Object.freeze({
  home: Object.freeze({
    title: 'Neryth — Bakımın dili değişir.',
    description: 'Neryth, bakım ekiplerinin sahadaki sinyali doğru kayda ve görünür bir iş akışına taşımasına yardımcı olan bakım operasyonları çalışma alanıdır.',
    eyebrow: 'Bakım operasyonları için yeni bir ritim',
    heading: 'Bakımın dili değişir.',
    intro: 'Sahadaki sinyali, ekiplerin anlayacağı net bir kayda dönüştürün. Neryth; işi, bağlamı ve sonraki adımı aynı çalışma alanında buluşturur.',
  }),
  product: Object.freeze({
    title: 'Ürün — Neryth',
    description: 'Bakım ekiplerinin kayıt, iş emri ve operasyon bağlamını tek bir akışta görmesine yardımcı olan Neryth ürün yaklaşımı.',
    eyebrow: 'Ürün yaklaşımı',
    heading: 'Kayıt, bağlam ve sonraki adım aynı yerde.',
    intro: 'Neryth, ekiplerin günlük bakım kararlarını daha anlaşılır ve izlenebilir bir akışta toplamak için tasarlanır.',
  }),
  sectors: Object.freeze({
    title: 'Sektörler — Neryth',
    description: 'Farklı bakım ortamlarının ortak dilini korurken sektör bağlamını görünür kılan Neryth çalışma alanı.',
    eyebrow: 'Sektörler',
    heading: 'Aynı disiplin, farklı saha dili.',
    intro: 'Maritimeden üretime, tesis yönetiminden enerjiye uzanan ekipler için bağlamı kaybetmeden esnek bir başlangıç noktası.',
  }),
  pricing: Object.freeze({
    title: 'Fiyatlandırma — Neryth',
    description: 'Neryth özel beta kapsamı ve ekiplerin doğru başlangıç planını değerlendirmesine yardımcı olacak fiyatlandırma yaklaşımı.',
    eyebrow: 'Fiyatlandırma',
    heading: 'İhtiyacınızı anlayarak başlayalım.',
    intro: 'Neryth şu anda seçili ekiplerle özel beta kapsamında ilerliyor. Kapsamı ve uygun başlangıç yolunu birlikte netleştirelim.',
  }),
  resources: Object.freeze({
    title: 'Kaynaklar — Neryth',
    description: 'Bakım operasyonlarını daha anlaşılır kılmak isteyen ekipler için Neryth kaynakları ve değerlendirme notları.',
    eyebrow: 'Kaynaklar',
    heading: 'Daha iyi bakım kararları için ortak not defteri.',
    intro: 'Saha kayıtlarını, ekip ritmini ve yönetim görünürlüğünü birlikte düşünmek için hazırlanan içerikler.',
  }),
  about: Object.freeze({
    title: 'Hakkımızda — Neryth',
    description: 'Neryth ekibinin bakım operasyonlarını daha anlaşılır, izlenebilir ve ekipler için daha sakin hâle getirme yaklaşımı.',
    eyebrow: 'Neryth hakkında',
    heading: 'Karmaşık operasyonları sadeleştirmek için buradayız.',
    intro: 'Neryth, bakım ekiplerinin emeğini görünür kılan ve kararları sahaya daha yakın tutan bir ürün fikrinden doğdu.',
  }),
  contact: Object.freeze({
    title: 'İletişim — Neryth',
    description: 'Neryth ekibiyle bakım operasyonunuzdaki ihtiyaçları konuşun ve doğru başlangıç yolunu birlikte değerlendirin.',
    eyebrow: 'İletişim',
    heading: 'Sahanızdaki ilk sinyali birlikte inceleyelim.',
    intro: 'Sorularınızı ve bağlamınızı sales@neryth.com adresine gönderin; ekibimiz size gerçekçi bir sonraki adımla döner.',
  }),
});

const trSectorAtlas = Object.freeze({
  default: Object.freeze({ name: 'Genel bakım', proofLine: 'Varlık, bakım planı ve iş emri kayıtlarını ortak bir bakım akışında tutar.', terms: ['Varlık', 'Planlı bakım', 'İş emri'], imageKey: null, href: '/cozumler.html#sector-default' }),
  maritime: Object.freeze({ name: 'Denizcilik', proofLine: 'Gemi, makine ve vardiya bağlamını bakım kaydında birlikte taşır.', terms: ['Gemi', 'Makine dairesi', 'Vardiya'], imageKey: null, href: '/cozumler.html#sector-maritime' }),
  aviation: Object.freeze({ name: 'Havacılık', proofLine: 'Havacılık bakımında kontrol ve kanıt adımlarını aynı kayıt zincirinde düzenler.', terms: ['Uçuşa elverişlilik', 'Kontrol listesi', 'Kanıt'], imageKey: null, href: '/cozumler.html#sector-aviation' }),
  manufacturing: Object.freeze({ name: 'Üretim', proofLine: 'Hat, ekipman ve duruş bağlamını iş emri önceliğinde bir araya getirir.', terms: ['Hat', 'Ekipman', 'Duruş'], imageKey: null, href: '/cozumler.html#sector-manufacturing' }),
  facility: Object.freeze({ name: 'Tesis yönetimi', proofLine: 'Bina, alan ve hizmet taleplerini ekiplerin takip edebileceği iş emirlerine bağlar.', terms: ['Bina', 'Alan', 'Hizmet talebi'], imageKey: null, href: '/cozumler.html#sector-facility' }),
  transportation: Object.freeze({ name: 'Ulaşım', proofLine: 'Araç, rota ve sayaç bağlamını saha kayıtlarıyla birlikte izler.', terms: ['Araç', 'Rota', 'Sayaç'], imageKey: null, href: '/cozumler.html#sector-transportation' }),
  energy: Object.freeze({ name: 'Enerji', proofLine: 'Saha ekipmanının ölçüm ve bakım adımlarını tesise bağlı kayıtlarla düzenler.', terms: ['Ekipman', 'Ölçüm', 'Tesis'], imageKey: null, href: '/cozumler.html#sector-energy' }),
  telecommunications: Object.freeze({ name: 'Telekomünikasyon', proofLine: 'Saha varlıkları ve müdahale adımlarını tesis ve ekip bağlamında toplar.', terms: ['Saha varlığı', 'Müdahale', 'Ekip'], imageKey: null, href: '/cozumler.html#sector-telecommunications' }),
  agriculture: Object.freeze({ name: 'Tarım', proofLine: 'Ekipman, parsel ve mevsimsel bakım işlerini ortak bir plan ve kayıt akışına alır.', terms: ['Ekipman', 'Parsel', 'Mevsimsel bakım'], imageKey: null, href: '/cozumler.html#sector-agriculture' }),
  construction: Object.freeze({ name: 'İnşaat', proofLine: 'Şantiye varlıkları ve saha kontrollerini sorumlu ekip adımlarıyla görünür kılar.', terms: ['Şantiye', 'Saha kontrolü', 'Sorumlu ekip'], imageKey: null, href: '/cozumler.html#sector-construction' }),
  water: Object.freeze({ name: 'Su ve atık su', proofLine: 'Pompa, hat ve tesis bakım kayıtlarını ölçüm ve iş emri bağlamıyla birleştirir.', terms: ['Pompa', 'Hat', 'Tesis'], imageKey: null, href: '/cozumler.html#sector-water' }),
});

const trProduct = Object.freeze({
  kicker: 'İki rol · Aynı kayıt zinciri',
  lead: 'Teknisyen sahadaki sinyali kanıta çevirir; yönetici aynı kaydı öncelik, atama ve rapor bağlamında izler.',
  syntheticLabel: 'SENTETİK / DEMO',
  domain: 'app.neryth.com',
  journeys: Object.freeze([
    Object.freeze({
      id: 'technician',
      role: 'Teknisyen',
      title: 'Sahadaki sinyali kayda çevirir.',
      steps: Object.freeze([
        Object.freeze({ id: 'receive', label: 'İşi al', detail: 'Önceliği ve tesis bağlamını görerek atanmış işi teslim alır.', signal: 'WO-DEMO-2041 · Yeni' }),
        Object.freeze({ id: 'inspect', label: 'İncele', detail: 'Checklist adımlarını ve mevcut bakım notunu aynı kayıtta açar.', signal: 'Kontrol listesi · 04 adım' }),
        Object.freeze({ id: 'record', label: 'Kanıtı kaydet', detail: 'Fotoğraf, sayaç ve imza gibi saha kanıtlarını kayda ekler.', signal: 'Kanıt · 03 ek' }),
        Object.freeze({ id: 'sync', label: 'Senkronla', detail: 'Bağlantı geri geldiğinde değişiklikleri kayıt zincirine aktarır.', signal: 'Senkron · Hazır' }),
      ]),
    }),
    Object.freeze({
      id: 'manager',
      role: 'Yönetici',
      title: 'Aynı kaydı karara bağlar.',
      steps: Object.freeze([
        Object.freeze({ id: 'prioritize', label: 'Önceliklendir', detail: 'Açık iş emirlerini tesis ve risk bağlamına göre sıralar.', signal: 'Kuyruk · 08 açık iş' }),
        Object.freeze({ id: 'assign', label: 'Ata', detail: 'Uygun rol ve tesise göre işi doğru ekip üyesine yönlendirir.', signal: 'Atama · Teknik ekip' }),
        Object.freeze({ id: 'verify', label: 'Doğrula', detail: 'Saha kanıtını ve tamamlanan checklist adımlarını gözden geçirir.', signal: 'İnceleme · Kanıt var' }),
        Object.freeze({ id: 'report', label: 'Raporla', detail: 'Kapanış kanıtını operasyon görünürlüğü için rapora taşır.', signal: 'Rapor · Hazır' }),
      ]),
    }),
  ]),
});

const trPricing = Object.freeze({
  badge: 'Özel beta',
  scopeNote: 'Kapsam ve fiyat, tesis sayısı ile rollout ihtiyacına göre demo sonrası yazılı paylaşılır.',
  scopeKicker: 'Açık çerçeve',
  scopeTitle: 'Tek bir rakamdan önce doğru başlangıç.',
  scopeLead: 'Neryth’i, gerçek bakım ritminizi görmeden hazır paketlere bölmüyoruz. Önce hangi akışın değer üreteceğini birlikte tarif ediyoruz.',
  scope: Object.freeze([
    Object.freeze({ title: 'Tesis bağlamı', body: 'Tesis sayısı, sektör dili ve ekiplerin sorumluluk sınırı başlangıç kapsamının temelini oluşturur.' }),
    Object.freeze({ title: 'Operasyon akışı', body: 'İş emri, saha kanıtı ve raporlama ihtiyacını aynı senaryo üzerinden değerlendiririz.' }),
    Object.freeze({ title: 'Yazılı teklif', body: 'Görüşme sonunda kapsam, veri ihtiyacı ve uygun başlangıç yolu size yazılı olarak iletilir.' }),
  ]),
  processKicker: 'Demo sonrası',
  processTitle: 'Karar için üç net çıktı.',
  steps: Object.freeze([
    'Tesis sayısı, rol dağılımı ve mevcut bakım ritmi netleşir.',
    'En kritik senaryo için veri ve entegrasyon sınırı yazılı hâle gelir.',
    'Başlangıç kapsamı ve fiyat, görüşme sonrası size yazılı iletilir.',
  ]),
  ctaKicker: 'Özel beta',
  ctaTitle: 'Kapsamı birlikte ölçelim.',
  ctaBody: '20 dakikalık görüşme, fiyat vermeden önce doğru soruları sormak için var.',
  ctaLabel: 'Demo planla',
});

const trResources = Object.freeze({
  introNote: 'Açık bir kütüphane yerine, değerlendirmeyi gerçek bir bakım senaryosu üzerinden ilerletiyoruz. Aşağıdaki rota, ürünü kendi bağlamınızla incelemek için hazırlandı.',
  pathKicker: 'Değerlendirme rotası',
  pathTitle: 'Ürünü üç kısa durakta okuyun.',
  pathLead: 'Önce kayıt zincirini, sonra sektör dilini, ardından başlangıç kapsamını görün. Her durak gerçek bir yerel sayfaya açılır.',
  pathSteps: Object.freeze([
    Object.freeze({ route: 'product', label: 'Ürün akışını incele' }),
    Object.freeze({ route: 'sectors', label: 'Sektör atlasına bak' }),
    Object.freeze({ route: 'pricing', label: 'Özel beta kapsamını gör' }),
  ]),
  noteKicker: 'Birlikte değerlendirelim',
  noteTitle: 'Sorunuzun cevabı, operasyonunuzun bağlamında.',
  noteBody: 'Hazır bir PDF veya boş bir içerik kartı göndermek yerine, en acil bakım senaryonuzu konuşup hangi verinin gerekli olduğunu birlikte netleştiriyoruz.',
  noteCta: 'Ekiple konuşun',
});

const trAbout = Object.freeze({
  quoteLabel: 'Neryth çalışma yaklaşımı',
  quote: 'İyi bir bakım kaydı, sahadaki emeği yöneticinin kararına kadar bozmadan taşır.',
  quoteCaption: 'Neryth’in ürün fikrini yönlendiren ölçü',
  principlesKicker: 'Nasıl çalışıyoruz',
  principlesTitle: 'Sadeleştirirken sınırları koruruz.',
  principlesLead: 'Neryth bir vitrin iddiasından önce, bakım ekiplerinin her gün taşıdığı bağlamı ciddiye alan bir çalışma yaklaşımıdır.',
  principles: Object.freeze([
    Object.freeze({ title: 'Sahadan başlarız', body: 'İlk sorumuz, ekiplerin gerçekten hangi sinyali kaydettiği ve kaydın nerede koptuğudur.' }),
    Object.freeze({ title: 'Kayıt zincirini koruruz', body: 'İş emri, kanıt ve kapanış birbirinden ayrılmadığında karar daha anlaşılır olur.' }),
    Object.freeze({ title: 'Ölçülebilir konuşuruz', body: 'Her başlangıçta kapsamı, veri ihtiyacını ve başarı ölçüsünü yazılı hâle getiririz.' }),
  ]),
  ctaKicker: 'Yaklaşımı sahada görün',
  ctaTitle: 'Kendi bakım senaryonuzla başlayın.',
  ctaBody: 'Neryth’in sizin operasyonunuz için anlamlı olup olmadığını, birlikte baktığımız tek bir gerçekçi akış gösterebilir.',
  ctaLabel: 'Ekiple konuşun',
});

const trContact = Object.freeze({
  primaryCta: 'E-posta ile demo planla',
  agendaKicker: '20 dakika',
  agendaTitle: 'Görüşmede neyi netleştiriyoruz?',
  agendaLead: 'Bu bir satış formu veya otomatik kayıt akışı değil. Kısa bir e-posta ile bağlamınızı paylaşın; görüşmeyi aşağıdaki üç adımla hazırlayalım.',
  agenda: Object.freeze([
    Object.freeze({ title: 'Bağlamı dinle', body: 'Sektörünüzü, tesis sayınızı ve bugün en çok zaman alan bakım adımını öğreniriz.' }),
    Object.freeze({ title: 'Tek senaryo seç', body: 'Bir iş emrinin açılıştan kanıta ve kapanışa nasıl taşınacağını birlikte izleriz.' }),
    Object.freeze({ title: 'Sonraki adımı yaz', body: 'Kapsam, veri ihtiyacı ve uygun başlangıç yolu görüşme sonunda net bir not hâline gelir.' }),
  ]),
  channelKicker: 'Doğrudan kanal',
  channelTitle: 'E-posta ile başlayalım.',
  channelBody: 'Aşağıdaki bağlantı, sektörünüzü, tesis sayınızı ve en acil bakım senaryonuzu yazabileceğiniz hazır bir taslak açar.',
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
      eyebrow: '11 sektör · Tek kayıt zinciri',
      title: 'Bakımın dili değişir. Kayıt zinciri değişmez.',
      body: 'Neryth; iş emrini, saha kanıtını ve bakım kararını tesisinizin sektör diliyle aynı akışta tutar.',
      primary: 'Kendi senaryonla gör',
      secondary: '90 sn ürün turu',
    }),
    field: Object.freeze({
      title: 'Kanıt sahada doğar.',
      items: ['Fotoğraf', 'Sayaç', 'İmza'],
    }),
    sectors: Object.freeze({
      title: '11 sektör, tesisinizin dili.',
      featured: ['Denizcilik', 'Havacılık', 'Üretim', 'Enerji', 'Su ve Atık Su'],
    }),
    workOrder: Object.freeze({
      title: 'Tek iş emri. Baştan sona aynı kayıt.',
      states: ['Arıza açıldı', 'Doğru teknisyen atandı', 'Checklist sahada tamamlandı', 'Bağlantı gelince senkronlandı', 'Kapanış kanıtı rapora dönüştü'],
    }),
    ai: Object.freeze({
      title: 'Cevap değil; kaynaklı cevap.',
      citation: 'MAN-DEMO-001 · §6.3 · s.142',
    }),
    trust: Object.freeze({
      title: 'Sınırlar görünür.',
      items: ['Tenant', 'Facility', 'Role'],
    }),
    proof: Object.freeze({
      title: 'Özel beta, ölçülebilir senaryolar.',
      body: 'Demo boyunca tek bakım senaryosunu birlikte kurar; kapsamı, veri ihtiyacını ve başarı ölçüsünü görüşme sonunda yazılı netleştiririz.',
    }),
    closing: Object.freeze({
      title: 'Bakımın dili değişir. Kayıt tek yerde kalır.',
      primary: 'Kendi senaryonla gör',
      secondary: 'Ürünü incele',
    }),
  }),
  nav: Object.freeze({
    product: 'Ürün',
    sectors: 'Sektörler',
    security: 'Güven sınırı',
    pricing: 'Fiyatlandırma',
    resources: 'Kaynaklar',
    about: 'Hakkımızda',
    login: 'Giriş',
    demo: 'Demo planla',
    menu: 'Menüyü aç',
    close: 'Menüyü kapat',
    navigationLabel: 'Ana navigasyon',
    drawerLabel: 'Mobil navigasyon',
    languageLabel: 'Dil seçimi',
  }),
  footer: Object.freeze({
    statement: 'Bakımın dili değişir. Kayıt tek yerde kalır.',
    emailLabel: 'Ekiple konuşun',
    email: 'sales@neryth.com',
    copyright: 'Neryth · 2026',
    note: 'Ürün kapsamı ve uygun başlangıç yolu, ekibinizin gerçek operasyon bağlamıyla birlikte değerlendirilir.',
  }),
  actions: Object.freeze({
    learnMore: 'Yaklaşımı incele',
    contact: 'Ekiple konuşun',
    appLogin: 'Neryth’e giriş yap',
  }),
  pages: trPages,
});
