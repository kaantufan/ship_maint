# Neryth → Genel Bakım Takip Sistemi Dönüşüm Planı

**Tarih:** 8 Nisan 2026
**Durum:** Onay Bekliyor
**Tahmini Kapsam:** ~80+ dosya, 7 Prisma model silme, 8 enum silme, 37+ dosyada terminoloji güncellemesi

---

## Özet

Projeyi denizcilik-odaklı CMMS'den **çoklu sektör destekli genel bakım takip sistemine** dönüştürme planı. Denizcilik-spesifik modüller tamamen kaldırılacak, Fleet Dashboard genel terminolojiye çevrilecek, veritabanı şeması güncellenecek.

---

## Faz 1: Veritabanı Şeması Temizliği (Prisma)

**Hedef:** Denizcilik-spesifik modelleri ve enum'ları kaldır, genel alanları güncelle.

### Silinecek Modeller (bağımlılık sırasına göre)

| Sıra | Model/Enum | Satır | Bağımlılık |
|------|-----------|-------|------------|
| 1 | User.rankId alanını kaldır | ~320 | Rank'a FK |
| 2 | Rank modeli | 177-202 | User.rankId temizlendikten sonra |
| 3 | Certificate modeli | 990-1020 | Facility.certificates (Cascade) |
| 4 | Survey modeli | 1022-1056 | Facility.surveys (Cascade) |
| 5 | ComplianceCheck modeli | 1102-1129 | ComplianceSection'a bağlı |
| 6 | ComplianceSection modeli | 1081-1100 | ComplianceFramework'e bağlı |
| 7 | ComplianceFramework modeli | 1062-1079 | Company'ye bağlı |
| 8 | CertificateStatus enum | 940-946 | Artık orphan |
| 9 | SurveyType enum | 971-988 | Artık orphan |
| 10 | SurveyStatus enum | 962-969 | Artık orphan |
| 11 | ClassSociety enum | 948-960 | Artık orphan |

### Güncellenecek Modeller

| Model | Değişiklik |
|-------|-----------|
| **Facility** | `flag` alanı kaldır, `identifier` comment'i genelleştir, certificates/surveys/complianceChecks relation'ları kaldır |
| **Company** | certificates/surveys/complianceFrameworks/complianceChecks relation'ları kaldır, ranks relation'ı kaldır |
| **NotificationType** enum | CERTIFICATE_EXPIRING, CERTIFICATE_EXPIRED, SURVEY_DUE, SURVEY_OVERDUE değerlerini kaldır |
| **FacilityType** | İsim değişikliği yok, ama description/comment'lerdeki denizcilik örnekleri güncelle |
| **Department** enum | Kalacak — zaten genel (TECHNICAL, PURCHASING, FINANCE, MANAGEMENT, GENERAL) |

### Migration Komutu
```bash
npx prisma migrate dev --name remove-maritime-modules
```

---

## Faz 2: Backend Route ve Servis Temizliği

### Silinecek/Değişecek Dosyalar

| Dosya | Satır | Aksiyon |
|-------|-------|---------|
| `backend/src/routes/fleet.ts` | 461 | **REFACTOR** — "fleet" → "sites", sertifika/survey alert mantığını kaldır |
| `backend/src/routes/facilities.ts` | 232 | Denizcilik comment'lerini temizle |
| `backend/src/services/demoSeedService.ts` | ~500 | certificate/survey seed verilerini kaldır |
| `backend/src/routes/advancedRoutes.test.ts` | ~568 | Test mock'larından sertifika/survey kaldır |
| `backend/src/routes/documents.test.ts` | — | Sertifika/survey doküman test'lerini güncelle |
| `backend/src/services/seeds.test.ts` | — | Seed test'lerini güncelle |

### Fleet → Sites/Locations Dönüşümü

**Mevcut endpoint'ler:**
```
GET /fleet/overview          → GET /sites/overview
GET /fleet/health-scores     → GET /sites/health-scores
GET /fleet/alerts            → GET /sites/alerts
GET /fleet/comparison        → GET /sites/comparison
```

**Health Score algoritması güncellemesi:**
- ~~+10 per expired certificate~~ → Kaldır
- ~~+2 per expiring certificate~~ → Kaldır
- ~~+8 per overdue survey~~ → Kaldır
- +5 per overdue maintenance → **Kalacak**
- Yeni: +3 per overdue work order → **Ekle**

---

## Faz 3: Frontend Sayfa ve Bileşen Güncellemesi

### Terminoloji Değişiklikleri

| Eski (Denizcilik) | Yeni (Genel) |
|-------------------|-------------|
| Fleet | Sites / Locations |
| Fleet Dashboard | Site Overview |
| Vessel | Facility / Site |
| Ship | Facility |
| Crew | Team / Personnel |
| Captain | Manager |
| Chief Engineer | Lead Technician |
| Deck / Engine Room | Department |
| IMO Number | External ID |
| Flag (bayrak) | — (kaldır) |
| Class Society | — (kaldır) |

### Güncellenecek Sayfa Dosyaları

| Dosya | Satır | Değişiklik |
|-------|-------|-----------|
| `frontend/src/pages/FleetDashboard.tsx` | 367 | Rename → SiteDashboard, tüm "fleet" referanslarını güncelle |
| `frontend/src/pages/FacilityDetail.tsx` | 746 | certificate/survey tab'larını kaldır |
| `frontend/src/pages/Dashboard.tsx` | — | Fleet widget'ını "Sites Overview" yap |
| `frontend/src/pages/Settings.tsx` | — | "Ship" hint'lerini genelleştir |

### Güncellenecek Bileşen Dosyaları

| Bileşen | Değişiklik |
|---------|-----------|
| `HealthScoreGauge.tsx` | Kalacak — label'ları genelleştir |
| `BottomNav.tsx` | "Fleet" → "Sites" |
| `Layout.tsx` | Sidebar "Fleet" → "Sites" |
| `CommandPalette.tsx` | Fleet komutlarını güncelle |
| `StatCard.tsx` | Kalacak — genel |

### API Katmanı

| Dosya | Değişiklik |
|-------|-----------|
| `frontend/src/services/api/dashboard.ts` | fleetAPI → sitesAPI, endpoint yollarını güncelle |

---

## Faz 4: i18n Güncellemesi (11 Dil)

### Değişecek Key'ler (tüm dillerde)

```
nav.fleet → nav.sites
dashboard.fleetOverview → dashboard.sitesOverview
fleet.title → sites.title
fleet.subtitle → sites.subtitle
fleet.healthScore → sites.healthScore
fleet.alerts → sites.alerts
facility.typeHint → "Tesis, fabrika, ofis, depo..." gibi genel örnekler
```

### Dil Dosyaları (11 adet)
`ar.json`, `de.json`, `en.json`, `es.json`, `fr.json`, `ja.json`, `ko.json`, `pt.json`, `ru.json`, `tr.json`, `zh.json`

---

## Faz 5: Test ve Demo Verisi Güncellemesi

- Demo seed'lerden denizcilik verileri kaldır
- Test mock'larını güncelle
- advancedRoutes testlerinden sertifika/survey senaryoları çıkar
- Build ve test komutu çalıştır:
  ```bash
  cd backend && npx tsc --noEmit
  cd frontend && npx tsc --noEmit && npm run build
  cd backend && npx vitest run
  ```

---

## Faz 6: Doğrulama ve Son Kontrol

- [ ] Prisma schema hatasız compile oluyor
- [ ] Backend TypeScript hatasız build oluyor
- [ ] Frontend TypeScript hatasız build oluyor
- [ ] Tüm testler geçiyor
- [ ] "fleet", "vessel", "ship", "maritime", "certificate", "survey", "class society" terimleri kodda kalmamış
- [ ] i18n tüm dillerde tutarlı
- [ ] Navigation ve routing düzgün çalışıyor

---

## Risk Analizi

| Risk | Seviye | Çözüm |
|------|--------|-------|
| Prisma migration hatası | YÜKSEK | Yerel DB backup al, migration test et |
| Frontend build kırılması | ORTA | TypeScript strict mode ile adım adım düzelt |
| i18n eksik key | DÜŞÜK | Tüm dillerde key kontrolü |
| Test coverage düşüşü | ORTA | Kaldırılan modüllerin testleri de kaldır |
| Health score algoritması bozulması | ORTA | Sertifika/survey kaldırınca basitleşecek |

---

## Toplam Etki

- **Silinecek model:** 7 (Rank, Certificate, Survey, ComplianceFramework, ComplianceSection, ComplianceCheck)
- **Silinecek enum:** 4+ (CertificateStatus, SurveyType, SurveyStatus, ClassSociety)
- **Güncellenecek dosya:** ~80+
- **Kaldırılacak kod:** ~2000-3000 satır (denizcilik-spesifik)
- **Net sonuç:** Daha temiz, sektör-bağımsız, genişletilebilir platform
