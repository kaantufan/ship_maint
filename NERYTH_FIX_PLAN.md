# Neryth V6 — Bug Fix Düzenleme Planı
**Tarih:** 2026-04-10
**Kaynak:** NERYTH_BUG_REPORT.md (42 test, 22 fail, 3 blocked)
**Strateji:** 5 Sprint — Öncelik bazlı, cascade bug'ları zincirleme çöz

---

## Genel Bakış

| Sprint | Odak | Bug Sayısı | Tahmini Süre |
|--------|------|------------|--------------|
| Sprint 1 | Ship Blockers (P0) | 2 (+2 cascade) | 1 gün |
| Sprint 2 | Data Isolation & V6 Core (P1) | 3 | 1 gün |
| Sprint 3 | UI/UX & Navigation Fixes (P2a) | 5 | 1 gün |
| Sprint 4 | i18n Kapsamlı Geçiş (P2b) | 5 | 1 gün |
| Sprint 5 | Polish & Validation (P3) | 2 | 0.5 gün |
| **TOPLAM** | | **19 bug** | **~4.5 gün** |

---

## Sprint 1 — Ship Blockers (P0)
> **Hedef:** Sistemi temel düzeyde çalışır hale getir. Bu sprint bitmeden diğerlerine geçilmez.

### 1.1 BUG-001: Parts API 500 Error (CRITICAL)
**Dosyalar:**
- `backend/src/routes/parts.ts` — POST endpoint
- `backend/src/services/partsService.ts` — create logic
- `prisma/schema.prisma` — Part model ilişkileri

**Analiz:**
V6 schema migration sonrası Part modeline yeni zorunlu alanlar eklenmiş olabilir (facilityId, sectorType vb.) ama POST endpoint bu alanları göndermiyordur.

**Fix Adımları:**
1. `prisma/schema.prisma` üzerinde Part modelini incele — V6'da eklenen yeni non-nullable alanları tespit et
2. `partsService.ts` create fonksiyonunda eksik alanları mapple
3. POST endpoint'ine facility context'i middleware'den aktar (`req.facilityId`)
4. Backend type check: `npx tsc --noEmit`
5. Test: `POST /api/parts` ile part oluşturabildiğini doğrula

**Cascade Etkisi:** Çözülünce BUG-003 (0 parts) ve BUG-009 (maintenance blocked) otomatik düzelir.

---

### 1.2 BUG-008: Personnel Approve/Activate Mekanizması (CRITICAL)
**Dosyalar:**
- `backend/src/routes/users.ts` veya `personnel.ts` — yeni endpoint gerekli
- `backend/src/services/userService.ts` — approve logic
- `frontend/src/pages/PersonnelDetail.tsx` — Approve butonu
- `backend/src/middleware/requireRole.ts` — ADMIN+ yetki kontrolü

**Fix Adımları:**
1. Backend: `PATCH /api/users/:id/approve` endpoint'i ekle
   - Yetki: ADMIN veya üstü
   - İşlem: `status: PENDING → APPROVED`, `emailVerified: true`
   - Tenant isolation kontrolü
2. Frontend: PersonnelDetail sayfasına "Onayla" butonu ekle
   - Sadece `status === 'PENDING'` durumunda görünsün
   - Onay sonrası listeyi refresh et
3. Opsiyonel: Personnel listesinde toplu onay (bulk approve) butonu
4. i18n: "Onayla" / "Approve" çeviri key'i ekle

**Test:** Worker oluştur → Admin olarak onayla → Worker ile login dene

---

### Sprint 1 Tamamlanma Kriteri
- [ ] `POST /api/parts` 201 döner
- [ ] Fleet kartlarında parts sayısı > 0 görünür (BUG-003 ✓)
- [ ] Maintenance kaydı oluşturulabilir (BUG-009 ✓)
- [ ] Admin, PENDING worker'ı onaylayabilir
- [ ] Onaylanan worker login olabilir
- [ ] `npx tsc --noEmit` — 0 error

---

## Sprint 2 — Data Isolation & V6 Core (P1)
> **Hedef:** V6'nın temel vaatlerini çalıştır: facility isolation, doğru sector gösterimi

### 2.1 BUG-006: Work Order Facility Isolation (HIGH — DATA LEAK)
**Dosyalar:**
- `backend/src/routes/workOrders.ts` — GET list query
- `backend/src/services/workOrderService.ts` — list fonksiyonu
- `frontend/src/pages/WorkOrders.tsx` — facility filter default değeri

**Fix Adımları:**
1. Backend: `getWorkOrders` query'sine `facilityId` filtresi ekle
   - Admin: seçili facility veya "All" (kendi tenant'ı içinde)
   - Non-admin: SADECE atanmış facility'ler
   - `req.facilityId` middleware'den al
2. Frontend: "All Facilities" filter'ını non-admin rollerden kaldır
3. Default filter: aktif facility context'ine otomatik set et

**RBAC Kontrolü:** TECHNICIAN ve VIEWER rollerinin sadece kendi facility WO'larını gördüğünü test et.

---

### 2.2 BUG-002: Sector Gösterimi "General" Sorunu (HIGH)
**Dosyalar:**
- `frontend/src/pages/Stations.tsx` — facility card rendering
- `frontend/src/components/FacilitySwitcher.tsx` — dropdown rendering
- `backend/src/routes/facilities.ts` — GET response'da sector alanı

**Fix Adımları:**
1. Backend: Facility GET endpoint'inin response'unda `sector` alanını kontrol et
2. Frontend: Stations page'de `facility.facilityType` yerine `facility.sector` kullan
3. FacilitySwitcher'da aynı düzeltmeyi uygula
4. Sector badge'ları için renk mapping'i: MARITIME=mavi, HEALTHCARE=kırmızı, ENERGY=yeşil, vb.

---

### 2.3 BUG-015: Facility Switcher'da Eksik Tesisler (HIGH)
**Dosyalar:**
- `frontend/src/components/FacilitySwitcher.tsx` — query/filter logic
- `backend/src/routes/facilities.ts` — list endpoint

**Fix Adımları:**
1. Backend: Facilities list query'sini incele — sector/facilityType null filtresi var mı?
2. "Test Gemi" ve "Tuzla Shipyard Dock-A" için DB kayıtlarını kontrol et
3. Query'den gereksiz filter'ları kaldır — tüm aktif facility'ler listelenmeli
4. Frontend: Switcher dropdown'unda tüm facility'lerin göründüğünü doğrula

---

### Sprint 2 Tamamlanma Kriteri
- [ ] WO listesi seçili facility'ye göre filtreleniyor
- [ ] Non-admin kullanıcı başka facility WO'larını göremez
- [ ] Her facility kartında doğru sector etiketi görünüyor (MARITIME, HEALTHCARE, vb.)
- [ ] Facility switcher'da 9/9 tesis listeleniyor

---

## Sprint 3 — UI/UX & Navigation Fixes (P2a)
> **Hedef:** Kullanıcı deneyimini düzelt, navigasyon sorunlarını gider

### 3.1 BUG-016: /dashboard Route 404 Sorunu
**Dosya:** `frontend/src/router.tsx` veya `App.tsx` — route tanımları

**Fix:** `/dashboard` path'ini root `/` ile aynı component'e yönlendir (redirect veya alias).

---

### 3.2 BUG-004: Breadcrumb'da UUID Gösterimi
**Dosya:** `frontend/src/components/Breadcrumb.tsx`

**Fix:**
1. URL'deki UUID segmentini tespit et (regex: `/^[0-9a-f-]{36}$/`)
2. UUID segmentini facility name'e resolve et (context veya cache'den)
3. Veya UUID segmentini breadcrumb'dan tamamen gizle

---

### 3.3 BUG-005: Fleet Card Opacity Animasyonu
**Dosya:** `frontend/src/pages/Fleet.tsx` veya ilgili CSS/component

**Fix:**
1. IntersectionObserver animasyonunu bul
2. İlk render'da viewport'ta olan kartlar için `opacity: 1` başlangıç değeri ekle
3. Alternatif: `useEffect` ile mount sonrası tüm görünür kartlara class ekle

---

### 3.4 BUG-007: Assigned Person Dropdown Facility Scope
**Dosyalar:**
- `backend/src/routes/personnel.ts` — list endpoint
- `frontend/src/pages/WorkOrders.tsx` — create modal personnel dropdown

**Fix:** Personnel dropdown API çağrısına `facilityId` query param'ı ekle, backend'de filtrele.

---

### 3.5 BUG-014: Facility Switcher Düşük Kontrast
**Dosya:** `frontend/src/components/FacilitySwitcher.tsx` — dropdown styles

**Fix:** Dropdown item text rengini `text-gray-900` veya benzeri yüksek kontrastlı değere ayarla. Opacity varsa kaldır.

---

### Sprint 3 Tamamlanma Kriteri
- [ ] `/dashboard` route'u çalışıyor
- [ ] Breadcrumb'da UUID yerine tesis adı görünüyor
- [ ] Fleet kartları tam opacity ile render oluyor
- [ ] Assigned Person dropdown'u facility'ye göre filtreleniyor
- [ ] Facility switcher text'i net okunuyor

---

## Sprint 4 — i18n Kapsamlı Geçiş (P2b)
> **Hedef:** Tüm sayfaları tutarlı Türkçe çeviriye kavuştur

### Etkilenen Bug'lar
| Bug | Sayfa | Sorun |
|-----|-------|-------|
| BUG-012 | Surveys | %100 İngilizce |
| BUG-018 | WO Create Modal | Field label'lar İngilizce |
| BUG-017 | WO Stat Cards | Durum etiketleri İngilizce |
| BUG-011 | Certificates | Karışık dil ("Tumu Stations") |
| BUG-019 | WO Form Validation | Hata mesajları eksik (i18n ile birlikte) |

### Toplu Fix Stratejisi

**Dosyalar:**
- `frontend/src/i18n/locales/tr.json` — ana Türkçe çeviri dosyası
- İlgili her sayfa component'i — hardcoded string'leri `t()` ile değiştir

**Adımlar:**
1. `tr.json` dosyasını aç, eksik key'leri tespit et
2. Surveys modülü çevirilerini ekle:
   ```json
   "surveys": {
     "title": "Anketler",
     "noSurveys": "Henüz anket bulunamadı",
     "addFirst": "İlk Anketi Ekle",
     "startAdding": "Yeni bir anket ekleyerek başlayın"
   }
   ```
3. Work Order modal field label'larını i18n key'lerine çevir:
   - "Title" → `t('workOrders.fields.title')`
   - "Type" → `t('workOrders.fields.type')`
   - "Priority" → `t('workOrders.fields.priority')` vb.
4. WO stat card label'larını çevir:
   - "Draft" → "Taslak", "Open" → "Açık", "In Progress" → "Devam Ediyor"
   - "Completed (30d)" → "Tamamlanan (30g)", "Overdue" → "Gecikmiş"
5. Certificates filter: "Tumu Stations" → `t('common.allStations')` = "Tüm İstasyonlar"
6. BUG-019: Form validation mesajlarını i18n ile ekle:
   - `t('validation.required', { field: t('workOrders.fields.title') })`
   - Kırmızı border + error text görsel feedback

**i18n Audit Checklist:**
- [ ] Her sayfada hardcoded string taraması yap
- [ ] `t()` kullanılmayan string'leri tespit et
- [ ] `tr.json` key coverage: tüm sayfalar için section olduğunu doğrula

---

### Sprint 4 Tamamlanma Kriteri
- [ ] Surveys sayfası tamamen Türkçe
- [ ] WO create modal tamamen Türkçe
- [ ] WO stat card'ları Türkçe
- [ ] Certificates filter tutarlı dil
- [ ] Form validation hataları görsel olarak gösteriliyor
- [ ] `tr.json` içinde orphan/eksik key yok

---

## Sprint 5 — Polish & Low Priority (P3)
> **Hedef:** Son rötuşlar

### 5.1 BUG-010: Breadcrumb Büyük Harf
**Dosya:** `frontend/src/components/Breadcrumb.tsx`

**Fix:** Route segment'lerini capitalize et: `segment.charAt(0).toUpperCase() + segment.slice(1)`

### 5.2 BUG-013: Settings Tablo Header Çevirileri
**Dosyalar:**
- `frontend/src/pages/Settings.tsx` — tablo header'ları
- `frontend/src/i18n/locales/tr.json` — settings key'leri

**Fix:** "Name" → "Ad", "Level" → "Seviye", "Description" → "Açıklama", "Permissions" → "İzinler"

---

### Sprint 5 Tamamlanma Kriteri
- [ ] Breadcrumb'lar capitalize
- [ ] Settings tablosu Türkçe

---

## Ekstra Notlar

### Backend package.json JSON Hatası
Bug raporunda not edilmiş: `backend/package.json` dosyasında JSON syntax hatası var. Sprint 1 öncesi bu düzeltilmeli — `npm`/`node` komutları çalışmıyor.

### Cascade Bağımlılık Grafiği
```
BUG-001 (Parts 500)
  ├── BUG-003 (0 parts görünüyor)
  └── BUG-009 (Maintenance oluşturulamıyor)

BUG-008 (Personnel PENDING)
  └── Role-based access testi bloke
```

### Test Stratejisi
Her sprint sonunda:
1. `cd backend && npx tsc --noEmit` — 0 error
2. `cd frontend && npx tsc --noEmit && npm run build` — 0 error
3. Chrome'da ilgili sayfaları manuel test et
4. Console'da 500/error olmaması

### Kullanılacak Agent'lar
| Sprint | Primary Agent | Gate |
|--------|--------------|------|
| Sprint 1 | neryth_fixer (A2) | fixer_control (A4) |
| Sprint 2 | neryth_fixer (A2) + neryth_cybersec (A3) | fixer_control (A4) |
| Sprint 3 | neryth_ux (A6) | fixer_control (A4) |
| Sprint 4 | neryth_fixer (A2) | fixer_control (A4) |
| Sprint 5 | neryth_fixer (A2) | — |
