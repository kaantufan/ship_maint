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
- [ ] Original checkout historical integrity baseline — external drift needs user review or acknowledgement (Task 1: 91 / `ae9d6b...`; Task 8 before+after: 97 / `d9771f...`; branch/HEAD exact and no Task 8 writes).
