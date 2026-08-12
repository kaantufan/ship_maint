DO $$ BEGIN
  CREATE TYPE "DocumentMalwareScanStatus" AS ENUM ('NOT_SCANNED', 'PENDING', 'CLEAN', 'INFECTED', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "SurveyFindingSeverity" AS ENUM ('MINOR', 'MAJOR', 'CRITICAL');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "SurveyFindingStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'CLOSED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "documents"
  ADD COLUMN IF NOT EXISTS "malwareScanStatus" "DocumentMalwareScanStatus" NOT NULL DEFAULT 'NOT_SCANNED',
  ADD COLUMN IF NOT EXISTS "malwareScanErrorCode" TEXT,
  ADD COLUMN IF NOT EXISTS "malwareScannedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "supersedesDocumentId" TEXT;

ALTER TABLE "certificates"
  ADD COLUMN IF NOT EXISTS "previousCertificateId" TEXT;

ALTER TABLE "compliance_checks"
  ADD COLUMN IF NOT EXISTS "evidenceDocumentId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "certificates_id_companyId_key"
  ON "certificates"("id", "companyId");
CREATE UNIQUE INDEX IF NOT EXISTS "certificates_previousCertificateId_companyId_key"
  ON "certificates"("previousCertificateId", "companyId");
CREATE UNIQUE INDEX IF NOT EXISTS "surveys_id_companyId_key"
  ON "surveys"("id", "companyId");
CREATE UNIQUE INDEX IF NOT EXISTS "documents_companyId_supersedesDocumentId_key"
  ON "documents"("companyId", "supersedesDocumentId");

CREATE TABLE IF NOT EXISTS "survey_findings" (
  "id" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "severity" "SurveyFindingSeverity" NOT NULL,
  "status" "SurveyFindingStatus" NOT NULL DEFAULT 'OPEN',
  "dueDate" TIMESTAMP(3) NOT NULL,
  "closedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "surveyId" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "closedById" TEXT,
  "correctiveWorkOrderId" TEXT NOT NULL,
  "closureEvidenceDocumentId" TEXT,
  "facilityId" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  CONSTRAINT "survey_findings_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "survey_findings_companyId_facilityId_status_idx"
  ON "survey_findings"("companyId", "facilityId", "status");
CREATE INDEX IF NOT EXISTS "survey_findings_companyId_ownerId_dueDate_idx"
  ON "survey_findings"("companyId", "ownerId", "dueDate");
CREATE INDEX IF NOT EXISTS "survey_findings_companyId_correctiveWorkOrderId_idx"
  ON "survey_findings"("companyId", "correctiveWorkOrderId");

DO $$ BEGIN
  ALTER TABLE "certificates"
    ADD CONSTRAINT "certificates_previousCertificateId_companyId_fkey"
    FOREIGN KEY ("previousCertificateId", "companyId")
    REFERENCES "certificates"("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "documents"
    ADD CONSTRAINT "documents_supersedesDocumentId_companyId_fkey"
    FOREIGN KEY ("supersedesDocumentId", "companyId")
    REFERENCES "documents"("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "compliance_checks"
    ADD CONSTRAINT "compliance_checks_evidenceDocumentId_companyId_fkey"
    FOREIGN KEY ("evidenceDocumentId", "companyId")
    REFERENCES "documents"("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "survey_findings"
    ADD CONSTRAINT "survey_findings_surveyId_companyId_fkey"
    FOREIGN KEY ("surveyId", "companyId")
    REFERENCES "surveys"("id", "companyId") ON DELETE CASCADE ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "survey_findings"
    ADD CONSTRAINT "survey_findings_ownerId_companyId_fkey"
    FOREIGN KEY ("ownerId", "companyId")
    REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "survey_findings"
    ADD CONSTRAINT "survey_findings_closedById_companyId_fkey"
    FOREIGN KEY ("closedById", "companyId")
    REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "survey_findings"
    ADD CONSTRAINT "survey_findings_correctiveWorkOrderId_facilityId_companyId_fkey"
    FOREIGN KEY ("correctiveWorkOrderId", "facilityId", "companyId")
    REFERENCES "work_orders"("id", "facilityId", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "survey_findings"
    ADD CONSTRAINT "survey_findings_closureEvidenceDocumentId_companyId_fkey"
    FOREIGN KEY ("closureEvidenceDocumentId", "companyId")
    REFERENCES "documents"("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "survey_findings"
    ADD CONSTRAINT "survey_findings_facilityId_companyId_fkey"
    FOREIGN KEY ("facilityId", "companyId")
    REFERENCES "facilities"("id", "companyId") ON DELETE CASCADE ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "survey_findings"
    ADD CONSTRAINT "survey_findings_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Legacy checks only carried free-form evidence text/URLs. They cannot be
-- treated as verified pass evidence after the relational boundary is added.
UPDATE "compliance_checks"
SET "status" = 'not_assessed',
    "assessedDate" = NULL,
    "assessedBy" = NULL
WHERE "status" = 'compliant'
  AND "evidenceDocumentId" IS NULL;

DO $$ BEGIN
  ALTER TABLE "documents"
    ADD CONSTRAINT "documents_revision_positive" CHECK ("revision" > 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "certificates"
    ADD CONSTRAINT "certificates_renewal_not_self"
    CHECK ("previousCertificateId" IS NULL OR "previousCertificateId" <> "id");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "survey_findings"
    ADD CONSTRAINT "survey_findings_closure_consistent"
    CHECK (
      ("status" = 'CLOSED' AND "closedAt" IS NOT NULL AND "closedById" IS NOT NULL AND "closureEvidenceDocumentId" IS NOT NULL)
      OR
      ("status" <> 'CLOSED' AND "closedAt" IS NULL AND "closedById" IS NULL AND "closureEvidenceDocumentId" IS NULL)
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "compliance_checks"
    ADD CONSTRAINT "compliance_checks_verified_pass_evidence"
    CHECK ("status" <> 'compliant' OR "evidenceDocumentId" IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
