-- ROLLBACK ASSISTANT — review before applying. Best-effort reversal of migration.sql.
-- Run against staging copy FIRST. This script does not guarantee a clean Prisma state.
-- After applying, run: npx prisma migrate resolve --rolled-back 20260524000000_v72_relational_integrity
--
-- Generated: 2026-05-24
-- Covers: V7.2 Phase 2.5 — Relational Integrity Refactor
-- ============================================================

-- ============================================================
-- STEP R1: Drop net-new FK constraints (idempotent)
-- These constraints did not exist before Phase 2.5
-- ============================================================

ALTER TABLE "time_entries" DROP CONSTRAINT IF EXISTS "time_entries_workOrderId_fkey";
ALTER TABLE "time_entries" DROP CONSTRAINT IF EXISTS "time_entries_userId_fkey";
ALTER TABLE "time_entries" DROP CONSTRAINT IF EXISTS "time_entries_companyId_fkey";

ALTER TABLE "document_embeddings" DROP CONSTRAINT IF EXISTS "document_embeddings_documentId_fkey";
ALTER TABLE "document_embeddings" DROP CONSTRAINT IF EXISTS "document_embeddings_companyId_fkey";

ALTER TABLE "work_order_audit" DROP CONSTRAINT IF EXISTS "work_order_audit_workOrderId_fkey";
ALTER TABLE "work_order_audit" DROP CONSTRAINT IF EXISTS "work_order_audit_changedById_fkey";
ALTER TABLE "work_order_audit" DROP CONSTRAINT IF EXISTS "work_order_audit_companyId_fkey";

ALTER TABLE "checklist_responses" DROP CONSTRAINT IF EXISTS "checklist_responses_workOrderId_fkey";

ALTER TABLE "work_order_sla" DROP CONSTRAINT IF EXISTS "work_order_sla_workOrderId_fkey";

ALTER TABLE "rag_conversations" DROP CONSTRAINT IF EXISTS "rag_conversations_companyId_fkey";

ALTER TABLE "notification_preferences" DROP CONSTRAINT IF EXISTS "notification_preferences_userId_fkey";
ALTER TABLE "notification_preferences" DROP CONSTRAINT IF EXISTS "notification_preferences_companyId_fkey";

ALTER TABLE "external_integrations" DROP CONSTRAINT IF EXISTS "external_integrations_companyId_fkey";

ALTER TABLE "purchase_orders" DROP CONSTRAINT IF EXISTS "purchase_orders_companyId_fkey";

ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_approvedById_fkey";

-- ============================================================
-- STEP R2: Restore original RESTRICT semantics on FKs that
-- were changed to SET NULL or CASCADE in Phase 2.5.
-- CAUTION: Re-adding RESTRICT after data mutation may fail if
-- orphaned rows now exist (the cleanup in migration.sql may
-- have nulled/deleted rows). Verify FK referential integrity
-- before re-adding RESTRICT.
-- ============================================================

-- users.companyId: CASCADE -> RESTRICT
ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_companyId_fkey";
ALTER TABLE "users" ADD CONSTRAINT "users_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- users.invitedById: SET NULL -> RESTRICT
ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_invitedById_fkey";
ALTER TABLE "users" ADD CONSTRAINT "users_invitedById_fkey"
  FOREIGN KEY ("invitedById") REFERENCES "users"("id") ON DELETE RESTRICT;

-- ranks.companyId: CASCADE -> RESTRICT
ALTER TABLE "ranks" DROP CONSTRAINT IF EXISTS "ranks_companyId_fkey";
ALTER TABLE "ranks" ADD CONSTRAINT "ranks_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- tenant_domains.companyId: CASCADE -> RESTRICT
ALTER TABLE "tenant_domains" DROP CONSTRAINT IF EXISTS "tenant_domains_companyId_fkey";
ALTER TABLE "tenant_domains" ADD CONSTRAINT "tenant_domains_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- facility_types.companyId: CASCADE -> RESTRICT
ALTER TABLE "facility_types" DROP CONSTRAINT IF EXISTS "facility_types_companyId_fkey";
ALTER TABLE "facility_types" ADD CONSTRAINT "facility_types_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- facility_assignments.companyId: CASCADE -> RESTRICT
ALTER TABLE "facility_assignments" DROP CONSTRAINT IF EXISTS "facility_assignments_companyId_fkey";
ALTER TABLE "facility_assignments" ADD CONSTRAINT "facility_assignments_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- part_assignments.companyId: CASCADE -> RESTRICT
ALTER TABLE "part_assignments" DROP CONSTRAINT IF EXISTS "part_assignments_companyId_fkey";
ALTER TABLE "part_assignments" ADD CONSTRAINT "part_assignments_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- facilities.companyId: CASCADE -> RESTRICT
ALTER TABLE "facilities" DROP CONSTRAINT IF EXISTS "facilities_companyId_fkey";
ALTER TABLE "facilities" ADD CONSTRAINT "facilities_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- systems.companyId: CASCADE -> RESTRICT
ALTER TABLE "systems" DROP CONSTRAINT IF EXISTS "systems_companyId_fkey";
ALTER TABLE "systems" ADD CONSTRAINT "systems_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- parts.companyId: CASCADE -> RESTRICT
ALTER TABLE "parts" DROP CONSTRAINT IF EXISTS "parts_companyId_fkey";
ALTER TABLE "parts" ADD CONSTRAINT "parts_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- maintenance_types.companyId: CASCADE -> RESTRICT
ALTER TABLE "maintenance_types" DROP CONSTRAINT IF EXISTS "maintenance_types_companyId_fkey";
ALTER TABLE "maintenance_types" ADD CONSTRAINT "maintenance_types_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- work_orders FKs: SET NULL / CASCADE -> RESTRICT
ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_companyId_fkey";
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_facilityId_fkey";
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_facilityId_fkey"
  FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE RESTRICT;

ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_systemId_fkey";
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_systemId_fkey"
  FOREIGN KEY ("systemId") REFERENCES "systems"("id") ON DELETE RESTRICT;

ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_partId_fkey";
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_partId_fkey"
  FOREIGN KEY ("partId") REFERENCES "parts"("id") ON DELETE RESTRICT;

ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_assignedToId_fkey";
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_assignedToId_fkey"
  FOREIGN KEY ("assignedToId") REFERENCES "users"("id") ON DELETE RESTRICT;

ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_createdById_fkey";
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT;

ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_completedById_fkey";
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_completedById_fkey"
  FOREIGN KEY ("completedById") REFERENCES "users"("id") ON DELETE RESTRICT;

ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_maintenanceRecordId_fkey";
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_maintenanceRecordId_fkey"
  FOREIGN KEY ("maintenanceRecordId") REFERENCES "maintenance_records"("id") ON DELETE RESTRICT;

-- work_order_checklists FKs: CASCADE/SET NULL -> RESTRICT
ALTER TABLE "work_order_checklists" DROP CONSTRAINT IF EXISTS "work_order_checklists_companyId_fkey";
ALTER TABLE "work_order_checklists" ADD CONSTRAINT "work_order_checklists_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

ALTER TABLE "work_order_checklists" DROP CONSTRAINT IF EXISTS "work_order_checklists_completedById_fkey";
ALTER TABLE "work_order_checklists" ADD CONSTRAINT "work_order_checklists_completedById_fkey"
  FOREIGN KEY ("completedById") REFERENCES "users"("id") ON DELETE RESTRICT;

-- work_order_comments FKs: CASCADE/SET NULL -> RESTRICT
ALTER TABLE "work_order_comments" DROP CONSTRAINT IF EXISTS "work_order_comments_companyId_fkey";
ALTER TABLE "work_order_comments" ADD CONSTRAINT "work_order_comments_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

ALTER TABLE "work_order_comments" DROP CONSTRAINT IF EXISTS "work_order_comments_userId_fkey";
ALTER TABLE "work_order_comments" ADD CONSTRAINT "work_order_comments_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT;

-- maintenance_records FKs: CASCADE/SET NULL -> RESTRICT
ALTER TABLE "maintenance_records" DROP CONSTRAINT IF EXISTS "maintenance_records_companyId_fkey";
ALTER TABLE "maintenance_records" ADD CONSTRAINT "maintenance_records_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

ALTER TABLE "maintenance_records" DROP CONSTRAINT IF EXISTS "maintenance_records_performedById_fkey";
ALTER TABLE "maintenance_records" ADD CONSTRAINT "maintenance_records_performedById_fkey"
  FOREIGN KEY ("performedById") REFERENCES "users"("id") ON DELETE RESTRICT;

ALTER TABLE "maintenance_records" DROP CONSTRAINT IF EXISTS "maintenance_records_approvedById_fkey";
ALTER TABLE "maintenance_records" ADD CONSTRAINT "maintenance_records_approvedById_fkey"
  FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE RESTRICT;

-- running_hours_logs FKs: CASCADE/SET NULL -> RESTRICT
ALTER TABLE "running_hours_logs" DROP CONSTRAINT IF EXISTS "running_hours_logs_companyId_fkey";
ALTER TABLE "running_hours_logs" ADD CONSTRAINT "running_hours_logs_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

ALTER TABLE "running_hours_logs" DROP CONSTRAINT IF EXISTS "running_hours_logs_recordedById_fkey";
ALTER TABLE "running_hours_logs" ADD CONSTRAINT "running_hours_logs_recordedById_fkey"
  FOREIGN KEY ("recordedById") REFERENCES "users"("id") ON DELETE RESTRICT;

-- inventory_items FKs: CASCADE/SET NULL -> RESTRICT
ALTER TABLE "inventory_items" DROP CONSTRAINT IF EXISTS "inventory_items_companyId_fkey";
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

ALTER TABLE "inventory_items" DROP CONSTRAINT IF EXISTS "inventory_items_supplierId_fkey";
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_supplierId_fkey"
  FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT;

-- bill_of_materials: CASCADE -> RESTRICT
ALTER TABLE "bill_of_materials" DROP CONSTRAINT IF EXISTS "bill_of_materials_companyId_fkey";
ALTER TABLE "bill_of_materials" ADD CONSTRAINT "bill_of_materials_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- stock_movements FKs: CASCADE/SET NULL -> RESTRICT
ALTER TABLE "stock_movements" DROP CONSTRAINT IF EXISTS "stock_movements_companyId_fkey";
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

ALTER TABLE "stock_movements" DROP CONSTRAINT IF EXISTS "stock_movements_maintenanceRecordId_fkey";
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_maintenanceRecordId_fkey"
  FOREIGN KEY ("maintenanceRecordId") REFERENCES "maintenance_records"("id") ON DELETE RESTRICT;

ALTER TABLE "stock_movements" DROP CONSTRAINT IF EXISTS "stock_movements_workOrderId_fkey";
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_workOrderId_fkey"
  FOREIGN KEY ("workOrderId") REFERENCES "work_orders"("id") ON DELETE RESTRICT;

ALTER TABLE "stock_movements" DROP CONSTRAINT IF EXISTS "stock_movements_performedById_fkey";
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_performedById_fkey"
  FOREIGN KEY ("performedById") REFERENCES "users"("id") ON DELETE RESTRICT;

-- suppliers: CASCADE -> RESTRICT
ALTER TABLE "suppliers" DROP CONSTRAINT IF EXISTS "suppliers_companyId_fkey";
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- documents FKs: CASCADE/SET NULL -> RESTRICT
ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_companyId_fkey";
ALTER TABLE "documents" ADD CONSTRAINT "documents_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_workOrderId_fkey";
ALTER TABLE "documents" ADD CONSTRAINT "documents_workOrderId_fkey"
  FOREIGN KEY ("workOrderId") REFERENCES "work_orders"("id") ON DELETE RESTRICT;

-- photos: CASCADE -> RESTRICT
ALTER TABLE "photos" DROP CONSTRAINT IF EXISTS "photos_companyId_fkey";
ALTER TABLE "photos" ADD CONSTRAINT "photos_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- document_templates: CASCADE -> RESTRICT
ALTER TABLE "document_templates" DROP CONSTRAINT IF EXISTS "document_templates_companyId_fkey";
ALTER TABLE "document_templates" ADD CONSTRAINT "document_templates_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- certificates: CASCADE -> RESTRICT
ALTER TABLE "certificates" DROP CONSTRAINT IF EXISTS "certificates_companyId_fkey";
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- surveys: CASCADE -> RESTRICT
ALTER TABLE "surveys" DROP CONSTRAINT IF EXISTS "surveys_companyId_fkey";
ALTER TABLE "surveys" ADD CONSTRAINT "surveys_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- compliance_frameworks: CASCADE -> RESTRICT
ALTER TABLE "compliance_frameworks" DROP CONSTRAINT IF EXISTS "compliance_frameworks_companyId_fkey";
ALTER TABLE "compliance_frameworks" ADD CONSTRAINT "compliance_frameworks_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- compliance_sections self-ref: CASCADE -> RESTRICT
ALTER TABLE "compliance_sections" DROP CONSTRAINT IF EXISTS "compliance_sections_parentId_fkey";
ALTER TABLE "compliance_sections" ADD CONSTRAINT "compliance_sections_parentId_fkey"
  FOREIGN KEY ("parentId") REFERENCES "compliance_sections"("id") ON DELETE RESTRICT;

-- compliance_checks: CASCADE -> RESTRICT
ALTER TABLE "compliance_checks" DROP CONSTRAINT IF EXISTS "compliance_checks_companyId_fkey";
ALTER TABLE "compliance_checks" ADD CONSTRAINT "compliance_checks_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- checklist_templates: CASCADE -> RESTRICT
ALTER TABLE "checklist_templates" DROP CONSTRAINT IF EXISTS "checklist_templates_companyId_fkey";
ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- sla_configs: CASCADE -> RESTRICT
ALTER TABLE "sla_configs" DROP CONSTRAINT IF EXISTS "sla_configs_companyId_fkey";
ALTER TABLE "sla_configs" ADD CONSTRAINT "sla_configs_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- notifications: CASCADE -> RESTRICT
ALTER TABLE "notifications" DROP CONSTRAINT IF EXISTS "notifications_companyId_fkey";
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- activity_logs FKs: CASCADE/SET NULL -> RESTRICT
ALTER TABLE "activity_logs" DROP CONSTRAINT IF EXISTS "activity_logs_userId_fkey";
ALTER TABLE "activity_logs" ADD CONSTRAINT "activity_logs_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT;

ALTER TABLE "activity_logs" DROP CONSTRAINT IF EXISTS "activity_logs_companyId_fkey";
ALTER TABLE "activity_logs" ADD CONSTRAINT "activity_logs_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- reports: CASCADE -> RESTRICT
ALTER TABLE "reports" DROP CONSTRAINT IF EXISTS "reports_companyId_fkey";
ALTER TABLE "reports" ADD CONSTRAINT "reports_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- api_keys: CASCADE -> RESTRICT
ALTER TABLE "api_keys" DROP CONSTRAINT IF EXISTS "api_keys_companyId_fkey";
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- webhook_subscriptions: CASCADE -> RESTRICT
ALTER TABLE "webhook_subscriptions" DROP CONSTRAINT IF EXISTS "webhook_subscriptions_companyId_fkey";
ALTER TABLE "webhook_subscriptions" ADD CONSTRAINT "webhook_subscriptions_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

-- feedback FKs: CASCADE/SET NULL -> RESTRICT
ALTER TABLE "feedback" DROP CONSTRAINT IF EXISTS "feedback_companyId_fkey";
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;

ALTER TABLE "feedback" DROP CONSTRAINT IF EXISTS "feedback_userId_fkey";
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT;

-- ============================================================
-- STEP R3: Restore NOT NULL constraints on actor columns
-- that were made nullable in Phase 2.5.
-- CAUTION: These will fail if any rows now have NULL values
-- (the orphan cleanup in migration.sql may have set NULLs).
-- Verify with SELECT COUNT(*) WHERE col IS NULL first.
-- ============================================================

-- WorkOrder.createdById: nullable -> NOT NULL
ALTER TABLE "work_orders" ALTER COLUMN "createdById" SET NOT NULL;

-- MaintenanceRecord.performedById: nullable -> NOT NULL
ALTER TABLE "maintenance_records" ALTER COLUMN "performedById" SET NOT NULL;

-- RunningHoursLog.recordedById: nullable -> NOT NULL
ALTER TABLE "running_hours_logs" ALTER COLUMN "recordedById" SET NOT NULL;

-- StockMovement.performedById: nullable -> NOT NULL
ALTER TABLE "stock_movements" ALTER COLUMN "performedById" SET NOT NULL;

-- WorkOrderComment.userId: nullable -> NOT NULL
ALTER TABLE "work_order_comments" ALTER COLUMN "userId" SET NOT NULL;

-- WorkOrderAudit.changedById: nullable -> NOT NULL
ALTER TABLE "work_order_audit" ALTER COLUMN "changedById" SET NOT NULL;

-- ActivityLog.userId: nullable -> NOT NULL
ALTER TABLE "activity_logs" ALTER COLUMN "userId" SET NOT NULL;

-- Feedback.userId: nullable -> NOT NULL
ALTER TABLE "feedback" ALTER COLUMN "userId" SET NOT NULL;

-- TimeEntry.userId: nullable -> NOT NULL
ALTER TABLE "time_entries" ALTER COLUMN "userId" SET NOT NULL;

-- ============================================================
-- STEP R4: Drop snapshot columns added in Phase 2.5
-- ============================================================

ALTER TABLE "work_orders"
  DROP COLUMN IF EXISTS "approvedByNameSnapshot",
  DROP COLUMN IF EXISTS "facilityNameSnapshot",
  DROP COLUMN IF EXISTS "partNameSnapshot",
  DROP COLUMN IF EXISTS "assignedToNameSnapshot",
  DROP COLUMN IF EXISTS "createdByNameSnapshot",
  DROP COLUMN IF EXISTS "completedByNameSnapshot";

ALTER TABLE "work_order_checklists"
  DROP COLUMN IF EXISTS "completedByNameSnapshot";

ALTER TABLE "work_order_comments"
  DROP COLUMN IF EXISTS "userNameSnapshot";

ALTER TABLE "work_order_audit"
  DROP COLUMN IF EXISTS "changedByNameSnapshot";

ALTER TABLE "maintenance_records"
  DROP COLUMN IF EXISTS "performedByNameSnapshot",
  DROP COLUMN IF EXISTS "approvedByNameSnapshot";

ALTER TABLE "running_hours_logs"
  DROP COLUMN IF EXISTS "recordedByNameSnapshot";

ALTER TABLE "inventory_items"
  DROP COLUMN IF EXISTS "supplierNameSnapshot";

ALTER TABLE "stock_movements"
  DROP COLUMN IF EXISTS "performedByNameSnapshot";

ALTER TABLE "feedback"
  DROP COLUMN IF EXISTS "userNameSnapshot";

ALTER TABLE "activity_logs"
  DROP COLUMN IF EXISTS "userNameSnapshot";

ALTER TABLE "time_entries"
  DROP COLUMN IF EXISTS "userNameSnapshot";
