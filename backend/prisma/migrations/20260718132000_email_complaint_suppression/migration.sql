ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "emailDeliveryComplaintAt" TIMESTAMP(3);

-- Preserve suppression truth if this forward migration is applied to an
-- environment that already exercised the pre-marker complaint callback.
UPDATE "users" AS u
   SET "emailDeliveryComplaintAt" = history."complainedAt"
  FROM (
    SELECT evidence."companyId", evidence."recipientId", MAX(evidence."complainedAt") AS "complainedAt"
      FROM (
        SELECT o."companyId", o."recipientId", o."deliveryStatusAt" AS "complainedAt"
          FROM "notification_outbox" AS o
         WHERE o."eventType" = 'TENANT_ACCESS_INVITATION'
           AND o."channel" = 'EMAIL'
           AND o."deliveryStatus" = 'COMPLAINED'
           AND o."recipientId" IS NOT NULL
           AND o."deliveryStatusAt" IS NOT NULL
        UNION ALL
        SELECT o."companyId", o."recipientId", e."occurredAt" AS "complainedAt"
          FROM "email_delivery_events" AS e
          JOIN "notification_outbox" AS o
            ON o."companyId" = e."companyId"
           AND o."id" = e."outboxId"
         WHERE o."eventType" = 'TENANT_ACCESS_INVITATION'
           AND o."channel" = 'EMAIL'
           AND o."recipientId" IS NOT NULL
           AND e."normalizedStatus" = 'COMPLAINED'
           AND e."disposition" = 'APPLIED'
      ) AS evidence
     GROUP BY evidence."companyId", evidence."recipientId"
  ) AS history
 WHERE u."companyId" = history."companyId"
   AND u."id" = history."recipientId"
   AND u."emailDeliveryComplaintAt" IS NULL;

-- Cancel only unsent sibling invitation jobs. Historical SENT rows retain
-- their actual delivery state; the durable user marker carries suppression.
UPDATE "notification_outbox" AS o
   SET "status" = 'DEAD_LETTER',
       "deliveryStatus" = 'DROPPED',
       "deliveryStatusAt" = CURRENT_TIMESTAMP,
       "processedAt" = CURRENT_TIMESTAMP,
       "lockExpiresAt" = NULL,
       "lockToken" = NULL,
       "lastError" = 'INVITATION_COMPLAINT_RECONSENT_REQUIRED',
       "updatedAt" = CURRENT_TIMESTAMP
  FROM "users" AS u
 WHERE o."companyId" = u."companyId"
   AND o."recipientId" = u."id"
   AND u."emailDeliveryComplaintAt" IS NOT NULL
   AND o."eventType" = 'TENANT_ACCESS_INVITATION'
   AND o."channel" = 'EMAIL'
   AND o."status" IN ('PENDING', 'PROCESSING')
   AND o."deliveryStatus" NOT IN ('CONFIRMED', 'EXPIRED', 'COMPLAINED');
