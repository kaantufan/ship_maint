-- v7.2 hardening sprint P0-4: admin TOTP 2FA support
ALTER TABLE "admin_users" ADD COLUMN "totpSecret" TEXT;
ALTER TABLE "admin_users" ADD COLUMN "totpEnabled" BOOLEAN NOT NULL DEFAULT false;
