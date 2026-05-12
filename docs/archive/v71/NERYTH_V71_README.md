# Neryth V7.1 — Sektör-Aware UI Refactor — Plan Paketi
**Tarih:** 2026-05-06  
**Durum:** Audit + plan tamamlandı, **Kaan onayı bekleniyor**.  
**Branch hedefi:** `v7.1`

---

## TL;DR — Sorun Ne, Çözüm Ne?

**Sorun:** Manufacturing sektöründeki tesise geçince Dashboard hâlâ **"Filo Genel Görünümü"** ve KPI **"TOPLAM GEMİ"** yazıyor. Sebep: V5'ten kalan Maritime-coupled i18n key'leri ve `Dashboard.tsx`'in `useTerminology` hook'unu kullanmaması. Görsel kanıt: `app.neryth.com` Manufacturing tesisinde her şey "Filo/Gemi" (semihkarakaya47@gmail.com ile doğrulandı).

**Çözüm:** 8 fazlı, 5–7 günlük refactor. Yeni branch `v7.1`. Backend zaten sektör tanıyor, sadece frontend ve dashboard endpoint'i sektör-aware hale getiriliyor.

---

## Plan Paketi — 4 Doküman

1. **[Audit Raporu](./NERYTH_V71_AUDIT_REPORT.md)** — bulguların tamamı, file:line referansları, kök neden analizi.
2. **[Sektörel Terminoloji Matrisi](./NERYTH_V71_SECTOR_TERMINOLOGY_MATRIX.md)** — 11 sektör × 30+ terim, sidebar/dashboard/widget matrisleri, locale-aware namespace tasarımı.
3. **[Implementation Planı](./NERYTH_V71_IMPLEMENTATION_PLAN.md)** — 8 faz, 10 commit, branch stratejisi, rollback prosedürü, risk noktaları.
4. **[Test Planı](./NERYTH_V71_TEST_PLAN.md)** — Vitest + snapshot + integration + i18n leak guard + E2E manuel 13 adım.

---

## Ana Bulgular Özet

### ✅ Mevcut iskelet doğru
- Prisma `Sector` enum 11 sektör tanımlı
- `backend/src/config/sectorPresets.ts` — terminology + features + facility/maintenance types
- `frontend/src/hooks/useTerminology.ts` — 3-katmanlı fallback (locale → sector override → user override)
- `FacilitySwitcher` → `useFacilityStore.currentFacility.sector` → store update doğru
- `Layout.tsx` Sidebar `t.facilities`/`t.workOrders`/`t.maintenance` → sektör-aware (kısmen)

### ❌ Eksik ve hatalı
- **Dashboard.tsx 4 satır** sektör-coupled hardcoded i18n key (`fleetOverview`, `totalVessels`, `fleetHealth`, `nav.fleet`)
- **i18n locale değerleri** Maritime kelimeleriyle doldurulmuş (örn. `dashboard.fleetOverview = "Filo Genel Görünümü"`); 11 sektör için locale-aware override eksik (sadece MARITIME tam, AVIATION/TRANSPORTATION kısmi)
- **Backend dashboard endpoint** sektör-aware response döndürmüyor; frontend `stats.totalVessels` arıyor → her zaman 0 (stub)
- **Widget kompozisyonu statik** — Manufacturing tesisinde de FleetHealthMap/SensorLiveChart render ediliyor
- **Sidebar registry yok** — sektörel item görünürlük/sıralama hard-code

### 📊 Hardcoded leak sayıları (locale dosyalarında)

| Locale | "Filo" | "Gemi" | "Maritime/Vessel/Ship" |
|---|---|---|---|
| tr.json | 17 | 5 | 6 |
| en.json | 3 | 1 | 9 |
| es/de/ru/zh.json | 3 | 1 | 9 |
| ar/fr/ja/ko/pt.json | 0 | 0 | 8 |

---

## Proposed Implementation — 8 Faz

```
F1 Foundation       → i18n locale × 11 sektör × 11 anahtar override
F2 Dashboard.tsx    → useTerminology migration, hardcoded key kaldırma
F3 Backend KPI      → /api/dashboard/stats sektör-aware response
F4 Sidebar Registry → config-driven sector visibility + pinning
F5 Widget Registry  → 6 yeni sektör-özel widget (mock data)
F6 Page Migration   → Reports/Compliance/Settings/Onboarding useTerminology
F7 CI Leak Guard    → i18n leak script + 22 sektör snapshot
F8 E2E + Deploy     → 11-sektör smoke + production
```

**Süre:** 5–7 gün, 10 commit.

---

## Kaan'dan Beklenen Kararlar (onay)

Implementasyona başlamadan önce şu sorulara yanıt almam gerekiyor:

1. **Branch ismi**: `v7.1` (basit, semver) mi yoksa `feature/sector-aware-ui` (descriptive) mi?
2. **Backend response formatı**: Yeni `kpis: [...]` array mi, yoksa eski flat field düzeni korunup frontend'de switch mi? (Önerim: yeni array, geriye uyumlu `?legacy=true`.)
3. **Yeni widget'lar (OEEDashboard, NetworkUptimeBoard, vb.)**: V7.1'de **mock data** ile iskelet mi, yoksa V7.2'ye **erteleyip** sadece terminology refactor mi? (Önerim: mock data, gerçek backend bağlantısı V7.2'de.)
4. **MARITIME tesis listesi**: `/fleet` altında gemi listesi mi (mevcut), yoksa `/facilities` ayrı kalsın mı? (Önerim: MARITIME ve AVIATION'da `/fleet` ana, `/facilities` gizli.)
5. **CI**: i18n leak guard CI'a eklensin mi, yoksa pre-commit hook olarak mı? (Önerim: CI'a, blocking step.)
6. **Production deploy**: F8 sonu mu, yoksa F4-F5'i staging'de denedikten sonra prod mu? (Önerim: F8 sonu prod, ara fazlar lokal smoke.)
7. **Locale dosyaları çeviri**: 11 sektör × 11 anahtar × 6 dil = 726 değer. Hepsini ben mi türetiyim (Türkçe + EN sektör presets'ten), yoksa AR/FR/JA/KO/PT'yi V7.2'ye mi ertele?

---

## Kanıt Görselleri

Test hesabıyla `app.neryth.com` ekran görüntüleri F8 smoke raporunda olacak. Audit sırasında alınan ekran görüntüleri:

- Login ekranı (TR locale, autofill mevcut) ✓
- Dashboard ekranı (Manufacturing tesisi, "Filo Genel Görünümü" + "TOPLAM GEMİ" leak görsel) ✓
- İş Emirleri ekranı (sektör-bağımsız, OK) ✓

---

## Bir Sonraki Adım

Yukarıdaki **7 onay sorusuna** yanıtın gelince:
1. Lokal repo temizliği (`git restore .claude/`)
2. v7.1 branch açma + push
3. F1 commit'iyle başla

Bekliyorum abi. 🚢→🏭→📡 (sektör-aware geçiş)
