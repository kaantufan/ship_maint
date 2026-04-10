# Neryth V7 — Phase 3 Implementation Roadmap

## Executive Summary

**Phase:** 3 — Rekabet Üstünlüğü (Competitive Advantage)  
**Duration:** 8 weeks (Hafta 20-28)  
**Goal:** Surpass UpKeep & MaintainX through differentiation  
**Foundation:** Phase 1 (Foundation) + Phase 2 (AI/Sensor/Mobile) delivered

---

## Phase 3 Architecture Overview

### Critical Path Dependencies

```
Phase 1 Deliverables (Complete):
├── E-posta Bildirim Sistemi
├── PDF Rapor Dışa Aktarma  
├── Certificate CRUD UI (9 klas, 5 durum)
├── Survey CRUD UI (16 tip)
├── Compliance Framework UI
├── Sector Preset UI
├── Socket.io Mesajlaşma (WorkOrderComment)
└── Onboarding Guided Tour

Phase 2 Deliverables (Complete):
├── pgvector + Embedding Pipeline
├── Cloud AI API (LangChain.js)
├── BullMQ Worker Sistemi
├── Sensör Veri Modeli + API
├── Kestirimci Bakım Algoritmaları (MTBF, Weibull)
├── React Native MVP Mobil
├── Sensör Simülatörü
├── İş Emri Zamanlayıcı
└── Fotoğraf/Video İyileştirme

Phase 3 Build Targets:
├── Task 3.1: Dashboard Widget Sistemi (2-3 hafta)
├── Task 3.2: Satın Alma (PO) Modülü (2-3 hafta)
├── Task 3.3: Zapier Entegrasyonu (1-2 hafta)
├── Task 3.4: Offline-First PWA (2-3 hafta)
├── Task 3.5: WhatsApp Business API (2-3 hafta)
└── Task 3.6: Varlık Amortisman Takibi (1 hafta)
```

---

## Task 3.1: Dashboard Widget Sistemi

### Tactical Objectives

| Objective | Description | Deliverable |
|-----------|-------------|-------------|
| Widget Registry | Type-safe widget definition system | `WidgetRegistry.ts` |
| Drag-Drop Grid | Responsive, persistent layout | `react-grid-layout` integration |
| 8 Core Widgets | Ready-to-use dashboard components | Widget library |
| User Preferences | Layout storage per user | `dashboardLayouts` API |
| Real-time Data | Live sensor feeds, notifications | WebSocket integration |

### Widget Inventory

| Widget | Data Source | Priority |
|--------|-------------|----------|
| WorkOrderStatusPie | workOrders table | P0 |
| SLAPerformanceBar | slaViolations view | P0 |
| FleetHealthMap | parts + sensorReadings | P0 |
| DailyTasksList | workOrders (today) | P1 |
| StockAlerts | parts (low stock) | P1 |
| SensorLiveChart | sensorReadings | P1 |
| CostTrend | workOrders (costs) | P2 |
| PredictionCards | predictionResults | P2 |

### Technical Architecture

```typescript
// Widget System Core
interface WidgetDefinition {
  id: string;
  name: string;
  description: string;
  component: React.ComponentType<WidgetProps>;
  defaultSize: { w: number; h: number };
  minSize: { w: number; h: number };
  dataRequirements: DataRequirement[];
}

// Layout Persistence
interface DashboardLayout {
  id: string;
  userId: string;
  facilityId: string;
  name: string;
  widgets: GridItem[];
  createdAt: Date;
  updatedAt: Date;
}

interface GridItem {
  i: string;      // widget instance ID
  x: number;
  y: number;
  w: number;
  h: number;
  widgetId: string;
  config?: Record<string, any>;
}
```

### Resource Deployment

**Files to Create:**
- `frontend/src/components/dashboard/WidgetGrid.tsx`
- `frontend/src/components/dashboard/WidgetRegistry.ts`
- `frontend/src/components/dashboard/widgets/WorkOrderStatusPie.tsx`
- `frontend/src/components/dashboard/widgets/SLAPerformanceBar.tsx`
- `frontend/src/components/dashboard/widgets/FleetHealthMap.tsx`
- `frontend/src/components/dashboard/widgets/DailyTasksList.tsx`
- `frontend/src/components/dashboard/widgets/StockAlerts.tsx`
- `frontend/src/components/dashboard/widgets/SensorLiveChart.tsx`
- `frontend/src/components/dashboard/widgets/CostTrend.tsx`
- `frontend/src/components/dashboard/widgets/PredictionCards.tsx`
- `frontend/src/hooks/useDashboardLayout.ts`
- `backend/src/routes/dashboardLayouts.ts`
- `backend/src/services/dashboardLayoutService.ts`

**Libraries:**
```bash
cd frontend && npm install react-grid-layout @types/react-grid-layout
```

---

## Task 3.2: Satın Alma (PO) Modülü

### Tactical Objectives

| Objective | Description | Deliverable |
|-----------|-------------|-------------|
| Data Model | Prisma schema extensions | PO models |
| Workflow Engine | Approval flow (DRAFT → RECEIVED) | State machine |
| Supplier Management | CRUD + contact info | Supplier pages |
| Auto-Generation | Low stock → PO draft | BullMQ job |
| PDF Generation | PO document export | Puppeteer |

### Workflow State Machine

```
DRAFT → PENDING → APPROVED → ORDERED → RECEIVED
   ↓        ↓         ↓          ↓         ↓
Cancel  Reject   Cancel     Cancel    Cancel
```

### Data Model (Prisma)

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
  supplier    Supplier @relation(fields: [supplierId], references: [id])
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

### Resource Deployment

**Files to Create:**
- `backend/src/routes/purchaseOrders.ts`
- `backend/src/routes/suppliers.ts`
- `backend/src/services/purchaseOrderService.ts`
- `backend/src/services/supplierService.ts`
- `frontend/src/pages/PurchaseOrders.tsx`
- `frontend/src/pages/PurchaseOrderDetail.tsx`
- `frontend/src/pages/PurchaseOrderCreate.tsx`
- `frontend/src/pages/Suppliers.tsx`
- `frontend/src/pages/SupplierDetail.tsx`
- `backend/src/workers/lowStockWorker.ts`

---

## Task 3.3: Zapier Entegrasyonu

### Tactical Objectives

| Objective | Description | Deliverable |
|-----------|-------------|-------------|
| App Definition | Neryth app in Zapier Platform | Zapier CLI project |
| Triggers | Event hooks for automation | 4+ triggers |
| Actions | API operations via Zapier | 2+ actions |
| Authentication | API key auth | Zapier auth |
| Documentation | Setup guides | README |

### Triggers

| Trigger | Event | Payload |
|---------|-------|---------|
| work_order_created | New WO | WO details, assignee |
| work_order_completed | WO done | Completion time, costs |
| sla_breach | SLA violated | SLA type, violation time |
| low_stock | Stock below threshold | Part details, current qty |

### Actions

| Action | Operation |
|--------|-----------|
| create_work_order | POST /api/work-orders |
| update_work_order_status | PUT /api/work-orders/:id/status |

### Resource Deployment

**Files to Create:**
- `zapier-integration/package.json`
- `zapier-integration/index.ts`
- `zapier-integration/triggers/workOrderCreated.ts`
- `zapier-integration/triggers/workOrderCompleted.ts`
- `zapier-integration/triggers/slaBreach.ts`
- `zapier-integration/triggers/lowStock.ts`
- `zapier-integration/actions/createWorkOrder.ts`
- `zapier-integration/authentication.ts`
- `zapier-integration/README.md`

**CLI Setup:**
```bash
npm install -g zapier-platform-cli
zapier init neryth-integration --template=typescript
```

---

## Task 3.4: Offline-First PWA Güçlendirme

### Tactical Objectives

| Objective | Description | Deliverable |
|-----------|-------------|-------------|
| Service Worker | Advanced caching strategies | Workbox |
| IndexedDB | Offline data persistence | Dexie.js |
| Background Sync | Queue offline actions | Workbox sync |
| Conflict Resolution | Last-writer-wins strategy | Sync handler |
| Fallback UI | Offline page design | Offline component |

### Cache Strategies

| Resource | Strategy | TTL |
|----------|----------|-----|
| App Shell | Cache-First | 30 days |
| API Data | Stale-While-Revalidate | 5 min |
| Static Assets | Cache-First | 1 year |
| User Data | Network-First | 0 |

### Resource Deployment

**Files to Create:**
- `frontend/src/service-worker.ts` (Workbox)
- `frontend/src/db/offlineDatabase.ts` (Dexie)
- `frontend/src/hooks/useOfflineSync.ts`
- `frontend/src/components/OfflineBanner.tsx`
- `frontend/src/components/OfflineFallback.tsx`
- `frontend/src/utils/syncQueue.ts`

**Libraries:**
```bash
cd frontend && npm install workbox-webpack-plugin dexie dexie-react-hooks
```

---

## Task 3.5: WhatsApp Business API Entegrasyonu

### Tactical Objectives

| Objective | Description | Deliverable |
|-----------|-------------|-------------|
| API Integration | WhatsApp Cloud API | whatsapp-cloud-api |
| Templates | Message templates (Meta approved) | 5+ templates |
| Notification Channel | WhatsApp in notificationDispatcher | Channel handler |
| Two-Way | Webhook for incoming messages | Webhook handler |
| Fallback | SMS via Netgsm/İleti Merkezi | SMS service |

### Message Templates (TR)

| Template | Use Case |
|----------|----------|
| wo_assigned | İş emri atama bildirimi |
| maintenance_reminder | Bakım hatırlatma |
| sla_alert | SLA ihlali uyarısı |
| stock_alert | Düşük stok bildirimi |
| po_approved | Satın alma onayı |

### Resource Deployment

**Files to Create:**
- `backend/src/services/whatsappService.ts`
- `backend/src/routes/webhooks/whatsapp.ts`
- `backend/src/templates/whatsapp/wo_assigned.json`
- `backend/src/templates/whatsapp/maintenance_reminder.json`
- `backend/src/templates/whatsapp/sla_alert.json`
- `backend/src/templates/whatsapp/stock_alert.json`
- `backend/src/templates/whatsapp/po_approved.json`
- `backend/src/services/smsFallbackService.ts`

**Libraries:**
```bash
cd backend && npm install whatsapp-cloud-api
```

---

## Task 3.6: Varlık Amortisman Takibi

### Tactical Objectives

| Objective | Description | Deliverable |
|-----------|-------------|-------------|
| Schema Extension | Asset depreciation fields | Prisma migration |
| Calculation Engine | Linear + declining balance | Service layer |
| Reporting | Depreciation schedule | Report component |
| Visualization | Value over time chart | Chart component |

### Calculation Methods

```typescript
// Doğrusal (Linear)
annualDepreciation = (purchasePrice - salvageValue) / usefulLifeYears

// Azalan Bakiyeler (Declining Balance)
rate = 1 - (salvageValue / purchasePrice)^(1/usefulLifeYears)
annualDepreciation = bookValue * rate
```

### Resource Deployment

**Files to Create:**
- `backend/src/services/depreciationService.ts`
- `frontend/src/components/assets/DepreciationChart.tsx`
- `frontend/src/components/assets/DepreciationCalculator.tsx`
- `frontend/src/pages/AssetDepreciation.tsx`

---

## Quality Assurance Protocols

### Pre-Implementation Checklist

- [ ] Review Phase 1 + Phase 2 deliverables for integration points
- [ ] Verify tenant isolation in all data queries
- [ ] Confirm facility-level filtering
- [ ] Validate RBAC permissions for new modules

### Per-Task Verification

```bash
# After each task:
cd backend && npx tsc --noEmit
cd frontend && npx tsc --noEmit && npm run build
cd backend && npx vitest run --reporter=verbose
```

### Phase 3 Quality Gate (14-Point)

| # | Check | Status |
|---|-------|--------|
| 1 | Widget drag-drop functional | ⬜ |
| 2 | Layout persistence works | ⬜ |
| 3 | PO workflow complete (draft→received) | ⬜ |
| 4 | Auto-PO from low stock triggers | ⬜ |
| 5 | Zapier triggers fire correctly | ⬜ |
| 6 | Offline mode: create WO → sync on reconnect | ⬜ |
| 7 | WhatsApp notification delivered | ⬜ |
| 8 | Depreciation calculation accurate | ⬜ |
| 9 | Tenant isolation: all new queries filtered | ⬜ |
| 10 | RBAC: proper role restrictions | ⬜ |
| 11 | i18n: TR + EN translations complete | ⬜ |
| 12 | TypeScript: zero errors | ⬜ |
| 13 | Build: production build succeeds | ⬜ |
| 14 | Tests: all pass | ⬜ |

---

## Risk Mitigation Matrix

| Risk | Likelihood | Impact | Mitigation |
|------|------------|--------|------------|
| WhatsApp API approval delay | Medium | Medium | SMS fallback ready |
| Zapier certification rejection | Low | Low | Webhook-only alternative |
| Workbox cache invalidation | Medium | Medium | Version-based cache keys |
| Widget performance degradation | Low | High | Lazy loading, virtualization |

---

## Timeline

| Week | Primary Focus | Secondary |
|------|---------------|-----------|
| 20-21 | Task 3.1: Dashboard Widgets | - |
| 22-23 | Task 3.2: PO Module | Task 3.6: Depreciation |
| 24 | Task 3.3: Zapier | - |
| 25-26 | Task 3.4: Offline PWA | Task 3.5: WhatsApp |
| 27 | Task 3.5: WhatsApp (cont.) | Integration testing |
| 28 | Quality Gate + Final Polish | Documentation |

---

## Success Criteria

1. Dashboard: User can create 3+ custom layouts
2. PO: End-to-end procurement in <5 clicks
3. Zapier: 200+ app connections available
4. Offline: Full WO creation without network
5. WhatsApp: <30 second notification delivery
6. Depreciation: Accurate GL-ready reports

---

**Document Version:** 1.0  
**Created:** 2026-04-09  
**Owner:** neryth_pm / neryth_fixer
