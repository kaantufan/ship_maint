ALTER TABLE "storage_deletion_outbox"
    ADD COLUMN "generation" INTEGER NOT NULL DEFAULT 0;
