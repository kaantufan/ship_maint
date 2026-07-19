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

### Task 6C: Keep the Assets hierarchy inside the selected facility

**Files:**
- `frontend/src/pages/FleetDashboard.tsx`
- `frontend/src/pages/FleetDashboard.test.tsx`
- Verify: `backend/src/routes/facilities.ts`
- Verify: `frontend/src/config/sidebarRegistry.ts`

- [x] Treat the top-bar facility selector as the only portfolio-level facility switch on the Assets route; do not render a second list or selector containing the company's other facilities.
- [x] Fetch only `GET /api/facilities/:selectedFacilityId` and render that facility's `System -> Part` hierarchy. Do not call portfolio/fleet overview endpoints from the selected-facility Assets route.
- [x] Reject or filter contaminated response data whose facility/system/part scope does not match the captured selected facility, without changing the shared canonical facility-detail cache envelope.
- [x] Clear the previous facility's assets immediately when the top-bar selection changes; a late response, cached response, loading state, or failed request must never leave assets from the prior facility visible.
- [x] Preserve backend tenant and assignment enforcement on facility detail. Non-admin actors must not read another facility merely by changing the route identifier.
- [x] Verify the focused suites. Evidence on 2026-07-18: `frontend/src/pages/FleetDashboard.test.tsx` passed 11/11; backend `fleet.test.ts` + `facilities.test.ts` passed 111/111, covering contaminated A+B fixtures, selection races, mismatch rejection, empty/loading/error states, portfolio endpoint absence, facility context, tenant scope, and non-admin assignment enforcement.

### Task 6D: Close the user-reported cross-facility Assets regression in the release environment

**User-reported scope contract:** The top selector represents portfolio-level `Facility` rows and may show every facility assigned to the actor. The Assets body is not another facility portfolio: the user's “selected facility's smaller facilities” maps to the selected `Facility -> System -> Part` hierarchy in the current data model. Sector labels such as `Fleet`, `Plant`, `Production Line`, and `Equipment` may change the copy, but may not change this entity boundary or cause sibling facilities to appear in the page body. Do not introduce recursive/nested `Facility` rows to mask a scope bug.

**Files/runtime:**
- `frontend/src/pages/FleetDashboard.tsx`
- `frontend/src/pages/FleetDashboard.test.tsx`
- `backend/src/routes/facilities.ts`
- `tests/e2e/` selected-facility acceptance coverage
- Production verification report under `docs/reports/`

- [x] Create a deterministic two-facility fixture in the approved test tenant: Facility A and Facility B must each have uniquely named Systems and Parts so a cross-facility leak is unambiguous. Do not use or modify unrelated production customer rows. Completed in a guarded disposable local tenant; no production customer row was read or changed.
- [x] On `/assets`, select Facility A from the top facility selector and capture the browser network/DOM evidence. Acceptance: the selector may list the user's assigned facilities, but the Assets content area must render only Facility A's `System -> Part` hierarchy and must not request or render the company's portfolio/fleet overview as page content. Local Chromium acceptance passed with trace evidence.
- [ ] Verify sector terminology independently for Maritime (`Vessel -> System -> Equipment`), Manufacturing (`Plant -> Production Line -> Machine`), and Default (`Facility -> System -> Part`). Acceptance: switching terminology changes labels only; sibling top-level facilities never become children and no second portfolio selector/list appears inside Assets.
- [x] Switch A -> B while the A response is delayed. Acceptance: A's hierarchy disappears immediately; B's loading/error/empty state never retains A; a late or cached A response cannot overwrite B. Local Chromium acceptance passed against a held and then released real A detail response.
- [x] Prove the detail API is scoped at every level: root `Facility.companyId`, nested `System.companyId + facilityId`, and nested `Part.companyId + systemId`. Any missing or mismatched scope identifier must reject the entire payload; partial filtering/rendering is forbidden. Backend, frontend, migration, and browser contracts are green.
- [ ] Compare the running frontend asset/version marker and deployed SHA with the immutable release candidate. If local tests pass but the reported behavior remains, classify it explicitly as stale deployment, stale service-worker/cache, unexpected endpoint usage, or fixture/data contamination before changing source again.
- [ ] Add the observed failure path to Playwright and run it against the guarded local fixture and, after the approved immutable deploy, the controlled release tenant. Preserve a redacted trace/screenshot and exact request list; do not call the regression closed on unit tests alone.
- [ ] Keep this task open until the user's reported flow passes after a hard reload and a normal reload on the deployed build. The top selector remains the only place where all assigned facilities are visible; the Assets hierarchy below it is always selected-facility-local.

### Task 7: Validate email deliverability as far as current authority allows

**Files:**
- Existing packet: `docs/reports/2026-07-17-email-deliverability-external-validation-packet.md`
- Update or add evidence report under `docs/reports/` only if new findings exist.

- [x] Resolve public MX, SPF, documented DKIM selector candidates, and DMARC for the sending and organizational domains using read-only DNS queries. Do not guess selectors when neither configuration nor a received header identifies one.
- [x] Compare public records with application sender/envelope-from/provider expectations; do not infer alignment from record presence alone.
- [x] Inspect available non-secret email configuration and transport logs without printing credentials or message content.
- [x] Record the unavailable received `Authentication-Results`, placement, provider event, and complaint/bounce evidence as external gaps rather than code failures.
- [x] Define explicit go/no-go gates: SPF pass, DKIM pass, DMARC aligned pass, provider accepted/delivered event, Gmail placement sample, complaint-rate monitoring, and a truthful in-product warning.
- [x] Stop before DNS changes, provider setting changes, mailbox sends, or production deploy and request explicit authorization for each mutation.

### Task 7A: Diagnose the reported invitation-to-Spam case and harden delivery truth

**Files:**
- `backend/src/config/email.ts`
- `backend/src/workers/emailWorker.ts`
- `backend/src/services/tenantAccessInvitationDelivery.ts`
- `backend/src/services/emailDeliveryWebhookService.ts`
- `frontend/src/pages/AccessManagement.tsx`
- `docs/reports/2026-07-18-email-deliverability-readonly-evidence.md`

- [x] Separate submission truth from placement truth: `SMTP_ACCEPTED` means the sending server accepted the message; it must never be presented as inbox delivery. Provider-delivered also must not claim Inbox versus Spam/Junk placement.
- [x] Add persistent, localized Access Management warnings instructing administrators to check Spam/Junk and allowlist the sender, while explicitly stating that resend does not guarantee inbox placement.
- [x] Keep SMTP failures retry-safe, redact recipient/subject/raw provider identifiers from logs, and store canonical submission/delivery states for operator diagnosis.
- [x] Add authenticated, replay-safe provider event ingestion for delivered/deferred/bounced/dropped/complained states. Complaint suppression must be durable; only the actually complained delivery is labelled `COMPLAINED`, while unsent sibling jobs are cancelled as `DROPPED` without rewriting sent history.
- [x] Enforce one `user -> outbox` lock order across verification, deactivation, submission, and complaint callbacks; bound PostgreSQL recipient-lock waiting to 5 seconds, re-read token/expiry/user state after acquiring the lock, and prove concurrent verification + complaint, delayed complaint, migration backfill, and lock contention against real PostgreSQL.
- [x] Support bounded correlation-key rotation: mint only with `EMAIL_DELIVERY_CORRELATION_SECRET`, optionally verify old Message-ID tokens with a distinct `EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS`, and reject weak/reused keys at startup.
- [x] Verify production configuration and public DNS read-only. Current evidence: production uses matching Gmail SMTP auth/From identities, but the deployed image is older, provider callbacks are disabled, and no received message/header proves SPF, DKIM, DMARC alignment or Inbox placement.
- [ ] With explicit authorization, choose a Neryth-controlled branded sender and transactional provider, obtain the provider's exact DKIM selector and return-path requirements, then make only evidence-backed SPF/DKIM/DMARC/return-path changes.
- [ ] With explicit authorization, deploy an immutable green SHA, send a small placement matrix to team-controlled Gmail/Microsoft/custom-domain mailboxes, and collect redacted `Authentication-Results`, Return-Path, DKIM `d=`/`s=`, UTC placement, provider accepted/delivered events, bounce/complaint state, and rendered warning evidence.
- [ ] Register the approved sending domain in Google Postmaster Tools (or the selected provider's equivalent), assign an owner, define complaint/spam-rate alerts and rollback thresholds, and observe a clean evidence window before tightening DMARC.
- [ ] Define the provider's maximum delayed callback/complaint window and retain the previous correlation key for exactly that overlap during each rotation; verify old and new fixtures before removing the previous key.
- [ ] Before enabling complaint callbacks, define and implement an audited recipient re-consent workflow. It must record who obtained consent, when, through which approved channel, and why suppression was cleared; direct database edits and silent marker clearing are forbidden.
- [ ] Keep release status **NO-GO for inbox-placement claims** until SPF/DKIM/DMARC alignment, provider callbacks, controlled placement samples, and complaint monitoring are all evidenced. Spam placement can be reduced and monitored, never guaranteed to be zero.

### Task 7B: Close the user-reported missing invitation and Spam/Junk placement flow

**User-reported evidence contract:** Seeing the message in `support.neryth@gmail.com` Sent or a provider console's “sent/processed” view proves only that submission was accepted. It does not prove recipient-mail-system delivery and says nothing about Inbox versus Spam/Junk placement. The target is to reduce and monitor spam placement through authenticated branded sending and reputation controls; zero future Spam/Junk placement is not a technically honest acceptance criterion.

**Provider decision gate:** The committed release candidate currently implements a SendGrid-specific SMTP profile and signed Event Webhook contract. An authenticated Brevo console session is not interchangeable with that adapter. Before creating credentials, DNS records, or callbacks, record exactly one provider decision. The SendGrid path must reuse the reviewed adapter; choosing Brevo requires a separate provider adapter, authenticated webhook boundary, event normalization, replay/idempotency proof, configuration/runbook changes, and the same PostgreSQL concurrency/security gates. Never enable both invitation providers simultaneously during migration.

**Files/runtime:**
- `backend/src/config/email.ts`
- `backend/src/services/tenantAccessInvitationDelivery.ts`
- `backend/src/services/emailDeliveryWebhookService.ts`
- `frontend/src/pages/AccessManagement.tsx`
- `frontend/src/i18n/locales/{en,tr,de,es,fr,ja,ko,pt,ru,zh,ar}.json`
- Controlled mailbox/provider/DNS evidence under `docs/reports/`

- [ ] Reproduce one invitation to each team-controlled Gmail, Microsoft, and custom-domain mailbox. For each recipient record UTC submit time, redacted Message-ID/correlation hash, SMTP acceptance, provider processed/delivered/deferred/bounce/drop/complaint event, and Inbox versus Spam/Junk placement; never store the message body or full recipient address in the report.
- [ ] Reproduce the owner's exact personnel-registration path, not only a synthetic transport send. Acceptance: the personnel/account transaction creates one durable invitation intent; the worker records submission truth; the matching provider callback advances only that attempt; the Access Management row shows the same safe state and warning after refresh.
- [ ] Treat `SMTP_ACCEPTED` and provider `processed` only as submission evidence. UI and operator logs must not display “delivered” or imply Inbox placement until the provider emits the matching delivered event; even a delivered event must remain neutral about Inbox versus Spam/Junk.
- [ ] Keep a persistent localized warning next to invitation status and resend actions: the recipient should check Spam/Junk and allowlist the approved sender; resending may create another message and does not guarantee Inbox placement. The warning must be visible without opening a hidden diagnostic panel and pass all 11-locale parity/semantic checks.
- [ ] Move production sending to the approved Neryth-controlled branded sender/provider, then publish only the provider-generated SPF/DKIM/return-path records and an aligned DMARC policy. Verify redacted received headers show SPF pass, DKIM pass, and aligned DMARC pass before claiming authentication is fixed.
- [ ] Enable signed, replay-safe provider callbacks and aggregate monitoring for delivered, deferred, bounced, dropped, and spam-complaint events. Ambiguous SMTP submissions must remain quarantined until provider evidence or an audited ADMIN retry/cancel decision resolves them; automatic resend is forbidden.
- [ ] Define alert and rollback thresholds for provider rejection, bounce, complaint, and Spam/Junk placement before the first production campaign. Register the sending domain with Google Postmaster Tools when volume makes its data available; lack of Postmaster data is not evidence of good placement.
- [ ] Add a release smoke assertion for the visible warning beside the personnel invitation state: “Spam/Junk klasörünü kontrol edin ve göndereni güvenilir olarak işaretleyin”; keep the wording localized and neutral, and never tell the administrator that allowlisting or resending guarantees Inbox delivery.
- [ ] Repeat the controlled placement matrix after DNS propagation and the immutable deploy. Release acceptance is authenticated mail, matching provider events, no silent non-delivery, truthful in-product status/warning, and documented placement results. It is not a promise that every future mailbox will avoid Spam/Junk.
- [ ] Keep this task open while the production origin is unreachable or the provider account/domain/DNS/callback configuration is incomplete; a provider “sent” screen by itself does not close the incident.

### Task 7C: Close the provider-isolation decision and continue with SendGrid

**Read-only evidence:** The authenticated Brevo account is an existing Piscary account with an active unrelated `supabase-auth` SMTP key, no Neryth domain, no Neryth API key, disabled 2FA and disabled API/SMTP IP restrictions. Brevo's official transactional webhook API is account-wide; its `domain` field applies only to inbound webhooks and cannot isolate Neryth outbound events from Piscary. Connecting this account would route another product's transactional event/PII stream to Neryth.

- [x] Reject the shared Brevo account for Neryth production. Do not reuse its SMTP key, rename/repurpose the account, attach an account-wide webhook or make DNS/provider mutations there.
- [x] Stop the proposed Brevo adapter before any source/config/Compose implementation. Evidence: the worktree contained only this plan edit when the implementer was interrupted; no Brevo source, credential, DNS or provider state was created.
- [x] Retain the already implemented and independently reviewed SendGrid SMTP + ECDSA-signed Event Webhook adapter as the release provider. Keep both SendGrid enable flags false until a dedicated account/domain/credential/callback set is ready.
- [ ] Create a new Neryth-only SendGrid account or isolated invitation Subuser, enable MFA, authenticate the approved Neryth sending subdomain, create least-privilege invitation SMTP credentials, and configure the signed non-mixed Event Webhook exactly as `docs/runbooks/sendgrid-invitation-provider.md` specifies.
- [ ] Store one-time secrets directly in the approved production secret store, never chat/browser snapshots/reports/shell history. Run credential-gated SMTP + signed callback smoke tests with sending disabled before the immutable deploy.
- [ ] Continue Task 7B's DNS, controlled mailbox placement, complaint monitoring and truthful-warning acceptance matrix. Brevo may be reconsidered only with a dedicated Neryth account/sub-account and a separately reviewed provider adapter; that future option is not part of this release.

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

### Task 8A: Close the final working-tree runtime evidence

**Files:**
- `backend/src/index.ts`
- `backend/src/routes/godDashboard.authorization.test.ts`
- Evidence: `.superpowers/sdd/progress.md`

- [x] Add a mounted Express-router regression through the real `/api/v1/admin/god` route proving `SUPER_ADMIN`, `PLATFORM_SUPPORT`, and a missing admin principal receive a nested-contract 403, while `PLATFORM_ADMIN` reaches the dashboard handler; focused result 4/4.
- [x] Run the security verifier against a production-like loopback backend and fresh PostgreSQL 16/pgvector database with all 36 migrations. The first run found `/config.json` and `/deploy.sh` returning SPA HTML with status 200; add both path classes to the production deny boundary and rerun to 59/59.
- [x] Keep the generated security JSON outside the repository and remove the owned backend/container. Verify loopback ports 3301 and 56543 are released.
- [x] Re-run backend coverage/full tests, frontend coverage/build/lint, strict i18n parity/leak, raw-SQL/upsert, build/lint, coverage-governance unit tests, and `git diff --check`. Current working-tree measurements: backend lines 70.79%, functions 75.63%, branches 80.51%; frontend lines 52.41%, functions 54.20%, branches 77.24%. These are ratcheted baselines with a long-term 80% target; the release blocker is the immutable changed-line policy, not the current global percentage alone.
- [ ] Approval for the protected `docker-compose.prod.yml` forwarding was received on 2026-07-19. Create an immutable commit and run `scripts/check-coverage.cjs` with exact base/head SHAs plus the complete release gate; do not treat working-tree percentages as immutable patch-policy evidence.

### Task 9: Post-release asset and mail durability hardening

**Files (planned; do not mutate production without a separate approved implementation):**
- `backend/prisma/schema.prisma`
- A new forward-only migration after `20260718132000_email_complaint_suppression`
- `backend/src/routes/facilities.ts`
- `backend/src/services/tenantAccessInvitationDelivery.ts`
- Provider adapter/reconciliation tests selected after provider approval

- [x] Audit the repository schema/migration history for `System(companyId, facilityId)` and `Part(companyId, systemId)` gaps. The code-level gap is confirmed; the separately authorized production row audit remains pending and must produce exact row counts/remediation choices without automatic delete or relink.
- [x] Add the minimum composite uniqueness required by PostgreSQL, then enforce tenant-composite foreign keys so a System cannot point to another company's Facility and a Part cannot point to another company's System. Fresh, dirty-upgrade, rejection, validation, cascade, rollback-safety, and idempotency scenarios passed against disposable PostgreSQL 16/pgvector; exact-target production audit/deploy approval remains pending.
- [x] Include `companyId`, `facilityId`, and `systemId` in the facility-detail projection needed for full fail-closed response validation. Contaminated/missing legacy fixtures prove one invalid child rejects the entire Assets payload before any partial hierarchy is rendered.
- [ ] Decide whether `/fleet` remains a compatibility alias or migrates to `/assets`/`/systems`. Preserve old deep links and telemetry during any rename; do not silently break navigation or API clients.
- [ ] Obtain written provider evidence for idempotency or Message-ID dedup semantics. SMTP acceptance followed by a failed database commit is an at-least-once boundary; do not claim exactly-once delivery without provider support and a replay test.
- [ ] If provider dedup is unavailable, add a reconciliation job keyed by the deterministic internal correlation token/Message-ID, quarantine ambiguous submissions, and require an operator/provider-status decision before resubmission. Acceptance: a simulated SMTP-accepted/DB-commit-failed run cannot silently send a duplicate.
- [ ] Raise global coverage through separately reviewed test waves toward the configured 80% long-term target without lowering baselines, adding exclusions, or confusing global debt with the mandatory 80% changed-line patch policy. Every release must still pass the immutable exact-SHA ratchet.

### Task 9C: Remove residual direct/BullMQ email ambiguity and unsafe feedback rendering

**Files:**
- `backend/src/workers/index.ts`
- `backend/src/workers/emailWorker.ts`
- `backend/src/queues/index.ts`
- `backend/src/services/emailService.ts`
- `backend/src/routes/auth.ts`
- `backend/src/routes/personnel.ts`
- `backend/src/services/tenantAccessService.ts`
- `backend/src/routes/feedback.ts`
- Durable outbox services/tests selected from the existing invitation and notification-outbox patterns

- [ ] Retire the dormant standalone BullMQ email submission path: repository call-graph evidence currently shows no production caller of `scheduleEmail`, while `initializeWorkers()` still starts the consumer. Stop registering the email worker and make new queue submissions impossible at compile time. Do not purge Redis or delete queued production jobs automatically; inventory the exact queue read-only after origin recovery and require an operator decision for each non-zero pending/active/delayed count.
- [ ] Prove document, prediction, and PDF workers still start and shut down normally after email-worker retirement. Add a regression test that `initializeWorkers()` never constructs or runs `EMAIL_NOTIFICATION`, and a static call-graph contract that no production source imports `scheduleEmail`.
- [ ] Move active password-reset and new-device/device-deletion security mail onto a durable outbox state machine with deterministic correlation, pre-submit `SUBMITTING`, ambiguous `SUBMISSION_UNKNOWN` quarantine, bounded provider reconciliation, and no automatic resend after an unknown result. Token/security state changes and outbox creation must commit atomically where the domain flow requires the mail to exist.
- [ ] Define truthful user behavior for critical mail failures: password-reset endpoints keep anti-enumeration responses but record an operator-visible delivery state; personnel/admin reset flows expose only authorized, non-PII diagnostic state; security-alert failure never rolls back the security action and is auditable without logging address, token, subject or body.
- [ ] Remove or migrate dead direct-email helpers only after a production-source reference scan proves they have no caller. Do not preserve unused SMTP paths merely because they compile, and do not delete a path that is reached by scheduler/plugin/runtime registration invisible to a simple import count.
- [ ] Escape every user-controlled field in feedback-notification HTML (`admin.name`, submitter name, type fallback, title, description and URLs) or render through the registered escaping template system. Add hostile fixtures containing tags, attribute breakers, CR/LF and protocol payloads; the delivered HTML/text must contain inert text and an allowlisted HTTPS application URL.
- [ ] Acceptance: simulated SMTP accepted + process crash cannot cause a BullMQ replay; unknown outcomes for every active critical mail become quarantined rather than retried; known pre-accept rejection follows the bounded retry policy; focused concurrency tests, full backend suite, build/lint, raw-SQL/upsert, secret/PII log scan and disposable PostgreSQL rehearsal pass.

## Completion criteria

This plan is complete only when Compose and Playwright are callable, the disposable database is migrated and exercised by all three opt-in PostgreSQL suites, standard E2E 01-06 runs against the guarded local fixture, the API-contract result is truthful, full gates are green, disposable resources are cleaned, the selected-facility Assets flow passes Task 6D against the immutable deployed build, and the invitation flow passes Task 7B's authentication/provider-event/truthful-warning gates. Any remaining mailbox-placement uncertainty must be tied to a specific unavailable external artifact or observation window—not described vaguely as “spam cannot be guaranteed” and not hidden behind a provider “sent” label.
