# 00 — Yönetici Özeti

Tarih: 14 Kasım 2026 · Dal: `audit/full-system-audit-20261114` (9 commit, taban `53d6ee9f`) · Pull request: https://github.com/kaantufan/ship_maint/pull/29

**Prod'a hiçbir şey deploy edilmedi.** Sunucuda, Cloudflare'de, Hostinger'da, DNS'te ya da prod veritabanında hiçbir ayar veya kayıt değiştirilmedi; erişimlerin tamamı salt-okunurdu. Buradaki "düzeltildi" ifadesi "denetim dalında düzeltildi ve testle doğrulandı" demektir.

Bu belge sonuçların özetidir. Ayrıntı ve kanıt için: [02 Güvenlik](02_SECURITY_AUDIT.md) · [03 Veritabanı](03_DATABASE_AUDIT.md) · [04 Fonksiyonel](04_FUNCTIONAL_AUDIT.md) · [05 Performans](05_PERFORMANCE_REPORT.md) · [06 UI/UX](06_UI_UX_AUDIT.md) · [07 SEO ve pazarlama](07_SEO_MARKETING_PLAN.md) · [08 Uygulama günlüğü](08_IMPLEMENTATION_LOG.md) · [09 Test sonuçları](09_TEST_RESULTS.md) · [10 Deploy ve geri alma](10_DEPLOYMENT_ROLLBACK_PLAN.md) · [11 Backlog](11_REMAINING_BACKLOG.md) · [12 İnceleme eki ve son doğrulama](12_POST_REVIEW_ADDENDUM.md). Belgeler arasında fark olursa en yenisi olan 12 geçerlidir.

## 1. Genel durum

Kod tabanı güvenlik açısından olgun: Critical bulgu yok, tenant'lar arası istismar edilebilir okuma ya da yazma bulunmadı. Asıl zayıflıklar başka yerde:

- **Yedekleme zinciri kırılgan.** Tek offsite kopya, IP izin listesine bağlı bir SSH çekimine dayanıyor; bu yüzden yaklaşık bir ay (6 Ekim – 5 Kasım) ve sonra 9–13 Kasım arasında offsite kopya oluşmamış.
- **Bazı modüller kodda var ama uçtan uca çalışmıyor:** SLA, sertifika/sörvey bitiş hatırlatmaları, operasyonel e-postalar, çalışma saatine göre otomatik iş emri, giden webhook'lar. Bunlar güvenlik açığı değil, ürün boşluğu; pazarlama metni bunları vaat etmemeli.
- **Süreç:** `main` dalı gerçek kod hattının 686 commit gerisinde ve korumasız; sürüm hattına giden PR'lar CI'sız birleşmiş.

Prod, sürüm dalının `7c7cff49` commit'inde çalışıyor (sunucuda doğrulandı); 6 container da sağlıklı, kaynak kullanımı düşük.

## 2. Bulunan en önemli açıklar

| Önem | Bulgu | Durum |
|---|---|---|
| High | Paylaşımlı girişte (`app.neryth.com`) hesap bazlı kilitleme yoktu; sınırsız dağıtık şifre denemesi mümkündü (AUTHN-01) | Düzeltildi |
| High | Offsite yedekler haftalarca oluşmamış (LIVE-01, DRILL-01) | Onay/altyapı kararı bekliyor |
| High | Planlı bakım üreticisi her gün aynı iş emrini yeniden oluşturuyordu (FUN-02) | Düzeltildi |
| High | İş emri durum değişikliklerinin geçmişi hiç yazılmıyordu (DB-01) | Web yolları düzeltildi; mobil ve silme açık |
| High | Gelen entegrasyon webhook'u CSRF'e takılıyor, tekrar teslimatta kopya iş emri oluşturuyordu (INT-02/04) | Düzeltildi |
| Medium | Aynı tenant içinde, atanmadığı tesisin sistem ve parçalarını QR etiket uç noktasından okuma (TEN-NEW-01) — denetimin yazdığı negatif testler buldu | Düzeltildi |
| Medium | API anahtarının 64 gizli karakterinden yalnızca 18'i doğrulanıyordu (AUTHN-03) | Düzeltildi |
| Medium | Prisma tenant uzantısında üç işlem tenant kapsamını atlıyordu; kodda kullanılmıyordu (TEN-03) | Düzeltildi |
| Medium | DMARC `p=none`; admin paneli internete açık; origin 80/443 herkese açık (LIVE-02/03/04) | Onay bekliyor |

Güvenlik kaydında toplam 80 bulgu var: 0 Critical, 7 High, 25 Medium, 46 Low, 2 Info.

## 3. Düzeltilen ve doğrulanan açıklar

Her biri, düzeltmeden önce başarısız olan ve sonra geçen bir regresyon testiyle doğrulandı:

- **Kimlik doğrulama:** paylaşımlı giriş kilidi; admin giriş/hatalarının denetim kaydı; seed betiğinin prod'da çalışmayı reddetmesi; hesap durumunun yalnızca doğru şifreden sonra açıklanması.
- **Tenant/RBAC:** QR tesis sızıntısı; Prisma uzantısındaki üç atlama ve "tanımsız işlemi reddet" varsayılanı; tesisten çıkarılan teknisyenin iş emirlerini görmeye devam etmesi; başka tenant'ın `facilityTypeId` değerinin kabul edilmesi.
- **Sıkılaştırma:** API anahtarı özeti; Socket.IO origin kontrolü; kimlik doğrulama öncesi JSON limiti (10 MB → 600 KB); AES-GCM etiket uzunluğu; `documentUrl` şema kontrolü.
- **Entegrasyon:** webhook CSRF muafiyeti, atomik ve tekrar korumalı işleme; Turnstile zaman aşımı.
- **Yeni negatif test paketi:** gerçek veritabanına karşı HTTP düzeyinde yaklaşık 40 kaynak türü için "B tenant'ı A'nın kaydını okuyamaz, değiştiremez, silemez" testleri.

Düzeltmeler ayrıca, onları görmemiş iki bağımsız inceleyiciden geçti. High/Critical kusur bulmadılar; buldukları 7 Medium'un 6'sı düzeltildi (ayrıntı: belge 12). Prod'da sorgulayarak doğrulanan: seed'deki sabit şifreli hesaplar prod veritabanında yok.

## 4. Çözülmemiş güvenlik riskleri

- **Offsite yedek aktarımı** IP izin listesine bağlı kaldıkça yeniden bozulacak (LIVE-01).
- **Nesne depolamadaki dosyalar** (dokümanlar, fotoğraflar) yedek setinin dışında görünüyor; bucket'ta sürümleme olup olmadığı doğrulanamadı (DRILL-03, erişim gerekiyor).
- **İki platform-admin hesabından birinde TOTP kapalı** (LIVE-13).
- **Sunucu, kernel ve `libc6` güncellemesi için 27 gündür reboot bekliyor** (LIVE-12).
- **Tenant kullanıcıları için MFA yok** (AUTHN-05); API anahtarlarının süresi dolmuyor ve kullanıcı pasifleşince iptal olmuyor (AUTHN-07).
- **Veritabanında RLS yok;** izolasyon yalnızca uygulama katmanında (TEN-06).
- **Kabul edilen risk:** bir kullanıcının e-postasını bilen biri o kullanıcının paylaşımlı girişini kilitli tutabilir. Hesap kilidinin bedeli budur; kalıcı çözüm MFA'dır.
- **Yalnızca kısmen doğrulananlar:** webhook imzasının ham gövde üzerinden doğrulanması uçtan uca HTTP ile denenmedi; Trivy imaj taraması çalıştırılamadı.

## 5. Veritabanı ve performans

- **Eklenen:** iş emri listesinin her sayfada kullandığı üç sütuna indeks (`20261114120000_work_order_child_indexes`). Prod verisinin yerel kopyasında yaklaşık 0,45 sn'de uygulandı; geri alma SQL'i hazır.
- **Düzeltilen:** zamanlayıcı artık tüm tenant'ların parçalarını tek sorguda belleğe almıyor, 500'lük gruplarla tarıyor.
- **Yeni bulgu:** prod veritabanının migration geçmişi repo ile birebir örtüşmüyor (repoda karşılığı olmayan 25 eski kayıt, şema sapması). Bir sonraki deploy'dan önce anlaşılmalı (DB-NEW-01).
- **Geri yükleme tatbikatı yapıldı ve başarılı:** en yeni şifreli offsite yedek çözüldü ve izole veritabanına hatasız yüklendi (111 tablo, canlı dökümle aynı içerik). Bu, sistem için ilk geri yükleme kanıtı.
- **Ölçülmeyenler:** API gecikmesi, sorgu süreleri ve Core Web Vitals. Prod'da yalnızca test verisi var; canlıya yük testi yapılmadı. İndeks bulguları bu yüzden "statik kanıt" düzeyinde.
- **Açık performans işleri:** ilk yüklemede 1,53 MB JavaScript (460 KB'lık ikon paketi dahil); landing HTML'inin sıkıştırılmadan ve önbelleksiz sunulması (Caddyfile değişikliği, onay gerekli); Postgres varsayılan bellek ayarları.

## 6. Çözülen fonksiyonel sorunlar

- Planlı bakım üreticisi artık aynı dönem için tek iş emri üretiyor; silinmiş iş emirleri, arşivli tesisler ve pasif şirketler doğru ele alınıyor; reddedilen bakım kaydı bir kez yeniden üretiliyor.
- Compliance ekranı %80'i "%1" gösteriyordu; düzeltildi.
- Kanban yalnızca ilk 20 kayıttan kuruluyor ve Draft sütununu göstermiyordu; artık her durum sütunu ayrı yükleniyor.
- Liste sayfaları filtre değişince boş sayfada takılmıyor.
- Onaylanmış bakım kayıtları artık silinemiyor (kural kararı size ait, bkz. belge 12).

**Düzeltilmeyen, ürün kararı gerektirenler:** SLA'nın iş emirlerine bağlanmaması; sertifika/sörvey bitiş tarihlerinin değerlendirilmemesi; operasyonel e-postaların ve bildirim tercihlerinin bağlı olmaması; çalışma saati vadesi dolunca iş emri açılmaması; giden webhook'ların tetiklenmemesi; ödeme sağlayıcısının bağlı olmaması.

## 7. UI/UX ve üç tasarım alternatifi

**Düzeltilen erişilebilirlik sorunları:** koyu temada buton kontrastı (1,77:1 → 8,61:1; 2,69:1 → 6,15:1); iş emri tamamlama penceresinde odak yönetimi; form etiketleri; adsız ikon butonları; iptal ve silme öncesi onay; landing CTA kontrastı (3,99:1 → 6,36:1). Tarayıcıda gözle kontrol henüz yapılmadı; liste belge 06'da.

**Üç tasarım yönü** (her biri landing, filo paneli ve admin mockup'ıyla): tasarım tuvali https://claude.ai/artifact/XPxFmipkYbURzwTuugSkwC (yalnızca hesap sahibine açık).

| | A — Chart Room | B — Bridge | C — Night Watch |
|---|---|---|---|
| Fikir | Sıcak kâğıt, mürekkep laciverti, seyir defteri düzeni | Koyu lacivert komuta rayı, aydınlık çalışma yüzeyi | Koyu öncelikli gösterge paneli |
| Güçlü yanı | Mevcut landing markasıyla birleşir, en özgün | Mevcut token'larla uyumlu, en düşük maliyet | Makine dairesi kullanımına en uygun |
| Zayıf yanı | Panellerde daha az "kurumsal" | En az özgün; landing yeniden giydirilmeli | Ofis ve raporlar için zayıf, en pahalı |
| Uygulama | Orta | Düşük | Yüksek |

**Öneri: B (Bridge)**, C'nin kurallarını uygulamanın gece teması olarak kullanarak. Marka yeniden tasarımı uygulanmadı; yön seçiminiz bekleniyor.

Ek tespit: `god-dashboard` paketi CI'da derleniyor ama hiçbir yere deploy edilmiyor; `admin.neryth.com` ana uygulamadan sunuluyor. Benimsenmeli ya da silinmeli.

## 8. SEO ve pazarlama hazırlığı

- **Yapılan:** sitede hiçbir başlık ya da metin gemi ve planlı bakımı anmıyordu; başlıklar, açıklamalar ve H1'ler denizcilik öncelikli hale getirildi (TR + EN). Her sayfa artık yalnızca kendi dilini içeriyor; yapısal veri, hreflang ve sitemap düzeltildi.
- **Onay gerektiren:** HTML sıkıştırma ve önbellek başlıkları (Caddyfile), özel 404 sayfası.
- **Sizin erişiminizi gerektiren:** Search Console, Bing ve analitik kurulumu.
- **Hazırlanan:** konumlandırma, anahtar kelime haritası, 90 günlük içerik planı, Google Ads açılış sayfası yapısı, B2B denizcilik stratejisi ve ölçüm planı (belge 07). Arama hacimleri nitel değerlendirmedir; Keyword Planner ile doğrulanmalı.
- **Dikkat:** referans müşteri yok; ilk pilotlar en değerli pazarlama varlığı olacak. Site, sınıf onayı, otomatik sertifika hatırlatması, çevrimdışı çalışma ya da müşteri referansı iddia etmiyor ve etmemeli.

## 9. Test sonuçları (son çalıştırma, `13afea91`)

| Paket | Önce | Sonra |
|---|---|---|
| Backend testleri | 6767 geçti, 7 başarısız (hepsi ortam kaynaklı) | 7026 geçti, 0 başarısız |
| Yeni Postgres paketleri | yoktu | 195 geçti, 1 bilinçli beklenen başarısız |
| Frontend testleri | 2871 geçti | 2944 geçti |
| Landing | 194/195 birim; uçtan uca çalıştırılamadı | 205/205 birim; 146 uçtan uca |
| Tip kontrolü ve lint (tüm paketler) | temiz | temiz |

Tek kırmızı: denetimin dokunmadığı, zamanlamaya duyarlı bir TLS testi son çalıştırmada bir kez başarısız oldu (tek başına 3 denemede 2 geçti). Hiç çalıştırılmayanlar: mobil paket, yük testleri, Docker imaj derlemeleri, Trivy taraması ve bu dalda CI'ın kendisi (PR açılınca ilk kez çalışacak).

## 10. Pull request ve commit'ler

PR: https://github.com/kaantufan/ship_maint/pull/29 (hedef dal `codex/security-phase0-20261028`; `main` değil, çünkü gerçek kod hattı bu).

| Commit | İçerik |
|---|---|
| `6d3c15ea` | CI: her PR'da çalışır; Postgres paketleri için adım |
| `f1f4b8b6` | Kimlik doğrulama |
| `9ce0ba3f` | API anahtarı ve istek sıkılaştırmaları |
| `04da1da5` | Tenant/RBAC ve negatif test paketi |
| `ab4e1779` | Planlı bakım, iş emri geçmişi, webhook, indeksler |
| `2fc11c37` | Frontend hataları ve erişilebilirlik |
| `8bd9ec41` | Landing metni ve teknik SEO |
| `9cc84479` | İnceleme sonrası backend düzeltmeleri |
| `13afea91` | İnceleme sonrası frontend düzeltmeleri |

## 11. Deploy hazırlığı ve geri alma

**Henüz deploy'a hazır değil; önce şunlar gerekli:**

1. PR'da CI'ın yeşil olması (bu hatta CI ilk kez çalışacak).
2. Prod migration geçmişi sapmasının anlaşılması (DB-NEW-01).
3. Taze ve doğrulanmış bir offsite yedek.
4. Davranış değişikliklerinin onayınız: hatalı girişte 2,2 sn gecikme ve hesap kilidi; webhook imzasının ham gövde üzerinden hesaplanması; onaylı bakım kayıtlarının silinememesi; 600 KB JSON limiti.

**Geri alma:** `scripts/deploy.sh` yalnızca imaj geri alma sunuyor; migration sonrası otomatik geri dönüş yok. Yeni indeksler eski kodla uyumlu olduğu için imaj geri alma güvenli. Tek istisna: deploy'dan sonra oluşturulan API anahtarları eski kodda çalışmaz (prod'da şu an API anahtarı yok). Son çare, tatbikatı yapılmış olan yedekten geri yükleme. Adım adım plan: belge 10.

## 12. Öncelikli backlog

**İlk gerçek müşteriden önce (P0):**

1. Offsite yedek aktarımını IP izin listesinden bağımsız hale getirmek (sağlayıcı modu ya da VPN).
2. Mac'teki yedek doğrulama adımının `gpg-agent` hatasını gidermek.
3. Nesne depolamadaki dosyaların yedeğini/sürümlemesini doğrulamak.
4. Prod migration geçmişi sapmasını çözmek.
5. İkinci platform-admin hesabında TOTP'yi açmak ya da hesabı kapatmak.
6. Bekleyen reboot'u bakım penceresinde yapmak.
7. PR'da CI'ı yeşil görmek.
8. Sertifika formunun dosyayı gerçekten yükleyip yüklemediğini doğrulamak.
9. Sertifika/sörvey bitiş değerlendirmesi ve hatırlatmalarını yazmak (denizcilik için çekirdek beklenti).

**Sizden beklenen kararlar:** tasarım yönü (A/B/C); `god-dashboard` (benimse ya da sil); iptal edilen planlı iş emrinin yeniden üretilip üretilmeyeceği; onaylı bakım kaydını kimin silebileceği; tenant MFA; API anahtarı yaşam döngüsü; admin paneli için Cloudflare Access; DMARC'ın sıkılaştırılması; `main` ile sürüm hattının birleştirme stratejisi; landing'deki amber tonu (`#8F5509`).

Tam liste (225+ kalem, önceliklendirilmiş): belge 11 ve belge 12 bölüm 4.
