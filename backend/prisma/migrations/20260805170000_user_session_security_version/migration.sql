-- Durable per-user access-session epoch for server-switch and credential
-- invalidation. Existing JWTs remain compatible while the row is at version 1;
-- an owner-controlled epoch bump invalidates them without rotating JWT_SECRET.
ALTER TABLE "users"
ADD COLUMN "securityVersion" INTEGER NOT NULL DEFAULT 1;

ALTER TABLE "users"
ADD CONSTRAINT "users_securityVersion_positive"
CHECK ("securityVersion" >= 1);
