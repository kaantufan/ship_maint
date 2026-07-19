-- Durable SMTP submission ambiguity quarantine.
-- Deployment must be quiesced: stop email drains, wait out the longest
-- existing SMTP/lease budget, apply this migration, then start the new worker.
-- providerMessageId is deliberately ignored because it is not acceptance proof.

-- Prisma sends a migration file as one query string. PostgreSQL therefore needs
-- an explicit commit boundary before any newly-added enum value is referenced.
BEGIN;

ALTER TYPE "NotificationOutboxStatus" ADD VALUE IF NOT EXISTS 'QUARANTINED';
ALTER TYPE "NotificationDeliveryStatus" ADD VALUE IF NOT EXISTS 'SUBMITTING';
ALTER TYPE "NotificationDeliveryStatus" ADD VALUE IF NOT EXISTS 'SUBMISSION_UNKNOWN';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'NotificationReconciliationDecision') THEN
    CREATE TYPE "NotificationReconciliationDecision" AS ENUM ('RETRY_APPROVED', 'CANCELLED');
  END IF;
END $$;

COMMIT;

BEGIN;

ALTER TABLE "notification_outbox"
  ADD COLUMN IF NOT EXISTS "submissionAttemptId" TEXT,
  ADD COLUMN IF NOT EXISTS "submissionStartedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "submissionDeadlineAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "transportMessageId" TEXT,
  ADD COLUMN IF NOT EXISTS "quarantinedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "quarantineReason" TEXT,
  ADD COLUMN IF NOT EXISTS "reconciledAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reconciledById" TEXT,
  ADD COLUMN IF NOT EXISTS "reconciliationDecision" "NotificationReconciliationDecision",
  ADD COLUMN IF NOT EXISTS "reconciliationNote" TEXT;

-- The release procedure has already drained active work. Any EMAIL row still
-- PROCESSING is ambiguous and must fail closed. PENDING/SENT and non-email rows
-- are intentionally unchanged, and providerMessageId is never consulted.
UPDATE "notification_outbox"
   SET "status" = 'QUARANTINED',
       "deliveryStatus" = 'SUBMISSION_UNKNOWN',
       "deliveryStatusAt" = CURRENT_TIMESTAMP,
       "quarantinedAt" = CURRENT_TIMESTAMP,
       "quarantineReason" = 'MIGRATION_EXISTING_EMAIL_PROCESSING',
       "processedAt" = CURRENT_TIMESTAMP,
       "lockExpiresAt" = NULL,
       "lockToken" = NULL,
       "lastError" = 'EMAIL_SUBMISSION_UNKNOWN',
       "updatedAt" = CURRENT_TIMESTAMP
 WHERE "channel" = 'EMAIL'
   AND "status" = 'PROCESSING';

-- Complaint suppression remains stronger than submission ambiguity. Only rows
-- quarantined by the backfill are touched here; existing PENDING rows remain
-- preserved as required by this migration contract.
UPDATE "notification_outbox" AS o
   SET "status" = 'DEAD_LETTER',
       "deliveryStatus" = 'DROPPED',
       "deliveryStatusAt" = CURRENT_TIMESTAMP,
       "processedAt" = CURRENT_TIMESTAMP,
       "lastError" = 'INVITATION_COMPLAINT_RECONSENT_REQUIRED',
       "updatedAt" = CURRENT_TIMESTAMP
  FROM "users" AS u
 WHERE o."companyId" = u."companyId"
   AND o."recipientId" = u."id"
   AND u."emailDeliveryComplaintAt" IS NOT NULL
   AND o."eventType" = 'TENANT_ACCESS_INVITATION'
   AND o."channel" = 'EMAIL'
   AND o."status" = 'QUARANTINED'
   AND o."deliveryStatus" = 'SUBMISSION_UNKNOWN';

CREATE UNIQUE INDEX IF NOT EXISTS "notification_outbox_company_submission_attempt_key"
  ON "notification_outbox" ("companyId", "submissionAttemptId");

CREATE INDEX IF NOT EXISTS "notification_outbox_stale_submission_idx"
  ON "notification_outbox" ("companyId", "status", "submissionDeadlineAt", "id");

-- Quarantine remains an active invitation lifecycle. Ordinary resend must not
-- create a sibling row while acceptance is unknown.
DROP INDEX IF EXISTS "notification_outbox_active_invitation_key";
CREATE UNIQUE INDEX "notification_outbox_active_invitation_key"
  ON "notification_outbox" ("companyId", "recipientId", "invitationId", "channel")
  WHERE "eventType" = 'TENANT_ACCESS_INVITATION'
    AND "invitationId" IS NOT NULL
    AND "status" IN ('PENDING', 'PROCESSING', 'QUARANTINED');

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_outbox_submitting_contract_check') THEN
    ALTER TABLE "notification_outbox"
      ADD CONSTRAINT "notification_outbox_submitting_contract_check"
      CHECK (
        "deliveryStatus" <> 'SUBMITTING'
        OR (
          "channel" = 'EMAIL'
          AND "status" = 'PROCESSING'
          AND "submissionAttemptId" IS NOT NULL
          AND "submissionStartedAt" IS NOT NULL
          AND "submissionDeadlineAt" IS NOT NULL
          AND "transportMessageId" IS NOT NULL
          AND "submissionDeadlineAt" > "submissionStartedAt"
        )
      ) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_outbox_quarantine_contract_check') THEN
    ALTER TABLE "notification_outbox"
      ADD CONSTRAINT "notification_outbox_quarantine_contract_check"
      CHECK (
        "status" <> 'QUARANTINED'
        OR (
          "channel" = 'EMAIL'
          AND "deliveryStatus" = 'SUBMISSION_UNKNOWN'
          AND "lockExpiresAt" IS NULL
          AND "lockToken" IS NULL
          AND "quarantinedAt" IS NOT NULL
          AND "quarantineReason" IS NOT NULL
        )
      ) NOT VALID;
  END IF;
END $$;

ALTER TABLE "notification_outbox" VALIDATE CONSTRAINT "notification_outbox_submitting_contract_check";
ALTER TABLE "notification_outbox" VALIDATE CONSTRAINT "notification_outbox_quarantine_contract_check";

COMMIT;
