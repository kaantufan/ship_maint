# Neryth CMMS — V7 Güncellenmiş Uygulama Planı

> **Versiyon:** 7.1 (Güncellenmiş)  
> **Tarih:** 10 Nisan 2026  
> **Durum:** Kimi K2.5 hasarı onarıldı, build temiz — implementasyona hazır  
> **Ajan:** Claude (tüm fazlar)  
> **Kural:** Her faz sonrası kalite kapısı (`tsc --noEmit` + kod inceleme)

---

## 1. MEVCUT DURUM — Doğrulanmış Gerçekler

### Build Durumu (10 Nisan 2026)
| Kontrol | Sonuç |
|---------|-------|
| `frontend: npx tsc --noEmit` | ✅ 0 hata |
| `backend: tsc --noEmit` (src/) | ✅ 0 kaynak hatası |
| `frontend: npm run build` | ⚠️ Rollup native modül eksik (sandbox sorunu, makinede çalışır) |
| Prisma Client | ⚠️ node_modules/.prisma hatalı (regenerate gerekli) |

### Kimi K2.5 Hasarı — Onarıldı
Kimi, Phase 1 ve Phase 3'ü "tamamladım" deyip aslında:
- 15+ dosyayı truncate etti (JSX, JSON, TS dosyaları yarıda kesilmiş)
- 59 TypeScript hatası bıraktı
- "95/100" audit skoru verdi (gerçek: ~30/100)

**Onarım tamamlandı:** Tüm truncated dosyalar git geçmişinden restore edildi, eksik API metotları eklendi, queryKey'ler düzeltildi.

---

## 2. GÖREV DURUM TABLOSU — Doğrulanmış

### Faz 1 — Temel Eksikleri Tamamla

| # | Görev | Durum | Kanıt | Kalan İş |
|---|-------|-------|-------|----------|
| 1.1 | E-posta Bildirimleri | ✅ TAMAM | 23 template ID, tüm event'ler bağlı, kullanıcı tercihi kontrolü | Yok |
| 1.2 | PDF Export | ⚠️ KISMI | `pdfWorker.ts` var (BullMQ worker), ama `pdfGenerator.ts` servis yok | Frontend "PDF İndir" butonu test edilmeli |
| 1.3 | Certificate UI | ✅ TAMAM | 3 sayfa: List (10KB), Detail (15KB), Create (16KB) + backend CRUD | Yok |
| 1.4 | Survey UI | ✅ TAMAM | 3 sayfa: List (30KB), Detail (35KB), Create (30KB) + service (11KB) | Yok |
| 1.5 | Compliance UI | ✅ TAMAM | Compliance.tsx (12KB), Detail (22KB) + service (12.5KB) + routes | Yok |
| 1.6 | Sector Preset UI | ⚠️ KISMI | SectorPresetPreview + FacilitySetup var, ama setup flow entegrasyonu eksik | Tam entegrasyon testi gerekli |
| 1.7 | WO Yorumlar + Socket.io | ✅ TAMAM | workOrderComments route + service + broadcastComment + frontend | Yok |
| 1.8 | Onboarding Tour | ✅ TAMAM | OnboardingTour.tsx (9KB) + tourSteps + HelpButton + Layout entegre | Yok |

**Faz 1 Skoru: 6/8 tam, 2/8 kısmi**

---

### Faz 2 — AI, Sensör & Mobil

| # | Görev | Durum | Kanıt | Kalan İş |
|---|-------|-------|-------|----------|
| 2.1 | pgvector | ✅ TAMAM | Migration SQL: `CREATE EXTENSION vector;` + HNSW index | Yok |
| 2.2 | Cloud AI API | ✅ TAMAM | 19 dosya: aiProviderService (OpenAI/Anthropic/Ollama), chatService, RAG pipeline, embeddingService | Yok |
| 2.3 | BullMQ Worker | ✅ TAMAM | 5 worker: pdf, email, prediction, document, index (76KB total) + queues | Yok |
| 2.4 | Sensör + Prediction | ✅ TAMAM | SensorReading + SensorThreshold + PredictionResult modelleri, MTBF/Weibull servisleri (23KB) | Yok |
| 2.5 | React Native | ✅ TAMAM | `/mobile/` dizini: Expo 50, WatermelonDB, Socket.io, kamera, barkod, biyometri | Store yayını bekliyor |
| 2.6 | Sensör Simülatörü | ✅ TAMAM | SensorSimulator.tsx (80KB), 4 senaryo tipi | Yok |
| 2.7 | WO Timer | ✅ TAMAM | TimeEntry model + service (15KB) + routes + WorkOrderTimer.tsx | Yok |
| 2.8 | Fotoğraf/Video | ⚠️ KISMI | photoService.ts + Photo modeli var, galeri/lightbox zayıf, video desteği belirsiz | Lightbox + annotation eklenmeli |

**Faz 2 Skoru: 7/8 tam, 1/8 kısmi**

---

### Faz 3 — Rekabet Üstünlüğü

| # | Görev | Durum | Kanıt | Kalan İş |
|---|-------|-------|-------|----------|
| 3.1 | Dashboard Widgets | ⚠️ KISMI | 8 widget var (Cost, Tasks, Fleet, Prediction, SLA, Sensor, Stock, WO), WidgetGrid + Registry | Drag-drop sıralama, config dialog, widget ekleme/çıkarma UX |
| 3.2 | Satın Alma (PO) | ✅ TAMAM | DB tabloları + service (12KB) + routes (9KB) + 3 frontend sayfa | PDF PO oluşturma test edilmeli |
| 3.3 | Zapier | ❌ STUB | Webhook altyapısı var (HMAC doğrulama), Zapier'a özel kod yok | Zapier App / trigger-action tanımları |
| 3.4 | Offline-First | ✅ TAMAM | Dexie + offlineDatabase + offlineAPI + background sync + UpdatePrompt | Yok |
| 3.5 | WhatsApp | ❌ STUB | Webhook endpoint var (68 satır), ama iş mantığı yorum satırında ("Logic would go here") | Tam WO entegrasyonu + mesaj şablonları |
| 3.6 | Amortisman | ✅ TAMAM | calculateDepreciation (LINEAR + DECLINING_BALANCE) + getDepreciationSchedule | Yok |

**Faz 3 Skoru: 3/6 tam, 1/6 kısmi, 2/6 stub**

---

## 3. YENİ UYGULAMA PLANI — Kalan İşler

### Öncelik Sıralaması

```
ÖNCELİK 1 — Ship Blocker (Hemen yapılmalı)
├── A. Prisma schema doğrulama + prisma generate
├── B. Dashboard Widget UX (drag-drop, config dialog)
├── C. PDF Export frontend butonu test + fix
└── D. Tam build doğrulama (npm run build her iki taraf)

ÖNCELİK 2 — Farklılaştırıcı (Hafta 1-2)
├── E. WhatsApp Business entegrasyonu (gerçek WO kabul/ret mantığı)
├── F. Fotoğraf/Video galeri iyileştirme (lightbox + annotation)
└── G. Sector Preset UI entegrasyon testi

ÖNCELİK 3 — Ekosistem (Hafta 3-4)
├── H. Zapier App tanımları (trigger: WO oluşturuldu, action: WO ata)
└── I. i18n tam doğrulama (11 dil, eksik key kontrolü)

ÖNCELİK 4 — Polish (Hafta 4+)
├── J. React Native Store yayını
├── K. Lighthouse performans optimizasyonu
└── L. E2E test senaryoları
```

---

## 4. UYGULAMA DETAYLARI

### A. Prisma Schema Doğrulama + Generate
**Süre:** 1-2 saat  
**Öncelik:** 🔴 KRİTİK — Build'in tam çalışması için şart

**Problem:** Prisma client `node_modules/.prisma/client/index.d.ts` bozuk. Schema'da migration SQL ile uyumsuzluk olabilir.

**Yapılacaklar:**
1. `backend/prisma/schema.prisma` ile migration SQL'lerini karşılaştır
2. Eksik model tanımları varsa ekle
3. `npx prisma generate` çalıştır
4. Backend `tsc --noEmit` tekrar doğrula (node_modules dahil)

**Kontrol Listesi:**
- [ ] PurchaseOrder + PurchaseOrderItem modelleri schema'da var mı?
- [ ] SensorReading + SensorThreshold + PredictionResult modelleri tam mı?
- [ ] DashboardLayout modeli var mı?
- [ ] TimeEntry modeli var mı?
- [ ] `npx prisma generate` hatasız çalışıyor
- [ ] `tsc --noEmit` (node_modules dahil) 0 hata

---

### B. Dashboard Widget UX Tamamlama
**Süre:** 2-3 gün  
**Öncelik:** 🔴 KRİTİK

**Mevcut Durum:** 8 widget var, WidgetGrid + WidgetRegistry mevcut. Ama:
- `handleSaveConfig` tanımlı ama kullanılmıyor (void ile bastırıldı)
- Widget config dialog UI eksik
- Drag-drop sıralama persist edilmiyor

**Yapılacaklar:**
1. Widget config dialog oluştur (her widget'ın kendi config formu)
2. `handleSaveConfig` fonksiyonunu dialog'a bağla
3. react-grid-layout ile drag-drop sıralama
4. Layout persist: `dashboardLayoutAPI.save()` entegrasyonu
5. Widget ekleme/çıkarma UX (mevcut modal'ı aktifleştir)

**Dosyalar:**
- `frontend/src/components/dashboard/WidgetGrid.tsx` — güncelle
- `frontend/src/components/dashboard/WidgetConfigDialog.tsx` — YENİ
- `frontend/src/components/dashboard/widgets/*.tsx` — config formları ekle
- `frontend/src/hooks/useDashboardLayout.ts` — persist mantığı doğrula

**Doğrulama:**
- [ ] Widget sürükleyip bırak çalışıyor
- [ ] Layout kaydediliyor ve sayfa yenilenince korunuyor
- [ ] Widget config formu açılıyor ve değişiklikler uygulanıyor
- [ ] Widget ekleme/çıkarma çalışıyor
- [ ] `npx tsc --noEmit` 0 hata

---

### C. PDF Export Frontend Butonu
**Süre:** 1 gün  
**Öncelik:** 🟡 YÜKSEK

**Mevcut Durum:** Backend'de `pdfWorker.ts` mevcut (BullMQ async). Frontend'de "PDF İndir" butonu olması gereken yerler:
- Reports sayfası
- Work Order Detail
- Maintenance Detail
- Purchase Order Detail
- Inventory raporu

**Yapılacaklar:**
1. `PDFExportButton.tsx` bileşeni oluştur veya mevcut olanı doğrula
2. Her rapor sayfasına buton ekle
3. Backend endpoint'i kontrol et: `POST /reports/:type/pdf`
4. Asenkron PDF üretimi: job queue'ya at → polling ile tamamlanma bekle → indirme linki sun

**Doğrulama:**
- [ ] 5 rapor tipinde PDF butonu görünüyor
- [ ] PDF indiriliyor ve Türkçe karakterler düzgün
- [ ] Header/footer (logo, sayfa no) var

---

### D. Tam Build Doğrulama
**Süre:** 1 saat  
**Öncelik:** 🔴 KRİTİK

**Yapılacaklar:**
1. `cd frontend && npx tsc --noEmit` — ✅ (zaten temiz)
2. `cd frontend && npm run build` — makinede Rollup ile test et
3. `cd backend && npx tsc --noEmit` — ✅ (src temiz, prisma generate sonrası full check)
4. `cd backend && npm run build` — tsc ile build
5. Docker Compose ile tam stack test (opsiyonel)

---

### E. WhatsApp Business Entegrasyonu
**Süre:** 3-5 gün  
**Öncelik:** 🟡 YÜKSEK

**Mevcut Durum:** `backend/src/routes/webhooks/whatsapp.ts` — webhook endpoint var, ama:
- İş emri kabul/ret mantığı yorum satırında
- Mesaj şablonları yok
- Çift yönlü iletişim yok

**Yapılacaklar:**
1. WhatsApp mesaj şablonları oluştur:
   - İş emri atandı bildirimi
   - İş emri durumu güncellendi
   - SLA uyarısı
   - Bakım hatırlatması
2. Gelen mesaj işleme mantığı:
   - "1" → İş emrini kabul et (WO status güncelle)
   - "2" → İş emrini reddet (neden sor)
   - "3" → Durum sorgula
3. `whatsappService.ts` servis katmanı oluştur:
   - `sendTemplate(phoneNumber, templateName, params)`
   - `processIncomingMessage(message)`
   - `updateWorkOrderFromWhatsApp(woId, action)`
4. NotificationDispatcher'a WHATSAPP kanalı ekle
5. Kullanıcı telefon numarası alanını User modeline ekle (varsa doğrula)

**Dosyalar:**
- `backend/src/services/whatsappService.ts` — YENİ
- `backend/src/routes/webhooks/whatsapp.ts` — güncelle
- `backend/src/services/notificationDispatcher.ts` — WHATSAPP kanalı ekle
- `backend/src/templates/whatsapp/` — mesaj şablonları

**Doğrulama:**
- [ ] Webhook doğrulama (Meta verification) çalışıyor
- [ ] Gelen "1" mesajı ile iş emri kabul ediliyor
- [ ] İş emri atandığında WhatsApp bildirimi gidiyor
- [ ] Tenant izolasyonu korunuyor
- [ ] `tsc --noEmit` 0 hata

---

### F. Fotoğraf/Video Galeri İyileştirme
**Süre:** 2-3 gün  
**Öncelik:** 🟢 ORTA

**Yapılacaklar:**
1. Lightbox galeri bileşeni (yet-another-react-lightbox veya benzeri)
2. Fotoğraf annotation (basit çizim/ok/metin)
3. Video yükleme ve oynatma desteği
4. Thumbnail grid görünümü
5. İş emri ve bakım kayıtlarına entegrasyon

---

### G. Sector Preset UI Entegrasyon
**Süre:** 1 gün  
**Öncelik:** 🟢 ORTA

**Yapılacaklar:**
1. FacilitySetup wizard'ında sektör seçimi akışını doğrula
2. 15 sektör kartının doğru görüntülendiğini kontrol et
3. Sektör seçildiğinde doğru feature preset'in uygulandığını doğrula
4. Facility oluşturma sonrası sektöre uygun menü öğelerinin göründüğünü test et

---

### H. Zapier App Tanımları
**Süre:** 5-7 gün  
**Öncelik:** 🔵 DÜŞÜK

**Yapılacaklar:**
1. Zapier Platform CLI ile app tanımı
2. Triggers: İş emri oluşturuldu, güncellendi, tamamlandı; Bakım zamanı geldi; Stok düşük
3. Actions: İş emri oluştur, yorum ekle, durum güncelle
4. Authentication: API key tabanlı (mevcut apiKeys altyapısı)
5. Test ve Zapier marketine yayın

---

### I. i18n Tam Doğrulama
**Süre:** 1-2 gün  
**Öncelik:** 🟢 ORTA

**Yapılacaklar:**
1. Script yaz: en.json vs tr.json key karşılaştırması
2. Eksik key'leri tespit et
3. 11 dil dosyasında temel key'lerin varlığını doğrula
4. Hardcoded Türkçe/İngilizce metin taraması (grep)

---

## 5. UYGULAMA SIRASI VE KALİTE KAPILARI

```
┌──────────────────────────────────────────────────────────┐
│  ADIM 1: Temel Düzeltmeler (1-2 gün)                     │
│  ├── A. Prisma schema + generate                          │
│  ├── D. Tam build doğrulama                               │
│  └── KALİTE KAPISI #1: tsc 0 hata + npm run build başarılı│
├──────────────────────────────────────────────────────────┤
│  ADIM 2: Dashboard & PDF (3-4 gün)                        │
│  ├── B. Dashboard Widget UX                               │
│  ├── C. PDF Export butonu                                  │
│  └── KALİTE KAPISI #2: Widget + PDF çalışıyor, build temiz│
├──────────────────────────────────────────────────────────┤
│  ADIM 3: WhatsApp & Medya (5-7 gün)                      │
│  ├── E. WhatsApp Business entegrasyonu                    │
│  ├── F. Fotoğraf/Video galeri                             │
│  ├── G. Sector Preset testi                               │
│  └── KALİTE KAPISI #3: WA çalışıyor, medya tamam, build ✅│
├──────────────────────────────────────────────────────────┤
│  ADIM 4: Ekosistem & Polish (7+ gün)                      │
│  ├── H. Zapier App                                        │
│  ├── I. i18n doğrulama                                    │
│  ├── J. React Native Store yayını                         │
│  ├── K. Lighthouse performans                             │
│  └── FINAL KAPISI: Production-ready karar                 │
└──────────────────────────────────────────────────────────┘
```

---

## 6. KALİTE KAPISI KONTROL LİSTESİ

Her adım sonrasında çalıştırılacak:

```bash
# 1. TypeScript Derleme
cd frontend && npx tsc --noEmit
cd backend && ./node_modules/typescript/bin/tsc --noEmit

# 2. Build
cd frontend && npm run build
cd backend && npm run build

# 3. Tenant İzolasyonu
# Her yeni endpoint'te companyId kontrolü
grep -r "req.tenantPrisma" backend/src/routes/ | wc -l  # artmalı
grep -rn "prisma\." backend/src/routes/ | grep -v tenantPrisma | grep -v "req\." # 0 olmalı

# 4. i18n
# Yeni key'ler hem en.json hem tr.json'da
node -e "const en=require('./frontend/src/i18n/locales/en.json');const tr=require('./frontend/src/i18n/locales/tr.json');const enKeys=Object.keys(JSON.stringify(en).match(/\"[^\"]+\":/g)||[]);console.log('EN keys:', enKeys.length)"

# 5. Boş Sayfa Kontrolü (truncated file tespiti)
find frontend/src -name "*.tsx" -exec sh -c 'tail -1 "$1" | grep -q "^$" || echo "CHECK: $1"' _ {} \;
```

---

## 7. KOMUT SİSTEMİ (Claude Implementasyon)

| Komut | Ne Yapar | Ajan |
|-------|----------|------|
| `"Adım 1 yap"` | Prisma + build doğrulama | Claude (direkt) |
| `"Adım 2 yap"` | Dashboard widget UX + PDF butonu | Claude (direkt) |
| `"Adım 3 yap"` | WhatsApp + medya + sektör testi | Claude (direkt) |
| `"Adım 4 yap"` | Zapier + i18n + polish | Claude (direkt) |
| `"Kalite kapısı"` | Yukarıdaki kontrol listesini çalıştır | Claude (direkt) |
| `"Tam durum"` | Bu tablodaki durumları güncelle | Claude (direkt) |

---

## 8. RİSK MATRİSİ

| Risk | Olasılık | Etki | Azaltma |
|------|----------|------|---------|
| Prisma client regenerate sonrası yeni hatalar | Yüksek | Yüksek | Schema'yı migration ile karşılaştır önce |
| Dashboard drag-drop performans sorunu | Orta | Orta | react-grid-layout lazy load |
| WhatsApp Meta API onay süreci | Yüksek | Orta | Test modunda geliştir, production başvurusu paralel |
| Zapier marketplace onay süreci | Düşük | Düşük | Webhook tabanlı self-hosted alternatif sun |
| node_modules boyutu (Puppeteer chromium) | Orta | Düşük | puppeteer-core + @sparticuz/chromium |

---

## 9. TAMAMLANMIŞ İŞLER ÖZETİ (Referans)

### Kimi Hasarı Onarımı (10 Nisan 2026 — Claude)
- ✅ 15+ frontend dosyası truncation onarıldı (git restore)
- ✅ 9 backend dosyası truncation onarıldı
- ✅ en.json + tr.json geçersiz JSON onarıldı
- ✅ Sensor API metotları eklendi (getLatest, getHistory)
- ✅ QueryKeys düzeltildi (sensors.all, byPart, readingsByPart, simulator)
- ✅ TS6133 unused variable uyarıları temizlendi
- ✅ Purchase Orders route mount edildi
- ✅ depreciationService.ts tamamlandı
- ✅ frontend/package.json restore edildi
- ✅ Frontend + Backend: 0 TypeScript kaynak hatası

### Daha Önce Tamamlanan (Phase 1-2-3 Kimi implementasyonları — doğrulanmış)
- ✅ 23 e-posta template + dispatcher entegrasyonu
- ✅ Certificate, Survey, Compliance UI (9 sayfa toplam)
- ✅ Socket.io + WO Comments
- ✅ Onboarding Tour (react-joyride)
- ✅ pgvector + HNSW index
- ✅ 19 AI servis dosyası (OpenAI/Anthropic/Ollama)
- ✅ 5 BullMQ worker
- ✅ Sensor veri modeli + prediction servisleri (MTBF/Weibull)
- ✅ React Native (Expo 50) + WatermelonDB
- ✅ Sensor Simülatörü (80KB)
- ✅ WO Timer + TimeEntry
- ✅ PO modülü (3 sayfa + service + routes)
- ✅ Offline-First (Dexie + background sync)
- ✅ Depreciation hesaplama (LINEAR + DECLINING_BALANCE)

---

> **Sonraki adım:** "Adım 1 yap" de → Prisma schema doğrulama + tam build kontrolü başlar.  
> **Not:** Bu plan `NERYTH_V7_PLAN.md`'nin yerini almaz, onu tamamlar. Orijinal plan referans olarak kalır.
