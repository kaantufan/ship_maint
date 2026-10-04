-- Bind typed evidence and an exact deterministic multipart range manifest to
-- every durable mobile attachment allocation. Existing rows are drain-only:
-- MP4/PDF remain FILE, while historical image media remains PHOTO.
CREATE TYPE "MobileEvidenceKind" AS ENUM ('PHOTO', 'FILE', 'SIGNATURE');

ALTER TABLE "mobile_attachment_uploads"
  ADD COLUMN "evidenceKind" "MobileEvidenceKind",
  ADD COLUMN "multipartPartSize" INTEGER,
  ADD COLUMN "multipartPartCount" INTEGER,
  ADD COLUMN "multipartManifestHash" TEXT,
  ADD COLUMN "multipartIntentExpiresAt" TIMESTAMP(3);

UPDATE "mobile_attachment_uploads"
SET "evidenceKind" = CASE
      WHEN "declaredMimeType" LIKE 'image/%' THEN 'PHOTO'::"MobileEvidenceKind"
      ELSE 'FILE'::"MobileEvidenceKind"
    END,
    "multipartPartSize" = 5242880,
    "multipartPartCount" = CEIL("byteSize"::numeric / 5242880)::integer,
    "multipartManifestHash" = encode(digest(
      convert_to('mobile-multipart-manifest-v2', 'UTF8') || decode('00', 'hex')
      || convert_to("byteSize"::text, 'UTF8') || decode('00', 'hex')
      || convert_to('5242880', 'UTF8') || decode('00', 'hex')
      || convert_to(CEIL("byteSize"::numeric / 5242880)::integer::text, 'UTF8'),
      'sha256'
    ), 'hex'),
    "multipartIntentExpiresAt" = "uploadExpiresAt";

ALTER TABLE "mobile_attachment_uploads"
  ALTER COLUMN "evidenceKind" SET NOT NULL,
  ALTER COLUMN "multipartPartSize" SET NOT NULL,
  ALTER COLUMN "multipartPartCount" SET NOT NULL,
  ALTER COLUMN "multipartManifestHash" SET NOT NULL,
  ALTER COLUMN "multipartIntentExpiresAt" SET NOT NULL,
  ADD CONSTRAINT "mobile_attachment_multipart_part_size_check"
    CHECK ("multipartPartSize" BETWEEN 1 AND 5242880),
  ADD CONSTRAINT "mobile_attachment_multipart_part_count_check"
    CHECK ("multipartPartCount" BETWEEN 1 AND 10000),
  ADD CONSTRAINT "mobile_attachment_multipart_count_matches_size_check"
    CHECK ("multipartPartCount" = CEIL("byteSize"::numeric / "multipartPartSize")::integer),
  ADD CONSTRAINT "mobile_attachment_multipart_manifest_hash_check"
    CHECK ("multipartManifestHash" = encode(digest(
      convert_to('mobile-multipart-manifest-v2', 'UTF8') || decode('00', 'hex')
      || convert_to("byteSize"::text, 'UTF8') || decode('00', 'hex')
      || convert_to("multipartPartSize"::text, 'UTF8') || decode('00', 'hex')
      || convert_to("multipartPartCount"::text, 'UTF8'),
      'sha256'
    ), 'hex')),
  ADD CONSTRAINT "mobile_attachment_evidence_mime_check"
    CHECK (
      ("evidenceKind" = 'PHOTO' AND "declaredMimeType" IN ('image/jpeg', 'image/png'))
      OR ("evidenceKind" = 'SIGNATURE' AND "declaredMimeType" = 'image/png')
      OR ("evidenceKind" = 'FILE' AND "declaredMimeType" IN ('application/pdf', 'video/mp4'))
    );

CREATE OR REPLACE FUNCTION "mobile_attachment_evidence_manifest_immutable_guard"() RETURNS trigger AS $$
BEGIN
  IF OLD."evidenceKind" IS DISTINCT FROM NEW."evidenceKind"
     OR OLD."multipartPartSize" IS DISTINCT FROM NEW."multipartPartSize"
     OR OLD."multipartPartCount" IS DISTINCT FROM NEW."multipartPartCount"
     OR OLD."multipartManifestHash" IS DISTINCT FROM NEW."multipartManifestHash" THEN
    RAISE EXCEPTION 'mobile attachment evidence manifest is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "mobile_attachment_evidence_manifest_immutable_trigger"
BEFORE UPDATE ON "mobile_attachment_uploads"
FOR EACH ROW EXECUTE FUNCTION "mobile_attachment_evidence_manifest_immutable_guard"();

CREATE OR REPLACE FUNCTION "mobile_attachment_multipart_intent_expiry_owner_guard"() RETURNS trigger AS $$
BEGIN
  IF OLD."multipartIntentExpiresAt" IS DISTINCT FROM NEW."multipartIntentExpiresAt"
     AND (OLD."initializationLeaseToken" IS NULL
          OR OLD."initializationLeaseExpiresAt" IS NULL
          OR OLD."initializationLeaseExpiresAt" <= clock_timestamp()
          OR NEW."initializationLeaseToken" IS DISTINCT FROM OLD."initializationLeaseToken"
          OR NEW."initializationLeaseExpiresAt" IS DISTINCT FROM OLD."initializationLeaseExpiresAt"
          OR NEW."multipartIntentExpiresAt" <= clock_timestamp()) THEN
    RAISE EXCEPTION 'mobile attachment intent expiry requires a live initialization owner' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "mobile_attachment_multipart_intent_expiry_owner_trigger"
BEFORE UPDATE ON "mobile_attachment_uploads"
FOR EACH ROW EXECUTE FUNCTION "mobile_attachment_multipart_intent_expiry_owner_guard"();
