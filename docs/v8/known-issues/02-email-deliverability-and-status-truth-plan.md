# GAP-V8-002 — Transactional Email Deliverability and Status Truth Plan

- **Priority:** P0 / onboarding and trust blocker
- **State:** `CODE_CONFIRMED`, `RUNTIME_UNREPRODUCED`, `ROOT_CAUSE_UNKNOWN`
- **Accountable plan owner:** Security/Delivery Architect
- **Integration owner:** Backend Integration Architect
- **UX owner:** Adoption Workflow Engineer
- **Required reviewers:** Product/Technical Owner Proxy, Trust Engineer
- **Stop code:** `EMAIL_DELIVERABILITY_EVIDENCE_INCOMPLETE`

## 1. Honest problem statement

Kesinleşen problem “SMTP çalışmıyor” değildir. Kod ve kullanıcı gözlemi iki ayrı sorunu gösteriyor:

1. Neryth, invitation transport sonucu oluşmadan veya başarısız olduğunda dahi bazı akışlarda “email sent” diyebiliyor.
2. SMTP sağlayıcısının mesajı kabul etmesi, alıcı sağlayıcısının mesajı teslim ettiği veya Gelen Kutusu'na yerleştirdiği anlamına gelmiyor.

Kullanıcının Gmail spam gözlemi gerçektir; fakat spam root cause'u ham mesaj başlığı, canlı sender/provider config, DNS authentication ve provider event'i olmadan bilinmiyor. Evrensel “asla spam'a düşmez” garantisi verilemez. Hedef; doğru authentication/alignment, dürüst delivery state, kontrollü seed hesaplarında tekrarlanabilir non-spam placement ve görünür recovery'dir.

## 2. Statik olarak kesinleşen mevcut durum

1. `tenantAccessService.ts` create/approve/resend akışları `sendVerificationEmail(...).catch(...)` çağırıp sonucu beklemeden başarılı domain cevabı döndürüyor.
2. Legacy `routes/personnel.ts` create/approve/bulk/resend akışları da aynı fire-and-forget kalıbını kullanıyor ve bazı response'lar doğrudan “sent” diyor.
3. `sendMail()` üç deneme sonunda hata fırlatmak yerine `false` döndürüyor. Bu nedenle dış `.catch()` normal exhausted-failure yolunda çalışmayabiliyor.
4. `AccessManagement` create sonrası yalnız “Tenant user created”, resend sonrası “Confirmation email sent” gösteriyor; durable delivery state, last attempt veya retry bilgisi yok.
5. Nodemailer sonucu çözüldüğünde log “Email sent” diyor; `accepted`, `rejected`, SMTP response, provider delivered, deferred, bounce ve complaint ayrımı tutulmuyor.
6. `EMAIL_FROM_NAME` tanımlanabilse de `config/email.ts` bunu kullanmıyor. Kod fallback'i ile production example domainleri de aynı değil; canlı değer bilinmiyor.
7. Repo'da durable `NotificationOutbox` var, fakat mevcut policy/delivery yolu procurement event'lerine bağlı; invitation akışı bunu kullanmıyor.
8. `emailWorker.ts` built-in template'i render aşamasında gönderiyor, delivery record fonksiyonu fiilen boş ve bazı `success:false` sonuçları job exception'ı olmadan tamamlanabiliyor. Bu worker invitation akışında kullanılmıyor fakat genel altyapı planında disposition ister.
9. Invitation mesajında HTML ve plain text mevcut, link uygulama domainine gidiyor. Bu nedenle “plain text yok” ilk hipotez değildir.

Bu bulgular delivery-state doğruluk açığını kanıtlar; spam placement sebebini kanıtlamaz.

## 3. Eksik kanıt paketi

Canlı teşhis ayrı onayla ve secret paylaşmadan şu girdileri ister:

- spam'a düşen gerçek mesajın Gmail `Show original` / ham RFC 5322 başlığı;
- domainler, `Authentication-Results`, `Received`, `From`, `Return-Path`, `Reply-To`, `Message-ID`, DKIM selector ve provider event ID korunmuş redakte edilmiş örnek;
- kullanılan SMTP/provider adı ve sender/domain verification durumu; parola/API key alınmaz;
- secret-safe runtime config özeti: host/provider sınıfı, port/secure, effective From domain, envelope/Return-Path domain, tracking durumu;
- public DNS SPF, DKIM, DMARC ve gerekiyorsa PTR/alignment kanıtı;
- provider accepted/deferred/delivered/bounce/drop/complaint olayları;
- izinli seed hesaplar: Gmail, Outlook ve en az bir üçüncü sağlayıcı.

Bu paket yokken `ROOT_CAUSE_UNKNOWN` kalır. Harici mail gönderimi, DNS değişikliği, mailbox/provider panel erişimi veya production env incelemesi ayrıca açık kullanıcı onayı ister.

## 4. Sıralı, yanlışlanabilir hipotezler

### H1 — SPF/DKIM/DMARC veya From/Return-Path alignment problemi

Ham header'da auth `fail/none/softfail` veya From hizasızlığı görünürse desteklenir. Authenticated Neryth transactional domain ve hizalı envelope ile aynı kontrollü seed'lerde sonuç düzelirse güçlenir.

### H2 — Neryth SMTP acceptance'ı teslim/inbox sanıyor

Transport `false`, reject veya defer fixture'ında API/UI yine `sent` diyorsa doğrulanır. Bu hipotez spam sebebini değil, ürün doğruluk hatasını açıklar.

### H3 — Consumer Gmail/shared IP/domain itibarı yetersiz

SPF/DKIM/DMARC PASS ve alignment doğru olduğu halde farklı sağlayıcılarda spam tekrarlanır, provider reputation/bounce/complaint verisi olumsuzsa desteklenir. Authenticated transactional subdomain ve kontrollü warm-up sonrası placement iyileşirse güçlenir.

### H4 — Tracking veya içerik/link fingerprint'i

Authentication PASS iken tek değişkenli plain-text, click-tracking-off veya branded tracking domain varyantlarından yalnız biri inbox'a geçerse desteklenir. Bir koşuda sender, tracking ve içerik aynı anda değiştirilmez.

### H5 — Alıcıya özgü filtre/etkileşim

Aynı campaign/message ailesi diğer seed sağlayıcılarda inbox'a düşüp yalnız belirli hesap/domain'de spam olursa desteklenir.

## 5. Hedef durum ve dil sözleşmesi

Transport/outbox işlem durumu ile provider/recipient durumu ayrılır:

```text
Outbox execution: PENDING -> PROCESSING -> SENT | FAILED | DEAD_LETTER
Delivery truth:    QUEUED -> SMTP_ACCEPTED -> PROVIDER_DELIVERED
                           -> DEFERRED | BOUNCED | DROPPED | COMPLAINED
Recipient truth:   CONFIRMED | EXPIRED
```

- `SENT` yalnız worker'ın submission işini tamamlamasıdır; UI etiketi değildir.
- `SMTP_ACCEPTED` yalnız relay acceptance'tır; inbox garantisi değildir.
- `PROVIDER_DELIVERED` recipient server/provider delivery event'idir; inbox placement garantisi değildir.
- `CONFIRMED`, kullanıcının güvenli activation akışını tamamladığı tek nihai kullanıcı kanıtıdır.
- Provider webhook yoksa `PROVIDER_DELIVERED` uydurulmaz; durum `SMTP_ACCEPTED/UNKNOWN` kalır.

Önerilen create mesajı:

> Kullanıcı oluşturuldu; davet kuyruğa alındı. E-posta birkaç dakika içinde görünmezse alıcı Gelen Kutusu ile Spam/Junk klasörünü kontrol etsin. Yeniden gönderme teslim garantisi değildir.

Uyarı yalnız recovery bilgisidir; deliverability düzeltmesinin yerine geçmez.

## 6. Planlanan çalışma paketleri

### A. Red-capable local feedback loop

Yeni backend testi:

`backend/src/services/tenantAccessInvitationDelivery.test.ts`

```bash
npm --prefix backend test -- src/services/tenantAccessInvitationDelivery.test.ts
```

Kırmızı senaryolar:

- transport false/rejected/deferred olduğunda delivery `SMTP_ACCEPTED` veya `PROVIDER_DELIVERED` olamaz;
- create response provider acceptance öncesi yalnız `QUEUED` diyebilir;
- outbox intent yazılmazsa user creation transaction'ı commit olmaz;
- retry exhaustion görünür `DEAD_LETTER` üretir;
- process restart'ta aynı invitation intent kaybolmaz veya duplicate gönderilmez;
- token, body, password, raw provider response/header ve açık recipient email log/Sentry'ye sızmaz;
- resend cooldown/idempotency ve eski token davranışı deterministiktir.

Frontend testleri:

- `frontend/src/pages/AccessManagement.test.tsx`
- gerekiyorsa legacy `frontend/src/pages/Personnel*.test.tsx`

Assertion'lar:

- create sonrası `invitation queued` ve Spam/Junk recovery metni;
- accepted tooltip'i inbox garantisi olmadığını söyler;
- defer/bounce/dead-letter state, last attempt, next retry ve cooldown'lu resend görünür;
- hiçbir state “Delivered to inbox” üretmez;
- kullanıcı doğrulaması sonrası `CONFIRMED` görünür.

Spam klasörü local testte deterministik üretilemez. Local loop yalnız state doğruluğunu ve retry güvenilirliğini kırmızıya çevirebilir.

### B. Durable invitation intent

- Yeni kullanıcı, verification token lifecycle ve invitation outbox intent aynı tenant transaction'ında yazılır.
- Paralel bir ikinci queue oluşturmak yerine mevcut `NotificationOutbox` generic event desteği için değerlendirilir; procurement-only policy bağını gevşetmeden invitation event handler eklenir.
- Outbox execution state'i delivery truth olarak yeniden kullanılmaz. Gerekirse ayrı `EmailDelivery`/attempt modeli ve baseline'a dokunmadan migration planlanır.
- Worker idempotency key'i invitation ID + token version + recipient user ID içerir; raw token key/log içinde yer almaz.
- Resend mevcut geçerli linki, yeni intent durable olmadan geçersiz kılmaz. Varsayılan değerlendirme: geçerli tokenı expiry süresince yeniden kullan; rotate gerekiyorsa önceki token SMTP acceptance'a kadar güvenli geçiş durumunda kalır.
- Dual-send yasaktır. Worker crash/retry aynı provider submission'ı mümkün olduğunca provider idempotency veya internal dedupe ile tekrar üretmez.

### C. Transport contract ve template birleştirme

- `sendMail(): boolean` yerine typed sonuç/error contract tasarla: message ID, accepted/rejected, normalized SMTP/enhanced status ve retryability.
- `EMAIL_FROM`, `EMAIL_FROM_NAME`, Reply-To ve envelope/Return-Path policy'sini tek canonical config'te doğrula.
- Startup/health aşamasında secret-safe `transporter.verify()` sonucu ve effective sender domain telemetry'si üret; secret veya full address yazma.
- `emailService.ts` ile `emailTemplates.ts` arasındaki iki template yolunu tek render-then-send contract'ına getir.
- `emailWorker.ts` render sırasında send yapmasın; worker bir kez render, bir kez submit etsin ve başarısız sonucu exception/retry semantics ile doğru yansıtsın.

### D. Provider events ve güvenlik

- Provider webhook route'u signature verification, timestamp freshness, replay protection ve provider-event dedupe ile fail-closed çalışır.
- Event, tenant + internal delivery ID + provider message reference üzerinden bağlanır; provider payload tenant seçmek için tek başına güvenilmez.
- Bounce, defer, drop ve complaint normalize edilir; permanent bounce otomatik resend'i durdurur.
- Admin UI'a token, raw header veya tam provider payload gösterilmez.
- Saklanabilir: internal ID, tenant/user ID, HMAC email veya recipient domain, provider reference, normalized status, timestamps, retry count.
- Saklanamaz: verification token, body/HTML, password, açık email logu, tam raw header/response.

### E. Sender authentication ve placement deneyi

- Google'ın güncel [Email sender guidelines](https://support.google.com/mail/answer/81126?hl=en) ve [sender requirements FAQ](https://support.google.com/mail/answer/14229414?hl=en) gerekliliklerini dated evidence olarak kaydet.
- SPF, DKIM, DMARC, From alignment, TLS, Message-ID/RFC 5322 ve PTR/provider gereksinimlerini doğrula.
- Transactional sender/subdomain ile marketing trafiğini ayır; auth mailinde gereksiz click tracking'i kapatma hipotezini tek değişkenli test et.
- [Google Postmaster Tools](https://support.google.com/mail/answer/9981691?hl=en) yalnız yeterli hacimde sinyal sağlayabileceği için düşük hacimde “veri yok” durumunu başarı sayma.
- Aynı template ve saat penceresinde Gmail/Outlook/üçüncü sağlayıcı seed matrisi çalıştır; her mesaj için SMTP acceptance, provider event ve Inbox/Spam sonucunu ayrı kaydet.
- Sender domain, Return-Path, tracking ve içerik aynı koşuda birlikte değiştirilmez.
- İki ayrı koşuda auth/alignment PASS ve seed setinde junk dışı yerleşim görülmeden “placement düzeldi” sonucu verme.

### F. UX, alert ve support recovery

- Access Management satırına invitation state, last attempt, next retry, status açıklaması ve cooldown'lu resend ekle.
- Admin banner yalnız gerçek config/telemetry problemi varsa gösterilir; “her ihtimale karşı SMTP bozuk” uyarısı gösterilmez.
- Create/resend toast'ları `queued`, `accepted`, `delivery unknown`, `deferred`, `bounced` ayrımını korur.
- Recipient-facing yardım metni Spam/Junk kontrolü, sender doğrulama ve support yolunu içerir; “Not spam'a bas” tek çözüm olarak sunulmaz.
- Bütün metinler 11 locale parity'den geçer; Turkish copy insan gözüyle review edilir.

### G. Rollout ve rollback

- Yeni outbox/provider-event yolu feature flag ve dar tenant cohort'u ile açılır.
- DNS'te yeni DKIM selector eskiyle çakışmadan eklenir; last-known-good sender hemen silinmez.
- DMARC policy, mevcut gerçek trafik ve aggregate/forensic raporlar incelenmeden sertleştirilmez.
- Rollback duplicate invitation üretmez; yeni intentler görünür biçimde paused/retryable kalır.
- Gözlemlenecek metric'ler: queue age, acceptance, defer, bounce, complaint, confirmation conversion, resend rate, seed placement; inbox rate diye provider-delivered sayısı kullanılmaz.

## 7. Gelecekteki kesin dosya yüzeyi

- `backend/src/config/email.ts` ve yeni/ilgili testi
- `backend/src/services/emailService.ts`
- `backend/src/services/tenantAccessService.ts` ve testleri
- `backend/src/routes/tenantAccess.ts` ve testleri
- `backend/src/routes/personnel.ts` ve testleri
- `backend/src/services/notificationOutboxService.ts` ve testleri
- `backend/src/workers/emailWorker.ts` ve testleri
- yeni `backend/src/routes/emailDeliveryWebhook.ts` ve testi
- `backend/prisma/schema.prisma` ve baseline'a dokunmadan yeni migration
- `frontend/src/services/api/tenantAccess.ts`
- `frontend/src/pages/AccessManagement.tsx` ve testi
- 11 locale JSON dosyası
- `.env.production.example`
- yalnız açık gerekçe/onayla `docker-compose.prod.yml`

`docker-compose.prod.yml` protected yüzeydir; gerekli env passthrough başka yolla sağlanamıyorsa implementasyon öncesi kullanıcıya gerekçe ve risk açıkça sunulur.

## 8. Gate disposition

- G1: kullanıcı spam gözlemi `USER_OBSERVED`; code path bulguları `CODE_CONFIRMED`; spam sebebi `UNKNOWN` olarak hash'lenir.
- G3: runtime config/header/provider evidence eksikliği açık owner ve izin ihtiyacıyla kaydedilir.
- G4: outbox, delivery-state, resend token ve webhook security RFC'leri review edilmeden kapalıdır.
- G5: exact-file tasks, red tests, sender-auth evidence planı, placement matrix, observability ve rollback olmadan kapalıdır.
- G6: landing/support metni e-posta teslimini kanıtlanandan güçlü anlatamaz.
- Uygulama ve canlı deliverability deneyi ayrı insan yetkisi olmadan başlamaz.
