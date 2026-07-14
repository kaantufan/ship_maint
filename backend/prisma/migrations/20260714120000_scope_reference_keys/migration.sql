-- CP2 inventory scope: same-tenant reference keys only.
-- These unique indexes are prerequisites for the composite foreign keys in the
-- following expansion stage. No operational data is changed here.
CREATE UNIQUE INDEX IF NOT EXISTS "facilities_id_companyId_key"
    ON "facilities" ("id", "companyId");

CREATE UNIQUE INDEX IF NOT EXISTS "inventory_items_id_companyId_key"
    ON "inventory_items" ("id", "companyId");

CREATE UNIQUE INDEX IF NOT EXISTS "parts_id_companyId_key"
    ON "parts" ("id", "companyId");
