# Neryth Software Design Description (SDD)

## 1. Document Control

| Alan | Değer |
|---|---|
| Belge kimliği | `NERYTH-SDD` |
| Sürüm | 1.0 |
| Tarih | 2026-08-19 |
| Tasarım baseline'i | `f6acd34bef54bf7448eaa27a6e6046e7594b0897` |
| Canlı production baseline'i | `1a0ff96574da53c4a78f268377e821fc3bcb2fdc` |
| Gereksinim otoritesi | [NERYTH-SRS 1.0](NERYTH_SOFTWARE_REQUIREMENTS_SPECIFICATION.md) |
| Kapsam | V7.6 web/PWA kontrollü pilot tasarımı |

Bu belge “ideal gelecek mimariyi” değil, güncel kaynak kodun ve doğrulanmış pilot release hattının tasarımını açıklar. Tarihsel V3–V7 planları yalnız arka plan bilgisidir.

## 2. Design Drivers and Constraints

### 2.1 Birincil tasarım sürücüleri

1. Tenant verisinin başka tenant'a sızmaması.
2. Admin olmayan kullanıcının yalnız atanmış facility'lere erişmesi.
3. Sektör özelliklerinin company yerine facility düzeyinde değişebilmesi.
4. RBAC'nin deny-by-default uygulanması.
5. CMMS core işlevlerinin AI, email ve opsiyonel provider'lardan bağımsız kalması.
6. Kullanıcı dokümanlarının tarama, hash ve provenance tamamlanmadan yayınlanmaması.
7. Production değişikliklerinin exact SHA, backup, migration, health ve rollback kanıtına bağlanması.

### 2.2 Teknoloji sınırları

- Backend: Node.js 22.13+, TypeScript 5.9, Express 4.18, Prisma 5.22.
- Data: PostgreSQL 16, pgvector, Redis 7, BullMQ 5 ve sınırlı pg-boss kullanımı.
- Frontend: React 18, Vite 7, TanStack Query 5, Zustand 4, Tailwind 3.4.
- AI: LangChain provider katmanı; pilot default OpenAI.
- Runtime: Docker Compose, host Caddy reverse proxy ve Cloudflare DNS/proxy.
- Test: Vitest 3, Playwright ve repository-specific static/hostile gate'ler.

### 2.3 Ürün sınırları

- Web/PWA pilotu kanoniktir; native mobile release bu tasarım hükmüne dahil değildir.
- Neryth hardware/sensor ürünü değildir.
- SendGrid ve otomatik email delivery pilotta kapalıdır.
- Tahmin ve AI sonuçları yardımcıdır; deterministik bakım kararı veya class approval değildir.

## 3. System Context and Deployment View

```mermaid
flowchart LR
    U["Tenant users / Web PWA"] --> CF["Cloudflare DNS and proxy"]
    PA["Platform admins"] --> CF
    CF --> C["Caddy TLS reverse proxy"]
    C --> FE["React static frontend"]
    C --> API["Express API"]
    API --> PG["PostgreSQL 16 and pgvector"]
    API --> R["Redis 7 and BullMQ"]
    API --> ST["Protected object storage"]
    API --> AV["ClamAV daemon"]
    API --> OA["OpenAI"]
    W["Background worker"] --> PG
    W --> R
    W --> ST
    W --> AV
    W --> OA
    OPS["Deploy monitor backup tooling"] --> C
    OPS --> PG
```

### 3.1 Production runtime birimleri

| Birim | Sorumluluk | Durum sınırı |
|---|---|---|
| `frontend` | Vite üretimi statik React SPA/PWA | Stateless, public asset yüzeyi |
| `backend` | HTTP API, auth, tenant/facility kararları, synchronous business logic | DB ve gerekli config hazır olmadan ready olmaz |
| `worker` | Queue, document scan/RAG, prediction ve PDF işleri | Backend ile aynı image, ayrı process/readiness |
| `db` | Relational state, audit, pgvector embeddings | Authoritative state |
| `redis` | BullMQ, cache ve ephemeral coordination | Authoritative business state değildir |
| `clamav` | Malware tarama | Internal network, read-only rootfs ve bounded tmpfs |
| `wal-archive-init` | PostgreSQL WAL archive başlangıç hazırlığı | One-shot operasyon birimi |

Stateful volumes production Compose tarafından DB, WAL archive, Redis, ClamAV signature DB, uploads ve Caddy state için ayrılır. Volume varlığı tek başına backup kanıtı değildir.

## 4. Logical Architecture

### 4.1 Backend katmanları

| Katman | Konum | Sorumluluk |
|---|---|---|
| Bootstrap/config | `backend/src/index.ts`, `backend/src/config/` | Environment validation, middleware, DB/Redis/provider wiring |
| HTTP routes | `backend/src/routes/` | Input validation, route guard composition ve response contract |
| Middleware | `backend/src/middleware/` | Request ID, security, tenant, facility, auth, RBAC, feature gates |
| Domain services | `backend/src/services/` | Transactional business rules ve provider-independent lifecycle |
| AI services | `backend/src/services/ai/` | Provider boundary, embeddings, RAG, quota, cost, prediction contracts |
| Queues/workers | `backend/src/queues/`, `backend/src/workers/` | Retry-safe asynchronous jobs ve readiness |
| Persistence | `backend/prisma/`, `backend/src/config/tenantPrisma.ts` | Schema, migration ve tenant-scoped Prisma access |
| Storage | `backend/src/services/storageService.ts` ve media services | Bounded object IO, protected media ve cleanup outbox |

### 4.2 Frontend katmanları

| Katman | Konum | Sorumluluk |
|---|---|---|
| Pages | `frontend/src/pages/` | Route-level workflows |
| Components | `frontend/src/components/` | Shared UI, chat, measurements ve design primitives |
| API/services | `frontend/src/services/` | HTTP client ve endpoint contracts |
| Server state | TanStack Query hooks | Cache, invalidation, loading/error states |
| Client state | `frontend/src/store/` | Auth, facility ve local UI state |
| Offline/PWA | `frontend/src/db/`, Dexie, service worker | Yalnız desteklenen safe-offline yüzeyler |
| Localization | `frontend/src/i18n/` | 11 locale bundle ve runtime language selection |

### 4.3 Uydu uygulamalar

`mobile/`, `landing_page/`, `zapier-integration/` ve diğer paketler ana backend sözleşmelerini tüketebilir; kendi release kanıtları web/PWA pilotuna otomatik dahil edilmez. `god-dashboard/` ayrı admin uygulamasıdır ve normal ürün değişikliklerinin kapsamı dışındadır.

## 5. Request and Authorization Design

### 5.1 Global middleware zinciri

İstekler aşağıdaki sırada ortak kontrollerden geçer:

```text
request-id -> helmet -> CSP nonce -> CORS -> parsers
-> JSON/content and payload-structure validation -> sanitization
-> error normalization -> tenant resolution -> CSRF
-> audit middleware -> rate limits -> API routes
```

Route düzeyi koruma zinciri ihtiyaca göre şunları ekler:

```text
authenticate -> facilityResolver -> checkFacilityFeature
-> requireRole -> validateInput -> handler -> auditLog
```

### 5.2 Tenant çözümü

1. Hostname ve authentication bilgisi canonical tenant bağlamına çözülür.
2. Tenant statüsü, üyelik/hesap geçerliliği ve domain ownership kontrol edilir.
3. Request'e tenant-scoped Prisma client eklenir.
4. Tenant verisi için global Prisma kullanımı static raw-SQL/upsert ve review gate'leriyle kısıtlanır.

### 5.3 Facility çözümü

Facility doğrudan path/header/query'den geliyorsa canonical tenant içinde yeniden yüklenir. System/part/work-order gibi parent ilişkilerde effective facility DB içinden çözülür. External upload gibi uzun adımlardan sonra parent yeniden lock/refetch edilerek move-race engellenir.

### 5.4 Yetki kararı

Yetki, aşağıdaki kesişimdir:

```text
valid session
AND tenant membership
AND role permission
AND facility assignment or explicit admin scope
AND facility-sector feature enabled
AND resource state permits operation
```

Bir kontrolün geçmesi diğerini kaldırmaz. UI feature guard yalnız kullanım kolaylığıdır; backend nihai otoritedir.

### 5.5 Hata sözleşmesi

Middleware, 4xx/5xx yanıtlarını canonical biçime normalize eder:

```json
{
  "error": {
    "code": "STABLE_MACHINE_CODE",
    "message": "Human-readable message"
  }
}
```

Legacy route'larda farklı source biçimi görülse bile runtime dış kontrat bu envelope'dur.

## 6. Data Design

### 6.1 Ana bounded context'ler

| Context | Önemli modeller |
|---|---|
| Platform identity | `AdminUser`, `AdminSession`, `AdminWebAuthnCredential`, admin audit modelleri |
| Tenant identity | `Company`, `TenantDomain`, `User`, `Facility`, `FacilityAssignment` |
| Asset/maintenance | `System`, `Part`, `MaintenanceType`, `MaintenanceRecord`, `WorkOrder`, checklist/comment/time modelleri |
| Shift | `Shift`, `ShiftHandover`, `ShiftHandoverAudit` |
| Inventory/procurement | `InventoryItem`, `StockMovement`, `BillOfMaterial`, `MaterialRequest`, `PurchaseOrder`, receipt ve command/audit modelleri |
| Documents/storage | `Document`, `Photo`, `StorageDeletionOutbox`, `ProtectedMediaMigration`, malware reconciliation state |
| Compliance | `Certificate`, `Survey`, `SurveyFinding`, framework/section/check modelleri |
| AI/RAG | `DocumentEmbedding`, `SystemKbDocument`, `SystemKbChunk`, `RagConversation`, quota/cost modelleri |
| Notifications/providers | `Notification`, `NotificationOutbox`, `EmailDeliveryEvent`, provider state/incident/signal |
| Mobile/external | device, sync, attachment, API key, webhook ve external mapping modelleri |

### 6.2 Scope invariant'leri

- Tenant-owned row ya doğrudan `companyId` taşır ya da `companyId` taşıyan canonical parent ile çözülür.
- Facility-owned row ya doğrudan `facilityId` taşır ya da effective facility'si parent zincirinden belirlenir.
- Raw SQL, vector query ve upsert tenant/facility predicate'lerini kaybetmemelidir.
- Embedding unique identity'si yalnız document ID değildir; company/facility ve current content provenance birlikte doğrulanır.

### 6.3 Migration tasarımı

Prisma schema ana kaynak, migration dosyaları deploy contract'ıdır. Squashed baseline yeniden yazılmaz; yeni değişiklikler baseline üzerine ek migration olarak uygulanır. Production yalnız `prisma migrate deploy` kullanır ve development seed çalıştırmaz.

### 6.4 Transaction ve idempotency

State-changing lifecycle'lar aşağıdaki araçlardan uygun olanı kullanır:

- Prisma interactive transaction ve row lock/recheck.
- Token/generation tabanlı compare-and-set.
- Idempotency command modeli.
- Outbox ve terminal event correlation.
- Bounded transaction, statement ve lock timeout.
- Durable cleanup intent ve live-reference recheck.

## 7. Core Workflow Design

### 7.1 Work order

1. Route actor, tenant, facility ve role sınırını doğrular.
2. Service canonical asset/parent kayıtlarını transaction içinde yeniden yükler.
3. Work order ve audit kaydı aynı transaction sınırında yazılır.
4. Checklist, comment, time entry ve material subresource'ları work order scope'unu devralır.
5. Realtime/notification side effect'i durable outbox/queue üzerinden başlatılır.
6. Retry, aynı idempotent command veya terminal state'i iki kez uygulamaz.

### 7.2 Maintenance

Maintenance record schedule, assignment, evidence ve completion alanlarını kapsar. Kapanış kanıtı facility ve actor scope'uyla bağlıdır. Photo/document yüklemeleri external storage ile DB referansını reservation/cleanup intent üzerinden koordine eder.

### 7.3 Inventory ve procurement

Material request, purchase order, receipt ve stock movement birbirinden bağımsız serbest yazılar değildir. Approval snapshot/generation ve audit kontrolleri stale kararları reddeder. Work order material kullanımı stock movement ile transaction/idempotency sınırında eşleşir.

### 7.4 Compliance ve survey

Survey finding closure, canonical trusted evidence gerektirir. `NOT_SCANNED` veya eksik provenance'li document kanıt olarak kabul edilmez. Certificate/survey/compliance feature'ları yalnız ilgili facility sektör kapısı açıksa mount edilir.

## 8. Document, Malware, and RAG Design

### 8.1 Güven durumu

Bir dokümanın güvenilir olması için aşağıdakilerin tamamı gerekir:

```text
malwareScanStatus == CLEAN
AND scannedSha256 == contentSha256
AND scanFacilityId == current effective facility
AND scannedAt + engine + version + signature provenance present
AND current storage bytes hash == contentSha256
```

### 8.2 Upload ve scan akışı

1. Route boyut/type sınırını ve actor scope'unu doğrular.
2. Storage key ve cleanup intent güvenli şekilde hazırlanır.
3. Bytes bounded write ile storage'a yazılır ve hash hesaplanır.
4. Canonical document row `NOT_SCANNED` veya `PENDING` olarak commit edilir.
5. Malware queue token/facility/content snapshot ile işi sahiplenir.
6. Worker storage bytes'ını bounded okur, hash'i yeniden doğrular ve ClamAV'a gönderir.
7. `CLEAN` veya terminal failure CAS ile yalnız aynı snapshot'a uygulanır.
8. Hash/facility/status yarışında current row'a yanlış terminal sonuç yazılmaz.

### 8.3 Download akışı

Download middleware user bazlı rate limit ve process-wide bulkhead slotu alır. Route canonical DB trust snapshot'ını yükler, storage bytes'ını bounded/deadline kontrollü okur, canlı hash'i doğrular ve ancak hem iş hem response tamamlandığında slotu bırakır. Hash/oversize mutation shared invalidator üzerinden malware ve RAG state'ini karantinaya alır, scoped embedding'leri siler ve 423 döndürür.

### 8.4 RAG akışı

RAG queue yalnız trusted clean document kabul eder. Worker provider çağrısından önce source bytes hash'ini tekrar doğrular. Embedding üretimi sırasında document state değişirse final transaction/CAS replacement'ı reddeder. Retrieval query her zaman `companyId` ve `facilityId` ile filtrelenir.

## 9. AI Design

### 9.1 Provider abstraction

`backend/src/services/ai/aiProviderService.ts` provider seçimi ve çağrı sınırını kapsüller. Pilot default OpenAI'dır; Anthropic/Ollama factory varlığı onların production-ready olduğu anlamına gelmez.

### 9.2 Default modeller

- Chat: `gpt-4o-mini`
- Embedding: `text-embedding-3-small`
- Embedding dimension: 1536

Startup config, model/dimension uyuşmazlığını fail-closed doğrular.

### 9.3 Prompt ve privacy boundary

AI çağrısı yalnız actor'ın erişebildiği tenant/facility verisini, amaç için gereken minimum alanlarla içerir. Secret, raw credential, başka tenant verisi ve güvenilmez/quarantined doküman prompt'a eklenmez.

### 9.4 Quota ve maliyet

Burst, günlük/tenant quota, queue wait, usage meter ve `AiCostLog` birlikte provider kötüye kullanımını ve maliyet sürprizini sınırlar. Provider hatası core workflow'u rollback ettirmez; kullanıcıya stabil unavailable/limit response'u döner.

### 9.5 Prediction truthfulness

Prediction servisleri heuristic/model sonucunu evidence, confidence ve data-sufficiency sınırıyla sunar. Sonuçlar doğrulanmış arıza veya otomatik bakım kararı değildir. İnsan onayı ve source data görünürlüğü korunur.

## 10. Queue, Outbox, and Worker Design

### 10.1 Queue rolleri

| Worker/queue | Görev |
|---|---|
| Document malware worker | ClamAV taraması ve terminal scan provenance |
| Document worker | Trusted document extraction, embedding ve RAG replacement |
| PDF worker | Rapor/PDF üretimi ve bounded cleanup |
| Prediction worker | Facility-scoped prediction jobs |
| Mobile sync worker | Ayrı mobile contract kapsamındaki sync operations |
| Notification/email outbox | Durable delivery intent ve provider reconciliation |

### 10.2 İş sahipliği

Her kritik iş job ID/token, tenant/facility snapshot ve retry policy taşır. Worker final write öncesi canonical state'i yeniden okur. Stale token veya lease kaybı terminal state yazamaz.

### 10.3 Readiness

Worker readiness yalnız process'in çalışmasına dayanmaz; queue initialization, DB/schema probe ve zorunlu reconciliation health durumunu da kontrol eder. Persistent fatal reconciliation hatası healthy olarak yutulmaz.

### 10.4 Outbox

Notification, email ve storage deletion outbox'ları provider side effect ile DB state arasındaki crash penceresini kapatır. Generation/token fence eski worker'ın yeni intent'i ACK etmesini önler. Storage delete öncesi live-reference kontrolü ve bounded reservation süresi uygulanır.

## 11. Frontend and PWA Design

### 11.1 Routing ve state

React Router page composition, TanStack Query server state ve Zustand limited client state kullanılır. Auth/facility context tek kaynaklardan tüketilir; page component'leri global business state'i kopyalamaz.

### 11.2 Facility/sector UI

`useFacilityFeatures()` ve feature guard'lar facility sektörüne göre navigation ve modülleri gösterir. UI kararı backend feature gate'inin yerine geçmez.

### 11.3 Localization

English fallback ve 11 locale bundle aynı leaf key setini korur. Kullanıcıya görünen stringler `t(...)` üzerinden gelir. Placeholder, unit, acronym ve brand terimleri locale parity testlerinde korunur.

### 11.4 Offline/PWA

Dexie ve service worker yalnız tanımlı offline-read yüzeyleri destekler. Network gerektiren write veya AI/provider işlemleri `ONLINE_REQUIRED` benzeri açık durum verir. Native mobile sync tasarımı ayrı release kapsamındadır.

### 11.5 Accessibility

Core form, dialog, navigation ve status yüzeyleri semantic label, klavye, focus return, error association, contrast ve reduced-motion davranışı kullanır.

## 12. External Integration Design

### 12.1 API keys ve external API

API key'in raw değeri yalnız oluşturma anında gösterilir; kalıcı kayıtta hash ve prefix tutulur. Permission allowlist, tenant scope ve rate limit her çağrıda değerlendirilir.

### 12.2 Webhooks

Outbound subscription URL'si scheme, DNS resolution ve public-address kontrollerinden geçer. Retry bounded ve auditlidir. Inbound provider webhook'ları signature, event identity ve correlation ile doğrulanır.

### 12.3 Email

Email config iki katmanlıdır: generic SMTP/default transport ve ayrı provider profilleri. Pilot kararı generic no-delivery modudur; kodda provider entegrasyonu bulunması provider'ın etkin olduğu anlamına gelmez. Delivery state yalnız kabul edilmiş provider evidence ile ilerler.

### 12.4 Storage

Local ve S3-compatible storage aynı `IStorageService` kontratını uygular. Protected document download doğrudan güvenilmeyen pre-signed URL üretmez; canlı bytes/hash doğrulaması uygular. Canonical local legacy signed document/manual linkleri retired durumdadır.

### 12.5 Cloudflare ve custom domain

Cloudflare public DNS/proxy katmanıdır. Tenant custom domain kullanımı DB ownership ve internal domain-check endpoint'iyle fail-closed doğrulanır. Provider control-plane credential'ları uygulama kullanıcı credential'ı değildir.

## 13. Security and Privacy Design

### 13.1 Defense in depth

- Hostname tenant resolution.
- Tenant-scoped Prisma access.
- Facility resolver ve assignment.
- RBAC ve sector feature gates.
- Central validation/sanitization/error normalization.
- Audit log ve security event context.
- Raw SQL/upsert static authority checks.
- Real PostgreSQL hostile isolation tests.

### 13.2 Session güvenliği

HttpOnly/Secure/SameSite cookies, CSRF token, refresh rotation ve rate limit birlikte kullanılır. Admin session/recovery/passkey lifecycle tenant auth'tan ayrıdır.

### 13.3 Upload güvenliği

Dosya adı/key caller tarafından belirlenmez; canonical random identity kullanılır. Type/size validation tek başına güven kararı değildir. Hash, ClamAV ve provenance tamamlanmadan download/RAG kapalıdır.

### 13.4 Secret yönetimi

Secret'lar environment veya root-owned external secret files üzerinden sağlanır; repo, receipt, log, argv veya normal DB tablosuna plaintext yazılmaz. Staging/release tooling fixed argv, minimal env ve bound file kontrolleri uygular.

### 13.5 Privacy

Admin analytics ve AI data boundary gereksiz müşteri içeriğini taşımaz. Support/incident kayıtları tenant ve purpose sınırını korur. Legal/privacy/DPA onayı teknik güvenlik gate'inin yerine geçmez; pilot onboarding için ayrıca zorunludur.

## 14. Reliability, Observability, and Recovery

### 14.1 Health ve monitor

Public `/health` minimal liveness verir; detaylı health admin auth gerektirir. Docker healthcheck'leri backend, worker, DB, Redis ve ClamAV için ayrı uygulanır. `scripts/monitor.sh` public routes, queues, backup ve release marker kanıtını durable receipt'e bağlar.

### 14.2 Logging ve incident

Winston structured log kullanır. Request ID, actor, tenant/facility ve safe error context korunur; secret ve raw provider payload loglanmaz. Sentry opsiyoneldir ve pilot availability otoritesi değildir.

### 14.3 Backup

Production backup DB ve uploads state'ini encrypted/signed manifest ile üretir. Owner Mac pull otomasyonu off-site doğrulama ve remote acknowledgement yapar. Restore yolu ayrı rehearsal ve exact artifact doğrulaması gerektirir.

### 14.4 Failure modes

| Failure | Tasarım cevabı |
|---|---|
| PostgreSQL unavailable | Readiness 503; mutasyon fail-closed; worker işi terminal başarı saymaz |
| Redis unavailable | Queue işleme durur/retry; persisted core record kaybolmaz |
| ClamAV unavailable/stale | Document karantinada veya failed kalır; download/RAG kapalı |
| OpenAI unavailable | AI 429/503; core CMMS çalışır |
| Email unavailable | Delivery iddiası yok; in-app/core iş akışı devam eder |
| Storage hash mismatch | 423, malware/RAG quarantine ve scoped embedding deletion |
| Worker crash | Durable job/outbox retry; stale token final write yapamaz |
| Deploy health failure | Önceki image seti ve SHA'ya otomatik rollback |

## 15. Deployment and Release Design

### 15.1 Source identity

Release, branch adına değil tam 40-hex commit SHA'ya bağlıdır. Server HEAD, deployed marker ve image/source label'ları aynı release identity'yi doğrular.

### 15.2 Deploy sırası

1. `scripts/deploy.sh --expected-sha <sha>` requested branch/SHA'yı doğrular.
2. Pre-deploy encrypted backup alınır ve doğrulanır.
3. Candidate images clean build edilir.
4. Owner credential ile one-shot `prisma migrate deploy` çalışır.
5. Servisler full-stack `down` olmadan replace edilir.
6. Readiness/monitor ve queue initialization doğrulanır.
7. Durable deployed SHA markerı ve schedule reconciliation tamamlanır.
8. Failure durumunda prior image seti ve source SHA restore edilir.

### 15.3 Release evidence

Unit/static/build sonuçları tek başına release değildir. Guarded rehearsal; gerçek disposable PostgreSQL, browser, AI/RAG, fixture cleanup ve exact source stability kanıtını birlikte üretir.

## 16. Design Decisions and Trade-offs

| Karar | Gerekçe | Trade-off |
|---|---|---|
| Facility-level sector | Aynı şirket farklı operasyon tipleri çalıştırabilir | Her query/UI feature kararı facility context taşır |
| Tenant Prisma + static gates | Uygulama seviyesinde merkezi izolasyon | Global client kullanımında disiplin ve hostile test gerekir |
| AI yardımcı, core'dan ayrık | Provider outage bakım operasyonunu durdurmaz | AI yanıtı eventual ve opsiyonel olabilir |
| Malware trust before download/RAG | Storage overwrite ve malicious upload'a fail-closed | Backend bounded bytes doğrulama maliyeti ve bulkhead gerekir |
| Queue/outbox side effects | Crash-safe retry ve audit | Eventual consistency ve reconciliation kodu gerekir |
| Software-only telemetry | Donanım operasyon/maliyet riskini dışarıda tutar | Otomatik sensor ingest ürün vaadi verilmez |
| Email disabled pilot | Owner'ın no-payment kararı ve düşük pilot ölçeği | Invitation/recovery owner destekli yürür |
| Exact-SHA deploy | Moving branch ve stale evidence riskini azaltır | Release hazırlığı daha ağırdır |
| Non-destructive docs catalog | Tarihsel link ve dirty worktree güvenliği | Fiziksel kaynak ağacı dağınık kalır |

## 17. SRS Traceability

| SRS grubu | SDD tasarım bölümü | Başlıca kaynak modülleri |
|---|---|---|
| `FR-TEN-*` | 5.2, 5.3, 6.2, 13.1 | tenant Prisma, tenant/facility middleware, Prisma schema |
| `FR-AUT-*` | 5.4, 13.2 | auth/admin routes, RBAC config, session services |
| `FR-CMM-*` | 7.1, 7.2 | work order, maintenance, shift routes/services |
| `FR-INV-*`, `FR-PRC-*` | 7.3 | inventory, BOM, material request, purchase order services |
| `FR-DOC-*` | 8, 10.4, 13.3 | malware scan/trust services, storage, document workers |
| `FR-COM-*`, `FR-REP-*` | 7.4 | survey, compliance, certificate, reporting routes |
| `FR-NOT-*`, `FR-INT-*` | 10, 12 | outbox, email, API key, webhook and storage services |
| `FR-AI-*` | 8.4, 9 | AI provider, RAG, quota, cost and prediction services |
| `FR-WEB-*` | 11 | React pages, feature hooks, i18n, Dexie/PWA |
| `FR-ADM-*` | 4.1, 5.4, 13 | admin routes, permissions, session/audit services |
| `DR-DAT-*` | 6, 8, 10 | Prisma schema/migrations, storage lifecycle, embeddings |
| `IR-*` | 3, 5.5, 12, 15 | route index, Compose, provider integrations, deploy scripts |
| `NFR-*` | 13–15 | middleware, workers, health, monitor, backup, release tooling |

## 18. Known Boundaries

1. **Legal onboarding:** Teknik PASS, owner-approved legal/privacy/DPA yerine geçmez.
2. **Email:** Pilot sırasında disabled; otomatik invitation/reset delivery SLA yoktur.
3. **Mobile:** Kod ve kontratlar bulunabilir, ancak bu SDD store/device release kanıtı vermez.
4. **V8:** Planning scaffold ayrı G0 ve kullanıcı yetkisi bekler.
5. **System KB:** Servisler mevcut, bağımsız kapanış receipt'i program planında açıktır.
6. **External staging:** Repository kontratı güçlüdür; gerçek ayrı provider/resource input'ları sağlanmadan live rehearsal PASS denmez.
7. **Observability:** Sentry opsiyoneldir; monitor/log/backup pilot otoritesidir.
8. **Scale:** Bu tasarımın güncel release hükmü 3–5 yakından desteklenen müşteri pilotudur; GA kapasite/SLA iddiası değildir.
