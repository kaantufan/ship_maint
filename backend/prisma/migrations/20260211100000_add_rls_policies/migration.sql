-- Row-Level Security (RLS) Policies
-- Defense-in-depth: Application layer (Prisma extension) + Database layer (RLS)
-- ====================================================================

-- 0a. Ensure tenant_domains table exists (may not have been created in earlier migrations)
CREATE TABLE IF NOT EXISTS "tenant_domains" (
    "id"           TEXT NOT NULL,
    "domain"       TEXT NOT NULL,
    "type"         TEXT NOT NULL DEFAULT 'custom',
    "isPrimary"    BOOLEAN NOT NULL DEFAULT false,
    "verified"     BOOLEAN NOT NULL DEFAULT false,
    "verifiedAt"   TIMESTAMP(3),
    "dnsChallenge" TEXT,
    "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "companyId"    TEXT NOT NULL,
    CONSTRAINT "tenant_domains_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "tenant_domains_domain_key" ON "tenant_domains"("domain");
CREATE INDEX IF NOT EXISTS "tenant_domains_companyId_idx" ON "tenant_domains"("companyId");

-- 0b. Add missing companyId columns to tables that were created without them.
--     On fresh CI databases these tables exist from earlier migrations but lack companyId.
--     We use DO blocks to add the column only if it doesn't already exist.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='systems' AND column_name='companyId') THEN
    ALTER TABLE "systems" ADD COLUMN "companyId" TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='parts' AND column_name='companyId') THEN
    ALTER TABLE "parts" ADD COLUMN "companyId" TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='maintenance_records' AND column_name='companyId') THEN
    ALTER TABLE "maintenance_records" ADD COLUMN "companyId" TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='part_assignments' AND column_name='companyId') THEN
    ALTER TABLE "part_assignments" ADD COLUMN "companyId" TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='facility_assignments' AND column_name='companyId') THEN
    ALTER TABLE "facility_assignments" ADD COLUMN "companyId" TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='stock_movements' AND column_name='companyId') THEN
    ALTER TABLE "stock_movements" ADD COLUMN "companyId" TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='photos' AND column_name='companyId') THEN
    ALTER TABLE "photos" ADD COLUMN "companyId" TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notifications' AND column_name='companyId') THEN
    ALTER TABLE "notifications" ADD COLUMN "companyId" TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='activity_logs' AND column_name='companyId') THEN
    ALTER TABLE "activity_logs" ADD COLUMN "companyId" TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='document_templates' AND column_name='companyId') THEN
    ALTER TABLE "document_templates" ADD COLUMN "companyId" TEXT;
  END IF;
END $$;

-- 1. Create a dedicated app role for tenant-scoped operations
-- The migration/admin role retains BYPASSRLS
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_tenant_role') THEN
        CREATE ROLE app_tenant_role NOLOGIN;
    END IF;
END $$;

-- Grant necessary table permissions to app_tenant_role
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_tenant_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_tenant_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_tenant_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app_tenant_role;

-- 2. Helper function: Set tenant context for the current transaction
CREATE OR REPLACE FUNCTION set_tenant_context(p_company_id TEXT)
RETURNS VOID AS $$
BEGIN
    PERFORM set_config('app.current_company_id', p_company_id, true); -- true = LOCAL (transaction-scoped)
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- 3. Helper function: Get current tenant ID (returns NULL if not set)
CREATE OR REPLACE FUNCTION get_current_company_id()
RETURNS TEXT AS $$
BEGIN
    RETURN NULLIF(current_setting('app.current_company_id', true), '');
EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
END;
$$ LANGUAGE plpgsql STABLE;

-- ====================================================================
-- 4. Enable RLS on all tenant-scoped tables
-- ====================================================================

-- Core tenant tables
ALTER TABLE ranks ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_domains ENABLE ROW LEVEL SECURITY;
ALTER TABLE facility_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE facility_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE part_assignments ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN IF to_regclass('public.refresh_tokens') IS NOT NULL THEN EXECUTE 'ALTER TABLE refresh_tokens ENABLE ROW LEVEL SECURITY'; END IF; END $$;

-- Facility hierarchy
ALTER TABLE facilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE systems ENABLE ROW LEVEL SECURITY;
ALTER TABLE parts ENABLE ROW LEVEL SECURITY;

-- Maintenance
ALTER TABLE maintenance_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE maintenance_records ENABLE ROW LEVEL SECURITY;

-- Work Orders
DO $$ BEGIN IF to_regclass('public.work_orders') IS NOT NULL THEN EXECUTE 'ALTER TABLE work_orders ENABLE ROW LEVEL SECURITY'; END IF; END $$;
DO $$ BEGIN IF to_regclass('public.work_order_checklists') IS NOT NULL THEN EXECUTE 'ALTER TABLE work_order_checklists ENABLE ROW LEVEL SECURITY'; END IF; END $$;

-- Inventory
ALTER TABLE inventory_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;

-- Documents & Photos
ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE photos ENABLE ROW LEVEL SECURITY;

-- Notifications & Logs
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity_logs ENABLE ROW LEVEL SECURITY;

-- Optional companyId tables
ALTER TABLE document_templates ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN IF to_regclass('public.login_attempts') IS NOT NULL THEN EXECUTE 'ALTER TABLE login_attempts ENABLE ROW LEVEL SECURITY'; END IF; END $$;

-- ====================================================================
-- 5. Force RLS for table owners too (prevents bypass by connection role)
--    Note: The migration role must have BYPASSRLS to run migrations
-- ====================================================================

ALTER TABLE ranks FORCE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
ALTER TABLE tenant_domains FORCE ROW LEVEL SECURITY;
ALTER TABLE facility_types FORCE ROW LEVEL SECURITY;
ALTER TABLE facility_assignments FORCE ROW LEVEL SECURITY;
ALTER TABLE part_assignments FORCE ROW LEVEL SECURITY;
DO $$ BEGIN IF to_regclass('public.refresh_tokens') IS NOT NULL THEN EXECUTE 'ALTER TABLE refresh_tokens FORCE ROW LEVEL SECURITY'; END IF; END $$;
ALTER TABLE facilities FORCE ROW LEVEL SECURITY;
ALTER TABLE systems FORCE ROW LEVEL SECURITY;
ALTER TABLE parts FORCE ROW LEVEL SECURITY;
ALTER TABLE maintenance_types FORCE ROW LEVEL SECURITY;
ALTER TABLE maintenance_records FORCE ROW LEVEL SECURITY;
DO $$ BEGIN IF to_regclass('public.work_orders') IS NOT NULL THEN EXECUTE 'ALTER TABLE work_orders FORCE ROW LEVEL SECURITY'; END IF; END $$;
DO $$ BEGIN IF to_regclass('public.work_order_checklists') IS NOT NULL THEN EXECUTE 'ALTER TABLE work_order_checklists FORCE ROW LEVEL SECURITY'; END IF; END $$;
ALTER TABLE inventory_items FORCE ROW LEVEL SECURITY;
ALTER TABLE stock_movements FORCE ROW LEVEL SECURITY;
ALTER TABLE suppliers FORCE ROW LEVEL SECURITY;
ALTER TABLE documents FORCE ROW LEVEL SECURITY;
ALTER TABLE photos FORCE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
ALTER TABLE activity_logs FORCE ROW LEVEL SECURITY;
ALTER TABLE document_templates FORCE ROW LEVEL SECURITY;
DO $$ BEGIN IF to_regclass('public.login_attempts') IS NOT NULL THEN EXECUTE 'ALTER TABLE login_attempts FORCE ROW LEVEL SECURITY'; END IF; END $$;

-- ====================================================================
-- 6. Create RLS Policies — tenant isolation
-- ====================================================================
-- Policy pattern:
--   SELECT/INSERT/UPDATE/DELETE: company_id = get_current_company_id()
--   When session var is NOT set → get_current_company_id() returns NULL → no rows match
--   Admin/system operations bypass via BYPASSRLS role attribute

-- Helper macro: Creates all 4 CRUD policies for a table
-- We use DO blocks since CREATE POLICY doesn't support loops

-- ─── ranks ─────────────────────────────────────────────────────────
CREATE POLICY tenant_isolation_select ON ranks FOR SELECT USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_insert ON ranks FOR INSERT WITH CHECK ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_update ON ranks FOR UPDATE USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_delete ON ranks FOR DELETE USING ("companyId" = get_current_company_id());

-- ─── users ─────────────────────────────────────────────────────────
CREATE POLICY tenant_isolation_select ON users FOR SELECT USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_insert ON users FOR INSERT WITH CHECK ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_update ON users FOR UPDATE USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_delete ON users FOR DELETE USING ("companyId" = get_current_company_id());

-- ─── tenant_domains ────────────────────────────────────────────────
CREATE POLICY tenant_isolation_select ON tenant_domains FOR SELECT USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_insert ON tenant_domains FOR INSERT WITH CHECK ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_update ON tenant_domains FOR UPDATE USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_delete ON tenant_domains FOR DELETE USING ("companyId" = get_current_company_id());

-- ─── facility_types ────────────────────────────────────────────────
CREATE POLICY tenant_isolation_select ON facility_types FOR SELECT USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_insert ON facility_types FOR INSERT WITH CHECK ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_update ON facility_types FOR UPDATE USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_delete ON facility_types FOR DELETE USING ("companyId" = get_current_company_id());

-- ─── facility_assignments ──────────────────────────────────────────
CREATE POLICY tenant_isolation_select ON facility_assignments FOR SELECT USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_insert ON facility_assignments FOR INSERT WITH CHECK ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_update ON facility_assignments FOR UPDATE USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_delete ON facility_assignments FOR DELETE USING ("companyId" = get_current_company_id());

-- ─── part_assignments ──────────────────────────────────────────────
CREATE POLICY tenant_isolation_select ON part_assignments FOR SELECT USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_insert ON part_assignments FOR INSERT WITH CHECK ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_update ON part_assignments FOR UPDATE USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_delete ON part_assignments FOR DELETE USING ("companyId" = get_current_company_id());

-- ─── refresh_tokens ────────────────────────────────────────────────
DO $$ BEGIN
  IF to_regclass('public.refresh_tokens') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='refresh_tokens' AND policyname='tenant_isolation_select') THEN
      EXECUTE 'CREATE POLICY tenant_isolation_select ON refresh_tokens FOR SELECT USING ("companyId" = get_current_company_id())';
      EXECUTE 'CREATE POLICY tenant_isolation_insert ON refresh_tokens FOR INSERT WITH CHECK ("companyId" = get_current_company_id())';
      EXECUTE 'CREATE POLICY tenant_isolation_update ON refresh_tokens FOR UPDATE USING ("companyId" = get_current_company_id())';
      EXECUTE 'CREATE POLICY tenant_isolation_delete ON refresh_tokens FOR DELETE USING ("companyId" = get_current_company_id())';
    END IF;
  END IF;
END $$;

-- ─── facilities ────────────────────────────────────────────────────
CREATE POLICY tenant_isolation_select ON facilities FOR SELECT USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_insert ON facilities FOR INSERT WITH CHECK ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_update ON facilities FOR UPDATE USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_delete ON facilities FOR DELETE USING ("companyId" = get_current_company_id());

-- ─── systems ───────────────────────────────────────────────────────
CREATE POLICY tenant_isolation_select ON systems FOR SELECT USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_insert ON systems FOR INSERT WITH CHECK ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_update ON systems FOR UPDATE USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_delete ON systems FOR DELETE USING ("companyId" = get_current_company_id());

-- ─── parts ─────────────────────────────────────────────────────────
CREATE POLICY tenant_isolation_select ON parts FOR SELECT USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_insert ON parts FOR INSERT WITH CHECK ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_update ON parts FOR UPDATE USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_delete ON parts FOR DELETE USING ("companyId" = get_current_company_id());

-- ─── maintenance_types ─────────────────────────────────────────────
CREATE POLICY tenant_isolation_select ON maintenance_types FOR SELECT USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_insert ON maintenance_types FOR INSERT WITH CHECK ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_update ON maintenance_types FOR UPDATE USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_delete ON maintenance_types FOR DELETE USING ("companyId" = get_current_company_id());

-- ─── maintenance_records ───────────────────────────────────────────
CREATE POLICY tenant_isolation_select ON maintenance_records FOR SELECT USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_insert ON maintenance_records FOR INSERT WITH CHECK ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_update ON maintenance_records FOR UPDATE USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_delete ON maintenance_records FOR DELETE USING ("companyId" = get_current_company_id());

-- ─── work_orders ───────────────────────────────────────────────────
DO $$ BEGIN
  IF to_regclass('public.work_orders') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='work_orders' AND policyname='tenant_isolation_select') THEN
      EXECUTE 'CREATE POLICY tenant_isolation_select ON work_orders FOR SELECT USING ("companyId" = get_current_company_id())';
      EXECUTE 'CREATE POLICY tenant_isolation_insert ON work_orders FOR INSERT WITH CHECK ("companyId" = get_current_company_id())';
      EXECUTE 'CREATE POLICY tenant_isolation_update ON work_orders FOR UPDATE USING ("companyId" = get_current_company_id())';
      EXECUTE 'CREATE POLICY tenant_isolation_delete ON work_orders FOR DELETE USING ("companyId" = get_current_company_id())';
    END IF;
  END IF;
END $$;

-- ─── work_order_checklists ─────────────────────────────────────────
DO $$ BEGIN
  IF to_regclass('public.work_order_checklists') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='work_order_checklists' AND policyname='tenant_isolation_select') THEN
      EXECUTE 'CREATE POLICY tenant_isolation_select ON work_order_checklists FOR SELECT USING ("companyId" = get_current_company_id())';
      EXECUTE 'CREATE POLICY tenant_isolation_insert ON work_order_checklists FOR INSERT WITH CHECK ("companyId" = get_current_company_id())';
      EXECUTE 'CREATE POLICY tenant_isolation_update ON work_order_checklists FOR UPDATE USING ("companyId" = get_current_company_id())';
      EXECUTE 'CREATE POLICY tenant_isolation_delete ON work_order_checklists FOR DELETE USING ("companyId" = get_current_company_id())';
    END IF;
  END IF;
END $$;

-- ─── inventory_items ───────────────────────────────────────────────
CREATE POLICY tenant_isolation_select ON inventory_items FOR SELECT USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_insert ON inventory_items FOR INSERT WITH CHECK ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_update ON inventory_items FOR UPDATE USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_delete ON inventory_items FOR DELETE USING ("companyId" = get_current_company_id());

-- ─── stock_movements ───────────────────────────────────────────────
CREATE POLICY tenant_isolation_select ON stock_movements FOR SELECT USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_insert ON stock_movements FOR INSERT WITH CHECK ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_update ON stock_movements FOR UPDATE USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_delete ON stock_movements FOR DELETE USING ("companyId" = get_current_company_id());

-- ─── suppliers ─────────────────────────────────────────────────────
CREATE POLICY tenant_isolation_select ON suppliers FOR SELECT USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_insert ON suppliers FOR INSERT WITH CHECK ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_update ON suppliers FOR UPDATE USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_delete ON suppliers FOR DELETE USING ("companyId" = get_current_company_id());

-- ─── documents ─────────────────────────────────────────────────────
CREATE POLICY tenant_isolation_select ON documents FOR SELECT USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_insert ON documents FOR INSERT WITH CHECK ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_update ON documents FOR UPDATE USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_delete ON documents FOR DELETE USING ("companyId" = get_current_company_id());

-- ─── photos ────────────────────────────────────────────────────────
CREATE POLICY tenant_isolation_select ON photos FOR SELECT USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_insert ON photos FOR INSERT WITH CHECK ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_update ON photos FOR UPDATE USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_delete ON photos FOR DELETE USING ("companyId" = get_current_company_id());

-- ─── notifications ─────────────────────────────────────────────────
CREATE POLICY tenant_isolation_select ON notifications FOR SELECT USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_insert ON notifications FOR INSERT WITH CHECK ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_update ON notifications FOR UPDATE USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_delete ON notifications FOR DELETE USING ("companyId" = get_current_company_id());

-- ─── activity_logs ─────────────────────────────────────────────────
CREATE POLICY tenant_isolation_select ON activity_logs FOR SELECT USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_insert ON activity_logs FOR INSERT WITH CHECK ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_update ON activity_logs FOR UPDATE USING ("companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_delete ON activity_logs FOR DELETE USING ("companyId" = get_current_company_id());

-- ─── document_templates (nullable companyId) ───────────────────────
-- Allow access to global templates (companyId IS NULL) OR own company templates
CREATE POLICY tenant_isolation_select ON document_templates FOR SELECT
    USING ("companyId" IS NULL OR "companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_insert ON document_templates FOR INSERT
    WITH CHECK ("companyId" IS NULL OR "companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_update ON document_templates FOR UPDATE
    USING ("companyId" IS NULL OR "companyId" = get_current_company_id());
CREATE POLICY tenant_isolation_delete ON document_templates FOR DELETE
    USING ("companyId" IS NULL OR "companyId" = get_current_company_id());

-- ─── login_attempts (nullable companyId) ───────────────────────────
DO $$ BEGIN
  IF to_regclass('public.login_attempts') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='login_attempts' AND policyname='tenant_isolation_select') THEN
      EXECUTE 'CREATE POLICY tenant_isolation_select ON login_attempts FOR SELECT USING ("companyId" IS NULL OR "companyId" = get_current_company_id())';
      EXECUTE 'CREATE POLICY tenant_isolation_insert ON login_attempts FOR INSERT WITH CHECK (TRUE)';
      EXECUTE 'CREATE POLICY tenant_isolation_update ON login_attempts FOR UPDATE USING ("companyId" IS NULL OR "companyId" = get_current_company_id())';
      EXECUTE 'CREATE POLICY tenant_isolation_delete ON login_attempts FOR DELETE USING ("companyId" IS NULL OR "companyId" = get_current_company_id())';
    END IF;
  END IF;
END $$;

-- ====================================================================
-- 7. Performance indexes for RLS policy evaluation
-- ====================================================================
-- Most tables already have @@index([companyId]) from Prisma schema.
-- Add composite indexes for commonly filtered + company scoped queries:

CREATE INDEX IF NOT EXISTS idx_users_company_email ON users("companyId", email);
CREATE INDEX IF NOT EXISTS idx_facilities_company_active ON facilities("companyId", "isActive");
DO $$ BEGIN IF to_regclass('public.work_orders') IS NOT NULL THEN EXECUTE 'CREATE INDEX IF NOT EXISTS idx_work_orders_company_status_due ON work_orders("companyId", status, "dueDate")'; END IF; END $$;
CREATE INDEX IF NOT EXISTS idx_maintenance_records_company_status ON maintenance_records("companyId", status);
CREATE INDEX IF NOT EXISTS idx_inventory_company_stock ON inventory_items("companyId", "currentStock");
CREATE INDEX IF NOT EXISTS idx_notifications_company_user_read ON notifications("companyId", "userId", "isRead");

-- ====================================================================
-- 8. Grant execute on helper functions
-- ====================================================================
GRANT EXECUTE ON FUNCTION set_tenant_context(TEXT) TO app_tenant_role;
GRANT EXECUTE ON FUNCTION get_current_company_id() TO app_tenant_role;
