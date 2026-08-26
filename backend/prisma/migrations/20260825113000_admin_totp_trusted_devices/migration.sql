-- The previous TOTP endpoints could persist plaintext secrets and did not bind
-- authentication to recovery-code enrollment. Invalidate that legacy material
-- so every platform administrator performs one clean encrypted enrollment.
ALTER TABLE "admin_users"
    ADD COLUMN "totpPendingSecret" TEXT,
    ADD COLUMN "totpLastUsedStep" INTEGER;

UPDATE "admin_users"
SET "totpSecret" = NULL,
    "totpPendingSecret" = NULL,
    "totpLastUsedStep" = NULL,
    "totpEnabled" = false;

DELETE FROM "admin_recovery_codes";

CREATE TABLE "admin_trusted_devices" (
    "id" TEXT NOT NULL,
    "adminUserId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "securityVersionAtIssue" INTEGER NOT NULL,
    "userAgent" TEXT,
    "userAgentHash" TEXT,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokeReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "admin_trusted_devices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "admin_trusted_devices_tokenHash_key" ON "admin_trusted_devices"("tokenHash");
CREATE INDEX "admin_trusted_devices_adminUserId_revokedAt_idx" ON "admin_trusted_devices"("adminUserId", "revokedAt");
CREATE INDEX "admin_trusted_devices_expiresAt_idx" ON "admin_trusted_devices"("expiresAt");

ALTER TABLE "admin_trusted_devices"
    ADD CONSTRAINT "admin_trusted_devices_adminUserId_fkey"
    FOREIGN KEY ("adminUserId") REFERENCES "admin_users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
