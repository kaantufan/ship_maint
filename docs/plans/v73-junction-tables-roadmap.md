# V7.3 Junction Tables Roadmap

**Date:** 2026-05-24
**Context:** V7.2 Phase 2.5 applies SetNull + snapshot as a bridge for several relations that are architecturally incomplete. This document records the three deferred improvements for V7.3 so the design decisions are not re-discovered from scratch.

---

## 1. PartSupplier Junction Table

### Current state (after V7.2)
`InventoryItem.supplierId String?` with `onDelete: SetNull` and `supplierNameSnapshot String?`. A single inventory item has at most one supplier at a time.

### Problem
In real CMMS operations, a part can be sourced from multiple suppliers (primary, backup, spot). The current 1:1 loses that information. Users want to compare pricing, track lead times per supplier, and mark a preferred supplier.

### V7.3 Migration Sketch

```prisma
model PartSupplier {
  id            String   @id @default(uuid())
  inventoryItemId String
  inventoryItem  InventoryItem @relation(fields: [inventoryItemId], references: [id], onDelete: Cascade)
  supplierId    String
  supplier      Supplier  @relation(fields: [supplierId], references: [id], onDelete: Cascade)
  pricePerUnit  Decimal?  @db.Decimal(12, 4)
  leadTimeDays  Int?
  isPreferred   Boolean   @default(false)
  lastOrderedAt DateTime?
  notes         String?
  createdAt     DateTime  @default(now())
  updatedAt     DateTime  @updatedAt

  companyId String
  company   Company @relation(fields: [companyId], references: [id], onDelete: Cascade)

  @@unique([inventoryItemId, supplierId])
  @@index([companyId])
  @@index([supplierId])
  @@map("part_suppliers")
}
```

`InventoryItem.supplierId` and `supplierNameSnapshot` are removed once the junction table is populated.

**V7.2 bridge:** Keep `supplierId` + `supplierNameSnapshot` in V7.2. During V7.3 data migration, seed `PartSupplier` rows from existing `supplierId` values, then drop the column.

### Why Deferred
Data migration from 1:N to M:M requires a careful backfill. UI changes are non-trivial (supplier management on InventoryItem detail becomes a sub-list). V7.2 fixes the immediate production bug with minimal risk.

### Estimated Effort
1 schema migration + data backfill script + inventory service refactor + UI supplier management sub-panel. 2–3 days.

---

## 2. UserActivityActor Polymorphic Model

### Current State (after V7.2)
V7.2 adds ~15 `*NameSnapshot String?` columns spread across 10 models. These are correct but create maintenance burden: every model that records an actor has its own snapshot column, and display logic is duplicated across every UI component.

### Problem
As the number of actor-recording models grows, the pattern scales poorly. A unified Actor abstraction would allow:
- A single query to find all activity by a deleted user across all models
- Consistent display of "Deleted User" in the UI without per-model fallback logic
- Audit trail that survives complete user record purge (GDPR)

### V7.3 Sketch

```prisma
model Actor {
  id           String   @id @default(uuid())
  userId       String?
  user         User?    @relation(fields: [userId], references: [id], onDelete: SetNull)
  // Snapshot fields — populated at creation, survive user deletion
  displayName  String   // Copied from user.name at creation time
  email        String?  // Copied from user.email
  companyId    String
  createdAt    DateTime @default(now())

  @@index([userId])
  @@index([companyId])
  @@map("actors")
}
```

Each actor-recording model then replaces its `*Id + *NameSnapshot` pair with a single `actorId String` + `actor Actor @relation(...)`.

### Why Deferred
This is a cross-cutting refactor touching every model that V7.2 just migrated. It should be a clean-room V7.3 phase, not layered on top of a V7.2 in-flight migration. The V7.2 snapshot columns are the bridge.

### Estimated Effort
Schema migration (drop 15 snapshot columns, add Actor model, update all @relations) + service refactor + UI. 3–4 days. Risk: high, broad surface area.

---

## 3. PartFacility Junction Table

### Current State
`Part.systemId String` with `onDelete: Cascade`. A Part belongs to exactly one System, which belongs to one Facility. So a physical part type (e.g., "V-Belt A-47") is tied to a single facility's system hierarchy.

### Problem
In multi-facility operations, the same physical part type is stocked and used across multiple facilities. Currently, each facility must create its own duplicate Part record. This means:
- BOM entries, running hours logs, and maintenance records are split by facility with no cross-facility aggregation.
- Procurement (PurchaseOrder) cannot represent "order 50 V-Belt A-47 for three facilities."

### V7.3 Sketch

```prisma
// Part becomes a catalog entry — no longer tied to a system/facility
model Part {
  id          String   @id @default(uuid())
  name        String
  partNumber  String?
  ...
  companyId   String   // tenant-scoped catalog
  company     Company  @relation(...)

  facilityParts PartFacility[]
  ...
}

// PartFacility: the many-to-many join with per-facility operational metadata
model PartFacility {
  id         String   @id @default(uuid())
  partId     String
  part       Part     @relation(...)
  facilityId String
  facility   Facility @relation(...)
  systemId   String?  // which system within this facility uses this part
  system     System?  @relation(...)
  // Per-facility maintenance schedule (can differ from global defaults)
  maintenanceIntervalDays Int?
  warningDaysBefore       Int?
  lastMaintenanceDate     DateTime?
  nextMaintenanceDate     DateTime?
  ...
  @@unique([partId, facilityId])
}
```

### Why Deferred
`Part.systemId` is currently Cascade (deleting System deletes all Parts and all MaintenanceRecords — a chain of ~5 cascade levels). Refactoring this chain safely requires the DB Architect conductor track input and a staging migration test. V7.2 leaves `Part.systemId` as-is.

### Estimated Effort
High — touches the deepest cascade chain in the schema (System → Part → MaintenanceRecord → Photo, Document, StockMovement). 4–5 days. Requires full e2e regression.

---

## V7.3 Additional Carry — P2 FK Deferrals from Phase 2.5

These 6 items were surfaced by the Phase 2.5 analyst audit but explicitly deferred from the V7.2 migration to keep scope focused.

### P2-1: ChecklistResponse.submittedById — SetNull + Snapshot

`submittedById String` has no @relation and is NOT NULL. Requires: add @relation to User + SetNull + `submittedByNameSnapshot String?` column + service write in checklist submission handler + UI display fallback.

### P2-2: RagConversation.userId — SetNull

`userId String` has no @relation. Requires: add @relation to User + SetNull. No snapshot needed (conversation is still useful for audit without identifying the user). Service write: store userId at conversation creation (already done); no new snapshot column.

### P2-3: AnomalyLog.acknowledgedById — SetNull + Snapshot

`acknowledgedById String?` has no @relation. Requires: add @relation to User + SetNull + `acknowledgedByNameSnapshot String?` + service write in anomaly acknowledgement handler.

### P2-4: Report.generatedById — SetNull

`generatedById String` has no @relation. Requires: add @relation to User + SetNull. No snapshot column (report type + title is the identifying info).

### P2-5: AiCostLog.companyId + userId — Relations

Both `companyId String` and `userId String?` in AiCostLog have no @relations. Requires: add Company @relation (Cascade) + User @relation (SetNull). Note: AiCostLog is a high-volume append-only table; migration must batch ALTER without table lock.

### P2-6: DocumentTemplate.companyId — Full Cascade Review

Confirmed in V7.2 migration as Cascade (tenant-specific templates delete with company). However, the global template case (companyId = null) needs a guard: the Cascade only applies when companyId is set. Prisma handles nullable FK Cascade correctly — this is a documentation/test coverage gap more than a code change. Add tests verifying global templates survive company deletion.

---

**Priority for V7.3 planning:** P2-3 (AnomalyLog) and P2-5 (AiCostLog) are highest risk because they have no constraint at all and are high-volume tables. Address these first in V7.3.
