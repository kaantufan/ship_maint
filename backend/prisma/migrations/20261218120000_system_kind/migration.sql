-- Dashboard room: which machine template a system is drawn as (additive, nullable, no default,
-- no backfill; NULL renders as a neutral box). Old images never select the column.
-- Rollback: ALTER TABLE "systems" DROP COLUMN "kind";
ALTER TABLE "systems" ADD COLUMN "kind" VARCHAR(32);
