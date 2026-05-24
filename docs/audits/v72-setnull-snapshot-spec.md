# SetNull + Snapshot Pattern Spec — V7.2 Tasks 2.5.2 + 2.5.3

**Date:** 2026-05-24

This spec covers every FK that requires the SetNull + snapshot column pattern. Each entry includes: schema diff, service write points, UI fallback display, and migration risk.

---

## Bucket B — Audit Trail / Actor FKs

### B-1: MaintenanceRecord.performedById

**Current:** `performedById String` (NOT NULL) — implicit RESTRICT

**Schema diff:**
```diff
-  performedById String
-  performedBy   User   @relation(fields: [performedById], references: [id])
+  performedById            String?
+  performedByNameSnapshot  String?
+  performedBy              User? @relation(fields: [performedById], references: [id], onDelete: SetNull)
```

**Service write point:** `maintenanceService.ts` line 85–99, `db.maintenanceRecord.create()`. Add `performedByNameSnapshot: user.name` alongside `performedById: user.id`.

**UI display point:** Wherever `record.performedBy?.name` is rendered (maintenance list, detail pages), add fallback: `record.performedBy?.name ?? record.performedByNameSnapshot ?? '—'`.

**Migration risk:** HIGH. Field is currently NOT NULL. The Prisma migration will alter the column to nullable. All existing rows have a valid performedById so no data loss, but downstream TypeScript code reads `record.performedById` non-null. Grep result: no `!` assertions found on `performedById` specifically, but callers assume it is always present. All callers must add null-guard after migration.

**Pre-migration orphan-check:**
```sql
SELECT COUNT(*) FROM "maintenance_records" mr
LEFT JOIN "users" u ON mr."performedById" = u.id
WHERE mr."performedById" IS NOT NULL AND u.id IS NULL;
```

---

### B-2: MaintenanceRecord.approvedById

**Current:** `approvedById String?` (nullable) — implicit RESTRICT

**Schema diff:**
```diff
-  approvedById String?
-  approvedBy   User?    @relation("ApprovedBy", fields: [approvedById], references: [id])
+  approvedById            String?
+  approvedByNameSnapshot  String?
+  approvedBy              User? @relation("ApprovedBy", fields: [approvedById], references: [id], onDelete: SetNull)
```

**Service write point:** `maintenanceService.ts` `reviewMaintenanceRecord()` at line 199. When setting `approvedById: user.id`, also set `approvedByNameSnapshot: user.name`.

**UI display point:** `record.approvedBy?.name ?? record.approvedByNameSnapshot ?? '—'`

**Migration risk:** Low — already nullable.

---

### B-3: WorkOrder.assignedToId

**Current:** `assignedToId String?` (nullable) — implicit RESTRICT

**Schema diff:**
```diff
-  assignedToId String?
-  assignedTo   User? @relation("AssignedTo", fields: [assignedToId], references: [id])
+  assignedToId            String?
+  assignedToNameSnapshot  String?
+  assignedTo              User? @relation("AssignedTo", fields: [assignedToId], references: [id], onDelete: SetNull)
```

**Service write point:** `workOrderService.ts` `createWorkOrder()` line 152: when setting `assignedToId: input.assignedToId`, also look up the user and write `assignedToNameSnapshot`. Similarly in `updateWorkOrder()` line 223 and `assignWorkOrder()` line 419.

Concretely: before the `db.workOrder.create()` / `db.workOrder.update()` calls, if `input.assignedToId` is provided, fetch `const assignedUser = await db.user.findFirst({ where: { id: input.assignedToId }, select: { name: true } })` and set `assignedToNameSnapshot: assignedUser?.name ?? null`.

**UI display point:** `wo.assignedTo?.name ?? wo.assignedToNameSnapshot ?? '—'`

**Migration risk:** Low — already nullable.

---

### B-4: WorkOrder.createdById — CRITICAL

**Current:** `createdById String` (NOT NULL) — implicit RESTRICT

**Schema diff:**
```diff
-  createdById String
-  createdBy   User @relation("CreatedBy", fields: [createdById], references: [id])
+  createdById            String?
+  createdByNameSnapshot  String?
+  createdBy              User? @relation("CreatedBy", fields: [createdById], references: [id], onDelete: SetNull)
```

**Service write point:** `workOrderService.ts` `createWorkOrder()` line 153: `createdById: user.id`. Add `createdByNameSnapshot: user.name` (user context is always available at creation time).

**Non-null assertion code paths that need fallback after this migration:**

1. `backend/src/services/workOrderService.ts` line 294: `if (newStatus === 'COMPLETED' && existing.createdById !== user.id)` — must become `if (newStatus === 'COMPLETED' && existing.createdById && existing.createdById !== user.id)`
2. `backend/src/services/workOrderService.ts` line 296: `sendNotificationSafe(existing.createdById, ...)` — must guard: `if (existing.createdById) sendNotificationSafe(existing.createdById, ...)`
3. `backend/src/services/workOrderService.ts` line 378: `if (existing.createdById !== user.id)` — same guard needed
4. `backend/src/services/workOrderService.ts` line 380: `sendNotificationSafe(existing.createdById, ...)` — same guard needed
5. `backend/src/services/analyticsService.ts` line 606: `c.createdById!` — the `!` assertion will become invalid once the column is nullable. This must be changed to filter non-null first: `createdWorkCounts.filter(c => c.createdById).map(c => [c.createdById!, c._count])` — or rewrite as `c.createdById as string`.

**Total non-null-assumption code paths requiring fix: 5**

**UI display point:** `wo.createdBy?.name ?? wo.createdByNameSnapshot ?? '—'`

**Migration risk:** HIGH. Two changes combined: column type change (NOT NULL → nullable) + snapshot column add. Existing rows all have valid createdById so no data is lost. But the TypeScript compilation will break on points 1–5 above until those are patched.

---

### B-5: WorkOrder.completedById

**Current:** `completedById String?` (nullable) — implicit RESTRICT

**Schema diff:**
```diff
-  completedById String?
-  completedBy   User? @relation("CompletedBy", fields: [completedById], references: [id])
+  completedById            String?
+  completedByNameSnapshot  String?
+  completedBy              User? @relation("CompletedBy", fields: [completedById], references: [id], onDelete: SetNull)
```

**Service write point:** `workOrderService.ts` `changeWorkOrderStatus()` line 282: `updateData.completedById = user.id`. Add `updateData.completedByNameSnapshot = user.name`. Also in `completeWorkOrder()` line 364: `completedById: user.id` — add `completedByNameSnapshot: user.name`.

**UI display point:** `wo.completedBy?.name ?? wo.completedByNameSnapshot ?? '—'`

**Migration risk:** Low — already nullable.

---

### B-6: StockMovement.performedById

**Current:** `performedById String` (NOT NULL) — implicit RESTRICT

**Schema diff:**
```diff
-  performedById String
-  performedBy   User @relation(fields: [performedById], references: [id])
+  performedById            String?
+  performedByNameSnapshot  String?
+  performedBy              User? @relation(fields: [performedById], references: [id], onDelete: SetNull)
```

**Service write point:** `inventoryService.ts` `recordStockMovement()` line 140: `performedById: user.id`. Add `performedByNameSnapshot: user.name` (user context is always available). Also in `createInventoryItem()` line 63: `performedById: user.id` — add snapshot.

**UI display point:** `movement.performedBy?.name ?? movement.performedByNameSnapshot ?? '—'`

**Migration risk:** HIGH — NOT NULL field. Same pattern as B-4. No orphans expected in a healthy DB.

---

### B-7: RunningHoursLog.recordedById

**Current:** `recordedById String` (NOT NULL) — implicit RESTRICT

**Schema diff:**
```diff
-  recordedById String
-  recordedBy   User @relation(fields: [recordedById], references: [id])
+  recordedById            String?
+  recordedByNameSnapshot  String?
+  recordedBy              User? @relation(fields: [recordedById], references: [id], onDelete: SetNull)
```

**Service write point:** Find the route/service that writes running hours logs (backend/src/routes/runningHours.ts). Wherever `recordedById: user.id` is set, add `recordedByNameSnapshot: user.name`.

**UI display point:** `log.recordedBy?.name ?? log.recordedByNameSnapshot ?? '—'`

**Migration risk:** HIGH — NOT NULL field.

---

### B-8: WorkOrderComment.userId

**Current:** `userId String` — implicit RESTRICT (see Task 2.5.1 fix above, already specified as SetNull)

This entry is covered in the Missing FKs spec (Deliverable 2, item 3). Schema diff, service point, and SQL are identical to the SetNull pattern. Add `userNameSnapshot String?` alongside the nullable conversion.

**Service write point:** `workOrderCommentService.ts` wherever comment is created — add `userNameSnapshot: user.name`.

---

### B-9: Feedback.userId

**Current:** `userId String` (NOT NULL) — implicit RESTRICT

**Schema diff:**
```diff
-  userId    String
-  user      User    @relation(fields: [userId], references: [id])
+  userId          String?
+  userNameSnapshot String?
+  user            User? @relation(fields: [userId], references: [id], onDelete: SetNull)
```

**Service write point:** Wherever feedback is created (routes/feedback.ts) — add `userNameSnapshot: user.name` alongside `userId: user.id`.

**UI display point:** `feedback.user?.name ?? feedback.userNameSnapshot ?? '—'`

**Migration risk:** HIGH — NOT NULL field. Standard pattern.

---

### B-10: ActivityLog.userId

**Current:** `userId String` (NOT NULL) — implicit RESTRICT

**Schema diff:**
```diff
-  userId String
-  user   User   @relation(fields: [userId], references: [id])
+  userId          String?
+  userNameSnapshot String?
+  user            User? @relation(fields: [userId], references: [id], onDelete: SetNull)
```

**Service write point:** All places `activityLog` is written. ActivityLog is typically written by an audit middleware — find the auditLog utility (likely in `backend/src/utils/` or middleware) and add `userNameSnapshot: user.name` alongside `userId`.

**UI display point:** `log.user?.name ?? log.userNameSnapshot ?? '—'`

**Migration risk:** HIGH — NOT NULL field. ActivityLog is a high-volume table; migration must use batched ALTER rather than full rewrite.

---

### B-11: WorkOrderChecklist.completedById

**Current:** `completedById String?` (nullable) — implicit RESTRICT

**Schema diff:**
```diff
-  completedById String?
-  completedBy   User? @relation(fields: [completedById], references: [id])
+  completedById            String?
+  completedByNameSnapshot  String?
+  completedBy              User? @relation(fields: [completedById], references: [id], onDelete: SetNull)
```

**Service write point:** Wherever checklist item completion is recorded — add `completedByNameSnapshot: user.name`.

**UI display point:** `item.completedBy?.name ?? item.completedByNameSnapshot ?? '—'`

**Migration risk:** Low — already nullable.

---

### B-12: User.invitedById

**Current:** `invitedById String?` (nullable) — implicit RESTRICT

**Schema diff:**
```diff
-  invitedById String?
-  invitedBy   User?   @relation("InvitedBy", fields: [invitedById], references: [id])
+  invitedById String?
+  invitedBy   User?   @relation("InvitedBy", fields: [invitedById], references: [id], onDelete: SetNull)
```

No snapshot column required — invitedById is informational metadata only, not displayed in the primary UI. The self-referential relation is non-cyclical for onDelete purposes (Prisma handles this correctly with SetNull on self-relations).

**Migration risk:** Low — already nullable.

---

### B-13: WorkOrder.approvedById — ADDITIONAL FINDING (no @relation)

**Current:** `approvedById String?` — plain field, NO @relation declaration at all. No DB constraint.

**Schema diff:**
```diff
   approvedById    String?
   approvedAt      DateTime?
+  approvedByNameSnapshot String?
+  approvedBy      User? @relation("ApprovedBy", fields: [approvedById], references: [id], onDelete: SetNull)
```

Note: The relation name "ApprovedBy" is already used by `MaintenanceRecord.approvedBy`. Use a distinct name: `"WOApprovedBy"`.

**Service write point:** Find where `approvedById` is set in WO approval flow (likely in routes/workOrders.ts or workOrderService) — add `approvedByNameSnapshot: user.name`.

**Pre-migration orphan-check:**
```sql
SELECT COUNT(*) FROM "work_orders" wo
LEFT JOIN "users" u ON wo."approvedById" = u.id
WHERE wo."approvedById" IS NOT NULL AND u.id IS NULL;
```

**Migration risk:** Low — nullable field, new constraint only.

---

### B-14: WorkOrderAudit.changedById — ADDITIONAL FINDING (no @relation)

**Current:** `changedById String` — plain field, NO @relation. Model also has no @relation for `workOrderId`.

**Schema diff:**
```diff
 model WorkOrderAudit {
   ...
   workOrderId String
+  workOrder   WorkOrder @relation(fields: [workOrderId], references: [id], onDelete: Cascade)
   changedById String
+  changedByNameSnapshot String?
+  changedBy   User? @relation(fields: [changedById], references: [id], onDelete: SetNull)
   companyId   String
+  company     Company @relation(fields: [companyId], references: [id], onDelete: Cascade)
   ...
 }
```

changedById must become nullable when SetNull is set.

**Pre-migration orphan-check:**
```sql
SELECT COUNT(*) FROM "work_order_audit" woa
LEFT JOIN "work_orders" wo ON woa."workOrderId" = wo.id
WHERE wo.id IS NULL;

SELECT COUNT(*) FROM "work_order_audit" woa
LEFT JOIN "users" u ON woa."changedById" = u.id
WHERE u.id IS NULL;
```

---

## Bucket C — Soft Reference / Catalog Link FKs

### C-1: InventoryItem.supplierId — Original Production Bug

**Current:** `supplierId String?` (nullable) — implicit RESTRICT

This is the bug that triggered the entire phase. The DELETE /api/suppliers/:id handler at `backend/src/routes/suppliers.ts` lines 121–124 manually checks for linked inventory items and returns a 400 error. This guard must be removed after the schema migration.

**Schema diff:**
```diff
-  supplierId String?
-  supplier   Supplier? @relation(fields: [supplierId], references: [id])
+  supplierId           String?
+  supplierNameSnapshot String?
+  supplier             Supplier? @relation(fields: [supplierId], references: [id], onDelete: SetNull)
```

**Service write points:**
1. `inventoryService.ts` `createInventoryItem()` line 47–58: when `supplierId` is provided, look up supplier name and write `supplierNameSnapshot`. Add before the `tx.inventoryItem.create()` call:
   ```
   const supplierName = input.supplierId
     ? (await tx.supplier.findFirst({ where: { id: input.supplierId }, select: { name: true } }))?.name ?? null
     : null;
   ```
   Then add `supplierNameSnapshot: supplierName` to the create data.

2. `routes/inventory.ts` PUT /:id update handler: when `supplierId` changes, re-fetch supplier name and update `supplierNameSnapshot`.

**Backend route fix:** Remove the guard block at `routes/suppliers.ts` lines 121–124 (the `if (existing._count.inventoryItems > 0)` check). The supplier delete should proceed — the FK SetNull handles the orphan.

**UI display point:** In the inventory list and detail view, after `supplier.name`, add: `{item.supplierId ? item.supplier?.name : (item.supplierNameSnapshot ? \`Previously from: ${item.supplierNameSnapshot}\` : '—')}`

**Pre-migration orphan-check:**
```sql
SELECT COUNT(*) FROM "inventory_items" ii
LEFT JOIN "suppliers" s ON ii."supplierId" = s.id
WHERE ii."supplierId" IS NOT NULL AND s.id IS NULL;
```

**Migration risk:** Low — already nullable. No orphans expected (existing RESTRICT prevents them). After migration, run the orphan-check to confirm zero.

---

### C-2: PurchaseOrder — No supplierId FK (Additional Finding)

**Important:** PurchaseOrder does NOT have a `supplierId` field. The schema stores `vendorName String`, `vendorEmail String?`, `vendorPhone String?` as plain denormalized strings. There is no FK to the Supplier table at all.

The plan note "let analyst confirm whether PO history should preserve supplier name too" is resolved: PO already uses the snapshot pattern by design — `vendorName` is the permanent snapshot. No SetNull migration is needed for PurchaseOrder. The V7.3 PartSupplier junction table roadmap should consider linking PO to a formal Supplier FK at that point.

---

### C-3: WorkOrder.facilityId

**Current:** `facilityId String?` — implicit RESTRICT

**Schema diff:**
```diff
-  facilityId String?
-  facility   Facility? @relation(fields: [facilityId], references: [id])
+  facilityId String?
+  facility   Facility? @relation(fields: [facilityId], references: [id], onDelete: SetNull)
```

No snapshot column needed — a deleted facility's records are still queryable by facilityId = null, and the facility name is not a display-critical field on the WO detail. However, add `facilityNameSnapshot String?` if the UI displays "Facility: X" on WO cards.

Decision: **Add facilityNameSnapshot String?** — it is displayed in the WO list view header ("Tesis: X") and without it the deleted-facility WOs show a blank field.

**Service write point:** `workOrderService.ts` `createWorkOrder()` — after the facility lookup (line 127–133), set `facilityNameSnapshot: facility?.name ?? null`.

---

### C-4: WorkOrder.systemId

**Current:** `systemId String?` — implicit RESTRICT

**Schema diff:**
```diff
-  systemId String?
-  system   System? @relation(fields: [systemId], references: [id])
+  systemId String?
+  system   System? @relation(fields: [systemId], references: [id], onDelete: SetNull)
```

No snapshot column needed — system name is not typically displayed standalone on WO cards. Decision: **No snapshot column.** If the fixer discovers the UI displays system name on WO detail, add `systemNameSnapshot String?` at that point.

---

### C-5: WorkOrder.partId

**Current:** `partId String?` — implicit RESTRICT

**Schema diff:**
```diff
-  partId String?
-  part   Part? @relation(fields: [partId], references: [id])
+  partId String?
+  part   Part? @relation(fields: [partId], references: [id], onDelete: SetNull)
```

Add `partNameSnapshot String?` — part name IS displayed prominently on WO detail.

**Service write point:** `workOrderService.ts` `createWorkOrder()` — if `partId` is provided, fetch part name and set `partNameSnapshot`.

---

## Phase 2.5 Snapshot Column Summary

| Model | New snapshot column | NOT NULL → nullable migration? |
|-------|---------------------|-------------------------------|
| MaintenanceRecord | performedByNameSnapshot, approvedByNameSnapshot | YES (performedById) |
| WorkOrder | assignedToNameSnapshot, createdByNameSnapshot, completedByNameSnapshot, approvedByNameSnapshot, facilityNameSnapshot, partNameSnapshot | YES (createdById) |
| WorkOrderChecklist | completedByNameSnapshot | No |
| WorkOrderComment | userNameSnapshot | YES (userId) |
| WorkOrderAudit | changedByNameSnapshot | YES (changedById) |
| StockMovement | performedByNameSnapshot | YES (performedById) |
| RunningHoursLog | recordedByNameSnapshot | YES (recordedById) |
| Feedback | userNameSnapshot | YES (userId) |
| ActivityLog | userNameSnapshot | YES (userId) |
| InventoryItem | supplierNameSnapshot | No |

**Total new snapshot columns: 15**
**NOT NULL → nullable migrations: 7**
