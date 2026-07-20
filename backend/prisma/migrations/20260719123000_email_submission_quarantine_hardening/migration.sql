-- Forward-only hardening for submission quarantine invariants and operator audit privacy.
BEGIN;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM "notification_outbox"
     WHERE "status" = 'QUARANTINED'
       AND "channel" <> 'EMAIL'
  ) THEN
    RAISE EXCEPTION 'Non-email notification outbox rows cannot be quarantined';
  END IF;
END $$;

UPDATE "notification_outbox"
   SET "deliveryStatus" = 'SUBMISSION_UNKNOWN',
       "lockExpiresAt" = NULL,
       "lockToken" = NULL,
       "quarantinedAt" = COALESCE("quarantinedAt", "updatedAt", "createdAt", CURRENT_TIMESTAMP),
       "quarantineReason" = COALESCE(NULLIF("quarantineReason", ''), 'LEGACY_SUBMISSION_UNKNOWN'),
       "updatedAt" = CURRENT_TIMESTAMP
 WHERE "status" = 'QUARANTINED'
   AND "channel" = 'EMAIL'
   AND (
     "deliveryStatus" IS DISTINCT FROM 'SUBMISSION_UNKNOWN'
     OR "lockExpiresAt" IS NOT NULL
     OR "lockToken" IS NOT NULL
     OR "quarantinedAt" IS NULL
     OR "quarantineReason" IS NULL
     OR "quarantineReason" = ''
   );

-- Never preserve historical operator free text in the delivery ledger.
UPDATE "notification_outbox"
   SET "reconciliationNote" = CASE
         WHEN "reconciliationDecision" IS NULL THEN NULL
         ELSE 'LEGACY_FREE_TEXT_REDACTED'
       END,
       "updatedAt" = CURRENT_TIMESTAMP
 WHERE "reconciliationNote" IS NOT NULL
    OR "reconciliationDecision" IS NOT NULL;

UPDATE "activity_logs"
   SET "metadata" = (COALESCE("metadata", '{}'::jsonb) - 'reason')
                    || jsonb_build_object('reasonCode', 'LEGACY_FREE_TEXT_REDACTED')
 WHERE "description" = 'Invitation submission ambiguity reconciled'
   AND "metadata" IS NOT NULL
   AND "metadata" ? 'reason';

ALTER TABLE "notification_outbox"
  DROP CONSTRAINT IF EXISTS "notification_outbox_quarantine_contract_check";

ALTER TABLE "notification_outbox"
  ADD CONSTRAINT "notification_outbox_quarantine_contract_check"
  CHECK (
    "status" <> 'QUARANTINED'
    OR (
      "channel" = 'EMAIL'
      AND "deliveryStatus" IS NOT DISTINCT FROM 'SUBMISSION_UNKNOWN'
      AND "lockExpiresAt" IS NULL
      AND "lockToken" IS NULL
      AND "quarantinedAt" IS NOT NULL
      AND "quarantineReason" IS NOT NULL
    )
  ) NOT VALID;

ALTER TABLE "notification_outbox"
  DROP CONSTRAINT IF EXISTS "notification_outbox_reconciliation_reason_code_check";

ALTER TABLE "notification_outbox"
  ADD CONSTRAINT "notification_outbox_reconciliation_reason_code_check"
  CHECK (
    ("reconciliationDecision" IS NULL AND "reconciliationNote" IS NULL)
    OR (
      "reconciliationDecision" IS NOT NULL
      AND "reconciliationNote" IS NOT NULL
      AND (
        (
          "reconciliationDecision" = 'RETRY_APPROVED'
          AND "reconciliationNote" IN (
            'PROVIDER_CONFIRMED_NOT_ACCEPTED',
            'LEGACY_FREE_TEXT_REDACTED'
          )
        )
        OR (
          "reconciliationDecision" = 'CANCELLED'
          AND "reconciliationNote" IN (
            'PROVIDER_CONFIRMED_NOT_ACCEPTED',
            'EVIDENCE_UNAVAILABLE',
            'SECURITY_RESPONSE',
            'RECIPIENT_REQUEST',
            'LEGACY_FREE_TEXT_REDACTED'
          )
        )
      )
    )
  ) NOT VALID;

ALTER TABLE "notification_outbox"
  VALIDATE CONSTRAINT "notification_outbox_quarantine_contract_check";
ALTER TABLE "notification_outbox"
  VALIDATE CONSTRAINT "notification_outbox_reconciliation_reason_code_check";

COMMIT;
