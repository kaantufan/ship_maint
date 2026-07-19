# Email Submission Quarantine Migration Recovery

Use this runbook only when Prisma reports `20260719120000_email_submission_quarantine` as failed. Stop the API and every email/outbox drain worker before inspecting or changing migration state.

## 1. Inspect the failed state

```bash
cd backend
npx prisma migrate status
```

Run these read-only queries with the production owner connection:

```sql
SELECT migration_name, started_at, finished_at, rolled_back_at, logs
FROM "_prisma_migrations"
WHERE migration_name = '20260719120000_email_submission_quarantine';

SELECT t.typname, e.enumlabel
FROM pg_type t
JOIN pg_enum e ON e.enumtypid = t.oid
WHERE t.typname IN (
  'NotificationOutboxStatus',
  'NotificationDeliveryStatus',
  'NotificationReconciliationDecision'
)
ORDER BY t.typname, e.enumsortorder;
```

The automatic recovery below is allowed only when `finished_at IS NULL`, the new enum labels exist, and none of the second transaction's columns, indexes, or constraints survived. PostgreSQL rolls that second transaction back atomically.

If mixed or partial second-phase artifacts exist, stop. Do not resolve the migration and do not run hand-written repair SQL. Prepare and review a fix-forward migration instead. Never remove enum labels.

## 2. Resolve only the known recoverable fingerprint

```bash
cd backend
npx prisma migrate resolve --rolled-back 20260719120000_email_submission_quarantine
npx prisma migrate deploy
npx prisma migrate status
```

## 3. Verify before restarting workers

- Both quarantine constraints are validated.
- The stale-submission and company/submission-attempt indexes exist.
- There are zero invalid `QUARANTINED` rows.
- A quarantined row with `deliveryStatus = NULL` is rejected with PostgreSQL `23514`.
- `prisma migrate status` is clean.

Restart API and drain workers only after every check passes. Do not purge or replay production outbox rows as part of migration recovery.

## Disposable rehearsal evidence

On 2026-07-19 this procedure was exercised against isolated PostgreSQL 16 with pgvector. The enum transaction was committed, the second phase was deliberately failed before any artifact could persist, and the expected fingerprint was observed: all five new enum labels existed while `submissionAttemptId` did not. Prisma then accepted `migrate resolve --rolled-back`, applied the quarantine and hardening migrations, and reported all 40 migrations current. A normalized schema-only dump matched a separate clean 40-migration database with no differences. This local rehearsal is recovery-procedure evidence, not authorization to resolve an unknown production failure without first matching the fingerprint above.
