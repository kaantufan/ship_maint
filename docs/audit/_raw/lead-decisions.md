# Lead auditor decisions and overrides — 2026-11-14

This file is the tie-breaker. Where a raw audit file or a fixer report disagrees with it, this file wins.

## Baseline facts

- Audit branch: `audit/full-system-audit-20261114`, cut from `53d6ee9f` = tip of `codex/security-phase0-20261028` (open PR #19 into `main`). `main` (`ee017840`) is 686 commits behind that line. The audit PR targets `codex/security-phase0-20261028`, not `main`.
- Production runs commit `7c7cff49` of that branch (verified on host: release marker = git HEAD = frontend image label). `7c7cff49..53d6ee9f` changes only `mobile/`, one backend smoke test and one mobile e2e JSON.
- Owner statement (2026-11-14): no real customers yet; all 56 companies / 74 users in production are test accounts.
- Nothing was deployed. No production setting, firewall rule, DNS record, Cloudflare setting, database row or file was changed. Production access was read-only (SSH as the deploy user; Cloudflare and Hostinger dashboards; one read-only `pg_dump` restored into a local container).

## Commits on the audit branch

| Commit | Scope |
|---|---|
| `6d3c15ea` | ci: run on every pull request; execute opt-in Postgres suites |
| `f1f4b8b6` | fix(auth): AUTHN-01, 02, 04, 06, 08, 12 |
| `9ce0ba3f` | fix(security): AUTHN-03/TEN-09, APP-03 (backend), APP-04, 05, 06, 10, 11; raw-body mount for INT-03 |
| `04da1da5` | fix(tenant): TEN-01, 03, 04, 07, TEN-NEW-01, RBAC-03, APP-07/TEN-11; negative suite |
| `ab4e1779` | fix(maintenance): FUN-02, FUN-03/DB-11/DB-12, DB-01, DB-06, DB-09, INT-02, 03, 04, 05, FUN-I18N-04 (partial), quick wins |
| `2fc11c37` | fix(frontend): FUN-06, 07, 08, APP-03 (frontend), A11Y-01, 02, 03, 04, UX-04, UX-12 and smaller items |
| `8bd9ec41` | feat(landing): SEO-01, 02, 05, 06, 07, 08, 13, 14, 21, A11Y-14 |

## Status overrides (use these exact statuses)

| ID | Status | Note |
|---|---|---|
| INT-03 | IMPLEMENTED — AWAITING VERIFICATION | Done by the lead: raw body captured in `backend/src/index.ts` for the two webhook paths; HMAC over raw bytes in `routes/integrations.ts`; handler-level test passes. Not exercised end to end over HTTP. Changes the signing contract: senders must sign the exact bytes they send. |
| TEN-NEW-01 | FIXED & VERIFIED | Found by the negative suite; fixed by the lead (`routes/qrCodes.ts`, AND instead of spread); the two pinning tests were `it.fails`, turned red after the fix, and now run as normal passing tests (176 passed). Same-tenant cross-facility read, Medium. |
| APP-03 | FIXED & VERIFIED | Validator accepts http/https or the scheme-less `uploads/<name>` the certificate form submits; the first version rejected the latter and would have broken certificate creation. |
| APP-06 | FIXED & VERIFIED for `utils/encryption.ts`; IMPLEMENTED — AWAITING VERIFICATION for `services/mobileAttachmentService.ts` (tag length pinned by the lead; existing 133 tests pass; no dedicated truncated-tag test). |
| APP-10 | IMPLEMENTED — AWAITING VERIFICATION | Source-level test only. |
| DEP-02 | IMPLEMENTED — AWAITING VERIFICATION | `ci.yml` now triggers on every PR; proven only when the audit PR's CI runs. |
| AUTHN-06 / APP-01 | FIXED & VERIFIED (code) + verified on production | Seed guard in place. Counts-only query on production: seeded platform admin absent, zero `@demo.com` users. Residual: 1 of 2 platform admins has TOTP disabled (LIVE-13). |
| AUTHN-12 | FIXED & VERIFIED for tenant re-auth; `routes/admin.ts` impersonation re-auth is audited but still not counted by lockout — IDENTIFIED — NOT FIXED (Low). |
| DB-01 | FIXED & VERIFIED for status/assign/complete/approve in `workOrderService.ts`; work-order soft delete (`routes/workOrders.ts`) and mobile writers still write no history row — IDENTIFIED — NOT FIXED. |
| FUN-I18N-04 | IMPLEMENTED — AWAITING VERIFICATION (partial) | Exporter takes locale/currency; Company has no such fields; `routes/reports.ts:548` still hard-codes `tr-TR`. |
| FUN-07 | FIXED & VERIFIED up to the server cap | A status column with more than 100 work orders shows the first 100 plus a "showing N of M" line; lifting the cap needs a backend change. |
| RBAC-01 | RECOMMENDATION ONLY | Tenant ADMIN changing a facility's sector contradicts CLAUDE.md rule 6, but restricting it breaks onboarding. Recommendation: correct the rule text, keep behaviour. |
| All `LIVE-*` and `DRILL-*` | as written in `live-infra.md` and `restore-drill.md` | |

## New findings raised by the lead

| ID | Severity | Class | Finding | Status |
|---|---|---|---|---|
| DB-NEW-01 | Medium | Confirmed | On a copy of the production database `prisma migrate status` does not report a clean history: 25 pre-baseline migration rows exist in `_prisma_migrations` with no directory in the repo, and `migrate diff` shows schema drift. `migrate deploy` of the new index migration still applied in ~0.45 s. Must be understood before the next production deploy. | IDENTIFIED — NOT FIXED |
| FUN-NEW-01 | Medium | Potential | `frontend/src/pages/CertificateCreate.tsx` sets `documentUrl` to `uploads/<file name>` when a file is chosen. Whether the file itself is uploaded and retrievable under that reference was not traced; if not, certificates store a dead reference. | IDENTIFIED — needs verification |
| OPS-NEW-01 | Low | Confirmed | Branch `main` has no branch protection on GitHub. | REQUIRES APPROVAL (repository setting) |
| PERF-NEW-01 | Low | Confirmed | Frontend coverage ratchet baseline in `coverage-governance.json` is 14.07 % lines while measured coverage is 64.2 %: the gate would not notice a 50-point drop. | IDENTIFIED — NOT FIXED |
| CI-NEW-01 | Low | Confirmed | CI enables only 2 of the 22 pre-existing `*.postgres.test.ts` suites; the rest pass as skipped. The audit added a step for the 4 new suites only. | IDENTIFIED — NOT FIXED |

## Verified test numbers (lead-run, sandbox disabled, isolated local Postgres `pgvector 0.8.1-pg16`)

| Suite | Before (clean worktree at `53d6ee9f`) | After (audit branch) |
|---|---|---|
| Backend `npm run test` | 6767 passed, 7 failed, 142 skipped (396 files). All 7 failures are environmental: 6 in `ai/evaluation/releaseTrust*`/`ragEvaluator` (git-worktree state), 1 lease suite (disposable DB name prefix). | 6980 passed, 0 failed tests, 160 skipped (405 files); the lease suite fails at file level for the same DB-name reason and passes (with the mobile attachment suites, 135/135) when given a correctly named database. |
| Backend `tsc --noEmit` | 0 errors | 0 errors |
| Backend lint | 0 errors, 2 warnings | 0 errors, 2 warnings (same two, pre-existing) |
| Opt-in Postgres suites (tenant negative HTTP, tenant Prisma operations, scheduler, webhook) | did not exist | 187 passed + 1 expected-fail (documented `findUnique`-in-transaction visibility defect) |
| Migration `20261114120000_work_order_child_indexes` | — | applied on empty DB and on the production copy |
| Frontend / landing / shared / god-dashboard | see `baseline.md` | re-run in progress when this file was written — take the numbers from `09_TEST_RESULTS.md` once the lead fills them in; until then quote the fixer reports and label them "fixer-reported" |

## Product decisions sent to backlog (not defects to patch silently)

FUN-01 (SLA never attached to work orders), FUN-04 (no certificate/survey expiry evaluation or reminders), FUN-05 (operational e-mails and notification preferences not wired), FUN-09 (running-hour maintenance notifies but never creates a work order), INT-01 (outbound webhooks never fire), AUTHN-05 (no MFA for tenant users), AUTHN-07 (API-key lifecycle: no expiry default, no re-auth, survive user deactivation), TEN-06 (no PostgreSQL RLS — defence in depth), TEN-02 (composite tenant FKs), RBAC-05 (impersonation without tenant consent/visibility), god-dashboard (built in CI, deployed nowhere: decide adopt or delete), billing provider (none wired).

Open choice for the owner: a CANCELLED planned work order is not regenerated for the same cycle (a soft-deleted one is). One-line change if the opposite is wanted.

## Design directions (Phase 6) — canvas: https://claude.ai/artifact/XPxFmipkYbURzwTuugSkwC (private to the owner)

Each direction has three mock-ups on the canvas: landing page, fleet dashboard, platform admin. They were not visually reviewed after generation.

| | A — Chart Room | B — Bridge | C — Night Watch |
|---|---|---|---|
| Concept | Navigation-chart table and engine logbook: warm paper, ink-navy type, hairline rules, ledger-like data views | A ship's bridge: deep-navy command rail framing a bright cool working surface; evolution of the current "Nordic Light" theme | Dark-first instrument for the engine control room and bridge at night; colour only where a human must act |
| Colours | paper `#FBF8F1`, panel `#FFFDF8`, hairline `#DDD3BF`, ink navy `#14273D`, text `#22303F`, muted `#5A6370`, petrol `#0E5F7A`, brass `#8A520B`, ok `#1F6F47`, critical `#A8231C` | navy `#0B1E33`, raised navy `#132C47`, on-navy `#EEF3F8`/`#A9BBCD`, active on navy `#7FD3E6`, canvas `#F3F6F9`, panel `#FFFFFF`, border `#D5DEE8`, text `#142438`, muted `#55657A`, teal `#0A5A70`, ok `#0B7A55`, warning `#92400E`, critical `#B91C1C` | ground `#07121F`, panel `#0D1B2C`, raised `#13263B`, border `#22384F`, text `#E6EDF5`, muted `#9DB0C4`, sea-glass `#6CC4D4`, primary button inverted (`#E6EDF5` on `#07121F`), ok `#58C08F`, caution `#E5A93D`, alarm `#F2776E` |
| Type | Bricolage Grotesque / Hanken Grotesk / JetBrains Mono (already self-hosted on the landing site) | Inter Tight / Inter / JetBrains Mono (Inter already self-hosted in the app) | IBM Plex Sans / Plex Sans Condensed / Plex Mono |
| Layout | Light top bar, text-only left nav behind a hairline, ruled sections instead of cards, radius 3 px, no shadows, double rule under page titles | Filled navy left rail with grouped nav, white top bar, "needs attention" strip first, fleet status table, radius 8/6 px, one soft shadow level | Left rail of 48 px rows, readout tiles with large mono numerals, squared 2 px radius, no shadows, status chips as outlines, alarm rows only filled |
| Key interactions | Ledger rows as links, small-caps mono section labels, brass reserved for due-soon | Vessel switcher, attention strip as filters, per-vessel status row, confirm-by-typing for destructive admin actions | Day/Night switch, 48 px touch targets, top-edge status marker on tiles, alarm banner |
| Advantages | Unifies with the existing landing brand; most distinctive; landing needs least change | Closest to the owner's stated preference (deep navy, enterprise); maps onto the app's existing CSS-variable tokens; lowest cost and risk; one brand across landing, app and admin | Best fit for low-light, gloved, tablet use; strongest product identity |
| Disadvantages | Warm ground can read less "enterprise tech" in dashboards; dark theme must be designed separately; status colours on a warm ground need care | Least distinctive of the three; landing must be re-skinned from paper/amber to navy | Weak for office use, long reading, print and reports; highest contrast-discipline and implementation cost; a light office theme is still required |
| Implementation complexity | Medium (token values + two new font families in the app + component restyle from cards to rules) | Low (token values, navy rail, Inter Tight for headings; landing re-skin is the largest piece) | High (dark-first rework of every screen plus a second, light theme) |

Recommendation: **B — Bridge** as the system direction, with C's rules (inverted primary button, outline status chips, alarm-only fills, 48 px targets) adopted as the app's dark/night theme. No brand redesign was implemented; only accessibility and defect fixes went into the branch.
