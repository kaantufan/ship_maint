# Müşteri paket ayarı: pilot, ücretli pakete geçiş, gemi sayısı, sona erme

Bu runbook, ücretli bir müşteriyi yeni faturalama kodu olmadan, operatör konsolundaki mevcut
araçlarla kurmayı anlatır. Fiyatlar ve paket sınırları `shared/commercial/catalog.mjs` içindedir;
sitedeki fiyatlandırma sayfası oradan üretilir.

## Paketler (1 Aralık 2026)

| Paket | Konsoldaki plan (kod) | Gemi | Kullanıcı | Liste fiyatı (vergi hariç) |
| --- | --- | --- | --- | --- |
| Free | Ücretsiz plan (`free`) | 1 | 3 | Ücretsiz, kartsız, süresiz |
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

Önerilen yol, müşterinin kendi kaydıyla açılan çalışma alanıdır. Böylece çalışma alanında abonelik
kaydı olur ve uygulamadaki **Abonelik** sayfası ile **Bu paketi iste** düğmesi çalışır.

1. Tanıtım görüşmesini yapın; gemi sayısını, gemi tiplerini ve ekipman listesinin biçimini (Excel
   ya da CSV) not edin.
2. Müşteriden `app.neryth.com/register` üzerinden Free paketle kaydolmasını isteyin (kart yok,
   koşulları kendisi kabul eder). E-postasını doğrulayınca çalışma alanı açılır.
3. Konsolda kiracıyı bulun, **Düzenle**:
   - 1–3 gemi: Plan `basic`, Maks. Tesis = gemi sayısı, Maks. Kullanıcı = gemi sayısı × 5.
   - 4–15 gemi: Plan `pro`, Maks. Tesis = gemi sayısı, Maks. Kullanıcı = 999.
   - 16 ve üzeri: Plan `enterprise`, sınırlar görüşmeye göre.
   **Kaydet**, step-up doğrulamasını tamamlayın.
4. Ekipman listesini aktarın: Excel dosyasını CSV'ye çevirip uygulamadaki ekipman içe aktarma
   ekranından yükleyin (gerekirse **Taklit Et** ile müşterinin yöneticisi olarak; bu da denetim
   kaydına düşer). Benzer gemilerde ekipmanı gemiden gemiye kopyalama özelliğini kullanın.
5. Pilot bitiş tarihini (başlangıç + 30 gün) takviminize yazın ve müşteriye e-postayla bildirin.
   Konsol pilotu kendiliğinden kapatmaz; bitişi siz yönetirsiniz.

Yedek yol (müşteri kendi kaydolmak istemezse): **+ Yeni Kiracı** ile çalışma alanını siz açın,
**Deneme Günü** alanına `0` yazın, plan ve sınırları yukarıdaki gibi girin, ilk yöneticiyi
oluşturun. Bu yolla açılan çalışma alanında abonelik kaydı oluşmaz: uygulamadaki **Abonelik**
sayfası "yüklenemedi" der ve yükseltme isteği düğmesi görünmez. **Deneme Günü** alanına 30
yazmayın: deneme bitince kullanıcılar giriş yapamaz ve ücretliye geçişte konsoldaki düzenleme
formu bu süreyi kaldırmaz. Form yeni kiracıda bu alanı 0 ile açar.
Form ayrıca Starter varsayılanlarıyla (5 kullanıcı, 1 gemi) açılır ve plan seçimi değişince bu
sayılar değişmez: kaydetmeden önce **Maks. Kullanıcı** ve **Maks. Tesis** alanlarını siparişe göre
kontrol edin.

Geçici çözüm (workaround), konsolda deneme süresi verilmiş ve süresi bitmiş bir kiracı için:
kiracı detayında önce **Askıya Al** (bir neden yazın), sonra **Etkinleştir**. Etkinleştir durumu
`active` yapar ve deneme bitişi artık girişi engellemez. Deneme bitiş tarihi kayıtta kalır ve
detay sayfasında görünmeye devam eder; bu bir düzeltme değil, kod değişene kadar kullanılacak bir
yoldur. Askıya alma sırasında kullanıcıların oturumları kapanır.

## 2. Pilottan ücretli pakete geçmek

1. Yazılı siparişi alın: paket, gemi sayısı, aylık ya da yıllık ödeme, fatura bilgileri.
2. Konsolda **Düzenle**: Plan ve sınırları siparişe göre girin (pilotta girdiğiniz değerler zaten
   doğruysa değişiklik gerekmez). **Kaydet**.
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

- Pilot sonunda devam etmeyen ya da aboneliğini bitiren müşteri Free pakete döner. Planı Free
  yapmak tek başına yeterli değildir: sınır yalnızca yeni gemi ve kullanıcı eklemeyi engeller,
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
- [ ] Denetim kaydında `TENANT_UPDATE` satırı var.
- [ ] Pilot bitiş tarihi takvimde.
- [ ] Fatura sipariş, gemi sayısı ve ödeme dönemiyle uyumlu; vergiler eklendi.
