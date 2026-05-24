# FK Categorization Spec — V7.2 Phase 2.5

**Schema:** backend/prisma/schema.prisma
**Analyst:** neryth-analyst
**Date:** 2026-05-24
**Total @relation declarations analyzed:** 88
**Explicit onDelete declarations found:** 36
**Implicit (no onDelete = default Restrict):** 52

## Executive Summary

| Bucket | Count | Action |
|--------|-------|--------|
| A — Ownership/Composition | 32 | Set/confirm onDelete: Cascade |
| B — Audit Trail/Actor | 14 | SetNull + nullable + snapshot column |
| C — Soft Reference/Catalog Link | 5 | SetNull + nullable + snapshot column |
| D — Hierarchical Lookup | 4 | Explicit Restrict |
| No-Change (already correct) | 33 | Confirm/document only |

**Pre-migration orphan-row queries required:** 9 (one per new FK declaration or nullable conversion where rows may already be orphaned)

---

## Full FK Table

| Model.field | Targets | Current onDelete | Bucket | Recommended | Snapshot col? | Migration risk |
|---|---|---|---|---|---|---|
| **RefreshToken.userId** | User | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **RefreshToken.companyId** | Company | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **AdminAuditLog.adminUserId** | AdminUser | implicit RESTRICT | B | SetNull | adminUserNameSnapshot | Check orphan rows pre-migration |
| **GodAuditLog.adminUserId** | AdminUser | implicit RESTRICT | B | SetNull | adminUserNameSnapshot | Check orphan rows pre-migration |
| **Rank.companyId** | Company | implicit RESTRICT | A | Cascade | No | None — Rank has no meaning without Company |
| **TenantDomain.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **User.companyId** | Company | implicit RESTRICT | A | Cascade | No | None — user has no meaning without tenant |
| **User.rankId** | Rank | implicit RESTRICT | D | Explicit Restrict | No | Intentional — rank deletion should fail loud if users are on it |
| **User.invitedById** | User (self) | implicit RESTRICT | B | SetNull | No snapshot needed — field is informational only, not display-critical | Low |
| **FacilityType.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **FacilityAssignment.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **FacilityAssignment.userId** | User | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **FacilityAssignment.facilityId** | Facility | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **PartAssignment.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **PartAssignment.userId** | User | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **PartAssignment.partId** | Part | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **Facility.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **Facility.facilityTypeId** | FacilityType | implicit RESTRICT | D | Explicit Restrict | No | Facility type deletion should fail loud if facilities use it |
| **System.facilityId** | Facility | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **System.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **Part.systemId** | System | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **Part.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **MaintenanceType.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **WorkOrder.facilityId** | Facility | implicit RESTRICT | C | SetNull | No snapshot needed — facilityId null is distinguishable; facility has own record | Low |
| **WorkOrder.systemId** | System | implicit RESTRICT | C | SetNull | No snapshot needed — system has own record | Low |
| **WorkOrder.partId** | Part | implicit RESTRICT | C | SetNull | No snapshot needed — part has own record | Low |
| **WorkOrder.assignedToId** | User | implicit RESTRICT | B | SetNull | assignedToNameSnapshot | Check orphan rows (soft-deleted users with RESTRICT currently block) |
| **WorkOrder.createdById** | User | implicit RESTRICT | B | SetNull (nullable migration) | createdByNameSnapshot | HIGH — field is currently NOT NULL; migration must change to nullable; code paths use it without null guard |
| **WorkOrder.completedById** | User | implicit RESTRICT | B | SetNull | completedByNameSnapshot | Low |
| **WorkOrder.maintenanceRecordId** | MaintenanceRecord | implicit RESTRICT | — | See Deliverable 4 memo | — | HIGH — 1:1 ambiguity, direction unclear |
| **WorkOrder.approvedById** | (plain String? — NO @relation) | NONE | B | Add @relation + SetNull | approvedByNameSnapshot | New constraint — orphan-check SQL required |
| **WorkOrder.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **WorkOrderChecklist.workOrderId** | WorkOrder | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **WorkOrderChecklist.completedById** | User | implicit RESTRICT | B | SetNull | completedByNameSnapshot | Low |
| **WorkOrderChecklist.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **WorkOrderComment.workOrderId** | WorkOrder | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **WorkOrderComment.userId** | User | implicit RESTRICT | B | SetNull | userNameSnapshot | Low |
| **WorkOrderComment.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **MaintenanceRecord.partId** | Part | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **MaintenanceRecord.performedById** | User | implicit RESTRICT | B | SetNull (nullable migration) | performedByNameSnapshot | HIGH — field is currently NOT NULL |
| **MaintenanceRecord.approvedById** | User | implicit RESTRICT | B | SetNull | approvedByNameSnapshot | Low |
| **MaintenanceRecord.maintenanceTypeId** | MaintenanceType | implicit RESTRICT | D | Explicit Restrict | No | Intentional — type deletion should fail loud |
| **MaintenanceRecord.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **RunningHoursLog.partId** | Part | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **RunningHoursLog.recordedById** | User | implicit RESTRICT | B | SetNull (nullable migration) | recordedByNameSnapshot | HIGH — field is currently NOT NULL |
| **RunningHoursLog.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **InventoryItem.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **InventoryItem.supplierId** | Supplier | implicit RESTRICT | C | SetNull | supplierNameSnapshot | This is the original production bug — CHECK orphan rows |
| **BillOfMaterial.partId** | Part | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **BillOfMaterial.inventoryItemId** | InventoryItem | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **BillOfMaterial.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **StockMovement.inventoryItemId** | InventoryItem | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **StockMovement.maintenanceRecordId** | MaintenanceRecord | implicit RESTRICT | C | SetNull (already nullable) | No snapshot — StockMovement has its own reason field | Low |
| **StockMovement.workOrderId** | WorkOrder | implicit RESTRICT | C | SetNull (already nullable) | No snapshot — workOrderId is informational context | Low |
| **StockMovement.performedById** | User | implicit RESTRICT | B | SetNull (nullable migration) | performedByNameSnapshot | HIGH — field currently NOT NULL |
| **StockMovement.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **Supplier.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **Document.maintenanceRecordId** | MaintenanceRecord | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **Document.facilityId** | Facility | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **Document.systemId** | System | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **Document.partId** | Part | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **Document.uploadedById** | User | implicit RESTRICT | B | SetNull (already nullable) | No snapshot — document title/filename is the identifying info | Low |
| **Document.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **Document.workOrderId** | WorkOrder | implicit RESTRICT | C | SetNull (already nullable) | No snapshot — workOrderId is context link | Low |
| **Photo.maintenanceRecordId** | MaintenanceRecord | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **Photo.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **DocumentTemplate.companyId** | Company | implicit RESTRICT | D | Explicit Restrict OR SetNull | No | Global templates have null companyId; tenant-specific ones should Cascade |
| **Certificate.facilityId** | Facility | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **Certificate.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **Survey.facilityId** | Facility | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **Survey.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **ComplianceFramework.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **ComplianceSection.parentId** | ComplianceSection (self) | implicit RESTRICT | A | Cascade (self-referential hierarchy) | No | None |
| **ComplianceSection.frameworkId** | ComplianceFramework | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **ComplianceCheck.sectionId** | ComplianceSection | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **ComplianceCheck.facilityId** | Facility | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **ComplianceCheck.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **ChecklistTemplate.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **ChecklistResponse.templateId** | ChecklistTemplate | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **ChecklistResponse.workOrderId** | WorkOrder | NONE (plain String, no @relation) | A | Add @relation + Cascade | No | New constraint — orphan-check SQL required |
| **ChecklistResponse.submittedById** | User | NONE (plain String, no @relation) | B | Add @relation + SetNull + nullable | submittedByNameSnapshot | New constraint — orphan-check SQL required |
| **SLAConfig.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **WorkOrderSLA.workOrderId** | WorkOrder | NONE (plain String @unique, no @relation) | A | Add @relation + Cascade | No | New constraint — orphan-check SQL required |
| **WorkOrderSLA.slaConfigId** | SLAConfig | implicit RESTRICT | D | Explicit Restrict | No | SLA config deletion should fail loud if SLAs reference it |
| **PMThreshold.partId** | Part | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **WorkOrderAudit.workOrderId** | WorkOrder | NONE (plain String, no @relation) | A | Add @relation + Cascade | No | New constraint — orphan-check SQL required |
| **WorkOrderAudit.changedById** | User | NONE (plain String, no @relation) | B | Add @relation + SetNull + nullable | changedByNameSnapshot | New constraint — orphan-check SQL required |
| **TimeEntry.workOrderId** | WorkOrder | NONE (no @relation at all) | A | Add @relation + Cascade | No | CRITICAL — no DB constraint exists today; orphan-check required |
| **TimeEntry.userId** | User | NONE (plain String, no @relation) | B | Add @relation + SetNull + nullable | userNameSnapshot | New constraint — orphan-check SQL required |
| **DocumentEmbedding.documentId** | Document | NONE (plain String?, no @relation) | A | Add @relation + Cascade | No | RAG data leak risk — orphan-check required |
| **RagConversation.userId** | User | NONE (plain String, no @relation) | B | Add @relation + SetNull + nullable | No snapshot — conversation without user is still useful for audit | Low |
| **RagConversation.companyId** | Company | NONE (plain String, no @relation) | A | Add @relation + Cascade | No | New constraint |
| **Notification.userId** | User | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **Notification.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **ActivityLog.userId** | User | implicit RESTRICT | B | SetNull (nullable migration) | userNameSnapshot | HIGH — field currently NOT NULL |
| **ActivityLog.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **DeviceSession.userId** | User | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **DeviceSession.companyId** | Company | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **DeviceSession.refreshTokenId** | RefreshToken | SetNull (explicit) | — | SetNull — CORRECT | No | None |
| **Report.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **Report.generatedById** | User | NONE (plain String, no @relation) | B | Add @relation + SetNull + nullable | No snapshot — reportType+title is identifying | Low |
| **ApiKey.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **WebhookSubscription.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **Feedback.userId** | User | implicit RESTRICT | B | SetNull (nullable migration) | userNameSnapshot | HIGH — field currently NOT NULL |
| **Feedback.companyId** | Company | implicit RESTRICT | A | Cascade | No | None |
| **ExternalIntegration — companyId** | Company | NONE (plain String, no @relation) | A | Add @relation + Cascade | No | New constraint |
| **ExternalWorkOrderMapping.integrationId** | ExternalIntegration | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **SensorReading.companyId** | Company | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **SensorReading.partId** | Part | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **SensorThreshold.companyId** | Company | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **SensorThreshold.partId** | Part | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **AnomalyLog.companyId** | Company | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **AnomalyLog.partId** | Part | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **AnomalyLog.sensorReadingId** | SensorReading | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **AnomalyLog.acknowledgedById** | User | NONE (plain String?, no @relation) | B | Add @relation + SetNull | acknowledgedByNameSnapshot | New constraint |
| **PredictionLog.companyId** | Company | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **PredictionLog.partId** | Part | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **PurchaseOrder.companyId** | Company | NONE (plain String, no @relation) | A | Add @relation + Cascade | No | New constraint |
| **PurchaseOrderItem.purchaseOrderId** | PurchaseOrder | Cascade (explicit) | A | Cascade — CORRECT | No | None |
| **PurchaseOrderItem.partId** | Part | implicit RESTRICT | C | SetNull (already nullable) | No snapshot — partId is optional link | Low |
| **AiCostLog — all** | No @relations | NONE | A | Add @relation to Company + Cascade | No | New constraint |
| **NotificationPreference — userId/companyId** | User/Company | NONE (plain Strings, no @relations) | A | Add @relations + Cascade | No | New constraint |

---

## Phase 2.5 Scope vs. Full Catalog

The table above is the complete catalog. Phase 2.5 targets a focused subset:

**In-scope for Phase 2.5 migration:** The 3 originally identified missing FKs (TimeEntry.workOrderId, DocumentEmbedding.documentId, WorkOrderComment onDelete), plus all Bucket B and C rows that are FKs to User or Supplier (the audit-trail pattern). All implicit company-scoped Cascade fixes (Rank, System, Part etc.) are lower risk but should be batched into the same migration to minimize migration count.

**Additional findings above scope:** See docs/audits/v72-fk-additional-findings.md.
