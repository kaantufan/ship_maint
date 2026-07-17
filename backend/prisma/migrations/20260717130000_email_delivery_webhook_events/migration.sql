-- Task 5: persist normalized, replay-safe provider delivery events.
BEGIN;

ALTER TABLE "notification_outbox"
    ADD COLUMN "providerNextRetryAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "notification_outbox_id_companyId_key"
    ON "notification_outbox"("id", "companyId");

CREATE TYPE "EmailDeliveryEventDisposition" AS ENUM ('APPLIED', 'REJECTED_TRANSITION');

CREATE TABLE "email_delivery_events" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "outboxId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "eventIdHash" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "normalizedStatus" "NotificationDeliveryStatus" NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "retryAt" TIMESTAMP(3),
    "disposition" "EmailDeliveryEventDisposition" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_delivery_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "email_delivery_events_companyId_eventIdHash_key"
    ON "email_delivery_events"("companyId", "eventIdHash");

CREATE INDEX "email_delivery_events_companyId_outboxId_occurredAt_idx"
    ON "email_delivery_events"("companyId", "outboxId", "occurredAt");

ALTER TABLE "email_delivery_events"
    ADD CONSTRAINT "email_delivery_events_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "email_delivery_events"
    ADD CONSTRAINT "email_delivery_events_outboxId_companyId_fkey"
    FOREIGN KEY ("outboxId", "companyId") REFERENCES "notification_outbox"("id", "companyId")
    ON DELETE RESTRICT ON UPDATE NO ACTION;

COMMIT;
