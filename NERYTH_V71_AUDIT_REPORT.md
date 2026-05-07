# Neryth V7.1 — Sektör-Bağlı Terminoloji Audit Raporu
**Tarih:** 2026-05-06  
**Branch hedefi:** `v7.1` (v7'den fork)  
**Audit kapsamı:** 11 sektör × dashboard/sidebar/sayfa terminoloji ayrışması  
**Test hesabı:** semihkarakaya47@gmail.com (Sistem Yöneticisi, "gemi değil" tesisi — MANUFACTURING)

---

## 1. Yönetici Özeti

Neryth platformu V6 ile **facility-level sektör atamasına** geçti. Backend mimarisi (`sectorPresets`, `facilityResolver`, `checkFacilityFeature` middleware) ve frontend hook'u (`useTerminology`, `useFacilityFeatures`, `useFacilityStore`) **temel iskeleti hazır** ama **kullanım eksik**:

- ✅ **Sektör enum** Prisma'da 11 sektör doğru tanımlı (DEFAULT/MARITIME/AVIATION/MANUFACTURING/FACILITY_MANAGEMENT/TRANSPORTATION/ENERGY/TELECOMMUNICATIONS/AGRICULTURE/CONSTRUCTION/WATER_WASTEWATER)
- ✅ **`sectorPresets.ts`** her sektör için terminology + features + facilityTypes + maintenanceTypes tutuyor (backend'de)
- ✅ **`useTerminology.ts`** hook'u doğru çalışıyor; lokal i18n + sektör fallback + tenant override 3 katman
- ✅ **`FacilitySwitcher.tsx`** seçim sonrası `currentFacility.sector`'ı store'a yazıyor; rerender tetikleniyor
- ✅ **Layout/Sidebar** sektör-aware: `t.facilities`, `t.workOrders`, `t.maintenance` → MANUFACTURING'de "Fabrikalar" / DEFAULT'ta "Tesisler" görüyor
- ❌ **Dashboard.tsx** `useTranslation`'a (raw t) bağlı, `useTerminology`'yi kullanmıyor
- ❌ **i18n key'lerinin DEĞERLERİ** sektör-coupled (örn. `dashboard.fleetOverview = "Filo Genel Görünümü"`)
- ❌ **Backend KPI endpoint'leri** sektörden bağımsız generic alanlar döndürüyor; frontend `stats.totalVessels`, `stats.fleetHealth` arıyor → her zaman 0/94 (yanlış stub değer)
- ❌ **Dashboard widget kompozisyonu sektörden bağımsız** — Manufacturing tesisinde de FleetHealthMap, SensorLiveChart vb. çalışıyor (irrelevant)
- ❌ **Sidebar tüm sektörlerde aynı**, sadece `/fleet` koşullu gizleniyor; ana menü sıralaması/grouplaması sektöre göre değişmiyor

---

## 2. Görsel Kanıt — Semih hesabı, "gemi değil" (MANUFACTURING) tesisi

**Header:** ✅ "gemi değil" + MANUFACTURING badge doğru gösteriliyor.  
**Sidebar:** ✅ "Fabrikalar" (sektör-aware) doğru. Ama **HIZLI İŞLEMLER kısmında "Filo" butonu** hâlâ var (raw `t('nav.fleet')`).

**Page hero (`<h1>`):**
> 🔴 **"Filo Genel Görünümü"** — beklenen: "Fabrika Genel Görünümü" / "Üretim Genel Görünümü"

**KPI başlıkları:**
- 🔴 **"TOPLAM GEMİ"** — beklenen: "TOPLAM FABRİKA" / "TOPLAM ÜRETİM HATTI"
- 🔴 **"FİLO SAĞLIĞI"** — beklenen: "OEE" veya "TESIS SAĞLIĞI" / "ÜRETİM SAĞLIĞI"
- ⚠️ "AKTİF İŞ EMİRLERİ", "KRİTİK UYARILAR" — sektör-bağımsız, OK

**Setup checklist:** ✅ "İlk Fabrika", "İlk Makine" — bu kısım `useTerminology` kullanıyor, doğru.

---

## 3. Kod Bulguları (file:line)

### 3.1 Frontend — kritik bug noktaları

| Dosya | Satır | Sorun | Hedef |
|---|---|---|---|
| `frontend/src/pages/Dashboard.tsx` | 50 | `useTranslation` import — `useTerminology` yok | `useTerminology` ekle, `t` yerine `term` kullan |
| `frontend/src/pages/Dashboard.tsx` | 133 | `t('dashboard.fleetOverview')` → "Filo Genel Görünümü" hardcoded | Sektör-aware key veya runtime template |
| `frontend/src/pages/Dashboard.tsx` | 181 | `t('dashboard.totalVessels')` + `stats.totalVessels` — alan backend'de yok, hep 0 | `stats.facilities` kullan, başlık `term.facilities` |
| `frontend/src/pages/Dashboard.tsx` | 202 | `t('dashboard.fleetHealth')` + `stats.fleetHealth` — backend'de yok, stub `94%` | Sektöre göre gerçek KPI (OEE/uptime/healthScore) |
| `frontend/src/pages/Dashboard.tsx` | 397 | `t('nav.fleet')` quick action butonu | Sektörde fleet yoksa gizle, varsa `term.fleet` |
| `frontend/src/components/Layout.tsx` | 99–109 | `assetsNav` koşullu `/fleet` (FLEET_SECTORS sabit listesi) doğru — ama başka sektör-özel item yok | Sektörel sidebar registry'e geçir |
| `frontend/src/components/dashboard/widgets/FleetHealthMap.tsx` | tümü | Sadece fleet sektörlerinde anlamlı; `useFacilityFeatures` ile koşullanmamış | Widget registry'e taşı |

### 3.2 Backend — eksik / yanlış yapılar

| Dosya | Sorun |
|---|---|
| `backend/src/routes/dashboard.ts:77–85` | Generic `{ facilities, parts, pendingApprovals, overdueMaintenance, upcomingMaintenance, lowStockItems, openWorkOrders }` dönüyor. **Frontend `totalVessels`/`fleetHealth` arıyor** → field mismatch. |
| `backend/src/routes/dashboard.ts` | Sektörel KPI yok: Manufacturing için OEE, Energy için uptime, Telecom için ticket SLA breach, Agriculture için seasonal task percentage hesaplaması yok. |
| `backend/src/config/sectorPresets.ts` | `terminology` blob'u tanımlı ama **i18n locale dosyalarına locale-aware sektör override'ı tam çevirilmemiş**: TR'de sadece MARITIME tam, AVIATION/TRANSPORTATION kısmi, diğer 8 sektör boş. |

### 3.3 i18n locale dosyaları — `terminology.sectors.*` matriks

`tr.json` içinde mevcut sektör override'ları:

```
terminology.sectors.MARITIME.facility = Gemi
terminology.sectors.MARITIME.facilities = Filo
terminology.sectors.AVIATION.facilities = Filo
terminology.sectors.TRANSPORTATION.facilities = Filo
```

**Eksik:** MANUFACTURING/FACILITY_MANAGEMENT/ENERGY/TELECOMMUNICATIONS/AGRICULTURE/CONSTRUCTION/WATER_WASTEWATER için locale-aware override.  
Dolayısıyla TR'de Manufacturing'e geçince `t.facility` = "Tesis" (default) ama EN sector override `'Plant'` görmemek için TR locale'de de `terminology.sectors.MANUFACTURING.facility = "Fabrika"` eklenmeli.

### 3.4 Hardcoded sektör-coupled i18n key dağılımı (tr.json)

Sektörel terminoloji override'ı (`terminology.sectors.*`) dışında, **17 farklı i18n key**'i "Filo" değerini taşıyor — bunlar V5'ten kalan, Dashboard ve Fleet sayfasında raw `t()` ile çağrılan key'ler. **5 key** "Gemi" terimini içeriyor (dashboard.totalVessels, facilities.hint, settings.facilityTypes.{hint,namePlaceholder}). 6 key Denizcilik/vessel/ship içerir. Bu sayım `terminology.sectors.MARITIME.*` ve `terminology.sectors.AVIATION.*` blok'larındaki sektör-aware override'ları **dahil eder** (3 ek "Filo" değeri); onları çıkardığında ~14 raw key kalır.

Diğer locale'ler (en/de/es/ru/zh): aynı kategoride 3 filo + 1 gemi + 9 maritime/vessel/ship referansı taşır.  
ar/fr/ja/ko/pt locale'leri: bu key'lerin değerleri boş veya çevrilmemiş — UI'da fallback chain ile EN değerine düşer.

### 3.5 useTerminology kullanan vs kullanmayan sayfalar

**Doğru (useTerminology):** Layout, Breadcrumbs, BottomNav, CommandPalette, QuickActionsBar, SetupChecklist, Certificates, CertificateCreate/Detail, Facilities, FacilityDetail, Inventory, Maintenance, Manuals, MyAccount, Personnel, Settings, Suppliers, Surveys/SurveyCreate, WorkOrders/WorkOrderDetail (toplam 23 sayfa/komponent).

**Eksik (raw `useTranslation`):**
- ❌ **`Dashboard.tsx`** (en kritik — kullanıcı buraya bakıyor)
- ❌ `FleetDashboard.tsx` — sadece fleet sektörlerinde gözükmesi lazım, koşullanmamış
- ❌ `Reports.tsx` — sektör-özel rapor şablonları yok
- ❌ `SensorDashboard.tsx` — V6'da pasif olmalıydı
- ❌ `Compliance.tsx` / `ComplianceDetail.tsx` — sadece COMPLIANCE feature'ı olan sektörlerde gözükmeli (var ama kısmi)

### 3.6 Backend sektörel feature gate'i

`checkFacilityFeature` middleware'i mevcut (✅) ama route düzeyinde sadece `checklists.ts` kullanıyor. Diğer route'lar feature kontrolü yapmıyor. Bu kritik bir cross-tenant + cross-sector güvenlik sorunu olabilir.

---

## 4. Mimari Hatanın Kök Nedeni

V5 → V6 geçişinde:
1. Backend `sectorPresets` + middleware doğru kuruldu.
2. Frontend `useTerminology` hook'u doğru kuruldu, **ama Dashboard ve birkaç sayfa bu hook'a migrate edilmedi**.
3. i18n locale değerleri V5'ten kalan **tek-sektörlü maritime kelimeleri** taşıyor (örn. `dashboard.fleetOverview = "Filo Genel Görünümü"`); sektör fallback'i için locale namespacing tasarlanmadı.
4. Backend dashboard endpoint'i **sektörden bağımsız tek format** döndürüyor → frontend sektör-spesifik field arıyor (totalVessels) → mismatch + stub veri.
5. Widget kompozisyonu **statik**: `Dashboard.tsx` her sektörde aynı widget setini render ediyor; sektörel widget registry yok.

---

## 5. Sonraki Adımlar

Onayını alacağım planlar:

1. **`NERYTH_V71_SECTOR_TERMINOLOGY_MATRIX.md`** — 11 sektör × 30+ terim tablosu (TR + EN), sidebar item haritası, KPI haritası
2. **`NERYTH_V71_DASHBOARD_SPEC.md`** — her sektörün dashboard widget kompozisyonu + KPI seti
3. **`NERYTH_V71_IMPLEMENTATION_PLAN.md`** — v7.1 branch + 8 fazlı uygulama planı
4. **`NERYTH_V71_TEST_PLAN.md`** — 11 sektör × kritik sayfa regresyon matrisi + i18n leak guard

Bu 4 dosyayı yazıp onay isteyeceğim. Onay sonrası v7.1 branch açılır ve faz faz commit edilir.
