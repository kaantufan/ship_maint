
# Neryth CMMS — V7 Rekabet Yol Haritası (Tam Planlama Dokümanı)

> **Versiyon:** 7.0  
> **Tarih:** 9 Nisan 2026  
> **Hedef:** Türkiye pazarını egale et, UpKeep & MaintainX'e rakip ol  
> **Toplam Süre:** ~28 hafta (3 faz)  
> **Toplam Görev:** 22  
> **Açık Kaynak Repo:** 38+  
> **Lisans Maliyeti:** 0₺  

---

## İÇİNDEKİLER

1. [Genel Bakış & Mevcut Durum](#1-genel-bakış--mevcut-durum)
2. [Bozuk / Eksik Özellikler Envanteri](#2-bozuk--eksik-özellikler-envanteri)
3. [Bağımlılık Zincirleri](#3-bağımlılık-zincirleri)
4. [Faz 1 — Temel Eksikleri Tamamla (Hafta 1-8)](#4-faz-1--temel-eksikleri-tamamla-hafta-1-8)
5. [Faz 2 — AI, Sensör & Mobil (Hafta 8-20)](#5-faz-2--ai-sensör--mobil-hafta-8-20)
6. [Faz 3 — Rekabet Üstünlüğü (Hafta 20-28)](#6-faz-3--rekabet-üstünlüğü-hafta-20-28)
7. [V7 Komut Sistemi](#7-v7-komut-sistemi)
8. [Risk Matrisi](#8-risk-matrisi)
9. [Test Stratejisi](#9-test-stratejisi)
10. [Açık Kaynak Repo Referans Tablosu](#10-açık-kaynak-repo-referans-tablosu)
11. [Prisma Schema Değişiklikleri](#11-prisma-schema-değişiklikleri)
12. [Kod Örnekleri & Algoritmalar](#12-kod-örnekleri--algoritmalar)
13. [Dosya Yapısı & Konvansiyonlar](#13-dosya-yapısı--konvansiyonlar)

---

## 1. Genel Bakış & Mevcut Durum

### Neryth V6 Durumu (Tamamlanmış)
- Facility-level sector mimarisi (15 sektör)
- 6 rol RBAC (deny-by-default)
- Multi-tenant izolasyon (Prisma tenant extension)
- Checklist Builder, SLA, Fleet, Running Hours, BOM
- White-label (logo, renk, domain)
- Webhook (HMAC + auto-disable)
- 2FA + JWT auth
- 11 dil i18n desteği
- SSE (Server-Sent Events) bildirim altyapısı

### Tam Çalışan Özellikler (25)
Work Orders, Preventive Maintenance, Parts/BOM, Locations/Fleet, Running Hours Tracking, Checklist Builder, SLA Management, Rank System, RBAC (6 rol), Multi-Tenant, Multi-Facility, Sector Presets (backend), White-Label Branding, Dashboard, Reporting (CSV/JSON), Audit Logging, Webhook System, SSE Notifications, User Management, Company Settings, i18n (11 dil), Theme System, Data Import/Export, Request Portal, Rate Limiting

### Kısmen Çalışanlar (5)
- E-posta servisi (var ama tüm event'lere bağlı değil)
- AI/RAG altyapısı (dosyalar var, Ollama bağlantısı çalışmıyor)
- PWA (temel service worker, offline sınırlı)
- Raporlama (sadece CSV/JSON, PDF yok)
- Fotoğraf/Video (yükleme var, galeri/görüntüleme zayıf)

### Bozuk / Hiç Çalışmayan (7)
- pgvector kurulu değil → embedding sütunu devre dışı
- Prediction servisleri → tamamen stub (placeholder)
- Certificate UI sayfaları → hiç yok
- Survey UI sayfaları → hiç yok
- Compliance UI + servis katmanı → DB modeli var, servis ve UI yok
- BullMQ Worker → dependency var, bağlı değil
- Gerçek zamanlı mesajlaşma → hiç yok

---

## 2. Bozuk / Eksik Özellikler Envanteri

| # | Özellik | Durum | Sorun | Çözüm |
|---|---------|-------|-------|-------|
| 1 | pgvector | ❌ DEVRE DIŞI | Extension kurulu değil, embedding sütunu yorum satırında | `CREATE EXTENSION vector;` + migration |
| 2 | AI Chatbot | ❌ STUB | `ollamaService.ts` yerel Ollama gerektirir, SaaS'a uygun değil | Cloud AI API (OpenAI/Anthropic) + LangChain.js |
| 3 | BullMQ Worker | ❌ BAĞLI DEĞİL | Dependency var, worker sınıfı oluşturulmamış | Worker oluştur, job processor bağla |
| 4 | Prediction | ❌ STUB | `predictionService.ts` sadece placeholder yanıt dönüyor | MTBF/Weibull algoritmaları + sensör veri modeli |
| 5 | Certificate UI | ❌ YOK | DB modeli tam (9 klas, 5 durum), UI sayfaları hiç yok | 3 sayfa: List, Detail, Create |
| 6 | Survey UI | ❌ YOK | DB modeli tam (16 tip), UI sayfaları hiç yok | 3 sayfa: List, Detail, Create |
| 7 | Compliance | ❌ YOK | DB modeli var (ISM, SOLAS, MARPOL), servis + UI yok | Service layer + 2 sayfa |
| 8 | E-posta | ⚠️ KISMI | `emailService.ts` var, 15+ event'in sadece birkaçı bağlı | Tüm notification tiplerini EMAIL kanalına bağla |
| 9 | PDF Export | ❌ YOK | `reportEngine.ts` sadece CSV/JSON | Puppeteer ile HTML→PDF |
| 10 | Mesajlaşma | ❌ YOK | İş emri bazlı yorum/tartışma sistemi hiç yok | Socket.io + WorkOrderComment modeli |
| 11 | Mobil App | ❌ YOK | Sadece PWA (Store'da yok) | React Native + Expo |
| 12 | Sensör/IoT | ❌ YOK | Fiziksel donanım yok, veri modeli yok | 3 katmanlı mimari (Manuel/API/Algoritma) |

---

## 3. Bağımlılık Zincirleri

### AI/RAG Zinciri
```
pgvector Kurulumu → Cloud AI API Entegrasyonu → BullMQ Worker Aktifleştirme → Doküman Embedding Pipeline → AI Chatbot Aktif → RAG Çalışır
```

### Kestirimci Bakım Zinciri
```
Sensör Veri Modeli (Prisma) → Sensör API Endpoint → MTBF/Weibull Algoritmaları → Prediction Servisleri → Predictive Dashboard
```

### Mobil Uygulama Zinciri
```
API Stabilizasyonu (Faz 1 sonrası) → React Native Proje Kurulumu → Offline DB (WatermelonDB) → Push Notification → Store Yayını
```

### Bağımsız Görevler (Paralel Yapılabilir)
- PDF Export
- E-posta Bildirimleri
- Sertifika UI
- Survey UI
- Compliance UI
- Socket.io Mesajlaşma
- Sektör Preset UI
- Onboarding Tour

---

## 4. Faz 1 — Temel Eksikleri Tamamla (Hafta 1-8)

**Hedef:** Türkiye pazarını egale etme  
**Görev Sayısı:** 8  
**Özellik:** Tüm görevler bağımsız, paralel yapılabilir  

---

### Görev 1.1: E-posta Bildirimlerini Tüm Event'lere Bağla

**Öncelik:** KRİTİK  
**Süre:** 3-5 gün  
**Bağımlılık:** Yok  

**Neden:** Bakım724, Repairist ve tüm uluslararası rakipler e-posta bildirimi sunuyor. Neryth'te `emailService.ts` var ama `notificationDispatcher.ts` içindeki 15+ bildirim tipinin sadece bir kısmı e-posta kanalına bağlı. Saha yöneticileri sürekli uygulama açmaz.

**Yapılacaklar:**
1. `backend/src/services/notificationDispatcher.ts` aç
2. Her bildirim tipinde `EMAIL` kanalı için `emailService.sendMail()` çağrısı ekle
3. HTML e-posta şablonları oluştur:
   - İş emri atandı / güncellendi / tamamlandı
   - Bakım zamanı hatırlatma
   - SLA ihlali uyarısı
   - Stok düşük bildirimi
   - Sertifika süresi yaklaşıyor
   - Yeni kullanıcı davet
4. `NotificationPreference` tablosundaki kullanıcı tercihine göre gönder
5. Geliştirme ortamında MailHog ile test et

**Dosyalar:**
- `backend/src/services/notificationDispatcher.ts` — mevcut, güncelle
- `backend/src/services/emailService.ts` — mevcut, güncelle
- `backend/src/templates/email/` — YENİ klasör, şablonlar
- `backend/src/templates/email/workOrderAssigned.html` — YENİ
- `backend/src/templates/email/slaViolation.html` — YENİ
- `backend/src/templates/email/maintenanceReminder.html` — YENİ
- `backend/src/templates/email/stockLow.html` — YENİ
- `backend/src/templates/email/certificateExpiring.html` — YENİ

**Kullanılacak Kütüphaneler:**

| Kütüphane | Amaç | GitHub | Stars | Lisans |
|-----------|------|--------|-------|--------|
| **nodemailer** (ÖNERİLEN) | E-posta gönderimi | https://github.com/nodemailer/nodemailer | 16.5k+ | MIT |
| **mjml** | Responsive HTML e-posta şablonu | https://github.com/mjmlio/mjml | 17k+ | MIT |
| **MailHog** (test) | Lokal e-posta test sunucusu | https://github.com/mailhog/MailHog | 14k+ | MIT |

**Kurulum:**
```bash
cd backend
npm install mjml
# MailHog (Docker ile test ortamı)
docker run -d -p 1025:1025 -p 8025:8025 mailhog/mailhog
```

**MJML Şablon Örneği:**
```html
<mjml>
  <mj-body>
    <mj-section background-color="#0f172a">
      <mj-column>
        <mj-image width="150px" src="{{companyLogo}}" />
        <mj-text color="#ffffff" font-size="20px">{{companyName}}</mj-text>
      </mj-column>
    </mj-section>
    <mj-section>
      <mj-column>
        <mj-text font-size="16px">Merhaba {{userName}},</mj-text>
        <mj-text>Size yeni bir iş emri atandı:</mj-text>
        <mj-text font-weight="bold">{{workOrderTitle}}</mj-text>
        <mj-text>Öncelik: {{priority}} | Son Tarih: {{dueDate}}</mj-text>
        <mj-button background-color="#3b82f6" href="{{workOrderUrl}}">
          İş Emrini Görüntüle
        </mj-button>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>
```

**Risk:** Düşük. Mevcut altyapı hazır, sadece bağlantılar eksik.  
**Azaltma:** MailHog ile dev test, production'da SendGrid veya AWS SES.

**Doğrulama:**
- [ ] 15+ bildirim tipi e-posta kanalına bağlı
- [ ] Şablonlar Gmail, Outlook, Apple Mail'de düzgün görünüyor
- [ ] Kullanıcı tercihleri doğru çalışıyor (e-posta kapalıysa gönderilmiyor)
- [ ] TypeScript build hatasız: `cd backend && npx tsc --noEmit`

---

### Görev 1.2: PDF Rapor Dışa Aktarma

**Öncelik:** KRİTİK  
**Süre:** 2-3 gün  
**Bağımlılık:** Yok  

**Neden:** Tüm rakipler PDF desteği sunuyor. Neryth'in `reportEngine.ts` sadece CSV/JSON. Yöneticiler PDF raporu indirip yönetim kuruluna sunar — CSV sunulmaz.

**Yapılacaklar:**
1. `backend/src/services/reportExporter.ts` dosyasına `exportToPDF()` fonksiyonu ekle
2. Rapor HTML şablonu oluştur (mevcut frontend rapor görünümünü baz al)
3. Puppeteer ile HTML → PDF dönüşümü
4. Header/footer (şirket logosu, sayfa numarası, tarih)
5. Frontend'de "PDF İndir" butonu ekle (5 rapor tipi)
6. BullMQ ile asenkron PDF üretimi (büyük raporlar için)

**Dosyalar:**
- `backend/src/services/reportExporter.ts` — mevcut, güncelle
- `backend/src/services/pdfGenerator.ts` — YENİ
- `backend/src/templates/pdf/reportTemplate.html` — YENİ
- `frontend/src/components/reports/PDFExportButton.tsx` — YENİ
- `backend/src/routes/reports.ts` — güncelle (yeni endpoint)

**Kullanılacak Kütüphaneler:**

| Kütüphane | Amaç | GitHub | Stars | Lisans |
|-----------|------|--------|-------|--------|
| **puppeteer** (ÖNERİLEN) | HTML → PDF | https://github.com/puppeteer/puppeteer | 89k+ | Apache-2.0 |
| **puppeteer-report** | Header/footer, sayfa no | https://github.com/PejmanNik/puppeteer-report | 300+ | MIT |
| **pdfmake** (ALTERNATİF) | Headless browser gerektirmez | https://github.com/bpampuch/pdfmake | 11.5k+ | MIT |

**Kurulum:**
```bash
cd backend
npm install puppeteer-core @sparticuz/chromium puppeteer-report
```

**Implementasyon Taslağı:**
```typescript
// backend/src/services/pdfGenerator.ts
import puppeteer from 'puppeteer-core';
import chromium from '@sparticuz/chromium';

export async function generatePDF(htmlContent: string, options?: PDFOptions): Promise<Buffer> {
  const browser = await puppeteer.launch({
    args: chromium.args,
    executablePath: await chromium.executablePath(),
    headless: true,
  });
  
  const page = await browser.newPage();
  await page.setContent(htmlContent, { waitUntil: 'networkidle0' });
  
  const pdf = await page.pdf({
    format: 'A4',
    printBackground: true,
    margin: { top: '2cm', bottom: '2cm', left: '1.5cm', right: '1.5cm' },
    displayHeaderFooter: true,
    headerTemplate: `<div style="font-size:8px;text-align:center;width:100%;">${options?.companyName || 'Neryth CMMS'}</div>`,
    footerTemplate: `<div style="font-size:8px;text-align:center;width:100%;"><span class="pageNumber"></span> / <span class="totalPages"></span></div>`,
  });
  
  await browser.close();
  return Buffer.from(pdf);
}
```

**Risk:** Orta. Puppeteer Docker'da Chromium gerektirir (~400MB).  
**Azaltma:** `puppeteer-core` + `@sparticuz/chromium` (serverless-uyumlu, daha hafif). PDFMake fallback.

**Doğrulama:**
- [ ] 5 rapor tipi PDF olarak indirilebiliyor
- [ ] Header/footer düzgün (logo, sayfa no)
- [ ] Türkçe karakterler sorunsuz
- [ ] Grafikler/tablolar PDF'te doğru render ediliyor
- [ ] Build hatasız

---

### Görev 1.3: Sertifika CRUD UI Sayfaları

**Öncelik:** YÜKSEK  
**Süre:** 5-7 gün  
**Bağımlılık:** Yok  

**Neden:** Denizcilik sektörü ana hedef pazar. DB'de Certificate modeli 9 klas topluluğu (DNV, Lloyd's, Bureau Veritas, ABS, NK, CCS, RINA, Korean Register, Turkish Lloyd) ve 5 durum (VALID, EXPIRING_SOON, EXPIRED, SUSPENDED, WITHDRAWN) tanımlı. Hiçbir genel CMMS'de bu yok — Neryth'in benzersiz avantajı. Ama UI olmadan kullanılamaz.

**Yapılacaklar:**
1. Backend CRUD rotaları oluştur: `GET/POST/PUT/DELETE /api/certificates`
2. `certificateService.ts` servis katmanı
3. Frontend sayfaları:
   - `Certificates.tsx` — Liste + filtre (klas, durum, son kullanma)
   - `CertificateDetail.tsx` — Detay + düzenleme + endorsement listesi
   - `CertificateCreate.tsx` — Yeni oluşturma formu
4. Klas topluluk seçici (9 klas logosu ile)
5. Son kullanma tarihi renk kodlaması (yeşil >60 gün, sarı 30-60, kırmızı <30)
6. Sertifika doküman yükleme (PDF)
7. Fleet Dashboard'daki read-only gösterimden bu sayfalara link

**Dosyalar:**
- `backend/src/routes/certificates.ts` — YENİ
- `backend/src/services/certificateService.ts` — YENİ
- `frontend/src/pages/Certificates.tsx` — YENİ
- `frontend/src/pages/CertificateDetail.tsx` — YENİ
- `frontend/src/pages/CertificateCreate.tsx` — YENİ
- `frontend/src/components/certificates/ClassSocietySelector.tsx` — YENİ
- `frontend/src/components/certificates/ExpiryBadge.tsx` — YENİ
- `frontend/src/i18n/locales/tr.json` — güncelle (sertifika terimleri)
- `frontend/src/i18n/locales/en.json` — güncelle

**Yeni kütüphane gerekmez.** Mevcut UI pattern'ları (DataTable, InlineEdit) kullanılabilir. `WorkOrders.tsx`'i şablon olarak kullan.

**Risk:** Düşük. DB modeli hazır, mevcut pattern'lar yeterli.

**Doğrulama:**
- [ ] CRUD işlemleri çalışıyor (oluştur, oku, güncelle, sil)
- [ ] Klas filtreleme doğru çalışıyor
- [ ] Renk kodlaması doğru (expired=kırmızı, expiring_soon=sarı, valid=yeşil)
- [ ] Doküman yükleme çalışıyor
- [ ] RBAC: REQUESTER sertifika oluşturamıyor
- [ ] Tenant izolasyonu: Firma A, Firma B'nin sertifikalarını görmüyor
- [ ] i18n: TR + EN çeviri var
- [ ] Build hatasız

---

### Görev 1.4: Survey/Sörvey CRUD UI Sayfaları

**Öncelik:** YÜKSEK  
**Süre:** 5-7 gün  
**Bağımlılık:** Yok  

**Neden:** 16 sörvey tipi (Annual, Intermediate, Special, Tail Shaft, Boiler, Safety Equipment, Safety Radio, Safety Construction, Load Line, IOPP, ISPP, IAPP, CAS, Continuous, Bottom, Other). Denizcilik sektöründe zorunlu — class survey'leri zamanında yapılmazsa gemi çalışamaz. Hiçbir genel CMMS'de yok.

**Yapılacaklar:**
1. Backend CRUD rotaları: `GET/POST/PUT/DELETE /api/surveys`
2. `surveyService.ts` servis katmanı
3. Frontend sayfaları:
   - `Surveys.tsx` — Liste + filtre (tip, durum, gemi/tesis)
   - `SurveyDetail.tsx` — Detay + bulgular (findings) listesi
   - `SurveyCreate.tsx` — Yeni oluşturma
4. 6 durum takibi (PLANNED, SCHEDULED, IN_PROGRESS, COMPLETED, OVERDUE, CANCELLED)
5. Maliyet tahmini alanı
6. Bulgular (findings) ekleme/düzenleme
7. Certificate ile ilişkilendirme

**Dosyalar:**
- `backend/src/routes/surveys.ts` — YENİ
- `backend/src/services/surveyService.ts` — YENİ
- `frontend/src/pages/Surveys.tsx` — YENİ
- `frontend/src/pages/SurveyDetail.tsx` — YENİ
- `frontend/src/pages/SurveyCreate.tsx` — YENİ
- `frontend/src/components/surveys/FindingsList.tsx` — YENİ
- `frontend/src/components/surveys/SurveyStatusBadge.tsx` — YENİ

**Risk:** Düşük. Certificate UI ile aynı pattern, paralel geliştirilebilir.

**Doğrulama:**
- [ ] 16 sörvey tipi seçilebiliyor
- [ ] Bulgular CRUD çalışıyor
- [ ] Certificate ile ilişkilendirme çalışıyor
- [ ] Tenant + facility izolasyonu
- [ ] Build hatasız

---

### Görev 1.5: Compliance Framework UI & Servis Katmanı

**Öncelik:** YÜKSEK  
**Süre:** 7-10 gün  
**Bağımlılık:** Yok  

**Neden:** ComplianceFramework, ComplianceSection, ComplianceCheck modelleri DB'de var. ISM, SOLAS, MARPOL, MLC gibi denizcilik düzenlemeleri tanımlı. MaintainX genel uyumluluk sunarken, Neryth sektörel uyumluluk (ISM Code gibi) sunarak fark yaratabilir.

**Yapılacaklar:**
1. Backend servis: `complianceService.ts`
   - `listFrameworks(facilityId)`
   - `getFrameworkSections(frameworkId)`
   - `checkCompliance(sectionId, facilityId)`
   - `updateCheckStatus(checkId, status, notes)`
2. Backend rotaları: `GET/POST/PUT /api/compliance/*`
3. Frontend sayfaları:
   - `Compliance.tsx` — Framework listesi (ISM, SOLAS, MARPOL...)
   - `ComplianceDetail.tsx` — Bölüm bazlı kontrol listesi + tesis bazlı durum
4. Hiyerarşik ağaç görünümü (ISM → Bölüm 1-16 → Alt bölümler → Kontrol durumu)
5. Uyumluluk yüzdesi hesaplama
6. Denetim tarihi takibi

**Dosyalar:**
- `backend/src/routes/compliance.ts` — YENİ
- `backend/src/services/complianceService.ts` — YENİ
- `frontend/src/pages/Compliance.tsx` — YENİ
- `frontend/src/pages/ComplianceDetail.tsx` — YENİ
- `frontend/src/components/compliance/ComplianceTree.tsx` — YENİ
- `frontend/src/components/compliance/ComplianceProgressBar.tsx` — YENİ

**Kullanılacak Kütüphaneler:**

| Kütüphane | Amaç | GitHub | Stars | Lisans |
|-----------|------|--------|-------|--------|
| **react-arborist** | Hiyerarşik ağaç UI | https://github.com/brimdata/react-arborist | 2.8k+ | MIT |

```bash
cd frontend
npm install react-arborist
```

**Risk:** Orta. Domain bilgisi gerektirir (ISM Code bölümleri).  
**Azaltma:** İlk sürümde sadece framework yapısını göster, detaylı audit Faz 3'e.

**Doğrulama:**
- [ ] Framework listesi görüntüleniyor
- [ ] Ağaç görünümü doğru açılıp kapanıyor
- [ ] Check durumu güncellenebiliyor
- [ ] Uyumluluk yüzdesi doğru hesaplanıyor
- [ ] Build hatasız

---

### Görev 1.6: Sektör Preset UI'ı Tamamla

**Öncelik:** ORTA  
**Süre:** 3-5 gün  
**Bağımlılık:** Yok  

**Neden:** Tesis oluşturulurken sektör seçimi ve preset uygulaması için kullanıcı dostu UI yok. Onboarding deneyiminin kritik parçası.

**Yapılacaklar:**
1. Tesis oluşturma formuna "Sektör Seç" adımı ekle
2. 15 sektör kartı tasarla (her biri ikon + açıklama)
3. Seçim yapıldığında preset otomatik uygulansın:
   - Aktif modüller
   - Terminoloji
   - Varsayılan checklist şablonları
4. Preview: "Bu sektörde aktif modüller: ..."

**Dosyalar:**
- `frontend/src/components/facilities/SectorSelector.tsx` — YENİ
- `frontend/src/components/facilities/SectorCard.tsx` — YENİ
- `frontend/src/pages/FacilityCreate.tsx` — güncelle
- `frontend/src/assets/icons/sectors/` — 15 sektör ikonu

**Risk:** Düşük. Backend'de sectorPresets zaten hazır, sadece UI gerekiyor.

---

### Görev 1.7: İş Emri Tartışma / Yorum Sistemi (Socket.io)

**Öncelik:** KRİTİK  
**Süre:** 7-10 gün  
**Bağımlılık:** Yok  

**Neden:** MaintainX'in en güçlü özelliği gerçek zamanlı mesajlaşma. Teknisyen fotoğraf paylaşıyor, yönetici talimat veriyor. Neryth'te bu hiç yok.

**Yapılacaklar:**
1. DB: `WorkOrderComment` modeli ekle (Prisma)
   ```prisma
   model WorkOrderComment {
     id          String   @id @default(uuid())
     companyId   String
     workOrderId String
     userId      String
     content     String
     attachments Json?    // [{ url, type, name }]
     createdAt   DateTime @default(now())
     updatedAt   DateTime @updatedAt
     
     workOrder   WorkOrder @relation(fields: [workOrderId], references: [id])
     user        User      @relation(fields: [userId], references: [id])
     
     @@index([workOrderId])
     @@index([companyId])
   }
   ```
2. Backend: Socket.io sunucusu kurulumu
   - JWT doğrulama handshake'te
   - Room bazlı (her iş emri = 1 oda)
   - Mesaj gönder, fotoğraf ekle event'leri
3. Backend: REST API (fallback + geçmiş mesajlar)
   - `GET /api/work-orders/:id/comments`
   - `POST /api/work-orders/:id/comments`
4. Frontend: `WorkOrderDetail.tsx` altına yorum paneli
   - Mesaj yazma alanı
   - Fotoğraf/dosya ekleme
   - Gerçek zamanlı güncelleme
   - Typing indicator

**Dosyalar:**
- `backend/src/socket/socketServer.ts` — YENİ
- `backend/src/socket/handlers/commentHandler.ts` — YENİ
- `backend/src/socket/middleware/socketAuth.ts` — YENİ
- `backend/src/routes/workOrderComments.ts` — YENİ
- `backend/src/services/workOrderCommentService.ts` — YENİ
- `frontend/src/components/workorders/CommentPanel.tsx` — YENİ
- `frontend/src/components/workorders/CommentInput.tsx` — YENİ
- `frontend/src/components/workorders/CommentItem.tsx` — YENİ
- `frontend/src/hooks/useSocket.ts` — YENİ
- `frontend/src/pages/WorkOrderDetail.tsx` — güncelle

**Kullanılacak Kütüphaneler:**

| Kütüphane | Amaç | GitHub | Stars | Lisans |
|-----------|------|--------|-------|--------|
| **socket.io** (ÖNERİLEN) | Gerçek zamanlı çift yönlü iletişim | https://github.com/socketio/socket.io | 61k+ | MIT |
| **socket.io-client** | Frontend Socket.io istemcisi | (socket.io paketinin parçası) | — | MIT |

```bash
cd backend
npm install socket.io
cd ../frontend
npm install socket.io-client
```

**Socket.io Sunucu Kurulumu:**
```typescript
// backend/src/socket/socketServer.ts
import { Server } from 'socket.io';
import { verifyToken } from '../utils/jwt';

export function initSocketServer(httpServer: any) {
  const io = new Server(httpServer, {
    cors: { origin: process.env.FRONTEND_URL, credentials: true },
    path: '/ws',
  });

  // JWT Authentication middleware
  io.use(async (socket, next) => {
    const token = socket.handshake.auth.token;
    try {
      const user = await verifyToken(token);
      socket.data.user = user;
      next();
    } catch (err) {
      next(new Error('Authentication error'));
    }
  });

  io.on('connection', (socket) => {
    // İş emri odasına katıl
    socket.on('join:workorder', (workOrderId: string) => {
      socket.join(`wo:${workOrderId}`);
    });

    // Yeni yorum
    socket.on('comment:send', async (data) => {
      // DB'ye kaydet + odadaki herkese yayınla
      const comment = await saveComment(data);
      io.to(`wo:${data.workOrderId}`).emit('comment:new', comment);
    });

    socket.on('disconnect', () => {
      // cleanup
    });
  });

  return io;
}
```

**Risk:** Orta. WebSocket auth + Redis adapter (scaling) gerekebilir.  
**Azaltma:** İlk sürümde tek instance yeterli. JWT handshake'te doğrula.

**Doğrulama:**
- [ ] Yorum gönderme/alma çalışıyor
- [ ] Gerçek zamanlı: 2 kullanıcı aynı iş emrinde mesajları anında görüyor
- [ ] Fotoğraf ekleme çalışıyor
- [ ] Tenant izolasyonu (Firma A → Firma B mesajlarını görmüyor)
- [ ] RBAC: VIEWER yorum yazamıyor
- [ ] Socket.io reconnection çalışıyor (bağlantı kesilip geldiğinde)
- [ ] Build hatasız

---

### Görev 1.8: Onboarding Guided Tour

**Öncelik:** ORTA  
**Süre:** 3-5 gün  
**Bağımlılık:** 1.6 (Sektör Preset UI)  

**Neden:** Yeni kullanıcı ilk giriş yaptığında ne yapacağını bilmeli. UpKeep ve MaintainX'te adım adım rehber var. Churn'ü azaltır.

**Yapılacaklar:**
1. Onboarding flow tanımla:
   - Adım 1: Hoş geldin + platform tanıtımı
   - Adım 2: Tesis oluştur
   - Adım 3: Sektör seç
   - Adım 4: İlk ekipman ekle
   - Adım 5: İlk iş emri oluştur
2. `isOnboardingComplete` flag'i kullanıcı profiline ekle
3. Her adımda highlight + açıklama + "İleri/Geri/Atla" kontrolleri

**Dosyalar:**
- `frontend/src/components/onboarding/OnboardingTour.tsx` — YENİ
- `frontend/src/components/onboarding/tourSteps.ts` — YENİ
- `frontend/src/hooks/useOnboarding.ts` — YENİ

**Kullanılacak Kütüphaneler:**

| Kütüphane | Amaç | GitHub | Stars | Lisans |
|-----------|------|--------|-------|--------|
| **react-joyride** (ÖNERİLEN) | Adım adım rehber | https://github.com/gilbarbara/react-joyride | 6.5k+ | MIT |

```bash
cd frontend
npm install react-joyride
```

**Risk:** Düşük.

---

## 5. Faz 2 — AI, Sensör & Mobil (Hafta 8-20)

**Hedef:** UpKeep & MaintainX ile rekabet  
**Görev Sayısı:** 8  
**Uyarı:** Bağımlılık zincirleri kritik  

---

### Görev 2.1: pgvector Kurulumu & Embedding Pipeline

**Öncelik:** KRİTİK  
**Süre:** 3-5 gün  
**Bağımlılık:** Yok (AI zincirinin temeli)  

**Neden:** Tüm RAG altyapısının temeli. pgvector olmadan vektör araması yapılamaz, chatbot çalışamaz. Neryth'te `DocumentEmbedding` tablosu var ama embedding sütunu yorum satırında çünkü pgvector kurulu değil.

**Yapılacaklar:**
1. Docker PostgreSQL image'ını `ankane/pgvector` ile değiştir (pgvector pre-installed)
2. Migration oluştur:
   ```sql
   CREATE EXTENSION IF NOT EXISTS vector;
   ALTER TABLE "DocumentEmbedding" ADD COLUMN embedding vector(1536);
   CREATE INDEX ON "DocumentEmbedding" 
     USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);
   ```
3. Prisma schema'da embedding sütununu aktif et
4. Vektör arama helper fonksiyonu yaz (`$queryRaw` ile)
5. Test: dummy embedding insert + cosine similarity query

**Dosyalar:**
- `docker-compose.yml` — SADECE postgres image değiştir (`ankane/pgvector:pg16`)
- `backend/prisma/migrations/YYYYMMDD_add_pgvector/migration.sql` — YENİ
- `backend/src/utils/vectorSearch.ts` — YENİ
- `backend/prisma/schema.prisma` — embedding sütununu uncomment

**Kullanılacak Kütüphaneler:**

| Kütüphane | Amaç | GitHub | Stars | Lisans |
|-----------|------|--------|-------|--------|
| **pgvector** (TEMEL) | PostgreSQL vektör araması | https://github.com/pgvector/pgvector | 13k+ | PostgreSQL |
| **pgvector-node** | Node.js bağlayıcı | https://github.com/pgvector/pgvector-node | 1k+ | MIT |

```bash
cd backend
npm install pgvector
```

**Vektör Arama Fonksiyonu:**
```typescript
// backend/src/utils/vectorSearch.ts
import pgvector from 'pgvector';

export async function findSimilarDocuments(
  prisma: any,
  embedding: number[],
  companyId: string,
  facilityId: string,
  limit: number = 5
) {
  const vectorStr = pgvector.toSql(embedding);
  
  return prisma.$queryRaw`
    SELECT id, content, metadata,
           1 - (embedding <=> ${vectorStr}::vector) as similarity
    FROM "DocumentEmbedding"
    WHERE "companyId" = ${companyId}
      AND "facilityId" = ${facilityId}
    ORDER BY embedding <=> ${vectorStr}::vector
    LIMIT ${limit}
  `;
}
```

**Risk:** Orta. Docker image değişikliği, Prisma migration uyumsuzluğu.  
**Azaltma:** `ankane/pgvector` Docker image, raw SQL migration.

**ÖNEMLİ:** `docker-compose.yml` değişikliği SADECE postgres image. Başka hiçbir şeye dokunma.

**Doğrulama:**
- [ ] `SELECT * FROM pg_extension WHERE extname = 'vector'` → sonuç dönüyor
- [ ] Embedding insert + cosine similarity query çalışıyor
- [ ] Prisma client çalışıyor (schema uyumlu)
- [ ] Tenant izolasyonu: companyId filtresi aktif
- [ ] Build hatasız

---

### Görev 2.2: Cloud AI API Entegrasyonu (LangChain.js)

**Öncelik:** KRİTİK  
**Süre:** 5-7 gün  
**Bağımlılık:** 2.1 (pgvector)  

**Neden:** Mevcut `ollamaService.ts` yerel Ollama sunucu gerektiriyor — SaaS modeli için uygun değil. Cloud API (OpenAI, Anthropic) kullanarak hemen çalışan AI chatbot sağlanmalı.

**Yapılacaklar:**
1. `aiProviderService.ts` oluştur — provider pattern:
   - OpenAI (cloud) — varsayılan
   - Anthropic (cloud) — alternatif
   - Ollama (yerel) — self-hosted müşteriler için
2. LangChain.js entegrasyonu:
   - Document loaders (PDF, TXT, DOCX)
   - Text splitters (RecursiveCharacterTextSplitter)
   - Embedding models (OpenAI text-embedding-3-small)
   - Vector store (PGVector)
   - Retrieval chain
3. RAG pipeline yeniden yapılandır:
   - Doküman yükle → chunk'la → embed → pgvector'e kaydet
   - Soru sor → embed → benzer chunk'ları bul → context + soru → LLM → yanıt
4. 3 chatbot tipi için farklı retrieval stratejileri:
   - HELP: Genel Neryth yardım dokümanları
   - MANUAL: Ekipman el kitapları (facility bazlı)
   - MAINTENANCE: Bakım geçmişi + tahminler

**Dosyalar:**
- `backend/src/services/ai/aiProviderService.ts` — YENİ
- `backend/src/services/ai/embeddingService.ts` — YENİ (mevcut ollamaService'i wrap eder)
- `backend/src/services/ai/ragPipeline.ts` — YENİ
- `backend/src/services/ai/documentLoader.ts` — YENİ
- `backend/src/services/ai/chatService.ts` — YENİ (mevcut güncelle)
- `backend/src/config/aiConfig.ts` — YENİ
- `.env` — AI_PROVIDER, OPENAI_API_KEY, ANTHROPIC_API_KEY ekle

**Kullanılacak Kütüphaneler:**

| Kütüphane | Amaç | GitHub | Stars | Lisans |
|-----------|------|--------|-------|--------|
| **langchainjs** (ÖNERİLEN) | RAG framework | https://github.com/langchain-ai/langchainjs | 13k+ | MIT |
| **vercel/ai** (ALTERNATİF) | Daha hafif AI SDK | https://github.com/vercel/ai | 10k+ | Apache-2.0 |

```bash
cd backend
npm install langchain @langchain/openai @langchain/anthropic @langchain/community
```

**Provider Pattern:**
```typescript
// backend/src/services/ai/aiProviderService.ts
import { ChatOpenAI } from '@langchain/openai';
import { ChatAnthropic } from '@langchain/anthropic';
import { OpenAIEmbeddings } from '@langchain/openai';

export function createChatModel(provider: 'openai' | 'anthropic' | 'ollama') {
  switch (provider) {
    case 'openai':
      return new ChatOpenAI({ 
        modelName: 'gpt-4o-mini',
        temperature: 0.3,
      });
    case 'anthropic':
      return new ChatAnthropic({ 
        modelName: 'claude-3-5-haiku-20241022',
        temperature: 0.3,
      });
    case 'ollama':
      // Mevcut ollamaService'i kullan
      return createOllamaChat();
  }
}

export function createEmbeddingModel(provider: 'openai' | 'ollama') {
  switch (provider) {
    case 'openai':
      return new OpenAIEmbeddings({
        modelName: 'text-embedding-3-small', // 1536 dim, ucuz
      });
    case 'ollama':
      return createOllamaEmbeddings(); // Qwen3-Embedding-8B
  }
}
```

**Risk:** Yüksek. API maliyetleri, rate limiting, veri gizliliği.  
**Azaltma:** Embedding cache (bir doküman bir kez embed edilir), token limiti, Ollama self-hosted seçeneği, maliyeti fiyata yansıt.

**Doğrulama:**
- [ ] OpenAI provider ile embedding oluşturma çalışıyor
- [ ] Chat completion çalışıyor (streaming)
- [ ] Provider değiştirme (OpenAI ↔ Ollama) çalışıyor
- [ ] pgvector'e embedding kaydediliyor
- [ ] RAG: soru → doğru doküman chunk'ı → anlamlı yanıt
- [ ] Tenant izolasyonu: Firma A dokümanı Firma B chatbot'unda çıkmıyor
- [ ] Build hatasız

---

### Görev 2.3: BullMQ Worker Aktifleştirme

**Öncelik:** KRİTİK  
**Süre:** 3-5 gün  
**Bağımlılık:** 2.1 + 2.2  

**Neden:** Doküman embedding async olmalı — kullanıcı beklemez. Mevcut `documentProcessor.ts` placeholder yanıt dönüyor. BullMQ dependency'de var ama worker bağlı değil.

**Yapılacaklar:**
1. Worker sınıfı oluştur: `documentWorker.ts`
2. Job tipleri tanımla:
   - `documentChunkAndEmbed` — doküman yükle, chunk'la, embed et
   - `generatePrediction` — sensör verisi ile tahmin hesapla
   - `sendEmailNotification` — async e-posta gönderim
   - `generatePDF` — async PDF rapor üretimi
3. Worker'ı uygulama başlatılırken başlat
4. Bull Board entegre et (admin kuyruk izleme)
5. Hata yönetimi: retry (3 deneme), dead letter queue, hata loglama

**Dosyalar:**
- `backend/src/workers/documentWorker.ts` — YENİ
- `backend/src/workers/predictionWorker.ts` — YENİ
- `backend/src/workers/emailWorker.ts` — YENİ
- `backend/src/workers/pdfWorker.ts` — YENİ
- `backend/src/queues/index.ts` — YENİ (kuyruk tanımları)
- `backend/src/utils/bullboard.ts` — YENİ
- `backend/src/services/documentProcessor.ts` — güncelle (placeholder → gerçek)

**Kullanılacak Kütüphaneler:**

| Kütüphane | Amaç | GitHub | Stars | Lisans |
|-----------|------|--------|-------|--------|
| **bullmq** (ZATEN MEVCUT) | Redis tabanlı iş kuyruğu | https://github.com/taskforcesh/bullmq | 6k+ | MIT |
| **bull-board** | Kuyruk izleme dashboard | https://github.com/felixmosh/bull-board | 2.5k+ | MIT |

```bash
cd backend
npm install @bull-board/express @bull-board/api
```

**Worker Örneği:**
```typescript
// backend/src/workers/documentWorker.ts
import { Worker, Job } from 'bullmq';
import { chunkDocument } from '../services/ai/documentLoader';
import { createEmbeddingModel } from '../services/ai/aiProviderService';

const documentWorker = new Worker('document-processing', async (job: Job) => {
  const { documentId, companyId, facilityId, content } = job.data;
  
  // 1. Chunk'la
  const chunks = await chunkDocument(content);
  
  // 2. Her chunk'ı embed et
  const embeddingModel = createEmbeddingModel('openai');
  for (const chunk of chunks) {
    const embedding = await embeddingModel.embedQuery(chunk.text);
    await saveEmbedding({ documentId, companyId, facilityId, content: chunk.text, embedding });
    await job.updateProgress(chunks.indexOf(chunk) / chunks.length * 100);
  }
  
  return { chunksProcessed: chunks.length };
}, {
  connection: redisConnection,
  concurrency: 3,
  limiter: { max: 10, duration: 60000 }, // 10 job/dakika
});
```

**Risk:** Düşük. Redis zaten var, BullMQ dependency var.

**Doğrulama:**
- [ ] Doküman yüklendiğinde job kuyruğa ekleniyor
- [ ] Worker job'u alıp işliyor
- [ ] Progress tracking çalışıyor
- [ ] Hata durumunda retry çalışıyor (3 deneme)
- [ ] Bull Board admin'de görüntülenebiliyor
- [ ] Build hatasız

---

### Görev 2.4: Sensör Veri Modeli & API + Kestirimci Bakım Algoritmaları

**Öncelik:** KRİTİK  
**Süre:** 10-14 gün  
**Bağımlılık:** Yok (paralel yapılabilir)  

**Neden:** Sensör/IoT destekli rakiplere (UpKeep, Bakım724, Servix) taş çıkarmak için. Neryth fiziksel sensör gerektirmeden, hem manuel ölçüm girişi hem de dış API ile sensör verisi kabul edecek.

**3 Katmanlı Sensör Mimarisi:**
1. **Katman 1 — Manuel Giriş:** Teknisyen sıcaklık, titreşim, basınç değerlerini elle girer
2. **Katman 2 — API Entegrasyonu:** Dış IoT sistemleri REST API ile veri gönderir
3. **Katman 3 — Akıllı Analiz:** MTBF, Weibull, trend analizi algoritmaları

**Yapılacaklar:**
1. Prisma schema'ya 3 yeni model ekle (SensorReading, SensorThreshold, PredictionResult)
2. Enum'lar: SensorType, DataSource, PredictionType
3. Backend API endpoint'leri:
   - `POST /api/sensor-readings` — manuel + API veri girişi
   - `GET /api/sensor-readings/:partId` — okuma geçmişi
   - `POST /api/sensor-thresholds` — eşik tanımlama
   - `GET /api/predictions/:partId` — tahmin sonuçları
4. MTBF hesaplama servisi
5. Weibull dağılım analizi (basit versiyon)
6. Trend analizi (linear regression)
7. Anomali tespiti (z-score)
8. Eşik izleme: değer kritik aralığa girdiğinde bildirim
9. Frontend: sensör okuma grafiği, tahmin kartları

**Dosyalar:**
- `backend/prisma/schema.prisma` — 3 model + 3 enum ekle
- `backend/src/routes/sensorReadings.ts` — YENİ
- `backend/src/routes/predictions.ts` — YENİ
- `backend/src/services/sensorService.ts` — YENİ
- `backend/src/services/predictionService.ts` — güncelle (stub → gerçek)
- `backend/src/services/prediction/mtbfCalculator.ts` — YENİ
- `backend/src/services/prediction/weibullAnalysis.ts` — YENİ
- `backend/src/services/prediction/trendAnalysis.ts` — YENİ
- `backend/src/services/prediction/anomalyDetector.ts` — YENİ
- `frontend/src/pages/SensorDashboard.tsx` — YENİ
- `frontend/src/components/sensors/SensorChart.tsx` — YENİ
- `frontend/src/components/sensors/PredictionCard.tsx` — YENİ
- `frontend/src/components/sensors/ManualReadingForm.tsx` — YENİ
- `frontend/src/components/sensors/ThresholdConfig.tsx` — YENİ

**Kullanılacak Kütüphaneler:**

| Kütüphane | Amaç | GitHub | Stars | Lisans |
|-----------|------|--------|-------|--------|
| **simple-statistics** (ÖNERİLEN) | İstatistik (MTBF, z-score) | https://github.com/simple-statistics/simple-statistics | 2.9k+ | ISC |
| **mathjs** (ÖNERİLEN) | Matematik (matris, Weibull) | https://github.com/josdejong/mathjs | 14.5k+ | Apache-2.0 |

```bash
cd backend
npm install simple-statistics mathjs
```

**MTBF Hesaplama:**
```typescript
// backend/src/services/prediction/mtbfCalculator.ts
import ss from 'simple-statistics';

interface FailureRecord {
  partId: string;
  failedAt: Date;
  operatingHours: number;
}

export function calculateMTBF(failures: FailureRecord[]): {
  mtbf: number;
  nextFailureEstimate: Date;
  failureProbability30Days: number;
  confidence: number;
} {
  if (failures.length < 5) {
    throw new Error('Minimum 5 arıza kaydı gerekli');
  }

  // Arıza aralıklarını hesapla
  const intervals: number[] = [];
  for (let i = 1; i < failures.length; i++) {
    intervals.push(failures[i].operatingHours - failures[i - 1].operatingHours);
  }

  const mtbf = ss.mean(intervals);
  const stdDev = ss.standardDeviation(intervals);
  const lastFailureHours = failures[failures.length - 1].operatingHours;
  const currentHours = getCurrentOperatingHours(); // mevcut Running Hours'dan
  const hoursSinceLastFailure = currentHours - lastFailureHours;

  // Normal dağılım varsayımıyla olasılık
  const zScore = (mtbf - hoursSinceLastFailure) / stdDev;
  const failureProbability = 1 - ss.cumulativeStdNormalProbability(zScore);

  // Güven aralığı: veri miktarına göre
  const confidence = Math.min(0.95, 0.5 + (failures.length * 0.05));

  return {
    mtbf: Math.round(mtbf),
    nextFailureEstimate: addHoursToDate(new Date(), Math.max(0, mtbf - hoursSinceLastFailure)),
    failureProbability30Days: Math.round(failureProbability * 100) / 100,
    confidence: Math.round(confidence * 100) / 100,
  };
}
```

**Anomali Tespiti:**
```typescript
// backend/src/services/prediction/anomalyDetector.ts
import ss from 'simple-statistics';

export function detectAnomalies(readings: number[], threshold: number = 2.5): {
  anomalies: { index: number; value: number; zScore: number }[];
  isAnomalous: boolean;
} {
  const mean = ss.mean(readings);
  const stdDev = ss.standardDeviation(readings);
  
  const anomalies = readings
    .map((value, index) => ({
      index,
      value,
      zScore: Math.abs((value - mean) / stdDev),
    }))
    .filter(r => r.zScore > threshold);

  return {
    anomalies,
    isAnomalous: anomalies.length > 0,
  };
}
```

**Risk:** Yüksek. Yetersiz veriyle tahmin doğruluğu düşük.  
**Azaltma:**
- Minimum 5 arıza kaydı olmadan tahmin yapma
- Güven aralığı göster ("%78 olasılıkla 15 gün içinde")
- Shadow mode: ilk 3 ay logla ama kullanıcıya gösterme
- Basit MTBF + linear regression ile başla, Weibull sonra

---

### Görev 2.5: React Native MVP Mobil Uygulama

**Öncelik:** KRİTİK  
**Süre:** 6-8 hafta  
**Bağımlılık:** API stabilizasyonu (Faz 1 sonrası)  

**Neden:** UpKeep ve MaintainX'in ödüllü mobil uygulamaları var. Türkiye'de Bakım724'ün native uygulaması var. Saha teknisyenleri %80 mobil kullanır.

**MVP Kapsamı (Android öncelikli):**
- Giriş / çıkış
- İş emri listesi + filtre
- İş emri detay + durum güncelle
- Yeni iş emri oluştur
- QR kod tara → ekipman detay
- Fotoğraf çek + iş emrine ekle
- Push notification
- Offline mod (WatermelonDB)
- Yorum/mesajlaşma (Socket.io)

**Yapılacaklar:**
1. Expo ile React Native proje oluştur (`mobile/` klasörü)
2. Navigation yapısı (React Navigation)
3. Auth ekranı (JWT token sakla)
4. İş emri listesi + detay ekranları
5. QR tarama ekranı
6. Kamera + fotoğraf yükleme
7. WatermelonDB entegrasyonu (offline-first)
8. Push notification (Notifee + FCM)
9. Socket.io client (mesajlaşma)

**Klasör Yapısı:**
```
mobile/
├── app.json
├── package.json
├── tsconfig.json
├── src/
│   ├── screens/
│   │   ├── LoginScreen.tsx
│   │   ├── WorkOrderListScreen.tsx
│   │   ├── WorkOrderDetailScreen.tsx
│   │   ├── CreateWorkOrderScreen.tsx
│   │   ├── QRScannerScreen.tsx
│   │   └── SettingsScreen.tsx
│   ├── components/
│   │   ├── WorkOrderCard.tsx
│   │   ├── StatusBadge.tsx
│   │   ├── CommentPanel.tsx
│   │   └── PhotoCapture.tsx
│   ├── services/
│   │   ├── api.ts
│   │   ├── auth.ts
│   │   ├── socket.ts
│   │   └── sync.ts
│   ├── database/
│   │   ├── schema.ts (WatermelonDB)
│   │   ├── models/
│   │   └── sync.ts
│   ├── navigation/
│   │   └── AppNavigator.tsx
│   └── utils/
├── android/
└── ios/
```

**Kullanılacak Kütüphaneler:**

| Kütüphane | Amaç | GitHub | Stars | Lisans |
|-----------|------|--------|-------|--------|
| **react-native** | Mobil framework | https://github.com/facebook/react-native | 120k+ | MIT |
| **expo** | Build + deployment kolaylığı | https://github.com/expo/expo | 35k+ | MIT |
| **WatermelonDB** (ÖNERİLEN) | Offline-first DB | https://github.com/Nozbe/WatermelonDB | 10.5k+ | MIT |
| **react-native-camera-kit** | QR/kamera (Tesla) | https://github.com/teslamotors/react-native-camera-kit | 2.3k+ | MIT |
| **notifee** | Push notification | https://github.com/invertase/notifee | 1.8k+ | Apache-2.0 |
| **Atlas CMMS** (REFERANS) | RN CMMS referans | https://github.com/Grashjs/cmms | 700+ | AGPLv3 ⚠️ |

```bash
npx create-expo-app mobile --template expo-template-blank-typescript
cd mobile
npm install @nozbe/watermelondb @react-navigation/native socket.io-client
npx expo install expo-camera expo-notifications
```

**⚠️ Atlas CMMS AGPLv3 lisanslı — kodu doğrudan kullanma, sadece referans al!**

**Risk:** Yüksek. React Native öğrenme eğrisi, Apple Developer ($99/yıl).  
**Azaltma:**
- Expo ile başla (kurulumu kolay)
- İlk sürüm sadece Android (Türkiye'de %80+ Android)
- Atlas CMMS referans olarak kullan (ekran akışları, pattern'lar)
- PWA'yı ara çözüm olarak güçlendir (Faz 3 - Workbox)

---

### Görev 2.6: Sensör Simülatörü & Test Altyapısı

**Öncelik:** YÜKSEK  
**Süre:** 3-5 gün  
**Bağımlılık:** 2.4 (Sensör Modeli)  

**Neden:** Fiziksel donanım olmadan sensör + kestirimci bakım test etmek için.

**Yapılacaklar:**
1. Node.js simülatör script'i oluştur
2. 3 senaryo:
   - **Normal:** Değerler normal aralıkta, rastgele küçük sapma
   - **Degradation:** Değerler yavaş yavaş artar (bozulma simülasyonu)
   - **Failure:** Ani sıçrama (arıza simülasyonu)
3. Konfigürasyon dosyasında ekipman, sensör tipi, normal aralık tanımla
4. Zamanlayıcı ile `POST /api/sensor-readings` gönder
5. Web UI ile simülasyon parametreleri ayarla

**Dosyalar:**
- `backend/src/tools/sensorSimulator.ts` — YENİ
- `backend/src/tools/simulatorConfig.json` — YENİ

**Kullanılacak Kütüphaneler:**

| Kütüphane | Amaç | GitHub | Stars | Lisans |
|-----------|------|--------|-------|--------|
| **iot-sensor-data-simulator** (REFERANS) | IoT sensör simülatörü | https://github.com/antonsarg/iot-sensor-data-simulator | 200+ | MIT |

**Simülatör Taslağı:**
```typescript
// backend/src/tools/sensorSimulator.ts
interface SimulatorConfig {
  partId: string;
  sensorType: 'TEMPERATURE' | 'VIBRATION' | 'PRESSURE';
  normalMin: number;
  normalMax: number;
  unit: string;
  intervalMs: number;
  scenario: 'normal' | 'degradation' | 'failure';
}

async function simulateSensorReading(config: SimulatorConfig, step: number) {
  let value: number;
  
  switch (config.scenario) {
    case 'normal':
      value = config.normalMin + Math.random() * (config.normalMax - config.normalMin);
      break;
    case 'degradation':
      // Her adımda %0.5 artış
      const drift = step * 0.005 * (config.normalMax - config.normalMin);
      value = config.normalMin + Math.random() * (config.normalMax - config.normalMin) + drift;
      break;
    case 'failure':
      // 50 adım sonra ani sıçrama
      if (step > 50) {
        value = config.normalMax * 2 + Math.random() * config.normalMax;
      } else {
        value = config.normalMin + Math.random() * (config.normalMax - config.normalMin);
      }
      break;
  }

  await fetch(`${API_URL}/api/sensor-readings`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      partId: config.partId,
      sensorType: config.sensorType,
      value: Math.round(value * 100) / 100,
      unit: config.unit,
      source: 'API', // simülatör API olarak gönderir
      readAt: new Date().toISOString(),
    }),
  });
}
```

---

### Görev 2.7: İş Emri Zamanlayıcı (Kronometre)

**Öncelik:** ORTA  
**Süre:** 2-3 gün  
**Bağımlılık:** Yok  

**Neden:** UpKeep'in iş emri üzerinde başlat/durdur kronometresi var — işçilik saati otomatik hesaplanır.

**Yapılacaklar:**
1. Backend: `TimeEntry` modeli (startTime, endTime, userId, workOrderId)
2. Backend: `POST /api/work-orders/:id/timer/start`, `/stop`
3. Frontend: `WorkOrderTimer.tsx` bileşeni (başlat/durdur/sıfırla)
4. Maliyet hesaplama: süre × saat ücreti

**Dosyalar:**
- `backend/prisma/schema.prisma` — TimeEntry modeli ekle
- `backend/src/routes/timeEntries.ts` — YENİ
- `backend/src/services/timeEntryService.ts` — YENİ
- `frontend/src/components/workorders/WorkOrderTimer.tsx` — YENİ

---

### Görev 2.8: Fotoğraf/Video İyileştirme

**Öncelik:** ORTA  
**Süre:** 2-3 gün  
**Bağımlılık:** Yok  

**Neden:** Mevcut fotoğraf yükleme basit. Galeri görünümü, annotation (çizim üstüne not), video desteği gerekiyor.

**Yapılacaklar:**
1. Galeri görünümü (lightbox)
2. Fotoğraf üzerine çizim/not (annotation)
3. Video yükleme desteği
4. Thumbnail oluşturma (sharp)

**Kullanılacak Kütüphaneler:**

| Kütüphane | Amaç | GitHub | Stars | Lisans |
|-----------|------|--------|-------|--------|
| **sharp** | Resim işleme/thumbnail | https://github.com/lovell/sharp | 29k+ | Apache-2.0 |
| **react-image-annotation** | Fotoğraf annotation | https://github.com/Secretmapper/react-image-annotate | 500+ | MIT |

---

## 6. Faz 3 — Rekabet Üstünlüğü (Hafta 20-28)

**Hedef:** UpKeep & MaintainX'i geçme  
**Görev Sayısı:** 6  
**Odak:** Diferansiyasyon  

---

### Görev 3.1: Özelleştirilebilir Dashboard (Widget Sistemi)

**Öncelik:** YÜKSEK  
**Süre:** 2-3 hafta  

**Neden:** UpKeep ve MaintainX'in dashboard'ları statik. Sürükle-bırak widget sistemi premium bir deneyim sunar.

**Widget Örnekleri:**
- İş Emri Durumu Pasta Grafik
- SLA Performans Çubuğu
- Filo Sağlık Haritası
- Günlük Görevler Listesi
- Stok Uyarıları
- Sensör Canlı Grafik
- Maliyet Trend
- Tahmin Kartları (MTBF, Failure Probability)

**Yapılacaklar:**
1. Widget sistemi altyapısı (widget registry, layout storage)
2. Sürükle-bırak grid layout
3. Widget'lar: 8+ hazır widget
4. Layout JSON olarak kullanıcı profilinde sakla
5. Widget ayarları (veri kaynağı, zaman aralığı, filtre)

**Dosyalar:**
- `frontend/src/components/dashboard/WidgetGrid.tsx` — YENİ
- `frontend/src/components/dashboard/widgets/` — YENİ klasör (8+ widget)
- `frontend/src/components/dashboard/WidgetRegistry.ts` — YENİ
- `frontend/src/hooks/useDashboardLayout.ts` — YENİ
- `backend/src/routes/dashboardLayouts.ts` — YENİ

**Kullanılacak Kütüphaneler:**

| Kütüphane | Amaç | GitHub | Stars | Lisans |
|-----------|------|--------|-------|--------|
| **react-grid-layout** (ÖNERİLEN) | Sürükle-bırak grid | https://github.com/react-grid-layout/react-grid-layout | 20k+ | MIT |

```bash
cd frontend
npm install react-grid-layout @types/react-grid-layout
```

---

### Görev 3.2: Satın Alma (PO) Modülü

**Öncelik:** YÜKSEK  
**Süre:** 2-3 hafta  

**Neden:** MaintainX Premium ve UpKeep'te var. Stok yönetiminin doğal uzantısı.

**Akış:**
```
Düşük Stok Uyarısı → Otomatik PO Taslağı → Yönetici Onayı → Tedarikçiye Gönderim → Teslimat Onayı → Stok Güncelleme
```

**Yapılacaklar:**
1. Prisma modelleri: PurchaseOrder, PurchaseOrderItem, Supplier
2. Durumlar: DRAFT, PENDING, APPROVED, ORDERED, RECEIVED, CANCELLED
3. Backend CRUD + onay akışı
4. Frontend: PO listesi, oluşturma, onay sayfaları
5. Düşük stok → otomatik PO taslağı
6. E-posta ile tedarikçiye gönderim
7. PDF PO belgesi oluşturma

**Dosyalar:**
- `backend/prisma/schema.prisma` — PurchaseOrder + PurchaseOrderItem + Supplier modelleri
- `backend/src/routes/purchaseOrders.ts` — YENİ
- `backend/src/services/purchaseOrderService.ts` — YENİ
- `frontend/src/pages/PurchaseOrders.tsx` — YENİ
- `frontend/src/pages/PurchaseOrderDetail.tsx` — YENİ
- `frontend/src/pages/PurchaseOrderCreate.tsx` — YENİ
- `frontend/src/pages/Suppliers.tsx` — YENİ

---

### Görev 3.3: Zapier Entegrasyonu

**Öncelik:** ORTA  
**Süre:** 1-2 hafta  

**Neden:** UpKeep 200+ entegrasyon sunuyor. Zapier ile Neryth'i Slack, Teams, Google Sheets, QuickBooks'a bağlama imkanı.

**Yapılacaklar:**
1. Zapier Platform CLI ile "Neryth" app oluştur
2. Trigger'lar tanımla:
   - İş emri oluşturuldu
   - İş emri tamamlandı
   - SLA ihlali
   - Stok düşük
3. Action'lar tanımla:
   - İş emri oluştur
   - Durum güncelle
4. Zapier Marketplace'e yayınla

**Kullanılacak Kütüphaneler:**

| Kütüphane | Amaç | GitHub | Stars | Lisans |
|-----------|------|--------|-------|--------|
| **zapier-platform** | Zapier entegrasyonu | https://github.com/zapier/zapier-platform | 350+ | Zapier |

```bash
npm install -g zapier-platform-cli
zapier init neryth-integration --template=minimal
```

---

### Görev 3.4: Offline-First Güçlendirme (PWA + IndexedDB)

**Öncelik:** YÜKSEK  
**Süre:** 2-3 hafta  

**Neden:** Mobil uygulama hazır olana kadar web'in offline özelliklerini güçlendir. Gemide, fabrikada internet olmayabilir.

**Yapılacaklar:**
1. Workbox ile gelişmiş service worker
2. Cache stratejileri:
   - App shell: Cache-First
   - API verileri: Stale-While-Revalidate
   - Statik varlıklar: Cache-First
3. IndexedDB ile offline veri saklama (Dexie.js)
4. Background sync: offline yapılan işlemleri internet gelince gönder
5. Offline fallback sayfası

**Kullanılacak Kütüphaneler:**

| Kütüphane | Amaç | GitHub | Stars | Lisans |
|-----------|------|--------|-------|--------|
| **workbox** | PWA Service Worker | https://github.com/GoogleChrome/workbox | 12.5k+ | MIT |
| **Dexie.js** | IndexedDB wrapper | https://github.com/dexie/Dexie.js | 11.5k+ | Apache-2.0 |

```bash
cd frontend
npm install workbox-webpack-plugin dexie dexie-react-hooks
```

---

### Görev 3.5: WhatsApp Business API Entegrasyonu

**Öncelik:** ORTA (Türkiye için YÜKSEK)  
**Süre:** 2-3 hafta  

**Neden:** Türkiye'de saha iletişimi %90 WhatsApp. İş emri bildirimi ve hızlı durum güncelleme için devrim etkisi yapar. Hiçbir Türk rakipte yok.

**Senaryolar:**
- "İş emri #1234 size atandı. Kabul etmek için 1, reddetmek için 2 yazın."
- Bakım hatırlatma
- SLA uyarısı
- Stok düşük bildirimi

**Yapılacaklar:**
1. WhatsApp Business Cloud API entegrasyonu
2. Template mesajlar oluştur (Meta onayı gerekiyor)
3. Bildirim kanalı olarak WhatsApp ekle (notificationDispatcher'a)
4. İki yönlü: teknisyen yanıtlarsa Neryth güncelle
5. Webhook endpoint: Meta'dan gelen yanıtları işle

**Dosyalar:**
- `backend/src/services/whatsappService.ts` — YENİ
- `backend/src/routes/webhooks/whatsapp.ts` — YENİ
- `backend/src/templates/whatsapp/` — YENİ klasör

**Kullanılacak Kütüphaneler:**

| Kütüphane | Amaç | GitHub | Stars | Lisans |
|-----------|------|--------|-------|--------|
| **WhatsApp-Nodejs-SDK** (RESMI) | WhatsApp Business API | https://github.com/WhatsApp/WhatsApp-Nodejs-SDK | 500+ | MIT |

```bash
cd backend
npm install whatsapp-cloud-api
```

**Risk:** Orta. Meta onay süreci, mesaj başına maliyet ($0.005-0.08).  
**Azaltma:** İlk sürümde sadece tek yönlü bildirim (daha ucuz). SMS fallback (Netgsm/İleti Merkezi).

---

### Görev 3.6: Varlık Amortisman Takibi

**Öncelik:** ORTA  
**Süre:** 1 hafta  

**Neden:** UpKeep'te var, diğer rakiplerde yok. Muhasebe entegrasyonu için önemli.

**Yapılacaklar:**
1. Asset modeline amortisman alanları ekle (purchasePrice, depreciationMethod, usefulLife, salvageValue)
2. Amortisman yöntemleri: Doğrusal, Azalan Bakiyeler
3. Güncel değer hesaplama servisi
4. Amortisman raporu + grafik

**Dosyalar:**
- `backend/prisma/schema.prisma` — Asset modeli güncelle
- `backend/src/services/depreciationService.ts` — YENİ
- `frontend/src/components/assets/DepreciationChart.tsx` — YENİ

---

## 7. V7 Komut Sistemi

### Ana Komut
```
/v7-run      — Tüm 3 fazı sırayla çalıştır (quality gate'ler ile)
```

### Faz Komutları

| Komut | Faz | Açıklama | Süre |
|-------|-----|----------|------|
| `/v7-phase1` | 1 | Temel Eksikleri Tamamla | Hafta 1-8 |
| `/v7-phase2` | 2 | AI, Sensör & Mobil | Hafta 8-20 |
| `/v7-phase3` | 3 | Rekabet Üstünlüğü | Hafta 20-28 |

### Görev Komutları

#### Faz 1 Görevleri
| Komut | Görev | Öncelik | Süre |
|-------|-------|---------|------|
| `/v7-task-1.1` | E-posta Bildirimleri | KRİTİK | 3-5 gün |
| `/v7-task-1.2` | PDF Rapor Dışa Aktarma | KRİTİK | 2-3 gün |
| `/v7-task-1.3` | Sertifika CRUD UI | YÜKSEK | 5-7 gün |
| `/v7-task-1.4` | Survey CRUD UI | YÜKSEK | 5-7 gün |
| `/v7-task-1.5` | Compliance UI + Servis | YÜKSEK | 7-10 gün |
| `/v7-task-1.6` | Sektör Preset UI | ORTA | 3-5 gün |
| `/v7-task-1.7` | Socket.io Mesajlaşma | KRİTİK | 7-10 gün |
| `/v7-task-1.8` | Onboarding Tour | ORTA | 3-5 gün |

#### Faz 2 Görevleri
| Komut | Görev | Öncelik | Bağımlılık |
|-------|-------|---------|------------|
| `/v7-task-2.1` | pgvector Kurulum | KRİTİK | Yok |
| `/v7-task-2.2` | Cloud AI API (LangChain.js) | KRİTİK | 2.1 |
| `/v7-task-2.3` | BullMQ Worker | KRİTİK | 2.1 + 2.2 |
| `/v7-task-2.4` | Sensör + Kestirimci Bakım | KRİTİK | Yok |
| `/v7-task-2.5` | React Native MVP | KRİTİK | Faz 1 |
| `/v7-task-2.6` | Sensör Simülatörü | YÜKSEK | 2.4 |
| `/v7-task-2.7` | İş Emri Zamanlayıcı | ORTA | Yok |
| `/v7-task-2.8` | Fotoğraf/Video İyileştirme | ORTA | Yok |

#### Faz 3 Görevleri
| Komut | Görev | Öncelik |
|-------|-------|---------|
| `/v7-task-3.1` | Dashboard Widget Sistemi | YÜKSEK |
| `/v7-task-3.2` | Satın Alma (PO) Modülü | YÜKSEK |
| `/v7-task-3.3` | Zapier Entegrasyonu | ORTA |
| `/v7-task-3.4` | Offline-First Güçlendirme | YÜKSEK |
| `/v7-task-3.5` | WhatsApp Business API | YÜKSEK (TR) |
| `/v7-task-3.6` | Varlık Amortisman | ORTA |

### Kalite Kontrol Komutları

| Komut | Amaç |
|-------|------|
| `/v7-quality-gate` | Her faz sonrası 14 noktalı kalite kontrolü |
| `/v7-final-gate` | Production hazırlık kontrolü |
| `/v7-ship-decision` | Son ship/no-ship kararı |

### Yürütme Sırası
```
/v7-phase1
  ├── /v7-task-1.1 (paralel)
  ├── /v7-task-1.2 (paralel)
  ├── /v7-task-1.3 (paralel)
  ├── /v7-task-1.4 (paralel)
  ├── /v7-task-1.5 (paralel)
  ├── /v7-task-1.6 (paralel)
  ├── /v7-task-1.7 (paralel)
  └── /v7-task-1.8 (1.6'dan sonra)
→ /v7-quality-gate

/v7-phase2
  ├── /v7-task-2.1 → /v7-task-2.2 → /v7-task-2.3 (sıralı — AI zinciri)
  ├── /v7-task-2.4 → /v7-task-2.6 (sıralı — sensör zinciri)
  ├── /v7-task-2.5 (bağımsız, Faz 1 sonrası)
  ├── /v7-task-2.7 (bağımsız)
  └── /v7-task-2.8 (bağımsız)
→ /v7-quality-gate

/v7-phase3
  ├── /v7-task-3.1 (bağımsız)
  ├── /v7-task-3.2 (bağımsız)
  ├── /v7-task-3.3 (bağımsız)
  ├── /v7-task-3.4 (bağımsız)
  ├── /v7-task-3.5 (bağımsız)
  └── /v7-task-3.6 (bağımsız)
→ /v7-quality-gate
→ /v7-final-gate
→ /v7-ship-decision
```

---

## 8. Risk Matrisi

| # | Risk | Olasılık | Etki | Seviye | Azaltma |
|---|------|----------|------|--------|---------|
| 1 | AI API maliyetleri kontrol dışı artar | Orta | Yüksek | **KRİTİK** | Embedding cache, token limiti, Ollama self-hosted opsiyonu, maliyeti fiyata yansıt |
| 2 | React Native öğrenme eğrisi gecikme | Yüksek | Yüksek | **KRİTİK** | Expo ile başla, Atlas CMMS referans, ilk sürüm sadece Android, PWA güçlendir |
| 3 | Kestirimci bakım tahminleri yanlış | Yüksek | Orta | **YÜKSEK** | Shadow mode (3 ay logla), min 5 arıza eşiği, güven aralığı göster, basit algoritmalarla başla |
| 4 | pgvector Docker'da performans | Düşük | Orta | **ORTA** | HNSW index, embedding boyutu optimize, connection pooling |
| 5 | Puppeteer Docker'da bellek | Orta | Düşük | **ORTA** | puppeteer-core + sistem Chromium, tek instance, PDFMake fallback |
| 6 | WatermelonDB sync çakışmaları | Orta | Orta | **YÜKSEK** | Last-writer-wins, çakışma loglama, admin çözüm paneli |
| 7 | WhatsApp Business API onay uzar | Orta | Düşük | **DÜŞÜK** | SMS fallback (Netgsm), e-posta zaten çalışacak |
| 8 | Socket.io scaling sorunu | Düşük | Orta | **ORTA** | Redis adapter, room bazlı bağlantı, heartbeat optimizasyonu |

---

## 9. Test Stratejisi

### Her Görev Sonunda (Zorunlu)
```bash
cd backend && npx tsc --noEmit           # Backend type check
cd frontend && npx tsc --noEmit && npm run build  # Frontend build
cd backend && npx vitest run             # Unit testler
```

### Faz 1 Testleri
- [ ] E-posta: 15+ bildirim tipi → e-posta gönderilmeli (MailHog ile kontrol)
- [ ] PDF: 5 rapor tipi → PDF indirilebilmeli
- [ ] Certificate CRUD: oluştur/oku/güncelle/sil
- [ ] Survey CRUD: 16 tip seçilebilmeli
- [ ] Compliance: framework listesi + hiyerarşik ağaç
- [ ] Socket.io: 2 kullanıcı gerçek zamanlı mesajlaşma
- [ ] Onboarding: 5 adımlı tour tamamlanabiliyor
- [ ] Tenant izolasyonu: her görevde

### Faz 2 Testleri
- [ ] pgvector: embedding insert + cosine similarity query
- [ ] AI: chat completion streaming çalışıyor
- [ ] RAG: soru → doğru doküman chunk'ı → anlamlı yanıt
- [ ] BullMQ: job kuyruğa ekleniyor ve işleniyor
- [ ] Sensör simülatör: 3 senaryo (normal, bozulma, arıza) testi
- [ ] MTBF hesaplama: bilinen verilerle karşılaştır
- [ ] Eşik uyarısı: değer eşiği geçtiğinde bildirim
- [ ] Mobil: offline iş emri oluştur → online sync
- [ ] Mobil: QR tarama → ekipman detay
- [ ] Mobil: push notification

### Faz 3 Testleri
- [ ] Dashboard: widget sürükle-bırak + boyutlandır
- [ ] PO: tam akış (taslak → onay → sipariş → teslimat)
- [ ] Zapier: trigger tetikleniyor (iş emri oluşturuldu)
- [ ] Offline: WiFi kapat → iş emri oluştur → WiFi aç → sync
- [ ] WhatsApp: bildirim gönderimi
- [ ] Amortisman: doğrusal + azalan bakiye hesaplama doğru

### AI/RAG Özel Testleri
- [ ] Embedding oluşturma — doküman yükle, embedding DB'de oluşmalı
- [ ] Vektör arama doğruluğu — bilinen soru → doğru chunk
- [ ] Chatbot kalitesi — 20 test sorusu seti
- [ ] Tenant izolasyonu — Firma A dokümanı Firma B chatbot'unda çıkmamalı
- [ ] Rate limiting — 10 req/min aşıldığında hata

### Sensör & Kestirimci Bakım Testleri
- [ ] 3 senaryo testi (simülatör ile)
- [ ] MTBF hesaplama doğruluğu
- [ ] Backtest — geçmiş veriye algoritma uygula
- [ ] Shadow mode doğruluk raporu (30 gün sonra)

---

## 10. Açık Kaynak Repo Referans Tablosu

| # | Repo | Amaç | Stars | Lisans | Faz | NPM Komutu |
|---|------|------|-------|--------|-----|------------|
| 1 | [nodemailer](https://github.com/nodemailer/nodemailer) | E-posta gönderimi | 16.5k+ | MIT | 1 | `npm i nodemailer` |
| 2 | [mjml](https://github.com/mjmlio/mjml) | E-posta şablonları | 17k+ | MIT | 1 | `npm i mjml` |
| 3 | [MailHog](https://github.com/mailhog/MailHog) | E-posta test sunucusu | 14k+ | MIT | 1 | Docker |
| 4 | [puppeteer](https://github.com/puppeteer/puppeteer) | PDF üretimi | 89k+ | Apache-2.0 | 1 | `npm i puppeteer-core` |
| 5 | [puppeteer-report](https://github.com/PejmanNik/puppeteer-report) | Gelişmiş PDF | 300+ | MIT | 1 | `npm i puppeteer-report` |
| 6 | [pdfmake](https://github.com/bpampuch/pdfmake) | PDF alternatif | 11.5k+ | MIT | 1 | `npm i pdfmake` |
| 7 | [react-arborist](https://github.com/brimdata/react-arborist) | Hiyerarşik ağaç | 2.8k+ | MIT | 1 | `npm i react-arborist` |
| 8 | [socket.io](https://github.com/socketio/socket.io) | Gerçek zamanlı | 61k+ | MIT | 1 | `npm i socket.io` |
| 9 | [socket.io-client](https://github.com/socketio/socket.io-client) | Socket.io frontend | — | MIT | 1 | `npm i socket.io-client` |
| 10 | [react-joyride](https://github.com/gilbarbara/react-joyride) | Onboarding tour | 6.5k+ | MIT | 1 | `npm i react-joyride` |
| 11 | [pgvector](https://github.com/pgvector/pgvector) | Vektör araması | 13k+ | PostgreSQL | 2 | Docker image |
| 12 | [pgvector-node](https://github.com/pgvector/pgvector-node) | pgvector Node.js | 1k+ | MIT | 2 | `npm i pgvector` |
| 13 | [langchainjs](https://github.com/langchain-ai/langchainjs) | RAG framework | 13k+ | MIT | 2 | `npm i langchain @langchain/openai` |
| 14 | [vercel/ai](https://github.com/vercel/ai) | AI SDK alternatif | 10k+ | Apache-2.0 | 2 | `npm i ai` |
| 15 | [bullmq](https://github.com/taskforcesh/bullmq) | İş kuyruğu | 6k+ | MIT | 2 | ZATEN MEVCUT |
| 16 | [bull-board](https://github.com/felixmosh/bull-board) | Kuyruk izleme | 2.5k+ | MIT | 2 | `npm i @bull-board/express` |
| 17 | [simple-statistics](https://github.com/simple-statistics/simple-statistics) | İstatistik | 2.9k+ | ISC | 2 | `npm i simple-statistics` |
| 18 | [mathjs](https://github.com/josdejong/mathjs) | Matematik | 14.5k+ | Apache-2.0 | 2 | `npm i mathjs` |
| 19 | [iot-sensor-data-simulator](https://github.com/antonsarg/iot-sensor-data-simulator) | Sensör simülatörü | 200+ | MIT | 2 | Referans |
| 20 | [react-native](https://github.com/facebook/react-native) | Mobil framework | 120k+ | MIT | 2 | Expo |
| 21 | [expo](https://github.com/expo/expo) | RN build/deploy | 35k+ | MIT | 2 | `npx create-expo-app` |
| 22 | [WatermelonDB](https://github.com/Nozbe/WatermelonDB) | Offline-first DB | 10.5k+ | MIT | 2 | `npm i @nozbe/watermelondb` |
| 23 | [react-native-camera-kit](https://github.com/teslamotors/react-native-camera-kit) | QR/Kamera | 2.3k+ | MIT | 2 | `npm i react-native-camera-kit` |
| 24 | [notifee](https://github.com/invertase/notifee) | Push notification | 1.8k+ | Apache-2.0 | 2 | `npm i @notifee/react-native` |
| 25 | [Atlas CMMS](https://github.com/Grashjs/cmms) | Referans CMMS | 700+ | AGPLv3 ⚠️ | 2 | SADECE REFERANS |
| 26 | [weibull-python](https://github.com/uwasystemhealth/weibull-python) | Weibull analizi | 200+ | MIT | 2 | Python mikroservis |
| 27 | [sharp](https://github.com/lovell/sharp) | Resim işleme | 29k+ | Apache-2.0 | 2 | `npm i sharp` |
| 28 | [react-grid-layout](https://github.com/react-grid-layout/react-grid-layout) | Dashboard grid | 20k+ | MIT | 3 | `npm i react-grid-layout` |
| 29 | [zapier-platform](https://github.com/zapier/zapier-platform) | Zapier entegrasyon | 350+ | Zapier | 3 | `npm i -g zapier-platform-cli` |
| 30 | [workbox](https://github.com/GoogleChrome/workbox) | PWA Service Worker | 12.5k+ | MIT | 3 | `npm i workbox-webpack-plugin` |
| 31 | [Dexie.js](https://github.com/dexie/Dexie.js) | IndexedDB wrapper | 11.5k+ | Apache-2.0 | 3 | `npm i dexie dexie-react-hooks` |
| 32 | [WhatsApp-Nodejs-SDK](https://github.com/WhatsApp/WhatsApp-Nodejs-SDK) | WhatsApp API | 500+ | MIT | 3 | `npm i whatsapp-cloud-api` |
| 33 | [@sparticuz/chromium](https://github.com/Sparticuz/chromium) | Serverless Chromium | 1.5k+ | MIT | 1 | `npm i @sparticuz/chromium` |

---

## 11. Prisma Schema Değişiklikleri

### Faz 1 — WorkOrderComment
```prisma
model WorkOrderComment {
  id          String   @id @default(uuid())
  companyId   String
  workOrderId String
  userId      String
  content     String
  attachments Json?
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  
  workOrder   WorkOrder @relation(fields: [workOrderId], references: [id])
  user        User      @relation(fields: [userId], references: [id])
  
  @@index([workOrderId])
  @@index([companyId])
}
```

### Faz 2 — Sensör & Tahmin Modelleri
```prisma
enum SensorType {
  TEMPERATURE
  VIBRATION
  PRESSURE
  HUMIDITY
  CURRENT
  RPM
  CUSTOM
}

enum DataSource {
  MANUAL
  API
  MQTT
}

enum PredictionType {
  FAILURE_PROBABILITY
  NEXT_FAILURE_DATE
  MTBF
  RUL
  COST_FORECAST
}

model SensorReading {
  id          String     @id @default(uuid())
  companyId   String
  facilityId  String
  partId      String
  sensorType  SensorType
  value       Float
  unit        String
  source      DataSource
  readAt      DateTime
  createdAt   DateTime   @default(now())
  
  @@index([companyId])
  @@index([facilityId])
  @@index([partId, sensorType])
  @@index([readAt])
}

model SensorThreshold {
  id          String     @id @default(uuid())
  companyId   String
  partId      String
  sensorType  SensorType
  warningMin  Float?
  warningMax  Float?
  criticalMin Float?
  criticalMax Float?
  enabled     Boolean    @default(true)
  
  @@unique([partId, sensorType])
  @@index([companyId])
}

model PredictionResult {
  id             String         @id @default(uuid())
  companyId      String
  facilityId     String
  partId         String
  predictionType PredictionType
  value          Json
  algorithm      String
  confidence     Float
  calculatedAt   DateTime
  
  @@index([companyId])
  @@index([partId])
  @@index([calculatedAt])
}

model TimeEntry {
  id          String    @id @default(uuid())
  companyId   String
  workOrderId String
  userId      String
  startTime   DateTime
  endTime     DateTime?
  duration    Int?      // dakika
  hourlyRate  Float?
  totalCost   Float?
  
  workOrder   WorkOrder @relation(fields: [workOrderId], references: [id])
  user        User      @relation(fields: [userId], references: [id])
  
  @@index([workOrderId])
  @@index([companyId])
}
```

### Faz 3 — Satın Alma & Amortisman
```prisma
model Supplier {
  id          String   @id @default(uuid())
  companyId   String
  name        String
  email       String?
  phone       String?
  address     String?
  contactName String?
  notes       String?
  createdAt   DateTime @default(now())
  
  purchaseOrders PurchaseOrder[]
  
  @@index([companyId])
}

enum POStatus {
  DRAFT
  PENDING
  APPROVED
  ORDERED
  RECEIVED
  CANCELLED
}

model PurchaseOrder {
  id          String   @id @default(uuid())
  companyId   String
  facilityId  String
  supplierId  String
  status      POStatus @default(DRAFT)
  totalCost   Float    @default(0)
  notes       String?
  approvedBy  String?
  approvedAt  DateTime?
  orderedAt   DateTime?
  receivedAt  DateTime?
  createdBy   String
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  
  supplier    Supplier           @relation(fields: [supplierId], references: [id])
  items       PurchaseOrderItem[]
  
  @@index([companyId])
  @@index([facilityId])
  @@index([status])
}

model PurchaseOrderItem {
  id              String   @id @default(uuid())
  purchaseOrderId String
  partId          String?
  description     String
  quantity        Int
  unitPrice       Float
  totalPrice      Float
  receivedQty     Int      @default(0)
  
  purchaseOrder   PurchaseOrder @relation(fields: [purchaseOrderId], references: [id])
  
  @@index([purchaseOrderId])
}
```

### Asset Modeli Güncelleme (Amortisman)
```prisma
// Mevcut Asset modeline ek alanlar:
// purchasePrice    Float?
// purchaseDate     DateTime?
// depreciationMethod String? // LINEAR, DECLINING_BALANCE
// usefulLifeYears  Int?
// salvageValue     Float?
```

---

## 12. Kod Örnekleri & Algoritmalar

### MTBF Hesaplama (Görev 2.4)
```typescript
// backend/src/services/prediction/mtbfCalculator.ts
import ss from 'simple-statistics';

export function calculateMTBF(failures: FailureRecord[]) {
  if (failures.length < 5) throw new Error('Min 5 arıza kaydı gerekli');
  
  const intervals = [];
  for (let i = 1; i < failures.length; i++) {
    intervals.push(failures[i].operatingHours - failures[i-1].operatingHours);
  }
  
  const mtbf = ss.mean(intervals);
  const stdDev = ss.standardDeviation(intervals);
  const hoursSinceLastFailure = currentHours - failures[failures.length-1].operatingHours;
  const zScore = (mtbf - hoursSinceLastFailure) / stdDev;
  const failureProbability = 1 - ss.cumulativeStdNormalProbability(zScore);
  
  return { mtbf: Math.round(mtbf), failureProbability30Days: failureProbability };
}
```

### Anomali Tespiti (Görev 2.4)
```typescript
// backend/src/services/prediction/anomalyDetector.ts
import ss from 'simple-statistics';

export function detectAnomalies(readings: number[], threshold = 2.5) {
  const mean = ss.mean(readings);
  const stdDev = ss.standardDeviation(readings);
  return readings
    .map((value, index) => ({ index, value, zScore: Math.abs((value - mean) / stdDev) }))
    .filter(r => r.zScore > threshold);
}
```

### Vektör Arama (Görev 2.1)
```typescript
// backend/src/utils/vectorSearch.ts
import pgvector from 'pgvector';

export async function findSimilarDocuments(prisma, embedding, companyId, facilityId, limit = 5) {
  const vectorStr = pgvector.toSql(embedding);
  return prisma.$queryRaw`
    SELECT id, content, metadata, 1 - (embedding <=> ${vectorStr}::vector) as similarity
    FROM "DocumentEmbedding"
    WHERE "companyId" = ${companyId} AND "facilityId" = ${facilityId}
    ORDER BY embedding <=> ${vectorStr}::vector
    LIMIT ${limit}
  `;
}
```

### RAG Pipeline (Görev 2.2)
```typescript
// backend/src/services/ai/ragPipeline.ts
import { RecursiveCharacterTextSplitter } from 'langchain/text_splitter';

export async function processDocument(content: string) {
  const splitter = new RecursiveCharacterTextSplitter({
    chunkSize: 1000,
    chunkOverlap: 200,
    separators: ['\n\n', '\n', '. ', ' '],
  });
  return splitter.splitText(content);
}
```

### Socket.io Sunucu (Görev 1.7)
```typescript
// backend/src/socket/socketServer.ts
import { Server } from 'socket.io';

export function initSocketServer(httpServer) {
  const io = new Server(httpServer, {
    cors: { origin: process.env.FRONTEND_URL, credentials: true },
    path: '/ws',
  });
  io.use(async (socket, next) => {
    try {
      socket.data.user = await verifyToken(socket.handshake.auth.token);
      next();
    } catch { next(new Error('Auth error')); }
  });
  io.on('connection', (socket) => {
    socket.on('join:workorder', (id) => socket.join(`wo:${id}`));
    socket.on('comment:send', async (data) => {
      const comment = await saveComment(data);
      io.to(`wo:${data.workOrderId}`).emit('comment:new', comment);
    });
  });
  return io;
}
```

---

## 13. Dosya Yapısı & Konvansiyonlar

### Backend Yeni Dosyalar
```
backend/src/
├── socket/
│   ├── socketServer.ts
│   ├── handlers/commentHandler.ts
│   └── middleware/socketAuth.ts
├── workers/
│   ├── documentWorker.ts
│   ├── predictionWorker.ts
│   ├── emailWorker.ts
│   └── pdfWorker.ts
├── queues/
│   └── index.ts
├── services/
│   ├── ai/
│   │   ├── aiProviderService.ts
│   │   ├── embeddingService.ts
│   │   ├── ragPipeline.ts
│   │   ├── documentLoader.ts
│   │   └── chatService.ts (güncelle)
│   ├── prediction/
│   │   ├── mtbfCalculator.ts
│   │   ├── weibullAnalysis.ts
│   │   ├── trendAnalysis.ts
│   │   └── anomalyDetector.ts
│   ├── certificateService.ts
│   ├── surveyService.ts
│   ├── complianceService.ts
│   ├── sensorService.ts
│   ├── workOrderCommentService.ts
│   ├── purchaseOrderService.ts
│   ├── depreciationService.ts
│   ├── pdfGenerator.ts
│   ├── timeEntryService.ts
│   └── whatsappService.ts
├── routes/
│   ├── certificates.ts
│   ├── surveys.ts
│   ├── compliance.ts
│   ├── sensorReadings.ts
│   ├── predictions.ts
│   ├── workOrderComments.ts
│   ├── purchaseOrders.ts
│   ├── timeEntries.ts
│   ├── dashboardLayouts.ts
│   └── webhooks/whatsapp.ts
├── templates/
│   ├── email/ (MJML şablonları)
│   ├── pdf/ (HTML şablonları)
│   └── whatsapp/ (mesaj şablonları)
├── tools/
│   ├── sensorSimulator.ts
│   └── simulatorConfig.json
├── config/
│   └── aiConfig.ts
└── utils/
    ├── vectorSearch.ts
    └── bullboard.ts
```

### Frontend Yeni Dosyalar
```
frontend/src/
├── pages/
│   ├── Certificates.tsx
│   ├── CertificateDetail.tsx
│   ├── CertificateCreate.tsx
│   ├── Surveys.tsx
│   ├── SurveyDetail.tsx
│   ├── SurveyCreate.tsx
│   ├── Compliance.tsx
│   ├── ComplianceDetail.tsx
│   ├── SensorDashboard.tsx
│   ├── PurchaseOrders.tsx
│   ├── PurchaseOrderDetail.tsx
│   ├── PurchaseOrderCreate.tsx
│   └── Suppliers.tsx
├── components/
│   ├── certificates/
│   │   ├── ClassSocietySelector.tsx
│   │   └── ExpiryBadge.tsx
│   ├── surveys/
│   │   ├── FindingsList.tsx
│   │   └── SurveyStatusBadge.tsx
│   ├── compliance/
│   │   ├── ComplianceTree.tsx
│   │   └── ComplianceProgressBar.tsx
│   ├── sensors/
│   │   ├── SensorChart.tsx
│   │   ├── PredictionCard.tsx
│   │   ├── ManualReadingForm.tsx
│   │   └── ThresholdConfig.tsx
│   ├── workorders/
│   │   ├── CommentPanel.tsx
│   │   ├── CommentInput.tsx
│   │   ├── CommentItem.tsx
│   │   └── WorkOrderTimer.tsx
│   ├── dashboard/
│   │   ├── WidgetGrid.tsx
│   │   ├── WidgetRegistry.ts
│   │   └── widgets/ (8+ widget)
│   ├── facilities/
│   │   ├── SectorSelector.tsx
│   │   └── SectorCard.tsx
│   ├── onboarding/
│   │   ├── OnboardingTour.tsx
│   │   └── tourSteps.ts
│   ├── reports/
│   │   └── PDFExportButton.tsx
│   └── assets/
│       └── DepreciationChart.tsx
├── hooks/
│   ├── useSocket.ts
│   ├── useOnboarding.ts
│   └── useDashboardLayout.ts
```

### Mobil Uygulama (Faz 2)
```
mobile/
├── app.json
├── package.json
├── tsconfig.json
├── src/
│   ├── screens/
│   │   ├── LoginScreen.tsx
│   │   ├── WorkOrderListScreen.tsx
│   │   ├── WorkOrderDetailScreen.tsx
│   │   ├── CreateWorkOrderScreen.tsx
│   │   ├── QRScannerScreen.tsx
│   │   └── SettingsScreen.tsx
│   ├── components/
│   │   ├── WorkOrderCard.tsx
│   │   ├── StatusBadge.tsx
│   │   ├── CommentPanel.tsx
│   │   └── PhotoCapture.tsx
│   ├── services/
│   │   ├── api.ts
│   │   ├── auth.ts
│   │   ├── socket.ts
│   │   └── sync.ts
│   ├── database/
│   │   ├── schema.ts
│   │   ├── models/
│   │   └── sync.ts
│   ├── navigation/
│   │   └── AppNavigator.tsx
│   └── utils/
```

---

## Kritik Kurallar

1. **Tenant izolasyonu ASLA bozulmaz.** Her query `companyId` filtreli olmalı. `req.tenantPrisma` kullan.
2. **Facility izolasyonu.** Non-admin kullanıcılar sadece atandıkları tesis verilerini görmeli.
3. **RAG'da tenant + facility filtresi.** Firma A'nın dokümanı Firma B chatbot'unda çıkmamalı.
4. **Build hatasız.** Her görev sonunda `npx tsc --noEmit` + `npm run build` çalışmalı.
5. **i18n.** Her yeni UI string'i `tr.json` ve `en.json`'a eklenmeli.
6. **Mevcut dosyalara dokunma kuralları:**
   - `docker-compose.yml` → SADECE postgres image (pgvector için)
   - `tenantResolver.ts` → ASLA dokunma
   - `vitest.config.ts` → ASLA dokunma
   - Test helpers → ASLA dokunma
7. **AGPLv3 uyarısı:** Atlas CMMS kodunu kopyalama, sadece referans al.

---

## .env Yeni Değişkenler

```env
# AI Provider (Görev 2.2)
AI_PROVIDER=openai                    # openai | anthropic | ollama
OPENAI_API_KEY=sk-...
ANTHROPIC_API_KEY=sk-ant-...
OPENAI_EMBEDDING_MODEL=text-embedding-3-small
OPENAI_CHAT_MODEL=gpt-4o-mini

# WhatsApp (Görev 3.5)
WHATSAPP_BUSINESS_ACCOUNT_ID=...
WHATSAPP_ACCESS_TOKEN=...
WHATSAPP_PHONE_NUMBER_ID=...
WHATSAPP_VERIFY_TOKEN=...

# PDF (Görev 1.2)
CHROMIUM_PATH=/usr/bin/chromium       # Docker'da
```

---

## Durum Takip Tablosu

| Görev | Durum | Başlangıç | Bitiş | Notlar |
|-------|-------|-----------|-------|--------|
| 1.1 E-posta | ⬜ Bekliyor | | | |
| 1.2 PDF | ⬜ Bekliyor | | | |
| 1.3 Certificate UI | ⬜ Bekliyor | | | |
| 1.4 Survey UI | ⬜ Bekliyor | | | |
| 1.5 Compliance | ⬜ Bekliyor | | | |
| 1.6 Sector Preset UI | ⬜ Bekliyor | | | |
| 1.7 Socket.io | ⬜ Bekliyor | | | |
| 1.8 Onboarding | ⬜ Bekliyor | | | |
| 2.1 pgvector | ⬜ Bekliyor | | | |
| 2.2 Cloud AI | ⬜ Bekliyor | | | |
| 2.3 BullMQ | ⬜ Bekliyor | | | |
| 2.4 Sensör + Prediction | ⬜ Bekliyor | | | |
| 2.5 React Native | ⬜ Bekliyor | | | |
| 2.6 Simülatör | ⬜ Bekliyor | | | |
| 2.7 Timer | ⬜ Bekliyor | | | |
| 2.8 Fotoğraf | ⬜ Bekliyor | | | |
| 3.1 Dashboard Widgets | ⬜ Bekliyor | | | |
| 3.2 PO Modülü | ⬜ Bekliyor | | | |
| 3.3 Zapier | ⬜ Bekliyor | | | |
| 3.4 Offline-First | ⬜ Bekliyor | | | |
| 3.5 WhatsApp | ⬜ Bekliyor | | | |
| 3.6 Amortisman | ⬜ Bekliyor | | | |

---

> Bu doküman Nisan 2026 itibariyle hazırlanmıştır.  
> Tüm GitHub star sayıları yaklaşık değerlerdir.  
> **Neryth CMMS — V7 Rekabet Yol Haritası v1.0**
