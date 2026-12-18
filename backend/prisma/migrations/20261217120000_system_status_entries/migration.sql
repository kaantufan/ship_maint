-- Platform monitoring state (additive, one table, no tenant link).
-- Rollback: DROP TABLE "system_status_entries";
CREATE TABLE "system_status_entries" (
    "key" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OK',
    "detail" JSONB,
    "openedAt" TIMESTAMP(3),
    "lastSeenAt" TIMESTAMP(3),
    "lastOkAt" TIMESTAMP(3),
    "lastCheckedAt" TIMESTAMP(3) NOT NULL,
    "occurrences" INTEGER NOT NULL DEFAULT 0,
    "reopenCount" INTEGER NOT NULL DEFAULT 0,
    "seenAt" TIMESTAMP(3),
    "seenById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "emailedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "system_status_entries_pkey" PRIMARY KEY ("key"),
    CONSTRAINT "system_status_entries_key_check" CHECK ("key" ~ '^[a-z0-9-]{3,40}$'),
    CONSTRAINT "system_status_entries_status_check" CHECK ("status" IN ('OK', 'WARN', 'FAIL'))
);
