-- Native mobile devices are deliberately separate from browser device_sessions.
CREATE TABLE "mobile_devices" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "installationId" TEXT NOT NULL,
    "deviceName" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "osVersion" TEXT,
    "appVersion" TEXT,
    "publicKey" TEXT,
    "sessionId" TEXT,
    "challengeDigest" TEXT,
    "challengeExpiresAt" TIMESTAMP(3),
    "challengeUsedAt" TIMESTAMP(3),
    "refreshTokenHash" TEXT,
    "previousRefreshTokenHash" TEXT,
    "refreshGeneration" INTEGER NOT NULL DEFAULT 0,
    "refreshExpiresAt" TIMESTAMP(3),
    "authzFingerprint" TEXT,
    "integritySignals" JSONB,
    "integrityVerified" BOOLEAN NOT NULL DEFAULT false,
    "riskLevel" TEXT NOT NULL DEFAULT 'UNVERIFIED',
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "revokedAt" TIMESTAMP(3),
    "revokeReason" TEXT,
    "lastSeenAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "mobile_devices_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "mobile_push_tokens" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "tokenCiphertext" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "registeredAt" TIMESTAMP(3) NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "mobile_push_tokens_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "mobile_devices_id_companyId_key" ON "mobile_devices"("id", "companyId");
CREATE UNIQUE INDEX "mobile_devices_companyId_userId_installationId_key" ON "mobile_devices"("companyId", "userId", "installationId");
CREATE UNIQUE INDEX "mobile_devices_sessionId_key" ON "mobile_devices"("sessionId");
CREATE UNIQUE INDEX "mobile_devices_refreshTokenHash_key" ON "mobile_devices"("refreshTokenHash");
CREATE INDEX "mobile_devices_companyId_userId_isActive_idx" ON "mobile_devices"("companyId", "userId", "isActive");
CREATE INDEX "mobile_devices_companyId_challengeExpiresAt_idx" ON "mobile_devices"("companyId", "challengeExpiresAt");

CREATE UNIQUE INDEX "mobile_push_tokens_tokenHash_key" ON "mobile_push_tokens"("tokenHash");
CREATE UNIQUE INDEX "mobile_push_tokens_deviceId_platform_key" ON "mobile_push_tokens"("deviceId", "platform");
CREATE INDEX "mobile_push_tokens_companyId_userId_idx" ON "mobile_push_tokens"("companyId", "userId");
CREATE INDEX "mobile_push_tokens_companyId_deviceId_revokedAt_idx" ON "mobile_push_tokens"("companyId", "deviceId", "revokedAt");

ALTER TABLE "mobile_devices"
  ADD CONSTRAINT "mobile_devices_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "mobile_devices_user_company_fkey" FOREIGN KEY ("userId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "mobile_push_tokens"
  ADD CONSTRAINT "mobile_push_tokens_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "mobile_push_tokens_user_company_fkey" FOREIGN KEY ("userId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "mobile_push_tokens_device_company_fkey" FOREIGN KEY ("deviceId", "companyId") REFERENCES "mobile_devices"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE;
