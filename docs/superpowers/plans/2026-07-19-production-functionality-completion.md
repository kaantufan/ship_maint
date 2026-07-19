# Production Functionality Completion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the selected-facility Assets and truthful invitation-delivery implementation without regressing the security/backup/landing changes currently running in production, then prove both user-reported flows on the deployed build.

**Architecture:** Retire the last compile-time BullMQ email escape hatch on the existing candidate, integrate that candidate onto the exact live production lineage in a new isolated release worktree, and gate one immutable combined SHA. Deploy provider features disabled first, configure the invitation-only SendGrid boundary and signed callback, then enable SMTP and webhook together for controlled mailbox and Assets acceptance.

**Tech Stack:** Node.js 22.13, TypeScript 5.9, Express 4.18, Prisma 5/PostgreSQL 16 + pgvector, BullMQ 5, React 18/Vite 7, Vitest 3, Playwright 1.60, Docker Compose, SendGrid SMTP + signed Event Webhook.

## Global Constraints

- Preserve the user's dirty `/Users/kaantufan/Desktop/neryth` checkout unchanged.
- The expected live production base is `5a52853eb41e8d3f01e58e10cf32f4fee42f6b69`, but it is not trusted as timeless. Re-read the server branch, clean status, HEAD, and deployed marker immediately before integration and again before deployment. Any drift invalidates the recorded base and restarts integration/review from the new live lineage.
- Preserve reviewed candidate behavior beginning at `a5bde36ac7c8bd186c96da9dfa16e95be97029c8` and every independently reviewed Task 0A–1A descendant through the exact candidate SHA recorded at integration.
- Never rewrite the Prisma baseline or migration history. Only `prisma migrate deploy` may apply pending production migrations.
- Keep `SENDGRID_INVITATION_SMTP_ENABLED=false` and `SENDGRID_EVENT_WEBHOOK_ENABLED=false` through the first production deploy. In disabled mode the callback must return 404; positive signature/callback tests happen only after the atomically paired enable-and-restart step.
- Never place API keys, private keys, correlation secrets, recipient addresses, message bodies, raw provider payloads, or full Message-IDs in source, chat, screenshots, reports, argv, shell history, or logs.
- Enable the dedicated invitation SMTP profile and signed Event Webhook together; no fallback to global Gmail SMTP is allowed for invitations.
- `SMTP_ACCEPTED` and SendGrid `processed` do not mean delivered; `delivered` still does not prove Inbox rather than Spam/Junk.
- Each source task uses TDD, focused verification, implementer self-review, independent spec/quality review, and a conventional commit before the next task.
- After Task 2D is committed and reviewed, freeze one `RELEASE_SHA`. No tracked source, test, plan, progress, or report file may change afterward; all Tasks 3–7 evidence lives under the owner-only repository-external release directory.

---

### Task 0A: Reject cross-role reuse of the SendGrid runtime key

**Files:**
- Modify: `backend/src/config/sendgrid.ts`
- Modify: `backend/src/config/sendgrid.test.ts`

**Interfaces:**
- Consumes: `SENDGRID_INVITATION_SMTP_API_KEY` and the existing startup environment validator.
- Produces: startup rejection when the invitation API key equals any global SMTP, JWT, admin-session, generic webhook, or correlation secret.

- [x] **Steps 1–4:** Added red-first table coverage for invitation-key equality with global SMTP, JWT, admin-session, generic webhook, and current/previous correlation secret roles; implemented exact non-empty equality with redacted errors; ran the focused config suite, lint, backend typecheck, and diff check.

Completed by `a5bde36ac7c8bd186c96da9dfa16e95be97029c8`: focused 140/140, lint, backend typecheck and diff check passed; independent spec/security review approved with zero Critical/Important/Minor findings.

### Task 0B: Complete predeploy browser acceptance coverage

**Files:**
- Modify: `tests/e2e/08-selected-facility-assets.spec.ts`
- Create: `tests/e2e/09-personnel-invitation-delivery.spec.ts`
- Modify the guarded audit fixture only if the two new scenarios require deterministic sector/personnel data.

**Interfaces:**
- Consumes: the disposable two-facility audit tenant and provider-disabled durable invitation behavior.
- Produces: local/deployed-safe Playwright assertions for all three terminology sets, no duplicate facility surface, reload/race behavior, personnel invitation persistence, and visible Spam/Junk truth. Provider-disabled `DEFERRED` processing remains covered by backend/integration and Access Management unit tests because the guarded browser runtime does not run the outbox drainer.

- [x] **Step 1: Add the three-sector Assets terminology matrix**

For Maritime, Manufacturing, and Default, select a deterministic facility and assert the expected root/system/part terminology. Within `<main>`, assert no second facility selector or sibling top-level facility card exists. Keep the header selector portfolio-wide.

- [x] **Step 2: Add hydration/retry regression coverage**

Delay Facility A detail, switch to B, force one B request failure, retry B, then release A. Acceptance: A never reappears during B error/retry/hydration and only B renders after recovery.

- [x] **Step 3: Add provider-disabled personnel invitation acceptance**

Use the real personnel-registration UI/API path in the guarded tenant. Acceptance: one durable invitation intent exists, Access Management still shows queued truth after refresh, the visible localized Spam/Junk/allowlist warning is present, and no status says delivered or Inbox. Do not add a test-only product route/hook to manufacture `DEFERRED`; verify `SENDGRID_INVITATION_SMTP_UNAVAILABLE` separately in the existing backend/integration and Access Management unit suites.

- [x] **Step 4: Verify development-only evidence and commit**

Run the focused Playwright files against a fresh guarded PostgreSQL 16 + pgvector/Redis runtime, clean the fixture, and verify owned ports/containers are released. This is development evidence only; Task 3 reruns both files against the exact frozen release SHA. Commit `test(release): cover assets and invitation acceptance`.

Completed by `c132f3a433106b7e18cd87608f147ff8738ca6f4`, `46a3730`, and `d9723b0`: the launcher now owns and attests its disposable PostgreSQL/pgvector and Redis runtime before any fixture write; bootstrap+sidecar 19/19, fresh migrations 40/40, focused Chromium 4/4, both typechecks/lints, and zero-resource cleanup passed. Formal full-range spec/security review approved with zero Critical/Important/Minor findings. Provider submission/callback/mailbox evidence remains correctly deferred to Tasks 5–6.

### Task 1: Retire the legacy BullMQ email path at compile time

**Files:**
- Modify: `backend/src/queues/index.ts`
- Modify: `backend/src/queues/retiredEmailQueue.test.ts`
- Modify: `backend/src/workers/index.initialization.test.ts`
- Delete: `backend/src/queues/emailQueueEvents.test.ts` when it contains only retired email-queue helper coverage; otherwise remove only its retired imports/assertions.
- Delete: `backend/src/workers/emailWorker.ts`
- Delete: `backend/src/workers/emailWorker.test.ts`

**Interfaces:**
- Consumes: durable notification/security outbox workers and the existing read-only `RETIRED_QUEUE_NAMES.EMAIL_NOTIFICATION` inventory constant.
- Produces: an active BullMQ registry containing only document, prediction, and PDF workers; no importable `scheduleEmail`, `EmailJobData`, `createEmailWorker`, or email-worker module.

- [x] **Step 1: Write the failing compile-time retirement contract**

Replace the runtime call in `retiredEmailQueue.test.ts` with a source-level contract that recursively scans production `.ts` files while excluding tests and asserts that no production source exports/imports/calls `scheduleEmail`, `createEmailWorker`, `logEmailQueueCompleted`, or `logEmailQueueFailed`, while `RETIRED_QUEUE_NAMES.EMAIL_NOTIFICATION` remains available only for read-only inventory.

```ts
expect(Object.values(QUEUE_NAMES)).not.toContain(RETIRED_QUEUE_NAMES.EMAIL_NOTIFICATION);
expect(productionSources).not.toMatch(/\bscheduleEmail\b/);
expect(productionSources).not.toMatch(/\bcreateEmailWorker\b/);
expect(productionSources).not.toMatch(/\blogEmailQueue(?:Completed|Failed)\b/);
expect(productionSources).not.toMatch(/from ['"].*\/emailWorker['"]/);
```

- [x] **Step 2: Prove the new contract is red**

Run:

```bash
npm --prefix backend test -- src/queues/retiredEmailQueue.test.ts
```

Expected: FAIL because `scheduleEmail`, `EmailJobData`, and `createEmailWorker` are still importable production symbols.

- [x] **Step 3: Remove the dormant producer and worker surface**

Delete `scheduleEmail`, `EmailJobData`, email-only queue logging helpers, and the retired worker module/tests. Keep `RETIRED_QUEUE_NAMES.EMAIL_NOTIFICATION` so production inventory and runbooks can still address the historical Redis queue by exact name. Remove `EmailJobData` from `JobData` without changing document, prediction, or PDF contracts.

- [x] **Step 4: Add positive active-worker lifecycle coverage**

Extend `index.initialization.test.ts` with a Redis-available case. Return worker doubles with `run` and `close`, assert each active factory is called once, assert every worker runs once, then call `gracefulShutdown(100)` and assert every active worker closes once. The expected active set is exactly:

```ts
[
  QUEUE_NAMES.DOCUMENT_PROCESSING,
  QUEUE_NAMES.PREDICTION_CALCULATION,
  QUEUE_NAMES.PDF_GENERATION,
]
```

- [x] **Step 5: Verify and commit**

Run:

```bash
npm --prefix backend test -- src/queues/retiredEmailQueue.test.ts src/workers/index.initialization.test.ts
npm --prefix backend run lint -- --no-warn-ignored src/queues/index.ts src/queues/retiredEmailQueue.test.ts src/workers/index.ts src/workers/index.initialization.test.ts
(cd backend && npx tsc --noEmit)
git diff --check
```

Expected: all commands exit 0; no email worker is constructible or schedulable from production source. Commit `refactor(email): remove retired BullMQ submission path`.

Completed by `61fb99cc79621d2ee26a3e784486f7247e30d2ef` and `ac6906fe36cb4d2316ac371751e41dbaf44843c8`: the retired producer, job type, worker module/tests, and email-only queue logging helpers were removed; source contracts reject static/dynamic/require/file-path reintroduction; the production registry is exactly document/prediction/PDF and lifecycle coverage proves factory/run/close once. Focused 4/4, lint, backend typecheck, scans and diff check passed; independent review approved with zero findings.

### Task 1A: Remove the global-Prisma AI cost-forecast escape hatch

**Files:**
- Modify: `backend/src/services/ai/costForecast.ts`
- Modify: `backend/src/services/ai/costForecast.test.ts`
- Modify: `backend/src/routes/predictions.ts`
- Modify: `backend/src/routes/predictions.test.ts`

**Interfaces:**
- Consumes: the route's authenticated `companyId`, resolved/authorized `facilityId`, and tenant-scoped Prisma client.
- Produces: a cost-forecast service that cannot construct or import a global Prisma client; both the endpoint and dashboard summary inject the tenant client while the raw SQL keeps explicit `companyId` and `facilityId` predicates.

- [x] **Step 1: Write the failing injection/source contract**

Update focused tests so `forecastCosts` requires an injected `TenantPrismaClient` (or a narrower typed `$queryRaw` dependency), the direct endpoint and dashboard summary pass the same tenant-scoped client, and production `costForecast.ts` contains no import from the global database module. Keep assertions that the raw SQL itself filters by both `companyId` and `facilityId`; Prisma extensions do not rewrite `$queryRaw`.

- [x] **Step 2: Remove the global client**

Change the service interface to `forecastCosts(db, companyId, facilityId, horizonMonths)` and execute the parameterized query through the injected client. In `GET /cost-forecast`, construct the client with `getTenantPrisma(companyId)` only after authentication/facility resolution. In `/dashboard-summary`, reuse its existing tenant client. Do not accept a caller-supplied company/facility without the existing middleware chain.

- [x] **Step 3: Verify and commit**

```bash
npm --prefix backend test -- src/services/ai/costForecast.test.ts src/services/ai/predictionFacilityScope.test.ts src/routes/predictions.test.ts
npm --prefix backend run lint -- --no-warn-ignored src/services/ai/costForecast.ts src/services/ai/costForecast.test.ts src/routes/predictions.ts src/routes/predictions.test.ts
(cd backend && npx tsc --noEmit)
npm run check:raw-sql
git diff --check
```

Expected: focused tests and scope gates pass; no production AI cost-forecast path imports or uses the global Prisma client. Commit `fix(ai): inject tenant client into cost forecast`.

Completed by `da234f9` and `b5fb6aa`: cost forecasting now executes through an injected tenant-scoped query client while retaining explicit raw-SQL company/facility predicates. Direct and dashboard callers pass/reuse the authorized client. The TypeScript-AST regression contract rejects global database/Prisma construction and runtime tenant-client lookup escape forms while permitting only the type import. Focused 49/49, lint, backend typecheck, raw-SQL and diff/source checks passed; independent tenant/security review approved with zero findings.

### Task 2: Integrate the candidate onto the exact production lineage

**Files:**
- Create worktree: `/Users/kaantufan/Desktop/neryth-v8-release-integration`
- Resolve: `backend/src/config/index.ts`
- Resolve: `backend/src/config/config.test.ts`
- Auto-merge and verify: `.env.production.example`, `docker-compose.prod.yml`, `scripts/landing/v61-adapter.test.mjs`, migrations, and all remaining candidate/production changes.

**Interfaces:**
- Consumes: the reverified live production base plus the exact reviewed candidate SHA after Tasks 0A–1A.
- Produces: branch `codex/v8-known-gaps-release-integration` with one merge commit that contains both lineages and no conflict markers.

The protected `docker-compose.prod.yml` forwarding was explicitly approved in two stages on 2026-07-19 and recorded in `.superpowers/sdd/progress.md`. The approved **candidate-only diff** SHA-256 is `f0d5cd716230032b3484c0bbb6bc1bb8dfb066a6698da2a623fbce2bc4434ddf`; if that exact candidate diff changes, stop and obtain a new human approval. This approval does not automatically approve the merged production-lineage artifact.

Recompute it exactly with:

```bash
git diff 96562d8227da5f78b94edb8a4a9b5edc5ef86b40.."$CANDIDATE_SHA" -- docker-compose.prod.yml | shasum -a 256
```

- [ ] **Step 1: Reverify live lineage, then create the isolated integration worktree**

```bash
LIVE_BRANCH=$(ssh neryth 'cd /home/kaan/neryth && git branch --show-current')
LIVE_HEAD=$(ssh neryth 'cd /home/kaan/neryth && git rev-parse HEAD')
LIVE_MARKER=$(ssh neryth 'cat "$HOME/.local/state/neryth/deployed-sha"')
LIVE_DIRTY=$(ssh neryth 'cd /home/kaan/neryth && git status --porcelain | awk "END {print NR}"')
test "$LIVE_BRANCH" = landing_page_write_sec
test "$LIVE_HEAD" = 5a52853eb41e8d3f01e58e10cf32f4fee42f6b69
test "$LIVE_MARKER" = "$LIVE_HEAD"
test "$LIVE_DIRTY" = 0
CANDIDATE_SHA=$(git rev-parse codex/v8-known-gaps-implementation)
test "$CANDIDATE_SHA" = "$(git rev-parse HEAD)"
test "$(git diff 96562d8227da5f78b94edb8a4a9b5edc5ef86b40.."$CANDIDATE_SHA" -- docker-compose.prod.yml | shasum -a 256 | awk '{print $1}')" = f0d5cd716230032b3484c0bbb6bc1bb8dfb066a6698da2a623fbce2bc4434ddf
git worktree add -b codex/v8-known-gaps-release-integration /Users/kaantufan/Desktop/neryth-v8-release-integration "$LIVE_HEAD"
git -C /Users/kaantufan/Desktop/neryth-v8-release-integration merge --no-ff --no-commit "$CANDIDATE_SHA"
```

Expected: the server remains on the recorded clean deployed lineage and only `backend/src/config/index.ts` and `backend/src/config/config.test.ts` have content conflicts. Any live drift stops the task; do not silently substitute a new base.

- [ ] **Step 2: Preserve both fail-closed startup validators**

The merged import/call contract in `config/index.ts` must contain both validators:

```ts
import { validateAIQueueConfigEnvironment } from './aiConfig';
import { validateSendGridStartup } from './sendgrid';

// inside validateConfig(), after JWT and email-correlation validation
validateAIQueueConfigEnvironment(process.env);
validateSendGridStartup(process.env);
```

Keep the complete production AI queue bounds and the complete candidate email/correlation/SendGrid validation. Do not choose one side or weaken either error condition.

- [ ] **Step 3: Preserve both regression suites**

Resolve `config.test.ts` by retaining every AI queue range test from production and every webhook/correlation/SendGrid isolation test from the candidate. Add one combined valid-environment case proving both validators can pass in the same process.

- [ ] **Step 4: Verify the merge and commit**

Run:

```bash
test -z "$(git diff --name-only --diff-filter=U)"
if git grep -n -E '^(<<<<<<< |>>>>>>> )'; then exit 1; fi
npm --prefix backend test -- src/config/config.test.ts src/config/sendgrid.test.ts
(cd backend && npx tsc --noEmit)
npm run check:ops-security
docker compose -f docker-compose.prod.yml config --quiet
git diff --check
```

Expected: no unmerged index entries or conflict markers; all commands exit 0. Before committing, record the merged `docker-compose.prod.yml` Git blob ID and SHA-256 plus a redacted diff from the live base. Obtain explicit human approval for that exact merged protected artifact; the earlier candidate-only hash is only the pre-merge guard. Commit the merge as `merge: integrate v8 known gaps with production security`, then verify it has exactly two parents: the recorded `LIVE_HEAD` and `CANDIDATE_SHA`. Store both the approved candidate diff hash and newly approved merged blob hash in the pre-freeze progress record and later release manifest.

### Task 2A: Enforce email-migration quiescence in the production deploy path

**Files:**
- Modify: `scripts/deploy.sh`
- Modify: `scripts/deploy-rollback.test.cjs`
- Modify: `scripts/check-ops-security.cjs`
- Modify: `docs/runbooks/email-submission-quarantine-migration-recovery.md`
- Create: `scripts/deploy-email-quiesce.test.cjs` as a mandatory hermetic deploy-order harness with fake Docker/PostgreSQL commands.
- Create: `scripts/deploy-forward-recovery.test.cjs` for the post-migration fail-forward recovery contract.

**Interfaces:**
- Consumes: migrations `20260719120000_email_submission_quarantine` and `20260719123000_email_submission_quarantine_hardening`, the running backend/worker services, PostgreSQL `notification_outbox`, and the existing automatic image rollback trap.
- Produces: a fail-closed maintenance window that stops new invitation writes and active drains before either migration, waits out the 120-second submission/lease budget, proves no live email lease remains, restarts the previous services only before migration begins, and keeps writers stopped after any migration-started failure until explicit forward recovery.

- [ ] **Step 1: Write failing deploy-order tests**

The test harness must prove this exact order when the quarantine migration is pending:

```text
snapshot exact old backend/worker container IDs, image IDs, and config hashes
build images
ensure db/redis ready
mark application replacement attempted
stop backend and worker
wait 120 seconds
prove backend/worker stopped and app DB sessions = 0
prove retired BullMQ email runnable count = 0
query active EMAIL PROCESSING leases
require active lease count = 0
record expired PROCESSING rows that migration will quarantine
set migration-started boundary
prisma migrate deploy
start backend, worker, frontend
health check
commit deployed SHA marker
```

`APP_REPLACEMENT_ATTEMPTED=true` must be set before the stop command. Quiescence must use `docker stop` on the exact old backend/worker containers without removing or recreating them. Before the migration-started boundary, a failed status/session/queue/lease query, non-numeric result, active unexpired lease, or signal must `docker start` those same container IDs and verify unchanged ID/image/config hashes; frontend was never stopped and must not be recreated. At or after the migration-started boundary, migration failure, signal, or health failure must **not** restart the old backend/worker: keep them stopped, report that database changes are not automatically rolled back, and require proven forward recovery/manual DB recovery. A deploy where both migrations are already cleanly applied must preserve the existing zero-downtime path.

- [ ] **Step 2: Detect the migration without parsing human prose**

Use PostgreSQL `_prisma_migrations` to inspect both exact migration names and compare every row's checksum with the immutable local migration checksum. Classify each name as: `pending` when no row exists; `applied` when exactly one checksum-matching row has non-null `finished_at` and null `rolled_back_at`, no unresolved failure exists, and any older same-name rows are checksum-matching with non-null `rolled_back_at`; `invalid` for multiple successful rows, unresolved/unfinished failures, checksum mismatch, or malformed history. A valid rolled-back failure followed by one successful re-application is supported recovery history, not an invalid duplicate. Pending uses the maintenance path; invalid aborts. Run the query through the existing production DB container as owner without a URL/password in argv:

```bash
docker compose -f "$COMPOSE_FILE" exec -T db \
  psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt \
  -v app_user="${APP_DB_USER:-neryth_app}" \
  -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}"
```

The `pg_stat_activity` query filters `usename = :'app_user'` and excludes `pg_backend_pid()`; other platform/owner sessions do not count as application writers. Hermetic tests cover pending, one clean success, rolled-back failure plus successful re-application, multiple successes, unresolved failure, checksum mismatch, SQL failure, and malformed output.

- [ ] **Step 3: Stop writers/drainers and prove the lease boundary**

Stop only the snapshotted `backend` and `worker` container IDs; keep `db`, `redis`, and `frontend` running. Set `APP_REPLACEMENT_ATTEMPTED=true` before the stop. Verify those exact IDs are stopped and still have their recorded image/config hashes, then require zero remaining application-role sessions in `pg_stat_activity`. The 120-second wait is a fixed, non-overridable durable submission deadline; tests fake `sleep` through `PATH` instead of weakening production time. Before migration, query the historical `email-notification` BullMQ queue and require the aggregate runnable total for waiting, active, delayed, prioritized, waiting-children, and paused to equal zero; never inspect/log payloads. A nonzero queue requires an audited operator decision and aborts deployment.

Set a separate `MIGRATION_STARTED=true` immediately before invoking Prisma; the failure trap must refuse old-app restart after this boundary. After the fixed 120-second wait, query:

```sql
SELECT count(*)
FROM notification_outbox
WHERE channel = 'EMAIL'
  AND status = 'PROCESSING'
  AND "lockExpiresAt" > CURRENT_TIMESTAMP;
```

Require zero. Separately record only the aggregate count of expired `EMAIL + PROCESSING` rows; the migration will quarantine those as ambiguous. Never print recipients, tenant IDs, tokens, provider IDs, or message IDs.

- [ ] **Step 4: Make post-migration forward recovery executable**

Before the migration-started boundary, record the exact newly built backend/worker/frontend image IDs, the deploy script's validated `EXPECTED_SHA`, both migration names, and old container identity tuple in an owner-only recovery manifest under `NERYTH_STATE_DIR`; never include environment values. If any failure occurs after `MIGRATION_STARTED=true`, keep backend/worker stopped and retain that manifest. Add an explicit `--resume-forward --expected-sha <full SHA>` path that requires a clean exact checkout and exact manifest SHA/image IDs, verifies **both** migrations are terminal-successful, starts only those new images without rebuild or old-image rollback, runs health, atomically writes the deployed marker, and removes the manifest. A normal deploy cannot proceed while a forward-recovery manifest exists.

Extend `docs/runbooks/email-submission-quarantine-migration-recovery.md` for both `20260719120000_email_submission_quarantine` and `20260719123000_email_submission_quarantine_hardening`. Document the exact failed/unfinished schema fingerprints, the production owner-credential one-off container invocation, and a backup-restore versus fix-forward decision tree. `prisma migrate resolve` is a destructive production-state decision and always requires explicit action-time human approval after the fingerprint matches. Rehearse each migration's failed/unfinished path on a disposable database restored from a sanitized production-shaped backup before release.

- [ ] **Step 5: Verify rollback, forward recovery, and normal deploy contracts**

```bash
bash -n scripts/deploy.sh
node scripts/deploy-rollback.test.cjs
node scripts/deploy-email-quiesce.test.cjs
node scripts/deploy-forward-recovery.test.cjs
npm run check:ops-security
git diff --check
```

Expected: all commands exit 0. The hermetic harness covers the full migration-history matrix above; stop/session/legacy-queue/lease failures; TERM during fake `sleep 120`; each migration's failure fingerprint; post-migration health failure; wrong/missing/stale recovery manifest; and successful exact-image forward recovery. Pre-migration failures restart and verify the same old container IDs without recreating frontend and preserve the old marker; post-migration failures keep backend/worker stopped and preserve the old marker until approved manual recovery or explicit forward recovery succeeds. Commit `fix(deploy): quiesce email submission migration`.

### Task 2B: Add one hermetic release-rehearsal command

**Files:**
- Create: `scripts/rehearse-release.sh`
- Create: `scripts/rehearse-release.test.cjs`
- Modify: `scripts/run-guarded-predeploy-acceptance.sh` only to expose the already-reviewed owned lifecycle to named suites; do not duplicate its container/port/fingerprint/sidecar logic.
- Create: `scripts/verify-playwright-release-results.cjs`
- Create: `tests/e2e/release-suite-manifest.json`
- Modify: `package.json` to add `test:release:rehearsal`.

**Interfaces:**
- Consumes: exact current commit and the reviewed `run-guarded-predeploy-acceptance.sh` owned lifecycle.
- Produces: a thin fail-closed orchestration layer with `--suite focused|full|ai-rag|isolation|all`; every selected suite runs before the one owned runtime is cleaned, and expected test/skip identities are manifest-verified.

- [ ] **Step 1: Write a hermetic lifecycle test**

With fake Docker/npm/curl/lsof commands, assert that the rehearsal delegates resource ownership to the existing guarded launcher exactly once, selects suites deterministically, executes focused browser, full browser, real-DB isolation and AI/RAG gates before cleanup, then validates the machine-readable Playwright/test manifest. Inject failure at every phase and assert the underlying EXIT trap cleans only owned resources. An unexpected skip, missing expected test, duplicate test identity, or skip of any security-critical CP4/tenant/facility/RBAC/provider test fails the release even when Playwright exits 0.

- [ ] **Step 2: Implement `scripts/rehearse-release.sh`**

Require a full `--expected-sha` equal to current HEAD and a clean worktree. Accept only `--suite` and the later Task 2C load-profile option; reject caller-injected DB/Redis URLs, identities, ports, fingerprints, credentials, or skip filters. Reuse the existing launcher for random names/secrets/loopback ports, local-Docker ownership, migrations, fixture, sidecar, child processes, and exact cleanup. Build once and run the backend/frontend in production-mode artifacts for the release rehearsal; the reviewed test-only loopback binding and attestation still apply. Do not use `ts-node-dev` or Vite dev timing as release performance evidence.

- [ ] **Step 3: Run exact local evidence**

```bash
npm run test:release:rehearsal -- --expected-sha "$(git rev-parse HEAD)" --suite all
```

Acceptance: all migrations and selected opt-in suites pass inside one attested lifecycle; both named E2E files and the full collection match the expected test/skip manifest; fixture-owned company/outbox/event rows equal zero; every owned process/container/port/temp-secret is removed. Commit `test(release): add hermetic release rehearsal`.

### Task 2C: Add a measurable local 100-user regression envelope

**Files:**
- Create: `stress-test/scripts/07-release-100vu.js`
- Create: `stress-test/scripts/07-release-100vu.test.cjs`
- Create: `backend/src/config/releaseLoadProfile.ts`
- Create: `backend/src/config/releaseLoadProfile.test.ts`
- Modify: `backend/src/index.ts`
- Modify: `backend/prisma/user-testing-fixture.ts` and its tests to create/clean exactly 100 distinct load identities only in the guarded release-load mode.
- Modify: `scripts/rehearse-release.sh`, `scripts/rehearse-release.test.cjs`, and `package.json`.

**Interfaces:**
- Consumes: the attested rehearsal-owned loopback PostgreSQL/Redis runtime and production-built backend artifact.
- Produces: a **local 100-user regression envelope**, not a production-capacity or SLA claim.

- [ ] **Step 1: Add guarded identities and a fail-closed limiter profile**

Create exactly 100 distinct fixture users/tokens inside only the nonce-bound audit tenant and remove them in the same owned cleanup transaction. The backend release-load limiter profile is accepted only when the process is loopback-bound, the guarded disposable DB fingerprint/company/nonce match, `NODE_ENV=production`, and the launcher generated the exact one-run sentinel. Missing, partial, non-loopback, shared, or production-like configuration aborts startup. Unit tests prove the limiter cannot be enabled on an ordinary production host. The runner-side `NERYTH_RATE_LIMIT_MODE=isolated` label alone is never trusted.

- [ ] **Step 2: Add the release-only load journey and thresholds**

Do not repurpose beta `02-load.js`. Use two fixed k6 scenarios whose constants are locked by the hermetic test: (1) a `per-vu-iterations` warm-up with 100 VUs × 5 iterations so every identity completes authenticated requests; (2) after 30 seconds, a `constant-arrival-rate` main scenario at exactly 100 iterations/second for 5 minutes, `preAllocatedVUs=100`, `maxVUs=100`, one HTTP request per iteration, and deterministic endpoint weights of 40% facilities, 30% dashboard summary, 20% work-order list, and 10% notifications. Every response is checked for the expected authenticated success status; any identity without at least one successful warm-up request fails. Record dataset cardinality, runtime image/SHA, host CPU/memory/OS, and sanitized aggregates. Fail unless:

```text
virtual users = 100 distinct authenticated fixture identities
scheduled main load = 100 requests/second for 5 minutes
main_iterations = 30,000 exactly
dropped_iterations = 0
http_req_duration p(95) < 500 ms
http_req_failed rate < 0.001
HTTP 429 count = 0
```

Tokens live only in a repository-external mode-0600 file, never appear in argv/logs, and are removed by the EXIT trap. Any runtime-attestation mismatch or incomplete identity set aborts before load.

- [ ] **Step 3: Verify and commit**

Run the profile through `test:release:rehearsal --suite all --load-profile release-100vu`, prove zero fixture rows and exact cleanup, then run focused config/fixture/stress tests, backend typecheck/build/lint, raw-SQL/upsert/API-contract, and diff checks. Evidence and UI must call this a local regression envelope. Commit `test(release): add guarded 100-user envelope`.

### Task 2D: Add real-pgvector isolation and honest AI product behavior

**Files:**
- Create: `backend/src/__tests__/integration/ai-rag-release-gate.test.ts`
- Modify: `backend/src/services/ai/chatService.ts` plus streaming/non-streaming tests and routes required to enforce no-source abstention consistently.
- Modify prediction/data-sufficiency services and tests only where the new three-sector gate proves a defect.
- Modify: `frontend/src/components/dashboard/PredictiveWidgets.tsx` and its component tests.
- Modify all 11 locale files for visible heuristic/data-sufficiency wording; preserve strict parity.
- Modify: `docs/runbooks/sendgrid-invitation-provider.md` before freeze to define production monitoring ownership, cadence, thresholds, and tested sender-disable escalation.
- Modify: `scripts/rehearse-release.sh` suite routing only as needed to run the gate inside the owned lifecycle.

**Interfaces:**
- Consumes: deterministic local pgvector sources for Maritime, Manufacturing, and Default; no external embedding/chat provider.
- Produces: separate evidence for isolation, deterministic retrieval relevance, abstention, and data sufficiency. It does not claim general LLM factuality or real-world predictive accuracy.

- [ ] **Step 1: Prove real PostgreSQL/pgvector scope and retrieval**

For every sector, return the requested facility's deterministic source while never returning a same-tenant sibling-facility sentinel or cross-tenant sentinel. Facility-less MANUAL/MAINTENANCE requests return 400; unauthorized facilities return 403. Preserve the Task 1A no-global-Prisma contract across tenant AI data paths.

- [ ] **Step 2: Enforce no-evidence abstention before provider calls**

For no-source and below-threshold retrieval, streaming and non-streaming flows must return an explicit insufficient-evidence response and source disclosure **without calling the chat provider**. A low-confidence warning appended after free-form generation is not abstention. Tests prove provider-call count zero and consistent API/error/stream contracts.

- [ ] **Step 3: Make predictive claims truthful in API and UI**

For each predictive model and all three sectors, below-minimum data returns `prediction: null`, `isSufficient: false`, and exact `currentCount`/`requiredCount`. Without a separately versioned sector-specific held-out evaluation, remove “reliable prediction/confidence” claims and visibly label above-threshold numbers as heuristic estimates with their data-point count. Apply proper translations in all 11 locales and cover the widgets/components.

Complete the SendGrid runbook before freeze: primary owner is the Neryth production on-call role mapped in the private ops roster, backup is the security on-call role; aggregate provider/outbox health is evaluated every 5 minutes and reviewed daily. Any `spam_report` or mixed-stream event triggers immediate P1 sender-disable escalation; hard bounce triggers at 3 events/hour or `bounce / max(processed,1) >= 5%` over 24h, and deferred+dropped triggers at `(deferred+dropped) / max(processed,1) >= 5%` over 15m. The implementation/test must prove the scheduled monitor, denominator/window boundaries, alert routing/acknowledgement, deduplication, and sender-disable escalation; prose alone does not pass.

Keep these claims separate: `tenant/facility isolation != retrieval relevance != generative factuality != predictive accuracy`.

- [ ] **Step 4: Verify and commit**

Run the real-pgvector gate within the owned rehearsal, focused streaming/non-streaming/prediction/UI tests, backend/frontend typecheck/build/lint, raw-SQL/upsert/API-contract, strict i18n parity/leak and diff checks. Commit `fix(ai): enforce scoped retrieval and honest estimates`.

### Task 3: Gate one immutable combined release SHA

**Files:**
- Verify only: entire integration worktree
- Evidence: owner-only repository-external directory `/private/tmp/neryth-release-evidence-${RELEASE_SHA}` with command logs, hashes, and redacted summaries.

**Interfaces:**
- Consumes: the exact reviewed Task 2 merge plus Tasks 2A, 2B, 2C, and 2D commits and the reverified live production base.
- Produces: one pushed immutable SHA with complete local release evidence.

Only after Task 2D is committed and independently reviewed, freeze `RELEASE_SHA=$(git rev-parse HEAD)` and `PRODUCTION_BASE=<the reverified Task 2 live base>`. Make the release worktree read-only by policy. Every command, evidence artifact, review package, coverage invocation, push, deploy, and deployed marker in Tasks 3–7 must refer to this exact SHA/base pair; any tracked source/doc/test/plan/progress change invalidates the evidence and restarts Task 3. Do not write `.superpowers/sdd/progress.md` or `docs/reports/` after freeze. All evidence goes to `/private/tmp/neryth-release-evidence-${RELEASE_SHA}` with mode 0700/0600. A later tracked handoff report is a separate post-release docs commit and is never presented as the deployed SHA.

- [ ] **Step 1: Run backend and frontend gates**

```bash
(cd backend && npx tsc --noEmit)
npm --prefix backend run build
npm --prefix backend test
npm --prefix backend run lint
npm --prefix backend run test:coverage
npm --prefix frontend run build
npm --prefix frontend test
npm --prefix frontend run lint
npm --prefix frontend run test:coverage
```

- [ ] **Step 2: Run repository invariants**

```bash
node scripts/check-i18n-parity.js --strict
npm run check:i18n-leak
npm run check:raw-sql
npm run check:upsert
npm run check:api-contract
npm run check:ops-security
npm run quality:landing
docker compose -f docker-compose.prod.yml config --quiet
npm --prefix backend audit --audit-level=high
npm --prefix frontend audit --audit-level=high
git diff --check
```

- [ ] **Step 3: Run real PostgreSQL and browser acceptance locally**

Run every DB/browser/load/AI/isolation test inside one owned lifecycle. Do not run raw Playwright or opt-in DB commands after the rehearsal has cleaned its runtime:

```bash
npm run test:release:rehearsal -- \
  --expected-sha "$RELEASE_SHA" \
  --suite all \
  --load-profile release-100vu
```

Acceptance: the manifest proves every expected focused/full/CP4/isolation/AI test ran with no unexpected or security-critical skip; both named flows pass; the local 100-user regression envelope meets its thresholds; the real-pgvector gate proves three-sector non-leak/deterministic retrieval/abstention/data-sufficiency truth; fixture cleanup proves zero owned company/outbox/delivery/AI/load-identity rows and releases every owned process/container/port/temp secret. Store only SHA/base, expected-test/skip manifest hashes, sanitized aggregate thresholds, K6 summary hash, guarded target-fingerprint hash, and host characteristics in the external evidence directory.

- [ ] **Step 4: Run exact-SHA coverage governance and independent review**

```bash
test "$(git rev-parse HEAD)" = "$RELEASE_SHA"
node scripts/check-coverage.cjs --base "$PRODUCTION_BASE" --head "$RELEASE_SHA"
node scripts/check-coverage.cjs --measure
```

Acceptance: exact immutable SHA and configured per-file/critical/changed-line ratchets pass without exclusions or lowered baselines; LCOV files are freshly generated and their SHA-256/timestamps are recorded beside `RELEASE_SHA`; global coverage is recorded honestly. Before any push/deploy, run Fixer Control and the zero-tolerance production tester on the immutable package; P0/P1/P2 must be zero and tenant/facility/RBAC/feature, god-dashboard, i18n, secret/generated-artifact, deploy-recovery, AI-truth and local-load evidence must be reconciled. Write only repository-external redacted evidence, then push only this reviewed SHA.

### Task 4: Deploy the combined SHA with provider features disabled

**Files/runtime:**
- Production `/home/kaan/neryth`
- Production secret store `/home/kaan/neryth/.env`
- `scripts/deploy.sh`, `scripts/monitor.sh`

- [ ] **Step 1: Record predeploy evidence**

Re-read current branch/HEAD/deployed marker/clean status and require they still equal the `PRODUCTION_BASE` captured before integration; otherwise invalidate the release evidence and restart Task 2 from the new live lineage. Record five-container health, migration status, backup result, and aggregate invitation/outbox/quarantine counts. Do not print tenant identifiers, recipients, or secrets.

- [ ] **Step 2: Keep provider flags fail-closed**

Verify sanitized booleans only and require the controlled production-acceptance tenant/admin/facility to be owner-approved before any data mutation:

```text
SENDGRID_INVITATION_SMTP_ENABLED=false
SENDGRID_EVENT_WEBHOOK_ENABLED=false
```

- [ ] **Step 3: Deploy exact SHA**

Before invoking the server-side script, require a clean server checkout, fetch the exact integration branch, verify `origin/codex/v8-known-gaps-release-integration` equals `RELEASE_SHA`, then switch/track that branch and fast-forward it to the verified remote SHA. Do not use force checkout/reset. Re-verify the worktree is clean and HEAD equals `RELEASE_SHA`, then run `scripts/deploy.sh --branch codex/v8-known-gaps-release-integration --expected-sha "$RELEASE_SHA"`. Require the automatic backup, migration deploy, health check, deployed marker, and rollback/forward-recovery contract to pass.

- [ ] **Step 4: Verify disabled-mode production behavior**

Acceptance: public root and `/api/health` return 200, deployed marker equals `RELEASE_SHA`, pending migrations are zero, and the SendGrid callback returns 404 while disabled. Before the production test-user mutation, obtain explicit action-time owner approval for the exact controlled tenant/admin/facility and hashed test identity manifest. The controlled provider-disabled invitation must report unavailable/queued truthfully without falling back to global Gmail SMTP. Deactivate that person through the exact tenant-admin lifecycle so its active intent becomes terminal `DEAD_LETTER/EXPIRED`, revoke its sessions/tokens, prove active invitation inventory returns to the recorded pre-count, and remove temporary browser/secret artifacts. The quarantine reconciliation API is not valid for `PENDING/DEFERRED` rows.

### Task 5: Configure and activate the invitation-only SendGrid boundary

**Files/runtime:**
- `docs/runbooks/sendgrid-invitation-provider.md`
- SendGrid account `Neryth Invitations`
- Authenticated subdomain `invites.neryth.com`
- Callback `POST https://app.neryth.com/api/v1/email-delivery/providers/sendgrid`

External/provider/DNS/production-secret mutations require a fresh action-time human approval at this Task. The owner performs or directly supervises MFA enrollment, billing/account acceptance, one-time key reveal/transfer, and provider DNS changes; the agent never reads or echoes the secret. Do not treat the earlier source/Compose approval as authorization for these external mutations.

- [ ] **Step 1: Complete account security and create least-privilege runtime credentials**

After approval, the owner enrolls authenticator-app MFA and confirms account/billing state. Create a new API key using Custom Access with exactly `Mail Send = Full`; transfer the one-time value directly to a mode-0600 server-side `.env.next` without displaying it in any captured surface. Generate a distinct 32+ byte correlation secret and keep the previous value empty. Record only key ID/fingerprint and UTC, never the value.

- [ ] **Step 2: Configure the signed Event Webhook while both flags remain false**

Verify provider-generated CNAME records, branded `invites.neryth.com` sender authentication, aligned From/return-path, and provider domain validation are all green before activation. Enable only the adapter-supported invitation events: provider toggles `processed`, `delivered`, `deferred`, `bounce`, `dropped`, and `spam_report`, which map to payload value `spamreport`. Store the base64 DER SPKI P-256 public key as current, with previous empty. With both application flags still false, prove only the fail-closed 404 response; signature verification is not exercised in disabled mode.

- [ ] **Step 3: Activate atomically**

Before activation, require invitation `PENDING = 0` and `PROCESSING = 0` with no exception. `QUARANTINED` rows may remain only when they are in a non-runnable state; any approved retry/send decision stays unapplied until signed preflight finishes. Prepare `.env.next`, run sanitized `docker compose --env-file .env.next -f docker-compose.prod.yml config --quiet` plus startup-config preflight without printing resolved secrets, preserve the disabled `.env` as an owner-only rollback copy, then atomically swap the file and restart only backend. pg-boss invitation drain lives in backend; the BullMQ worker must not receive provider secrets. Verify startup accepts the complete configuration. If restart/preflight fails before any invitation becomes eligible, atomically restore the disabled env and recreate backend, then prove both flags false and callback 404.

- [ ] **Step 4: Prove provider-signed reachability before creating invitations**

While no invitation is eligible to drain, use SendGrid's signed test-event facility. Because a synthetic event lacks Neryth's correlation Message-ID, acceptance is: the provider-signed request reaches the route, is **not** rejected as 401/signature failure, and returns the expected canonical 400 correlation rejection. Do not expect a synthetic 204/applied transition. Operators do not possess the provider private key, so mutated-body, stale timestamp, replay, mixed-stream, wrong-key, and six-event normalization stay in Task 3 exact-SHA local evidence. The first 204/applied correlated transition is proven only by Task 6's controlled invitation. Preserve only aggregate/hashed production evidence.

- [ ] **Step 5: Keep sender-disable and drain as a tested contingency**

This step is not executed on the successful go-live path before Task 6. The exact-SHA local/provider-disabled rehearsal must prove the contingency contract: normal rollback cannot use a one-sided application flag; an incident operator revokes/disables the invitation-only Mail Send key provider-side first while leaving the signed webhook available, keeps callbacks draining for the documented rolling 24-hour retry window, then sets both application flags false together and restarts backend. If activation fails before any invitation becomes eligible, restore both flags false atomically. Any verifier/key compromise creates an incident and follows the runbook emergency path. A live rollback drill that revokes the clean key requires a separately created replacement key, atomically paired reactivation, startup validation, and provider-signed callback preflight before Task 6.

### Task 6: Close the two user-reported flows on deployed production

**Files:**
- Verify: `tests/e2e/08-selected-facility-assets.spec.ts`
- Verify: `tests/e2e/09-personnel-invitation-delivery.spec.ts`; mailbox/provider observations remain controlled external evidence.
- Evidence only: `/private/tmp/neryth-release-evidence-${RELEASE_SHA}/production-acceptance/`; do not create a tracked report after freeze.

Before any production mutation, obtain action-time owner approval for an owner-controlled tenant/admin, the exact two facilities, three hashed mailbox identities, and the cleanup lifecycle. Record redacted pre-counts for **active users (`isActive=true AND deletedAt IS NULL`)**, total retained user rows, active invitations, outbox states, sessions, provider events, complaints, and bounces. Local guarded specs remain local evidence; they must not be pointed at production because their safety contract intentionally rejects non-loopback runtimes.

- [ ] **Step 1: Re-run the Assets terminology matrix**

Reconcile the immutable local terminology-matrix evidence for Maritime `Vessel -> System -> Equipment`, Manufacturing `Plant -> Production Line -> Machine`, and Default `Facility -> System -> Part` with the deployed SHA. On production, use the owner-approved tenant only; labels may change without a second facility selector/list appearing inside `<main>`.

- [ ] **Step 2: Run deployed Assets acceptance**

On a controlled two-facility tenant, prove normal reload, cache-bypass hard reload, A -> B immediate stale-content removal, and late-A response immunity. Preserve a redacted trace/request list and assert the deployed marker equals the reviewed SHA.

- [ ] **Step 3: Run the real personnel invitation path**

Create one controlled personnel invitation for each owner-approved team mailbox: Gmail, Microsoft, and custom domain. Record only UTC, hashed correlation evidence, provider state transitions, redacted authentication results, and Inbox/Spam/Junk placement. Refresh Access Management and prove each row shows the matching truthful state plus visible localized Spam/Junk guidance. No provider “sent” label, SMTP acceptance, or `processed` event counts as delivery/Inbox.

- [ ] **Step 4: Enforce release truth**

Acceptance requires SPF pass, DKIM pass, aligned DMARC pass, matching signed correlated provider events, no silent non-delivery, and truthful UI. Do not manufacture a real complaint or bounce. Instead prove the subscribed complaint/bounce events remain enabled, record redacted aggregate before/after counts with the expected zero delta for valid mailboxes, and verify the alert owner/threshold/runbook. Placement results are observations, not a promise that future messages never enter Spam/Junk.

- [ ] **Step 5: Clean controlled production evidence**

Deactivate/soft-delete all three test people through the exact tenant-admin lifecycle, revoke their sessions/tokens, and prove invitation `PENDING = 0`, `PROCESSING = 0`, `QUARANTINED` returns to its pre-Task-5 baseline with no test-identity row remaining, active-user and active-invitation counts return to baseline, and total retained user rows equal baseline `+3` as the expected soft-delete/audit-retention result. Preserve delivered/provider ledgers only as the product's redacted immutable audit history. Remove browser traces containing user content, temp secret files, and local session state; retain only hashed/aggregate release evidence.

### Task 7: Final production gate and handoff

- [ ] Re-run deployed exact-SHA smoke/evidence reconciliation. Fixer Control and the zero-tolerance tester already gate Task 3 before deploy; postdeploy they verify marker/health/migrations/tenant-facility-RBAC smoke/provider truth and reconcile external evidence, without running heavy production load.
- [ ] Verify tenant isolation, facility isolation, RBAC, feature gating, i18n, API/error contract, health, migrations, backup, rollback/forward-recovery readiness, and the exact hash/results of the **local** 100-user regression envelope. Do not call it production capacity or run 100-user load against production.
- [ ] Verify AI/RAG as four separate gates: (a) real-pgvector tenant+facility non-leak across Maritime, Manufacturing, and Default; (b) deterministic retrieval relevance corpus; (c) no-evidence/low-confidence abstention and source disclosure; (d) every predictive model's data-sufficiency response and sector-fixture scope. Do not mark predictive accuracy, real-world failure prediction, or general LLM factual correctness PASS without a separately versioned sector-specific held-out evaluation/backtest and predeclared metric/threshold.
- [ ] If that held-out evaluation is absent, release only the bounded assisted-retrieval/heuristic-estimate capability and record predictive-performance truth as UNKNOWN, not PASS.
- [ ] Record remaining non-code business risks separately: class acceptance, buyer/user adoption, offline maritime workflow, evidence-backed AI claims, target-segment willingness to pay, founder dependency, and support capacity. These are validation programs, not defects that can be honestly closed by adding product features.
- [ ] If a postdeploy Critical/Important finding appears, disable/revoke the invitation sender first as the runbook requires, keep signed callbacks draining where safe, and use the approved fail-forward release/recovery path; do not attempt an old-app rollback across the migration boundary.
- [ ] Mark the release complete only when every release-blocking functional/security gate is PASS and none is FAIL/BLOCKED/UNKNOWN. Explicitly out-of-scope predictive-performance and business-validation items may remain honestly UNKNOWN and must not be relabeled PASS.
