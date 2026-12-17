# Paket fiyat (seçenek C) — rapor

- **Dal:** `feat/paket-fiyat` (yerel).
- **Çalışma klasörü:** `neryth-duzeltme/paket-fiyat`.
- **Durum:** commit, push, deploy ve PR yok. Canlı sisteme istek atılmadı.
- **Kaynak:** `neryth-satis-2026-12/fiyat-yeni/ONERI.md` §1 C ve §3.
- **Kapsam dışı:** pazarlama sitesi ve sözleşme metni (bkz. "Sahibine kalanlar").

## Ne değişti

| Alan | Değişiklik |
| --- | --- |
| Katalog | `shared/commercial/catalog.*`: paket fiyatları ve ekler (fiyatlar aşağıda). |
| Plan sınırları | `planDefinitions.ts`: tesis sınırı ücretli paketlerde ve pilotta kalktı. Ekipman, depolama ve aylık AI havuzu eklendi. |
| Koltuk | Yalnız ADMIN, MANAGER ve TECHNICIAN sayılır. Oluşturma, rol değişikliği, yeniden etkinleştirme ve durum değişikliği kontrol edilir; izleyiciyi teknisyene yükseltmek de buna dahil. Admin kiracı kartı da aynı sayımı gösterir. |
| Ekipman sınırı | Parça oluşturma ve toplu içe aktarma şirket satırını kilitleyip kontrol eder ve sınır aşılırsa 403 `EQUIPMENT_LIMIT_REACHED` döner. Toplu içe aktarma sığmıyorsa hiçbir satır eklenmez. Demo verisi de sınıra uyar. |
| Şirket bazlı ekler | `Company.maxEquipment` ve `maxStorageMB` (boş = paket varsayılanı). Ek kullanıcı `maxUsers` ile girilir. |
| AI | Paket başına sabit aylık havuz, isteğe bağlı şirket tavanıyla. Kişi başı hak artık okunmuyor. |
| Pilot | Profesyonel sınırlarıyla 30 gün. Çalışma alanı başına bir kez, vergi numarası başına bir kez (danışma kilidi + `Company.taxId`). Konsolda vergi numarası istenir. |
| E-posta | Kayıt yinelemesi posta kutusu anahtarıyla bakılır: `+etiket` silinir; Gmail'de noktalar düşer ve googlemail gmail sayılır. |
| Oturum | Kullanıcı başına en çok 2 cihaz; web ve mobil birlikte sayılır. Yalnız güncel yetki parmak iziyle yenilenebilen telefonlar sayılır, yani şifre sıfırlama kayıp telefonun yerini boşaltır. Mobilde `MOBILE_DEVICE_LIMIT_REACHED` ve 11 dilde mesaj. |
| Admin konsolu | Kiracı formunda Maks. ekipman, Maks. depolama (MB) ve Vergi numarası alanları. Plan değişince ekler sıfırlanır. Etkin sınırlar listede ve detayda görünür. |
| Abonelik sayfası | Kullanım kartlarına ekipman eklendi; paket kartları, ekler, fiyat notu ve 11 dil güncellendi. |
| Runbook | `docs/runbooks/musteri-paket-ayari.md` baştan yazıldı; etiketler arayüz metniyle eşleştirildi. |
| Açılış sitesi | `scripts/landing` eski gemi başına kataloğun dondurulmuş kopyasını (`vessel-catalog.mjs`) okur; site bayt bayt aynı kalır. |

**Fiyatlar** (USD, KDV hariç, aylık; parantez içinde yıllık ödemede aylık):
- Başlangıç 119 (99): 8 kullanıcı, 2.000 ekipman, 10 GB, 400 AI.
- Profesyonel 299 (249): 25 kullanıcı, 10.000 ekipman, 50 GB, 1.500 AI.
- Ücretsiz: 3 kullanıcı, 1 saha, 100 ekipman, 250 MB, 20 AI.
- Kurumsal: sözleşmeyle.
- Ekler: ek kullanıcı 15 (12); +2.000 ekipman 25 (20).

## Göç kuralı (migration `20261207120000_package_pricing`)

Veri silinmez; hiçbir kullanıcı, saha ya da oturum kapanmaz; kullanıcı sınırları yalnız yukarı gider. Ekipman sınırı ve sabit AI havuzu ise yenidir ve göç bunları kendiliğinden yükseltmez. Ayrıntılar:

- **Yeni sütunlar:** `maxEquipment`, `maxStorageMB`, `taxId` ve `aiAssistsMonthlyPool`. Hepsi boş başlar, yani paket varsayılanı geçerlidir. Tek ek indeks `taxId` üzerinde.
- **Kullanıcı sınırları:** `basic`, `team` ve `professional` en az 8 olur; `pro` ve `evaluation` en az 25. Kural `GREATEST` olduğu için Fleet Pro'nun 999'u korunur.
- **Saha:** ücretli paketlerde sınırsız; eski `maxFacilities` değeri yok sayılır.
- **AI:** admin'in eski kişi başı AI hakkı, göç günündeki eşdeğer havuza dondurulur (hak × aktif kullanıcı). Kişi başı ayar yapılmamış çalışma alanları yeni sabit havuza geçer; bu havuz eskisinden küçük olabilir (örnek: 3 kullanıcılı Free'de 30 yerine 20).
- **Depolama:** varsayılanlar eskisinden küçük değil.
- **Sınırın üstündekiler:** 100'den fazla ekipmanı olan Free alanı ya da 2.000'den fazla ekipmanı olan Başlangıç alanı gibi. Bu alanlar bütün verisini korur ama deploy anından itibaren yeni ekipman ekleyemez. Havuzu küçülen alanın AI'ı da ay içinde durabilir.
- **Deploy öncesi:** runbook'taki salt okunur sorgu bu alanları listeler; her biri için operatör ek tanımlar ya da müşteriye bilgi verir. Bu bir sahip kararıdır (bkz. açık soru 2).
- **Koltuk sayımı:** artık izleyiciler sayılmıyor. Bu yüzden kimse yeni sayıma göre sınırın üstüne düşmez.
- **Geri alma:** SQL dosyasının başında yazılı. Yükseltilen `maxUsers` değerleri geri düşürülmez.

## Test ve derleme

Bu makinede (Windows) çalıştırılanlar:

| Kontrol | Sonuç |
| --- | --- |
| Backend `tsc --noEmit` | 0 hata |
| Backend vitest (tamamı) | 8.208 geçti, 141 kaldı, 168 atlandı |
| Frontend `tsc`, lint, `vite build` | geçti |
| Frontend vitest (tamamı) | 203 dosya / 3.416 test geçti, 1 atlandı |
| `test:commercial-packages`, katalog testi | 396 + 9 geçti |
| `test:landing:unit` | 214 geçti |
| i18n eşleşmesi (strict), `check:api-contract` | geçti |
| Mobil `typecheck`, ilgili jest dosyaları, dil sözleşmesi | geçti (144 + 7) |

Backend'de kalan 141 test, değişiklikten önceki taban çizgisiyle birebir aynı. Bunlar Postgres ister ya da Windows'a özgüdür (mobil ek, yük profili, depolama betikleri, RAG değerlendirme).

Önceki bir tam koşuda `chatService` testi bir kez kaldı. Tek başına çalıştırınca 89/89 geçti, son tam koşuda da geçti; yük altında kararsız.

Daldan önce de kırmızı olan, bu işten bağımsız kontroller:
- **`check:landing-release`:** `scripts/landing/content/legal/en.mjs`, 5 Aralık'ta (`7615f830`) değişmiş ama `landing_page/` yeniden üretilmemiş.
- **`check:i18n-leak`:** 17 eski sektör terimi; hiçbiri bu dalda eklenmedi.
- **Kök eslint:** ilgisiz 3 betikte 4 hata.
- **Backend `test:build-boundary`:** Windows yol ayırıcısı yüzünden kırmızı (`path.join` ters bölü üretiyor).
- **Frontend `build`'in son adımı:** `NODE_ENV=…` sözdizimi Windows'ta çalışmıyor. Adımı elle çalıştırdım, 3/3 geçti.

## Test edilemeyenler ve nedeni

- **Postgres gerektirenler:** Postgres ve Docker bu makinede yok. Şunlar gerçek veritabanında hiç çalışmadı:
  - göç SQL'i;
  - vergi numarası danışma kilidi ve JSON yolu sorgusu;
  - kilit sırası (önce şirket, sonra tesis);
  - eşzamanlı iki isteğin aynı koltuğu ya da ekipmanı alması.

  Birim testleri bunları sahte Prisma ile kapsıyor.
- **Playwright e2e ve k6:** sunucu ve veritabanı gerektirdiği için çalıştırılmadı.
- **Canlı veri:** kural gereği sorgulanmadı. Hangi kiracının sınır üstünde kaldığı, runbook'taki salt okunur sorguyla deploy öncesi görülmeli.
- **Mobil:** tam paket ve lint çalışmadı, yalnız değişen dosyaların testleri.

## Ekipman sınırları ve seed verisi

| Kaynak | Varlık | Parça | Sistem |
| --- | --- | --- | --- |
| `backend/prisma/seed.ts` | MV Marmara Star | 4 | 2 |
| `backend/prisma/seed.ts` | atölye | 1 | – |
| `demoSeedService` | MV Demo Star | 5 | – |
| `demoSeedService` | atölye | 1 | – |

Bu veriler örnek amaçlı; 2.000 ve 10.000 sınırının yeterli olup olmadığını göstermez.

Genel bilgi, doğrulanmadı: bir geminin bakım sisteminde yüzlerce ile birkaç bin arası bileşen olabilir, yani 2 gemi 2.000'i aşabilir. İlk pilot müşterinin gerçek ekipman listesi sayılmalı.

## Açık sorular (Kaan)

1. **Depolama bütçesi:** üretim compose'unda sunucunun toplam depolama bütçesi varsayılan olarak 512 MiB (`STORAGE_BUDGET_HARD_LIMIT_BYTES`). Paketler ise 10–50 GB vaat ediyor. Satıştan önce disk ve bu değer büyütülmeli.
2. **Sınırın üstüne düşen mevcut çalışma alanları:** iki seçenek var.
   - **(a) Şimdiki hal:** göç dokunmaz. Deploy öncesi sorgu listeyi verir ve operatör tek tek karar verir.
   - **(b) Göç kendiliğinden yükseltsin:** sınırın üstündeki alanlara ekipmanda bugünkü sayının üstünde bir sınır, AI'da eski havuz yazılır. Bu değerler, plan yükselse bile elle düzeltilene kadar kalır.

   Canlı veriye bakmadığım için (a)'yı seçtim; tersini istersen söyle.
3. **Ekipman sınırları** gerçek gemi listesine göre 2.000 / 10.000 olarak kalsın mı?
4. **Kurumsal alan adı kuralları yok:** "alan adı başına bir çalışma alanı" ve pilot için alan adı kontrolü uygulanmadı; yalnız vergi numarası ve e-posta kuralları var.
5. **Paket isteği bileti:** abonelik sayfasından açılan bilette plan adları İngilizce katalog adlarıyla gidiyor.
6. **`godDashboard.ts`:** kullanıcı oluştururken koltuk sınırını kontrol etmiyor. Kurala uyarak dokunulmadı.
7. **Kendi kendine değerlendirme yolu** (elle onay, canlıda kapalı): artık 25 kullanıcı ve sınırsız saha veriyor ve vergi numarası sormuyor.
8. **Deploy öncesi açılmış kayıtlar:** `+etiket` ya da noktalı adresle açılmış bekleyen kayıtlar yeniden gönderimde bulunamaz. Eski pilotların işaretinde vergi numarası yok. Kayıt hız sınırı artık posta kutusu başına sayıyor.
9. **Toplu ekipman içe aktarma** şirket kilidini en fazla 30 sn tutabilir.

## Sahibine kalanlar (bu dalda yok)

- **Pazarlama sitesi** (`neryth-tasarim/sinema/site`) ve **eski açılış sitesi** (`scripts/landing`) hâlâ gemi başına fiyat gösteriyor. Site değişince importlar `shared/commercial/catalog.mjs`'e çevrilip `vessel-catalog.mjs` silinmeli.
- **Sözleşme metni** (`scripts/landing/content/legal/en.mjs`, `tr.mjs`): yeniden satış yasağı, "bir şirket bir çalışma alanı", 2 cihaz, paket ve ek tanımları eklenmeli. Ardından `landing_page/` yeniden üretilmeli; bu ayrıca bugünkü `check:landing-release` kırmızısını da kapatır.

## Bağımsız kod incelemesi

İşi yapmayan ayrı bir inceleyici (`ecc:code-reviewer`, Opus) bütün farkı okudu; düzeltmelerden sonra aynı inceleyici yeniden sınadı.

**Sonuç:** kiracılar arası sızıntı ya da güvenlik engeli bulunmadı. Üçüncü turda açık bulgu kalmadı.

Düzeltilen bulgular:
1. **Ekipman sayımı.** Silinmiş sistemdeki parçalar sayılmaya devam ediyordu ve müşteri bunları silemiyordu. Artık tek ortak filtre var: parça, sistemi ve sahası silinmemiş olmalı. Pasif sahadaki parçalar bilerek sayılıyor; böylece sahayı kapatıp sınırı aşmak mümkün olmuyor.
2. **Cihaz sınırı.** Artık yenilenemeyen telefonlar 30 güne kadar yer tutuyordu. Şimdi yalnız güncel parmak izli cihazlar sayılıyor. Eski parmak izli bir kurulum yeniden girerken de kontrolden geçiyor; ikinci turda bulunan açık buydu.
3. **Mobil mesaj.** Web'deki Aktif Oturumlar sayfası yalnız tarayıcı oturumlarını kaldırabiliyor; mesaj artık bunu söylüyor ve şifre sıfırlamayı son çare olarak gösteriyor.
4. **Vergi numarası.** `TR` ile başlayan 10–11 haneli numara artık önek olmadan aynı numara sayılıyor.
5. **İçe aktarma meşgul mesajı.** Artık "bu çalışma alanında" diyor (backend ve 11 dil).
6. **Göç yorumu ve runbook.** Ekipman ve AI sınırının göçte yükselmediği açıkça yazıldı. Deploy öncesi sorgu aynı ekipman filtresini kullanıyor.

Bilerek bırakılanlar (açık soru 7–8):
- Deploy öncesi açılmış etiketli ya da noktalı Gmail kayıtları yeniden gönderimde bulunamaz. Düzeltmek şema değişikliği ister.
- Beta modundaki değerlendirme vergi numarası sormuyor.
- İş emri, silinmiş sistemdeki bir parçaya hâlâ açılabiliyor. Bu eskiden beri böyle ve sınırı aşmanın pratik bir yolu değil.

## Temizlik uyarısı

Bu çalışma klasöründe şu klasörler başka kopyalara bağlantıdır (junction):
- `node_modules`, `shared/node_modules`, `frontend/node_modules`, `mobile/node_modules`;
- `backend/node_modules` içindeki 488 alt klasör.

Klasörü silmeden önce bunları **yalnız bağlantı olarak** kaldırın (`cmd /c rmdir <yol>`, `/s` olmadan). Aksi halde `Remove-Item -Recurse` ya da benzeri bir komut bağlantının hedefindeki, yani `filo-pilotu` ve `neryth-sistem-denetimi` klasörlerindeki paketleri silebilir. `backend/node_modules` içindeki `.prisma`, `@prisma`, `prisma` ve `.bin` gerçek klasördür.
