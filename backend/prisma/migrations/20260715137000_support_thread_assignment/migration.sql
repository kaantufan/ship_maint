ALTER TABLE "support_threads" ADD COLUMN "assignedAdminId" TEXT;

CREATE INDEX "support_threads_assignedAdminId_status_lastMessageAt_idx"
    ON "support_threads"("assignedAdminId", "status", "lastMessageAt");

ALTER TABLE "support_threads"
    ADD CONSTRAINT "support_threads_assignedAdminId_fkey"
    FOREIGN KEY ("assignedAdminId") REFERENCES "admin_users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
