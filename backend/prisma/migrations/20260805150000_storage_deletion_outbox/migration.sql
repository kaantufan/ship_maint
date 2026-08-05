CREATE TABLE "storage_deletion_outbox" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastErrorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "storage_deletion_outbox_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "storage_deletion_outbox_companyId_fkey"
        FOREIGN KEY ("companyId") REFERENCES "companies"("id")
        ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "storage_deletion_outbox_companyId_objectKey_key"
    ON "storage_deletion_outbox"("companyId", "objectKey");
CREATE INDEX "storage_deletion_outbox_companyId_nextAttemptAt_createdAt_idx"
    ON "storage_deletion_outbox"("companyId", "nextAttemptAt", "createdAt");

CREATE TABLE "protected_media_migrations" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "resourceType" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "legacyPath" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "sourceSha256" TEXT NOT NULL,
    "sourceSize" INTEGER NOT NULL,
    "sourceDeletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "protected_media_migrations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "protected_media_migrations_resourceType_check"
        CHECK ("resourceType" IN ('DOCUMENT', 'PHOTO')),
    CONSTRAINT "protected_media_migrations_sourceSha256_check"
        CHECK ("sourceSha256" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "protected_media_migrations_sourceSize_check"
        CHECK ("sourceSize" > 0 AND "sourceSize" <= 10485760),
    CONSTRAINT "protected_media_migrations_companyId_fkey"
        FOREIGN KEY ("companyId") REFERENCES "companies"("id")
        ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "protected_media_migrations_companyId_resourceType_resourceId_key"
    ON "protected_media_migrations"("companyId", "resourceType", "resourceId");
CREATE UNIQUE INDEX "protected_media_migrations_companyId_objectKey_key"
    ON "protected_media_migrations"("companyId", "objectKey");
CREATE INDEX "protected_media_migrations_companyId_sourceDeletedAt_createdAt_idx"
    ON "protected_media_migrations"("companyId", "sourceDeletedAt", "createdAt");
