# Neryth Final Release Blocker Closure Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close every locally actionable blocker after exact candidate `dd7be6beb55aa1e5020ff6d5c7bbac78bbd287ab`, integrate the independently reviewed native-client line, and produce fail-closed staging/mobile owner gates without claiming production readiness before external evidence exists.

**Architecture:** Work stays on the clean `codex/Neryth_prod_12Aug` branch; the dirty `server_switch` checkout is read-only. Production typing debt is removed in independently reviewable clusters, then a staging-only evidence orchestrator is added without changing `scripts/deploy.sh`, then the immutable mobile line through `ce88cc2fe01b90a478e15b2da976826791d2281f` is semantically merged and rebound to the final server contracts. External staging, device, signing and store operations remain separate owner-authorized gates whose receipts fail closed on `SKIPPED`, `UNKNOWN`, missing cleanup or SHA drift.

**Tech Stack:** Node 22.13, backend TypeScript 5.9, frontend TypeScript 5.3, mobile TypeScript 6.0, Prisma 5.22, PostgreSQL 16 + pgvector, Vitest 3, React 18/Vite 7, Expo 57/React Native 0.86.2, Bash, SSH signatures, Docker Compose staging.

## Global Constraints

- Immutable base is `a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054`; starting candidate is `dd7be6beb55aa1e5020ff6d5c7bbac78bbd287ab`.
- Never edit, stage, reset or clean `/Users/kaantufan/Desktop/neryth`; its twelve user-owned dirty/untracked entries remain untouched.
- Never mutate production, DNS, providers, stores or real users in this plan. External execution requires a new explicit owner-authorized session.
- Do not edit `backend/src/middleware/tenantResolver.ts`, `god-dashboard/`, Vitest configs, test setup, the squashed baseline migration or `migration_lock.toml`.
- `Dockerfile.backend` is already an explicitly authorized production-packaging delta; no additional infrastructure change is implied.
- Every tenant-data query remains company-scoped; every non-admin facility path remains assignment-scoped; RBAC stays deny-by-default.
- Error responses remain `{ "error": { "code": "...", "message": "..." } }`; no hard-coded UI copy; 11-locale parity stays exact.
- No `any` may be replaced with an unsafe assertion that merely hides the same unknown shape. Use Prisma types, narrow facades, discriminated unions and runtime guards.
- A task is complete only after RED, GREEN, focused type/lint/tests, self-review, a distinct task review, and a conventional commit.
- Guarded runtime, coverage and evidence claims bind exact SHAs. Documentation-only descendants must name the tested code SHA separately.
- `NOT_PROD_READY / APPROVAL_FORBIDDEN` remains until every external P0/P1 receipt is signed, current and independently reviewed.

---

## Subproject A — Production Type-Boundary Closure

### Task 1: Type System-KB database facades

**Files:**
- Modify: `backend/src/services/ai/systemKbIngestionService.ts:28-42`
- Modify: `backend/src/services/ai/systemKbRetrievalService.ts:22-34`
- Test: `backend/src/services/ai/systemKbIngestionService.test.ts`
- Test: `backend/src/services/ai/systemKbRetrievalService.test.ts`

**Interfaces:**
- Consumes: Prisma `SystemKbDocument`, `SystemKbChunk`, `Prisma.BatchPayload` and exact select shapes already used by the services.
- Produces: `SystemKbIngestionDb` and `SystemKbRetrievalDb` facades with no `any`; public service behavior remains unchanged.

- [ ] **Step 1: Add compile-time and malformed-row RED tests**

Add a retrieval test whose fake returns an invalid nullable relationship and assert the service abstains instead of casting. Add `expectTypeOf` assertions for the database facade return values.

```ts
expectTypeOf<SystemKbRetrievalDb['systemKbChunk']['findMany']>()
  .returns.resolves.toMatchTypeOf<SystemKbRetrievedRow[]>();
```

- [ ] **Step 2: Prove RED**

Run:

```bash
cd backend
npx vitest run src/services/ai/systemKbIngestionService.test.ts \
  src/services/ai/systemKbRetrievalService.test.ts
npx tsc --noEmit
```

Expected: the new facade/type assertions fail while current runtime assertions remain green.

- [ ] **Step 3: Add narrow Prisma facades**

Use explicit generic method signatures rather than a full Prisma-client cast:

```ts
type SystemKbDocumentRow = Pick<SystemKbDocument, 'id' | 'sourceSha256'>;

interface SystemKbIngestionDb {
  systemKbDocument: {
    findUnique(args: Prisma.SystemKbDocumentFindUniqueArgs): Promise<SystemKbDocumentRow | null>;
    create(args: Prisma.SystemKbDocumentCreateArgs): Promise<SystemKbDocumentRow>;
    updateMany(args: Prisma.SystemKbDocumentUpdateManyArgs): Promise<Prisma.BatchPayload>;
  };
  systemKbChunk: {
    createMany(args: Prisma.SystemKbChunkCreateManyArgs): Promise<Prisma.BatchPayload>;
  };
}
```

Define `SystemKbRetrievedRow` from the existing `select` object using `Prisma.SystemKbChunkGetPayload<{ select: typeof systemKbChunkSelect }>` so the result cannot drift from the query.

- [ ] **Step 4: Run GREEN gates**

```bash
cd backend
npx vitest run src/services/ai/systemKbIngestionService.test.ts \
  src/services/ai/systemKbRetrievalService.test.ts \
  src/scripts/ingestSystemKnowledge.test.ts \
  src/services/ai/chatService.test.ts
npx tsc --noEmit
npm run lint
```

Expected: all pass, zero new `any` in the two production files.

- [ ] **Step 5: Commit**

```bash
git add backend/src/services/ai/systemKbIngestionService.ts \
  backend/src/services/ai/systemKbRetrievalService.ts \
  backend/src/services/ai/systemKbIngestionService.test.ts \
  backend/src/services/ai/systemKbRetrievalService.test.ts
git commit -m "refactor(ai): type system KB database facades"
```

### Task 2: Type API-key and external work-order scope boundaries

**Files:**
- Modify: `backend/src/routes/apiKeys.ts:35-65`
- Modify: `backend/src/routes/externalApi.ts:35-245`
- Test: `backend/src/routes/apiKeys.test.ts`
- Test: `backend/src/routes/externalApi.test.ts`

**Interfaces:**
- Consumes: `TenantPrismaClient`, `Prisma.WorkOrderWhereInput`, `WorkOrder`, `ApiKeyScopeDocument`.
- Produces: typed facility validation and idempotent external-work-order response; tenant/facility filters remain mandatory.

- [ ] **Step 1: Add RED type and race tests**

Add tests for a P2002 winner whose facility differs from the API-key facility list and a malformed public key record. Require the external response to preserve the error envelope and never return the foreign winner.

- [ ] **Step 2: Prove RED**

```bash
cd backend
npx vitest run src/routes/apiKeys.test.ts src/routes/externalApi.test.ts
npx tsc --noEmit
```

- [ ] **Step 3: Replace broad values with exact types**

```ts
type FacilityLookupDb = Pick<TenantPrismaClient, 'facility'>;
type ExternalComparableWorkOrder = Pick<WorkOrder,
  'facilityId' | 'title' | 'description' | 'priority' | 'partId' | 'estimatedHours'>;
type ExternalWorkOrderResult = Pick<WorkOrder,
  'id' | 'workOrderNumber' | 'status' | 'createdAt'>;

const where: Prisma.WorkOrderWhereInput = {
  deletedAt: null,
  facilityId: { in: ctx.facilityIds },
};
```

Catch `unknown` and use a structural Prisma-code guard:

```ts
function hasErrorCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null
    && 'code' in error && error.code === code;
}
```

- [ ] **Step 4: Run GREEN and scope gates**

```bash
cd backend
npx vitest run src/routes/apiKeys.test.ts src/routes/externalApi.test.ts
npx tsc --noEmit
cd ..
npm run check:raw-sql
npm run check:upsert
npm run check:api-contract
```

- [ ] **Step 5: Commit**

```bash
git add backend/src/routes/apiKeys.ts backend/src/routes/apiKeys.test.ts \
  backend/src/routes/externalApi.ts backend/src/routes/externalApi.test.ts
git commit -m "refactor(api): type scoped external boundaries"
```

### Task 3: Type identity and security-outbox transactions

**Files:**
- Modify: `backend/src/routes/auth.ts:1160-1320`
- Modify: `backend/src/routes/registration.ts:45-125`
- Modify: `backend/src/services/securityEventOutboxService.ts:310-375,910-940`
- Test: `backend/src/routes/auth.test.ts`
- Test: `backend/src/routes/registration.test.ts`
- Test: `backend/src/services/securityEventOutboxService.test.ts`

**Interfaces:**
- Consumes: extended tenant transaction methods used by the identity routes and `notificationOutbox` mutation methods.
- Produces: `IdentityTransaction` and `SecurityOutboxMutationDb`; error catches use `unknown` guards.

- [ ] **Step 1: Write RED type-contract tests**

Add tests that exercise P2002/error-code paths with a non-object throw value and verify the generic response remains fail-closed. Add a security-outbox fake exposing only the mutation methods used by the service.

- [ ] **Step 2: Prove RED**

```bash
cd backend
npx vitest run src/routes/auth.test.ts src/routes/registration.test.ts \
  src/services/securityEventOutboxService.test.ts
npx tsc --noEmit
```

- [ ] **Step 3: Introduce narrow transaction interfaces**

Define only the delegates actually called inside each transaction. Do not cast `Prisma.TransactionClient` to the extended tenant client. Keep all existing `companyId`, soft-delete and version predicates byte-for-byte unless a test proves a needed change.

```ts
interface SecurityOutboxMutationDb {
  notificationOutbox: Pick<Prisma.TransactionClient['notificationOutbox'],
    'create' | 'updateMany'>;
}
```

Use `unknown` catches and the shared structural `hasErrorCode` helper rather than `error as Error`.

- [ ] **Step 4: Run GREEN plus auth isolation tests**

```bash
cd backend
npx vitest run src/routes/auth.test.ts src/routes/registration.test.ts \
  src/services/authService.test.ts \
  src/services/securityEventOutboxService.test.ts \
  src/services/tenantAccessService.test.ts
npx tsc --noEmit
npm run lint
```

- [ ] **Step 5: Commit**

```bash
git add backend/src/routes/auth.ts backend/src/routes/auth.test.ts \
  backend/src/routes/registration.ts backend/src/routes/registration.test.ts \
  backend/src/services/securityEventOutboxService.ts \
  backend/src/services/securityEventOutboxService.test.ts
git commit -m "refactor(identity): type transaction boundaries"
```

### Task 4: Model shift/handover raw-SQL and replay results

**Files:**
- Modify: `backend/src/services/shiftHandoverService.ts`
- Test: `backend/src/services/shiftHandoverService.test.ts`
- Test: `backend/src/routes/shifts.test.ts`
- Test: `backend/src/__tests__/integration/shift-handover.postgres.test.ts`

**Interfaces:**
- Consumes: tenant transaction client, `Shift`, `ShiftHandover`, optimistic-lock/idempotency fields.
- Produces: `ShiftDb`, `LockedShift`, `PublicHandover`, `HandoverReplay` and `ShiftListItem`; no internal fingerprint leaks.

- [ ] **Step 1: Write RED compile-time/public-shape tests**

Assert all four service entry points return concrete types and that serialized handovers omit `requestFingerprint`, `acknowledgementRequestFingerprint`, `idempotencyKey` and `acknowledgementIdempotencyKey` on first execution and replay.

- [ ] **Step 2: Prove RED**

```bash
cd backend
npx vitest run src/services/shiftHandoverService.test.ts src/routes/shifts.test.ts
npx tsc --noEmit
```

- [ ] **Step 3: Add exact row/result models**

```ts
type LockedShift = Pick<Shift,
  'id' | 'companyId' | 'facilityId' | 'startsAt' | 'endsAt' |
  'timezone' | 'status' | 'version' | 'createdById' | 'createdAt' | 'updatedAt'>;

type PublicHandover = Omit<ShiftHandover,
  'requestFingerprint' | 'acknowledgementRequestFingerprint' |
  'idempotencyKey' | 'acknowledgementIdempotencyKey'>;

type HandoverReplay = PublicHandover & { replayed: boolean };
```

Parameterize every raw query as `$queryRaw<LockedShift[]>` or `$queryRaw<ShiftHandover[]>`. Preserve canonical facility → sorted users → sorted assignments → shift/handover lock order.

- [ ] **Step 4: Run GREEN including real PostgreSQL**

```bash
cd backend
npx vitest run src/services/shiftHandoverService.test.ts src/routes/shifts.test.ts
RUN_POSTGRES_INTEGRATION=1 \
NERYTH_SHIFT_HANDOVER_TEST_DATABASE_URL="$APP_TEST_DATABASE_URL" \
  npx vitest run src/__tests__/integration/shift-handover.postgres.test.ts \
  --no-file-parallelism --maxWorkers=1
npx tsc --noEmit
```

Expected: unit tests pass; integration uses a disposable non-owner, non-superuser, non-BYPASSRLS app role. If `$APP_TEST_DATABASE_URL` is absent, record `BLOCKED_EXTERNAL_INPUT`; never fall back to a developer or production DB.

- [ ] **Step 5: Commit**

```bash
git add backend/src/services/shiftHandoverService.ts \
  backend/src/services/shiftHandoverService.test.ts \
  backend/src/routes/shifts.test.ts \
  backend/src/__tests__/integration/shift-handover.postgres.test.ts
git commit -m "refactor(shifts): type handover transaction results"
```

### Task 5: Type remaining runtime and frontend edges

**Files:**
- Modify: `backend/src/routes/notificationPreferences.ts`
- Modify: `backend/src/services/complianceService.ts`
- Modify: `backend/src/services/webhookService.ts`
- Modify: `backend/src/socket/socketServer.ts`
- Modify: `backend/src/templates/emailTemplates.ts`
- Modify: `frontend/src/services/client.ts`
- Modify: `frontend/src/services/api/auth.ts`
- Test: `backend/src/routes/notificationPreferences.test.ts`
- Test: `backend/src/services/webhookService.test.ts`
- Test: `backend/src/socket/socketServer.test.ts`
- Test: `backend/src/templates/emailTemplates.security.test.ts`
- Test: `frontend/src/services/client.test.ts`
- Test: `frontend/src/services/api/auth.test.ts`

**Interfaces:**
- Consumes: security-event union, compliance check projection, JSON webhook events, `CommentWithUser`, email template payloads and Axios request metadata.
- Produces: runtime guards for unknown JSON and a declared `skipOnlineGuard?: boolean` Axios extension.

- [ ] **Step 1: Add RED malformed-input tests**

Test non-string webhook events, unknown notification preference type, deleted/update comment discriminants and Axios config propagation. Unknown input must be rejected or excluded, never silently coerced.

- [ ] **Step 2: Prove RED**

```bash
cd backend
npx vitest run src/services/webhookService.test.ts \
  src/socket/socketServer.test.ts \
  src/templates/emailTemplates.security.test.ts
cd ../frontend
npx vitest run src/services/api/auth.test.ts src/services/client.test.ts
```

- [ ] **Step 3: Add unions and runtime guards**

Use `{ type?: unknown }`, `Record<string, unknown>`, inferred Prisma delegates, and the existing exported `CommentWithUser`. Extend Axios in one declaration owned by `frontend/src/services/client.ts`:

```ts
declare module 'axios' {
  interface AxiosRequestConfig {
    skipOnlineGuard?: boolean;
  }
  interface InternalAxiosRequestConfig {
    skipOnlineGuard?: boolean;
  }
}
```

- [ ] **Step 4: Run GREEN**

```bash
cd backend
npx vitest run src/services/webhookService.test.ts src/socket/socketServer.test.ts \
  src/templates/emailTemplates.security.test.ts
npx tsc --noEmit
cd ../frontend
npx vitest run src/services/api/auth.test.ts src/services/client.test.ts
npx tsc --noEmit
```

- [ ] **Step 5: Commit**

```bash
git add backend/src/routes/notificationPreferences.ts \
  backend/src/services/complianceService.ts backend/src/services/webhookService.ts \
  backend/src/socket/socketServer.ts backend/src/templates/emailTemplates.ts \
  frontend/src/services/client.ts frontend/src/services/api/auth.ts \
  backend/src/routes/notificationPreferences.test.ts \
  backend/src/services/webhookService.test.ts \
  backend/src/socket/socketServer.test.ts \
  backend/src/templates/emailTemplates.security.test.ts \
  frontend/src/services/client.test.ts frontend/src/services/api/auth.test.ts
git commit -m "refactor(runtime): type external payload edges"
```

### Task 6: Type the remaining changed test fixtures and close the checker

**Files:**
- Modify only test files named by `scripts/check-no-new-explicit-any.cjs` after Tasks 1–5.
- Reuse selectively, after `git apply --check`, the historical test-only patches:
  - `/private/tmp/neryth-no-explicit-any.patch`
  - `/private/tmp/neryth-explicit-any-route-tests.patch`

**Interfaces:**
- Consumes: real exported route/service types and Vitest `Mock`/Express request-response subsets.
- Produces: zero plan-base explicit-any occurrences; no production semantics.

- [ ] **Step 1: Capture the remaining exact worklist**

```bash
node scripts/check-no-new-explicit-any.cjs \
  --base a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054 \
  > /private/tmp/neryth-explicit-any-after-production.txt 2>&1 || true
sed -n 's/^- \([^:]*\):[0-9][0-9]*:.*/\1/p' \
  /private/tmp/neryth-explicit-any-after-production.txt | sort -u \
  > /private/tmp/neryth-explicit-any-test-paths.txt
test -s /private/tmp/neryth-explicit-any-test-paths.txt
! grep -Ev '^(backend|frontend)/.*\.(test|spec)\.(ts|tsx)$' \
  /private/tmp/neryth-explicit-any-test-paths.txt
```

Expected: only test files remain. If production files remain, return them to their owning task instead of hiding them in this tranche.

- [ ] **Step 2: Add typed reusable test fakes**

Use `Partial<Request>`, `Pick<Response, 'status' | 'json'>`, `Prisma.TransactionClient`, `MockedFunction<T>` and explicit structural fixture types. Do not add a global escape hatch or alter ESLint/coverage policy.

- [ ] **Step 3: Run every touched focused suite and typecheck**

```bash
grep '^backend/' /private/tmp/neryth-explicit-any-test-paths.txt | \
  sed 's#^backend/##' > /private/tmp/neryth-explicit-any-backend-tests.txt
if test -s /private/tmp/neryth-explicit-any-backend-tests.txt; then
  cd backend
  xargs npx vitest run < /private/tmp/neryth-explicit-any-backend-tests.txt
  npx tsc --noEmit
  cd ..
fi
grep '^frontend/' /private/tmp/neryth-explicit-any-test-paths.txt | \
  sed 's#^frontend/##' > /private/tmp/neryth-explicit-any-frontend-tests.txt
if test -s /private/tmp/neryth-explicit-any-frontend-tests.txt; then
  cd frontend
  xargs npx vitest run < /private/tmp/neryth-explicit-any-frontend-tests.txt
  npx tsc --noEmit
  cd ..
fi
```

The path files are generated from the immutable checker output. An empty worklist or a production path fails before test execution; a broad inferred test command is not accepted.

- [ ] **Step 4: Close the immutable checker**

```bash
cd /Users/kaantufan/Desktop/neryth-prod-12aug
node scripts/check-no-new-explicit-any.cjs \
  --base a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054
```

Expected: `PASS` and zero additions.

- [ ] **Step 5: Commit**

```bash
git add --pathspec-from-file=/private/tmp/neryth-explicit-any-test-paths.txt
git commit -m "test(types): remove release fixture any casts"
```

---

## Subproject B — Fail-Closed Production-Like Staging Gate

### Task 7: Implement the staging receipt contract and read-only verifier

**Files:**
- Create: `scripts/lib/staging-receipt.sh`
- Create: `scripts/verify-staging-gate-receipt.sh`
- Create: `scripts/verify-staging-gate-receipt.test.cjs`
- Create: `docs/runbooks/production-like-staging-gates.md`

**Interfaces:**
- Consumes: external `0600` receipt, detached SSH signature, root-owned allowed-signers file.
- Produces: `STAGING_GATE_RECEIPT_VALID` only for an exact, complete, current staging receipt; performs no mutation.

- [ ] **Step 1: Write RED verifier fixtures**

Cover unsigned receipt, symlink, group-readable file, wrong SHA, production target, future timestamps, missing gate, `SKIPPED`, missing cleanup, manifest mismatch and untrusted signer. Positive fixture uses a temporary Ed25519 key and exact canonical JSON.

- [ ] **Step 2: Prove RED**

```bash
node --test scripts/verify-staging-gate-receipt.test.cjs
```

- [ ] **Step 3: Implement schema and signature checks**

Required JSON shape:

```json
{
  "schemaVersion": 1,
  "scope": "neryth-production-like-staging",
  "runId": "20260813T120000Z-example",
  "target": {
    "environment": "staging",
    "hostnameSha256": "64hex",
    "composeProject": "neryth-staging-example"
  },
  "sourceSha": "40hex",
  "imageManifestSha256": "64hex",
  "approvalSha256": "64hex",
  "startedAt": "ISO-8601 UTC",
  "completedAt": "ISO-8601 UTC",
  "gates": {
    "backupRestore": { "status": "PASS", "evidenceSha256": "64hex" },
    "failedDeploy": { "status": "PASS", "evidenceSha256": "64hex" },
    "forwardFix": { "status": "PASS", "evidenceSha256": "64hex" },
    "redisOutage": { "status": "PASS", "evidenceSha256": "64hex" },
    "providerOutage": { "status": "PASS", "evidenceSha256": "64hex" },
    "secretRotation": { "status": "PASS", "evidenceSha256": "64hex" },
    "sentry": { "status": "PASS", "evidenceSha256": "64hex" },
    "cloudflareWaf": { "status": "PASS", "evidenceSha256": "64hex" }
  },
  "cleanup": {
    "ephemeralResourcesZero": true,
    "stagingTestDataRemoved": true,
    "providerFixturesRevoked": true
  },
  "overall": "PASS"
}
```

Verify the receipt bytes using `ssh-keygen -Y verify -n neryth-staging-gate`; do not sign a hash string. Reject URL, token, DSN, tenant ID, DB string, zone ID or raw provider response fields.

- [ ] **Step 4: Run GREEN and shell/static checks**

```bash
node --test scripts/verify-staging-gate-receipt.test.cjs
bash -n scripts/lib/staging-receipt.sh scripts/verify-staging-gate-receipt.sh
git diff --check
```

- [ ] **Step 5: Commit**

```bash
git add scripts/lib/staging-receipt.sh \
  scripts/verify-staging-gate-receipt.sh \
  scripts/verify-staging-gate-receipt.test.cjs \
  docs/runbooks/production-like-staging-gates.md
git commit -m "feat(release): verify signed staging evidence"
```

### Task 8: Implement staging-only orchestration and dry-run contracts

**Files:**
- Create: `scripts/staging-gate-orchestrator.sh`
- Create: `scripts/staging-gate-orchestrator.test.cjs`
- Create: `scripts/staging-gate-contract.test.cjs`
- Modify: `package.json` only for read-only verifier/test aliases.

**Interfaces:**
- Consumes: literal target `staging`, exact SHA, external approval/image manifest/evidence directory and explicit gate list.
- Produces: dry-run preflight or a signed receipt; never targets production and never makes `scripts/deploy.sh` less strict.

- [ ] **Step 1: Write RED non-prod protection tests**

Test default dry-run, missing `--execute`, `target=production`, prod hostname/IP/state directory/compose project/zone, dirty SHA, non-0600 files, symlinks, existing output and half-configured gate. Every case must fail before a network/tool call fake is invoked.

- [ ] **Step 2: Prove RED**

```bash
node --test scripts/staging-gate-orchestrator.test.cjs \
  scripts/staging-gate-contract.test.cjs
```

- [ ] **Step 3: Implement dry-run-first orchestration**

Canonical interface:

```bash
./scripts/staging-gate-orchestrator.sh \
  --target staging \
  --expected-sha "$SHA" \
  --run-id "$RUN_ID" \
  --approval /owner-only/staging/APPROVAL.json \
  --evidence-dir /owner-only/staging/evidence/$RUN_ID \
  --image-manifest /owner-only/staging/images.json \
  --gates backup-restore,failed-deploy,forward-fix,redis-outage,provider-outage,secret-rotation,sentry,cloudflare-waf \
  --dry-run
```

Execution adapters must be separate functions with exact inputs, run-id labels and bounded cleanup. If an adapter is unimplemented or not configured, emit non-zero `BLOCKED_EXTERNAL_INPUT`; never create an overall PASS receipt.

- [ ] **Step 4: Run GREEN plus existing ops contracts**

```bash
node --test scripts/staging-gate-orchestrator.test.cjs \
  scripts/staging-gate-contract.test.cjs \
  scripts/verify-staging-gate-receipt.test.cjs \
  scripts/deploy-rollback.test.cjs \
  scripts/deploy-forward-recovery.test.cjs \
  scripts/release-lifecycle-fault-matrix.test.cjs
npm run check:ops-security
```

- [ ] **Step 5: Commit**

```bash
git add scripts/staging-gate-orchestrator.sh \
  scripts/staging-gate-orchestrator.test.cjs \
  scripts/staging-gate-contract.test.cjs package.json
git commit -m "feat(release): orchestrate staging-only evidence gates"
```

---

## Subproject C — Native Client Convergence and Release Evidence

### Task 9: Semantically merge the reviewed mobile line

**Files:**
- Merge source: `ce88cc2fe01b90a478e15b2da976826791d2281f`
- Expected conflict areas: `mobile/`, `shared/types/mobile/`, `scripts/mobile-e2e/`, reports and any current server contract edits.

**Interfaces:**
- Consumes: reviewed native client line through `ce88cc2`, final server protocol v2 and current operations notification contract.
- Produces: one integrated product tree with no wholesale ours/theirs conflict resolution.

- [ ] **Step 1: Capture immutable merge preflight**

```bash
TASK8_REVIEWED_HEAD="$(tr -d '\n' < /private/tmp/neryth-task8-reviewed-head)"
test "$TASK8_REVIEWED_HEAD" = "$(git rev-parse HEAD)"
test -z "$(git status --porcelain --untracked-files=all)"
git cat-file -e ce88cc2fe01b90a478e15b2da976826791d2281f^{commit}
git merge-base HEAD ce88cc2fe01b90a478e15b2da976826791d2281f
git diff --name-status HEAD...ce88cc2fe01b90a478e15b2da976826791d2281f
```

After Task 8's independent review passes, the primary agent writes only that reviewed full SHA plus a newline to `/private/tmp/neryth-task8-reviewed-head`. Missing, shortened or stale state fails this preflight.

- [ ] **Step 2: Start a reversible no-commit merge**

```bash
git merge --no-ff --no-commit ce88cc2fe01b90a478e15b2da976826791d2281f
git diff --name-only --diff-filter=U -z \
  > /private/tmp/neryth-mobile-merge-conflicts.zlist
```

On conflict, resolve file-by-file by semantic union. Never run checkout-ours/theirs on a directory. Preserve server v2 shared types, Task 34 socket/notification changes, Android fstat lifecycle, approval-unavailable UI and vendored image parser provenance.

- [ ] **Step 3: Run contract RED before adapting drift**

```bash
node --test scripts/check-mobile-integration-map.test.cjs \
  scripts/check-mobile-protocol-boundary.test.cjs
node scripts/check-mobile-protocol-boundary.cjs
```

Expected before adaptation: the old boundary fixture still reports partial integration or stale expectations; `promotion_allowed` remains false.

- [ ] **Step 4: Adapt only real semantic conflicts**

Required final properties:

- client base path is `/api/v1/mobile`;
- header `x-neryth-mobile-protocol-version: 2` is mandatory;
- workspace/challenge/device lifecycle is canonical;
- facility context is signed/bound on every field/sync/attachment operation;
- offline writes use batch/cursor/idempotency/recovery, not legacy LWW endpoints;
- attachments use initialize → upload → complete/cancel fencing;
- approval/correction remains transport-disabled with `MOBILE_APPROVAL_COMMAND_UNAVAILABLE`;
- push wire types match server `shared/types/mobile/index.ts`;
- image parser provenance and Android build-control invariants remain exact.

- [ ] **Step 5: Commit the semantic merge**

```bash
test -z "$(git diff --name-only --diff-filter=U)"
if test -s /private/tmp/neryth-mobile-merge-conflicts.zlist; then
  git add --pathspec-from-file=/private/tmp/neryth-mobile-merge-conflicts.zlist \
    --pathspec-file-nul
fi
git diff --cached --check
git status --short
git commit -m "merge(mobile): integrate reviewed native client line"
```

### Task 10: Close reproducible mobile static and convergence gates

**Files:**
- Modify: `scripts/check-mobile-protocol-boundary.cjs`
- Modify: `scripts/check-mobile-protocol-boundary.test.cjs`
- Create: `scripts/mobile-release-receipt.cjs`
- Create: `scripts/mobile-release-receipt.test.cjs`
- No mobile product-source edit is authorized in this task. If the checker demonstrates a product drift after the semantic merge, stop, add the exact path and acceptance criteria to this plan, and review that amendment before editing.

**Interfaces:**
- Consumes: integrated client/server/shared SHA, Node22 lockfile and static/mobile test results.
- Produces: `LOCAL_STATIC_CONVERGENCE_PASS` or fail-closed `BLOCKED_DEVICE`, never store-ready.

- [ ] **Step 1: Write RED checker/receipt tests**

Replace the stale “13 paths absent” fixture with exact-path/digest/migration/client-contract checks. Test wrong server SHA, wrong shared digest, Node24, dirty tree, missing lockfile, symlink receipt, skipped test and absent device evidence.

- [ ] **Step 2: Prove RED**

```bash
node --test scripts/check-mobile-protocol-boundary.test.cjs \
  scripts/mobile-release-receipt.test.cjs
```

- [ ] **Step 3: Implement the receipt schema**

The static receipt must include product/client/server/shared SHAs, lockfile SHA-256, Node `22.13.x`, exact test commands/counts and `releaseAllowed: false`. Device/artifact/store gates are explicit `BLOCKED_EXTERNAL_INPUT`, not omitted.

- [ ] **Step 4: Install and run deterministic local gates**

```bash
export PATH=/Users/kaantufan/.npm/_npx/1bd81ab945294a66/node_modules/node/bin:$PATH
npm ci --prefix shared
npm ci --prefix mobile
npm run typecheck --prefix mobile
npm run lint --prefix mobile
npm run test:unit --prefix mobile
npm run test:kernel --prefix mobile
npm run test:component --prefix mobile
npm run test:contract --prefix mobile
node scripts/check-mobile-protocol-boundary.cjs
node scripts/mobile-release-receipt.cjs --expected-sha "$(git rev-parse HEAD)" --dry-run
```

Expected: shared/mobile gates pass; checker reports integrated protocol evidence; receipt still refuses release because device/signing/store gates are absent.

- [ ] **Step 5: Commit**

```bash
git add scripts/check-mobile-protocol-boundary.cjs \
  scripts/check-mobile-protocol-boundary.test.cjs \
  scripts/mobile-release-receipt.cjs scripts/mobile-release-receipt.test.cjs
git commit -m "test(mobile): bind client server release evidence"
```

### Task 11: Harden native configuration before any device build

**Files:**
- Modify: `mobile/app.json`
- Modify: `mobile/eas.json`
- Test: `mobile/tests/contracts/config.contract.test.cjs`
- Test: `mobile/tests/contracts/android-network-security.contract.test.cjs`
- Test: `mobile/tests/contracts/native-permissions.contract.test.cjs`
- Test: `mobile/tests/contracts/runtime-production.contract.test.cjs`
- Test: `scripts/mobile-e2e/android-debug-scan.test.mjs`
- Test: `scripts/mobile-e2e/android-release-scan.test.mjs`
- Test: `scripts/mobile-e2e/android-runner-safety.test.mjs`
- Test: `scripts/mobile-e2e/native-runner-safety.test.mjs`

**Interfaces:**
- Consumes: real mobile runtime needs and external secret-manager values.
- Produces: no arbitrary iOS transport, minimum Android permissions, no placeholder project/store IDs in a release profile.

- [ ] **Step 1: Add RED configuration contracts**

Assert `NSAllowsArbitraryLoads !== true`; reject placeholder EAS project/update/App Store IDs; reject unused external-storage, boot, microphone and foreground-service permissions unless a source consumer is proven. Credentials remain paths supplied outside Git.

- [ ] **Step 2: Prove RED**

```bash
node --test scripts/mobile-e2e/*.test.mjs
npm run test:contract --prefix mobile
```

- [ ] **Step 3: Apply minimum safe config**

Remove broad ATS and unused permissions. Replace committed placeholders with environment-resolved config that fails release builds if values are absent; never add real IDs, keys or profiles to Git.

- [ ] **Step 4: Run GREEN**

```bash
npm run test:unit --prefix mobile
npm run test:kernel --prefix mobile
npm run test:component --prefix mobile
npm run test:contract --prefix mobile
npm run typecheck --prefix mobile
npm run lint --prefix mobile
node --test scripts/mobile-e2e/*.test.mjs
```

- [ ] **Step 5: Commit**

```bash
git add mobile/app.json mobile/eas.json \
  mobile/tests/contracts/config.contract.test.cjs \
  mobile/tests/contracts/android-network-security.contract.test.cjs \
  mobile/tests/contracts/native-permissions.contract.test.cjs \
  mobile/tests/contracts/runtime-production.contract.test.cjs \
  scripts/mobile-e2e/android-debug-scan.test.mjs \
  scripts/mobile-e2e/android-release-scan.test.mjs \
  scripts/mobile-e2e/android-runner-safety.test.mjs \
  scripts/mobile-e2e/native-runner-safety.test.mjs
git commit -m "fix(mobile): harden native release configuration"
```

### Task 12: Prepare, but do not fake, device/signing/store execution

**Files:**
- Create: `docs/runbooks/mobile-device-signing-store-gates.md`
- Create: `docs/reports/mobile-release/README.md`
- Create: `scripts/verify-mobile-release-receipt.cjs`
- Create: `scripts/verify-mobile-release-receipt.test.cjs`

**Interfaces:**
- Consumes: external receipt directory containing device, signed artifact and store-readiness evidence.
- Produces: read-only PASS only after Android+iOS emulator, physical device, encrypted-store, QR/camera/biometric/offline/reconnect and signed AAB/IPA evidence exists.

- [ ] **Step 1: Write RED receipt tests**

Reject missing Android or iOS, simulator-only, no physical device, raw device identifiers, unsigned artifact, mismatched SHA, store submission masquerading as readiness, missing logout wipe, missing attachment replay and missing cleanup.

- [ ] **Step 2: Prove RED**

```bash
node --test scripts/verify-mobile-release-receipt.test.cjs
```

- [ ] **Step 3: Implement read-only verification**

Required scenarios: login/refresh/revoke, biometric success/fallback, encrypted local DB/file inspection, QR/camera allow-deny, offline work/comment/evidence, airplane-mode reconnect, duplicate replay/conflict, late attachment result, device removal, deep link/push, Arabic RTL and accessibility. Artifact records include AAB/IPA SHA-256 and signing/provenance IDs but no secrets/device UDID.

- [ ] **Step 4: Run GREEN and document external commands**

```bash
node --test scripts/verify-mobile-release-receipt.test.cjs
MOBILE_RECEIPT=/owner-only/mobile-release/receipt.json
node scripts/verify-mobile-release-receipt.cjs --receipt "$MOBILE_RECEIPT"
```

The second command is expected to return `BLOCKED_EXTERNAL_INPUT` until the owner supplies the receipt. EAS build/submit, simulator boot and device installation are not run in this task.

- [ ] **Step 5: Commit**

```bash
git add docs/runbooks/mobile-device-signing-store-gates.md \
  docs/reports/mobile-release/README.md \
  scripts/verify-mobile-release-receipt.cjs \
  scripts/verify-mobile-release-receipt.test.cjs
git commit -m "docs(mobile): define device signing store gates"
```

---

## Subproject D — Final Exact-SHA Evidence and Handoff

### Task 13: Run immutable local gates and refresh the blocked packet

**Files:**
- Modify: `docs/reports/neryth-prod-12aug/final-approval-packet.md`
- Modify: `docs/reports/neryth-prod-12aug/final-feature-matrix.md`
- Modify: `docs/reports/neryth-prod-12aug/final-risk-register.md`
- Modify: `docs/reports/neryth-prod-12aug/phase-h-staging-rehearsal.md`
- Modify: `docs/reports/neryth-prod-12aug/phase-i-quality-gates.md`
- Modify: `docs/reports/neryth-prod-12aug/task-37-e2e-manifest.md`
- Modify: `docs/reports/neryth-prod-12aug/task-38-security-diff-scan-closure.md`
- Modify: `docs/reports/neryth-prod-12aug/task-39-performance-recovery.md`
- Create: `docs/reports/neryth-prod-12aug/final-blocker-closure-evidence.json`
- Create: `docs/reports/neryth-prod-12aug/final-blocker-closure-evidence.json.sha256`

**Interfaces:**
- Consumes: reviewed Tasks 1–12, exact clean SHA and fresh LCOV/runtime artifacts.
- Produces: truthful local PASS packet plus explicit external blockers; no approval.

- [ ] **Step 1: Run final Node22 code gates**

```bash
npm run build
npm run lint
npm run test:coverage --prefix backend
npm run test:coverage --prefix frontend
node scripts/check-coverage.cjs \
  --base a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054 \
  --head "$(git rev-parse HEAD)"
node scripts/check-no-new-explicit-any.cjs \
  --base a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054
npm run check:raw-sql
npm run check:upsert
npm run check:api-contract
npm run check:i18n-leak
node scripts/check-i18n-parity.js --strict
npm audit --audit-level=high
npm audit --prefix backend --audit-level=high
npm audit --prefix frontend --audit-level=high
npm audit --prefix mobile --omit=dev --audit-level=high
```

- [ ] **Step 2: Run exact guarded local rehearsal**

```bash
npm run test:release:rehearsal -- \
  --expected-sha "$(git rev-parse HEAD)" --suite all --load-profile none
```

Required: exact manifest counts, skip0, app-role non-owner/non-super/non-BYPASSRLS, migration pending0 and cleanup zero. A mobile merge changes the SHA and therefore invalidates the old `14efdd6` runtime receipt.

- [ ] **Step 3: Reconcile reports**

Update every status/count/SHA from command receipts. Keep:

```text
NOT_PROD_READY / APPROVAL_FORBIDDEN
```

until both external verifiers pass. Do not copy prior counts forward without exact-head evidence.

- [ ] **Step 4: Independent whole-branch review**

Run the final review against immutable base with the review-package helper, then run `source-command-v7-quality-gate`. All Critical/Important findings must be fixed and re-reviewed.

- [ ] **Step 5: Commit final evidence**

```bash
git add docs/reports/neryth-prod-12aug/final-approval-packet.md \
  docs/reports/neryth-prod-12aug/final-feature-matrix.md \
  docs/reports/neryth-prod-12aug/final-risk-register.md \
  docs/reports/neryth-prod-12aug/phase-h-staging-rehearsal.md \
  docs/reports/neryth-prod-12aug/phase-i-quality-gates.md \
  docs/reports/neryth-prod-12aug/task-37-e2e-manifest.md \
  docs/reports/neryth-prod-12aug/task-38-security-diff-scan-closure.md \
  docs/reports/neryth-prod-12aug/task-39-performance-recovery.md \
  docs/reports/neryth-prod-12aug/final-blocker-closure-evidence.json \
  docs/reports/neryth-prod-12aug/final-blocker-closure-evidence.json.sha256
git commit -m "docs(release): record blocker closure evidence"
```

### Task 14: External owner execution boundary

**Files:**
- No repository edits unless external receipts are returned and independently validated.

**Interfaces:**
- Consumes: staging verifier inputs, real devices, signing accounts and store/provider owner access.
- Produces: signed external receipts; production approval remains a separate Task 42 action.

- [ ] **Step 1: Staging owner run**

On a disposable non-production host, run the exact staging orchestrator with external `0600` approval, image manifest, distinct DB/Redis/B2/Sentry/Cloudflare/provider accounts and a staging-only allowed-signers file.

- [ ] **Step 2: Mobile owner run**

Run Android API 36 emulator, iOS simulator and physical Android/iOS matrices, then build signed AAB/IPA. Store submission is not performed by this plan.

- [ ] **Step 3: Read-only receipt verification**

```bash
./scripts/verify-staging-gate-receipt.sh \
  --expected-sha "$SHA" --receipt "$STAGING_RECEIPT" \
  --allowed-signers /etc/neryth/staging-gate/allowed_signers
node scripts/verify-mobile-release-receipt.cjs \
  --expected-sha "$SHA" --receipt "$MOBILE_RECEIPT"
```

- [ ] **Step 4: Stop on missing authority or evidence**

If any input is unavailable, record `BLOCKED_EXTERNAL_INPUT` and retain `APPROVAL_FORBIDDEN`. Do not substitute simulator for physical device, dry-run for provider readback or unsigned artifact for AAB/IPA.

- [ ] **Step 5: Task 42 handoff**

Only after all P0/P1 receipts PASS and independent review confirms exact SHA/image binding may a human owner begin a separate Task 42 approval session. This plan never creates approval or deploys production.

---

## Self-review closure

- Spec coverage: production typing, staging recovery/provider evidence, mobile convergence/device/signing/store, final exact-SHA runtime and Task 42 separation each map to an explicit task.
- Placeholder policy: commands use exact paths or validated task-state files; external values are named environment inputs and are never silently defaulted.
- Type consistency: `SystemKbIngestionDb`, `SystemKbRetrievalDb`, `IdentityTransaction`, `SecurityOutboxMutationDb`, `PublicHandover` and receipt schemas are defined before downstream use.
- Rollback boundary: every implementation commit is independently reviewable; the mobile merge uses `--no-commit` and no wholesale ours/theirs; external mutations are not authorized here.
