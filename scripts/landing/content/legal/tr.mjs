const approval = Object.freeze({
  owner: 'Kaan Tufan',
  reviewedBy: 'Kaan Tufan, Neryth işletmeni',
  approvedAt: '2026-08-23',
  effectiveDate: '2026-08-23',
  version: '2026.08.23',
  operator: Object.freeze({
    name: 'Kaan Tufan',
    tradingName: 'Neryth',
    country: 'Türkiye',
  }),
  contact: 'support.neryth@gmail.com',
});

function document(id, title, navLabel, description, evidence, sections) {
  return Object.freeze({
    id,
    locale: 'tr',
    title,
    navLabel,
    description,
    ...approval,
    evidence: Object.freeze(evidence),
    sections: Object.freeze(sections.map((section) => Object.freeze({
      ...section,
      body: Object.freeze(section.body),
    }))),
  });
}

export const TR_LEGAL_DOCUMENTS = Object.freeze([
  document(
    'privacy',
    'Gizlilik Bildirimi',
    'Gizlilik',
    'Neryth internet sitesi, değerlendirme, ürün ve destek kapsamındaki kişisel veri işleme açıklaması.',
    ['operator-approval-2026-08-23', 'registration-data-map-2026-08-23', 'security-boundary-review-2026-08-23'],
    [
      { heading: 'Sorumlu kişi', body: ['Neryth, Türkiye merkezli olarak Kaan Tufan tarafından işletilir. Bu bildirimde açıklanan kişisel verilerle ilgili soru ve talepler support.neryth@gmail.com adresine gönderilebilir.'] },
      { heading: 'İşlediğimiz veriler', body: ['Ad, iş e-posta adresi, kuruluş ve çalışma alanı bilgileri, hesap durumu, destek mesajları, ürün etkinliği, cihaz ve ağ güvenliği sinyalleri ile hizmetin işletilmesi için gereken kayıtları işleyebiliriz.', 'Parolalar okunabilir metin olarak saklanmaz. Ücretli ödeme akışı kapalı olduğu sürece Neryth ödeme bilgisi toplamaz.'] },
      { heading: 'İşleme amaçları', body: ['Verileri sözleşme öncesi talep edilen adımları yürütmek, değerlendirmeyi sağlamak ve korumak, hesapları yönetmek, destek sunmak, kötüye kullanımı önlemek, operasyon kayıtlarını tutmak, hukuka uymak ve ürün güvenilirliğini geliştirmek için kullanırız.', 'Pazarlama iletileri ayrı onay gerektirir ve hizmet etkilenmeden durdurulabilir.'] },
      { heading: 'Hizmet sağlayıcılar ve aktarımlar', body: ['Barındırma, güvenlik, e-posta gönderimi, korunan depolama, destek ve isteğe bağlı yardımcı özellikler için seçilmiş hizmet sağlayıcılar kullanırız. Yalnız görevleri için gereken veriyi alırlar ve yazılı yükümlülüklere tabidirler.', 'Veri ülkeniz dışında işlenebilir. Gerektiğinde uygun aktarım mekanizması kullanır ve ilgili korumaları değerlendiririz. Güncel sağlayıcı kaydı iletişim adresinden istenebilir.'] },
      { heading: 'Saklama', body: ['Hesap, güvenlik, destek ve operasyon kayıtları yalnız tanımlı iş, güvenlik, sözleşme veya hukuk amacı boyunca tutulur. Değerlendirme verisinin süre bitiminden sonra erişilebilir kalacağı taahhüt edilmez. Yedekler sınırlı bir takvimle döner ve arşiv hizmeti olarak kullanılmaz.'] },
      { heading: 'Tercihleriniz ve haklarınız', body: ['Uygulanabilir hukuka göre erişim, düzeltme, silme, sınırlama, itiraz, taşıma veya onayı geri çekme talebinde bulunabilirsiniz. Kimliği doğrulamamız ve güvenlik ya da hukuk için gereken kayıtları korumamız gerekebilir.', 'Yetkili veri koruma makamına şikâyet hakkınız olabilir. Bir sorunu araştırmamızı isterseniz önce bizimle iletişime geçebilirsiniz.'] },
      { heading: 'İş kullanıcıları ve değişiklikler', body: ['Neryth yetkili iş kullanımı için sunulur ve çocuklara yönelik değildir. Önemli değişiklikler bu sayfada yeni sürüm ve yürürlük tarihiyle yayımlanır.'] },
    ],
  ),
  document(
    'terms',
    'Değerlendirme Kullanım Koşulları',
    'Koşullar',
    'Neryth iş değerlendirmesi ve internet sitesi için geçerli kurallar.',
    ['operator-approval-2026-08-23', 'evaluation-offer-contract-2026-08-23', 'commercial-governance-2026-08-23'],
    [
      { heading: 'İşleten ve kapsam', body: ['Bu koşullar, Kaan Tufan tarafından Türkiye merkezli Neryth ticari adıyla işletilen internet sitesi ve kart istemeyen iş değerlendirmesinin kullanımını düzenler.', 'Kayıt olarak adı verilen kuruluş adına işlem yapmaya ve bu koşullarla Gizlilik Bildirimini kabul etmeye yetkili olduğunuzu doğrularsınız.'] },
      { heading: 'Değerlendirme', body: ['Değerlendirme, doğrulanmış e-posta aktivasyonundan sonra 30 gün sürer. Bir aktif operasyon alanı, iki operasyonel kullanıcı, 250 MiB korunan depolama ve kayan 30 günlük dönemde 25 yardımcı işlem içerir. Operasyon alanı gemi, tesis, fabrika veya saha olabilir.', 'Değerlendirme otomatik yenilenmez ve kart gerekmez. Her doğrulanmış sahip e-posta adresi için bir değerlendirme kullanılabilir. Süresi dolan çalışma alanları askıya alınmadan önce kısıtlı duruma geçebilir.'] },
      { heading: 'Hesaplar ve uygun kullanım', body: ['Hesap bilgilerini gizli tutun, doğru kayıt bilgisi kullanın ve şüpheli ele geçirme durumunu bildirin. Yetki verdiğiniz kullanıcılardan siz sorumlusunuz.', 'Neryth’i hukuku ihlal etmek, kişilere veya sistemlere zarar vermek, güvenlik kontrollerini bozmak, zararlı içerik göndermek, izinsiz erişim denemek veya değerlendirme erişimini satmak için kullanmayın.'] },
      { heading: 'Müşteri verisi', body: ['Gönderdiğiniz veri üzerindeki haklar sizde kalır. Hizmeti sunmak için Neryth’e veriyi barındırma, işleme, koruma, aktarma ve yetkili kullanıcılara gösterme konusunda gereken sınırlı izni verirsiniz.', 'Kişi, operasyon alanı, varlık, ekipman, bakım ve belge verisini göndermeye yetkili olmalısınız. Yazılı sözleşme açıkça kapsamıyorsa düzenlemeye tabi veya çok hassas veri göndermeyin.'] },
      { heading: 'Ücretli hizmetler', body: ['İnternet sitesindeki Core, Complete ve Enterprise fiyatları pazar testi hipotezidir. Bu sürümde kendi kendine ücretli aktivasyon açık değildir.', 'Ücretli hizmet yalnız fiyat, vergi, dönem, sınır, yenileme, destek, veri taşıma ve ödeme koşullarını belirten kabul edilmiş siparişle başlar. Değerlendirme sessizlik yoluyla ücretliye dönüşmez.'] },
      { heading: 'Hizmet sınırı', body: ['Neryth farklı sektörlerde bakım operasyonlarını yöneten bir yazılım çalışma alanıdır; klas kuruluşu, sörveyör, emniyet otoritesi, mühendislik imza makamı, denetçi veya uzman kararının yerine geçen bir hizmet değildir. Operasyon güvenliği, bakım kararları, kayıtlar ve düzenleyici yükümlülükler kullanıcıların sorumluluğundadır.', 'Değerlendirme sırasında erişilebilirlik ve özellikler değişebilir. Sertifika, düzenleyici kabul, kesintisiz hizmet veya belirli iş sonucu taahhüt etmeyiz.'] },
      { heading: 'Kısıtlama, dışa aktarma ve sona erme', body: ['Süre bitimi, kötüye kullanım, güvenlik riski, hukuki yükümlülük veya önemli ihlal halinde erişimi kısıtlayabilir ya da askıya alabiliriz. Makul olduğunda bildirim ve desteklenen veriyi dışa aktarma olanağı sunarız.', 'Değerlendirmeyi istediğiniz zaman bırakabilirsiniz. Sona erme; gizlilik, hukuka uygun kullanım ve gönderilen veri sorumluluğu gibi niteliği gereği devam etmesi gereken yükümlülükleri kaldırmaz.'] },
      { heading: 'Sorumluluk ve uygulanacak hukuk', body: ['Bu koşullar, hukuken sınırlandırılamayan sorumluluğu ortadan kaldırmaz. Emredici hukuk saklı kalmak üzere, taraflar ücretsiz değerlendirmeden doğan dolaylı veya sonuçsal kayıplardan sorumlu değildir.', 'Bu koşullara Türkiye hukuku uygulanır. Emredici kurallar saklı kalmak üzere iş uyuşmazlıklarında İstanbul mahkemeleri ve icra daireleri yetkilidir.'] },
    ],
  ),
  document(
    'cookies',
    'Çerez ve Cihaz Depolama Bildirimi',
    'Çerezler',
    'Neryth internet sitesi ve uygulamasının zorunlu tarayıcı depolamasını kullanma biçimi.',
    ['operator-approval-2026-08-23', 'landing-storage-scan-2026-08-23', 'application-session-review-2026-08-23'],
    [
      { heading: 'İnternet sitesinin mevcut davranışı', body: ['Neryth’in herkese açık internet sitesi bu sürümde reklam veya davranış analizi çerezi yerleştirmez. Sayfaları görüntülemek ve gezinmek için gereken yerel statik dosyaları kullanır.'] },
      { heading: 'Uygulama depolaması', body: ['Uygulama; oturum açma, istek koruması ve erişim yenilemesi için kesinlikle gerekli oturum ve güvenlik çerezlerini kullanır. Dil, tema, arayüz tercihleri, kurulum durumu ve sınırlı çalışma durumu için cihaz depolaması kullanabilir.', 'Güvenlik bilgileri bilinçli olarak okunabilir cihaz depolamasına yerleştirilmez. Zorunlu depolamayı engelleyen tarayıcı ayarları girişin veya kaydedilmiş tercihlerin çalışmasını önleyebilir.'] },
      { heading: 'İsteğe bağlı teknolojiler', body: ['Daha sonraki bir sürüm zorunlu olmayan ölçüm, reklam veya kişiselleştirme teknolojisi getirirse, onay gereken yerde açık tercih sunulmadan etkinleştirilmez. Bu bildirim amaç ve süreyi açıklar.'] },
      { heading: 'Depolamayı yönetme', body: ['Çerezleri ve cihaz depolamasını tarayıcı ayarlarından silebilirsiniz. Tekrar giriş yaptığınızda zorunlu kayıtlar yeniden oluşturulabilir. Silme işlemi oturumu kapatabilir veya tercihleri sıfırlayabilir.'] },
      { heading: 'İletişim ve değişiklikler', body: ['Sorular support.neryth@gmail.com adresine gönderilebilir. Önemli değişiklikler yeni sürüm ve yürürlük tarihiyle yayımlanır.'] },
    ],
  ),
  document(
    'refunds',
    'İade Politikası',
    'İadeler',
    'Gelecekteki ücretli Neryth siparişleri ve mevcut kartsız değerlendirme için iade kuralları.',
    ['operator-approval-2026-08-23', 'paid-checkout-disabled-2026-08-23', 'commercial-governance-2026-08-23'],
    [
      { heading: 'Mevcut değerlendirme', body: ['Mevcut 30 günlük değerlendirme ücretsizdir, kart istemez ve otomatik yenilenmez. Bu nedenle iade edilecek bir değerlendirme ödemesi yoktur.'] },
      { heading: 'Gelecekteki ücretli siparişler', body: ['Bu sürümde kendi kendine ücretli ödeme akışı kapalıdır. Ücretli siparişten önce ödeme ekranı ve sipariş koşulları kayıtlı satıcıyı, fiyatı, vergiyi, dönemi, yenilemeyi ve geçerli iade haklarını gösterir.', 'Ücretli ödeme daha sonra açılırsa alıcı ilk satın alımdan itibaren 14 takvim günü içinde iade talep edebilir. Emredici haklar, mükerrer veya yetkisiz tahsilat ve hizmet kusurları uygulanabilir hukuk ve sipariş koşullarına göre ele alınır.'] },
      { heading: 'İade talebi', body: ['Hesap e-posta adresini, kuruluş adını, sipariş referansını, ödeme tarihini ve talep gerekçesini support.neryth@gmail.com adresine gönderin. Tam kart veya banka bilgisi göndermeyin.', 'Talebi alır, yetkiyi doğrular ve uygun ödemeyi kayıtlı satıcı üzerinden yönlendiririz. Tamamlanan iade ücretli erişimi kapatabilir; yansıma süresi ödeme yöntemi ve finans kuruluşuna bağlı olabilir.'] },
      { heading: 'Sınırlar', body: ['Tamamlanmış özel veri taşıma, eğitim, seyahat veya ayrı kabul edilmiş profesyonel hizmet bedelleri; emredici hukuk ya da sipariş aksini söylemedikçe, teslimden sonra iade edilmeyebilir.', 'Kayıtlı satıcı dışında oluşan kur dönüşümü ve banka masrafları geri alınamayabilir. Bu politika hukuken vazgeçilemeyen hakları azaltmaz.'] },
    ],
  ),
  document(
    'security',
    'Güvenlik ve Sorumlu Bildirim',
    'Güvenlik',
    'Neryth güvenlik sorumlulukları, bildirim kanalı ve iddia sınırları.',
    ['operator-approval-2026-08-23', 'security-boundary-review-2026-08-23', 'responsible-reporting-channel-2026-08-23'],
    [
      { heading: 'Güvenlik sorunu bildirme', body: ['Kısa açıklama, etkilenen sayfa, gözlenen etki ve güvenli tekrar adımlarını support.neryth@gmail.com adresine gönderin. Parola, gizli erişim bilgisi, size ait olmayan kişisel veri veya yıkıcı kanıt eklemeyin.', 'Güvenilir bildirimi alır, önem ve mevcut kanıta göre doğrulama ve giderim sürecini koordine ederiz.'] },
      { heading: 'Güvenli bildirim beklentileri', body: ['İyi niyetle hareket edin; gizlilik ihlali, hizmet kesintisi, sosyal mühendislik, kalıcılık, veri değişikliği ve sorunu açıklamak için gerekenden fazla erişimden kaçının.', 'Kullanıcıları açığa çıkaracak ayrıntıları makul giderim fırsatından önce yayımlamayın. Bu sayfa müşteri çalışma alanları veya üçüncü taraf sistemlerinde test yetkisi vermez.'] },
      { heading: 'Güvenlik yaklaşımı', body: ['Neryth; hizmet ve riskle orantılı hesap, erişim, doğrulama, izleme, kurtarma ve operasyon kontrolleri uygular. Ürün değiştikçe kontroller gözden geçirilir.', 'Bu açıklama sertifika, sızma testi sonucu, her olaya karşı garanti veya bir kontrolün her ortamda etkili olduğu iddiası değildir.'] },
      { heading: 'Müşteri sorumluluğu', body: ['Müşteriler hesapları korumalı, erişimi dikkatle atamalı, etkinliği gözden geçirmeli, iletişim bilgilerini güncel tutmalı ve şüpheli ele geçirme ya da güvensiz içeriği hızla bildirmelidir.'] },
    ],
  ),
  document(
    'dpa',
    'Veri İşleme Eki',
    'Veri İşleme Eki',
    'Neryth tarafından işlenen iş müşterisi verileri için temel veri işleme koşulları.',
    ['operator-approval-2026-08-23', 'privacy-data-map-2026-08-23', 'service-provider-boundary-2026-08-23'],
    [
      { heading: 'Uygulama alanı', body: ['Kabul edilmiş iş siparişi müşteriyi veri sorumlusu ve Neryth’i müşteri tarafından hizmete gönderilen kişisel veri için veri işleyen olarak belirlediğinde bu ek uygulanır. Her tarafın bağımsız yönettiği veri için kendi yükümlülüklerinin yerini almaz.', 'Ücretsiz değerlendirmede bu maddeler temel işleme sınırını açıklar; ücretli destek, özel saklama veya düzenleyici sertifika oluşturmaz.'] },
      { heading: 'Konu ve süre', body: ['İşleme; müşteri bakım kayıtları, kullanıcı hesapları, dosyalar, destek içeriği, güvenlik kayıtları ve ilgili hizmet etkinliğinin değerlendirme veya sipariş dönemiyle sınırlı silme ve kurtarma süresi boyunca barındırılması ve işletilmesini kapsar.', 'İlgili kişiler yetkili müşteri çalışanları, yükleniciler, saha ve tesis personeli, tedarikçiler ve müşterinin kaydettiği kişiler olabilir. Veri kategorileri müşterinin gönderdiği içeriğe bağlıdır.'] },
      { heading: 'Talimat ve amaç', body: ['Neryth müşteri kişisel verisini yalnız sözleşme, ürün yapılandırması, yetkili talepler ve uygulanabilir hukukta belgelenen talimatlara göre işler. Hukuk bildirim yapmamızı engellemedikçe hukuka aykırı görünen talimatı müşteriye bildiririz.', 'Hukuka uygun toplama, bildirimler, izinler, veri doğruluğu, erişim kararları ve talimatlardan müşteri sorumludur.'] },
      { heading: 'Kişiler ve hizmet sağlayıcılar', body: ['Müşteri kişisel verisini işlemeye yetkili kişiler gizlilik yükümlülüğüne tabidir ve görevine uygun erişim alır.', 'Neryth; barındırma, güvenlik, e-posta, korunan depolama, destek ve isteğe bağlı yardımcı özellikler için yazılı veri koruma yükümlülüğü altındaki hizmet sağlayıcıları kullanabilir. Güncel sağlayıcı bilgisi ve makul itiraz yolu support.neryth@gmail.com üzerinden alınabilir.'] },
      { heading: 'Korumalar ve olaylar', body: ['Neryth hizmetin niteliği, mevcut kanıt ve kişilere yönelik riskle orantılı korumalar uygular. Güvenli yapılandırma ve yetkili kullanımdan müşteri sorumludur.', 'Müşteri verisini etkileyen kişisel veri olayını doğruladıktan sonra Neryth gecikmeksizin müşteriyi bilgilendirir ve müşteri müdahalesi için makul biçimde mevcut bilgiyi sağlar.'] },
      { heading: 'Haklar, iade ve silme', body: ['Hizmetin niteliğini dikkate alarak, Neryth ilgili kişi talepleri ve müşterinin uyum görevleri için makul yardım sağlar. Müşteri kendi ilgili kişileri için birincil yanıt noktası olarak kalır.', 'Hizmet sonunda müşteri mevcut erişim penceresinde desteklenen veriyi dışa aktarabilir. Neryth müşteri kişisel verisini sözleşme, sınırlı kurtarma takvimi ve hukuki saklama görevlerine göre siler veya iade eder.'] },
      { heading: 'Uluslararası aktarımlar ve güvence', body: ['Kısıtlı uluslararası aktarım bir güvence gerektiriyorsa taraflar uygun hukuki mekanizmayı kullanır. Müşteri kullanım durumunu değerlendirmek için gereken bilgiyi sağlar.', 'Makul uyum bilgisi gizlilik altında sunulabilir. Müşteri incelemesi diğer müşterileri, güvenliği, gizli bilgiyi ve hizmet sürekliliğini korumalıdır.'] },
      { heading: 'Öncelik ve iletişim', body: ['Bu ek müşteri kişisel verisinin işlenmesi konusunda genel koşullarla çelişirse bu konu için ekin hükümleri önceliklidir. İmzalı sipariş veya sonraki imzalı ek özel talimatlar getirebilir.', 'Veri koruma talepleri support.neryth@gmail.com adresine gönderilebilir.'] },
    ],
  ),
]);
