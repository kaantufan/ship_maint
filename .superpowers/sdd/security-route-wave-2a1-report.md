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
