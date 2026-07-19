# Local Runtime Validation Final Report

Date: 2026-07-18
Execution branch: `codex/v8-known-gaps-implementation`
Execution checkout: `/Users/kaantufan/Desktop/neryth-v8-known-gaps`

## Decision

- **PASS — local source, PostgreSQL integration, browser, and cleanup scope.** Compose was callable, the disposable PostgreSQL/pgvector and Redis plane was migrated and exercised, all three real-PostgreSQL opt-in contracts ran, all static gates passed, standard E2E 01–06 passed 15/15, and every Task 8-owned runtime object was removed.
- **FAIL / NO-GO — original checkout historical-integrity baseline.** The original checkout retained its expected branch and HEAD and remained byte-for-byte stable during Task 8, but its dirty status had already drifted from the Task 1 baseline before Task 8 began. User review or acknowledgement is required; this report does not rewrite or normalize user-owned changes.
- **NO-GO — external email deliverability claims.** Local correctness does not establish production provider acceptance, authentication alignment, delivery, complaint monitoring, or inbox placement. The explicit authorization boundary is listed below.

No production deployment, production migration, seed mail, DNS change, provider mutation, mailbox send, raw-MIME read, or real AI/email provider call occurred.

## Installed and exercised versions

| Tool/runtime | Version or pin |
|---|---|
| Node.js | 24.6.0 |
| npm | 11.5.1 |
| Docker Engine | 29.6.1 |
| Docker Compose | 5.3.1 |
| Playwright | 1.60.0 |
| Chromium | Playwright revision 1223, installed and launch-tested in Task 2 |
| Backend Vitest | 3.2.6 |
| Frontend Vitest | 3.2.7 |
| Prisma CLI/client | 5.22.0 |
| Vite | 7.3.6 |
| Disposable PostgreSQL | PostgreSQL 16.14, `pgvector/pgvector:0.8.2-pg16-bookworm` |
| pgvector extension | 0.8.2 |
| Disposable Redis | `redis:7-alpine`, isolated on loopback port 6380 |

The repository engine contract is Node `>=22.13.0`; CI remains pinned to Node 22.13. This local run used the compatible installed Node 24.6.0 runtime and does not replace CI evidence.

## Safety envelope

- Every database-bearing command first parsed and allowlisted the target as exactly `127.0.0.1:5433/neryth_validation`; no credential or connection URL was printed.
- Disposable Redis was exactly `127.0.0.1:6380`. The pre-existing Homebrew Redis listener on 6379, PID 1336, was preserved throughout.
- The browser fixture required development mode, `ALLOW_AUDIT_FIXTURE=NERYTH_DISPOSABLE_AUDIT`, a fresh 40-character nonce, a fresh password, a unique company/email suffix, and the exact 64-character database fingerprint.
- Backend and frontend listened only for the local run on ports 3001 and 5173. SMTP credentials, OpenAI/Anthropic keys, and Sentry DSN were absent; email used local JSON transport and AI was not called.
- The secret-bearing runtime, E2E environment, raw fixture logs, and cleanup receipt were ignored and mode 0600. Task 8 trace directories were mode 0700.

## Gate results

### Backend

| Gate | Result |
|---|---|
| `npx prisma validate` | PASS |
| `npx prisma generate` | PASS, Prisma Client 5.22.0 |
| `npx tsc --noEmit` | PASS |
| `npm run build` | PASS |
| `npm run lint` | PASS, zero warnings/errors |
| Full `npm test` with Task 4, Task 5, and CP3 PostgreSQL URLs enabled | PASS — 156 files passed, 1 intentionally skipped; **3,272 passed / 36 skipped / 0 failed** out of 3,308 |
| `npm run verify:security` against the owned local backend | PASS — **59/59**, 0 failed |
| `npm run check:raw-sql` | PASS — 338 TypeScript files, 33 call sites, 7 reviewed exemptions |
| `npm run check:upsert` | PASS — 338 TypeScript files, 6 call sites, 0 exemptions |

The enabled real-PostgreSQL blocks were not silently skipped:

- Task 4 invitation migration/service block: 6/6 PostgreSQL tests within a 10/10 file result.
- Task 5 provider-event webhook block: 6/6 PostgreSQL tests.
- CP3 metadata migration block: 1/1 opt-in PostgreSQL test plus five static contract tests, 6/6 file result.

The 36 remaining skips are intentional and exact: 20 beta-lock self-registration cases and 16 production-smoke cases. `RUN_PRODUCTION_SMOKE` remained unset because production traffic was outside authority.

The first security command was mistakenly attempted while no backend listened and therefore produced HTTP status 0 failures. It was not accepted as product evidence. The command was rerun against the owned, guarded local backend and passed 59/59; its tracked JSON output was restored after evidence capture.

### Frontend

| Gate | Result |
|---|---|
| Full `npm test` | PASS — **111 files / 2,296 tests**, 0 failed/skipped |
| `npm run build` | PASS — 6,606 modules transformed |
| Official `npm run lint` | PASS, zero warnings/errors |
| `node scripts/check-i18n-parity.js --strict` | PASS — 11 locales × 2,705 keys, 0 missing/extra/empty |
| `npm run check:i18n-leak` | PASS |

### Root and operational contracts

| Gate | Result |
|---|---|
| `npm run lint` | PASS, zero warnings/errors |
| `npm run check:api-contract` | PASS — 308 client calls matched 382 backend routes |
| `node --test scripts/check-api-contract.test.cjs` | PASS — 4/4 |
| `npm run check:ops-security` | PASS |
| `npm run test:coverage-governance` | PASS — 10/10 |
| `git diff --check` | PASS |
| Compose config with dummy non-secret values | PASS; only the known obsolete top-level `version` warning |

## Regression discovered and repaired in Task 8

The first full backend run was RED: 3,271 passed, 1 failed, and 36 skipped. The sole failure was a stale aggregate-service test that expected JavaScript `null`, while the reviewed production path correctly uses `Prisma.DbNull` so PostgreSQL receives SQL NULL and satisfies the invitation outbox constraint.

The RED evidence was written to the ignored Task 8 report before source modification. The minimal test-only correction imports `Prisma` and expects `Prisma.DbNull`; it changes no production code, schema, migration, scope, RBAC, or error contract.

- Focused GREEN: `tenantAccessService.test.ts` 38/38.
- Official backend lint and TypeScript: PASS.
- Full GREEN: 3,272 passed / 36 intentional skips / 0 failed.
- Separate source-fix commit: `a1b5fb8` (`fix(testing): align tenant access SQL-null contract`).

## Browser validation

The accepted collection was asserted before execution as exactly `Total: 15 tests in 6 files`. The final command used the committed `http://localhost:5173` origin, Chromium, one worker, full tracing, and a unique output directory. A fresh browser probe first proved login HTTP 200, stored `access_token`, `csrf-token`, and `refresh_token` cookies, delayed `/api/auth/me` 200, and delayed health 200.

Final result: **15 passed / 0 failed in 21.5 seconds** across:

1. `01-login.spec.ts`
2. `02-work-order.spec.ts`
3. `03-sla.spec.ts`
4. `04-checklists.spec.ts`
5. `05-tenant-isolation.spec.ts`
6. `06-quick-action-deep-links.spec.ts`

All 15 final tests produced a `trace.zip` inside the unique, ignored, mode-0700 output directory.

An earlier Task 8 command incorrectly named four specs and overrode the origin to `127.0.0.1`. Playwright therefore collected only 9 tests in 2 files; the run ended 3 passed / 6 failed as authentication state was not preserved across the wrong-origin/restarted-worker path. Those traces/screenshots are retained separately at mode 0700. This run is classified **INVALID RUNTIME HARNESS**, not a product failure, because the exact 15-test collection and committed localhost cookie contract subsequently passed without source changes.

## Cleanup and residue

- Guarded fixture cleanup: Task 8 company count **1 → 0**.
- Cleanup receipt: mode 0600, SHA-256 `eca7eed80900279ebccfd5984db869ad548432252610b0e381b476e40183401f`; it records hashed fixture ownership identifiers, the guarded target, 15/15 result, trace count, and post-cleanup count without credentials.
- Removed only `neryth-validation-postgres` and `neryth-validation-redis`, after exact name/image verification.
- Removed no Docker volume and touched no Compose-managed application stack.
- Ports 5433, 6380, 3001, and 5173 are free.
- Pre-existing Redis 6379 is still owned by PID 1336 and listening.
- Non-ignored working-tree residue before documentation edits consisted only of the already-modified progress file and the untracked execution plan. Ignored runtime/env/log/trace artifacts were not staged.
- Tracked secret-pattern scan of the branch diff found no credential URL, provider key, private key, or AWS access key. The only loose `sk-` substring matches were benign task/report path text.

## Isolation, RBAC, i18n, and artifact self-review

The Task 5–7 production/source diff and the Task 8 test-only fix were reviewed again:

- The API contract scanner changes parse mount argument boundaries and preserve literal-vs-parameter shadow detection; 4 black-box regressions and the 308/382 real contract pass.
- The guarded Prisma fixture is development-only and fingerprint/nonce protected; its DEFAULT facility enables only the SLA prerequisite needed by the browser contract.
- Nodemailer receives fresh mutable mailbox copies while the internal sender policy remains immutable; no recipient or provider secret is added to logs.
- Quick Actions exposes account creation only to exact tenant admins, not platform super-admins or broader personnel managers.
- Access Management uses the shared accessible Modal and query-state hook; close, cancel, success, focus restoration, and draft reset are covered. Existing i18n keys are used across all locales.
- Facility-isolation browser evidence reads the actual scoped request header. No tenant query, facility filter, RBAC hierarchy, API error contract, or sector gate was weakened.
- No protected infrastructure, Prisma baseline, migration lock, test infrastructure, or `god-dashboard/` file changed in this runtime-validation wave.

No unresolved source finding was identified.

## Original checkout integrity

Recorded Task 1 baseline:

- Branch `v8.0`
- HEAD `96562d8227da5f78b94edb8a4a9b5edc5ef86b40`
- 91 status entries
- status SHA-256 `ae9d6b0348cabb6d00993ca714a4a1516def40fde057c74ff64ebe36fa3be0ce`

Task 8 before and after:

- Branch `v8.0` — unchanged and expected.
- HEAD `96562d8227da5f78b94edb8a4a9b5edc5ef86b40` — unchanged and expected.
- 97 status entries at both Task 8 checkpoints.
- status SHA-256 `d9771fdbf3c720d2aab1e11fcefea2da50fb41b7afe740d6a9e619a771580dfd` at both Task 8 checkpoints.

This proves Task 8 did not mutate the original checkout, but it cannot prove continuity from the Task 1 historical baseline. The six-entry drift occurred outside this worker before Task 8's first read. The original checkout was treated as read-only and no attempt was made to inspect, reset, stage, or reconcile user-owned edits. This gate remains **FAIL / NO-GO pending user review or acknowledgement**.

## External email validation boundary

The read-only external audit remains authoritative: production submission/provider acceptance, received-message SPF/DKIM/DMARC alignment, provider-delivered state, Gmail placement, complaint-rate monitoring, and the rendered production warning are not validated. Production provider-event callback monitoring is currently FAIL; the other external gates are UNKNOWN, not inferred PASS.

Explicit authorization is required before any of these actions:

1. Select or change the SMTP/provider account or sender domain.
2. Change SPF, DKIM, DMARC, MX, return-path, or tracking DNS.
3. Change production email identities, credentials, or webhook configuration.
4. Deploy the hardened branch/image, migrate production, or restart production services.
5. Send controlled placement messages to team-owned mailboxes.
6. Read raw MIME for the resulting shortlisted messages.
7. Access or configure provider dashboards or Google Postmaster Tools.
8. Enable provider events or process a production callback.

Until those actions are separately authorized and evidenced, no production deliverability or inbox-placement claim is permitted.

## Final status

**LOCAL VALIDATION PASS / ORIGINAL HISTORICAL-INTEGRITY GATE FAIL / EXTERNAL DELIVERABILITY NO-GO.**
