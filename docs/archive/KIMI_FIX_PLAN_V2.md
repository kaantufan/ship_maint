# KIMI K2.5 — Acil Fix Planı V2

**Tarih:** 2026-04-10  
**Durum:** BLOCKER — Build tamamen kırık, deploy imkansız  
**Öncelik:** Bu plan sırasıyla uygulanmalı, sıra atlanmamalı  

---

## DURUM ÖZETİ

Kimi K2.5'in Phase 3 çalışması sonucu:
- **59 TypeScript hatası**, 14 dosyada
- **10 dosya KESILMIŞ** (truncated) — dosya ortasında yazma durmuş, JSX/JSON yarım kalmış
- **7 Prisma model ve 1 enum EKSIK** — backend runtime crash garantili
- **PO route mount edilmemiş** — API erişilemez
- **WhatsApp webhook orphan** — hiçbir yerden çağrılmıyor
- Frontend **build yapılamıyor**

---

## BÖLÜM 0: KESILMIŞ DOSYALARI ONAR (BLOCKER)

**Problem:** 10 dosya Kimi tarafından yazılırken kesilmiş. Dosyaların sonları eksik — kapanmamış JSX tag'leri, yarım string'ler var.

**Kural:** Her dosya için, MEVCUT dosyanın sonuna EKSİK kısımları ekle. Dosyayı baştan yazma. Sadece kesilen yerden devam et.

### 0.1 — `frontend/src/App.tsx`
**Durum:** 192 satır → 152 satır (40 satır kayıp)  
**Kesim noktası:** Satır 152, `<Route path="devi` — yarım kesilmiş  
**Çözüm:** Satır 152'den itibaren şu şekilde tamamla:

```tsx
// Satır 152'yi sil ve yerine şunu koy (152'den dosya sonuna kadar):
                    <Route path="devices" element={<AnimatedPage><DeviceManagement /></AnimatedPage>} />
                    <Route path="reports" element={<AnimatedPage><Reports /></AnimatedPage>} />
                    <Route path="surveys" element={<AnimatedPage><Surveys /></AnimatedPage>} />
                    <Route path="surveys/new" element={<AnimatedPage><SurveyCreate /></AnimatedPage>} />
                    <Route path="surveys/:id" element={<AnimatedPage><SurveyDetail /></AnimatedPage>} />
                    <Route path="surveys/:id/edit" element={<AnimatedPage><SurveyCreate /></AnimatedPage>} />
                    <Route path="compliance" element={<AnimatedPage><Compliance /></AnimatedPage>} />
                    <Route path="compliance/:id" element={<AnimatedPage><ComplianceDetail /></AnimatedPage>} />
                    <Route path="pricing" element={<AnimatedPage><Pricing /></AnimatedPage>} />
                    {/* Phase 3: Purchase Orders */}
                    <Route path="purchase-orders" element={<AnimatedPage><PurchaseOrders /></AnimatedPage>} />
                    <Route path="purchase-orders/new" element={<AnimatedPage><PurchaseOrderCreate /></AnimatedPage>} />
                    <Route path="purchase-orders/:id" element={<AnimatedPage><PurchaseOrderDetail /></AnimatedPage>} />
                </Route>

                {/* Admin routes */}
                <Route path="/admin/login" element={<AnimatedPage><AdminLogin /></AnimatedPage>} />
                <Route path="/admin" element={<AdminLayout />}>
                    <Route index element={<UltraPremiumDashboard />} />
                    <Route path="analytics" element={<UltraPremiumDashboard />} />
                    <Route path="tenants" element={<TenantList />} />
                    <Route path="tenants/new" element={<TenantCreate />} />
                    <Route path="tenants/:id" element={<TenantDetail />} />
                </Route>

                {/* 404 catch-all — must be last */}
                <Route path="*" element={<AnimatedPage><NotFound /></AnimatedPage>} />
            </Routes>
        </Suspense>
    );
}

function App() {
    useEffect(() => {
        useNetworkStore.getState().initialize();
    }, []);

    return (
        <ErrorBoundary>
            <BrowserRouter>
                <AnimatedRoutes />
            </BrowserRouter>
        </ErrorBoundary>
    );
}

export default App;
```

**NOT:** PurchaseOrders, PurchaseOrderCreate, PurchaseOrderDetail lazy import'ları zaten dosyanın üstünde var (satır 45-47). Sadece Route satırları eklendi.

---

### 0.2 — `frontend/src/components/Layout.tsx`
**Durum:** 578 satır → 540 satır (38 satır kayıp)  
**Kesim noktası:** Satır 540 civarı, logout button'u kapanmamış  
**Çözüm:** Satır 540'tan itibaren tamamla:

```tsx
                                                    {t.logOut}
                                                </button>
                                            </div>
                                        </motion.div>
                                    )}
                                </AnimatePresence>
                            </div>
                        </div>
                    </div>
                </header>

                {/* Page content */}
                <main className="p-4 lg:p-6 xl:p-8 pb-24 lg:pb-8">
                    <Outlet />
                </main>
            </div>

            {/* ===== PWA: Bottom Navigation (mobile only) ===== */}
            <BottomNav />

            {/* ===== PWA: Update + Install Prompts ===== */}
            <UpdatePrompt />
            <InstallPrompt />

            {/* ===== AI Chat Launcher ===== */}
            <ChatLauncher />

            {/* ===== Feedback Widget ===== */}
            <FeedbackWidget />

            {/* ===== Onboarding Tour (first-time users only) ===== */}
            <OnboardingTour />

            {/* ===== Command Palette ===== */}
            <CommandPalette />
        </div>
    );
}
```

---

### 0.3 — `frontend/src/components/OfflineBanner.tsx`
**Durum:** 100 satır → 98 satır (2 satır kayıp)  
**Kesim noktası:** Satır 98, string yarım  
**Çözüm:** Son 2 satırı düzelt — orijinal bitiş:

```tsx
            )}
        </AnimatePresence>
    );
}
```

---

### 0.4 — `frontend/src/components/SectorPicker.tsx`
**Durum:** 187 satır → 153 satır (34 satır kayıp)  
**Kesim noktası:** Satır 153, `<p className="text-n-cr` — yarım  
**Çözüm:** Error handling bloğundan sonra kalan kısmı tamamla:

```tsx
        <p className="text-n-crit text-sm">Failed to load sectors. Please try again.</p>
      </div>
    );
  }

  // API returns objects { code, name, description, ... } — normalize to string codes
  const rawData = data?.data;
  const sectorCodes: string[] = Array.isArray(rawData)
    ? rawData.map((s: SectorFromAPI | string) => (typeof s === 'string' ? s : s.code))
    : Object.keys(SECTOR_META);

  // Build a lookup for API-provided descriptions
  const apiDescriptions: Record<string, string> = {};
  if (Array.isArray(rawData)) {
    rawData.forEach((s: SectorFromAPI | string) => {
      if (typeof s !== 'string' && s.code && s.description) {
        apiDescriptions[s.code] = s.description;
      }
    });
  }

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
      {sectorCodes.map((sector) => (
        <SectorCard
          key={sector}
          sector={sector}
          isSelected={selectedSector === sector}
          onSelect={onSelect}
          apiDescription={apiDescriptions[sector]}
        />
      ))}
    </div>
  );
}
```

---

### 0.5 — `frontend/src/pages/Dashboard.tsx`
**Durum:** 416 satır → 410 satır (6 satır kayıp)  
**Kesim noktası:** Satır 410, `{t('nav.inv` — yarım  
**Çözüm:** Son kısmı tamamla:

```tsx
                    {t('nav.inventory')}
                </Button>
            </div>
        </div>
    );
}
```

---

### 0.6 — `frontend/src/pages/FacilitySetup.tsx`
**Durum:** 377 satır → 331 satır (46 satır kayıp)  
**Kesim noktası:** Satır 331 civarı, SectorPresetPreview sonrası  
**Çözüm:** Kesilmiş kısımdan sonra navigation buttons'ı ekle:

```tsx
          )}
        </AnimatePresence>
      </div>

      {/* Navigation Buttons */}
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={step === 0 ? () => navigate(-1) : goBack}
          className="btn-outline inline-flex items-center gap-2"
        >
          <ArrowLeft size={16} />
          {step === 0 ? t('facilitySetup.cancel') : t('facilitySetup.back')}
        </button>

        {step < STEPS.length - 1 ? (
          <button
            type="button"
            onClick={step === 1 ? handleDetailsNext : goNext}
            disabled={!canProceedFromStep(step)}
            className={cn(
              'btn-accent inline-flex items-center gap-2',
              !canProceedFromStep(step) && 'opacity-50 cursor-not-allowed'
            )}
          >
            {t('facilitySetup.next')}
            <ArrowRight size={16} />
          </button>
        ) : (
          <button
            type="button"
            onClick={handleCreate}
            disabled={createMutation.isPending}
            className="btn-accent inline-flex items-center gap-2"
          >
            {createMutation.isPending ? (
              <Loader2 size={16} className="animate-spin" />
            ) : (
              <Check size={16} />
            )}
            {t('facilitySetup.createFacility')}
          </button>
        )}
      </div>
    </div>
  );
}
```

---

### 0.7 — `frontend/src/pages/WorkOrderDetail.tsx`
**Durum:** 717 satır → 604 satır (**113 satır kayıp** — en büyük kayıp)  
**Kesim noktası:** Satır 604, `className="text-xs text-n-crit...` yarım  
**Çözüm:** waitReason bloğundan sonra tüm kalan kısmı ekle:

```tsx
                                            >Clear</button>
                                        </div>
                                    )}
                                </div>
                            ) : (
                                <div>
                                    {canEdit && (
                                        <button onClick={openWaitReasonEdit} className="btn-secondary btn-sm w-full">
                                            Set Waiting Reason
                                        </button>
                                    )}
                                    {!canEdit && (
                                        <p className="text-xs text-n-muted text-center">No waiting reason set</p>
                                    )}
                                </div>
                            )}
                        </div>
                    )}

                    {/* Linked maintenance record */}
                    {workOrder.maintenanceRecord && (
                        <div className="bg-n-panel rounded-lg border border-n-border p-5 shadow-panel">
                            <h3 className="text-sm font-semibold text-n-text mb-2">Maintenance Record</h3>
                            <p className="text-sm text-n-muted">
                                Date: {formatDate(workOrder.maintenanceRecord.performedDate)}
                            </p>
                            <p className="text-sm">
                                <StatusBadge status={workOrder.maintenanceRecord.status} size="sm" className="mt-1" />
                            </p>
                        </div>
                    )}
                </div>
            </div>

            {/* Complete Modal */}
            {showCompleteModal && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
                    <motion.div
                        initial={{ opacity: 0, scale: 0.95 }}
                        animate={{ opacity: 1, scale: 1 }}
                        className="bg-n-panel rounded-lg border border-n-border shadow-elevated max-w-lg w-full p-6"
                    >
                        <h3 className="text-lg font-semibold text-n-text mb-4">Complete Work Order</h3>
                        <div className="space-y-4">
                            <div>
                                <label className="label">Work Description</label>
                                <textarea
                                    value={completionForm.workDescription}
                                    onChange={(e) => setCompletionForm({ ...completionForm, workDescription: e.target.value })}
                                    className="input w-full"
                                    rows={3}
                                    placeholder={workOrder.title}
                                />
                            </div>
                            <div>
                                <label className="label">Actual Duration (hours)</label>
                                <input
                                    type="number"
                                    step="0.5"
                                    min="0"
                                    value={completionForm.actualHours}
                                    onChange={(e) => setCompletionForm({ ...completionForm, actualHours: e.target.value })}
                                    className="input w-full"
                                />
                            </div>
                            <div>
                                <label className="label">Notes</label>
                                <textarea
                                    value={completionForm.notes}
                                    onChange={(e) => setCompletionForm({ ...completionForm, notes: e.target.value })}
                                    className="input w-full"
                                    rows={2}
                                />
                            </div>
                        </div>
                        <div className="flex justify-end gap-3 mt-6 pt-4 border-t border-n-border">
                            <button onClick={() => setShowCompleteModal(false)} className="btn-secondary">Cancel</button>
                            <button onClick={handleComplete} disabled={submitting} className="btn-success">
                                {submitting ? 'Completing...' : 'Complete'}
                            </button>
                        </div>
                    </motion.div>
                </div>
            )}

            {/* Delete Confirm */}
            <ConfirmDialog
                isOpen={showDeleteConfirm}
                onClose={() => setShowDeleteConfirm(false)}
                onConfirm={handleDelete}
                title="Delete Work Order"
                message={`Are you sure you want to delete work order "${workOrder.workOrderNumber} - ${workOrder.title}"?`}
                confirmText="Delete"
                isDestructive
            />
        </div>
    );
}

function DetailRow({ icon, label, value, valueClass }: {
    icon: React.ReactNode;
    label: string;
    value: string;
    valueClass?: string;
}) {
    return (
        <div className="flex items-center gap-2">
            <span className="text-n-muted flex-shrink-0">{icon}</span>
            <span className="text-xs text-n-muted min-w-[70px]">{label}</span>
            <span className={`text-sm text-n-text-sub ${valueClass || ''}`}>{value}</span>
        </div>
    );
}
```

---

### 0.8 — `frontend/src/services/api/workOrders.ts`
**Durum:** 87 satır → 69 satır (18 satır kayıp)  
**Kesim noktası:** `getTechnicianSuggestions` sonrası, Comments bölümü kayıp  
**Çözüm:** Dosyanın sonuna ekle:

```typescript
    // Comments
    getComments: async (workOrderId: string, params?: { limit?: number; offset?: number }) => {
        const { data } = await api.get(`/work-orders/${workOrderId}/comments`, { params });
        return data;
    },
    addComment: async (workOrderId: string, content: string, attachments?: Array<{ url: string; type: string; name: string }>) => {
        const { data } = await api.post(`/work-orders/${workOrderId}/comments`, { content, attachments });
        return data;
    },
    updateComment: async (workOrderId: string, commentId: string, content: string, attachments?: Array<{ url: string; type: string; name: string }>) => {
        const { data } = await api.put(`/work-orders/${workOrderId}/comments/${commentId}`, { content, attachments });
        return data;
    },
    deleteComment: async (workOrderId: string, commentId: string) => {
        const { data } = await api.delete(`/work-orders/${workOrderId}/comments/${commentId}`);
        return data;
    }
};
```

---

### 0.9 — `frontend/src/services/queryKeys.ts`
**Durum:** 148 satır → 119 satır (29 satır kayıp)  
**Kesim noktası:** API Keys bölümünden sonra kalan keys eksik  
**Çözüm:** Dosyanın sonuna ekle:

```typescript
    integrations: {
        apiKeys: () => ['api-keys'] as const,
        webhooks: () => ['webhooks'] as const,
    },

    // Certificates
    certificates: {
        all: (params?: Record<string, any>) => ['certificates', params] as const,
        detail: (id: string) => ['certificate', id] as const,
        stats: (facilityId?: string) => ['certificate-stats', facilityId] as const,
    },

    // Surveys
    surveys: {
        all: (params?: Record<string, any>) => ['surveys', params] as const,
        detail: (id: string) => ['survey', id] as const,
        stats: (facilityId?: string) => ['survey-stats', facilityId] as const,
        upcoming: (facilityId?: string) => ['survey-upcoming', facilityId] as const,
    },

    // Compliance
    compliance: {
        frameworks: (facilityId?: string) => ['compliance-frameworks', facilityId] as const,
        frameworkSections: (id: string, facilityId?: string) => ['compliance-sections', id, facilityId] as const,
        sectionChecks: (sectionId: string, facilityId: string) => ['compliance-checks', sectionId, facilityId] as const,
        facilityOverview: (facilityId: string) => ['compliance-overview', facilityId] as const,
        frameworkStats: (id: string, facilityId: string) => ['compliance-stats', id, facilityId] as const,
    },

    // Purchase Orders (Phase 3 NEW)
    purchaseOrders: {
        all: (params?: Record<string, any>) => ['purchase-orders', params] as const,
        detail: (id: string) => ['purchase-order', id] as const,
    },
};
```

---

### 0.10 — `frontend/src/store/authStore.ts`
**Durum:** 188 satır → 182 satır (6 satır kayıp)  
**Kesim noktası:** `canManageRank` fonksiyonu yarım  
**Çözüm:** Son fonksiyonu tamamla:

```typescript
export const canManageRank = (user: User | null, targetLevel: number): boolean => {
    if (!user) return false;
    if (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN') return true;
    if (!user.rank) return false;
    return targetLevel > user.rank.level
        && user.rank.maxManageableLevel !== null
        && user.rank.maxManageableLevel !== undefined
        && targetLevel <= user.rank.maxManageableLevel;
};
```

---

### 0.11 — `frontend/src/components/dashboard/types.ts`
**Durum:** 53 satırda bitiyor, `DashboardLayout` interface tamamlanmamış  
**Kesim noktası:** `isDefault: boolean;` satırında kalmış  
**Çözüm:** Interface'i tamamla:

```typescript
  widgets: GridItem[];
  createdAt: string;
  updatedAt: string;
}
```

---

### 0.12 — `frontend/src/i18n/locales/en.json`
**Durum:** 645 satır → 486 satır (159 satır kayıp). Geçersiz JSON — satır 487'de kesilmiş string.  
**Çözüm:** JSON dosyasını düzelt. Satır 487'deki yarım string'i tamamla ve eksik anahtarları ekle. Dosya sonunda düzgün `}` kapanışları olmalı.

**KRİTİK:** `python3 -c "import json; json.load(open('frontend/src/i18n/locales/en.json'))"` komutuyla JSON validasyonu yap. VALID olana kadar düzeltmeye devam et.

---

### 0.13 — `frontend/src/i18n/locales/tr.json`  
**Durum:** 762 satır → 633 satır (129 satır kayıp). Geçersiz JSON — satır 634'te kesilmiş string.  
**Çözüm:** Aynı şekilde düzelt ve valide et.

**KRİTİK:** Phase 3 yeni key'leri (`purchaseOrders.*`, `offline.*`, `dashboard.widgets.*`, `assets.depreciation.*`) HER İKİ dosyaya da eklenmeli.

---

## BÖLÜM 0 DOĞRULAMA

Bölüm 0 tamamlandıktan sonra şu komutları çalıştır:

```bash
cd frontend && npx tsc --noEmit
# 0 error olmalı

python3 -c "import json; json.load(open('src/i18n/locales/en.json')); print('en.json OK')"
python3 -c "import json; json.load(open('src/i18n/locales/tr.json')); print('tr.json OK')"
# Her ikisi de OK olmalı
```

**0 error olana kadar BÖLÜM 1'e geçme.**

---

## BÖLÜM 1: PRİSMA SCHEMA — EKSİK MODELLER (BLOCKER)

**Dosya:** `backend/prisma/schema.prisma`

Schema'nın sonuna (DeviceSession model'inden sonra, "V6: REPORT STORAGE" yorumundan sonra) şu modelleri ekle:

### 1.1 — Enum: PurchaseOrderStatus

```prisma
enum PurchaseOrderStatus {
  DRAFT
  PENDING_APPROVAL
  APPROVED
  SENT
  PARTIALLY_RECEIVED
  RECEIVED
  CANCELLED
  REJECTED
}
```

### 1.2 — Model: PurchaseOrder

```prisma
model PurchaseOrder {
  id               String              @id @default(uuid())
  poNumber         String
  companyId        String
  company          Company             @relation(fields: [companyId], references: [id], onDelete: Cascade)
  facilityId       String
  facility         Facility            @relation(fields: [facilityId], references: [id], onDelete: Cascade)
  supplierId       String?
  supplier         Supplier?           @relation(fields: [supplierId], references: [id], onDelete: SetNull)
  vendorName       String
  vendorEmail      String?
  vendorPhone      String?
  status           PurchaseOrderStatus @default(DRAFT)
  notes            String?
  expectedDate     DateTime?
  totalAmount      Float               @default(0)
  currency         String              @default("USD")
  createdById      String
  createdBy        User                @relation("POCreatedBy", fields: [createdById], references: [id])
  approvedById     String?
  approvedBy       User?               @relation("POApprovedBy", fields: [approvedById], references: [id])
  approvedAt       DateTime?
  receivedAt       DateTime?
  items            PurchaseOrderItem[]
  createdAt        DateTime            @default(now())
  updatedAt        DateTime            @updatedAt

  @@index([companyId])
  @@index([facilityId])
  @@index([supplierId])
  @@index([status])
  @@map("purchase_orders")
}
```

### 1.3 — Model: PurchaseOrderItem

```prisma
model PurchaseOrderItem {
  id              String        @id @default(uuid())
  purchaseOrderId String
  purchaseOrder   PurchaseOrder @relation(fields: [purchaseOrderId], references: [id], onDelete: Cascade)
  partId          String?
  part            Part?         @relation(fields: [partId], references: [id], onDelete: SetNull)
  description     String
  quantity        Int
  unitPrice       Float
  totalPrice      Float
  receivedQty     Int           @default(0)
  createdAt       DateTime      @default(now())
  updatedAt       DateTime      @updatedAt

  @@index([purchaseOrderId])
  @@map("purchase_order_items")
}
```

### 1.4 — Model: DashboardLayout

```prisma
model DashboardLayout {
  id         String   @id @default(uuid())
  userId     String
  user       User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  companyId  String
  company    Company  @relation(fields: [companyId], references: [id], onDelete: Cascade)
  facilityId String
  facility   Facility @relation(fields: [facilityId], references: [id], onDelete: Cascade)
  name       String   @default("Default")
  isDefault  Boolean  @default(true)
  widgets    Json     @default("[]")
  createdAt  DateTime @default(now())
  updatedAt  DateTime @updatedAt

  @@unique([userId, facilityId, name])
  @@index([companyId])
  @@map("dashboard_layouts")
}
```

### 1.5 — Model: SensorReading

```prisma
model SensorReading {
  id         String   @id @default(uuid())
  partId     String
  part       Part     @relation(fields: [partId], references: [id], onDelete: Cascade)
  facilityId String
  facility   Facility @relation(fields: [facilityId], references: [id], onDelete: Cascade)
  companyId  String
  company    Company  @relation(fields: [companyId], references: [id], onDelete: Cascade)
  sensorType SensorType
  value      Float
  unit       String
  source     DataSource @default(MANUAL)
  recordedAt DateTime
  createdAt  DateTime   @default(now())

  @@index([partId, sensorType, recordedAt])
  @@index([facilityId])
  @@index([companyId])
  @@map("sensor_readings")
}
```

### 1.6 — Model: SensorThreshold

```prisma
model SensorThreshold {
  id         String     @id @default(uuid())
  partId     String
  part       Part       @relation(fields: [partId], references: [id], onDelete: Cascade)
  facilityId String
  facility   Facility   @relation(fields: [facilityId], references: [id], onDelete: Cascade)
  companyId  String
  company    Company    @relation(fields: [companyId], references: [id], onDelete: Cascade)
  sensorType SensorType
  minWarning Float?
  maxWarning Float?
  minCritical Float?
  maxCritical Float?
  isActive   Boolean    @default(true)
  createdAt  DateTime   @default(now())
  updatedAt  DateTime   @updatedAt

  @@unique([partId, sensorType])
  @@index([facilityId])
  @@map("sensor_thresholds")
}
```

### 1.7 — Model: PredictionResult

```prisma
model PredictionResult {
  id             String         @id @default(uuid())
  partId         String
  part           Part           @relation(fields: [partId], references: [id], onDelete: Cascade)
  facilityId     String
  facility       Facility       @relation(fields: [facilityId], references: [id], onDelete: Cascade)
  companyId      String
  company        Company        @relation(fields: [companyId], references: [id], onDelete: Cascade)
  predictionType PredictionType
  predictedDate  DateTime?
  confidence     Float
  riskScore      Float?
  details        Json?
  modelVersion   String?
  createdAt      DateTime       @default(now())

  @@index([partId, predictionType])
  @@index([facilityId])
  @@index([companyId])
  @@map("prediction_results")
}
```

### 1.8 — Model: TimeEntry

```prisma
model TimeEntry {
  id          String    @id @default(uuid())
  workOrderId String
  workOrder   WorkOrder @relation(fields: [workOrderId], references: [id], onDelete: Cascade)
  userId      String
  user        User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  companyId   String
  company     Company   @relation(fields: [companyId], references: [id], onDelete: Cascade)
  startTime   DateTime
  endTime     DateTime?
  duration    Int?
  description String?
  createdAt   DateTime  @default(now())
  updatedAt   DateTime  @updatedAt

  @@index([workOrderId])
  @@index([userId])
  @@index([companyId])
  @@map("time_entries")
}
```

### 1.9 — REVERSE RELATION FIELDS

Mevcut modellere şu relation alanlarını ekle:

**Company modeline ekle:**
```prisma
  purchaseOrders   PurchaseOrder[]
  dashboardLayouts DashboardLayout[]
  sensorReadings   SensorReading[]
  sensorThresholds SensorThreshold[]
  predictionResults PredictionResult[]
  timeEntries      TimeEntry[]
```

**Facility modeline ekle:**
```prisma
  purchaseOrders   PurchaseOrder[]
  dashboardLayouts DashboardLayout[]
  predictionResults PredictionResult[]
  timeEntries      TimeEntry[]    // Eğer zaten yoksa
```
**NOT:** `sensorReadings` ve `sensorThresholds` zaten Facility'de var (satır 567-568).

**User modeline ekle:**
```prisma
  purchaseOrdersCreated  PurchaseOrder[] @relation("POCreatedBy")
  purchaseOrdersApproved PurchaseOrder[] @relation("POApprovedBy")
  dashboardLayouts       DashboardLayout[]
  timeEntries            TimeEntry[]
```

**Part modeline ekle:**
```prisma
  purchaseOrderItems PurchaseOrderItem[]
  predictionResults  PredictionResult[]
```
**NOT:** `sensorReadings` ve `sensorThresholds` zaten Part'ta var (satır 315-316).

**Supplier modeline ekle:**
```prisma
  purchaseOrders PurchaseOrder[]
```

**WorkOrder modeline ekle:**
```prisma
  timeEntries TimeEntry[]
```

### BÖLÜM 1 DOĞRULAMA

```bash
cd backend && npx prisma validate
# "The schema is valid." olmalı

npx prisma generate
# Başarılı olmalı
```

---

## BÖLÜM 2: PO ROUTE MOUNT (BLOCKER)

**Dosya:** `backend/src/routes/index.ts`

`purchaseOrderRoutes` satır 50'de import edilmiş ama hiçbir yerde mount edilmemiş.

**Çözüm:** Satır 176 civarında (feedbackRoutes sonrası) şunu ekle:

```typescript
v1.use('/purchase-orders', purchaseOrderRoutes);
```

---

## BÖLÜM 3: WHATSAPP WEBHOOK FIX (CRITICAL)

**Problem:** `backend/src/routes/webhooks/whatsapp.ts` oluşturulmuş ama:
1. `webhooks/index.ts` yok — dosya orphan
2. WhatsApp handler sadece log basıyor, gerçek iş mantığı yok
3. Tenant isolation yok, auth yok

**Çözüm:**

### 3.1 — `backend/src/routes/webhooks/index.ts` oluştur:

```typescript
import { Router } from 'express';
import whatsappRouter from './whatsapp';

const router = Router();

router.use('/whatsapp', whatsappRouter);

export default router;
```

### 3.2 — Route registrasyonunu güncelle

`backend/src/routes/index.ts`'de mevcut webhook import'unu değiştir:

```typescript
// ESKI:
import webhookRoutes from './webhooks';

// YENİ — iki ayrı import:
import webhookRoutes from './webhooks'; // Bu zaten webhooks.ts'i import eder (subscription CRUD)
import whatsappWebhookRoutes from './webhooks/index'; // WhatsApp handler
```

Ve mount satırlarını ekle:

```typescript
v1.use('/webhooks', webhookRoutes); // Mevcut — subscription CRUD
v1.use('/integrations', whatsappWebhookRoutes); // WhatsApp: /api/v1/integrations/whatsapp
```

### 3.3 — WhatsApp handler'a gerçek iş mantığı ekle

`backend/src/routes/webhooks/whatsapp.ts` dosyasını güncelle:
- Tenant resolution ekle (WhatsApp number → company mapping)
- Work order accept/reject mantığı ekle
- Rate limiting ekle
- Signature verification ekle (X-Hub-Signature-256 header)

---

## BÖLÜM 4: DEPRECIATION MOCK DATA FIX

**Dosya:** `backend/src/services/depreciationService.ts`

**Problem:** `getDepreciationSchedule()` fonksiyonu (satır 71-94) **mock data** dönüyor. Yorum bile var: `"Return mock data since asset model doesn't have depreciation fields yet"`

**Çözüm:** Part model'ine depreciation alanları eklenmeli VEYA ayrı bir `AssetDepreciation` Prisma model'i oluşturulmalı. Sonra `getDepreciationSchedule` fonksiyonu gerçek hesaplama yapmalı.

Part model'ine eklenecek alanlar:
```prisma
  purchasePrice      Float?
  salvageValue       Float?
  usefulLifeYears    Int?
  depreciationMethod String?  // "LINEAR" | "DECLINING_BALANCE"
  purchasedAt        DateTime?
```

Sonra servis gerçek veri ile çalışacak şekilde güncellenmeli.

---

## BÖLÜM 5: DASHBOARD — types.ts TAMAMLA

**Dosya:** `frontend/src/components/dashboard/types.ts`

Bu dosya Phase 3'te yeni oluşturulmuş ama yarım. `DashboardLayout` interface'i tamamlanmalı (Bölüm 0.11'de belirtildi).

Ek olarak: `WidgetGrid.tsx`'de `react-grid-layout` kullanılmıyor, CSS Grid ile çalışıyor. Bu kabul edilebilir ANCAK audit raporunda "react-grid-layout v2.2.3 kullanılıyor" demek yanlış.

---

## UYGULAMA SIRASI

```
1. BÖLÜM 0 — Kesilmiş dosyaları onar (öncelik: en yüksek)
   └─ Doğrulama: npx tsc --noEmit → 0 error
   
2. BÖLÜM 1 — Prisma modelleri ekle
   └─ Doğrulama: npx prisma validate → valid
   
3. BÖLÜM 2 — PO route mount et
   └─ Doğrulama: npx tsc --noEmit → 0 error (backend)
   
4. BÖLÜM 3 — WhatsApp webhook düzelt
   └─ Doğrulama: Route erişilebilir
   
5. BÖLÜM 4 — Depreciation mock data düzelt
   └─ Doğrulama: Gerçek hesaplama çalışıyor
   
6. BÖLÜM 5 — Dashboard types tamamla
   └─ Doğrulama: build başarılı
```

---

## FINAL DOĞRULAMA KOMUTLARI

```bash
# 1. Frontend type check
cd frontend && npx tsc --noEmit
# Beklenen: 0 error

# 2. Frontend build
cd frontend && npm run build
# Beklenen: build success

# 3. Backend type check
cd backend && npx tsc --noEmit
# Beklenen: 0 error

# 4. Prisma validate
cd backend && npx prisma validate
# Beklenen: valid

# 5. JSON validation
python3 -c "import json; json.load(open('frontend/src/i18n/locales/en.json')); print('OK')"
python3 -c "import json; json.load(open('frontend/src/i18n/locales/tr.json')); print('OK')"
# Beklenen: OK
```

**HEPSİ PASS OLANA KADAR "TAMAMLANDI" DEME.**

---

**Oluşturma Tarihi:** 2026-04-10  
**Oluşturan:** Claude (Planning Brain)  
**Hedef:** Kimi K2.5 — KiloCode Extension
