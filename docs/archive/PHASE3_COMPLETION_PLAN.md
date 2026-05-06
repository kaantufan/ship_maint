# Phase 3 Tamamlama Stratejisi ve Uygulama Planı

**Belge ID:** PHASE3-COMPLETION-PLAN-2026-04-09  
**Tarih:** 9 Nisan 2026  
**Kaynaklar:** 
- Kimi K2.5 Acil Aksiyon Planı (kimi_action_plan.md)
- Phase 3 Doğrulama Denetim Raporu (PHASE3_AUDIT_REPORT.md)
- Neryth V7 Master Plan (NERYTH_V7_PLAN.md)

---

## 1. Yürütme Özeti

### Mevcut Durum Analizi

| Metrik | Değer | Hedef |
|--------|-------|-------|
| **Phase 3 Tamamlanma** | %18 | %100 |
| **Kritik Bloklayıcılar** | 2 adet | 0 adet |
| **Yüksek Öncelikli Görevler** | 5 adet | 0 adet |
| **Orta Öncelikli Görevler** | 4 adet | 0 adet |

### Önceki Denetim Bulguları Özeti

| Görev | Uygulama Durumu | Güven Skoru | Ana Eksiklik |
|-------|-----------------|-------------|--------------|
| **3.1 Dashboard Widget** | %73 | 73/100 | Drag-drop, config UI |
| **3.2 Satın Alma (PO)** | %15 | 15/100 | Tüm modül eksik |
| **3.3 Zapier** | %0 | 0/100 | Entegrasyon yok |
| **3.4 Offline-First** | %10 | 10/100 | Workbox/Dexie yok |
| **3.5 WhatsApp** | %0 | 0/100 | API entegrasyonu yok |
| **3.6 Amortisman** | %20 | 20/100 | Hesaplama mantığı yok |

### Stratejik Hedef

**22.5 iş günü** içinde Phase 3'ü tamamlayarak UpKeep & MaintainX ile rekabet edebilir özellik setine ulaşmak.

---

## 2. Kapsam ve Kabul Kriterleri

### 2.1 Phase 3 Kesin Kapsamı

```
┌─────────────────────────────────────────────────────────────────┐
│                    PHASE 3 KAPSAM HARİTASI                      │
├─────────────────────────────────────────────────────────────────┤
│                                                                 │
│  [MUST HAVE] - Kritik Yol (Ship Blocker)                        │
│  ├── 3.1 Dashboard Widget System (drag-drop + persistence)      │
│  ├── 3.2 Purchase Order Module (workflow + PDF)               │
│  └── 3.4 Offline-First PWA (Workbox + Dexie)                   │
│                                                                 │
│  [SHOULD HAVE] - Farklılaştırıcı                              │
│  ├── 3.5 WhatsApp Business API (Türkiye pazarı için)          │
│  └── 3.6 Asset Depreciation (Muhasebe entegrasyonu)          │
│                                                                 │
│  [NICE TO HAVE] - Ekosistem                                    │
│  └── 3.3 Zapier Integration (200+ uygulama bağlantısı)         │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

### 2.2 Kabul Kriterleri (Definition of Done)

Her görev için genel kabul kriterleri:

| Kriter | Açıklama | Doğrulama Yöntemi |
|--------|----------|-------------------|
| **Fonksiyonel** | Tüm spec'deki özellikler çalışıyor | Manuel test senaryoları |
| **Teknik** | TypeScript hatasız derleniyor | `npx tsc --noEmit` |
| **Kalite** | Build başarılı | `npm run build` |
| **Güvenlik** | Tenant izolasyonu doğrulanmış | Code review + test |
| **UX** | i18n (TR + EN) tamamlanmış | Dil dosyası kontrolü |
| **Performans** | Sayfa yüklenme < 3 saniye | Lighthouse audit |

---

## 3. Bağımlılık Haritası ve Kritik Yol

### 3.1 Görev Bağımlılıkları

```
[ADIM 0] BLOCKER Çözümü (0.5 gün)
    │
    ├── Prisma Schema Eksik Modeller → [Migration]
    │
    ▼
[ADIM 1] Dashboard Widget (3 gün)
    │
    ├── react-grid-layout entegrasyonu
    ├── Widget config modal
    └── Mock → Gerçek Prisma
    │
    ▼
[ADIM 2] Purchase Order (5 gün) ─────────┐
    │                                     │
    ├── Backend API                      │
    ├── Frontend sayfalar               │
    └── Stok entegrasyonu               │
    │                                     │
    ▼                                     ▼
[ADIM 3] Offline-First (4 gün)    [ADIM 4] WhatsApp (3 gün)
    │                                     │
    ├── Workbox SW                       ├── WhatsApp servis
    ├── Dexie.js                         ├── Webhook endpoint
    └── Background sync                  └── Şablon mesajlar
    │
    ▼
[ADIM 5] Zapier (3 gün - paralel)
    │
    └── CLI + Trigger/Action tanımları
    │
    ▼
[ADIM 6] Amortisman (2 gün)
    │
    ├── Schema güncelle
    ├── Hesaplama servisi
    └── Grafik component
    │
    ▼
[ADIM 7] Düzeltmeler (2 gün)
    │
    ├── MJML şablonları
    └── i18n eksiklikleri
    │
    ▼
[KALİTE KAPILARI]
    │
    ├── /v7-quality-gate
    ├── /v7-final-gate
    └── /v7-ship-decision
```

### 3.2 Kritik Yol Analizi

| Yol | Süre | Risk | Yedek Plan |
|-----|------|------|------------|
| **0→1→2→3→7** (MUST HAVE) | 14.5 gün | Yüksek | PO modülü kısılabilir |
| **0→1→2→4→7** (Türkiye) | 13.5 gün | Orta | SMS fallback hazır |
| **0→1→5** (Ekosistem) | 6.5 gün | Düşük | V8'e ertelenebilir |

**Kritik Yol:** Adım 0 → 1 → 2 → 3 → 7 (Toplam: 14.5 gün)

---

## 4. Detaylı Uygulama Planı

### 4.1 ADIM 0: Kritik Bloklayıcı Çözümü (0.5 gün)

#### 0A. Prisma Schema Güncellemesi

**Dosya:** `backend/prisma/schema.prisma`

**Eklenecek Modeller:**
- ✅ SensorReading (Faz 2)
- ✅ SensorThreshold (Faz 2)
- ✅ PredictionResult (Faz 2)
- ✅ TimeEntry (Faz 2)
- ✅ PurchaseOrder (Faz 3)
- ✅ PurchaseOrderItem (Faz 3)
- ✅ DashboardLayout (Faz 3)

**İlişki Güncellemeleri:**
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

// Supplier modeline ekle:
purchaseOrders    PurchaseOrder[]
```

**Komutlar:**
```bash
cd backend
npx prisma generate
npx prisma migrate dev --name add_v7_models
```

**Başarı Kriteri:** Migration hatasız çalışır, Prisma Client güncellenir.

#### 0B. SectorPicker TypeError Düzeltmesi

**Dosya:** `frontend/src/components/SectorPicker.tsx:59`

**Hata:** `TypeError: key.replace is not a function`

**Çözüm:**
```typescript
function formatSectorName(key: unknown): string {
  if (typeof key !== 'string') return String(key || '');
  return key.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
}
```

**Başarı Kriteri:** SectorPicker hatasız çalışır, sektör isimleri doğru formatlanır.

---

### 4.2 ADIM 1: Dashboard Widget Sistemi Tamamlama (3 gün)

#### 1A. react-grid-layout Entegrasyonu (1.5 gün)

**Hedef:** CSS Grid yerine sürükle-bırak grid

**Dosya:** `frontend/src/components/dashboard/WidgetGrid.tsx`

**Değişiklikler:**
1. Import güncelle:
```typescript
import { Responsive, WidthProvider } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';

const ResponsiveGridLayout = WidthProvider(Responsive);
```

2. Grid implementasyonu:
```typescript
<ResponsiveGridLayout
  className="layout"
  layouts={{ lg: layout }}
  breakpoints={{ lg: 1200, md: 996, sm: 768, xs: 480, xxs: 0 }}
  cols={{ lg: 12, md: 10, sm: 6, xs: 4, xxs: 2 }}
  rowHeight={60}
  onLayoutChange={(layout) => saveLayout(layout)}
  draggableHandle=".widget-drag-handle"
  isDraggable={!readOnly}
  isResizable={!readOnly}
>
  {widgets.map(renderWidget)}
</ResponsiveGridLayout>
```

**Kabul Kriterleri:**
- [ ] Widget'lar sürüklenebiliyor
- [ ] Widget'lar yeniden boyutlandırılabiliyor
- [ ] Layout değişiklikleri backend'e kaydediliyor
- [ ] Responsive davranış çalışıyor

#### 1B. Widget Konfigürasyon Modalı (1 gün)

**Yeni Dosya:** `frontend/src/components/dashboard/WidgetConfigModal.tsx`

**Özellikler:**
- Zaman aralığı seçimi (7 gün, 30 gün, 90 gün, 1 yıl, özel)
- Tesis filtresi (multi-select)
- Yenileme sıklığı (30s, 1m, 5m, 15m, 30m, 1h)
- Widget başlığı düzenleme
- Veri kaynağı seçimi (varsa)

**Kabul Kriterleri:**
- [ ] Her widget'ta ayar ikonu görünüyor
- [ ] Modal açılıyor ve form elemanları çalışıyor
- [ ] Ayarlar widget'ta uygulanıyor
- [ ] Backend'e kaydediliyor

#### 1C. Mock → Gerçek Veri (0.5 gün)

**Dosya:** `backend/src/services/dashboardLayoutService.ts`

**Değişiklik:** Mock data kaldır, Prisma query'leri ekle.

**Kabul Kriterleri:**
- [ ] Layout'lar kullanıcı bazlı kaydediliyor
- [ ] Layout'lar facility bazlı filtrelenebiliyor
- [ ] Varsayılan layout otomatik oluşturuluyor

---

### 4.3 ADIM 2: Satın Alma (PO) Modülü (5 gün)

#### 2A. Backend API (2 gün)

**Yeni Dosyalar:**
- `backend/src/routes/purchaseOrders.ts`
- `backend/src/services/purchaseOrderService.ts`

**Endpoint'ler:**
```
GET    /api/purchase-orders              — Liste (filtre: status, supplier, facility)
GET    /api/purchase-orders/:id          — Detay
POST   /api/purchase-orders            — Yeni PO (DRAFT)
PUT    /api/purchase-orders/:id        — Güncelle (sadece DRAFT)
POST   /api/purchase-orders/:id/submit — DRAFT → PENDING
POST   /api/purchase-orders/:id/approve— PENDING → APPROVED (MANAGER+)
POST   /api/purchase-orders/:id/order  — APPROVED → ORDERED
POST   /api/purchase-orders/:id/receive— ORDERED → RECEIVED + stok güncelle
POST   /api/purchase-orders/:id/cancel  — DRAFT/PENDING → CANCELLED
GET    /api/purchase-orders/:id/pdf     — PDF belgesi
```

**İş Kuralları:**
1. Sadece DRAFT durumundaki PO düzenlenebilir
2. APPROVE işlemi için MANAGER veya üstü rol gerekli
3. RECEIVE işleminde `receivedQty` girilir, Parts stoğu otomatik güncellenir
4. CANCEL sadece DRAFT veya PENDING'den yapılabilir
5. ORDERED durumundaki PO iptal edilemez
6. `orderNumber` auto-increment format: `PO-2026-0001`

**RBAC Kuralları:**
- REQUESTER: Sadece kendi oluşturduklarını görebilir
- VIEWER: Sadece okuma
- TECHNICIAN: Oluşturabilir (DRAFT), submit edebilir
- MANAGER+: Onay/Red, tüm PO'ları görüntüleme
- ADMIN: Tam yetki

**Kabul Kriterleri:**
- [ ] Tüm endpoint'ler çalışıyor
- [ ] İş kuralları doğru uygulanıyor
- [ ] RBAC middleware doğru çalışıyor
- [ ] Tenant izolasyonu sağlanıyor
- [ ] Stok güncelleme otomatik yapılıyor

#### 2B. Frontend Sayfaları (2 gün)

**Yeni Dosyalar:**
- `frontend/src/pages/PurchaseOrders.tsx` — Liste
- `frontend/src/pages/PurchaseOrderDetail.tsx` — Detay
- `frontend/src/pages/PurchaseOrderCreate.tsx` — Oluşturma
- `frontend/src/components/purchaseorders/POStatusFlow.tsx` — Durum akışı
- `frontend/src/components/purchaseorders/POItemsTable.tsx` — Kalem tablosu

**Liste Sayfası (PurchaseOrders.tsx):**
- Filtreleme: Durum, Tedarikçi, Tesis, Tarih aralığı
- Tablo: PO No, Tedarikçi, Durum, Toplam, Tarih, İşlemler
- Hızlı actions: Görüntüle, Düzenle (sadece DRAFT), İptal
- Toplu işlemler (seçili PO'lar için)

**Detay Sayfası (PurchaseOrderDetail.tsx):**
- PO başlık bilgileri (kart görünümü)
- Durum akışı görsel (stepper)
- Kalem tablosu (ürünler)
- Durum geçiş butonları (context-aware)
- PDF indirme
- Aktivite log (kim ne zaman onayladı vb.)

**Oluşturma Formu (PurchaseOrderCreate.tsx):**
- Tedarikçi seçimi (autocomplete)
- Tesis seçimi
- Notlar
- Kalem ekleme/çıkarma:
  - Parça seç (mevcut Parts listesinden) veya serbest metin
  - Miktar
  - Birim fiyat
  - Toplam (otomatik)
- Toplam maliyet (otomatik hesaplama)

**Kabul Kriterleri:**
- [ ] Tüm sayfalar çalışıyor
- [ ] Durum geçişleri doğru görünüyor
- [ ] Form validasyonları çalışıyor
- [ ] Stok seçimi autocomplete çalışıyor
- [ ] Toplam hesaplama doğru

#### 2C. Stok Entegrasyonu (1 gün)

**Dosya:** `backend/src/services/purchaseOrderService.ts`

**Stok Güncelleme Mantığı:**
```typescript
// PO durumu RECEIVED olduğunda
async function updateStockOnReceive(poId: string) {
  const po = await getPurchaseOrder(poId);
  
  for (const item of po.items) {
    if (item.partId) {
      await prisma.part.update({
        where: { id: item.partId },
        data: {
          stockQuantity: { increment: item.receivedQty }
        }
      });
      
      // Stok hareketi kaydı
      await prisma.stockMovement.create({
        data: {
          partId: item.partId,
          type: 'IN',
          quantity: item.receivedQty,
          reference: `PO-${po.orderNumber}`,
          // ...
        }
      });
    }
  }
}
```

**Kabul Kriterleri:**
- [ ] PO RECEIVED olduğunda stok artıyor
- [ ] Stok hareketi kaydediliyor
- [ ] Negatif stok kontrolü yapılıyor

---

### 4.4 ADIM 3: Offline-First PWA (4 gün)

#### 3A. Workbox Service Worker (1.5 gün)

**Yeni Dosya:** `frontend/src/service-worker.ts`

**Kurulum:**
```bash
cd frontend
npm install vite-plugin-pwa workbox-precaching workbox-routing workbox-strategies
```

**Vite Config Güncelleme:**
```typescript
// vite.config.ts
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg}'],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/api\./,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'api-cache',
              expiration: {
                maxEntries: 100,
                maxAgeSeconds: 60 * 60 * 24 // 24 saat
              }
            }
          },
          {
            urlPattern: /\.(?:png|jpg|jpeg|svg|gif)$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'image-cache',
              expiration: {
                maxEntries: 50,
                maxAgeSeconds: 60 * 60 * 24 * 30 // 30 gün
              }
            }
          }
        ]
      }
    })
  ]
})
```

**Kabul Kriterleri:**
- [ ] Service Worker kayıtlı
- [ ] App shell cache-first çalışıyor
- [ ] API data stale-while-revalidate çalışıyor
- [ ] Offline sayfa gösteriliyor

#### 3B. Dexie.js IndexedDB (1.5 gün)

**Yeni Dosyalar:**
- `frontend/src/db/offlineDatabase.ts`
- `frontend/src/db/syncEngine.ts`

**Kurulum:**
```bash
cd frontend
npm install dexie dexie-react-hooks
```

**OfflineDatabase Tanımı:**
```typescript
import Dexie from 'dexie';

export interface OfflineAction {
  id?: string;
  type: 'CREATE_WORK_ORDER' | 'UPDATE_STATUS' | 'ADD_COMMENT' | 'ADD_READING' | 'CREATE_PO';
  payload: any;
  createdAt: Date;
  synced: boolean;
  retryCount: number;
  error?: string;
}

export class OfflineDatabase extends Dexie {
  actions!: Dexie.Table<OfflineAction, string>;
  cache!: Dexie.Table<any, string>;

  constructor() {
    super('NerythOfflineDB');
    this.version(1).stores({
      actions: '++id, type, synced, createdAt',
      cache: 'key, timestamp'
    });
  }
}

export const offlineDB = new OfflineDatabase();
```

**Sync Engine:**
```typescript
export async function syncOfflineActions() {
  const unsynced = await offlineDB.actions
    .where('synced')
    .equals(false)
    .and(action => action.retryCount < 3)
    .toArray();

  for (const action of unsynced) {
    try {
      await executeOnlineAction(action);
      await offlineDB.actions.update(action.id!, { synced: true });
    } catch (error) {
      await offlineDB.actions.update(action.id!, {
        retryCount: action.retryCount + 1,
        error: error.message
      });
    }
  }
}
```

**Kabul Kriterleri:**
- [ ] Dexie database oluşturuluyor
- [ ] Offline action'lar kaydediliyor
- [ ] Online olunca sync çalışıyor
- [ ] Çakışma çözümü (last-write-wins) çalışıyor

#### 3C. Background Sync (1 gün)

**Service Worker Güncelleme:**
```typescript
// service-worker.ts
self.addEventListener('sync', (event) => {
  if (event.tag === 'sync-offline-actions') {
    event.waitUntil(syncOfflineActions());
  }
});

// Online event'te sync tetikle
window.addEventListener('online', () => {
  navigator.serviceWorker.ready.then(registration => {
    registration.sync.register('sync-offline-actions');
  });
});
```

**Kabul Kriterleri:**
- [ ] Background sync API kullanılıyor
- [ ] Online event sync tetikliyor
- [ ] Manuel sync butonu çalışıyor

---

### 4.5 ADIM 4: WhatsApp Business API (3 gün)

#### 4A. WhatsApp Servis (1 gün)

**Yeni Dosya:** `backend/src/services/whatsappService.ts`

**Kurulum:**
```bash
cd backend
npm install whatsapp-cloud-api
```

**Servis Implementasyonu:**
```typescript
import { WhatsAppAPI } from 'whatsapp-cloud-api';

const whatsapp = new WhatsAppAPI({
  accessToken: process.env.WHATSAPP_ACCESS_TOKEN!,
  phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID!,
  version: 'v18.0'
});

export async function sendTemplateMessage(
  to: string,
  templateName: string,
  languageCode: string = 'tr',
  components?: any[]
) {
  // Telefon numarasını formatla
  const formattedPhone = to.replace(/\D/g, '');
  
  return await whatsapp.sendTemplateMessage(
    formattedPhone,
    templateName,
    languageCode,
    components
  );
}
```

**Kabul Kriterleri:**
- [ ] API bağlantısı kuruluyor
- [ ] Template mesaj gönderiliyor
- [ ] Hata yönetimi çalışıyor

#### 4B. Webhook Endpoint (1 gün)

**Yeni Dosya:** `backend/src/routes/webhooks/whatsapp.ts`

**Endpoint'ler:**
```
GET  /api/webhooks/whatsapp — Meta verification
POST /api/webhooks/whatsapp — Gelen mesaj/yanıt
```

**Implementasyon:**
```typescript
// Meta verification
router.get('/whatsapp', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    res.status(200).send(challenge);
  } else {
    res.sendStatus(403);
  }
});

// Gelen mesaj işleme
router.post('/whatsapp', async (req, res) => {
  const { messages } = req.body.entry?.[0]?.changes?.[0]?.value || {};
  
  for (const message of messages || []) {
    const from = message.from;
    const body = message.text?.body;
    
    // "1" → iş emri kabul
    // "2" → iş emri red
    if (body === '1') {
      await acceptWorkOrder(from);
    } else if (body === '2') {
      await rejectWorkOrder(from);
    }
  }
  
  res.sendStatus(200);
});
```

**Kabul Kriterleri:**
- [ ] Meta verification çalışıyor
- [ ] Gelen mesajlar işleniyor
- [ ] İş emri kabul/red çalışıyor

#### 4C. Notification Dispatcher Güncelleme (1 gün)

**Dosya:** `backend/src/services/notificationDispatcher.ts`

**Güncelleme:**
```typescript
// Mevcut kanallar: IN_APP, EMAIL, PUSH
// Yeni: WHATSAPP

async function dispatchNotification(notification: Notification) {
  const user = await getUserPreferences(notification.userId);
  
  for (const channel of user.channels) {
    switch (channel) {
      case 'IN_APP':
        await createInAppNotification(notification);
        break;
      case 'EMAIL':
        await emailService.send(notification);
        break;
      case 'WHATSAPP':
        if (user.phone) {
          await whatsappService.sendTemplateMessage(
            user.phone,
            notification.templateName,
            'tr',
            notification.templateParams
          );
        }
        break;
    }
  }
}
```

**Şablon Mesajlar (Meta onayı gerekli):**
1. `work_order_assigned` — "Merhaba {{1}}, size yeni iş emri: {{2}}. Kabul: 1, Red: 2"
2. `maintenance_reminder` — "Hatırlatma: {{1}} bakımı {{2}} tarihinde"
3. `sla_violation` — "⚠️ SLA İhlali: {{1}} {{2}} süresini aştı"

**Kabul Kriterleri:**
- [ ] Bildirim kanalı olarak WhatsApp seçilebiliyor
- [ ] Şablon mesajlar gönderiliyor
- [ ] İki yönlü mesajlaşma çalışıyor

---

### 4.6 ADIM 5: Zapier Entegrasyonu (3 gün)

**Not:** Bu görev paralel olarak yürütülebilir (bağımlılık yok).

#### 5A. Zapier CLI Proje (0.5 gün)

```bash
npm install -g zapier-platform-cli
mkdir zapier-integration && cd zapier-integration
zapier init . --template=typescript
npm install
```

#### 5B. Trigger'lar (1.5 gün)

**Trigger Tanımları:**
```typescript
// triggers/workOrderCreated.ts
const workOrderCreated = {
  key: 'work_order_created',
  noun: 'Work Order',
  display: {
    label: 'New Work Order',
    description: 'Triggers when a new work order is created.'
  },
  operation: {
    type: 'hook',
    performSubscribe: async (z, bundle) => {
      // Neryth webhook subscribe endpoint'ine istek
      const response = await z.request({
        url: `${bundle.authData.apiUrl}/webhooks/zapier`,
        method: 'POST',
        body: {
          event: 'work_order.created',
          targetUrl: bundle.targetUrl
        }
      });
      return response.data;
    },
    performUnsubscribe: async (z, bundle) => {
      // Unsubscribe logic
    },
    perform: async (z, bundle) => {
      return [bundle.cleanedRequest];
    },
    sample: {
      id: 'wo-123',
      title: 'Sample Work Order',
      status: 'OPEN',
      priority: 'HIGH'
    }
  }
};
```

**Trigger Listesi:**
1. `work_order_created` — Yeni iş emri
2. `work_order_completed` — Tamamlanan iş emri
3. `sla_violation` — SLA ihlali
4. `stock_low` — Düşük stok

#### 5C. Action'lar (1 gün)

**Action Tanımları:**
```typescript
// actions/createWorkOrder.ts
const createWorkOrder = {
  key: 'create_work_order',
  noun: 'Work Order',
  display: {
    label: 'Create Work Order',
    description: 'Creates a new work order in Neryth.'
  },
  operation: {
    inputFields: [
      { key: 'title', required: true, type: 'string' },
      { key: 'description', type: 'text' },
      { key: 'priority', choices: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] },
      { key: 'partId', type: 'string' },
      { key: 'assignedToId', type: 'string' }
    ],
    perform: async (z, bundle) => {
      const response = await z.request({
        url: `${bundle.authData.apiUrl}/work-orders`,
        method: 'POST',
        body: bundle.inputData
      });
      return response.data;
    }
  }
};
```

**Action Listesi:**
1. `create_work_order` — İş emri oluştur
2. `update_work_order_status` — Durum güncelle

**Kabul Kriterleri:**
- [ ] Zapier uygulaması oluşturuluyor
- [ ] 4 trigger tanımlanmış
- [ ] 2 action tanımlanmış
- [ ] Webhook subscription çalışıyor

---

### 4.7 ADIM 6: Amortisman Takibi (2 gün)

#### 6A. Schema Güncelleme (0.5 gün)

**Dosya:** `backend/prisma/schema.prisma`

**Asset Modeli Güncelleme:**
```prisma
model Asset {
  // Mevcut alanlar...
  
  // Yeni alanlar:
  purchasePrice        Float?
  purchaseDate         DateTime?
  depreciationMethod   String?    // LINEAR, DECLINING_BALANCE
  usefulLifeYears      Int?
  salvageValue         Float?
}
```

#### 6B. Hesaplama Servisi (0.75 gün)

**Yeni Dosya:** `backend/src/services/depreciationService.ts`

**Implementasyon:**
```typescript
export interface DepreciationResult {
  currentValue: number;
  monthlyDepreciation: number;
  totalDepreciation: number;
  percentDepreciated: number;
  accumulatedDepreciation: number;
}

export function calculateDepreciation(asset: Asset): DepreciationResult {
  if (!asset.purchasePrice || !asset.usefulLifeYears) {
    throw new Error('Asset missing required depreciation fields');
  }

  const salvageValue = asset.salvageValue || 0;
  const depreciableAmount = asset.purchasePrice - salvageValue;
  const purchaseDate = new Date(asset.purchaseDate || Date.now());
  const now = new Date();
  const monthsOwned = (now.getFullYear() - purchaseDate.getFullYear()) * 12 + 
                     (now.getMonth() - purchaseDate.getMonth());

  if (asset.depreciationMethod === 'LINEAR') {
    // Doğrusal: (Cost - Salvage) / Life / 12 = aylık
    const monthlyDepreciation = depreciableAmount / asset.usefulLifeYears / 12;
    const accumulatedDepreciation = Math.min(monthlyDepreciation * monthsOwned, depreciableAmount);
    
    return {
      currentValue: asset.purchasePrice - accumulatedDepreciation,
      monthlyDepreciation,
      totalDepreciation: depreciableAmount,
      percentDepreciated: (accumulatedDepreciation / depreciableAmount) * 100,
      accumulatedDepreciation
    };
  } else if (asset.depreciationMethod === 'DECLINING_BALANCE') {
    // Azalan bakiye: rate = 2 / usefulLife
    const rate = 2 / asset.usefulLifeYears;
    const yearsOwned = monthsOwned / 12;
    
    let bookValue = asset.purchasePrice;
    let accumulatedDepreciation = 0;
    
    for (let i = 0; i < Math.floor(yearsOwned); i++) {
      const yearlyDepreciation = bookValue * rate;
      accumulatedDepreciation += yearlyDepreciation;
      bookValue -= yearlyDepreciation;
    }
    
    // Son yıl için orantı
    const partialYear = yearsOwned % 1;
    if (partialYear > 0) {
      const partialDepreciation = bookValue * rate * partialYear;
      accumulatedDepreciation += partialDepreciation;
      bookValue -= partialDepreciation;
    }
    
    accumulatedDepreciation = Math.min(accumulatedDepreciation, depreciableAmount);
    bookValue = Math.max(bookValue, salvageValue);
    
    return {
      currentValue: bookValue,
      monthlyDepreciation: accumulatedDepreciation / monthsOwned,
      totalDepreciation: depreciableAmount,
      percentDepreciated: (accumulatedDepreciation / depreciableAmount) * 100,
      accumulatedDepreciation
    };
  }
  
  throw new Error('Unknown depreciation method');
}
```

#### 6C. Frontend Grafik (0.75 gün)

**Yeni Dosya:** `frontend/src/components/assets/DepreciationChart.tsx`

**Implementasyon:**
- Recharts AreaChart kullan
- X ekseni: Zaman (ay/yıl)
- Y ekseni: TL değer
- İki alan: Book Value (mavi) + Accumulated Depreciation (turuncu)
- Hover detay: Tooltip ile aylık değerler

**Kabul Kriterleri:**
- [ ] Hesaplama doğru (doğrusal + azalan bakiye)
- [ ] Grafik zaman serisi gösteriyor
- [ ] Asset detay sayfasında görünüyor

---

### 4.8 ADIM 7: Son Düzeltmeler ve Tamamlama (2 gün)

#### 7A. MJML E-posta Şablonları (1 gün)

**Kurulum:**
```bash
cd backend
npm install mjml
```

**Şablonlar:**
- `backend/src/templates/email/workOrderAssigned.mjml`
- `backend/src/templates/email/slaViolation.mjml`
- `backend/src/templates/email/maintenanceReminder.mjml`
- `backend/src/templates/email/stockLow.mjml`
- `backend/src/templates/email/certificateExpiring.mjml`

**Örnek Şablon:**
```html
<!-- workOrderAssigned.mjml -->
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

#### 7B. i18n Eksiklikleri (1 gün)

**Dosyalar:**
- `frontend/src/i18n/locales/tr.json`
- `frontend/src/i18n/locales/en.json`

**Eksik Anahtarları Tespit Et:**
```bash
# Tüm i18n kullanımlarını bul
grep -r "t('" frontend/src --include="*.tsx" | grep -o "t('[^']*')" | sort | uniq

# JSON'da olmayanları tespit et
```

**Eklenecek Anahtarlar:**
- Dashboard widget başlıkları
- PO durumları ve işlemleri
- Offline/online bildirimleri
- WhatsApp şablon parametreleri
- Amortisman terimleri

---

## 5. Kalite Güvence ve Kontrol Noktaları

### 5.1 Her Adımdan Sonra Yapılacaklar

```
Her görev tamamlandığında:
├── 1. TypeScript derleme: npx tsc --noEmit
├── 2. Build test: npm run build
├── 3. Unit test: npx vitest run (varsa)
├── 4. Lint: npm run lint (varsa)
├── 5. Manuel test (kritik path)
└── 6. Code review (kendini review et)
```

### 5.2 Kalite Kapıları (Quality Gates)

| Kapı | Zamanlama | Kontroller | Başarı Kriteri |
|------|-----------|------------|----------------|
| **Gate 1** | Adım 0 sonrası | Schema, migration, build | Tüm derlemeler hatasız |
| **Gate 2** | Adım 2 sonrası | PO modülü, API test | Workflow uçtan uça çalışıyor |
| **Gate 3** | Adım 4 sonrası | Offline, WhatsApp | Offline mod test edildi |
| **Gate 4** | Adım 7 sonrası | Full test suite | /v7-quality-gate başarılı |
| **Final Gate** | Tüm adımlar | Production readiness | /v7-final-gate başarılı |
| **Ship Decision** | Son | PM onayı | /v7-ship-decision onaylı |

### 5.3 Risk Yönetimi

| Risk ID | Açıklama | Olasılık | Etki | Önlem |
|---------|----------|----------|------|-------|
| R-001 | Prisma migration hatası | Orta | Yüksek | Backup al, adım adım test et |
| R-002 | react-grid-layout uyumsuzluk | Düşük | Orta | Alternatif: react-dnd-grid hazır tut |
| R-003 | WhatsApp Meta onay gecikmesi | Yüksek | Orta | SMS fallback implemente et |
| R-004 | PO stok entegrasyonu çakışma | Orta | Yüksek | Transaction kullan, rollback test et |
| R-005 | Offline sync veri kaybı | Düşük | Yüksek | Dexie versiyonlama, retry mekanizması |

---

## 6. Kaynak Planlaması

### 6.1 İnsan Kaynağı

| Rol | Görevler | Tahmini Süre |
|-----|----------|--------------|
| **neryth_fixer** | Backend API, servisler, schema | 12 gün |
| **neryth_ux** | Frontend sayfalar, widget UI | 8 gün |
| **neryth_pm** | Review, koordinasyon, QA | 5 gün |
| **Kimi K2.5** | Tüm implementasyon | 22.5 gün |

### 6.2 Teknik Gereksinimler

**Kütüphaneler:**
```bash
# Frontend
cd frontend
npm install react-grid-layout @types/react-grid-layout
npm install vite-plugin-pwa workbox-precaching workbox-routing workbox-strategies
npm install dexie dexie-react-hooks

# Backend
cd backend
npm install mjml
npm install whatsapp-cloud-api
npm install -g zapier-platform-cli
```

**Ortam Değişkenleri:**
```env
# WhatsApp
WHATSAPP_ACCESS_TOKEN=
WHATSAPP_PHONE_NUMBER_ID=
WHATSAPP_BUSINESS_ACCOUNT_ID=
WHATSAPP_VERIFY_TOKEN=

# Zapier (opsiyonel)
ZAPIER_CLIENT_ID=
ZAPIER_CLIENT_SECRET=
```

---

## 7. Başarı Ölçütleri ve KPI'lar

### 7.1 Fonksiyonel KPI'lar

| KPI | Hedef | Ölçüm Yöntemi |
|-----|-------|---------------|
| Dashboard widget'lar | 8 adet çalışır durumda | Manuel sayım |
| PO workflow tamamlanma | %100 adım geçişleri çalışıyor | E2E test |
| Offline yetenekleri | 5 temel işlem offline çalışıyor | Manuel test |
| WhatsApp entegrasyonu | 3 şablon mesaj çalışıyor | Test mesajı |
| Amortisman hesaplama | 2 yöntem doğru sonuç veriyor | Unit test |

### 7.2 Teknik KPI'lar

| KPI | Hedef | Ölçüm Yöntemi |
|-----|-------|---------------|
| TypeScript derleme | 0 hata | `npx tsc --noEmit` |
| Build başarısı | Başarılı | `npm run build` |
| Test coverage | >%70 | `npx vitest run --coverage` |
| Lighthouse PWA | >90 puan | Chrome DevTools |
| Bundle size | <2MB (gzip) | `vite-bundle-visualizer` |

### 7.3 İş KPI'ları

| KPI | Hedef | Ölçüm Yöntemi |
|-----|-------|---------------|
| Phase 3 tamamlanma | %100 | Görev takip tablosu |
| Zamanında teslim | 22.5 gün içinde | Proje takvimi |
| Hata sayısı | <10 kritik | Issue tracker |
| Kullanıcı memnuniyeti | >4/5 | İç test kullanıcıları |

---

## 8. Ekler ve Referanslar

### 8.1 Dokunulmayacak Dosyalar

```
backend/src/middleware/tenantResolver.ts → ASLA
docker-compose.yml → SADECE postgres image
vitest.config.ts → ASLA
test helpers → ASLA
```

### 8.2 Önemli Kurallar

1. Her değişiklikten sonra: `npx tsc --noEmit && npm run build`
2. Her yeni route'ta: `tenantPrisma` kullan, RBAC ekle
3. Her yeni UI string'inde: `tr.json` + `en.json` güncelle
4. Tenant izolasyonu: HER query'de `companyId` filtresi
5. Commit mesajları: Türkçe veya İngilizce, açıklayıcı

### 8.3 Acil Durum Kontaktları

| Durum | Eylem | Kontak |
|-------|-------|--------|
| Database corruption | Restore from backup | DevOps |
| Production bug | Hotfix branch | Tech Lead |
| Security vulnerability | Immediate patch | Security Team |
| Meta/WhatsApp API down | Enable SMS fallback | Product Owner |

---

## 9. Özet ve Sonraki Adımlar

### 9.1 Yürütme Özeti

```
Faz 3 Tamamlama Planı
├── Toplam Süre: 22.5 gün
├── Kritik Yol: 0 → 1 → 2 → 3 → 7 (14.5 gün)
├── Takım: 1 geliştirici (Kimi K2.5) veya 3 kişi (fixer + ux + pm)
├── Ana Riskler: Prisma migration, WhatsApp onayı, Offline sync
└── Başarı Kriteri: %100 spec coverage, 0 kritik bug
```

### 9.2 Hemen Yapılacaklar (Bugün)

1. [ ] Prisma schema güncelle (BLOCKER-001)
2. [ ] Migration çalıştır
3. [ ] SectorPicker TypeError düzelt (BLOCKER-002)
4. [ ] Build test: `npx tsc --noEmit` (her iki tarafta)

### 9.3 Bu Haftanın Hedefleri

- Dashboard widget'ları bitir (react-grid-layout entegrasyonu)
- PO modülü backend API'sini tamamla
- WhatsApp servisini başlat

### 9.4 Sonraki Kontrol Noktası

**Tarih:** 16 Nisan 2026  
**Konu:** Gate 2 Review (Dashboard + PO modülü)  
**Katılımcılar:** neryth_pm, neryth_fixer  
**Hedef:** Adım 1 ve 2 tamamlanmış, test edilmiş

---

**Plan Hazırlayan:** neryth_pm / Kimi K2.5  
**Onay Gereksinimi:** neryth_pm ship-decision  
**Son Güncelleme:** 2026-04-09 23:32
