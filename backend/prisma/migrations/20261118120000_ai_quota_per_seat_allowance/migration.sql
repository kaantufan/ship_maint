-- Per-seat AI-assist allowance: admin overrides live on the company-level
-- (userId IS NULL) ai_usage_quotas row. Both columns are nullable and
-- additive: NULL means "use the plan default" / "no company cap", so no
-- existing row or code path changes meaning.
--
-- Rollback:
--   ALTER TABLE "ai_usage_quotas" DROP COLUMN "aiAssistsPerUserOverride", DROP COLUMN "aiAssistsCompanyCap";
ALTER TABLE "ai_usage_quotas"
    ADD COLUMN "aiAssistsPerUserOverride" INTEGER,
    ADD COLUMN "aiAssistsCompanyCap" INTEGER;
