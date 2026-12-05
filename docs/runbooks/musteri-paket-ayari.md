# Müşteri paket ayarı: pilot, ücretli pakete geçiş, gemi sayısı, sona erme

Bu runbook, ücretli bir müşteriyi yeni faturalama kodu olmadan, operatör konsolundaki mevcut
araçlarla kurmayı anlatır. Fiyatlar ve paket sınırları `shared/commercial/catalog.mjs` içindedir;
sitedeki fiyatlandırma sayfası oradan üretilir.

## Gemi başına fiyatlandırmanın ilk deploy'undan önce

Bu üç madde yapılmadan gemi başına fiyatlandırmayı içeren sürüm canlıya alınmamalıdır.

1. **Mevcut kiracılar.** Deploy'dan sonra `basic` planındaki kiracılar "Starter", `pro` planındakiler
   "Fleet Pro" olarak görünür ama eski kullanıcı ve tesis sınırlarıyla kalır. Kimse yeni paket adını
   eski sınırlarla görmesin diye deploy'dan **önce** şu salt okunur sorguyla listeyi çıkarın:

   ```sql
   SELECT id, name, subdomain, plan, status, "isActive", "maxUsers", "maxFacilities",
          (SELECT count(*) FROM users u WHERE u."companyId" = c.id AND u."isActive" AND u."deletedAt" IS NULL) AS active_users,
          (SELECT count(*) FROM facilities f WHERE f."companyId" = c.id AND f."deletedAt" IS NULL) AS vessels
   FROM companies c WHERE plan IN ('basic','team','pro','professional') ORDER BY plan, name;
   ```

   Her kiracı için konsolda **Düzenle**:
   - `basic` (Starter olarak görünecek): Maks. Tesis = sözleşmedeki gemi sayısı (1–3), Maks. Kullanıcı =
     gemi × 5 ya da anlaşılan sayı.
   - `team` (eski paket, Team olarak görünmeye devam eder): gemi sayısına göre Starter ya da Fleet Pro'ya
     doğru sınırlarla taşıyın ya da yenilemeye kadar olduğu gibi bırakın.
   - `pro` (Fleet Pro olarak görünecek): 3 veya daha az gemisi varsa Starter'a taşıyın; değilse Maks.
     Tesis = gemi sayısı (4–15), Maks. Kullanıcı = 999.
   - `professional` (eski kod; konsolda "Fleet Pro" yazar ama sunucu ona Starter'ın depolama ve yapay zekâ
     sınırlarını verir): planı konsoldan `pro` ya da `basic` olarak yeniden seçip sınırları yukarıdaki gibi girin.
   - Her durumda anlaşılan fiyatı müşterinin destek kaydına yazın.

2. **Depolama.** Sunucudaki `STORAGE_BUDGET_HARD_LIMIT_BYTES` değerini kontrol edin (varsayılanı
   536870912 bayt, yani 512 MiB; `docker-compose.prod.yml`, `.env.production.example`). Bu sınır tek
   kiracı için değil, **bütün kiracıların toplamı** içindir ve `storageService.ts` her yüklemeden önce
   uygular. Verilen sözler daha büyüktür: Kullanım Koşulları §4, Free ve Evaluation kiracılarına 250 MiB
   der; uygulamadaki kullanım kartı her paketin kendi sınırını gösterir (Starter 250 MiB, Fleet Pro
   5 GB, Enterprise 100 GB). Varsayılan değerle iki kiracı 250 MiB'a ulaşınca 512 MiB'ın 500'ü
   dolmuş olur; sınır, dosyaların saklanan eski sürümlerini de saydığı için daha erken de dolabilir. Dolunca
   **herkesin** yüklemesi başarısız olur. Ücretli müşteriler fotoğraf yüklemeden önce sınırı ve diski
   büyütün.

3. **Hukuki sürümler.** Kullanım Koşulları'ndaki değişikliği (fiyatlar, §4 pilot cümlesi, §10) esaslı
   sayarsanız şu yerler birlikte değişir; bu runbook sürümleri değiştirmez:
   - `scripts/landing/content/legal/en.mjs:14` ve `tr.mjs:14` içindeki `MOBILE_REVISION` (Kullanım
     Koşulları'nın, Gizlilik'in ve Hesap silme'nin tarihi ve sürümü);
   - `backend/src/config/selfRegistration.ts:5` (kayıt onayındaki koşullar sürümü);
   - `frontend/src/services/api/auth.ts:40` (`SELF_REGISTRATION_LEGAL_VERSION`). Bu ön yüz sabiti
     Kullanım Koşulları ve Gizlilik onayını **birlikte** taşır; `selfRegistration.ts:6` (gizlilik) ile
     de uyumlu kalmalıdır.
   İade Politikası diğer belgelerle ortak onay bloğundan (`en.mjs:6-8`, `tr.mjs:6-8`) tarih alır; onu
   tek başına güncellemek için ayrı bir sürüm sabiti gerekir.

## Paketler (1 Aralık 2026)

| Paket | Konsoldaki plan (kod) | Gemi | Kullanıcı | Liste fiyatı (vergi hariç) |
| --- | --- | --- | --- | --- |
| Free | Ücretsiz plan (`free`) | 1 | 3 | Ücretsiz, kartsız, süresiz |
| Filo pilotu | Filo pilotu (`evaluation`) | 1–15 | Gemi başına 5 | Ücretsiz, kartsız, 30 gün, çalışma alanı başına bir kez |
| Starter | Starter (`basic`) | 1–3 | Gemi başına 5 | Gemi başına aylık 99 USD; yıllık ödemede gemi başına aylık 79 USD |
| Fleet Pro | Fleet Pro (`pro`) | 4–15 | Sınır yok (konsolda 999) | Gemi başına aylık 129 USD; yıllık ödemede gemi başına aylık 105 USD |
| Enterprise | Kurumsal (`enterprise`) | 16+ | Anlaşmayla | Anlaşmayla |

- Kural: 1–3 gemilik filo her zaman Starter'dır; 4–15 gemi Fleet Pro'dur. Starter müşterisi gemi
  başına 5'ten fazla kullanıcı isterse Fleet Pro'ya geçirilmez: müşteri Neryth'e yazar, kullanıcı
  sınırı ve fiyat duruma göre anlaşılır (bkz. bölüm 3).
- Tüm ücretli paketler aynı ürün modüllerini içerir. Fleet Pro'da ayrıca Excel/CSV veri aktarımını
  Neryth ücretsiz yapar ve destek önceliklidir.
- Depolama ve AI kotası plan koduna bağlıdır, müşteri başına değiştirilemez: Free ve Starter 250 MiB,
  Fleet Pro 5 GiB, Enterprise 100 GiB.
- `team` planı artık satılmaz; yalnızca bu plandaki mevcut müşteriler için durur.
- Kurucu referans indirimi sitede yoktur; özel olarak teklif edilir ve faturaya yazılır, konsolda
  ayrı bir ayarı yoktur.
- Çevrimiçi kartla ödeme kapalıdır (`PAID_CHECKOUT_ENABLED=false`). Ücretli paket kısa bir
  görüşme ve yazılı siparişle başlar, faturayla ödenir. Fatura bu sistemin dışında kesilir.

## Konsolda neyi değiştiriyoruz?

Konsol: `app.neryth.com` üzerindeki operatör paneli, **Kiracılar** sayfası. Bir kiracının
detayında **Düzenle** ile şu alanlar değişir:

- **Plan**: yukarıdaki plan. Açılır listede Starter `basic`, Fleet Pro `pro` kodudur.
- **Maks. Tesis**: gemi sayısı (uygulamada gemi = tesis).
- **Maks. Kullanıcı**: kullanıcı sınırı.

**Kaydet**, yakın zamanda yapılmış bir yeniden kimlik doğrulama (step-up) ister ve denetim kaydına
`TENANT_UPDATE` olarak, önceki ve yeni plan, kullanıcı ve tesis sınırlarıyla yazılır. Planı
değiştirdiğinizde formda yazan sınırlar kaydedilir; sınırları her zaman sözleşmeye göre elle
yazın, plan değişince kendiliğinden doğru sayıya gelmez.

Gemi ve kullanıcı sınırını hesaplama:

| Durum | Plan | Maks. Tesis | Maks. Kullanıcı |
| --- | --- | --- | --- |
| Starter, 3 gemi | `basic` | 3 | 15 (3 × 5) |
| Starter, 2 gemi | `basic` | 2 | 10 |
| Fleet Pro, 7 gemi | `pro` | 7 | 999 |
| Enterprise, 20 gemi | `enterprise` | 20 | Sözleşmedeki sayı (varsayılan 999) |

Sınırın etkisi: kullanıcı ya da gemi sayısı sınıra ulaşınca yenisi eklenemez. Mevcut kayıtlar
silinmez ve kullanılmaya devam eder; sınır düşürülürse yalnızca yeni ekleme engellenir.

## 1. Pilotu başlatmak (30 gün, tüm filo, ücretsiz)

Pilot yalnızca müşterinin kendi kaydıyla açılmış, aktif bir Free çalışma alanında başlar. Böylece
çalışma alanında abonelik kaydı olur ve uygulamadaki **Abonelik** sayfası ile **Bu paketi iste**
düğmesi çalışır.

1. Tanıtım görüşmesini yapın; gemi sayısını, gemi tiplerini ve ekipman listesinin biçimini (Excel
   ya da CSV) not edin.
2. Müşteriden `app.neryth.com/register` üzerinden Free paketle kaydolmasını isteyin (kart yok,
   koşulları kendisi kabul eder). E-postasını doğrulayınca çalışma alanı açılır.
3. Konsolda kiracıyı açın, **Filo pilotunu başlat** (yalnızca süper yönetici görür), gemi sayısını
   girin (1–15) ve onaylayın; step-up doğrulamasını tamamlayın. Sistem planı Filo pilotu yapar,
   Maks. Tesis = gemi sayısı, Maks. Kullanıcı = gemi sayısı × 5 olur ve bitiş tarihi (başlangıç + 30
   gün) kiracı detayında **Deneme bitişi** olarak görünür. Denetim kaydına `FLEET_PILOT_START` düşer.
   - Her çalışma alanı pilotu **yalnızca bir kez** alır; ikinci denemede konsol "daha önce kullandı"
     der. Planı elle Filo pilotu yapmak mümkün değildir.
   - 16 ve üzeri gemi: pilot yerine Enterprise görüşmesi.
4. Ekipman listesini aktarın: Excel dosyasını CSV'ye çevirip uygulamadaki ekipman içe aktarma
   ekranından yükleyin (gerekirse **Taklit Et** ile müşterinin yöneticisi olarak; bu da denetim
   kaydına düşer). Benzer gemilerde ekipmanı gemiden gemiye kopyalama özelliğini kullanın.
5. Pilot bitiş tarihini takviminize yazın ve müşteriye e-postayla bildirin. 31. gün sistem
   çalışma alanını kendiliğinden kapatır: kullanıcılar giriş yapamaz, veriler silinmez.

Yedek yol (müşteri kendi kaydolmak istemezse): **+ Yeni Kiracı** ile çalışma alanını siz açın;
bu yolla açılan çalışma alanında **Filo pilotunu başlat** çalışmaz. **Deneme Günü** alanına `0`
yazın, plan ve sınırları **Paketler** tablosuna göre girin (Filo pilotu listede yoktur), ilk yöneticiyi
oluşturun. Bu yolla açılan çalışma alanında abonelik kaydı oluşmaz: uygulamadaki **Abonelik**
sayfası "yüklenemedi" der ve yükseltme isteği düğmesi görünmez. **Deneme Günü** alanına 30
yazmayın: deneme bitince kullanıcılar giriş yapamaz ve ücretliye geçişte konsoldaki düzenleme
formu bu süreyi kaldırmaz. Form yeni kiracıda bu alanı 0 ile açar.
Form ayrıca Starter varsayılanlarıyla (5 kullanıcı, 1 gemi) açılır ve plan seçimi değişince bu
sayılar değişmez: kaydetmeden önce **Maks. Kullanıcı** ve **Maks. Tesis** alanlarını siparişe göre
kontrol edin.

Geçici çözüm (workaround), **+ Yeni Kiracı** ile deneme süresi verilmiş ve süresi bitmiş bir kiracı
için (biten filo pilotu için değil; onun için bölüm 2):
kiracı detayında önce **Askıya Al** (bir neden yazın), sonra **Etkinleştir**. Etkinleştir durumu
`active` yapar ve deneme bitişi artık girişi engellemez. Deneme bitiş tarihi kayıtta kalır ve
detay sayfasında görünmeye devam eder; bu bir düzeltme değil, kod değişene kadar kullanılacak bir
yoldur. Askıya alma sırasında kullanıcıların oturumları kapanır.

## 2. Pilottan ücretli pakete geçmek

1. Yazılı siparişi alın: paket, gemi sayısı, aylık ya da yıllık ödeme, fatura bilgileri.
2. Konsolda **Düzenle**: Plan ve sınırları siparişe göre girin, **Kaydet**. Pilot sürerken de,
   süresi bittikten sonra da aynı adımdır: pilotu biten çalışma alanı seçilen planla yeniden açılır
   ve kullanıcılar verileriyle birlikte girebilir. Plan seçilince form o planın varsayılan gemi ve
   kullanıcı sayısını yazar; kaydetmeden önce siparişe göre düzeltin. **Etkinleştir** tek başına
   biten bir pilotu açmaz; etkinleştirin, sonra planı **Düzenle**'de seçin. Askıya alınmış bir
   pilotun planı değiştirilemez ("Bu çalışma alanı askıya alınmış" uyarısı çıkar); askı 31. gün
   de sürer.
   Pilottaki çalışma alanının durumu ve tarihleri elle değiştirilemez.
3. Faturayı kesin. Yıllık ödemede gemi başına aylık fiyat × gemi sayısı × 12; aylıkta gemi başına
   aylık fiyat × gemi sayısı.
4. Kiracının **Fatura E-postası** alanını doldurun.

## 3. Gemi sayısını değiştirmek

1. Üst pakete geçiş isteği uygulamadaki **Bu paketi iste** düğmesiyle destek kutusuna (operatör
   gelen kutusu) gelir. Aynı paket içinde gemi sayısını artırma ya da azaltma ve alt pakete geçiş
   için uygulamada düğme yoktur: müşteri support.neryth@gmail.com adresine yazar ya da uygulamadaki
   **Destek** bölümünden bir ileti açar. İstek kaydını sipariş ekine yazın.
2. Konsolda **Düzenle**:
   - Starter içinde kalıyorsa (1–3 gemi): Maks. Tesis = yeni gemi sayısı, Maks. Kullanıcı = × 5.
   - Starter müşterisi (1–3 gemi) gemi başına 5'ten fazla kullanıcı istiyorsa: plan Starter kalır.
     Kullanıcı sınırını ve fiyatı müşteriyle anlaşın, Maks. Kullanıcı'yı anlaşılan sayıya yükseltin
     ve anlaşılan fiyatı müşterinin destek kaydına (operatör gelen kutusundaki ileti dizisi) yanıt
     olarak yazın; konsolda kiracı notu alanı yoktur. Aynı bilgiyi siparişe de ekleyin.
   - 4. gemiye çıkıyorsa: Plan `pro`, Maks. Tesis = yeni sayı, Maks. Kullanıcı = 999.
   - 3 veya daha aza iniyorsa: Plan `basic`, Maks. Tesis = yeni sayı, Maks. Kullanıcı = × 5.
     Kullanıcı sayısı yeni sınırın üstündeyse önce müşteriyle hangi kullanıcıların kapatılacağını
     netleştirin; sınır mevcut kullanıcıları kapatmaz, sadece yenisini engeller.
   - 16. gemiye çıkıyorsa: Enterprise görüşmesi.
3. **Kaydet** ve sonraki faturayı yeni gemi sayısıyla kesin.

## 4. Aboneliği sona erdirmek

- Pilot sonunda devam etmeyen ya da aboneliğini bitiren müşteri Free pakete döner. Pilotu bitip
  kapanmış çalışma alanı, plan Free yapılınca yeniden açılır. Planı Free yapmak tek başına yeterli
  değildir: sınır yalnızca yeni gemi ve kullanıcı eklemeyi engeller,
  mevcut bütün gemiler ve kullanıcılar çalışmaya devam eder. Adımlar:
  1. Müşteriyle hangi **tek geminin** Free pakette kalacağını ve hangi **üç kullanıcının** devam
     edeceğini yazılı olarak (destek iletisi ya da e-posta) netleştirin.
  2. Müşteriden diğer gemilerin bakım planını ve ekipman geçmişini CSV olarak dışa aktarmasını,
     sonra bu gemileri uygulamada silmesini isteyin. Silinmeyen gemiler okunabilir ve kullanılabilir
     kalır; bu durumu müşteriye ve siparişe not edin.
  3. Konsolda **Düzenle**: Plan **Ücretsiz plan** (`free`), Maks. Tesis 1, Maks. Kullanıcı 3,
     **Kaydet**.
  4. Kiracı detayındaki **Çalışma alanı kullanıcıları** listesinde, devam etmeyecek her kullanıcı
     için **Kullanıcıyı askıya al**; nedeni yazın (3 ile 500 karakter, denetim kaydına girer). Son
     aktif yönetici askıya alınamaz, bu yüzden kalan üç kişiden biri yönetici olmalıdır.
  5. Müşterinin gördüğü: askıya alınan kullanıcıların açık oturumları kapanır ve giriş
     yapamazlar; kalan kullanıcılar ve gemi aynen çalışır; yeni gemi ya da dördüncü kullanıcı
     eklemeye çalışınca sınıra ulaşıldı uyarısı çıkar; **Abonelik** sayfasında paket Free görünür.
- Ödeme yapılmazsa ya da erişim tamamen kapanmalıysa: kiracı detayında **Askıya Al** (neden
  zorunludur). Kullanıcılar giriş yapamaz, veriler durur. Ödeme gelince **Etkinleştir**.
- Müşteri verilerinin silinmesini isterse: hesap silme politikasındaki süreç uygulanır; bu
  runbook veriyi silmez.

## Kontrol listesi

- [ ] Plan kodu, Maks. Tesis ve Maks. Kullanıcı siparişle aynı.
- [ ] Denetim kaydında `TENANT_UPDATE` (pilotta `FLEET_PILOT_START`) satırı var.
- [ ] Pilot bitiş tarihi takvimde.
- [ ] Fatura sipariş, gemi sayısı ve ödeme dönemiyle uyumlu; vergiler eklendi.
