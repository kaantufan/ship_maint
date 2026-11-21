DO $$ BEGIN
  CREATE TYPE "SubscriptionStatus" AS ENUM (
    'PENDING_EMAIL_VERIFICATION', 'TRIALING', 'ACTIVE', 'PAST_DUE',
    'SUSPENDED', 'CANCELED', 'EXPIRED'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "SubscriptionSource" AS ENUM ('SELF_SERVICE', 'ADMIN', 'PADDLE', 'MIGRATION');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "SubscriptionProvider" AS ENUM ('NONE', 'PADDLE', 'MANUAL');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "SubscriptionActorType" AS ENUM ('SYSTEM', 'USER', 'ADMIN', 'PROVIDER');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "SubscriptionEventType" AS ENUM (
    'CREATED', 'ACTIVATED', 'STATUS_CHANGED', 'AI_ASSIST_CONSUMED',
    'USAGE_WARNING', 'ENROLLMENT_EXPIRED'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TYPE "SubscriptionEventType" ADD VALUE IF NOT EXISTS 'AI_ASSIST_CONSUMED';

DO $$ BEGIN
  CREATE TYPE "SelfServiceEnrollmentStatus" AS ENUM (
    'PENDING_EMAIL_VERIFICATION', 'VERIFIED', 'EXPIRED', 'CANCELED'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "SelfServiceVerificationCommandStatus" AS ENUM (
    'PENDING', 'PROCESSING', 'COMPLETED', 'FAILED'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "photos"
  ADD COLUMN IF NOT EXISTS "fileSize" BIGINT NOT NULL DEFAULT 0;

ALTER TABLE "storage_deletion_outbox"
  ADD COLUMN IF NOT EXISTS "byteSize" BIGINT;

ALTER TABLE "companies"
  ADD COLUMN IF NOT EXISTS "logoFileSize" BIGINT,
  ADD COLUMN IF NOT EXISTS "faviconFileSize" BIGINT,
  ADD COLUMN IF NOT EXISTS "loginBgImageFileSize" BIGINT,
  ADD COLUMN IF NOT EXISTS "emailLogoFileSize" BIGINT;

CREATE TABLE IF NOT EXISTS "subscriptions" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "planCode" TEXT NOT NULL,
  "status" "SubscriptionStatus" NOT NULL,
  "source" "SubscriptionSource" NOT NULL,
  "provider" "SubscriptionProvider" NOT NULL DEFAULT 'NONE',
  "providerCustomerId" TEXT,
  "providerSubscriptionId" TEXT,
  "startedAt" TIMESTAMP(3),
  "trialStartedAt" TIMESTAMP(3),
  "trialEndsAt" TIMESTAMP(3),
  "readOnlyEndsAt" TIMESTAMP(3),
  "currentPeriodStart" TIMESTAMP(3),
  "currentPeriodEnd" TIMESTAMP(3),
  "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
  "canceledAt" TIMESTAMP(3),
  "endedAt" TIMESTAMP(3),
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "subscriptions_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "subscriptions_companyId_key"
  ON "subscriptions"("companyId");
CREATE UNIQUE INDEX IF NOT EXISTS "subscriptions_id_companyId_key"
  ON "subscriptions"("id", "companyId");
CREATE UNIQUE INDEX IF NOT EXISTS "subscriptions_providerCustomerId_key"
  ON "subscriptions"("providerCustomerId");
CREATE UNIQUE INDEX IF NOT EXISTS "subscriptions_providerSubscriptionId_key"
  ON "subscriptions"("providerSubscriptionId");
CREATE INDEX IF NOT EXISTS "subscriptions_companyId_status_idx"
  ON "subscriptions"("companyId", "status");
CREATE INDEX IF NOT EXISTS "subscriptions_status_trialEndsAt_idx"
  ON "subscriptions"("status", "trialEndsAt");
CREATE INDEX IF NOT EXISTS "subscriptions_status_currentPeriodEnd_idx"
  ON "subscriptions"("status", "currentPeriodEnd");

CREATE TABLE IF NOT EXISTS "subscription_events" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "subscriptionId" TEXT NOT NULL,
  "type" "SubscriptionEventType" NOT NULL,
  "fromStatus" "SubscriptionStatus",
  "toStatus" "SubscriptionStatus",
  "actorType" "SubscriptionActorType" NOT NULL,
  "actorId" TEXT,
  "reasonCode" TEXT NOT NULL,
  "metadata" JSONB,
  "dedupeKey" TEXT NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "subscription_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "subscription_events_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "subscription_events_subscriptionId_companyId_fkey"
    FOREIGN KEY ("subscriptionId", "companyId") REFERENCES "subscriptions"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "subscription_events_companyId_dedupeKey_key"
  ON "subscription_events"("companyId", "dedupeKey");
CREATE INDEX IF NOT EXISTS "subscription_events_companyId_occurredAt_idx"
  ON "subscription_events"("companyId", "occurredAt");
CREATE INDEX IF NOT EXISTS "subscription_events_companyId_subscriptionId_occurredAt_idx"
  ON "subscription_events"("companyId", "subscriptionId", "occurredAt");

CREATE TABLE IF NOT EXISTS "subscription_usage_snapshots" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "subscriptionId" TEXT NOT NULL,
  "day" DATE NOT NULL,
  "planCode" TEXT NOT NULL,
  "subscriptionStatus" "SubscriptionStatus" NOT NULL,
  "activeUsers" INTEGER NOT NULL,
  "facilities" INTEGER NOT NULL,
  "systems" INTEGER NOT NULL,
  "protectedStorageBytes" BIGINT NOT NULL,
  "aiAssistsRollingMonth" INTEGER NOT NULL,
  "apiRequestsRollingMonth" INTEGER NOT NULL,
  "distinctActiveUsersRollingMonth" INTEGER NOT NULL,
  "lastActivityAt" TIMESTAMP(3),
  "measuredAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "subscription_usage_snapshots_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "subscription_usage_snapshots_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "subscription_usage_snapshots_subscriptionId_companyId_fkey"
    FOREIGN KEY ("subscriptionId", "companyId") REFERENCES "subscriptions"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "subscription_usage_snapshots_companyId_day_key"
  ON "subscription_usage_snapshots"("companyId", "day");
CREATE INDEX IF NOT EXISTS "subscription_usage_snapshots_companyId_measuredAt_idx"
  ON "subscription_usage_snapshots"("companyId", "measuredAt");
CREATE INDEX IF NOT EXISTS "subscription_usage_snapshots_companyId_subscriptionId_day_idx"
  ON "subscription_usage_snapshots"("companyId", "subscriptionId", "day");

CREATE TABLE IF NOT EXISTS "self_service_enrollments" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "subscriptionId" TEXT NOT NULL,
  "ownerUserId" TEXT NOT NULL,
  "emailHash" CHAR(64) NOT NULL,
  "requestKeyHash" CHAR(64),
  "requestFingerprint" CHAR(64),
  "status" "SelfServiceEnrollmentStatus" NOT NULL DEFAULT 'PENDING_EMAIL_VERIFICATION',
  "termsVersion" TEXT NOT NULL,
  "privacyVersion" TEXT NOT NULL,
  "consentedAt" TIMESTAMP(3) NOT NULL,
  "marketingConsent" BOOLEAN NOT NULL DEFAULT false,
  "marketingConsentedAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "verifiedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "self_service_enrollments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "self_service_enrollments_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "self_service_enrollments_subscriptionId_companyId_fkey"
    FOREIGN KEY ("subscriptionId", "companyId") REFERENCES "subscriptions"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "self_service_enrollments_ownerUserId_companyId_fkey"
    FOREIGN KEY ("ownerUserId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "self_service_enrollments_companyId_key"
  ON "self_service_enrollments"("companyId");
CREATE UNIQUE INDEX IF NOT EXISTS "self_service_enrollments_subscriptionId_key"
  ON "self_service_enrollments"("subscriptionId");
CREATE UNIQUE INDEX IF NOT EXISTS "self_service_enrollments_emailHash_key"
  ON "self_service_enrollments"("emailHash");
CREATE UNIQUE INDEX IF NOT EXISTS "self_service_enrollments_requestKeyHash_key"
  ON "self_service_enrollments"("requestKeyHash");
CREATE UNIQUE INDEX IF NOT EXISTS "self_service_enrollments_ownerUserId_companyId_key"
  ON "self_service_enrollments"("ownerUserId", "companyId");
CREATE UNIQUE INDEX IF NOT EXISTS "self_service_enrollments_subscriptionId_companyId_key"
  ON "self_service_enrollments"("subscriptionId", "companyId");
CREATE INDEX IF NOT EXISTS "self_service_enrollments_companyId_status_expiresAt_idx"
  ON "self_service_enrollments"("companyId", "status", "expiresAt");
CREATE INDEX IF NOT EXISTS "self_service_enrollments_status_expiresAt_idx"
  ON "self_service_enrollments"("status", "expiresAt");

CREATE TABLE IF NOT EXISTS "self_service_verification_commands" (
  "id" TEXT NOT NULL,
  "emailHash" CHAR(64) NOT NULL,
  "workspaceHash" CHAR(64) NOT NULL,
  "status" "SelfServiceVerificationCommandStatus" NOT NULL DEFAULT 'PENDING',
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockToken" CHAR(64),
  "lockExpiresAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "self_service_verification_commands_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "self_service_verification_commands_status_nextAttemptAt_createdAt_idx"
  ON "self_service_verification_commands"("status", "nextAttemptAt", "createdAt");
CREATE INDEX IF NOT EXISTS "self_service_verification_commands_status_lockExpiresAt_idx"
  ON "self_service_verification_commands"("status", "lockExpiresAt");
CREATE INDEX IF NOT EXISTS "self_service_verification_commands_completedAt_idx"
  ON "self_service_verification_commands"("completedAt");

-- Existing authorization remains Company-driven. This idempotent backfill only
-- establishes the canonical lifecycle mirror; no Company row is rewritten.
INSERT INTO "subscriptions" (
  "id", "companyId", "planCode", "status", "source", "provider",
  "startedAt", "trialStartedAt", "trialEndsAt", "currentPeriodStart",
  "currentPeriodEnd", "endedAt", "version", "createdAt", "updatedAt"
)
SELECT
  gen_random_uuid()::text,
  c."id",
  c."plan",
  CASE
    WHEN c."status" = 'pending' THEN 'PENDING_EMAIL_VERIFICATION'::"SubscriptionStatus"
    WHEN c."status" = 'trial' AND c."trialEndsAt" IS NOT NULL AND c."trialEndsAt" <= CURRENT_TIMESTAMP THEN 'EXPIRED'::"SubscriptionStatus"
    WHEN c."status" = 'trial' THEN 'TRIALING'::"SubscriptionStatus"
    WHEN c."status" = 'past_due' THEN 'PAST_DUE'::"SubscriptionStatus"
    WHEN c."status" = 'canceled' THEN 'CANCELED'::"SubscriptionStatus"
    WHEN c."status" = 'expired' THEN 'EXPIRED'::"SubscriptionStatus"
    WHEN c."status" = 'suspended' OR c."isActive" = false THEN 'SUSPENDED'::"SubscriptionStatus"
    ELSE 'ACTIVE'::"SubscriptionStatus"
  END,
  'MIGRATION'::"SubscriptionSource",
  'NONE'::"SubscriptionProvider",
  CASE WHEN c."status" = 'pending' THEN NULL ELSE COALESCE(c."subscriptionStartDate", c."createdAt") END,
  CASE WHEN c."status" = 'trial' THEN COALESCE(c."subscriptionStartDate", c."createdAt") ELSE NULL END,
  c."trialEndsAt",
  c."subscriptionStartDate",
  COALESCE(c."subscriptionEndDate", c."trialEndsAt"),
  CASE WHEN c."status" IN ('canceled', 'expired') THEN COALESCE(c."subscriptionEndDate", c."trialEndsAt", CURRENT_TIMESTAMP) ELSE NULL END,
  1,
  c."createdAt",
  CURRENT_TIMESTAMP
FROM "companies" c
ON CONFLICT ("companyId") DO NOTHING;

INSERT INTO "subscription_events" (
  "id", "companyId", "subscriptionId", "type", "fromStatus", "toStatus",
  "actorType", "actorId", "reasonCode", "metadata", "dedupeKey", "occurredAt", "createdAt"
)
SELECT
  gen_random_uuid()::text,
  s."companyId",
  s."id",
  'CREATED'::"SubscriptionEventType",
  NULL,
  s."status",
  'SYSTEM'::"SubscriptionActorType",
  NULL,
  'LEGACY_BACKFILL',
  jsonb_build_object('planCode', s."planCode"),
  'migration:self-service-subscription-lifecycle',
  s."createdAt",
  CURRENT_TIMESTAMP
FROM "subscriptions" s
WHERE s."source" = 'MIGRATION'::"SubscriptionSource"
ON CONFLICT ("companyId", "dedupeKey") DO NOTHING;
