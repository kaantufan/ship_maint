# Neryth Mobil UI/UX ve Motion Geliştirme Planı

> **Agent uygulama rehberi:** Bu plan uygulanırken `subagent-driven-development` veya `executing-plans` skill’ini okuyarak görevleri sırayla yürüt. Görevler checkbox ile izlenir. Bu belge araştırma, tasarım şartnamesi ve uygulama/test yol haritasıdır; henüz seçilmemiş görsel tasarımın kaynak kodu değildir.

**Amaç:** Neryth mobil uygulamasını denizcilik ilk pilot olacak şekilde, diğer saha bakım ekiplerine de uygun; anlaşılır, erişilebilir, kesintiye dayanıklı ve tutarlı animasyon/morphing kullanan bir deneyime dönüştürmek.

**Mimari:** Mevcut React Native uygulamasının sunum katmanı ve bilgi mimarisi geliştirilecek. Yetkilendirme, tesis izolasyonu, şifreli yerel kayıt, kanıt dosyaları ve sunucu receipt sözleşmesi korunacak. Hareketler mevcut iş durumunu görselleştirecek; iş durumunu belirlemeyecek.

**Teknoloji:** İncelenen native kaynakta Expo `~57.0.19`, React Native `0.86.3`, React `19.2.3`, Reanimated `4.5.1`, Worklets `0.10.1`, React Native SVG `15.15.4`, Expo Router; mevcut kernel/component/contract testleri ve Maestro native akışları.

**Tarih:** 22.09.2026 · **Durum:** Araştırma ve plan hazır; uygulama, saha doğrulaması ve yeni test koşuları başlamadı.

**Kullanıcı tarafından netleştirilen kapsam:** “Her ikisi; denizcilik ilk pilot.” Bu, ürün önceliğidir; denizcilikte müşteri talebi, pazar uygunluğu veya kullanılabilirlik doğrulandığı anlamına gelmez.

**Dosya adı:** İstenen `22-09UI/UXPlan.md` yolu aynen kullanıldı. `/` dosya sistemi ayıracı olduğu için `22-09UI` klasörü altında `UXPlan.md` oluşturuldu.

## 1. Yönetici kararı ve genel sınırlar

Önerilen yön **Field Focus: günlük iş + yönlendirilmiş uygulama + görünür kayıt durumu**. Önceki Daily Work + Guided Focus tasarımının anlaşılır görev akışı korunurken ekran hiyerarşisi, navigasyon, görsel sistem ve hareket dili yeniden ele alınacak. Başarı ölçütü yalnızca daha etkileyici görünmek değil; doğru işi bulmak, daha az veri girişiyle doğru kayıt yapmak ve bağlantı kesildiğinde ne olduğunu anlamaktır.

“Komple animasyonlu” talebi, bütün ana etkileşimlerin tanımlı bir hareket veya reduced-motion karşılığı olması olarak uygulanacak. Sürekli hareket eden ekranlar, zorunlu bekleme, sıçrayan sayılar, dekoratif parallax ve iş bitmeden başarı kutlaması bu hedefe hizmet etmiyor. Görev kartının detay alanına dönüşmesi, alt panelin açılması ve kaydın gerçek durumunu gösteren dönüşümler tasarımın belirgin parçaları olacak.

### Değişmez kurallar

- Şirket ve tesis kapsamı, rol/capability kontrolleri, cihaz yetkisi ve offline lease UI ile genişletilemez.
- `LOCAL_DRAFT`, `QUEUED`, `ACCEPTED`, `APPLIED` aynı durum değildir. Sunucuya uygulanmış kayıt bile tek başına işin operasyonel olarak tamamlandığını veya ekipmanın güvenli olduğunu kanıtlamaz.
- Animasyon callback’i kayıt, onay, navigasyon yetkisi veya başarı kararının kaynağı olamaz.
- Ekran açılması iş başlatmaz; QR taranması işi tamamlamaz; fotoğraf önizlemesi geçerli kanıt üretmez.
- 11 dil, RTL, açık/koyu tema, en az %200 metin ve mevcut 48 birim hedef/56 birim operasyonel kontrol tabanı korunur. Native pt/dp ile web CSS px birbirine karıştırılmaz.
- Kullanıcıya görünen metinler i18n’den gelir; kod, yorum ve commit’ler İngilizce olur.
- Yeni bağımlılık başlangıç varsayımı değildir. Mevcut Reanimated/SVG yeterliliği ölçülür; Rive/Lottie/Skia ancak somut gereksinim ve paket/performance incelemesiyle değerlendirilir.
- Android native-stack `animation: 'none'` ayarı geçmiş çökme gerekçesiyle korunur; değiştirilmesi ayrı teknik kanıt gerektirir.
- Ana çalışma alanındaki 31 önceden staged değişiklik, eski adaylar, fotoğraflar, simulator verileri ve iCloud `dataless` dosyalar korunur. Toplu temizleme, reset veya eski mobil klasörü üzerine kopyalama yapılmaz.
- Bu belgeyle production deploy, mağaza gönderimi, migration, ücretli hizmet veya kullanıcılarla iletişim yetkisi verilmiş sayılmaz.
- `PASS`, `PARTIAL`, `BLOCKED`, `NO-GO` kanıt türü ve exact SHA ile raporlanır. Kaynak testi native cihaz, mağaza veya gerçek sağlayıcı kanıtının yerine geçmez.

### Kapsam / kapsam dışı

| Kapsam | Sınır |
|---|---|
| Native mobil giriş, iş listesi, iş yürütme, varlık/QR, talep, bildirim, sync, ayarlar, yetkili onay akışları | Mevcut ürün yetenekleri ve rol sınırları üzerinden tasarım |
| Denizcilik dil ve görev bağlamı | Tesisin sektöründen türetilir; şirketin tüm tesislerine denizcilik dili dayatılmaz |
| Ekranlar arası tutarlı motion sistemi ve ekran içi morphing | Deneysel cross-route shared-element altyapısı release bağımlılığı olmaz |
| Web/backend regresyon doğrulaması | Web arayüzünün komple yeniden tasarımı bu planın kapsamı değil |
| Vardiya devri araştırması ve sınırlı prototipi | Yeni kalıcı devir modülü ancak backend/rol/offline sözleşmesi ayrı onaylandığında |
| Genel test ve release hazırlığı | Gerçek kullanıcı pilotu ve native kapılar geçmeden yayın kararı yok |
| Bakım verisi ve manuel ölçümler | Sensör, telemetry donanımı, yapay zekâyla otomatik operasyon onayı, klas/IMO uyumluluk iddiası yok |

## 2. Araştırma yöntemi ve kanıt seviyesi

Üç paralel inceleme yapıldı: mevcut native kaynak ve test envanteri; hedef kitle/rakip/alan araştırması; Dribbble ve resmi motion/erişilebilirlik dokümanları. Ana incelemede eski tasarım ekran görüntüleri ve üç Dribbble referansı tarayıcıda görsel olarak incelendi. Rakipler cihazda kullanılmadı; Neryth müşterileriyle görüşülmedi.

| Kanıt türü | Bu çalışmada ne var? | Ne söylenebilir? |
|---|---|---|
| A — Yerel kaynak | Dosya, satır, bağımlılık, SHA ve test dosyası envanteri | Kodun mevcut yapısı; çalıştırılmayan risklerin gerçekleştiği iddia edilmez |
| B — Ürün dokümanı | MaintainX, UpKeep, Fiix resmi yardım sayfaları | Belgelenmiş davranış; bağımsız kullanılabilirlik sonucu değil |
| C — İlke/standart | Apple, Android, React Native, Reanimated, W3C, HSE, GOV.UK, NN/g | Tasarım/test gerekçesi; tek başına Neryth saha doğrulaması değil |
| D — Görsel referans | 7 Dribbble shot; ilk 3’ünde tarayıcıda görsel inceleme | Kompozisyon ve etkileşim ilhamı; kullanıcı başarısı/performance kanıtı değil |
| E — Kullanıcı anekdotu | İki MaintainX topluluk başlığı, bir bakım topluluğu tartışması | Araştırılacak hipotez; sıklık veya tüm kullanıcıları temsil ettiği iddia edilmez |
| F — Neryth saha kanıtı | Bu çalışmada yok | Faz 1 ve Faz 7 ile üretilecek |

Kaynak erişim tarihi 22.09.2026’dır. Dribbble yayın tarihleri erişilen metinde doğrulanamadı; yeni trend oldukları varsayılmadı. Bazı proje V8 belgeleri iCloud `dataless` durumunda olduğundan içerikleri doğrulanamadı; tamamlanmış pazar araştırması gibi kullanılmadı. Planın pilot önceliği doğrudan kullanıcının bu oturumdaki cevabıdır.

## 3. Gerçek başlangıç noktası ve mevcut UX incelemesi

### 3.1 Kaynak otoritesi

| Alan | 22.09.2026 gözlemi |
|---|---|
| Planın teslim edildiği ana repo | `/Users/kaantufan/Desktop/Projects/Neryth/00-source/neryth-main` |
| Ana repo branch / HEAD | `codex/wip-workspace-recovery-20260823` / `a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054` |
| Ana repo durumu | Başlangıçta 31 staged değişiklik; bu plan onları değiştirmez |
| İncelenen güncel native kaynak | `/Users/kaantufan/Desktop/Projects/Neryth/00-source/mobile-v2-recovery-20260905/source` |
| Native branch / HEAD | `codex/mobile-redesign-release-20260905` / `ef0b2b5a4fbbf19f3a3ded49337e2e0b1b49de29` |
| Native çalışma ağacı | Salt okunur incelemede temiz |
| Eski yollar | `/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/source` artık mevcut değil; eski rapor bağlantıları yeniden eşlenmeli |
| Ana repodaki `mobile/` | Eski prototip; yeni tasarımın uygulama tabanı seçilmemeli |
| Güncel release kararı | Bu oturumda yeniden test edilmedi. 08.09 tarihli raporda native/store `NO-GO`; yeni PASS kanıtı üretilmedi |

**Uygulama öncesi:** Yukarıdaki kaynak SHA’sından izole `codex/mobile-uiux-20260922` dalı/çalışma alanı oluşturulması önerilir. Önce commit nesneleri, güncel status ve varsa yeni çalışmalar doğrulanır. Taşınmış worktree kayıtları körlemesine onarılmaz; `git worktree list` bu incelemede beklediği için tam linked-worktree envanteri doğrulanmış sayılmıyor.

### 3.2 Görsel olarak incelenen mevcut ekranlar

- [Daily Work ana ekranı](/Users/kaantufan/Desktop/Projects/Neryth/00-source/mobile-v2-recovery-20260905/design-evidence/home-393-final.png)
- [Guided Focus adımı](/Users/kaantufan/Desktop/Projects/Neryth/00-source/mobile-v2-recovery-20260905/design-evidence/guided-393-56-final.jpg)
- [Mevcut tasarım QA açıklaması](/Users/kaantufan/Desktop/Projects/Neryth/00-source/mobile-v2-recovery-20260905/source/design-qa.md)
- [Tarihsel native ve release durum raporu](/Users/kaantufan/Desktop/Projects/Neryth/00-source/neryth-main/08-09DURUMRAPOR.md)

Bunlar 05.09 çalışmasından saklanan, sentetik veri kullanan React Native Web sunum görüntüleridir. Bu oturumda açılıp incelendiler; güncel native cihaz screenshot’ı veya gerçek offline test değildir.

### 3.3 Önceliklendirilmiş bulgular

“P0” güvenlik/veri doğruluğu veya uygulama sürekliliğini, “P1” temel görev sürtünmesini, “P2” gelişmiş kullanım/verim fırsatını ifade eder. Aşağıdaki kaynak risklerinin saha sıklığı henüz bilinmiyor.

| ID | Bulgu ve kanıt | Kullanıcı etkisi / karar | Öncelik, güven |
|---|---|---|---|
| U01 | Marka, tesis ve bağlantı alanı 393px genişlikte önemli dikey yer kaplıyor; başlık ve alt başlık tekrar ediyor. `AppScaffold.tsx:56–117`, `OperationalContext.tsx:94–136`; saklanan home görseli | Kompakt operasyon başlığı; tesis ve kayıt durumu her zaman anlaşılır, tema eylemi ayarlara taşınabilir | P1; kaynak/görsel yüksek, etki hipotezi |
| U02 | Beş sekmede “İşlerim / İşler” ayrımı belirsiz. `navigation/routes.json:2–32` | Dört hedefli navigasyon ile mevcut beşli yapı görev bulma testinde karşılaştırılacak | P1; görsel yüksek |
| U03 | İlk kart `index === 0` olduğu için öne çıkıyor; cache tipinde priority/dueDate yok. `AssignedWorkList.tsx:59–62`, `features/work-execution/types.ts:67–75` | İlk öğeyi “en acil” diye sunma. Gerçek öncelik alanı için ayrı sözleşme görevi | P0 veri dürüstlüğü / P1 UX; yüksek |
| U04 | Üç aşama, toplam adım ve soru sayacı birlikte görünüyor. `WorkExecutionRunner.tsx:498–510`; guided görseli | Tek ana ilerleme ifadesi; ayrıntı isteğe bağlı. Kontrol, kanıt ve gözden geçirme anlamı korunur | P1; yüksek |
| U05 | “Bekliyor” tek başına neyin beklendiğini açıklamıyor; yerel kayıt açıklaması ekran altında kalabiliyor | “Cihazda kaydedildi”, “Gönderilmeyi bekliyor”, “Onay bekliyor” ayrımı, sabit erişilebilir durum alanı | P0 durum dürüstlüğü / P1 okunabilirlik; yüksek |
| U06 | ReducedMotionConfig ve tercih var; uygulamada ortak motion primitives/motion tokenları yok | Mevcut tercih altyapısına tutarlı, iptal edilebilir hareket sistemi ekle | P1; kaynak yüksek |
| U07 | Android root stack animasyonu RN/Fabric/Reanimated çökme geçmişi nedeniyle `none`. `_layout.tsx:43–48` | Ekran içi morphing spike; route animasyonunu ayrı doğrula | P0; kaynak yüksek, yeni cihaz tekrarı yok |
| U08 | Listeler `.map()` ile ScrollView içinde; bazı query’ler 50 kayıtla sınırlı, sayfalama görünmüyor | Tüm kayıtlar iddiasını düzelt; ölçek ölçümü, gerekirse sanal liste/cursor | P1; kaynak yüksek |
| U09 | Runner/list lifecycle taslağı korumak için birlikte tutuluyor. `ProductionMyWork.tsx:254–282` | Morph uğruna remount/draft-owner değişikliği yapılmamalı | P0; yüksek |
| U10 | QR ve talep gönderimi online-only. `AssetsBoard.tsx:67–115`, `RequestComposer.tsx:52–70` | Offline’da neden/alternatif göster; rakipte var diye offline yetenek vaat etme | P1; yüksek |
| U11 | Responsive helper 320 genişlik / 480 yükseklik altında hata üretiyor. `design/responsive.ts:15–39` | Landscape/split-screen/keyboard riskini gerçek ölçülerle yeniden üret; kompakt fallback | P0 süreklilik; kaynak riski, native bug henüz doğrulanmadı |
| U12 | SyncCenter 10 receipt türünü koruyor; tek işte bile altı filtre var | Ana yüzeyde sade durum + ayrıntıda tam receipt; bilgi kaybı olmadan progressive disclosure | P1; yüksek |

## 4. Hedef kitle: denizcilik pilotu, ortak saha çekirdeği

Demografik stereotip yerine görev, yetki, ortam ve dijital deneyim farklılıkları kullanılacak. Kişinin mühendis olması arayüzde tüm teknik terimleri istediği anlamına gelmez; az teknoloji deneyimi de yetersizlik varsayımı değildir.

| Persona / iş bağlamı | Asıl ihtiyaç | İlk ekran / temel akış | Gözlenecek ortam ve sınır |
|---|---|---|---|
| Gemi bakımını yapan teknisyen, mühendis veya yetkili personel | Doğru ekipmanda doğru prosedürü uygula; ölçüm/foto kaydet; kesintiden dön | Atanan işler → varlık doğrulama → kontrol → kanıt → kayıt durumu | Makine dairesi bağlantısı, gürültü, ışık, tek el, uygun eldiven/cihaz; tehlikeli işlem sırasında telefon kullanımı dayatılmaz |
| Başmühendis / vardiya sorumlusu | Engelleri, açık işleri ve yetkili onayları ayır; devri anla | Müdahale gerekenler → iş bağlamı → online yetkili inceleme | Meslek unvanı otomatik `MANAGER` yetkisi değildir; gerçek rol/capability belirler |
| Güverte/operasyon personeli, arıza bildiren REQUESTER | Sorunu bildir, alındığını gör, durumunu takip et | Talep oluştur → kendi taleplerim → durum | Maliyet, atanan teknisyen ve iç ekip notları görünmez |
| Kıyı teknik yönetim / birden fazla yetkili tesis | Doğru gemi/tesisteki işi incele, koordinasyon sağla | Açık seçili tesis → izinli işler | Mobil finans/şirket ayarları dashboard’ı bu plana eklenmez |
| Karşılaştırma grubu: üretim/tesis bakım ekibi | Aynı çekirdeği denizcilik terimleri olmadan kullan | Aynı iş akışı, tesis sektörüne uygun terimler | “Gemi” ve denizcilik alanları sektöre göre görünür |

### Jobs to be done ve tasarım hipotezleri

| ID | Kullanıcının işi | Tasarım hipotezi | Kanıt / doğrulama |
|---|---|---|---|
| J01 | “Vardiyama başlarken yapacağım işi hızla bulayım.” | Kısa görev kartı, açık varlık kimliği, anlamlı filtreler | Rakip kartları + mevcut kaynak; ilk doğru seçime kadar süre |
| J02 | “Yanlış pompaya bakım kaydetmeyeyim.” | Ekipman etiketi + konum + tesis doğrulama; QR manuel alternatifi | QR belgeleri; yanlış/izin dışı kod senaryosu |
| J03 | “Bağlantı kesilse de girdiğim ölçüm ve foto kaybolmasın.” | Kalıcı yerel kayıt gerçeği ve ayrı transfer durumu | Mevcut runtime + rakip offline sınırları; kill/relaunch teknik testi |
| J04 | “İşi bırakıp geri geldiğimde ne yaptığımı göreyim.” | Son cevap ve açık adım korunur; yeniden başlatma zorlamaz | NN/g kesinti rehberi; çağrı/background görevi |
| J05 | “Gönderildi mi, onaylandı mı anlayayım.” | Yerel kayıt / iletim / iş onayı üç ayrı anlam | Receipt sözleşmesi; durum anlatma testi |
| J06 | “Vardiyayı devralırken engel ve sonraki adımı kaçırmayayım.” | Açık iş, ekipman durumu, engel, sorumlu, sonraki adım özeti | HSE devir ilkesi; iki taraflı devir testi |
| J07 | “Arızayı teknik form doldurmadan bildireyim.” | Gerekli en az alan + anlaşılır durum; online sınırı açık | Requester belgeleri ve yerel composer; p50 form süresi |

HSE devri hazırlık, iki yönlü aktarım ve gelen kişinin çapraz kontrolü olarak ele alıyor. Neryth’te sadece bildirimi açmak “devir kabul edildi” sayılmayacak; dijital özet gerçek devir prosedürünün yerini otomatik almayacak. [HSE vardiya devri](https://www.hse.gov.uk/humanfactors/topics/shift-handover.htm)

### Saha araştırması planı

- Hedef **18 katılımcı**: 9 işi uygulayan personel (6 gemi, 3 kara bakım), 6 sorumlu (3 gemi vardiya/başmühendis, 1 kıyı teknik yönetim, 2 kara sorumlusu), 3 arıza bildiren (2 denizcilik, 1 kara). Denizcilik toplam 12, karşılaştırma 6.
- Asgari örneklem **12 kişi**: 6 uygulayıcı, 4 sorumlu, 2 requester; en az 8 denizcilik ve 4 kara. İki farklı gemi/ekip bağlamı hedeflenir; tek gemiyle tüm denizcilik genellenmez.
- TR/EN, farklı mobil deneyim, cihaz sınıfı, vardiya ve bağlantı koşulu dengelenir. Yardımcı teknoloji kullanan gerçek katılımcı erişimi ayrıca planlanır; yokluğu açık araştırma boşluğudur.
- İlk 6 kişiyle 60–90 dakika bağlamsal gözlem; ardından 6’şarlı üç kullanılabilirlik turu. Aynı kişiler tekrar katılırsa öğrenme etkisi kayda geçirilir. Son turda tercihen önceki tasarımı görmemiş kullanıcılar bulunur.
- Baseline ve adayda eşdeğer A/B görev setleri, dengeli sıra; fiziksel bakım süresi ile uygulamaya kayıt süresi ayrılır. Think-aloud süresi performans kıyasına karıştırılmaz.
- Kayıt rızası, gönüllülük, anonim katılımcı kodu, fotoğraf/ekran verisinin redaksiyonu ve saklama süresi çalışma başlamadan belirlenir. Bu plan kapsamında kimseyle iletişim kurulmadı.

**Görüşme soruları:** Son işte eksik bilgi yüzünden kime döndün? Bağlantı gidince ne yaptın? İş bittiğinde kim nasıl haberdar oluyor? Devralırken en sık hangi bilgi eksik? Telefona giremediğin bilgiyi sonradan nereden aktarıyorsun? Bir ekranın “kaydedildi” demesine ne zaman güveniyorsun?

**Oturum çıktıları:** gözlem notu → bulgu → hipotez → tasarım kararı ayrı sütunlarda; rol bazlı başarı pay/payda, süre medyanı/aralığı, yardım sayısı, yanlış seçimler, iş sonunda 1–7 kolaylık puanı. Küçük örneklemden pazar yüzdesi veya istatistiksel üstünlük iddiası çıkarılmaz. [GOV.UK bağlamsal araştırma](https://www.gov.uk/service-manual/user-research/contextual-research-and-observation), [katılımcı seçimi](https://www.gov.uk/service-manual/user-research/find-user-research-participants), [analiz](https://www.gov.uk/service-manual/user-research/analyse-a-research-session)

## 5. Rakip araştırması ve Neryth kararları

Resmi yardım belgeleri aşağıdaki davranışları tarif ediyor. Özellik varlığı, kolay kullanıldığı veya Neryth’in aynı yeteneğe sahip olduğu anlamına gelmez.

| Ürün / kaynak | Belgelenen örüntü | Neryth’e aktarılacak karar | Aktarılmayacak varsayım |
|---|---|---|---|
| [MaintainX mobile vs web](https://help.getmaintainx.com/mobile-vs-web-overview) | Mobil QR, foto, iş emri, offline | Tara/manuel bul; foto ilgili işin içinde | Rakip QR yeteneği Neryth offline QR doğrulaması değildir |
| [MaintainX mobile overview](https://help.getmaintainx.com/getting-started-new-users/mobile-app-overview) | Ana görevler etrafında alt navigasyon | Görev bulma testiyle 4/5 sekme kararı | Beş sekme sayısını kopyalamak UX gerekçesi değildir |
| [MaintainX offline](https://help.getmaintainx.com/offline-mode) | Önceden hazırlanan cache, son güncelleme ve sınırlar | “Çevrimdışına hazır” ancak gerçek hazır içerik varsa; içerik kapsamını göster | Tüm verinin her zaman cihazda olduğu iddiası |
| [MaintainX iş tamamlama](https://help.getmaintainx.com/complete-a-work-order) | Prosedür ve kayıt aynı iş bağlamında | Adımın yanında not/ölçüm/kanıt; bilinçli tamamlama | Ses, zamanlayıcı veya başka modülü sırf rakipte var diye ekleme |
| [UpKeep offline](https://help.onupkeep.com/en/articles/4712557-how-to-use-upkeep-offline) | Checklist, foto, not ve offline taslak; belgelenmiş cache sınırları | Yerel kayıt ve upload ayrı görünür; offline yetenek matrisi | Mevcut Neryth online talebini sessizce offline açma |
| [UpKeep mobil timer](https://help.onupkeep.com/en/articles/11426980-how-to-use-the-timer-on-mobile) | Kullanıcı eylemiyle başlangıç, görünür aktif iş | Önizleme ve işe başlama ayrılır; aktif bağlam korunur | Kart açınca süre başlatma, doğrulanmamış süre üretme |
| [UpKeep requester portal](https://help.onupkeep.com/en/articles/14127813-ask-the-expert-the-new-public-request-portal) | Talep takibi, dış/iç iletişim ayrımı | Requester bilgi sınırları ve anlaşılır talep durumu | Public portal veya mevcut asset QR ile eşdeğerlik |
| [Fiix mobil kartlar](https://helpdesk.fiixsoftware.com/hc/en-us/articles/43438467087124-About-work-order-cards-on-mobile) | Durum, varlık, tarih/öncelik ve bağlamlı kart | Gerekli bilgi hiyerarşisi; önce gerçek projection alanlarını doğrula | Neryth cache’inde olmayan dueDate/priority alanını uydurma |
| [Fiix scanner](https://helpdesk.fiixsoftware.com/hc/en-us/articles/4413544560916-Use-the-scanner-in-the-mobile-app) | Koddan ilgili kayıt türüne geçiş | Sonuçta tür, tesis ve varlık doğrulama | Kod okumanın yetkilendirmeyi atlaması |
| [Fiix offline](https://helpdesk.fiixsoftware.com/hc/en-us/articles/4413562222612-About-offline-mode-in-the-mobile-app) | Offline kayıt ve senkron; logout/upgrade konusunda veri kaybı uyarıları | Oturum sonu/upgrade/kill kritik regresyon senaryoları | Rakip sınırını kabul edilebilir veri kaybı ölçütü yapma |
| [Fiix iş kaydı](https://helpdesk.fiixsoftware.com/hc/en-us/articles/46488060228884-Log-work-on-a-task-in-the-mobile-app) | İlerleme kaydı ve tamamlama ayrımı | “Kaydet ve sürdür / Göndermeden önce kontrol et” anlamları | Kritik kontrolü hızlı tamamlamayla atlama |

**Belge çelişkisi:** Fiix’in eski [Complete tasks](https://helpdesk.fiixsoftware.com/hc/en-us/articles/4413544570644-Complete-tasks-on-a-work-order) ve yeni “Log work” belgelerinde hızlı tamamlama süre davranışı farklı anlatılıyor. Bu davranış kesin karşılaştırma sonucu olarak kullanılmadı.

**Düşük güvenli kullanıcı sinyalleri:** [MaintainX timer tartışması](https://community.getmaintainx.com/product-q-a-6/work-order-timers-and-asset-status-462), işi inceleme ve süre başlatma anlamının karışabildiğini gösteriyor. [Downtime tartışması](https://community.getmaintainx.com/product-q-a-6/logging-downtime-122), iş kapanması ile ekipman durumunun ayrı tutulmasını araştırmaya değer kılıyor. [Bakım topluluğu tartışması](https://www.reddit.com/r/IndustrialMaintenance/comments/1nfy4g4/hollow_glass_folks_what_cmms_are_you_using_for/) kâğıttan ikinci kez giriş ve tablet yazma yüküne ilişkin tekil deneyimler içeriyor. Bunlar yaygınlık, ürün kusuru veya Neryth müşterisi kanıtı değildir.

## 6. Dribbble araştırması ve görsel yön

### 6.1 Referans matrisi

| ID / doğrudan shot | İnceleme kapsamı | Alınacak fikir | Neryth için sınır / uyarlama |
|---|---|---|---|
| D01 — [QR Code Scanner & Maintenance Tracker App — Ela Kubica](https://dribbble.com/shots/26200636-QR-Code-Scanner-Maintenance-Tracker-App) | Sayfa metni + tarayıcıda görev listesi, detay, QR kompozisyonu görüldü | Görevden ekipmana yakın erişim; tek bir iş akışı boyunca bağlam | Yoğun küçük metadata büyütülür. QR ile otomatik tamamlama kullanılmaz; tarama sadece kimlik çözümleme |
| D02 — [Field Service Mobile App – UI/UX Design — Hafiz Ibrahim](https://dribbble.com/shots/26378456-Field-Service-Mobile-App-UI-UX-Design) | Sayfa metni + iki ekran görseli görüldü | Net iş kartları, alt navigasyon, ayrılmış attachment alanı | Yan yana benzer ağırlıkta Start/Complete yerine bağlama göre tek birincil eylem. Maliyet alanı role göre; harita/takvim yeni varsayılan modül olmaz |
| D03 — [Task Management App Animation Concept — Conceptzilla](https://dribbble.com/shots/19664699-Task-Management-App-Animation-Concept) | Video oynadı; onboarding, zaman çizelgesi ve kart gruplarının farklı kareleri görüldü; süre/easing ölçülmedi | Katmanlar arasında anlaşılır geçiş, yuvarlatılmış container sürekliliği | Büyük onboarding illüstrasyonu ve uzun zoom tekrarları günlük bakım akışına taşınmaz; doğrudan iş başlangıcı öncelikli |
| D04 — [Job Field Service Software Mobile App — Ruhul kabir](https://dribbble.com/shots/26584378-Job-Field-Service-Software-Mobile-App-Manage-Work-Smarter) | Başlık/yazar/sayfa metni doğrulandı; bağımsız görsel audit yapılmadı | Planlama/iş yönetimi referans havuzu | Görülmeyen ekran ayrıntısı veya etkileşim varmış gibi aktarılmaz |
| D05 — [Task Management — Yvonne](https://dribbble.com/shots/4624785-Task-Management) | Sayfa açıklaması; tasarımcının Undo ekleme notu | Geri alınabilir yerel eylemde kurtarma yolunu görünür kılma | Gönderilmiş iş, imza veya supervisor onayı için sahte “geri al” sunulmaz; gerçek domain desteği gerekir |
| D06 — [Google Bottom Bar Navigation Pattern — Aurélien Salomon / Orizon](https://dribbble.com/shots/5925052-Google-Bottom-Bar-Navigation-Pattern-Mobile-UX-Design) | Başlık/yazar/metin doğrulandı; hareket kareleri incelenmedi | Aktif hedefi belirginleştirme referansı | Sekme etiketi gizlenmez; zıplayan ikon ve hareketli dokunma hedefi önerilmez |
| D07 — [QR Code Scanner App UI Design — Softnextit](https://dribbble.com/shots/25671834-QR-Code-Scanner-App-UI-Design) | Başlık/yazar/metin doğrulandı; bağımsız görsel audit yapılmadı | Scanner için ek fikir havuzu | İzin reddi, kamera yok, yanlış kod ve manuel giriş olmadan yeterli UX sayılmaz |

Referanslar lisanslı ürün asset’i değildir. Görseller, marka varlıkları ve mikro kopyalar kopyalanmayacak; tasarım ilkeleri Neryth’in mevcut marka sistemiyle yeniden üretilecek. Dribbble beğeni sayısı, WCAG uyumu veya sahada verimlilik kanıtı olarak kullanılmayacak.

### 6.2 Tasarım seçiminden önce hazırlanacak üç yön

| Yön | Görsel/etkileşim karakteri | Güçlü taraf / risk | Karar |
|---|---|---|---|
| A — Field Focus | Açık gri zemin, yüksek kontrast petrol eylemler, kompakt başlık, sade görev kartları; kart→detay container dönüşümü | Günlük işe hızlı erişim; fazla sadeleştirmede gerekli teknik bağlam kaybolmamalı | Önerilen başlangıç |
| B — Guided Procedure | Bir adım, güçlü kontrol alanı, altta sabit eylem; adımlar arası kısa dönüşüm | Yeni/seyrek kullanıcı ve uzun prosedürde yönlendirme; tecrübeli kullanıcıda dokunuş yükü | A’nın iş yürütme varyantı olarak test |
| C — Operations Compact | Daha yoğun liste, hızlı filtre, tablette master/detail; düşük genlikli motion | Sorumlu ve yoğun günlük kullanıcıda hız; küçük hedef ve bilgi kalabalığı riski | Yönetici/tablet için karşılaştırma |

Her yön aynı gerçek sözleşmeli örnek verilerle şu ekranlarda hazırlanacak: atanan işler, bir kontrol adımı, offline bekleyen kayıt, yetkili inceleme. Light/dark, TR/EN, %200 metin ve reduced-motion durumları birlikte sunulacak. Tasarım seçimi görsel beğeni + görev başarısı + durum anlama + native teknik spike sonucuyla yapılacak. Bu plan hazırlanırken yeni mockup veya prototype üretilmedi.

### 6.3 Görsel sistem başlangıç şartnamesi

- Mevcut tasarım QA’sındaki açık zemin `#F3F6F9`, ana metin `#142438`, petrol eylem `#0A5A70` referans başlangıçtır; tüm semantik kombinasyonlar yeniden contrast ölçümünden geçer. Dark tema ayrı token setidir.
- Bir ekranın ana içeriğinde tek baskın CTA. Düğme etiketi eylemi açıklar: “İşi aç”, “Yanıtı kaydet”, “Göndermeden önce kontrol et”; her yerde belirsiz “Devam” kullanılmaz.
- Gövde tabanı 16, yeterli satır yüksekliği; operasyonel kontroller 56, diğer etkileşimler en az 48 mantıksal birim. Son değerler gerçek cihazda ölçülür.
- Baseline’deki spacing ölçeği korunup bileşen tokenlarına bağlanır; kartlar tek tip dev boşluk kullanmaz. Normal yoğunluk ve kompakt tablet düzeni içerik hiyerarşisini korur.
- İkon + metin; öncelik/durum yalnız renkle aktarılmaz. Uyarı veya hata rengi marka eylem renginin yerine geçmez.
- İş ekranında dekoratif hero, sürekli shimmer, büyük blur/glass katmanı ve otomatik carousel bulunmaz. Marka hissini tipografi, renk, şekil ve kısa hareket sürekliliği taşır.

## 7. Hedef bilgi mimarisi ve ekran şartnamesi

### 7.1 Navigasyon hipotezi

Teknisyen için **İşlerim / Varlıklar / Bildirimler / Diğer** dört ana hedef test edilecek. “İşler” ekranının gerekli yetkili fonksiyonları İşlerim içindeki anlamlı görünüm/filtrelere taşınabilir. Mevcut beşli navigasyon baseline olarak korunacak; daha az sekme tek başına başarı değildir.

- REQUESTER’da ilk hedef **Taleplerim**, görünür ana eylem **Talep oluştur**. Yetkisiz Varlıklar/iş onayı yüzeyleri gösterilmez; kalan hedef sayısı ve etiketler rol bazlı kullanıcı testinden çıkar.
- Supervisor’da ilk hedef yetkili işlerin ve inceleme gereken kayıtların görünümüdür. Onay yetkisi meslek unvanından değil backend capability/rol kontrolünden gelir.
- “Tüm işler” ifadesi tüm şirket veya tüm tesis anlamına gelmemeli. TECHNICIAN’da yalnız kendisine atanmış, diğer rollerde izin verilen kapsam gösterilir; gerekirse “Erişebildiğim işler” etiketi kullanılır.
- Tablet/landscape’de navigasyon rail + master/detail değerlendirilebilir; telefonun sadece büyütülmüş hali olmaz. Aynı navigasyon kimlikleri ve deep-link güvenliği korunur.
- Bir eylem olan QR tarama, tab gibi davranan merkezi bir ikon olmak zorunda değildir. Varlıklar ekranında görünür “Tara” ve manuel bulma eylemiyle başlanır.

### 7.2 Rol ve işlem sınırları

| Rol/işlem | Mevcut native sözleşme | Tasarım şartı |
|---|---|---|
| TECHNICIAN iş okuma | Atanan işler; scope/capability sınırları | Görünür filtre yetkiyi genişletemez; PM düzenleme/onay verilmez |
| VIEWER | Okuma; domain yazısı yok | Kaydet/gönder/onay düğmesi ve gesture ile yazma sunulmaz |
| REQUESTER | Online talep oluşturma ve kendi taleplerini görme; offline operasyon listesi boş | “Taleplerim” odaklı akış; asset/work detaylarına geçiş yok |
| MANAGER / ADMIN / SUPER_ADMIN inceleme | Native ve backend tarafından rol/capability ile korunuyor | Online inceleme; ADMIN tenant sınırını geçemez, MANAGER şirket/billing yönetmez |
| Tesis değiştirme | Erişilebilir tesis + principal/device/authz bağlamı | Eski görsel snapshot anında kalkar; yetkisiz tesis listelenmez |
| Domain yazısı | FULL hesap, uygun phase, güncel cihaz ve tesis; backend transaction’da yeniden kontrol | Buton görünürlüğü ikinci güvenlik katmanıdır; endpoint otoritesi değişmez |

Kaynak otoritesi: `mobile/src/runtime/fieldOperations.ts`, `backend/src/middleware/mobileAuth.ts`, `backend/src/services/mobileFieldAccessService.ts`, `backend/src/services/mobileFieldOperationsService.ts`, `backend/src/services/mobileAuthorizationService.ts`. REQUESTER için WORK_WRITE istisnası mevcut sunucu sözleşmesinin bilinçli parçasıdır; diğer güvenlik kontrollerini kaldırmaz.

### 7.3 Ekran bazlı kararlar

| Ekran | İçerik ve temel eylem | Motion / durum davranışı | Hata ve erişilebilirlik kabulü |
|---|---|---|---|
| Giriş / yeniden kimlik doğrulama | Açık alan etiketleri, password manager, görünür hata ve tekrar dene | İlk açılışta kısa görünüm; logo filmi veya otomatik carousel yok | Klavye CTA’yı örtmez; AutoFill; yanlış bilgi, timeout, kilitli hesap, reauth redirect loop testi |
| Operasyon başlığı | Seçili gemi/tesis, bağlantı ve kayıt özeti | Bilgi satırı gerektiğinde ayrıntı paneline açılır | Offline, hesap salt-okunur ve lease süresi durumları birbirine karışmaz; tesis değişimi ekran okuyucuya duyurulur |
| İşlerim | İş adı, ekipman kimliği, varsa doğrulanmış durum; açık/yarım kalan iş bağlamı | Seçilen kartın aynı ekrandaki detay alanına dönüşümü | İlk iş “acil” sayılmaz; 0/1/50/çok kayıt; stale/yeniden yükleme/erişim kaldırılması |
| İş detayı | Kimlik, talimat, izinli bağlam, kullanıcının başlatacağı açık eylem | Liste→detayda görsel süreklilik; geri dönüşte liste konumu | Salt okuma işi başlatmaz; cached/sunucu verisi ve son güncelleme açık; yanlış tesise navigation olmaz |
| Yönlendirilmiş kontrol | Bir soru veya mantıklı kısa grup, bir ana ilerleme göstergesi | Cevap alanı seçili duruma döner; adım geçişi düşük genlikli | Bilinmeyen/uygulanamaz cevap ancak veri sözleşmesinde varsa. Hatalı ölçüm ve zorunlu alan, inline hata + odak |
| Ölçüm / not | Manuel değer, birim, varsa kuralın sınırı; note alanı | Değer girilirken sayısal morph/rolling digit yok | TR ondalık virgül/nokta, negatif/boş/taşan değer, uzun not, birim karışıklığı; backend kuralı aynı |
| Kanıt / foto / imza | Mevcut geçerli capture akışı; kanıt sayısı ve gereksinimi | Mevcut capture önizlemesinde panel geçişi; şifreli kayıt thumbnail’ı mevcut yetenek kabul edilmez | İzin reddi, iptal, düşük depolama, büyük/bozuk dosya, metadata temizleme, scope değişimi; fake başarı yok |
| Gözden geçir / gönder | Eksiklerin listesi, işlem sonucu beklentisi, tek submit | Buton etiketi durumla değişir; container sınırlı dönüşür | Çift dokunma idempotency; veri hatası, 403/409/timeout; toast tek hata kanalı değildir |
| Kayıt / senkron merkezi | İş bazında yerel kayıt, kuyruk, transfer, sunucu sonucu, kullanıcı eylemi | Badge→ayrıntı sheet; kalıcı görünür durum | APPLIED ile iş onayı ayrılır; karışık batch tam başarı görünmez; retry yalnız doğru işlemde |
| Varlıklar / QR | Yetkili varlık arama, online tara, manuel alternatif | Scanner vizörü sabit; yetkili sonuç kartı alttan açılır | Kamera yok/reddedildi, bozuk kod, başka tenant/tesis, dış URL, online gerekliliği; otomatik dış URL açma yok |
| Taleplerim / talep oluştur | Mevcut online composer ve kendi talep durumu | Basit alan açılmaları, gerçek submit geri bildirimi | Kaynak şu an `assetId: null` gönderiyor. Asset seçimi, fotoğraflı talep ve offline draft ayrı ürün/sözleşme işi |
| Supervisor inceleme | Yetkili kapsam, iş ve kanıt özeti, açık kabul/ret nedeni | Ayrıntı paneli ve durum değişimi; kritik onayda bounce yok | Online zorunlu; teknik rol onay veremez; stale veride yeniden doğrulama; imza/onay niyeti açık |
| Bildirimler | Sadece izinli bildirimler; ilgili işe güvenli dönüş | Yeni öğe küçük durum geri bildirimi; listeyi zıplatmaz | Deep link açılırken auth/tesis tekrar kontrolü; revoke/expired link; bildirimde gizli veri yok |
| Diğer / ayarlar / hesap | Dil, tema, hareketi azalt, cihaz ve hesap durumları | Toggle durum geri bildirimi; dil/tema sonrası layout tutarlı | RTL restart ve geri alma davranışı; logout/recovery; bekleyen hesap silme tamamlandı görünmez |

### 7.4 Offline UX sözleşmesi

| İşlem | Bugünkü kaynak sınırı | Kullanıcıya verilecek bilgi |
|---|---|---|
| Atanmış/cache’lenmiş işi okumak | Geçerli projection ve scope varsa | “Cihazdaki kayıt · Son güncelleme …”; zaman bilgisi gerçekten mevcutsa göster |
| İş yanıtı/kanıt/yerel taslak | Runtime, lease, FULL otorite ve mevcut operasyon desteğine bağlı | Yerel kalıcı kayıt başarısından sonra “Bu cihazda kaydedildi” |
| Senkrona gönderim | Kuyruk ve tekrar deneme mevcut sözleşmeye bağlı | “Bağlantı gelince gönderilecek” yalnız gerçekten kuyruklandıysa |
| Requester yeni talep | Online-only; offline operasyon yok | “Talebi göndermek için bağlantı gerekli”; girilmiş metni koruma mevcut güvenli davranışla tasarlanır, kalıcı taslak varmış gibi vaat edilmez |
| QR çözümleme | Online-only | Kamera akışı yerine/yanında bağlantı gereksinimi; yetkili cached arama kapsamı varsa açıkça belirtilir |
| Supervisor onayı | Online-only | “Güncel bilgiyi kontrol ederek onaylamak için bağlanın” |
| Tesis/oturum değişimi | Mevcut güvenlik ve sahiplik politikası | Bekleyen işin kapsamı anlaşılır; başka tesiste eski taslak görünmez |

Offline hazırlık paneli önce **mevcut gerçek cache kapsamını açıklama** ile sınırlanır. “Tüm kılavuzları indir”, manuel önbelleğe alma ve yeni offline işlem türleri ayrı backend/cache gereksinimidir. Genel mimari dayanağı: [Android offline-first](https://developer.android.com/topic/architecture/data-layer/offline-first).

### 7.5 Durum dili: üç ayrı eksen

1. **İş durumu:** açık, yürütülüyor, kontrol/onay bekliyor, tamamlandı gibi gerçek domain durumları.
2. **Kayıt/iletim:** cihazda, kanıt hazırlanıyor, gönderim kuyruğunda, gönderiliyor, sunucu sonucu, işlem gerekiyor.
3. **Erişim:** çevrimiçi/çevrimdışı, salt okunur, yeniden giriş, cihaz yetkisi, lease ve seçili tesis.

| Teknik durum | Kısa sunum önerisi | Başarı görseli kuralı |
|---|---|---|
| `LOCAL_DRAFT` | “Bu cihazda kaydedildi” | Yalnız kalıcı kayıt doğrulandıktan sonra yerel kayıt işareti |
| `PENDING_EVIDENCE` | “Kanıt aktarımı bekleniyor”; gerçek pipeline alt durumu biliniyorsa “Hazırlanıyor / Yükleniyor / Bağlantı bekleniyor” | Kanıt zaten şifrelenmiş olabilir; bu durum tek başına hazırlık veya gönderim tamamlandı demek değildir |
| `QUEUED` | “Gönderilmeyi bekliyor” | Sunucu başarı rengi/ikonu yok |
| `SYNCING` | “Gönderiliyor” | İndeterminate durum; gerçek oran yoksa yüzde yok |
| `ACCEPTED` | “Sunucu işlemi sürdürüyor” | Tamamlandı/APPLIED sayılmaz |
| `APPLIED` | “Sunucuya kaydedildi” | İş durumu ayrı; “Bakım tamamlandı” yalnız domain bunu doğrularsa |
| Çatışma veya diğer mevcut receipt durumları | Gerçek duruma göre “Kontrol et / Tekrar dene / Yeniden giriş yap” | Ham teknik hata yerine anlamlı eylem; receipt ayrıntısı kaybolmaz |

Bu tablo bütün runtime durumlarını yeni bir enum’a indirgemez. `SyncCenter` içindeki mevcut durumlar için exhaustive mapping ve bilinmeyen durum fallback’i uygulanacak; bilinmeyen durum başarı sayılmayacak.

```mermaid
flowchart LR
    A[Acik kullanici eylemi] --> B[Yetki ve kapsam kontrolu]
    B --> C[Yerel kalici kayit]
    C --> D[Kaniti hazirla ve kuyrukla]
    D --> E[Sunucuya ilet]
    E --> F[Receipt sonucu]
    F --> G[APPLIED: sunucuya kaydedildi]
    F --> H[Catismayi veya hatayi acikla]
    G --> I[Isin domain durumunu ayrica goster]
    B --> J[Yetkisiz veya online gerekli: acik geri bildirim]
```

### 7.6 Denizcilik ilk pilotun ürün ayrıntıları

- Gemi/tesis ve ekipman kodu görünür kalır; kısa isim benzerliği olan iki pompada kullanıcı doğru kaydı ayırt edebilir.
- Vardiya ve due date gösterilecekse tesis saat dilimi/veri kaynağı açıkça tanımlanır. Cihaz saatini oynatmak güvenlik lease’ini veya gecikme hesabını değiştiremez.
- Çalışma saati, sıcaklık ve diğer ölçümler manuel kayıt olarak sunulur; sensör akışı izlenimi verilmez.
- Arıza/hazard yanıtı kendiliğinden “geçti”ye çevrilmez; varsa kurum prosedürü ve onay rotası görünür olur. Uygulama fiziksel emniyet/izolasyon doğrulamasını sadece bir checkbox ile garanti etmiş sayılmaz.
- Vardiya devri pilotu önce mevcut açık iş/engel/kanıt bağlantılarını anlaşılır hale getirir. Yeni devir kaydı, imza, kabul veya offline devir mutasyonu T13 ayrı kapsam kararına bağlıdır.
- Kara tesislerinde aynı akış “tesis/ekipman” terimleriyle çalışır. Denizcilik özel alanları tesis feature flag/sector bilgisine göre açılır.

## 8. Animasyon ve morphing tasarım sözleşmesi

### 8.1 Motion mimarisi

**Öncelik sırası:** durum doğruluğu → erişilebilirlik → kesilebilirlik → akıcılık → görsel incelik.

Mevcut `ReducedMotionConfig` ve `system / reduce` tercihi geliştirilerek merkezi `MotionProvider` ve küçük presentational primitives kullanılacak. Shared değerler yalnız görsel interpolasyon içindir. Domain/runtime işlemleri mevcut typed API’den gelir.

**Cross-screen Shared Element Transitions başlangıç çözümü olmayacak.** Resmi Reanimated dokümanı bu özelliği deneysel ve production için önerilmeyen olarak işaretliyor; native-stack, tab ve modal sınırlamaları var. Bu ayrıca mevcut Android korumasıyla çakışır. Aynı ekran içindeki kart/detay veya panel/container dönüşümü daha kontrollü ilk adaydır. [Reanimated shared transitions](https://docs.swmansion.com/react-native-reanimated/docs/shared-element-transitions/overview/)

Kart → detay morph’u için:

1. Geçerli scope ve seçili iş doğrulanır; kaynak/hedef geometrisi aynı güvenli ağaçta ölçülür.
2. Runner’ın mevcut draft owner/lifecycle’ı korunur; kartın kopyası domain bileşeni olarak mount edilmez.
3. Geometri hareket ederken metin esnetilmez; metin katmanları kısa opacity geçişi kullanır.
4. Görsel duplicate erişilebilirlikten çıkarılır; tek mantıksal hedef odak alır.
5. Geri/viewport değişimi/ölçüm hatasında doğrudan güvenli nihai görünüm kullanılır.
6. Tesis/hesap/cihaz otoritesi değişirse eski görüntü animasyonun bitmesini beklemeden kaldırılır. Güvenlik ekranı crossfade ile eski içeriği yaşatmaz.

### 8.2 Hareket kataloğu

Süreler **Neryth başlangıç tasarım hedefidir**; Dribbble videosundan ölçülmüş değer veya platform zorunluluğu değildir. Pilot/performance sonucu önce sabitlenecek, başarısız testten sonra gerekçesiz gevşetilmeyecek.

| ID | Etkileşim / amaç | Normal hareket hedefi | Reduced-motion | Başlatma / iptal koşulu |
|---|---|---|---|---|
| M01 | Press/focus: dokunuşun alındığını anlat | 100–150 ms renk/opacity, isteğe bağlı çok küçük scale | Anında renk/çerçeve | Dokunuşta hemen; disabled halde mutation yok |
| M02 | Checkbox/yanıt: seçimi doğrula | 150–220 ms ikon/dolgu; satır yerinde | Anında ikon+metin | Gerçek yerel durum; hata gelirse hata durumuna dön |
| M03 | Sekme/filtre seçimi | 150–200 ms aktif gösterge | Anında seçili durum | Hedefler ve etiketler yer değiştirmez |
| M04 | İş kartı → detay: bağlamı koru | 280–350 ms container; metin crossfade | Doğrudan detay | Scope aynı, geometri geçerli; hızlı geri iptal eder |
| M05 | Guided adım | 180–240 ms düşük mesafe/opacity | Anında yeni adım + odak | Önce cevap kalıcı kayda geçti; animation bitişi kayıt tetiklemez |
| M06 | Filtre/tesis/sync paneli | 220–300 ms panel; sınırlı backdrop | Anında panel | Focus panel içine; kapanışta güvenli açan öğeye dön |
| M07 | QR → yetkili sonuç kartı | 240–300 ms sabit vizör altında kart | Anında sonuç | Gerçek yetkili sonuç; kod okundu diye başarı yok |
| M08 | Mevcut capture önizlemesi / koşullu kayıt önizlemesi | 220–300 ms sınırlı container | Doğrudan önizleme | Capture guard/owner korunur; kayıtlı şifreli kanıt önizlemesi için güvenli API ayrıca doğrulanır |
| M09 | Kaydet → yerel/kuyruk/sunucu sonucu | 150–220 ms ikon+etiket/container | Anında doğru durum | Kaynak gerçek state/receipt; timer kaynaklı başarı yok |
| M10 | Inline hata/yardım | 150–200 ms opacity, mümkünse sabit alan | Anında hata | Focus/announcement bir kez; sarsma animasyonu yok |
| M11 | Loading → içerik | Kısa opacity; skeleton boyutu sabit | Statik skeleton + metin | Çok hızlı cevapta flash/sahte bekleme eklenmez |
| M12 | Yeni bildirim/rozet | 100–150 ms yalnız değişen öğe | Anında sayı/etiket | Her poll’da tekrar animasyon/duyuru yok |
| M13 | Tema değişimi | 150–200 ms renk geçişi, ölçümle | Anında token değişimi | Ağ çağrısı veya ekran remount gerektirmez |
| M14 | Kritik auth/scope değişimi | İçerik derhal kaldırılır; güvenli hedef görünür | Aynı davranış | Logout/revoke/tesis değişimi hiçbir dekoratif kapanışı beklemez |

**Ortak kurallar:** Bir işlemde tek baskın hareket; tüm listeyi dalgalandırma yok. Kritik aksiyonda overshoot/confetti yok. Kaydırılan listede otomatik yeniden sıralama varsa kullanıcının okuduğu satır kaybolmaz; yeni içerik bildirimi tercih edilir. İlerleme yüzdesi yalnız gerçek toplam biliniyorsa gösterilir. Haptics eklenirse isteğe bağlıdır, bilgi taşımanın tek yolu değildir ve başarı titreşimi gerçek sonuca bağlıdır.

**Kanıt önizleme sınırı:** Mevcut runner kayıtlı kanıtı ad/tür/boyut ve silme eylemiyle listeliyor. Şifreli kaydı çözüp thumbnail üretme veya yeniden açma yeteneği bu incelemede doğrulanmadı. M08 önce mevcut capture sunumuyla sınırlıdır; yeni decrypt API, plaintext geçici dosya veya thumbnail cache gerektiriyorsa T13’te güvenlik/lifecycle sözleşmesi tanımlanmadan core sürüme eklenmez. Scope/lock/background sonrasında görüntünün ve geçici byte’ların yaşam süresi ayrıca doğrulanır.

**Başlangıç easing kararı:** Standart panel/container için cubic-bezier `(0.2, 0, 0, 1)` adaydır; opacity/renk taşma yapmaz. Press durumunda kısa ease-out kullanılır. Spring seçilirse geometri, kesilebilirlik ve overshoot native spike’ta ölçülür; kritik CTA’nın tıklanabilir alanı zıplamaz. Bunlar Neryth tasarım adaylarıdır, platform standardı iddiası değildir.

### 8.3 Reduced-motion ve kesinti politikası

Reanimated `useReducedMotion()` açılıştaki değeri verir; sistem ayarı değişince tek başına yeniden render garantilemez. Canlı durum için `AccessibilityInfo.isReduceMotionEnabled()`, `reduceMotionChanged` aboneliği ve foreground’da yeniden kontrol planlanır. [Hook sınırı](https://docs.swmansion.com/react-native-reanimated/docs/device/useReducedMotion/), [RN 0.86 AccessibilityInfo](https://reactnative.dev/docs/0.86/accessibilityinfo)

- Başlangıçtaki sistem tercihi okunana kadar gereksiz hareket kapalıdır.
- Kullanıcı uygulamada `reduce` seçerse işletim sistemi kapalı olsa da hareket azaltılır. İşletim sistemi reduce açıksa uygulama bunu zorla açamaz.
- Ayar değiştiğinde aktif animation iptal edilir ve doğru nihai görsel durum seçilir; domain işlem yeniden gönderilmez.
- Uygulama background olduğunda dekoratif animasyonlar durur. Foreground’da kaçırılmış kutlama dizisi oynatılmaz; mevcut durum gösterilir.
- Navigasyon ve async işlemde request/draft owner, scope revision ve mounted durumu kontrol edilir. Sonlanan animasyon eski callback’i etkili hale getiremez.
- Ekran okuyucu kullanımı gereksiz yer değişimini azaltır; tüm bilgi normal metin/etiket/ikonla da bulunur.

### 8.4 Önerilen saf policy sözleşmesi

Aşağıdaki kod **uygulama görevi için öneridir**, mevcut kaynağa eklenmedi. Yeni modül yolu `mobile/src/design/motionPolicy.ts`; mevcut runtime yetki tiplerini kopyalamaz.

```ts
import type { MotionPreference } from '../store/settingsPersistence';

export type MotionKind = 'press' | 'state' | 'panel' | 'container';

export type MotionContext = Readonly<{
  preference: MotionPreference;
  systemReduced: boolean | null;
  foreground: boolean;
}>;

const durations: Record<MotionKind, number> = {
  press: 120,
  state: 180,
  panel: 260,
  container: 320,
};

export function motionDuration(kind: MotionKind, context: MotionContext): number {
  const reduced = context.preference === 'reduce'
    || context.systemReduced !== false
    || !context.foreground;
  return reduced ? 0 : durations[kind];
}
```

Anlamlı ilk regresyon testi; mevcut component test runner’ına `mobile/tests/components/motion-policy.test.tsx` olarak eklenecek:

```ts
import { motionDuration } from '../../src/design/motionPolicy';

describe('motion policy', () => {
  it('does not animate before the system preference is known', () => {
    expect(motionDuration('container', {
      preference: 'system', systemReduced: null, foreground: true,
    })).toBe(0);
  });

  it('respects the application reduce preference', () => {
    expect(motionDuration('panel', {
      preference: 'reduce', systemReduced: false, foreground: true,
    })).toBe(0);
  });

  it('respects the operating system reduce preference', () => {
    expect(motionDuration('container', {
      preference: 'system', systemReduced: true, foreground: true,
    })).toBe(0);
  });

  it('stops decorative motion in the background', () => {
    expect(motionDuration('state', {
      preference: 'system', systemReduced: false, foreground: false,
    })).toBe(0);
  });

  it('uses the selected duration only when motion is allowed', () => {
    expect(motionDuration('container', {
      preference: 'system', systemReduced: false, foreground: true,
    })).toBe(320);
  });
});
```

Bu saf test native akıcılık veya iptal güvenliğini kanıtlamaz. `MotionProvider` için ayrıca event/foreground yarışları, unsubscribe, stale async başlangıç yanıtı ve scope sırasında animation callback’i testleri gereklidir. Abonelikten sonra geç dönen ilk preference sorgusu daha yeni event değerini ezmemelidir.

## 9. Erişilebilirlik, içerik ve ergonomi kabul kuralları

| Konu | Somut kabul şartı | Doğrulama |
|---|---|---|
| Hedef boyutu | Neryth native tabanı ≥48 mantıksal birim; ana operasyon CTA’sı ≥56 yüksekliği hedefler; çakışan hitSlop yok | Ölçüm + cihazda tek el; uygun gerçek eldiven kombinasyonu |
| Metin | Gövde tabanı 16; %200 ölçekle bilgi/effect kaybı yok; kritik metin tek satır truncation ile kaybolmaz | Küçük telefon, landscape, klavye, uzun TR/DE |
| Contrast | Normal metin ≥4.5:1; büyük metin ≥3:1; gerekli kontrol/durum grafiği ≥3:1 | Light/dark, disabled harici durumlar, overlay ve pressed state dahil |
| Motion | Sistem ve uygulama reduce; işlev eşdeğerliği; hareket bilgiye tek erişim yolu değil | Gerçek sistem ayarı açıkken ve uygulama çalışırken değiştirerek |
| Odak | Ekran/adım/panel açılışında anlamlı hedef; kapanışta dönüş; gizli duplicate okunmaz | VoiceOver + TalkBack, dış klavye uygun yüzeylerde |
| Hatalar | Alanla ilişkilendirilmiş hata, anlamlı düzeltme, gerektiğinde ilk hataya odak | Boş/yanlış ölçüm, ağ/403/409/timeout; renk dışında metin |
| Jest | Swipe, drag ve long-press için görünür tek dokunuş alternatifi | Jest kullanmadan bütün kritik görevler tamamlanır |
| Süreli mesaj | Kritik bilgi kendiliğinden kaybolmaz; erişilebilir timeout dikkate alınır | Android recommended timeout + ekran okuyucu |
| Dil/RTL | 11 dil parity, interpolations; Arabic yönü, sayı/birim ve QR kimlikleri doğru | EN/TR/DE/AR yoğun test; kalan diller string/layout smoke |
| Kopya | “Kaydedildi”nin yeri açık; “Bekliyor” nesnesiz kullanılmaz | Kullanıcıdan kendi kelimeleriyle durumu açıklaması istenir |
| Bağlam | Tesis kimliği ve kayıt durumu uzun içerikte erişilebilir | Sticky/compact tasarım, scroll ve %200 metin |

Dayanaklar: [Apple UI boyut önerileri](https://developer.apple.com/design/tips/), [Android erişilebilirlik](https://developer.android.com/guide/topics/ui/accessibility/views/apps-views), [W3C metin kontrastı](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html), [non-text kontrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html), [girdi yöntemleri](https://www.w3.org/WAI/WCAG22/Understanding/input-modalities).

**Standart ayrımı:** WCAG 2.2 AA web hedef minimumu 24 CSS px ve istisnalarıdır; bu native saha tasarım hedefi değildir. Interaction animation kapatma 2.3.3 **AAA** kriteridir; Neryth bunu ayrıca ürün kabul kuralı olarak benimser. “AA için zorunlu” diye yanlış anlatılmaz. Native/uygulama mağazası erişilebilirlik beyanı gerçek cihaz testinden sonra yapılır. [Target size](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum), [Animation from interactions](https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions.html), [Apple Reduced Motion değerlendirmesi](https://developer.apple.com/help/app-store-connect/manage-app-accessibility/reduced-motion-evaluation-criteria)

## 10. Uygulama dosya haritası ve sahiplik

Bu bölümdeki göreli yolların tamamı şu **native kaynak köküne** aittir: `/Users/kaantufan/Desktop/Projects/Neryth/00-source/mobile-v2-recovery-20260905/source`. Uygulama izole yeni çalışma alanına taşındığında aynı repository-relative yollar kullanılır. Ana repodaki eski `mobile/` bu haritanın hedefi değildir.

| Sorumluluk | Mevcut dosyalar | Önerilen yeni dosyalar / sınır |
|---|---|---|
| Motion/token sahibi | `mobile/src/design/tokens.json`, `theme.ts`, `responsive.ts`; `mobile/src/app/_layout.tsx` | `mobile/src/design/motionPolicy.ts`; `mobile/src/components/motion/MotionProvider.tsx`, `MotionPressable.tsx`, `ContainerTransition.tsx`, `StateTransition.tsx` |
| Shell/navigasyon sahibi | `mobile/src/components/AppScaffold.tsx`, `OperationalContext.tsx`, `NavigationTab.tsx`; `mobile/src/navigation/routes.json`, `tabRoutes.ts`; `mobile/src/app/(tabs)/_layout.tsx` | `mobile/src/components/OperationalHeader.tsx`, `ActionDock.tsx`; mevcut testID/navigation kimliklerini bilinçli güncelle |
| Günlük iş sahibi | `mobile/src/components/AssignedWorkList.tsx`, `ProductionMyWork.tsx`, `WorkBoard.tsx`; `mobile/src/app/(tabs)/index.tsx`, `work.tsx` | Gerekirse `mobile/src/components/WorkListFilters.tsx`; query scope korunur |
| İş yürütme sahibi | `mobile/src/components/WorkExecutionRunner.tsx`; `mobile/src/design/workSteps.ts`; `mobile/src/features/work-execution/types.ts` | `mobile/tests/components/work-motion-interruption.test.tsx`, `work-action-dock.test.tsx`; domain tipini kozmetik ihtiyaç için gevşetme |
| Field yüzeyleri sahibi | `mobile/src/components/AssetsBoard.tsx`, `RequestComposer.tsx`, `InboxBoard.tsx`, `FieldProjectionState.tsx`, `FieldStatePanel.tsx` | `mobile/tests/components/field-redesign-states.test.tsx`; yeni requester foto/asset yeteneği bu görevde yok |
| Sync/hesap sahibi | `mobile/src/components/SyncCenter.tsx`, `MobileSignIn.tsx`, `AccountSettingsCard.tsx`, `AccessibleStateMessage.tsx`; `mobile/src/app/sign-in.tsx`, `mobile/src/app/(tabs)/more.tsx`, `devices.tsx` | `mobile/src/components/RecordStatus.tsx`; `mobile/tests/components/record-status.test.tsx` |
| Ortak i18n sahibi | `mobile/src/i18n/index.ts`, `mobile/src/i18n/locales/{en,tr,de,es,fr,ja,ko,pt,ru,zh,ar}.json` | UI sahipleri key ihtiyacını bildirir; tek kişi locale birleştirir |
| Otorite/sözleşme gözden geçiren | `mobile/src/runtime/fieldOperations.ts`, `types.ts`, `context.tsx`; `mobile/src/field/queries.ts` | Varsayılan olarak değişmez; gerekli değişim ayrı contract diff ve negatif test ister |
| Sunucu sözleşme sahibi | `backend/src/routes/mobile.ts`, `backend/src/middleware/mobileAuth.ts`; `backend/src/services/mobileFieldAccessService.ts`, `mobileFieldOperationsService.ts`, `mobileAuthorizationService.ts` | Priority/due date veya yeni devir yeteneği seçilirse ayrı görev; yalnız CSS ihtiyacıyla backend değişmez |
| QA sahibi | `mobile/tests/kernel/`, `components/`, `contracts/`, `unit/`; `mobile/e2e/maestro/`; `scripts/mobile-e2e/run-local.sh` | `mobile/e2e/maestro/10-motion-navigation.yaml`, `11-motion-interruption.yaml`; mevcut prefix çakışması uygulama başında kontrol edilir |

**Yeni isimler öneridir:** Dosya çakışması, repo konvansiyonu ve mevcut eşdeğer bileşenler Faz 0’da doğrulanır. Shared test altyapısı, vitest config’leri, `tenantResolver.ts`, baseline migration, infra ve `god-dashboard/` bu değişikliklerin hedefi değildir.

### Bileşen arayüzleri

- `MotionProvider`: mevcut `system | reduce` tercihini tüketir; `duration(kind)`, `reduced` ve presentation iptal durumunu sağlar. Network, DB veya auth kararı vermez.
- `ContainerTransition`: aynı güvenli root içinde `identity`, `visible`, geçerli ölçüler ve çocuk sunumu tüketir. `identity` değişiminde eski geometriyi bırakır; domain submit callback’i almaz.
- `ActionDock`: `label`, `disabled`, `busy`, `onPress`, erişilebilir hata/yardım bağlantısı alır; double-submit otoritesini mevcut runner guard’ları sağlar. Safe-area ve klavye görünümünü yönetir.
- `RecordStatus`: mevcut kayıt/receipt nesnesini typed exhaustive mapper ile tüketir; `label`, `tone`, `nextAction` sunar. Geçen süreye bakarak başarı üretmez.
- `OperationalHeader`: mevcut güvenilir tesis/hesap/bağlantı modelini tüketir. Ürün UI’sına authzVersion veya internal receipt ID yığılmaz; teknik ayrıntı yalnız gerekli destek görünümünde.

## 11. Fazlar, görevler ve kabul kapıları

Bağımlılık zinciri: **T00 → T01 → T02 → T03 → T04 → T05/T06 → T07/T08/T09 → T10 → T11 → T12**. T13 opsiyonel sözleşme genişlemesidir; temel redesign için önkoşul değildir. Bağımsız UI sahipleri T04 sonrası paralel çalışabilir; ortak token/i18n/runtime dosyalarının tek sahibi olur.

### Faz 0 / T00 — Başlangıcı dondur ve izole çalışma alanını hazırla

**Sahip:** teknik lider + QA. **Çıktılar:** yeni candidate içinde `docs/mobile-uiux/2026-09-22/baseline.md`, `scope-matrix.md`, `evidence-manifest.json`.

- [ ] Ana/native HEAD, status, mevcut test scripts ve AGENTS talimatlarını yeniden doğrula; staged/untracked kullanıcı dosyalarının envanterini kaydet.
- [ ] Commit nesneleri sağlıklıysa belirtilen kaynak SHA’dan izole `codex/mobile-uiux-20260922` dalını hazırla; aynı isim zaten varsa sahiplik ve HEAD’i incele.
- [ ] Eski native koşuların final result/receipt/cleanup durumunu uzlaştır; sadece `RUNNING` yazan eski progress dosyasını aktif test kanıtı sayma.
- [ ] Bir kez mevcut source kalite komutlarını çalıştır; başarısız baseline varsa exact log/SHA ile ayrı defect aç. Yeni tasarımın başarısı gibi raporlama.
- [ ] Gerçek cihazlarda mevcut akışın screenshot/video/süre/a11y baseline’ını al; sentetik tarayıcı görüntülerini ayrı klasörde tut.
- [ ] Kaynak/binary/fixture/senaryo sürümü, cihaz/OS, ayar, test sonucu ve kanıt hash’i için ortak manifest şemasını doldur.

**G0 kabulü:** doğru native kaynak seçildi; kullanıcı dosyaları korundu; geçmiş başarısızlıklar görünür; hangi baseline testinin çalıştığı ve hangi kapının açık olduğu anlaşılır. Git nesnesi/araç/cihaz engeli varsa ilgili satır `BLOCKED`; mimari veya araştırma işi devam edebilir.

### Faz 1 / T01 — Denizcilik ve kara saha araştırması; görev modeli

**Sahip:** UX araştırmacısı + ürün sahibi. **Dosyalar:** `docs/mobile-uiux/2026-09-22/research-protocol.md`, `research-findings.md`, `journeys.md`.

- [ ] Bölüm 4’teki 18/12 kişilik örneklem ve güvenli saha oturumlarını organize et; veri/rıza sınırlarını belirle.
- [ ] J01–J07 görevlerinin gerçek sırası, gerekli veri, hata ve kesinti noktalarını gözlemle.
- [ ] Baseline ölçümünü al: görev bulma süresi, kayıt süresi, yanlış iş/tesis, yeniden giriş ve ikinci kez kayıt yükü.
- [ ] Navigasyon için mevcut 5 sekme ve önerilen rol odaklı yapı üzerinde tree/first-click testi yap; “İşlerim / İşler” ayrımının anlaşılırlığını ölç.
- [ ] Gemi vardiya devrinde dijital özetin nerede işe yaradığını iki tarafla doğrula; yeni backend devir kaydı ihtiyacını ayrı tut.
- [ ] Her bulguyu persona/JTBD/kanıt/şiddet/güven/tasarım kararına bağla; anekdotları “yaygın sorun” diye yeniden etiketleme.

**G1 kabulü:** rol başına gerçek görev akışı ve ölçüm baseline’ı var; denizcilik ve kara farkları yazılı; yüksek riskli yanlış kayıt adımları belirli. Katılımcı erişimi yoksa araştırma `PARTIAL`, masa başı tasarım ilerleyebilir ama “kitleye uygunluğu doğrulandı” denmez.

### Faz 2 / T02 — Üç görsel yön, ekran/durum prototipi, seçim

**Sahip:** ürün tasarımcısı. **Dosyalar:** `docs/mobile-uiux/2026-09-22/design-decision.md`, `screen-state-inventory.md`, `motion-storyboard.md`; görsel çıktılar `docs/mobile-uiux/2026-09-22/assets/`.

- [ ] A/B/C yönlerini aynı görev/veriyle, Bölüm 6 ve 7’deki ekranlar üzerinde hazırla; referansları kendi UI asset’i gibi kullanma.
- [ ] Normal/empty/loading/offline/stale/error/forbidden/read-only/conflict/success durumlarını high-fidelity ekran envanterine ekle.
- [ ] M01–M14 için başlangıç/hedef/iptal/reduced-motion storyboard’u hazırla; video sürelerini hedef tokenlarla belirt.
- [ ] Kullanıcıya üç görsel yönü göster; seçilen yönü ve adaptasyonlarını kaydet. Önceki Daily Work seçimini bu yeni isteğin otomatik tasarım onayı sayma.
- [ ] Seçilen yönün interaktif native sunum prototipinde görev bulma ve durum anlama testini yap; RN Web önizleme sınırını belirt.
- [ ] Tasarım acceptance kartlarını dondur: ekran, rol, içerik, hareket, a11y, veri kaynağı, test senaryosu.

**G2 kabulü:** bir görsel yön seçildi; kritik hata/offline halleri çizildi; hareketin amacı ve fallback’i belli. Bütün ekranların production implementasyonu görsel seçimden sonra başlar.

### Faz 3 / T03 — Android motion ve kompakt ekran teknik spike’ı

**Sahip:** native mühendis. **Mevcut hedefler:** `mobile/src/app/_layout.tsx`, `mobile/src/design/responsive.ts`. **Kanıt:** `docs/mobile-uiux/2026-09-22/motion-spike.md`.

- [ ] Mevcut Android `animation: 'none'` korumasını ve crash açıklamasını okuyup test matrisi çıkar; ilk spike’ta korumayı kaldırma.
- [ ] Aynı ekran içinde tek iş kartı→detay morph prototipi kur; gerçek runner owner/lifecycle’ını değiştirme.
- [ ] 100 hızlı aç/geri, gesture-back, background/foreground, kamera iptal, modal kapanışı ve scope değişimi koşusunu kaydet.
- [ ] 320 altı genişlik ve 480 altı yükseklik koşulunu mevcut helper’da anlamlı testle yeniden üret; root viewport ile iç panel ölçüsünü karıştırmadan kompakt davranış tasarla.
- [ ] Release/profileable cihaz ölçümünde morph maliyetini opacity/transform alternatifiyle karşılaştır.
- [ ] Stack animasyonu açılması istenirse ayrı commit/spike ve native crash kanıtı ile karar ver; aynı ekran çözümü başarılıysa route motion şart değildir.

**G3 kabulü:** mevcut crash koruması zayıflatılmadı; scoped native morph kesintide güvenli; viewport geçişi crash üretmiyor. Morph performansı yetersizse aynı bilgi hiyerarşili kısa fade/container alternatifi seçilir ve gerekçe kaydedilir.

### Faz 4 / T04 — Token, motion ve erişilebilir primitives

**Sahip:** design-system mühendisi. **Dosyalar:** Bölüm 10 motion/token dosyaları; yeni `mobile/tests/components/motion-policy.test.tsx`, `motion-provider.test.tsx`, `motion-primitives.test.tsx`.

- [ ] Bölüm 8.4 policy testlerini önce ekle; eksik modül/yanlış tercih davranışı için anlamlı RED çıktısını kaydet.
- [ ] Saf policy ve tokenları uygula; mevcut tercih modelini tüketen provider’ı ekle. Sistem sorgusu/event/foreground yarışını test et.
- [ ] Pressable, state transition ve container primitives için disabled/busy/pressed/focus/a11y durumlarını uygula.
- [ ] Scope değişimi, unmount ve ayar değişiminde animation cleanup/cancel testini ekle; callback’in domain işlemine yol açmadığını doğrula.
- [ ] Light/dark contrast, %200 metin, RTL ve reduced-motion varyantlarını gerçek render üzerinde kontrol et.
- [ ] Source suite/lint/typecheck’i çalıştır; bağımsız incelemeden sonra sadece bu görev dosyalarını commit et.

**G4 kabulü:** bütün motion policy testleri yeşil; unknown sistem ayarı hareketi açmaz; OS reduce tercihi bastırılamaz; mevcut runtime testlerinde regresyon yok. Bu kapı akıcılık kanıtı değildir.

### Faz 4 / T05 — Shell, navigasyon, giriş ve hesap

**Sahip:** shell mühendisi. **Dosyalar:** `AppScaffold.tsx`, `OperationalContext.tsx`, `NavigationTab.tsx`, `MobileSignIn.tsx`, `AccountSettingsCard.tsx`, navigation ve app route dosyaları; yeni `OperationalHeader.tsx`, `ActionDock.tsx`.

- [ ] Mevcut reauth router regresyonlarını ve beş-sekme kontratını baseline al; yeni onaylı IA için rol/capability beklentilerini testte tanımla.
- [ ] Kompakt context başlığını ve açık kayıt durumunu uygula; güvenli tesis seçici/focus davranışını koru.
- [ ] Seçilen IA’yı mevcut route/deep-link kimliklerine uyumlu taşı; “tüm” filtrelerin yetkili scope’tan çıktığını negatif testle doğrula.
- [ ] Giriş/keyboard/AutoFill/hata, read-only/recovery/logout ve dil/tema/hareket ayarlarının bütün sunum durumlarını tamamla.
- [ ] `mobile/tests/contracts/ui.contract.test.cjs` içindeki tab sayısı beklentisini yalnız seçilmiş IA gerekçesiyle değiştir; rol güvenliği kontrollerini kaldırma.
- [ ] Reauth loop, hızlı tab/back, yanlış tesis ve privacy boundary testlerini çalıştır; seçili dilin RTL restart/rollback davranışını kontrol et.

**G5a kabulü:** rol başına doğru ana hedef ve doğru tesis; 200% metin/keyboard ile ana eylem erişilebilir; auth/privacy ekranında eski içerik görünmüyor.

### Faz 4 / T06 — Atanan işler, listeler ve gerçek öncelik

**Sahip:** günlük iş mühendisi. **Dosyalar:** `AssignedWorkList.tsx`, `ProductionMyWork.tsx`, `WorkBoard.tsx`, `mobile/src/field/queries.ts`; gerekirse yeni `WorkListFilters.tsx`.

- [ ] İlk kaydın acil/önerilmiş iş gibi etiketlenmediğini ve seçili işe dönüşte scroll/draft’ın korunduğunu test et.
- [ ] Yeni kart hiyerarşisini gerçek `CachedAssignedWork` verisiyle uygula; priority/dueDate alanı yoksa bu UI öğelerini gösterme.
- [ ] Mevcut `updatedAt` alanının işin güncellenme zamanı olduğunu doğrula; bunu cache’in son senkron zamanı diye sunma. Son sync bilgisi için ayrı gerçek kaynak yoksa o etiketi gösterme.
- [ ] 0/1/50 kayıt ve daha fazla veri bulunma durumunda loading/empty/error/stale/limit mesajlarını tasarla; “tüm kayıtlar” iddiasını doğrula.
- [ ] Fixture’da 500 kayıtla render/scroll maliyetini ölç; endpoint kapasitesi/pagination doğrulanmadan gerçek 500 kaydın üretimde geldiğini iddia etme.
- [ ] Gerekirse sanal liste ve cursor pagination’ı ayrı patch yap; nested ScrollView ve scroll-owner sorunlarını önle.
- [ ] List→detail morph’u aynı lifecycle üzerinde bağla; hızlı geri, seçili iş silinmesi/erişim kaybı ve facility change regresyonlarını çalıştır.

**G5b kabulü:** görev bulma hızlanıyor; sahte aciliyet yok; scope güvenliği ve draft sürüyor; büyük fixture’da ölçülmüş performans var.

### Faz 5 / T07 — İş yürütme, ölçüm ve kanıt

**Sahip:** work-execution mühendisi. **Dosyalar:** `WorkExecutionRunner.tsx`, `ProductionMyWork.tsx`, `mobile/src/design/workSteps.ts`; yeni `work-action-dock.test.tsx`, `work-motion-interruption.test.tsx`.

- [ ] Tek ana ilerleme, zorunlu cevap/kanıt, pending mutation ve capture navigation guard’larını davranış testiyle sabitle.
- [ ] Onaylı guided/compact davranışını uygula; alttaki action dock safe-area/keyboard ve içerik sonu padding’ini doğru yönetir.
- [ ] Cevap kalıcılaşmadan sonraki adımı başarı gibi sunma; yazı değişiminde değer/odak korunur, motion yalnız görseldir.
- [ ] Ölçüm birimi, TR ondalık değer, boş/geçersiz/sınır dışı değer, uzun not ve varsa negatif değer kurallarını mevcut schema ile doğrula.
- [ ] Foto capture, iptal, izin reddi, depolama dolu, büyük/bozuk dosya, relaunch ve scope değişimi senaryolarını gerçek pipeline üzerinden test et.
- [ ] 3/20/50 soruluk akışları kullan; 500 öğeyi stress fixture olarak ölç. Domainin desteklemediği checklist türü/UI cevabı ekleme.
- [ ] Çift submit ve animasyon ortasında geri/background testinde bir operasyonun en fazla bir kez kuyruklandığını doğrula.

**G6a kabulü:** kullanıcı veri kaybetmeden durup dönebiliyor; hata gösterimi anlaşılır; işlevler reduced-motion’da aynı; şifreli kanıt/metadata/hash zinciri bozulmadı.

### Faz 5 / T08 — Kayıt durumu, sync ve supervisor inceleme

**Sahip:** sync/field mühendisi. **Dosyalar:** `SyncCenter.tsx`, `WorkBoard.tsx`, `AccessibleStateMessage.tsx`; yeni `RecordStatus.tsx`, `record-status.test.tsx`.

- [ ] Mevcut 10 receipt durumu ve mixed batch için exhaustive sunum testini yaz; `ACCEPTED` hiçbir zaman başarı tamamlanması olmasın.
- [ ] Basit durum satırı + açılabilir ayrıntı panelini uygula; filtreleri gerekli bağlamda göster.
- [ ] Retry/çatışma/online-required/expired lease/read-only ayrımını mevcut aksiyon yetkilerine bağla.
- [ ] Supervisor inceleme panelinin kanıt/kayıt/karar ayrımını sadeleştir; TECHNICIAN/VIEWER/REQUESTER negatiflerini koru.
- [ ] Başarı morph’u server receipt ve domain durumundan türet; kaydetme sırasında animasyon iptali sonucu değiştirmesin.
- [ ] Reconnect→APPLIED ve PostgreSQL/audit/evidence doğrulamalarını immutable candidate üzerinde çalıştır.

**G6b kabulü:** UI ve DB aynı işlemi anlatıyor; yerel kayıt, server applied ve onay karışmıyor; teknik/native receipt kapısı yalnız UI ekranıyla kapatılmıyor.

### Faz 5 / T09 — Varlık/QR, talep, bildirim ve kalan ekranlar

**Sahip:** field UI mühendisi. **Dosyalar:** `AssetsBoard.tsx`, `RequestComposer.tsx`, `InboxBoard.tsx`, `FieldProjectionState.tsx`, `FieldStatePanel.tsx`; ilgili tab route’ları; yeni `field-redesign-states.test.tsx`.

- [ ] Her ekranın normal/empty/loading/offline/error/read-only/forbidden hallerini envanterden uygula.
- [ ] QR yetkili çözümleme→sonuç panelini yap; bozuk/başka şirket/başka tesis/dış URL ve kamera reddini test et.
- [ ] REQUESTER mevcut online composer’ı sadeleştir; kendi talepleri, kapalı asset/work sınırı ve bilinmeyen gönderim sonucu tekrarları test edilir.
- [ ] Fotoğraflı/asset seçmeli/offline request mockup’larını core sürüme dahil etme; T13 kararı olmadan yeni veri yeteneği sunma.
- [ ] Bildirim/deep link ile auth/tesis/revoke kontrolünü koru; eski erişimli ekran için hata ve güvenli geri dönüş hazır olsun.
- [ ] Onboarding’i kısa bağlamsal yardım olarak uygula; yardım tekrar açılabilir, zorunlu tur iş yapmayı engellemez.

**G6c kabulü:** tasarım bütün mevcut native yüzeyleri kapsıyor; gösterilen özellikler gerçek endpoint/cache yeteneğiyle eşleşiyor; rol sızıntısı yok.

### Faz 6 / T10 — Bütünleşik erişilebilirlik, i18n ve performance

**Sahip:** QA + a11y inceleyen + native mühendis. **Dosyalar:** 11 locale; `mobile/tests/components/responsive-matrix.test.tsx`; önerilen motion Maestro akışları; `docs/mobile-uiux/2026-09-22/performance.md`, `accessibility.md`.

- [ ] Bölüm 12 cihaz/durum matrisini exact candidate SHA üzerinde çalıştır; akış başına kayıt al.
- [ ] OS reduce ayarını uygulama açıkken değiştir; active animation cancel/son state/odak davranışını kontrol et.
- [ ] VoiceOver/TalkBack, büyük yazı, uzun TR/DE, AR RTL, light/dark ve klavye ölçümlerini tamamla.
- [ ] Release/profileable build’de frame time, jank, input latency, startup, bellek, network/evidence IO birlikte ölç.
- [ ] Tam source kalite kapıları, backend/frontend regresyonları ve native phone/tablet kapılarını Bölüm 12 sırasıyla çalıştır.
- [ ] Tasarım→gerçek native ekran karşılaştırması yap; screenshot tek başına motion/a11y PASS sayılmaz.

**G7 kabulü:** kritik erişilebilirlik engeli, scope sızıntısı, veri kaybı ve duplicate işlem 0; hedef performans kanıtlı; kalan P2 kusurlar sahip ve karar ile belgeli.

### Faz 7 / T11 — İki haftalık denizcilik pilotu ve kara karşılaştırması

**Sahip:** ürün + saha araştırmacısı + QA. **Çıktı:** `docs/mobile-uiux/2026-09-22/pilot-results.md`.

- [ ] Sadece teknik kapılardan geçmiş, izole pilot dağıtımını seç; production veya mağaza işlemi gerekiyorsa somut build/dağıtım planı ayrıca yetkilendirilir.
- [ ] Pilot ekiplerine 10 dakikalık görev odaklı başlangıç ve tekrar açılabilir yardım ver; eğitim süresini ölç.
- [ ] İki hafta boyunca aynı vardiyada kayıt, yardım ihtiyacı, offline kuyruk anlama, tekrar giriş ve yanlış ekipman olaylarını izle.
- [ ] Kara karşılaştırma grubunda denizcilik terimi/alan sızıntısını ve görev hızını kontrol et.
- [ ] Vardiya devri özetini gerçek prosedür içinde test et; yeni devir mutasyonu yoksa read-only prototip sınırını açık tut.
- [ ] Bulguları kritik hata/iş akışı/sunum diye ayır; yeni build yapılırsa etkilenen teknik testleri tekrar çalıştır.

**G8 kabulü:** Bölüm 13 kullanıcı hedefleri rol bazlı pay/payda ile karşılanıyor; hiçbir ciddi veri/işlem/yetki olayı yok. Küçük örneklem nedeniyle sonuç nitel pilot kanıtıdır, tüm sektörlerin kesin doğrulaması değildir.

### Faz 7 / T12 — Release kararı, geri dönüş ve handoff

**Sahip:** teknik lider + bağımsız reviewer + ürün sahibi. **Çıktı:** `docs/mobile-uiux/2026-09-22/release-decision.md`, güncel manifest ve devam prompt’u.

- [ ] Son commit/tree, binary hash, sürüm/build numarası ve kanıt manifestini dondur; sonradan değişen byte’ları eski PASS’e bağlama.
- [ ] Kaynak, native simulator, fiziksel cihaz, sağlayıcı, signing/store ve kullanıcı pilotu sonuçlarını ayrı satırlarda raporla.
- [ ] Mevcut izin/camera/privacy, bildirim, hesap silme ve signing/store açıklarını tasarım işi tamamlandı diye kapatma.
- [ ] Presentation değişikliği geri dönüşünü dene; pending queue ve draft şemasının geri dönüşte bozulmadığını kanıtla.
- [ ] Release kaydına bir teknik durdurma sorumlusu ve bir ürün/pilot iletişim sorumlusu ata; sorumlu isimleri belirlenmeden rollout başlatma.
- [ ] Dağıtımı internal test ekibi → sınırlı gemi/kara pilot kohortu → açıkça onaylı geniş dağıtım sırasıyla yap; her geçişte yeni cohort, build hash ve gate sonucu kaydedilir.
- [ ] Tek bir scope sızıntısı, veri kaybı, duplicate domain işlem veya yeni auth bypass bulgusunda dağıtımı derhal durdur. Yeni native crash/ANR veya baseline üstü crash artışında teknik sorumlu genişlemeyi durdurup kanıtı inceler.
- [ ] Geri dönüş için ya önceden cihazda doğrulanmış önceki signed binary ya da doğrulanmış presentation-only rollback build’i hazırla. Yeni queue/cache ile eski binary uyumu gösterilemiyorsa otomatik downgrade yapma; son güvenli runtime üzerinde önceki sunumu taşıyan yeni build üret.
- [ ] Geri dönüşte pending data silme/export etme veya logout’u kurtarma kısayolu yapma. Kurtarma mevcut şifreleme/sahiplik politikasıyla yürür; pilot dağıtımı ancak tekrar test ve kayıtlı karar sonrası açılır.
- [ ] Yayın için exact aday, riskler, test kanıtları ve rollout/rollback adımlarını kullanıcıya sun; yayın yetkisi varsa sadece bu aday kullanılır.
- [ ] Yeni agent için kaynak yolları, SHA, dirty-tree koruması, yapılmış/yapılmamış testler ve devam sırasını yaz.

**G9 kabulü:** bütün zorunlu kapılar PASS olmadan genel release PASS yok. Kullanıcı/anahtar/sağlayıcı bekleyen kapı `BLOCKED`, eksik kapsama `PARTIAL`, release kararı `NO-GO` kalır.

### Ayrı kapsam / T13 — Gerçek kullanıcı kanıtıyla seçilecek genişlemeler

| Aday | Başlamadan gereken karar | Mühendislik/test etkisi |
|---|---|---|
| Priority/dueDate alanları | G1’de görev bulma ihtiyacı; veri otoritesi ve null/stale semantiği | Backend/shared projection, cache versiyonu, yetkiler, eski uygulamayla uyum, doğru timezone; mevcut `updatedAt` yeni alan değildir |
| Kalıcı vardiya devri | Gerçek iki taraflı prosedür, sorumluluk/ack semantiği | Schema/API/rol/denetim izi/offline çakışma; migration öncesi ayrıca onay |
| Requester asset seçimi/foto | Gizli asset verisini açmadan ilişkilendirme ve kanıt politikası | Güvenli arama/identifier sözleşmesi, foto güvenliği, request yetkileri |
| Offline yeni talep / offline QR | İş değeri ve hangi kayıtların güvenle cihazda tutulacağı | Device lease, encrypted draft, queued operation türü, replay ve authz değişimi |
| Kayıtlı şifreli kanıt önizlemesi | Mevcut güvenli decrypt/preview API varlığı, kullanıcının tekrar görme ihtiyacı | Plaintext ömrü, thumbnail cache, ekran koruması, lock/logout/scope değişiminde cleanup; yeni API ise ayrı güvenlik incelemesi |
| Sesle giriş / AI destek | Gürültü, dil, privacy ve hata düzeltme ihtiyacı | Sağlayıcı/maliyet/onay, gerçek transkript testleri; tahmin veya otomatik bakım onayı yok |

Bu adaylar core UI redesign’ın kabul şartı değildir. Seçilmezlerse ekranlarda mevcut olmayan alan, bağlantı veya capability gösterilmez.

## 12. Genel test stratejisi ve çalıştırma planı

### 12.1 Başlangıç test envanteri ve kanıt ayrımı

İncelenen native kaynakta **43 kernel, 29 component, 32 contract ve 2 unit test dosyası**, ayrıca **10 Maestro YAML** var. Bunlar dosya sayılarıdır; bu oturumda geçen test sayısı değildir. Maestro’daki multipart akışı iki checkpoint içerir.

Mevcut native akışlar: offline submit, durable relaunch, reconnect→APPLIED receipt, read-only/privacy, multi-work/facility isolation, multipart checkpoint, relaunch/conflict, supervisor approval, device/deep-link/development push recovery ve accessibility/RTL/phone-tablet. Yeni tasarım bunların yerine daha küçük bir happy-path demo koymayacak.

Tarihsel 08.09 raporunda Android’de 10/10 UI akışı geçmesine rağmen son PostgreSQL native evidence kontrolü başarısızdı; iOS’ta hesap yönlendirme sorunu ve eksik koşular vardı. Kaynak düzeltmesinin geçmiş native başarısızlığını geriye dönük PASS yapmadığı korunacak. Bu plan güncel candidate receipt’lerini yeniden çalıştırmadı.

### 12.2 Test katmanları

| Katman | Amaç | PASS kanıtı | Kanıtlamadığı şey |
|---|---|---|---|
| Saf policy / unit | Süre/tercih, mapping, bilinmeyen durum | Deterministik beklenti ve doğal exit 0 | Native frame, kamera, gerçek auth |
| Component | Eylem, odak, disabled/busy, state değişimi | Gerçek bileşen etkileşimi; semantik assertion | Fiziksel ekran okuyucu ve native render performance |
| Kernel / contract | Yetki, scope, queue, evidence, i18n ve release boundary | Mevcut pozitif/negatif sözleşmeler | Üretim cihaz/sağlayıcı davranışı |
| Backend entegrasyon | Gerçek transaction, receipt, audit ve kayıt doğruluğu | İzole PostgreSQL fixture + kesin DB assertions | Production drift yokluğu |
| Native E2E | iOS/Android gerçek app ağacı ve runtime | Maestro + test sonucu + immutable receipt + cleanup | Fiziksel sensör/biometri, APNs/FCM production, mağaza |
| Fiziksel cihaz | Kamera, gerçek airplane mode, a11y, performans | Cihaz/OS/build kimlikli video ve profiler ölçümü | Tüm cihazlar veya tüm kullanıcılar |
| Kullanıcı testi | Görev başarısı, durum anlama, kayıt yükü | Rol bazlı gözlem ve ham pay/payda | Güvenlik ve backend izolasyonu |
| Signed release / store | Dağıtılacak binary ve dış servisler | İmzalı artifact hash’i, dağıtım/güncelleme ve mağaza kanıtı | Sadece kaynak exportuyla sağlanamaz |

### 12.3 Cihaz, dil ve durum matrisi

Önce mevcut minimum OS politikası ve pilot cihaz envanteri doğrulanır; burada belirli bir modelin desteklendiği uydurulmaz.

| Boyut | Zorunlu örnekler | Kapsama yöntemi |
|---|---|---|
| Telefon | Desteklenen küçük/eski iPhone; güncel iPhone; düşük/orta sınıf 60Hz Android; güncel Android | Kritik P0/P1 akışların hepsi; 120Hz cihaz varsa ek ölçüm |
| Tablet | iPad ve Android tablet; landscape; split view | Ana iş, kayıt, kanıt, onay, navigation ve klavye |
| Boyut | 320/360/393/430 mantıksal genişlik; 768/820 tablet; 480’den kısa görünüm; desteklenen foldable | Gerçek OS viewport + bileşen stress ölçüsü ayrı |
| Metin/dil | %100/%150/%200; EN/TR/DE/AR; 11 dil parity | Kritik ekranlarda full; kalan dillerde layout/string smoke |
| Görünüm | Light/dark; increased contrast/bold text desteklenen sistemlerde | Eylem/hata/durum/overlay ölçümü |
| Hareket/erişilebilirlik | System motion on/off, app reduce; live OS change; VoiceOver/TalkBack | Kritik işlerin normal ve reduced varyantı |
| Ağ | Online, gerçek offline, yavaş/kayıplı ağ, flapping, timeout, reconnect | Yerel kayıt, retry, duplicate ve stale sonucu |
| Hesap/cihaz | FULL, read-only grace, reauth, expired/revoked device, mobile killswitch | Her biri animasyon ortasında da uygulanır |
| Veri | 0/1/50 listeler; 500 sentetik stress; 3/20/50 soru; uzun metin/foto | Production sınırı ile stress fixture ayrılır |
| Operasyon | Tek el, uygun eldiven, parlak/loş ortam, güvenli koşulda kesinti | Katılımcı ve gerçek cihazla gözlem; güvenlik prosedürü ihlal edilmez |

Tam Kartezyen çarpım gereksizdir. P0 güvenlik/veri durumları iki platformda tüm ilgili rollerde; diğer kombinasyonlar risk bazlı pairwise seçilir. Kapsam dışı kombinasyonlar matriste açık kalır.

### 12.4 Somut regresyon senaryoları

**Şiddet:** P0 yayın engeli; P1 temel akış engeli; P2 ikincil iyileştirme. Her testin kaydı: `ID + SHA/tree + build hash + cihaz/OS + fixture + adımlar + beklenen/gerçek + kanıt + sonuç`.

| ID | Senaryo / eylem | Beklenen sonuç | Katman / öncelik |
|---|---|---|---|
| Q01 | Kart aç, yalnız prosedürü oku, geri dön | İş/süre/kayıt kendiliğinden başlamaz | Component + native / P0 |
| Q02 | Aynı submit’e art arda 10 kez dokun | Tek iş operasyonu; duplicate receipt/audit yok | Kernel + DB + native / P0 |
| Q03 | Cevap kaydederken sonraki adım/geri | Guard devam eder; kalıcı olmayan cevap başarı görünmez | Component + native / P0 |
| Q04 | Yerel cevap/foto sonrası app kill→relaunch | Aynı yetkili taslak ve doğru adım geri gelir | Native + DB / P0 |
| Q05 | QUEUED/ACCEPTED durumunda animasyonu bitir | “Sunucuya kaydedildi/tamamlandı” oluşmaz | Component + native / P0 |
| Q06 | Mixed batch: biri APPLIED, biri conflict | Genel tam başarı yok; her iş doğru durumu gösterir | Contract + DB + native / P0 |
| Q07 | Morph sırasında tesis A→B | A verisi/snapshot anında kalkar; B’de A taslağı yok | Component + native video / P0 |
| Q08 | Morph sırasında logout/device revoke | Privacy boundary kapanır; eski ekran/callback geri gelmez | Kernel + native / P0 |
| Q09 | Motion açıkken token/lease expire | Domain yazısı reddedilir; yeniden giriş/online gerekliliği açık | Contract + native / P0 |
| Q10 | TECHNICIAN başka kullanıcıya atanmış iş linki açar | Yetkili veri dönmez; UI güvenli hata gösterir | API + native / P0 |
| Q11 | Başka şirket/tesis QR veya deep link | Kimlik/metadata/önizleme sızmaz; yetki kontrolü atlanmaz | API + native / P0 |
| Q12 | VIEWER/REQUESTER gesture veya deep link ile yazı/onay dener | Sunucu reddeder; görünür UI yetenek sunmaz | API + native / P0 |
| Q13 | REQUESTER başka kişinin talebini açar | Kendi talep kapsamı korunur; iç not/maliyet/teknisyen görünmez | API + component / P0 |
| Q14 | Supervisor onayında bağlantı gider/veri değişir | Sahte onay yok; online/stale/409 davranışı açık | API + native / P0 |
| Q15 | Foto capture sırasında geri/tesis değişimi | Owner/capture guard korunur; dosya yanlış işe bağlanmaz | Native + evidence assertions / P0 |
| Q16 | Bozuk/büyük JPEG, metadata, disk dolu | Güvenli hata; geçersiz evidence sayılmaz; yarım state başarı değil | Unit + native / P0 |
| Q17 | Reauth ekranında hızlı giriş/geri/route değişimi | Sonsuz redirect, redbox, auth ekranından kaçış yok | Gerçek router + native / P0 |
| Q18 | Android 100 hızlı detay/geri ve modal kapanışı | Native crash/ANR/mounting error yok; stack koruması sürer | Fiziksel Android + log / P0 |
| Q19 | 480 altı yükseklik, keyboard resize, landscape | TypeError/crash yok; CTA ve içerik erişilebilir | Component + native / P0 |
| Q20 | Mobil/field killswitch işlem ortasında kapanır | Yetki yeniden kontrol edilir; yeni yazı yapılamaz | API + native / P0 |
| Q21 | İlk sistem reduce sorgusu gecikir, event daha önce gelir | Yeni tercih eski sorgu tarafından ezilmez; bilinmeyende hareket yok | Unit/provider / P1 |
| Q22 | OS Reduce Motion uygulama açıkken açılır | Aktif animasyon güvenli biter/iptal olur; state ve işlev aynı | Fiziksel iOS/Android / P1 |
| Q23 | App reduce açık, OS motion açık | App tercihi korunur; konumsal motion yok | Component + native / P1 |
| Q24 | Screen reader ile kart→detay→sheet→geri | Tek içerik okunur; odak doğru hedefe ve geri açana döner | VoiceOver/TalkBack / P1 |
| Q25 | Checklist durumu hızlı değişir | Duyuru yağmuru yok; hata ve son durum kaçmaz | Ekran okuyucu / P1 |
| Q26 | %200 font, uzun TR/DE, en küçük telefon | Kontrol/metin kesilmez; scroll/CTA erişilebilir | Native screenshot + görev / P1 |
| Q27 | AR RTL, sayısal ölçüm ve ekipman kodu | Yön/sayı/birim tutarlı; restart/rollback güvenli | Component + native / P1 |
| Q28 | Girişte AutoFill, password manager, Next/Go | Etiket/klavye/CTA doğru; hata yeniden denemeyi engellemez | Fiziksel cihaz / P1 |
| Q29 | 0 kayıt / ilk yükleme / hata / stale cache | Durumlar farklı ve anlamlı; empty state yanlış “iş yok” demez | Component + native / P1 |
| Q30 | 50 limit ve sonraki sayfa; veri artışı | Eksik liste tüm veri gibi sunulmaz; tekrar/atlama yok | Query + API + native / P1 |
| Q31 | 500 fixture listesi, filtreleme ve hızlı scroll | Ölçülen frame/bellek bütçesi; her satır yeniden animasyona girmez | Release profiler / P1 |
| Q32 | 20/50 checklist; ileri-geri, yardım açma | Cevap/ilerleme doğru; görev yükü baseline’a göre azalır | Component + kullanıcı / P1 |
| Q33 | Kamera reddi/iptal/bozuk etiket/düşük ışık | Açık alternatif ve geri dönüş; sonsuz scanner döngüsü yok | Fiziksel cihaz / P1 |
| Q34 | QR dış URL içerir | Otomatik dış tarayıcı veya yetkisiz kaynak isteği yok | Contract + native / P0 |
| Q35 | Online requester submit timeout; tekrar dene | Sonuç belirsizse açık durum; güvenli retry/idempotency sözleşmesi | API + native / P0 |
| Q36 | Offline requester veya onay eylemi | Desteklenmeyen offline işlem kuyruklanmaz; neden açıklanır | Contract + native / P1 |
| Q37 | Telefon çağrısı/background, 10 dakika sonra dönüş | Draft ve bağlam sürer; eski animasyon dizisi oynatılmaz | Fiziksel cihaz / P1 |
| Q38 | Ağ gidip gelirken foto/iş kuyruğu | Kontrollü retry; CPU/battery loop yok; duplicate yok | Native + DB + profiler / P0 |
| Q39 | Signed eski sürümden adaya güncelleme, pending queue | Şifreli kayıt ve sahiplik korunur; veri kaybı yok | Fiziksel signed build / P0 |
| Q40 | Hareketli UI’den önceki sunuma rollback | Pending queue/draft/receipt bozulmaz; güvenli state görünür | Candidate rollback / P0 |
| Q41 | Light/dark/pressed/error/overlay contrast | Belirlenen contrast ve non-color cues geçer | Ölçüm + native / P1 |
| Q42 | Gesture kullanmadan bütün kritik görevler | Görünür düğme alternatifiyle tamamlanır | Kullanıcı + a11y / P1 |
| Q43 | İş kapandı ama ekipman operasyon durumu farklı | UI ekipmanı otomatik güvenli/çalışır ilan etmez | Contract + kullanıcı / P0 |
| Q44 | Son durum etiketi kullanıcıya sorulur | Yerel/server/onay ayrımını kendi sözcükleriyle açıklar | Kullanıcı / P1 |
| Q45 | Gemi ve kara tesisi arasında yetkili geçiş | Sector terminolojisi/feature görünürlüğü doğru; veri sızıntısı yok | Contract + native / P0 |
| Q46 | Tarih/saat dilimi/device saat değişimi | Doğrulanmış tarih anlamı korunur; lease otoritesi etkilenmez | Kernel + native / P0 |
| Q47 | Gerçek push gelir, session expired veya device revoked | Güvenli reauth/ret; payload gizli içerik açmaz | Gerçek APNs/FCM + cihaz / P0 |
| Q48 | Hesap silme talebi beklemede | Tamamlandı denmez; gerçek takip durumu ve gereken eylem görünür | Component + native / P1 |
| Q49 | Vardiya devri özetinden sonraki ekip işi açıklar | Engel, sonraki eylem, sorumlu ve güncellik doğru anlaşılır | İki taraflı pilot / P1 |
| Q50 | Animasyon kapalı/açık eşdeğer görev karşılaştırması | Anlama kaybı yok; gereksiz bekleme/dokunuş eklenmez | Native + kullanıcı / P1 |

### 12.5 Performans bütçeleri

Hedefler proje önerisidir; mevcut ölçüm sonucu değildir. Aynı cihaz/OS/fixture, aynı build ayarı ve kontrollü ağ koşulunda baseline ile karşılaştırılır. Önce ısınma turu, sonra kritik etkileşim başına **30 tekrar** alınır; normal/reduced motion ayrı raporlanır. Startup için soğuk/sıcak başlangıç koşulları açıkça ayrılır.

| Ölçüm | Başlangıç kabul hedefi | Araç / yorum |
|---|---|---|
| 60Hz frame | Kritik etkileşimde p95 UI frame ≤16.7ms ve jank oranı <%5 hedefi | Android System Trace/Perfetto, iOS Instruments; JS/UI maliyeti ayrı |
| 120Hz | Cihaz gerçekten 120Hz çalışıyorsa 8.3ms frame bütçesi ayrıca raporlanır | 60Hz sonucunu 120Hz PASS diye sunma |
| Dokunma geri bildirimi | p95 ilk görsel feedback ≤100ms | Video timestamp + native trace; animasyon bitiş süresi değildir |
| Cached iş açma | p95 kullanılabilir içerik ≤1s | Offline hazır kayıt, cold/warm ayrı |
| Başlangıç | Desteklenen minimum cihazda cold p95 ≤2.5s; warm p95 ≤1s hedefi | Splash animasyonu süreyi yapay uzatmaz; baseline yetersizse ayrı optimizasyon |
| Bellek | 100 aç/geri sonunda sürekli büyüme yok; aynı testte baseline peak artışı ≤%10 hedefi | Evidence boyutu/thumbnail cache sabit; heap/native bellek ayrı |
| Uzun işler | Scroll/typing sırasında yeni >100ms UI/JS blokları yok | Foto işleme/SQLite/network ile birlikte ölç |
| Pil/termal | 30 dakikalık standart vardiya senaryosunda yeni sürekli CPU loop veya termal uyarı yok | Aynı parlaklık/ağ/cihaz; batarya yüzdesinden tek başına ince fark sonucu çıkarma |
| İstek sayısı | Sunum hareketi nedeniyle yeni API/poll isteği yok | Trace/request count; kritik retry kontrol altında |
| Güvenilirlik | Geçiş stress, kill/relaunch ve güncellemede crash/ANR/veri kaybı 0 | Native log + durable state + DB kanıtı |

Baseline minimum cihazda hedefe ulaşamıyorsa release öncesi karar kaydı gerekir: daha düşük maliyetli motion, mevcut performans açığının kapatılması veya açık destek politikası kararı. Test sonucunu yeşile çevirmek için eşik sonradan keyfi değiştirilmez.

Resmi teknik dayanak: release build’de ölçüm ve 60Hz frame bütçesi için [RN Performance](https://reactnative.dev/docs/performance); ölçüm araçları için [RN 0.86 profiling](https://reactnative.dev/docs/0.86/profiling); transform/opacity ve layout maliyeti için [Reanimated performance](https://docs.swmansion.com/react-native-reanimated/docs/guides/performance/). Spring spatial/effects ayrımına ilişkin referans: [Material resmi motion dokümanı](https://github.com/material-components/material-components-android/blob/master/docs/theming/Motion.md).

### 12.6 Mevcut doğrulanmış source komutları

Aşağıdakiler incelenen native repository’nin root’unda çalıştırılacak komutlardır; bu plan hazırlanırken çalıştırılmadılar. T00’da yeni checkout HEAD’i ve scripts tekrar doğrulanır. Bazı mobile script’ler shared build veya eksik bağımlılık kurulumunu tetikleyebilir; ortam hazırlığı loglanır, secret değerleri yazdırılmaz.

```bash
cd /Users/kaantufan/Desktop/Projects/Neryth/00-source/mobile-v2-recovery-20260905/source
npm run quality:mobile
npm run build:mobile:contracts
npm run verify:assets --prefix mobile
npm run verify:e2e-release-boundary --prefix mobile
npm run verify:release-config --prefix mobile
npm run build:design-preview --prefix mobile
```

`quality:mobile` typecheck, lint, unit/kernel/component/contract kontrollerini birleştirir. Beklenen sonuç her komutta doğal exit 0 ve raporda exact test toplamı; eski sayılar kopyalanmaz. `build:design-preview` sonucu sentetik RN Web sunumunun derlenmesini kanıtlar, native build’i değil.

**Uygulama sırasında** üstteki `cd` yolu yeni izole checkout ile değiştirilir; korunmuş recovery kaynağı üzerinde değişiklik/test çıktısı biriktirilmez. Her küçük patch’te ilgili mevcut test altkümesi, faz sonunda full `quality:mobile` çalıştırılır. Başarılı full suite yeni değişiklik veya yeni bulgu yokken sebepsiz tekrar edilmez.

### 12.7 Native E2E komutları

Temiz immutable candidate, kendine ait süreçler ve izole test PostgreSQL’i kullanılır. Production/shared DB veya SSH tüneli bu kapı için kullanılmaz. Harness’in preflight/owner/cleanup kuralları okunmadan koşu başlatılmaz.

```bash
scripts/mobile-e2e/run-local.sh --android-emulator --device-profile phone
scripts/mobile-e2e/run-local.sh --ios-simulator --device-profile phone
scripts/mobile-e2e/run-local.sh --android-emulator --device-profile tablet
scripts/mobile-e2e/run-local.sh --ios-simulator --device-profile tablet
```

Koşular harness kaynak/sahiplik kurallarına göre sırayla yürütülür; ortak simulator veya port kullanan koşular gelişigüzel paralelleştirilmez. Beklenen sonuç UI akışları + son DB/evidence/audit kontrolleri + canonical receipt + cleanup kapanışıdır. `10/10 UI PASS` tek başına native genel PASS değildir.

Kaynak rehber: [native-development-e2e.md](/Users/kaantufan/Desktop/Projects/Neryth/00-source/mobile-v2-recovery-20260905/source/docs/reports/mobile-release/native-development-e2e.md). Yeni motion YAML’ları owner harness’e tanıtılır; mevcut canonical manifest/test sayısı varsayımları incelemeden gevşetilmez. Hata çıktısında test fixture dışında veri/credential saklanmaz.

### 12.8 Backend, web ve genel ürün regresyonu

UI-only değişikliklerde bile release adayı tüm repo kalite kapılarını geçmelidir. Backend/projection değişirse ilgili API, scope ve offline contract testleri patch seviyesinde de zorunlu olur. Aşağıdaki komutlar **son entegre candidate** üzerinde, test ortamı doğrulandıktan sonra çalıştırılır:

```bash
npm --prefix backend run lint
npm --prefix backend exec -- tsc --noEmit
npm --prefix backend test
npm --prefix backend run build
npm --prefix frontend run lint
npm --prefix frontend test
npm --prefix frontend run build
npm run check:i18n-leak
node scripts/check-i18n-parity.js --strict
npm run check:raw-sql
npm run check:upsert
npm run test:e2e
```

- Frontend build typecheck + Vite build içerir; native locale parity ayrıca mobile contract suite’inden doğrulanır. Web parity’nin geçmesi mobile parity kanıtı değildir.
- Root `test:e2e` canonical Playwright config ile yalnız yetkili test ortamında çalışır; browser preview testi yerine kullanılmaz.
- CI’de lint/typecheck, backend/frontend test, build, docker, security-scan ve i18n jobs exact candidate üzerinde kapanır. `npm audit`/Trivy sonucu mevcut repo politikasına göre değerlendirilir; test config’i veya gate düşürülmez.
- Genel ürün smoke kapsamı: giriş/refresh/2FA, iş emri liste/oluştur/detay/durum/yorum/kanıt, varlık/QR, talep, PM schedule rol sınırları, stok/maliyet gizliliği, bildirim/deep link, doküman/kılavuz, rapor erişimi ve AI/RAG şirket+tesis filtresi. Bu yüzeylere yeni özellik eklenmez; mobil değişimin regresyonu araştırılır.
- Yük testi staging/izole ortamda, ölçülmüş pilot eşzamanlı kullanıcı ve veri büyüklüğüyle yapılır. Keyfi “1000 kullanıcı hazır” iddiası yok. Sync reconnect sırasında backend latency/error, DB sorgu ve queue birikimi baseline ile karşılaştırılır.
- Migration gerekiyorsa önce tasarım/geri dönüş planı ve açık kullanıcı onayı gerekir; baseline migration veya `migration_lock.toml` değiştirilmez.

### 12.9 Kusur yönetimi ve test artefaktları

Her defect için: tekrar adımları, role/facility/network, exact SHA, beklenen/gerçek, ilk başarısız kanıt, şiddet, sahibi, düzeltme commit’i ve tekrar test kanıtı. Fail log’ları silinmez; bir sonraki PASS ayrı kayıt olur. “Flaky” etiketi sorunu kapatmaz; tekrar stratejisi ve kök neden kaydedilir.

Önerilen kanıt düzeni yeni çalışma alanında `docs/mobile-uiux/2026-09-22/` altındadır: `baseline.md`, `research-findings.md`, `screen-state-inventory.md`, `motion-spike.md`, `accessibility.md`, `performance.md`, `test-matrix.md`, `pilot-results.md`, `release-decision.md`, `evidence-manifest.json`. Büyük native kanıtlar mevcut harness dizininde kalır; manifest bunlara hash ve kaynak kimliğiyle bağlanır. Bu dosyalar planın gelecekteki çıktılarıdır; şu an oluşturulmuş gibi sunulmaz.

## 13. Ölçülebilir ürün ve UX başarı hedefleri

Bu sayılar **hedef**, mevcut sonuç değildir. Her ölçümde rol, görev, cihaz ve pay/payda yazılır; örneğin yalnız “%90” yerine “9/10 görev”. Fiziksel bakım süresi uygulama veri girişiyle karıştırılmaz.

| Metrik | Nihai pilot hedefi | Nasıl ölçülecek? |
|---|---|---|
| Kritik görev başarısı | ≥%90 yardımsız; yanlış varlık/tesis/yanlış onay kritik olayı 0 | Rol ve görev bazlı pay/payda; P0 hata görsel beğeniyle dengelenmez |
| Doğru işe ulaşma | Giriş yapılmış, uygun veri hazırken p50 ≤15sn | Eşdeğer baseline/candidate görevi; başarısız denemeler ayrı |
| Basit online talep | Mevcut desteklenen alanlarla p50 ≤60sn | Foto/asset seçimi eklenmemiş sürümün gerçek senaryosu |
| Aktif veri girişi yükü | Baseline’a göre medyan ≥%25 azalma; doğruluk düşmez | Fiziksel iş, düşünme ve zorunlu kanıt süresi ayrı |
| Kayıt durumu anlama | Yerel/server/onay ayrımı ≥%90 doğru | Kendi sözcükleriyle açıklama, yönlendirmesiz sorular |
| Görev kolaylığı | Görev sonrası 1–7 ölçekte medyan ≥6 hedefi | Başarı ve süreyle birlikte; tek başına release ölçütü değil |
| Devir anlaşılırlığı | Kritik açık iş/engel/sorumlu/sonraki adım atlama 0 | Gelen kişi gidenin açıklaması olmadan özeti yorumlar; gerçek prosedür korunur |
| Kayıt dayanıklılığı | Tanımlı kill/relaunch/update testlerinde kayıp/duplicate 0 | Teknik kanıt; yalnız kullanıcı beyanı değil |
| Reduced-motion eşdeğerliği | Kritik işlev kaybı 0 | Normal ve azaltılmış modda aynı görevler |
| Aynı vardiyada kayıt | Pilottaki uygun işlerin ≥%80’i; baseline’a göre iyileşme | Uygun iş tanımı önceden sabit; kişisel performans sıralaması yapılmaz |
| İkinci kez kayıt | Kâğıt→sonradan CMMS aktarım sıklığı baseline’dan azalır | Günlük/oturum gözlemi; müşteri zorunlu defterleri keyfi kaldırılmaz |

**Minimum analitik sözleşmesi önerisi:** görev açıldı, adım kaydı doğrulandı, yerel kayıt doğrulandı, kuyruklandı, APPLIED alındı, hata kategorisi gösterildi, görevden geri dönüldü. Toplanan alanlar görevi ölçmek için gereken minimum süre/sonuç/kaba cihaz sınıfı olmalı. Not, foto, kişi adı, gemi konumu veya hassas bakım içeriği analytics’e taşınmaz. Var olan telemetry/politika incelenmeden yeni SDK veya dış gönderim eklenmez; analiz gerekiyorsa başlangıçta anonim araştırma kayıtları kullanılır.

## 14. Takvim, bağımlılıklar ve karar sırası

Tahmin; 1 UX/araştırmacı, 2 mühendis ve test döneminde aktif 1 QA ile **6–9 takvim haftası**, yaklaşık **40–60 kişi-gün** çekirdek tasarım/geliştirme/test eforudur. İki haftalık saha pilotu bu takvimin içinde planlanır; gemi erişimi, dış servis/signing ve tarihsel native blokajlar takvimi uzatabilir. Bu bir teslim sözü değildir. T13 genişlemeleri ve mağaza inceleme süresi dahil değildir; tek mühendisle paralellik azalır ve takvim yeniden hesaplanır.

| Dönem | İş | Kritik bağımlılık / karar |
|---|---|---|
| 1. hafta | T00 baseline; T01 saha gözlemi ve görev modeli | Doğru kaynak, test ortamı, katılımcı erişimi |
| 2. hafta | T01 ilk tur; T02 üç tasarım; T03 native motion spike | Kullanıcı görsel seçimi; Android crash koruması |
| 3. hafta | T04 primitives; T05 shell ve T06 iş listesi | Policy ve gerçek data contract; tek token/i18n sahibi |
| 4–5. hafta | T07 execution/evidence, T08 sync/onay, T09 field ekranları | Güvenli runtime entegrasyonu; tekrar kullanıcı turu |
| 5–6. hafta | T10 full QA, fiziksel cihaz ve performance | Native kanıt + a11y; güvenlik/veri kusuru 0 |
| 6–8. hafta | T11 iki haftalık gemi pilotu + kara karşılaştırması | Teknik kapıları geçen build, saha operasyon takvimi |
| 8–9. hafta | T12 düzeltme tekrarları, final candidate ve release kararı | Exact SHA/binary; signing/sağlayıcı/store ayrıca |

### Paralel işlerin sınırları

- Araştırma ve kaynak analizi paralel; tasarım seçimi ve motion spike birbirini besler.
- Token/primitives dondurulmadan herkes kendi animasyon sistemini yazmaz.
- UI işi ile backend genişlemesi farklı görev/commit olur; ikisinin başarısı ayrı ölçülür.
- Güvenlik/runtime gözden geçiren kişi presentation sahibinden bağımsız inceleme yapar; bir görsel PR’nin veri otoritesini değiştirmediğini kontrol eder.
- Aynı simulator/DB/port kullanan native koşular sahiplik planı olmadan paralel çalıştırılmaz.

### Risk kaydı

| Risk | Erken sinyal | Önlem / karar |
|---|---|---|
| Yanlış eski mobil tabanını yeniden tasarlama | Ana repoda Expo eski prototip | T00 exact recovery SHA; izole candidate |
| Android Fabric mounting crash | Hızlı geçişte native hata/ANR | Stack koruması, ekran içi spike, native stress |
| Motion callback ile sahte başarı | QUEUED/ACCEPTED sonrası checkmark | Exhaustive state mapping; onEnd domain write yasağı |
| Eski tenant/facility görüntüsünün overlay’de kalması | Logout/switch sırasında eski kart | Güvenli root, scope invalidation’da anında kaldırma |
| Görsel güzellik için operasyon alanlarını uydurma | Priority/dueDate/foto request sözleşmede yok | Null/absence dürüstlüğü; T13 ayrı kapsam |
| Guided akışın tecrübeli kullanıcıyı yavaşlatması | Fazla dokunuş, kâğıda dönüş | B yönünü C/compact ile karşılaştır; kritik adımları atlamadan yoğunluk ayarı |
| Kısa ekran/keyboard crash veya örtüşme | <480 ölçü, sabit footer | Responsive helper testi, gerçek safe-area/keyboard |
| Offline sınırlarının yanlış vaat edilmesi | QR/request/approve çevrimdışında aktif | İşlem bazlı yetenek matrisi; açık alternatif |
| Saha örnekleminin dar kalması | Yalnız bir gemi/aynı deneyim düzeyi | Kara karşılaştırma, iki gemi/ekip hedefi, sınırı açık rapor |
| Native geçmeden “bitti” denmesi | Browser görüntüsü/source test yeterli sanılıyor | Ayrı source/native/device/store gates |
| Dataless veya taşınmış kanıt yolları | Okuma takılması, eski `/Developer/` yolu | Envanter/hafif stat, gerekirse kontrollü yeniden eşleme; silme yok |
| Takvimde scope büyümesi | UI işine handover/AI/offline request eklenmesi | T13 ürün kararı ve ayrı tahmin; core roadmap korunur |

## 15. Kaynaklardan kararlara izlenebilirlik

| Karar | Araştırma dayanağı | Yerel dayanak | Görev / test |
|---|---|---|---|
| Görev odaklı kompakt ana ekran | D01/D02, MaintainX/Fiix kartları | U01/U02/U03 | T01/T02/T05/T06; Q29–Q32 |
| Kart→detay, panel ve durum morphing | D03/D05/D06; Apple/Material/NN/g | U06/U07/U09 | T03/T04/T06/T08; Q18/Q21–Q24/Q50 |
| Üç eksenli durum sunumu | Rakip offline belgeleri, NN/g kesintiler | U05/U10/U12; gerçek receipt tipleri | T07/T08; Q04–Q09/Q38/Q44 |
| Denizcilik ilk pilot | Kullanıcının açık seçimi; HSE devir ilkesi | Per-facility sector ve RBAC | T01/T11; Q43/Q45/Q49 |
| Rol odaklı navigasyon/requester | MaintainX/UpKeep belgeleri | Native/backend field guards | T05/T09; Q10–Q14/Q35/Q36 |
| Erişilebilir hareket | Apple/W3C/RN/Reanimated | Mevcut system/reduce ve tokens | T04/T10; Q21–Q28/Q41/Q42 |
| Fiziksel performance kapısı | RN/Reanimated resmi guidance | Android stack koruması, liste yapısı | T03/T10; Q18/Q31/Q37/Q38 |

Ek yöntem kaynakları: [NN/g motion’un UX amacı](https://www.nngroup.com/articles/animation-purpose-ux/), [kesinti ve bekleme tasarımı](https://www.nngroup.com/articles/designing-for-waits-and-interruptions/), [saha çalışmaları](https://www.nngroup.com/articles/field-studies/), [Apple Motion](https://developer.apple.com/design/human-interface-guidelines/motion), [Reanimated erişilebilirlik](https://docs.swmansion.com/react-native-reanimated/docs/guides/accessibility/). Bu kaynaklardan alınan genel ilkeler Neryth’e uyarlanmış tasarım önerileridir; Neryth’te yapılmış kullanıcı testi gibi sunulmaz.

## 16. Planın doğrulanması ve sonraki somut adım

**Bu oturumda tamamlanan:** native source/HEAD/status ve test komutu incelemesi; mevcut iki ekranın görsel değerlendirmesi; 7 doğrudan Dribbble shot araştırması ve ilk 3’ünde tarayıcı görsel incelemesi; resmi rakip/platform/erişilebilirlik kaynaklarının incelenmesi; denizcilik ilk pilot kararının kullanıcıdan alınması; bu dosyanın yazılması.

**Bu oturumda yapılmayan:** uygulama kaynak kodu değişikliği, yeni mockup/prototype, kullanıcı görüşmesi, native cihaz/simulator testi, unit/build/lint çalıştırılması, production/mağaza veya dış hizmet değişikliği. Test tablolarındaki bütün sonuçlar henüz hedef/plan niteliğindedir.

**Belge kalite kontrolü — PASS:** 47 benzersiz web kaynak bağlantısı ve 7 Dribbble shot envanteri; 5 yerel bağlantının hedefleri mevcut; 14 görev, 14 motion örüntüsü ve 50 test senaryosu tanımlı. Markdown tablo sütunları/kod blokları ve placeholder taraması kontrol edildi. Bağımsız kaynak tutarlılığı incelemesinden gelen kanıt durumu, şifreli önizleme, `updatedAt`, OS reduce testi ve rollback düzeltmeleri işlendi. Ana reponun önceden staged 31 dosyası ve Git index’i hash karşılaştırmasında değişmedi. Bu belge kontrolü uygulama kalite kapısı değildir.

**Plan tamamlanma kontrolü:**

- [x] İstenen mobil UI/UX yenilemesi bütün mevcut yüzeylerle tanımlandı.
- [x] Animasyon/morphing kataloğu, teknik yaklaşım ve reduced-motion eşleri belirtildi.
- [x] Dribbble araştırması doğrudan shot bağlantıları ve erişim sınırlarıyla verildi.
- [x] Denizcilik ilk pilot + sektörler arası ortak çekirdek açıklandı.
- [x] Kaynak tabanı, mevcut veri/yetki sınırları ve Android riskleri doğrulandı.
- [x] Fazlar, dosya sahipliği, kabul kapıları ve 50 test senaryosu yazıldı.
- [x] Genel ürün regresyonu, fiziksel cihaz, kullanıcı pilotu ve release ayrıldı.
- [x] Önerilen yeni özellikler core UI kapsamından ayrı karar listesine alındı.

**Sonraki adım:** T00 baseline doğrulamasıyla T01 saha araştırmasını başlat; ardından T02’de aynı görev akışını gösteren üç görsel yönü hazırlayıp seçilen yönü native motion spike ile doğrula. Kullanıcı bu oturumda plan istemiştir; uygulama fazları bu belgeyle tamamlanmış veya başlamış sayılmaz.
