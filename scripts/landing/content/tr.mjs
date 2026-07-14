const trPages = Object.freeze({
  home: Object.freeze({
    title: 'Neryth, On bir sektör için bakım operasyonu',
    description: 'İş emirleri, planlı bakım ve saha kayıtları tek platformda. On bir sektör ön ayarı; modüller ve göstergeler sektörünüzün terminolojisiyle. İstanbul, özel beta 2026.',
    eyebrow: 'Bakım operasyonları',
    heading: 'Bakımın dili sektörden sektöre değişir. Platform da öyle.',
    intro: 'İş emirleri, planlı bakım ve saha kayıtları tek akışta. Modüller, alanlar ve göstergeler sektörünüzün gerçek terminolojisiyle gelir; çevrilmiş bir arayüz değil.',
  }),
  product: Object.freeze({
    title: 'Ürün — Neryth, Sekiz modül, tek disiplin',
    description: 'İş emirleri, planlı bakım, kontrol listeleri, parça & BOM, AI asistan, raporlama, mobil saha uygulaması ve uyumluluk — sekiz modül, on bir sektör ön ayarı.',
    eyebrow: 'Ürün',
    heading: 'Sekiz modül, tek disiplin.',
    intro: 'İş emirleri, planlı bakım, kontrol listeleri, parça yönetimi, AI asistan, raporlama, mobil saha uygulaması ve uyumluluk. Her modül, seçtiğiniz sektörün ön ayarıyla açılır.',
  }),
  solutions: Object.freeze({
    title: 'Çözümler — Neryth, On bir sektör, kendi diliyle',
    description: 'On bir sektör ön ayarı; modül adları, form alanları, gösterge tanımları ve rol adları sektörünüzün gerçek terminolojisiyle.',
    eyebrow: 'Çözümler, 11 sektör',
    heading: 'Sektörünüzün diliyle.',
    intro: 'Modül adları, form alanları, gösterge tanımları ve rol adları seçtiğiniz sektöre göre değişir. Ekibinizin zaten kullandığı terminoloji — çevrilmiş bir arayüz değil.',
  }),
  pricing: Object.freeze({
    title: 'Fiyatlandırma — Neryth, Yakında',
    description: 'Özel beta süresince fiyatlandırma soruları doğrudan kurucu ekibe gider. Genel kullanılabilirlikte şeffaf, tesis bazlı kademeler bu sayfada olacak.',
    eyebrow: 'Fiyatlandırma',
    heading: 'Şeffaf fiyatlandırma. Yakında.',
    intro: 'Özel beta süresince fiyat soruları doğrudan kurucu ekibe gider. Genel kullanılabilirlikte tesis bazlı kademeler bu sayfada, açık bir tablo olarak yayınlanacak.',
  }),
  resources: Object.freeze({
    title: 'Kaynaklar — Neryth, Bakım operasyonu kütüphanesi',
    description: 'Belgeler, sektör yazıları, SSS ve aylık bülten — aşama aşama yayında. Şimdilik en çok sorulan sorular ve sıradaki başlıklar burada.',
    eyebrow: 'Kaynaklar',
    heading: 'Bakım operasyonu kütüphanesi — aşama aşama.',
    intro: 'Belgeler, sektör yazıları, SSS, aylık bülten ve yol haritası. Şimdilik en çok sorulan sorular ve sıradaki başlıklar aşağıda.',
  }),
  about: Object.freeze({
    title: 'Hakkımızda — Neryth, İki kurucu, tek ürün',
    description: 'Neryth, tablo-mesaj döngüsünü geride bırakmak isteyen bakım ekipleri için. Sahadaki teknisyen ve masadaki yönetici aynı yerde çalışır.',
    eyebrow: 'Hikâye',
    heading: 'İki kurucu. Tek ürün.',
    intro: 'Neryth, tablo-mesaj döngüsünü geride bırakmaya hazır ekipler için. Sahadaki teknisyen ve masadaki yönetici, sonunda aynı yerde çalışır.',
  }),
  contact: Object.freeze({
    title: 'İletişim — Neryth, Canlı panelde yirmi dakika',
    description: 'Sunum yok, satış konuşması yok. Kendi tesisinizin Neryth içinde nasıl çalışacağını gerçek ekranlarda gösterelim; bir iş günü içinde dönüş yaparız.',
    eyebrow: 'Konuşalım',
    heading: 'Sunum yok. Canlı panelde yirmi dakika.',
    intro: 'Satış konuşması da yok. Kendi tesisinizin Neryth içinde nasıl çalışacağını gerçek ekranlarda gösterir, bir iş günü içinde dönüş yaparız.',
  }),
});

const trSectorAtlas = Object.freeze({
  default: Object.freeze({ name: 'Genel', proofLine: 'On başlıktan hiçbiri tam uymuyorsa modülleri birleştirip kendi ön ayarınızı kurarsınız — iş emirleri, planlı bakım, parça ve sertifikalar, sizin düzeninizde.', terms: ['Kendi ön ayarınız', 'İş emirleri', 'Planlı bakım'], imageKey: null, href: '/tr/cozumler/#sector-default' }),
  maritime: Object.freeze({ name: 'Denizcilik', proofLine: 'Klas ve bayrak sertifikaları, kuru havuz takvimi, personel rotasyonu ve makine çalışma saatleri tek panelde. Liman bekleme süresi, iş emrine bağlı raporda görünür.', terms: ['Klas', 'Bayrak', 'Kuru havuz'], imageKey: null, href: '/tr/cozumler/#sector-maritime' }),
  aviation: Object.freeze({ name: 'Havacılık', proofLine: 'Part-145 form yönetimi, hangar slot planı, uçuş öncesi kontrol zaman çizelgesi ve B1/B2 lisans takibi. Yedek parça sevki iş emrine bağlıdır.', terms: ['Part-145', 'Hangar', 'B1 / B2'], imageKey: null, href: '/tr/cozumler/#sector-aviation' }),
  manufacturing: Object.freeze({ name: 'Üretim', proofLine: 'OEE göstergesi, vardiya devri kontrolü ve hat bazında performans görünümü. Kalite kontrol kayıtları iş emrinin içinde tutulur.', terms: ['OEE', 'Vardiya', 'Hat'], imageKey: null, href: '/tr/cozumler/#sector-manufacturing' }),
  facility: Object.freeze({ name: 'Tesis', proofLine: 'HVAC arıza takibi, asansör periyodik muayenesi, kat doluluk verisi ve yangın sistemi denetim takvimi — hepsi bir arada.', terms: ['HVAC', 'Asansör', 'Yangın'], imageKey: null, href: '/tr/cozumler/#sector-facility' }),
  transportation: Object.freeze({ name: 'Lojistik', proofLine: 'Filo periyodik bakım planı, soğuk zincir sıcaklık kaydı, araç izin geçerliliği ve sürücü vardiyaları — tek yerde, tek kayıtta.', terms: ['Filo', 'Soğuk zincir', 'İzinler'], imageKey: null, href: '/tr/cozumler/#sector-transportation' }),
  energy: Object.freeze({ name: 'Enerji', proofLine: 'Periyodik trafo testleri, LOTO prosedürü, şebeke arıza kayıtları ve güneş/rüzgâr sayaç günlükleri — denetime hazır, telemetri kurulumu gerekmeden.', terms: ['Trafo', 'LOTO', 'Şebeke'], imageKey: null, href: '/tr/cozumler/#sector-energy' }),
  telecommunications: Object.freeze({ name: 'Telekom', proofLine: 'BTS sahaları için kesinti takibi, ekip yönlendirme, akü grubu muayene kayıtları ve anten sertifika takibi — teknisyen panelinde.', terms: ['BTS', 'Saha', 'Akü'], imageKey: null, href: '/tr/cozumler/#sector-telecommunications' }),
  agriculture: Object.freeze({ name: 'Tarım', proofLine: 'Sera iklim kontrolü, sulama programı, traktör çalışma saatleri ve hasat raporu — sezon takviminin üzerinde.', terms: ['Sera', 'Sulama', 'Traktör'], imageKey: null, href: '/tr/cozumler/#sector-agriculture' }),
  construction: Object.freeze({ name: 'İnşaat', proofLine: 'Periyodik vinç muayenesi, İSG kontrolleri ve olay kaydı, şantiye ekipman envanteri ve ekipman maliyet raporu — hepsi imzalı.', terms: ['Vinç', 'İSG', 'Olay kaydı'], imageKey: null, href: '/tr/cozumler/#sector-construction' }),
  water: Object.freeze({ name: 'Su & Atık', proofLine: 'Pompa performansı, numune zinciri, debi raporu ve mevzuat uyum takvimi — laboratuvardan sahaya.', terms: ['Pompa', 'Numune', 'Debi'], imageKey: null, href: '/tr/cozumler/#sector-water' }),
});

const trProduct = Object.freeze({
  kicker: 'Modüller',
  lead: 'Çalışan bir bakım operasyonunun parçaları.',
  syntheticLabel: 'SENTETİK / DEMO',
  domain: 'app.neryth.com',
  modules: Object.freeze([
    Object.freeze({ name: 'İş emirleri', title: 'Açılıştan kapanışa, tek satırda.', body: 'Taslak → açık → devam ediyor → tamamlandı. Her iş emri durumunu, sertifikalarını, kontrol listesini ve parça çekişini birlikte taşır.' }),
    Object.freeze({ name: 'Planlı bakım', title: 'Vakti gelen bakım, iş emrini kendisi açar.', body: 'Zaman, çalışma saati ve sayaç tetikleri tek takvimde. Gecikenler kırmızı, yaklaşanlar amber — planın durumu tek bakışta.' }),
    Object.freeze({ name: 'Kontrol listeleri', title: 'Sahada doldurulur, arşivde belge olur.', body: 'Sürükle-bırak alanlar, koşullu adımlar, zorunlu fotoğraf ve imza. Teknisyenin telefonda bitirdiği akış, yöneticinin masasına PDF olarak düşer.' }),
    Object.freeze({ name: 'Parça & BOM', title: 'Parça, iş emrinden düşülür.', body: 'Her ekipmanın BOM\'u bağlı, her stok seviyesi güncel. Eşik altına düşenler amber, sıfırlananlar kırmızı; satın alma tetiği yöneticinin kuyruğuna gider.' }),
    Object.freeze({ name: 'AI asistan', title: 'Yanıtı kendi kılavuzlarınızda bulur, kaynağını gösterir.', body: '“Hangi tork?” sorusu tek mesajda yanıtlanır. Asistan sizin verinize bağlıdır ve her yanıt bir sayfa numarasına işaret eder.' }),
    Object.freeze({ name: 'Raporlama', title: 'MTBF, MTTR, OEE — sektörünüzün diliyle.', body: 'Aylık özet PDF, ham veri CSV. Denetçinin sorduğu neyse üç tık uzakta.' }),
    Object.freeze({ name: 'Mobil & saha', title: 'Teknisyenin günü, tek ekranda.', body: 'Bugünün görevleri, QR tarama, fotoğraf, imza ve çevrimdışı kayıt. Sinyal dönünce arka planda kendiliğinden eşitlenir.' }),
    Object.freeze({ name: 'Uyumluluk', title: 'Sertifika takvimi: 60 günde amber, 30 günde kırmızı.', body: 'Klas, bayrak, SOLAS, MLC — hangisi geçerliyse geçerlilik takibi tek panelde.' }),
  ]),
  tourTitle: 'Bir iş emrinin yolculuğu, yedi adımda.',
  tourLead: 'WO-DEMO-2041 kodlu sentetik kayıt yedi modülden geçer.',
  ctaTitle: 'Sektörünüzün dili, yirmi dakikada.',
  ctaBody: 'Tesisinizden gerçek bir senaryo getirin; canlı panelde birlikte yürütelim. Sunum yok.',
});

const trPricing = Object.freeze({
  badge: 'Özel beta',
  scopeNote: 'Fiyat, kapsam ve kurulum soruları doğrudan kurucu ekibe gider.',
  scopeKicker: 'Fiyatlandırma yol haritası',
  scopeTitle: 'Bugünden açık tabloya, üç aşamada.',
  scopeLead: 'Özel betadan genel kullanıma ilerlerken fiyatlandırma bu sayfada açık bir tabloya dönüşecek.',
  scope: Object.freeze([
    Object.freeze({ title: 'Şimdi · Özel beta', body: 'Kurucularla konuşun. Fiyat, kapsam ve kurulum soruları doğrudan kurucu ekibe gider. Beta katılımcıları için koşullar birlikte belirlenir.' }),
    Object.freeze({ title: 'Sonra · Açık beta', body: 'Kendi kendine başlangıç. Kayıt ve kurulum kendi kendine; fiyat aralıkları bu sayfada ilan edilir.' }),
    Object.freeze({ title: 'Sonunda · Genel kullanım', body: 'Açık tablo. Tesis bazlı kademeler, modül seçenekleri ve kullanıcı sayıları — tamamı bu sayfada, açık bir tabloda.' }),
  ]),
  processKicker: 'Üç aşama',
  processTitle: 'Özel betadan açık tabloya.',
  steps: Object.freeze([
    'Birebir kurulum desteği ve beta koşulları yazılı.',
    'İlan edilmiş fiyat aralıkları ve deneme süresi.',
    'Tesis bazlı kademeler; gizli kalem yok.',
  ]),
  ctaKicker: 'Beta katılımı',
  ctaTitle: 'Beta koşullarını birlikte belirleyelim.',
  ctaBody: 'Tesisinizi ve ihtiyacınızı yazın; bir iş günü içinde dönüş yaparız.',
  ctaLabel: 'İletişime geç',
});

const trResources = Object.freeze({
  introNote: 'Belgeler, sektör yazıları, SSS, aylık bülten ve yol haritası aşama aşama yayınlanıyor.',
  pathKicker: 'Kütüphane yol haritası',
  pathTitle: 'Önce temeller, sonra sektör derinliği.',
  pathLead: 'İçeriği saha ekiplerinin sorduğu sırayla yayınlıyoruz: önce kurulum belgeleri, sonra sektör rehberleri, ardından düzenli bülten.',
  pathSteps: Object.freeze([
    Object.freeze({ route: 'product', label: 'Şimdi · Temel belgeler' }),
    Object.freeze({ route: 'solutions', label: 'Sırada · Sektör yazıları' }),
    Object.freeze({ route: 'contact', label: 'Sonra · Aylık bülten' }),
  ]),
  noteKicker: 'Ayda bir, kağıtsız',
  noteTitle: 'Aylık bakım operasyonu bülteni.',
  noteBody: 'Sektör pratikleri ve ürün güncellemeleri. Reklam yok, ayda bir.',
  noteCta: 'E-posta ile abone olun',
});

const trAbout = Object.freeze({
  quoteLabel: 'Neden var, nereye gidiyor',
  quote: 'Tek cümlede: aynı disiplin, on bir dil.',
  quoteCaption: 'Sahadan operasyona, tek panel.',
  principlesKicker: 'Üç değer, tek yön',
  principlesTitle: 'Her karar bu üç satırdan geçer.',
  principlesLead: 'Ürünü kullanıcının yerine geçerek tasarlıyoruz. Her mühendislik kararı ve her sektör çalışması sahadan başlıyor.',
  principles: Object.freeze([
    Object.freeze({ title: 'Önce saha', body: 'Bir özellik teknisyenin telefonunda işe yaramıyorsa, yöneticinin panelinde de yer almaz.' }),
    Object.freeze({ title: 'Sektör dili', body: 'Etiketleri biz uydurmayız; sektörün kullandığı terimi ekrana taşırız.' }),
    Object.freeze({ title: 'Elle giriş onurlu bir veridir', body: 'Sensör beklemeyiz. Teknisyenin girdiği okuma, fotoğraf ve imza güvenilir bir kayıttır.' }),
  ]),
  ctaKicker: 'Son söz',
  ctaTitle: 'Neryth’i görün.',
  ctaBody: 'Yirmi dakikanızı ayırın; kendi tesisinizin senaryosunu canlı panelde birlikte yürütelim.',
  ctaLabel: 'Demo talep et',
});

const trContact = Object.freeze({
  primaryCta: 'Demo talep et',
  agendaKicker: 'İki kanal, tek ekip',
  agendaTitle: 'Size uyan kanaldan ulaşın.',
  agendaLead: 'E-posta veya yirmi dakikalık bir slot isteğiyle başlayın; bir iş günü içinde dönüş yaparız.',
  agenda: Object.freeze([
    Object.freeze({ title: 'E-posta, en hızlı', body: 'hello@neryth.com · Bir iş günü içinde yanıt.' }),
    Object.freeze({ title: 'Takvim', body: '20 dakikalık slot iste. Pzt–Cum, 09:00–18:00, İstanbul.' }),
    Object.freeze({ title: 'Demo talep formu', body: 'Beş alan ve bir mesaj. E-posta uygulamanızda hazır bir taslak açılır.' }),
  ]),
  channelKicker: 'Demo talebi',
  channelTitle: 'Demo talep formu.',
  channelBody: 'Bilgiler yalnızca bu görüşme için kullanılır; mesaj, siz gönderdiğinizde bize ulaşır.',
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
      eyebrow: 'On bir sektör · Tek platform',
      title: 'Bakımın dili sektörden sektöre değişir. Platform da öyle.',
      body: 'İş emirleri, planlı bakım ve saha kayıtları tek akışta. Modüller, alanlar ve göstergeler sektörünüzün gerçek terminolojisiyle gelir; çevrilmiş bir arayüz değil.',
      primary: 'Demo talep et',
      secondary: 'Çözümleri gör',
    }),
    field: Object.freeze({
      title: 'Kanıt sahada doğar.',
      items: ['Fotoğraf', 'Sayaç', 'İmza'],
    }),
    sectors: Object.freeze({
      title: 'On bir ön ayar, her biri kendi diliyle.',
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
      title: 'Kendi senaryonuzla, canlı panelde görün.',
      primary: 'Demo talep et',
      secondary: 'Ürünü incele',
    }),
  }),
  nav: Object.freeze({
    product: 'Ürün',
    sectors: 'Çözümler',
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
    statement: 'On bir endüstriyel sektör için bakım operasyonu. İstanbul merkezli. Özel beta, 2026.',
    emailLabel: 'Ekiple konuşun',
    email: 'hello@neryth.com',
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
