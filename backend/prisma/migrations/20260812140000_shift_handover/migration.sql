DO $$ BEGIN
  CREATE TYPE "ShiftStatus" AS ENUM ('PLANNED', 'ACTIVE', 'HANDED_OVER', 'CLOSED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "shifts" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "facilityId" TEXT NOT NULL,
  "startsAt" TIMESTAMP(3) NOT NULL,
  "endsAt" TIMESTAMP(3) NOT NULL,
  "timezone" TEXT NOT NULL,
  "status" "ShiftStatus" NOT NULL DEFAULT 'PLANNED',
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "shifts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "shifts_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "shifts_facility_company_fkey" FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "shifts_created_by_company_fkey" FOREIGN KEY ("createdById", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- Composite tenant foreign keys below require the referenced unique key to
-- exist before PostgreSQL parses their CREATE TABLE statements.
CREATE UNIQUE INDEX IF NOT EXISTS "shifts_id_companyId_key"
  ON "shifts"("id", "companyId");

CREATE TABLE IF NOT EXISTS "shift_handovers" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "facilityId" TEXT NOT NULL,
  "shiftId" TEXT NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "version" INTEGER NOT NULL DEFAULT 1,
  "outgoingUserId" TEXT NOT NULL,
  "incomingUserId" TEXT,
  "openWorkOrderIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "criticalNote" TEXT,
  "idempotencyKey" TEXT NOT NULL,
  "acknowledgementIdempotencyKey" TEXT,
  "acknowledgedAt" TIMESTAMP(3),
  "acknowledgedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "shift_handovers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "shift_handovers_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "shift_handovers_facility_company_fkey" FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "shift_handovers_shift_company_fkey" FOREIGN KEY ("shiftId", "companyId") REFERENCES "shifts"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "shift_handovers_outgoing_company_fkey" FOREIGN KEY ("outgoingUserId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "shift_handovers_incoming_company_fkey" FOREIGN KEY ("incomingUserId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "shift_handovers_acknowledged_company_fkey" FOREIGN KEY ("acknowledgedById", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "shift_handovers_id_companyId_key"
  ON "shift_handovers"("id", "companyId");

CREATE TABLE IF NOT EXISTS "shift_handover_audits" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "facilityId" TEXT NOT NULL,
  "shiftId" TEXT NOT NULL,
  "handoverId" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "action" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "shift_handover_audits_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "shift_handover_audits_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "shift_handover_audits_facility_company_fkey" FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "shift_handover_audits_shift_company_fkey" FOREIGN KEY ("shiftId", "companyId") REFERENCES "shifts"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "shift_handover_audits_handover_company_fkey" FOREIGN KEY ("handoverId", "companyId") REFERENCES "shift_handovers"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "shift_handover_audits_actor_company_fkey" FOREIGN KEY ("actorId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "shifts_companyId_facilityId_startsAt_idx"
  ON "shifts"("companyId", "facilityId", "startsAt");
CREATE INDEX IF NOT EXISTS "shifts_companyId_facilityId_status_idx"
  ON "shifts"("companyId", "facilityId", "status");

CREATE UNIQUE INDEX IF NOT EXISTS "shift_handovers_companyId_shiftId_revision_key"
  ON "shift_handovers"("companyId", "shiftId", "revision");
CREATE UNIQUE INDEX IF NOT EXISTS "shift_handovers_companyId_shiftId_idempotencyKey_key"
  ON "shift_handovers"("companyId", "shiftId", "idempotencyKey");
CREATE UNIQUE INDEX IF NOT EXISTS "shift_handovers_companyId_acknowledgementIdempotencyKey_key"
  ON "shift_handovers"("companyId", "acknowledgementIdempotencyKey");
CREATE INDEX IF NOT EXISTS "shift_handovers_companyId_facilityId_shiftId_idx"
  ON "shift_handovers"("companyId", "facilityId", "shiftId");
CREATE INDEX IF NOT EXISTS "shift_handovers_companyId_facilityId_acknowledgedAt_idx"
  ON "shift_handovers"("companyId", "facilityId", "acknowledgedAt");

CREATE UNIQUE INDEX IF NOT EXISTS "shift_handover_audits_id_companyId_key"
  ON "shift_handover_audits"("id", "companyId");
CREATE INDEX IF NOT EXISTS "shift_handover_audits_companyId_facilityId_shiftId_createdAt_idx"
  ON "shift_handover_audits"("companyId", "facilityId", "shiftId", "createdAt");
