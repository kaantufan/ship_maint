-- Package pricing (owner decision 2026-12-07): plans limit operation users,
-- equipment, storage and a fixed monthly AI pool; sites are unlimited on paid
-- plans. Columns are nullable and additive (NULL = plan default).
--
-- Data rule: nothing is deleted and no user, site or session is closed. User
-- limits only go up to the new plan default (GREATEST), never down; existing
-- per-user AI overrides are frozen into an equivalent workspace pool.
-- Equipment and AI caps are new: a workspace already above its plan's equipment
-- cap or new AI pool keeps all its data but cannot add more until an operator
-- raises its override. List those workspaces before deploy
-- (docs/runbooks/musteri-paket-ayari.md, "Paket fiyatlandırmasının ilk deploy'undan önce").
--
-- Rollback:
--   DROP INDEX "companies_taxId_idx";
--   ALTER TABLE "companies" DROP COLUMN "maxEquipment", DROP COLUMN "maxStorageMB", DROP COLUMN "taxId";
--   ALTER TABLE "ai_usage_quotas" DROP COLUMN "aiAssistsMonthlyPool";
--   (raised "maxUsers" values are not lowered back; they only widen access.)
ALTER TABLE "companies"
    ADD COLUMN "maxEquipment" INTEGER,
    ADD COLUMN "maxStorageMB" INTEGER,
    ADD COLUMN "taxId" TEXT;

CREATE INDEX "companies_taxId_idx" ON "companies"("taxId");

ALTER TABLE "ai_usage_quotas"
    ADD COLUMN "aiAssistsMonthlyPool" INTEGER;

-- Keep an admin's per-user AI override as the pool it produced on deploy day.
UPDATE "ai_usage_quotas" AS q
SET "aiAssistsMonthlyPool" = LEAST(1000000, q."aiAssistsPerUserOverride"::BIGINT * GREATEST(1, (
        SELECT count(*) FROM "users" AS u
        WHERE u."companyId" = q."companyId"
          AND u."status" = 'APPROVED' AND u."isActive" AND u."deletedAt" IS NULL
    )))::INTEGER
WHERE q."userId" IS NULL AND q."aiAssistsPerUserOverride" IS NOT NULL;

-- New package user limits; never lower an existing limit (Fleet Pro keeps 999).
UPDATE "companies" SET "maxUsers" = GREATEST("maxUsers", 8) WHERE "plan" IN ('basic', 'team', 'professional');
UPDATE "companies" SET "maxUsers" = GREATEST("maxUsers", 25) WHERE "plan" IN ('pro', 'evaluation');
