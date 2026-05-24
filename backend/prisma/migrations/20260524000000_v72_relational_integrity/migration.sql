-- V7.2 Phase 2.5 — Relational Integrity Refactor
-- Generated: 2026-05-24
-- DO NOT APPLY directly. Kaan applies via staging SSH tunnel first.
--
-- PRE-MIGRATION ORPHAN CHECK — run these before applying and verify all return 0:
--
-- TimeEntry orphan checks:
--   SELECT COUNT(*) FROM "time_entries" te LEFT JOIN "work_orders" wo ON te."workOrderId" = wo.id WHERE wo.id IS NULL;
--   SELECT COUNT(*) FROM "time_entries" te LEFT JOIN "users" u ON te."userId" = u.id WHERE u.id IS NULL;
--
-- DocumentEmbedding orphan checks:
--   SELECT COUNT(*) FROM "document_embeddings" de LEFT JOIN "documents" d ON de."documentId" = d.id WHERE de."documentId" IS NOT NULL AND d.id IS NULL;
--
-- WorkOrderComment orphan checks:
--   SELECT COUNT(*) FROM "work_order_comments" woc LEFT JOIN "users" u ON woc."userId" = u.id WHERE woc."userId" IS NOT NULL AND u.id IS NULL;
--
-- WorkOrderAudit orphan checks:
--   SELECT COUNT(*) FROM "work_order_audit" woa LEFT JOIN "work_orders" wo ON woa."workOrderId" = wo.id WHERE wo.id IS NULL;
--   SELECT COUNT(*) FROM "work_order_audit" woa LEFT JOIN "users" u ON woa."changedById" = u.id WHERE u.id IS NULL;
--
-- WorkOrder.approvedById orphan check:
--   SELECT COUNT(*) FROM "work_orders" wo LEFT JOIN "users" u ON wo."approvedById" = u.id WHERE wo."approvedById" IS NOT NULL AND u.id IS NULL;
--
-- WorkOrder.maintenanceRecordId orphan check:
--   SELECT COUNT(*) FROM "work_orders" wo LEFT JOIN "maintenance_records" mr ON wo."maintenanceRecordId" = mr.id WHERE wo."maintenanceRecordId" IS NOT NULL AND mr.id IS NULL;
--
-- InventoryItem.supplierId orphan check:
--   SELECT COUNT(*) FROM "inventory_items" ii LEFT JOIN "suppliers" s ON ii."supplierId" = s.id WHERE ii."supplierId" IS NOT NULL AND s.id IS NULL;
--
-- MaintenanceRecord.performedById orphan check:
--   SELECT COUNT(*) FROM "maintenance_records" mr LEFT JOIN "users" u ON mr."performedById" = u.id WHERE mr."performedById" IS NOT NULL AND u.id IS NULL;
--
-- ActivityLog.userId orphan check:
--   SELECT COUNT(*) FROM "activity_logs" al LEFT JOIN "users" u ON al."userId" = u.id WHERE al."userId" IS NOT NULL AND u.id IS NULL;
--
-- CLEANUP SQL listed above has been moved to the executable section below (Step 2.5).
-- The cleanup runs automatically inside the migration; verify counts above are 0 before
-- applying on production. If counts > 0, the cleanup will purge/null the orphans safely.

-- ============================================================
-- STEP 1: Add snapshot columns (nullable — safe on all rows)
-- ============================================================

-- WorkOrder snapshot columns
ALTER TABLE "work_orders"
  ADD COLUMN IF NOT EXISTS "approvedByNameSnapshot" TEXT,
  ADD COLUMN IF NOT EXISTS "facilityNameSnapshot" TEXT,
  ADD COLUMN IF NOT EXISTS "partNameSnapshot" TEXT,
  ADD COLUMN IF NOT EXISTS "assignedToNameSnapshot" TEXT,
  ADD COLUMN IF NOT EXISTS "createdByNameSnapshot" TEXT,
  ADD COLUMN IF NOT EXISTS "completedByNameSnapshot" TEXT;

-- WorkOrderChecklist snapshot
ALTER TABLE "work_order_checklists"
  ADD COLUMN IF NOT EXISTS "completedByNameSnapshot" TEXT;

-- WorkOrderComment snapshot + nullable userId
ALTER TABLE "work_order_comments"
  ADD COLUMN IF NOT EXISTS "userNameSnapshot" TEXT;

-- WorkOrderAudit snapshot + new FK columns
ALTER TABLE "work_order_audit"
  ADD COLUMN IF NOT EXISTS "changedByNameSnapshot" TEXT;

-- MaintenanceRecord snapshots
ALTER TABLE "maintenance_records"
  ADD COLUMN IF NOT EXISTS "performedByNameSnapshot" TEXT,
  ADD COLUMN IF NOT EXISTS "approvedByNameSnapshot" TEXT;

-- RunningHoursLog snapshot
ALTER TABLE "running_hours_logs"
  ADD COLUMN IF NOT EXISTS "recordedByNameSnapshot" TEXT;

-- InventoryItem supplier snapshot
ALTER TABLE "inventory_items"
  ADD COLUMN IF NOT EXISTS "supplierNameSnapshot" TEXT;

-- StockMovement snapshot
ALTER TABLE "stock_movements"
  ADD COLUMN IF NOT EXISTS "performedByNameSnapshot" TEXT;

-- Feedback snapshot
ALTER TABLE "feedback"
  ADD COLUMN IF NOT EXISTS "userNameSnapshot" TEXT;

-- ActivityLog snapshot
ALTER TABLE "activity_logs"
  ADD COLUMN IF NOT EXISTS "userNameSnapshot" TEXT;

-- TimeEntry snapshot
ALTER TABLE "time_entries"
  ADD COLUMN IF NOT EXISTS "userNameSnapshot" TEXT;

-- ============================================================
-- STEP 2: Make NOT NULL actor columns nullable
-- ============================================================

-- WorkOrder.createdById NOT NULL -> nullable
ALTER TABLE "work_orders" ALTER COLUMN "createdById" DROP NOT NULL;

-- MaintenanceRecord.performedById NOT NULL -> nullable
ALTER TABLE "maintenance_records" ALTER COLUMN "performedById" DROP NOT NULL;

-- RunningHoursLog.recordedById NOT NULL -> nullable
ALTER TABLE "running_hours_logs" ALTER COLUMN "recordedById" DROP NOT NULL;

-- StockMovement.performedById NOT NULL -> nullable
ALTER TABLE "stock_movements" ALTER COLUMN "performedById" DROP NOT NULL;

-- WorkOrderComment.userId NOT NULL -> nullable
ALTER TABLE "work_order_comments" ALTER COLUMN "userId" DROP NOT NULL;

-- WorkOrderAudit.changedById NOT NULL -> nullable
ALTER TABLE "work_order_audit" ALTER COLUMN "changedById" DROP NOT NULL;

-- ActivityLog.userId NOT NULL -> nullable
ALTER TABLE "activity_logs" ALTER COLUMN "userId" DROP NOT NULL;

-- Feedback.userId NOT NULL -> nullable
ALTER TABLE "feedback" ALTER COLUMN "userId" DROP NOT NULL;

-- TimeEntry.userId NOT NULL -> nullable
ALTER TABLE "time_entries" ALTER COLUMN "userId" DROP NOT NULL;

-- ============================================================
-- STEP 2.5: Orphan cleanup — runs before constraint adds
-- If the pre-migration checks above returned 0 this section is a no-op.
-- Idempotent: safe to run even when no orphans exist.
-- ============================================================

DELETE FROM "time_entries"
  WHERE "workOrderId" NOT IN (SELECT id FROM "work_orders");

UPDATE "time_entries"
  SET "userId" = NULL
  WHERE "userId" IS NOT NULL
    AND "userId" NOT IN (SELECT id FROM "users");

UPDATE "document_embeddings"
  SET "documentId" = NULL
  WHERE "documentId" IS NOT NULL
    AND "documentId" NOT IN (SELECT id FROM "documents");

DELETE FROM "document_embeddings"
  WHERE "companyId" NOT IN (SELECT id FROM "companies");

UPDATE "work_order_comments"
  SET "userId" = NULL
  WHERE "userId" IS NOT NULL
    AND "userId" NOT IN (SELECT id FROM "users");

UPDATE "work_order_audit"
  SET "changedById" = NULL
  WHERE "changedById" IS NOT NULL
    AND "changedById" NOT IN (SELECT id FROM "users");

DELETE FROM "work_order_audit"
  WHERE "workOrderId" NOT IN (SELECT id FROM "work_orders");

UPDATE "work_orders"
  SET "approvedById" = NULL
  WHERE "approvedById" IS NOT NULL
    AND "approvedById" NOT IN (SELECT id FROM "users");

UPDATE "work_orders"
  SET "maintenanceRecordId" = NULL
  WHERE "maintenanceRecordId" IS NOT NULL
    AND "maintenanceRecordId" NOT IN (SELECT id FROM "maintenance_records");

UPDATE "maintenance_records"
  SET "performedById" = NULL
  WHERE "performedById" IS NOT NULL
    AND "performedById" NOT IN (SELECT id FROM "users");

UPDATE "activity_logs"
  SET "userId" = NULL
  WHERE "userId" IS NOT NULL
    AND "userId" NOT IN (SELECT id FROM "users");

-- ============================================================
-- STEP 3: Drop old RESTRICT constraints and add new ones
-- ============================================================

-- Note: In PostgreSQL, implicit FK constraints created by Prisma are named
-- automatically. We use ALTER TABLE ... DROP CONSTRAINT + ADD CONSTRAINT.
-- The actual constraint names depend on the DB state; use \d tablename to verify.
-- The pattern below uses the standard Prisma naming convention.

-- User.company: RESTRICT -> Cascade
ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_companyId_fkey";
ALTER TABLE "users" ADD CONSTRAINT "users_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- User.invitedById: RESTRICT -> SetNull
ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_invitedById_fkey";
ALTER TABLE "users" ADD CONSTRAINT "users_invitedById_fkey"
  FOREIGN KEY ("invitedById") REFERENCES "users"("id") ON DELETE SET NULL;

-- Rank.company: RESTRICT -> Cascade
ALTER TABLE "ranks" DROP CONSTRAINT IF EXISTS "ranks_companyId_fkey";
ALTER TABLE "ranks" ADD CONSTRAINT "ranks_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- TenantDomain.company: RESTRICT -> Cascade
ALTER TABLE "tenant_domains" DROP CONSTRAINT IF EXISTS "tenant_domains_companyId_fkey";
ALTER TABLE "tenant_domains" ADD CONSTRAINT "tenant_domains_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- FacilityType.company: RESTRICT -> Cascade
ALTER TABLE "facility_types" DROP CONSTRAINT IF EXISTS "facility_types_companyId_fkey";
ALTER TABLE "facility_types" ADD CONSTRAINT "facility_types_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- FacilityAssignment.company: RESTRICT -> Cascade
ALTER TABLE "facility_assignments" DROP CONSTRAINT IF EXISTS "facility_assignments_companyId_fkey";
ALTER TABLE "facility_assignments" ADD CONSTRAINT "facility_assignments_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- PartAssignment.company: RESTRICT -> Cascade
ALTER TABLE "part_assignments" DROP CONSTRAINT IF EXISTS "part_assignments_companyId_fkey";
ALTER TABLE "part_assignments" ADD CONSTRAINT "part_assignments_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- Facility.company: RESTRICT -> Cascade
ALTER TABLE "facilities" DROP CONSTRAINT IF EXISTS "facilities_companyId_fkey";
ALTER TABLE "facilities" ADD CONSTRAINT "facilities_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- System.company: RESTRICT -> Cascade
ALTER TABLE "systems" DROP CONSTRAINT IF EXISTS "systems_companyId_fkey";
ALTER TABLE "systems" ADD CONSTRAINT "systems_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- Part.company: RESTRICT -> Cascade
ALTER TABLE "parts" DROP CONSTRAINT IF EXISTS "parts_companyId_fkey";
ALTER TABLE "parts" ADD CONSTRAINT "parts_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- MaintenanceType.company: RESTRICT -> Cascade
ALTER TABLE "maintenance_types" DROP CONSTRAINT IF EXISTS "maintenance_types_companyId_fkey";
ALTER TABLE "maintenance_types" ADD CONSTRAINT "maintenance_types_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- WorkOrder FKs (high-volume table — use NOT VALID + VALIDATE two-phase pattern)
-- Phase 1: add all work_orders FKs as NOT VALID (instant, no scan)
ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_companyId_fkey";
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE NOT VALID;

ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_facilityId_fkey";
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_facilityId_fkey"
  FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE SET NULL NOT VALID;

ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_systemId_fkey";
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_systemId_fkey"
  FOREIGN KEY ("systemId") REFERENCES "systems"("id") ON DELETE SET NULL NOT VALID;

ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_partId_fkey";
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_partId_fkey"
  FOREIGN KEY ("partId") REFERENCES "parts"("id") ON DELETE SET NULL NOT VALID;

ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_assignedToId_fkey";
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_assignedToId_fkey"
  FOREIGN KEY ("assignedToId") REFERENCES "users"("id") ON DELETE SET NULL NOT VALID;

ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_createdById_fkey";
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL NOT VALID;

ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_completedById_fkey";
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_completedById_fkey"
  FOREIGN KEY ("completedById") REFERENCES "users"("id") ON DELETE SET NULL NOT VALID;

ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_maintenanceRecordId_fkey";
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_maintenanceRecordId_fkey"
  FOREIGN KEY ("maintenanceRecordId") REFERENCES "maintenance_records"("id") ON DELETE SET NULL NOT VALID;

-- Add new WOApprovedBy FK (was plain String, no constraint) — idempotent + NOT VALID
DO $$ BEGIN
    ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_approvedById_fkey"
      FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE SET NULL NOT VALID;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- Phase 2: validate all work_orders FKs (full scan, SHARE lock only — allows concurrent writes)
ALTER TABLE "work_orders" VALIDATE CONSTRAINT "work_orders_companyId_fkey";
ALTER TABLE "work_orders" VALIDATE CONSTRAINT "work_orders_facilityId_fkey";
ALTER TABLE "work_orders" VALIDATE CONSTRAINT "work_orders_systemId_fkey";
ALTER TABLE "work_orders" VALIDATE CONSTRAINT "work_orders_partId_fkey";
ALTER TABLE "work_orders" VALIDATE CONSTRAINT "work_orders_assignedToId_fkey";
ALTER TABLE "work_orders" VALIDATE CONSTRAINT "work_orders_createdById_fkey";
ALTER TABLE "work_orders" VALIDATE CONSTRAINT "work_orders_completedById_fkey";
ALTER TABLE "work_orders" VALIDATE CONSTRAINT "work_orders_maintenanceRecordId_fkey";
ALTER TABLE "work_orders" VALIDATE CONSTRAINT "work_orders_approvedById_fkey";

-- WorkOrderChecklist
ALTER TABLE "work_order_checklists" DROP CONSTRAINT IF EXISTS "work_order_checklists_companyId_fkey";
ALTER TABLE "work_order_checklists" ADD CONSTRAINT "work_order_checklists_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

ALTER TABLE "work_order_checklists" DROP CONSTRAINT IF EXISTS "work_order_checklists_completedById_fkey";
ALTER TABLE "work_order_checklists" ADD CONSTRAINT "work_order_checklists_completedById_fkey"
  FOREIGN KEY ("completedById") REFERENCES "users"("id") ON DELETE SET NULL;

-- WorkOrderComment
ALTER TABLE "work_order_comments" DROP CONSTRAINT IF EXISTS "work_order_comments_companyId_fkey";
ALTER TABLE "work_order_comments" ADD CONSTRAINT "work_order_comments_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

ALTER TABLE "work_order_comments" DROP CONSTRAINT IF EXISTS "work_order_comments_userId_fkey";
ALTER TABLE "work_order_comments" ADD CONSTRAINT "work_order_comments_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL;

-- MaintenanceRecord
ALTER TABLE "maintenance_records" DROP CONSTRAINT IF EXISTS "maintenance_records_companyId_fkey";
ALTER TABLE "maintenance_records" ADD CONSTRAINT "maintenance_records_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

ALTER TABLE "maintenance_records" DROP CONSTRAINT IF EXISTS "maintenance_records_performedById_fkey";
ALTER TABLE "maintenance_records" ADD CONSTRAINT "maintenance_records_performedById_fkey"
  FOREIGN KEY ("performedById") REFERENCES "users"("id") ON DELETE SET NULL;

ALTER TABLE "maintenance_records" DROP CONSTRAINT IF EXISTS "maintenance_records_approvedById_fkey";
ALTER TABLE "maintenance_records" ADD CONSTRAINT "maintenance_records_approvedById_fkey"
  FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE SET NULL;

-- RunningHoursLog
ALTER TABLE "running_hours_logs" DROP CONSTRAINT IF EXISTS "running_hours_logs_companyId_fkey";
ALTER TABLE "running_hours_logs" ADD CONSTRAINT "running_hours_logs_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

ALTER TABLE "running_hours_logs" DROP CONSTRAINT IF EXISTS "running_hours_logs_recordedById_fkey";
ALTER TABLE "running_hours_logs" ADD CONSTRAINT "running_hours_logs_recordedById_fkey"
  FOREIGN KEY ("recordedById") REFERENCES "users"("id") ON DELETE SET NULL;

-- InventoryItem
ALTER TABLE "inventory_items" DROP CONSTRAINT IF EXISTS "inventory_items_companyId_fkey";
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

ALTER TABLE "inventory_items" DROP CONSTRAINT IF EXISTS "inventory_items_supplierId_fkey";
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_supplierId_fkey"
  FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE SET NULL;

-- BillOfMaterial
ALTER TABLE "bill_of_materials" DROP CONSTRAINT IF EXISTS "bill_of_materials_companyId_fkey";
ALTER TABLE "bill_of_materials" ADD CONSTRAINT "bill_of_materials_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- StockMovement
ALTER TABLE "stock_movements" DROP CONSTRAINT IF EXISTS "stock_movements_companyId_fkey";
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

ALTER TABLE "stock_movements" DROP CONSTRAINT IF EXISTS "stock_movements_maintenanceRecordId_fkey";
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_maintenanceRecordId_fkey"
  FOREIGN KEY ("maintenanceRecordId") REFERENCES "maintenance_records"("id") ON DELETE SET NULL;

ALTER TABLE "stock_movements" DROP CONSTRAINT IF EXISTS "stock_movements_workOrderId_fkey";
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_workOrderId_fkey"
  FOREIGN KEY ("workOrderId") REFERENCES "work_orders"("id") ON DELETE SET NULL;

ALTER TABLE "stock_movements" DROP CONSTRAINT IF EXISTS "stock_movements_performedById_fkey";
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_performedById_fkey"
  FOREIGN KEY ("performedById") REFERENCES "users"("id") ON DELETE SET NULL;

-- Supplier
ALTER TABLE "suppliers" DROP CONSTRAINT IF EXISTS "suppliers_companyId_fkey";
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- Document
ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_companyId_fkey";
ALTER TABLE "documents" ADD CONSTRAINT "documents_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_workOrderId_fkey";
ALTER TABLE "documents" ADD CONSTRAINT "documents_workOrderId_fkey"
  FOREIGN KEY ("workOrderId") REFERENCES "work_orders"("id") ON DELETE SET NULL;

-- Photo
ALTER TABLE "photos" DROP CONSTRAINT IF EXISTS "photos_companyId_fkey";
ALTER TABLE "photos" ADD CONSTRAINT "photos_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- DocumentTemplate
ALTER TABLE "document_templates" DROP CONSTRAINT IF EXISTS "document_templates_companyId_fkey";
ALTER TABLE "document_templates" ADD CONSTRAINT "document_templates_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- Certificate
ALTER TABLE "certificates" DROP CONSTRAINT IF EXISTS "certificates_companyId_fkey";
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- Survey
ALTER TABLE "surveys" DROP CONSTRAINT IF EXISTS "surveys_companyId_fkey";
ALTER TABLE "surveys" ADD CONSTRAINT "surveys_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- ComplianceFramework
ALTER TABLE "compliance_frameworks" DROP CONSTRAINT IF EXISTS "compliance_frameworks_companyId_fkey";
ALTER TABLE "compliance_frameworks" ADD CONSTRAINT "compliance_frameworks_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- ComplianceSection self-referential: RESTRICT -> Cascade
ALTER TABLE "compliance_sections" DROP CONSTRAINT IF EXISTS "compliance_sections_parentId_fkey";
ALTER TABLE "compliance_sections" ADD CONSTRAINT "compliance_sections_parentId_fkey"
  FOREIGN KEY ("parentId") REFERENCES "compliance_sections"("id") ON DELETE CASCADE;

-- ComplianceCheck
ALTER TABLE "compliance_checks" DROP CONSTRAINT IF EXISTS "compliance_checks_companyId_fkey";
ALTER TABLE "compliance_checks" ADD CONSTRAINT "compliance_checks_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- ChecklistTemplate
ALTER TABLE "checklist_templates" DROP CONSTRAINT IF EXISTS "checklist_templates_companyId_fkey";
ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- ChecklistResponse: add new FK to work_orders (idempotent)
DO $$ BEGIN
    ALTER TABLE "checklist_responses" ADD CONSTRAINT "checklist_responses_workOrderId_fkey"
      FOREIGN KEY ("workOrderId") REFERENCES "work_orders"("id") ON DELETE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- SLAConfig
ALTER TABLE "sla_configs" DROP CONSTRAINT IF EXISTS "sla_configs_companyId_fkey";
ALTER TABLE "sla_configs" ADD CONSTRAINT "sla_configs_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- WorkOrderSLA: add new FK to work_orders (idempotent)
DO $$ BEGIN
    ALTER TABLE "work_order_sla" ADD CONSTRAINT "work_order_sla_workOrderId_fkey"
      FOREIGN KEY ("workOrderId") REFERENCES "work_orders"("id") ON DELETE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- WorkOrderAudit: add new FKs (idempotent)
DO $$ BEGIN
    ALTER TABLE "work_order_audit" ADD CONSTRAINT "work_order_audit_workOrderId_fkey"
      FOREIGN KEY ("workOrderId") REFERENCES "work_orders"("id") ON DELETE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "work_order_audit" ADD CONSTRAINT "work_order_audit_changedById_fkey"
      FOREIGN KEY ("changedById") REFERENCES "users"("id") ON DELETE SET NULL;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "work_order_audit" ADD CONSTRAINT "work_order_audit_companyId_fkey"
      FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- DocumentEmbedding: add new FKs (idempotent)
DO $$ BEGIN
    ALTER TABLE "document_embeddings" ADD CONSTRAINT "document_embeddings_documentId_fkey"
      FOREIGN KEY ("documentId") REFERENCES "documents"("id") ON DELETE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "document_embeddings" ADD CONSTRAINT "document_embeddings_companyId_fkey"
      FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- RagConversation: add companyId FK (idempotent)
DO $$ BEGIN
    ALTER TABLE "rag_conversations" ADD CONSTRAINT "rag_conversations_companyId_fkey"
      FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- Notification
ALTER TABLE "notifications" DROP CONSTRAINT IF EXISTS "notifications_companyId_fkey";
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- NotificationPreference: add new FKs (idempotent)
DO $$ BEGIN
    ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_companyId_fkey"
      FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- ExternalIntegration: add companyId FK (idempotent)
DO $$ BEGIN
    ALTER TABLE "external_integrations" ADD CONSTRAINT "external_integrations_companyId_fkey"
      FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- ActivityLog (high-volume table — use NOT VALID + VALIDATE two-phase pattern)
-- Phase 1: add as NOT VALID (instant, no scan)
ALTER TABLE "activity_logs" DROP CONSTRAINT IF EXISTS "activity_logs_userId_fkey";
ALTER TABLE "activity_logs" ADD CONSTRAINT "activity_logs_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL NOT VALID;

ALTER TABLE "activity_logs" DROP CONSTRAINT IF EXISTS "activity_logs_companyId_fkey";
ALTER TABLE "activity_logs" ADD CONSTRAINT "activity_logs_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE NOT VALID;

-- Phase 2: validate activity_logs FKs (full scan, SHARE lock only — allows concurrent writes)
ALTER TABLE "activity_logs" VALIDATE CONSTRAINT "activity_logs_userId_fkey";
ALTER TABLE "activity_logs" VALIDATE CONSTRAINT "activity_logs_companyId_fkey";

-- Report
ALTER TABLE "reports" DROP CONSTRAINT IF EXISTS "reports_companyId_fkey";
ALTER TABLE "reports" ADD CONSTRAINT "reports_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- ApiKey
ALTER TABLE "api_keys" DROP CONSTRAINT IF EXISTS "api_keys_companyId_fkey";
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- WebhookSubscription
ALTER TABLE "webhook_subscriptions" DROP CONSTRAINT IF EXISTS "webhook_subscriptions_companyId_fkey";
ALTER TABLE "webhook_subscriptions" ADD CONSTRAINT "webhook_subscriptions_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

-- Feedback
ALTER TABLE "feedback" DROP CONSTRAINT IF EXISTS "feedback_companyId_fkey";
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;

ALTER TABLE "feedback" DROP CONSTRAINT IF EXISTS "feedback_userId_fkey";
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL;

-- TimeEntry: add new FKs (idempotent)
DO $$ BEGIN
    ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_companyId_fkey"
      FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_workOrderId_fkey"
      FOREIGN KEY ("workOrderId") REFERENCES "work_orders"("id") ON DELETE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- PurchaseOrder: add companyId FK (idempotent)
DO $$ BEGIN
    ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_companyId_fkey"
      FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;
