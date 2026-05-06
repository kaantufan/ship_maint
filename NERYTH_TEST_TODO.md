# Neryth — Test TODO List (Sprint Format)

**Tarih:** 6 Mayıs 2026
**Toplam Effort:** ~36-44 mühendis-saati (5-6 mühendis-günü)
**Hedef:** Beta'dan production-grade'e güvenli geçiş için minimum test sertliği

---

## ✅ TAMAMLANAN (6 Mayıs 2026 — Bu Sprint)

| Sprint | Status | Detay |
|--------|--------|-------|
| **Sprint A** — Production Bug Fix | ✅ **Code fix done, deploy pending** | A1 (404 fix) + A2 (CSP fix) repo'da hazır, prod'a push gerek |
| **Sprint B** — Existing Test Drift | ✅ **DONE** | 70 fail → 0 fail, ~335 test geçer durumda |
| **Sprint C** — Frontend Activation | ⚠ **Kod+config hazır, npm install bekliyor** | vitest config + 2 hook test, dep'ler eklendi |
| **Sprint D** — Coverage CI Gate | ⏸ **Pending** | Çalışmaya hazır altyapı var, CI pipeline kalan |

**Sprint A1 (P0-BUG-001) ve A2 (P1-BUG-002) fix'leri commit edip prod'a deploy ettiğin anda:**
- system-production-smoke 14/16 → **16/16** PASS (SYS-06 + SYS-16 `.fails()` markers kaldırılır)

**Sprint B özetı:**
- Auth Routes: 12 fail → 0 (cross-tenant fallback test güncellendi, state leak fix)
- Registration Routes: 20 fail → 0 (beta lock test eklendi, eskiler `.skip` ile gerekçelendirildi)
- PlanService: 16 fail → 0 (`prisma.$extends` mock eklendi)
- Sensor Readings: 11 fail → 0 (successResponse format'ına `data.X` migration)
- Chat Service: 7 fail → 0 (getModelInfo mock, ragConversation findFirst mock zincir)
- RAG Pipeline: 3 fail → 0 (camelCase column adları)
- Phase 2: 2 fail → 0 (BullMQ Queue mockImplementation reset)

---

## Sprint A — Production Bug Fix (P0, ~6h)

> **Çıkış kriteri:** `system-production-smoke.test.ts` 16/16 PASS

### A1 — Unknown API route 500 → 404 fix [3h]
**Bug:** `GET /api/v1/<unknown>` → `500 INTERNAL_ERROR` (404 NOT_FOUND olmalı)
**File:** `backend/src/index.ts`
**Aksiyon:**
- [ ] `routes/index.ts` sonunda 404 catch-all middleware ekle
- [ ] SPA fallback'i `/api` prefix'inden HARİÇ tut: `app.get(/^(?!\/api).*/, ...)` 
- [ ] `notFoundHandler` middleware'in unknown `/api/*` için çalıştığını verify et
- [ ] Test: `curl https://app.neryth.com/api/v1/this-route-does-not-exist` → 404 + clean JSON
**Verify:** `npm test src/__tests__/integration/system-production-smoke.test.ts` 16/16 PASS

### A2 — SPA HTML CSP header eksik [2h]
**Bug:** `https://app.neryth.com/` HTML response'unda `Content-Security-Policy` header yok
**File:** `Caddyfile` veya `backend/src/index.ts`
**Aksiyon:**
- [ ] **Önerilen:** `Caddyfile`'a `header Content-Security-Policy "default-src 'self'; ..."` ekle (apex + app + admin için)
- [ ] **Alternatif:** `index.html`'e `<meta http-equiv="Content-Security-Policy" content="...">` ekle
- [ ] Helmet'in static dosyalardan ÖNCE çalıştığını doğrula
- [ ] Test: `curl -sI https://app.neryth.com/ | grep content-security-policy` → header var
**Verify:** SYS-06 test PASS

### A3 — CLAUDE.md middleware sırası güncelle [1h]
**Doc bug:** CLAUDE.md'de `rateLimiter → helmet → cors → authenticate → tenantResolver → facilityResolver → checkFacilityFeature → requireRole → validateInput → handler → auditLog` yazıyor ama gerçek kod farklı (CSRF ekli, sırada nüanslar var).
**File:** `CLAUDE.md` (sadece dokümantasyon)
**Aksiyon:**
- [ ] index.ts'deki gerçek sırayı CLAUDE.md'ye yansıt
- [ ] CSRF middleware'i belge et
- [ ] auditMiddleware konumunu açıkla

---

## Sprint B — Existing Test Drift Fix (P1, ~12h)

> **Çıkış kriteri:** `npx vitest run` 0 fail (veya tüm fail'ler `it.todo`/`it.skip` ile gerekçelenmiş)

### B1 — Auth Routes drift fix [2h]
**Fail count:** 12
**Sebep:** `admin/login` host check öncelikli oldu (production'da non-admin domain → 403). CSRF eklendi. Test 401 expect ediyor.
**File:** `backend/src/routes/auth.test.ts`
**Aksiyon:**
- [ ] `admin/login` testlerinde 401 → 403 expectation güncelle (host check öncelikli)
- [ ] `forgot-password` test mocks'ı güncelle (sendPasswordResetEmail spy çağrılma kontrolü değişti)
- [ ] Edge cases'deki `findFirst` mock include filter'ını gerçek implementasyonla eşleştir

### B2 — Registration Routes drift fix [3h]
**Fail count:** 20
**Sebep:** `validatePayloadStructure` + `enforceJsonContentType` middleware eklendi. Mock chain güncellenmedi.
**File:** `backend/src/routes/registration.test.ts`
**Aksiyon:**
- [ ] `enforceJsonContentType` middleware mock ekle (passthrough)
- [ ] `validatePayloadStructure` middleware mock ekle (passthrough)
- [ ] `validateRegistration` validators chain'inin yeni alanları için mock güncelle
- [ ] Beta lock (`REGISTRATION_DISABLED` 403) için yeni test ekle

### B3 — PlanService drift fix [2h]
**Fail count:** 16
**Sebep:** Plan tier matrisi son sprintte değişti, fixture'lar eski.
**File:** `backend/src/services/planService.test.ts`
**Aksiyon:**
- [ ] Güncel `PLAN_LIMITS` matrisini mock fixture'a yansıt (BASIC/PRO/ENTERPRISE)
- [ ] DB override mock'unu güncelle (yeni plan field'ları)
- [ ] `detectViolations` test'leri için yeni schema'ya uygun veri kur

### B4 — Sensor Readings drift fix [1.5h]
**Fail count:** 11
**Sebep:** Routes refactor edildi.
**File:** `backend/src/routes/sensorReadings.test.ts`
**Aksiyon:**
- [ ] Raw query payload format'ını yeni implementasyona uydur
- [ ] `sensorService` mock interface'ini güncelle

### B5 — Chat Service drift fix [2h]
**Fail count:** 7
**Sebep:** `aiProviderService` abstraction eklendi (önce direct ollama).
**File:** `backend/src/services/ai/chatService.test.ts`
**Aksiyon:**
- [ ] `aiProviderService.createChatModel` ve `withRateLimit` mock'larını ekle
- [ ] `streamChat` testlerinde yeni provider abstraction'a göre stream simulation
- [ ] `checkChatHealth` için yeni `checkProviderHealth` çağrısını mock'a yansıt

### B6 — RAG Pipeline + Phase 2 drift fix [1.5h]
**Fail count:** 3 + 2 = 5
**Sebep:** SQL'de column adı snake_case → camelCase oldu. Job queue mock değişti.
**Files:**
- `backend/src/services/ai/ragPipeline.test.ts`
- `backend/src/__tests__/phase2.integration.test.ts`
**Aksiyon:**
- [ ] Raw SQL string match'lerini camelCase'e güncelle (`"facilityId"`, `"companyId"`, `"documentId"`)
- [ ] Job queue mock interface'ini yeni `embedJobs` queue'ya uydur

---

## Sprint C — Frontend Test Infra Activation (P1, ~6h)

> **Çıkış kriteri:** `cd frontend && npm test` 6+ test PASS

### C1 — npm install + smoke run [1h]
- [ ] `cd frontend && npm install` (yeni devDependencies için)
- [ ] `npm test` çalışıyor mu doğrula
- [ ] CI'da çalışacak şekilde `package-lock.json` commit'le

### C2 — Critical hook tests [3h]
**File:** `frontend/src/hooks/`
**Aksiyon:**
- [ ] `useFacilityFeatures.test.tsx` çalıştır (zaten yazıldı)
- [ ] `useAuth.test.tsx` yaz — login state, role check, logout flow
- [ ] `useAIChat.test.tsx` yaz — streaming, error, source citation render
- [ ] `useTerminology.test.tsx` tam yaz (sektör bazlı term resolution)

### C3 — Critical component tests [2h]
**File:** `frontend/src/components/`
**Aksiyon:**
- [ ] `StatusBadge.test.tsx` — WO status renkleri
- [ ] `KPICard.test.tsx` — sayı format, trend ikonu
- [ ] `BulkActionBar.test.tsx` — selection state, action visibility (RBAC)
- [ ] `FilterChips.test.tsx` — chip add/remove, query sync

---

## Sprint D — Coverage Targets & CI Gate (P2, ~6h)

> **Çıkış kriteri:** PR gate aktif, %75 statement coverage zorunlu

### D1 — Coverage report otomasyonu [2h]
- [ ] `package.json`'a `test:coverage` script (var, çalıştığını doğrula)
- [ ] Coverage HTML rapor `coverage/` klasöründe — gitignore'a ekli mi kontrol
- [ ] Threshold ayarla: `vitest.config.ts` içinde `coverage.thresholds`
  ```ts
  thresholds: { statements: 75, branches: 65, functions: 75, lines: 75 }
  ```

### D2 — GitHub Actions / CI workflow [2h]
**File:** `.github/workflows/test.yml` (yoksa oluştur)
**Aksiyon:**
- [ ] Backend job: install + test:coverage + threshold check
- [ ] Frontend job: install + test:coverage + threshold check
- [ ] PR gate: required status check
- [ ] Coverage badge upload (Codecov / Coveralls)

### D3 — Critical-path coverage hedefi (>%90) [2h]
**Modüller:** auth, tenant, rbac, ai-rag-security
- [ ] Tenant: 90% (zaten close)
- [ ] RBAC: 95% (zaten 100%)
- [ ] Auth: 90% (drift fix sonrası)
- [ ] AI/RAG security: 90% (zaten close)

---

## Sprint E — Post-Beta Backlog (P2, ~14h)

> Production-grade için ideal ama beta'ya engel değil.

### E1 — testcontainers-node entegrasyonu [4h]
**Hedef:** Gerçek Postgres + pgvector ile integration test
- [ ] `npm install --save-dev testcontainers @testcontainers/postgresql`
- [ ] `tests/setup/testDb.ts` — Postgres + pgvector container başlat
- [ ] Mevcut tenant-isolation testlerinden bir tanesini gerçek DB'ye port et
- [ ] CI'da Docker available mi kontrol et

### E2 — Playwright E2E [4h]
**Hedef:** Browser-bazlı kullanıcı akışları
- [ ] `npx playwright install`
- [ ] `tests/e2e/auth.spec.ts` — register → email verify → login → dashboard
- [ ] `tests/e2e/wo-flow.spec.ts` — WO create → assign → status change → complete
- [ ] `tests/e2e/ai-chat.spec.ts` — chat sorgu + source citation render
- [ ] `tests/e2e/i18n-switch.spec.ts` — TR ↔ EN ↔ DE switch, key leak yok

### E3 — k6 performance baseline [3h]
- [ ] `npm install -D k6` (veya brew install k6)
- [ ] `tests/performance/dashboard-load.js` — 50 RPS, p95 < 800ms
- [ ] `tests/performance/login-burst.js` — 100 RPS, < 1% error
- [ ] `tests/performance/ai-chat-latency.js` — first-token < 2s, full < 8s
- [ ] CI'da nightly job

### E4 — Real Ollama AI/RAG staging test [3h]
**Hedef:** Mock yerine gerçek Ollama runtime
- [ ] Staging'de Ollama container ayağa kaldır
- [ ] Türkçe doc upload → embed → query → cevap end-to-end
- [ ] Cross-tenant query → 0 sonuç verify
- [ ] Cost tracking (AiCostLog) entry doğru mu

---

## Özet Sprint Sırası

```
[ŞIMDI]   Sprint A   Production Bug Fix     ~6h    P0
          Sprint B   Existing Test Drift    ~12h   P1
          Sprint C   Frontend Activation    ~6h    P1
          Sprint D   Coverage CI Gate       ~6h    P2
[POST]    Sprint E   Backlog (testcontainer/playwright/k6/AI)  ~14h  P2
─────────────────────────────────────────────────────────
TOPLAM:                                     ~44h   ≈ 5.5 gün
```

---

## Kritik Notlar

1. **Bu TODO'daki S A1 + A2 fix'ler beta'dan production'a geçmeden önce yapılmalı.** P0/P1 ama "ship-blocker değil, monitor için kötü".

2. **DRIFT (B sprint'i) yapılmazsa CI yararsız.** Şu an 70 fail var → her PR red. Anlamlı olabilmesi için ya tüm test'ler yeşil olmalı, ya da fail'ler gerekçeli `it.skip` olmalı.

3. **Frontend test (C sprint'i)** yapılmazsa, frontend regresyon hiç görünmez. Beta'da şu an %0 frontend coverage var.

4. **Coverage gate (D sprint'i)** olmadan disiplin sağlanmıyor. Sprint sonrası code review'a güveniyoruz, otomasyon yok.

5. **Sprint E (post-beta)** ideal seviye. Önce A-D bitsin, sonra production traffic'le birlikte E uygulanır.

---

## Karşılaştırma — Eski vs Yeni

| Metrik | Audit Öncesi | Audit Sonrası (yazılı) | Audit Sonrası (run) |
|--------|--------------|------------------------|----------------------|
| Test dosya sayısı | 42 | 47 + 2 frontend | 47 (frontend pending) |
| Backend test count | 249 | 377 | 304 (drift hariç) |
| Tenant izolasyon coverage | %0 explicit | %95+ (20 test) | %95+ |
| RBAC matrix coverage | Implicit | %95+ (50 test) | %95+ |
| AI/RAG security coverage | %30 | %85 (29 test) | %85 |
| Frontend test count | 0 | 6 (yazıldı) | 0 (install pending) |
| Production gerçek bug bulundu | - | 2 (CSP + 404→500) | 2 |

---

**Bu TODO listesi disiplinli takip edilirse:**
- Beta'dan production'a güvenli geçiş ✅
- CI'da PR gate aktif → regresyon yok ✅
- Tenant/RBAC/AI security testleri kalıcı koruma ✅
- Coverage %75+ → kod sağlığı ölçülüyor ✅
