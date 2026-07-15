# Controlled tenant administrator recovery

This runbook describes the audited break-glass procedure for recovering a
tenant's primary account. It is intentionally a platform-admin operation; a
tenant user, including a tenant `SUPER_ADMIN` row, cannot invoke it.

## Safety contract

- The target role is hard-coded to `ADMIN`. There is no role argument and the
  CLI rejects `--role`.
- `--company-id`, `--target-user-id`, `--platform-admin-id`, `--reason`, and
  `--break-glass-confirm` are all required. The confirmation must be exactly
  `BREAK_GLASS_CONFIRM=<companyId>:<targetUserId>:ADMIN`.
- Password and TOTP are read from hidden controlling-TTY input. Never put either
  credential in argv, an environment variable, a shell history entry, a log,
  or a ticket comment.
- The platform actor must be active and have role `PLATFORM_ADMIN` or
  `SUPER_ADMIN`; bcrypt password verification and configured TOTP verification
  are mandatory.
- The target must be in the same explicit company and must be active,
  `APPROVED`, non-deleted, and email-verified. Legacy tenant `SUPER_ADMIN`
  rows are reported by the audit command and are rejected as recovery targets.
- The mutation locks the company and target in that order. Role promotion,
  authorization timestamp bump, refresh-token/device-session revocation, and
  both audit records commit together. Cache and Socket.IO revocation is
  published only after commit.
- `ALREADY_ACTIVE_ADMIN` is a successful no-op. It writes no audit record,
  changes no row, and publishes no revocation event.

No recovery command was executed against production during this checkpoint.
Treat this document as an operational procedure, not authorization to run it.

## 1. Read-only audit

Use a terminal with the production or staging credentials appropriate to the
incident. The company flag is deliberately explicit; there is no environment
fallback:

```bash
cd backend
npm run audit:tenant-admins -- \
  --company-id <company-id> \
  --target-email <owner@example.com> \
  --json
```

The command performs only a tenant-scoped `findMany`. Review:

1. `activeApprovedAdmins` and `activeApprovedAdminCount`;
2. `target` and `targetCanonicalRole` (or `NOT_FOUND`);
3. every `legacyTenantSuperAdmins` row;
4. that the target ID and company ID in the incident ticket match the output.

The target email lookup is case-insensitive. Names, email addresses, and IDs
are sensitive operational data; store the report only in the approved incident
record. The command never prints password hashes or secrets.

## 2. Preconditions and approval

Before a mutation, record all of the following in the incident/change ticket:

- business reason and incident reference;
- exact company ID and target user ID from the audit;
- platform admin identity and confirmation that the account is active;
- approval from the on-call/platform owner;
- target eligibility (`ADMIN` is not already active, status is `APPROVED`, the
  account is active/non-deleted, and `emailVerified` is true);
- whether the target has live sessions that must be revoked.

If the audit shows an active approved `ADMIN`, stop and report the no-op. Do not
attempt to force a second mutation. If it shows a legacy tenant
`SUPER_ADMIN`, stop and use the separate legacy-account remediation plan.

## 3. Execute the controlled recovery

Run from a trusted interactive terminal. Substitute values directly in the
command line only for the non-secret identifiers and reason:

```bash
cd backend
npm run recover:tenant-admin -- \
  --company-id <company-id> \
  --target-user-id <target-user-id> \
  --platform-admin-id <platform-admin-id> \
  --reason "<ticket-id and concise business reason>" \
  --break-glass-confirm \
  "BREAK_GLASS_CONFIRM=<company-id>:<target-user-id>:ADMIN"
```

The process first validates the exact confirmation, then asks for the platform
administrator password without echoing it. If that platform account has TOTP
enabled, it asks for the TOTP code through the same hidden prompt. If the
terminal is not a controlling TTY, the command fails closed; do not work
around this by adding a password flag or environment variable.

Expected JSON outcomes:

- `{"status":"ALREADY_ACTIVE_ADMIN", ...}` — no mutation occurred;
- `{"status":"RECOVERED", "targetRole":"ADMIN", ...}` — the transaction
  committed and the target's prior sessions were revoked.

The command prints only the status and non-secret identifiers. It does not
print the password, TOTP, token values, or password hashes.

## 4. Verify after commit

Immediately after a `RECOVERED` result:

1. Re-run the read-only audit for the same company and target email. Confirm
   the target's canonical role is `ADMIN`, status/activation/verification are
   unchanged and eligible, and the active-admin count increased as expected.
2. Confirm the tenant login flow in the approved test/browser session. Do not
   request or record the user's password in the incident ticket.
3. Confirm the target's old refresh tokens are revoked and device sessions are
   inactive. Use the approved platform observability query; do not expose token
   values.
4. Confirm one `TENANT_ADMIN_RECOVERY` record exists in both
   `admin_audit_logs` and `god_audit_logs`. Each record must contain the
   incident reason, actor ID/role, target ID/company, and before/after role
   snapshot. Secret-bearing fields must be absent.
5. Confirm cache invalidation and Socket.IO revocation telemetry was emitted
   after the commit. A Redis outage may degrade fan-out, but the durable
   transaction and local invalidation must still have succeeded.

## Failure handling

The service fails closed with stable codes, including:

- `RECOVERY_PLATFORM_ACTOR_FORBIDDEN`;
- `RECOVERY_PASSWORD_INVALID`;
- `RECOVERY_TOTP_REQUIRED` / `RECOVERY_TOTP_INVALID`;
- `RECOVERY_TARGET_NOT_FOUND`;
- `RECOVERY_TARGET_INELIGIBLE`;
- `RECOVERY_LEGACY_SUPER_ADMIN_TARGET_FORBIDDEN`;
- `RECOVERY_TARGET_CHANGED`.

Any transaction failure rolls back the role, timestamp, session changes, and
both audit rows together. Retry only after re-running the read-only audit and
reviewing the failure. Do not manually edit database rows or bypass the exact
confirmation.

There is no automatic demotion/rollback command. If the wrong target was
recovered, freeze the incident, preserve both audit records, and use the normal
tenant-access change workflow after a second approval. Never delete audit rows.

## Test and release evidence

The focused service suite is:

```bash
cd backend
npx vitest run src/services/tenantAdminRecoveryService.test.ts
```

The test suite uses disposable mocks and verifies authentication, TOTP,
eligibility guards, deterministic no-op behavior, tenant predicates, session
revocation, atomic audit writes, and post-commit invalidation. It does not
connect to or mutate a production database. A real PostgreSQL rehearsal must
use a disposable database and an approved change window.
