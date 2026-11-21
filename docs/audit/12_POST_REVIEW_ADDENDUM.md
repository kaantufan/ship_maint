# 12 — Post-review addendum and final verification

Date: 2026-11-14. Branch `audit/full-system-audit-20261114` (9 commits on `53d6ee9f`). Nothing deployed.

After the fix commits (`6d3c15ea` … `8bd9ec41`) were made, two reviewers who had not seen the changes reviewed them: one for security (`_raw/review-security.md`), one for functional correctness (`_raw/review-functional.md`). This document records what they found, what was changed in response, and the final verification run. Where it disagrees with documents 02–11, this document is newer and wins.

## 1. Review outcome

Neither review found a Critical or High defect in the changes. They found 7 Medium and 16 Low.

### Security review (REV-S)

| ID | Sev. | Finding | Response | Status |
|---|---|---|---|---|
| REV-S-01 | Medium | The new login lockout shared its counters with the change-password / change-e-mail re-authentication, so an anonymous attacker who knew a victim's e-mail could keep the login locked **and** stop the logged-in victim from rotating credentials. Confirmed on a real database. | Re-authentication now counts under `reauth:<userId>`; login failures no longer affect it and vice versa. 5 new tests failed before, pass after. Commit `9cc84479`. | FIXED & VERIFIED |
| REV-S-02 | Medium | Shared-host login response time revealed how many workspaces an e-mail belongs to (measured 215 / 432 / 887 / 1788 ms for 1 / 2 / 4 / 8) and distinguished "locked" from "wrong password". | Every failed shared-host login is padded to a fixed 2200 ms floor from request start; successes are not delayed. `9cc84479`. | FIXED & VERIFIED |
| REV-S-03 | Low | The raw-body mount for the webhook HMAC had no test; deleting it kept everything green. | New `integrations.rawBody.test.ts` pins position and paths and proves `rawBody` holds the exact bytes. `9cc84479`. | FIXED & VERIFIED (test-only) |
| REV-S-04 | Low | `documentUrl` rule rejected `uploads/ISM: Annual.pdf` and blocked re-saving records with legacy relative values. | Rule is now: reject backslashes, control characters, protocol-relative values and any scheme other than http/https; scheme-less relative references are accepted. `9cc84479`. | FIXED & VERIFIED |
| REV-S-05 | Low | The RBAC-03 change hid facility-less assigned work orders from their assignee; list and detail disagreed for inactive facilities. | One shared predicate for list, detail and search; a facility-less order is governed by assignment alone. 4 real-database tests. `9cc84479`. | FIXED & VERIFIED |
| REV-S-05b | Low | Secondary readers (comments, materials, time entries, documents, checklist writes) still refuse a facility-less assigned work order that list/detail/search now show. Pre-existing behaviour. | None. | IDENTIFIED — NOT FIXED |
| REV-S-06 | Low | The fail-closed guard in the tenant extension is unit-tested against a mocked `$extends` only (the reviewer confirmed the real chaining by hand). `findUnique` inside an interactive transaction cannot see its own uncommitted row (TEN-10) — still pinned with `it.fails`. | None. | IDENTIFIED — NOT FIXED |
| REV-S-07 | Low | Approved maintenance records can now be deleted only by SUPER_ADMIN, a role no tenant user can hold — in practice they are immutable. | UI no longer offers the action (`13afea91`). Whether tenant ADMINs should be able to delete approved history is an owner decision. | REQUIRES APPROVAL (product rule) |
| REV-S-08 | Low | Legacy bcrypt API-key hashes are not upgraded on successful verification. Production had 0 API keys at audit time. | None. | IDENTIFIED — NOT FIXED |
| REV-S-09 | Low | The admin sign-in failure audit write adds a small timing difference between existing and unknown admins. | None. | IDENTIFIED — NOT FIXED |
| REV-S-10 | Low | `shared:` (and now `reauth:`) rows inflate the failed-login counters shown in the admin analytics. | None. | IDENTIFIED — NOT FIXED |
| REV-S-11 | Low | Socket.IO now enforces the HTTP CORS allow-list; a web host missing from the production allow-list would silently lose realtime. Production configuration was not checked. | Covered by the post-deploy checklist (10). | IDENTIFIED — verify at deploy |
| REV-S-12 | Low | The new CI step reuses the main test database. No exposure on fork PRs. | None. | RECOMMENDATION ONLY |

### Functional review (REV-F)

| ID | Sev. | Finding | Response | Status |
|---|---|---|---|---|
| REV-F-01 | Medium | A rejected maintenance record left the part overdue with no new work order (the completed order still matched the dedupe key). | Dedupe no longer uses dates: generation is skipped only while a planned order is open or its maintenance record is `PENDING`. A rejected record regenerates exactly once. `9cc84479`. | FIXED & VERIFIED |
| REV-F-02 | Medium | The dedupe key used the editable `scheduledDate`: reschedule, complete, and a duplicate appeared while approval was pending. | Same change. The lead additionally removed "completed with no record blocks": a copy of production contained such a row, which would have wedged that part permanently. Real-database suite all green. | FIXED & VERIFIED |
| REV-F-03 | Medium | `WorkOrderAudit` rows are still missing for mobile start/pause/complete, soft delete and creation. | None (already recorded as the open part of DB-01). | IDENTIFIED — NOT FIXED |
| REV-F-04 | Medium | Report exporter default changed to en-US / no currency symbol for every tenant while the header date stayed `tr-TR`. | Defaults restored to the previous `tr-TR` / TRY output; the new parameters remain. FUN-I18N-04 stays open (needs a per-company locale/currency setting). `9cc84479`. | FIXED & VERIFIED |
| REV-F-05 | Medium | Delete icon still shown to tenant ADMINs on approved records, ending in a 403. | Hidden unless SUPER_ADMIN. `13afea91`. | FIXED & VERIFIED |
| REV-F-06 | Medium | One failed Kanban column request rendered "no work orders"; a CANCELLED filter gave an empty board; the list query still ran in Kanban mode. | Per-column error with retry; a filtered status without a column gets one; only the active view's queries run. `13afea91`. | FIXED & VERIFIED |
| REV-F-07 | Low | Cancel confirmation said the action is final; the API allows CANCELLED → DRAFT. | Reworded in 11 locales. There is no UI button for reopening — API only. `13afea91`. | FIXED & VERIFIED |
| REV-F-08 | Low | Webhook HMAC over raw bytes is a contract change for senders. | Documented in 08 and 10. | RECOMMENDATION ONLY |
| REV-F-09 | Low | Without `externalWOId` the webhook has no real idempotency. | None. | IDENTIFIED — NOT FIXED |
| REV-F-10 | Low | Newly defined `.btn-sm`, `.btn-outline`, `.icon-button`, `.table-card` restyle about 25 existing controls. | Three override conflicts fixed (`13afea91`); the rest needs a visual check in both themes. | IMPLEMENTED — AWAITING VERIFICATION |
| REV-F-11 | Low | The boot-time scheduler run is safe for work-order creation only; overdue/maintenance notifications can still duplicate when two processes run at once. | None. | IDENTIFIED — NOT FIXED |

### Behaviour changes added by the follow-up commits

- Failed logins on the shared host take at least 2.2 s.
- Planned-maintenance generation now considers only `PLANNED` work orders: an open corrective work order on the same part no longer suppresses the planned one.
- A completed planned work order with no maintenance record does not block the next cycle.
- Re-authentication failures are stored in `login_attempts` under `reauth:<userId>`.

## 2. Type hygiene

`node scripts/check-no-new-explicit-any.cjs --base 53d6ee9f` reported 47 new explicit `any` after the fix commits (this guard is a repository script, not a CI job). All 47 were replaced with real types in `9cc84479` / `13afea91`; the guard now passes.

## 3. Final verification (lead-run on `13afea91`, sandbox disabled, isolated local PostgreSQL)

| Check | Before (`53d6ee9f`) | After (`13afea91`) |
|---|---|---|
| Backend `tsc --noEmit` | 0 errors | 0 errors |
| Backend lint | 0 errors, 2 warnings | 0 errors, the same 2 warnings |
| Backend `npm run test` | 6767 passed, 7 failed (all environmental: 6 git-worktree state, 1 disposable-DB name), 142 skipped, 396 files | **7026 passed, 0 failed**, 162 skipped, 407 files (383 passed, 24 skipped) |
| Backend opt-in PostgreSQL suites (tenant negative HTTP, tenant Prisma operations, scheduler, webhook) | did not exist | 195 passed, 1 expected-fail (TEN-10 visibility defect) |
| Backend build | PASS | PASS |
| Migrations on an empty database (incl. `20261114120000_work_order_child_indexes`) | applied | applied |
| Shared build + tests | 70/70 | 70/70 |
| Frontend `tsc`, lint | 0 / 0 | 0 / 0 |
| Frontend tests | 2871 passed, 1 skipped (166 files) | 2944 passed, 1 skipped (173 files) |
| Frontend build | PASS | PASS |
| god-dashboard `tsc`, tests, build | PASS, 32/32 | PASS, 32/32 |
| Landing unit tests | 194/195 (the failure was the sandbox blocking a local port) | 205/205 |
| Landing build, release check, SEO check, performance budget | PASS | PASS |
| Landing Playwright e2e (incl. axe) | could not run in the sandbox | 146 passed, 4 skipped by design |
| `check:i18n-leak`, `check:page-identity`, `check:api-contract`, `check:raw-sql`, `check:upsert`, `check:ci-supply-chain`, `test:coverage-governance`, `check:document-scan-authority`, `test:document-malware-ops` | PASS | PASS |
| `check-no-new-explicit-any --base 53d6ee9f` | n/a | PASS |
| `check:ops-security` (312 Node tests + contract) | 221/312 in the sandbox (environmental) | 312/312 on the first full run; 311/312 on the final run — see below |

`scripts/tls-certificate-probe.test.cjs` ("bounded TLS probe returns certificate bytes on success") is timing-sensitive: it failed once in the final run while the machine was under load and passed 2 of 3 times when re-run alone. The audit did not touch it or the script it tests. Recorded as **TEST-NEW-01 (Low, flaky test, IDENTIFIED — NOT FIXED)**.

Still never run anywhere: the `mobile/` package, the AI contract suite, Docker image builds, a Trivy image scan, k6 load tests, the server-switch and PostgreSQL-upgrade Docker tests, end-to-end tests against a running full stack, coverage measurement, and CI itself on this branch (it runs for the first time when the pull request is opened).

## 4. Additions to the backlog (11)

| Priority | ID | Title |
|---|---|---|
| P1 | REV-F-03 / DB-01 (open part) | Write work-order history on mobile transitions, soft delete and creation |
| P1 | REV-S-07 | Decide who may delete approved maintenance records |
| P1 | REV-F-10 | Visual check of the newly styled buttons and admin tables in both themes |
| P2 | REV-S-05b | Make comments/materials/time entries/documents/checklists follow the same access rule as work-order detail for facility-less orders |
| P2 | REV-F-11 | De-duplicate overdue/maintenance notifications across processes |
| P2 | REV-F-09 | Require `externalWOId` (or derive a stable key) for webhook idempotency |
| P2 | REV-S-06 / TEN-10 | Test the fail-closed guard against the real extension; fix `findUnique` inside interactive transactions |
| P3 | REV-S-08, REV-S-09, REV-S-10, REV-S-12, TEST-NEW-01 | Legacy API-key upgrade on verify; admin sign-in timing; analytics counters; separate CI database for opt-in suites; flaky TLS-probe test |

## 5. First CI run on the pull request (PR #29) and what it caught

CI ran on this line for the first time when the pull request was opened (the `pull_request` trigger change, DEP-02, therefore works). Lint & type check, i18n parity, landing quality and the security scan passed. Three jobs failed; all three were fixed in follow-up commits and re-verified locally before pushing.

| Job | Cause | Fix | Local verification |
|---|---|---|---|
| Mobile Quality | Not caused by this branch: three advisories were published against `node-forge <= 1.4.2`, which `mobile/package.json` pinned through `overrides`; the dependency-audit gate would fail on the base branch too. | `a4c06b0b`: override and lock bumped to 1.4.3 (three lock lines; Expo chain untouched); the contract test that pins the version and the three digests that pin the package/lock were re-derived from the real 1.4.3 package. `lib/rsa.js` is byte-identical, so the DigestInfo contract holds. No exception was added. | mobile typecheck, lint, unit tests; contract tests 213/213; audit validator PASS; mobile e2e script tests 414/414 |
| Backend Tests | Tests passed. The patch-coverage policy failed: `config/tenantPrisma.ts` 61.5 % (critical source, minimum 90 %), `routes/facilities.ts` 46.2 % and `routes/workOrders.ts` 46.7 % (minimum 70 %) — those lines were exercised only by the opt-in PostgreSQL suites, which do not run in the coverage step. | `81a2654b`: 76 unit tests asserting the same behaviour. No production change. | gate script on the committed range: all three files 100 %, changed lines 376/390 (96.4 %), anti-gaming scan PASS, gate PASS |
| Frontend Tests | Tests passed. Changed-line coverage was 64.6 % (minimum 80 %), and the anti-gaming scan rejected a `test.skip` that limited the new landing axe scan to two viewports. | `311314f1`: about 55 behaviour tests; the skip was removed and the axe scan now runs on all six Playwright projects. No production change. | gate script on the committed range: changed lines 158/158, anti-gaming scan PASS, gate PASS; landing e2e 150 passed, 0 skipped |

The coverage gate could not be run before the pull request existed in the form CI runs it (it needs LCOV output from the coverage step and a committed range); it is now part of the local verification commands. The new unit tests were not mutation-checked (not run against deliberately broken code).

Updated counts after these commits (fixer-run, same environment): backend 7102 passed / 0 failed; frontend 2999 passed / 1 skipped.

Accepted, documented risk: an attacker who knows a user's e-mail can keep that user's shared-host login locked (up to about 24 h per cycle). This is the price of account lockout and replaces the previous, worse state (unbounded distributed password guessing). The durable answer is MFA for tenant users (AUTHN-05) and device-aware progressive delay.
