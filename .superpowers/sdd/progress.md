# CP2–CP4 maintenance implementation progress

Base branch: `codex/maintenance-inventory-procurement-audit-plan` at `be108fa`.
Execution branch: `codex/maintenance-cp2-cp4`.

## Checkpoints

- [x] CP2 component visibility and inventory foundation (bounded implementation green; BOM application is explicit and idempotently guarded)
- [x] CP3 work-order material ledger and procurement workflow (Decimal/CAS/idempotency + disposable worker/material rehearsals green)
- [x] CP4 tenant access, SLA disclosure, capability/offline isolation (focused reviews and hostile browser green)
- [ ] Final production/security release gate (local code/coverage/i18n/tenant-scope/API/ops gates pass; disposable PostgreSQL BOM-trigger migration rehearsal passes; live HTTP security probe still needs the approved Postgres tunnel/API fixture; production deploy/migration intentionally not run)

## Review rule

Every checkpoint must have focused tests, an independent spec/quality review, and zero unresolved P0/P1/P2 findings before it is marked complete. Production deployment and real-data migration remain outside this implementation branch.

## Closure evidence index (2026-07-15)

- CP2 P1/P2 fix wave: `docs/superpowers/sdd/task-cp2-p1-fix-wave-report.md`
- CP3 work-order ledger rehearsal: `docs/superpowers/sdd/task-cp3-work-order-material-rehearsal-report.md`
- CP3 procurement worker rehearsal: `.superpowers/sdd/task-cp3-worker-rehearsal-report.md`
- CP4 SLA review: `.superpowers/sdd/task-cp4-sla-final-review-report.md`
- CP4 offline/embedding review: `.superpowers/sdd/task-cp4-offline-embedding-final-review-report.md`
- CP4-F browser/axe review: `.superpowers/sdd/task-browser-fixture-final-report.md`
- Branch aggregate: `.superpowers/sdd/task-cp2-cp4-final-review-report.md`

The only intentionally non-automatic behavior is BOM consumption: the ledger
is explicit at work-order material use, and the maintenance detail now has an
explicit, one-time guarded “Apply BOM” action that routes through the same
command/audit contract. The Apply BOM marker is accepted by a forward-only
PostgreSQL trigger patch, and the material detail projects persisted BOM state
after reload. Procurement and work-order mutations lock and revalidate live
authorization rows inside their transactions. The remaining release gate is
the externally blocked live HTTP security probe and the separately authorized
production boundary.

# V8 known product gaps implementation

- **Base:** `96562d8227da5f78b94edb8a4a9b5edc5ef86b40`
- **Execution branch:** `codex/v8-known-gaps-implementation`
- **Plan:** `docs/superpowers/plans/2026-07-17-v8-known-gaps-implementation-plan.md`

## Checkpoints

- [x] Task 1: fleet endpoints selected-facility scope — commits `87e0f1a` + `f852eb3`; focused 112/112, full backend 3049 passed, lint/typecheck/raw-SQL/upsert green; independent R2 spec/security and quality review APPROVED
- [x] Task 2: facility-local Assets UI — commits `cf0b874` + `d3a57c5`; focused 22/22 and full frontend 2230/2230 passed, lint/build/i18n parity/leak green; independent R2 spec/security and quality review APPROVED
- [x] Task 3: typed/truthful email transport — commits `cd8a8a6` + `fdb401e` + `842f24d`; focused 393/393 and full backend 3119 active tests passed, lint/typecheck/raw-SQL/upsert/static production-Compose contract green; independent R3 spec/security and quality review APPROVED
- [x] Task 4: durable invitation lifecycle — commits `1349afb` + `d790e0e` + `96d9b6d`; focused 238/238 active tests and full backend 3164 active tests passed, lint/typecheck/build/raw-SQL/upsert/diff green; 6 PostgreSQL rollback tests are opt-in and honestly skipped because no integration DB URL was provided; independent R3 spec/security and quality review APPROVED
- [x] Task 5: secure provider-event ingestion — commits `2d81ddf` + `781db7d` + `56aa65b`; focused 122/122 active tests and full backend 3228 active tests passed, 6 opt-in PostgreSQL tests honestly skipped without an integration URL; db:generate/validate/build/lint/raw-SQL/upsert/diff green; independent R3 spec/security and quality review APPROVED
- [x] Task 6: Access Management invitation truth UX — commits `8db682e` + `1c94da0` + `86a8ac5` + `4c93272`; focused frontend 81/81, focused backend 78/78, full frontend 2288/2288, lint/build/i18n parity (11 x 2705)/leak/diff green; independent R3 spec/security/UX review APPROVED with zero Critical/Important findings
- [x] Task 7: integration and whole-branch proof — commits `49e3890` + `476aef7` + `5b1fea7` + `40cb0e9`; full backend 3257 passed/49 environment-gated skipped, full frontend 2291/2291 passed, both lint/build gates and Prisma validation/generation, raw-SQL/upsert, i18n parity (11 x 2705)/leak, ops-security, diff/baseline/original-worktree checks green; independent whole-branch R3 APPROVED with zero Critical/Important/Minor findings

External DNS, provider, mailbox, seed mail, migration deploy and production
actions remain unauthorized and are not part of the local implementation phase.

### Task 1 review evidence

- Implementer report: `/tmp/neryth-v8-known-gaps-task-1-report.md`
- Initial review: `/tmp/neryth-v8-known-gaps-task-1-review.md` (one Important mounted-chain finding)
- Corrected review: `/tmp/neryth-v8-known-gaps-task-1-review-r2.md` (APPROVED; no remaining findings)

### Task 2 review evidence

- Implementer report: `/tmp/neryth-v8-known-gaps-task-2-report.md`
- Initial review: `/tmp/neryth-v8-known-gaps-task-2-review.md` (one Important shared-cache finding and two Minor test gaps)
- Corrected review: `/tmp/neryth-v8-known-gaps-task-2-review-r2.md` (APPROVED; no remaining findings)

### Task 3 review evidence

- Initial implementer report: `/tmp/neryth-v8-known-gaps-task-3-report.md`
- Initial review: `/tmp/neryth-v8-known-gaps-task-3-review.md` (four Important and two Minor findings)
- First fix report: `/tmp/neryth-v8-known-gaps-task-3-fix-report.md`
- R2 review: `/tmp/neryth-v8-known-gaps-task-3-review-r2.md` (one production-wiring Important and one invalid-recipient Minor finding)
- Final fix report: `/tmp/neryth-v8-known-gaps-task-3-fix-r3-report.md`
- Final review: `/tmp/neryth-v8-known-gaps-task-3-review-r3.md` (APPROVED; no remaining findings)

### Task 4 review evidence

- Initial implementer report: `/tmp/neryth-v8-known-gaps-task-4-report.md`
- Initial review: `/tmp/neryth-v8-known-gaps-task-4-review.md` (eight Important and two Minor findings)
- First fix report: `/tmp/neryth-v8-known-gaps-task-4-fix-report.md`
- R2 review: `/tmp/neryth-v8-known-gaps-task-4-review-r2.md` (two Important and one Minor finding)
- Final fix report: `/tmp/neryth-v8-known-gaps-task-4-fix-r3-report.md`
- Final review: `/tmp/neryth-v8-known-gaps-task-4-review-r3.md` (APPROVED; no remaining findings)

### Task 5 review evidence

- Architecture/security review: `/tmp/neryth-v8-known-gaps-task-5-architecture-review.md`
- Initial implementer report: `/tmp/neryth-v8-known-gaps-task-5-report.md`
- Initial review: `/tmp/neryth-v8-known-gaps-task-5-review.md` (six Important and two Minor findings)
- First fix report: `/tmp/neryth-v8-known-gaps-task-5-fix-report.md`
- R2 review: `/tmp/neryth-v8-known-gaps-task-5-review-r2.md` (two Important findings)
- Final fix report: `/tmp/neryth-v8-known-gaps-task-5-fix-r2-report.md`
- Final review: `/tmp/neryth-v8-known-gaps-task-5-review-r3.md` (APPROVED; no remaining findings)

### Task 6 review evidence

- UX architecture review: `/tmp/neryth-v8-known-gaps-task-6-ux-review.md`
- Backend DTO/policy report: `/tmp/neryth-v8-known-gaps-task-6-backend-dto-report.md`
- Initial frontend implementer report: `/tmp/neryth-v8-known-gaps-task-6-report.md`
- Initial independent review: `/tmp/neryth-v8-known-gaps-task-6-review.md` (five Important and three Minor findings)
- R1 fix report: `/tmp/neryth-v8-known-gaps-task-6-fix-report.md`
- R2 review: `/tmp/neryth-v8-known-gaps-task-6-review-r2.md` (one Important and one Minor finding)
- Final fix report: `/tmp/neryth-v8-known-gaps-task-6-fix-r3-report.md`
- Final review: `/tmp/neryth-v8-known-gaps-task-6-review-r3.md` (APPROVED; zero Critical/Important and one non-blocking Minor presentation note carried into Task 7)

### Task 7 review evidence

- Initial whole-branch review: `/tmp/neryth-v8-known-gaps-task-7-whole-branch-review.md` (two Important and two Minor findings)
- Backend action-bypass fix: `/tmp/neryth-v8-known-gaps-task-7-backend-fix-report.md`
- Frontend truth cleanup: `/tmp/neryth-v8-known-gaps-task-7-frontend-fix-report.md`
- R2 whole-branch review: `/tmp/neryth-v8-known-gaps-task-7-whole-branch-review-r2.md` (one compound lifecycle Important finding)
- Backend complaint-history fix: `/tmp/neryth-v8-known-gaps-task-7-backend-fix-r2-report.md`
- Final whole-branch review: `/tmp/neryth-v8-known-gaps-task-7-whole-branch-review-r3.md` (APPROVED; zero Critical/Important/Minor findings)
- External validation packet: `docs/reports/2026-07-17-email-deliverability-external-validation-packet.md`

Targeted Playwright was not run: no disposable local app fixture was active,
the root Playwright configuration has no `webServer`, and starting the full app
would require the separately authorized integration database/runtime boundary.
No production credentials or live endpoints were used as a fallback.

# Local runtime and external deliverability validation

- [x] Task 1: isolated root dependencies and baseline integrity — no source commit; `npm ci` green, root lint reproduced three tracked follow-up findings; independent review APPROVED with zero remaining findings.
- [x] Task 1A: repair root lint gate — commit `7b53808`; focused lint, full root lint, and 178 landing unit tests green; independent review APPROVED with zero findings.
- [x] Task 2: install Docker Compose and Playwright Chromium — Compose 5.3.1, Colima engine 29.5.2, Playwright 1.60.0/Chromium 1223 launch-close green; independent review PASS (two non-blocking evidence-detail Minors carried to final review).
- [x] Task 3: disposable PostgreSQL/pgvector and Redis data plane — PG16/pgvector 0.8.2 on loopback 5433, 35 migrations applied/failed 0; pre-existing Redis 6379 preserved and isolated Redis placed on loopback 6380; independent review APPROVED (evidence-detail Minors carried).
- [x] Task 4: opt-in PostgreSQL integration contracts — initial real-DB run exposed PG `23514` SQL-null mismatch and fixture `42804` enum mismatch; CP3 metadata contract green; intentional beta/prod skips classified.
- [x] Task 4A: repair real-PostgreSQL integration failures — commit `b207e80`; invitation PG 6/6, webhook PG 6/6, related units 93/93, leftovers zero; sanitized diagnostics hardened through two review loops; independent review APPROVED with zero findings.
- [x] Task 5: API contract gate diagnosis and repair — commit `fc2a825`; delimiter-aware mount scanner, black-box 4/4, actual contract 308/382, full lint green; two review loops closed cross-mount and cleanup findings; independent review APPROVED with zero findings.
- [x] Task 6: guarded local fixture and Playwright E2E 01-06 — commit `5881883`; email frozen-mailbox crash and admin account-creation deep link/a11y fixed; final unique-output Chromium 15/15, frontend 2296/2296, cleanup company0; source review APPROVED with zero findings.
- [x] Task 6B: exact pre-fix failure artifact reproduction — detached `fc2a825`, known 7 functional failures plus crash/origin diagnostics preserved; 47/47 media hash/mode verified, cleanup receipt count0; independent artifact review PASS, blocker CLOSED.
- [x] Task 7: read-only external email deliverability evidence — commit `da8d4b7`; live Gmail/DNS/production evidence yields calibrated NO-GO, parsed SMTP identity corrected, callback FAIL vs external UNKNOWN split; independent review APPROVED with zero findings.
- [x] Task 8: local full quality gate, guarded E2E, cleanup, and final review — source fix `a1b5fb8`; backend 3,272 passed / 36 intentional skips, frontend 2,296/2,296, security 59/59, E2E 15/15, company0 and owned ports/containers clean.
- [x] Original checkout historical integrity preserved through the 2026-07-19 continuation: branch `v8.0`, HEAD `96562d8227da5f78b94edb8a4a9b5edc5ef86b40`, 97 status entries, and status hash `d9771fdbf3c720d2aab1e11fcefea2da50fb41b7afe740d6a9e619a771580dfd`; all new work remains isolated in the execution worktree.

## 2026-07-18 user-reported facility and mail follow-up

- [x] Selected-facility Assets behavior rechecked and added to the execution plan as Task 6C. Existing commits `cf0b874` and `d3a57c5` fetch only the selected facility detail, preserve the shared cache envelope, filter contaminated system/part scope, and clear stale assets across selection races. Focused frontend: 11/11; backend fleet/facilities isolation: 111/111.
- [x] Invitation delivery truth and Spam/Junk warning added to the plan as Task 7A. Current source distinguishes SMTP acceptance/provider delivery from inbox placement, shows localized warning/recovery text, and keeps resend claims calibrated.
- [x] Final email boundary blocker remediation rechecked: backend typecheck passed; focused email/access unit set 247/247; live disposable PostgreSQL invitation/webhook set 18/18. Complaint truth now preserves sent sibling history and cancels only unsent sibling rows as `DROPPED`.
- [x] Follow-up concurrency/data-truth wave: unified `user -> outbox` lock order, 5s PostgreSQL row-lock bound, post-lock expiry/state revalidation, late EXPIRED/CONFIRMED complaint dominance, confirmed-summary precedence, outbox+event-ledger complaint migration backfill, monotonic complaint chronology, application-time sibling cancellation, and current/previous correlation-key overlap. Latest focused units 164/164, real PostgreSQL 23/23, fresh 36-migration deploy with 0 failed, backend full 3,274 passed / 55 environment-gated skipped, typecheck/build/lint/raw-SQL/upsert passed.
- [x] Current-delta local HTTP security verification: a production-like backend was started on loopback against a fresh disposable PostgreSQL 16/pgvector database with all 36 migrations. The first run exposed two SPA-fallback status defects (`/config.json` and `/deploy.sh` returned 200 HTML); the production sensitive-path deny list was hardened and the rerun passed 59/59. The machine-readable report stayed outside the repository, and the owned backend/container/ports were cleaned.
- [x] Current working-tree verification: backend coverage suite passed with 56 intentional environment-gated skips; backend LCOV measurement lines 70.79%, functions 75.63%, branches 80.51%. Frontend coverage suite 2,297/2,297; frontend lines 52.41%, functions 54.20%, branches 77.24%. The coverage-governance checker itself passed 10/10, but immutable patch/ratchet enforcement still requires a committed head SHA. Backend/frontend build+lint, strict i18n parity/leak, raw-SQL, upsert, and diff checks pass. The real `/api/v1/admin/god` mount chain now proves SUPER_ADMIN, PLATFORM_SUPPORT, and missing principals receive a contract-compliant 403, while PLATFORM_ADMIN reaches the dashboard handler (4/4).
- [x] Independent tester found a semantic locale defect that parity could not detect: the Access Management hint remained Turkish in German, Spanish, Russian, and Chinese. All four were translated with placeholders preserved; focused i18n 42/42, strict parity/leak, frontend build/lint, and an exact Turkish-source scan pass.
- [x] Final independent re-reviews after the locale and god-dashboard fixes report zero actionable local-source P0/P1/P2 findings. Fixer Control verdict `PASS_WITH_WARNINGS`; production tester scoped verdict `PASS`. Both keep immutable release `BLOCKED` on protected Compose approval/new SHA/exact coverage gate and production deliverability `NO-GO` on external evidence.
- [x] Task 9 local asset-hierarchy hardening: schema now models `Facility(id, companyId) -> System(facilityId, companyId) -> Part(systemId, companyId)` with forward-only expand/contract migrations. The expand migration adds `NOT VALID` composite FKs so new writes are protected immediately; the contract migration reports deterministic contamination categories and performs no automatic repair. Facility detail explicitly scopes root/systems/parts and projects part `companyId/systemId`; FleetDashboard rejects the whole payload on any missing or mismatched scope identifier instead of partially rendering it.
- [x] Task 9 disposable PostgreSQL proof: fresh PostgreSQL 16/pgvector applied all 38 migrations; a production-shaped pre-constraint database accepted one legacy cross-tenant System and Part, expand succeeded, new cross-tenant writes were rejected with PostgreSQL `23503`, contract failed closed with `systems=1 parts=1`, legacy constraints remained intact after rollback, explicit disposable-fixture cleanup allowed validation, and Facility deletion cascaded to both Systems and Parts. Re-running expand+contract exposed and then closed a `pg_get_constraintdef()` quoting/idempotency defect.
- [x] Task 9 current-delta gates: Prisma validate/generate, backend migration contract + facilities 101/101, frontend FleetDashboard 14/14, backend full 3,281 passed / 56 skipped, frontend full 2,300/2,300, both builds and lints, strict i18n parity/leak, raw-SQL, upsert, and `git diff --check` passed. Independent review found and closed Prisma FK-name drift by mapping relations to the migration constraint names, then found and closed a root-tenant validation gap by binding the facility `companyId` to the authenticated principal before rendering.
- [x] Canonical selected-facility hierarchy route implementation and independent review PASS: `/assets` is the only rendered page URL, `/fleet` is a query/hash-preserving `replace` alias in both authenticated route trees, user navigation emits only `/assets`, and the distinct `/api/v1/fleet` health API is unchanged. Focused 1,321/1,321, full frontend 2,306/2,306, build/lint/strict i18n/leak/diff checks passed; independent review found zero P0/P1/P2 issues.
- [ ] User-reported release-environment Assets acceptance added as Task 6D: a two-facility A/B browser fixture must prove that the top selector is the only portfolio-wide facility surface, the page body shows only the selected facility's System/Part hierarchy, A -> B clears stale content, and the immutable deployed build passes both hard-reload and normal-reload runs. Local unit/integration evidence does not close this task by itself.
- [x] SMTP accepted-but-durable-finalize ambiguity remediation cleared independent backend review with no P0/P1 blocker. Generic procurement EMAIL now uses the closed provider-event policy, tenant/recipient/outbox lock order, provider and exact-ADMIN operator exits, complaint suppression, and an exact-attempt outbox revalidation before SMTP so late callbacks cannot produce a duplicate side effect. Ambiguous provider promotion sets `submittedAt`, with delivered -> complained coverage. Operator free text is replaced by a decision-bound `reasonCode` allowlist; follow-up migration redacts legacy values, enforces NULL-safe decision/code and quarantine pairs, and repairs legacy quarantine metadata. Fresh PostgreSQL applied all 40 migrations; the combined invitation/webhook/quarantine integration set passed 31/31, including three real `23514` negative cases. Controlled enum-phase recovery ran `migrate resolve --rolled-back -> deploy -> status`; normalized schema-only dumps match the clean database exactly. Focused backend, tsc/lint/diff pass; independent R3 race gate PASS and Fixer Control `CLEARED_WITH_WARNINGS`. Its route-test P2 was then closed with a dedicated exact-payload/unknown-field route suite (32/32 combined service/worker/route tests); the disposable PostgreSQL provider concurrency suite now passes 10/10.
- [x] Frontend invitation-quarantine operator UI completed: fail-closed typed summary, exact reconciliation POST, truthful SUBMITTING/SUBMISSION_UNKNOWN/QUARANTINED states, resend suppression, decision-bound reasonCode dropdown, optimistic versions, accessible modal/focus/ESC, double-submit guard, and calibrated success/409/5xx behavior. Focused 100/100, full frontend 2,325/2,325, typecheck/build/lint, strict i18n parity 2,735 keys x 11 locales, leak and diff checks all pass. Report: `.superpowers/sdd/task-email-submission-quarantine-frontend-report.md`.
- [x] Residual mail-boundary Task 9C completed. Password reset, new-device login and device-deletion confirmation now use typed durable security outbox events; state mutation and intent commit atomically, bearer tokens/URLs and recipient snapshots never enter the outbox, new-device evidence is an immutable bounded snapshot, reset/delete state is revalidated under the recipient lock, ambiguous SMTP is quarantined, complaint suppression is fail-closed, matching actions confirm the exact outbox, and security events cannot use generic replay. Device deletion returns truthful `202 queued`; tenant-admin reset performs complaint check/reset/session revoke/audit/outbox in one transaction. The first real PostgreSQL run caught an invalid empty `actionUrl`; `/` now satisfies the relative token-free DB contract. Final security unit + disposable PostgreSQL rollback/tenant-isolation proof passes 13/13.
- [x] Feedback notification HTML/header injection was isolated into a typed renderer using the shared HTML escaper, control/tag-safe subject normalization, safe text output, and HTTPS-or-loopback application-link policy. Hostile tag/header/protocol fixtures initially caught subject leakage; corrected focused tests 2/2, target lint, backend typecheck and diff check pass.
- [ ] External sender/domain/provider/DNS/placement monitoring is authorized as of 2026-07-19 but remains evidence-gated and NO-GO. Production still needs an approved branded sender/provider, exact SPF/DKIM/DMARC/return-path changes, immutable deploy, controlled placement samples, provider callback activation, and complaint-rate monitoring.
- [x] SendGrid native provider-adapter implementation brief completed six architecture review rounds and now has zero P0/P1/P2 findings. It fixes the exact raw ECDSA/P-256 boundary, numeric limits, opaque event-ID hashing, whole-batch disposition matrix, `processed -> SMTP_ACCEPTED`, persisted full Message-ID equality, dedicated invitation transport/stream, bidirectional enablement, drain/emergency rollback, privacy, and 180-day callback/rotation rules. Exact `@sendgrid/eventwebhook@8.0.0` with `starkbank-ecdsa@1.2.0` passed official-fixture/mutation/audit evaluation, but native Node crypto was selected and the temporary dependency removed.
- [x] SendGrid implementation independent remediation closed the remaining runtime gaps: cross-role secret/key reuse is startup-rejected; legacy UUID-domain rows mint and self-verify an exact tenant/outbox HMAC token at submission; dedicated Message-ID rejects UUID/generic fallback; signed mixed-stream non-invitation events are rejected before locks/ledger/mutation; request ingress time is frozen across the batch for the 180-day boundary; duplicate header/content-type/alias/rate-limit contracts are covered; and the rotation/drain runbook records UTC/fingerprints, freezes correlation rotation, forbids a second rotation before retirement, and uses SendGrid's current rolling 24-hour retry window. Focused adapter 336/336, full backend 3,415 passed / 62 gated skips, full frontend 2,325/2,325, builds/lints/scope/API/i18n gates pass.
- [ ] User-reported invitation non-arrival/Spam flow added as Task 7B: reproduce against controlled Gmail/Microsoft/custom-domain mailboxes, preserve redacted authentication and provider-event evidence, keep visible localized Spam/Junk guidance, quarantine ambiguous submissions, and require authenticated SPF/DKIM/DMARC plus truthful UI status. A provider “sent” label and SMTP acceptance do not prove delivery or Inbox placement.
- [x] Production asset-hierarchy aggregate row audit completed read-only after origin recovery: Systems missing Facility `0`, cross-tenant System/Facility `0`, Parts missing System `0`, cross-tenant Part/System `0`; failed Prisma migrations `0`. No row IDs or tenant IDs were read because every contamination category was zero.
- [ ] Production origin incident recovered independently on 2026-07-19 after the earlier Cloudflare 522/direct-origin outage. Host uptime was about two minutes when SSH returned; no provider power action was invoked. Public root and `/api/health` are HTTP 200, all five containers are Up and application data services are healthy, but the reboot initiator/root cause is unknown. SSH offers only publickey. Provider root-password rotation is prepared and awaits the human-only final update action; see `docs/reports/2026-07-19-production-origin-reachability-incident.md`.
- [x] Protected `docker-compose.prod.yml` email-variable forwarding received explicit human approval in two stages on 2026-07-19. The first approval covered only `EMAIL_DELIVERY_CORRELATION_SECRET` and `EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS`; after the remaining protected SendGrid forwarding was called out, the owner broadened authorization to the complete in-scope implementation. Nothing is deployed yet.
- [x] Production residual email boundary inventory completed read-only: `notification_outbox` has zero rows; retired BullMQ `email-notification` has zero waiting/active/paused/delayed/completed/failed/prioritized jobs and only `meta` plus `stalled-check` keys. No Redis key/job was mutated or purged.
- [x] Immutable local release commits created and exact-SHA coverage governance passed from base `96562d8227da5f78b94edb8a4a9b5edc5ef86b40` through `07fe869f7ce8506f692442aff8317f0fed46a606`: backend changed lines 4,938/5,341 (92.45%), frontend changed lines 1,175/1,213 (96.87%), anti-gaming scan PASS. Previously failing route/bootstrap patch policies now pass: auth 126/145, feedback 24/28, personnel 19/27, workers index 1/1. No production deploy, DNS mutation, provider callback activation, or real test email has occurred yet.
- [x] Production SendGrid Compose forwarding completed under that explicit broadened human authorization and was independently reviewed on 2026-07-19: all 11 `SENDGRID_EVENT_WEBHOOK_*` / `SENDGRID_INVITATION_SMTP_*` variables are forwarded exactly once to the backend service only, disabled/empty by default where required, with no literal credential. Focused Compose contract 1/1, `docker compose config --quiet`, and diff checks pass. Report: `.superpowers/sdd/task-sendgrid-compose-forwarding-report.md`.
- [ ] SendGrid/Twilio account creation is at the external side-effect boundary: no local or production SendGrid credential exists. The official signup form is open but requires the owner's chosen name/email, a new password, acceptance of Twilio terms, email/phone verification, and potentially CAPTCHA. No form data has been transmitted yet.
- [ ] DataHost root-password rotation remains human-finalized: the authenticated service page still contains a generated non-empty password and the update action has not been submitted. The password value was not read or logged; the agent will not perform the final password-change submission.
- [x] Final local selected-facility browser acceptance completed on a fresh guarded PostgreSQL 16/pgvector + Redis runtime with all 40 migrations. `tests/e2e/08-selected-facility-assets.spec.ts` proves A-only hierarchy, hard reload/cache bypass, immediate stale-A removal during A -> B, and immunity to a real late A response. The complete Chromium release collection passed with 26 traces and `.last-run.json` status `passed`.
- [x] The final browser cleanup exposed a new fixture-only FK ordering defect: durable `EmailDeliveryEvent -> NotificationOutbox -> Company` RESTRICT relations prevented test-company deletion. `prisma/user-testing-fixture.ts` now deletes fixture-owned delivery evidence in that order inside one transaction; rerun succeeded and the disposable database reported `companies=0`.
- [x] Final local gates on the complete implementation: backend full coverage 171 files passed / 3 environment-gated files skipped, 3,460 tests passed / 62 skipped; frontend 112 files and 2,325 tests passed; backend/frontend production builds passed; root lint, Prisma validation, strict i18n parity (2,735 keys x 11 locales), i18n leak, raw-SQL, upsert, API contract, ops-security, Compose email contracts 4/4, and diff checks passed. Backend and frontend `npm audit --audit-level=high` each reported zero vulnerabilities.
- [x] Disposable test resources were guarded-cleaned after the final browser run: fixture company count `0`; owned PostgreSQL, Redis, and quarantine-proof containers removed; ports 5433, 6380, 3001, and 5173 verified free. The pre-existing Redis listener on 6379 was never modified.
- [x] 2026-07-19 provider-isolation decision: the authenticated Brevo surface is an existing Piscary account with an unrelated active `supabase-auth` SMTP key, no Neryth domain/API key, disabled 2FA, and disabled API/SMTP IP restrictions. Brevo's official transactional webhook is account-wide and cannot filter outbound callbacks by sender domain, so the shared account is production NO-GO. A proposed Brevo adapter was interrupted before any source/config/Compose/provider mutation; only the plan changed. The release remains on the already reviewed SendGrid adapter and now requires a dedicated Neryth Twilio/SendGrid account.
- [x] Production functionality Task 0A complete (`82a6f20..a5bde36`, independent spec/security review clean): SendGrid invitation API key reuse is now startup-rejected against global SMTP, JWT, admin-session, generic webhook, and current/previous correlation secret roles. Focused 140/140, lint, backend typecheck, and diff check passed; error text exposes only the conflicting variable name.
- [x] Production functionality Task 0B complete (`a5bde36..d9723b0`, formal full-range review clean): three-sector Assets terminology and A-to-B retry/late-response behavior plus durable invitation/Spam truth browser acceptance are covered. The test-only launcher owns and attests disposable PostgreSQL/pgvector and Redis before any fixture mutation; bootstrap+sidecar 19/19, migrations 40/40, Chromium 4/4, cleanup zero, and independent Critical/Important/Minor findings zero. Provider delivery/mailbox evidence remains external and pending.
- [x] Production functionality Task 1 complete (`d9723b0..ac6906f`, independent review clean): the retired BullMQ email producer/type/worker/log-helper surface is gone at compile time, historical queue name remains read-only inventory only, and the production active registry is exactly document/prediction/PDF with factory/run/close lifecycle coverage. Focused 4/4, lint, backend typecheck, reference scans and diff check passed.
- [x] Production functionality Task 1A complete (`ac6906f..b5fb6aa`, independent review clean): AI cost forecast no longer imports or constructs a global Prisma client; direct/dashboard routes inject the authorized tenant client and raw SQL retains explicit company/facility predicates. AST escape-path tests plus behavior coverage passed 49/49 with lint, typecheck, raw-SQL and diff/source gates green.

## 2026-07-28 live critical workflow remediation

Plan: `docs/superpowers/plans/2026-07-28-live-critical-workflow-remediation.md`
Base: `e0b5a72247795051d88519e922f9c7aaf93dff5b`
Execution branch: `codex/live-critical-fixes-2026-07-28`

- [x] Preflight: plan scanned for conflicts and scope mismatches; no user decision required.
- [x] Task 1: password policy and reset-token error contract — commits `b9bf0a7`, `1e24099`; backend full 3,752/3,752, frontend full 2,342/2,342, builds/lints/i18n/scope gates green; independent re-review APPROVED with zero findings.
- [x] Wave A production release — exact SHA `1e240996bdeb71d52d61b81bfd7dffee6c019c75`; encrypted verified predeploy backup committed locally and to immutable B2; 41 migrations current; deploy monitor and post-deploy log scan green. Live REQUESTER fixture: admin initiation 200, URL scrubbed, weak password blocked before HTTP, strong reset 200 with success UI, old login rejected/new login accepted, prior refresh revoked, token replay rejected with `RESET_TOKEN_INVALID_OR_EXPIRED`, original fixture password hash restored.
- [x] Task 2: atomic work-order completion compare-and-swap — commits `4a292be`, `cb1f5fe`; deterministic PostgreSQL RED proved two stale concurrent winners before CAS, GREEN proved exactly one winner/one rollback across three runs; focused 150/150, backend typecheck/lint/raw-SQL/upsert green; independent re-review APPROVED with zero findings.
- [x] Task 3: procurement confidentiality and material-request ownership — commits `e4be7da`, `b52af33`; explicit PO/list/stats/receipt allowlists, commercial filter/PDF boundaries, durable replay envelopes, safe frontend Print gating, and owner-scoped material-request list/detail; controller backend 64/64 and frontend 8/8; independent security re-review APPROVED with zero findings.
- [x] Task 4: converted material-request receipt mapping — commits `694a92d`, `db38a41`, `97b0bb0`, `78ac428`, `89bd39f`; future conversions preserve checked same-facility STOCK mappings, legacy mappings use manager-only durable CAS/audit, receipt replay is terminal-state safe, and reconciliation APPLY revalidates a locked parent/source state. Disposable pgvector PostgreSQL applied 41 migrations and proved real MR→convert→approve→send→receive→same-key replay with stock 7→8 exactly once; controller full backend 3,790/3,790 and frontend 2,344/2,344 green; independent final re-review APPROVED with zero findings.
- [x] Wave B production release — exact SHA `89bd39ffc7edc1f6f61aa6dbf46d950106a2c0ac`; verified encrypted local predeploy backup, 41 migrations current, exact checkout/deployed marker/image IDs, proxy-free runtime, Cloudflare purge, monitor/public health, and post-deploy log scan green. Owned live API fixture proved concurrent WO completion `200/409` with one maintenance record; VIEWER/TECH PO commercial redaction and PDF `403` versus MANAGER PDF `200`; MR owner/manager `200` versus same-facility non-owner `404`; converted `STOCK` mapping, receive/replay `200/200`, stock `7→8`, one movement and one receipt. Fixture cleanup company count `0`.
- [x] Task 5: inventory filters and supplier soft-delete — commits `c020d63`, `5d24ffe`, `3615d56`; canonical Decimal low-stock/shortage filters, atomic supplier unlink/snapshot/soft-delete, and a shared tenant-scoped `FOR KEY SHARE`/`FOR UPDATE` protocol across catalog and live demo-seed writers. Four disposable pgvector PostgreSQL repetitions passed 24/24 with rollback, both lock orders, double-delete, zero dangling active links and zero fixture residue; focused 316/316 plus typecheck/lint/raw-SQL/upsert/diff gates green; independent final re-review APPROVED with zero findings.
- [x] Task 6: inactive facility guard and part compare-and-swap — commits `db2ce90`, `aca0b26`, `3cfd026`; exact tenant/facility `FOR UPDATE` lock plus post-lock active revalidation closes system-create/deactivate TOCTOU, part updates use versioned CAS, facility payloads expose the real part version, and stale UI writes return a localized conflict instead of overwriting. Three disposable PostgreSQL repetitions passed 9/9; focused backend 228/228 and frontend 13/13, controller full backend 3,810 active tests and frontend 2,349/2,349, builds/lints/i18n/scope/diff gates green; independent final re-review APPROVED with zero findings.
- [x] Task 7: procurement replay semantics and requester-role alignment — commit `fd2c920`; command replay now revalidates the live actor/facility before returning the durable result, same-key drift/cross-actor reuse is rejected, a new key against a terminal aggregate records only a failed command, and receipt/cancel effects remain exactly once. Material-request create/submit explicitly denies REQUESTER/VIEWER and allows the owner TECHNICIAN path. Focused 80/80 and disposable PostgreSQL cancel/receipt/MR hostile probes passed with one completed command, one cancel audit, stock `7→8`, and one receipt/movement/audit; typecheck/lint/raw-SQL/upsert/diff gates green; independent final review APPROVED with zero findings.
- [x] Wave C production release — exact SHA `3cfd0264060bdbdb594b8f2a28a9e2e27ef97369`; verified signed/encrypted local plus immutable B2 backup `20260728_230331`, 41 migrations current, exact checkout/marker/image IDs, proxy-free runtime, public/internal health and post-test logs green. Owned live five-role fixture proved inventory creates `201/201/201`, Decimal low-stock/shortage classification, atomic supplier snapshot/unlink, inactive-facility system `404`, concurrent part CAS `200/409` with version `2`, cancel replay `200/200` and one completed effect/audit, terminal/payload-drift/cross-actor `409`, REQUESTER/VIEWER material-request writes `403` versus TECHNICIAN `201/200`, and concurrent receipt replay `200/200` with stock `+1`, one receipt and one movement. Cleanup removed 36 scoped Redis keys, fixture company count `0`, usage-FK/unhandled log counts `0`.
- [x] Task 8: query-key roots and stock-changing invalidation — commits `65d36ed`, `43d5b90`; PO/MR/inbox/work-order keys now use true root/list hierarchies with no undefined pseudo-root, transition mutations reconcile fail-closed detail projections and await authoritative refetch, receipt/consume/return invalidate the inventory root, and Facility Detail writes invalidate facility plus systems/parts roots. Real backend direct-PO and receipt response shapes preserve aggregate identity and clear actions until refetch. Focused 96/96 plus controller 77/77 and real-shape 18/18 passed; full frontend 2,354/2,354, typecheck/build/lint/diff green; independent final re-review APPROVED with zero remaining findings.
- [x] Task 9: purchase-order rejection data and lifecycle gaps — commits `e279b92`, `fed33dc`; forward migration adds separate PO rejection data plus durable reopen/event enums without guessing legacy notes, MR/PO reopen and MR cancel use live-scoped CAS/replay/audit/outbox, and SENT PO cancel races receipt in one transaction with loser rollback. Response/allowed-actions/API/UI/dispatcher/preferences and 11 locales are aligned. Independent review found and closed two Important gaps: revoked/cross-scope recipients are now filtered under lock and revalidated at dispatch/replay with stable terminal dead-letter, and canonical MR writer-role policy blocks VIEWER/REQUESTER owners at service plus all allowed-actions. Focused backend 130/130, frontend 32/32, full backend 3,828 active tests, controller core 68/68; PostgreSQL 42-migration lifecycle/race suite passed repeated 8/8 runs with zero residue; builds/typechecks/lints/i18n/scope/diff green; independent final re-review APPROVED with zero remaining findings.
- [x] Task 10: full release gate and staged production verification — final exact SHA `f91bada4fc39c0300369f1ee9a5143891edbfa5f`; production dependency audits are backend `0` and frontend `0` high/critical (`2` moderate React Router advisories retained as non-blocking debt). Backend full `3,830/3,830`, frontend full `2,403/2,403`, builds/lints, strict i18n `2,751` keys x 11 locales, raw-SQL/upsert scope, exact-SHA coverage governance (backend changed lines `94.03%`, frontend `92.73%`), disposable PostgreSQL 42-migration rehearsal, Playwright `28/28`, isolation `12/12`, and AI/RAG `38/38` passed. Fixer Control verdict `PASS_WITH_WARNINGS` with no blocking finding. Verified encrypted/offsite predeploy backup `20260729_014712`; exact-SHA deploy applied `20260728180000_purchase_order_rejection_reason`, public/internal health and all five services are green. A live isolated five-role tenant proved WO completion plus one maintenance record and stale replay denial; inventory create and idempotent stock `0→5` once; MR approve/replay and reject→reopen→cancel; PO approve/replay, audited mapping, send/receive with stock `+2` and one receipt, reject→reopen→cancel; VIEWER/REQUESTER write denials; and tenant-scoped password reset accepted once, changed the password, cleared the reset token, revoked refresh sessions, and rejected token reuse with `RESET_TOKEN_INVALID_OR_EXPIRED`. Final live run `7b08d712-1c3b-4662-a861-817bac211062` ended `LIVE_ACCEPTANCE_PASS`; fixture company count `0`, orphan usage index `0`, 42 migrations current, and the post-cleanup backend/worker log window contains `0` error lines.

## 2026-07-29 RAG, dashboard page identity, and residual risk remediation

Plan: `docs/superpowers/plans/2026-07-29-rag-dashboard-residual-remediation.md`
Base: `f91bada4fc39c0300369f1ee9a5143891edbfa5f`
Execution branch: `codex/live-critical-fixes-2026-07-28`

- [x] Read-only discovery: mapped upload -> BullMQ -> worker -> pgvector -> chat, found false-success zero-chunk/placeholder extraction, missing durable status, producer/consumer citation metadata drift, and a stale k6 payload without `facilityId`.
- [x] Read-only page identity inventory: 33 tenant routes classified; `/assets`, work-order, maintenance, manuals, breadcrumbs, raw sector enum, duplicate Dashboard create action, Survey literals, and duplicate technical-manual option identified.
- [x] Corpus preflight: five official PDFs downloaded only to `tmp/pdfs`; 1,011 total pages, 202.2 mean, all under 10 MiB, checksums/page counts/text extraction and representative first/middle/last renders verified.
- [x] Residual risk classification: root production Bull Board duplicate causes six high findings; backend production audit is zero; frontend has two moderate React Router advisories; no-new-`any` warning is a false positive for `f91bada`; global coverage remains below 80 and must be reported separately from the green changed-line ratchet.
- [x] Task 1: red-capable page identity, RAG extraction, and no-new-`any` gates — page identity is RED on 12 real defects, PDF fail-closed/page provenance is RED on 3 real defects, explicit-base no-new-`any` is PASS, and independent R2 review APPROVED after closing all harness-bypass findings.
- [x] Task 2: root dependency removal and safe navigation boundary — removed the unused root Bull Board/Express/EJS chain (production audit `6 high -> 0`), centralized hostile server-action URL validation, passed 52 focused + 17 adversarial checks, and independent cybersecurity R1 review APPROVED.
- [x] Task 3: durable document RAG indexing state machine and migration — persistent `NOT_INDEXED/QUEUED/PROCESSING/READY/FAILED` state, per-attempt BullMQ identity, stale-attempt recovery, atomic embedding/document deletion, truthful upload/retry UI, shared AI rate limits, and public DTO token redaction implemented. Focused backend 222/222 and frontend 16/16 pass; typecheck/lint/i18n/scope/audit gates green; independent cybersecurity R2 APPROVED with zero remaining P0/P1/P2.
- [x] Task 4: page-aware extraction and traceable citations — physical-page
  extraction and overlap, atomic canonical chunk replacement, tenant/facility
  scoped source fallback, bounded page citations, normal/SSE runtime citation
  parsing, Unicode/zero-width prompt sanitization, and provider-bound
  PII/credential masking implemented. Opaque module-owned provenance prevents
  forged prepared-context flags; raw retriever output is fail-closed to cited
  chunks. Focused backend 114/114 and frontend 28/28 passed with both
  typechecks, lint, i18n/scope/audit/diff gates green. Independent
  cybersecurity R2 APPROVED with no remaining P0/P1/P2.
- [ ] Task 5: real-manual RAG evaluator and corrected stress scenario.
- [ ] Task 6: authenticated route/page identity registry and duplicate cleanup.
- [ ] Task 7: authenticated i18n literal remediation.
- [ ] Task 8: coverage/tooling classification, full quality gate, independent review, exact-SHA deploy, live acceptance, and zero-residue cleanup.
