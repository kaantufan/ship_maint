# Müşteri paket ayarı: pilot, ücretli pakete geçiş, ekler, sona erme

Bu runbook, ücretli bir müşteriyi yeni faturalama kodu olmadan, operatör konsolundaki mevcut
araçlarla kurmayı anlatır. Fiyatlar ve paket sınırları `shared/commercial/catalog.mjs`, ürünün
uyguladığı sınırlar `backend/src/services/planDefinitions.ts` içindedir.

7 Aralık 2026'dan beri fiyat **pakete** bağlıdır. Paket, bakımı yapan kişi sayısına göre seçilir.
Saha (gemi, fabrika, istasyon) sayısı ücretli paketlerde sınırsızdır. Sistemi sömürmeye karşı
ekipman sayısı, depolama ve aylık AI havuzu sınırlıdır.

## Paket fiyatlandırmasının ilk deploy'undan önce

Bu altı madde yapılmadan paket fiyatlandırmasını içeren sürüm canlıya alınmamalıdır.

1. **Göç kuralı: kimse kilitlenmez, veri silinmez.** Veritabanı göçü
   (`20261207120000_package_pricing`) şunları yapar:
   - Yeni alanlar ekler: Maks. ekipman, Maks. depolama, vergi numarası, AI havuzu. Hepsi boştur;
     boş alan paketin varsayılanını kullanır.
   - Kullanıcı sınırını yalnızca yükseltir: `basic` ve `team` en az 8, `pro` ve pilot en az 25
     olur. Daha yüksek bir sayı girilmişse o sayı kalır. Fleet Pro'daki 999 ("sınır yok") korunur.
   - Kişi başı AI ayarı girilmiş kiracılarda, deploy günündeki havuzu (kişi başı hak × onaylı aktif
     kullanıcı) sabit havuz olarak yazar.
   - Hiçbir kaydı silmez, hiçbir kullanıcıyı ya da sahayı kapatmaz.

   Kod tarafında:
   - Ücretli paketlerde ve pilotta saha sınırı yoktur. Free'de 1 saha sınırı kalır.
   - Kullanıcı sınırını yalnız yönetici, müdür ve teknisyen doldurur. Talep açan ve izleyen
     ücretsizdir. Sayım küçüldüğü için kimse yeni sınırın üstüne çıkmaz.

   Sınır her zaman yalnız **yeni** kayıt eklemeyi engeller. Sınırın üstündeki kiracı bütün verisini
   görür ve kullanmaya devam eder. Ama göç ekipman sınırını ve AI havuzunu kendiliğinden
   yükseltmez: bugün paket sınırının üstündeki kiracı, deploy anından itibaren yeni ekipman
   ekleyemez; havuzu küçülen kiracının AI'ı ay içinde durabilir. Bu yüzden aşağıdaki listeyi
   deploy'dan önce çıkarın ve her satıra karar verin.

   Deploy'dan **önce** şu salt okunur sorguyla etkilenen kiracıları çıkarın:

   ```sql
   SELECT c.id, c.name, c.subdomain, c.plan, c."maxUsers",
          (SELECT count(*) FROM users u WHERE u."companyId" = c.id AND u."isActive" AND u."deletedAt" IS NULL
             AND u.role IN ('ADMIN','MANAGER','TECHNICIAN')) AS operation_users,
          (SELECT count(*) FROM facilities f WHERE f."companyId" = c.id AND f."isActive" AND f."deletedAt" IS NULL) AS sites,
          (SELECT count(*) FROM parts p JOIN systems s ON s.id = p."systemId" JOIN facilities f ON f.id = s."facilityId"
             WHERE p."companyId" = c.id AND p."deletedAt" IS NULL AND s."deletedAt" IS NULL AND f."deletedAt" IS NULL) AS equipment,
          (SELECT count(*) FROM users u WHERE u."companyId" = c.id AND u.status = 'APPROVED' AND u."isActive" AND u."deletedAt" IS NULL) AS ai_users
   FROM companies c ORDER BY c.plan, c.name;
   ```

   Kiracı türüne göre yapılacaklar:
   - **Ekipman sayısı paket sınırının üstünde** (Free 100, Başlangıç/Team 2.000, Profesyonel/Fleet
     Pro ve pilot 10.000): müşteri yeni ekipman ekleyemez. Ya bilgi verin ya da konsolda
     **Maks. ekipman**'ı bugünkü sayının **üstünde** bir değere yükseltin; bugünkü sayıya eşitlemek
     yeni eklemeyi yine engeller. Ücretli müşteride bu, ek ekipman bloğu satışıdır ya da eski
     anlaşmanın korunmasıdır; kararı destek kaydına yazın.
   - **Free, birden fazla aktif saha:** müşteri yeni saha ekleyemez. Bugünkü kural da buydu.
   - **AI havuzu küçülenler:** eski havuz, paket başına kişi başı hak × aktif kullanıcıydı (Free
     10, Starter 50, Team 80, Fleet Pro 130, Enterprise 200). Yeni sabit havuz bundan küçükse,
     isterseniz **AI Kullanımı ve Maliyet** sayfasında **Çalışma alanının aylık AI havuzu** alanına eski değeri yazın.
     Örnek: 3 kullanıcılı Free'nin hakkı 30'du, yenisi 20.
   - **Gemi başına fiyatla anlaşmış ücretli müşteriler:** sözleşmedeki fiyat değişmez. Yenilemede
     paket fiyatına geçirin ve anlaşmayı destek kaydına yazın.

2. **Depolama bütçesi.** Sunucudaki `STORAGE_BUDGET_HARD_LIMIT_BYTES` değerini kontrol edin
   (varsayılanı 536870912 bayt, yani 512 MiB; `docker-compose.prod.yml`, `.env.production.example`).
   - Bu sınır tek kiracı için değil, **bütün kiracıların toplamı** içindir. `storageService.ts` her
     yüklemeden önce uygular.
   - Paketler artık çok daha büyük alan vaat ediyor: Başlangıç 10 GB, Profesyonel ve pilot 50 GB.
     Tek bir müşteri 512 MiB'ı doldurabilir.
   - Dolunca **herkesin** yüklemesi başarısız olur. Sınır, dosyaların saklanan eski sürümlerini de
     saydığı için daha erken dolabilir.
   - İlk ücretli müşteri ya da pilot fotoğraf yüklemeden önce sınırı ve diski büyütün.

3. **Oturum sınırı.** Bir kullanıcı aynı anda en fazla 2 cihazda oturum açabilir. Eskiden yönetici
   5, diğer roller 3 cihazda açabiliyordu. Bugün 3 ya da daha fazla açık oturumu olanların
   oturumları kapanmaz. Ama yeni bir cihazdan girmek için önce bir cihazı kaldırmaları gerekir.
   Destek sorularına hazırlıklı olun.

4. **Hukuki sürümler.** Kullanım Koşulları'na yeniden satış yasağı ve "bir şirket, bir çalışma alanı"
   maddeleri eklenecek. Bu dalda metin değişmedi. Metin değişince, esaslı sayarsanız şu yerler
   birlikte değişir; bu runbook sürümleri değiştirmez:
   - `scripts/landing/content/legal/en.mjs:14` ve `tr.mjs:14` içindeki `MOBILE_REVISION` (Kullanım
     Koşulları'nın, Gizlilik'in ve Hesap silme'nin tarihi ve sürümü);
   - `backend/src/config/selfRegistration.ts:5` (kayıt onayındaki koşullar sürümü);
   - `frontend/src/services/api/auth.ts:40` (`SELF_REGISTRATION_LEGAL_VERSION`). Bu ön yüz sabiti
     Kullanım Koşulları ve Gizlilik onayını **birlikte** taşır; `selfRegistration.ts:6` (gizlilik) ile
     de uyumlu kalmalıdır.
   İade Politikası diğer belgelerle ortak onay bloğundan (`en.mjs:6-8`, `tr.mjs:6-8`) tarih alır; onu
   tek başına güncellemek için ayrı bir sürüm sabiti gerekir.

5. **Pilot olaylarında açık vergi numarası kalmamalı.** Fleet Pilot olayı numarayı değil, onun anahtarlı
   özetini (`taxIdDigest`) saklar. Deploy edilecek veritabanında salt okuma ile kontrol edin:
   `SELECT count(*) FROM subscription_events WHERE metadata ? 'taxId';` Sonuç **0** olmalı. Sıfır
   değilse, bu dalın eski bir yapısı o veritabanında çalışmıştır: deploy'u durdurun ve satırları
   sahiple birlikte ele alın.

6. **Kayıt parolalarının emekliye ayrılması (`backend/scripts/retire-sign-up-passwords.ts`).**
   Bu sürümden önce e-postasını doğrulamış, kendi kaydıyla gelen sahipler hâlâ kayıt formunda
   yazdıkları parolayı kullanıyor. O parolayı, adresi kaydeden herkes bilir. Betik, posta kutusunun
   sahibinin parolayı sonradan seçtiğine dair kanıt bulamadığı her hesapta parolayı bilinemez bir
   özetle değiştirir. Ayrıca bekleyen e-posta değişikliğini iptal eder ve bütün oturumları kapatır.

   **Ne zaman ve nasıl:**
   - Yayın bakım penceresinde, trafik (kayıt ve giriş) kapalıyken.
   - `--verified-before`, yeni sürümün hizmete girdiği andır (ISO zaman, ör. `2026-12-20T10:00:00Z`).
     Bundan sonraki doğrulamalar zaten bilinemez bir parola alıyor.
   - `SELF_REGISTRATION_HMAC_SECRET`, kayıtlar alınırken kullanılan değer olmalı. Değilse betik
     çalışmaz ya da her hesabı "kutusu değişmiş" sayar.
   - Önce kuru çalıştırma (varsayılan), sonra **veritabanı yedeği**, sonra `--apply`, sonra yine kuru
     çalıştırma:

     ```
     cd backend
     npx ts-node --transpile-only scripts/retire-sign-up-passwords.ts --verified-before <yayın anı>
     npx ts-node --transpile-only scripts/retire-sign-up-passwords.ts --verified-before <aynı an> --apply
     ```
   - Betik **e-posta göndermez**. `retire` sayısı, "Parolamı unuttum" kullanmaları söylenmesi gereken
     sahip sayısıdır. Onay bekleyen sahipler bunu ancak onaydan sonra yapabilir.
   - Çıktıda yalnız sayılar var; kimlik, adres ya da isim yok. Hesapları bulmak için aşağıdaki
     sorgular kullanılır. Sonuçlar operatörün ekranında kalır; dosyaya, kanala ya da destek kaydına
     kimlik dışında bir şey yazılmaz.

   **Kuru çalıştırmada bakılacak sayılar:**
   1. `failed` **0** olmalı. Değilse `--apply` yapılmaz.
   2. `verifiedOwners.total` = `pendingApproval + active + other` + `skipped`'in üçü + `failed`.
   3. `skipped.MISSING` **0** olmalı (sahibi olmayan kayıt satırı veri tutarsızlığıdır).
   4. `retire`: parolası sıfırlanacak sahip sayısı (iletişim kararı).
   5. `review.signedInSinceVerification`, `review.signedInPasswordChange`: `retire` içindeki, hesabı
      gerçekten kullanan sahipler. İletişim listesi bunlarla başlar.
   6. `review.mailboxMoved` ve `review.confirmedEmailChange`: **sıfırdan büyükse pencere, bu hesaplar
      elle incelenmeden kapatılmaz.** Adres doğrulayan kutudan başka bir kutuya taşınmışsa sıfırlama
      bağlantısı yeni kutuya gider; betik bu hesabı kurtarmaz. `mailboxMoved` neredeyse `total`'e
      eşitse sır yanlıştır: durun.
   7. `chosen.retired` ilk çalıştırmada 0 olmalı. `changedUnderLock` kuru çalıştırmada her zaman 0.
   8. `--apply`'dan sonraki kuru çalıştırmada: `retire` 0, `chosen.retired` = uygulanan `retire`,
      `failed` 0.

   **İnceleme sayılarının arkasındaki hesaplar** (salt okuma; yalnız kimlik döndürür):

   ```sql
   -- psql; cutoff, betiğe verilen --verified-before ile aynı olmalı
   \set cutoff '2026-12-20T10:00:00Z'
   SELECT e."companyId", e."ownerUserId",
          lower(u.email) IS DISTINCT FROM lower(c."billingEmail") AS mailbox_moved,
          EXISTS (SELECT 1 FROM notification_outbox n
                   WHERE n."companyId" = e."companyId" AND n."recipientId" = e."ownerUserId"
                     AND n."eventType" = 'SECURITY_EMAIL_CHANGE_NEW' AND n."deliveryStatus" = 'CONFIRMED') AS confirmed_email_change,
          EXISTS (SELECT 1 FROM activity_logs a
                   WHERE a."companyId" = e."companyId" AND a."entityType" = 'User' AND a."entityId" = e."ownerUserId"
                     AND a."eventCode" = 'PASSWORD_CHANGED' AND a.outcome = 'SUCCESS') AS signed_in_password_change,
          EXISTS (SELECT 1 FROM activity_logs a
                   WHERE a."companyId" = e."companyId" AND a."userId" = e."ownerUserId" AND a.action = 'LOGIN'
                     AND a."createdAt" > e."verifiedAt" AND (a.outcome IS NULL OR a.outcome <> 'FAILURE')) AS signed_in_since_verification
   FROM self_service_enrollments e
   JOIN users u ON u.id = e."ownerUserId" AND u."companyId" = e."companyId"
   JOIN companies c ON c.id = e."companyId"
   WHERE e."verifiedAt" < (:'cutoff'::timestamptz AT TIME ZONE 'UTC') AND u."deletedAt" IS NULL
   ORDER BY e."verifiedAt";
   ```

   Sorgu ile betiğin sayıları birebir tutmayabilir:
   - **`mailbox_moved`:** Betik anahtarlı özeti karşılaştırır, SQL bunu hesaplayamaz. SQL bunun
     yerine bugünkü adresi kayıtta yazılan `billingEmail` ile karşılaştırır (`billingEmail`'i yalnız
     operatör konsolu değiştirir). `+etiket` ya da Gmail noktası farkını ve operatörün değiştirdiği
     fatura adresini de "taşınmış" sayar. Bu yüzden SQL listesi genellikle betiğin sayısından büyüktür.
     İki durumda küçük kalabilir: operatör kiracının fatura adresini sahibin yeni adresine çevirmişse,
     ya da betiğe verilen özet sırrı yanlışsa. **Kontrol:** SQL listesinde `mailbox_moved` doğru olan
     satır sayısı, betiğin `review.mailboxMoved` sayısına eşit ya da ondan büyük olmalı. Küçükse durun;
     fatura adreslerini ve sırrı inceleyin.
   - **Diğer iki işaret:** Betik giriş ve parola değiştirme işaretlerini yalnız sıfırlanacak
     hesaplarda sayar; SQL bütün sahipler için gösterir.

   **Ele geçirildiğinden şüphelenilen kiracıda betiğin geri almadıkları** (salt okuma, kiracı
   başına; kararı müşteriyle birlikte verin, kapatma uygulamadan ya da konsoldan yapılır):

   ```sql
   -- psql; incelenen şirketin kimliği
   \set company '<şirket id>'
   -- Sahibin doğrulamasından sonra eklenen kullanıcılar (sahibin ya da onun davet ettiklerinin daveti)
   SELECT u.id, u.role, u."invitedById", u."isActive", u."createdAt"
   FROM users u JOIN self_service_enrollments e ON e."companyId" = u."companyId"
   WHERE u."companyId" = :'company' AND u.id <> e."ownerUserId" AND u."createdAt" > e."verifiedAt" AND u."deletedAt" IS NULL;
   -- Doğrulamadan sonra açılan API anahtarları (oluşturan sütunu yok; zamana bakılır)
   SELECT k.id, k.prefix, k."isActive", k."createdAt", k."lastUsedAt"
   FROM api_keys k JOIN self_service_enrollments e ON e."companyId" = k."companyId"
   WHERE k."companyId" = :'company' AND k."createdAt" > e."verifiedAt";
   -- Doğrulamadan sonra açılan web kancaları
   SELECT w.id, w."isActive", w."createdAt"
   FROM webhook_subscriptions w JOIN self_service_enrollments e ON e."companyId" = w."companyId"
   WHERE w."companyId" = :'company' AND w."createdAt" > e."verifiedAt";
   -- Sahip hesabıyla yapılan işler
   SELECT a."createdAt", a.action, a."entityType", a."eventCode", a.outcome
   FROM activity_logs a JOIN self_service_enrollments e ON e."companyId" = a."companyId" AND a."userId" = e."ownerUserId"
   WHERE a."companyId" = :'company' AND a."createdAt" > e."verifiedAt"
   ORDER BY a."createdAt";
   ```

**Anahtar döndürme uyarısı.** Vergi numarası özeti `SECRET_ENCRYPTION_KEY` (yoksa `ENCRYPTION_KEY`)
ile türetilir. Bu anahtar değişirse yeni özetler eskileriyle eşleşmez ve "şirket başına bir pilot"
kuralı önceki pilotları görmez; aynı numarayla ikinci bir pilot açılabilir. Anahtar şifreli alanları da
çözdüğü için zaten habersiz döndürülemez. Döndürmek gerekirse önceki pilotların vergi numaralarını yeni
anahtarla yeniden özetleyen bir geçiş birlikte planlanmalıdır.

## Paketler (7 Aralık 2026)

Fiyatlar USD ve KDV hariçtir. Türkiye'deki müşteriye fatura, TCMB kuruyla TL olarak kesilir.

| Paket | Konsoldaki plan (kod) | Operasyon kullanıcısı | Saha | Ekipman | Depolama | AI / ay | Liste fiyatı |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Ücretsiz | Ücretsiz plan (`free`) | 3 | 1 | 100 | 250 MB | 20 | Ücretsiz, kartsız, süresiz |
| Pilot | Pilot (`evaluation`) | 25 | Sınırsız | 10.000 | 50 GB | 1.500 | Ücretsiz, kartsız, 30 gün, şirket başına bir kez |
| Başlangıç | `basic` | 8 | Sınırsız | 2.000 | 10 GB | 400 | Aylık 119; yıllık ödemede aylık 99 (yılda 1.188) |
| Profesyonel | `pro` | 25 | Sınırsız | 10.000 | 50 GB | 1.500 | Aylık 299; yıllık ödemede aylık 249 (yılda 2.988) |
| Kurumsal | `enterprise` | Anlaşmayla | Sınırsız | Anlaşmayla | Anlaşmayla | Anlaşmayla | Anlaşmayla |

**Ekler** (Başlangıç ve Profesyonel):
- Ek kullanıcı: aylık 15 USD, yıllık ödemede aylık 12 USD.
- Ek 2.000 ekipman: aylık 25 USD, yıllık ödemede aylık 20 USD.

**Kurallar:**
- **Operasyon kullanıcısı:** yönetici, müdür ve teknisyen. Talep açan ve izleyen kullanıcılar
  ücretsiz ve sınırsızdır. İzleyiciyi teknisyen yapmak da sınırı kontrol eder.
- **AI havuzu:** bütün çalışma alanı içindir. Kullanıcı eklemek havuzu büyütmez.
- **Başlangıç ve Profesyonel farkı:** Profesyonel'de Excel/CSV aktarımını Neryth yapar, destek
  önceliklidir ve API vardır. Başlangıç'ta e-posta desteği vardır.
- **Kurumsal:** 25'ten fazla operasyon kullanıcısı, 10.000'den fazla ekipman ya da grup şirketleri.
- **Bir çalışma alanı, bir tüzel kişilik:** fatura o şirketin vergi numarasına kesilir. Vergi
  numarasını konsolda kiracıya girin.
- **Team** (`team`) eski bir pakettir, satılmaz. O plandaki kiracılar Başlangıç sınırlarını alır.
- **İlk 3 referans müşteri:** 30 gün pilot ve ilk yıl %40 indirim. İndirim sitede yoktur; özel
  olarak teklif edilir ve faturaya yazılır. Konsolda ayrı bir ayarı yoktur.
- **Ödeme:** çevrimiçi kartla ödeme kapalıdır (`PAID_CHECKOUT_ENABLED=false`). Ücretli paket kısa bir
  görüşme ve yazılı siparişle başlar, faturayla ödenir. Fatura bu sistemin dışında kesilir.

## Konsolda neyi değiştiriyoruz?

Konsol: `app.neryth.com` üzerindeki operatör paneli, **Kiracılar** sayfası. Bir kiracının
detayında **Düzenle** ile şu alanlar değişir:

| Alan | Anlamı |
| --- | --- |
| **Plan** | Paket. Başlangıç `basic`, Profesyonel `pro` kodudur. |
| **Maks. operasyon kullanıcısı** | Operasyon kullanıcısı sınırı: paketteki sayı + satın alınan ek kullanıcı. |
| **Maks. Tesis** | Yalnız Ücretsiz planda geçerlidir (1). Ücretli paketlerde ve pilotta saha sınırsızdır; bu alan yok sayılır. |
| **Maks. ekipman** | Boş bırakılırsa paketin sınırı geçerlidir. Ek ekipman satılınca paket sınırı + 2.000 × adet yazılır. |
| **Maks. depolama (MB)** | Boş bırakılırsa paketin sınırı geçerlidir. Ek alan anlaşılırsa yeni toplam yazılır. |
| **Vergi numarası** | Şirketin VKN'si, TCKN'si ya da yabancı vergi numarası. Boşluk, nokta ve tire silinir. |

Kaydetme:
- **Kaydet**, yakın zamanda yapılmış bir yeniden kimlik doğrulama (step-up) ister.
- Denetim kaydına `TENANT_UPDATE` olarak, önceki ve yeni değerlerle yazılır.
- Plan değişince form, yeni paketin kullanıcı ve saha sınırını yazar. **Maks. ekipman** ve
  **Maks. depolama** boşalır, yani yeni paketin sınırına döner.
- Ek satılmışsa ekleri plan değişikliğinden sonra yeniden girin.

**AI havuzu** kiracı formunda değil, **AI Kullanımı ve Maliyet** sayfasındadır:
- **Çalışma alanının aylık AI havuzu**, boş bırakılırsa paketin havuzunu kullanır.
- **Şirket aylık üst sınırı** isteğe bağlıdır; havuzu yalnız aşağı çeker.
- Elle yazılmış ya da göçte dondurulmuş havuz, plan değişince **değişmez** ve paketin havuzunun
  önüne geçer. Paket yükselince bu alanı boşaltın ya da yeni değeri yazın; yoksa müşteri büyük
  paketin havuzunu alamaz.

Sınırları hesaplama:

| Durum | Plan | Maks. operasyon kullanıcısı | Maks. ekipman | Aylık tutar (yıllık ödeme) |
| --- | --- | --- | --- | --- |
| 2 gemi, 6 kişi | `basic` | 8 | boş (2.000) | 99 USD |
| 1 fabrika, 10 teknisyen | `basic` | 10 (8 + 2 ek) | boş (2.000) | 99 + 2 × 12 = 123 USD |
| 40 pompa istasyonu, 12 kişi | `basic` | 12 (8 + 4 ek) | boş (2.000) | 99 + 4 × 12 = 147 USD |
| Başlangıç, 5.500 ekipman | `basic` | 8 | 6.000 (2.000 + 2 × 2.000) | 99 + 2 × 20 = 139 USD |
| 8 gemi, 20 kişi, 9.000 ekipman | `pro` | 25 | boş (10.000) | 249 USD |
| Kurumsal | `enterprise` | Sözleşmedeki sayı (varsayılan 999) | Sözleşmedeki sayı | Anlaşmayla |

Ek kullanıcı ya da ek ekipman adedi konsolda ayrı tutulmaz; toplamı yazarsınız. Kaç ek satıldığını
siparişe ve müşterinin destek kaydına yazın.

## 1. Pilotu başlatmak (30 gün, Profesyonel sınırlarıyla, ücretsiz)

Pilot yalnızca müşterinin kendi kaydıyla açılmış, aktif bir Free çalışma alanında başlar. Böylece
çalışma alanında abonelik kaydı olur. Uygulamadaki **Abonelik** sayfası ve **Bu paketi iste**
düğmesi de çalışır.

1. Tanıtım görüşmesini yapın. Şunları not edin:
   - şirketin vergi numarası,
   - kaç kişinin bakım yaptığı,
   - sahalar,
   - ekipman listesinin biçimi (Excel ya da CSV).
2. Müşteriden `app.neryth.com/register` üzerinden Free paketle kaydolmasını isteyin. Kart
   istenmez, koşulları kendisi kabul eder. E-postasını doğrulayınca çalışma alanı açılır.
   - Bir e-posta yalnız bir ücretsiz çalışma alanı açabilir.
   - Karşılaştırmada "+etiket" ve Gmail adreslerindeki noktalar yok sayılır: `ad+1@gmail.com` ve
     `a.d@gmail.com`, `ad@gmail.com` ile aynı sayılır.
3. Konsolda kiracıyı açın ve **Pilotu başlat**'a basın (yalnızca süper yönetici görür).
   **Vergi numarasını** girin ve onaylayın; step-up doğrulamasını tamamlayın. Sistem şunları yapar:
   - Planı Pilot yapar ve Profesyonel sınırlarını verir: 25 operasyon kullanıcısı, sınırsız saha,
     10.000 ekipman, 50 GB, ayda 1.500 AI.
   - Vergi numarasını kiracıya yazar.
   - Bitiş tarihini (başlangıç + 30 gün) kiracı detayında **Deneme bitişi** olarak gösterir.
   - Denetim kaydına `FLEET_PILOT_START` yazar.

   Pilot **şirket başına bir kez** verilir. Konsol şu durumlarda reddeder:
   - Çalışma alanı pilotu daha önce kullandıysa.
   - Aynı vergi numarasıyla başka bir çalışma alanı pilot aldıysa.
   - Kiracıda farklı bir vergi numarası kayıtlıysa. Önce **Düzenle**'den düzeltin.

   Planı elle Pilot yapmak mümkün değildir.
4. Ekipman listesini aktarın:
   - Excel dosyasını CSV'ye çevirin ve uygulamadaki ekipman içe aktarma ekranından yükleyin.
     Gerekirse **Taklit Et** ile müşterinin yöneticisi olarak yapın; bu da denetim kaydına düşer.
   - Benzer sahalarda ekipmanı sahadan sahaya kopyalama özelliğini kullanın.
   - Aktarma, ekipman sınırını aşacaksa hiç kayıt eklenmez ve ekran sınırı gösterir.
5. Pilot bitiş tarihini takviminize yazın ve müşteriye e-postayla bildirin. 31. gün sistem
   çalışma alanını kendiliğinden kapatır: kullanıcılar giriş yapamaz, veriler silinmez.

**Yedek yol** (müşteri kendi kaydolmak istemezse):
1. **+ Yeni Kiracı** ile çalışma alanını siz açın.
2. **Deneme Günü** alanına `0` yazın.
3. Plan ve sınırları **Paketler** tablosuna göre girin (Pilot listede yoktur).
4. Vergi numarasını girin ve ilk yöneticiyi oluşturun.

Bu yolun sonuçları:
- **Pilotu başlat** bu çalışma alanında çalışmaz.
- Abonelik kaydı oluşmaz. Uygulamadaki **Abonelik** sayfası "yüklenemedi" der ve yükseltme isteği
  düğmesi görünmez.
- **Deneme Günü** alanına 30 yazmayın. Deneme bitince kullanıcılar giriş yapamaz ve ücretliye
  geçişte konsoldaki düzenleme formu bu süreyi kaldırmaz. Form yeni kiracıda bu alanı 0 ile açar.

**Geçici çözüm:** **+ Yeni Kiracı** ile deneme süresi verilmiş ve süresi bitmiş bir kiracı için
kullanılır. Biten pilot için değil; onun için bölüm 2'ye bakın.
1. Kiracı detayında **Askıya Al**'a basın ve bir neden yazın. Kullanıcıların oturumları kapanır.
2. Sonra **Etkinleştir**'e basın. Durum `active` olur ve deneme bitişi artık girişi engellemez.

Deneme bitiş tarihi kayıtta kalır ve detay sayfasında görünmeye devam eder. Bu bir düzeltme değil,
kod değişene kadar kullanılacak bir yoldur.

## 2. Pilottan ücretli pakete geçmek

1. Yazılı siparişi alın: paket, ek kullanıcı ve ek ekipman adedi, aylık ya da yıllık ödeme, fatura
   bilgileri (vergi numarası dahil).
2. Konsolda **Düzenle**'ye basın. Planı ve sınırları siparişe göre girin, **Kaydet**'e basın.
   - Pilot sürerken de, süresi bittikten sonra da aynı adımdır. Pilotu biten çalışma alanı seçilen
     planla yeniden açılır; kullanıcılar verileriyle birlikte girebilir.
   - Plan seçilince form, o paketin kullanıcı sayısını yazar. Ek kullanıcı varsa kaydetmeden önce
     ekleyin.
   - **Etkinleştir** tek başına biten bir pilotu açmaz. Önce etkinleştirin, sonra planı
     **Düzenle**'de seçin.
   - Askıya alınmış bir pilotun planı değiştirilemez ("Bu çalışma alanı askıya alınmış" uyarısı
     çıkar). Askı 31. gün de sürer.
   - Pilottaki çalışma alanının durumu ve tarihleri elle değiştirilemez.
3. Faturayı kesin:
   - Yıllık ödeme: (paketin yıllık aylık fiyatı + eklerin yıllık aylık fiyatları) × 12.
   - Aylık ödeme: paketin aylık fiyatı + eklerin aylık fiyatları.
   - Türk müşteriye TCMB kuruyla TL olarak kesin; KDV ekleyin.
4. Kiracının **Fatura E-postası** ve **Vergi numarası** alanlarını doldurun.

## 3. Kullanıcı, ekipman ya da paket değiştirmek

1. İstek nereden gelir:
   - Üst pakete geçiş isteği, uygulamadaki **Bu paketi iste** düğmesiyle destek kutusuna
     (operatör gelen kutusu) gelir.
   - Ek kullanıcı, ek ekipman ve alt pakete geçiş için uygulamada düğme yoktur. Müşteri
     support.neryth@gmail.com adresine yazar ya da uygulamadaki **Destek** bölümünden bir ileti
     açar.
   - İstek kaydını sipariş ekine yazın.
2. Konsolda **Düzenle**'ye basın ve duruma göre girin:
   - **Ek kullanıcı:** Maks. operasyon kullanıcısı = paketin sayısı + ek adedi. Başlangıç'ta 9 ve üzeri
     kullanıcı ek kullanıcıdır. Bir noktadan sonra Profesyonel daha ucuzdur: yıllık ödemede
     Başlangıç + 13 ek kullanıcı (99 + 13 × 12 = 255 USD), Profesyonel'den (249 USD) pahalıdır.
     Müşteriye bunu söyleyin.
   - **Ek ekipman:** Maks. ekipman = paketin sınırı + 2.000 × ek adedi.
   - **Başlangıç'tan Profesyonel'e:** Plan `pro`. Kullanıcı 25 olur, ekipman ve depolama
     Profesyonel sınırına döner. Ek kullanıcı devam ediyorsa 25'in üstüne ekleyin.
   - **Profesyonel'den Başlangıç'a:** Plan `basic`. Operasyon kullanıcısı ya da ekipman yeni
     sınırın üstündeyse önce müşteriyle konuşun: hangi kullanıcıların izleyiciye çevrileceğini ya
     da kapatılacağını, kaç ek alınacağını netleştirin. Sınır mevcut kayıtları kapatmaz, yalnız
     yenisini engeller.
   - **25'ten fazla operasyon kullanıcısı, 10.000'den fazla ekipman ya da grup şirketi:**
     Kurumsal görüşmesi.
3. **Kaydet**'e basın ve sonraki faturayı yeni paket ve eklerle kesin.

## 4. Aboneliği sona erdirmek

Pilot sonunda devam etmeyen ya da aboneliğini bitiren müşteri Free pakete döner. Pilotu bitip
kapanmış çalışma alanı, plan Free yapılınca yeniden açılır.

Planı Free yapmak tek başına yeterli değildir. Sınır yalnızca yeni saha, kullanıcı ve ekipman
eklemeyi engeller; mevcut kayıtların hepsi çalışmaya devam eder. Adımlar:

1. Müşteriyle şunları yazılı olarak (destek iletisi ya da e-posta) netleştirin:
   - hangi **tek sahanın** Free pakette kalacağı,
   - hangi **üç operasyon kullanıcısının** (yönetici, müdür ya da teknisyen) devam edeceği.

   Diğer kişiler izleyici ya da talep açan olarak ücretsiz kalabilir.
2. Müşteriden diğer sahaların bakım planını ve ekipman geçmişini CSV olarak dışa aktarmasını,
   sonra bu sahaları uygulamada silmesini isteyin. Silinmeyen sahalar okunabilir ve kullanılabilir
   kalır. Bu durumu müşteriye ve siparişe not edin. Ekipman 100'ün üstünde kalırsa yeni ekipman
   eklenemez.
3. Konsolda **Düzenle**'ye basın:
   - Plan **Ücretsiz plan** (`free`), Maks. Tesis 1, Maks. operasyon kullanıcısı 3.
   - Maks. ekipman ve Maks. depolama boş.
   - **Kaydet**'e basın.
4. Devam etmeyecek her operasyon kullanıcısı için, kiracı detayındaki **Çalışma alanı
   kullanıcıları** listesinde **Kullanıcıyı askıya al**'a basın. Nedeni yazın (3 ile 500 karakter,
   denetim kaydına girer). Son aktif yönetici askıya alınamaz, bu yüzden kalan üç kişiden biri
   yönetici olmalıdır.
5. Müşteri şunu görür:
   - Askıya alınan kullanıcıların açık oturumları kapanır ve giriş yapamazlar.
   - Kalan kullanıcılar ve saha aynen çalışır.
   - Yeni saha, dördüncü operasyon kullanıcısı ya da 101. ekipman eklemeye çalışınca "sınıra
     ulaşıldı" uyarısı çıkar.
   - **Abonelik** sayfasında paket Free görünür.

**Ödeme yapılmazsa ya da erişim tamamen kapanmalıysa:** kiracı detayında **Askıya Al**'a basın
(neden zorunludur). Kullanıcılar giriş yapamaz, veriler durur. Ödeme gelince **Etkinleştir**'e
basın.

**Müşteri verilerinin silinmesini isterse:** hesap silme politikasındaki süreç uygulanır. Bu
runbook veriyi silmez.

## Kontrol listesi

- [ ] Plan kodu, Maks. operasyon kullanıcısı, Maks. ekipman ve Maks. depolama siparişle aynı (ekler dahil).
- [ ] Vergi numarası kiracıda kayıtlı.
- [ ] Denetim kaydında `TENANT_UPDATE` (pilotta `FLEET_PILOT_START`) satırı var.
- [ ] Pilot bitiş tarihi takvimde.
- [ ] Fatura paket, ekler ve ödeme dönemiyle uyumlu; TL kuru ve KDV eklendi.

## Ek: Operatör 24 saatlik doğrulama kodu sınırına takılırsa

Oturum içindeki yanlış Authenticator kodları (step-up, Authenticator kurulumu, kurtarma kodlarını
yenileme) operatör başına 24 saatte 30 ile sınırlıdır. Sınır dolunca bu kapılar 429 verir ve konsol
"günlük sınıra ulaşıldı" der. Sınırı dolduran, büyük olasılıkla parolanızı ve güvenilir cihaz çerezinizi
ele geçirmiş biridir. Giriş bu sınırdan etkilenmez.

1. **Kodla yeniden girin, güvenilir cihaz olmadan.** Gizli pencere ya da başka bir tarayıcı açın,
   parola ve Authenticator koduyla girin. Güvenilir cihaz girişi kod sormadığı için taze step-up vermez.
   Kodla giriş verir. Bu yaklaşık 10 dakikalık pencere içinde **Bütün oturumları kapat**'a
   (`/admin/session/logout-all`) basın, güvenilir cihazları iptal edin ve parolanızı değiştirin.
   Passkey'iniz varsa passkey ile step-up da çalışır; o bu sınıra bağlı değildir.
2. **Sınırı sıfırlamak gerekirse** (saldırgan oturumları kapatıldıktan sonra): sayaç Redis'tedir ve
   hiçbir uç ya da konsol düğmesi onu sıfırlamaz. Başka bir SUPER_ADMIN'in parola sıfırlaması da
   sıfırlamaz. Anahtar adı:
   `admin:auth:mfa:admin:<yönetici id>:session-failures-24h`. Yalnız o yöneticinin anahtarını silin:
   `redis-cli -n <REDIS_DB> DEL 'admin:auth:mfa:admin:<yönetici id>:session-failures-24h'`. `<REDIS_DB>`,
   sunucudaki `REDIS_DB` değeridir (yoksa 0). Yanlış veritabanında komut hiçbir şey silmez ve hata da
   vermez; çıktı `(integer) 1` olmalı. Değerleri okumayın ve
   kaydetmeyin. Silinmezse anahtar ilk yanlış koddan 24 saat sonra kendiliğinden düşer.
3. **Önlem:** Her operatör hesabına passkey ekleyin ya da ikinci bir SUPER_ADMIN açın. Tek SUPER_ADMIN'li
   kurulumda başka bir operatörün parola sıfırlama yolu yoktur ve 1. adımdaki kodla giriş de saldırgan
   giriş kodu bütçesini doldurursa (15 dakikada 10) kilitlenebilir; o durumda geriye yalnız passkey kalır.
