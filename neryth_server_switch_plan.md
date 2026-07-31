# Neryth · Sunucu Geçiş ve Üretim Devreye Alma Planı

> Tarih: 31 Temmuz 2026
> Kapsam: Supabase + eski sunucudan, yeni sunucuda sıfırdan üretim kurulumu ve geçiş
> Durum: uygulanmayı bekliyor

---

## 0. Bu plan neden bir "taşıma" değil

Mevcut veritabanındaki kayıtların tamamı deneme amaçlı açılmış hesaplara ait. Taşınacak gerçek
müşteri verisi yok. Bu tek cümle işin niteliğini değiştiriyor:

| | Veri taşıma senaryosu | **Bu senaryo (temiz kurulum)** |
|---|---|---|
| Ana risk | Veri kaybı, tutarsızlık | **Eksik yapılandırma** |
| Kesinti | Veri kopyalama süresi kadar | Kaynak adresi değişimi kadar, **saniyeler** |
| Geri dönüş | Yeni sisteme ilk yazmaya kadar temiz | **Her an temiz** |
| Prova imkânı | Sınırlı | **Sınırsız**, yeni kurulum sıfırlanıp baştan kurulabilir |

Kaynak olarak sürüm kontrolündeki son sürüm kullanılacak, sunucudan sunucuya hiçbir şey
kopyalanmayacak. Bu, "eski sunucuda elle yapılmış ama kimsenin hatırlamadığı ayar" sorununu
kökten çözer. Yeniden girilecek tek şey sırlar.

---

## 1. Elimizde zaten olan işletim altyapısı

Bu plan sıfırdan araç önermiyor; depoda hazır olanı kullanıyor.

| Araç | Ne yapar | Planda nerede |
|---|---|---|
| `scripts/deploy.sh` | Belirli bir commit'i dağıtır, eski yazıcı süreçleri kapatır, geri alma kütüphanesi içerir | Aşama 2 |
| `scripts/backup.sh` | Veritabanı + yüklenen dosya yedeği, uzak kopya, saklama süresi yönetimi | Aşama 7 |
| `scripts/restore.sh`, `scripts/restore-offsite.sh` | Geri yükleme | Aşama 7 provası |
| `scripts/monitor.sh` | Konteyner sağlığı, arayüz kabuğu ve giriş varlığı kontrolü | Aşama 7 |
| `scripts/rehearse-release.sh` | Sürüm provası | Aşama 4 |
| `scripts/run-guarded-predeploy-acceptance.sh` | Dağıtım öncesi kabul | Aşama 4 |
| `stress-test/scripts/` | k6: duman, yük, stres, ani yük, çok kiracılı, 100 kullanıcı | Aşama 6 |
| `tests/e2e/` | 9 Playwright paketi (kiracı izolasyonu ve düşmanca tarayıcı dahil) | Aşama 4 |
| `npm run check:*` | Ham sorgu kapsamı, upsert kapsamı, arayüz sözleşmesi, sayfa kimliği, çeviri sızıntısı | Aşama 4 |

**Not:** Daha önce "yedek servisi yok" tespiti yapılmıştı; bu eksikti. Yedek betiği mevcut ve uzak
kopya destekli. Kurulacak olan yalnızca zamanlayıcı ve **prova**.

---

## 2. Mevcut güvenlik durumu

Üretim kurulumunda halihazırda doğru yapılmış olanlar:

- Dışarı açılan tek şey `80` ve `443`. Veritabanı ve Redis yalnızca iç ağda.
- Uygulama veritabanına **sahip olmayan ayrı bir kullanıcıyla** bağlanıyor; şema değiştirme yetkisi
  yalnızca tek seferlik göç kabına veriliyor.
- Kenarda Caddy: Cloudflare aralıkları güvenilir vekil olarak tanımlı, katı kip açık, istemci adresi
  başlıkları sınırlı. Yönetim tarafında cihaz doğrulaması ve bot koruması kullanılıyor.
- Kısa ömürlü erişim belirteci, yenileme belirteci, güçlü parola özetleme.

Yeni sunucuda **sıfırdan kurulacak** olanlar: sunucu güvenlik duvarı, uzak erişim sertleştirmesi,
yedek zamanlayıcısı, izleme zamanlayıcısı, uyarı kanalı.

---

## AŞAMA 0 · Sır envanteri ve hesaplar

**Kural: eski anahtarların hiçbiri taşınmaz.** Eski sunucuya erişimi olan herkesin eline geçmiş
olabilir. Hepsi yeniden üretilir.

### Zorunlu anahtarlar

| Anahtar | Kaynak | Not |
|---|---|---|
| `POSTGRES_PASSWORD` | Siz üretirsiniz | Veritabanı sahibi |
| `APP_DB_PASSWORD` | Siz üretirsiniz | Uygulama kullanıcısı, sahipten **farklı** |
| `REDIS_PASSWORD` | Siz üretirsiniz | |
| `JWT_SECRET` | Siz üretirsiniz | |
| `ADMIN_JWT_SECRET` | Siz üretirsiniz | `JWT_SECRET` ile **aynı olmayacak** |
| `ADMIN_SESSION_HMAC_SECRET` | Siz üretirsiniz | Diğer ikisinden **farklı** |
| `OPENAI_API_KEY` | OpenAI paneli | Yeni anahtar, eskisi iptal, harcama sınırı konulacak |
| `SMTP_HOST` / `SMTP_USER` / `SMTP_PASS` / `EMAIL_FROM` | Posta sağlayıcısı | Gönderen alan adı kayıtları doğrulanacak |
| `APP_DOMAIN`, `ALLOWED_ORIGINS`, `COOKIE_DOMAIN` | Yapılandırma | Test aşamasında geçici adres, geçişte gerçek alan adı |

### Kritik yardımcı anahtarlar

| Anahtar | Kaynak | Not |
|---|---|---|
| `TURNSTILE_SECRET_KEY` ve alan adı ayarları | Cloudflare | Geçici test adresi de listeye eklenmeli, yoksa test girişleri takılır |
| `ACME_EMAIL` + Cloudflare erişim belirteci | Cloudflare | Belirteç yalnızca gerekli bölge iznine sahip olsun |
| `B2_*` yedek kimlikleri | Yedek sağlayıcısı | Yeni kova, **yalnız yazma** yetkili anahtar, silme yetkisi verilmez |
| `SENTRY_DSN` | Sentry | Üretim için ayrı proje |

### Aşama 0 kontrol listesi

- [ ] Tüm anahtarlar yeniden üretildi, hiçbiri eskiden kopyalanmadı
- [ ] Üç ayrı sır (`JWT_SECRET`, `ADMIN_JWT_SECRET`, `ADMIN_SESSION_HMAC_SECRET`) birbirinden farklı
- [ ] Anahtarlar bir parola kasasında, düz metin sohbet ya da not uygulamasında değil
- [ ] OpenAI anahtarına aylık harcama sınırı konuldu
- [ ] Yedek kovası oluşturuldu, anahtar yalnız yazma yetkili
- [ ] Sentry üretim projesi açıldı

---

## AŞAMA 1 · Sunucu temeli ve güvenlik duvarı

**Bu aşama uygulamadan önce gelir.** Yeni bir sunucu açıldığı ilk saatlerde taranmaya başlar; içine
bir şey koymadan önce kapı kapatılır.

### Adımlar

1. İşletim sistemi kurulur, tüm paketler güncellenir, **otomatik güvenlik güncellemesi** açılır.
2. Yönetim kullanıcısı açılır; kök kullanıcı ile doğrudan giriş kapatılır.
3. Uzak erişim yalnız anahtarla. Şifreli giriş kapatılır, başarısız deneme engelleyici kurulur.
4. Güvenlik duvarı: **varsayılan politika reddet**, yalnız uzak erişim portu, `80` ve `443` açık.
5. Saat senkronu ve günlük tutma ayarlanır.

### Docker tuzağı

Docker, yayınladığı portlarda normal güvenlik duvarı kurallarını **baypas eder**. Kural yalnızca
standart giriş zincirine yazılırsa duvar çalışıyor sanılır ama çalışmaz. Kuralın Docker'ın kendi
zincirine de yazılması zorunludur.

### Aşama 1 kontrol listesi

- [ ] Kök ile doğrudan giriş kapalı
- [ ] Yalnız anahtarla uzak erişim, şifreli giriş kapalı
- [ ] Başarısız deneme engelleyici çalışıyor
- [ ] Güvenlik duvarı varsayılan reddet, Docker zinciri dahil
- [ ] Otomatik güvenlik güncellemesi açık
- [ ] **Dışarıdan port taraması yapıldı**, yalnız üç port görünüyor (kendi makinenizden bakmak yetmez)

---

## AŞAMA 2 · Servisler ve dağıtım

1. Depo klonlanır. Üretim ortam dosyası Aşama 0'daki anahtarlarla oluşturulur, dosya izni yalnız
   sahibine okuma olacak biçimde kısıtlanır.
2. Dağıtım **elle değil**, mevcut betikle ve **bilinen bir commit'e sabitlenerek** yapılır:

   ```bash
   ./scripts/deploy.sh --expected-sha <tam-commit-sha>
   ```

   Bu, "hangi sürüm yayında" sorusunu ilk günden yanıtlanabilir kılar.
3. Şema göçleri uygulanır:

   ```bash
   npm run db:migrate:deploy
   ```

   Uygulama kullanıcısının şema değiştirme yetkisi olmadığı için bu adım sahip kimliğiyle çalışan
   tek seferlik kapta yürür; mevcut kurulum bu ayrımı zaten yapıyor.
4. Sertifika **alan adı doğrulamasıyla** çıkarılır. Trafik gerekmez, bu yüzden geçiş anında
   sertifika beklenmez.
5. Sistem **geçici bir alt alan adı** üzerinden erişilebilir yapılır. Gerçek alan adı hâlâ eski
   sunucuya bakmaya devam eder.

### Aşama 2 kontrol listesi

- [ ] Ortam dosyası izinleri kısıtlı, sürüm kontrolünde değil
- [ ] Dağıtım commit sabitli betikle yapıldı
- [ ] Şema göçleri uygulandı, `prisma migrate status` temiz
- [ ] Sertifika gerçek ve geçici alan adı için hazır
- [ ] Geçici adres üzerinden sisteme girilebiliyor

---

## AŞAMA 3 · Hesaplar ve ilk kurulum

Test edebilmek için önce hesap yapısı kurulur. **En az iki ayrı kiracı** açılır; tek kiracıyla
izolasyon testi yapılamaz.

| Hesap | Amaç | Doğrulanacak |
|---|---|---|
| Sistem yöneticisi | Yönetim paneli | Cihaz doğrulaması kaydı, ikinci etken zorunluluğu |
| Kiracı A yöneticisi | Şirket kurulumu | Tesis oluşturma, sektör ataması, özellik kapıları |
| Kiracı A: yönetici, teknisyen, izleyici, talep açan | Rol testleri | Her rolün **göremeyeceği** alanlar |
| Kiracı B yöneticisi | İzolasyon testi | A'nın kaydına hiçbir yoldan erişememe |

### Aşama 3 kontrol listesi

- [ ] Sistem yöneticisi oluşturuldu, cihaz doğrulaması kaydedildi
- [ ] İki ayrı kiracı açıldı
- [ ] Altı rolün her biri için en az bir test hesabı var
- [ ] Test hesaplarının şifreleri kasada
- [ ] **Geçiş sonrası bu hesapların devre dışı bırakılacağı not edildi** (Aşama 9)

---

## AŞAMA 4 · Fonksiyonel doğrulama

Depodaki paketler sırayla çalıştırılır. Hedef: hepsi yeşil, atlanmış paket yok.

```bash
# uçtan uca akışlar: giriş, iş emri, hizmet seviyesi, kontrol listeleri,
# kiracı izolasyonu, düşmanca tarayıcı, davet teslimi
npx playwright test

# sözleşme ve kapsam denetimleri
npm run check:api-contract
npm run check:raw-sql
npm run check:upsert
npm run check:page-identity
npm run check:i18n-leak

# sürüm provası ve dağıtım öncesi kabul
bash scripts/rehearse-release.sh
bash scripts/run-guarded-predeploy-acceptance.sh
```

### Elle doğrulanacaklar

Otomatik testin göremediği akışlar:

- [ ] Parola sıfırlama postası **gerçekten geliyor** (kutuya düşüyor, istenmeyen klasörüne değil)
- [ ] Personel davet postası geliyor, bağlantı çalışıyor
- [ ] Dosya yükleme ve indirme
- [ ] Rapor çıktısı
- [ ] Yapay zekâ yanıtı dönüyor
- [ ] Dil değişimi (arayüzde eksik çeviri yok)
- [ ] Mobil tarayıcıda saha akışı: iş emri açma, fotoğraf ekleme, kontrol listesi doldurma

---

## AŞAMA 5 · Güvenlik doğrulaması

| Test | Nasıl | Geçme ölçütü |
|---|---|---|
| Açık port taraması | Dışarıdan tarama | Yalnız uzak erişim, 80, 443 |
| Aktarım güvenliği | Genel bir sunucu testi servisi | Zayıf şifreleme takımı yok, güvenli aktarım zorlaması açık |
| Yanıt başlıkları | `npm run audit:landing-headers` ve aynı kontrol uygulama adresinde | İçerik güvenlik politikası, çerçeveleme engeli, tür koklama kapalı |
| Kaba kuvvet | Aynı hesaba art arda hatalı giriş | Hız sınırı devreye giriyor, kayda geçiyor |
| Oturum yönetimi | Süresi dolmuş belirteçle istek | Reddediliyor; yenileme dönüyor; çıkış sonrası eski belirteç geçersiz |
| Yetki yükseltme | Düşük yetkili hesapla yönetim ucuna istek | Reddediliyor ve kayda geçiyor |
| **Kiracı izolasyonu** | A'nın belirteciyle B'nin kayıt kimliğine istek | **Hiçbir uçtan veri dönmemeli** |
| Dosya yükleme | Beklenmeyen tür, çok büyük dosya, yol içeren ad | Reddediliyor, sunucuda çalıştırılabilir hâle gelmiyor |
| Bağımlılık zafiyeti | `npm audit --omit=dev` (kök, backend, frontend) | Yüksek ve kritik seviyede açık kalmamalı |
| Sır sızıntısı | Depo geçmişinde anahtar araması | Geçmişte anahtar varsa **o anahtar iptal edilir**, temizlemek yetmez |
| Yönetim paneli | Cihaz doğrulaması olmadan giriş denemesi | Reddediliyor |

### Kırmızı çizgi

> Kiracı izolasyonu ve yetki testlerinden **herhangi biri** başarısız olursa geçiş ertelenir.
> Diğer her şey sonradan düzeltilebilir; başka bir şirketin bakım kaydını gören bir müşteri
> geri kazanılamaz.

---

## AŞAMA 6 · Yük ve dayanıklılık

Amaç yalnız "kaldırıyor mu" değil, **nerede kırıldığını bilmek**.

```bash
k6 run stress-test/scripts/01-smoke.js         # temel doğruluk
k6 run stress-test/scripts/02-load.js          # beklenen yük
k6 run stress-test/scripts/03-stress.js        # kırılma noktası
k6 run stress-test/scripts/04-spike.js         # ani yük
k6 run stress-test/scripts/06-multi-tenant.js  # çok kiracılı karışım
k6 run stress-test/scripts/07-release-100vu.js # sürüm öncesi 100 kullanıcı
```

| Ölçü | Hedef | Anlamı |
|---|---|---|
| Yanıt süresi (p95) | < 400 ms | Saha kullanıcısı beklemeyi hisseder |
| Hata oranı | < %0,5 | Yükte hata artıyorsa kaynak değil kod sorunu olabilir |
| Kırılma noktası | En az 3 kat beklenen yük | Tepe saatte de kaldırmalı |
| Bellek davranışı | Test sonrası eski seviyeye dönüş | Dönmüyorsa sızıntı vardır |

**Dikkat:** Stres testi geçici adres üzerinden yapılır ve Cloudflare hız sınırının testi boğmadığı
doğrulanır. Aksi hâlde kendi korumanızı ölçersiniz, uygulamanızı değil.

### Aşama 6 kontrol listesi

- [ ] Altı k6 seti çalıştırıldı, sonuçlar `stress-test/reports/` altına kaydedildi
- [ ] Kırılma noktası sayıyla belgelendi
- [ ] Test sonrası bellek eski seviyesine döndü

---

## AŞAMA 7 · İzleme, uyarı ve yedek

**Bu aşama bitmeden geçiş yapılmaz.** Canlıya alındıktan sonra kurulan izleme, geç kalmış izlemedir.

| Ne | Nasıl | Sıklık |
|---|---|---|
| Hata takibi | Sentry üretim projesi, sürüm etiketiyle | sürekli |
| Sağlık kontrolü | `scripts/monitor.sh` zamanlayıcıda | 5 dakika |
| Yedek | `scripts/backup.sh` zamanlayıcıda | gecelik |
| **Geri yükleme provası** | `scripts/restore.sh` ile ayrı bir kaba dönüş | aylık |
| Disk, bellek, sertifika süresi | Eşik uyarısı | sürekli |
| Başarısız giriş ve yetki reddi | Günlükten uyarı | sürekli |
| Dış erişilebilirlik | Bağımsız bir servisten adres kontrolü | 1 dakika |

### Aşama 7 kontrol listesi

- [ ] Zamanlayıcılar kuruldu ve **çalıştığı görüldü** (kurdum demek yetmez, çıktıya bakın)
- [ ] Bir yedek alındı, uzak kopyaya gittiği doğrulandı
- [ ] **Yedekten geri yükleme provası yapıldı**
- [ ] Uyarıların düşeceği kanal belirlendi: gece üçte kimin telefonuna gidecek?
- [ ] İlk on beş dakikada ne yapılacağı yazıldı

---

## AŞAMA 8 · Geçiş

Veri taşınmadığı için pencere çok kısa: **yaklaşık on beş dakika**.

1. Ortam dosyasında alan adı ayarları geçici adresten gerçek alan adına çevrilir, servisler yeniden
   başlatılır.
2. Sertifikanın gerçek alan adı için hazır olduğu doğrulanır.
3. **Cloudflare'de kaynak adresi yeni sunucuya çevrilir.** Alan adı Cloudflare arkasında olduğu için
   değişiklik kenarda saniyeler içinde geçerli olur; kullanıcı tarafında yayılma beklemesi yoktur.
4. Duman testi: giriş, iş emri açma, dosya yükleme, rapor, yönetici girişi, bir yapay zekâ sorusu.
5. **Zamanlanmış işlerin kaydolduğu doğrulanır.** Kuyruk boş başlar; periyodik bakım tetikleyicileri
   ve bildirim işleri yeniden kaydolmazsa hiçbir zamanlanmış iş çalışmaz ve bu haftalar sonra fark
   edilir.
6. Bir saat boyunca hata kaydı ve yanıt süreleri izlenir.

**Geri dönüş:** Cloudflare adresini eskiye çevirmek. Veri taşınmadığı için bu adım **her an
tamamen temizdir**; yeni sistemde oluşan test kayıtları önemsizdir.

---

## AŞAMA 9 · Kapanış

1. Eski sunucu ve Supabase **yedi gün** daha ayakta kalır, uygulama durdurulmuş hâlde.
2. Ertesi sabah ilk gecelik yedeğin gerçekten alındığı **gözle** doğrulanır: dosya var mı, boyutu
   makul mü.
3. Yedi gün sonra: Supabase şifresi döndürülür ve proje kapatılır, eski sunucu sonlandırılır.
4. Kullanılmayan ortam dosyası `backend/.env.supabase.bak` **silinir**. İçinde geçerli bir bağlantı
   dizesi var ve kullanılmıyor.
5. Test hesapları devre dışı bırakılır.
6. Çalışma kitabı güncellenir: yeni adres, yedek konumu, geri yükleme adımları, kimin neye erişimi var.

---

## Zaman çizelgesi

| Gün | İş | Biterken elde olan |
|---|---|---|
| 1 | Aşama 0 ve 1 | Sertleştirilmiş boş sunucu, dışarıdan taranmış |
| 2 | Aşama 2 ve 3 | Geçici adreste çalışan sistem, hesap yapısı kurulu |
| 3 ile 4 | Aşama 4 | Tüm otomatik testler yeşil, elle akışlar denenmiş |
| 5 | Aşama 5 | Güvenlik doğrulaması tamam, kırmızı çizgi geçilmiş |
| 6 | Aşama 6 | Kırılma noktası bilinen bir sistem |
| 7 | Aşama 7 | İzleme, uyarı, yedek ve bir geri yükleme provası |
| 8 | Aşama 8 | Canlı |
| 15 | Aşama 9 | Eski sistem kapalı, anahtarlar döndürülmüş |

| Ölçü | Değer |
|---|---|
| Kullanıcı tarafı kesinti | saniyeler |
| Toplam süre | 8 gün |
| Geri dönüş süresi | < 1 dakika |
| Geçişi durduran tek şey | kiracı izolasyon testi |

---

## Güvenlik katmanları: durum ve öncelik

| Katman | Şu an | Eklenecek | Aşama |
|---|---|---|---|
| Ağ kenarı | Cloudflare, Caddy, güvenilir vekil listesi katı kipte | Giriş uçlarına hız sınırı, bot kuralı | 5 |
| Sunucu duvarı | Yeni sunucuda yok | Varsayılan reddet, Docker zinciri dahil | **1** |
| Uzak erişim | Kurulacak | Yalnız anahtar, kök kapalı, deneme engelleyici | **1** |
| Veritabanı | İç ağ, sahip olmayan uygulama kullanıcısı | Sorgu zaman aşımı, bağlantı sınırı, bağlantı havuzu | 2 |
| Kimlik | Kısa ömürlü belirteç, ikinci etken, cihaz doğrulaması | Kaba kuvvet ve oturum testleri | 5 |
| Kiracı izolasyonu | Ara katman ve e2e paketi mevcut | Savunma derinliği için satır düzeyi güvenlik | geçiş sonrası |
| Yedek | Betikler hazır, uzak kopya destekli | Zamanlayıcı ve **prova** | **7** |
| İzleme | Sağlık betiği ve hata takibi mevcut | Zamanlayıcı, eşikler, uyarı kanalı | **7** |
| Sırlar | Yeniden üretilecek | Dosya izni, rotasyon takvimi, eski dosyanın silinmesi | **0 ve 9** |

---

## İki dürüst uyarı

**Bu bir hafta gerçekten bir hafta sürer.** Sekiz günün altına indirmeye çalışılırsa kesilen ilk şey
beşinci ve altıncı aşama olur; yani güvenlik doğrulaması ve yük testi. Onlar kesilirse geriye
"kurdum, açtım" kalır ve ilk müşteri hatayı sizden önce görür.

**Nöbet farkı kapanmaz.** Bu planın tamamı uygulandığında altyapı olgunluğu yönetilen bir servise
yaklaşır, ama gece üçte diski dolan veritabanıyla ilgilenecek kişi hâlâ sizsiniz. Uyarıların kimin
telefonuna gideceğini ve ilk on beş dakikada ne yapılacağını **şimdi** yazın, olaydan sonra değil.

---

## Ek: hızlı kontrol listesi

Geçiş öncesi tek sayfada:

- [ ] Aşama 0 · Tüm sırlar yeniden üretildi, kasada
- [ ] Aşama 1 · Duvar, uzak erişim, dışarıdan port taraması temiz
- [ ] Aşama 2 · Commit sabitli dağıtım, göçler uygulandı, sertifika hazır
- [ ] Aşama 3 · İki kiracı, altı rol, yönetici cihaz doğrulaması
- [ ] Aşama 4 · Otomatik testler yeşil, elle akışlar denendi
- [ ] Aşama 5 · Güvenlik doğrulaması tamam, **izolasyon testi geçti**
- [ ] Aşama 6 · Yük testleri koştu, kırılma noktası belgelendi
- [ ] Aşama 7 · İzleme, uyarı, yedek zamanlayıcısı ve **geri yükleme provası**
- [ ] Aşama 8 · Kaynak adresi değişti, duman testi ve kuyruk doğrulaması yapıldı
- [ ] Aşama 9 · Yedi gün sonra eski sistem kapatıldı, anahtarlar döndürüldü

---

*Bu belge depodaki mevcut işletim betikleri ve test paketleri incelenerek hazırlanmıştır.
Komut örnekleri şablondur; uygulamadan önce kendi ortamınızda prova edin.*
