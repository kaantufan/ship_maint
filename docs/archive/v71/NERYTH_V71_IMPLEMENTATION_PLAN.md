# Neryth V7.1 — Sektör-Aware Terminoloji & UI Implementation Planı
**Branch:** `v7.1` (v7'den fork edilecek)  
**Süre tahmini:** 5–7 iş günü, 10 commit  
**Hedef:** 11 sektör × dashboard/sidebar/sayfa terminoloji ve widget kompozisyonunun tam ayrışması, 0 i18n leak, 0 backend mismatch.

---

## 1. Branch & Workflow Stratejisi

```
v7 (mevcut, prod canlı)  ──┬──► v7.1 (yeni, terminoloji refactor)
                            │
                            └─► (her faz commit'i)
                                F1 → F2 → F3 → F4 → F5 → F6 → F7 → F8

Quality Gate: Her faz sonunda lokal build + Vitest + Chrome smoke test
              0 hata olunca commit → push → server pull → smoke
              Hata varsa fazı kapatma, fix yap.
```

### Branch açma — KOMUT

```bash
# Lokal Windows'ta (önce status temizle):
cd ~/Desktop/Personal/gemi_maintaince
git checkout v7
git pull origin v7
git checkout -b v7.1
git push -u origin v7.1
```

> **Önemli:** Lokal repo'da uncommitted .claude/ silmeleri var (V5 kalıntısı). v7.1 öncesi `git restore .claude` veya `git rm` ile temizle.

---

## 2. Faz Bölümleme (8 Faz)

### F1 — Foundation: Sector Context + i18n Locale Genişletmesi
**Süre:** 0.5 gün  
**Commit hedefi:** 1  
**Kapsam:**
- `frontend/src/i18n/locales/*.json` — 11 sektör × 11 anahtar locale-aware override (TR, EN, DE, ES, RU, ZH; AR/FR/JA/KO/PT EN'e fallback)
- `useTerminology` hook'unun lookup yolunu doğrula, fallback chain test'i ekle (`useTerminology.test.tsx`)
- `frontend/src/store/facilityStore.ts` — `setCurrentFacility` invalidate event emit eder; `useEffect` listener'lar refetch eder
- `frontend/src/services/queryKeys.ts` — sectorId query key parametresine eklenir (cache split per sector)

**Acceptance:**
- `npm run test -- useTerminology` → 11 sektör × en az 5 anahtar tüm 6 dilde geçer
- Manual: TR locale'de Manufacturing facility'sine geçince `term.facility` "Fabrika" döner

**Risk:** Düşük; salt dosya genişletmesi.

---

### F2 — Dashboard.tsx Tam Refactor
**Süre:** 1 gün  
**Commit hedefi:** 1  
**Kapsam:**
- `Dashboard.tsx`:
  - `useTranslation` → `useTerminology` ekle (mevcut `t` yanına `term` import)
  - **i18n key kaldır:** `dashboard.fleetOverview`, `dashboard.totalVessels`, `dashboard.fleetHealth`, `nav.fleet`
  - **Yenile:** sector-aware başlık `${term.facilities} Genel Görünümü` template
  - **KPI cards:** backend'den dönen `kpis: [...]` array'iyle map; `label_key` i18n'den çözülür
  - **Quick Actions:** sektör matrisinden türetilir; `nav.fleet` quick action sektör değilse gizlenir
- Bu commit'te backend dashboard endpoint'i geçici olarak hem eski hem yeni response'u döner (graceful migration)

**Acceptance:**
- Chrome smoke (Semih, Manufacturing): Page H1 "Fabrikalar Genel Görünümü", KPI #1 "Toplam Fabrika", KPI #4 "Tesis Sağlığı"
- "Filo" / "Gemi" hiçbir yerde görünmez

**Risk:** Orta; widget bağımlılıkları FleetHealthMap → FacilityHealthMap rename gerektirir.

---

### F3 — Backend Sektör-Aware KPI Endpoint
**Süre:** 1 gün  
**Commit hedefi:** 1  
**Kapsam:**
- `backend/src/routes/dashboard.ts`:
  - `/stats` endpoint'i sektör-aware response döner. Yeni format:
    ```ts
    { kpis: KPI[], lastUpdated: string }
    KPI = { id, label_key, value, format, icon, trend?, sectorSpecific?: boolean }
    ```
  - Sektör hesaplaması:
    - DEFAULT/MANUFACTURING/FACILITY_MGMT: facility count, active WO, critical alerts, healthScore
    - MARITIME/AVIATION: facility count, active jobs, expiring certs (30d), fleetHealth (%cert valid)
    - TRANSPORTATION: vehicle count, active service orders, overdue services, fleet readiness
    - ENERGY: station count, active WO, critical alarms, grid uptime (placeholder ilk turda)
    - TELECOMMUNICATIONS: site count, open tickets, SLA breach risk, network uptime
    - AGRICULTURE: farm count, active WO, seasonal tasks pending, equipment readiness
    - CONSTRUCTION: site count, active WO, site risks, equipment readiness
    - WATER_WASTEWATER: plant count, active WO, regulatory due, process uptime
- **Geriye uyumluluk:** Eski `?legacy=true` query param ile flat response korunur (1 sürüm boyunca)
- Sektör algılama: `req.facility?.sector` middleware'den geliyor; yoksa `DEFAULT`

**Acceptance:**
- `curl /api/dashboard/stats?facilityId=X` → sektör-aware KPI array
- Vitest integration test 11 sektör × stats response yapısı kontrolü
- Eski Dashboard.tsx kodunun `legacy=true` ile çalıştığını doğrula

**Risk:** Yüksek; gerçek hesap mantığı (OEE, uptime) için yeterli veri olmayabilir → sektörel KPI'ı `null` veya `value: 0` döndürüp UI "veri henüz yok" göstersin.

---

### F4 — Sidebar Registry & Sektörel Görünürlük
**Süre:** 0.5 gün  
**Commit hedefi:** 1  
**Kapsam:**
- `frontend/src/config/sidebarRegistry.ts` (yeni): Matriksten türetilen item registry
  ```ts
  export type SidebarItem = {
    id: string;
    href: string;
    icon: IconType;
    labelKey: keyof Terminology | string; // 'facilities' veya 'sla.title'
    visibleFor: Sector[] | 'ALL';
    pinnedFor?: Sector[];
    requiresFeature?: SectorFeature;
    group: 'OPERATIONS' | 'ASSETS' | 'REFERENCE' | 'INSIGHTS' | 'MANAGEMENT';
  };
  ```
- `Layout.tsx` registry'den okur, hard-coded array'leri kaldırır
- `FLEET_SECTORS` sabiti silinir (registry visibleFor'a entegre)

**Acceptance:**
- Manufacturing sidebar: Filo yok, Sertifikalar gizli, Anketler gizli, Uyumluluk gizli
- Maritime sidebar: Filo + Sertifikalar + Anketler + Uyumluluk pinned
- Telecom sidebar: SLA pinned, Talepler (workOrders) anchor
- Snapshot test: 11 sektör × sidebar item listesi sabit kalır

**Risk:** Orta; `useFacilityFeatures` hook'u registry filter'ında çağrılırsa rerender döngüsü oluşabilir → useMemo dependency dikkat.

---

### F5 — Widget Composition Registry
**Süre:** 1 gün  
**Commit hedefi:** 1  
**Kapsam:**
- `frontend/src/config/dashboardWidgetRegistry.ts` (yeni):
  ```ts
  export type DashboardWidget = {
    id: string;
    component: ComponentType;
    visibleFor: Sector[] | 'ALL';
    pinnedFor?: Sector[];
    requiresFeature?: SectorFeature;
    layout: { col: number; rowSpan: number };
  };
  ```
- `Dashboard.tsx` widget grid'i registry'den render eder
- `FleetHealthMap.tsx` → **`FacilityHealthMap.tsx`** rename + i18n key güncelleme (eski key'i 1 sürüm korur deprecated)
- 5 yeni widget iskeleti (mock data, `MOCK_DATA = true` flag'iyle):
  - `OEEDashboard.tsx` (MANUFACTURING)
  - `CertificatesExpiring.tsx` (MARITIME/AVIATION/ENERGY/WATER)
  - `NetworkUptimeBoard.tsx` (ENERGY/TELECOM)
  - `SeasonalTaskBoard.tsx` (AGRICULTURE)
  - `ProjectMilestones.tsx` (CONSTRUCTION)
  - `ComplianceStatus.tsx` (MARITIME/AVIATION/ENERGY/WATER)
- Mock data'lar V7.2'de gerçek backend'e bağlanacak (TODO comment + Linear ticket)

**Acceptance:**
- Manufacturing dashboard: KPI strip + Calendar + RecentActivity + ActionCenter + WorkOrderStatusPie + StockAlerts + **OEEDashboard (mock)**
- Maritime dashboard: yukarıdakiler + **CertificatesExpiring + ComplianceStatus**
- Telecom dashboard: yukarıdakiler + **NetworkUptimeBoard**
- Diğer 8 sektör: matrise göre

**Risk:** Yüksek; widget iskeletleri test edilmeli, MOCK_DATA flag'i prod build'de console.warn

---

### F6 — Sayfa Bazlı useTerminology Migration
**Süre:** 1 gün  
**Commit hedefi:** 2  
**Kapsam:** Henüz `useTerminology` kullanmayan sayfaların migration'ı:
- `Dashboard.tsx` (F2'de yapıldı)
- `FleetDashboard.tsx` — `/fleet` sadece fleet sektörlerinde gösteriliyor, doğrula
- `Reports.tsx` — sektör-özel rapor şablonları + başlıklar
- `SensorDashboard.tsx` — V6'da pasif, login redirect veya gizle
- `Compliance.tsx` / `ComplianceDetail.tsx` — `requireFacilityFeature('COMPLIANCE')` ile gate
- `Settings.tsx` — facility types section: sektörel default'lar (sectorPresets'tan import)
- `Onboarding.tsx` / `Register.tsx` — sektör seçici sırasında preview text'ler doğru sektör terminolojisi göstermeli

**Acceptance:**
- Grep `t\('dashboard\.fleet|totalVessels|fleetHealth\)` → 0 sonuç
- Sayfa başlıkları sektör değiştiğinde anında güncellenir (rerender garantili)
- Compliance route'u Manufacturing'de 404'e düşer (route guard)

**Risk:** Düşük; mekanik refactor.

---

### F7 — i18n CI Leak Guard + Sektörel Snapshot Test
**Süre:** 0.5 gün  
**Commit hedefi:** 1  
**Kapsam:**
- `scripts/i18n-leak-check.js` (yeni veya mevcudu güçlendir):
  - Tüm `.tsx` ve `.ts` dosyalarında raw `'Filo'`, `'Gemi'`, `'Maritime'`, `'Vessel'` literal string aramaları
  - Hardcoded i18n key kullanımları (`t('dashboard.fleetOverview')` gibi maritime-coupled key'ler) tespit
  - CI'da `npm run i18n:leak` adımı eklenir; bulunursa exit 1
- `frontend/src/__tests__/sector-snapshot.test.tsx`:
  - 11 sektör × Sidebar render snapshot
  - 11 sektör × Dashboard widget set snapshot
- `package.json` script: `"check:sector": "vitest run sector-snapshot && node scripts/i18n-leak-check.js"`

**Acceptance:**
- CI green
- 11 snapshot dosyası commit'lenir (snapshot'lar manuel review'dan geçer)

**Risk:** Düşük.

---

### F8 — E2E Smoke Testi & Production Deploy
**Süre:** 1 gün  
**Commit hedefi:** 2 (smoke fix + final)  
**Kapsam:**
- Chrome E2E (Playwright veya manual):
  - 11 test tesisi seed'i: her sektörden bir tesis (`backend/prisma/seed-sectors.ts`)
  - Test kullanıcısı her tesise atanmış
  - Test akışı: login → facility switcher → 11 sektör arasında geçiş yap → her dashboard kontrol et
- `NERYTH_V71_SMOKE_REPORT.md` dosyası workspace'e yazılır (her sektör + screenshot)
- Production deploy:
  - Lokal: `git push origin v7.1`
  - Server: `ssh ... && git fetch && git checkout v7.1 && docker compose -f docker-compose.prod.yml up -d --build`
  - Caddy reload gerekmez (DNS aynı)
- Rollback planı: `git checkout v7 && docker compose up -d --build`

**Acceptance:**
- Production'da Semih hesabı tüm 11 sektör'ü dolaşır, hiçbir maritime leak görmez
- Backend/frontend log'da `error` yok
- Lighthouse Dashboard skoru ≥ 80

**Risk:** Yüksek; widget mock data prod'da gözükebilir → MOCK_DATA flag'i `process.env.NODE_ENV !== 'production'` ile gate edilmeli ya da widget tamamen gizlenmeli.

---

## 3. Commit Sırası & Mesaj Şablonu

```
1. F1: feat(i18n): add sector-aware locale namespace (TR/EN/DE/ES/RU/ZH × 11 sectors × 11 keys)
2. F2: refactor(Dashboard): use useTerminology, remove maritime hardcoded keys
3. F3: feat(api/dashboard): sector-aware KPI response with legacy fallback
4. F4: feat(sidebar): registry-driven sector-aware navigation
5. F5: feat(dashboard): widget composition registry + 6 sector-specific widgets (mock)
6. F6a: refactor(pages): migrate Reports/Compliance/Settings/Onboarding to useTerminology
7. F6b: refactor(pages): hide /sensor and /fleet routes per sector feature flag
8. F7: chore(ci): i18n leak guard + 11-sector snapshot tests
9. F8a: fix(smoke): cover edge cases found in 11-sector E2E
10. F8b: chore(release): v7.1 changelog + smoke report
```

---

## 4. Bağımlılıklar

| F | Bağlı olduğu fazlar | Paralel olabilir mi? |
|---|---|---|
| F1 | — | İlk yapılır |
| F2 | F1 | Hayır |
| F3 | F1 | F2 ile paralel olabilir |
| F4 | F1 | F2 + F3 ile paralel |
| F5 | F1, F2 | Hayır |
| F6 | F1, F4 | F5 ile paralel |
| F7 | F2, F4, F5 | Hayır |
| F8 | F1–F7 hepsi | Hayır (en son) |

---

## 5. Rollback Stratejisi

Her commit prod'a deploy edilmeden önce yerel build + smoke geçer. Production'da hata çıkarsa:

1. `ssh kaan@86.105.4.3 'cd /home/kaan/neryth && git checkout v7 && docker compose -f docker-compose.prod.yml up -d --build'`
2. v7.1 branch'inde fix yap, lokal smoke geçince push, server pull tekrar.

---

## 6. Bilinmesi Gereken Risk Noktaları

- **`FleetHealthMap` → `FacilityHealthMap` rename**: import path değişir, tüm referansları güncelle.
- **localStorage `facility-storage` cache**: kullanıcı eski `currentFacility` objesinde sektör eksikse fallback DEFAULT'a düşmeli; "Sector" enum tipi artık cevaplanmalı.
- **`useFacilityFeatures` cycling**: Registry'de `requiresFeature` kontrol edilirken hook çağrıları doğru sıralanmalı (top-of-component, koşulsuz).
- **i18n key fallback**: TR'de eksik key olursa EN'e fallback gerekir; `i18next-browser-languagedetector` config'inde `fallbackLng: 'en'` zaten var, doğrula.
- **Prisma migration**: Schema değişmiyor (Sector enum zaten 11), bu yüzden DB migration yok. Sadece seed verisi (test sektör tesisleri) eklenebilir.
- **API key alanı**: `dashboardLayouts` tablosu var (mevcut) — sektörel layout her tenant için seed'lenmeli.

---

## 7. Onay Alındıktan Sonra İlk Yapılacaklar

```bash
# 1. Lokal repo temizliği
cd ~/Desktop/Personal/gemi_maintaince
git status                    # uncommitted .claude/ V5 silmeleri
git restore .claude/          # restore
git pull origin v7

# 2. Branch
git checkout -b v7.1
git push -u origin v7.1

# 3. F1 commit'leri
# (sandbox + ssh akışı: lokal düzenle → commit → push → server pull)
```

---

## 8. Plan Onay Listesi (Kaan'dan beklenen yanıtlar)

- [ ] Branch ismi `v7.1` mi yoksa `feature/sector-aware-ui` mi?
- [ ] F3 backend response yeni formatı (kpis array) — kabul mü?
- [ ] F5 yeni widget'lar V7.1'de **mock data** mı, V7.2'ye **erteleme** mi?
- [ ] MARITIME tesis listesi: `/fleet` altında mı yoksa `/facilities` ayrı mı kalsın?
- [ ] CI leak guard CI'a eklensin mi yoksa pre-commit hook mu (geçici)?
- [ ] Production deploy F8 sonunda mı, yoksa F4-F5-F7 staging'de denenip sonra mı prod'a?
