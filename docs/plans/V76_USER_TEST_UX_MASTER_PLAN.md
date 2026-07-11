# Neryth V7.6 — User Testing + UX Premiumlaştırma Master Planı

**Girdi raporları:**

- `docs/reports/V76_SIMULATOR_USER_TEST_REPORT.md`
- `docs/reports/V76_UI_UX_PREMIUM_AUDIT.md`

## Hedef

Neryth'i jenerik admin-dashboard görünümünden; hızlı, erişilebilir, domain'e özgü, açıklanabilir ve güven veren premium bir CMMS operasyon yüzeyine taşımak. Fonksiyonel doğruluk önce, bilgi mimarisi ikinci, görsel/motion polish üçüncü sıradadır.

## Değişmezler

- Tenant/facility isolation ve deny-by-default RBAC korunur.
- Facility-sector feature gating hem backend hem frontend'de kalır.
- Tüm yeni UI copy 11 locale parity ile çıkar.
- God dashboard ve korumalı infra/test config dosyalarına dokunulmaz.
- Gradient/glow/animasyon “premium” gerekçesiyle eklenmez.
- Her faz kendi testleriyle merge edilebilir küçük PR'lara bölünür.

## Faz 0 — Ölçüm ve kontrat (0.5–1 gün)

1. Bulgular issue/backlog ID'lerine dönüştürülür.
2. 390x844, 768x1024, 1440x900 görsel regresyon viewport'ları tanımlanır.
3. Baseline metrikleri alınır: task success, time-on-task, clicks, error recovery, axe violations, LCP/CLS.
4. Design token/motion/state kontratları ADR veya design spec olarak sabitlenir.

**Çıkış kriteri:** Ölçülebilir baseline ve sahipleri atanmış backlog.

## Faz 1 — P0/P1 fonksiyonel ve erişilebilirlik düzeltmeleri (2–3 gün)

### 1A. Dashboard quick-action kontratı

- Maintenance, Facilities, Personnel sayfalarında `?create=true` desteği veya canonical create route.
- Query temizleme, refresh, back ve yetkisiz rol davranışı.
- Dört aksiyon için parametrik E2E.

### 1B. Semantik etkileşim

- Work Order satırlarını gerçek link yap.
- Mobil create CTA'ya görünür/accessible ad ve 44x44 hedef.
- Filter/select label'ları; icon-only tooltip + `aria-label`.
- Focus-visible kontratı ve keyboard smoke.
- Dashboard/sidebar aksiyonlarını ortak permission registry'den üret; REQUESTER/VIEWER negatif deep-link testleri.
- Sessiz dashboard redirect yerine açıklayıcı permission-denied state.

**Çıkış kriteri:** UT-01…UT-07 kapalı; axe kritik/ciddi ihlal yok; E2E yeni testlerle yeşil.

### 1C. Test edilebilirlik blokajları

- Vite `coverage/`, `playwright-report/`, `test-results/` watch ignore.
- Auth/brute-force ve authenticated read rate limiter'larını ayır; `Retry-After` kontratı.
- Disposable audit fixture komutunu idempotent ve yalnız non-production environment'da çalışır hale getir.
- Facility picker 11+ tesis davranışı ve feature-context stale-state regresyon testi.

**Çıkış kriteri:** 5 rol × 41 route smoke turu reload/429 olmadan arka arkaya tamamlanır.

RBAC ek kapısı: her rol için nav visibility + direct URL + mutation UI + backend 403 birlikte doğrulanır; UI'nın gizlemesi tek başına yeterli sayılmaz.

## Faz 2 — Dashboard “Today” bilgi mimarisi (4–6 gün)

1. Rol bazlı içerik sırası: ADMIN, MANAGER, TECHNICIAN, REQUESTER.
2. İlk viewport: exceptions, assigned/pending, due today, health trend.
3. Setup guide next-best-action modeline geçer.
4. Takvim secondary tab/panel olur; kritik karar alanı yukarı taşınır.
5. Predictive alan prerequisite gate + confidence/provenance kontratına bağlanır.

**Çıkış kriteri:** Beş moderasyonlu testte kullanıcıların ≥%80'i “bugünkü önceliği” 5 saniyede bulur.

## Faz 3 — Work Orders görev yüzeyi (4–5 gün)

1. Desktop kolonlu/compact list; density toggle.
2. Mobil search + filter drawer + active chips.
3. KPI exception-first ve tıklanabilir filtre kontratı.
4. URL'de filtre/sort/view state persistence.
5. Empty/no-results/error/permission/loading state ayrımı.

**Çıkış kriteri:** 390x844'te liste en fazla bir kısa scroll sonra başlar; create/find/filter/detail görev başarısı ≥%90.

## Faz 4 — Ortak state ve component sistemi (3–4 gün)

- `EmptyState`, skeleton, inline loading, error/retry, permission state standardizasyonu.
- Button boyut/hit-area ve icon-only wrapper.
- Status indicator: renk + şekil/ikon + text.
- Table/list responsive ve focus primitives.
- Drawer/off-canvas için `inert`, focus trap ve focus restore primitive'i.
- Accessible field primitive: label/id/error/describedby/unit sözleşmesi.
- Story/test fixture matrisi: loading, first-use, empty, no-results, error, permission.

**Çıkış kriteri:** Tüm ana data surface'lerde beş state test edilebilir; duplicate özel state implementasyonu azalır.

## Faz 5 — Motion, spacing ve visual polish (2–3 gün)

1. 4 px spacing ve radius kontratı uygulanır.
2. Card lift/glow ve gereksiz stagger kaldırılır.
3. Motion token'ları 120/180/220ms; reduced-motion testi.
4. 1280–1440 max-width ve responsive gutter standardı.
5. Mikrocopy glossary ve gerçekçi demo dataset temizliği.

**Çıkış kriteri:** Token dışı motion/spacing istisnaları belgeli; AI-slop checklist tamamen geçer.

## Faz 6 — Rol ve saha user testing (2 tur, her biri 2–3 gün)

### Katılımcılar

- 1 ADMIN/maintenance manager
- 2 TECHNICIAN
- 1 REQUESTER
- 1 VIEWER/auditor

### Ana görevler

1. Kritik işi bul ve teknisyene ata.
2. Mobilde yeni corrective work order oluştur.
3. Facility değiştirip scope etkisini açıkla.
4. Overdue işi bul, SLA/due bilgisini yorumla.
5. Empty/error durumundan kurtul.
6. Predictive önerinin nedenini ve güvenini açıkla.

### Ölçüler

- Task success / critical error / assistance count
- Time-on-task ve gereksiz tıklama
- İlk tıklama doğruluğu
- SUS + SEQ
- 5 saniye dashboard comprehension
- Keyboard ve screen-reader smoke

**Çıkış kriteri:** Kritik görevlerde ≥%90 başarı, yardım olmadan ≥%80, P0/P1 usability problemi sıfır.

## PR/iş paketi önerisi

| Paket | İçerik | Risk |
|---|---|---|
| PR-1 | Quick-action deep-link + E2E | Düşük/orta |
| PR-2 | Semantic rows, labels, hit areas | Orta |
| PR-3 | Dashboard Today IA + setup | Yüksek |
| PR-4 | Predictive gating/explainability | Yüksek |
| PR-5 | Work Orders responsive/filter redesign | Orta/yüksek |
| PR-6 | Shared state primitives | Orta |
| PR-7 | Motion/token/microcopy cleanup | Orta |

## Her PR için kalite kapısı

```bash
cd backend && npx tsc --noEmit && npm test && npm run lint
cd ../frontend && npm run build && npm test && npm run lint
cd ..
npm run check:i18n-leak
node scripts/check-i18n-parity.js --strict
npm run check:raw-sql
npm run check:upsert
npm run test:e2e
```

Ek kapılar: axe, keyboard navigation, 390/768/1440 visual regression, reduced-motion ve dark/light smoke.

Ek olarak `More`, tooltip, title ve aria-label gibi görünür olmayan copy de i18n leak/parity taramasına dahil edilmelidir.

## Riskler ve azaltma

- **Dashboard IA churn:** feature flag + role-by-role rollout + baseline analytics.
- **Deep-link/modal state race:** URL'yi source of truth yap; query consumption idempotent olsun.
- **RBAC görünürlük kaçağı:** her CTA için role matrix test.
- **Facility scope kaybı:** filtre/query değişimlerinde selected facility korunmalı; API header testi genişletilmeli.
- **i18n yükü:** copy freeze sonrası tek batch ile 11 locale; placeholder parity testi.
- **Motion performansı:** uzun listelerde mount animation yok; transform/opacity dışı animasyon sınırlı.

## Definition of Done

- İki audit raporundaki tüm P0/P1 maddeler kapalı veya açıkça kabul edilmiş risk.
- Yeni regresyon testleri CI'da çalışıyor.
- Beş rol için user testing sonuçları ve ikinci tur karşılaştırması belgeli.
- Lighthouse/axe/performance baseline gerilememiş.
- Ürün AI-slop checklist'ini geçiyor ve predictive içerik açıklanabilir.
- Tüm standart Neryth kalite kapıları yeşil.

## Uygulama durumu — 2026-07-11

- Faz 0: tamamlandı — route/rol/sektör/viewport baseline ve audit fixture kontratı.
- Faz 1: tamamlandı — quick actions, RBAC görünürlüğü, sidebar focus, form labels, rate-limit ve reload storm.
- Faz 2: uygulandı — Dashboard Today, next-best setup, predictive prerequisite/trust metadata.
- Faz 3: uygulandı — semantic Work Orders, mobile filters, exception-first KPI.
- Faz 4: kısmen tamamlandı — shared hit-area, dialog, dirty guard ve error summary; kalan secondary surfaces regresyon turunda izleniyor.
- Faz 5: kısmen tamamlandı — lift/glow cleanup ve Nordic form/button kontratı; tüm route motion sweep henüz release-gate incelemesinde.
- Faz 6: tamamlandı — hardened disposable audit E2E 15/15; 1440/390, light/dark, rol, keyboard, facility scope ve create-form regresyonu PASS; fixture cleanup 0/0/0.
