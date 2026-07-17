# Security route wave 2A1 report

## Result

- Baseline: `a4eb92a`, 385 total / 192 PASS / 117 FAIL / 76 UNKNOWN.
- Final inventory: 385 total / 199 PASS / 110 FAIL / 76 UNKNOWN.
- Owned result: all 7 `tenantAccess.ts` mutations are PASS; no route outside scope regressed.
- Commits:
  - `bcc1c868276fb266b7ca594337ed627dd5557845` — backend tenant-access controls and tests.
  - `1abf193` — frontend action-only state contract compatibility.

## Changed files

- `backend/src/routes/tenantAccess.ts`
  - Added exact, bounded express-validator chains for all 7 mutations.
  - Added fail-closed `validationResult(req)` consumption before service or external effects.
  - Rejected unknown fields, malformed UUIDs/versions, invalid roles, oversized/duplicate assignments and ambiguous state fields.
  - Preserved the intentional `operationalRankId: null` rank-clear operation.
  - Derived `companyId`, actor and request ID only from the authenticated principal.
- `backend/src/services/tenantAccessService.ts`
  - Made state mutation action-only; direct `status`/`isActive` bypasses now fail closed.
  - Added self-scope denial for facility and operational-rank changes.
  - Preserved tenant-proxy/locked-transaction checks for user, facility, rank and part ownership.
  - Kept mutation, durable session revocation and primary personnel audit in one transaction.
  - Added request-ID correlation to mutation/outcome audit metadata.
  - Added awaited cross-instance cache/socket propagation with truthful `accepted`/`failed` durable outcome audits and 503 on failure.
  - Changed create/approve/reset/resend email paths to treat both `false` and rejection as failure, write secret-free outcome evidence and never return 2xx for an unaccepted email.
- `backend/src/middleware/auth.ts`
  - Added an awaitable strict user-cache invalidation variant that rejects false/rejected Redis publish outcomes.
- `backend/src/socket/socketServer.ts`
  - Added an awaitable tenant/user-scoped socket revocation variant that disconnects locally and rejects false/rejected fanout outcomes.
- `backend/src/routes/tenantAccess.test.ts`
  - Added hostile runtime validation coverage, including unknown/duplicate/oversized/invalid state input and null rank clearing.
- `backend/src/services/tenantAccessService.test.ts`
  - Added action-state contradiction, self-scope, audit failure, partial fanout, failed-outcome audit and false/rejected email coverage for all four email flows.
- `backend/src/middleware/auth.test.ts`, `backend/src/socket/socketServer.test.ts`
  - Added strict publish false/rejection regressions.
- `frontend/src/services/api/tenantAccess.ts`, `frontend/src/services/api/tenantAccess.test.ts`
  - Removed legacy direct state scalars from the client type and switched the contract test to `DEACTIVATE`.

## RED / GREEN evidence

- RED inventory: all 7 owned mutations were FAIL because no route-level validation was provable.
- During focused test integration, the route suite initially failed because the mocked service lacked the new reviewed role registry export; the mock contract was corrected.
- GREEN inventory: all 7 owned mutations are PASS with validation and audit evidence.
- GREEN focused backend: 4 files, 103 tests passed.
- GREEN frontend compatibility: 1 file, 4 tests passed; production build passed.

## Gates

- `npx vitest run src/routes/tenantAccess.test.ts src/services/tenantAccessService.test.ts src/middleware/auth.test.ts src/socket/socketServer.test.ts` — 103/103 PASS.
- `npx tsc --noEmit --pretty false` — PASS.
- focused ESLint over changed backend sources — PASS.
- `node --test scripts/security/route-security-inventory.test.cjs` — 13/13 PASS.
- `npm run check:raw-sql` — PASS; 344 files, 14 callsites, 7 reviewed exemptions.
- `npm run check:upsert` — PASS; 6/6 scoped.
- `npm run check:route-security` — expected non-zero global gate because 186 unrelated FAIL/UNKNOWN rows remain; generated inventory exactly 199 PASS / 110 FAIL / 76 UNKNOWN and 7/7 owned PASS.
- `npx vitest run src/services/api/tenantAccess.test.ts` — 4/4 PASS.
- frontend `npm run build` — PASS.

## Self-review and compatibility

- Authorization order is authenticate + exact tenant ADMIN before any route mutation; company scope is not accepted from path/body/query/header.
- Target existence is tenant-scoped before the locked mutation; assignment/rank checks run on the tenant transaction client.
- `SUPER_ADMIN` remains excluded from tenant roles, self role/state/scope escalation is denied, and last-active-admin guards remain transactional.
- Email tokens are used only for the provider call and persisted credential fields; they are absent from response, audit metadata and structured error logs.
- Pub/Sub acceptance is deliberately audited as `accepted`, not `completed`, because publish does not prove every consumer applied the event.
- The frontend already used action values in the live page; its permissive service type/test was tightened to prevent future direct scalar callers.

## Remaining risks

- A Redis fanout failure occurs after the database mutation commits. The API now returns a truthful 503 and writes failed outcome evidence; durable session revocation remains committed, but remote L1 authorization cache can age out on its existing short TTL. Eliminating even that degraded window would require a broader always-durable authorization revision check or acknowledged fanout protocol.
- Email provider acceptance is not proof of inbox delivery. Audit wording intentionally records only `accepted`/`failed`.
- The global route-security gate remains red outside 2A1: 110 FAIL and 76 UNKNOWN are owned by later waves.

## Re-review fix: durable authorization barrier

Review commit scope replaces Pub/Sub acknowledgement as the security boundary with a tenant/user-scoped Redis authorization gate:

- Every regular HTTP request performs one strict Redis `MGET` for the access-token denylist and authorization revision before using L1. A blocked/mismatched revision denies the request; Redis failure returns canonical 503. A missing marker forces a fresh tenant-scoped database read before safe `SET NX` initialization, so stale L1 state cannot recreate old authority.
- Socket handshake performs the same gate check and compares it with a fresh database authorization fingerprint. Every connected-socket event checks the shared gate, including typing events inside the database-snapshot freshness window. Existing sockets treat a missing marker as revoked and never recreate it from their potentially stale snapshot.
- Role, lifecycle state, facility scope, operational rank, password reset and confirmation resend now prepare a nonce-bound `blocked` gate inside the locked database transaction before their first write. Transaction rollback CAS-restores the prior revision; commit CAS-finalizes the new revision. Failed compensation/finalization leaves access blocked and returns a truthful 503.
- Redis Lua compare-and-set prevents a concurrent mutation from finalizing or compensating another mutation's barrier. The key is a SHA-256 tenant/user correlation, carries no email/token/secret, and lives at least the access-token lifetime plus skew.
- Pub/Sub remains only a latency optimization. Redis `PUBLISH=0` is now `false`; cache/socket fanout records `authorization-fanout accepted|failed` but cannot reopen access because the per-request barrier remains authoritative.
- Validation responses now use the canonical `{ error: { code, message } }` shape without `success: false`. Confirmation resend records `requested` before provider delivery, followed by the existing secret-free `accepted|failed` outcome audit.

### Re-review evidence

- Focused GREEN: 7 files, 174/174 tests passed across route, tenant-access service, HTTP auth, auth service, cache invalidator, socket auth and socket server.
- Redis semantics: real mock-client `PUBLISH=0`, strict one-round-trip `MGET`, nonce-bound Lua prepare/finalize, lost-CAS failure and Redis-unavailable 503 paths covered.
- Authorization races: old/blocked HTTP and socket revisions denied; current revisions accepted; missing-marker HTTP bypasses stale L1; missing-marker open sockets are revoked; typing fast path checks the gate.
- Mutation boundaries: rollback compensation, post-commit finalization failure, compensation failure and best-effort fanout failure covered.
- `npx tsc --noEmit --pretty false` — PASS.
- focused production-source ESLint — PASS.
- `node --test scripts/security/route-security-inventory.test.cjs` — 13/13 PASS.
- `npm run check:raw-sql` — PASS; 344 files, 14 callsites, 7 reviewed exemptions.
- `npm run check:upsert` — PASS; 6/6 scoped.
- Route inventory remains exactly 385 total / 199 PASS / 110 FAIL / 76 UNKNOWN; all 7 owned mutations and all 9 tenant-access routes are PASS. The global check remains expected non-zero only for later-wave rows.

## Re-review 2: ambiguous commit and auth-writer slice

This follow-up does **not** claim that every repository authorization writer is migrated. It closes the ambiguous-commit bug, centralizes the protocol and migrates the high-priority authentication writer group.

- Extracted `authorizationBarrierService.ts` as the reusable single-user mutation boundary. Callers validate and lock first, then invoke `beginBarrier()` immediately before their first write; mutation and its durable audit stay in the same database transaction.
- Removed the unsafe assumption that a rejected `$transaction` promise proves rollback. When a barrier exists and the client observes rejection, the helper performs a fresh tenant-primary authorization-state read and nonce-CAS reconciles the gate to the **observed** revision. It never restores a cached pre-transaction revision. If the fresh read is missing/unavailable, authorization remains `blocked` and the helper returns typed 503 `AUTHORIZATION_MUTATION_OUTCOME_UNRESOLVED`; failed CAS returns typed 503 `AUTHORIZATION_BARRIER_RECONCILIATION_FAILED`.
- Migrated logout-all, authenticated password change, email verification, onboarding password set and reset-password completion to the shared barrier. Their refresh-token/device-session revocations and security activity audits remain inside the mutation transaction.
- Migrated forced and confirmation-token device-session removal in `authService` to the same barrier.
- Password-reset outbox cleanup is metadata-only, so it now explicitly preserves `User.updatedAt` with an exact CAS instead of spuriously invalidating authorization.
- Route tests assert each migrated auth writer enters the shared barrier. The helper regression simulates “callback committed state, transaction promise rejected” and proves the gate finalizes to the new fingerprint, never the old one.

### Re-review 2 gates

- Focused GREEN: 10 files, 305/305 tests passed (shared barrier, cache, HTTP auth, auth routes/service, tenant access route/service, outbox, socket auth/server).
- `npx tsc --noEmit --pretty false` — PASS.
- focused production-source ESLint — PASS.
- parser adversarial suite — 13/13 PASS.
- raw-SQL scope — PASS; 346 files / 14 callsites / 7 reviewed exemptions.
- upsert scope — PASS; 6/6 scoped.
- Current route inventory: 385 total / 196 PASS / 113 FAIL / 76 UNKNOWN; tenant-access remains 9/9 PASS. The three additional FAIL rows are the migrated public auth writers (`verify-email`, `set-password`, `reset-password`): the conservative inventory parser does not yet recognize the new reviewed transaction wrapper as an atomic audit boundary. No parser allowlist was weakened in this slice.

### Known authorization-writer B-gap (not review-clean)

The next barrier batch must still migrate:

- `tenantAdminRecoveryService` break-glass tenant-admin promotion.
- `godDashboard` tenant user approve/update/deactivate writers.
- facility creation's creator facility-assignment revision.
- reachable personnel `PUT` rank/facility/part assignment mutation; inline name-only update should preserve `updatedAt`.
- rank-policy update, which needs a deterministic multi-user barrier for every assigned user.
- demo-clear scope deletion, which also needs a deterministic multi-user barrier.

Legacy personnel handlers that are permanently stopped by moved-endpoint middleware are cleanup candidates rather than active barrier migrations. Until the B-gap above is closed, the global gate must not be described as writer-complete.

## Final authorization-writer closure

The B-gap and its independent-review findings are now closed on reviewed HEAD
`e7c3201da83a9b3c011e4975730656f4de456feb`.

- `e48455a`, `702772b`, `7f09bd4` — facility and personnel authorization
  writers use canonical locks, locked scope revalidation, durable user barriers,
  same-transaction session revocation and phase-faithful error tests.
- `00043bc`, `89c9f3d`, `58a452c` — platform-admin and recovery writers use
  fresh step-up, actor/target revalidation, canonical lock order, last-admin
  serialization and same-transaction durable audit.
- `79c8e6a`, `a2d3ea3` — rank-policy updates use the bounded multi-user barrier,
  company-bound bulk fingerprints, partial-result reconciliation and bounded
  cache/socket propagation.
- `dfb85c7`, `115aa98` — destructive demo clear locks and revalidates its full
  authorization candidate set, prepares the batch barrier before deletion,
  revokes sessions, preserves audit history and contains unexpected errors.
- `ed2368b`, `4cf4533` — rank route errors preserve trusted barrier phases and
  genuine Prisma duplicate-name conflicts while containing duck-typed details.
- `e33cc1e`, `801b433`, `e7c3201` — auth/device routes preserve trusted barrier
  phases, add same-transaction device audits, truthful email outcome evidence,
  exact runtime validators and a canonical real rate-limit response.

### Final evidence

- Independent final decision: Spec Compliance Approved; Task Quality Approved;
  0 Critical and 0 Important findings.
- Unified focused suite: 22 files / 856 tests passed.
- Dedicated auth/device suite: 266/266 passed; real validator and limiter suite
  18/18 passed.
- Backend TypeScript and changed production-source ESLint passed.
- Parser adversarial suite: 27/27 passed.
- Raw-SQL tenant scope: 349 TypeScript files, 14 calls, 7 reviewed exemptions.
- Upsert tenant scope: 349 TypeScript files, 6 calls, 0 exemptions.
- Final inventory: 385 total / 204 PASS / 105 FAIL / 76 UNKNOWN. Tenant access
  is 9/9 PASS and devices are 4/4 PASS.
- Repo-wide review found no remaining reachable unbarriered
  authorization-fingerprint writer in Wave 2A1 scope.

The global route gate remains intentionally red for the 181 rows assigned to
later waves. This report does not claim those routes are secure or complete.
