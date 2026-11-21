-- Mobile supervisor reviews are atomic, idempotent commands. The receipt is
-- append-only evidence of the exact scoped request and committed response.
CREATE TYPE "MobileWorkOrderReviewCommand" AS ENUM ('APPROVE', 'REQUEST_CORRECTION');

CREATE UNIQUE INDEX "maintenance_records_id_companyId_key"
  ON "maintenance_records"("id", "companyId");

CREATE TABLE "mobile_work_order_review_receipts" (
  "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  "companyId" TEXT NOT NULL,
  "facilityId" TEXT NOT NULL,
  "workOrderId" TEXT NOT NULL,
  "maintenanceRecordId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "deviceId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "command" "MobileWorkOrderReviewCommand" NOT NULL,
  "reviewStatus" "MaintenanceStatus" NOT NULL,
  "expectedVersion" INTEGER NOT NULL,
  "response" JSONB NOT NULL,
  "responseHash" TEXT NOT NULL,
  "reviewedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "mobile_work_review_receipts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "mobile_work_review_receipts_key_check"
    CHECK (char_length("idempotencyKey") BETWEEN 16 AND 256
      AND "idempotencyKey" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'),
  CONSTRAINT "mobile_work_review_receipts_request_hash_check"
    CHECK ("requestHash" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "mobile_work_review_receipts_response_hash_check"
    CHECK ("responseHash" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "mobile_work_review_receipts_expected_version_check"
    CHECK ("expectedVersion" >= 1),
  CONSTRAINT "mobile_work_review_receipts_response_object_check"
    CHECK (jsonb_typeof("response") = 'object'),
  CONSTRAINT "mobile_work_review_receipts_command_status_check"
    CHECK (("command" = 'APPROVE' AND "reviewStatus" = 'APPROVED')
      OR ("command" = 'REQUEST_CORRECTION' AND "reviewStatus" = 'REJECTED'))
);

CREATE UNIQUE INDEX "mobile_work_review_receipts_id_companyId_key"
  ON "mobile_work_order_review_receipts"("id", "companyId");
CREATE UNIQUE INDEX "mobile_work_review_receipts_actor_key_key"
  ON "mobile_work_order_review_receipts"("companyId", "userId", "deviceId", "idempotencyKey");
CREATE INDEX "mobile_work_review_receipts_work_order_idx"
  ON "mobile_work_order_review_receipts"("companyId", "facilityId", "workOrderId", "createdAt");
CREATE INDEX "mobile_work_review_receipts_record_idx"
  ON "mobile_work_order_review_receipts"("companyId", "maintenanceRecordId");

ALTER TABLE "mobile_work_order_review_receipts"
  ADD CONSTRAINT "mobile_work_review_receipts_company_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_work_review_receipts_facility_fkey"
    FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities"("id", "companyId")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_work_review_receipts_work_order_fkey"
    FOREIGN KEY ("workOrderId", "facilityId", "companyId")
    REFERENCES "work_orders"("id", "facilityId", "companyId")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_work_review_receipts_record_fkey"
    FOREIGN KEY ("maintenanceRecordId", "companyId")
    REFERENCES "maintenance_records"("id", "companyId")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_work_review_receipts_user_fkey"
    FOREIGN KEY ("userId", "companyId") REFERENCES "users"("id", "companyId")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_work_review_receipts_device_fkey"
    FOREIGN KEY ("deviceId", "companyId", "userId")
    REFERENCES "mobile_devices"("id", "companyId", "userId")
    ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE FUNCTION "mobile_work_review_receipt_immutable_guard"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'mobile work-order review receipts are immutable' USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "mobile_work_review_receipt_immutable_trigger"
BEFORE UPDATE OR DELETE ON "mobile_work_order_review_receipts"
FOR EACH ROW EXECUTE FUNCTION "mobile_work_review_receipt_immutable_guard"();
