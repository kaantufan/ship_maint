# Sprint S1 — Revize Plan (Sprint D Çakışma Analizi Sonrası)

**Tarih:** 3 Mayıs 2026 öğleden sonra
**Önceki HEAD:** `5f81239` (S0 deploy)
**Kaynak audit:** `NERYTH_UX_UI_AUDIT_REPORT.md` Sprint S1 (9 task)
**Sprint D commit ref:** c451746/f78f11e/6a11999/e2a9dd5/d5853a5/79b74e5/76fda53/065fc99

## TLDR

Audit S1 9 task → 2 ✅ done (Sprint D yapmış), 3 🟡 partial (kısmı kaldı), 4 ✅ yeni + 1 yeni P0 visual'dan. **Revize S1 = 6 efektif task ~12-15 saat.**

---

## Çakışma Matrisi

### ✅ DONE — drop (Sprint D zaten yaptı)

| S1 # | Task | Yapan Sprint D commit |
|------|------|----------------------|
| **T9** Sidebar tüm itemlar TR | Visual test confirmed: ANA MENÜ/YÖNETİM section + Panel/İş Emirleri/Bakım/Filo/Tesisler/Envanter/Tedarikçiler/Kılavuzlar/Sertifikalar/Personel/Ayarlar | f78f11e Item-3 (useTerminology hook → 22 terim × 11 locale) |
| **T11** Facility/System/Part → Tesis/Sistem/Parça | useTerminology i18n binding ile geliyor | f78f11e Item-3 |

### 🟡 PARTIAL — kalan iş var

| S1 # | Audit içerik | Sprint D karşılığı | Kalan iş |
|------|-------------|-------------------|---------|
| **T10** "Tümü Facilities" → "Tüm Tesisler" 5+ sayfa | Filtre dropdown placeholders | useTerminology `t.facilities` çoğu yere yansıyor (PO confirmed) | **Audit eksik:** /maintenance, /certificates, /facilities, /surveys gibi sayfalarda inline `'Tümü Facilities'` hardcoded var olabilir. Grep ile bul, t() ile sarmal. ~1 saat. |
| **T12** Settings Reset/Save + tablo seedi | "Reset to Default/Save" buton EN, tablo data EN (Building/Facility/Office/Vessel/Warehouse/Workshop) | Item-6 toast/RANK_PERMISSIONS yaptı, ama "Reset/Save" buton + seed yapmadı | (a) Settings → Terminoloji tab "Reset to Default/Save" buton i18n. (b) Backend `prisma/seed.ts` facility types TR seed (Building→Bina, Office→Ofis, Vessel→Gemi, Warehouse→Depo, Workshop→Atölye). ~2 saat. |
| **T17** i18n CI test (untranslated keys fail build) | Yeni script + CI hook | `scripts/check-i18n-parity.js` mevcut ama CI'a hook'lu mu bilinmiyor | (a) Script'i aç, key parity check güçlendir. (b) `.github/workflows/ci.yml`'a step ekle: `node scripts/check-i18n-parity.js --fail-on-missing`. (c) S0 + S1'in TR-only key'lerini 10 locale'e EN fallback ile ekle. ~3-4 saat. |

### ✅ YENİ — Sprint D yapmadı, S1'de yapılacak

| S1 # | Task | Etki | Effort |
|------|------|------|--------|
| **T13** Welcome modal redesign (skip-able, sadece ilk login) | Audit'te P1; OnboardingTour zaten var ama "Atla" CTA + "sadece dashboard" trigger düzelt | 2h |
| **T14** Ctrl+K palette komut adları TR | CommandPalette.tsx — visual test sırasında görüldü EN ('Suppliers', 'Manuals', vs.) | 2h |
| **T15** Sayfa başlıkları (My Account/Inventory/Suppliers/Manuals/Personnel) | Breadcrumb component'i sayfa başına hardcoded EN. Visual test'te /account breadcrumb "My Account" EN | 2-3h |
| **T16** "pcs" → "adet" + birimler | Inventory tablo BİRİM kolonu | 1h |

### 🔴 YENİ P0 (visual test'ten ortaya çıktı, audit'te eksik)

| # | Task | Etki | Effort |
|---|------|------|--------|
| **NEW-T18** Compliance ana view i18n (currentFacility set durumda) | Sprint D Item-5 sadece empty/error state TR'ledi. Ana view (frameworks list + KPI labels: "Compliance/Overall Compliance/Active Frameworks/Critical Issues/No compliance frameworks/Action Required/View Details") tamamen EN | 2h |

---

## Revize S1 — Efektif Task Listesi

| Sıra | Task | Effort | Kaynak |
|------|------|--------|--------|
| 1 | **T17** i18n CI test (KRİTİK altyapı, S0 i18n warning'lerini de kapatır) | 3-4h | Audit S1-T17 |
| 2 | **T18 NEW** Compliance ana view i18n | 2h | Visual test bulgusu |
| 3 | **T15** Sayfa başlıkları (My Account/Inventory/Suppliers/Manuals/Personnel) | 2-3h | Audit S1-T15 |
| 4 | **T14** Ctrl+K palette TR | 2h | Audit S1-T14 |
| 5 | **T13** Welcome modal CTA redesign | 2h | Audit S1-T13 |
| 6 | **T10** "Tümü Facilities" sweep (kalan inline'lar) | 1h | Audit S1-T10 |
| 7 | **T16** "pcs" → "adet" | 1h | Audit S1-T16 |
| 8 | **T12** Settings Reset/Save buton + seed TR | 2h | Audit S1-T12 |
| **TOPLAM** | | **15-17 saat** | (orijinal 23h tahmin → ~%30 tasarruf) |

---

## Önerilen Sıralama (dependency-aware)

```
T17 (i18n CI test) ÖNCE — sonraki task'ların TR-only ekleyişlerini katlanmaz hale getirir.
  └─ Diğer task'ların TR locale'e ekledikleri 10 locale'e propagate edilmeli (CI fail önce)
     ├─ T18 (Compliance ana view) — büyük i18n batch
     ├─ T15 (Sayfa başlıkları)
     ├─ T14 (Ctrl+K palette)
     ├─ T13 (Welcome modal)
     ├─ T10 (Tümü Facilities sweep)
     ├─ T16 (pcs → adet)
     └─ T12 (Settings Reset/Save + seed)
```

T17 önce yapılırsa diğerleri "untranslated key" CI hatasıyla zorlanır → otomatik kalite kontrol.

---

## Yasak Bölgeler (S0'dan devam)

- ❌ docker-compose / Caddy / tenantResolver / Vitest test infra
- ❌ God Dashboard (admin.neryth.com)
- ❌ AI/RAG (Phase 6-8 ayrı)
- ❌ Brand color (turkuaz korunacak — Sprint D Item-1'i bozma)

## Sandbox Öğrenimleri (S0'dan)

- Sandbox bash mount cache büyük JSON dosyalarda STALE olabilir
- Read/Edit/Grep tool live görür → tercih edilmeli
- Build PWA SW cache aggressive — `caches.delete()` + SW unregister test sırasında gerek
- Lokal commit + push first (memory feedback), sunucu ben SSH ile pull

---

**Onay alındığında T17 ile başla.**
