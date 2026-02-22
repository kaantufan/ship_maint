-- Add missing foreign key indexes for production query performance
-- These columns are used in JOIN/WHERE but lack indexes

-- MaintenanceRecord: performedById, approvedById
DO $$ BEGIN
  CREATE INDEX IF NOT EXISTS "idx_maintenance_records_performed_by" ON "maintenance_records" ("performedById");
  CREATE INDEX IF NOT EXISTS "idx_maintenance_records_approved_by" ON "maintenance_records" ("approvedById") WHERE "approvedById" IS NOT NULL;
EXCEPTION WHEN undefined_column THEN NULL;
END $$;

-- WorkOrder: createdById, completedById
DO $$ BEGIN
  IF to_regclass('public.work_orders') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS "idx_work_orders_created_by" ON "work_orders" ("createdById")';
    EXECUTE 'CREATE INDEX IF NOT EXISTS "idx_work_orders_completed_by" ON "work_orders" ("completedById") WHERE "completedById" IS NOT NULL';
  END IF;
EXCEPTION WHEN undefined_column THEN NULL;
END $$;

-- WorkOrderChecklist: completedById, workOrderId
DO $$ BEGIN
  IF to_regclass('public.work_order_checklists') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS "idx_work_order_checklists_completed_by" ON "work_order_checklists" ("completedById") WHERE "completedById" IS NOT NULL';
    EXECUTE 'CREATE INDEX IF NOT EXISTS "idx_work_order_checklists_work_order" ON "work_order_checklists" ("workOrderId")';
  END IF;
EXCEPTION WHEN undefined_column THEN NULL;
END $$;

-- RunningHoursLog: recordedById
DO $$ BEGIN
  IF to_regclass('public.running_hours_logs') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS "idx_running_hours_logs_recorded_by" ON "running_hours_logs" ("recordedById")';
  END IF;
EXCEPTION WHEN undefined_column THEN NULL;
END $$;

-- Document: uploadedById, maintenanceRecordId, facilityId, systemId, partId, workOrderId
DO $$ BEGIN
  CREATE INDEX IF NOT EXISTS "idx_documents_uploaded_by" ON "documents" ("uploadedById") WHERE "uploadedById" IS NOT NULL;
  CREATE INDEX IF NOT EXISTS "idx_documents_maintenance_record" ON "documents" ("maintenanceRecordId") WHERE "maintenanceRecordId" IS NOT NULL;
  CREATE INDEX IF NOT EXISTS "idx_documents_facility" ON "documents" ("facilityId") WHERE "facilityId" IS NOT NULL;
  CREATE INDEX IF NOT EXISTS "idx_documents_system" ON "documents" ("systemId") WHERE "systemId" IS NOT NULL;
  CREATE INDEX IF NOT EXISTS "idx_documents_part" ON "documents" ("partId") WHERE "partId" IS NOT NULL;
EXCEPTION WHEN undefined_column THEN NULL;
END $$;
DO $$ BEGIN
  CREATE INDEX IF NOT EXISTS "idx_documents_work_order" ON "documents" ("workOrderId") WHERE "workOrderId" IS NOT NULL;
EXCEPTION WHEN undefined_column THEN NULL;
END $$;

-- Photo: maintenanceRecordId
DO $$ BEGIN
  CREATE INDEX IF NOT EXISTS "idx_photos_maintenance_record" ON "photos" ("maintenanceRecordId");
EXCEPTION WHEN undefined_column THEN NULL;
END $$;

-- StockMovement: workOrderId, maintenanceRecordId
DO $$ BEGIN
  IF to_regclass('public.stock_movements') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS "idx_stock_movements_work_order" ON "stock_movements" ("workOrderId") WHERE "workOrderId" IS NOT NULL';
    EXECUTE 'CREATE INDEX IF NOT EXISTS "idx_stock_movements_maintenance_record" ON "stock_movements" ("maintenanceRecordId") WHERE "maintenanceRecordId" IS NOT NULL';
  END IF;
EXCEPTION WHEN undefined_column THEN NULL;
END $$;
