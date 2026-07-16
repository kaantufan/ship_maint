-- PostgreSQL treats NULL values as distinct in the Prisma composite unique
-- constraint, which would allow multiple enabled company-wide quotas. Keep
-- the user-specific composite constraint and add the missing global rule.
CREATE UNIQUE INDEX "ai_usage_quotas_company_global_unique_idx"
    ON "ai_usage_quotas"("companyId")
    WHERE "userId" IS NULL;
