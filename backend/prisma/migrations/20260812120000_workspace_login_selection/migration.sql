CREATE TABLE "workspace_login_challenges" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "nonceHash" TEXT NOT NULL,
    "candidates" JSONB NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workspace_login_challenges_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "workspace_login_challenges_tokenHash_key"
    ON "workspace_login_challenges"("tokenHash");
CREATE INDEX "workspace_login_challenges_expiresAt_idx"
    ON "workspace_login_challenges"("expiresAt");
CREATE INDEX "workspace_login_challenges_usedAt_idx"
    ON "workspace_login_challenges"("usedAt");
