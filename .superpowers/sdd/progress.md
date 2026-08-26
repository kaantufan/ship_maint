# Neryth Mobile V1 implementation progress

# Self-service evaluation, pricing, and Paddle readiness

- **Base:** `aa32e12895ff81f00903be57d000a0b775c7ddc9`
- **Execution branch:** `codex/pricing-signup-paddle-20260823`
- **Plan:** `docs/superpowers/plans/2026-08-23-self-service-evaluation-pricing-paddle-readiness.md`
- [x] Task 0: immutable base, live read-only baseline, competitor/Paddle/tax research, and architecture map
- [ ] Task 1: commercial catalog and finance ledger
- [ ] Task 2: subscription lifecycle and enrollment schema
- [ ] Task 3: subscription, entitlement, and usage services
- [ ] Task 4: public Turnstile/email-gated registration
- [ ] Task 5: lifecycle worker and tenant-safe subscription APIs
- [ ] Task 6: registration/verification/subscription UI and 11-locale parity
- [ ] Task 7: public pricing and bilingual legal pages
- [ ] Task 8: Paddle readiness gate with paid checkout disabled
- [ ] Task 9: full security, product, database, browser, and quality gates
- [ ] Task 10: immutable exact-SHA deployment and Paddle public-URL onboarding
- [x] Package acceptance Task 1: canonical catalog/backend limits — commits `707af4e..570f6e1`; focused 51/51, backend typecheck and ESLint green; independent R3 review APPROVED
- [x] Package acceptance Task 2: ADMIN provisioning defaults align with Core `10/2` and Complete `30/2`, while explicit Fleet/Enterprise contract overrides remain authoritative — commits `224d832..c5769c2`; independent R3 review APPROVED
- [x] Package acceptance Task 3: self-service registration is Evaluation-only, paid package injection is rejected before persistence, lifecycle/quota boundaries and disabled checkout are covered — commits `ad9fc63..c5769c2`; independent R2 review APPROVED
- [x] Package acceptance final gate: `test:commercial-packages` 189/189; full backend 5,615 passed / 126 environment-gated skipped; backend build/lint, raw-SQL, upsert, and diff checks PASS

Paid checkout is intentionally blocked until Turkish tax/invoice treatment, real
Paddle product/price identifiers, webhook evidence, and finance ratification are
complete. The authorized public release target is the no-card 30-day evaluation.

---

- **Base:** `6e1b3c7c734cb05f498f5a1dcf87a24813c8d9b3`
- **Branch:** `codex/mobile-app-v1`
- **Plan:** `docs/superpowers/plans/2026-08-04-neryth-mobile-v1-implementation.md`
- [x] Task 1: shared runtime-valid mobile contracts — commits `cede164..b3a55de`; spec and quality review clean with zero Critical/Important/Minor findings
- [x] Task 2: Expo 57 store and design foundation — commits `6574d41..e9c7665`; Doctor 20/20, native config/Metro proof, independent spec and quality review clean with zero findings
- [x] Task 3: mobile auth, device trust, bootstrap, authorization snapshot — commits `6cd5224..60512c0`; 4,095 backend tests passed, independent cybersec/spec/quality review clean with zero findings
- [x] Task 4: durable sync, change feed, attachments, deletion requests — commits `ff7aa44..51acb69`; final backend 4,182 active tests passed (98 policy/environment skips), focused hostile/migration 35/35 plus disposable PostgreSQL 16/pgvector trigger harness 1/1 passed; lint/typecheck/build/Prisma/raw-SQL/upsert/i18n/diff gates green; baseline and every committed migration remained byte-identical while forward-only hardening migrations closed provider lifecycle, lease, completion, cleanup and hostile-SQL races; independent final review APPROVED with zero Critical/Important/Minor findings
- [ ] Task 5: SQLCipher offline kernel and P0 vertical slice — encrypted kernel and bounded P0 UI/evidence slice through `6f71179`; independent security rereview APPROVED with no remaining HIGH/MEDIUM finding; production auth/vault/cache/upload/sync composition remains in progress and store/device readiness is not claimed
- [x] Task 6: remaining field workflows, inbox, push, realtime contracts — bounded role/facility-scoped client slice plus 2026-08-09 final-review remediation are locally complete: server-authoritative recovery commands, pre-aggregate facility capability enforcement, behavioral cache-race/purge proof, 11-locale native CNG permission resources, and serialized push registration/revocation. Canonical Node 22.13 mobile/shared/backend gates pass; the opt-in real-PostgreSQL push-race run still needs its migrated disposable loopback database, and production ingress/device credentials/physical-device/store/scale evidence remain external release gates
- [ ] Task 7: CI, security, store commissioning artifacts, release evidence — mandatory lockfile-cached Expo quality/SBOM job and root mobile commands landed in `87bffae`; security/store/runbook/load evidence package remains in progress

The historical ledger below belongs to earlier branches and is preserved as-is.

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

## 2026-08-10 Neryth Mobile Task 8A

- [x] Independent security review remediation closed all four Important and three Minor findings: resource cleanup is identity/death/absence verified; evidence is clean-commit/source/artifact bound; structured redaction is hostile-tested; and the fixture/verifier proves tenant/facility/principal/device isolation with an unchanged foreign-state digest.
- [x] Final re-review remediation binds both hostile target devices into the before/after scope digest and requires the exact eleven-key cleanup status schema. Authoritative clean source cut `4f5758068fd761b9d6fb8a3f6bd46412ee2c0150`, run `6a47eab6981517918b18ec1356e407f8`, produced a standalone-validated PASS receipt with PostgreSQL 2/2, both devices unchanged, and all cleanup/database counters zero.
- [x] Node receipt/redactor/gateway hostile tests 15/15, current-cut fixture/provider/attachment/route tests 68/68, lifecycle/TLS containment, backend typecheck/lint/build, raw-SQL and upsert passed. The embedded canonical receipt self-hash and raw receipt-file SHA-256 are reported separately.
- [x] Final report: `.superpowers/sdd/mobile-task-8a-report.md`. Task8A remains backend disposable integration evidence only, not native device/store/production provider/25k proof.

## 2026-08-10 Neryth Mobile Task 8B

- [x] Production foreground sync progress, relaunch recovery, development-only simulator/camera/transport seams, loopback TLS, strict Maestro/JUnit lane, final native database verifier and exact owned-resource cleanup were implemented in `b828217..4172c1a`.
- [x] Current source gates pass: mobile typecheck/lint, unit 2/2, kernel 204/204, component 54/54, contract 52/52, receipt/redactor/native-runner 18/18, real production export boundary and Expo Doctor 20/20.
- [ ] Real native P0 acceptance remains fail-closed. Clean run `d808589204da57433a77ed135b05e646` on source `4172c1a22b930ca9ce69b8991b2288e374c44ad8` failed while Xcode 26.1.1/Swift 6.2.1 compiled ExpoModulesJSI; SDK 57 requires Xcode 26.4+. Its standalone `FAILED` receipt is valid, all cleanup classes are zero, and no simulator/container/DB/run-root/generated-iOS residue remains.
- [ ] On a compatible toolchain, first pin the normal re-encode path's exact sanitized JPEG hash in a diagnostic commit, then run a completely new clean source cut through all three Maestro stages and exact PostgreSQL convergence. Simulator success will still not prove physical biometrics, airplane mode, signed store artifacts, production provider/infra or 25k capacity.
- [x] Fail-closed report: `.superpowers/sdd/mobile-task-8b-report.md`.

## 2026-08-26 Neryth Mobile V2 Integration

- [x] Task MV2-0 complete (`b1cccd6..91e491f`, independent review clean): the shared commercial catalog suite now runs under Vitest while preserving strict deep-equality semantics. Shared 29/29, shared typecheck, mobile contract 69/69, and diff check passed.
- [x] Task MV2-1 complete (`4e8b285..c0a65b9`, independent re-review clean): public auth/session, me/bootstrap/lease, device, attachment init/multipart/complete, batch receipts, and operation/entity mapping now use shared strict wire authority. Shared 33/33, mobile contract 71/71, mobile kernel 261/261, backend attachment/protocol 114/114, shared/mobile/backend typechecks, shared build, mobile lint, and diff check passed.
- [x] Task MV2-2 complete (`6194cee..0c4950f`, independent re-review clean): protocol v1 is an explicit deny-by-default drain-only allowlist for auth/safe self-service reads, bootstrap without a new lease, and durable sync submit/poll/changes; current-only mutations are blocked before authentication/provider work and again at service boundaries where applicable. Exact persisted v1 wire/hash/signature is submitted without reserialization or resealing, while new journal records use the shared current protocol constant. Shared 34/34, backend focused 121/121 and all mobile non-PostgreSQL backend 345/345, mobile focused 55/55 and kernel 264/264, mobile contract 71/71, all relevant typecheck/build/lint/scope/diff gates passed. The opt-in PostgreSQL push-revocation test was typechecked but not run because no attested disposable database URL was provided.
- [x] Task MV2-3 complete (`2945184..21689e5`, three policy remediation rounds plus a cross-task scope remediation, all independently reviewed clean): a strict eight-state/three-mode shared account-access contract and pure fail-closed backend classifier now derive access from canonical Subscription plus coherent company, user, and enrollment lifecycle evidence. Self-service FULL/READ_ONLY requires the preserved exact 30-day admin-approval clock while approved invited principals are correctly independent from the enrollment owner; explicit company/subscription/enrollment/user scope IDs must match, and untrusted scope failure nulls all tenant-derived dates/support. Trial/grace boundaries are exclusive, grace is never invented, hostile scalar/date/mirror graphs block without throwing, normalized support remains safe, and checkout is always disabled. Final classifier focused 71/71 plus prior shared/lifecycle/typecheck/build/lint/diff gates passed.
- [x] Task MV2-4 complete (`21689e5..acf80e1`, one remediation round and independent final review clean): absent/v1 clients retain the exact legacy login contract while contract v2 returns strict `SESSION | RESTRICTED | PRIVACY_ONLY` outcomes only after challenge, identifier, bcrypt, integrity, and account-policy proof. Restricted/read-only outcomes create no normal session; privacy remains isolated; public failures preserve generic anti-enumeration behavior and deterministic minimum latency. FULL login locks the authoritative lifecycle graph in the lifecycle-compatible order, rereads the password and policy before any device/token/audit write, and fails closed on graph/CAS races. Focused 137/137, all mobile backend non-PostgreSQL 442/442, shared 50/50, mobile contract 71/71, shared/backend/mobile typecheck/build/lint, raw-SQL, upsert, and diff gates passed. A real two-connection PostgreSQL contention test remains for the P0 integration gate.
- [ ] Task MV2-5 in progress: enforce read-only account access at route, service transaction, attachment-provider, lease, sync acceptance, poll, and durable worker boundaries before enabling any read-only session.
  - [x] MV2-5A route/context scaffold (`8d9f6a6..0cb0a51`, one test-proof remediation, independent final review clean): required account policy propagation, ten mounted mutation guards, safe-route/v1 precedence, and realtime refresh/redaction proof. Focused 49/49, mobile backend non-PostgreSQL 453/453, full backend 5,842 passed / 126 skipped, typecheck/build/lint/scope/diff gates passed. One isolated ephemeral-port parser anomaly did not reproduce in the separate rerun or broad suite.
  - [x] MV2-5F central authority foundation (`0cb0a51..f9bca25`, one remediation round, independent final review clean): single-snapshot DB-time reads, lifecycle-compatible transaction-only graph locks, bounded topology CAS, scoped invited-principal support, PII-free semantic revisions, and MV2-4 auth refactor. Focused 55/55, mobile backend non-PostgreSQL 469/469, backend typecheck/build/lint/scope/diff gates passed; the guarded two-connection PostgreSQL suite compiled but remains 2 skipped without an attested disposable URL.
  - [x] MV2-5B direct write enforcement complete (`f9bca25..46dd17e`, independent reviews clean after one field-identity remediation): field requests, work commands, recovery, attachments, device registration, and push-token writes now bind transaction-local account authority, live principal/device/session/facility scope, and fail closed for non-FULL access. Attachment provider races clean up unpublished objects; technical expiry cleanup remains available. Focused field 37/37, attachment 112/112, device/auth 43/43, all mobile backend non-PostgreSQL 501/501, and typecheck/build/lint/raw-SQL/upsert/diff gates passed.
  - [x] MV2-5C lease/sync/worker enforcement complete (`46dd17e..6ea4299`, lifecycle edge remediations through `165ca60`, independent reviews clean): offline leases are DB-clock bounded and lifecycle-revision bound, sync acceptance and processing revalidate live authority before replay/domain work, non-FULL batches quarantine atomically, poll never wakes restricted work, and deferred policy preflight cannot starve due recovery. Focused suites reached 56/56 lease and 28/28 worker/processor; mobile backend non-PostgreSQL reached 533 passing before the expected D-session contract integration RED.
  - [x] MV2-5D shared/backend/mobile authority foundation and runtime activation complete through `8b06703`: strict contract-v2 FULL/READ_ONLY sessions, account-access revisions, safe v1 compatibility, authority-first refresh, route/socket contract binding, canonical disposable account fixture, durable mobile write-authority quarantine, and generation-fenced runtime activation are implemented. Review remediations closed refresh DB-expiry, ambiguous replay, protocol scope, fixture type false-green, refresh contract rotation, realtime lifecycle, duplicate revoke, quarantined lease/receipt resurrection, process-death account-switch recovery, deferred vault/evidence writes, overlapping authority flights, and same-session online/offline unlock races. Final D5 monotonic SQLite re-review and D6 runtime re-review were clean at C0/I0/M0; focused runtime reached 120/120 and the integrated mobile kernel reached 398/398 with typecheck/lint/diff gates green.
- [x] Task MV2-6 complete (`8b06703` ancestry through `db6953c`, two accessibility remediation rounds, independent final review clean): typed safe presentation IDs replace raw backend codes and account enums; restricted/privacy outcomes cannot mount tabs, DeliveryBridge, or the secure vault; READ_ONLY keeps cached reads and safe self-service while work/request/recovery/sync/push mutation controls are closed. Eleven locale files remain key/placeholder aligned with real translations, no checkout CTA exists, deterministic focus is the sole account-state entry announcement, and read-only explanatory text remains separately readable. Component 71/71, contract 75/75, typecheck/lint/diff gates passed; real VoiceOver/TalkBack device proof remains external.
- [ ] Task MV2-7 in progress: the shared four-state deletion-status contract, backend normal/privacy-token read endpoint, and call-scoped mobile client landed in `3e8b6bd` and passed independent security review at C0/I0/M0. Shared 51/51, focused backend 67/67, mobile kernel 334/334, typechecks/lints/diff passed. Runtime current-status publication, the dedicated privacy-status screen/card, request-race handling, and route-level user acceptance remain open.
- [x] Task MV2-8 complete through `e3dfdaa` (three independent review/remediation rounds, final C0/I0/M0): the public auth gateway bounds fetch plus response-body consumption, ignores late abort-insensitive responses, and distinguishes only module-branded pre-dispatch offline proof from every post-dispatch ambiguity. Terminal refresh outcomes persist a cross-process deny fence and remove or orphan-fence the refresh secret before any automatic retry; serial and concurrent startup remain single-flight, while a verified offline preflight never dispatches the gateway. Final mobile gates reached unit 2/2, kernel 410/410, component 71/71, typecheck/lint/diff green.
- [ ] Task MV2-9 remediation in progress through `c7414df`: generation-bound logout receipts, opaque retry handles, runtime/UI recovery isolation, queue/evidence preservation, DB-before-vault ordering, distinct eleven-locale server outcomes, and deterministic focus are implemented. Typecheck/lint, unit 2/2, kernel 447/447, component 77/77, contract 81/81, assets/E2E boundary, and Android/iOS Hermes exports pass. The final independent review is C0/I1/M0: if every SecureStore-backed logout barrier fails or hangs, a cold restart can still read the prior locator/refresh token. A separate atomic native no-backup logout-intent fence, checked before every credential read, is now the required closing remediation; MV2-9 remains open until its relaunch proof and re-review are clean.
- [x] Task MV2-10 complete through `44a8613` (two independent remediation rounds, final C0/I0/M0): authorization fingerprints bind a positive-safe `securityVersion`, legacy drain is exact and fail-closed, worker restriction quarantines the whole nonterminal batch before domain/audit work, and full account authority revisions bind the exact v2 authorization fingerprint plus locked rank semantics. Release-load manifests and JWTs carry the same epoch. Backend full 5,994 passed / 128 environment-gated skipped with build/typecheck/lint/raw-SQL/upsert/API/diff gates green; real PostgreSQL concurrency and the exact immutable Node 22.13 staging runtime remain external gates.
- [ ] Task MV2-11 candidate through `ea0d00c`: compatible Expo local authentication, default-OFF opaque-slot biometric state, dual alias/readback migration, online password-gated enable/disable, localized unlock/fallback controls, controller-aware runtime wiring, and authority-generation fences are implemented. Candidate gates pass with mobile typecheck/lint, 454 kernel tests, 80 component tests, 83 contract tests, and Android/iOS exports. Independent security/UX review of the separated core and integration diffs is still running, so completion is not yet claimed.
