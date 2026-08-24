BEGIN;

ALTER TYPE "SubscriptionStatus"
  ADD VALUE IF NOT EXISTS 'PENDING_ADMIN_APPROVAL';

-- VERIFIED represented an already-active legacy evaluation. Rename the label
-- in place so those rows become APPROVED without rewriting or interrupting
-- their TRIALING subscriptions. Fail closed if a partial/manual migration left
-- both labels behind, because PostgreSQL cannot safely drop one enum label.
DO $$
DECLARE
  has_verified BOOLEAN;
  has_approved BOOLEAN;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM pg_type t
    JOIN pg_enum e ON e.enumtypid = t.oid
    WHERE t.typname = 'SelfServiceEnrollmentStatus'
      AND e.enumlabel = 'VERIFIED'
  ) INTO has_verified;
  SELECT EXISTS (
    SELECT 1
    FROM pg_type t
    JOIN pg_enum e ON e.enumtypid = t.oid
    WHERE t.typname = 'SelfServiceEnrollmentStatus'
      AND e.enumlabel = 'APPROVED'
  ) INTO has_approved;

  IF has_verified AND has_approved THEN
    RAISE EXCEPTION 'SelfServiceEnrollmentStatus contains both VERIFIED and APPROVED';
  ELSIF has_verified THEN
    ALTER TYPE "SelfServiceEnrollmentStatus" RENAME VALUE 'VERIFIED' TO 'APPROVED';
  END IF;
END $$;

ALTER TYPE "SelfServiceEnrollmentStatus"
  ADD VALUE IF NOT EXISTS 'PENDING_ADMIN_APPROVAL';
ALTER TYPE "SelfServiceEnrollmentStatus"
  ADD VALUE IF NOT EXISTS 'APPROVED';
ALTER TYPE "SelfServiceEnrollmentStatus"
  ADD VALUE IF NOT EXISTS 'REJECTED';

ALTER TYPE "SubscriptionEventType" ADD VALUE IF NOT EXISTS 'EMAIL_VERIFIED';
ALTER TYPE "SubscriptionEventType" ADD VALUE IF NOT EXISTS 'APPROVAL_REQUESTED';
ALTER TYPE "SubscriptionEventType" ADD VALUE IF NOT EXISTS 'APPROVED';
ALTER TYPE "SubscriptionEventType" ADD VALUE IF NOT EXISTS 'REJECTED';
ALTER TYPE "SubscriptionEventType" ADD VALUE IF NOT EXISTS 'TRIAL_END_CHANGED';

ALTER TABLE "self_service_enrollments"
  ADD COLUMN IF NOT EXISTS "reviewRequestedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reviewedByAdminId" TEXT,
  ADD COLUMN IF NOT EXISTS "decisionReason" TEXT,
  ADD COLUMN IF NOT EXISTS "approvedTrialDays" INTEGER;

DO $$ BEGIN
  ALTER TABLE "self_service_enrollments"
    ADD CONSTRAINT "self_service_enrollments_reviewedByAdminId_fkey"
    FOREIGN KEY ("reviewedByAdminId") REFERENCES "admin_users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS "self_service_enrollments_status_reviewRequestedAt_idx"
  ON "self_service_enrollments"("status", "reviewRequestedAt");

-- Pending self-service rows created before this release used isActive=true as
-- a compatibility marker. Close that pre-approval window without touching any
-- legacy enrollment whose subscription already entered TRIALING.
UPDATE "companies" AS company
SET "isActive" = false,
    "updatedAt" = CURRENT_TIMESTAMP
FROM "self_service_enrollments" AS enrollment
JOIN "subscriptions" AS subscription
  ON subscription."id" = enrollment."subscriptionId"
 AND subscription."companyId" = enrollment."companyId"
WHERE company."id" = enrollment."companyId"
  AND company."status" = 'pending'
  AND enrollment."status" = 'PENDING_EMAIL_VERIFICATION'
  AND subscription."status" = 'PENDING_EMAIL_VERIFICATION';

UPDATE "users" AS owner_user
SET "isActive" = false,
    "updatedAt" = CURRENT_TIMESTAMP
FROM "self_service_enrollments" AS enrollment
JOIN "subscriptions" AS subscription
  ON subscription."id" = enrollment."subscriptionId"
 AND subscription."companyId" = enrollment."companyId"
WHERE owner_user."id" = enrollment."ownerUserId"
  AND owner_user."companyId" = enrollment."companyId"
  AND owner_user."status" = 'PENDING'
  AND enrollment."status" = 'PENDING_EMAIL_VERIFICATION'
  AND subscription."status" = 'PENDING_EMAIL_VERIFICATION';

COMMIT;
