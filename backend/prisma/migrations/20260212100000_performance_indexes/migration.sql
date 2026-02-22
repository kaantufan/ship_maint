-- Performance indexes for hot query patterns
-- These supplement the RLS indexes added in the previous migration
-- NOTE: Using quoted camelCase column names to match Prisma schema (no @map directives)

-- Dashboard: pending maintenance records by company
CREATE INDEX IF NOT EXISTS idx_maintenance_records_company_pending
ON maintenance_records ("companyId", status) WHERE status = 'PENDING';

-- Dashboard: parts with upcoming maintenance date
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='parts' AND column_name='deletedAt') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_parts_company_next_maint ON parts ("companyId", "nextMaintenanceDate") WHERE "nextMaintenanceDate" IS NOT NULL AND "deletedAt" IS NULL';
  END IF;
END $$;

-- Dashboard / Inventory: low stock items (supports the raw query)
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='inventory_items' AND column_name='deletedAt') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_inventory_items_low_stock ON inventory_items ("companyId") WHERE "currentStock" <= "minimumStock" AND "deletedAt" IS NULL';
  END IF;
END $$;

-- Work orders: assigned user lookup (work order detail page)
DO $$ BEGIN
  IF to_regclass('public.work_orders') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_work_orders_assigned_to ON work_orders ("assignedToId", status) WHERE "deletedAt" IS NULL';
  END IF;
END $$;

-- Notifications: user's unread notifications (notification bell)
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
ON notifications ("userId", "createdAt" DESC) WHERE "isRead" = false;

-- Activity log: recent by company (dashboard activity feed)
CREATE INDEX IF NOT EXISTS idx_activity_logs_company_recent
ON activity_logs ("companyId", "createdAt" DESC);

-- Stock movements: by item (inventory detail page)
CREATE INDEX IF NOT EXISTS idx_stock_movements_item_recent
ON stock_movements ("inventoryItemId", "createdAt" DESC);

-- Parts: by system (facility detail page)
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='parts' AND column_name='deletedAt') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_parts_system_active ON parts ("systemId") WHERE "deletedAt" IS NULL';
  END IF;
END $$;

-- Systems: by facility (facility detail page)
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='systems' AND column_name='deletedAt') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_systems_facility_active ON systems ("facilityId") WHERE "deletedAt" IS NULL';
  END IF;
END $$;
