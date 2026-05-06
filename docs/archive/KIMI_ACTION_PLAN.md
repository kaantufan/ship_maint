# Kimi K2.5 — Acil Aksiyon Planı

> **Tarih:** 9 Nisan 2026  
> **Durum:** Faz 1 ✅ | Faz 2 ✅ (schema eksik) | Faz 3 ⚠️ %18  
> **Öncelik:** Önce BLOCKER'ları çöz, sonra Faz 3'ü tamamla  

---

## BÖLÜM 0 — KRİTİK BLOCKER (HER ŞEYDEN ÖNCE)

### BLOCKER-001: Prisma Schema'da Eksik Modeller

**Durum:** Servis dosyaları `SensorReading`, `PredictionResult` gibi modelleri kullanıyor ama schema'da bu modeller YOK. Backend çalışamaz.

**Schema dosyası:** `backend/prisma/schema.prisma` (1606 satır)

**Mevcut olan:** Enum'lar (SensorType, DataSource, PredictionType), Supplier modeli, DocumentEmbedding (vector sütunu açık)

**Eksik modeller — hepsini `schema.prisma` sonuna ekle:**

```prisma
// ============================================
// V7: SENSOR & PREDICTION MODELS
// ============================================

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

  company     Company    @relation(fields: [companyId], references: [id])
  facility    Facility   @relation(fields: [facilityId], references: [id])

  @@index([companyId])
  @@index([facilityId])
  @@index([partId, sensorType])
  @@index([readAt])
  @@map("sensor_readings")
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
  createdAt   DateTime   @default(now())
  updatedAt   DateTime   @updatedAt

  company     Company    @relation(fields: [companyId], references: [id])

  @@unique([companyId, partId, sensorType])
  @@index([companyId])
  @@map("sensor_thresholds")
}

model PredictionResult {
  id             String         @id @default(uuid())
  companyId      String
  facilityId     String
  partId         String
  predictionType PredictionType
  value          Json
  algorithm      String
  confidence     Float          @default(0)
  calculatedAt   DateTime       @default(now())

  company        Company        @relation(fields: [companyId], references: [id])
  facility       Facility       @relation(fields: [facilityId], references: [id])

  @@index([companyId])
  @@index([partId])
  @@index([calculatedAt])
  @@map("prediction_results")
}

model TimeEntry {
  id          String    @id @default(uuid())
  companyId   String
  workOrderId String
  userId      String
  startTime   DateTime
  endTime     DateTime?
  duration    Int?
  hourlyRate  Float?
  totalCost   Float?
  notes       String?
  createdAt   DateTime  @default(now())
  updatedAt   DateTime  @updatedAt

  company     Company   @relation(fields: [companyId], references: [id])
  workOrder   WorkOrder @relation(fields: [workOrderId], references: [id])
  user        User      @relation(fields: [userId], references: [id])

  @@index([workOrderId])
  @@index([companyId])
  @@index([userId])
  @@map("time_entries")
}

// ============================================
// V7: PURCHASE ORDER SYSTEM
// ============================================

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
  orderNumber String?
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

  company     Company            @relation(fields: [companyId], references: [id])
  facility    Facility           @relation(fields: [facilityId], references: [id])
  supplier    Supplier           @relation(fields: [supplierId], references: [id])
  items       PurchaseOrderItem[]

  @@index([companyId])
  @@index([facilityId])
  @@index([status])
  @@index([supplierId])
  @@map("purchase_orders")
}

model PurchaseOrderItem {
  id              String @id @default(uuid())
  purchaseOrderId String
  partId          String?
  description     String
  quantity        Int
  unitPrice       Float
  totalPrice      Float
  receivedQty     Int    @default(0)

  purchaseOrder   PurchaseOrder @relation(fields: [purchaseOrderId], references: [id], onDelete: Cascade)

  @@index([purchaseOrderId])
  @@map("purchase_order_items")
}

// ============================================
// V7: DASHBOARD LAYOUT
// ============================================

model DashboardLayout {
  id          String   @id @default(uuid())
  companyId   String
  userId      String
  name        String   @default("Default")
  layout      Json     // react-grid-layout format: [{i, x, y, w, h}]
  widgets     Json     // [{widgetId, config}]
  isDefault   Boolean  @default(false)
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt

  company     Company  @relation(fields: [companyId], references: [id])
  user        User     @relation(fields: [userId], references: [id])

  @@index([companyId, userId])
  @@map("dashboard_layouts")
}
```

**ÖNEMLİ:** Bu modelleri ekledikten sonra ilgili model'lerin (Company, Facility, User, WorkOrder, Supplier) `relation` alanlarını da güncelle. Her birine ters relation ekle:

```prisma
// Company modeline ekle:
sensorReadings    SensorReading[]
sensorThresholds  SensorThreshold[]
predictionResults PredictionResult[]
timeEntries       TimeEntry[]
purchaseOrders    PurchaseOrder[]
dashboardLayouts  DashboardLayout[]

// Facility modeline ekle:
sensorReadings    SensorReading[]
predictionResults PredictionResult[]
purchaseOrders    PurchaseOrder[]

// User modeline ekle:
timeEntries       TimeEntry[]
dashboardLayouts  DashboardLayout[]

// WorkOrder modeline ekle:
timeEntries       TimeEntry[]

// Supplier modeline ekle (zaten varsa kontrol et):
purchaseOrders    PurchaseOrder[]
```

**Sonra çalıştır:**
```bash
cd backend && npx prisma generate
cd backend && npx prisma migrate dev --name add_v7_models
```

### BLOCKER-002: SectorPicker TypeError

**Dosya:** `frontend/src/components/SectorPicker.tsx:59`
**Hata:** `TypeError: key.replace is not a function`
**Sebep:** API string olmayan değer dönüyor, `formatSectorName()` string bekliyor
**Çözüm:** Type guard ekle:

```typescript
function formatSectorName(key: unknown): string {
  if (typeof key !== 'string') return String(key || '');
  return key.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
}
```

---

## BÖLÜM 1 — FAZ 3 GÖREV 3.1: Dashboard Widget (TAMAMLA)

**Mevcut Durum:** %73 — Dosyalar var, drag-drop yok, config UI yok

### 1A. react-grid-layout Entegrasyonu (3 gün)

**Dosya:** `frontend/src/components/dashboard/WidgetGrid.tsx`

Mevcut CSS grid'i kaldır, react-grid-layout ile değiştir:

```typescript
import { Responsive, WidthProvider } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-grid-layout/css/react-resizable/styles.css';

const ResponsiveGridLayout = WidthProvider(Responsive);

// Layout state: [{i: 'widget-id', x: 0, y: 0, w: 4, h: 3, minW: 2, minH: 2}]
// onLayoutChange callback'i ile layout'u backend'e kaydet
```

Gerekli özellikler:
- Drag-drop ile widget taşıma
- Resize ile boyutlandırma
- Responsive breakpoint'ler (lg, md, sm, xs)
- Layout lock/unlock toggle
- Layout kaydetme (backend API'ye POST)

### 1B. Widget Config Modal (2 gün)

**Yeni dosya:** `frontend/src/components/dashboard/WidgetConfigModal.tsx`

Her widget'ın sağ üst köşesinde ayar ikonu. Tıklayınca modal açılır:
- Zaman aralığı seçimi (7 gün, 30 gün, 90 gün, özel)
- Tesis filtresi
- Yenileme sıklığı
- Widget başlığı düzenleme

### 1C. Mock Data Kaldır

`backend/src/services/dashboardLayoutService.ts` — mock data'yı kaldır, gerçek Prisma query'leri ekle (DashboardLayout modelini kullanarak).

---

## BÖLÜM 2 — FAZ 3 GÖREV 3.2: Satın Alma (PO) Modülü (5 gün)

### Backend

**Dosyalar:**
- `backend/src/routes/purchaseOrders.ts` — YENİ
- `backend/src/services/purchaseOrderService.ts` — YENİ

**Endpoint'ler:**
```
GET    /api/purchase-orders          — Liste (filtre: status, supplier, facility)
GET    /api/purchase-orders/:id      — Detay
POST   /api/purchase-orders          — Yeni PO oluştur (DRAFT)
PUT    /api/purchase-orders/:id      — Güncelle
POST   /api/purchase-orders/:id/submit    — DRAFT → PENDING
POST   /api/purchase-orders/:id/approve   — PENDING → APPROVED (MANAGER+)
POST   /api/purchase-orders/:id/order     — APPROVED → ORDERED
POST   /api/purchase-orders/:id/receive   — ORDERED → RECEIVED (stok güncelle!)
POST   /api/purchase-orders/:id/cancel    — Herhangi durum → CANCELLED
GET    /api/purchase-orders/:id/pdf       — PO belgesi PDF
```

**İş kuralları:**
- Sadece DRAFT düzenlenebilir
- APPROVE: MANAGER veya üstü gerekli
- RECEIVE: `receivedQty` girilir, Parts tablosundaki stok otomatik güncellenir
- CANCEL: sadece DRAFT veya PENDING'den yapılabilir (ORDERED iptal edilemez)
- `orderNumber` auto-increment: `PO-2026-0001`

**RBAC:**
- REQUESTER: sadece kendi oluşturduklarını görebilir
- VIEWER: sadece oku
- TECHNICIAN: oluşturabilir (DRAFT), submit edebilir
- MANAGER+: approve/reject

### Frontend

**Dosyalar:**
- `frontend/src/pages/PurchaseOrders.tsx` — Liste sayfası
- `frontend/src/pages/PurchaseOrderDetail.tsx` — Detay + durum yönetimi
- `frontend/src/pages/PurchaseOrderCreate.tsx` — Oluşturma formu
- `frontend/src/components/purchaseorders/POStatusFlow.tsx` — Durum akış gösterimi
- `frontend/src/components/purchaseorders/POItemsTable.tsx` — Kalem tablosu

**UI Notları:**
- Durum akışı görsel (DRAFT → PENDING → APPROVED → ORDERED → RECEIVED)
- Item ekleme: parça seç (mevcut Parts listesinden) veya serbest metin
- Toplam maliyet otomatik hesaplama
- Supplier seçici (mevcut Supplier listesinden)

---

## BÖLÜM 3 — FAZ 3 GÖREV 3.4: Offline-First (4 gün)

### Service Worker (Workbox)

**Dosyalar:**
- `frontend/src/service-worker.ts` — YENİ
- `frontend/vite.config.ts` — vite-plugin-pwa ekle

```bash
cd frontend && npm install vite-plugin-pwa workbox-precaching workbox-routing workbox-strategies
```

**Cache stratejileri:**
- App shell (HTML, JS, CSS): CacheFirst
- API data: StaleWhileRevalidate  
- Resimler: CacheFirst (30 gün expiry)
- Font: CacheFirst (1 yıl)

### IndexedDB (Dexie.js)

**Dosyalar:**
- `frontend/src/db/offlineDatabase.ts` — YENİ
- `frontend/src/db/syncEngine.ts` — YENİ

```bash
cd frontend && npm install dexie dexie-react-hooks
```

**Offline kuyruk:**
```typescript
// Offline yapılan işlemler Dexie'ye kaydedilir
// Online olunca sırayla API'ye gönderilir
interface OfflineAction {
  id: string;
  type: 'CREATE_WORK_ORDER' | 'UPDATE_STATUS' | 'ADD_COMMENT' | 'ADD_READING';
  payload: any;
  createdAt: Date;
  synced: boolean;
}
```

**Background Sync:**
- `navigator.serviceWorker.ready.then(reg => reg.sync.register('sync-offline-actions'))`
- Service Worker'da `sync` event'ini dinle → offline kuyruktan API'ye gönder

---

## BÖLÜM 4 — FAZ 3 GÖREV 3.5: WhatsApp Business API (3 gün)

**Dosyalar:**
- `backend/src/services/whatsappService.ts` — YENİ
- `backend/src/routes/webhooks/whatsapp.ts` — YENİ
- `backend/src/templates/whatsapp/workOrderAssigned.ts` — YENİ

```bash
cd backend && npm install whatsapp-cloud-api
```

**notificationDispatcher.ts güncelle:**
```typescript
// Mevcut kanallar: IN_APP, EMAIL, PUSH
// Yeni kanal ekle: WHATSAPP
case 'WHATSAPP':
  await whatsappService.sendTemplateMessage(user.phone, templateName, params);
  break;
```

**Şablon mesajlar (Meta onayı gerekir):**
1. `work_order_assigned` — "Merhaba {{1}}, size yeni bir iş emri atandı: {{2}}. Kabul: 1, Red: 2"
2. `maintenance_reminder` — "Hatırlatma: {{1}} ekipmanının bakımı {{2}} tarihinde"
3. `sla_violation` — "⚠️ SLA İhlali: {{1}} iş emri {{2}} süresini aştı"

**Webhook endpoint (gelen yanıtlar):**
```
POST /api/webhooks/whatsapp
- Meta verification (GET ile token doğrulama)
- Gelen mesaj işleme: "1" → iş emri kabul, "2" → red
```

---

## BÖLÜM 5 — FAZ 3 GÖREV 3.3: Zapier (3 gün)

```bash
npm install -g zapier-platform-cli
mkdir zapier-integration && cd zapier-integration
zapier init . --template=minimal
```

**Trigger'lar:**
- `work_order_created` — Neryth webhook'u tetikler
- `work_order_completed` — tamamlanan iş emri
- `sla_violation` — SLA ihlali
- `stock_low` — düşük stok

**Action'lar:**
- `create_work_order` — dışarıdan iş emri oluştur
- `update_work_order_status` — durum güncelle

Her trigger, Neryth'in mevcut webhook sistemini (`backend/src/routes/webhooks.ts`) kullanır. Zapier subscribe olur, Neryth event'te webhook gönderir.

---

## BÖLÜM 6 — FAZ 3 GÖREV 3.6: Amortisman (2 gün)

### Schema

Asset modeline alanlar ekle (yorum satırında olanları aç):
```prisma
// Asset modeline ekle:
purchasePrice        Float?
purchaseDate         DateTime?
depreciationMethod   String?    // LINEAR, DECLINING_BALANCE
usefulLifeYears      Int?
salvageValue         Float?
```

### Backend

**Dosya:** `backend/src/services/depreciationService.ts` — YENİ

```typescript
export function calculateDepreciation(asset: Asset): {
  currentValue: number;
  monthlyDepreciation: number;
  totalDepreciation: number;
  percentDepreciated: number;
} {
  if (asset.depreciationMethod === 'LINEAR') {
    // (purchasePrice - salvageValue) / usefulLifeYears / 12 = aylık
  } else if (asset.depreciationMethod === 'DECLINING_BALANCE') {
    // Azalan bakiye: rate = 2 / usefulLifeYears, her yıl kalan değer * rate
  }
}
```

### Frontend

**Dosya:** `frontend/src/components/assets/DepreciationChart.tsx` — YENİ

Recharts ile zaman bazlı değer grafiği. Y ekseni: TL değer, X ekseni: yıl. İki çizgi: book value + accumulated depreciation.

---

## BÖLÜM 7 — EK DÜZELTMELER

### 7A. MJML E-posta Şablonları Eksik

```bash
cd backend && npm install mjml
```

Şablon dosyaları oluştur:
- `backend/src/templates/email/workOrderAssigned.mjml`
- `backend/src/templates/email/slaViolation.mjml`
- `backend/src/templates/email/maintenanceReminder.mjml`
- `backend/src/templates/email/stockLow.mjml`
- `backend/src/templates/email/certificateExpiring.mjml`

`emailService.ts`'deki inline HTML'leri MJML şablonlarına taşı.

### 7B. i18n Eksiklikleri

20+ sayfada Türkçe çeviri eksik. `frontend/src/i18n/locales/tr.json` ve `en.json` taranıp eksik key'ler eklenmeli.

---

## YÜRÜTME SIRASI

```
Adım 0: BLOCKER'ları çöz (0.5 gün)
  ├── Prisma schema'ya eksik modelleri ekle
  ├── Migration çalıştır
  ├── SectorPicker TypeError düzelt
  └── npx tsc --noEmit + npm run build → HATASIZ olmalı

Adım 1: Dashboard Widget tamamla (3 gün)
  ├── react-grid-layout entegre et
  ├── Widget config modal ekle
  └── Mock data kaldır → gerçek Prisma

Adım 2: PO Modülü (5 gün)
  ├── Backend route + servis
  ├── Frontend 3 sayfa + 2 component
  └── Stok güncelleme entegrasyonu

Adım 3: Offline-First PWA (4 gün)
  ├── Workbox + service worker
  ├── Dexie.js offline kuyruk
  └── Background sync

Adım 4: WhatsApp (3 gün)
  ├── WhatsApp servis
  ├── Webhook endpoint
  └── notificationDispatcher güncelle

Adım 5: Zapier (3 gün)
  ├── CLI proje oluştur
  ├── 4 trigger + 2 action
  └── Mevcut webhook sistemine bağla

Adım 6: Amortisman (2 gün)
  ├── Schema güncelle
  ├── Hesaplama servisi
  └── Grafik component

Adım 7: Düzeltmeler (2 gün)
  ├── MJML şablonları
  └── i18n eksiklikleri

→ /v7-quality-gate
→ /v7-final-gate
→ /v7-ship-decision
```

**Toplam tahmini süre: ~22.5 gün**

---

## DOKUNMA KURALLARI

- `backend/src/middleware/tenantResolver.ts` → ASLA dokunma
- `vitest.config.ts` → ASLA dokunma
- `docker-compose.yml` → SADECE postgres image (zaten ankane/pgvector:pg16)
- Test helpers → ASLA dokunma
- Her değişiklikten sonra: `npx tsc --noEmit && npm run build`
- Her yeni route'ta: `tenantPrisma` kullan, RBAC middleware ekle
- Her yeni UI string'inde: `tr.json` + `en.json` güncelle
- Tenant izolasyonu: her query'de `companyId` filtresi

---

**Bu dosyayı Kimi K2.5'e direkt ver. Adım adım takip etsin.**
