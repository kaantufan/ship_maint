# Local Runtime and External Deliverability Validation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Remove the known local verification gaps on `codex/v8-known-gaps-implementation` without touching the user's dirty `v8.0` checkout or mutating production, then produce evidence-backed boundaries for the remaining external email-deliverability work.

**Architecture:** All runtime validation uses a disposable PostgreSQL 16 + pgvector container bound only to `127.0.0.1:5433`, an isolated Redis container, the guarded audit fixture, and local backend/frontend processes. Repository source changes are allowed only when a failing check proves a defect; external DNS, provider, mailbox, and production changes remain explicit stop points requiring separate authorization.

**Tech Stack:** Homebrew, Docker CLI + Colima, Docker Compose v2 plugin, PostgreSQL 16 + pgvector, Redis 7, Prisma 5, Vitest 3, Playwright 1.60, React/Vite, Express.

---

## Safety baseline

- Original checkout: `/Users/kaantufan/Desktop/neryth`, branch `v8.0`, expected HEAD `96562d8227da5f78b94edb8a4a9b5edc5ef86b40`, 91 user-owned status entries.
- Execution checkout: `/Users/kaantufan/Desktop/neryth-v8-known-gaps`, branch `codex/v8-known-gaps-implementation`.
- Never run fixture, migration, cleanup, or browser commands against a URL not explicitly constructed for `127.0.0.1:5433/neryth_validation`.
- Never edit protected infrastructure files, the Prisma baseline, `god-dashboard/`, or the original dirty checkout.
- DNS/provider/mailbox and production mutations are not part of this execution. Stop and ask before any such mutation.

### Task 1: Lock the baseline and install root dependencies

**Files:**
- Verify only: `package.json`, `package-lock.json`
- Evidence: `.superpowers/sdd/progress.md`

- [ ] Record both worktrees' HEAD, branch, status count, and original-checkout status hash.
- [ ] Run `npm ci` at the isolated worktree root.
- [ ] Run `npm ls @playwright/test @eslint/js eslint --depth=0`.
- [ ] Run `npm run lint`; expected result is zero warnings/errors, or a reproducible source/config failure to fix in a dedicated task.
- [ ] Re-check that the original checkout HEAD and status hash are unchanged.

### Task 1A: Repair root lint gate

**Files:**
- `scripts/eslint.config.cjs`
- `scripts/landing/preview.test.mjs`
- `scripts/landing/v61-adapter.test.mjs`

- [ ] Capture the current RED evidence by running `npm run lint`; preserve the two `no-undef` findings for `fetch` in `preview.test.mjs` and the `no-unused-vars` finding for `result` in `v61-adapter.test.mjs`.
- [ ] Make the minimal root ESLint configuration change so Node 22's `fetch` global is explicitly readonly for the applicable landing `.mjs` files; acceptance: both `fetch` references lint cleanly without disabling `no-undef` or weakening unrelated rules.
- [ ] Remove or meaningfully consume the unused `result` assignment in `v61-adapter.test.mjs`; acceptance: the test's existing output assertions remain intact and `no-unused-vars` is clean without a suppression comment.
- [ ] Run focused ESLint for the three files, then run `npm run lint`; acceptance: both commands exit 0 with zero warnings/errors.
- [ ] If source/config files changed, commit only the Task 1A fix with a conventional commit message (for example, `fix(tooling): restore root lint gate`).

### Task 2: Install and verify Docker Compose and Playwright Chromium

**Files:**
- User-local Docker config only if required: `~/.docker/config.json`
- No repository source changes expected.

- [ ] Preserve the existing Docker config before editing it.
- [ ] Run `brew install docker-compose`.
- [ ] If Docker cannot discover the Homebrew plugin, merge `/opt/homebrew/lib/docker/cli-plugins` into `cliPluginsExtraDirs` without removing existing keys.
- [ ] Run `docker compose version`; expected result is Compose v2/v5 plugin discovery through the existing Colima context.
- [ ] Run `npx playwright install chromium` from the isolated root.
- [ ] Run `npx playwright --version` and `npx playwright install --list`; expected result includes the package-lock-selected Playwright version and its Chromium binary.
- [ ] Run a one-line Chromium launch/close smoke through the installed Playwright package.

### Task 3: Prove Compose configuration and create a disposable data plane

**Files:**
- Verify only: `docker-compose.yml`, `backend/prisma/schema.prisma`, `backend/prisma/migrations/**`
- Temporary runtime objects: `neryth-validation-postgres`, `neryth-validation-redis`

- [ ] Run `docker compose -f docker-compose.yml config --quiet` with non-secret local placeholders; expected result is exit 0.
- [ ] Pull `pgvector/pgvector:0.8.2-pg16-bookworm` and `redis:7-alpine`.
- [ ] Start PostgreSQL with a generated run-local password, database `neryth_validation`, and port mapping `127.0.0.1:5433:5432`.
- [ ] Start Redis with port mapping `127.0.0.1:6379:6379` if the port is free; if a pre-existing listener owns 6379, leave it untouched and use the first free loopback fallback beginning at `127.0.0.1:6380:6379`, then record the selected port in the runtime handoff.
- [ ] Wait for `pg_isready`, then assert `current_database() = 'neryth_validation'`, server major version 16, and `vector` extension availability.
- [ ] Export `DATABASE_URL` and `DIRECT_URL` using only the disposable local URL and run `npx prisma migrate deploy` in `backend/`.
- [ ] Query `_prisma_migrations` for failed migrations; expected result is zero.

### Task 4: Run every locally eligible PostgreSQL integration contract

**Files:**
- Verify: `backend/src/services/tenantAccessInvitationMigration.test.ts`
- Verify: `backend/src/services/emailDeliveryWebhook.integration.test.ts`
- Verify: `backend/src/__tests__/workOrderMaterialCommandGuardMigrationContract.test.ts`

- [ ] Run the tenant invitation test with `NERYTH_TASK4_INTEGRATION_DATABASE_URL` set to the disposable URL; expected opt-in block: 6 passing PostgreSQL tests.
- [ ] Run the email delivery webhook test with `NERYTH_TASK5_INTEGRATION_DATABASE_URL` set; expected opt-in block: 6 passing PostgreSQL tests.
- [ ] Run the CP3 migration contract with `NERYTH_CP3_INTEGRATION_DATABASE_URL` set; expected PostgreSQL metadata block: 1 passing opt-in test plus its static contract tests.
- [ ] Query for leftover test-owned invitation/delivery rows; expected result is zero where the tests promise cleanup.
- [ ] Classify remaining skips: beta-lock registration and production smoke remain intentionally non-local; do not falsify coverage by enabling them.

### Task 4A: Repair real-PostgreSQL integration failures

**Files:**
- `backend/src/services/tenantAccessInvitationMigration.test.ts`
- `backend/src/services/emailDeliveryWebhook.integration.test.ts`
- Production service/migration files only if the minimized repro proves the defect is not test-fixture-only.

- [ ] Reproduce both failures independently against the guarded disposable URL and record exact commands: invitation concurrency must show 0 fulfilled / 2 rejected; webhook setup must show Prisma `P2010` / PostgreSQL `42804`.
- [ ] Make invitation rejection details observable in the regression assertion without logging database credentials or weakening the one-active-intent invariant; minimize to a single producer to distinguish fixture failure from concurrency failure.
- [ ] Rank and falsify the transaction/retry, fixture completeness, and tenant-scope hypotheses using one-variable probes; remove temporary instrumentation before commit.
- [ ] Correct the webhook fixture with the exact PostgreSQL enum cast required by the migrated schema; do not cast production payloads or weaken the enum column.
- [ ] Apply the smallest proven invitation fix at the correct seam. A test-only fix is allowed only when the production service contract is already correct and the disposable fixture/assertion is what diverged.
- [ ] Re-run both focused suites with their opt-in URLs; acceptance: invitation PostgreSQL block 6/6 and webhook PostgreSQL block 6/6, zero failures/skips in the enabled blocks.
- [ ] Re-run related non-integration unit tests and test-owned leftover counts; expected result is green and zero.
- [ ] Commit only the proven regression fix: `fix(testing): repair PostgreSQL integration contracts` (or a production-scoped conventional message if service code changes).

### Task 5: Diagnose and repair the API contract gate

**Files:**
- Test: `scripts/check-api-contract.test.cjs` if present, otherwise create it.
- Implementation: `scripts/check-api-contract.cjs`
- Route evidence: `backend/src/routes/fleet.ts`, `backend/src/routes/qr.ts`, `backend/src/routes/index.ts`

- [ ] Run `npm run check:api-contract` and capture the exact seven reported paths.
- [ ] Add focused regression fixtures/tests proving mounted routes with middleware arrays or multiline registration are collected correctly.
- [ ] Confirm the new regression test fails before changing the scanner.
- [ ] Make the smallest parser/normalization change that recognizes the real route contracts without allowing literal client segments to match arbitrary server params.
- [ ] Run the focused test and `npm run check:api-contract`; expected result is green with all real calls matched and shadow detection preserved.
- [ ] Commit only if repository source changed: `fix(tooling): recognize mounted API route contracts`.

### Task 6: Create the guarded browser fixture and run standard E2E 01-06

**Files:**
- Verify: `backend/prisma/user-testing-fixture.ts`
- Verify: `tests/e2e/fixtures.ts`, `tests/e2e/01-login.spec.ts` through `06-quick-action-deep-links.spec.ts`
- Evidence: `playwright-report/`, `test-results/`

- [ ] Generate a unique company ID, email suffix, 24+ character nonce, and 16+ character password for this run.
- [ ] Run the fixture fingerprint command against the disposable URL and pass that exact fingerprint into fixture creation with `NODE_ENV=development` and `ALLOW_AUDIT_FIXTURE=NERYTH_DISPOSABLE_AUDIT`.
- [ ] Start the backend manually on 3001 with the disposable PostgreSQL/Redis URLs, development-only secrets, and no real email provider credentials.
- [ ] Start the frontend manually on 5173; verify `/login` and `/api/health` before browser tests.
- [ ] Run Playwright specs 01-06 with the generated admin credentials; expected result is all standard tests passing, with no production URL or account involved.
- [ ] On failure, preserve trace/screenshot, identify the root cause, write a failing regression test where appropriate, implement the smallest safe fix, and rerun the affected spec before the full 01-06 set.
- [ ] Run guarded fixture cleanup and verify the disposable company no longer exists.
- [ ] Stop only the processes started by this task.

### Task 6B: Reproduce and preserve the pre-fix browser failure artifacts

**Files/runtime:**
- Detached worktree at pre-Task-6 commit `fc2a825ba3458746ace5a3ec6132c9020de606ab`
- Ignored, permission-restricted artifact directory under `.superpowers/sdd/task6-red-artifacts-*`
- No current-branch source changes expected.

- [ ] Create a detached temporary worktree at the exact pre-fix commit without touching the original dirty checkout or current execution worktree.
- [ ] Reuse only dependency binaries compatible with the same lockfile, or install dependencies inside the detached worktree; do not edit either committed lockfile.
- [ ] Create a fresh guarded disposable audit fixture after exact DB fingerprint validation and start only detached-worktree backend/frontend processes with local-only credentials and no real providers.
- [ ] Run the old SLA, facility-isolation, and quick-action specs with `--trace=on`, `screenshot=only-on-failure`, one worker, and a unique output directory that cannot be overwritten by later runs.
- [ ] Acceptance: preserve binary traces/screenshots for every reproduced old failure, record file names, modes, SHA-256 hashes, and redacted failure summaries; the artifact directory must be ignored and mode `0700` because traces may contain disposable auth state.
- [ ] Do not change the old source merely to force failures; reproduced failures must arise from the exact pre-fix commit's own fixture/spec/product contracts.
- [ ] Guarded-clean the fixture, verify its company count is zero, stop only owned processes, remove the detached worktree, and prove ports 3001/5173 are free.

### Task 7: Validate email deliverability as far as current authority allows

**Files:**
- Existing packet: `docs/reports/2026-07-17-email-deliverability-external-validation-packet.md`
- Update or add evidence report under `docs/reports/` only if new findings exist.

- [ ] Resolve public MX, SPF, DKIM selector candidates documented by the application/provider configuration, and DMARC for the sending domain using read-only DNS queries.
- [ ] Compare public records with application sender/envelope-from/provider expectations; do not infer alignment from record presence alone.
- [ ] Inspect available non-secret email configuration and transport logs without printing credentials or message content.
- [ ] If a connected mailbox/provider surface is already authorized, collect redacted `Authentication-Results`, spam placement, provider message ID, and complaint/bounce evidence. Otherwise record this as an external evidence gap rather than a code failure.
- [ ] Define explicit go/no-go gates: SPF pass, DKIM pass, DMARC aligned pass, provider accepted/delivered event, Gmail placement sample, complaint rate monitoring, and a truthful in-product warning.
- [ ] Stop before DNS changes, provider setting changes, mailbox sends, or production deploy and request explicit authorization if those actions are needed.

### Task 8: Full quality gate, cleanup, and independent review

**Files:**
- Evidence: `.superpowers/sdd/progress.md`
- Review any source files changed during Tasks 5-7.

- [x] Run backend typecheck, build, lint, full Vitest, raw-SQL scope, upsert scope, and security self-check.
- [x] Run frontend build, lint, full Vitest, strict i18n parity, i18n leak, and API contract checks.
- [x] Run `docker compose -f docker-compose.yml config --quiet` again.
- [x] Re-run standard Playwright 01-06 after all fixes.
- [x] Remove disposable containers/volumes and verify ports 5433, 6379, 3001, and 5173 are released unless they were occupied before this plan.
- [ ] Confirm original dirty checkout HEAD/status hash remain unchanged. **FAILED — external drift:** Task 1 recorded 91 entries / `ae9d6b...`; Task 8 observed 97 / `d9771f...` both before and after. Branch/HEAD stayed exact and this worker made no writes to the original checkout, but historical continuity needs user review or acknowledgement.
- [x] Review the isolated diff for tenant/facility isolation, RBAC, error contract, i18n, secret leakage, and accidental generated artifacts.
- [x] Record exact pass/fail/skip counts, installed tool versions, residual external limitations, and the authorization needed for each remaining action.
- [x] Commit documentation/evidence changes separately if any: `docs(validation): close local runtime verification`.

## Completion criteria

This plan is complete only when Compose and Playwright are callable, the disposable database is migrated and exercised by all three opt-in PostgreSQL suites, standard E2E 01-06 runs against the guarded local fixture, the API-contract result is truthful, full gates are green, disposable resources are cleaned, and any remaining email-deliverability uncertainty is tied to a specific unavailable external artifact or authorization—not described vaguely as “spam cannot be guaranteed.”
