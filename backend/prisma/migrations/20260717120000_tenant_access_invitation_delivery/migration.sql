-- Durable tenant-access invitation intent and truthful email delivery lifecycle.
-- Existing procurement rows intentionally keep NULL delivery fields because
-- their historic provider-delivery state is unknown.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'NotificationDeliveryStatus') THEN
    CREATE TYPE "NotificationDeliveryStatus" AS ENUM (
      'QUEUED',
      'SMTP_ACCEPTED',
      'PROVIDER_DELIVERED',
      'DEFERRED',
      'BOUNCED',
      'DROPPED',
      'COMPLAINED',
      'CONFIRMED',
      'EXPIRED'
    );
  END IF;
END $$;

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "emailVerificationInvitationId" TEXT,
  ADD COLUMN IF NOT EXISTS "emailVerificationResendAvailableAt" TIMESTAMP(3);

ALTER TABLE "notification_outbox"
  ADD COLUMN IF NOT EXISTS "deliveryStatus" "NotificationDeliveryStatus",
  ADD COLUMN IF NOT EXISTS "deliveryStatusAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "invitationId" TEXT,
  ADD COLUMN IF NOT EXISTS "invitationExpiresAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lastAttemptAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "submittedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "acceptedRecipientCount" INTEGER,
  ADD COLUMN IF NOT EXISTS "rejectedRecipientCount" INTEGER,
  ADD COLUMN IF NOT EXISTS "providerMessageId" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_outbox_delivery_counts_check') THEN
    ALTER TABLE "notification_outbox"
      ADD CONSTRAINT "notification_outbox_delivery_counts_check"
      CHECK (
        ("acceptedRecipientCount" IS NULL OR "acceptedRecipientCount" >= 0)
        AND ("rejectedRecipientCount" IS NULL OR "rejectedRecipientCount" >= 0)
      ) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_outbox_invitation_contract_check') THEN
    ALTER TABLE "notification_outbox"
      ADD CONSTRAINT "notification_outbox_invitation_contract_check"
      CHECK (
        "eventType" <> 'TENANT_ACCESS_INVITATION'
        OR (
          "channel" = 'EMAIL'
          -- recipientId is nullable by design: the User FK uses ON DELETE SET
          -- NULL so historical delivery evidence survives recipient deletion.
          AND "facilityId" IS NULL
          AND "invitationId" IS NOT NULL
          AND "invitationExpiresAt" IS NOT NULL
          AND "deliveryStatus" IS NOT NULL
          AND "payload" IS NULL
          AND "actionUrl" = '/verify-email'
        )
      ) NOT VALID;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "notification_outbox_active_invitation_key"
  ON "notification_outbox" ("companyId", "recipientId", "invitationId", "channel")
  WHERE "eventType" = 'TENANT_ACCESS_INVITATION'
    AND "invitationId" IS NOT NULL
    AND "status" IN ('PENDING', 'PROCESSING');

CREATE INDEX IF NOT EXISTS "notification_outbox_company_recipient_event_created_idx"
  ON "notification_outbox" ("companyId", "recipientId", "eventType", "createdAt");
CREATE INDEX IF NOT EXISTS "notification_outbox_company_event_invitation_expiry_idx"
  ON "notification_outbox" ("companyId", "eventType", "invitationExpiresAt", "id");
CREATE INDEX IF NOT EXISTS "notification_outbox_provider_message_idx"
  ON "notification_outbox" ("providerMessageId");

ALTER TABLE "notification_outbox" VALIDATE CONSTRAINT "notification_outbox_delivery_counts_check";
ALTER TABLE "notification_outbox" VALIDATE CONSTRAINT "notification_outbox_invitation_contract_check";

COMMIT;
