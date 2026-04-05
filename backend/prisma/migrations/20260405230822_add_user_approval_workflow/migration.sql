-- CreateEnum: UserStatus for user approval workflow
CREATE TYPE "UserStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterTable: Add status field to users
ALTER TABLE "users" ADD COLUMN "status" "UserStatus" NOT NULL DEFAULT 'PENDING';

-- AlterTable: Add invitedById for self-referential invitation relation
ALTER TABLE "users" ADD COLUMN "invitedById" TEXT;

-- AddForeignKey: Self-referential relation for user invitations
ALTER TABLE "users" ADD CONSTRAINT "users_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateIndex: For faster lookups of invitations
CREATE INDEX "users_invitedById_idx" ON "users"("invitedById");
