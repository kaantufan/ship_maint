import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// This gate is intentionally opt-in. It never falls back to DATABASE_URL and
// accepts only a deliberately named PostgreSQL database on the loopback host.
const integrationUrl = process.env.NERYTH_MOBILE_ATTACHMENT_TRIGGER_TEST_DATABASE_URL;
const integrationDescribe = integrationUrl ? describe : describe.skip;
const backendRoot = path.resolve(__dirname, '../../..');

function disposableDatabase(urlValue: string): URL {
    const parsed = new URL(urlValue);
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
        throw new Error('Attachment trigger integration URL must use PostgreSQL');
    }
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) {
        throw new Error('Attachment trigger integration database must be loopback-only');
    }
    const databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
    if (!databaseName.startsWith('neryth_mobile_attachment_trigger')) {
        throw new Error('Attachment trigger integration database must use the disposable name prefix');
    }
    return parsed;
}

function runOrThrow(command: string, args: string[], options: {
    env?: NodeJS.ProcessEnv;
    input?: string;
    timeout: number;
}): string {
    const result = spawnSync(command, args, {
        cwd: backendRoot,
        encoding: 'utf8',
        env: options.env ?? process.env,
        input: options.input,
        timeout: options.timeout,
    });
    if (result.error || result.status !== 0) {
        throw new Error([
            `Command failed: ${command}`,
            result.error?.message,
            result.stdout,
            result.stderr,
        ].filter(Boolean).join('\n'));
    }
    return result.stdout;
}

function runConcurrentPsql(parsed: URL, input: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const child = spawn('psql', ['--no-psqlrc', '--set', 'ON_ERROR_STOP=1'], {
            cwd: backendRoot,
            env: {
                ...process.env,
                PGHOST: parsed.hostname,
                PGPORT: parsed.port || '5432',
                PGUSER: decodeURIComponent(parsed.username),
                PGPASSWORD: decodeURIComponent(parsed.password),
                PGDATABASE: decodeURIComponent(parsed.pathname.replace(/^\//, '')),
            },
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        const timeout = setTimeout(() => {
            child.kill('SIGKILL');
            reject(new Error('Concurrent PostgreSQL probe timed out'));
        }, 30_000);
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk) => { stdout += chunk; });
        child.stderr.on('data', (chunk) => { stderr += chunk; });
        child.on('error', (error) => {
            clearTimeout(timeout);
            reject(error);
        });
        child.on('close', (code) => {
            clearTimeout(timeout);
            if (code === 0) resolve(stdout);
            else reject(new Error(`Concurrent PostgreSQL probe failed (${code})\n${stdout}\n${stderr}`));
        });
        child.stdin.end(input);
    });
}

const concurrencyFixtureSql = String.raw`
DELETE FROM "mobile_attachment_uploads" WHERE "companyId" = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
DELETE FROM "mobile_devices" WHERE "companyId" = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
DELETE FROM "users" WHERE "companyId" = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
DELETE FROM "facilities" WHERE "companyId" = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
DELETE FROM "companies" WHERE "id" = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

INSERT INTO "companies" ("id", "name", "subdomain", "updatedAt") VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Mobile Attachment Concurrency', 'mobile-attachment-concurrency', clock_timestamp());
INSERT INTO "facilities" ("id", "name", "sector", "companyId", "updatedAt") VALUES
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Fixture Facility', 'MARITIME', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', clock_timestamp());
INSERT INTO "users" ("id", "email", "passwordHash", "name", "role", "status", "companyId", "updatedAt") VALUES
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'mobile-concurrency@example.invalid', 'fixture-only', 'Fixture User', 'TECHNICIAN', 'APPROVED', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', clock_timestamp()),
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccd', 'mobile-concurrency-2@example.invalid', 'fixture-only', 'Fixture User 2', 'TECHNICIAN', 'APPROVED', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', clock_timestamp());
INSERT INTO "mobile_devices" (
  "id", "companyId", "userId", "installationId", "deviceName", "platform", "isActive", "updatedAt"
) VALUES (
  'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'fixture-installation', 'Fixture Device', 'IOS', true, clock_timestamp()
), (
  'dddddddd-dddd-4ddd-8ddd-ddddddddddde', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'cccccccc-cccc-4ccc-8ccc-cccccccccccd', 'fixture-installation-2', 'Fixture Device 2', 'ANDROID', true, clock_timestamp()
);
`;

function actualAttachmentInsert(input: {
    id: string;
    evidenceId: string;
    idempotencyKey: string;
    allocationId: string;
    byteSize?: number;
    userId?: string;
    deviceId?: string;
}): string {
    return String.raw`
INSERT INTO "mobile_attachment_uploads" (
  "id", "companyId", "facilityId", "userId", "deviceId",
  "clientEvidenceId", "initIdempotencyKey", "initRequestHash", "entityType", "entityId",
  "fileName", "evidenceKind", "declaredMimeType", "byteSize", "declaredSha256",
  "multipartPartSize", "multipartPartCount", "multipartManifestHash", "objectKey",
  "clientAllocationId", "uploadExpiresAt", "multipartIntentExpiresAt", "state", "providerLifecycle",
  "cleanupAction", "cleanupReason", "updatedAt"
) VALUES (
  '${input.id}', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  '${input.userId ?? 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'}', '${input.deviceId ?? 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'}',
  '${input.evidenceId}', '${input.idempotencyKey}', repeat('a', 64), 'WorkOrder', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  'evidence.jpg', 'PHOTO', 'image/jpeg', ${input.byteSize ?? 128}, repeat('b', 64),
  5242880, CEIL(${input.byteSize ?? 128}::numeric / 5242880)::integer,
  encode(digest(convert_to('mobile-multipart-manifest-v2', 'UTF8') || decode('00', 'hex')
    || convert_to('${input.byteSize ?? 128}', 'UTF8') || decode('00', 'hex')
    || convert_to('5242880', 'UTF8') || decode('00', 'hex')
    || convert_to(CEIL(${input.byteSize ?? 128}::numeric / 5242880)::integer::text, 'UTF8'), 'sha256'), 'hex'),
  'mobile-private/${input.id}',
  '${input.allocationId}', clock_timestamp() + interval '15 minutes', clock_timestamp() + interval '15 minutes', 'STAGED', 'ALLOCATING',
  'ABORT', 'PROVIDER_ALLOCATION_RECOVERY', clock_timestamp()
)
ON CONFLICT DO NOTHING;
`;
}

const hostileProbeSql = String.raw`
CREATE TEMP TABLE attachment_probe
  (LIKE public.mobile_attachment_uploads INCLUDING DEFAULTS INCLUDING CONSTRAINTS);

CREATE TRIGGER a_mobile_attachment_completion_lease_guard
BEFORE UPDATE ON attachment_probe
FOR EACH ROW EXECUTE FUNCTION public.mobile_attachment_completion_lease_guard();

CREATE TRIGGER b_mobile_attachment_upload_immutable_guard
BEFORE UPDATE ON attachment_probe
FOR EACH ROW EXECUTE FUNCTION public.mobile_attachment_upload_immutable_guard();

CREATE TRIGGER c_mobile_attachment_init_idempotency_guard
BEFORE UPDATE ON attachment_probe
FOR EACH ROW EXECUTE FUNCTION public.mobile_attachment_init_idempotency_guard();

CREATE TRIGGER d_mobile_attachment_evidence_manifest_immutable_guard
BEFORE UPDATE ON attachment_probe
FOR EACH ROW EXECUTE FUNCTION public.mobile_attachment_evidence_manifest_immutable_guard();

CREATE TRIGGER e_mobile_attachment_multipart_intent_expiry_owner_guard
BEFORE UPDATE ON attachment_probe
FOR EACH ROW EXECUTE FUNCTION public.mobile_attachment_multipart_intent_expiry_owner_guard();

INSERT INTO attachment_probe (
  "id", "companyId", "facilityId", "userId", "deviceId",
  "clientEvidenceId", "initIdempotencyKey", "initRequestHash", "entityType", "entityId",
  "fileName", "evidenceKind", "declaredMimeType", "byteSize", "declaredSha256",
  "multipartPartSize", "multipartPartCount", "multipartManifestHash", "objectKey",
  "clientAllocationId", "providerUploadHash", "providerUploadIdCiphertext",
  "uploadExpiresAt", "multipartIntentExpiresAt", "state", "providerLifecycle",
  "scannerStatus", "cleanupAttemptCount", "createdAt", "updatedAt"
) VALUES
  ('provider-result', 'company', 'facility', 'user', 'device',
   '00000000-0000-4000-8000-000000000001', 'probe-provider-result-0001', repeat('1', 64), 'WorkOrder', 'entity',
   'evidence.jpg', 'PHOTO', 'image/jpeg', 128, repeat('a', 64), 5242880, 1,
   encode(digest(convert_to('mobile-multipart-manifest-v2', 'UTF8') || decode('00', 'hex')
     || convert_to('128', 'UTF8') || decode('00', 'hex') || convert_to('5242880', 'UTF8')
     || decode('00', 'hex') || convert_to('1', 'UTF8'), 'sha256'), 'hex'), 'private/provider-result',
   'allocation-provider-result', NULL, NULL,
   clock_timestamp() + interval '15 minutes', clock_timestamp() + interval '15 minutes', 'STAGED', 'ALLOCATING',
   'UNAVAILABLE', 0, clock_timestamp(), clock_timestamp()),
  ('initialization', 'company', 'facility', 'user', 'device',
   '00000000-0000-4000-8000-000000000002', 'probe-initialization-0002', repeat('2', 64), 'WorkOrder', 'entity',
   'evidence.jpg', 'PHOTO', 'image/jpeg', 128, repeat('a', 64), 5242880, 1,
   encode(digest(convert_to('mobile-multipart-manifest-v2', 'UTF8') || decode('00', 'hex')
     || convert_to('128', 'UTF8') || decode('00', 'hex') || convert_to('5242880', 'UTF8')
     || decode('00', 'hex') || convert_to('1', 'UTF8'), 'sha256'), 'hex'), 'private/initialization',
   'allocation-initialization', NULL, NULL,
   clock_timestamp() + interval '15 minutes', clock_timestamp() + interval '15 minutes', 'STAGED', 'ALLOCATING',
   'UNAVAILABLE', 0, clock_timestamp(), clock_timestamp()),
  ('completion', 'company', 'facility', 'user', 'device',
   '00000000-0000-4000-8000-000000000003', 'probe-completion-0003', repeat('3', 64), 'WorkOrder', 'entity',
   'evidence.jpg', 'PHOTO', 'image/jpeg', 128, repeat('a', 64), 5242880, 1,
   encode(digest(convert_to('mobile-multipart-manifest-v2', 'UTF8') || decode('00', 'hex')
     || convert_to('128', 'UTF8') || decode('00', 'hex') || convert_to('5242880', 'UTF8')
     || decode('00', 'hex') || convert_to('1', 'UTF8'), 'sha256'), 'hex'), 'private/completion',
   'allocation-completion', repeat('b', 64), 'ciphertext',
   clock_timestamp() + interval '15 minutes', clock_timestamp() + interval '15 minutes', 'UPLOADING', 'MULTIPART',
   'UNAVAILABLE', 0, clock_timestamp(), clock_timestamp());

INSERT INTO attachment_probe (
  "id", "companyId", "facilityId", "userId", "deviceId",
  "clientEvidenceId", "initIdempotencyKey", "initRequestHash", "entityType", "entityId",
  "fileName", "evidenceKind", "declaredMimeType", "byteSize", "declaredSha256",
  "multipartPartSize", "multipartPartCount", "multipartManifestHash", "objectKey",
  "clientAllocationId", "uploadExpiresAt", "multipartIntentExpiresAt", "state", "providerLifecycle", "scannerStatus",
  "cleanupAction", "cleanupReason", "cleanupAttemptedAt", "cleanupAttemptCount",
  "cleanupAvailableAt", "cleanupLeaseToken", "cleanupLeaseExpiresAt",
  "providerAbsentConfirmedAt", "storageDeletedAt", "createdAt", "updatedAt"
) VALUES
  ('terminal-live', 'company', 'facility', 'user', 'device',
   '00000000-0000-4000-8000-000000000004', 'probe-terminal-live-0004', repeat('4', 64), 'WorkOrder', 'entity',
   'evidence.jpg', 'PHOTO', 'image/jpeg', 128, repeat('a', 64), 5242880, 1,
   encode(digest(convert_to('mobile-multipart-manifest-v2', 'UTF8') || decode('00', 'hex')
     || convert_to('128', 'UTF8') || decode('00', 'hex') || convert_to('5242880', 'UTF8')
     || decode('00', 'hex') || convert_to('1', 'UTF8'), 'sha256'), 'hex'), 'private/terminal-live',
   'allocation-terminal-live', clock_timestamp() + interval '15 minutes', clock_timestamp() + interval '15 minutes', 'REJECTED', 'ABSENT', 'UNAVAILABLE',
   'ABORT', 'PROVIDER_ALLOCATION_RECOVERY', clock_timestamp(), 1, clock_timestamp(),
   'sweeper-live-token', clock_timestamp() + interval '5 minutes',
   clock_timestamp(), clock_timestamp(), clock_timestamp(), clock_timestamp()),
  ('terminal-expired', 'company', 'facility', 'user', 'device',
   '00000000-0000-4000-8000-000000000005', 'probe-terminal-expired-0005', repeat('5', 64), 'WorkOrder', 'entity',
   'evidence.jpg', 'PHOTO', 'image/jpeg', 128, repeat('a', 64), 5242880, 1,
   encode(digest(convert_to('mobile-multipart-manifest-v2', 'UTF8') || decode('00', 'hex')
     || convert_to('128', 'UTF8') || decode('00', 'hex') || convert_to('5242880', 'UTF8')
     || decode('00', 'hex') || convert_to('1', 'UTF8'), 'sha256'), 'hex'), 'private/terminal-expired',
   'allocation-terminal-expired', clock_timestamp() + interval '15 minutes', clock_timestamp() + interval '15 minutes', 'REJECTED', 'ABSENT', 'UNAVAILABLE',
   'ABORT', 'PROVIDER_ALLOCATION_RECOVERY', clock_timestamp(), 1, clock_timestamp(),
   'sweeper-expired-token', clock_timestamp() - interval '5 minutes',
   clock_timestamp(), clock_timestamp(), clock_timestamp(), clock_timestamp());

-- Provider evidence cannot be written without the exact, live provider owner.
DO $probe$
BEGIN
  BEGIN
    UPDATE attachment_probe SET "detectedMimeType" = 'image/jpeg' WHERE "id" = 'provider-result';
    RAISE EXCEPTION 'expected ownerless provider result rejection';
  EXCEPTION WHEN check_violation THEN
    IF position('provider result requires a matching live owner' IN SQLERRM) = 0 THEN RAISE; END IF;
  END;
END $probe$;

DO $probe$
BEGIN
  BEGIN
    UPDATE attachment_probe SET "clientUploadTokenHash" = repeat('6', 64)
    WHERE "id" = 'provider-result';
    RAISE EXCEPTION 'expected ownerless client upload token rejection';
  EXCEPTION WHEN check_violation THEN
    IF position('client upload token requires a live initialization owner' IN SQLERRM) = 0 THEN RAISE; END IF;
  END;
END $probe$;

-- Client evidence identity and its canonical request hash are immutable.
DO $probe$
BEGIN
  BEGIN
    UPDATE attachment_probe SET "initRequestHash" = repeat('f', 64)
    WHERE "id" = 'provider-result';
    RAISE EXCEPTION 'expected immutable client evidence identity rejection';
  EXCEPTION WHEN check_violation THEN
    IF position('client evidence identity is immutable' IN SQLERRM) = 0 THEN RAISE; END IF;
  END;
END $probe$;

-- Evidence semantics and every range-manifest identity field are immutable.
DO $probe$
BEGIN
  BEGIN
    UPDATE attachment_probe SET "evidenceKind" = 'FILE' WHERE "id" = 'provider-result';
    RAISE EXCEPTION 'expected immutable evidence manifest rejection';
  EXCEPTION WHEN check_violation THEN
    IF position('evidence manifest is immutable' IN SQLERRM) = 0 THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE attachment_probe SET "multipartPartSize" = 1 WHERE "id" = 'provider-result';
    RAISE EXCEPTION 'expected immutable range manifest rejection';
  EXCEPTION WHEN check_violation THEN
    IF position('evidence manifest is immutable' IN SQLERRM) = 0 THEN RAISE; END IF;
  END;
END $probe$;

-- Presigned intent expiry is mutable only while the exact initialization
-- owner holds its live lease; an unowned extension is rejected at the DB edge.
DO $probe$
BEGIN
  BEGIN
    UPDATE attachment_probe
    SET "multipartIntentExpiresAt" = clock_timestamp() + interval '30 minutes'
    WHERE "id" = 'provider-result';
    RAISE EXCEPTION 'expected unowned intent expiry rejection';
  EXCEPTION WHEN check_violation THEN
    IF position('intent expiry requires a live initialization owner' IN SQLERRM) = 0 THEN RAISE; END IF;
  END;
END $probe$;

UPDATE attachment_probe
SET "initializationLeaseToken" = 'intent-owner',
    "initializationLeaseExpiresAt" = clock_timestamp() + interval '5 minutes'
WHERE "id" = 'provider-result';
UPDATE attachment_probe
SET "multipartIntentExpiresAt" = clock_timestamp() + interval '30 minutes'
WHERE "id" = 'provider-result';
UPDATE attachment_probe
SET "initializationLeaseToken" = NULL, "initializationLeaseExpiresAt" = NULL
WHERE "id" = 'provider-result';

-- A single live initialization owner fences provider allocation and cannot be
-- preempted by a concurrent duplicate.
UPDATE attachment_probe SET
  "initializationLeaseToken" = 'initialization-owner',
  "initializationLeaseExpiresAt" = clock_timestamp() + interval '5 minutes'
WHERE "id" = 'initialization';

DO $probe$
BEGIN
  BEGIN
    UPDATE attachment_probe SET
      "initializationLeaseToken" = 'concurrent-owner',
      "initializationLeaseExpiresAt" = clock_timestamp() + interval '5 minutes'
    WHERE "id" = 'initialization';
    RAISE EXCEPTION 'expected initialization owner preemption rejection';
  EXCEPTION WHEN check_violation THEN
    IF position('initialization claim is invalid' IN SQLERRM) = 0 THEN RAISE; END IF;
  END;
END $probe$;

-- The opaque client completion token may be committed only by the live
-- initialization owner.
UPDATE attachment_probe SET "clientUploadTokenHash" = repeat('6', 64)
WHERE "id" = 'initialization';

-- A cleanup claim and its provider result remain distinct phases.
DO $probe$
BEGIN
  BEGIN
    UPDATE attachment_probe SET
      "cleanupLeaseToken" = 'claim-with-result',
      "cleanupLeaseExpiresAt" = clock_timestamp() + interval '5 minutes',
      "detectedMimeType" = 'image/jpeg'
    WHERE "id" = 'provider-result';
    RAISE EXCEPTION 'expected claim plus provider result rejection';
  EXCEPTION WHEN check_violation THEN
    IF position('cleanup claim cannot commit provider result' IN SQLERRM) = 0 THEN RAISE; END IF;
  END;
END $probe$;

-- The 0900 exact initialization delta is still enforced: over-broad fails,
-- while the exact phase transition remains valid.
DO $probe$
BEGIN
  BEGIN
    UPDATE attachment_probe SET
      "state" = 'UPLOADING', "providerLifecycle" = 'MULTIPART',
      "providerUploadHash" = repeat('b', 64), "providerUploadIdCiphertext" = 'ciphertext',
      "uploadExpiresAt" = clock_timestamp() + interval '30 minutes', "completedAt" = clock_timestamp()
    WHERE "id" = 'initialization';
    RAISE EXCEPTION 'expected over-broad initialization rejection';
  EXCEPTION WHEN check_violation THEN
    IF position('initialization transition changed disallowed fields' IN SQLERRM) = 0 THEN RAISE; END IF;
  END;
END $probe$;

UPDATE attachment_probe SET
  "state" = 'UPLOADING', "providerLifecycle" = 'MULTIPART',
  "providerUploadHash" = repeat('b', 64), "providerUploadIdCiphertext" = 'ciphertext',
  "uploadExpiresAt" = clock_timestamp() + interval '30 minutes'
WHERE "id" = 'initialization';

UPDATE attachment_probe SET
  "initializationLeaseToken" = NULL,
  "initializationLeaseExpiresAt" = NULL
WHERE "id" = 'initialization';

DO $probe$
BEGIN
  BEGIN
    UPDATE attachment_probe SET "clientUploadTokenHash" = repeat('7', 64)
    WHERE "id" = 'initialization';
    RAISE EXCEPTION 'expected immutable client upload token rejection';
  EXCEPTION WHEN check_violation THEN
    IF position('client upload token hash is immutable' IN SQLERRM) = 0 THEN RAISE; END IF;
  END;
END $probe$;

-- completionRequestHash is writable only as part of the exact completion
-- claim, and becomes immutable immediately afterward.
DO $probe$
BEGIN
  BEGIN
    UPDATE attachment_probe SET "completionRequestHash" = repeat('c', 64) WHERE "id" = 'completion';
    RAISE EXCEPTION 'expected completion hash poison rejection';
  EXCEPTION WHEN check_violation THEN
    IF position('completion request hash requires exact completion claim' IN SQLERRM) = 0 THEN RAISE; END IF;
  END;
END $probe$;

DO $probe$
BEGIN
  BEGIN
    UPDATE attachment_probe SET
      "completionRequestHash" = repeat('c', 64),
      "completionLeaseToken" = 'poisoned-completion-owner',
      "completionLeaseExpiresAt" = clock_timestamp() + interval '5 minutes',
      "fileName" = 'poisoned.jpg'
    WHERE "id" = 'completion';
    RAISE EXCEPTION 'expected over-broad completion claim rejection';
  EXCEPTION WHEN check_violation THEN
    IF position('completion claim is invalid' IN SQLERRM) = 0 THEN RAISE; END IF;
  END;
END $probe$;

UPDATE attachment_probe SET
  "completionRequestHash" = repeat('c', 64),
  "completionLeaseToken" = 'completion-owner',
  "completionLeaseExpiresAt" = clock_timestamp() + interval '5 minutes'
WHERE "id" = 'completion';

DO $probe$
BEGIN
  BEGIN
    UPDATE attachment_probe SET "completionRequestHash" = repeat('d', 64) WHERE "id" = 'completion';
    RAISE EXCEPTION 'expected immutable completion hash rejection';
  EXCEPTION WHEN check_violation THEN
    IF position('completion request hash is immutable' IN SQLERRM) = 0 THEN RAISE; END IF;
  END;
END $probe$;

-- Caller-settable session state grants no authority: it cannot steal an
-- unexpired cleanup owner and cannot reopen terminal provider absence.
BEGIN;
DO $probe$
BEGIN
  PERFORM set_config('neryth.mobile_attachment_operation', 'late_initialization_claim', true);
  IF current_setting('neryth.mobile_attachment_operation', true) <> 'late_initialization_claim' THEN
    RAISE EXCEPTION 'forged GUC was not active during hostile probe';
  END IF;

  BEGIN
    UPDATE attachment_probe SET
      "cleanupLeaseToken" = 'attacker-token',
      "cleanupLeaseExpiresAt" = clock_timestamp() + interval '5 minutes'
    WHERE "id" = 'terminal-live';
    RAISE EXCEPTION 'expected unexpired cleanup preemption rejection';
  EXCEPTION WHEN check_violation THEN
    IF position('cleanup claim is invalid' IN SQLERRM) = 0 THEN RAISE; END IF;
    IF current_setting('neryth.mobile_attachment_operation', true) <> 'late_initialization_claim' THEN
      RAISE EXCEPTION 'forged GUC was absent at cleanup rejection';
    END IF;
  END;

  BEGIN
    UPDATE attachment_probe SET
      "providerLifecycle" = 'MULTIPART',
      "providerUploadHash" = repeat('b', 64), "providerUploadIdCiphertext" = 'ciphertext',
      "providerAbsentConfirmedAt" = NULL, "storageDeletedAt" = NULL
    WHERE "id" = 'terminal-live';
    RAISE EXCEPTION 'expected terminal provider absence rejection';
  EXCEPTION WHEN check_violation THEN
    IF position('terminal provider absence cannot be reversed' IN SQLERRM) = 0 THEN RAISE; END IF;
    IF current_setting('neryth.mobile_attachment_operation', true) <> 'late_initialization_claim' THEN
      RAISE EXCEPTION 'forged GUC was absent at terminal rejection';
    END IF;
  END;
END $probe$;
ROLLBACK;

DO $probe$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM attachment_probe
    WHERE "id" = 'terminal-live'
      AND "cleanupLeaseToken" = 'sweeper-live-token'
      AND "cleanupLeaseExpiresAt" > clock_timestamp()
      AND "providerLifecycle" = 'ABSENT'
      AND "providerUploadHash" IS NULL
      AND "providerUploadIdCiphertext" IS NULL
      AND "providerAbsentConfirmedAt" IS NOT NULL
      AND "storageDeletedAt" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'terminal row changed across forged GUC rollback';
  END IF;
END $probe$;

-- An expired owner may be replaced only through the ordinary claim path, but
-- that live owner still cannot reverse terminal provider absence.
UPDATE attachment_probe SET
  "cleanupLeaseToken" = 'replacement-owner',
  "cleanupLeaseExpiresAt" = clock_timestamp() + interval '5 minutes'
WHERE "id" = 'terminal-expired';

DO $probe$
BEGIN
  BEGIN
    UPDATE attachment_probe SET
      "providerLifecycle" = 'MULTIPART',
      "providerUploadHash" = repeat('b', 64), "providerUploadIdCiphertext" = 'ciphertext',
      "providerAbsentConfirmedAt" = NULL, "storageDeletedAt" = NULL
    WHERE "id" = 'terminal-expired';
    RAISE EXCEPTION 'expected terminal reopen rejection after ordinary claim';
  EXCEPTION WHEN check_violation THEN
    IF position('terminal provider absence cannot be reversed' IN SQLERRM) = 0 THEN RAISE; END IF;
  END;
END $probe$;

-- A terminal ABSENT row may be reopened only under a live cleanup owner and
-- the exact late-initialization recovery shape.
DO $probe$
BEGIN
  BEGIN
    UPDATE attachment_probe SET
      "providerLifecycle" = 'MULTIPART',
      "providerUploadHash" = repeat('e', 64), "providerUploadIdCiphertext" = 'late-ciphertext',
      "providerAbsentConfirmedAt" = NULL, "storageDeletedAt" = NULL,
      "cleanupReason" = 'WRONG_RECOVERY_REASON', "cleanupAvailableAt" = clock_timestamp()
    WHERE "id" = 'terminal-live';
    RAISE EXCEPTION 'expected over-broad terminal late reopen rejection';
  EXCEPTION WHEN check_violation THEN
    IF position('terminal provider absence cannot be reversed' IN SQLERRM) = 0 THEN RAISE; END IF;
  END;
END $probe$;

UPDATE attachment_probe SET
  "cleanupAction" = 'ABORT',
  "cleanupReason" = 'LATE_INITIALIZATION_RECOVERY',
  "cleanupAvailableAt" = clock_timestamp()
WHERE "id" = 'terminal-expired';

UPDATE attachment_probe SET
  "providerLifecycle" = 'MULTIPART',
  "providerUploadHash" = repeat('e', 64), "providerUploadIdCiphertext" = 'late-ciphertext',
  "uploadExpiresAt" = clock_timestamp() + interval '15 minutes',
  "providerAbsentConfirmedAt" = NULL, "storageDeletedAt" = NULL
WHERE "id" = 'terminal-expired';

DO $probe$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM attachment_probe
    WHERE "id" = 'terminal-expired'
      AND "providerLifecycle" = 'MULTIPART'
      AND "storageDeletedAt" IS NULL
      AND "providerAbsentConfirmedAt" IS NULL
      AND "cleanupReason" = 'LATE_INITIALIZATION_RECOVERY'
  ) THEN
    RAISE EXCEPTION 'expected exact terminal late reopen to retain quota';
  END IF;
END $probe$;

SELECT 'HOSTILE_ATTACHMENT_TRIGGER_PROBE_PASS';
`;

// Reuse only the migrated table/trigger setup and synthetic seed INSERTs. Every
// write below targets a session-local TEMP table, never a saved native upload.
const pendingRescanProbeSql = hostileProbeSql.slice(0, hostileProbeSql.indexOf('-- Provider evidence cannot')) + String.raw`
INSERT INTO attachment_probe
SELECT (jsonb_populate_record(NULL::attachment_probe, to_jsonb(source) || jsonb_build_object(
  'id', 'pending-rescan', 'state', 'PENDING_SCAN', 'providerLifecycle', 'OBJECT',
  'scannerStatus', 'UNAVAILABLE', 'quarantineReason', 'SCANNER_UNAVAILABLE',
  'observedSha256', source."declaredSha256", 'detectedMimeType', source."declaredMimeType",
  'finalizedObjectAt', clock_timestamp() - interval '1 hour',
  'completedAt', clock_timestamp() - interval '1 hour',
  'completionRequestHash', repeat('c', 64),
  'multipartIntentExpiresAt', clock_timestamp() - interval '1 hour'
))).* FROM attachment_probe source WHERE source."id" = 'completion';

-- This exact token-only claim is the RED regression against the old trigger.
UPDATE attachment_probe SET
  "completionLeaseToken" = 'rescan-owner',
  "completionLeaseExpiresAt" = clock_timestamp() + interval '5 minutes'
WHERE "id" = 'pending-rescan';

DO $probe$
DECLARE
  original attachment_probe%ROWTYPE;
  candidate JSONB;
  patch JSONB;
  rejected BOOLEAN;
  probe_id TEXT;
  delta TEXT;
  probe_index INTEGER := 0;
  prior_completed_at TIMESTAMP(3);
BEGIN
  SELECT * INTO STRICT original FROM attachment_probe WHERE "id" = 'pending-rescan';
  IF original."state" <> 'PENDING_SCAN' OR original."scannerStatus" <> 'UNAVAILABLE'
     OR original."providerLifecycle" <> 'OBJECT' OR original."cleanupAction" IS NOT NULL
     OR original."cleanupAvailableAt" IS NOT NULL OR original."storageDeletedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'rescan claim must retain pending private custody without cleanup';
  END IF;
  candidate := to_jsonb(original) || jsonb_build_object(
    'completionLeaseToken', NULL, 'completionLeaseExpiresAt', NULL
  );

  -- Valid but ineligible OLD rows must not acquire a rescan owner. Table
  -- constraints remain enabled, so terminal absence uses its actual phase.
  FOR patch IN SELECT value FROM jsonb_array_elements(jsonb_build_array(
    jsonb_build_object('state', 'AVAILABLE'),
    jsonb_build_object('state', 'QUARANTINED'),
    jsonb_build_object('scannerStatus', 'CLEAN'),
    jsonb_build_object('quarantineReason', NULL),
    jsonb_build_object('quarantineReason', 'OTHER_REASON'),
    jsonb_build_object('completionRequestHash', NULL),
    jsonb_build_object('observedSha256', NULL),
    jsonb_build_object('observedSha256', repeat('b', 64)),
    jsonb_build_object('detectedMimeType', NULL),
    jsonb_build_object('detectedMimeType', 'image/png'),
    jsonb_build_object('completedAt', NULL),
    jsonb_build_object('cleanupAction', 'DELETE', 'cleanupReason', 'RECOVERY', 'cleanupAvailableAt', clock_timestamp()),
    jsonb_build_object('cleanupReason', 'RECOVERY'),
    jsonb_build_object('cleanupAvailableAt', clock_timestamp()),
    jsonb_build_object('cleanupLeaseToken', 'cleanup-owner', 'cleanupLeaseExpiresAt', clock_timestamp() + interval '5 minutes'),
    jsonb_build_object('completionLeaseToken', 'live-competitor', 'completionLeaseExpiresAt', clock_timestamp() + interval '5 minutes'),
    jsonb_build_object('state', 'REJECTED', 'providerLifecycle', 'ABSENT', 'providerAbsentConfirmedAt', clock_timestamp()),
    jsonb_build_object('state', 'REJECTED', 'providerLifecycle', 'ABSENT',
      'providerAbsentConfirmedAt', clock_timestamp(), 'storageDeletedAt', clock_timestamp(), 'cleanupAttemptedAt', clock_timestamp())
  )) LOOP
    probe_index := probe_index + 1;
    probe_id := 'rescan-ineligible-' || probe_index;
    INSERT INTO attachment_probe
      SELECT (jsonb_populate_record(NULL::attachment_probe, candidate || patch || jsonb_build_object('id', probe_id))).*;
    rejected := false;
    BEGIN
      UPDATE attachment_probe SET
        "completionLeaseToken" = 'hostile-owner',
        "completionLeaseExpiresAt" = clock_timestamp() + interval '5 minutes'
      WHERE "id" = probe_id;
    EXCEPTION WHEN check_violation THEN rejected := true;
    END;
    IF NOT rejected THEN RAISE EXCEPTION 'ineligible rescan claim was accepted: %', probe_index; END IF;
  END LOOP;

  INSERT INTO attachment_probe
    SELECT (jsonb_populate_record(NULL::attachment_probe, candidate || jsonb_build_object('id', 'rescan-exact-delta'))).*;
  FOREACH delta IN ARRAY ARRAY[
    '"completionRequestHash" = repeat(''d'', 64)',
    '"completionRequestHash" = NULL',
    '"state" = ''AVAILABLE'', "scannerStatus" = ''CLEAN'', "quarantineReason" = NULL',
    '"companyId" = ''other-company''', '"facilityId" = ''other-facility''',
    '"userId" = ''other-user''', '"deviceId" = ''other-device''',
    '"objectKey" = ''private/other''', '"clientAllocationId" = ''other-allocation''',
    '"fileName" = ''changed.jpg''', '"observedSha256" = repeat(''d'', 64)',
    '"finalizedObjectAt" = NULL', '"completedAt" = clock_timestamp()',
    '"providerUploadHash" = repeat(''d'', 64)',
    '"providerAbsentConfirmedAt" = clock_timestamp()',
    '"cleanupAction" = ''DELETE'', "cleanupReason" = ''RECOVERY'', "cleanupAvailableAt" = clock_timestamp()'
  ] LOOP
    rejected := false;
    BEGIN
      EXECUTE 'UPDATE attachment_probe SET "completionLeaseToken" = ''hostile-owner'', '
        || '"completionLeaseExpiresAt" = clock_timestamp() + interval ''5 minutes'', ' || delta
        || ' WHERE "id" = ''rescan-exact-delta''';
    EXCEPTION WHEN check_violation THEN rejected := true;
    END;
    IF NOT rejected THEN RAISE EXCEPTION 'rescan claim changed fields beyond its exact lease delta'; END IF;
  END LOOP;

  -- Neither clearing an isolated owner nor committing a stale verdict is valid.
  rejected := false;
  BEGIN
    UPDATE attachment_probe SET "completionLeaseToken" = NULL, "completionLeaseExpiresAt" = NULL
    WHERE "id" = 'pending-rescan';
  EXCEPTION WHEN check_violation THEN rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'rescan owner was erased without an owned result'; END IF;

  INSERT INTO attachment_probe
    SELECT (jsonb_populate_record(NULL::attachment_probe, candidate || jsonb_build_object(
      'id', 'rescan-interrupted', 'completionLeaseToken', 'expired-owner',
      'completionLeaseExpiresAt', clock_timestamp() - interval '5 minutes'
    ))).*;
  rejected := false;
  BEGIN
    UPDATE attachment_probe SET "state" = 'AVAILABLE', "scannerStatus" = 'CLEAN',
      "quarantineReason" = NULL, "completedAt" = clock_timestamp(),
      "completionLeaseToken" = NULL, "completionLeaseExpiresAt" = NULL
    WHERE "id" = 'rescan-interrupted';
  EXCEPTION WHEN check_violation THEN rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'expired rescan owner published a verdict'; END IF;
  UPDATE attachment_probe SET "completionLeaseToken" = 'replacement-owner',
    "completionLeaseExpiresAt" = clock_timestamp() + interval '5 minutes'
  WHERE "id" = 'rescan-interrupted';

  -- A failed daemon result remains pending and can receive a new exact claim.
  UPDATE attachment_probe SET "completedAt" = clock_timestamp(),
    "completionLeaseToken" = NULL, "completionLeaseExpiresAt" = NULL
  WHERE "id" = 'pending-rescan';
  UPDATE attachment_probe SET "completionLeaseToken" = 'rescan-second-owner',
    "completionLeaseExpiresAt" = clock_timestamp() + interval '5 minutes'
  WHERE "id" = 'pending-rescan';
  SELECT "completedAt" INTO STRICT prior_completed_at FROM attachment_probe WHERE "id" = 'pending-rescan';
  UPDATE attachment_probe SET "state" = 'AVAILABLE', "scannerStatus" = 'CLEAN',
    "quarantineReason" = NULL,
    "completionLeaseToken" = NULL, "completionLeaseExpiresAt" = NULL
  WHERE "id" = 'pending-rescan';
  IF NOT EXISTS (
    SELECT 1 FROM attachment_probe WHERE "id" = 'pending-rescan'
      AND "state" = 'AVAILABLE' AND "scannerStatus" = 'CLEAN'
      AND "completionRequestHash" = original."completionRequestHash"
      AND "observedSha256" = original."observedSha256"
      AND "finalizedObjectAt" = original."finalizedObjectAt"
      AND "completedAt" = prior_completed_at
      AND "cleanupAction" IS NULL AND "cleanupAvailableAt" IS NULL
      AND "completionLeaseToken" IS NULL AND "providerLifecycle" = 'OBJECT'
  ) THEN RAISE EXCEPTION 'fresh owned rescan verdict did not preserve immutable private evidence'; END IF;
END $probe$;
SELECT 'PENDING_ATTACHMENT_RESCAN_TRIGGER_PROBE_PASS';
`;

integrationDescribe('mobile attachment fencing against disposable PostgreSQL', () => {
    it('allows exact pending scanner recovery while rejecting hostile rescan claims', () => {
        const parsed = disposableDatabase(integrationUrl!);
        const output = runOrThrow('psql', ['--no-psqlrc', '--set', 'ON_ERROR_STOP=1'], {
            env: {
                ...process.env,
                PGHOST: parsed.hostname,
                PGPORT: parsed.port || '5432',
                PGUSER: decodeURIComponent(parsed.username),
                PGPASSWORD: decodeURIComponent(parsed.password),
                PGDATABASE: decodeURIComponent(parsed.pathname.replace(/^\//, '')),
            },
            input: pendingRescanProbeSql,
            timeout: 30_000,
        });
        expect(output).toContain('PENDING_ATTACHMENT_RESCAN_TRIGGER_PROBE_PASS');
    });

    it('proves migrated trigger plus real-table concurrency fencing with the application role', async () => {
        const parsed = disposableDatabase(integrationUrl!);
        const output = runOrThrow('psql', ['--no-psqlrc', '--set', 'ON_ERROR_STOP=1'], {
            env: {
                ...process.env,
                PGHOST: parsed.hostname,
                PGPORT: parsed.port || '5432',
                PGUSER: decodeURIComponent(parsed.username),
                PGPASSWORD: decodeURIComponent(parsed.password),
                PGDATABASE: decodeURIComponent(parsed.pathname.replace(/^\//, '')),
            },
            input: hostileProbeSql,
            timeout: 30_000,
        });

        expect(output).toContain('HOSTILE_ATTACHMENT_TRIGGER_PROBE_PASS');

        const psqlEnvironment = {
            ...process.env,
            PGHOST: parsed.hostname,
            PGPORT: parsed.port || '5432',
            PGUSER: decodeURIComponent(parsed.username),
            PGPASSWORD: decodeURIComponent(parsed.password),
            PGDATABASE: decodeURIComponent(parsed.pathname.replace(/^\//, '')),
        };
        runOrThrow('psql', ['--no-psqlrc', '--set', 'ON_ERROR_STOP=1'], {
            env: psqlEnvironment,
            input: concurrencyFixtureSql,
            timeout: 30_000,
        });

        const sameEvidenceLock = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:dddddddd-dddd-4ddd-8ddd-dddddddddddd:10000000-0000-4000-8000-000000000001";
        const sameEvidenceA = String.raw`
BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('${sameEvidenceLock}', 0));
SELECT pg_advisory_xact_lock(hashtextextended('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:cccccccc-cccc-4ccc-8ccc-cccccccccccc:dddddddd-dddd-4ddd-8ddd-dddddddddddd', 0));
SELECT pg_sleep(0.15);
${actualAttachmentInsert({
        id: '11000000-0000-4000-8000-000000000001',
        evidenceId: '10000000-0000-4000-8000-000000000001',
        idempotencyKey: 'concurrent-same-evidence-0001',
        allocationId: 'allocation-same-evidence-a',
    })}
COMMIT;
`;
        const sameEvidenceB = String.raw`
BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('${sameEvidenceLock}', 0));
SELECT pg_advisory_xact_lock(hashtextextended('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:cccccccc-cccc-4ccc-8ccc-cccccccccccc:dddddddd-dddd-4ddd-8ddd-dddddddddddd', 0));
${actualAttachmentInsert({
        id: '11000000-0000-4000-8000-000000000002',
        evidenceId: '10000000-0000-4000-8000-000000000001',
        idempotencyKey: 'concurrent-same-evidence-0001',
        allocationId: 'allocation-same-evidence-b',
    })}
COMMIT;
`;
        await Promise.all([
            runConcurrentPsql(parsed, sameEvidenceA),
            runConcurrentPsql(parsed, sameEvidenceB),
        ]);

        const sharedKey = 'concurrent-shared-key-0000001';
        const distinctEvidenceTransaction = (suffix: '1' | '2') => String.raw`
BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:dddddddd-dddd-4ddd-8ddd-dddddddddddd:20000000-0000-4000-8000-00000000000${suffix}', 0));
SELECT pg_advisory_xact_lock(hashtextextended('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:cccccccc-cccc-4ccc-8ccc-cccccccccccc:dddddddd-dddd-4ddd-8ddd-dddddddddddd', 0));
${actualAttachmentInsert({
        id: `22000000-0000-4000-8000-00000000000${suffix}`,
        evidenceId: `20000000-0000-4000-8000-00000000000${suffix}`,
        idempotencyKey: sharedKey,
        allocationId: `allocation-shared-key-${suffix}`,
    })}
COMMIT;
`;
        await Promise.all([
            runConcurrentPsql(parsed, distinctEvidenceTransaction('1')),
            runConcurrentPsql(parsed, distinctEvidenceTransaction('2')),
        ]);

        const uniquenessOutput = runOrThrow('psql', ['--no-psqlrc', '--set', 'ON_ERROR_STOP=1', '--tuples-only', '--no-align'], {
            env: psqlEnvironment,
            input: String.raw`
SELECT 'same-evidence=' || count(*) FROM "mobile_attachment_uploads"
 WHERE "companyId" = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
   AND "clientEvidenceId" = '10000000-0000-4000-8000-000000000001';
SELECT 'same-key=' || count(*) FROM "mobile_attachment_uploads"
 WHERE "companyId" = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
   AND "initIdempotencyKey" = '${sharedKey}';
`,
            timeout: 30_000,
        });
        expect(uniquenessOutput).toContain('same-evidence=1');
        expect(uniquenessOutput).toContain('same-key=1');

        runOrThrow('psql', ['--no-psqlrc', '--set', 'ON_ERROR_STOP=1'], {
            env: psqlEnvironment,
            input: String.raw`
DELETE FROM "mobile_attachment_uploads" WHERE "companyId" = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
${actualAttachmentInsert({
        id: '33000000-0000-4000-8000-000000000001',
        evidenceId: '30000000-0000-4000-8000-000000000001',
        idempotencyKey: 'quota-seed-reservation-0001',
        allocationId: 'allocation-quota-seed',
        byteSize: 900,
    })}
`,
            timeout: 30_000,
        });

        const quotaTransaction = (suffix: '1' | '2', sleep: boolean) => {
            const userId = suffix === '1'
                ? 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
                : 'cccccccc-cccc-4ccc-8ccc-cccccccccccd';
            const deviceId = suffix === '1'
                ? 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
                : 'dddddddd-dddd-4ddd-8ddd-ddddddddddde';
            return String.raw`
BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:${deviceId}:40000000-0000-4000-8000-00000000000${suffix}', 0));
SELECT pg_advisory_xact_lock(hashtextextended('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:${userId}:${deviceId}', 0));
SELECT pg_advisory_xact_lock(hashtextextended('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb:mobile-attachment-facility-quota', 0));
${sleep ? 'SELECT pg_sleep(0.15);' : ''}
INSERT INTO "mobile_attachment_uploads" (
  "id", "companyId", "facilityId", "userId", "deviceId",
  "clientEvidenceId", "initIdempotencyKey", "initRequestHash", "entityType", "entityId",
  "fileName", "evidenceKind", "declaredMimeType", "byteSize", "declaredSha256",
  "multipartPartSize", "multipartPartCount", "multipartManifestHash", "objectKey",
  "clientAllocationId", "uploadExpiresAt", "multipartIntentExpiresAt", "state", "providerLifecycle",
  "cleanupAction", "cleanupReason", "updatedAt"
)
SELECT
  '44000000-0000-4000-8000-00000000000${suffix}',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  '${userId}', '${deviceId}',
  '40000000-0000-4000-8000-00000000000${suffix}', 'quota-concurrent-reservation-000${suffix}', repeat('c', 64),
  'WorkOrder', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'quota.jpg', 'PHOTO', 'image/jpeg', 100,
  repeat('d', 64), 5242880, 1,
  encode(digest(convert_to('mobile-multipart-manifest-v2', 'UTF8') || decode('00', 'hex')
    || convert_to('100', 'UTF8') || decode('00', 'hex') || convert_to('5242880', 'UTF8')
    || decode('00', 'hex') || convert_to('1', 'UTF8'), 'sha256'), 'hex'),
  'mobile-private/quota-${suffix}', 'allocation-quota-${suffix}',
  clock_timestamp() + interval '15 minutes', clock_timestamp() + interval '15 minutes', 'STAGED', 'ALLOCATING',
  'ABORT', 'PROVIDER_ALLOCATION_RECOVERY', clock_timestamp()
WHERE (
  SELECT COALESCE(sum("byteSize"), 0) + 100
  FROM "mobile_attachment_uploads"
  WHERE "companyId" = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    AND "facilityId" = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    AND "storageDeletedAt" IS NULL
) <= 1000;
COMMIT;
`;
        };
        await Promise.all([
            runConcurrentPsql(parsed, quotaTransaction('1', true)),
            runConcurrentPsql(parsed, quotaTransaction('2', false)),
        ]);

        const leaseTransaction = (token: string, sleep: boolean) => String.raw`
BEGIN;
UPDATE "mobile_attachment_uploads"
SET "initializationLeaseToken" = '${token}',
    "initializationLeaseExpiresAt" = clock_timestamp() + interval '5 minutes'
WHERE "id" = '33000000-0000-4000-8000-000000000001'
  AND ("initializationLeaseExpiresAt" IS NULL OR "initializationLeaseExpiresAt" <= clock_timestamp());
${sleep ? 'SELECT pg_sleep(0.15);' : ''}
COMMIT;
`;
        await Promise.all([
            runConcurrentPsql(parsed, leaseTransaction('lease-owner-a', true)),
            runConcurrentPsql(parsed, leaseTransaction('lease-owner-b', false)),
        ]);

        const concurrencyOutput = runOrThrow('psql', ['--no-psqlrc', '--set', 'ON_ERROR_STOP=1', '--tuples-only', '--no-align'], {
            env: psqlEnvironment,
            input: String.raw`
SELECT 'quota-count=' || count(*) || ',quota-bytes=' || sum("byteSize")
FROM "mobile_attachment_uploads"
WHERE "companyId" = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SELECT 'lease-count=' || count(*)
FROM "mobile_attachment_uploads"
WHERE "id" = '33000000-0000-4000-8000-000000000001'
  AND "initializationLeaseToken" IN ('lease-owner-a', 'lease-owner-b')
  AND "initializationLeaseExpiresAt" > clock_timestamp();
`,
            timeout: 30_000,
        });
        expect(concurrencyOutput).toContain('quota-count=2,quota-bytes=1000');
        expect(concurrencyOutput).toContain('lease-count=1');

        runOrThrow('psql', ['--no-psqlrc', '--set', 'ON_ERROR_STOP=1'], {
            env: psqlEnvironment,
            input: String.raw`
DELETE FROM "mobile_attachment_uploads" WHERE "companyId" = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
DELETE FROM "mobile_devices" WHERE "companyId" = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
DELETE FROM "users" WHERE "companyId" = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
DELETE FROM "facilities" WHERE "companyId" = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
DELETE FROM "companies" WHERE "id" = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
`,
            timeout: 30_000,
        });
    }, 160_000);
});
