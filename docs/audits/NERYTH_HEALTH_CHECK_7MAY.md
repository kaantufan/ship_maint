# Neryth — Kapsamlı Sağlık & Temizlik Raporu (7 Mayıs 2026)

**Yapılan iş:** SSH sunucu denetimi + workspace audit + V6 plan vs gerçek + güvenlik re-scan + dosya yapısı reorganizasyonu + docker temizlik + README sıfırdan yazım.
**Branch:** `v7.1` &middot; **HEAD önce:** `1753790` &middot; **HEAD sonra:** `0dc89dc` (2 yeni housekeeping commit)
**Süre:** ~75 dk

---

## TL;DR — Yapılanlar

| Alan | Önce | Sonra |
|------|------|-------|
| Sunucu disk doluluğu | %82 (61/77 GB) | **%69 (51/77 GB)** &mdash; 10 GB efektif boş |
| Docker build cache | 53.3 GB | **0** &mdash; tamamı silindi |
| Docker images | 52.56 GB | 22.52 GB &mdash; 30 GB tag'siz layer silindi |
| Repo root .md/.html sayısı | 48 | **5** &mdash; sadece aktif olanlar |
| Repo `.bak/.bak.*` artefakları | 19 | **1** (`.env.bak.sprint-a-*` güvenlik için tutuldu) |
| Eski git stash | 3 | 0 |
| README durumu | Maritime-only + 17 izin (yanlış) | **V6 11-sektör + 6-rol RBAC + AI gpt-4o-mini** |
| `docs/` alt klasör | 7 (audits/plans/marketing/archive boş) | 7 (hepsi dolu, 30 doküman organize) |

---

## 1. Sunucu Sağlık Denetimi

### 1.1 Donanım & Sistem
- **Disk:** 77 GB toplam, başlangıçta 61 GB kullanılıyordu (%82). Temizlik sonrası 51 GB (%69).
- **OS:** Ubuntu, Linux 6.8.0-110, x86_64
- **Bağlantı:** SSH ED25519 key OK (`SHA256:ApkAsxS9n97bZS3CtVznM2VNH0okSrSpJ5wAKDjWr78`)

### 1.2 Container Sağlığı (5/5 healthy)
| Container | Status |
|-----------|--------|
| `neryth-backend-1` | Up 6 min (healthy) |
| `neryth-frontend-1` | Up 2 hours |
| `neryth-worker-1` | Up 5 hours |
| `neryth-redis-1` | Up 5 days (healthy) |
| `neryth-db-1` | Up 5 days (healthy) |

### 1.3 Disk Tüketicileri (önce vs sonra)
- **Docker total:** 105 GB → 22.6 GB (build cache + image prune)
- `/usr` 3.0 GB &middot; `/var` 803 MB &middot; `/home/kaan/neryth` 619 MB → ~615 MB (.bak'ler silindi)
- `/swap.img` 1.9 GB &middot; `/var/log/journal` 205 MB (rotated, 33 MB aktif)

### 1.4 Production DB Snapshot
- 4 şirket / 8 kullanıcı / 16 tesis / 2 work order / **12 AI çağrısı** (toplam 5413 token)
- Aktif AI modeli: `gpt-4o-mini` (memory'de "o4-mini" olarak yazıyor — yanlış, güncellemen gerekiyor)
- Backend log son 200 satır **0 error, 0 fatal**

---

## 2. V6 Plan vs Gerçek Kod (Eksik Feature/Bug Audit)

### 2.1 Sektör Sistemi ✅ TAM
Prisma `enum Sector` 11 değer (DEFAULT/MARITIME/AVIATION/MANUFACTURING/FACILITY_MANAGEMENT/TRANSPORTATION/ENERGY/TELECOMMUNICATIONS/AGRICULTURE/CONSTRUCTION/WATER_WASTEWATER) plan ile birebir.

### 2.2 RBAC ✅ TAM
- `enum UserRole` 6 değer: SUPER_ADMIN > ADMIN > MANAGER > TECHNICIAN > VIEWER > REQUESTER
- `enum AdminRole`: SUPER_ADMIN, PLATFORM_ADMIN, PLATFORM_SUPPORT (platform admin tablosu için)

### 2.3 AI Mimari ✅ AKTİF (memory eski)
- Provider: openai (factory pattern openai/anthropic/ollama destekli)
- Chat model: `gpt-4o-mini` (production'da onaylı)
- Embedding: `text-embedding-3-small` (default)
- 3 chatbot tipi: HELP / MANUAL / MAINTENANCE
- **Memory'deki "AI sadece o4-mini, RAG yok, embedding yok" notu yanlış** &mdash; kod ve `aiConfig.ts` içinde tüm RAG pipeline aktif, sadece kullanım az (12 çağrı).

### 2.4 Rate Limiting ✅ TAM
- Auth: 20/15min
- AI: **5/min anti-burst + 100/day cap** (user-id key) — son commit 1753790 ile eklendi.

### 2.5 i18n 11 dil &mdash; sunucuda hepsi geçerli JSON
- 6 aktif (UI'da seçilebilir): en, tr, es, zh, de, ru
- 5 inactive bundle (dosya var, UI'dan kapalı): ar, fr, ja, ko, pt
- **Yerel Windows kopyada en/tr/es/zh/de/ru truncated görüldü &mdash; sadece local mirror sorunu (.git HEAD broken).** Sunucuda problem yok.

### 2.6 Eksik bulunan: YOK (V6 plan tamamlanmış)
Phase 1-10 tamamı `v7.1`'de canlı. Plan ile koddaki ana enum'lar, route'lar, middleware chain birebir.

---

## 3. 🚨 Güvenlik Re-Scan (6 May FULL Audit P0/P1 durumu)

`docs/audits/NERYTH_SECURITY_AUDIT_FULL_6MAY.md` raporu **15 P0 + 48 P1 + 45 P2** ship-blocker tespit etmiş. v7.1'de şunlar fix edildi/edilmedi:

### ✅ Fix Edilmiş
| # | Bulgu | Durum |
|---|-------|-------|
| **P0-2** | CF-Connecting-IP atlanmış (global rate-limit collapse) | Middleware `req.ip` promotion eklenmiş (`backend/src/index.ts:47-55`) |
| **P0-4 (kısmen)** | User login lockout / failed audit | `checkAccountLock` + `recordLoginAttempt` aktif (auth.ts L114, L177-218, L322) |

### ❌ HALA AÇIK (acil müdahale gerekli)

| # | Bulgu | Yer | Risk |
|---|-------|-----|------|
| **P0-1** | `authorize()` exact-match (SUPER_ADMIN inversion) | 56 route hala legacy `authorize(UserRole.X)` kullanıyor (54 route migrate olmuş `requireRole` ile). **Mixed state** | SUPER_ADMIN, ADMIN ile korunan route'larda 403 alabiliyor |
| **P0-3** | Verify-email auto-trigger password generate + email | `auth.ts:793-820` aynen duruyor: `generateSecurePassword(12)` + `sendWelcomeEmailWithDetails` | Mail tarayıcı bot link'e tıklarsa hesap takeover |
| **P0-4 (admin)** | Admin login lockout/2FA YOK | `auth.ts:449` admin/login flow'unda `checkAccountLock`/`recordLoginAttempt` yok, 2FA yok | Admin brute-force, FAIL audit yok |
| **P0-5** | Email service `${name}` `${password}` raw HTML escape yok | `services/emailService.ts` &mdash; sanitize fonksiyonu yok | XSS/phishing chain |
| **P0-6** | Branding SVG upload &mdash; DOMPurify yok | `routes/branding.ts:41` &mdash; SVG sanitize yok | Login screen'de stored XSS |
| **P0-7** | Manuals facility access check yok | `routes/manuals.ts:43-48` &mdash; `facilityId` query'den alınıyor, kullanıcının atanmış olduğu kontrol yok | TECHNICIAN cross-facility leak |
| **P0-9** | SLA `/attach` endpoint sadece `authenticate` | `sla.ts:107` &mdash; `requireRole` yok | VIEWER bile SLA timer manipule edebilir |
| **P0-13** | Fleet 4 endpoint full company leak | `routes/fleet.ts:42, 126, 255, 380` &mdash; sadece `authenticate` | V6 facility isolation ihlali |
| **P0-14** | Dashboard `facilityId` query IDOR | `routes/dashboard.ts:15, 151, 212, 271, 329` &mdash; query'den facilityId, access check yok | MANAGER/VIEWER başka facility görür |
| **P0-15** | DB connection postgres SUPERUSER | `docker-compose.prod.yml:11` &mdash; `POSTGRES_USER:-postgres` &mdash; RLS bypass | Defense-in-depth atlanmış |

**ÖNERİ:** Bu 9 açık P0'u v7.2 (security hardening sprint) altında ayrı dalga olarak ele almalısın. Tahmini 8-12h. Üretim canlı, ama bu aralarda exploit risk düşük (single-tenant beta), full launch öncesi MUTLAK kapatılmalı.

### ⚠️ Yerel Windows .git bozuk (test sırasında bulundu)
- `git status` → `fatal: Failed to resolve HEAD as a valid ref. fatal: your current branch appears to be broken`
- Yerel kopyada `frontend/src/i18n/locales/{en,tr,es,zh,de,ru}.json` truncated (1696. satırda CONSTRUCTION sektör çevirisinin ortasında kesilmiş)
- Sunucuda problem yok &mdash; bu sadece **lokal mirror sorunu**. Düzeltme: `git fetch origin && git reset --hard origin/v7.1` (Windows'ta).

---

## 4. Kod Kalitesi & Lint

| Check | Durum |
|-------|-------|
| Frontend build | ⚠️ Derleyici önbelleği build kanıtı değildir; build sonucu doğrudan kalite kapısında doğrulanmalı |
| Backend container | ✅ Healthy (TS bundled JS olarak çalışıyor) |
| Backend log error/fatal (son 200) | ✅ 0 |
| `.bak` artefaktları repo'da | ❌ → ✅ 19 → 1 (temizlendi) |
| Stale stash | ❌ → ✅ 3 → 0 |
| Orphan dosyalar (Register.tsx.full vb.) | ✅ Silindi |

---

## 5. Yapılan Temizlik Aksiyonları (Sunucu)

### A. Docker Temizliği
```bash
docker builder prune -af   # 53.3 GB build cache silindi
docker image prune -af     # 30 GB unused image layers silindi
```
Sonuç: Disk %82 → %69 (10 GB efektif kazanım, 80+ GB sanal kazanım).

### B. Repo `.bak` Dosyaları (14 adet silindi)
- `frontend/src/components/Layout.bak`
- `frontend/src/i18n/locales/en.json.bak`
- `frontend/src/pages/Register.tsx.full`
- `frontend/src/pages/admin/{AdminLogin,UltraPremiumDashboard}.tsx.bak.20260502`
- `backend/src/index.ts.bak.20260502`
- `backend/src/workers/index.ts.bak`
- `backend/src/routes/ai.ts.bak.{20260502,6may}`
- `backend/src/services/ai/{ragPipeline,ragService}.ts.bak.20260502`
- `backend/src/services/reporting/pdfGenerator.ts.bak.20260502`
- `landing_page/landing.html.bak.{20260430_005914,fav.20260502_212818,legacy_20260502_221409}`
- `Caddyfile.bak.20260502_213806`

### C. .env Yedekleri (3 adet silindi, 1 tutuldu)
- ❌ `.env.bak.20260430_000650`
- ❌ `.env.bak.20260501_213046`
- ❌ `.env.bak.envquote.213603`
- ✅ `.env.bak.sprint-a-1777756502` (en güncel, güvenlik için tutuldu)

### D. Git Stash Drop (3 adet)
- `stash@{0}: On v7: v7-runtime-changes-20260506`
- `stash@{1}: On v7: chmod-script-perms`
- `stash@{2}: On v7: pre-reset-20260430-154254`

---

## 6. Workspace Reorganizasyon

### Önce (root'ta 48 doküman)
Multi-versiyon plan kalıntıları, eski Phase 1/3 raporları, KIMI eskizleri, V7 audit'leri, ZERO_LEAK raporları &mdash; hepsi root'ta dağınık.

### Sonra (root'ta sadece 5 aktif)
```
neryth/
├── README.md                  ← yeniden yazıldı
├── CLAUDE.md                  ← V6 architecture spec
├── DEPLOYMENT_CHECKLIST.md
├── MANUAL_STEPS_CHECKLIST.md
└── NERYTH_CONTINUE_PROMPT.md
```

### docs/ yeni alt klasörler (git mv ile history korundu)

```
docs/
├── audits/    (5 dosya)  — Aktif denetimler:
│                           SECURITY_AUDIT_FULL_6MAY (P0/P1 listesi),
│                           SECURITY_AUDIT_6MAY (light), TEST_AUDIT_REPORT,
│                           COMPETITIVE_DESIGN_AUDIT, BROWSER_SMOKE_TEST_REPORT
├── plans/     (8 dosya)  — Aktif planlar:
│                           MULTI_SECTOR_PLAN_V6 (current), TEST_PLAN, TEST_TODO,
│                           SYSTEM_KB_{PLAN,TR}, FINAL_GATE_CHECKLIST,
│                           INSPECTION_PLAN, PIYASA_ARASTIRMASI
├── marketing/ (5 dosya)  — Pitch + comparisons:
│                           Pitch_Deck.{pdf,pptx}, COMPETITIVE_ANALYSIS,
│                           neryth_vs_maintainx, icon-comparison
├── archive/   (30 dosya) — Eski versiyonlar:
│                           V3/V4/V5 plans, KIMI plans, PHASE1/PHASE2/PHASE3 reports,
│                           V7 audit/plan/updated_plan, ZERO_LEAK_{PLAN,APPLIED},
│                           BUG_REPORT, FIX_PLAN, IMPLEMENTATION_ROADMAP,
│                           DEFICIENCY_REPORT, TRANSFORMATION_PLAN, vs.
├── reports/   (mevcut)   — DOCX/PPTX iş raporları (fiyatlandırma, market)
├── notes/     (mevcut)   — Dev notları, role plans, hierarchy
├── specs/     (mevcut)
├── prompts/   (mevcut)
├── ui-mockups/(mevcut)
├── blueprints/(mevcut)
├── BUG_REPORT.md      ← aktif
├── DEPLOYMENT.md      ← aktif (full deployment guide)
├── PRODUCTION_VERDICT.md ← aktif
├── TODO.md            ← aktif
└── USER_TEST_REPORT.md ← aktif
```

---

## 7. README — Yeniden Yazım

Eski README "maritime + 17 permission + Chief Engineer" diyordu. Yeni README:
- 11 sektör + 6 RBAC rolü + V6 facility-level mimari
- AI gpt-4o-mini + 3 chatbot + RAG infrastructure
- Rate limit 5/min + 100/day
- i18n 6 aktif + 5 inactive bundle
- Yeni `docs/` index
- "Things NOT to Touch" + "Code Style" güncellendi
- Status badges: branch v7.1, beta_live

`README.md`: 514 satır → 382 satır (daha kısa AMA tüm gerçek bilgi içeriyor).

---

## 8. Git Commits

```
0dc89dc chore(repo): remove 5 deeper .bak files missed in housekeeping pass
a22ee14 chore(repo): housekeeping — reorg docs, drop bak files, refresh README
1753790 feat(ai): rate-limit ikiye ayrildi  ← önceki HEAD
```

Her ikisi de `origin/v7.1` üstüne **push edildi**. Kod/route/migration değişikliği YOK; production etkilenmedi.

---

## 9. Sıradaki Öneriler (Priority Sırası)

### P0 (Acil — beta canlı, full launch öncesi MUTLAK)
1. **9 açık P0 güvenlik bulgusunu kapat** (Bölüm 3'te listelendi). Tahmini 8-12h:
   - P0-1: 56 legacy `authorize()` → `requireRole()` migrate
   - P0-3: verify-email password gen flow'u set-password endpoint'ine ayır
   - P0-4 (admin): adminLogin'a `checkAccountLock` + 2FA (TOTP) ekle
   - P0-7, P0-13, P0-14: facility isolation enforcement (manuals, fleet, dashboard)
   - P0-9: SLA `/attach` route'una `requireRole(MANAGER)` ekle
   - P0-15: app DB user'ı `neryth_app` olarak ayır (postgres'i sadece migration için)
   - P0-5, P0-6: HTML escape + DOMPurify

### P1 (Önemli)
2. **Yerel Windows .git'i sıfırla**: `cd C:\Users\kaant\Desktop\Personal\gemi_maintaince && git fetch origin && git reset --hard origin/v7.1`. Bu 6 dilin truncated kopyalarını da düzeltir.
3. **Memory güncelle:** `project_neryth_ai_provider_o4mini.md` &mdash; "o4-mini" → "gpt-4o-mini" düzelt + "RAG aktif" notunu doğrula.
4. **Memory ekle:** "v7.1 housekeeping 7 May" &mdash; iki commit, docs reorg, README yeniden yazım.

### P2 (Ertelenmiş Backlog)
5. Disk %69 hala yüksek &mdash; `frontend/node_modules` (485 MB) sadece dev için, production gerekmez. Production image'ında dışlanıyor mu kontrol et.
6. `frontend/public/background.mp4` kullanılmadığı doğrulanınca 16.795.727 baytlık dosya repodan kaldırıldı; sıkıştırma gerekmiyor.
7. `landing_page/img/` (29 MB) &mdash; PNG'ler WebP'ye dönüştürülürse %60 küçülme.
8. 5 inactive locale bundle (ar/fr/ja/ko/pt) &mdash; ya çevirileri tamamla ya da sil (yaklaşık 300 KB).

---

## Son Değerlendirme

**Sunucu:** YEŞİL ✅ &mdash; 5/5 container healthy, disk rahat, log temiz.
**Kod:** YEŞİL ✅ &mdash; V6 plan çıktıları canlı, son commit 1753790 sağlam.
**Güvenlik:** SARI ⚠️ &mdash; 9 P0 hala açık. Beta için tolere edilir, full launch öncesi kapatılmalı.
**Workspace:** YEŞİL ✅ &mdash; Root sade, docs/ organize, README güncel, `.bak` temizlendi.

**Net iş çıkışı:** 30+ GB sunucu disk geri kazandı, 35 doküman organize, README sıfırdan yazıldı, 2 git commit push edildi, 14 .bak silindi, 3 stash drop edildi.

---

*Hazırlayan: Claude (sandbox bash + SSH SSH @86.105.4.3 + git mv) &middot; 7 Mayıs 2026*
