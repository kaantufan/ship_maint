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

export const tr = Object.freeze({
  locale: 'tr',
  direction: 'ltr',
  languageName: 'Türkçe',
  alternateLanguageName: 'English',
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
