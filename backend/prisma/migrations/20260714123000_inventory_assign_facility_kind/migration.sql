-- Keep the enum value in a standalone forward-only migration.
ALTER TYPE "InventoryCommandKind" ADD VALUE IF NOT EXISTS 'ASSIGN_FACILITY';
