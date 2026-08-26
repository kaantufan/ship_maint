# Neryth Software Requirements Specification (SRS)

## 1. Document Control

| Alan | Değer |
|---|---|
| Belge kimliği | `NERYTH-SRS` |
| Sürüm | 1.2 |
| Tarih | 2026-08-19 |
| Ürün hattı | Neryth V7.6 web/PWA pilotu |
| Kaynak kod baseline'i | `f9d9f84973f433ae81057b396408dce113006d4b` |
| Canlı production baseline'i | `f9d9f84973f433ae81057b396408dce113006d4b` |
| Durum | İlk 3–5 yakından desteklenen müşteri için kontrollü pilot gereksinim otoritesi |
| Tasarım karşılığı | [Neryth Software Design Description](NERYTH_SOFTWARE_DESIGN_DESCRIPTION.md) |
| Program durumu | [Güncel durum raporu](../program-management/2026-08-19-current-state-summary.md) |

Bu belge, mevcut ürün davranışı ile pilot kapsamındaki zorunlu gereksinimleri tanımlar. Geleceğe dönük tarihsel planlar, bu belge veya güncel kaynak kodla çeliştiğinde gereksinim otoritesi değildir.

Normatif terimler:

- **MUST / ZORUNLU:** Pilot veya güvenlik sınırı için ihlal edilemez gereksinim.
- **SHOULD / ÖNERİLEN:** Güçlü beklenti; sapma gerekçe ve risk kaydı gerektirir.
- **MAY / OPSİYONEL:** Ürün veya operasyon kararıyla etkinleştirilebilir.

## 2. Purpose and Scope

### 2.1 Amaç

Neryth; şirketlerin tesis, sistem, parça, bakım, iş emri, envanter, tedarik, doküman, uygunluk ve vardiya süreçlerini tenant ve facility izolasyonu altında yürüttüğü, AI destekli bir CMMS SaaS ürünüdür.

### 2.2 Kapsama dahil

- Çok kiracılı şirket ve çok tesisli çalışma modeli.
- Tesis başına sektör, terminoloji ve özellik kapıları.
- Web/PWA kullanıcı deneyimi.
- Bakım, iş emri, envanter, tedarik ve uygunluk yaşam döngüleri.
- Doküman zararlı yazılım taraması, karantina ve RAG indeksleme.
- OpenAI tabanlı yardım, manuel ve bakım asistanları.
- API anahtarları, webhooklar ve sınırlı dış entegrasyon yüzeyleri.
- Platform yöneticisi kontrol düzlemi.
- Production izleme, kuyruk, yedekleme ve exact-SHA release kontrolleri.

### 2.3 Kapsam dışı

- Native mobile uygulamasının store veya gerçek cihaz release hükmü.
- Neryth'e ait donanım, sensör, edge gateway veya otomatik telemetri cihazı.
- Ücretli SendGrid aktivasyonu ve otomatik e-posta teslim SLA'sı.
- Genel kullanıma açılma, formal class approval veya garanti edilen tahmin doğruluğu.
- Faturalama sağlayıcısı, paywall, invoice automation, WhatsApp ve OCR programları.
- Owner onaylı privacy/terms/cookies/security/DPA belgeleri olmadan gerçek müşteri verisi onboarding'i.

### 2.4 Kapsam haritası

```mermaid
flowchart LR
    Customer["Pilot müşterisi"] --> Web["Web / PWA"]
    Crew["Kullanıcılar ve teknik ekip"] --> Web
    Owner["Neryth owner / platform operator"] --> Admin["Platform kontrol düzlemi"]

    subgraph Included["V7.6 pilot kapsamı"]
        Web --> Core["CMMS çekirdeği"]
        Core --> Assets["Facility, system, part"]
        Core --> Work["Bakım ve iş emirleri"]
        Core --> Inventory["Envanter ve tedarik"]
        Core --> Evidence["Doküman, uygunluk ve rapor"]
        Core --> AI["AI ve RAG yardımı"]
        Admin --> Core
    end

    subgraph Deferred["Ayrı kabul gerektiren kapsam"]
        Mobile["Native mobile / store"]
        PaidMail["Ücretli email teslimatı"]
        Hardware["Neryth donanımı / sensör"]
        GA["GA kapasite ve SLA"]
    end

    Core -. "kapsam dışı" .-> Mobile
    Core -. "owner no-payment kararı" .-> PaidMail
    Core -. "software-only" .-> Hardware
    Core -. "pilot sınırı" .-> GA
```

## 3. Product Context

### 3.1 İş bağlamı

Neryth'in giriş dikeyi denizciliktir; yazılım mimarisi aynı tenant içinde farklı sektörlerde tesislere izin verir. Ürün software-only'dir. Çalışma saati, kilometre, sıcaklık veya benzeri fiziksel ölçümler kullanıcı ya da onaylı API/import akışı tarafından sağlanır.

### 3.2 Çalışma bağlamı

- Kullanıcılar `app.neryth.com` ve tenant hostname'leri üzerinden web/PWA yüzeyine erişir.
- API, Express tabanlı `/api/v1` yüzeyini sağlar; sürümsüz uyumluluk mount'u tarihsel istemciler için geçicidir.
- PostgreSQL 16 + pgvector kalıcı sistem kaydıdır.
- Redis; BullMQ arka plan işlerini, gerçek zamanlı yardımcı akışları ve fail-closed access-token revocation kararını destekler. Revocation otoritesi yokken authenticated request plane hazır sayılmaz.
- ClamAV, kullanıcı dokümanları güvenilir sayılmadan önce tarama otoritesidir.
- Object storage veya local protected storage yalnız DB'deki tenant/facility ve içerik provenance kontrolleriyle kullanılır.

```mermaid
flowchart TB
    User["Tenant kullanıcısı"] -->|"HTTPS"| Edge["Cloudflare + Caddy"]
    PlatformAdmin["Platform yöneticisi"] -->|"Ayrı admin oturumu"| Edge
    ExternalClient["Onaylı API / webhook istemcisi"] -->|"API key + scope"| Edge

    Edge --> SPA["React Web / PWA"]
    Edge --> API["Express API"]
    API --> PG[("PostgreSQL + pgvector")]
    API --> Redis[("Redis / BullMQ")]
    API --> Storage[("Protected storage")]
    Redis --> Workers["Background workers"]
    Workers --> PG
    Workers --> Storage
    Workers --> Scanner["ClamAV"]
    API --> OpenAI["OpenAI"]
    Workers --> OpenAI

    Email["Email provider"] -. "pilot sırasında disabled" .-> API
    Native["Native mobile"] -. "ayrı release sınırı" .-> API
```

### 3.3 Sektörler

Her facility şu sektörlerden tam birine bağlıdır: `DEFAULT`, `MARITIME`, `AVIATION`, `MANUFACTURING`, `FACILITY_MANAGEMENT`, `TRANSPORTATION`, `ENERGY`, `TELECOMMUNICATIONS`, `AGRICULTURE`, `CONSTRUCTION`, `WATER_WASTEWATER`.

## 4. Users and Roles

| Rol | Temel yetki sınırı |
|---|---|
| `SUPER_ADMIN` | Platform kontrol düzlemi; tenant işlemleri yalnız ayrı admin kimliği ve audit ile |
| `ADMIN` | Tek tenant içinde şirket, kullanıcı, facility ve ayar yönetimi |
| `MANAGER` | Facility operasyonu, onay, planlama ve raporlama |
| `TECHNICIAN` | Atanmış facility'lerde iş yürütme, ölçüm ve kanıt girişi |
| `VIEWER` | Atanmış facility'lerde salt okunur erişim |
| `REQUESTER` | Dar talep oluşturma yüzeyi; maliyet ve teknisyen ataması görünmez |

Platform yönetimi ayrıca `AdminUser` kimliği ve `SUPER_ADMIN`, `PLATFORM_ADMIN`, `PLATFORM_SUPPORT` rollerini kullanır. Tenant kullanıcısı ile platform yöneticisi oturumları birbirinin yerine kullanılamaz.

```mermaid
flowchart TD
    Request["Korunan istek"] --> Identity{"Kimlik türü?"}
    Identity -->|"Tenant user"| Tenant["Tenant çözümü"]
    Identity -->|"Platform admin"| AdminSession["Ayrı admin session"]
    Identity -->|"Yok / geçersiz"| Reject401["401"]

    Tenant --> Facility{"Facility atanmış mı?"}
    Facility -->|"Hayır"| RejectScope["403 / 404"]
    Facility -->|"Evet veya tenant admin"| Feature{"Facility feature açık mı?"}
    Feature -->|"Hayır"| RejectFeature["404 / feature disabled"]
    Feature -->|"Evet"| Role{"Rol eyleme izin veriyor mu?"}
    Role -->|"Hayır / tanımsız"| Reject403["403 deny-by-default"]
    Role -->|"Evet"| Audit["İşlem + audit"]

    AdminSession --> Permission{"Admin permission açık mı?"}
    Permission -->|"Hayır"| Reject403
    Permission -->|"Evet"| AdminAudit["Admin işlem + ayrı audit"]
```

## 5. Functional Requirements

```mermaid
flowchart TB
    Scope["Tenant + facility + sector"] --> Identity["Auth + RBAC"]
    Identity --> CMMS["Asset + maintenance + work order"]
    CMMS --> Supply["Inventory + procurement"]
    CMMS --> Evidence["Documents + compliance + reports"]
    Evidence --> RAG["Malware trust + RAG"]
    RAG --> AI["AI assistants"]
    CMMS --> Notify["Notification + integrations"]
    CMMS --> Web["Web / PWA + i18n"]
    Scope --> Admin["Platform administration"]

    Security["Security / privacy NFR"] -. "governs" .-> Identity
    Reliability["Reliability / recovery NFR"] -. "governs" .-> CMMS
    Quality["Quality / accessibility NFR"] -. "governs" .-> Web
```

### 5.1 Tenant, facility ve sektör

| Kimlik | Gereksinim | Kabul ölçütü |
|---|---|---|
| `FR-TEN-001` | Sistem MUST her iş verisini bir `companyId` tenant sınırına bağlamalıdır. | Tenant A kimliğiyle Tenant B kaydı okunamaz, yazılamaz veya varlığı çıkarılamaz. |
| `FR-TEN-002` | Sistem MUST bir şirkette birden fazla facility desteklemelidir. | Aynı şirket altında farklı facility kayıtları bağımsız oluşturulabilir. |
| `FR-TEN-003` | Sistem MUST sektör ve özellik kapılarını company yerine facility seviyesinde değerlendirmelidir. | İki farklı sektördeki facility aynı tenantta farklı modül/terim seti görür. |
| `FR-TEN-004` | Admin olmayan kullanıcı MUST yalnız atanmış facility'lere erişebilmelidir. | Facility assignment dışındaki istek 403 veya 404 ile fail-closed olur. |
| `FR-TEN-005` | Tenant hostname ve custom-domain çözümleme MUST onaylı `TenantDomain` kaydına bağlanmalıdır. | Onaysız veya başka tenant'a bağlı hostname oturum bağlamı üretemez. |

### 5.2 Kimlik doğrulama ve yetkilendirme

| Kimlik | Gereksinim | Kabul ölçütü |
|---|---|---|
| `FR-AUT-001` | Sistem MUST erişim/refresh token yaşam döngüsü, güvenli cookie ve refresh rotation sağlamalıdır. | Eski veya revoke edilmiş refresh token tekrar oturum üretemez. |
| `FR-AUT-002` | RBAC MUST deny-by-default ve altı tenant rolü hiyerarşisine uygun olmalıdır. | Tanımlanmamış eylem otomatik izin kazanmaz. |
| `FR-AUT-003` | Sistem MUST facility atamasını RBAC kontrolüne ek bir sınır olarak uygulamalıdır. | Rol yeterli olsa da atanmadığı facility için erişim reddedilir. |
| `FR-AUT-004` | Platform admin oturumu MUST tenant kullanıcı oturumundan ayrı tutulmalıdır. | Tenant JWT'si admin API'lerinde kabul edilmez. |
| `FR-AUT-005` | Kritik platform admin işlemleri MUST bootstrap, passkey/recovery ve bağımsız admin audit kurallarına uymalıdır. | Recovery-only oturum normal mutasyon yetkisi kazanamaz. |
| `FR-AUT-006` | Mutating kullanıcı ve admin işlemleri MUST aktör, tenant/facility, istek ve sonuç bağlamıyla audit edilmelidir. | Audit kaydı olmadan kritik mutasyon terminal başarı sayılmaz. |

### 5.3 Varlık, bakım ve iş yürütme

| Kimlik | Gereksinim | Kabul ölçütü |
|---|---|---|
| `FR-CMM-001` | Sistem MUST facility altında system ve part hiyerarşisi yönetmelidir. | Parent facility ile çelişen child ilişki commit edilemez. |
| `FR-CMM-002` | Sistem MUST planlı ve düzeltici maintenance record yaşam döngüsünü desteklemelidir. | Oluşturma, atama, yürütme, kanıt ve kapanış durumları audit edilebilir. |
| `FR-CMM-003` | Work order MUST öncelik, durum, atama, checklist, yorum, süre ve malzeme kullanımını desteklemelidir. | Her alt kayıt work order tenant/facility sınırını devralır. |
| `FR-CMM-004` | VIEWER MUST hiçbir CMMS mutasyonu yapamamalıdır. | Mutating endpointler VIEWER için 403 döner. |
| `FR-CMM-005` | REQUESTER MUST maliyet veya teknisyen ataması görememelidir. | API ve UI response'ları bu alanları redakte eder. |
| `FR-CMM-006` | TECHNICIAN MUST PM schedule değiştirememeli veya work order onaylayamamalıdır. | İlgili eylemler rol kontrolünde reddedilir. |
| `FR-CMM-007` | Sistem MUST manuel running-hours/measurement girişini provenance ile saklamalıdır. | Ölçüm source/actor/time bilgisiyle facility-bound kaydedilir. |
| `FR-CMM-008` | Sistem MUST vardiya ve facility-scoped handover kanıtını desteklemelidir. | Başka facility handover kaydı okunamaz veya değiştirilemez. |

### 5.4 Envanter ve tedarik

| Kimlik | Gereksinim | Kabul ölçütü |
|---|---|---|
| `FR-INV-001` | Sistem MUST stok, minimum seviye, hareket ve bakiye checkpoint'lerini tenant/facility kapsamında yönetmelidir. | Hareket sonrası bakiye ve audit aynı scope'ta doğrulanır. |
| `FR-INV-002` | Sistem MUST part Bill of Materials ilişkilerini desteklemelidir. | BOM kalemi başka tenant/facility envanterine bağlanamaz. |
| `FR-INV-003` | Work order malzeme tüketimi MUST stok hareketiyle tutarlı olmalıdır. | Retry aynı tüketimi iki kez uygulamaz. |
| `FR-PRC-001` | Sistem MUST material request, supplier, purchase order, receipt ve reconciliation yaşam döngüsünü desteklemelidir. | Onay ve teslim transactionları idempotent komut/audit kaydıyla korunur. |
| `FR-PRC-002` | Procurement mutasyonları MUST stale approval ve TOCTOU durumlarında fail-closed olmalıdır. | Güncel olmayan snapshot ile onay/teslim commit edilemez. |

### 5.5 Doküman, uygunluk ve raporlama

| Kimlik | Gereksinim | Kabul ölçütü |
|---|---|---|
| `FR-DOC-001` | Yüklenen document/manual MUST içerik hash'i ve canonical facility bağlamıyla kaydedilmelidir. | DB hash'i storage bytes ile uyuşmadan güvenilir durum oluşmaz. |
| `FR-DOC-002` | Yeni veya değişmiş doküman MUST ClamAV sonucu `CLEAN` olana kadar karantinada kalmalıdır. | `NOT_SCANNED`, `PENDING`, `FAILED` ve `INFECTED` içerik indirilemez ve indekslenemez. |
| `FR-DOC-003` | Download MUST `CLEAN`, eşleşen content/scanned hash, facility ve scanner provenance doğrulamalıdır. | Storage overwrite/hash mismatch 423 ve tenant-scoped karantina üretir. |
| `FR-DOC-004` | RAG indeksleme MUST yalnız güvenilir temiz dokümanlarda başlamalı ve final CAS sırasında aynı provenance'i tekrar doğrulamalıdır. | Tarama durumu veya hash değişirse provider çağrısı/embedding publish edilmez. |
| `FR-DOC-005` | Doküman revision ve protected-media migration MUST storage ile DB referansını crash-safe cleanup intent'iyle bağlamalıdır. | Ambiguous commit kalıcı sahipsiz veya canlı-referanssız object bırakmaz. |
| `FR-COM-001` | Sistem MUST certificate, survey, finding, framework, section ve compliance check kayıtlarını facility kapsamında yönetmelidir. | Finding closure güvenilir evidence gerektirir. |
| `FR-REP-001` | Sistem MUST yetkiye göre filtrelenmiş rapor ve export üretmelidir. | Export, ekrandaki tenant/facility ve rol görünürlüğünü aşamaz. |

### 5.6 Bildirim, destek ve entegrasyon

| Kimlik | Gereksinim | Kabul ölçütü |
|---|---|---|
| `FR-NOT-001` | Sistem MUST in-app notification ve tercih yönetimi sağlamalıdır. | Bildirim recipient/company ilişkisi doğrulanır. |
| `FR-NOT-002` | E-posta transportu yapılandırılmamışsa sistem MUST delivery iddiası üretmeden güvenli biçimde devre dışı kalmalıdır. | Pilot ortamında mail yokluğu core CMMS işlemini bozmaz; delivery SLA iddia edilmez. |
| `FR-NOT-003` | Notification/email outbox işlemleri MUST retry, correlation ve terminal delivery evidence kurallarına uymalıdır. | Aynı provider event'i idempotent işlenir. |
| `FR-INT-001` | API key erişimi MUST tenant, permission, rate limit ve secret-hash sınırına bağlı olmalıdır. | Raw API key saklanmaz; izinsiz scope reddedilir. |
| `FR-INT-002` | Webhook hedefleri MUST SSRF ve private-address kontrollerinden geçmelidir. | Loopback, link-local ve private hedefler kabul edilmez. |
| `FR-INT-003` | QR/scan yönlendirmesi MUST canonical resource ve facility yetkisini yeniden doğrulamalıdır. | QR içeriği tek başına erişim yetkisi vermez. |
| `FR-SUP-001` | Sistem MUST tenant kullanıcı destek thread'i ve platform destek yanıtı sağlamalıdır. | Platform support mesajı auditli ve tenant-bound kalır. |

### 5.7 AI ve RAG

| Kimlik | Gereksinim | Kabul ölçütü |
|---|---|---|
| `FR-AI-001` | Sistem MUST HELP, MANUAL ve MAINTENANCE bağlamlarında AI destek yüzeyi sağlayabilmelidir. | Bağlama uymayan veri otomatik prompt'a eklenmez. |
| `FR-AI-002` | Pilot default provider/model MUST OpenAI `gpt-4o-mini` ve `text-embedding-3-small` 1536-dim olmalıdır; yapılandırma değişikliği startup validation'dan geçmelidir. | Canlı sentetik chat ve embedding smoke doğrulanır. |
| `FR-AI-003` | RAG sorgusu MUST `companyId` ve `facilityId` ile filtrelenmelidir. | Cross-tenant ve cross-facility embedding sonucu sıfırdır. |
| `FR-AI-004` | AI provider'a gönderilen içerik MUST veri minimizasyonu ve provider boundary politikasına uymalıdır. | Prompt'a yetkisiz kullanıcı, secret veya başka tenant verisi girmez. |
| `FR-AI-005` | AI çıktısı MUST öneri olarak sunulmalı; doğrulanmış arıza, class kararı veya garanti edilen prediction gibi gösterilmemelidir. | UI/API truthfulness contract'ı kaynak ve confidence sınırını korur. |
| `FR-AI-006` | Sistem MUST kullanıcı/tenant quota, burst limiti, maliyet kaydı ve provider hata izolasyonu uygulamalıdır. | Limit aşımı kontrollü 429/503 döner; core CMMS erişilebilir kalır. |
| `FR-AI-007` | AI unavailable olduğunda sistem MUST deterministik core iş akışlarını durdurmamalıdır. | Work order, bakım ve doküman kayıtları AI olmadan çalışır. |
| `FR-AI-008` | Chat ve stream çağrıları MUST Unicode-safe toplam prompt bütçesi, provider retry maliyeti, chunk deadline ve total deadline ile sınırlandırılmalıdır. | CJK, emoji, combining input, gizli SDK retry ve takılı stream hard quota/deadline'ı aşamaz. |
| `FR-AI-009` | Embedding persistence ve provider health MUST exact 1536 finite-number vektörü doğrulamalıdır. | 1535/1537 boyut, `NaN` ve sonsuz değer fail-closed olur. |
| `FR-AI-010` | Gerçek-provider kalite kabulü MUST temiz exact SHA, immutable runner receipt, external imza, source/evidence/SBOM hashleri ve zero-owned cleanup ile bağlanmalıdır. | İmzasız, farklı SHA'lı, elle üretilmiş veya değiştirilmiş artifact release gate'ten geçemez. |
| `FR-AI-011` | Release evaluator MUST production hostundan ve ambient Docker contextinden ayrılmış dedicated `neryth-staging` Colima authority'sinde çalışmalıdır. | Docker daemon/context/socket kimliği her faz öncesi/sonrası doğrulanır; crash recovery yalnız run-owned kaynakları temizler ve OpenAI key yalnız worker secret mount'unda görünür. |

### 5.8 Web/PWA ve yerelleştirme

| Kimlik | Gereksinim | Kabul ölçütü |
|---|---|---|
| `FR-WEB-001` | Web UI MUST backend RBAC/facility kararlarını yansıtan route ve feature guard'ları kullanmalıdır. | Gizli UI öğesi tek güvenlik sınırı değildir; backend de reddeder. |
| `FR-WEB-002` | Kullanıcıya görünen metin MUST i18n anahtarı üzerinden üretilmelidir. | Strict parity tüm 11 locale bundle için missing/extra/empty sıfırdır. |
| `FR-WEB-003` | PWA MUST desteklenen safe-offline okuma durumlarını açıkça ayırmalı, desteklenmeyen mutasyonları online-required göstermelidir. | Offline adapter yokken veri yazıldı iddiası üretilmez. |
| `FR-WEB-004` | Core kullanıcı akışları MUST klavye, odak ve erişilebilir adlandırma desteği sağlamalıdır. | İlgili accessibility browser contract'ları geçer. |

### 5.9 Platform yönetimi

| Kimlik | Gereksinim | Kabul ölçütü |
|---|---|---|
| `FR-ADM-001` | Platform admin MUST tenant, kullanıcı, kullanım, AI maliyeti, provider incident ve support yüzeylerini ayrı kontrol düzleminden yönetmelidir. | Admin route'ları admin session ve permission middleware'i olmadan çalışmaz. |
| `FR-ADM-002` | Platform support MUST tenant rolü veya kendi privilege seviyesini yükseltememelidir. | Permission matrisi self-elevation'ı reddeder. |
| `FR-ADM-003` | Hassas admin analytics MUST privacy-minimized ve auditli olmalıdır. | Ham secret, prompt veya gereksiz müşteri içeriği admin response'unda görünmez. |

## 6. Data Requirements

```mermaid
erDiagram
    COMPANY ||--o{ FACILITY : owns
    COMPANY ||--o{ USER : employs
    USER ||--o{ FACILITY_ASSIGNMENT : receives
    FACILITY ||--o{ FACILITY_ASSIGNMENT : grants
    FACILITY ||--o{ SYSTEM : contains
    SYSTEM ||--o{ PART : contains
    FACILITY ||--o{ WORK_ORDER : scopes
    FACILITY ||--o{ MAINTENANCE_RECORD : scopes
    WORK_ORDER ||--o{ DOCUMENT : attaches
    MAINTENANCE_RECORD ||--o{ DOCUMENT : evidences
    DOCUMENT ||--o{ DOCUMENT_EMBEDDING : produces
    DOCUMENT ||--o{ STORAGE_DELETION_INTENT : protects
    USER ||--o{ AUDIT_LOG : acts
```

Bu diyagram kavramsal scope ilişkilerini gösterir; fiziksel Prisma modelinde bazı bağlar doğrudan foreign key yerine canonical parent zinciriyle çözülür.

| Kimlik | Gereksinim | Kabul ölçütü |
|---|---|---|
| `DR-DAT-001` | PostgreSQL MUST authoritative relational system of record olmalıdır. | İş transaction'ı yalnız cache/queue kaydıyla tamamlanmış sayılmaz. |
| `DR-DAT-002` | Tenant modelleri MUST `companyId` veya doğrulanabilir parent scope taşımalıdır. | Tenant scope static ve gerçek PostgreSQL izolasyon testlerinde doğrulanır. |
| `DR-DAT-003` | Facility-bound kayıtlar MUST doğrudan ya da canonical parent üzerinden tek effective facility çözümüne sahip olmalıdır. | Parent move yarışında stale facility ile child commit edilemez. |
| `DR-DAT-004` | Secret ve credential'lar MUST plaintext iş tablosunda veya logda tutulmamalıdır. | API key/token gibi değerler hash/tokenized formda saklanır. |
| `DR-DAT-005` | Audit ve lifecycle kayıtları SHOULD immutable veya append-oriented tutulmalıdır. | Kritik state transition için actor/time/before-after kanıtı korunur. |
| `DR-DAT-006` | Embedding MUST source document, tenant, facility, model ve content hash provenance'iyle bağlı olmalıdır. | Stale embedding current temiz doküman yerine kullanılamaz. |
| `DR-DAT-007` | Storage object lifecycle MUST durable deletion intent ve live-reference recheck kullanmalıdır. | Crash/timeout sonrası object ya canonical referansa bağlıdır ya güvenli cleanup kuyruğundadır. |
| `DR-DAT-008` | Production backup MUST şifreli, imzalı, geri yüklenebilir ve off-site kopyası doğrulanmış olmalıdır. | Pilot monitorü fresh backup receipt'i olmadan GO üretmez. |

## 7. External Interface Requirements

```mermaid
flowchart LR
    Neryth["Neryth trust boundary"]
    Browser["Browser / PWA"] -->|"HTTPS + secure cookie + CSRF"| Neryth
    APIClient["External API client"] -->|"Hashed API key + permission"| Neryth
    Neryth -->|"Minimized prompt / embedding"| OpenAI["OpenAI"]
    Neryth -->|"Internal scan protocol"| ClamAV["ClamAV"]
    Neryth -->|"Bounded bytes + canonical key"| Storage["Storage"]
    Neryth -->|"Signed, public-address-only delivery"| Webhook["Webhook target"]
    Neryth -. "disabled in pilot" .-> Email["Email provider"]
    Operator["Release operator"] -->|"Exact SHA + backup + rollback"| Neryth
```

| Kimlik | Arayüz | Gereksinim |
|---|---|---|
| `IR-API-001` | HTTP API | Canonical yüzey `/api/v1`; JSON hataları `{ "error": { "code", "message" } }` biçiminde olmalıdır. |
| `IR-API-002` | Health | Public health minimal bilgi vermeli; detaylı health yalnız admin authentication ile erişilmelidir. |
| `IR-WEB-001` | Browser/PWA | React SPA HTTPS arkasında çalışmalı ve tenant hostname bağlamını korumalıdır. |
| `IR-AI-001` | OpenAI | Outbound istekler yalnız yapılandırılmış model/project ve minimize edilmiş içerik kullanmalıdır. |
| `IR-SCN-001` | ClamAV | Scanner daemon yalnız internal networkten erişilmeli; timeout/stale signature sonucu güvenilir temiz kabul edilmemelidir. |
| `IR-STO-001` | Object storage | Read/write/delete işlemleri bounded boyut, canonical key, hash ve tenant reference kontrollerine uymalıdır. |
| `IR-EML-001` | Email | Provider opsiyoneldir; yapılandırma kapalıyken sistem gönderilmiş veya teslim edilmiş sonucu üretmemelidir. |
| `IR-WHK-001` | Webhook | Outbound URL public-address doğrulaması ve bounded retry; inbound provider webhook signature doğrulaması gerektirir. |
| `IR-OPS-001` | Deploy/monitor | Production değişikliği exact commit SHA, backup, migration, health, rollback ve durable marker ile bağlanmalıdır. |

## 8. Non-Functional Requirements

### 8.1 Güvenlik ve mahremiyet

| Kimlik | Gereksinim |
|---|---|
| `NFR-SEC-001` | Tenant veya facility izolasyon ihlali release blocker olmalıdır. |
| `NFR-SEC-002` | Authentication, RBAC ve feature gating deny-by-default olmalıdır. |
| `NFR-SEC-003` | Input validation, CSRF, CORS, security header, rate limit ve payload-structure kontrolleri merkezi middleware zincirinde uygulanmalıdır. |
| `NFR-SEC-004` | Raw SQL ve upsert işlemleri tenant-scope static gate'lerinden geçmelidir. |
| `NFR-SEC-005` | User-uploaded bytes tarama ve hash provenance tamamlanmadan kullanıcıya veya AI provider'a verilmemelidir. |
| `NFR-NET-001` | Public host yalnız yönetim SSH'si ile HTTP/HTTPS dinlemeli; PostgreSQL, Redis, backend, worker ve scanner host portu yayınlamamalıdır. Release origin Cloudflare kaynak aralıkları veya kimliği doğrulanmış tunnel dışında doğrudan HTTPS uygulama trafiği kabul etmemelidir. |
| `NFR-PRV-001` | Log, telemetry, admin analytics ve AI promptları veri minimizasyonu uygulamalıdır. |

### 8.2 Kullanılabilirlik, performans ve süreklilik

| Kimlik | Gereksinim |
|---|---|
| `NFR-AVL-001` | Core CMMS işlevleri AI, email veya opsiyonel observability provider'ından bağımsız çalışmalıdır. |
| `NFR-AVL-002` | Backend, worker, PostgreSQL, Redis ve ClamAV ayrı liveness/readiness kanıtı üretmelidir. |
| `NFR-AVL-003` | Müşteri istek düzlemi sağlığı yalnız veritabanı erişilebilirliğine bakmamalıdır. Access-token revocation otoritesi kullanılamıyor veya belirsizse `/health` ve `/health/ready` 503 üretmeli; yalnız `/health/live` process liveness göstermelidir. |
| `NFR-REL-001` | Queue/outbox işleri retry-safe ve idempotent olmalı; terminal başarısızlık görünür olmalıdır. |
| `NFR-REL-002` | Production deploy başarısızlığında önceki image seti ve SHA'ya rollback mümkün olmalıdır. |
| `NFR-REL-003` | Sunucu geçişinde kaynak ve hedef PostgreSQL şeması exact engine, extension, enum, table, column, sequence, index ve constraint tanımlarından türetilmiş imzalı kanonik fingerprint ile eşleşmelidir. |
| `NFR-PER-001` | Release load profili ve resource bounds, korunmuş route'larda sınırsız concurrency veya payload kabul etmemelidir. |
| `NFR-PER-002` | Büyük doküman okuma/indirme işlemleri bounded size, deadline ve global/user concurrency bulkhead kullanmalıdır. |

### 8.3 Kalite ve sürdürülebilirlik

| Kimlik | Gereksinim |
|---|---|
| `NFR-I18N-001` | 11 locale bundle strict key parity korumalıdır. |
| `NFR-A11Y-001` | Core web akışları WCAG 2.1 AA hedefiyle klavye, odak, kontrast ve reduced-motion davranışı sağlamalıdır. |
| `NFR-MNT-001` | TypeScript strict, lint, build, Vitest ve ilgili contract gate'leri değişiklik öncesi yeşil olmalıdır. |
| `NFR-MNT-002` | Migrationlar squashed baseline'i yeniden yazmamalı; üzerine idempotent yeni migration eklenmelidir. |
| `NFR-OBS-001` | Monitor receipt'i exact production SHA, health, queue, backup ve kritik provider durumuna bağlı olmalıdır. |
| `NFR-AI-001` | AI kalite iddiası değerlendirme verisi ve kaynaklandırma sınırını aşmamalıdır. |

## 9. Pilot Acceptance and Release Boundaries

### 9.1 Mühendislik kabulü

Pilot mühendislik kabulü aşağıdaki kanıtların aynı source/release hattına bağlanmasını gerektirir:

1. Backend ve frontend lint/typecheck/build/test kapıları.
2. Prisma validate/generate ve disposable PostgreSQL migrationları.
3. Tenant/facility gerçek PostgreSQL izolasyon testleri.
4. Raw SQL, upsert, API contract, i18n ve supply-chain kontrolleri.
5. ClamAV safe/EICAR ve document quarantine lifecycle.
6. AI/RAG gerçek veya açıkça sentetik provider smoke/evaluation kanıtı.
7. Exact-SHA release rehearsal ve global-zero fixture cleanup.
8. Fresh production monitor ve şifreli off-site backup receipt'i.
9. Restore sonrası imzalı kaynak checkpoint'iyle eşleşen kanonik PostgreSQL şema fingerprint'i.
10. Yalnız `22/80/443` public listener envanteri, internal data-port kanıtı ve sabit hostlar için Cloudflare proxied pozitif/direct-origin negatif HTTP testi.

```mermaid
flowchart TD
    Candidate["Exact-SHA candidate"] --> Engineering{"Build, test, isolation ve rehearsal PASS?"}
    Engineering -->|"Hayır"| StopEngineering["STOP: release yok"]
    Engineering -->|"Evet"| Runtime{"Production health + queue + ClamAV sağlıklı mı?"}
    Runtime -->|"Hayır"| StopRuntime["STOP: rollback / incident"]
    Runtime -->|"Evet"| Backup{"Off-site backup committed ve fresh mi?"}
    Backup -->|"Hayır"| StopBackup["STOP: deploy ve onboarding yok"]
    Backup -->|"Evet"| Legal{"Müşteri legal/privacy/DPA onayı var mı?"}
    Legal -->|"Hayır"| StopLegal["STOP: müşteri verisi alınmaz"]
    Legal -->|"Evet"| TenantSmoke{"Tenant login, scope, work order, document ve AI smoke PASS?"}
    TenantSmoke -->|"Hayır"| StopTenant["STOP: tenant aktivasyonu yok"]
    TenantSmoke -->|"Evet"| PilotGO["3–5 müşterilik destekli pilot GO"]
```

### 9.2 İlk 3–5 müşteri için zorunlu onboarding sınırı

- Owner-approved commercial/privacy/DPA evrakı gerçek müşteri verisinden önce tamamlanır.
- Tenant ve ilk admin kontrollü owner prosedürüyle oluşturulur.
- Facility assignment ve deny-by-default roller doğrulanır.
- Tenant-specific login, work order, document ve AI smoke çalıştırılır.
- Email'in kapalı ve recovery'nin owner-supported olduğu müşteriye açıklanır.
- Monitor veya backup stale ise onboarding durdurulur.

### 9.3 Bu kabulün söylemediği şeyler

Bu kabul; GA, native mobile, paid email, Sentry zorunluluğu, formal class approval, kesintisiz SLA veya garanti edilen AI prediction anlamına gelmez.

## 10. Requirements Traceability

```mermaid
flowchart LR
    Need["İş / güvenlik ihtiyacı"] --> Requirement["SRS requirement ID"]
    Requirement --> Design["SDD tasarım kararı"]
    Design --> Code["Kaynak modül / migration"]
    Code --> Test["Unit + integration + hostile test"]
    Test --> Evidence["Exact-SHA receipt / monitor"]
    Evidence --> Decision{"Kabul sınırı karşılandı mı?"}
    Decision -->|"Evet"| Accepted["Accepted in bounded pilot"]
    Decision -->|"Hayır"| Risk["Risk register / deferred scope"]
    Risk --> Requirement
```

| Gereksinim grubu | Birincil tasarım/kod | Ana doğrulama |
|---|---|---|
| `FR-TEN-*`, `DR-DAT-002/003` | `backend/src/config/tenantPrisma.ts`, facility middleware, Prisma ilişkileri | raw-SQL/upsert gate, hostile isolation PostgreSQL tests |
| `FR-AUT-*` | auth/adminAuth middleware, RBAC config, session services | auth, RBAC, admin security suites |
| `FR-CMM-*` | work order, maintenance, part/system, shift routes/services | backend lifecycle tests, guarded browser suite |
| `FR-INV-*`, `FR-PRC-*` | inventory, BOM, material request, PO command/audit services | procurement/idempotency tests, real PostgreSQL rehearsal |
| `FR-DOC-*` | malware scan/trust services, workers, download protection | scanner authority/ops, lifecycle PostgreSQL, EICAR tests |
| `FR-COM-*`, `FR-REP-*` | compliance/survey/certificate/report routes | compliance evidence and export tests |
| `FR-NOT-*`, `FR-INT-*` | notification outbox, email webhook, API key/webhook services | reconciliation, signature, SSRF, scope tests |
| `FR-AI-*` | AI config/provider/RAG/quota/cost services | AI/RAG 38-test guarded slice, live synthetic smoke |
| `FR-WEB-*` | React pages, feature guards, i18n, PWA | frontend Vitest, browser, strict i18n gates |
| `FR-ADM-*` | admin routes, permissions, sessions, audits | admin authorization/privacy tests |
| `NFR-*` | middleware, workers, Compose, deploy/monitor/backup scripts | full gates, rehearsal, monitor and backup receipts |

Detaylı tasarım eşlemesi SDD Bölüm 17'de bulunur.

## 11. Open Decisions and Deferred Scope

| Konu | Güncel karar | Yeniden açma koşulu |
|---|---|---|
| Legal/privacy sayfaları | Hard onboarding prerequisite; public routes kapalı | Owner-approved metin ve bağımsız legal review |
| SendGrid/email | `DEFERRED_BY_OWNER_NO_PAYMENT` | Ayrı owner kararı; ödeme otomatik yetkili değildir |
| Native mobile | Web pilot hükmünden ayrı | Gerçek cihaz, store ve provider kanıtı |
| V8 maritime programı | `G0_REAUDIT_REQUIRED` | Ayrı açık kullanıcı talebi ve güncel G0 PASS |
| System KB | Uygulama başlamış, kapanış receipt'i eksik | Facility/tenant retrieval ve content-authority acceptance |
| External staging | Repo kontratı mevcut, gerçek girdiler eksik | Ücretsiz/ayrı provider resources ve reviewed credentials |
| Sentry | Pilot için opsiyonel | Ücretsiz-plan ve privacy sınırıyla ayrı karar |
| Telemetry | Hardware-first iptal | Yalnız manuel, CSV veya onaylı API connector planı |
