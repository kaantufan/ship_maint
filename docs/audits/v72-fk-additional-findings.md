# FK Additional Findings — V7.2 Phase 2.5

**Date:** 2026-05-24

The full schema audit (categorization spec) surfaced 11 additional plain-String FK fields with no @relation declaration at all, beyond the 3 originally targeted by the plan. These are not in Phase 2.5 scope but must be tracked.

---

## Additional Missing @relation Declarations (not in plan)

| Model | Field | Targets | Current | Recommended | Priority |
|-------|-------|---------|---------|-------------|----------|
| WorkOrder | approvedById | User | plain String?, NO @relation | Add @relation + SetNull + approvedByNameSnapshot | P1 — covered in SetNull spec above as B-13 |
| WorkOrderAudit | workOrderId | WorkOrder | plain String, NO @relation | Add @relation + Cascade | P1 — covered in SetNull spec as B-14 |
| WorkOrderAudit | changedById | User | plain String, NO @relation | Add @relation + SetNull | P1 — covered in SetNull spec as B-14 |
| WorkOrderAudit | companyId | Company | plain String, NO @relation | Add @relation + Cascade | P2 — batch with above |
| WorkOrderSLA | workOrderId | WorkOrder | plain String @unique, NO @relation | Add @relation + Cascade | P1 — SLA must die with WO |
| ChecklistResponse | workOrderId | WorkOrder | plain String, NO @relation | Add @relation + Cascade | P1 — response must die with WO |
| ChecklistResponse | submittedById | User | plain String, NO @relation | Add @relation + SetNull + submittedByNameSnapshot | P2 |
| RagConversation | userId | User | plain String, NO @relation | Add @relation + SetNull | P2 |
| RagConversation | companyId | Company | plain String, NO @relation | Add @relation + Cascade | P1 — critical tenant isolation |
| AnomalyLog | acknowledgedById | User | plain String?, NO @relation | Add @relation + SetNull | P2 |
| Report | generatedById | User | plain String, NO @relation | Add @relation + SetNull | P2 |
| ExternalIntegration | companyId | Company | plain String, NO @relation | Add @relation + Cascade | P1 |
| PurchaseOrder | companyId | Company | plain String, NO @relation | Add @relation + Cascade | P1 |
| AiCostLog | companyId, userId | Company, User | plain Strings, NO @relations | Add @relations + Cascade (Company), SetNull (User) | P2 |
| NotificationPreference | userId, companyId | User, Company | plain Strings, NO @relations | Add @relations + Cascade | P1 |

---

## DocumentTemplate.companyId Ambiguity

`DocumentTemplate.companyId` is nullable (`String?`) — null means global template, set means tenant-specific. Current implicit RESTRICT on the non-null side is wrong: deleting a company should cascade-delete their custom templates. Recommended:

```diff
-  companyId String?
-  company   Company? @relation(fields: [companyId], references: [id])
+  companyId String?
+  company   Company? @relation(fields: [companyId], references: [id], onDelete: Cascade)
```

---

## PurchaseOrder Has No supplierId FK

Confirmed: `PurchaseOrder` stores `vendorName String` (NOT NULL), `vendorEmail String?`, `vendorPhone String?` as denormalized strings. There is no FK to the Supplier table. This is intentional (PO is a financial document requiring immutable vendor record at creation time) but means POs cannot be filtered by Supplier entity. V7.3 should consider adding an optional `supplierId String?` link for cross-referencing.

---

## ComplianceSection Self-Referential parentId

`ComplianceSection.parentId` has implicit RESTRICT. If a parent section is deleted, child sections are blocked. This should be Cascade (delete subtree) or SetNull (promote children to root). Domain decision: **Cascade** — compliance hierarchies are deleted as a unit, not partially. This is a Bucket A relationship. Add `onDelete: Cascade` to the self-relation.

---

## Soft-Delete vs Hard-FK Mismatch (B11 / B12 audit context)

Several models use `deletedAt DateTime?` for soft-delete but have hard FK RESTRICT on their child relations. This means: soft-deleting a User does NOT prevent them from blocking child deletions via FK. The soft-delete models affected:

- `Facility.deletedAt` — children (System, WorkOrder, Certificate, Survey, ComplianceCheck) all Cascade correctly. No issue.
- `System.deletedAt` — children (Part) Cascade correctly. No issue.
- `Part.deletedAt` — children (MaintenanceRecord, RunningHoursLog) Cascade correctly. No issue.
- `User.deletedAt` — User has NO CASCADE on most relations. A soft-deleted User with `deletedAt` set still physically exists in the DB and all FK-RESTRICT relations are still blocked. This means deleting a User record (hard delete) after soft-deleting is blocked by WorkOrder.createdById RESTRICT, ActivityLog.userId RESTRICT, etc. The SetNull migration (Bucket B) resolves this: after SetNull is applied, a soft-deleted user can be subsequently hard-deleted and all FK references will NULL out.
- `Supplier.deletedAt` — same pattern; resolved by SetNull on InventoryItem.supplierId.
- `InventoryItem.deletedAt` — BillOfMaterial and StockMovement Cascade. No issue.
- `WorkOrder.deletedAt` — WorkOrderChecklist Cascades. WorkOrderComment Cascades. No issue.

---

## Prioritization for Phase 2.5 vs V7.3

**Include in Phase 2.5 migration (same migration batch, low risk):**
- WorkOrderSLA.workOrderId + @relation + Cascade
- ChecklistResponse.workOrderId + @relation + Cascade
- RagConversation.companyId + @relation + Cascade (critical tenant isolation)
- ExternalIntegration.companyId + @relation + Cascade
- PurchaseOrder.companyId + @relation + Cascade
- NotificationPreference userId + companyId @relations + Cascade
- DocumentTemplate.companyId onDelete: Cascade
- ComplianceSection.parentId onDelete: Cascade

**Defer to V7.3 (broader refactor needed):**
- AiCostLog @relations
- Report.generatedById @relation
- AnomalyLog.acknowledgedById @relation
- ChecklistResponse.submittedById SetNull + snapshot
- RagConversation.userId SetNull
- UserActivityActor polymorphic (see v73-junction-tables-roadmap.md)
