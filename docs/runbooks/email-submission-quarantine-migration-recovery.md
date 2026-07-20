# Email Submission Quarantine Migration Recovery

This runbook covers only these exact migrations and checksums from the clean release checkout:

- `20260719120000_email_submission_quarantine`
- `20260719123000_email_submission_quarantine_hardening`

Do not use this procedure for another migration name or checksum. Do not restart backend or worker writers after the deploy script has crossed `MIGRATION_STARTED=true`. Preserve the owner-only forward-recovery manifest and the old deployed-SHA marker until recovery is proven.

## Safety boundary

1. Keep backend and worker stopped. Keep PostgreSQL, Redis, and the old frontend online.
2. Preserve the pre-deploy backup and recovery manifest. Do not edit either artifact.
3. Inspect only aggregate database state. Never print recipients, tenant IDs, tokens, provider/message IDs, payloads, or reconciliation free text.
4. `prisma migrate resolve` changes production migration history. It always requires fresh, action-time human approval after the exact checksum and schema fingerprint below have been independently reviewed.
5. Never hand-edit `_prisma_migrations`, remove enum labels, or replay/quarantine outbox rows from a shell.

## Owner-container inspection shape

Run owner queries inside the existing database container. This keeps database URLs and passwords out of argv:

```bash
docker compose -f docker-compose.prod.yml exec -T db \
  psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt \
  -v app_user="${APP_DB_USER:-neryth_app}" \
  -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" <<'SQL'
SELECT migration_name, checksum,
       (finished_at IS NOT NULL) AS finished,
       (rolled_back_at IS NOT NULL) AS rolled_back
  FROM "_prisma_migrations"
 WHERE migration_name IN (
   '20260719120000_email_submission_quarantine',
   '20260719123000_email_submission_quarantine_hardening'
 )
 ORDER BY migration_name, started_at;

SELECT count(*)
  FROM pg_stat_activity
 WHERE usename = :'app_user'
   AND pid <> pg_backend_pid();
SQL
```

Compare every migration row checksum with `sha256sum migration.sql` (or `shasum -a 256`) from the exact clean expected-SHA checkout. Allowed history is one checksum-matching success, optionally preceded by checksum-matching rows with non-null `rolled_back_at`. Stop for a mismatch, unresolved row, malformed output, or multiple successes.

## Fingerprint A: quarantine migration

Inspect the schema without selecting row contents:

```sql
SELECT t.typname, e.enumlabel
  FROM pg_type AS t
  JOIN pg_enum AS e ON e.enumtypid = t.oid
 WHERE t.typname IN (
   'NotificationOutboxStatus',
   'NotificationDeliveryStatus',
   'NotificationReconciliationDecision'
 )
   AND e.enumlabel IN (
     'QUARANTINED', 'SUBMITTING', 'SUBMISSION_UNKNOWN',
     'RETRY_APPROVED', 'CANCELLED'
   )
 ORDER BY t.typname, e.enumsortorder;

SELECT column_name
  FROM information_schema.columns
 WHERE table_schema = 'public'
   AND table_name = 'notification_outbox'
   AND column_name IN (
     'submissionAttemptId', 'submissionStartedAt', 'submissionDeadlineAt',
     'transportMessageId', 'quarantinedAt', 'quarantineReason',
     'reconciledAt', 'reconciledById', 'reconciliationDecision',
     'reconciliationNote'
   )
 ORDER BY column_name;

SELECT indexname
  FROM pg_indexes
 WHERE schemaname = 'public'
   AND indexname IN (
     'notification_outbox_company_submission_attempt_key',
     'notification_outbox_stale_submission_idx',
     'notification_outbox_active_invitation_key'
   )
 ORDER BY indexname;

SELECT conname, convalidated
  FROM pg_constraint
 WHERE conname IN (
   'notification_outbox_submitting_contract_check',
   'notification_outbox_quarantine_contract_check'
 )
 ORDER BY conname;
```

Classify the result exactly:

- **Absent:** no Prisma row and none of the new enum labels, type, columns, indexes, or constraints exist. Normal `prisma migrate deploy` may apply it only through the deploy script's quiesced path.
- **Known transaction rollback:** Prisma is unfinished; all five enum labels exist because the migration's first transaction committed, while all ten columns, the two new supporting indexes, and both constraints are absent. The second transaction rolled back atomically. After approval, this is the only fingerprint eligible for `migrate resolve --rolled-back` followed by a fresh deploy.
- **Fully applied but Prisma unfinished:** every column/index/constraint exists, both constraints are validated, and aggregate validation queries pass, but the Prisma row has `finished_at IS NULL`. Do not mark it rolled back or re-run it. Obtain approval for an exact fix-forward history decision after comparing a normalized schema against a clean disposable database.
- **Mixed/partial:** only some second-transaction artifacts exist, a constraint is unvalidated, the active-invitation index predicate is wrong, or the checksum differs. Stop. This is not the known automatic rollback fingerprint.

Aggregate validation for a fully applied schema:

```sql
SELECT count(*)
  FROM notification_outbox
 WHERE status = 'QUARANTINED'
   AND (
     channel <> 'EMAIL'
     OR "deliveryStatus" IS DISTINCT FROM 'SUBMISSION_UNKNOWN'
     OR "lockExpiresAt" IS NOT NULL
     OR "lockToken" IS NOT NULL
     OR "quarantinedAt" IS NULL
     OR "quarantineReason" IS NULL
   );
```

The result must be zero. Do not print the matching rows.

## Fingerprint B: hardening migration

The hardening migration is one PostgreSQL transaction. Inspect only definitions and aggregates:

```sql
SELECT conname, convalidated, pg_get_constraintdef(oid)
  FROM pg_constraint
 WHERE conname IN (
   'notification_outbox_quarantine_contract_check',
   'notification_outbox_reconciliation_reason_code_check'
 )
 ORDER BY conname;

SELECT count(*)
  FROM notification_outbox
 WHERE status = 'QUARANTINED'
   AND (
     channel <> 'EMAIL'
     OR "deliveryStatus" IS DISTINCT FROM 'SUBMISSION_UNKNOWN'
     OR "lockExpiresAt" IS NOT NULL
     OR "lockToken" IS NOT NULL
     OR "quarantinedAt" IS NULL
     OR "quarantineReason" IS NULL
   );

SELECT count(*)
  FROM notification_outbox
 WHERE ("reconciliationDecision" IS NULL) <> ("reconciliationNote" IS NULL)
    OR "reconciliationNote" NOT IN (
      'PROVIDER_CONFIRMED_NOT_ACCEPTED', 'EVIDENCE_UNAVAILABLE',
      'SECURITY_RESPONSE', 'RECIPIENT_REQUEST', 'LEGACY_FREE_TEXT_REDACTED'
    );

SELECT count(*)
  FROM activity_logs
 WHERE description = 'Invitation submission ambiguity reconciled'
   AND metadata ? 'reason';
```

Classify the result exactly:

- **Absent:** no hardening Prisma row; the reason-code constraint is absent and the quarantine constraint still has the pre-hardening definition. Apply only after the prerequisite migration is terminal-successful.
- **Transaction rolled back:** the Prisma row is unfinished and every hardening artifact/data aggregate remains in its pre-hardening state. Because the file is one transaction, no hardening change may survive a genuine rollback.
- **Fully applied but Prisma unfinished:** both constraints exist and are validated, the quarantine definition uses `IS NOT DISTINCT FROM`, the reason-code allowlists match the migration, and all three invalid-row aggregates are zero, but Prisma did not record `finished_at`. Do not re-run or mark rolled back. Escalate for an approved fix-forward history decision.
- **Mixed/partial:** one new constraint exists without the other, either is unvalidated, definitions differ, or only part of the redaction appears applied. Stop; assume manual drift or an unknown recovery attempt.

## Restore versus fix-forward decision

```text
Checksum/history invalid or schema fingerprint mixed?
  yes -> keep writers stopped -> preserve evidence -> restore the verified
         pre-deploy backup into an isolated database -> choose reviewed restore
         or a new forward-only repair migration. Never resolve automatically.
  no  -> migration SQL fully absent?
          yes -> run the normal quiesced deploy path.
          no  -> exact known transaction-rollback fingerprint?
                  yes -> after action-time approval only, resolve rolled back and
                         run normal deploy; then prove both migrations successful.
                  no  -> exact fully-applied-but-unfinished fingerprint?
                          yes -> after action-time approval, use a reviewed
                                 fix-forward history action; never re-run data SQL.
                          no  -> restore or create a reviewed forward repair.
```

Only after both migration names have one checksum-matching terminal success may an operator run:

```bash
./scripts/deploy.sh --resume-forward --expected-sha <exact-40-character-release-sha>
```

That path validates the clean checkout, owner-only manifest, old stopped writer tuples, exact recorded image IDs, checksums, and terminal migration state before starting the recorded new images.

## Disposable PostgreSQL 16/pgvector rehearsal

Never rehearse against production or a production network. Restore only a sanitized production-shaped backup into an isolated PostgreSQL 16/pgvector container with loopback-only access. Suggested operator sequence:

```bash
REHEARSAL_NAME="neryth-email-migration-rehearsal-$(date +%s)"
docker run -d --name "$REHEARSAL_NAME" \
  -e POSTGRES_HOST_AUTH_METHOD=trust \
  -p 127.0.0.1::5432 \
  pgvector/pgvector:pg16
docker port "$REHEARSAL_NAME" 5432/tcp
# Restore the sanitized backup, inject each documented failure boundary, and
# run the owner queries above. Remove the container and temporary artifacts.
docker rm -f "$REHEARSAL_NAME"
```

Record an owner-only evidence JSON outside the repository containing only: release SHA, migration names/checksums, sanitized-backup hash, PostgreSQL/pgvector image ID, injected boundary, history classification, boolean artifact matrix, invalid-row aggregate counts, normalized-schema hash, command exit codes, UTC timestamps, and cleanup result. Do not record environment values or row-level data.

Required rehearsal cases are: first migration after enum commit/before phase two, first migration fully applied with unfinished Prisma history, hardening transaction rollback, hardening fully applied with unfinished Prisma history, and a deliberately mixed fingerprint that proves fail-closed behavior.
