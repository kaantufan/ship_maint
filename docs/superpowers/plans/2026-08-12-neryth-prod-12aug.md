# Neryth_prod_12Aug Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task with review checkpoints.

**Goal:** Neryth'in mevcut web/backend ürününü ve ayrı mobil geliştirme hattını; güvenli kimlik yaşam döngüsü, platform yönetimi, e-posta, marka/özel alan adı, AI/RAG, System KB, entegrasyonlar, erişilebilirlik ve gerçek native offline saha operasyonları açısından production onay paketine hazır hale getirmek.

**Architecture:** Web/backend değişiklikleri exact-SHA tabanlı izole bir ürün worktree'sinde yürütülür. Mevcut mobil branch silinmez veya topluca merge edilmez; önce güvenlik blocker'ı kapatılır, sonra shared contract, backend protocol ve native client dilimleri bağımlılık sırasıyla ayrı entegrasyon branch'ine alınır. Tam offline mutation yalnız native mobilde desteklenir; web PWA güvenli shell/read snapshot ve yerel taslak sunar. Her faz fail-closed test, kanıt dosyası ve insan checkpoint'i üretir. Planın varsayılan terminal durumu `READY_FOR_APPROVAL`dır; açık insan onayı olmadan production deploy, DNS, provider, mağaza veya gerçek kullanıcı mutasyonu yapılmaz.

**Tech Stack:** Node.js 22.13+, TypeScript 5.9, Express, Prisma/PostgreSQL 16 + pgvector, Redis/BullMQ/pg-boss, React 18 + Vite 7, Vitest, Playwright, k6, Expo 57 + React Native 0.86, SQLCipher/Expo SQLite, Maestro, Docker Compose, Caddy, Cloudflare, SendGrid, Sentry, OpenAI.

## Global Constraints

1. Bütün konuşma, rapor ve checkpoint'ler Türkçe; kod, test, commit ve teknik identifier'lar İngilizce olacaktır.
2. Aşağıdaki özellikler bu planın kesin olarak dışındadır ve yalnız mevcut davranışın bozulmaması için regresyon testi görebilir:
   - otomatik ödeme ve otomatik faturalandırma,
   - paywall veya ödeme tabanlı plan enforcement,
   - WhatsApp Business,
   - sensör/edge cihaz yönetimi,
   - harici telemetri entegrasyonu,
   - telemetri işleme,
   - OCR veya sayaç/gösterge fotoğrafından otomatik değer çıkarma.
3. `server_switch` çalışma ağacı ve `/Users/kaantufan/Desktop/neryth-mobile-v1` içindeki kullanıcı değişiklikleri korunacaktır. `git reset --hard`, `git clean`, force-push, geniş dosya kopyalama veya kullanıcıya ait untracked dosya silme yasaktır.
4. `god-dashboard/` platform kontrol düzlemidir; tenant uygulamasına bağlanmaz. Bu dizindeki değişiklikler kendi `CLAUDE.md` sözleşmesi ve ayrı PR/onayla yürütülür.
5. Tenant sorguları tenant-scoped Prisma, facility sorguları company + accessible facility predicate, RBAC deny-by-default kullanır.
6. Hassas token, parola, e-posta doğrulama bağlantısı, passkey assertion, API key, provider key veya PII log/artifact/argv içine yazılmaz.
7. Her schema değişikliği mevcut baseline üstüne yeni migration olarak eklenir; baseline migration değiştirilmez.
8. Her görev önce kırmızı test, sonra minimum implementasyon, sonra ilgili focused test, typecheck/lint ve diff kontrolüyle tamamlanır.
9. Her faz sonunda `docs/reports/neryth-prod-12aug/phase-XX-*.md` altında exact SHA, komut, exit code, test sayısı, skip nedeni ve açık riskler kaydedilir.
10. Static harness, mock test, exit 0 veya build tek başına canlı davranış kanıtı sayılmaz. PostgreSQL, tarayıcı, emulator/device ve provider akışları gereken yerde ayrı kanıtlanır.
11. Production sunucu, Cloudflare DNS, SendGrid canlı ayarları, Sentry ayarları, App Store/Play Console ve gerçek kullanıcı verisi yalnız ayrıca yazılı onay verilen görevde değiştirilebilir.
12. Son onay paketi kabul edilmeden `scripts/deploy.sh`, Cloudflare DNS mutation, write-enable, store submit veya provider publish çalıştırılmaz.

---

## 1. Kapsam, Mevcut Durum ve Başarı Tanımı

### 1.1 Uygulanacak ürün dilimleri

| Dilim | Mevcut gerçeklik | Bu planın sonucu |
|---|---|---|
| Tenant login | Shared host organization code istiyor | E-posta + parola sonrası, yalnız doğrulanmış kullanıcıya güvenli workspace seçimi |
| Tenant auth yaşam döngüsü | Kod ve testler var; birleşik canlı kanıt eksik | Kayıt, davet, doğrulama, login, reset, değişiklik, personel oluşturma için tam matris |
| Platform admin | Ayrı control plane doğru; passkey sonrası sessiz login döngüsü raporlandı | Hata görünür, session bootstrap atomik, passkey ve fallback güvenli |
| E-posta | SendGrid/outbox/monitor mevcut | Her auth/personel akışı için exact-row dispatch, feedback ve teslim kanıtı |
| Branding | Kimlik assetleri var; flag'ler production örneğinde kapalı | Staging'de güvenli logo/title/theme preview ve regresyon kanıtı |
| Custom domains | Backend yüzeyi var; feature kapalı | Sahiplik, TLS, uniqueness ve rollback kanıtlı staging özelliği |
| AI/RAG | OpenAI ve RAG kodu var; kalite kanıtı eşik altında/koşullu | Ölçümlü retrieval, abstention, citation, feedback ve enable gate |
| System KB | Plan/doküman var; runtime model ve ingestion eksik | Versioned KB ingestion, tenant-independent system knowledge ve kaynak gösterimi |
| Copilot | Temel AI yüzeyleri var; ileri iş bağlamı eksik | Work-order bağlamı, açık kaynak/provenance, güvenli aksiyon önerileri, voice-to-text input |
| Predictive | Heuristik ve veri-yeterlilik yüzeyleri var | Açıklanabilir heuristic score, prerequisite ve doğruluk sınırı; ML iddiası yok |
| API/webhook/Zapier | API ve webhook backend'i var; marketplace/live kanıtı eksik | Sandbox E2E, replay/SSRF/rate limit kanıtı ve ayrı beta yayın paketi |
| Arabic/RTL/a11y | Arapça locale mevcut; picker/RTL kapalı | Core akışlarda RTL, keyboard, screen-reader ve 11 locale parity |
| Web offline | API mutations bilinçli `ONLINE_REQUIRED`; API cache NetworkOnly | Güvenli app shell + snapshot + taslak; mutation için açık mobile yönlendirmesi |
| Native mobile | Ayrı branch'te kapsamlı auth/offline/sync/evidence kodu var; release blocker açık | Güvenli branch entegrasyonu, real Postgres + emulator/device kanıtı, signed build adayı |
| Core CMMS zincirleri | Modüller mevcut; modüller arası gerçek lifecycle kanıtı parçalı | WO, PM, checklist, time entry, QR, inventory ve procurement için birleşik acceptance |
| Compliance/document | Sertifika, survey, compliance ve manual yüzeyleri mevcut | Expiry/finding/evidence/source ilişkileri gerçek PostgreSQL + browser ile kanıtlı |
| Vardiya ve iş devri | Runtime modülü yok; backlog ihtiyacı | Facility-scoped vardiya, devir notu ve açık iş özeti; konum/telemetri takibi yok |
| Bildirim/rapor/export | Yüzeyler mevcut; multi-channel/realtime/export davranışı birleşik kanıtsız | Yetki kontrollü notification, realtime invalidation ve güvenli export acceptance |

### 1.2 Gözlenen başlangıç baseline'ı

Bu değerler plan yazım anındaki gözlemdir; implementasyon session'ı işe başlamadan tekrar okuyup rapora bağlayacaktır.

- Web/server-switch çalışma ağacı: `/Users/kaantufan/Desktop/neryth`
- Branch: `server_switch`
- Gözlenen SHA: `a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054`
- Mevcut çalışma ağacı dirty; kullanıcı dosyaları korunacaktır.
- Mobil çalışma ağacı: `/Users/kaantufan/Desktop/neryth-mobile-v1`
- Mobil branch: `codex/mobile-app-v1`
- Gözlenen mobil SHA: `f0c52956038410dc9b7d45fbf89f680a74ccb1d4`
- Mobil branch gözlem anında server hattına göre 119 commit ileride, 46 commit geridedir; toplu merge yapılmayacaktır.
- Mobilde değiştirilmiş `scripts/mobile-e2e/android-build-control.mjs`, `scripts/mobile-e2e/android-debug-scan.mjs` ve untracked `scripts/mobile-e2e/android-build-control 2.mjs` vardır; hash alınmadan dokunulmaz.
- Native Android scanner'da güvenilir `fstat` doğrulaması tamamlanmamıştır; release blocker olarak kalır.

### 1.3 Ürün seviyesi Definition of Done

Bir özellik `DONE` sayılabilmesi için aşağıdaki altı kanıtın tamamı gerekir:

1. **Contract:** API/schema/event/state-machine sözleşmesi yazılı ve versioned.
2. **Security:** tenant/facility/RBAC, enumeration, replay, race, secret ve failure-mode testleri geçiyor.
3. **Behavior:** gerçek PostgreSQL veya gerçek browser/emulator/device üzerinde pozitif ve negatif akış geçiyor.
4. **Operations:** timeout, retry, idempotency, observability, recovery ve rollback tanımlı.
5. **UX:** loading, empty, offline, error, retry, success, keyboard, mobile ve i18n durumları doğrulanmış.
6. **Evidence:** exact SHA'ya bağlı, PII/secret içermeyen rapor ve artifact üretilmiş.

`PARTIAL`, `MOCK_ONLY`, `STATIC_ONLY`, `BLOCKED_EXTERNAL` ve `READY_FOR_APPROVAL` durumları `DONE` yerine kullanılır; kanıt yoksa iyimser etiket verilmez.

---

## 2. Branch, Worktree ve Commit Stratejisi

### Task 1: Başlangıç envanterini immutable kanıta bağla

**Files:**
- Create: `docs/reports/neryth-prod-12aug/phase-00-baseline.md`
- Create: `docs/reports/neryth-prod-12aug/baseline-files.sha256`
- Create: `docs/reports/neryth-prod-12aug/mobile-baseline-files.sha256`

**Steps:**

1. İki çalışma ağacında branch, HEAD, status, upstream, merge-base, ahead/behind ve son 30 commit'i salt-okunur kaydet.
2. Dirty ve untracked dosyaların yalnız yol, mode, byte ve SHA-256 değerini kaydet; içerik veya secret yazma.
3. Node/npm/Docker/Java/Xcode/Android SDK sürümlerini kaydet; eksik araçları `MISSING_TOOL` olarak raporla.
4. Kök `.env*`, SSH config, Keychain/GPG ve provider secret içeriklerini asla artifact'e alma.
5. Baseline raporu kendi hash manifestine dahil etme; manifest yalnız kullanıcı dosyaları ve kaynak snapshot'ını kapsasın.

**Verify:**

```bash
git status --short
git rev-parse HEAD
git -C /Users/kaantufan/Desktop/neryth-mobile-v1 status --short
git -C /Users/kaantufan/Desktop/neryth-mobile-v1 rev-parse HEAD
shasum -a 256 docs/reports/neryth-prod-12aug/phase-00-baseline.md
```

**Expected:** İki dirty liste de raporda birebir görünür; hiçbir dosya değişmemiş, stage edilmemiş veya silinmemiştir.

**Checkpoint:** Kullanıcı baseline ve kapsamı onaylamadan branch/worktree oluşturma.

### Task 2: İzole ürün ve mobil entegrasyon hatlarını oluştur

**Branch topology:**

```text
server_switch@approved-sha
  └─ codex/Neryth_prod_12Aug
       └─ codex/Neryth_prod_12Aug-mobile-integration

codex/mobile-app-v1
  └─ codex/Neryth_prod_12Aug-mobile-client
```

**Steps:**

1. Onaylanan exact server SHA'dan `codex/Neryth_prod_12Aug` adlı izole worktree oluştur.
2. Mevcut mobil dirty çalışma ağacını taşımadan `codex/mobile-app-v1` üzerinde Task 22'ye kadar yalnız audit/fix yap.
3. Mobil branch push edilmişse history rewrite yapma; merge commit veya seçili commit cherry-pick kullan.
4. `codex/Neryth_prod_12Aug-mobile-integration` branch'ini ürün branch'inden oluştur; mobile backend/shared contract commitlerini burada taşı.
5. `codex/Neryth_prod_12Aug-mobile-client` branch'ini mobil branch'ten ancak scanner blocker'ı temiz committe kapandıktan sonra oluştur.

**Verify:**

```bash
git worktree list --porcelain
git branch --show-current
git status --short
git merge-base codex/Neryth_prod_12Aug codex/mobile-app-v1
```

**Expected:** Her worktree ayrı path ve branch kullanır; kaynak çalışma ağaçlarının dirty hashleri değişmez.

**Commit:** `chore(release): initialize Neryth_prod_12Aug worktree`

### Task 3: Kapsam ve claim guard'ı testle kilitle

**Files:**
- Create: `docs/specs/NERYTH_PROD_12AUG_SCOPE.md`
- Create: `scripts/check-neryth-prod-12aug-scope.cjs`
- Create: `scripts/check-neryth-prod-12aug-scope.test.cjs`
- Modify: `package.json`

**Steps:**

1. Excluded feature listesini machine-readable exact array olarak tanımla.
2. Yeni branch diff'inde WhatsApp, billing provider, invoice automation, paywall, telemetry ingest, OCR model veya edge/sensor runtime eklenmesini fail ettiren path/import/config taraması yaz.
3. Mevcut legacy dosyaları allowlist ile sakla; yeni kullanım eklenmesini base-SHA diff üzerinden reddet.
4. Pazarlama ve UI claim'lerinde `offline`, `AI`, `predictive`, `custom domain`, `mobile` ifadelerini evidence seviyesine bağlayan statik kontrol ekle.

**Verify:**

```bash
node --test scripts/check-neryth-prod-12aug-scope.test.cjs
node scripts/check-neryth-prod-12aug-scope.cjs --base <approved-base-sha>
```

**Expected:** Positive fixture geçer; her excluded feature fixture'ı ayrı nedenle fail eder.

**Commit:** `chore(scope): lock Neryth_prod_12Aug boundaries`

---

## 3. Faz A — Kimlik, Login, Passkey ve E-posta Yaşam Döngüsü

### Task 4: Organization code alanını güvenli workspace seçimine dönüştür

**Files:**
- Modify: `backend/src/routes/auth.ts`
- Create: `backend/src/services/workspaceLoginService.ts`
- Create: `backend/src/services/workspaceLoginService.test.ts`
- Modify: `backend/src/routes/auth.test.ts`
- Modify: `frontend/src/pages/Login.tsx`
- Create: `frontend/src/pages/WorkspaceSelect.tsx`
- Modify: `frontend/src/services/auth.ts`
- Modify: `frontend/src/store/authStore.ts`
- Modify: `frontend/src/App.tsx`
- Modify: all 11 locale JSON files under `frontend/src/i18n/locales/`

**Contract:**

```ts
type LoginResult =
  | { status: 'authenticated'; accessToken: string; user: SafeUser }
  | {
      status: 'workspace_selection_required';
      workspaceSelectionToken: string;
      workspaces: Array<{ opaqueId: string; displayName: string; logoUrl: string | null }>;
      expiresInSeconds: 300;
    };

type SelectWorkspaceInput = {
  workspaceSelectionToken: string;
  workspaceOpaqueId: string;
};
```

**Security rules:**

1. Shared host yalnız e-posta kabul eder; tenant subdomain login'i mevcut username/e-posta davranışını koruyabilir.
2. Workspace listesi yalnız en az bir aday kullanıcı için parola doğrulandıktan sonra döner.
3. Aynı e-posta farklı tenantlarda varsa her adayın password hash karşılaştırması bounded yapılır; erken dönüş veya tenant enumeration yoktur.
4. Token 5 dakika TTL, tek kullanım, IP/user-agent hashine aşırı güvenmeden session nonce'a bağlı ve server-side revoke edilebilir olur.
5. Workspace seçimi exact company/user binding ve active membership kontrolünü tekrarlar; token refresh/access token yerine geçmez.
6. Unknown email, wrong password, inactive membership ve invalid organization için public error aynı kalır.

**Test first:**

- tek workspace doğrudan login,
- iki workspace selection,
- aynı e-posta + farklı parola candidate'ları,
- wrong password ile workspace sızıntısı yok,
- expired/replayed/tampered token,
- inactive/deleted company ve user,
- tenant subdomain mismatch,
- rate-limit ve Turnstile davranışı,
- frontend refresh/back navigation ve accessible focus.

**Verify:**

```bash
cd backend && npx vitest run src/services/workspaceLoginService.test.ts src/routes/auth.test.ts
cd frontend && npx vitest run src/pages/Login.test.tsx src/pages/WorkspaceSelect.test.tsx
node scripts/check-i18n-parity.js --strict
npm run check:i18n-leak
```

**Expected:** Organization code shared-host UI'dan kalkar; duplicate-email login güvenli workspace seçiminde tamamlanır.

**Commit:** `feat(auth): replace organization code with workspace selection`

### Task 5: Tenant auth ve personel e-posta matrisini tek sözleşmede kapat

**Files:**
- Modify: `backend/src/routes/registration.ts`
- Modify: `backend/src/routes/auth.ts`
- Modify: `backend/src/routes/personnel.ts`
- Modify: `backend/src/services/tenantAccessService.ts`
- Modify: `backend/src/services/tenantAccessInvitationDelivery.ts`
- Modify: `backend/src/services/securityEventOutboxService.ts`
- Modify: `backend/src/services/emailDeliveryWebhook.ts`
- Create: `backend/src/__tests__/integration/auth-email-lifecycle.postgres.test.ts`
- Modify: `frontend/src/pages/Register.tsx`
- Modify: `frontend/src/pages/VerifyEmail.tsx`
- Modify: `frontend/src/pages/ForgotPassword.tsx`
- Modify: `frontend/src/pages/PasswordReset.tsx`
- Modify: `frontend/src/pages/Personnel.tsx`

**Canonical flows:**

| Flow | Required state transition | Mail evidence |
|---|---|---|
| Self registration | beta policy → company/user pending → verify → active | verification intent + accepted/delivered feedback |
| Admin invite | membership pending → invitation claimed → password set → active | exact invitation outbox row |
| Forgot password | generic public response → single current reset intent → password rotate | exact security outbox row |
| Change password | current password/passkey step-up → token family revoke | security notification |
| Change email | step-up → pending email → verify → old address notice | two exact intents |
| Create personnel | role/facility bound pending member; plaintext password yok | invite only |
| Disable/delete member | sessions/devices/tokens revoke | security notice if policy permits |

**Rules:**

1. E-posta canonicalization trim + valid Unicode/ASCII policyyle yapılır; `+tag` bölümü global olarak silinmez.
2. Tokenlar DB'de hashli, TTL'li, purpose-bound, one-use ve supersession-aware tutulur.
3. GET linki hesap mutasyonu yapmaz; kullanıcı açık POST/confirm aksiyonuyla tamamlar.
4. SMTP accepted, delivered, bounced, deferred, complained ve unknown ayrı state olarak görünür; accepted `delivered` sayılmaz.
5. Davet/reset outbox dispatch exact row ve current intent'e bağlıdır; normal queue kapalıyken geniş tenant drain yapılmaz.
6. Personel oluşturma facility assignment ve role hierarchy testleri olmadan tamamlanmaz.

**Verify:**

```bash
cd backend && npx vitest run src/__tests__/integration/auth-email-lifecycle.postgres.test.ts
cd backend && npx vitest run src/routes/registration.test.ts src/routes/auth.test.ts src/routes/personnel.test.ts
cd frontend && npx vitest run src/pages/Register.test.tsx src/pages/VerifyEmail.test.tsx src/pages/ForgotPassword.test.tsx src/pages/PasswordReset.test.tsx
```

**Expected:** Her flow'da pozitif lifecycle, replay, expiry, supersession, provider failure, cross-tenant ve role negatifleri geçer.

**Commit:** `feat(identity): complete tenant email lifecycle contracts`

### Task 6: Platform admin passkey sessiz redirect döngüsünü kökten çöz

**Files:**
- Modify: `frontend/src/pages/admin/AdminLogin.tsx`
- Modify: `frontend/src/pages/admin/AdminLayout.tsx`
- Modify: `frontend/src/services/adminApi.ts`
- Modify: `frontend/src/store/adminStore.ts`
- Modify: `frontend/src/App.tsx`
- Modify: `backend/src/routes/adminAuth.ts`
- Modify: `backend/src/services/adminSessionService.ts`
- Modify: `frontend/src/pages/admin/AdminPages.test.tsx`
- Modify: `backend/src/routes/adminAuth.test.ts`
- Modify: `backend/src/routes/adminAuth.audit.test.ts`
- Modify: `backend/src/services/adminSessionService.test.ts`
- Create: `tests/e2e/admin-passkey-session.spec.ts`

**Sequence to prove:**

```text
password/identifier
  -> passkey challenge
  -> WebAuthn assertion verify
  -> server session persisted
  -> refresh/access credential committed
  -> /api/admin/auth/me bootstrap succeeds
  -> protected route renders
```

**Steps:**

1. Önce Playwright virtual authenticator ile döngüyü reproduce et ve first failing request/status/body/cookie attributes kaydet.
2. 401 interceptor'ın challenge/bootstrap sırasında login redirect tetiklemesini ayır; auth bootstrap tamamlanana kadar tek authoritative state machine kullan.
3. Passkey success response'u session persistence başarısızsa success dönmesin.
4. Cookie domain/path/SameSite/Secure, proxy origin ve CSRF contractını exact test et.
5. Hata durumunda sessiz redirect yerine erişilebilir ve correlation ID içeren hata göster; secret/assertion gösterme.
6. Platform admin session'ı tenant JWT/store ile karışmasın; ayrı storage namespace ve logout temizliği kullan.

**Verify:**

```bash
cd frontend && npx vitest run src/pages/admin/AdminPages.test.tsx
cd frontend && npm run build
cd backend && npx vitest run src/routes/adminAuth.test.ts src/routes/adminAuth.audit.test.ts src/services/adminSessionService.test.ts
npx playwright test tests/e2e/admin-passkey-session.spec.ts --project=chromium
```

**Expected:** Başarılı passkey sonrası protected admin route açık kalır; challenge/revoked/expired/cookie failure kullanıcıya görünür hata verir; tenant session etkilenmez.

**Commit:** `fix(admin-auth): make passkey session bootstrap atomic`

### Task 7: Auth/mail staging acceptance paketi üret

**Files:**
- Create: `scripts/run-auth-mail-acceptance.sh`
- Create: `scripts/run-auth-mail-acceptance.test.cjs`
- Create: `tests/e2e/auth-mail-lifecycle.spec.ts`
- Create: `docs/reports/neryth-prod-12aug/phase-a-auth-mail.md`

**Steps:**

1. Disposable company/user/facility verisini owner credential ile oluştur; gerçek data ile karıştırma.
2. Gerçek browser üzerinden register/invite/verify/login/workspace select/forgot/reset/change/delete akışlarını çalıştır.
3. Mail provider için test inbox veya approved sandbox kullan; teslim/bounce feedback'ini webhook signature ile doğrula.
4. Her akış sonrası DB state, token revocation ve outbox cardinality'yi owner readback ile kanıtla.
5. Cleanup başarısızsa rapor kırmızı kalır; user/email/token loglanmaz.

**Verify:**

```bash
node --test scripts/run-auth-mail-acceptance.test.cjs
npx playwright test tests/e2e/auth-mail-lifecycle.spec.ts --project=chromium
```

**Expected:** Zero skip, disposable veri sonunda zero, rapor exact SHA'ya bağlı.

**Checkpoint:** Faz A review ve UX onayı olmadan Faz B feature flag'leri açılmaz.

---

## 4. Faz B — Branding ve Custom Domain

### Task 8: Branding'i çalışan, ölçülebilir ve güvenli hale getir

**Files:**
- Modify: `backend/src/routes/branding.ts`
- Modify: `frontend/src/hooks/usePublicBranding.ts`
- Modify: `frontend/src/components/settings/BrandingSettings.tsx`
- Modify: `frontend/src/pages/Login.tsx`
- Create/Modify: branding backend/frontend tests

**Steps:**

1. Logo, favicon, app title, login background ve support email için exact mime/size/dimension allowlist uygula.
2. SVG active content kabul etme; rasterize veya güvenli formatlarla sınırla.
3. Tenant branding preview ile public login cache invalidation'ını version/hash üzerinden yap.
4. Renk ayarları gerçekten tüketilmiyorsa UI'dan kaldır; çalışmayan kontrol bırakma.
5. `VITE_ENABLE_BRANDING` kapalıyken route/navigation görünmez, backend policy değişmez.

**Verify:**

```bash
cd backend && npx vitest run src/routes/branding.test.ts
cd frontend && npx vitest run src/components/settings/BrandingSettings.test.tsx src/pages/Login.test.tsx
```

**Commit:** `feat(branding): deliver safe tenant identity customization`

### Task 9: Custom domain staging zincirini fail-closed kur

**Files:**
- Modify: `backend/src/routes/admin.ts` veya mevcut TenantDomain route dosyası
- Create: `backend/src/services/customDomainService.ts`
- Create: `backend/src/services/customDomainService.test.ts`
- Modify: custom domain settings UI and tests
- Create: `scripts/verify-custom-domain-staging.sh`
- Create: `scripts/verify-custom-domain-staging.test.cjs`
- Create: `docs/runbooks/custom-domain-staging.md`

**State machine:**

```ts
type DomainStatus =
  | 'PENDING_OWNERSHIP'
  | 'OWNERSHIP_VERIFIED'
  | 'TLS_PENDING'
  | 'ACTIVE'
  | 'FAILED'
  | 'REVOKED';
```

**Rules:**

1. Domain normalized via IDNA; wildcard, public suffix, localhost/private/reserved IP ve Neryth system hostları reddedilir.
2. Ownership challenge random, TTL'li, tenant/domain bound ve replay-safe olur.
3. Global uniqueness DB constraint ile korunur; tenant resolver değişikliği ayrıca security review ister.
4. DNS/TLS provider mutasyonu staging'de bile ayrı approval alır; dry-run ve exact readback zorunludur.
5. Revocation/rollback custom hostu kapatır ama canonical Neryth tenant URL'sini çalışır bırakır.

**Verify:**

```bash
cd backend && npx vitest run src/services/customDomainService.test.ts
node --test scripts/verify-custom-domain-staging.test.cjs
```

**Expected:** duplicate/CNAME drift/ownership replay/TLS failure/rollback testleri geçer; production flag kapalı kalır.

**Commit:** `feat(domains): add staged custom-domain lifecycle`

---

## 5. Faz C — AI/RAG, System KB ve Açıklanabilir Copilot

### Task 10: AI kalite baseline ve enable kriterlerini dondur

**Files:**
- Create: `docs/specs/AI_QUALITY_GATE_12AUG.md`
- Create: `backend/src/services/ai/evaluation/qualityGate.ts`
- Create: `backend/src/services/ai/evaluation/qualityGate.test.ts`
- Extend: existing RAG evaluation scripts/reports

**Minimum thresholds:**

- tenant/facility leakage: `0`,
- unsupported factual claim rate: `0` in critical maintenance answers,
- citation source validity: `100%`,
- answerable top-5 evidence recall: `>= 0.85`,
- citation precision: `>= 0.85`,
- unanswerable abstention recall: `>= 0.95`,
- p95 response target: documented separately for cached/uncached calls,
- provider/rate-limit/down state: deterministic fallback.

Thresholds geçmeden grounded manual/maintenance chat production'da enable edilmez.

**Verify:**

```bash
cd backend && npx vitest run src/services/ai/evaluation/qualityGate.test.ts
npm run test:ai-rag-release-gate --prefix backend
```

**Commit:** `test(ai): establish measurable RAG release gate`

### Task 11: System KB veri modeli ve versioned ingestion ekle

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/<timestamp>_system_kb/migration.sql`
- Create: `backend/src/services/ai/systemKbIngestionService.ts`
- Create: `backend/src/services/ai/systemKbRetrievalService.ts`
- Create: corresponding tests
- Create: `backend/src/scripts/ingestSystemKnowledge.ts`
- Use source: `docs/plans/NERYTH_SYSTEM_KB_TR.md` and approved localized sources

**Schema shape:**

```ts
type SystemKbDocument = {
  slug: string;
  language: string;
  version: string;
  sourceSha256: string;
  publishedAt: Date;
  status: 'DRAFT' | 'ACTIVE' | 'RETIRED';
};

type SystemKbChunk = {
  documentId: string;
  ordinal: number;
  content: string;
  embeddingModel: string;
  embeddingDimensions: 1536;
  contentSha256: string;
};
```

**Rules:**

1. System KB tenant verisi değildir; ancak retrieval tenant manual'larıyla birleşirken source type ve precedence açık kalır.
2. Ingestion idempotent, source hash/version bound ve partial failure'da eski active versionı korur.
3. Markdown heading/source anchors korunur; chunk citation exact belge/heading verir.
4. Arbitrary URL fetch, remote include veya prompt talimatı ingestion sırasında çalıştırılmaz.

**Verify:**

```bash
cd backend && npx prisma validate
cd backend && npx vitest run src/services/ai/systemKbIngestionService.test.ts src/services/ai/systemKbRetrievalService.test.ts
```

**Commit:** `feat(ai): add versioned system knowledge base`

### Task 12: Retrieval, citation, feedback ve abstention zincirini tamamla

**Files:**
- Modify: `backend/src/services/chatService.ts`
- Modify: existing vector search/document retrieval services
- Modify: `backend/src/routes/ai.ts`
- Modify: chat frontend components and hooks
- Create: AI feedback integration tests

**Retrieval precedence:**

```text
authorized facility manual/document
  -> authorized company knowledge
  -> active System KB for user language
  -> explicit abstention
```

**Rules:**

1. Her tenant/facility vector query companyId + facilityId filtreli olur.
2. System KB sonucu tenant documentmış gibi gösterilmez; `sourceType`, version ve title görünür.
3. Answer text kaynak dışına taşıyorsa cevap verilmez veya belirsizlik açıkça söylenir.
4. Feedback prompt veya document içeriğini loglamadan trace/retrieval versiona bağlanır.
5. Prompt injection fixture'ları, poisoned metadata ve cross-facility chunk testleri zorunludur.

**Verify:**

```bash
cd backend && npx vitest run src/services/ai --reporter=verbose
cd frontend && npx vitest run src/components/chat
```

**Commit:** `feat(ai): ground copilot answers in authorized sources`

### Task 13: Work-order copilot ve voice-to-text input ekle

**Files:**
- Modify: work-order detail frontend components
- Create: `frontend/src/components/chat/WorkOrderCopilotPanel.tsx`
- Create: `frontend/src/hooks/useSpeechInput.ts`
- Modify: `backend/src/routes/ai.ts`
- Create: `backend/src/services/ai/workOrderCopilotContext.ts`
- Add tests and all-locale strings

**Allowed capabilities:**

- work-order özetleme,
- checklist/manual kaynak önerme,
- eksik veri/prerequisite gösterme,
- kullanıcı onayına sunulan açıklama/taslak,
- browser/native speech-to-text ile yalnız metin girişi.

**Forbidden capabilities:**

- otomatik work-order oluşturma veya durum değiştirme,
- kullanıcı onayı olmadan mutation,
- fotoğraftan sayaç/OCR/telemetri çıkarma,
- source göstermeden bakım talimatı,
- sektör/class onayı iddiası.

**Verify:**

```bash
cd backend && npx vitest run src/services/ai/workOrderCopilotContext.test.ts
cd frontend && npx vitest run src/components/chat/WorkOrderCopilotPanel.test.tsx src/hooks/useSpeechInput.test.ts
node scripts/check-i18n-parity.js --strict
```

**Commit:** `feat(copilot): add grounded work-order assistance`

### Task 14: Predictive yüzeyini açıklanabilir heuristic olarak doğrula

**Files:**
- Modify: prediction services/routes currently used by dashboard
- Modify: `frontend/src/components/PredictiveWidgets.tsx`
- Create: prediction data-sufficiency tests

**Rules:**

1. Score girdileri, tarih aralığı, eksik veri ve model türü UI'da görünür.
2. Sensör veya telemetri verisi bekleyen formül eklenmez.
3. Yetersiz veri durumda skor üretilmez; prerequisite card gösterilir.
4. `AI prediction` yerine gerçek implementasyona uygun `heuristic risk indicator` dili kullanılır.

**Verify:**

```bash
cd backend && npx vitest run src/services/*prediction*.test.ts
cd frontend && npx vitest run src/components/PredictiveWidgets.test.tsx
```

**Commit:** `fix(predictions): expose data sufficiency and provenance`

**Checkpoint:** Faz C kalite eşikleri geçmezse AI code merge edilebilir ama ilgili production feature flag kapalı kalır.

---

## 6. Faz D — Offline Ürün Sözleşmesi

### Task 15: Offline destek matrisini ürün seviyesinde dondur

**Files:**
- Create: `docs/specs/OFFLINE_SUPPORT_MATRIX_12AUG.md`
- Modify: web/mobile help and System KB content
- Create: `scripts/check-offline-claims.cjs`
- Create: `scripts/check-offline-claims.test.cjs`

**Supported contract:**

| Capability | Web PWA | Native mobile |
|---|---|---|
| App shell/start | Yes | Yes |
| Last authorized read snapshot | Limited, TTL-bound | Yes, encrypted |
| Local form draft | Non-sensitive fields only | Yes, encrypted |
| Work-order/checklist mutation offline | No | Yes |
| Photo/evidence offline | No | Yes, encrypted vault |
| Conflict resolution | Display only | Full protocol |
| Background sync | No guarantee | OS-dependent bounded retry |

Web UI bu sınırı açık yazar; offline mutation butonunu çalışıyormuş gibi göstermez.

**Verify:**

```bash
node --test scripts/check-offline-claims.test.cjs
node scripts/check-offline-claims.cjs
```

**Commit:** `docs(offline): define truthful web and native support`

### Task 16: Shared mobile sync protocolünü server hattına kontrollü taşı

**Source candidates:**
- `shared/types/mobile/index.ts`
- `shared/types/mobile/signing.ts`
- `backend/src/routes/mobile.ts`
- `backend/src/services/mobileAuthService.ts`
- `backend/src/services/mobileAuthorizationService.ts`
- `backend/src/services/mobileSyncProtocol.ts`
- `backend/src/services/mobileSyncService.ts`
- `backend/src/services/mobileSyncProcessor.ts`
- `backend/src/services/mobileFieldAccessService.ts`
- `backend/src/services/mobileFieldOperationsService.ts`
- `backend/src/workers/mobileSyncWorker.ts`
- Mobile migrations `20260804231000` through `20260805120000`

**Steps:**

1. Her candidate commit için dependency, schema, auth, queue ve ops manifesti çıkar.
2. Mevcut server-switch auth/tenant/facility/security değişiklikleriyle üç-yollu contract diff yap.
3. Shared types + tests'i önce cherry-pick et; root/backend typecheck yeşil olmadan route taşıma.
4. Migrations'ı sırayla dry-run disposable PostgreSQL'e uygula; baseline üzerine idempotency ve rollback/forward-fix raporu üret.
5. Route/service/worker commitlerini bağımlılık sırasıyla taşı; conflictleri elle ve testle çöz.
6. N-1 mobile protocol negotiation ve unknown future version fail-closed davranışını koru.

**Core request contract:**

```ts
type MobileSyncMutation = {
  clientMutationId: string;
  deviceId: string;
  companyId: string;
  facilityId: string;
  principalId: string;
  authorizationVersion: number;
  entityType: 'WORK_ORDER' | 'CHECKLIST' | 'COMMENT' | 'EVIDENCE';
  operation: string;
  baseVersion: number;
  payload: unknown;
  createdAtTrusted: string;
  signature: string;
};
```

**Verify:**

```bash
npm test --prefix shared
cd backend && npx prisma validate
cd backend && npx vitest run src/routes/mobile.contract.test.ts src/services/mobileSyncProtocol.test.ts src/services/mobileSyncService.test.ts src/services/mobileSyncProcessor.test.ts
npm run check:raw-sql
npm run check:upsert
```

**Commit sequence:**

1. `feat(shared): add versioned mobile sync contracts`
2. `feat(db): add durable mobile sync schema`
3. `feat(mobile-api): add device-bound sync boundary`
4. `feat(mobile-api): add authorized field operations`

### Task 17: Attachment/evidence protocolünü restore ve logout yarışlarına karşı doğrula

**Files from mobile branch:**
- `backend/src/services/mobileAttachmentRuntime.ts`
- `backend/src/services/mobileAttachmentService.ts`
- migrations `20260805050000` through `20260805120000`
- corresponding tests

**Rules:**

1. prepare/allocate/upload/complete state machine client evidence ID ile idempotent olur.
2. Logout, user disable, facility revoke ve authz version change kalan uploadı reddeder.
3. Provider timeout veya late completion cross-principal attach yapamaz.
4. Content type, size, hash, owner, company/facility ve object key server-side doğrulanır.
5. Orphan cleanup lease/fencing ile çalışır; başka uploadı silmez.

**Verify:**

```bash
cd backend && npx vitest run src/services/mobileAttachmentRuntime.test.ts src/services/mobileAttachmentService.test.ts src/services/mobileE2eAttachmentProvider.test.ts
```

**Commit:** `feat(mobile-api): add fenced offline evidence uploads`

### Task 18: Web PWA safe-offline deneyimini tamamla

**Files:**
- Modify: `frontend/src/db/offlinePolicy.ts`
- Modify: `frontend/src/db/syncEngine.ts`
- Modify: `frontend/src/services/offlineAPI.ts`
- Modify: `frontend/vite.config.ts`
- Create: `frontend/src/db/readSnapshotStore.ts`
- Create: `frontend/src/db/localDraftStore.ts`
- Modify: `frontend/src/components/OfflineBanner.tsx`
- Add tests and all-locale strings

**Rules:**

1. `/api/**` mutation cache ve replay mekanizması eklenmez; `NetworkOnly` korunur.
2. Snapshot yalnız allowlisted, düşük hassasiyetli view-model alanları, short TTL ve active user/company/facility key ile tutulur.
3. Logout, tenant/facility switch, user disable signal ve schema version change snapshot/draftları temizler.
4. Browser draft parola, token, email verification secret, cost, private document veya evidence binary tutmaz.
5. Offline mutation denemesi `ONLINE_REQUIRED` ve mobile deep-link/QR ile anlaşılır şekilde sonuçlanır.

**Verify:**

```bash
cd frontend && npx vitest run src/db/offlinePolicy.test.ts src/db/syncEngine.test.ts src/db/readSnapshotStore.test.ts src/db/localDraftStore.test.ts
cd frontend && npm run build
```

**Commit:** `feat(pwa): add truthful safe offline snapshots and drafts`

---

## 7. Faz E — Mevcut Mobil Branch'i Kurtarma ve Devam Ettirme

### Task 19: Mobil branch dirty durumunu koru ve duplicate dosyayı sınıflandır

**Files:**
- Create: `docs/reports/neryth-prod-12aug/mobile-branch-audit.md`
- Create: `docs/reports/neryth-prod-12aug/mobile-dirty.sha256`

**Steps:**

1. Üç dirty/untracked mobil dosyanın SHA-256, mode, byte, diff stat ve origin bilgisini kaydet.
2. `android-build-control 2.mjs` dosyasını canonical dosyayla byte/diff karşılaştır; silme kararı verme.
3. Scanner değişikliklerinin persistent `fstat` problemiyle ilişkisini source→sink çıkar.
4. Mobil branch'in server hattından 119 ahead/46 behind commitlerini shared/backend/mobile/ops gruplarına ayır.
5. Aynı schema/route dosyalarına dokunan 46 server commitini conflict matrixine yaz.

**Verify:**

```bash
git -C /Users/kaantufan/Desktop/neryth-mobile-v1 status --short
git -C /Users/kaantufan/Desktop/neryth-mobile-v1 diff --check
git -C /Users/kaantufan/Desktop/neryth-mobile-v1 rev-list --left-right --count server_switch...codex/mobile-app-v1
```

**Expected:** Dosyalar aynen yerinde; audit hangi dosyanın canonical/duplicate olduğunu kanıtlıyor.

**Checkpoint:** Untracked duplicate için archive/delete kararı insandan alınır.

### Task 20: Android scanner `fstat` ve artifact lifecycle blocker'ını kapat

**Files:**
- Modify: `/Users/kaantufan/Desktop/neryth-mobile-v1/scripts/mobile-e2e/android-build-control.mjs`
- Modify: `/Users/kaantufan/Desktop/neryth-mobile-v1/scripts/mobile-e2e/android-debug-scan.mjs`
- Modify: corresponding scanner/control tests

**Required invariant:**

```text
create(O_EXCL, 0600)
  -> write all bytes
  -> fsync file
  -> fstat same open fd and verify regular/mode/nlink/size
  -> fsync parent directory
  -> atomic publish
  -> reopen/readback/hash
  -> cleanup on every error/signal
```

**Hostile cases:**

- zero-byte partial manifest,
- symlink/hardlink substitution,
- fd/path inode swap,
- short write,
- ENOSPC,
- kill between write/fsync/rename/readback,
- concurrent two scanner processes,
- stale lock and PID reuse,
- cleanup that targets only run-owned exact paths.

**Verify:**

```bash
cd /Users/kaantufan/Desktop/neryth-mobile-v1
node --test scripts/mobile-e2e/android-debug-scan.test.mjs scripts/mobile-e2e/android-runner-safety.test.mjs
node --check scripts/mobile-e2e/android-build-control.mjs
node --check scripts/mobile-e2e/android-debug-scan.mjs
git diff --check
```

**Expected:** Persistent hostile probe artifact bırakmaz; focused 11/11 benzeri önceki yeşil sonuç tek başına yeterli sayılmaz.

**Commit:** `fix(mobile): close Android evidence fstat boundary`

### Task 21: Mobil dependency ve server conflict manifesti oluştur

**Files:**
- Create: `docs/reports/neryth-prod-12aug/mobile-commit-integration-map.md`
- Create: `scripts/check-mobile-integration-map.cjs`
- Create: corresponding test

**Steps:**

1. Her mobile commit için category, dependencies, touched paths, migration, test ve security review durumunu kaydet.
2. `shared -> schema -> auth/device -> sync -> attachment -> field operations -> native runtime -> e2e/build` sırası dışında uygulamayı reddet.
3. Server-switch sonrası değişen auth/email/tenant/facility/queue/ops dosyalarıyla conflictleri exact listele.
4. Cherry-pick edilecek commitleri immutable SHA listesi; yeniden uygulanacak commitleri reason ile listele.
5. Toplu `git merge codex/mobile-app-v1` komutunu statik gate ile reddet.

**Verify:**

```bash
node --test scripts/check-mobile-integration-map.test.cjs
node scripts/check-mobile-integration-map.cjs --map docs/reports/neryth-prod-12aug/mobile-commit-integration-map.md
```

**Commit:** `chore(mobile): bind integration to reviewed commit map`

### Task 22: Native mobile client'i final backend contractına bağla

**Files:**
- Mobile source under `mobile/src/auth`, `mobile/src/runtime`, `mobile/src/sync`, `mobile/src/evidence`, `mobile/src/features/work-execution`
- Modify: `mobile/src/api/client.ts`
- Modify: `mobile/app.json`, `mobile/eas.json` only when required by verified build contract
- Add/modify mobile tests

**Capabilities to finish:**

1. device-bound login/refresh/logout and biometric unlock,
2. assigned facility/work-order read model,
3. offline work-order progress/checklist/comment/evidence mutations,
4. trusted clock and authorization version invalidation,
5. deterministic conflict UI and manual resolution,
6. encrypted evidence vault and bounded upload recovery,
7. QR scan only for signed/authorized Neryth entity identifiers,
8. push notification/deep-link authorization recheck,
9. tenant/facility/user switch cleanup,
10. Arabic RTL and all 11 locale parity.

**Verify:**

```bash
npm test --prefix mobile -- --runInBand
npm run lint --prefix mobile
npm run typecheck --prefix mobile
node mobile/scripts/verify-bundled-assets.cjs
node mobile/scripts/verify-e2e-release-boundary.cjs
```

**Commit:** `feat(mobile): align native runtime with production contracts`

### Task 23: Real PostgreSQL + emulator/device offline convergence kapısı

**Files:**
- Modify: `scripts/mobile-e2e/run-local.sh`
- Modify: Android/iOS control scripts as needed
- Modify: `mobile/e2e/maestro/*.yaml`
- Create: `docs/reports/neryth-prod-12aug/mobile-runtime-acceptance.md`

**Scenarios:**

1. login + device registration,
2. download assigned work,
3. network loss,
4. checklist/work progress/comment/photo capture,
5. process kill + relaunch,
6. reconnect + idempotent sync,
7. simultaneous device conflict,
8. facility revoke while offline,
9. logout during upload,
10. foreign tenant/facility/device signature attempts,
11. duplicate/reordered/delayed server response,
12. app upgrade with pending journal.

**Required real evidence:**

- disposable PostgreSQL rows before/after,
- Android emulator API 36,
- iOS simulator where available,
- at least one physical device for camera/QR/keychain/keystore/network transition,
- zero orphan process/temp artifact,
- secret/PII-redacted receipt hashes.

**Verify:**

```bash
./scripts/mobile-e2e/run-local.sh --platform android --mode release-candidate
./scripts/mobile-e2e/run-local.sh --platform ios --mode release-candidate
```

**Expected:** Mock-only veya simulator-only kanıt fiziksel kamera/keystore gate'ini kapatmaz; rapor bu ayrımı korur.

### Task 24: Signed mobile build ve store-readiness paketi hazırla

**Files:**
- Create: `docs/reports/neryth-prod-12aug/mobile-store-readiness.md`
- Create: `docs/reports/neryth-prod-12aug/mobile-sbom.spdx.json`
- Modify: release scan scripts/tests only if required

**Steps:**

1. Exact clean SHA ve lockfile ile reproducible Android release build üret.
2. AAB/APK permissions, network security, backup exclusion, native library ABI ve signature readback yap.
3. iOS archive entitlements, ATS, privacy manifest, keychain access group ve signing identity readback yap.
4. SBOM, dependency audit, license ve secret scan üret.
5. Store metadata/privacy disclosures/screenshots ayrı human review'e sun.
6. App Store Connect/Play Console upload veya submit yapma; açık ayrı onay bekle.

**Verify:**

```bash
node scripts/mobile-e2e/android-release-scan.mjs --artifact <signed-aab-path>
npm audit --prefix mobile --omit=dev --audit-level=high
```

**Expected:** Paket `READY_FOR_STORE_APPROVAL`; mağazaya gönderilmemiştir.

**Checkpoint:** Mobil branch ve backend entegrasyon PR'ları ayrı review edilir; biri diğerini otomatik merge etmez.

---

## 8. Faz F — API, Webhook ve Zapier Beta

### Task 25: External API ve webhook davranışını gerçek sandbox ile doğrula

**Files:**
- Modify: API key/webhook/external API services only where a failing test proves need
- Create: `tests/e2e/api-webhook-lifecycle.spec.ts`
- Create: `scripts/run-webhook-sandbox-receiver.mjs`
- Create: corresponding hostile tests
- Create: `docs/reports/neryth-prod-12aug/api-webhook-acceptance.md`

**Scenarios:**

- create/rotate/revoke API key,
- hashed-at-rest secret and one-time reveal,
- least-privilege scopes,
- tenant/facility filtered list/detail/mutation,
- webhook HMAC, fresh timestamp, replay rejection,
- DNS pinning/peer match/private IP/redirect rejection,
- total wall-clock timeout + inactivity timeout,
- retry/backoff/dead-letter/manual replay,
- one tenant's slow endpoint cannot occupy shared queue indefinitely,
- observability without payload/secret leakage.

**Verify:**

```bash
cd backend && npx vitest run src/routes/apiKeys.test.ts src/routes/webhooks.test.ts src/utils/urlValidator.test.ts
npx playwright test tests/e2e/api-webhook-lifecycle.spec.ts
```

**Commit:** `test(integrations): prove API and webhook lifecycle`

### Task 26: Zapier connector'ı private beta kalitesine getir

**Files:**
- Audit/modify: `zapier-integration/`
- Create: connector contract tests
- Create: `docs/runbooks/zapier-private-beta.md`

**Rules:**

1. Connector yalnız mevcut API key/scoped external API'yi kullanır; ayrı bypass endpoint yoktur.
2. Auth test tenant identity ve scopes gösterir, secret loglamaz.
3. Trigger pagination/deduplication cursor ve action idempotency key zorunludur.
4. Rate-limit/429/5xx için bounded retry; validation 4xx retry edilmez.
5. Marketplace publish yapılmaz; review paketi ve private beta artifact'i hazırlanır.

**Verify:**

```bash
npm ci --prefix zapier-integration
npm test --prefix zapier-integration
npm audit --prefix zapier-integration --omit=dev --audit-level=high
```

**Commit:** `feat(zapier): prepare scoped private beta connector`

**Checkpoint:** Zapier external beta publish ayrı insan/provider onayı ister. WhatsApp bu faza dahil değildir.

---

## 9. Faz G — Arabic RTL, A11y ve Ürün Dürüstlüğü

### Task 27: Arabic locale'i core akışlarda güvenle aç

**Files:**
- Modify: `frontend/src/i18n/index.ts`
- Modify: layout/navigation/form/table/modal components with physical left/right CSS
- Modify: `mobile/src/i18n/index.ts` and native navigation where needed
- Create: RTL frontend/mobile tests

**Core routes:** login, workspace select, register, verify/reset, dashboard, work orders, checklist, personnel, settings, notifications, AI chat, offline/sync center.

**Verify:**

```bash
node scripts/check-i18n-parity.js --strict
npm run check:i18n-leak
cd frontend && npx vitest run src/__tests__/i18n-parity.test.ts src/__tests__/i18n-keys-exist.test.ts src/__tests__/rtl-core-flows.test.tsx
npm test --prefix mobile -- rtl-navigation.test.ts
```

**Expected:** 11 locale exact parity; `dir=rtl`, focus order, icons, table scrolling ve form error placement doğru.

**Commit:** `feat(i18n): enable Arabic RTL core workflows`

### Task 28: Erişilebilirlik ve tüm durum ekranlarını kapat

**Files:**
- Modify: affected frontend/mobile components
- Create: Playwright accessibility journeys

**States per critical page:** loading, empty, partial, offline, forbidden, not-found, validation, server error, retry, success.

**Verify:**

```bash
npx playwright test tests/e2e/accessibility-core.spec.ts
cd frontend && npm run build
```

**Expected:** Keyboard-only, visible focus, labels/descriptions, modal focus trap/restore, live-region, contrast ve 200% zoom checks pass.

**Commit:** `fix(a11y): complete critical workflow states`

---

## 10. Faz H — Core CMMS Modül Tamamlama ve İş Devri

### Task 29: Core modül sözleşme ve dead-end envanterini çıkar

**Files:**
- Create: `docs/reports/neryth-prod-12aug/core-module-contract-matrix.md`
- Create: `scripts/check-core-module-contracts.cjs`
- Create: `scripts/check-core-module-contracts.test.cjs`

**Modules:** onboarding/facility setup, systems/assets, work orders, maintenance/PM, checklists, time entries, QR, inventory/parts/BOM, suppliers, purchase requests/orders/receipts, manuals/documents, certificates, surveys, compliance, SLA, notifications, reports/exports.

**Steps:**

1. Her modül için list/detail/create/update/delete/transition/export route, frontend consumer, role floor, feature gate, facility requirement ve audit eventini exact tabloya yaz.
2. UI butonu olup API'si olmayan, API olup consumer'ı olmayan, mock/fallback veri gösteren ve silent catch kullanan yolları fail ettir.
3. Her state transition için allowed source/target ve idempotency ihtiyacını çıkar.
4. Existing feature gate'in per-facility sector davranışını backend + frontend eşleştir.
5. Yalnız kanıtlanan kopuk zincirleri implementasyon görevlerine taşı; çalışan modülü yeniden yazma.

**Verify:**

```bash
node --test scripts/check-core-module-contracts.test.cjs
node scripts/check-core-module-contracts.cjs
```

**Expected:** Her visible action'ın backend sink'i, rolü, facility scope'u, success/error state'i ve testi vardır.

**Commit:** `test(core): inventory CMMS module contracts`

### Task 30: Work-order, PM, checklist, time-entry ve QR lifecycle'ını kapat

**Files:**
- Modify only as failing tests require: `backend/src/routes/workOrders.ts`, `maintenance.ts`, `checklists.ts`, `timeEntries.ts`, `qrCodes.ts`
- Modify corresponding services and frontend pages/components
- Create: `backend/src/__tests__/integration/work-execution-lifecycle.postgres.test.ts`
- Create: `tests/e2e/work-execution-lifecycle.spec.ts`

**Lifecycle:**

```text
asset/system
  -> preventive schedule or manual request
  -> authorized work order
  -> assignment
  -> checklist + time entry + comment + evidence
  -> review/approval where required
  -> completion/close
  -> history, cost visibility and next due calculation
```

**Rules:**

1. Transitionlar optimistic UI tahminine değil server state machine'e dayanır.
2. Completion gerekli checklist/evidence/approval eksikse fail eder.
3. Time entry aynı kullanıcı/WO için duplicate active timer ve race'i engeller.
4. QR yalnız authorized entityye navigation sağlar; foreign facility ID disclose etmez.
5. REQUESTER cost/assignee göremez; VIEWER mutation yapamaz; TECHNICIAN PM schedule yönetemez.
6. PM recurrence timezone/DST/month-end ve missed-run idempotency testleri içerir.

**Verify:**

```bash
cd backend && RUN_POSTGRES_INTEGRATION=1 npx vitest run src/__tests__/integration/work-execution-lifecycle.postgres.test.ts --no-file-parallelism --maxWorkers=1
npx playwright test tests/e2e/work-execution-lifecycle.spec.ts
```

**Expected:** Pozitif lifecycle ile stale version, duplicate submit, foreign facility, forbidden role ve retry senaryoları geçer.

**Commit:** `feat(work): close end-to-end maintenance execution lifecycle`

### Task 31: Inventory ve procurement lifecycle'ını güvenli şekilde tamamla

**Files:**
- Modify only as needed: inventory/parts/BOM/supplier/material-request/purchase-order/purchase-receipt routes and services
- Modify: relevant frontend pages/components
- Create: `backend/src/__tests__/integration/procurement-lifecycle.postgres.test.ts`
- Create: `tests/e2e/procurement-lifecycle.spec.ts`

**In scope:** stock reservation, issue/return/adjustment, reorder suggestion, material request, approval, purchase order, partial receipt, over-receipt rejection, reconciliation and audit.

**Out of scope:** supplier invoice ingestion, invoice matching automation, automatic billing/payment or accounting settlement.

**Rules:**

1. Quantity/cost decimal arithmetic ve currency exact tiplerle yapılır; float kullanılmaz.
2. Stock hareketi immutable ledger olur; düzeltme karşı hareket üretir.
3. Receipt, PO remaining quantity ve facility warehouse scope'una bağlıdır.
4. Concurrent receipt/issue oversell veya over-receipt yapamaz.
5. REQUESTER ve TECHNICIAN cost visibility policy'si korunur.

**Verify:**

```bash
cd backend && RUN_POSTGRES_INTEGRATION=1 npx vitest run src/__tests__/integration/procurement-lifecycle.postgres.test.ts --no-file-parallelism --maxWorkers=1
npx playwright test tests/e2e/procurement-lifecycle.spec.ts
```

**Commit:** `feat(procurement): close stock-to-receipt lifecycle`

### Task 32: Compliance, certificate, survey ve manual evidence zincirini tamamla

**Files:**
- Modify only as needed: certificate/survey/compliance/manual/document routes and services
- Modify related frontend pages/components
- Create: `backend/src/__tests__/integration/compliance-evidence-lifecycle.postgres.test.ts`
- Create: `tests/e2e/compliance-evidence-lifecycle.spec.ts`

**Rules:**

1. Certificate expiry/renewal eski kaydı sessizce overwrite etmez; lineage tutar.
2. Survey finding owner, severity, due date, linked corrective WO ve closure evidence'a bağlıdır.
3. Compliance score unknown/missing evidence'i pass saymaz.
4. Manual/document revision, facility authorization, malware/PDF resource boundary ve RAG indexing state'i görünürdür.
5. Class society isimleri ve workflow desteği formal class approval iddiasına dönüştürülmez.

**Verify:**

```bash
cd backend && RUN_POSTGRES_INTEGRATION=1 npx vitest run src/__tests__/integration/compliance-evidence-lifecycle.postgres.test.ts --no-file-parallelism --maxWorkers=1
npx playwright test tests/e2e/compliance-evidence-lifecycle.spec.ts
```

**Commit:** `feat(compliance): connect findings to verifiable evidence`

### Task 33: Facility-scoped vardiya ve iş devri modülünü ekle

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/<timestamp>_shift_handover/migration.sql`
- Create: `backend/src/routes/shifts.ts`
- Create: `backend/src/services/shiftHandoverService.ts`
- Create: corresponding backend tests
- Create: `frontend/src/pages/ShiftHandover.tsx`
- Create: `frontend/src/services/api/shifts.ts`
- Create: corresponding frontend tests and all-locale keys
- Integrate native read/write through versioned mobile sync after Task 22

**Minimal model:**

```ts
type Shift = {
  id: string;
  companyId: string;
  facilityId: string;
  startsAt: string;
  endsAt: string;
  status: 'PLANNED' | 'ACTIVE' | 'HANDED_OVER' | 'CLOSED';
  version: number;
};

type ShiftHandover = {
  shiftId: string;
  outgoingUserId: string;
  incomingUserId: string | null;
  openWorkOrderIds: string[];
  criticalNote: string | null;
  acknowledgedAt: string | null;
};
```

**Rules:**

1. Facility-local timezone ve DST davranışı explicit olur; UTC storage kullanılır.
2. Kullanıcı assignment/role/facility yetkisi olmadan vardiya veya devir notu göremez.
3. Devir notu immutable revision/audit bırakır; acknowledgement author tarafından sahte üretilemez.
4. Açık iş listesi server query ile facility-scoped hesaplanır; client ID listesine güvenilmez.
5. Native offline acknowledgement idempotent mutation ve stale version conflict üretir.
6. Konum takibi, personel izleme, sensor/edge, telemetri veya timesheet payroll bu modüle eklenmez.

**Verify:**

```bash
cd backend && npx prisma validate && npx vitest run src/services/shiftHandoverService.test.ts src/routes/shifts.test.ts
cd frontend && npx vitest run src/pages/ShiftHandover.test.tsx
npm test --prefix mobile -- shift-handover
node scripts/check-i18n-parity.js --strict
```

**Commit:** `feat(shifts): add facility-scoped handover workflow`

### Task 34: Notification, realtime, report ve export davranışlarını kapat

**Files:**
- Modify only as needed: notification/outbox/socket/reporting/export services and consumers
- Create: `backend/src/__tests__/integration/notification-report-lifecycle.postgres.test.ts`
- Create: `tests/e2e/notification-report-lifecycle.spec.ts`

**Rules:**

1. Notification preference + mandatory security notification ayrımı açık olur.
2. Socket room company + facility + user scope ile kurulup membership değişiminde revoke edilir.
3. Duplicate event exactly-once UI iddiası yapmaz; idempotent dedupe sağlar.
4. Report/export request snapshot authorizationı action-time tekrarlar; background job foreign row ekleyemez.
5. CSV formula injection, PDF resource exhaustion, oversized export ve signed-download expiry test edilir.
6. Mobil push deep-link açılışında token/role/facility tekrar doğrulanır.

**Verify:**

```bash
cd backend && RUN_POSTGRES_INTEGRATION=1 npx vitest run src/__tests__/integration/notification-report-lifecycle.postgres.test.ts --no-file-parallelism --maxWorkers=1
npx playwright test tests/e2e/notification-report-lifecycle.spec.ts
```

**Commit:** `feat(operations): harden notifications and exports`

**Checkpoint:** Core CMMS matrisi tüm visible aksiyonlar için kanıt üretmeden release fazına geçilmez.

---

## 11. Faz I — Birleşik Güvenlik, Performans ve Release Kanıtı

### Task 35: Repository kalite kapılarını exact clean SHA'da çalıştır

**Commands:**

```bash
npm ci
npm ci --prefix backend
npm ci --prefix frontend
npm ci --prefix shared
npm ci --prefix mobile

cd backend && npx tsc --noEmit && npm run lint && npm test && npm run test:coverage && npm run build
cd frontend && npm run lint && npm test && npm run test:coverage && npm run build
npm test --prefix shared
npm test --prefix mobile -- --runInBand

npm run check:raw-sql
npm run check:upsert
node scripts/check-i18n-parity.js --strict
npm run check:i18n-leak
node scripts/check-neryth-prod-12aug-scope.cjs --base <approved-base-sha>
```

**Expected:** Sıfır beklenmeyen skip/failure; coverage düşüşü gerekçesiz kabul edilmez; exact SHA ve clean tree rapora bağlanır.

### Task 36: Gerçek PostgreSQL tenant/facility/RBAC hostile gate'i çalıştır

**Files:**
- Create/extend: PostgreSQL integration suites for tenant REST isolation, facility isolation, mobile sync and auth lifecycle

**Scenarios:**

- iki company, her birinde iki facility ve bütün roller,
- foreign list/detail/create/update/delete,
- direct-ID enumeration,
- REQUESTER cost/assignee redaction,
- VIEWER all mutations denied,
- TECHNICIAN assignment/facility boundaries,
- MANAGER settings/billing restriction,
- ADMIN cross-tenant denial,
- SUPER_ADMIN yalnız platform control plane,
- mobile forged company/facility/principal/device/signature,
- AI/RAG cross-facility source exclusion.

**Verify:**

```bash
cd backend && RUN_POSTGRES_INTEGRATION=1 npx vitest run src/__tests__/integration --no-file-parallelism --maxWorkers=1
```

**Expected:** Owner readback foreign rows unchanged; test-created rows/users/DB sıfırlanır.

### Task 37: Browser, mobile ve integration E2E manifestini çalıştır

**Files:**
- Modify: `tests/e2e/release-suite-manifest.json`
- Modify: guarded acceptance script only if manifest proof demands it

**Required journeys:**

1. shared-host login/workspace select,
2. register/invite/verify/reset/change/personnel,
3. admin passkey login/logout/revoke,
4. branding/custom-domain staging,
5. AI source/citation/abstention/feedback,
6. web offline snapshot/draft/online-required,
7. API key/webhook lifecycle,
8. Arabic RTL/a11y,
9. native offline convergence and evidence upload.

**Verify:**

```bash
npm run test:e2e
./scripts/run-guarded-predeploy-acceptance.sh --suite all --expected-sha <candidate-sha>
```

**Expected:** Manifest title/count exact; zero unexpected skip; disposable cleanup exact zero.

### Task 38: Security ve dependency gate'i çalıştır

**Commands:**

```bash
npm audit --omit=dev --audit-level=high
npm audit --prefix backend --omit=dev --audit-level=high
npm audit --prefix frontend --omit=dev --audit-level=high
npm audit --prefix mobile --omit=dev --audit-level=high
npm audit --prefix zapier-integration --omit=dev --audit-level=high
npm run check:ops-security
```

**Required review scopes:** auth/workspace enumeration, admin passkey/session, email/outbox, custom-domain SSRF/ownership, AI prompt/RAG poisoning, web storage, native vault/device signing/sync/attachment, webhook SSRF/replay, dependency/build supply chain.

**Expected:** HIGH/CRITICAL açık vulnerability yok; MEDIUM security finding review/risk decision olmadan geçmez.

### Task 39: Performans, kapasite ve recovery sınırlarını kanıtla

**Load profiles:**

- 100 concurrent web identities / 30 minutes,
- en az 5 tenant ve 20 facility,
- auth burst ve workspace selection,
- work-order/checklist/personnel read/write,
- mobile sync reconnect storm ve duplicate mutations,
- webhook slow-drip isolation,
- AI rate-limit ve concurrency; cevap kalitesi load test dışında ayrı gate,
- Redis/worker/provider transient outage ve recovery.

**Excluded load:** telemetry ingest, sensor streams, OCR jobs, billing/payment.

**Verify:**

```bash
k6 run stress-test/07-release-100vu.js
k6 run stress-test/08-server-switch-candidate-100vu.js
```

**Expected:** Error budget, p95/p99, DB pool, queue lag, memory/CPU ve recovery raporda; local envelope production capacity iddiası sayılmaz.

### Task 40: Staging release rehearsal ve rollback tatbikatı

**Steps:**

1. Exact clean candidate SHA ve immutable image digestleri üret.
2. Production olmayan targetta migration, app start, health, auth/mail, AI, custom domain, mobile API ve backup/restore smoke çalıştır.
3. Başarısız deploy rollback, migration forward-fix, queue drain, provider down ve secret revoke senaryolarını tatbik et.
4. Sentry release/environment/source-map ve monitor routing'i staging üzerinde doğrula.
5. Cloudflare staging host için WAF/cache/origin behavior readback yap; production DNS'e dokunma.

**Expected:** `docs/reports/neryth-prod-12aug/phase-h-staging-rehearsal.md` exact SHA/image/evidence ve açık external gate'leri içerir.

---

## 12. Faz J — Final Onay Paketi ve Production Kilidi

### Task 41: Final feature matrisi ve risk register üret

**Files:**
- Create: `docs/reports/neryth-prod-12aug/final-feature-matrix.md`
- Create: `docs/reports/neryth-prod-12aug/final-risk-register.md`
- Create: `docs/reports/neryth-prod-12aug/final-approval-packet.md`

**Matrix columns:** Feature, scope, status, exact SHA, unit, integration, E2E, live/staging evidence, security, rollback, owner, remaining external gate.

**Risk register:** severity, likelihood, impact, detection, mitigation, rollback, accepted-by, expiry/revisit date.

**Expected:** Excluded altı özellik açıkça `OUT_OF_SCOPE`; kanıtsız hiçbir özellik `DONE` değildir.

### Task 42: İnsan onay kapısını zorunlu ve machine-readable yap

**Files:**
- Create: `scripts/verify-neryth-prod-12aug-approval.sh`
- Create: `scripts/verify-neryth-prod-12aug-approval.test.cjs`
- Create at approval time only: `docs/reports/neryth-prod-12aug/APPROVAL.json`

**Approval shape:**

```json
{
  "schemaVersion": 1,
  "decision": "APPROVED_FOR_PRODUCTION",
  "releaseSha": "<40-hex>",
  "imageManifestSha256": "<64-hex>",
  "evidenceIndexSha256": "<64-hex>",
  "approvedBy": "<human-owner>",
  "approvedAt": "<whole-second UTC>",
  "expiresAt": "<whole-second UTC>",
  "scope": "Neryth_prod_12Aug"
}
```

**Rules:**

1. İmzasız, expired, wrong-SHA, dirty-tree veya evidence-drift approval reddedilir.
2. Planı uygulayan session approval dosyası üretmez veya taklit etmez.
3. Kullanıcının genel “her şeyi onaylıyorum” ifadesi geçmiş görevlerdeki prod mutationlar için kalıcı wildcard sayılamaz; final candidate SHA ve kanıt paketi ayrıca sunulur.

**Verify:**

```bash
node --test scripts/verify-neryth-prod-12aug-approval.test.cjs
./scripts/verify-neryth-prod-12aug-approval.sh --dry-run --expected-sha <candidate-sha>
```

**Expected:** Approval yokken exit nonzero ve mesaj `READY_FOR_APPROVAL_NOT_DEPLOYED`.

### Task 43: Production deploy görevini planın dışında onaya hazır bırak

Bu görev implementasyon session'ında çalıştırılmaz. Final kullanıcı onayından sonra ayrı production session'ı açılır.

**Approved-session sequence:**

1. Exact SHA/branch/tree/evidence/approval readback.
2. Backup + restore/PITR kanıtı ve rollback owner confirmation.
3. `scripts/deploy.sh --branch codex/Neryth_prod_12Aug --expected-sha <approved-sha>` dry-run/preflight.
4. İnsan son aksiyon onayı.
5. Deploy, migration, local/private health, public health, auth/mail smoke, Sentry/monitor.
6. Belirlenmiş gözlem penceresi.
7. DNS veya feature flag mutation gerekiyorsa ayrı action-time approval ve CAS/readback.

**Hard stop:** Approval yoksa production, Cloudflare DNS, write-enable, provider publish ve store submit komutu çalıştırılmaz.

---

## 13. Faz Checkpoint Tablosu

| Faz | Merge öncesi zorunlu kanıt | İnsan checkpoint'i |
|---|---|---|
| 0 — Baseline/scope | dirty hash + branch map + scope gate | Başlangıç baseline onayı |
| A — Auth/mail/admin | Postgres + browser + inbox + passkey | Login/UX/security review |
| B — Branding/domain | staging ownership/TLS/rollback | Feature flag açma onayı |
| C — AI/System KB | quality threshold + poisoning/isolation | AI enable/claim onayı |
| D — Offline contract | truthful web + backend protocol | Offline support matrix onayı |
| E — Mobile | scanner, Postgres, emulator, device, signed build | Mobile PR/store readiness onayı |
| F — API/Zapier | sandbox receiver + connector tests | Private beta publish onayı |
| G — RTL/a11y | 11 locale + core accessibility | UX kabulü |
| H — Core CMMS | module matrix + lifecycle E2E + shift handover | Operasyon kabulü |
| I — Release | full CI/E2E/security/load/rehearsal | Candidate acceptance |
| J — Production | signed exact-SHA approval | Ayrı deploy onayı |

---

## 14. Uygulama Session'ı İçin Çalışma Kuralları

1. Planı baştan sona oku; sadece ilk fazı `in_progress` yap.
2. Her görevde önce belirtilen testin kırmızı sonucunu gör; sonra minimum değişikliği uygula.
3. Başka ajan kullanılıyorsa dosya sahipliğini açıkça ayır; aynı dosyada paralel edit yapma.
4. Her checkpoint'te status, changed files, exact test output, risk ve sonraki görevi raporla.
5. Beklenmedik dirty değişiklik görünürse dur, hashle, sahibini belirle; silme/revert etme.
6. External login/MFA/provider onayı gerektiğinde yalnız o adım için kullanıcıyı çağır; diğer bağımsız işleri sürdür.
7. Expensive full suite'i her küçük editte değil, ilgili phase sonunda ve final candidate'ta çalıştır.
8. Staging/live kanıt olmadan claim dili yükseltme.
9. Her commit küçük, conventional ve tek sorumluluklu olsun.
10. Final cevap `READY_FOR_APPROVAL_NOT_DEPLOYED` ile bitmeli; deploy işlemi ayrı tasktır.

---

## 15. Başka Session'a Verilecek Uygulama Promptu

Aşağıdaki metin yeni session'a eksiksiz kopyalanacaktır:

```text
Neryth için `Neryth_prod_12Aug` planını uygula.

Plan dosyası:
/Users/kaantufan/Desktop/neryth/docs/superpowers/plans/2026-08-12-neryth-prod-12aug.md

Zorunlu çalışma şekli:
1. Önce AGENTS.md ve plan dosyasını tamamen oku.
2. `executing-plans` skill'ini kullan; bağımsız işler gerçekten paralelse `subagent-driven-development` ile dosya sahipliği ver.
3. İlk iş olarak iki çalışma ağacını salt-okunur denetle ve plan Task 1 baseline raporunu üret:
   - /Users/kaantufan/Desktop/neryth
   - /Users/kaantufan/Desktop/neryth-mobile-v1
4. Kullanıcıya ait dirty/untracked dosyaları koru. `git reset --hard`, `git clean`, force-push, geniş kopyalama veya sahipliği belirsiz dosya silme yapma.
5. Onaylanan exact `server_switch` SHA'dan izole `codex/Neryth_prod_12Aug` worktree/branch oluştur. Mevcut mobil branch'i topluca merge etme. Mobil için planın commit-map ve integration branch stratejisini uygula.
6. Her görevde TDD uygula: kırmızı test -> minimum implementasyon -> focused test -> typecheck/lint/scope gate -> self-review -> küçük conventional commit.
7. Tenant/facility izolasyonu ve deny-by-default RBAC ship-blocker'dır. Global Prisma ile tenant verisine erişme. Auth, mail, AI, offline ve mobile akışlarda race/replay/secret/failure testlerini atlama.
8. Şu özellikleri kesinlikle uygulama veya yeni entegrasyon olarak açma: otomatik ödeme/faturalandırma, paywall, WhatsApp Business, sensör/edge, harici telemetri, telemetri işleme, OCR.
9. Web'de hassas offline mutation açma. Web PWA safe snapshot/draft ve `ONLINE_REQUIRED` sınırını korusun; tam offline write native mobile üzerinden sağlansın.
10. Mobil branch'teki değişmiş scanner dosyalarını ve untracked `android-build-control 2.mjs` dosyasını hashleyip koru. Önce persistent fstat/artifact lifecycle blocker'ını kapat; fiziksel device ve signed build kanıtı olmadan mobile release-ready deme.
11. Admin panel platform control plane'dir, tenant paneli değildir. Passkey sonrası sessiz login loop'unu gerçek browser/WebAuthn akışıyla reproduce edip atomik session bootstrap olarak çöz.
12. Shared-host tenant login'de organization code alanını kaldır; parola doğrulamasından sonra enumeration-safe workspace selection uygula.
13. Her faz sonunda `docs/reports/neryth-prod-12aug/` altında exact SHA, test sayısı, skip, risk ve evidence raporu üret ve bana checkpoint özeti ver.
14. Cloudflare DNS, production server, provider ayarı, SendGrid canlı config, Sentry canlı config, App Store/Play Console veya gerçek kullanıcı verisine mutasyon yapma.
15. Plan Task 41 final approval paketine kadar ilerle; Task 42 approval yoksa dur. `scripts/deploy.sh`, DNS mutation, write-enable, provider publish ve store submit çalıştırma.
16. Final mesajında değişen dosyaları, nedenleri, tüm test/build/lint sonuçlarını, açık riskleri ve sonraki onay adımını ayrıntılı raporla. Terminal durumun `READY_FOR_APPROVAL_NOT_DEPLOYED` olmalı.

Şimdi Task 1 ile başla; baseline ve scope checkpoint'ini geçmeden feature koduna dokunma.
```

---

## 16. Plan Öz İnceleme Kontrolü

Plan uygulanmaya başlamadan ve her phase merge'ünden önce şu kontroller yapılır:

```bash
git diff --check
rg -n '\b(T[O]DO|T[B]D|F[I]XME|P[L]ACEHOLDER)\b' docs/superpowers/plans/2026-08-12-neryth-prod-12aug.md
rg -n 'deploy\.sh|cloudflare.*apply|write-enable|store submit' docs/superpowers/plans/2026-08-12-neryth-prod-12aug.md
```

Expected:

- whitespace error yok,
- belirsiz uygulama boşluğu yok,
- production komutları yalnız final gated bölümde ve açık hard-stop ile bulunuyor,
- kapsam dışı özellikler uygulama görevlerinde görünmüyor,
- plan başka bir session'ın ek bağlam sormadan Task 1'i başlatabileceği kadar açık.
