# WO ↔ MaintenanceRecord 1:1 Relationship Memo

**Date:** 2026-05-24
**Task:** 2.5.4

## Current State

From schema.prisma lines 710–711:
```
maintenanceRecordId String? @unique
maintenanceRecord   MaintenanceRecord? @relation(fields: [maintenanceRecordId], references: [id])
```

- FK direction: WorkOrder → MaintenanceRecord (WO holds the FK)
- onDelete: implicit RESTRICT (no explicit declaration)
- @unique on maintenanceRecordId enforces 1:1

From MaintenanceRecord model (line 803):
```
workOrder WorkOrder?   // back-relation only, no FK
```

The MaintenanceRecord model holds no FK back to WorkOrder. The FK is purely WO → MR.

## Domain Semantic (confirmed by reading workOrderService.ts)

`workOrderService.ts` `completeWorkOrder()` lines 340–373 confirm the flow:

1. A WorkOrder transitions to COMPLETED.
2. If the WO has a linked Part (`existing.partId`), the service creates a new MaintenanceRecord atomically in the same transaction.
3. The newly created MR's id is then written to `workOrder.maintenanceRecordId`.

**Conclusion:** A MaintenanceRecord is created AS A RESULT OF completing a WorkOrder. The WorkOrder is the initiating entity; the MaintenanceRecord is the artifact/outcome. The FK direction (WO → MR) is semantically correct.

However: the 1:1 is WO holds the FK to MR, but MR is the "child" (created during WO completion). This means if the WO is deleted, the MR becomes orphaned (RESTRICT prevents WO deletion while MR exists, but the MR has no cascading delete path).

## Problem

With implicit RESTRICT on `WorkOrder.maintenanceRecordId`:
- Deleting a WorkOrder requires first nulling or deleting the linked MaintenanceRecord.
- But MaintenanceRecord's `partId` is Cascade from Part — so deleting a Part cascades to MaintenanceRecords, but if those MRs have a WO referencing them via this FK, the Cascade on MR tries to delete MR, which the WO FK blocks.
- This creates a potential cascade loop issue in practice.

Additionally: the Explore agent flagged this as nullable + unique + RESTRICT. The RESTRICT is the problem — it prevents the expected cascade from propagating.

## Recommendation: Change onDelete to SetNull

The correct fix is:

```diff
-  maintenanceRecordId String?           @unique
-  maintenanceRecord   MaintenanceRecord? @relation(fields: [maintenanceRecordId], references: [id])
+  maintenanceRecordId String?           @unique
+  maintenanceRecord   MaintenanceRecord? @relation(fields: [maintenanceRecordId], references: [id], onDelete: SetNull)
```

**Rationale:**
- When a MaintenanceRecord is deleted (e.g., via Part cascade), the WorkOrder's `maintenanceRecordId` is set to NULL. The WO survives as a historical record.
- When a WorkOrder is soft-deleted (`deletedAt`), the MR still exists independently and is still visible in the maintenance history.
- This does NOT flip the FK direction. WO → MR is semantically correct (WO is the initiating record).
- Do NOT use Cascade here: if a MaintenanceRecord is deleted, we do not want to delete the entire WorkOrder. The WO is the higher-level record.

**Why not flip the FK direction?** Flipping would require MR to hold a `workOrderId`. But MRs can exist without WOs (created directly via maintenance route, not via WO completion). The current nullable WO → MR FK correctly models "a WO may or may not have generated an MR."

## Migration Risk

Low. Change only: add `onDelete: SetNull` to existing @relation. The column is already nullable and already has a value or null for all rows. No data migration needed. Pre-migration check: confirm no MRs have been deleted while their WO still holds the reference (should be zero under current RESTRICT, unless row-level deletions bypassed constraints).

```sql
-- Verify no orphaned maintenanceRecordId references
SELECT COUNT(*) FROM "work_orders" wo
LEFT JOIN "maintenance_records" mr ON wo."maintenanceRecordId" = mr.id
WHERE wo."maintenanceRecordId" IS NOT NULL AND mr.id IS NULL;
```

Expected result: 0. If nonzero, NULL those WO fields before applying migration:
```sql
UPDATE "work_orders"
SET "maintenanceRecordId" = NULL
WHERE "maintenanceRecordId" IS NOT NULL
  AND "maintenanceRecordId" NOT IN (SELECT id FROM "maintenance_records");
```

## Rollback Plan

If the migration causes issues: revert by removing `onDelete: SetNull` from the @relation and re-adding implicit RESTRICT via a new Prisma migration. No data is altered by this change, so rollback is lossless.

## Concrete Diff

```diff
 model WorkOrder {
   ...
-  maintenanceRecordId String?           @unique
-  maintenanceRecord   MaintenanceRecord? @relation(fields: [maintenanceRecordId], references: [id])
+  maintenanceRecordId String?           @unique
+  maintenanceRecord   MaintenanceRecord? @relation(fields: [maintenanceRecordId], references: [id], onDelete: SetNull)
   ...
 }
```
