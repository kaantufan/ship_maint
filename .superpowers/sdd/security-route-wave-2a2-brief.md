# Security route inventory wave 2A2: platform administration

This is the second bounded execution slice of
`.superpowers/sdd/security-route-wave-2a-brief.md`. All parent requirements
remain binding unless this brief is stricter.

## Objective and baseline

Close the 11 current `FAIL` mutations in `backend/src/routes/admin.ts` without
changing the platform-admin realm, adding inventory exceptions, weakening the
parser, or touching the isolated `god-dashboard/` application.

Execution baseline is the reviewed Wave 2A1 head
`e7c3201da83a9b3c011e4975730656f4de456feb`. The reviewed inventory is 385
total / 204 PASS / 105 FAIL / 76 UNKNOWN.

## Owned routes and execution order

### 2A2.1 Tenant lifecycle

- `POST /api/admin/tenants`
- `PATCH /api/admin/tenants/:id`
- `POST /api/admin/tenants/:id/activate`
- `POST /api/admin/tenants/:id/suspend`

Require exact platform permission plus fresh step-up for destructive or
authority-changing operations. Lock and revalidate the platform actor and
target company in the mutation transaction. Normalize every mutable field,
reject unknown keys, preserve plan/status transition invariants and write the
reviewed admin audit in the same transaction. Suspension must invalidate all
affected tenant sessions through the durable multi-user authorization barrier
before success is returned.

### 2A2.2 Domain ownership

- `POST /api/admin/tenants/:id/domains`
- `POST /api/admin/tenants/:id/domains/:domainId/verify`
- `DELETE /api/admin/tenants/:id/domains/:domainId`

Bind both IDs to the same company inside the transaction. Normalize hostname
input once, reject credentials, ports, paths, wildcards, public-suffix or
reserved targets and duplicate normalized domains. Domain verification must
use a bounded DNS result set and timeout, compare the exact challenge value,
record requested/verified/failed outcomes truthfully and never treat an
external timeout as success. Delete and verify must return 404 for a foreign
`domainId` without disclosing which tenant owns it.

### 2A2.3 Platform-managed tenant users

- `POST /api/admin/users`
- `PATCH /api/admin/users/:id`
- `POST /api/admin/users/:id/reset-password`
- `DELETE /api/admin/users/:id`

Validate and bind the requested company, role, facility/rank scope and user
inside the transaction. Deny protected-account deletion, last-admin removal,
unsafe self/peer/higher-role changes and cross-company identifiers. Every
authorization-fingerprint mutation must use the durable user barrier before
the first write, revoke refresh/device sessions, preserve the revision for
name-only changes and disconnect stale sockets after barrier finalization.
Reset delivery must use digest-only token persistence and truthful
attempted/accepted/failed audit states; no raw password or token may enter a
response, logger or audit payload.

## Mandatory implementation boundaries

- Use `writeAdminAudit(input, tx)`; direct `adminAuditLog` mutation is forbidden.
- `validationResult(req)` must terminate with canonical
  `{ error: { code, message } }` before DB, DNS, email, token, cache, socket or
  audit side effects.
- PostgreSQL mutation and durable audit share one transaction. External side
  effects happen only after durable requested evidence and get a second
  accepted/failed record where the existing outbox cannot provide atomicity.
- Global Prisma lookups include both target ID and company ID after the company
  is known. A pre-read may locate a platform target, but the locked transaction
  must rebind and reauthorize it before mutation.
- No raw request body or unbounded before/after object is persisted. Audit
  metadata uses the reviewed action schemas and safe identifiers only.
- Do not edit infra, Docker/Compose/Caddy, Prisma baseline,
  `tenantResolver.ts`, `god-dashboard/` or `.superpowers/sdd/progress.md`.

## Required hostile tests

1. Unknown keys, malformed UUIDs, empty commands, oversized strings and invalid
   enums fail before any durable or external side effect.
2. Foreign company/user/domain/facility/rank IDs produce a non-disclosing 404
   and zero mutation, audit, email or DNS side effects.
3. Stale/deactivated platform actors and insufficient permissions fail after
   lock revalidation; no middleware-time authorization race can commit.
4. Last-admin and protected-account invariants survive concurrent requests.
5. Audit failure rolls back the database mutation. Ambiguous transaction
   outcome leaves authorization blocked until a fresh company-bound revision
   is reconciled.
6. Redis unavailable, zero-subscriber and barrier-finalization failure cannot
   leave another instance accepting stale authority; the route returns 503.
7. DNS timeout, malformed/multiple answers and replay cannot verify ownership.
8. Email false/rejection produces truthful failed evidence and no false 2xx or
   completed audit. Raw secrets are absent from response/audit/logger snapshots.
9. Name-only user updates preserve the authorization revision and do not
   prepare a barrier; role/status/delete/reset changes do.

## Gates and review checkpoints

1. Add RED route/service tests before each sub-slice and commit the smallest
   GREEN control separately.
2. After each sub-slice run focused Vitest, backend typecheck and focused lint.
3. Run the parser adversarial suite, raw-SQL scope check, upsert scope check and
   route inventory after all 11 routes.
4. Require 11/11 owned rows PASS and no regression outside scope. A globally red
   inventory is expected until later waves, but its unresolved count must fall
   by exactly the newly closed rows.
5. Perform an independent spec and code-quality review. Critical or Important
   findings block Wave 2A2 completion and must receive a separate fix commit and
   re-review.
6. Append exact commits, tests, inventory before/after and remaining risks to a
   dedicated Wave 2A2 report; do not mark the controller progress complete
   until the independent reviewer approves.
