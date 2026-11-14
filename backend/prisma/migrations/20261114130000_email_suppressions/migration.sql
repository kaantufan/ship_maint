-- Platform-wide hard-bounce suppression keyed by SHA-256 of the canonical address (no plaintext).
CREATE TABLE IF NOT EXISTS "email_suppressions" (
    "addressHash" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "email_suppressions_pkey" PRIMARY KEY ("addressHash")
);
