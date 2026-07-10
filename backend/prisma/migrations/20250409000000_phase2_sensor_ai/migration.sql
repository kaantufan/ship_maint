-- V7 Phase 2: Sensor AI & Procurement Schema Migration
-- Created: 2026-04-09
-- Description: Adds pgvector extension, sensor readings, predictions, time tracking, and procurement tables

-- ============================================
-- 1. Enable pgvector extension
-- ============================================
CREATE EXTENSION IF NOT EXISTS vector;

-- ============================================
-- 2. Create DocumentEmbedding table + pgvector column
-- ============================================
-- V7.2.2 HOTFIX (2026-05-26): document_embeddings table was originally created
-- via `prisma db push` not a migration, so a fresh `migrate deploy` would fail.
-- Adding idempotent CREATE TABLE here so this migration is self-contained.
-- FK constraints to documents + companies are added later by
-- 20260524000000_v72_relational_integrity (V7.2 R7 — relational integrity refactor).
CREATE TABLE IF NOT EXISTS "document_embeddings" (
    id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
    "documentId" TEXT,
    "chunkIndex" INTEGER NOT NULL,
    content      TEXT NOT NULL,
    metadata     JSONB,
    "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "companyId"  TEXT NOT NULL,
    "facilityId" TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS "document_embeddings_companyId_documentId_chunkIndex_key"
    ON "document_embeddings"("companyId", "documentId", "chunkIndex");
CREATE INDEX IF NOT EXISTS "document_embeddings_companyId_idx"
    ON "document_embeddings"("companyId");
CREATE INDEX IF NOT EXISTS "document_embeddings_facilityId_idx"
    ON "document_embeddings"("facilityId");

-- Add embedding column with 1536 dimensions (OpenAI compatible)
ALTER TABLE "document_embeddings" ADD COLUMN IF NOT EXISTS embedding vector(1536);

-- Create HNSW index for fast similarity search
CREATE INDEX IF NOT EXISTS idx_document_embeddings_embedding 
ON "document_embeddings" USING hnsw (embedding vector_cosine_ops)
WITH (m = 16, ef_construction = 64);

-- ============================================
-- 3. Create Sensor Types enum
-- ============================================
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'SensorType') THEN
        CREATE TYPE "SensorType" AS ENUM ('TEMPERATURE', 'VIBRATION', 'PRESSURE', 'HUMIDITY', 'CURRENT', 'RPM', 'CUSTOM');
    END IF;
END $$;

-- ============================================
-- 4. Create Data Source enum
-- ============================================
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'DataSource') THEN
        CREATE TYPE "DataSource" AS ENUM ('MANUAL', 'API', 'MQTT');
    END IF;
END $$;

-- ============================================
-- 5. Create Prediction Type enum
-- ============================================
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'PredictionType') THEN
        CREATE TYPE "PredictionType" AS ENUM ('FAILURE_PROBABILITY', 'NEXT_FAILURE_DATE', 'MTBF', 'RUL', 'COST_FORECAST');
    END IF;
END $$;

-- ============================================
-- 6. Create Purchase Order Status enum
-- ============================================
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'PurchaseOrderStatus') THEN
        CREATE TYPE "PurchaseOrderStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SENT', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED');
    END IF;
END $$;

-- ============================================
-- 7. Create Sensor Readings table
-- ============================================
CREATE TABLE IF NOT EXISTS "sensor_readings" (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
    "companyId" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "partId" TEXT NOT NULL,
    "sensorType" "SensorType" NOT NULL,
    value DOUBLE PRECISION NOT NULL,
    unit TEXT NOT NULL,
    source "DataSource" NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Create indexes for sensor readings
CREATE INDEX IF NOT EXISTS idx_sensor_readings_company_id ON "sensor_readings"("companyId");
CREATE INDEX IF NOT EXISTS idx_sensor_readings_facility_id ON "sensor_readings"("facilityId");
CREATE INDEX IF NOT EXISTS idx_sensor_readings_part_sensor ON "sensor_readings"("partId", "sensorType");
CREATE INDEX IF NOT EXISTS idx_sensor_readings_read_at ON "sensor_readings"("readAt");
CREATE INDEX IF NOT EXISTS idx_sensor_readings_company_read_at ON "sensor_readings"("companyId", "readAt");

-- ============================================
-- 8. Create Sensor Thresholds table
-- ============================================
CREATE TABLE IF NOT EXISTS "sensor_thresholds" (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
    "companyId" TEXT NOT NULL,
    "partId" TEXT NOT NULL,
    "sensorType" "SensorType" NOT NULL,
    "warningMin" DOUBLE PRECISION,
    "warningMax" DOUBLE PRECISION,
    "criticalMin" DOUBLE PRECISION,
    "criticalMax" DOUBLE PRECISION,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    CONSTRAINT unique_part_sensor UNIQUE ("partId", "sensorType")
);

-- Create indexes for sensor thresholds
CREATE INDEX IF NOT EXISTS idx_sensor_thresholds_company_id ON "sensor_thresholds"("companyId");
CREATE INDEX IF NOT EXISTS idx_sensor_thresholds_part_id ON "sensor_thresholds"("partId");

-- ============================================
-- 9. Create Prediction Results table
-- ============================================
CREATE TABLE IF NOT EXISTS "prediction_results" (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
    "companyId" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "partId" TEXT NOT NULL,
    "predictionType" "PredictionType" NOT NULL,
    value JSONB NOT NULL,
    algorithm TEXT NOT NULL,
    confidence DOUBLE PRECISION NOT NULL,
    "calculatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT check_confidence_range CHECK (confidence >= 0 AND confidence <= 1)
);

-- Create indexes for prediction results
CREATE INDEX IF NOT EXISTS idx_prediction_results_company_id ON "prediction_results"("companyId");
CREATE INDEX IF NOT EXISTS idx_prediction_results_part_id ON "prediction_results"("partId");
CREATE INDEX IF NOT EXISTS idx_prediction_results_calculated_at ON "prediction_results"("calculatedAt");
CREATE INDEX IF NOT EXISTS idx_prediction_results_part_type ON "prediction_results"("partId", "predictionType");

-- ============================================
-- 10. Create Time Entries table
-- ============================================
CREATE TABLE IF NOT EXISTS "time_entries" (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
    "companyId" TEXT NOT NULL,
    "workOrderId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "startTime" TIMESTAMP(3) NOT NULL,
    "endTime" TIMESTAMP(3),
    duration INTEGER, -- minutes
    "hourlyRate" DOUBLE PRECISION,
    "totalCost" DOUBLE PRECISION,
    CONSTRAINT check_duration_positive CHECK (duration IS NULL OR duration >= 0),
    CONSTRAINT check_hourly_rate_positive CHECK ("hourlyRate" IS NULL OR "hourlyRate" >= 0)
);

-- Create indexes for time entries
CREATE INDEX IF NOT EXISTS idx_time_entries_work_order_id ON "time_entries"("workOrderId");
CREATE INDEX IF NOT EXISTS idx_time_entries_company_id ON "time_entries"("companyId");
CREATE INDEX IF NOT EXISTS idx_time_entries_user_id ON "time_entries"("userId");
CREATE INDEX IF NOT EXISTS idx_time_entries_start_time ON "time_entries"("startTime");

-- ============================================
-- 11. Create Purchase Orders table
-- ============================================
CREATE TABLE IF NOT EXISTS "purchase_orders" (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
    "companyId" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "poNumber" TEXT NOT NULL,
    "vendorName" TEXT NOT NULL,
    "vendorEmail" TEXT,
    "vendorPhone" TEXT,
    status "PurchaseOrderStatus" NOT NULL DEFAULT 'DRAFT',
    "totalAmount" DOUBLE PRECISION,
    currency TEXT NOT NULL DEFAULT 'USD',
    notes TEXT,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "expectedDate" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT unique_company_po_number UNIQUE ("companyId", "poNumber"),
    CONSTRAINT check_total_amount_positive CHECK ("totalAmount" IS NULL OR "totalAmount" >= 0)
);

-- Create indexes for purchase orders
CREATE INDEX IF NOT EXISTS idx_purchase_orders_company_id ON "purchase_orders"("companyId");
CREATE INDEX IF NOT EXISTS idx_purchase_orders_facility_id ON "purchase_orders"("facilityId");
CREATE INDEX IF NOT EXISTS idx_purchase_orders_status ON "purchase_orders"(status);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_po_number ON "purchase_orders"("poNumber");
CREATE INDEX IF NOT EXISTS idx_purchase_orders_expected_date ON "purchase_orders"("expectedDate");

-- ============================================
-- 12. Create Purchase Order Items table
-- ============================================
CREATE TABLE IF NOT EXISTS "purchase_order_items" (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
    "purchaseOrderId" TEXT NOT NULL,
    "partId" TEXT,
    description TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    "unitPrice" DOUBLE PRECISION NOT NULL,
    "totalPrice" DOUBLE PRECISION,
    "receivedQty" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT check_quantity_positive CHECK (quantity > 0),
    CONSTRAINT check_unit_price_positive CHECK ("unitPrice" >= 0),
    CONSTRAINT check_received_qty_positive CHECK ("receivedQty" >= 0),
    CONSTRAINT fk_purchase_order FOREIGN KEY ("purchaseOrderId") REFERENCES "purchase_orders"(id) ON DELETE CASCADE
);

-- Create indexes for purchase order items
CREATE INDEX IF NOT EXISTS idx_purchase_order_items_po_id ON "purchase_order_items"("purchaseOrderId");
CREATE INDEX IF NOT EXISTS idx_purchase_order_items_part_id ON "purchase_order_items"("partId");

-- ============================================
-- 13. Add Row Level Security policies
-- ============================================

-- Enable RLS on new tables
ALTER TABLE "sensor_readings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sensor_thresholds" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "prediction_results" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "time_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "purchase_orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "purchase_order_items" ENABLE ROW LEVEL SECURITY;

-- Create policies for sensor_readings (tenant isolation)
CREATE POLICY "sensor_readings_tenant_isolation" ON "sensor_readings"
    FOR ALL USING ("companyId" = current_setting('app.current_tenant')::TEXT);

-- Create policies for sensor_thresholds (tenant isolation)
CREATE POLICY "sensor_thresholds_tenant_isolation" ON "sensor_thresholds"
    FOR ALL USING ("companyId" = current_setting('app.current_tenant')::TEXT);

-- Create policies for prediction_results (tenant isolation)
CREATE POLICY "prediction_results_tenant_isolation" ON "prediction_results"
    FOR ALL USING ("companyId" = current_setting('app.current_tenant')::TEXT);

-- Create policies for time_entries (tenant isolation)
CREATE POLICY "time_entries_tenant_isolation" ON "time_entries"
    FOR ALL USING ("companyId" = current_setting('app.current_tenant')::TEXT);

-- Create policies for purchase_orders (tenant isolation)
CREATE POLICY "purchase_orders_tenant_isolation" ON "purchase_orders"
    FOR ALL USING ("companyId" = current_setting('app.current_tenant')::TEXT);

-- Create policies for purchase_order_items (through purchase_orders)
CREATE POLICY "purchase_order_items_tenant_isolation" ON "purchase_order_items"
    FOR ALL USING (
        "purchaseOrderId" IN (
            SELECT id FROM "purchase_orders" 
            WHERE "companyId" = current_setting('app.current_tenant')::TEXT
        )
    );

-- ============================================
-- 14. Add performance indexes for common queries
-- ============================================

-- Compound indexes for time-series queries
CREATE INDEX IF NOT EXISTS idx_sensor_readings_time_series 
ON "sensor_readings"("partId", "sensorType", "readAt" DESC);

-- Index for latest prediction lookup per part
CREATE INDEX IF NOT EXISTS idx_prediction_results_latest 
ON "prediction_results"("partId", "predictionType", "calculatedAt" DESC);

-- Index for work order time tracking
CREATE INDEX IF NOT EXISTS idx_time_entries_work_order_user 
ON "time_entries"("workOrderId", "userId", "startTime" DESC);

-- Index for open purchase orders
CREATE INDEX IF NOT EXISTS idx_purchase_orders_open 
ON "purchase_orders"("companyId", status) 
WHERE status NOT IN ('RECEIVED', 'CANCELLED');
