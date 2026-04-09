# Phase 3 Blueprint: Competitive Differentiation

**Version:** 1.0  
**Date:** 2026-04-09  
**Duration:** 8 weeks (Weeks 20-28)  
**Goal:** Establish competitive differentiation through customizable dashboards, enhanced purchasing, integrations, and mobile-first offline capabilities.

---

## Overview

Phase 3 focuses on features that differentiate Neryth from competitors: a fully customizable widget-based dashboard, comprehensive Purchase Order management, third-party integrations (Zapier, WhatsApp), offline-first PWA capabilities, and asset depreciation tracking.

### Phase 3 Dependency Graph

```mermaid
graph TD
    subgraph "Phase 3: Competitive Differentiation"
        P31[3.1 Widget Dashboard] --> P41[4.1 BI Dashboard]
        P32[3.2 PO Module]
        P33[3.3 Zapier Integration]
        P34[3.4 PWA Offline]
        P35[3.5 WhatsApp API]
        P36[3.6 Depreciation]
    end
    
    P31 --> P32
    P32 --> P42[4.2 Advanced Reporting]
    P34 --> P52[5.2 Field Mobile]
    P35 --> P53[5.3 Notifications]
```

---

## Task 3.1: Customizable Dashboard Widget System

### Architecture Overview

```mermaid
graph TB
    subgraph "Frontend Layer"
        A[Dashboard Container] --> B[Widget Registry]
        B --> C[Layout Engine]
        C --> D[react-grid-layout]
        D --> E[Widget Components]
        E --> F[Data Fetchers]
    end
    
    subgraph "State Management"
        G[Zustand Store<br/>dashboardStore.ts] --> H[Layout State]
        G --> I[Widget Config State]
        G --> J[Data Cache]
    end
    
    subgraph "Backend Layer"
        K[Dashboard API] --> L[DashboardLayout Model]
        K --> M[WidgetData Service]
        M --> N[Aggregations]
    end
    
    subgraph "Real-Time"
        O[WebSocket Server] --> P[Widget Update Events]
    end
    
    C -.-> G
    F --> K
    N -.-> O
    O -.-> G
```

### Data Flow

```
┌─────────────────────────────────────────────────────────────────────┐
│                    WIDGET DATA FLOW                                 │
├─────────────────────────────────────────────────────────────────────┤
│                                                                     │
│   User Action          LayoutEngine          WidgetComponent        │
│       │                      │                      │              │
│       ▼                      ▼                      ▼              │
│   ┌──────────┐         ┌──────────┐         ┌──────────────┐      │
│   │ Drag/    │         │ Validate │         │ Render with  │      │
│   │ Resize   │ ───────▶ │ Layout   │ ───────▶ │ Grid Props   │      │
│   └──────────┘         └──────────┘         └──────────────┘      │
│                                                      │              │
│                                                      ▼              │
│                                               ┌──────────────┐      │
│                                               │ DataFetcher  │      │
│                                               │ Hook         │      │
│                                               └──────────────┘      │
│                                                      │              │
│                                                      ▼              │
│                                               ┌──────────────┐      │
│                                               │ API Call     │      │
│                                               │ with Filters │      │
│                                               └──────────────┘      │
│                                                      │              │
│                                                      ▼              │
│                                               ┌──────────────┐      │
│                                               │ Zustand      │      │
│                                               │ Cache Update │      │
│                                               └──────────────┘      │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
```

### Database Schema

```prisma
// backend/prisma/schema.ts - Dashboard additions

model DashboardLayout {
  id          String   @id @default(cuid())
  name        String
  userId      String?  // null = company default
  companyId   String
  isDefault   Boolean  @default(false)
  layout      Json     // react-grid-layout format
  widgets     Json[]   // Widget configurations
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  
  user        User?    @relation(fields: [userId], references: [id])
  company     Company  @relation(fields: [companyId], references: [id])
  
  @@index([userId])
  @@index([companyId])
  @@index([isDefault])
}

model WidgetPreset {
  id          String   @id @default(cuid())
  type        String   // 'wo_status', 'sla_gauge', etc.
  name        String
  description String?
  configSchema Json    // JSON Schema for widget configuration
  defaultConfig Json   // Default configuration
  icon        String   // Lucide icon name
  category    String   // 'charts', 'lists', 'kpi', 'maps'
  minW        Int      @default(2)
  minH        Int      @default(2)
  maxW        Int?
  maxH        Int?
  createdAt   DateTime @default(now())
  
  @@index([type])
  @@index([category])
}
```

### Widget Registry System

```typescript
// frontend/src/components/dashboard/WidgetRegistry.ts

export interface WidgetDefinition {
  type: string;
  component: React.LazyExoticComponent<React.FC<WidgetProps>>;
  configComponent?: React.FC<WidgetConfigProps>;
  dataFetcher: (config: WidgetConfig, filters: DateRange) => Promise<WidgetData>;
  defaultSize: { w: number; h: number };
  minSize: { w: number; h: number };
  maxSize?: { w: number; h: number };
  refreshInterval?: number; // seconds
}

export const WidgetRegistry: Record<string, WidgetDefinition> = {
  'wo_status_pie': {
    component: lazy(() => import('./widgets/WoStatusPieWidget')),
    configComponent: WoStatusPieConfig,
    dataFetcher: fetchWoStatusData,
    defaultSize: { w: 4, h: 4 },
    minSize: { w: 3, h: 3 },
    refreshInterval: 300,
  },
  'sla_gauge': {
    component: lazy(() => import('./widgets/SlaGaugeWidget')),
    dataFetcher: fetchSlaPerformanceData,
    defaultSize: { w: 3, h: 3 },
    minSize: { w: 2, h: 2 },
    refreshInterval: 60,
  },
  'fleet_health_map': {
    component: lazy(() => import('./widgets/FleetHealthMapWidget')),
    dataFetcher: fetchFleetHealthData,
    defaultSize: { w: 6, h: 6 },
    minSize: { w: 4, h: 4 },
    refreshInterval: 600,
  },
  'task_list': {
    component: lazy(() => import('./widgets/TaskListWidget')),
    dataFetcher: fetchTaskListData,
    defaultSize: { w: 4, h: 6 },
    minSize: { w: 3, h: 4 },
    refreshInterval: 60,
  },
  'stock_alerts': {
    component: lazy(() => import('./widgets/StockAlertsWidget')),
    dataFetcher: fetchStockAlertData,
    defaultSize: { w: 3, h: 4 },
    minSize: { w: 3, h: 3 },
    refreshInterval: 300,
  },
  'live_sensor_graph': {
    component: lazy(() => import('./widgets/LiveSensorGraphWidget')),
    dataFetcher: fetchSensorData,
    defaultSize: { w: 6, h: 4 },
    minSize: { w: 4, h: 3 },
    refreshInterval: 10,
  },
  'cost_trend': {
    component: lazy(() => import('./widgets/CostTrendWidget')),
    dataFetcher: fetchCostTrendData,
    defaultSize: { w: 6, h: 4 },
    minSize: { w: 4, h: 3 },
    refreshInterval: 300,
  },
  'prediction_cards': {
    component: lazy(() => import('./widgets/PredictionCardsWidget')),
    dataFetcher: fetchPredictionData,
    defaultSize: { w: 4, h: 3 },
    minSize: { w: 3, h: 2 },
    refreshInterval: 3600,
  },
};
```

### Zustand Store

```typescript
// frontend/src/stores/dashboardStore.ts

import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface DashboardState {
  // Layout state
  layouts: DashboardLayout[];
  activeLayoutId: string | null;
  
  // Widget state
  widgets: Record<string, WidgetInstance>;
  widgetData: Record<string, WidgetData>;
  loadingWidgets: Set<string>;
  
  // Actions
  setLayouts: (layouts: DashboardLayout[]) => void;
  setActiveLayout: (id: string) => void;
  addWidget: (widget: WidgetInstance) => void;
  removeWidget: (id: string) => void;
  updateWidgetConfig: (id: string, config: WidgetConfig) => void;
  updateLayout: (layout: LayoutItem[]) => void;
  setWidgetData: (widgetId: string, data: WidgetData) => void;
  refreshWidget: (widgetId: string) => Promise<void>;
  
  // Real-time
  handleRealtimeUpdate: (update: WidgetRealtimeUpdate) => void;
}

export const useDashboardStore = create<DashboardState>()(
  persist(
    (set, get) => ({
      layouts: [],
      activeLayoutId: null,
      widgets: {},
      widgetData: {},
      loadingWidgets: new Set(),
      
      setLayouts: (layouts) => set({ layouts }),
      
      setActiveLayout: (id) => set({ activeLayoutId: id }),
      
      addWidget: (widget) => set((state) => ({
        widgets: { ...state.widgets, [widget.id]: widget },
      })),
      
      removeWidget: (id) => set((state) => {
        const { [id]: _, ...rest } = state.widgets;
        return { widgets: rest };
      }),
      
      updateWidgetConfig: (id, config) => set((state) => ({
        widgets: {
          ...state.widgets,
          [id]: { ...state.widgets[id], config },
        },
      })),
      
      updateLayout: (layout) => {
        // Sync to backend
        const activeLayoutId = get().activeLayoutId;
        if (activeLayoutId) {
          api.dashboard.updateLayout(activeLayoutId, layout);
        }
      },
      
      refreshWidget: async (widgetId) => {
        const widget = get().widgets[widgetId];
        if (!widget) return;
        
        set((state) => ({
          loadingWidgets: new Set(state.loadingWidgets).add(widgetId),
        }));
        
        try {
          const data = await WidgetRegistry[widget.type].dataFetcher(
            widget.config,
            widget.dateRange
          );
          set((state) => ({
            widgetData: { ...state.widgetData, [widgetId]: data },
            loadingWidgets: new Set(
              [...state.loadingWidgets].filter((id) => id !== widgetId)
            ),
          }));
        } catch (error) {
          // Handle error
        }
      },
      
      handleRealtimeUpdate: (update) => {
        // Update specific widget data
        if (update.widgetId && update.data) {
          set((state) => ({
            widgetData: {
              ...state.widgetData,
              [update.widgetId]: {
                ...state.widgetData[update.widgetId],
                ...update.data,
              },
            },
          }));
        }
      },
    }),
    {
      name: 'dashboard-storage',
      partialize: (state) => ({
        activeLayoutId: state.activeLayoutId,
      }),
    }
  )
);
```

### Backend API Endpoints

```typescript
// backend/src/routes/dashboard.ts

import { Router } from 'express';
import { authenticate, requireRole } from '../middleware/auth';
import { validateRequest } from '../middleware/validation';
import { dashboardController } from '../controllers/dashboardController';
import { widgetDataController } from '../controllers/widgetDataController';

const router = Router();

// Layout Management
router.get('/layouts', authenticate, dashboardController.getLayouts);
router.post(
  '/layouts',
  authenticate,
  requireRole(['ADMIN', 'MANAGER']),
  validateRequest(createDashboardLayoutSchema),
  dashboardController.createLayout
);
router.put(
  '/layouts/:id',
  authenticate,
  validateRequest(updateDashboardLayoutSchema),
  dashboardController.updateLayout
);
router.delete(
  '/layouts/:id',
  authenticate,
  requireRole(['ADMIN']),
  dashboardController.deleteLayout
);
router.post(
  '/layouts/:id/duplicate',
  authenticate,
  dashboardController.duplicateLayout
);
router.post(
  '/layouts/:id/set-default',
  authenticate,
  requireRole(['ADMIN']),
  dashboardController.setDefaultLayout
);

// Widget Data Endpoints
router.post(
  '/widgets/:type/data',
  authenticate,
  validateRequest(widgetDataRequestSchema),
  widgetDataController.getWidgetData
);

// Real-time WebSocket handlers
router.ws('/realtime', authenticate, dashboardController.handleRealtime);

export default router;
```

### Widget Data Service

```typescript
// backend/src/services/widgetDataService.ts

export class WidgetDataService {
  async getWoStatusPieData(
    companyId: string,
    facilityIds: string[],
    dateRange: DateRange,
    filters?: Record<string, any>
  ): Promise<WidgetData> {
    const statusCounts = await this.prisma.workOrder.groupBy({
      by: ['status'],
      where: {
        companyId,
        facilityId: { in: facilityIds },
        createdAt: { gte: dateRange.start, lte: dateRange.end },
        ...filters,
      },
      _count: { status: true },
    });
    
    return {
      type: 'pie',
      data: statusCounts.map((s) => ({
        name: s.status,
        value: s._count.status,
        color: STATUS_COLORS[s.status],
      })),
      total: statusCounts.reduce((sum, s) => sum + s._count.status, 0),
    };
  }
  
  async getSlaPerformanceData(
    companyId: string,
    facilityIds: string[],
    dateRange: DateRange
  ): Promise<WidgetData> {
    const slaMetrics = await this.prisma.$queryRaw`
      SELECT 
        COUNT(*) as total,
        SUM(CASE WHEN "completedAt" <= "dueDate" THEN 1 ELSE 0 END) as on_time,
        AVG(EXTRACT(EPOCH FROM ("completedAt" - "createdAt")) / 3600) as avg_hours
      FROM "WorkOrder"
      WHERE "companyId" = ${companyId}
        AND "facilityId" = ANY(${facilityIds})
        AND "createdAt" BETWEEN ${dateRange.start} AND ${dateRange.end}
        AND "completedAt" IS NOT NULL
    `;
    
    return {
      type: 'gauge',
      value: (slaMetrics[0].on_time / slaMetrics[0].total) * 100,
      target: 95,
      unit: '%',
      details: {
        onTime: slaMetrics[0].on_time,
        total: slaMetrics[0].total,
        avgResolutionHours: Math.round(slaMetrics[0].avg_hours * 10) / 10,
      },
    };
  }
  
  async getFleetHealthData(
    companyId: string,
    facilityIds: string[]
  ): Promise<WidgetData> {
    const assets = await this.prisma.asset.findMany({
      where: {
        companyId,
        facilityId: { in: facilityIds },
      },
      include: {
        _count: {
          select: {
            workOrders: {
              where: {
                status: { in: ['OPEN', 'IN_PROGRESS'] },
              },
            },
          },
        },
        runningHours: {
          orderBy: { recordedAt: 'desc' },
          take: 1,
        },
      },
    });
    
    return {
      type: 'map',
      data: assets.map((asset) => ({
        id: asset.id,
        name: asset.name,
        healthScore: this.calculateHealthScore(asset),
        location: asset.location,
        openWOs: asset._count.workOrders,
        lastMaintenance: asset.lastMaintenanceDate,
        nextMaintenance: asset.nextMaintenanceDate,
      })),
    };
  }
}
```

### Frontend Widget Components

```typescript
// frontend/src/components/dashboard/widgets/WoStatusPieWidget.tsx

import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip, Legend } from 'recharts';
import { useDashboardStore } from '@/stores/dashboardStore';
import { WidgetCard } from './WidgetCard';

interface WoStatusPieWidgetProps {
  widgetId: string;
  config: WidgetConfig;
}

const COLORS = {
  OPEN: '#ef4444',
  IN_PROGRESS: '#f59e0b',
  PENDING: '#6366f1',
  COMPLETED: '#22c55e',
  CANCELLED: '#6b7280',
};

export function WoStatusPieWidget({ widgetId, config }: WoStatusPieWidgetProps) {
  const data = useDashboardStore((state) => state.widgetData[widgetId]);
  const isLoading = useDashboardStore((state) => state.loadingWidgets.has(widgetId));
  
  if (isLoading) return <WidgetCard loading title="Work Order Status" />;
  if (!data) return <WidgetCard empty title="Work Order Status" />;
  
  return (
    <WidgetCard title="Work Order Status" subtitle={`Total: ${data.total}`}>
      <ResponsiveContainer width="100%" height="80%">
        <PieChart>
          <Pie
            data={data.data}
            cx="50%"
            cy="50%"
            innerRadius={60}
            outerRadius={80}
            paddingAngle={5}
            dataKey="value"
          >
            {data.data.map((entry: any, index: number) => (
              <Cell key={`cell-${index}`} fill={entry.color || COLORS[entry.name]} />
            ))}
          </Pie>
          <Tooltip
            content={({ active, payload }) => {
              if (active && payload && payload.length) {
                return (
                  <div className="bg-white p-2 border rounded shadow">
                    <p className="font-medium">{payload[0].name}</p>
                    <p className="text-sm text-gray-600">
                      Count: {payload[0].value}
                    </p>
                    <p className="text-sm text-gray-600">
                      {((payload[0].value / data.total) * 100).toFixed(1)}%
                    </p>
                  </div>
                );
              }
              return null;
            }}
          />
          <Legend />
        </PieChart>
      </ResponsiveContainer>
    </WidgetCard>
  );
}
```

### API Schema

```typescript
// shared/types/dashboard.ts

export interface DashboardLayout {
  id: string;
  name: string;
  userId?: string;
  companyId: string;
  isDefault: boolean;
  layout: LayoutItem[];
  widgets: WidgetInstance[];
  createdAt: string;
  updatedAt: string;
}

export interface LayoutItem {
  i: string;      // widget instance id
  x: number;
  y: number;
  w: number;
  h: number;
  minW?: number;
  minH?: number;
  maxW?: number;
  maxH?: number;
  static?: boolean;
}

export interface WidgetInstance {
  id: string;
  type: string;
  config: WidgetConfig;
  dateRange: DateRange;
  refreshInterval?: number;
}

export interface WidgetConfig {
  title?: string;
  filters?: Record<string, any>;
  groupBy?: string;
  chartType?: string;
  colorScheme?: string;
  [key: string]: any;
}

export interface WidgetData {
  type: 'pie' | 'bar' | 'line' | 'gauge' | 'list' | 'map' | 'kpi' | 'table';
  data: any;
  metadata?: {
    total?: number;
    lastUpdated?: string;
    cacheExpiry?: string;
  };
}

export interface DateRange {
  start: string;
  end: string;
  preset?: 'today' | 'week' | 'month' | 'quarter' | 'year' | 'custom';
}
```

### Implementation Notes

1. **Performance Optimization:**
   - Implement virtualization for large widget lists
   - Use TanStack Query for widget data caching
   - Debounce layout updates (500ms)
   - Implement widget-level error boundaries

2. **Real-Time Updates:**
   - WebSocket for live sensor data
   - Server-Sent Events for less critical updates
   - Batch updates for multiple widgets

3. **Security:**
   - Validate all widget config against JSON Schema
   - Rate limit widget data endpoints
   - Filter data by tenant and user permissions

4. **Mobile Considerations:**
   - Responsive breakpoints for widget sizes
   - Touch-optimized drag handles
   - Swipe to remove/edit widgets

**Timeline:** 2-3 weeks  
**Dependencies:** None (Phase 2 complete)  
**Resource Assignment:** 2 Developers (Frontend-heavy)

---

## Task 3.2: Purchase Order (PO) Module

### Workflow State Machine

```mermaid
stateDiagram-v2
    [*] --> DRAFT : Create PO
    
    DRAFT --> PENDING : Submit for Approval
    DRAFT --> CANCELLED : Cancel
    
    PENDING --> APPROVED : Approve
    PENDING --> REJECTED : Reject
    PENDING --> DRAFT : Return for Revision
    
    APPROVED --> ORDERED : Send to Supplier
    APPROVED --> CANCELLED : Cancel (Admin)
    
    ORDERED --> PARTIALLY_RECEIVED : Partial Delivery
    ORDERED --> RECEIVED : Full Delivery
    ORDERED --> CANCELLED : Cancel with Supplier
    
    PARTIALLY_RECEIVED --> RECEIVED : Complete Delivery
    PARTIALLY_RECEIVED --> ORDERED : Additional Order
    
    RECEIVED --> CLOSED : Process Invoice
    REJECTED --> DRAFT : Revise
    
    CANCELLED --> [*]
    CLOSED --> [*]
```

### Database Schema

```prisma
// Purchase Order Models

model PurchaseOrder {
  id              String          @id @default(cuid())
  poNumber        String          @unique
  companyId       String
  facilityId      String
  supplierId      String
  
  // Status & Workflow
  status          POStatus        @default(DRAFT)
  approvalHistory Json[]           // Array of approval events
  
  // Dates
  orderDate       DateTime?
  expectedDate    DateTime?
  receivedDate    DateTime?
  
  // Financial
  currency        String          @default("USD")
  subtotal        Decimal         @default(0)
  taxRate         Decimal         @default(0)
  taxAmount       Decimal         @default(0)
  shippingCost    Decimal         @default(0)
  discount        Decimal         @default(0)
  total           Decimal         @default(0)
  
  // Relations
  items           PurchaseOrderItem[]
  receipts        GoodsReceipt[]
  
  // Meta
  notes           String?
  terms           String?
  createdById     String
  approvedById    String?
  
  createdAt       DateTime        @default(now())
  updatedAt       DateTime        @updatedAt
  
  // Relations
  company         Company         @relation(fields: [companyId], references: [id])
  facility        Facility        @relation(fields: [facilityId], references: [id])
  supplier        Supplier        @relation(fields: [supplierId], references: [id])
  createdBy       User            @relation("POCreatedBy", fields: [createdById], references: [id])
  approvedBy      User?           @relation("POApprovedBy", fields: [approvedById], references: [id])
  
  @@index([companyId])
  @@index([facilityId])
  @@index([supplierId])
  @@index([status])
  @@index([createdAt])
}

model PurchaseOrderItem {
  id              String          @id @default(cuid())
  purchaseOrderId String
  
  // Item Details
  partId          String?
  description     String
  quantity        Int
  unitPrice       Decimal
  receivedQty     Int             @default(0)
  
  // Calculated
  lineTotal       Decimal
  
  // Relations
  purchaseOrder   PurchaseOrder   @relation(fields: [purchaseOrderId], references: [id], onDelete: Cascade)
  part            Part?           @relation(fields: [partId], references: [id])
  
  @@index([purchaseOrderId])
  @@index([partId])
}

model GoodsReceipt {
  id              String          @id @default(cuid())
  purchaseOrderId String
  receiptNumber   String
  
  receivedAt      DateTime        @default(now())
  receivedById    String
  
  // Items received
  items           GoodsReceiptItem[]
  
  // Documents
  attachments     Attachment[]
  
  // Relations
  purchaseOrder   PurchaseOrder   @relation(fields: [purchaseOrderId], references: [id])
  receivedBy      User            @relation(fields: [receivedById], references: [id])
  
  @@index([purchaseOrderId])
  @@index([receiptNumber])
}

model GoodsReceiptItem {
  id              String          @id @default(cuid())
  goodsReceiptId  String
  poItemId        String          // Reference to PurchaseOrderItem
  
  quantity        Int
  condition       String          // 'good', 'damaged', 'partial'
  notes           String?
  
  // Location where stocked
  locationId      String?
  
  goodsReceipt    GoodsReceipt    @relation(fields: [goodsReceiptId], references: [id], onDelete: Cascade)
  
  @@index([goodsReceiptId])
}

model Supplier {
  // ... existing fields
  
  // Extended for PO
  paymentTerms    String?
  leadTime        Int?            // Average days
  rating          Decimal?        // 1-5
  isActive        Boolean         @default(true)
  
  purchaseOrders  PurchaseOrder[]
}

enum POStatus {
  DRAFT
  PENDING
  APPROVED
  ORDERED
  PARTIALLY_RECEIVED
  RECEIVED
  CLOSED
  REJECTED
  CANCELLED
}
```

### Backend Service

```typescript
// backend/src/services/purchaseOrderService.ts

export class PurchaseOrderService {
  async createPO(
    companyId: string,
    facilityId: string,
    data: CreatePODto,
    userId: string
  ): Promise<PurchaseOrder> {
    // Generate PO number
    const poNumber = await this.generatePONumber(companyId);
    
    // Calculate totals
    const subtotal = data.items.reduce(
      (sum, item) => sum + item.quantity * item.unitPrice,
      0
    );
    const taxAmount = subtotal * (data.taxRate || 0);
    const total = subtotal + taxAmount + (data.shippingCost || 0) - (data.discount || 0);
    
    return this.prisma.purchaseOrder.create({
      data: {
        poNumber,
        companyId,
        facilityId,
        supplierId: data.supplierId,
        status: 'DRAFT',
        subtotal,
        taxRate: data.taxRate || 0,
        taxAmount,
        shippingCost: data.shippingCost || 0,
        discount: data.discount || 0,
        total,
        currency: data.currency || 'USD',
        expectedDate: data.expectedDate,
        notes: data.notes,
        terms: data.terms,
        createdById: userId,
        items: {
          create: data.items.map((item) => ({
            partId: item.partId,
            description: item.description,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            lineTotal: item.quantity * item.unitPrice,
          })),
        },
      },
      include: { items: true, supplier: true },
    });
  }
  
  async approvePO(
    poId: string,
    userId: string,
    notes?: string
  ): Promise<PurchaseOrder> {
    const po = await this.prisma.purchaseOrder.findUnique({
      where: { id: poId },
    });
    
    if (po.status !== 'PENDING') {
      throw new ValidationError('PO must be in PENDING status to approve');
    }
    
    // Check approval authority (based on PO total)
    await this.checkApprovalAuthority(po, userId);
    
    return this.prisma.purchaseOrder.update({
      where: { id: poId },
      data: {
        status: 'APPROVED',
        approvedById: userId,
        approvalHistory: {
          push: {
            action: 'APPROVED',
            by: userId,
            at: new Date().toISOString(),
            notes,
          },
        },
      },
    });
  }
  
  async sendToSupplier(poId: string): Promise<void> {
    const po = await this.prisma.purchaseOrder.findUnique({
      where: { id: poId },
      include: { supplier: true, items: { include: { part: true } } },
    });
    
    if (po.status !== 'APPROVED') {
      throw new ValidationError('PO must be approved before sending');
    }
    
    // Generate PDF
    const pdfBuffer = await this.generatePOPDF(po);
    
    // Send email
    await this.emailService.sendPurchaseOrder(po.supplier.email, {
      subject: `Purchase Order #${po.poNumber}`,
      body: this.generatePOEmailBody(po),
      attachments: [{ filename: `PO-${po.poNumber}.pdf`, content: pdfBuffer }],
    });
    
    // Update status
    await this.prisma.purchaseOrder.update({
      where: { id: poId },
      data: { status: 'ORDERED', orderDate: new Date() },
    });
  }
  
  async receiveGoods(
    poId: string,
    data: ReceiveGoodsDto,
    userId: string
  ): Promise<GoodsReceipt> {
    const po = await this.prisma.purchaseOrder.findUnique({
      where: { id: poId },
      include: { items: true },
    });
    
    // Create goods receipt
    const receipt = await this.prisma.goodsReceipt.create({
      data: {
        purchaseOrderId: poId,
        receiptNumber: await this.generateReceiptNumber(poId),
        receivedById: userId,
        items: {
          create: data.items.map((item) => ({
            poItemId: item.poItemId,
            quantity: item.quantity,
            condition: item.condition,
            notes: item.notes,
            locationId: item.locationId,
          })),
        },
      },
      include: { items: true },
    });
    
    // Update PO item received quantities
    for (const item of data.items) {
      await this.prisma.purchaseOrderItem.update({
        where: { id: item.poItemId },
        data: { receivedQty: { increment: item.quantity } },
      });
      
      // Update inventory if location specified
      if (item.locationId) {
        await this.inventoryService.addStock(
          item.poItemId,
          item.locationId,
          item.quantity
        );
      }
    }
    
    // Check if fully received
    const allItems = await this.prisma.purchaseOrderItem.findMany({
      where: { purchaseOrderId: poId },
    });
    
    const fullyReceived = allItems.every(
      (item) => item.receivedQty >= item.quantity
    );
    
    await this.prisma.purchaseOrder.update({
      where: { id: poId },
      data: { status: fullyReceived ? 'RECEIVED' : 'PARTIALLY_RECEIVED' },
    });
    
    return receipt;
  }
  
  private async generatePOPDF(po: PurchaseOrderWithItems): Promise<Buffer> {
    const browser = await puppeteer.launch();
    const page = await browser.newPage();
    
    const html = this.poTemplate.render({
      po,
      company: await this.getCompany(po.companyId),
      date: formatDate(po.createdAt),
    });
    
    await page.setContent(html);
    const pdf = await page.pdf({ format: 'A4' });
    await browser.close();
    
    return Buffer.from(pdf);
  }
  
  async checkLowStockAndGenerateDrafts(companyId: string): Promise<void> {
    const lowStockParts = await this.prisma.part.findMany({
      where: {
        companyId,
        inventory: {
          some: {
            quantity: { lte: this.prisma.part.fields.reorderPoint },
          },
        },
      },
      include: { inventory: true, preferredSupplier: true },
    });
    
    for (const part of lowStockParts) {
      if (!part.preferredSupplier) continue;
      
      const pendingPOs = await this.prisma.purchaseOrder.count({
        where: {
          companyId,
          status: { in: ['DRAFT', 'PENDING', 'APPROVED', 'ORDERED'] },
          items: { some: { partId: part.id } },
        },
      });
      
      if (pendingPOs === 0) {
        // Generate draft PO
        await this.createPO(companyId, part.facilityId, {
          supplierId: part.preferredSupplier.id,
          items: [
            {
              partId: part.id,
              description: part.name,
              quantity: part.reorderQuantity || part.reorderPoint * 2,
              unitPrice: part.lastUnitCost || 0,
            },
          ],
        }, 'system');
      }
    }
  }
}
```

### API Endpoints

```typescript
// backend/src/routes/purchaseOrders.ts

const router = Router();

// CRUD Operations
router.get('/', authenticate, purchaseOrderController.list);
router.post(
  '/',
  authenticate,
  requireRole(['MANAGER', 'ADMIN']),
  validateRequest(createPurchaseOrderSchema),
  purchaseOrderController.create
);
router.get('/:id', authenticate, purchaseOrderController.get);
router.put(
  '/:id',
  authenticate,
  requireRole(['MANAGER', 'ADMIN']),
  validateRequest(updatePurchaseOrderSchema),
  purchaseOrderController.update
);

// Workflow Actions
router.post(
  '/:id/submit',
  authenticate,
  requireRole(['MANAGER', 'ADMIN']),
  purchaseOrderController.submitForApproval
);
router.post(
  '/:id/approve',
  authenticate,
  requireRole(['ADMIN']),
  validateRequest(approvePOSchema),
  purchaseOrderController.approve
);
router.post(
  '/:id/reject',
  authenticate,
  requireRole(['ADMIN']),
  validateRequest(rejectPOSchema),
  purchaseOrderController.reject
);
router.post(
  '/:id/order',
  authenticate,
  requireRole(['ADMIN']),
  purchaseOrderController.sendToSupplier
);
router.post(
  '/:id/receive',
  authenticate,
  requireRole(['MANAGER', 'ADMIN']),
  validateRequest(receiveGoodsSchema),
  purchaseOrderController.receiveGoods
);
router.post(
  '/:id/cancel',
  authenticate,
  requireRole(['ADMIN']),
  validateRequest(cancelPOSchema),
  purchaseOrderController.cancel
);

// Documents
router.get(
  '/:id/pdf',
  authenticate,
  purchaseOrderController.generatePDF
);
router.get(
  '/:id/email-preview',
  authenticate,
  requireRole(['ADMIN']),
  purchaseOrderController.previewEmail
);

// Auto-generation
router.post(
  '/generate-from-low-stock',
  authenticate,
  requireRole(['ADMIN']),
  purchaseOrderController.generateFromLowStock
);

export default router;
```

### Frontend Components

```typescript
// frontend/src/components/purchase-orders/POWorkflow.tsx

export function POWorkflow({ purchaseOrder }: { purchaseOrder: PurchaseOrder }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [isRejecting, setIsRejecting] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  
  const approveMutation = useMutation({
    mutationFn: (notes: string) => api.purchaseOrders.approve(purchaseOrder.id, notes),
    onSuccess: () => {
      queryClient.invalidateQueries(['purchaseOrder', purchaseOrder.id]);
      toast.success(t('po.approved'));
    },
  });
  
  const workflowSteps = [
    { key: 'DRAFT', label: t('po.status.draft'), icon: FileEdit },
    { key: 'PENDING', label: t('po.status.pending'), icon: Clock },
    { key: 'APPROVED', label: t('po.status.approved'), icon: CheckCircle },
    { key: 'ORDERED', label: t('po.status.ordered'), icon: Send },
    { key: 'RECEIVED', label: t('po.status.received'), icon: PackageCheck },
  ];
  
  const currentStepIndex = workflowSteps.findIndex((s) => s.key === purchaseOrder.status);
  
  return (
    <Card className="p-6">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-semibold">{t('po.workflow.title')}</h3>
        <Badge variant={getStatusVariant(purchaseOrder.status)}>
          {t(`po.status.${purchaseOrder.status.toLowerCase()}`)}
        </Badge>
      </div>
      
      {/* Workflow Steps */}
      <div className="flex items-center space-x-2 mb-6">
        {workflowSteps.map((step, index) => {
          const isCompleted = index <= currentStepIndex;
          const isCurrent = index === currentStepIndex;
          
          return (
            <React.Fragment key={step.key}>
              <div
                className={cn(
                  'flex items-center space-x-2 px-3 py-2 rounded',
                  isCompleted ? 'bg-primary text-primary-foreground' : 'bg-muted',
                  isCurrent && 'ring-2 ring-primary ring-offset-2'
                )}
              >
                <step.icon className="w-4 h-4" />
                <span className="text-sm font-medium">{step.label}</span>
              </div>
              {index < workflowSteps.length - 1 && (
                <ChevronRight className="w-4 h-4 text-muted-foreground" />
              )}
            </React.Fragment>
          );
        })}
      </div>
      
      {/* Action Buttons */}
      <div className="flex space-x-2">
        {purchaseOrder.status === 'PENDING' && (
          <>
            <Button
              onClick={() => approveMutation.mutate('')}
              disabled={approveMutation.isPending}
            >
              <CheckCircle className="w-4 h-4 mr-2" />
              {t('po.actions.approve')}
            </Button>
            <Dialog open={isRejecting} onOpenChange={setIsRejecting}>
              <DialogTrigger asChild>
                <Button variant="destructive">
                  <XCircle className="w-4 h-4 mr-2" />
                  {t('po.actions.reject')}
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>{t('po.reject.title')}</DialogTitle>
                </DialogHeader>
                <Textarea
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder={t('po.reject.reasonPlaceholder')}
                />
                <DialogFooter>
                  <Button
                    variant="destructive"
                    onClick={() => rejectMutation.mutate(rejectReason)}
                  >
                    {t('po.actions.reject')}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </>
        )}
        
        {purchaseOrder.status === 'APPROVED' && (
          <Button onClick={() => sendToSupplierMutation.mutate()}>
            <Send className="w-4 h-4 mr-2" />
            {t('po.actions.sendToSupplier')}
          </Button>
        )}
        
        {purchaseOrder.status === 'ORDERED' && (
          <Button onClick={() => setReceiveDialogOpen(true)}>
            <PackageCheck className="w-4 h-4 mr-2" />
            {t('po.actions.receiveGoods')}
          </Button>
        )}
      </div>
    </Card>
  );
}
```

### Implementation Notes

1. **Email Integration:**
   - Use SendGrid or AWS SES for transactional emails
   - HTML email templates with PO details
   - Attachment support for PDFs

2. **PDF Generation:**
   - Puppeteer for HTML-to-PDF conversion
   - Customizable PO templates per company
   - Include company branding

3. **Budget Alerts:**
   - Calculate monthly PO spending
   - Alert when approaching budget limit
   - Require additional approval for over-budget POs

4. **Auto-Generation:**
   - Daily cron job to check low stock
   - Generate draft POs with preferred suppliers
   - Notify procurement managers

**Timeline:** 2-3 weeks  
**Dependencies:** PDF Generation (Phase 2), Email (Phase 1)  
**Resource Assignment:** 2 Developers (1 Backend, 1 Frontend)

---

## Task 3.3: Zapier Integration

### Architecture

```mermaid
graph LR
    subgraph "Zapier Platform"
        A[Zapier App] --> B[Authentication]
        A --> C[Triggers]
        A --> D[Actions]
        A --> E[Searches]
    end
    
    subgraph "Neryth API"
        F[OAuth2 Server] --> G[Token Mgmt]
        H[Webhook Router] --> I[Event Handler]
        J[Action Handler] --> K[Service Layer]
    end
    
    subgraph "Zapier User"
        L[Zap 1<br/>WO Created → Slack]
        M[Zap 2<br/>WO Completed → Sheets]
        N[Zap 3<br/>Schedule → Create WO]
    end
    
    B --> F
    C --> H
    D --> J
    A --> L
    A --> M
    A --> N
```

### Zapier App Structure

```typescript
// zapier-neryth/src/index.ts

import { version } from '../package.json';
import authentication from './authentication';
import triggers from './triggers';
import actions from './actions';
import searches from './searches';

export default {
  version,
  platformVersion: require('zapier-platform-core').version,
  authentication,
  triggers,
  actions,
  searches,
  
  // Before every request
  beforeRequest: [
    (request, z, bundle) => {
      // Add auth header
      request.headers.Authorization = `Bearer ${bundle.authData.access_token}`;
      return request;
    },
  ],
  
  // After every response
  afterResponse: [
    (response, z, bundle) => {
      if (response.status === 401) {
        throw new z.errors.RefreshAuthError('Token expired');
      }
      return response;
    },
  ],
};
```

### Authentication (OAuth2)

```typescript
// zapier-neryth/src/authentication.ts

export default {
  type: 'oauth2',
  
  // OAuth2 Configuration
  oauth2Config: {
    authorizeUrl: {
      url: 'https://api.neryth.io/oauth/authorize',
      params: {
        client_id: '{{process.env.CLIENT_ID}}',
        state: '{{bundle.inputData.state}}',
        redirect_uri: '{{bundle.inputData.redirect_uri}}',
        response_type: 'code',
        scope: 'webhooks:read work_orders:write',
      },
    },
    
    getAccessToken: {
      url: 'https://api.neryth.io/oauth/token',
      method: 'POST',
      body: {
        code: '{{bundle.inputData.code}}',
        client_id: '{{process.env.CLIENT_ID}}',
        client_secret: '{{process.env.CLIENT_SECRET}}',
        redirect_uri: '{{bundle.inputData.redirect_uri}}',
        grant_type: 'authorization_code',
      },
    },
    
    refreshAccessToken: {
      url: 'https://api.neryth.io/oauth/token',
      method: 'POST',
      body: {
        refresh_token: '{{bundle.authData.refresh_token}}',
        client_id: '{{process.env.CLIENT_ID}}',
        client_secret: '{{process.env.CLIENT_SECRET}}',
        grant_type: 'refresh_token',
      },
    },
    
    autoRefresh: true,
  },
  
  // Connection label
  connectionLabel: '{{bundle.authData.company_name}}',
  
  // Test authentication
  test: {
    url: 'https://api.neryth.io/api/v1/me',
  },
};
```

### Triggers

```typescript
// zapier-neryth/src/triggers/index.ts

import workOrderCreated from './workOrderCreated';
import workOrderCompleted from './workOrderCompleted';
import workOrderStatusChanged from './workOrderStatusChanged';
import slaViolation from './slaViolation';
import stockLow from './stockLow';
import certificateExpiring from './certificateExpiring';

export default {
  [workOrderCreated.key]: workOrderCreated,
  [workOrderCompleted.key]: workOrderCompleted,
  [workOrderStatusChanged.key]: workOrderStatusChanged,
  [slaViolation.key]: slaViolation,
  [stockLow.key]: stockLow,
  [certificateExpiring.key]: certificateExpiring,
};

// workOrderCreated.ts
export default {
  key: 'work_order_created',
  noun: 'Work Order',
  display: {
    label: 'New Work Order',
    description: 'Triggers when a new work order is created.',
  },
  
  operation: {
    type: 'hook',
    
    performSubscribe: async (z, bundle) => {
      const response = await z.request({
        url: 'https://api.neryth.io/api/v1/webhooks/subscriptions',
        method: 'POST',
        body: {
          event: 'work_order.created',
          targetUrl: bundle.targetUrl,
          filter: bundle.inputData.facilityId
            ? { facilityId: bundle.inputData.facilityId }
            : undefined,
        },
      });
      return response.data;
    },
    
    performUnsubscribe: async (z, bundle) => {
      await z.request({
        url: `https://api.neryth.io/api/v1/webhooks/subscriptions/${bundle.subscribeData.id}`,
        method: 'DELETE',
      });
    },
    
    perform: async (z, bundle) => {
      return [bundle.cleanedRequest];
    },
    
    performList: async (z, bundle) => {
      // For testing trigger
      const response = await z.request({
        url: 'https://api.neryth.io/api/v1/work-orders',
        params: { limit: 3 },
      });
      return response.data.results;
    },
    
    inputFields: [
      {
        key: 'facilityId',
        label: 'Facility',
        type: 'string',
        helpText: 'Optional: Filter by specific facility',
        dynamic: 'facilities.id.name',
        altersDynamicFields: false,
      },
    ],
    
    outputFields: [
      { key: 'id', label: 'Work Order ID' },
      { key: 'woNumber', label: 'WO Number' },
      { key: 'title', label: 'Title' },
      { key: 'status', label: 'Status' },
      { key: 'priority', label: 'Priority' },
      { key: 'facility.name', label: 'Facility' },
      { key: 'asset.name', label: 'Asset' },
      { key: 'assignedTo.name', label: 'Assigned To' },
      { key: 'dueDate', label: 'Due Date' },
    ],
    
    sample: {
      id: 'wo_12345',
      woNumber: 'WO-2026-0001',
      title: 'Pump Maintenance',
      status: 'OPEN',
      priority: 'HIGH',
      facility: { name: 'Main Plant' },
      asset: { name: 'Pump A-123' },
      assignedTo: { name: 'John Smith' },
      dueDate: '2026-04-15T10:00:00Z',
    },
  },
};
```

### Actions

```typescript
// zapier-neryth/src/actions/createWorkOrder.ts

export default {
  key: 'create_work_order',
  noun: 'Work Order',
  display: {
    label: 'Create Work Order',
    description: 'Creates a new work order in Neryth.',
  },
  
  operation: {
    inputFields: [
      {
        key: 'facilityId',
        label: 'Facility',
        type: 'string',
        required: true,
        dynamic: 'facilities.id.name',
      },
      {
        key: 'title',
        label: 'Title',
        type: 'string',
        required: true,
      },
      {
        key: 'assetId',
        label: 'Asset',
        type: 'string',
        required: false,
        dynamic: 'assets.id.name',
        search: 'find_asset.id',
      },
      {
        key: 'description',
        label: 'Description',
        type: 'text',
        required: false,
      },
      {
        key: 'priority',
        label: 'Priority',
        type: 'string',
        choices: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'],
        default: 'MEDIUM',
      },
      {
        key: 'dueDate',
        label: 'Due Date',
        type: 'datetime',
        required: false,
      },
      {
        key: 'assignedToId',
        label: 'Assign To',
        type: 'string',
        required: false,
        dynamic: 'users.id.name',
      },
    ],
    
    perform: async (z, bundle) => {
      const response = await z.request({
        url: 'https://api.neryth.io/api/v1/work-orders',
        method: 'POST',
        body: {
          facilityId: bundle.inputData.facilityId,
          title: bundle.inputData.title,
          assetId: bundle.inputData.assetId,
          description: bundle.inputData.description,
          priority: bundle.inputData.priority,
          dueDate: bundle.inputData.dueDate,
          assignedToId: bundle.inputData.assignedToId,
        },
      });
      return response.data;
    },
    
    outputFields: [
      { key: 'id', label: 'Work Order ID' },
      { key: 'woNumber', label: 'WO Number' },
      { key: 'status', label: 'Status' },
      { key: 'createdAt', label: 'Created At' },
    ],
    
    sample: {
      id: 'wo_12345',
      woNumber: 'WO-2026-0001',
      status: 'OPEN',
      createdAt: '2026-04-09T10:30:00Z',
    },
  },
};
```

### Backend Webhook Infrastructure

```typescript
// backend/src/services/webhookService.ts

export class WebhookService {
  async createSubscription(
    companyId: string,
    data: CreateWebhookSubscriptionDto
  ): Promise<WebhookSubscription> {
    // Validate event type
    if (!VALID_EVENT_TYPES.includes(data.event)) {
      throw new ValidationError('Invalid event type');
    }
    
    // Verify target URL is valid
    await this.verifyTargetUrl(data.targetUrl);
    
    return this.prisma.webhookSubscription.create({
      data: {
        companyId,
        event: data.event,
        targetUrl: data.targetUrl,
        filter: data.filter || {},
        isActive: true,
        secret: this.generateSecret(),
      },
    });
  }
  
  async emitEvent(event: WebhookEvent): Promise<void> {
    // Find all active subscriptions for this event
    const subscriptions = await this.prisma.webhookSubscription.findMany({
      where: {
        event: event.type,
        isActive: true,
        companyId: event.companyId,
      },
    });
    
    for (const sub of subscriptions) {
      // Check filter conditions
      if (this.matchesFilter(event.data, sub.filter)) {
        // Queue webhook delivery
        await this.webhookQueue.add('send-webhook', {
          subscriptionId: sub.id,
          event,
        }, {
          attempts: 5,
          backoff: { type: 'exponential', delay: 60000 },
        });
      }
    }
  }
  
  private async sendWebhook(job: Job): Promise<void> {
    const { subscriptionId, event } = job.data;
    
    const subscription = await this.prisma.webhookSubscription.findUnique({
      where: { id: subscriptionId },
    });
    
    if (!subscription || !subscription.isActive) return;
    
    const payload = {
      event: event.type,
      timestamp: new Date().toISOString(),
      data: event.data,
    };
    
    const signature = this.signPayload(payload, subscription.secret);
    
    try {
      await axios.post(subscription.targetUrl, payload, {
        headers: {
          'Content-Type': 'application/json',
          'X-Neryth-Webhook-Signature': signature,
          'X-Neryth-Event': event.type,
          'User-Agent': 'Neryth-Webhook/1.0',
        },
        timeout: 30000,
      });
      
      // Update last success
      await this.prisma.webhookSubscription.update({
        where: { id: subscriptionId },
        data: { 
          lastSuccessAt: new Date(),
          failureCount: 0,
        },
      });
    } catch (error) {
      // Increment failure count
      await this.prisma.webhookSubscription.update({
        where: { id: subscriptionId },
        data: { 
          failureCount: { increment: 1 },
          lastFailureAt: new Date(),
          lastError: error.message,
        },
      });
      
      // Deactivate if too many failures
      if (subscription.failureCount >= 5) {
        await this.prisma.webhookSubscription.update({
          where: { id: subscriptionId },
          data: { isActive: false },
        });
      }
      
      throw error; // Trigger retry
    }
  }
  
  private signPayload(payload: object, secret: string): string {
    const hmac = createHmac('sha256', secret);
    hmac.update(JSON.stringify(payload));
    return `sha256=${hmac.digest('hex')}`;
  }
}
```

### Implementation Notes

1. **Setup Process:**
   ```bash
   npm install -g zapier-platform-cli
   zapier login
   zapier init neryth-zapier --template=typescript
   cd neryth-zapier
   npm install
   zapier register "Neryth CMMS"
   zapier push
   ```

2. **Security:**
   - Webhook signatures for payload verification
   - HTTPS only for target URLs
   - OAuth2 with refresh tokens
   - Rate limiting per subscription

3. **Event Types:**
   ```typescript
   const VALID_EVENT_TYPES = [
     'work_order.created',
     'work_order.updated',
     'work_order.completed',
     'work_order.status_changed',
     'work_order.assigned',
     'sla.violation',
     'stock.low',
     'stock.restocked',
     'certificate.expiring',
     'certificate.expired',
     'asset.maintained',
     'purchase_order.approved',
     'purchase_order.received',
   ];
   ```

**Timeline:** 1-2 weeks  
**Dependencies:** API stabilization, Webhook infrastructure  
**Resource Assignment:** 1 Developer (Backend-heavy)

---

## Task 3.4: Offline-First PWA Enhancement

### Architecture

```mermaid
graph TB
    subgraph "Browser Layer"
        A[React App] --> B[Service Worker]
        B --> C[Workbox]
    end
    
    subgraph "Caching Strategy"
        D[App Shell<br/>Cache-First] --> E[Indexed Cache]
        F[API Data<br/>Stale-While-Revalidate] --> G[Dedicated Cache]
        H[Static Assets<br/>Cache-First] --> I[Asset Cache]
        J[User Uploads<br/>Network-First] --> K[Background Sync]
    end
    
    subgraph "Local Storage"
        L[IndexedDB<br/>Dexie.js] --> M[Offline Queue]
        L --> N[Cached Data]
        L --> O[Drafts Store]
    end
    
    subgraph "Sync"
        P[Background Sync API] --> Q[Sync Queue]
        Q --> R[Conflict Resolution]
    end
    
    C --> D
    C --> F
    C --> H
    C --> J
    K --> L
    R --> L
```

### Service Worker Configuration

```typescript
// frontend/src/service-worker.ts

import { precacheAndRoute, cleanupOutdatedCaches } from 'workbox-precaching';
import { registerRoute, NavigationRoute } from 'workbox-routing';
import { 
  StaleWhileRevalidate, 
  CacheFirst, 
  NetworkFirst,
  NetworkOnly 
} from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';
import { BackgroundSyncPlugin } from 'workbox-background-sync';
import { CacheableResponsePlugin } from 'workbox-cacheable-response';
import { clientsClaim } from 'workbox-core';

// Precache build output
cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

// App Shell - Cache First
registerRoute(
  ({ request }) => request.mode === 'navigate',
  new NetworkFirst({
    cacheName: 'app-shell',
    plugins: [
      new CacheableResponsePlugin({ statuses: [200] }),
    ],
  })
);

// API Data - Stale While Revalidate
registerRoute(
  ({ url }) => url.pathname.startsWith('/api/'),
  new StaleWhileRevalidate({
    cacheName: 'api-cache',
    plugins: [
      new CacheableResponsePlugin({ statuses: [200, 404] }),
      new ExpirationPlugin({
        maxEntries: 100,
        maxAgeSeconds: 24 * 60 * 60, // 1 day
      }),
    ],
  })
);

// Static Assets - Cache First
registerRoute(
  ({ request }) => 
    request.destination === 'style' ||
    request.destination === 'script' ||
    request.destination === 'font',
  new CacheFirst({
    cacheName: 'static-assets',
    plugins: [
      new CacheableResponsePlugin({ statuses: [200] }),
      new ExpirationPlugin({
        maxEntries: 50,
        maxAgeSeconds: 30 * 24 * 60 * 60, // 30 days
      }),
    ],
  })
);

// User Uploads - Network First with Background Sync
const bgSyncPlugin = new BackgroundSyncPlugin('upload-queue', {
  maxRetentionTime: 24 * 60, // 24 hours
});

registerRoute(
  ({ url }) => url.pathname.includes('/upload'),
  new NetworkFirst({
    cacheName: 'uploads',
    plugins: [bgSyncPlugin],
  })
);

// Images with lazy loading
registerRoute(
  ({ request }) => request.destination === 'image',
  new CacheFirst({
    cacheName: 'images',
    plugins: [
      new ExpirationPlugin({
        maxEntries: 200,
        maxAgeSeconds: 7 * 24 * 60 * 60, // 7 days
      }),
    ],
  })
);

// Background Sync for offline mutations
self.addEventListener('sync', (event) => {
  if (event.tag === 'sync-mutations') {
    event.waitUntil(syncMutations());
  }
});

async function syncMutations() {
  const db = await openDB('neryth-offline', 1);
  const mutations = await db.getAll('mutations');
  
  for (const mutation of mutations) {
    try {
      const response = await fetch(mutation.url, {
        method: mutation.method,
        headers: mutation.headers,
        body: mutation.body,
      });
      
      if (response.ok) {
        await db.delete('mutations', mutation.id);
        // Notify clients
        const clients = await self.clients.matchAll();
        clients.forEach((client) => {
          client.postMessage({
            type: 'SYNC_COMPLETE',
            mutationId: mutation.id,
          });
        });
      }
    } catch (error) {
      console.error('Sync failed for mutation:', mutation.id, error);
    }
  }
}

// Skip waiting and claim clients
self.skipWaiting();
clientsClaim();
```

### IndexedDB with Dexie

```typescript
// frontend/src/lib/offlineDatabase.ts

import Dexie, { Table } from 'dexie';

export interface OfflineMutation {
  id?: number;
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  timestamp: Date;
  retryCount: number;
  entityType: string;
  entityId: string;
}

export interface CachedWorkOrder {
  id: string;
  data: any;
  cachedAt: Date;
  syncStatus: 'synced' | 'pending' | 'conflict';
  version: number;
}

export interface OfflineDraft {
  id?: number;
  entityType: string;
  entityId: string;
  draftData: any;
  createdAt: Date;
  updatedAt: Date;
}

export class NerythOfflineDB extends Dexie {
  mutations!: Table<OfflineMutation>;
  workOrders!: Table<CachedWorkOrder>;
  assets!: Table<any>;
  parts!: Table<any>;
  drafts!: Table<OfflineDraft>;

  constructor() {
    super('neryth-offline');
    
    this.version(1).stores({
      mutations: '++id, entityType, entityId, timestamp, syncStatus',
      workOrders: 'id, syncStatus, cachedAt',
      assets: 'id, facilityId, syncStatus',
      parts: 'id, facilityId, syncStatus',
      drafts: '++id, entityType, entityId, updatedAt',
    });
  }
}

export const offlineDB = new NerythOfflineDB();
```

### Offline API Layer

```typescript
// frontend/src/lib/offlineApi.ts

import { offlineDB } from './offlineDatabase';
import { v4 as uuidv4 } from 'uuid';

export class OfflineApi {
  private isOnline: boolean = navigator.onLine;
  
  constructor() {
    window.addEventListener('online', () => {
      this.isOnline = true;
      this.syncPendingMutations();
    });
    window.addEventListener('offline', () => {
      this.isOnline = false;
    });
  }
  
  async request(config: ApiRequestConfig): Promise<any> {
    if (this.isOnline) {
      try {
        const response = await fetch(config.url, {
          method: config.method,
          headers: config.headers,
          body: config.body ? JSON.stringify(config.body) : undefined,
        });
        
        if (response.ok) {
          return await response.json();
        }
        throw new Error(`HTTP ${response.status}`);
      } catch (error) {
        // Fall through to offline handling
      }
    }
    
    // Offline handling
    return this.handleOfflineRequest(config);
  }
  
  private async handleOfflineRequest(config: ApiRequestConfig): Promise<any> {
    const mutationId = uuidv4();
    const timestamp = new Date();
    
    // Queue mutation for later sync
    await offlineDB.mutations.add({
      url: config.url,
      method: config.method,
      headers: config.headers || {},
      body: JSON.stringify(config.body),
      timestamp,
      retryCount: 0,
      entityType: this.extractEntityType(config.url),
      entityId: config.body?.id || mutationId,
    });
    
    // Register background sync if available
    if ('sync' in navigator.serviceWorker?.ready) {
      const registration = await navigator.serviceWorker.ready;
      await registration.sync.register('sync-mutations');
    }
    
    // Return optimistic response
    return {
      id: config.body?.id || mutationId,
      ...config.body,
      _offline: true,
      _pendingSync: true,
      _syncStatus: 'pending',
    };
  }
  
  async createWorkOrder(data: CreateWorkOrderData): Promise<WorkOrder> {
    const tempId = `temp-${uuidv4()}`;
    const offlineData = {
      ...data,
      id: tempId,
      status: 'DRAFT',
      _offlineCreated: true,
    };
    
    // Save to IndexedDB
    await offlineDB.workOrders.put({
      id: tempId,
      data: offlineData,
      cachedAt: new Date(),
      syncStatus: 'pending',
      version: 1,
    });
    
    // Queue for sync
    await this.request({
      url: '/api/work-orders',
      method: 'POST',
      body: offlineData,
    });
    
    return offlineData as WorkOrder;
  }
  
  async getWorkOrders(facilityId: string): Promise<WorkOrder[]> {
    // Try cache first
    const cached = await offlineDB.workOrders
      .where('syncStatus')
      .anyOf(['synced', 'pending'])
      .toArray();
    
    if (!this.isOnline && cached.length > 0) {
      return cached.map((c) => c.data);
    }
    
    // Fetch from API and cache
    try {
      const response = await fetch(`/api/work-orders?facilityId=${facilityId}`);
      const data = await response.json();
      
      // Update cache
      await offlineDB.workOrders.bulkPut(
        data.map((wo: WorkOrder) => ({
          id: wo.id,
          data: wo,
          cachedAt: new Date(),
          syncStatus: 'synced',
          version: 1,
        }))
      );
      
      return data;
    } catch (error) {
      // Return cached data on error
      return cached.map((c) => c.data);
    }
  }
  
  async capturePhoto(workOrderId: string): Promise<string> {
    // Capture via camera API
    const stream = await navigator.mediaDevices.getUserMedia({ video: true });
    // ... capture logic ...
    
    const blob = await this.captureFrame(stream);
    const photoId = uuidv4();
    
    // Store locally
    await offlineDB.photos.put({
      id: photoId,
      workOrderId,
      blob,
      capturedAt: new Date(),
      uploaded: false,
    });
    
    // Queue for upload
    if (this.isOnline) {
      this.uploadPhoto(photoId);
    }
    
    return photoId;
  }
  
  private async syncPendingMutations(): Promise<void> {
    const pending = await offlineDB.mutations
      .where('syncStatus')
      .equals('pending')
      .toArray();
    
    for (const mutation of pending) {
      try {
        await fetch(mutation.url, {
          method: mutation.method,
          headers: mutation.headers,
          body: mutation.body,
        });
        
        await offlineDB.mutations.delete(mutation.id!);
      } catch (error) {
        // Increment retry count
        await offlineDB.mutations.update(mutation.id!, {
          retryCount: mutation.retryCount + 1,
        });
      }
    }
  }
  
  private extractEntityType(url: string): string {
    const match = url.match(/\/api\/(\w+)/);
    return match?.[1] || 'unknown';
  }
}

export const offlineApi = new OfflineApi();
```

### React Hooks for Offline

```typescript
// frontend/src/hooks/useOfflineWorkOrder.ts

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { offlineApi } from '@/lib/offlineApi';
import { offlineDB } from '@/lib/offlineDatabase';
import { useNetworkStatus } from './useNetworkStatus';

export function useOfflineWorkOrders(facilityId: string) {
  const isOnline = useNetworkStatus();
  
  return useQuery({
    queryKey: ['workOrders', facilityId, { offline: true }],
    queryFn: () => offlineApi.getWorkOrders(facilityId),
    staleTime: isOnline ? 30000 : Infinity, // Don't refetch when offline
    networkMode: 'offlineFirst',
  });
}

export function useCreateOfflineWorkOrder() {
  const queryClient = useQueryClient();
  const isOnline = useNetworkStatus();
  
  return useMutation({
    mutationFn: offlineApi.createWorkOrder.bind(offlineApi),
    onMutate: async (newWorkOrder) => {
      // Cancel outgoing refetches
      await queryClient.cancelQueries({ queryKey: ['workOrders'] });
      
      // Snapshot previous value
      const previousWorkOrders = queryClient.getQueryData(['workOrders']);
      
      // Optimistically update cache
      queryClient.setQueryData(['workOrders'], (old: any) => {
        return {
          ...old,
          results: [
            { ...newWorkOrder, _pending: true },
            ...old.results,
          ],
        };
      });
      
      return { previousWorkOrders };
    },
    onError: (err, newWorkOrder, context) => {
      // Rollback on error
      queryClient.setQueryData(['workOrders'], context?.previousWorkOrders);
    },
    onSettled: () => {
      // Always refetch after error or success
      queryClient.invalidateQueries({ queryKey: ['workOrders'] });
    },
  });
}

// Offline indicator component
export function OfflineIndicator() {
  const isOnline = useNetworkStatus();
  const [pendingCount, setPendingCount] = useState(0);
  
  useEffect(() => {
    if (!isOnline) {
      const interval = setInterval(async () => {
        const count = await offlineDB.mutations.count();
        setPendingCount(count);
      }, 5000);
      return () => clearInterval(interval);
    }
  }, [isOnline]);
  
  if (isOnline && pendingCount === 0) return null;
  
  return (
    <div className={cn(
      'fixed bottom-4 right-4 px-4 py-2 rounded-lg shadow-lg flex items-center gap-2',
      isOnline ? 'bg-green-500 text-white' : 'bg-amber-500 text-white'
    )}>
      {isOnline ? (
        <>
          <CloudUpload className="w-4 h-4" />
          <span>{pendingCount} items syncing...</span>
        </>
      ) : (
        <>
          <WifiOff className="w-4 h-4" />
          <span>Offline mode - {pendingCount} pending</span>
        </>
      )}
    </div>
  );
}
```

### Vite PWA Configuration

```typescript
// frontend/vite.config.ts

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      
      manifest: {
        name: 'Neryth CMMS',
        short_name: 'Neryth',
        description: 'Computerized Maintenance Management System',
        theme_color: '#0ea5e9',
        background_color: '#ffffff',
        display: 'standalone',
        orientation: 'portrait',
        scope: '/',
        start_url: '/',
        icons: [
          {
            src: '/icon-72x72.png',
            sizes: '72x72',
            type: 'image/png',
          },
          {
            src: '/icon-192x192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: '/icon-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
      
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api/, /^\/admin/],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/api\.neryth\.io\/api/,
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-cache',
              expiration: {
                maxEntries: 100,
                maxAgeSeconds: 86400,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
      },
      
      devOptions: {
        enabled: true,
        type: 'module',
      },
    }),
  ],
});
```

### Implementation Notes

1. **Conflict Resolution Strategy:**
   - Last-write-wins for simple fields
   - Merge strategy for arrays (comments, tasks)
   - Manual resolution UI for critical conflicts

2. **Storage Limits:**
   - Monitor IndexedDB size
   - Auto-cleanup old cached data
   - LRU eviction policy

3. **Background Sync:**
   - Use Background Sync API when available
   - Fallback to periodic sync check
   - Battery-aware sync scheduling

4. **Testing Offline:**
   ```typescript
   // Cypress test for offline functionality
   describe('Offline Work Orders', () => {
     it('should create work order offline', () => {
       cy.goOffline();
       cy.createWorkOrder({ title: 'Offline Test' });
       cy.get('[data-testid=pending-indicator]').should('be.visible');
       
       cy.goOnline();
       cy.get('[data-testid=pending-indicator]').should('not.exist');
       cy.contains('Offline Test').should('be.visible');
     });
   });
   ```

**Timeline:** 2-3 weeks  
**Dependencies:** None  
**Resource Assignment:** 2 Developers (1 Frontend, 1 Backend for sync API)

---

## Task 3.5: WhatsApp Business API Integration

### Architecture

```mermaid
graph TB
    subgraph "Meta Business Platform"
        A[WhatsApp Business Cloud API] --> B[Message Templates]
        A --> C[Webhooks]
    end
    
    subgraph "Neryth Backend"
        D[WhatsApp Service] --> E[Template Manager]
        D --> F[Message Queue]
        G[Webhook Handler] --> H[Message Parser]
        H --> I[Command Router]
    end
    
    subgraph "Use Cases"
        J[WO Assignment]
        K[Maintenance Reminders]
        L[SLA Alerts]
        M[Quick Replies]
    end
    
    D --> A
    C --> G
    E --> J
    E --> K
    E --> L
    I --> M
```

### Backend Service

```typescript
// backend/src/services/whatsappService.ts

import WhatsApp from 'whatsapp-cloud-api';

export class WhatsAppService {
  private client: WhatsApp;
  
  constructor() {
    this.client = new WhatsApp({
      accessToken: process.env.WHATSAPP_TOKEN!,
      phoneNumberId: process.env.WHATSAPP_PHONE_ID!,
      businessAccountId: process.env.WHATSAPP_BUSINESS_ID!,
    });
  }
  
  async sendWorkOrderAssignment(
    phoneNumber: string,
    workOrder: WorkOrder
  ): Promise<void> {
    await this.client.sendTemplate({
      to: this.formatPhone(phoneNumber),
      template: 'work_order_assigned_v2',
      language: 'tr',
      components: [
        {
          type: 'body',
          parameters: [
            { type: 'text', text: workOrder.assignedTo?.name || 'Technician' },
            { type: 'text', text: workOrder.woNumber },
            { type: 'text', text: workOrder.title },
            { type: 'text', text: workOrder.asset?.name || 'N/A' },
            { type: 'text', text: formatDate(workOrder.dueDate) },
          ],
        },
        {
          type: 'button',
          sub_type: 'quick_reply',
          index: 0,
          parameters: [{ type: 'payload', payload: `ACCEPT_${workOrder.id}` }],
        },
        {
          type: 'button',
          sub_type: 'quick_reply',
          index: 1,
          parameters: [{ type: 'payload', payload: `REJECT_${workOrder.id}` }],
        },
      ],
    });
  }
  
  async sendMaintenanceReminder(
    phoneNumber: string,
    maintenance: ScheduledMaintenance
  ): Promise<void> {
    await this.client.sendTemplate({
      to: this.formatPhone(phoneNumber),
      template: 'maintenance_reminder',
      language: 'tr',
      components: [
        {
          type: 'body',
          parameters: [
            { type: 'text', text: maintenance.assetName },
            { type: 'text', text: maintenance.taskName },
            { type: 'text', text: formatDate(maintenance.dueDate) },
            { type: 'text', text: maintenance.estimatedHours.toString() },
          ],
        },
      ],
    });
  }
  
  async sendSLABreachAlert(
    phoneNumber: string,
    workOrder: WorkOrder
  ): Promise<void> {
    const hoursOverdue = Math.floor(
      (Date.now() - new Date(workOrder.dueDate!).getTime()) / 3600000
    );
    
    await this.client.sendTemplate({
      to: this.formatPhone(phoneNumber),
      template: 'sla_breach_alert',
      language: 'tr',
      components: [
        {
          type: 'body',
          parameters: [
            { type: 'text', text: workOrder.woNumber },
            { type: 'text', text: workOrder.title },
            { type: 'text', text: hoursOverdue.toString() },
            { type: 'text', text: workOrder.priority },
          ],
        },
      ],
    });
  }
  
  async handleIncomingWebhook(payload: WhatsAppWebhookPayload): Promise<void> {
    for (const entry of payload.entry) {
      for (const change of entry.changes) {
        if (change.value.messages) {
          for (const message of change.value.messages) {
            await this.processMessage(message);
          }
        }
      }
    }
  }
  
  private async processMessage(message: WhatsAppMessage): Promise<void> {
    const phoneNumber = message.from;
    
    // Find user by phone
    const user = await this.prisma.user.findFirst({
      where: { whatsappNumber: phoneNumber },
    });
    
    if (!user) {
      await this.sendUnknownUserResponse(phoneNumber);
      return;
    }
    
    // Handle different message types
    switch (message.type) {
      case 'text':
        await this.handleTextCommand(user, message.text.body);
        break;
        
      case 'interactive':
        if (message.interactive.type === 'button_reply') {
          await this.handleButtonReply(user, message.interactive.button_reply);
        }
        break;
        
      case 'image':
        // Handle image upload for work order
        await this.handleImageAttachment(user, message.image);
        break;
    }
  }
  
  private async handleTextCommand(user: User, text: string): Promise<void> {
    const command = text.toLowerCase().trim();
    
    if (command === 'durumum' || command === 'my status') {
      // Get user's assigned work orders
      const workOrders = await this.prisma.workOrder.findMany({
        where: {
          assignedToId: user.id,
          status: { in: ['OPEN', 'IN_PROGRESS'] },
        },
        take: 5,
      });
      
      const message = workOrders.length > 0
        ? `Aktif iş emirleriniz:\n${workOrders.map(wo => 
            `- ${wo.woNumber}: ${wo.title}`
          ).join('\n')}`
        : 'Aktif iş emriniz bulunmamaktadır.';
      
      await this.sendTextMessage(user.whatsappNumber!, message);
    }
    
    if (command.startsWith('tamamla ') || command.startsWith('complete ')) {
      const woNumber = command.split(' ')[1];
      await this.completeWorkOrder(user, woNumber);
    }
  }
  
  private async handleButtonReply(
    user: User,
    buttonReply: { id: string; title: string }
  ): Promise<void> {
    const [action, workOrderId] = buttonReply.id.split('_');
    
    if (action === 'ACCEPT') {
      await this.prisma.workOrder.update({
        where: { id: workOrderId },
        data: { 
          status: 'IN_PROGRESS',
          startedAt: new Date(),
        },
      });
      
      await this.sendTextMessage(
        user.whatsappNumber!,
        `İş emri kabul edildi. İyi çalışmalar!`
      );
    }
    
    if (action === 'REJECT') {
      // Request rejection reason
      await this.sendTextMessage(
        user.whatsappNumber!,
        `İş emrini reddetme nedeninizi yazın:`,
        {
          buttons: [
            { id: 'REASON_BUSY', title: 'Meşgulüm' },
            { id: 'REASON_UNQUALIFIED', title: 'Yetkinlik' },
            { id: 'REASON_OTHER', title: 'Diğer' },
          ],
        }
      );
    }
  }
  
  private formatPhone(phone: string): string {
    // Remove non-numeric and ensure country code
    const cleaned = phone.replace(/\D/g, '');
    return cleaned.startsWith('90') ? cleaned : `90${cleaned}`;
  }
}
```

### Webhook Endpoint

```typescript
// backend/src/routes/webhooks.ts

const router = Router();

// Meta webhook verification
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

// Incoming messages
router.post('/whatsapp', async (req, res) => {
  // Acknowledge immediately
  res.sendStatus(200);
  
  // Process asynchronously
  try {
    await whatsappService.handleIncomingWebhook(req.body);
  } catch (error) {
    logger.error('WhatsApp webhook error:', error);
  }
});

export default router;
```

### Message Templates (Meta Approval Required)

```json
{
  "name": "work_order_assigned_v2",
  "language": "tr",
  "category": "UTILITY",
  "components": [
    {
      "type": "HEADER",
      "format": "TEXT",
      "text": "Yeni İş Emri"
    },
    {
      "type": "BODY",
      "text": "Merhaba {{1}},\n\nSize yeni bir iş emri atandı:\n\nNo: {{2}}\nBaşlık: {{3}}\nVarlık: {{4}}\nSon Tarih: {{5}}\n\nLütfen aşağıdaki butonlardan işleminizi seçin."
    },
    {
      "type": "BUTTONS",
      "buttons": [
        {
          "type": "QUICK_REPLY",
          "text": "Kabul Et"
        },
        {
          "type": "QUICK_REPLY",
          "text": "Reddet"
        }
      ]
    }
  ]
}
```

### Frontend Integration

```typescript
// frontend/src/components/settings/WhatsAppSettings.tsx

export function WhatsAppSettings() {
  const { t } = useTranslation();
  const { data: settings } = useQuery({
    queryKey: ['whatsappSettings'],
    queryFn: () => api.settings.getWhatsAppSettings(),
  });
  
  const updateMutation = useMutation({
    mutationFn: api.settings.updateWhatsAppSettings,
    onSuccess: () => {
      toast.success(t('settings.whatsapp.updated'));
    },
  });
  
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <MessageCircle className="w-5 h-5" />
          {t('settings.whatsapp.title')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <Label>{t('settings.whatsapp.enabled')}</Label>
            <p className="text-sm text-muted-foreground">
              {t('settings.whatsapp.enabledDescription')}
            </p>
          </div>
          <Switch
            checked={settings?.enabled}
            onCheckedChange={(checked) => 
              updateMutation.mutate({ enabled: checked })
            }
          />
        </div>
        
        <div className="space-y-2">
          <Label>{t('settings.whatsapp.notifications')}</Label>
          <div className="space-y-2">
            {[
              { key: 'woAssignment', label: t('settings.whatsapp.woAssignment') },
              { key: 'maintenanceReminder', label: t('settings.whatsapp.maintenanceReminder') },
              { key: 'slaBreach', label: t('settings.whatsapp.slaBreach') },
            ].map(({ key, label }) => (
              <div key={key} className="flex items-center space-x-2">
                <Checkbox
                  id={key}
                  checked={settings?.notifications?.[key]}
                  onCheckedChange={(checked) => 
                    updateMutation.mutate({
                      notifications: { ...settings?.notifications, [key]: checked },
                    })
                  }
                />
                <Label htmlFor={key}>{label}</Label>
              </div>
            ))}
          </div>
        </div>
        
        <Alert>
          <Info className="w-4 h-4" />
          <AlertTitle>{t('settings.whatsapp.templatesTitle')}</AlertTitle>
          <AlertDescription>
            {t('settings.whatsapp.templatesDescription')}
          </AlertDescription>
        </Alert>
      </CardContent>
    </Card>
  );
}
```

### Implementation Notes

1. **Meta Business Verification:**
   - Business verification required (1-3 days)
   - Phone number verification
   - Display name approval

2. **Template Approval:**
   - Submit templates via Meta Business Manager
   - Typical approval time: 1-2 business days
   - Templates must follow Meta's guidelines

3. **Rate Limits:**
   - 80 messages/second per app
   - 1000 messages/day for unverified businesses
   - Higher limits after verification

4. **Cost:**
   - Conversation-based pricing
   - User-initiated: ~$0.005/conversation
   - Business-initiated: ~$0.008-0.015/conversation (varies by country)

**Timeline:** 2-3 weeks  
**Dependencies:** Meta Business verification  
**Resource Assignment:** 1 Developer (Backend)

---

## Task 3.6: Asset Depreciation Tracking

### Database Schema

```prisma
// Extend Part model
model Part {
  // ... existing fields
  
  // Depreciation fields
  isDepreciable    Boolean          @default(false)
  acquisitionDate  DateTime?
  acquisitionCost  Decimal?         @db.Decimal(15, 2)
  salvageValue     Decimal?         @default(0) @db.Decimal(15, 2)
  usefulLifeYears  Int?
  depreciationMethod DepreciationMethod @default(STRAIGHT_LINE)
  
  // Calculated fields (updated monthly)
  currentBookValue Decimal?         @db.Decimal(15, 2)
  accumulatedDepreciation Decimal?  @db.Decimal(15, 2)
  lastDepreciationDate DateTime?
  
  depreciationSchedules DepreciationSchedule[]
}

model DepreciationSchedule {
  id          String             @id @default(cuid())
  partId      String
  year        Int
  period      Int                // 1-12 for monthly
  depreciationAmount Decimal     @db.Decimal(15, 2)
  bookValue   Decimal            @db.Decimal(15, 2)
  accumulatedDepreciation Decimal @db.Decimal(15, 2)
  postedAt    DateTime?
  
  part        Part               @relation(fields: [partId], references: [id], onDelete: Cascade)
  
  @@unique([partId, year, period])
  @@index([partId])
}

enum DepreciationMethod {
  STRAIGHT_LINE
  DECLINING_BALANCE
  UNITS_OF_PRODUCTION
}
```

### Depreciation Service

```typescript
// backend/src/services/depreciationService.ts

export class DepreciationService {
  async calculateDepreciation(
    part: Part,
    asOfDate: Date = new Date()
  ): Promise<DepreciationCalculation> {
    switch (part.depreciationMethod) {
      case 'STRAIGHT_LINE':
        return this.calculateStraightLine(part, asOfDate);
      case 'DECLINING_BALANCE':
        return this.calculateDecliningBalance(part, asOfDate);
      case 'UNITS_OF_PRODUCTION':
        return this.calculateUnitsOfProduction(part, asOfDate);
      default:
        throw new Error(`Unknown depreciation method: ${part.depreciationMethod}`);
    }
  }
  
  private calculateStraightLine(
    part: Part,
    asOfDate: Date
  ): DepreciationCalculation {
    if (!part.acquisitionCost || !part.usefulLifeYears || !part.acquisitionDate) {
      throw new ValidationError('Missing required depreciation fields');
    }
    
    const depreciableBase = part.acquisitionCost.sub(part.salvageValue || 0);
    const annualDepreciation = depreciableBase.dividedBy(part.usefulLifeYears);
    const monthlyDepreciation = annualDepreciation.dividedBy(12);
    
    // Calculate periods elapsed
    const monthsElapsed = this.calculateMonthsBetween(
      part.acquisitionDate,
      asOfDate
    );
    
    const accumulatedDepreciation = monthlyDepreciation.times(
      Math.min(monthsElapsed, part.usefulLifeYears * 12)
    );
    
    const currentBookValue = part.acquisitionCost.sub(accumulatedDepreciation);
    
    return {
      annualDepreciation,
      monthlyDepreciation,
      accumulatedDepreciation,
      currentBookValue,
      remainingLifeMonths: Math.max(0, part.usefulLifeYears * 12 - monthsElapsed),
    };
  }
  
  private calculateDecliningBalance(
    part: Part,
    asOfDate: Date,
    rate: number = 0.2 // 20% default
  ): DepreciationCalculation {
    if (!part.acquisitionCost || !part.usefulLifeYears || !part.acquisitionDate) {
      throw new ValidationError('Missing required depreciation fields');
    }
    
    const monthsElapsed = this.calculateMonthsBetween(
      part.acquisitionDate,
      asOfDate
    );
    
    let bookValue = part.acquisitionCost;
    let accumulatedDepreciation = new Decimal(0);
    
    for (let i = 0; i < monthsElapsed; i++) {
      const monthlyRate = Math.pow(1 - rate, 1 / 12) - 1;
      const periodDepreciation = bookValue.times(Math.abs(monthlyRate));
      
      accumulatedDepreciation = accumulatedDepreciation.add(periodDepreciation);
      bookValue = bookValue.sub(periodDepreciation);
      
      // Don't depreciate below salvage value
      if (bookValue.lessThanOrEqualTo(part.salvageValue || 0)) {
        bookValue = part.salvageValue || new Decimal(0);
        break;
      }
    }
    
    return {
      annualDepreciation: null, // Varies each year
      monthlyDepreciation: null,
      accumulatedDepreciation,
      currentBookValue: bookValue,
      remainingLifeMonths: part.usefulLifeYears * 12 - monthsElapsed,
    };
  }
  
  async generateMonthlySchedule(partId: string): Promise<void> {
    const part = await this.prisma.part.findUnique({
      where: { id: partId },
    });
    
    if (!part?.isDepreciable) return;
    
    // Delete existing future schedules
    await this.prisma.depreciationSchedule.deleteMany({
      where: {
        partId,
        postedAt: null, // Only delete unposted
      },
    });
    
    const calculation = await this.calculateDepreciation(part);
    
    // Generate schedule for remaining life
    const schedules = [];
    let currentBookValue = part.acquisitionCost!;
    let accumulatedDep = new Decimal(0);
    
    const startDate = part.lastDepreciationDate || part.acquisitionDate!;
    const endDate = new Date(startDate);
    endDate.setFullYear(endDate.getFullYear() + part.usefulLifeYears!);
    
    let currentDate = new Date(startDate);
    let period = 1;
    
    while (currentDate < endDate && currentBookValue.greaterThan(part.salvageValue || 0)) {
      const year = currentDate.getFullYear();
      const month = currentDate.getMonth() + 1;
      
      let periodDepreciation: Decimal;
      
      if (part.depreciationMethod === 'STRAIGHT_LINE') {
        periodDepreciation = calculation.monthlyDepreciation!;
      } else {
        const monthlyRate = 0.2 / 12;
        periodDepreciation = currentBookValue.times(monthlyRate);
      }
      
      // Ensure we don't depreciate below salvage
      if (currentBookValue.sub(periodDepreciation).lessThan(part.salvageValue || 0)) {
        periodDepreciation = currentBookValue.sub(part.salvageValue || 0);
      }
      
      accumulatedDep = accumulatedDep.add(periodDepreciation);
      currentBookValue = currentBookValue.sub(periodDepreciation);
      
      schedules.push({
        partId,
        year,
        period: month,
        depreciationAmount: periodDepreciation,
        bookValue: currentBookValue,
        accumulatedDepreciation: accumulatedDep,
      });
      
      currentDate.setMonth(currentDate.getMonth() + 1);
      period++;
    }
    
    await this.prisma.depreciationSchedule.createMany({
      data: schedules,
      skipDuplicates: true,
    });
  }
  
  async postMonthlyDepreciation(companyId: string, year: number, month: number): Promise<void> {
    const schedules = await this.prisma.depreciationSchedule.findMany({
      where: {
        part: { companyId },
        year,
        period: month,
        postedAt: null,
      },
      include: { part: true },
    });
    
    for (const schedule of schedules) {
      await this.prisma.$transaction([
        // Update schedule
        this.prisma.depreciationSchedule.update({
          where: { id: schedule.id },
          data: { postedAt: new Date() },
        }),
        
        // Update part book value
        this.prisma.part.update({
          where: { id: schedule.partId },
          data: {
            currentBookValue: schedule.bookValue,
            accumulatedDepreciation: schedule.accumulatedDepreciation,
            lastDepreciationDate: new Date(year, month - 1, 1),
          },
        }),
        
        // Create journal entry (if accounting integration enabled)
        this.prisma.journalEntry.create({
          data: {
            companyId,
            date: new Date(year, month - 1, 1),
            description: `Depreciation: ${schedule.part.name}`,
            debitAccount: 'Depreciation Expense',
            creditAccount: 'Accumulated Depreciation',
            amount: schedule.depreciationAmount,
            reference: `DEP-${schedule.partId}-${year}-${month}`,
          },
        }),
      ]);
    }
  }
  
  async getDepreciationReport(
    companyId: string,
    asOfDate: Date
  ): Promise<DepreciationReport> {
    const parts = await this.prisma.part.findMany({
      where: {
        companyId,
        isDepreciable: true,
      },
    });
    
    const results = await Promise.all(
      parts.map((part) => this.calculateDepreciation(part, asOfDate))
    );
    
    const totalAcquisitionCost = parts.reduce(
      (sum, p) => sum.add(p.acquisitionCost || 0),
      new Decimal(0)
    );
    
    const totalAccumulatedDepreciation = results.reduce(
      (sum, r) => sum.add(r.accumulatedDepreciation),
      new Decimal(0)
    );
    
    const totalBookValue = results.reduce(
      (sum, r) => sum.add(r.currentBookValue),
      new Decimal(0)
    );
    
    return {
      asOfDate,
      totalAcquisitionCost,
      totalAccumulatedDepreciation,
      totalBookValue,
      parts: parts.map((part, index) => ({
        partId: part.id,
        partName: part.name,
        acquisitionCost: part.acquisitionCost,
        currentBookValue: results[index].currentBookValue,
        accumulatedDepreciation: results[index].accumulatedDepreciation,
        method: part.depreciationMethod,
        remainingLifeMonths: results[index].remainingLifeMonths,
      })),
    };
  }
}
```

### API Endpoints

```typescript
// backend/src/routes/depreciation.ts

const router = Router();

// Get depreciation details for a part
router.get('/parts/:partId/depreciation', authenticate, depreciationController.getDetails);

// Update depreciation settings
router.put(
  '/parts/:partId/depreciation',
  authenticate,
  requireRole(['ADMIN']),
  validateRequest(updateDepreciationSchema),
  depreciationController.updateSettings
);

// Generate/update schedule
router.post(
  '/parts/:partId/depreciation/schedule',
  authenticate,
  requireRole(['ADMIN']),
  depreciationController.generateSchedule
);

// Post monthly depreciation (run via cron)
router.post(
  '/depreciation/post-monthly',
  authenticate,
  requireRole(['ADMIN']),
  validateRequest(postMonthlySchema),
  depreciationController.postMonthly
);

// Reports
router.get('/depreciation/report', authenticate, depreciationController.getReport);
router.get('/depreciation/report/export', authenticate, depreciationController.exportReport);

export default router;
```

### Frontend Components

```typescript
// frontend/src/components/assets/DepreciationSettings.tsx

export function DepreciationSettings({ partId }: { partId: string }) {
  const { t } = useTranslation();
  const { data: part } = useQuery({
    queryKey: ['part', partId],
    queryFn: () => api.parts.get(partId),
  });
  
  const updateMutation = useMutation({
    mutationFn: (data: DepreciationSettingsData) => 
      api.parts.updateDepreciationSettings(partId, data),
    onSuccess: () => {
      queryClient.invalidateQueries(['part', partId]);
      toast.success(t('depreciation.settingsUpdated'));
    },
  });
  
  const form = useForm<DepreciationSettingsData>({
    defaultValues: {
      isDepreciable: part?.isDepreciable || false,
      acquisitionDate: part?.acquisitionDate,
      acquisitionCost: part?.acquisitionCost?.toString(),
      salvageValue: part?.salvageValue?.toString() || '0',
      usefulLifeYears: part?.usefulLifeYears || 5,
      depreciationMethod: part?.depreciationMethod || 'STRAIGHT_LINE',
    },
  });
  
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('depreciation.title')}</CardTitle>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(updateMutation.mutate)} className="space-y-4">
            <FormField
              control={form.control}
              name="isDepreciable"
              render={({ field }) => (
                <FormItem className="flex items-center justify-between">
                  <FormLabel>{t('depreciation.enable')}</FormLabel>
                  <FormControl>
                    <Switch checked={field.value} onCheckedChange={field.onChange} />
                  </FormControl>
                </FormItem>
              )}
            />
            
            {form.watch('isDepreciable') && (
              <>
                <FormField
                  control={form.control}
                  name="depreciationMethod"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('depreciation.method')}</FormLabel>
                      <Select onValueChange={field.onChange} defaultValue={field.value}>
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="STRAIGHT_LINE">
                            {t('depreciation.methods.straightLine')}
                          </SelectItem>
                          <SelectItem value="DECLINING_BALANCE">
                            {t('depreciation.methods.decliningBalance')}
                          </SelectItem>
                          <SelectItem value="UNITS_OF_PRODUCTION">
                            {t('depreciation.methods.unitsOfProduction')}
                          </SelectItem>
                        </SelectContent>
                      </Select>
                    </FormItem>
                  )}
                />
                
                <div className="grid grid-cols-2 gap-4">
                  <FormField
                    control={form.control}
                    name="acquisitionDate"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('depreciation.acquisitionDate')}</FormLabel>
                        <FormControl>
                          <DatePicker date={field.value} onChange={field.onChange} />
                        </FormControl>
                      </FormItem>
                    )}
                  />
                  
                  <FormField
                    control={form.control}
                    name="acquisitionCost"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('depreciation.acquisitionCost')}</FormLabel>
                        <FormControl>
                          <Input type="number" step="0.01" {...field} />
                        </FormControl>
                      </FormItem>
                    )}
                  />
                </div>
                
                <div className="grid grid-cols-2 gap-4">
                  <FormField
                    control={form.control}
                    name="salvageValue"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('depreciation.salvageValue')}</FormLabel>
                        <FormControl>
                          <Input type="number" step="0.01" {...field} />
                        </FormControl>
                      </FormItem>
                    )}
                  />
                  
                  <FormField
                    control={form.control}
                    name="usefulLifeYears"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('depreciation.usefulLife')}</FormLabel>
                        <FormControl>
                          <Input type="number" {...field} />
                        </FormControl>
                        <FormDescription>{t('depreciation.years')}</FormDescription>
                      </FormItem>
                    )}
                  />
                </div>
              </>
            )}
            
            <Button type="submit" disabled={updateMutation.isPending}>
              {t('common.save')}
            </Button>
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}

// Depreciation preview component
export function DepreciationPreview({ partId }: { partId: string }) {
  const { t } = useTranslation();
  const { data: preview } = useQuery({
    queryKey: ['depreciationPreview', partId],
    queryFn: () => api.depreciation.getPreview(partId),
  });
  
  if (!preview) return null;
  
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('depreciation.preview')}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-3 gap-4 mb-6">
          <div>
            <p className="text-sm text-muted-foreground">{t('depreciation.currentBookValue')}</p>
            <p className="text-2xl font-bold">${preview.currentBookValue.toFixed(2)}</p>
          </div>
          <div>
            <p className="text-sm text-muted-foreground">{t('depreciation.accumulated')}</p>
            <p className="text-2xl font-bold">${preview.accumulatedDepreciation.toFixed(2)}</p>
          </div>
          <div>
            <p className="text-sm text-muted-foreground">{t('depreciation.remainingLife')}</p>
            <p className="text-2xl font-bold">{preview.remainingLifeMonths} {t('depreciation.months')}</p>
          </div>
        </div>
        
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('depreciation.period')}</TableHead>
              <TableHead>{t('depreciation.expense')}</TableHead>
              <TableHead>{t('depreciation.accumulated')}</TableHead>
              <TableHead>{t('depreciation.bookValue')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {preview.schedule.map((item) => (
              <TableRow key={`${item.year}-${item.period}`}>
                <TableCell>{item.year}-{String(item.period).padStart(2, '0')}</TableCell>
                <TableCell>${item.depreciationAmount.toFixed(2)}</TableCell>
                <TableCell>${item.accumulatedDepreciation.toFixed(2)}</TableCell>
                <TableCell>${item.bookValue.toFixed(2)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
```

### Implementation Notes

1. **Scheduled Jobs:**
   ```typescript
   // Cron job for monthly depreciation posting
   // Runs at 1st of every month at 2:00 AM
   cron.schedule('0 2 1 * *', async () => {
     const now = new Date();
     await depreciationService.postMonthlyDepreciation(
       now.getFullYear(),
       now.getMonth() + 1
     );
   });
   ```

2. **Accounting Integration:**
   - Optional journal entry creation
   - Export to accounting systems (QuickBooks, Xero)
   - GL account mapping

3. **Report Types:**
   - Monthly depreciation schedule
   - Asset register with current values
   - Tax depreciation schedule (different rules per country)
   - Asset disposal calculations

**Timeline:** 1 week  
**Dependencies:** None  
**Resource Assignment:** 1 Developer (Backend)

---

## Phase 3 Master Timeline

```mermaid
gantt
    title Phase 3 Implementation Timeline
    dateFormat  YYYY-MM-DD
    section Dashboard
    Widget Registry           :a1, 2026-04-15, 7d
    Grid Layout System        :a2, after a1, 5d
    Data Fetchers             :a3, after a2, 5d
    Real-time Updates         :a4, after a3, 3d
    
    section PO Module
    Database Schema           :b1, 2026-04-20, 3d
    Workflow Engine           :b2, after b1, 7d
    PDF Generation            :b3, after b2, 3d
    Email Integration         :b4, after b3, 3d
    
    section Integrations
    Zapier App                :c1, 2026-05-01, 7d
    WhatsApp API              :c2, 2026-05-08, 10d
    
    section PWA
    Service Worker            :d1, 2026-04-25, 7d
    IndexedDB Layer           :d2, after d1, 7d
    Sync Engine               :d3, after d2, 5d
    
    section Assets
    Depreciation Engine       :e1, 2026-05-15, 5d
```

### Resource Allocation

| Task | Frontend | Backend | QA | Duration |
|------|----------|---------|-----|----------|
| 3.1 Widget Dashboard | 2 | 1 | 1 | 3 weeks |
| 3.2 PO Module | 1 | 1.5 | 0.5 | 3 weeks |
| 3.3 Zapier | 0 | 1 | 0.5 | 2 weeks |
| 3.4 PWA | 1.5 | 0.5 | 1 | 3 weeks |
| 3.5 WhatsApp | 0.5 | 1 | 0.5 | 3 weeks |
| 3.6 Depreciation | 0.5 | 0.5 | 0.5 | 1 week |

**Total Phase 3 Duration:** 8 weeks  
**Team Size:** 3 developers, 1 DevOps, 1 QA

---

## Risk Assessment

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Meta WhatsApp approval delay | Medium | High | Start verification early; have fallback SMS |
| Zapier integration complexity | Low | Medium | Start with basic triggers only |
| PWA offline sync conflicts | Medium | High | Extensive testing; simple conflict resolution |
| Widget performance issues | Low | Medium | Virtualization; pagination; caching |
| PO workflow edge cases | Medium | Medium | Comprehensive test coverage |

---

## Quality Gates

Before proceeding to Phase 4, the following must be validated:

1. **Dashboard:**
   - [ ] All 8 widget types functional
   - [ ] Layout persistence working
   - [ ] Real-time updates < 2s latency
   - [ ] Mobile responsive

2. **PO Module:**
   - [ ] All workflow states tested
   - [ ] PDF generation < 3s
   - [ ] Email delivery confirmed
   - [ ] Auto-generation working

3. **Integrations:**
   - [ ] Zapier app published
   - [ ] WhatsApp templates approved
   - [ ] Webhook delivery confirmed

4. **PWA:**
   - [ ] Lighthouse score > 90
   - [ ] Offline functionality tested
   - [ ] Sync conflicts handled

5. **Depreciation:**
   - [ ] All 3 methods calculated correctly
   - [ ] Reports generated accurately
   - [ ] Journal entries created (if enabled)

---

*End of Phase 3 Blueprint*
