# V6 Phase 4: Core Features Enhancement

## Phase Objective
Enhance **Checklist Builder, SLA, Running Hours, BOM, Work Orders** with advanced functionality. All features respect facility-level feature gating (enabled/disabled per sector).

---

## Tasks

### Task 1: Checklist Builder with Drag-Drop Reorder
**Files:** `frontend/src/components/ChecklistBuilder.tsx`, `backend/src/services/checklistService.ts`

Features:
- Create/edit checklist templates (name, description, facility scoped)
- Drag-drop field reordering using @dnd-kit
- Field types (with validation):
  - Text (short answer, 1-500 chars)
  - Number (integer or decimal, optional min/max)
  - Photo (required, max 5MB, 1+ photos)
  - Signature (required, PNG/JPG capture)
  - Yes/No (boolean)
  - Dropdown (predefined options, required/optional)
- Field properties: label, required/optional, help text
- Preview mode (see template as technician will see)
- Template cloning (duplicate existing + modify)
- Assign template to equipment type (e.g., "Vessel Inspection" → Vessel asset)
- When creating WO for asset with template → auto-populate checklist

Database changes:
- `ChecklistTemplate`: id, facilityId, name, description, fields (JSON), createdAt
- `ChecklistField`: id, templateId, type, label, required, metadata (JSON)
- `ChecklistResponse`: id, workOrderId, fieldId, value (JSON), completedBy, completedAt

**API endpoints:**
- POST `/facilities/{fId}/checklists` — Create template
- PUT `/checklists/{cId}` — Update template
- GET `/checklists/{cId}` — Retrieve template
- GET `/facilities/{fId}/checklists` — List all templates
- POST `/work-orders/{woId}/checklist/submit` — Submit completed checklist

**Verify:** Drag-drop works, all field types render, checklist submission saves to DB.

---

### Task 2: SLA System with Auto-Escalation
**Files:** `backend/src/services/slaService.ts`, `backend/src/jobs/slaMonitor.ts`, `backend/src/routes/sla.ts`

Features:
- SLA configuration (per facility):
  - Response time target (e.g., 2 hours)
  - Resolution time target (e.g., 24 hours)
  - Escalation levels: 75%, 100%, 150% of targets
- Work Order SLA tracking:
  - Created At → calculates response/resolution deadlines
  - Escalation workflow: creates alert, notifies manager, auto-assigns to higher-priority queue
- BullMQ cron job (every 5 minutes):
  - Check all open WOs in facility
  - If 75% time elapsed → escalation level 1 (alert + notify)
  - If 100% time elapsed → escalation level 2 (flag as overdue, notify manager)
  - If 150% time elapsed → escalation level 3 (escalate to admin)
- Frontend SLA card (dashboard):
  - Shows facility's SLA targets
  - Shows % of WOs meeting SLA (overall, per technician)
  - Shows overdue WOs (red highlighting)
- Audit: Track escalation events (log each time SLA changes)

Database:
- `SLA`: id, facilityId, responseTime, resolutionTime, createdAt
- `WorkOrderSLA`: id, workOrderId, createdAt, responseDeadline, resolutionDeadline, escalationLevel, escalatedAt

**Verify:** Create SLA config → create WO → check deadlines → run cron job → verify escalation triggers.

---

### Task 3: Running Hours/Counter with PM Triggers
**Files:** `backend/src/services/runningHoursService.ts`, `frontend/src/components/CounterInput.tsx`, `backend/src/jobs/pmTrigger.ts`

Features:
- Counter/meter input form:
  - Equipment/asset selection (dropdown)
  - Current reading (number, can't decrease from last reading)
  - Unit (Hours, Kilometers, Cycles, Custom)
  - Timestamp (auto-set to now)
  - Notes (optional)
  - Submit → saves reading, triggers PM check
- PM threshold configuration (per asset, per facility):
  - Equipment: "Vessel Engine"
  - Maintenance type: "Engine Oil Change"
  - Trigger at: 5000 hours
- Auto-create WO when threshold reached:
  - Checks last reading vs. threshold
  - If current >= threshold → creates WO with type = "PM"
  - WO title: auto-generated ("Engine Oil Change - Vessel Engine")
  - WO assigned to: facility's default PM manager (if set)
- Frontend: CounterInput component (large, touch-friendly, 44px buttons)
- Audit: Log all counter readings (for historical trending)

Database:
- `AssetCounter`: id, assetId, unit, currentReading, lastReadingAt, createdAt
- `CounterReading`: id, assetCounterId, reading, recordedAt, recordedBy
- `PMThreshold`: id, assetId, facilityId, maintenanceType, triggerValue, enabled
- `PMTriggerLog`: id, thresholdId, reading, woCreated, createdAt

**Verify:** Submit reading → threshold check works → WO auto-created with correct title.

---

### Task 4: BOM (Bill of Materials) Management
**Files:** `backend/src/services/bomService.ts`, `frontend/src/pages/BOM.tsx`

Features:
- BOM template per equipment type (facility-scoped):
  - Equipment: "Vessel Engine"
  - Parts list: [{ partNumber, name, quantity, supplier, unitPrice }, ...]
- Link inventory items to BOM:
  - Inventory item → part number
  - Track available quantity (auto-deduct on WO completion)
- WO completion workflow:
  - Show BOM for equipment's maintenance type
  - Display parts used (checkboxes or dropdown quantities)
  - On submit → deduct from inventory automatically
  - Track cost (quantity × unitPrice)
- BOM history (audit trail):
  - What parts were used on which WO
  - Who deducted them
  - When
- Low stock alert:
  - If inventory < min threshold → alert manager
  - Trigger email notification

Database:
- `BOM`: id, facilityId, equipmentType, createdAt
- `BOMItem`: id, bomId, partNumber, partName, quantity, supplier, unitPrice
- `Inventory`: id, facilityId, partNumber, quantityOnHand, minThreshold, lastUpdated
- `BOMUsage`: id, workOrderId, bomItemId, quantityUsed, deductedAt, deductedBy

**Verify:** Create BOM → link to WO → complete WO with parts → inventory deducted.

---

### Task 5: Work Order Enhancements
**Files:** `backend/src/services/workOrderService.ts`, `frontend/src/pages/WorkOrderDetail.tsx`

**Wait Reason Tracking:**
- Add field to WO: `waitReason` (enum: WAITING_PART, WAITING_APPROVAL, WAITING_CUSTOMER, WAITING_SCHEDULE, OTHER)
- When status = WAITING: require user to select reason
- Audit log: log every status change + reason
- Report: track time spent waiting (for process improvement)

**Approval Flow:**
- Technicians can create WOs (if feature enabled + role allows)
- MANAGER role can approve WO before scheduling
- WO status: DRAFT (pending approval) → APPROVED → OPEN → IN_PROGRESS → CLOSED
- Approval notification: email to manager
- Reject flow: manager can reject + send back to technician with comment

**Cost Tracking:**
- WO has cost fields: `partsSubtotal`, `laborCost`, `otherCost`, `totalCost`
- Parts subtotal: auto-calculated from BOM usage (sum of quantity × unitPrice)
- Labor cost: manual entry (hours × hourly rate, or flat rate)
- Other cost: manual entry (consumables, travel, etc.)
- Total cost: sum of all (read-only, computed)
- Cost approval: manager can review before closing

**Feature Gating:**
- WO approval: enabled if `WORK_ORDER_APPROVAL` feature = true for facility
- Running hours trigger: enabled if `RUNNING_HOURS` feature = true
- Checklist: enabled if `CHECKLIST` feature = true
- Cost tracking: enabled if `COST_TRACKING` feature = true

Database additions:
- `WorkOrder`: add waitReason, laborCost, otherCost, totalCost, approvedBy, approvedAt
- `WorkOrderAudit`: id, workOrderId, action, oldStatus, newStatus, reason, changedBy, changedAt

**Verify:** Create WO → approve → assign → complete with checklist + costs → audit trail shows all steps.

---

### Task 6: Feature Gating for All Features
**Files:** `backend/src/middleware/checkFacilityFeature.ts`, `frontend/src/hooks/useFacilityFeatures.ts`

Backend:
- Every route that involves a feature must check `checkFacilityFeature(featureName)` middleware
- Features to gate:
  - CHECKLIST
  - SLA
  - RUNNING_HOURS
  - BOM
  - WORK_ORDER_APPROVAL
  - COST_TRACKING
  - CERTIFICATES (from V5)
  - SURVEYS (from V5)
  - COMPLIANCE (from V5)

Frontend:
- Every component using a feature must wrap in `useFacilityFeatures()` hook
- Example: `if (!features.CHECKLIST) return null;`

Sector presets:
- Update `sectorPresets.ts` to enable/disable per sector
- E.g., Aviation: SLA=true, CHECKLIST=true, COMPLIANCE=true, CERTIFICATES=true, BOM=false
- Maritime: SLA=true, RUNNING_HOURS=true, BOM=true, CERTIFICATES=true, COMPLIANCE=false

**Verify:** Feature A enabled for facility → accessible via UI + API. Feature B disabled → route returns 403, UI hides component.

---

## Verification Steps

1. **Checklist:** Create template → add 5 field types → drag reorder → submit checklist → data in DB ✓
2. **SLA:** Create SLA config → create WO → check deadline calculated → wait 5 min → check escalation triggers ✓
3. **Running Hours:** Submit reading → PM threshold check triggers → WO auto-created ✓
4. **BOM:** Create BOM → link to equipment → complete WO with parts → inventory deducted ✓
5. **WO Approval:** Create WO (technician) → approve (manager) → assign → complete ✓
6. **Cost Tracking:** Complete WO with parts + labor cost → total calculated ✓
7. **Feature Gating:** Disable feature for facility → route returns 403, UI component hidden ✓
8. **Sector Presets:** Aviation facility → SLA + CHECKLIST + CERTIFICATES enabled, BOM disabled ✓
9. **Audit Trail:** All status changes logged with reason + user ✓
10. **Wait Reasons:** Mark WO WAITING → must select reason → audit logged ✓

---

## Critical Notes

- **All features facility-scoped:** Use `req.tenantPrisma.facility` to filter by facility
- **Feature gating:** Deny-by-default (if not in sectorPresets, feature disabled)
- **Backward compatibility:** Single-facility setups still work (1 facility = 1 company)
- **Performance:** Index WorkOrder.facilityId, SLA cron efficient (use database indexing)

---

## Gate
After completion, run `/quality-gate` before proceeding to Phase 5.
