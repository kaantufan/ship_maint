-- A-02: AI Cost Tracking table
-- Her LLM completion sonrası token/maliyet tracking.
-- Tenant-scoped (companyId), dashboard widget + per-tenant quota enforcement için.

CREATE TABLE IF NOT EXISTS "ai_cost_logs" (
  "id"           TEXT NOT NULL,
  "companyId"    TEXT NOT NULL,
  "facilityId"   TEXT,
  "userId"       TEXT,
  "provider"     TEXT NOT NULL,
  "model"        TEXT NOT NULL,
  "operation"    TEXT NOT NULL,
  "chatbotType"  TEXT,
  "inputTokens"  INTEGER NOT NULL DEFAULT 0,
  "outputTokens" INTEGER NOT NULL DEFAULT 0,
  "totalTokens"  INTEGER NOT NULL DEFAULT 0,
  "costUsd"      DECIMAL(10, 6) NOT NULL DEFAULT 0,
  "durationMs"   INTEGER,
  "success"      BOOLEAN NOT NULL DEFAULT true,
  "errorMessage" TEXT,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ai_cost_logs_pkey" PRIMARY KEY ("id")
);

-- Dashboard widget: aylık maliyet + operasyon breakdown
CREATE INDEX IF NOT EXISTS "ai_cost_logs_companyId_createdAt_idx"
  ON "ai_cost_logs"("companyId", "createdAt");

-- Facility-level drill-down
CREATE INDEX IF NOT EXISTS "ai_cost_logs_companyId_facilityId_idx"
  ON "ai_cost_logs"("companyId", "facilityId");

-- Provider usage (OpenAI vs Ollama maliyet karşılaştırma)
CREATE INDEX IF NOT EXISTS "ai_cost_logs_companyId_provider_createdAt_idx"
  ON "ai_cost_logs"("companyId", "provider", "createdAt");
