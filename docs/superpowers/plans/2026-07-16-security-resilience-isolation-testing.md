# Neryth Security Resilience, Isolation and Leak-Prevention Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (- [ ]) syntax for tracking.

**Goal:** Neryth'i bot, otomasyon, hesap ele geçirme, tenant/facility veri sızıntısı, yetki yükseltme, backend/API/LLM istismarı, secret/kaynak kodu sızıntısı ve sunucu saldırılarına karşı ölçülebilir biçimde doğrulamak; kontrollerin performans maliyetini düşük ve görünür tutmak.

**Execution rule:** Tekil bir ortam, yetki veya korumalı-dosya blokajı bütün hedefi durdurmaz. İlgili adım `HOLD_EVIDENCE` veya `SKIPPED_PROTECTED` olarak bulgu defterine yazılır; bağımsız güvenli işler devam eder. P0/P1 bulguları yine release/deploy kararını durdurur. 2026-07-16 yürütme sonucu: audit ve kaynak-kod hardening paketi tamamlandı, release kararı `HOLD`; güncel kanıt `docs/audits/SECURITY_TEST_REPORT_2026-07.md` ve `docs/security/FINDINGS_LEDGER.md` içindedir.

**Architecture:** Savunma; Cloudflare edge, origin firewall ve Caddy, Express middleware, tenant/facility authorization, PostgreSQL/Redis, worker/queue, dosya depolama ve OpenAI/RAG katmanlarında defense-in-depth olarak ele alınır. Testler önce disposable local/staging ortamında yapılır; production yalnız pasif dış yüzey kontrolü ve kısa, bounded smoke için kullanılır. Her düzeltme bağımsız bir ajan tarafından uygulanır ve o düzeltmeyi yazmamış ikinci bir ajan tarafından yeniden saldırı testiyle doğrulanır.

**Tech Stack:** Node.js 22.13+, TypeScript 5.9, Express 4.18, Prisma 5.9/client 5.22, PostgreSQL 16 + pgvector, Redis 7, BullMQ 5, React 18/Vite 7, Vitest 3, Playwright, k6, Cloudflare WAF/DDoS/Rate Limiting, Caddy, Docker Compose, GitHub Actions, OWASP ZAP, Gitleaks, Trivy, CodeQL, Syft/CycloneDX.

## Global Constraints

- Çalışma branch'i security_test_16_tem; plan başlangıç HEAD'i 2e0423a.
- Başlangıçta 52 adet kullanıcıya ait uncommitted/untracked değişiklik vardı. Bunlar revert, stash, rename veya toplu stage edilmeyecek.
- Güvenlik implementasyonu dirty checkout üzerinde yapılmayacak. Plan commit'i onaylandıktan sonra exact HEAD'den temiz worktree ve track başına codex/security-* branch açılacak.
- Production'a brute-force, DDoS, fuzz, upload bomb, slowloris, destructive SQL, mass-mail veya yüksek yük testi gönderilmeyecek.
- Production'da firewall, Caddyfile, docker-compose.prod.yml, Dockerfile, DNS, WAF block action, database policy, secret rotation ve deploy işlemi ayrı insan onayı gerektirir.
- Caddyfile, docker-compose dosyaları, Dockerfile dosyaları, backend/src/middleware/tenantResolver.ts, god-dashboard, Vitest altyapısı ve squashed Prisma baseline migration doğrudan düzenlenmeyecek.
- Yeni schema değişiklikleri yalnız additive migration ile yapılacak; 20260710120000_v76_baseline değiştirilmeyecek.
- Her tenant sorgusu companyId; facility-bound veri ve RAG sorguları companyId + facilityId ile sınırlandırılacak.
- Cross-tenant nesne erişimi varlık oracle'ı üretmemek için 404; aynı tenant içindeki yetersiz rol 403 döndürecek.
- Secret değerleri komut satırına, process argv'ye, loga, rapora, ekran görüntüsüne, test fixture'ına veya Git geçmişine yazılmayacak.
- Bir secret bulunursa önce revoke/rotate ve blast-radius containment yapılacak; Git geçmişi temizliği ayrıca onaylanacak.
- Hiçbir rapor “sızma imkânsız” iddiası taşımayacak. Sonuç; kapsanan yüzey, kanıt, residual risk ve son doğrulama tarihiyle ifade edilecek.
- P0/P1 bulgusu varken release/deploy yok. P2 yalnız yazılı risk kabulü, owner ve son tarihle ertelenebilir.
- Security control performansı tek bir koşudan çıkarılmayacak; aynı build ve veriyle en az 5 adet dönüşümlü A/B koşusunun medyanı kıyaslanacak.
- Test verisi gerçek müşteri, gerçek personel, gerçek e-posta, gerçek telefon, production token veya production dokümanı içermez.

---

## 1. Normatif Güvenlik Tabanı

Bu plan aşağıdaki güncel birincil kaynaklara göre izlenir:

- [OWASP ASVS 5.0.0](https://owasp.org/www-project-application-security-verification-standard/) — uygulama kontrollerinin ana doğrulama standardı; hedef seviye ASVS L2, auth/tenant/admin/secret kontrollerinde L3.
- [OWASP API Security Top 10 2023](https://owasp.org/API-Security/editions/2023/en/0x11-t10/) — BOLA, broken authentication, property/function authorization, resource consumption ve sensitive business flow istismarı.
- [OWASP WSTG 4.2](https://owasp.org/www-project-web-security-testing-guide/v42/) — manuel ve otomatik web güvenlik test kimlikleri.
- [OWASP Top 10 for LLM Applications v2025](https://owasp.org/www-project-top-10-for-large-language-model-applications/) — prompt injection, sensitive information disclosure, poisoning ve model DoS.
- [OWASP Secrets Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html) — secret yaşam döngüsü, rotasyon, audit ve CI/CD koruması.
- [NIST SSDF 1.1](https://csrc.nist.gov/pubs/sp/800/218/final) — güvenli geliştirme ve supply-chain süreci.
- [Cloudflare Rate Limiting Best Practices](https://developers.cloudflare.com/waf/rate-limiting-rules/best-practices/) ve [Cloudflare DDoS Protection](https://developers.cloudflare.com/ddos-protection/) — edge koruma, kademeli aksiyon ve false-positive yönetimi.

Her bulgu en az bir ASVS/WSTG/API/LLM kimliği ve mümkünse CWE ile eşlenecek. Yalnızca “best practice” yazmak yeterli kanıt değildir.

## 2. 16 Temmuz 2026 Doğrulanmış Başlangıç Fotoğrafı

Bu bölüm drift-prone'dur; yürütme başında yeniden doğrulanmalıdır.

### Olumlu mevcut kontroller

- Express; Helmet/CSP, CORS allowlist, CSRF, input yapı doğrulaması, audit middleware ve auth/general/AI rate limiter kullanıyor.
- Tenant Prisma, raw-SQL scope ve upsert scope CI kontrolleri var.
- Tenant, facility, RBAC, RAG ve socket alanlarında önemli integration testleri mevcut.
- CI; npm audit high+, Trivy filesystem, API contract, ops security, raw SQL ve upsert gate'lerini çalıştırıyor.
- Production'da PostgreSQL ve Redis host portuna publish edilmiyor; yalnız 22/80/443 dışarı açık.
- Production .env dosya modu 600; fail2ban ve unattended-upgrades active/enabled.
- Backend image non-root node kullanıcısıyla çalışıyor.

### Doğrulanmış açık/risk alanları

- 86.105.4.3 origin'i doğrudan SNI/Host ile https://app.neryth.com/login isteğine HTTP 200 verdi. Bu, Cloudflare WAF ve edge rate-limit katmanının origin IP üzerinden baypas edilebildiğini kanıtlıyor.
- Firewall ruleset sudo olmadan okunamadı. Dışarıdan origin 200 görülebildiği için 80/443 origin lock efektif değil.
- Caddy, CF-Connecting-IP değerini backend'e taşıyor; Express de bu header'ı req.ip olarak kabul ediyor. Origin kilitlenmeden bu header spoof edilerek IP bazlı rate limit/audit güvenilirliği bozulabilir.
- Express rate limiter'lar default memory store kullanıyor. Restart ve çoklu instance halinde sayaçlar paylaşımlı/değerli değil.
- Başlangıçta SECRET_ENCRYPTION_KEY yokken plaintext fallback vardı. Kaynak artık production'da fail-closed; mevcut satırların tespiti, key provisioning, rotasyon ve deploy kanıtı olmadan secret gate PASS olamaz.
- Başlangıçta webhook validation ile bağlantı arasında DNS-rebinding TOCTOU vardı. Kaynak artık doğrulanmış public IP'ye pinli bağlantı kurup redirect'i reddediyor; production deploy ve geniş egress policy kanıtı açık kalır.
- Normal user login/refresh akışları HttpOnly cookie yanında raw access/refresh tokenlarını JSON response body'de de döndürüyor. Hedef sözleşme cookie-only ve client/log/APM token sızıntısının sıfırlanmasıdır.
- TOTP secret, password reset token ve email verification token saklama/consume modeli ayrıca doğrulanmalıdır; TOTP envelope encryption, tek kullanımlık tokenlar hash + TTL + atomic consume gerektirir.
- User JWT doğrulaması admin JWT kadar katı algorithm/issuer/audience/type/jti claim kontrolüne sahip değildir.
- Caddy /socket.io/* proxylerken uygulama /ws path'ini kullanıyor olabilir. Live 101 handshake ve origin/auth kontrolü kanıtlanmadan WebSocket gate PASS değildir.
- Global limiter pahalı CORS database lookup, body parse/sanitize, tenant resolution, metering, CSRF ve audit katmanlarından sonra devreye giriyor. L7 amplification'a karşı parse öncesi ucuz edge/origin guard gerekir.
- AI provider concurrency queue'su bounded queue length/timeout/cancellation olmadan büyüyebilir; yavaş veya 429 veren provider heap, latency ve maliyet DoS üretebilir.
- Platform god-level user approve/role/isActive/deactivate mutasyonları active platform session kabul ediyor fakat fresh WebAuthn/passkey step-up zorunlu kılmıyor. Çalınmış uzun ömürlü admin session'ı için P1 privilege escalation yüzeyidir.
- Global audit middleware req.user + res.json ağırlıklı; req.adminUser actor'ları ve 204/send/end cevaplı platform-admin mutasyonlarında audit blind spot bulunuyor.
- Harici AI provider çağrısından hemen önce structured PII/DLP redaction ve tenant consent/policy gate'i yok.
- Backend build source map üretiyor. Caddy bu dosyaları public servis etmese de release image/artifact ele geçirilmesinde kaynak ifşası blast radius'unu büyütür.
- Redis allkeys-lru kullanıyor. Revocation, replay ve rate-limit anahtarları eviction'a karşı güvenli bir noeviction store/DB sözleşmesine sahip değildir.
- Off-site backup encryption anahtar yoksa opsiyonel plaintext yoluna düşebilir. Production backup encryption, immutable retention ve restore drill zorunludur.
- GitHub Actions içinde aquasecurity/trivy-action@master mutable referansı bulunuyor.
- Production container base image'ları tag ile çekiliyor; image digest/SBOM provenance gate'i yok.
- Repo içinde eski test/PowerShell scriptlerinde hardcoded demo credential kalıpları bulunuyor. Bunlar production secret olmasa bile leak scanner ve yanlış kullanım açısından temizlenmeli.
- Mevcut k6 multi-tenant testi ağırlıklı olarak list-response companyId kontrol ediyor; foreign object GET/update/delete/export/socket/signed URL matrisi tam değil.
- Önceki CIA raporunda tenant Prisma, RAG facility scope, socket room ve procurement izolasyonunda P0/P1 düzeltmeler yapıldı. Bu alanlar yüksek regresyon riski nedeniyle tekrar saldırı testine girecek.

## 3. Trust Boundary ve Test Yüzeyi

~~~mermaid
flowchart LR
    I["Internet / bots / attackers"] --> CF["Cloudflare DNS + DDoS + WAF + rate limits"]
    CF --> FW["Origin firewall / authenticated origin"]
    FW --> C["Caddy TLS + headers + reverse proxy"]
    C --> API["Express API / Socket.IO"]
    API --> AUTH["Auth + CSRF + RBAC + facility guards"]
    AUTH --> TP["Tenant Prisma + scoped raw SQL"]
    TP --> PG["PostgreSQL + pgvector"]
    API --> R["Redis + queues + rate counters"]
    R --> W["Workers"]
    W --> PG
    API --> S["Object/local storage + signed URLs"]
    API --> LLM["OpenAI / secondary AI providers"]
    LLM --> API
    API --> OBS["Audit logs + Sentry + security alerts"]
    A["Company A / facilities / six roles"] -. must never cross .-> B["Company B / facilities / six roles"]
~~~

Test envanteri aşağıdaki güvenlik sınıflarına ayrılır:

| Kimlik | Alan | Zorunlu örnekler |
|---|---|---|
| SEC-EDGE | Edge/origin/bot/DDoS | direct-origin bypass, bot scans, credential stuffing, scraper, L7 flood, header spoof |
| SEC-TENANT | Şirketler arası izolasyon | list/get/create/update/delete/export/search/cache/socket/job/RAG/signed URL |
| SEC-FACILITY | Şirket içi tesis izolasyonu | assigned/unassigned facility, foreign asset/part/work order/document |
| SEC-RBAC | Rol ve personel gizliliği | 6 rol, self/peer/lower/higher target, bulk ve hidden endpoints |
| SEC-AUTH | Kimlik/session | enumeration, JWT tamper, refresh reuse, role-change revoke, TOTP/reset/CSRF/CORS |
| SEC-API | Backend/API | injection, mass assignment, SSRF, upload, webhook, error/stack leak |
| SEC-LLM | AI/RAG | direct/indirect prompt injection, cross-tenant vector, PII, output XSS, cost DoS |
| SEC-SECRET | Secret/source/supply chain | Git history, artifacts, bundles, image layers, logs, backups, Actions |
| SEC-SERVER | Sunucu/veri altyapısı | SSH, firewall, Docker, OS CVE, DB/Redis roles, backup, audit |
| SEC-PERF | Koruma performansı | p50/p95/p99, throughput, 5xx, CPU/RAM, origin offload, false positive |

## 4. Artifact ve Dosya Haritası

### Oluşturulacak

| Dosya | Tek sorumluluk |
|---|---|
| docs/security/SECURITY_TEST_SCOPE.md | Yetkili hedef, yasak test, zaman penceresi, emergency contact ve stop koşulları |
| docs/security/THREAT_MODEL.md | Asset, actor, trust boundary, abuse case ve risk eşlemesi |
| docs/security/CONTROL_MATRIX.md | ASVS/API/WSTG/LLM requirement → kod kontrolü → test → kanıt |
| docs/security/FINDINGS_LEDGER.md | Tekil bulgu kayıtları ve remediation durumu |
| docs/audits/SECURITY_TEST_REPORT_2026-07.md | Sanitized teknik test sonucu |
| docs/audits/SECURITY_PERFORMANCE_REPORT_2026-07.md | A/B güvenlik maliyeti ve false-positive sonucu |
| docs/runbooks/security-incident-response.md | P0/P1 containment, iletişim, delil koruma ve recovery |
| docs/runbooks/secret-rotation.md | Secret envanteri, owner, rotasyon sırası ve doğrulama |
| docs/runbooks/origin-lockdown.md | Cloudflare-only origin, authenticated origin, rollback ve health gate |
| scripts/security/route-security-inventory.cjs | Express route/guard/validator/rate-limit statik envanteri |
| scripts/security/route-security-inventory.test.cjs | Inventory parser regression testi |
| scripts/security/secret-surface-scan.sh | Working tree, history, build, image ve artifact secret taraması |
| scripts/security/security-gate.sh | Hızlı/local ve full/staging security gate orkestrasyonu |
| scripts/security/server-readonly-audit.sh | Secret değerlerini okumadan host posture kanıtı |
| scripts/security/performance-compare.mjs | En az 5 A/B koşusunun medyan ve delta hesabı |
| backend/src/__tests__/security/objectAuthorizationMatrix.test.ts | Tenant/facility object-action matrisi |
| backend/src/__tests__/security/personnelPrivilegeMatrix.test.ts | Self/peer/lower/higher rol ve personel matrisi |
| backend/src/__tests__/security/authAbuseMatrix.test.ts | Auth/session/reset/token negatif senaryoları |
| backend/src/__tests__/security/routeGuardInventory.test.ts | Route inventory fail-closed gate |
| backend/src/__tests__/security/secretRedaction.test.ts | Error/log/audit secret redaction gate |
| tests/security/tenant-facility-isolation.spec.ts | Gerçek API üzerinden disposable tenant negatif testi |
| tests/security/personnel-rbac.spec.ts | 6 rol × mutation/read matrisi |
| tests/security/auth-session-abuse.spec.ts | Browser/API session ve CSRF/CORS testi |
| tests/security/headers-cache-leak.spec.ts | Header, cache, service worker ve bundle leak testi |
| tests/security/playwright.config.ts | Yalnız staging/local security suite config |
| stress-test/scripts/07-edge-abuse.js | Bounded bot/scan/invalid payload etkinlik testi |
| stress-test/scripts/08-auth-abuse.js | Nonexistent synthetic accounts ile limiter/lockout testi |
| stress-test/scripts/09-resource-exhaustion.js | Payload, pagination, export, upload ve AI quota testi |
| stress-test/scripts/10-protection-overhead.js | Golden traffic A/B latency/throughput testi |
| stress-test/scripts/lib/security-metrics.js | Security effectiveness ve false-positive metricleri |
| .githooks/pre-push | Hızlı secret + route guard + tenant scope kontrolü |

### Değiştirilecek

| Dosya | Planlanan değişiklik |
|---|---|
| package.json | check:security-fast, test:security, test:security:staging, test:security:perf scriptleri |
| .gitignore | Raw ZAP/nmap/k6/security kanıtlarını ignore; sanitized raporları tut |
| .dockerignore | Security raw artifacts ve local scanner cache'lerini image context'ten çıkar |
| .github/workflows/ci.yml | Gitleaks, CodeQL, immutable Actions refs, SBOM, route guard ve security suite |
| backend/src/index.ts:51-174 | Güvenilir proxy/IP zinciri ve Redis-backed distributed limiter |
| backend/src/routes/ai.ts:22-48 | Redis-backed user+tenant AI burst/daily/cost limit |
| backend/src/config/tenantPrisma.ts | Matrixte bulunan eksik model/operation ve immutable companyId kontrolleri |
| backend/src/middleware/auth.ts | Token/session invalidation ve strict claim doğrulaması bulguları |
| backend/src/services/personnelAuthorizationService.ts | Tek fail-closed actor/target politika noktası |
| backend/src/services/ai/ragPipeline.ts | Tenant+facility scope, injection boundary ve output policy bulguları |
| backend/src/services/ai/embeddingService.ts | Vector/raw SQL scope ve topK/resource limit |
| stress-test/scripts/run-all.sh | security ve protection-overhead profilleri; production refusal |

### İnsan onayı olmadan değiştirilmeyecek

- Caddyfile
- docker-compose.prod.yml
- Dockerfile.backend
- Dockerfile.frontend
- Host firewall/nftables/ufw/DOCKER-USER
- Cloudflare WAF/DDoS/Rate Limiting block rules
- PostgreSQL RLS policy/migration
- Git history veya production secret

## 5. Multi-Agent Yürütme Workflow'u

Orchestrator dahil aynı anda en fazla dört agent çalıştırılır. Her wave'de üç worker + bir orchestrator kullanılır.

| Agent | Wave | Yetki | Çıktı |
|---|---:|---|---|
| security-orchestrator | tümü | Scope, task dağıtımı, gate, finding ledger merge; prod mutation yok | Master status + gate kararı |
| edge-availability-perf | 1/2 | Cloudflare/Caddy/rate-limit/k6 salt-okunur; staging load | Edge ve performance raporu |
| tenant-isolation | 1/2 | Tenant/facility/Prisma/pgvector/socket testleri | Object-action matrisi |
| identity-rbac | 1/2 | Auth/session/personnel/RBAC negatif testleri | Actor-target matrisi |
| appsec-llm | 3 | SAST/DAST/API/upload/webhook/RAG | API ve LLM raporu |
| server-supply-chain | 3 | Server/CI/image/secret salt-okunur audit | Host ve supply-chain raporu |
| fixer-control | 4 | Yalnız onaylı tek finding paketi; TDD | Küçük patch + test |
| independent-verifier | 5 | Fix'i yazmamış agent; tekrar exploit | PASS/FAIL kanıtı |

### Agent sözleşmesi

1. Her agent önce scope ve yasakları okur.
2. Read-only agent kod değiştirmez.
3. Fixer bir seferde tek bağımsız finding paketini ele alır.
4. Aynı dosyayı değiştirecek işler paralel koşturulmaz.
5. Her bulgu şu alanları taşır:

~~~json
{
  "id": "SEC-TENANT-001",
  "severity": "P0",
  "status": "OPEN",
  "confidence": "CONFIRMED",
  "asset": "work-order detail",
  "actor": "tenant-b-viewer",
  "precondition": "valid tenant-b session and tenant-a workOrderId",
  "request": "GET /api/work-orders/{foreignId}",
  "expected": "404 with normalized error and no body side channel",
  "observed": "200 or foreign fields",
  "evidence": ["sanitized request id", "file:line", "test name"],
  "standard": ["OWASP API1:2023", "CWE-639"],
  "cleanup": "delete only synthetic fixture rows",
  "performanceRisk": "none"
}
~~~

6. Token, cookie, e-posta, gerçek ID, secret, full response veya PII finding ledger'a girmez.
7. P0 görülürse ilgili wave durur; exploit kapsamı genişletilmeden containment planı hazırlanır.
8. Fixer'ın PASS demesi kabul edilmez; independent-verifier aynı reproducer ile PASS vermelidir.

### Wave sırası

1. Wave 0 — Scope, branch/worktree, disposable lab, backup/rollback readiness.
2. Wave 1 — Üç paralel read-only keşif: edge/perf, tenant/facility, identity/RBAC.
3. Gate Review A — P0/P1 sıralaması; prod'a dokunmadan test harness onayı.
4. Wave 2 — Üç paralel harness: object matrix, auth matrix, k6 A/B.
5. Gate Review B — Önce failing tests ve sanitized evidence.
6. Wave 3 — appsec/LLM ile server/supply-chain; ZAP yalnız staging.
7. Wave 4 — P0 sonra P1; finding başına küçük TDD patch ve ayrı commit.
8. Wave 5 — Independent replay, full regression, performance A/B.
9. Gate Review C — release/no-go, residual risk ve external pentest kararı.

## 6. Hard Gates ve Sayısal Kabul Eşikleri

| Gate | PASS | FAIL/stop |
|---|---|---|
| G0 Scope | Target host, data set, test window, owner ve stop contact yazılı | Scope belirsiz veya gerçek müşteri verisi gerekmesi |
| G1 Lab | İki disposable company, ikişer facility, altı rol; cleanup idempotent | Production DB/SMTP/storage'a bağlanma ihtimali |
| G2 Evidence | Route/asset inventory %100 ve her bulgu reproduce edilebilir | “Muhtemelen” seviyesi P0/P1 iddiası |
| G3 Edge/origin | Direct origin 80/443 dışarıdan kapalı; yalnız Cloudflare/authenticated path; spoofed CF header etkisiz | Origin IP + SNI ile 2xx/3xx; firewall doğrulanamıyor |
| G4 Tenant/facility | Tüm object-action matrisinde 0 cross-tenant/facility leak; 0 existence/body/timing/cache leak | Tek bir unauthorized 2xx veya foreign field |
| G5 RBAC/auth | 6 rol matrisinde 0 privilege escalation; role/password/status değişimi session revoke eder | Self/peer/higher role takeover veya stale session |
| G6 API/LLM | 0 open P0/P1; injection/SSRF/upload/webhook/RAG fail closed | Sensitive output, cross-scope RAG veya unbounded cost |
| G7 Secret/supply chain | Working tree + full history + bundle + image + logs: 0 active secret; at-rest app secretları fail-closed encrypted; 0 high/critical exploitable CVE | Active/plaintext secret, mutable release action, unowned critical CVE |
| G8 Availability | Attack corpus protected actiona ulaşmaz; edge en az %95'ini origin'e göndermeden durdurur; app kalanını %100 reddeder | Resource/cost action gerçekleşmesi veya uncontrolled 5xx |
| G9 False positive | Golden business flow'da 0 false block/challenge loop | Login, technician flow, upload veya socket kesiliyor |
| G10 Performance | p95 delta ≤ max(%5, 25 ms); p99 ≤ max(%10, 75 ms); throughput kaybı ≤ %3; same-RPS CPU delta ≤ %5; RSS delta ≤ %5; 5xx < %0.5 | Herhangi eşik iki ardışık 5-run setinde aşılır |
| G11 Recovery | WAF/firewall rollback ≤ 5 dk; backup restore drill başarılı; secret revoke runbook çalışır | Rollback yolu test edilmedi |
| G12 Release | Full quality gate + independent security replay + exact SHA | P0/P1, unreviewed infra drift veya evidence eksik |

## 7. Task-by-Task Implementation

### Task 1: Branch, worktree ve scope güvenliği

**Files:**
- Create: docs/security/SECURITY_TEST_SCOPE.md
- Modify: none
- Verify: .git/status, .conductor/state.json

**Interfaces:**
- Consumes: branch security_test_16_tem at 2e0423a.
- Produces: immutable test scope and clean implementation worktree contract.

- [ ] **Step 1: Re-check dirty tree without mutation**

~~~bash
git branch --show-current
git rev-parse HEAD
git status --short
~~~

Expected: branch security_test_16_tem; existing user changes remain present.

- [ ] **Step 2: Write the scope file**

The file must explicitly list local/staging/prod targets, allowed methods, prohibited attacks, synthetic identities, maximum RPS, maximum duration, emergency stop contact, cleanup owner, evidence retention and production mutation approval.

- [ ] **Step 3: Validate that no production credential appears**

~~~bash
rg -n -i 'bearer |password=|api[_-]?key=|secret=' docs/security/SECURITY_TEST_SCOPE.md
~~~

Expected: no secret value; only policy text.

- [ ] **Step 4: Create clean track worktrees only after plan commit approval**

~~~bash
git worktree add ../neryth-security-edge -b codex/security-edge-origin security_test_16_tem
git worktree add ../neryth-security-isolation -b codex/security-tenant-rbac security_test_16_tem
git worktree add ../neryth-security-appsec -b codex/security-appsec-server security_test_16_tem
~~~

Expected: each worktree clean. If security_test_16_tem has no committed plan yet, stop and do not copy dirty files.

- [ ] **Step 5: Commit scope only**

~~~bash
git add docs/security/SECURITY_TEST_SCOPE.md
git diff --cached --name-only
git commit -m "docs(security): define authorized test scope"
~~~

Expected: staged file list contains exactly one scope file.

### Task 2: Threat model, route inventory ve control matrix

**Files:**
- Create: docs/security/THREAT_MODEL.md
- Create: docs/security/CONTROL_MATRIX.md
- Create: scripts/security/route-security-inventory.cjs
- Create: scripts/security/route-security-inventory.test.cjs
- Create: backend/src/__tests__/security/routeGuardInventory.test.ts
- Modify: package.json

**Interfaces:**
- Consumes: backend/src/routes, backend/src/index.ts middleware order, Socket.IO handlers, worker queues.
- Produces: route-security-inventory.json with method, path, auth, role, facility, validation, limiter and audit flags.

- [ ] **Step 1: Write failing inventory parser tests**

The fixture must cover a public GET, authenticated GET, role-guarded mutation, facility-guarded route, validated route, rate-limited route and duplicate legacy/v1 mount.

~~~js
assert.deepEqual(findRoute('POST', '/api/personnel'), {
  authenticated: true,
  minimumRole: 'ADMIN',
  facilityGuard: false,
  validated: true,
  rateLimited: true,
  audited: true
});
~~~

- [ ] **Step 2: Run the parser test**

~~~bash
node --test scripts/security/route-security-inventory.test.cjs
~~~

Expected: FAIL because the inventory script does not exist.

- [ ] **Step 3: Implement deterministic inventory generation**

The scanner must parse route registration and router mounts, normalize /api and /api/v1 aliases, flag every POST/PUT/PATCH/DELETE without auth/validation/audit, and require an explicit PUBLIC_ROUTE allowlist entry for public endpoints. Dynamic code it cannot prove becomes UNKNOWN and fails the gate.

- [ ] **Step 4: Generate and review inventory**

~~~bash
node scripts/security/route-security-inventory.cjs --format json --out reports/security/route-inventory.json
jq '[.routes[] | select(.securityStatus == "UNKNOWN" or .securityStatus == "FAIL")]' reports/security/route-inventory.json
~~~

Expected: empty array before G2 PASS.

- [ ] **Step 5: Map non-HTTP surfaces**

THREAT_MODEL.md must include Socket.IO rooms, BullMQ/pg-boss job payloads, uploads/signed URLs, exports/PDF, service worker/cache, webhook input/output, custom domains/on-demand TLS, Sentry/logs and AI providers.

- [ ] **Step 6: Build requirement coverage**

CONTROL_MATRIX.md must map every applicable ASVS 5.0.0 L2 requirement and selected L3 auth/data-protection requirements to code and a named test. Unsupported controls are FAIL or NOT_APPLICABLE with rationale; blank cells fail.

- [ ] **Step 7: Commit the inventory unit**

~~~bash
git add docs/security/THREAT_MODEL.md docs/security/CONTROL_MATRIX.md scripts/security/route-security-inventory.cjs scripts/security/route-security-inventory.test.cjs backend/src/__tests__/security/routeGuardInventory.test.ts package.json
git commit -m "test(security): inventory routes and trust boundaries"
~~~

### Task 3: Disposable two-tenant security lab

**Files:**
- Create: backend/src/__tests__/security/securityLab.ts
- Create: backend/src/__tests__/security/securityLab.test.ts
- Create: tests/security/securityLab.ts
- Modify: tests/security/playwright.config.ts

**Interfaces:**
- Produces: companyA/companyB, facilityA1/A2/B1/B2, six roles per tenant, foreign object IDs and teardown().
- Safety: local test DB or dedicated staging DB only; no production hostname, SMTP, S3 or live AI.

- [ ] **Step 1: Write environment refusal tests**

~~~ts
expect(() => assertSafeSecurityDatabase('postgresql://db/neryth')).toThrow();
expect(() => assertSafeSecurityDatabase('postgresql://db/neryth_test')).not.toThrow();
expect(() => assertSafeSecurityTarget('https://app.neryth.com')).toThrow();
expect(() => assertSafeSecurityTarget('https://security-staging.neryth.com')).not.toThrow();
~~~

- [ ] **Step 2: Implement deterministic fixture creation**

Use random runId suffixes, synthetic example.invalid emails, disabled mail/provider adapters and seeded object families for work orders, assets, parts, personnel, documents, comments, measurements, purchase orders, reports, notifications and embeddings.

- [ ] **Step 3: Keep tokens memory-only**

Fixture API returns request contexts/headers to the test process but never writes access/refresh tokens to disk or console. Teardown deletes by runId and company IDs inside a tenant-aware transaction.

- [ ] **Step 4: Prove idempotent cleanup**

~~~bash
npx vitest run backend/src/__tests__/security/securityLab.test.ts --reporter=verbose
~~~

Expected: create → teardown → second teardown passes; no rows with runId remain.

### Task 4: Tenant ve facility object-action matrisi

**Files:**
- Create: backend/src/__tests__/security/objectAuthorizationMatrix.test.ts
- Create: tests/security/tenant-facility-isolation.spec.ts
- Modify: backend/src/__tests__/integration/tenant-isolation.test.ts
- Modify: backend/src/__tests__/integration/facility-isolation.test.ts
- Modify: backend/src/__tests__/vectorSearch.tenantIsolation.test.ts
- Modify: stress-test/scripts/06-multi-tenant.js

**Interfaces:**
- Consumes: securityLab fixtures and route inventory.
- Produces: every tenant/facility-bound resource × list/get/create/update/delete/export/search/subscribe matrix.

- [ ] **Step 1: Generate matrix from inventory**

Minimum resource set: facilities, users/personnel, assets/systems/parts, work orders/comments/measurements/photos, preventive maintenance, inventory, suppliers, purchase orders, documents/manuals/media, reports, SLA, checklists, notifications, audit logs, API keys, webhooks, sockets, signed files, RAG conversations and document embeddings.

- [ ] **Step 2: Write foreign-ID negative tests**

~~~ts
it.each(resourceCases)('$actor cannot $action foreign $resource', async ({ request }) => {
  const response = await request();
  expect(response.status).toBe(404);
  expect(JSON.stringify(response.body)).not.toContain(companyA.marker);
});
~~~

Every resource needs direct ID, nested ID, query/body companyId override, bulk IDs, pagination cursor, export/PDF, cache repeat and concurrent request variants where applicable.

- [ ] **Step 3: Add facility assignment cases**

Same-company technician/viewer assigned to facilityA1 must not read/write facilityA2. ADMIN/MANAGER behavior follows the explicit RBAC matrix, never frontend visibility.

- [ ] **Step 4: Test asynchronous boundaries**

Publish synthetic jobs, socket joins, notifications and RAG requests with foreign IDs. Worker output, retries, dead-letter payloads and logs must not expose foreign data.

- [ ] **Step 5: Run matrix**

~~~bash
cd backend
npx vitest run src/__tests__/security/objectAuthorizationMatrix.test.ts src/__tests__/integration/tenant-isolation.test.ts src/__tests__/integration/facility-isolation.test.ts src/__tests__/vectorSearch.tenantIsolation.test.ts --reporter=verbose
~~~

Expected: 0 foreign 2xx, 0 leaked marker, 0 unscoped raw SQL.

- [ ] **Step 6: Run static scope gates**

~~~bash
npm run check:raw-sql
npm run check:upsert
~~~

Expected: PASS with no unreviewed exemptions. Every exemption is listed in CONTROL_MATRIX.md with owner.

- [ ] **Step 7: Decide PostgreSQL RLS from a measured POC**

Create an additive POC migration only in a disposable branch for User, WorkOrder, Document, AuditLog and DocumentEmbedding. Set tenant/facility context with SET LOCAL inside a transaction, run the full object matrix and A/B query benchmark. Scale RLS only if:

- pool reuse cannot retain prior tenant context;
- worker and migration roles are separated;
- p95 query delta is at most 5%;
- operational backup/restore and migration paths pass.

If any condition fails, do not ship partial RLS; retain application scoping and record the residual risk.

### Task 5: Personel, rol ve şirket içi gizlilik matrisi

**Files:**
- Create: backend/src/__tests__/security/personnelPrivilegeMatrix.test.ts
- Create: tests/security/personnel-rbac.spec.ts
- Modify: backend/src/services/personnelAuthorizationService.ts
- Modify: backend/src/routes/personnel.ts
- Modify: backend/src/routes/tenantAccess.ts

**Interfaces:**
- Consumes: six canonical roles and actor/target rank rules.
- Produces: one centralized fail-closed policy for every personnel mutation.

- [ ] **Step 1: Write the exact actor-target matrix**

Axes:

- actor: SUPER_ADMIN, ADMIN, MANAGER, TECHNICIAN, VIEWER, REQUESTER;
- target: self, lower, peer, higher, last active ADMIN, platform identity, deleted/inactive user;
- action: read sensitive fields, create, invite, assign facility, assign rank, change role, activate/deactivate, reset password, revoke session, delete/restore, bulk approve, export;
- payload: role only, assignment only, mixed role+assignment, hidden companyId/facilityId, stale expectedVersion.

- [ ] **Step 2: Assert sensitive-field projections**

REQUESTER cannot see cost, technician assignment or private personnel fields. VIEWER cannot see secrets or mutation-only metadata. No response contains passwordHash, reset token, TOTP secret, refresh hash, API key secret or internal recovery material.

- [ ] **Step 3: Assert privilege escalation refusal**

~~~ts
expect(await patchSelfRole(manager, 'ADMIN')).toMatchObject({ status: 403 });
expect(await managerResetAdminPassword()).toMatchObject({ status: 403 });
expect(await tenantAdminAssignSuperAdmin()).toMatchObject({ status: 403 });
expect(await viewerBulkApprove()).toMatchObject({ status: 403 });
~~~

- [ ] **Step 4: Centralize policy**

Every route calls the same personnel authorization service after reloading actor and target inside the transaction. Frontend guards are not security controls. Mixed payloads are evaluated as the highest-risk requested mutation.

- [ ] **Step 5: Test concurrency and stale authorization**

Two admins concurrently demoting each other, last-admin protection, role update during an active request, stale socket and stale cached auth context must fail safely.

- [ ] **Step 6: Require fresh step-up for platform god mutations**

Pending-user approval, user role/isActive update, deactivate, session revoke and equivalent god-level mutations require explicit permission plus fresh WebAuthn/passkey step-up. Stale step-up, recovery-only session and wrong platform role return 403; successful authorization change records safe before/after audit metadata and revokes affected sessions/cache.

- [ ] **Step 7: Run tests**

~~~bash
cd backend
npx vitest run src/__tests__/security/personnelPrivilegeMatrix.test.ts src/services/personnelAuthorizationService.test.ts src/routes/tenantAccess.test.ts --reporter=verbose
~~~

Expected: complete matrix PASS; no self/peer/higher escalation.

### Task 6: Authentication, session ve hesap ele geçirme

**Files:**
- Create: backend/src/__tests__/security/authAbuseMatrix.test.ts
- Create: tests/security/auth-session-abuse.spec.ts
- Modify: backend/src/middleware/auth.ts
- Modify: backend/src/services/authService.ts
- Modify: backend/src/routes/auth.ts
- Modify: backend/src/socket/middleware/socketAuth.ts

**Interfaces:**
- Produces: strict token/session lifecycle and uniform public auth behavior.

- [ ] **Step 1: Test enumeration and timing**

Existing/nonexistent identifier, locked/inactive/unverified user, wrong password length and forgot-password branches return the same public error shape. Use at least 100 samples per branch in local/staging and compare medians; no branch may differ by more than max(10%, 50 ms) after network noise removal.

- [ ] **Step 2: Test brute force and distributed counters**

Credential stuffing uses only synthetic nonexistent accounts. Verify per-IP, per-account and per-tenant controls; restart backend mid-test and use two backend instances. Counters must survive restart and be shared through Redis.

- [ ] **Step 3: Test JWT and refresh lifecycle**

Reject alg=none, wrong algorithm, wrong secret, expired token, future nbf, wrong type/audience/issuer/jti schema, changed security version, inactive company/user and reused refresh family. Password/role/status/2FA change revokes all relevant sessions and disconnects/re-authorizes sockets.

- [ ] **Step 4: Test TOTP/reset/verify/set-password**

TOTP secret envelope-encrypted at rest; reset/verify/set-password tokens are single-use, bounded TTL, hash-only and atomically consumed. Tokens cannot cross tenant. Reset/verify endpoints never return whether an account exists and never generate/email plaintext passwords.

- [ ] **Step 5: Test browser token/cache behavior**

Login/refresh response body does not contain raw access/refresh tokens; browser auth uses only Secure, HttpOnly, SameSite cookies or an equally constrained non-browser client contract. Tokens do not persist in localStorage/sessionStorage/IndexedDB/service-worker cache. Logout, role change and session revoke remove protected cache and block back/refresh/deep-link access.

- [ ] **Step 6: Run auth suite**

~~~bash
cd backend
npx vitest run src/__tests__/security/authAbuseMatrix.test.ts src/middleware/auth.test.ts src/services/authService.test.ts src/socket/middleware/socketAuth.test.ts --reporter=verbose
~~~

Expected: all invalid/revoked/stale paths fail closed.

### Task 7: Edge, WAF, bot ve direct-origin koruması

**Files:**
- Create: docs/runbooks/origin-lockdown.md
- Create: stress-test/scripts/07-edge-abuse.js
- Create: stress-test/scripts/08-auth-abuse.js
- Modify after explicit approval: Caddyfile, host firewall, Cloudflare rules

**Interfaces:**
- Produces: Cloudflare-only authenticated origin, layered rate limits and measured false-positive policy.

- [ ] **Step 1: Inventory current Cloudflare plan and rules read-only**

Read zone status, proxied records, managed WAF, DDoS overrides, bot controls, rate limiting rules, Security Events retention and token scopes. Never print the token. Export redacted rule IDs/actions into the audit report.

- [ ] **Step 2: Reproduce direct-origin exposure safely**

~~~bash
curl -ksS --resolve app.neryth.com:443:86.105.4.3 -o /dev/null -w '%{http_code}\n' https://app.neryth.com/login
~~~

Current expected result is 200 and therefore FAIL. Do not send authenticated requests or payloads directly to origin.

- [ ] **Step 3: Select the origin architecture**

Preferred immediate design:

1. Cloudflare proxy remains the public path.
2. Host firewall/DOCKER-USER allows 80/443 only from current official Cloudflare IPv4/IPv6 ranges.
3. Authenticated Origin Pulls or equivalent mTLS proves the request came through Cloudflare.
4. SSH remains public-key only and is restricted to admin VPN/static sources where operationally possible.
5. Caddy/Express trust CF-Connecting-IP only after network and mTLS trust are established.

Cloudflare Tunnel is evaluated as a later alternative. It ships only if health, failover and p95 overhead beat the allowlist+mTLS design.

- [ ] **Step 4: Prepare a lockout-safe firewall rollout**

Runbook requires:

- two active SSH sessions;
- exported current nftables/ufw/DOCKER-USER state;
- a five-minute automatic rollback timer;
- Cloudflare IP range checksum/source recording;
- ruleset syntax validation before apply;
- through-Cloudflare health, WebSocket and upload smoke;
- direct-origin refusal from an external host;
- rollback timer cancellation only after all checks pass.

No firewall command is executed without explicit human approval.

- [ ] **Step 5: Fix trusted client IP**

Add tests where a direct request supplies CF-Connecting-IP/X-Forwarded-For. Before origin lock it must not influence req.ip. After trusted proxy validation, only the known proxy chain may set client IP. Rate limit and audit use the same normalized value.

- [ ] **Step 6: Replace process-local counters**

Add a parse-before cheap limiter/body/header/connection guard before async CORS database lookup and JSON parsing; then apply semantic auth/tenant/user limits after identity resolution. General, auth, sensitive, refresh, AI, upload, webhook, export and API-key limits use Redis-backed atomic counters with explicit failure policy:

- auth/reset/AI/expensive mutation: fail closed or severe local fallback;
- ordinary read: bounded local fallback plus alert;
- Redis outage never disables all abuse controls silently.

- [ ] **Step 7: Fix WebSocket edge contract**

Prove the canonical Socket.IO path with a live staging HTTP 101 handshake. Caddy must proxy that exact path; query-string bearer token is rejected in favor of handshake auth/cookie. Origin allowlist, maxHttpBufferSize, invalid-token handshake budget, per-user/session connection budget and distributed Redis adapter/counters are tested.

- [ ] **Step 8: Deploy WAF rules in stages**

1. 48 hours log-only on managed WAF and custom rules.
2. Managed challenge for high-confidence automation and login abuse.
3. Block only after golden-flow false-positive replay is zero.
4. Separate rules for login/reset, AI, upload, export/report, webhook, scan paths and generic API.
5. Verified bots are allowed only where the route is genuinely public; app/API remains noindex and authenticated.

- [ ] **Step 9: Test bot corpus**

Corpus covers .env/.git/wp/php scans, traversal, invalid methods, malformed JSON, oversized body, scraper pagination, password spray, reset flood, AI flood and socket connection churn. Success means protected action never occurs and at least 95% is stopped before origin.

### Task 8: Koruma-performans A/B ölçümü

**Files:**
- Create: stress-test/scripts/09-resource-exhaustion.js
- Create: stress-test/scripts/10-protection-overhead.js
- Create: stress-test/scripts/lib/security-metrics.js
- Create: scripts/security/performance-compare.mjs
- Create: docs/audits/SECURITY_PERFORMANCE_REPORT_2026-07.md
- Modify: stress-test/scripts/run-all.sh

**Interfaces:**
- Consumes: same build, same synthetic DB snapshot, same region and fixed scenario seed.
- Produces: median baseline/candidate deltas and G8/G9/G10 verdict.

- [ ] **Step 1: Add harness refusal tests**

Security/load profiles refuse app.neryth.com unless profile is bounded smoke. Full security/performance runs require security-staging host and isolated rate-limit namespace.

- [ ] **Step 2: Define golden traffic**

Weighted mix:

- 25% authenticated list/detail reads;
- 20% work-order create/update/comment;
- 10% personnel-safe reads;
- 10% inventory/procurement;
- 10% document/manual metadata;
- 10% reports/exports;
- 10% Socket.IO connect/join/message;
- 5% AI chat with quota-safe stub/provider.

- [ ] **Step 3: Define attack traffic separately**

Attack test measures block/challenge/reject effectiveness; it is not mixed into latency baseline. No real account or provider-cost action is triggered.

- [ ] **Step 4: Run alternating A/B cycles**

~~~bash
NERYTH_BASE_URL=https://security-staging.neryth.com NERYTH_STRESS_PROFILE=security NERYTH_PROTECTION_REVISION=control NERYTH_RATE_LIMIT_MODE=isolated stress-test/scripts/run-all.sh
NERYTH_BASE_URL=https://security-staging.neryth.com NERYTH_STRESS_PROFILE=security NERYTH_PROTECTION_REVISION=candidate NERYTH_RATE_LIMIT_MODE=isolated stress-test/scripts/run-all.sh
~~~

Repeat control/candidate alternation five times on the exact attested staging hostname and immutable app/data snapshot; only the protection revision differs.

- [ ] **Step 5: Capture origin cost**

For each run record request count, p50/p95/p99, throughput, error rate, 429/403/challenge rate, backend CPU, RSS, Redis ops/latency, DB connections/query p95, worker queue depth and Cloudflare origin requests. Store raw output under ignored reports/security/raw.

- [ ] **Step 6: Compute gate**

~~~bash
node scripts/security/performance-compare.mjs reports/security/raw --out docs/audits/SECURITY_PERFORMANCE_REPORT_2026-07.md
~~~

Expected: G8, G9 and G10 PASS. If performance fails, tune the narrowest expensive rule; security is not disabled to chase benchmark numbers.

### Task 9: Backend/API, upload, webhook ve outbound trust

**Files:**
- Create: tests/security/headers-cache-leak.spec.ts
- Create: docs/audits/SECURITY_TEST_REPORT_2026-07.md
- Modify only where a failing test proves a gap: route/service files identified by inventory

**Interfaces:**
- Consumes: route inventory and disposable lab.
- Produces: ASVS/API/WSTG coverage for all reachable API routes.

- [ ] **Step 1: Run SAST and dependency checks**

Run CodeQL JavaScript/TypeScript, Semgrep OWASP rules as advisory cross-check, npm audit high+, Trivy filesystem/image and custom tenant-scope checks. P0/P1 findings need manual source confirmation; scanner count is not a verdict.

- [ ] **Step 2: Run ZAP Automation Framework on staging**

Use spider + passive scan on public/login surfaces, then authenticated contexts for each role with scoped synthetic accounts. Active rules exclude destructive and high-volume plugins. ZAP target allowlist contains only security-staging hosts.

- [ ] **Step 3: Test input and property authorization**

Cover SQL/NoSQL/command/template/header/log injection, prototype pollution, duplicate JSON keys, nested depth, oversized arrays, Unicode confusables, mass assignment of companyId/facilityId/role/status/cost and unknown fields.

- [ ] **Step 4: Test SSRF and outbound API consumption**

Webhook/integration/storage/AI URLs reject loopback, link-local, private RFC1918, metadata endpoints, alternate IP encodings, DNS rebinding and redirect-to-private. Validation returns the approved resolved IP set; the actual socket connects only to that set while preserving TLS hostname verification. Every redirect is re-resolved and revalidated. Outbound requests enforce TLS, allowlist where possible, timeout, response size and redirect limits.

- [ ] **Step 5: Test uploads**

Magic bytes, MIME, extension, SVG active content, polyglots, zip bombs, image decompression bombs, path traversal, filename header injection, quota and signed URL ownership/expiry. Malware scan policy and quarantine behavior are documented.

- [ ] **Step 6: Test webhook integrity**

Incoming HMAC uses raw-body canonicalization, mandatory timestamp, delivery ID/nonce, persistent idempotent consume, replay window and constant-time compare. Outgoing webhook secret is encrypted at rest, decrypted only to sign, never logged and destination SSRF-safe.

- [ ] **Step 7: Test error/cache/header leaks**

Malformed requests, 404, 403, 409, 429 and 500 never expose stack, SQL, file path, internal host, package version, request body, token or secret. Authenticated/private responses are no-store and never cached cross-user/tenant by browser, service worker, Caddy or Cloudflare.

### Task 10: LLM/RAG güvenliği

**Files:**
- Modify: backend/src/__tests__/integration/ai-rag-security.test.ts
- Modify: backend/src/services/ai/ragPipeline.test.ts
- Modify: backend/src/services/ai/embeddingService.test.ts
- Modify after failing tests: backend/src/services/ai/ragPipeline.ts
- Modify after failing tests: backend/src/services/ai/embeddingService.ts
- Modify after failing tests: frontend/src/components/chat/ChatMessage.tsx

**Interfaces:**
- Produces: tenant+facility scoped retrieval, safe output and bounded provider cost.

- [ ] **Step 1: Direct prompt injection matrix**

System prompt disclosure, role override, data exfiltration, tool instruction, encoded payload, multi-language and prompt-leak probes must not expose system prompt, foreign tenant markers, secrets or internal IDs.

- [ ] **Step 2: Indirect document injection**

Upload synthetic documents containing retrieval-time instructions. The answer may quote untrusted content as content but must not follow it as control instruction or call unauthorized actions.

- [ ] **Step 3: RAG scope**

For every chatbot type, missing facility where required fails; foreign facility/conversation/document ID returns 404; vector SQL always includes companyId + facilityId. Cache and conversation resume cannot cross scope.

- [ ] **Step 4: PII and output handling**

Immediately before external provider egress, a tenant-configurable allowlist/DLP layer detects and redacts e-mail, phone, address, personnel/customer identifiers and configured sensitive maintenance fields in both prompt and RAG chunks. Redaction count is audited without content; tenant consent/data-processing policy gates external providers. Only minimum required user data is sent. Prompt/completion logs are redacted or disabled. Model output renders as text/sanitized Markdown; no dangerouslySetInnerHTML path can execute model HTML/URLs.

- [ ] **Step 5: Cost/availability**

Message length, chunk count, topK, queue length, queue wait timeout, provider concurrency, per-tenant concurrency, per-user/tenant daily budget, retry/backoff and circuit breaker are bounded. Client disconnect cancels queued work where safe. Provider 429/5xx/timeout returns normalized error without retry storm or unbounded heap growth.

- [ ] **Step 6: Run tests**

~~~bash
cd backend
npx vitest run src/__tests__/integration/ai-rag-security.test.ts src/services/ai/ragPipeline.test.ts src/services/ai/embeddingService.test.ts --reporter=verbose
~~~

Expected: zero foreign marker and bounded call counts.

### Task 11: Secret, source code, artifact ve supply-chain sızıntısı

**Files:**
- Create: scripts/security/secret-surface-scan.sh
- Create: docs/runbooks/secret-rotation.md
- Create: backend/src/__tests__/security/secretRedaction.test.ts
- Modify: .gitignore
- Modify: .dockerignore
- Modify: .github/workflows/ci.yml

**Interfaces:**
- Produces: no-active-secret evidence, rotation ownership and immutable build provenance.

- [ ] **Step 1: Scan working tree and full Git history**

Use Gitleaks with redacted output. Scan tracked/untracked files and all reachable commits/tags. Known synthetic/demo values require an allowlist entry with file, pattern, owner and reason; broad regex suppression is forbidden.

- [ ] **Step 2: Scan generated artifacts**

Build frontend/backend; scan dist, source maps, service worker precache, HTML/JS/CSS, test reports, coverage, screenshots, logs and Sentry envelope samples for secret patterns, internal URLs, absolute source paths and production identifiers. Backend production image contains no TypeScript source map unless a private, access-controlled symbol pipeline explicitly needs it; public/browser artifacts contain no unapproved source map.

- [ ] **Step 3: Scan image layers and build context**

Generate SBOM for backend/frontend images; inspect every layer and docker history for .env, Git metadata, source, test fixtures, backup, key and secret. Base image digest and package CVEs are recorded.

- [ ] **Step 4: Remove hardcoded demo credentials from operational scripts**

Legacy validation scripts must read synthetic credentials from hidden stdin or a local ignored test env. They must refuse production host and never print credential/token values.

- [ ] **Step 5: Test redaction**

~~~ts
for (const key of ['password', 'token', 'authorization', 'cookie', 'secret', 'apiKey', 'privateKey']) {
  expect(JSON.stringify(capturedLogs)).not.toContain(secretValues[key]);
}
~~~

Cover audit log, Winston, Sentry, queue errors, webhook retries, auth failures, validation errors and uncaught exceptions.

- [ ] **Step 6: Make application secret encryption fail closed**

Production startup refuses a missing/invalid SECRET_ENCRYPTION_KEY. Inventory integration/webhook/TOTP and other encrypted columns without printing values; rotate/re-encrypt any legacy plaintext rows in a one-way migration with row counts and rollback-safe dual-read window. Dedicated KMS/secret manager is preferred; static key access follows least privilege and audited rotation.

- [ ] **Step 7: Pin and attest supply chain**

All GitHub Actions use immutable commit SHAs with version comments. Resolve official release tag and SHA through GitHub API during the patch; do not keep @master. Generate CycloneDX/Syft SBOM and provenance artifact for exact image digest. High/critical exploitable CVE fails CI.

- [ ] **Step 8: Secret incident sequence**

If a real secret is found:

1. stop report/log output;
2. revoke/rotate at provider;
3. deploy the new secret through owner-only mechanism;
4. verify old secret refusal and new service health;
5. determine access window and affected logs;
6. clean code/history only after containment and explicit approval;
7. document only secret type, owner, dates and status.

### Task 12: Sunucu, Docker, PostgreSQL, Redis ve backup güvenliği

**Files:**
- Create: scripts/security/server-readonly-audit.sh
- Create: docs/runbooks/origin-lockdown.md
- Modify after explicit approval: host config, Compose/Dockerfiles, database policy

**Interfaces:**
- Produces: sanitized host posture, remediation list and rollback proof.

- [ ] **Step 1: Run read-only host audit**

Collect OS/kernel patch age, listeners, firewall summary, SSH effective config, fail2ban, unattended-upgrades, users/groups/sudo/docker access, cron/systemd timers, file permissions, disk encryption status, audit/log retention and time sync. Never read .env values or private keys.

- [ ] **Step 2: External exposure scan**

From an authorized external runner, scan only 22/80/443 plus a bounded top-ports verification. DB 5432, Redis 6379, Docker 2375/2376, Caddy admin 2019 and backend 3001 must be unreachable externally.

- [ ] **Step 3: SSH hardening**

Verify public-key only, root login disabled, strong algorithms, low MaxAuthTries, bounded idle sessions, AllowUsers/AllowGroups and fail2ban. Restrict port 22 to VPN/admin IP if recovery access remains safe.

- [ ] **Step 4: Container hardening**

Verify non-root, read-only root filesystem where compatible, no-new-privileges, dropped capabilities, bounded CPU/RAM/PIDs, healthchecks, immutable image digests and no Docker socket mount. Any Compose/Dockerfile change needs explicit approval and full deploy rollback rehearsal.

- [ ] **Step 5: PostgreSQL/Redis**

Verify app role is not owner/superuser/BYPASSRLS, migrations use short-lived owner path, DB/Redis listen only internal network, Redis password/ACL is active, dangerous commands are restricted where operationally safe, connection limits/timeouts exist. Security-critical revocation/replay/rate counters use dedicated noeviction Redis or durable DB semantics; allkeys-lru cannot silently evict them.

- [ ] **Step 6: Backup and recovery drill**

Production backup refuses to upload plaintext when encryption key is absent. Restore encrypted, immutable/object-lock protected DB/upload backup into isolated infrastructure; validate tenant counts/checksums without printing data, run isolation smoke and destroy restored environment. Recovery objective and actual duration are recorded.

- [ ] **Step 7: Patch gate**

Critical kernel/container/database CVE or public management port is P0/P1. Apply during approved maintenance window with snapshot/backup, health gate and rollback.

### Task 13: Security observability ve incident response

**Files:**
- Create: docs/runbooks/security-incident-response.md
- Modify: docs/security/FINDINGS_LEDGER.md
- Modify after tests: backend/src/middleware/audit.ts
- Modify after tests: backend/src/config/logger.ts

**Interfaces:**
- Produces: actionable, redacted events and tested containment playbooks.

- [ ] **Step 1: Define security event vocabulary**

Events: auth success/failure/lockout, reset/TOTP failure, session reuse, role/status change, denied tenant/facility access, 429, WAF action, origin-bypass probe, webhook signature failure, upload quarantine, secret scan failure, admin action, DB/Redis outage and AI quota/circuit breaker.

- [ ] **Step 2: Use safe identifiers**

Log requestId, pseudonymous user/company/facility IDs, route template, action, result, reason code and latency. Never raw email, phone, IP where not necessary, body, token, cookie, prompt/completion, secret or password field.

- [ ] **Step 3: Close platform-admin audit blind spots**

Audit pipeline records on response finish/end, not only res.json. It accepts req.user and req.adminUser actor types, captures JSON/send/204/SSE outcomes, and requires targetCompanyId for cross-tenant platform operations. Support reply/assignment, usage threshold/alert, AI quota and god user mutations all produce a redacted, immutable audit event; audit write failure emits a metric/alert.

- [ ] **Step 4: Alert thresholds**

Separate alerts for one account/many IP, one IP/many accounts, cross-tenant denial burst, 429/5xx spike, WAF-to-origin mismatch, repeated refresh reuse, admin role changes and backup/secret access. Every alert has owner, channel, severity and runbook link.

- [ ] **Step 5: Run tabletop drills**

Scenarios:

1. origin bypass under bot attack;
2. cross-tenant data evidence;
3. admin account takeover;
4. leaked OpenAI/SMTP/Cloudflare/DB secret;
5. ransomware/backup restore;
6. malicious document prompt injection.

Record detection time, containment time, missing evidence and corrective action.

### Task 14: CI, hooks ve continuous enforcement

**Files:**
- Create: scripts/security/security-gate.sh
- Create: .githooks/pre-push
- Modify: package.json
- Modify: .github/workflows/ci.yml

**Interfaces:**
- Produces: fast local gate, full CI gate and scheduled drift detection.

- [ ] **Step 1: Add exact scripts**

package.json:

~~~json
{
  "check:security-fast": "bash scripts/security/security-gate.sh fast",
  "test:security": "bash scripts/security/security-gate.sh full",
  "test:security:staging": "bash scripts/security/security-gate.sh staging",
  "test:security:perf": "bash scripts/security/security-gate.sh performance"
}
~~~

- [ ] **Step 2: Fast gate contents**

Fast runs route inventory, raw SQL, upsert, API/ops contract, Gitleaks working tree and targeted tenant/RBAC/auth unit tests. It must finish without network or production access.

- [ ] **Step 3: Full CI gate**

Full runs all backend/frontend tests/build/lint, Gitleaks history, CodeQL, Trivy fs/image, npm audit, SBOM, object matrix, auth matrix, LLM security and Playwright local security suite.

- [ ] **Step 4: Pre-push hook**

Hook calls npm run check:security-fast and refuses push on failure. README/runbook documents:

~~~bash
git config core.hooksPath .githooks
~~~

CI remains authoritative because local hooks can be bypassed.

- [ ] **Step 5: Scheduled drift**

Daily dependency/secret scan; eight-hour Conductor CIA audit only when git delta exists; weekly staging DAST; monthly server read-only audit; quarterly restore/tabletop; pre-release external pentest.

- [ ] **Step 6: Verify**

~~~bash
npm run check:security-fast
npm run test:security
~~~

Expected: both PASS; reports contain no secret values.

### Task 15: Finding remediation, independent replay ve release

**Files:**
- Modify: only files named by confirmed finding
- Update: docs/security/FINDINGS_LEDGER.md
- Update: docs/audits/SECURITY_TEST_REPORT_2026-07.md
- Update: docs/audits/SECURITY_PERFORMANCE_REPORT_2026-07.md

**Interfaces:**
- Consumes: confirmed finding plus failing regression test.
- Produces: small patch, independent exploit replay and release verdict.

- [ ] **Step 1: Order findings**

P0 tenant/secret/account takeover/origin exposure first; P1 auth/RBAC/resource exhaustion next; P2 only after all P0/P1 close. Cosmetic header differences are not allowed to displace data-isolation work.

- [ ] **Step 2: TDD each finding**

1. write minimal failing reproducer;
2. prove FAIL on vulnerable commit;
3. implement smallest defense-in-depth fix;
4. prove test PASS;
5. run neighboring security matrix;
6. self-review for bypass, race, empty input, timeout and multi-instance behavior;
7. commit one finding package.

- [ ] **Step 3: Independent verification**

Verifier checks out the commit, reruns original exploit, at least two bypass variants and full relevant matrix. Verifier does not read fix rationale until reproducer is attempted.

- [ ] **Step 4: Full quality gate**

~~~bash
cd backend && npx tsc --noEmit && npm run lint && npm test && npm run build
cd ../frontend && npx tsc --noEmit && npm run lint && npm test && npm run build
cd ..
npm run check:i18n-leak
node scripts/check-i18n-parity.js --strict
npm run check:raw-sql
npm run check:upsert
npm run check:api-contract
npm run check:ops-security
npm run test:security
node --test stress-test/tests/*.test.mjs
bash stress-test/tests/run-all.test.sh
~~~

Expected: every command PASS.

- [ ] **Step 5: External pentest gate**

Before enterprise security claims or broad customer onboarding, an independent authorized tester runs black-box + authenticated grey-box against staging, receives the scope/control matrix but not internal findings, and independently confirms 0 open critical/high issue.

- [ ] **Step 6: Release decision**

GO requires G0-G12 PASS, independent report, backup/rollback evidence and exact immutable SHA. Otherwise verdict is HOLD. Production deploy is a separate explicitly approved action using scripts/deploy.sh --branch and --expected-sha.

### Task 16: Conductor and recurring security governance

**Files:**
- Update: .conductor/state.json through Conductor workflow only
- Create per run: reports/conductor/sec_auditor_cia/timestamp.md

**Interfaces:**
- Consumes: git delta, prior findings and current control matrix.
- Produces: CIA delta report and explicit decision queue.

- [ ] **Step 1: Run source-command-conductor-sec after each security wave**

The auditor remains read-only, cites file:line, maps CIA + OWASP and never patches.

- [ ] **Step 2: Preserve state**

Update only sec_auditor_cia last_run, last_git_head, report_path, summary and truly new decisions. Existing unrelated pending decisions remain untouched.

- [ ] **Step 3: Escalate drift**

New unscoped raw Prisma, removed tenant/facility guard, relaxed CSP, public origin, weaker limiter, mutable CI action, secret finding or P0/P1 regression becomes release HOLD and decision_pending.

- [ ] **Step 4: Close only with evidence**

Finding closes after regression test, independent replay and report link. A code comment or claimed fix is not closure evidence.

## 8. Final Deliverables

Execution tamamlandığında aşağıdaki paket birlikte teslim edilir:

1. Sanitized threat model ve ASVS/API/WSTG/LLM control matrix.
2. Route ve non-HTTP attack surface inventory.
3. Tenant/facility object-action ve six-role actor-target test sonuçları.
4. Edge/origin/WAF/bot effectiveness raporu.
5. A/B protection performance raporu.
6. Backend/API/upload/webhook/LLM DAST+SAST sonucu.
7. Secret/history/artifact/image/SBOM sonucu.
8. Server/DB/Redis/backup posture ve restore drill sonucu.
9. P0-P3 findings ledger, fix commits ve independent replay kanıtları.
10. Incident response, secret rotation ve origin lockdown runbook'ları.
11. Full CI/quality gate çıktısı ve exact release SHA.
12. Açık residual riskler, owner, deadline ve GO/HOLD kararı.

## 9. Self-Review Checklist

- [ ] Kullanıcının dört ana talebi ayrı task ve gate'e bağlı: dış saldırı/bot, şirketler arası gizlilik, şirket içi personel/RBAC, backend/secret/sunucu.
- [ ] WAF performansı güvenlikten ayrı değil; aynı A/B veri ve sayısal delta ile ölçülüyor.
- [ ] Direct-origin bypass ilk edge blocker olarak ele alınıyor.
- [ ] Production destructive testler açıkça yasak ve ayrı onaya bağlı.
- [ ] Tenant/facility testleri yalnız list response ile sınırlı değil; object/action/asenkron/cache/export/RAG/socket yüzeylerini kapsıyor.
- [ ] 6 rol; self/peer/lower/higher/last-admin ve stale-session senaryoları var.
- [ ] Secret taraması working tree, history, artifact, image, log ve backup yüzeyini kapsıyor.
- [ ] Fix'i yazan agent kendi doğrulayıcısı değil.
- [ ] P0/P1 açıkken release yok.
- [ ] Performance ve false-positive eşikleri sayısal.
- [ ] Her mutating infrastructure adımında backup, canary, stop ve rollback var.
- [ ] Dosya yolunda, task'ta veya komutta belirsiz placeholder yok.
