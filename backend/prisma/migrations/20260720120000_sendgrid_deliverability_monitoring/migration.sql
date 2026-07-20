BEGIN;

-- CreateEnum
CREATE TYPE "ProviderIncidentStatus" AS ENUM ('ACTIVE', 'ACKNOWLEDGED', 'RECOVERED');

-- CreateEnum
CREATE TYPE "ProviderIncidentTrigger" AS ENUM ('HARD_BOUNCE_COUNT_1H', 'BOUNCE_RATE_24H', 'DEFERRED_DROPPED_RATE_15M', 'SPAM_REPORT', 'MIXED_STREAM');

-- CreateEnum
CREATE TYPE "ProviderMonitoringSignalType" AS ENUM ('SPAM_REPORT', 'MIXED_STREAM');

-- CreateTable
CREATE TABLE "platform_provider_states" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "stream" TEXT NOT NULL,
    "senderDisabled" BOOLEAN NOT NULL DEFAULT true,
    "monitorReady" BOOLEAN NOT NULL DEFAULT false,
    "activeIncidentId" TEXT,
    "lastMonitorAt" TIMESTAMP(3),
    "lastDailyEscalationAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "platform_provider_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_provider_incidents" (
    "id" TEXT NOT NULL,
    "stateId" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'P1',
    "status" "ProviderIncidentStatus" NOT NULL DEFAULT 'ACTIVE',
    "triggerCodes" "ProviderIncidentTrigger"[],
    "metrics" JSONB NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "windowEnd" TIMESTAMP(3) NOT NULL,
    "primaryRouteRoleId" TEXT NOT NULL,
    "backupRouteRoleId" TEXT NOT NULL,
    "escalationStage" INTEGER NOT NULL DEFAULT 1,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastTriggeredAt" TIMESTAMP(3) NOT NULL,
    "escalatedAt" TIMESTAMP(3),
    "acknowledgedAt" TIMESTAMP(3),
    "acknowledgedBy" TEXT,
    "recoveredAt" TIMESTAMP(3),
    "recoveredBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "platform_provider_incidents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_provider_signals" (
    "id" TEXT NOT NULL,
    "stateId" TEXT NOT NULL,
    "signalType" "ProviderMonitoringSignalType" NOT NULL,
    "eventIdentityHash" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "platform_provider_signals_pkey" PRIMARY KEY ("id")
);

-- Seed the fail-closed runtime boundary before application code can query it.
INSERT INTO "platform_provider_states" (
    "id", "provider", "stream", "senderDisabled", "createdAt", "updatedAt"
) VALUES (
    'sendgrid:tenant-access-invitation', 'sendgrid', 'tenant-access-invitation', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "email_delivery_events_provider_occurredAt_idx" ON "email_delivery_events"("provider", "occurredAt");
CREATE UNIQUE INDEX "platform_provider_states_activeIncidentId_key" ON "platform_provider_states"("activeIncidentId");
CREATE UNIQUE INDEX "platform_provider_states_provider_stream_key" ON "platform_provider_states"("provider", "stream");
CREATE INDEX "platform_provider_incidents_stateId_status_openedAt_idx" ON "platform_provider_incidents"("stateId", "status", "openedAt");
CREATE UNIQUE INDEX "platform_provider_signals_stateId_signalType_eventIdentityHash_key" ON "platform_provider_signals"("stateId", "signalType", "eventIdentityHash");
CREATE INDEX "platform_provider_signals_stateId_signalType_occurredAt_idx" ON "platform_provider_signals"("stateId", "signalType", "occurredAt");

-- AddForeignKey
ALTER TABLE "platform_provider_states" ADD CONSTRAINT "platform_provider_states_activeIncidentId_fkey" FOREIGN KEY ("activeIncidentId") REFERENCES "platform_provider_incidents"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "platform_provider_incidents" ADD CONSTRAINT "platform_provider_incidents_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "platform_provider_states"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "platform_provider_signals" ADD CONSTRAINT "platform_provider_signals_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "platform_provider_states"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
