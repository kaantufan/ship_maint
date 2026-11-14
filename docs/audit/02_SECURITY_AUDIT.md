# Neryth security audit

Audit branch `audit/full-system-audit-20261114`. Date of audit: 2026-11-14.

## 1. Scope, method and limits

### 1.1 Baseline

- The audit branch was cut from `53d6ee9f`, the tip of `codex/security-phase0-20261028` (open PR #19 into `main`). `main` (`ee017840`) is 686 commits behind that line. The audit PR targets `codex/security-phase0-20261028`, not `main`.
- Production runs commit `7c7cff49` of that branch (release marker, git HEAD and frontend image label agree on the host). `7c7cff49..53d6ee9f` changes only `mobile/`, one backend smoke test and one mobile e2e JSON, so the web and API runtime is the audited code.
- The owner states that there are no real customers yet: all 56 companies and 74 users in production are test accounts.
- Nothing was deployed. No production setting, firewall rule, DNS record, Cloudflare setting, database row or file was changed.

### 1.2 What was done, by method

| Method | What it covered |
|---|---|
| Static analysis (read-only review of the repository) | Authentication and sessions; authorization, RBAC and multi-tenant isolation; application vulnerabilities; dependencies and secrets; in-repo infrastructure (`Caddyfile`, `docker-compose.prod.yml`, Dockerfiles, `scripts/`, CI). |
| Scanners that ran | gitleaks on git history (2278 commits) and on the working tree: 108 and 85 hits, all triaged as test fixtures, runbook placeholders or code identifiers, 0 live secrets. semgrep (`p/owasp-top-ten`, `p/nodejs`, `p/typescript`) on 1261 backend, frontend, god-dashboard, shared, scripts and landing files plus 189 mobile files: 12 hits, 1 real, 11 false positive or benign. trivy filesystem scan for secrets and misconfiguration: 0 secrets, 7 misconfigurations. `npm audit --omit=dev` for root, backend, frontend, god-dashboard, shared, mobile and the Zapier integration: 0 Critical, 0 High. Two repository guard scripts (`check-raw-sql-scope.cjs`, `check-upsert-scope.cjs`). Two offline bcrypt micro-checks. |
| Tests that were run | Fixers ran new regression tests against the pre-fix code and against the fixed code on isolated local PostgreSQL databases. The lead re-ran the full backend suite and the four opt-in PostgreSQL suites on the audit branch (see 4.0). |
| Live verification, read-only | Public HTTP GETs against the production hosts; Cloudflare dashboard and Hostinger hPanel inspection through the owner's browser session; SSH as the deploy user after the owner added the current address to the firewall allow-list (read-only commands only, no secret or environment value read; one counts-only database query; one read-only `pg_dump` restored into a local container). |
| Restore drill | Newest off-site database backup decrypted and restored into an isolated local PostgreSQL container. |

### 1.3 What could not be checked

- The Trivy vulnerability scan did not run: the vulnerability database download failed in the sandbox with a TLS error (inspection by the sandbox proxy). The Node, Alpine, Chromium and Caddy layers and the built images are unscanned. This is not a clean result. `npm audit` only covers npm packages.
- No dynamic testing against production. No penetration test. Cloudflare, Hostinger and host state were observed, not probed.
- The object-storage account (`STORAGE_PROVIDER=s3`) was not accessible: bucket versioning, object lock and any second copy are unknown (DRILL-03).
- semgrep reported 23 scan errors (parse errors or timeouts) that were not examined, so semgrep coverage is below 100 %.
- Dev dependencies were not audited (`--omit=dev`).
- PostgreSQL privileges of the `neryth_app` role (grants, ownership) were not verified.
- Mobile services (about 10 000 lines) and several procurement, reporting and worker services were sampled, not read exhaustively. Mobile native code was reviewed at configuration level only. `scripts/deploy.sh` and `restore*.sh` were grepped for dangerous patterns, not read end to end.
- The cross-tenant negative suite does not cover every route (see section 5.3).
- Not tested: point-in-time recovery (WAL replay), restoring onto a fresh host with the application started against the restored database, object-storage content.
- INT-03 was not exercised end to end over HTTP (handler-level test only).
- Delivery of the host's degraded-backup alert mail could not be confirmed (no `msmtp` log).
- Whether the lead's final frontend, landing, shared and god-dashboard test runs passed: not part of this document. Numbers for those belong in `09_TEST_RESULTS.md`.

### 1.4 How this document was assembled

This document consolidates the raw audit and fix reports in `docs/audit/_raw/`. It does not re-audit. Where files disagree, `lead-decisions.md` wins; after it, later and more direct evidence wins (live host verification over repository-only inference; a fix report's own test output over its summary line). Status labels are limited to the six in this document's vocabulary. A finding is `FIXED & VERIFIED` only when a fix report or the lead states that a regression test failed before the fix and passed after, and a commit hash exists.

Status mapping for raw labels that are outside the vocabulary:

| Raw label | Used here |
|---|---|
| "IDENTIFIED", "IDENTIFIED — needs a fix in ...", "IDENTIFIED — needs verification" | `IDENTIFIED — NOT FIXED` (the qualifier is kept in the description) |
| "IDENTIFIED — durable fix REQUIRES APPROVAL", "IDENTIFIED — fix in ... REQUIRES APPROVAL", "IDENTIFIED — owner to enrol or deactivate" | `REQUIRES APPROVAL` |
| Findings in the audit files with no status: not fixed | `IDENTIFIED — NOT FIXED` |
| Same, but class "Optional" or marked as optional/recommendation | `RECOMMENDATION ONLY` |
| Same, but the only fix is in a protected file (`Caddyfile`, `docker-compose.prod.yml`, `Dockerfile.*`) and the raw file marks it as requiring approval | `REQUIRES APPROVAL` |
| Product-decision items listed by the lead | `IDENTIFIED — NOT FIXED`, note "product decision" |
| Split status (one ID, two statuses: AUTHN-12, APP-06) | The least favourable status; the split is in the description and the detail block |

### 1.5 Reconciliation decisions

| # | Conflict between inputs | Resolution |
|---|---|---|
| 1 | AUTHN-03 is Medium, TEN-09 (same issue) is Low. | Medium (higher). |
| 2 | INF-02 is Medium, LIVE-16 (same issue) is Low. | Medium. |
| 3 | INF-05 is Low, LIVE-04 (same issue) is Medium. | Medium. |
| 4 | TEN-08 is "Confirmed (unreachable today)", APP-08 (same issue) is "Potential". | Potential (no reachable path today). |
| 5 | `fix-tenant-rbac.md` says TEN-NEW-01 is not fixed and pinned with `it.fails`. The lead fixed it in `routes/qrCodes.ts`; the pinning tests turned red and now run as normal passing tests. | Lead: `FIXED & VERIFIED`, commit `04da1da5`. |
| 6 | `fix-tenant-rbac.md` reports 170 tests (167 passed, 3 expected-fail) in the two tenant suites. The lead's run of four opt-in suites reports 187 passed and 1 expected-fail. | Lead's numbers. The one remaining expected-fail is the TEN-10 transaction-visibility test. |
| 7 | `fix-apikey-hardening.md` says the `documentUrl` validator rejects `uploads/...`. The lead found that this would break certificate creation; the validator and its test now accept `uploads/<name>`. | Lead and current code. |
| 8 | `fix-functional-db.md` says INT-03 is not fixed and needs an `index.ts` change. | Lead: `IMPLEMENTED — AWAITING VERIFICATION` (commits `9ce0ba3f` and `ab4e1779`). |
| 9 | `sec-appvuln-infra.md` marks DEP-02 as an open potential finding. | Lead: `IMPLEMENTED — AWAITING VERIFICATION` (`6d3c15ea`). |
| 10 | `sec-authn.md` says AUTHN-06 would be Critical if the seeded account exists on production. | Lead verified on production by a counts-only query: absent. Status `FIXED & VERIFIED` per lead. The enrolment half and LIVE-13 stay open and are tracked separately. |
| 11 | AUTHN-12: `fix-auth.md` says fixed; the lead says tenant re-auth is fixed and admin impersonation re-auth is not. | Register shows `IDENTIFIED — NOT FIXED` (least favourable). |
| 12 | APP-06: the lead says `utils/encryption.ts` is verified and `mobileAttachmentService.ts` is implemented without a dedicated test. | Register shows `IMPLEMENTED — AWAITING VERIFICATION`. |
| 13 | LIVE-10 and LIVE-07 say the deployed commit and off-site state could not be confirmed without SSH. The later host section did confirm them. | Host-verified facts win. |
| 14 | `sec-appvuln-infra.md` describes append-only Backblaze B2 Object Lock backups as a strength. The host runs `BACKUP_OFFSITE_MODE=owner-mac-pull`; provider archival is disabled by policy. | Host facts win: the B2 Object Lock path is declared in the repository but not active in production. |
| 15 | `sec-authn.md` assumes self-registration is off by default (AUTHN-16). The host runs `SELF_REGISTRATION_MODE=evaluation`. The valid modes in code are `disabled` and `evaluation`. | AUTHN-16 is reachable in production. Severity not re-rated here (Low, as raised); flagged in the detail table. |
| 16 | `live-infra.md` LIVE-01 says the monitor mailed the degraded-backup state. The host table says delivery could not be confirmed. | Mail was sent through the local transport; delivery is unconfirmed. |
| 17 | `fix-auth.md` and `fix-apikey-hardening.md` report `tsc` and lint failures caused by other agents' in-flight files. | Lead's final run: `tsc` 0 errors, lint 0 errors and 2 pre-existing warnings. |
| 18 | DRILL-01 is described as having the same root cause as LIVE-01. | Kept as two rows: DRILL-01 adds the earlier month-long gap and the set inventory. Both are High. |

### 1.6 IDs referenced by the inputs that are not in this register

These belong to the functional, database, front-end, SEO and test deliverables, not to the security register. They are listed so that none is lost. DB-06 is the same issue as INT-04 and appears on that row.

| ID | Severity and class as given | Status as given | Security relevance |
|---|---|---|---|
| DB-NEW-01 | Medium, Confirmed | IDENTIFIED — NOT FIXED | On a copy of the production database `prisma migrate status` is not clean: 25 pre-baseline migration rows exist in `_prisma_migrations` with no directory in the repository, and `migrate diff` shows schema drift. Must be understood before the next production deploy. One of those rows is `20260211100000_add_rls_policies`; see 5.4. |
| CI-NEW-01 | Low, Confirmed | IDENTIFIED — NOT FIXED | CI enables 2 of the 22 pre-existing `*.postgres.test.ts` suites; the audit added a step for the 4 new suites only. |
| FUN-NEW-01 | Medium, Potential | IDENTIFIED — needs verification | Certificate form stores `uploads/<file name>`; whether the file is uploaded and retrievable was not traced. Related to APP-03. |
| PERF-NEW-01 | Low, Confirmed | IDENTIFIED — NOT FIXED | Frontend coverage ratchet baseline is 14.07 % while measured coverage is 64.2 %. |
| FUN-02, FUN-03, FUN-06, FUN-07, FUN-08, FUN-I18N-04, DB-01, DB-09, DB-11, DB-12, A11Y-*, UX-*, SEO-* | as in their own reports | as in lead-decisions | Functional, database, accessibility and landing fixes in commits `ab4e1779`, `2fc11c37`, `8bd9ec41`. |
| FUN-01, FUN-04, FUN-05, FUN-09, INT-01, billing provider, god-dashboard (deployed nowhere) | product decisions | backlog | Not security defects. Of these only INT-01 (outbound webhooks never fire) touches an integration surface. |

## 2. Summary

No Critical finding was raised. No exploitable cross-tenant read or write was found on the HTTP, socket, worker, API-key and RAG paths that were read, and the cross-tenant negative suite found no cross-tenant leak. Qualifications that the reader needs:

- TEN-01 (fixed) allowed a tenant ADMIN who already knew another tenant's FacilityType UUID to attach it to a facility and read its name and description back. The UUID is random and not enumerable.
- TEN-03 (fixed): three Prisma operations were not scoped by the tenant extension and returned or created rows in another tenant when called on the base extension. No production call site used them.
- TEN-NEW-01 (fixed) was a confirmed same-tenant cross-facility read. RBAC-03 (fixed) kept read access to work orders after facility revocation.
- Isolation is application-layer only: there is no PostgreSQL row-level security and about 60 relations carry single-column foreign keys (section 5).

High findings (7):

| ID | Finding | Status |
|---|---|---|
| AUTHN-01 | Shared-host login had no per-account lockout | FIXED & VERIFIED |
| INT-02 | CSRF middleware blocked the signed inbound webhook | FIXED & VERIFIED |
| INT-03 | Webhook HMAC computed over a re-serialised body | IMPLEMENTED — AWAITING VERIFICATION |
| INT-04 = DB-06 | Webhook work-order creation not idempotent or atomic | FIXED & VERIFIED |
| INT-05 | Turnstile verification had no timeout | FIXED & VERIFIED |
| LIVE-01 | Off-site backups stale for about 6 days | REQUIRES APPROVAL |
| DRILL-01 | Off-site copies missing for about a month and again for 5 days; same root cause as LIVE-01 | REQUIRES APPROVAL |

Counts before and after the fixes. "Raised" is the number of rows in the register. "Open after fixes" is every row that is not `FIXED & VERIFIED` (it includes `IMPLEMENTED — AWAITING VERIFICATION`). Fixes did not change any severity. Rows with split status are counted under the least favourable status.

| Severity | Raised (before fixes) | FIXED & VERIFIED | Open after fixes |
|---|---|---|---|
| Critical | 0 | 0 | 0 |
| High | 7 | 4 | 3 |
| Medium | 25 | 7 | 18 |
| Low | 46 | 9 | 37 |
| Info | 2 | 0 | 2 |
| Total | 80 | 20 | 60 |

Status by severity after the fixes (before the fixes all 80 were open):

| Severity | FIXED & VERIFIED | IMPLEMENTED — AWAITING VERIFICATION | IDENTIFIED — NOT FIXED | BLOCKED — ACCESS REQUIRED | REQUIRES APPROVAL | RECOMMENDATION ONLY | Total |
|---|---|---|---|---|---|---|---|
| Critical | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| High | 4 | 1 | 0 | 0 | 2 | 0 | 7 |
| Medium | 7 | 1 | 6 | 1 | 8 | 2 | 25 |
| Low | 9 | 2 | 20 | 0 | 5 | 10 | 46 |
| Info | 0 | 0 | 1 | 0 | 0 | 1 | 2 |
| Total | 20 | 4 | 27 | 1 | 15 | 13 | 80 |

Everything that is `REQUIRES APPROVAL` needs an owner action on a protected file or an external system (section 7). No fix was deployed; "fixed" means fixed in the audit branch.

## 3. Findings register

Sorted by severity, then ID. A row with two IDs is one issue found twice; "=" means identical, "≈" means overlapping. Class values: Confirmed, Potential, Architectural risk, Optional. Findings that were verified by a test after the audit keep the class given in the audit unless noted in section 4.

| ID | Severity | Class | Component | One-line description | Status |
|---|---|---|---|---|---|
| AUTHN-01 | High | Architectural risk | `routes/auth.ts` shared-host login | Shared-host login (the production login host) recorded no failed attempts and had no per-account lockout; guessing was bounded only by Turnstile and an in-memory per-IP limiter. | FIXED & VERIFIED |
| DRILL-01 | High | Confirmed | Off-site backup (owner-Mac pull) | No off-site copies from 6 Oct to 5 Nov and from 9 to 13 Nov; each gap coincides with the owner's address leaving the UFW SSH allow-list. Same root cause as LIVE-01. | REQUIRES APPROVAL |
| INT-02 | High | Confirmed | `middleware/csrf.ts`, inbound integration webhook | CSRF check rejected the HMAC-signed `webhook/receive` request (403) before the signature was checked, so the endpoint never worked for a cookie-less sender. | FIXED & VERIFIED |
| INT-03 | High | Confirmed | `routes/integrations.ts`, `index.ts` | HMAC was computed over `JSON.stringify` of the sanitised body, not over the bytes the sender signed. Now computed over raw bytes; changes the signing contract. | IMPLEMENTED — AWAITING VERIFICATION |
| INT-04 = DB-06 | High | Confirmed | `routes/integrations.ts` | Inbound `CREATE_WORK_ORDER` was not idempotent or atomic: replay key consumed before processing, work order and mapping created in two statements; duplicates and lost work orders. | FIXED & VERIFIED |
| INT-05 | High | Confirmed | `services/turnstileService.ts` | Turnstile siteverify had no timeout; a slow Cloudflare hung tenant login, registration and admin login. | FIXED & VERIFIED |
| LIVE-01 | High | Confirmed | Off-site backup, UFW SSH allow-list | Off-site backups stale since 2026-11-08 22:25 (about 6 days): the owner-Mac pull needs a manually maintained source-IP allow-list. Owner re-allowed the address on 2026-11-14; it will break at the next change. | REQUIRES APPROVAL |
| APP-01 = AUTHN-06 | Medium | Potential | `backend/prisma/seed.ts`, `routes/adminAuth.ts` | Dev seed creates a platform admin and demo users with literal passwords and had no production guard; admin TOTP enrolment is password-only until first enrolment. Production check: seeded admin absent, 0 demo users. Guard added; enrolment race not fixed. | FIXED & VERIFIED |
| AUTHN-02 | Medium | Confirmed | `services/workspaceLoginService.ts` | Every shared-host login did 8 bcrypt-12 compares (about 1.9 s of CPU on the single JS thread) for any email. | FIXED & VERIFIED |
| AUTHN-03 = TEN-09 | Medium | Confirmed | `middleware/apiKeyAuth.ts`, `routes/apiKeys.ts` | API-key bcrypt hash covered only 72 bytes: 18 of 64 secret hex chars verified, 12 stored in clear. New keys use SHA-256; existing keys stay weak until rotated. | FIXED & VERIFIED |
| AUTHN-04 | Medium | Confirmed | `routes/adminAuth.ts` | No durable audit record for platform-admin sign-in, failure or recovery-code use. Admin side fixed; tenant-side LOGOUT, PASSWORD_CHANGE and PASSWORD_RESET activity rows not implemented. | FIXED & VERIFIED |
| AUTHN-05 | Medium | Architectural risk | Tenant authentication | No MFA for any tenant user including ADMIN; `User.twoFactor*` columns are unused; CLAUDE.md claims TOTP. Product decision. | IDENTIFIED — NOT FIXED |
| AUTHN-07 | Medium | Architectural risk | `routes/apiKeys.ts`, `apiKeyAuth.ts` | API keys survive password change, logout-all and user deactivation, may never expire, and are minted without re-authentication. Product decision. | IDENTIFIED — NOT FIXED |
| DEP-01 | Medium | Potential | `Dockerfile.backend`, `Dockerfile.frontend`, `ci.yml` | Node base image pinned at 22.13.0 (Dec 2024); later 22.x security releases and Alpine/Chromium patches are not picked up. Vulnerability scan did not run. | REQUIRES APPROVAL |
| DEP-02 | Medium | Potential | `.github/workflows/ci.yml` | CI did not run on pull requests to the real integration line (PRs #20-#27 merged without checks). Trigger widened to every PR; proven only when the audit PR's CI runs. | IMPLEMENTED — AWAITING VERIFICATION |
| DRILL-02 | Medium | Confirmed | Owner-Mac recovery tooling | After a successful pull the validation step fails (`OWNER_MAC_RECOVERY_REFUSED`, gpg-agent socket missing); no validation marker, so the host keeps reporting the off-site copy as unacknowledged. | IDENTIFIED — NOT FIXED |
| DRILL-03 | Medium | Potential | Object-storage backup coverage | Production uses `STORAGE_PROVIDER=s3`; the uploads archive (about 112 KB, legacy volume only) does not cover documents, manuals and photos in the bucket. Bucket versioning, object lock and copies unverified. | BLOCKED — ACCESS REQUIRED |
| INF-01 ≈ LIVE-03 | Medium | Architectural risk | `Caddyfile` origin gate, UFW | Origin gate trusts Cloudflare IP ranges only (no Authenticated Origin Pulls, no shared secret); UFW allows 80/443 from any source; the origin completes TLS for anyone. L7 abort verified. | REQUIRES APPROVAL |
| INF-02 = LIVE-16 | Medium | Confirmed | `docker-compose.prod.yml` | Container hardening exists only on ClamAV; backend, worker, Caddy, Postgres and Redis have no read-only rootfs, `cap_drop` or `no-new-privileges`; one flat network; Caddy runs as root and holds the DNS API token. | REQUIRES APPROVAL |
| INF-05 = LIVE-04 | Medium | Architectural risk | `admin.` host, Cloudflare | Platform-admin console is reachable from the whole internet; no Cloudflare Access or network restriction; protection is application login only. | REQUIRES APPROVAL |
| LIVE-02 | Medium | Confirmed | DNS (`_dmarc`) | DMARC is `p=none` on the apex and on the invitations sub-domain; spoofed mail in Neryth's name (invitations, password resets) is not rejected by receivers. | REQUIRES APPROVAL |
| LIVE-07 | Medium | Architectural risk | Control plane | Single points of failure: one Cloudflare super-admin identity, one Hostinger account with root-reset and console power, one VPS; provider backups weekly only. | RECOMMENDATION ONLY |
| LIVE-11 | Medium | Confirmed | systemd units on host | Three units permanently failed: `neryth-wal-archive` and `neryth-pitr-base` (exit 78, `BACKUP_OFFSITE_MODE` is not `b2`), `neryth-monitor` (exit 1 since 2026-11-09, because of LIVE-01). Red units hide real failures. | REQUIRES APPROVAL |
| LIVE-12 | Medium | Confirmed | Host OS | Reboot pending for a kernel and `libc6` security update; 40 upgradable packages; automatic reboot disabled; uptime 27 days. | REQUIRES APPROVAL |
| LIVE-13 | Medium | Confirmed | Platform admin accounts | One of two platform-admin accounts has TOTP disabled; by AUTHN-06 it can complete enrolment with the password alone, so it is single-factor today. | REQUIRES APPROVAL |
| RBAC-01 | Medium | Potential | `routes/facilities.ts`, `config/rbac.ts` | Tenant ADMIN can set a facility's sector; CLAUDE.md rule 6 says only SUPER_ADMIN. Restricting it breaks onboarding; recommendation is to correct the rule text. | RECOMMENDATION ONLY |
| RBAC-03 | Medium | Confirmed | `routes/workOrders.ts`, `routes/search.ts` | After facility revocation a user kept read access to work orders still assigned to them (list and detail). | FIXED & VERIFIED |
| RBAC-05 | Medium | Architectural risk | `routes/admin.ts` impersonation | God impersonation has no tenant consent, no reason field, is not read-only, and leaves audit rows invisible to the tenant. Product decision. | IDENTIFIED — NOT FIXED |
| TEN-02 | Medium | Architectural risk | `prisma/schema.prisma` | About 60 tenant relations have single-column foreign keys; tenant binding exists only in application code. Product decision. | IDENTIFIED — NOT FIXED |
| TEN-03 | Medium | Confirmed | `config/tenantPrisma.ts` | Tenant extension had no handler for `findFirstOrThrow`, `findUniqueOrThrow` and `createManyAndReturn`; all three crossed tenants in a test. No production call site used them. Class was Potential in the audit; reproduced by a test. | FIXED & VERIFIED |
| TEN-06 | Medium | Architectural risk | PostgreSQL | No row-level security; isolation is a single application layer. Product decision. | IDENTIFIED — NOT FIXED |
| TEN-NEW-01 | Medium | Confirmed | `routes/qrCodes.ts` | QR facility check was bypassed for every non-admin: same-tenant cross-facility read of facility, system and part names. Found by the negative suite. | FIXED & VERIFIED |
| APP-02 | Low | Architectural risk | `services/reporting/pdfGenerator.ts`, `workers/pdfWorker.ts` | PDF renderer runs Chromium with `--no-sandbox`, JavaScript on and no request filtering; a `custom` job type renders raw HTML. No user-controlled path today. | IDENTIFIED — NOT FIXED |
| APP-03 | Low | Confirmed | `middleware/validators.ts`, certificate and survey detail pages | `documentUrl` accepted any scheme and was rendered as a link. Backend validator and frontend link guard added. | FIXED & VERIFIED |
| APP-04 | Low | Confirmed | `socket/socketServer.ts` | Socket.IO accepted any origin (comment claimed otherwise) and accepted the token in the query string. | FIXED & VERIFIED |
| APP-05 | Low | Confirmed | `index.ts` JSON parser | 10 MB JSON body parsed before authentication while the effective cap was 500 KB. | FIXED & VERIFIED |
| APP-06 | Low | Confirmed | `utils/encryption.ts`, `services/mobileAttachmentService.ts` | AES-GCM decrypt did not pin tag or IV length. `encryption.ts` verified; `mobileAttachmentService.ts` tag pinned without a dedicated test. | IMPLEMENTED — AWAITING VERIFICATION |
| APP-07 = TEN-11 | Low | Confirmed | `routes/qrCodes.ts` | Authenticated QR images were sent with `Cache-Control: public`. | FIXED & VERIFIED |
| APP-08 = TEN-08 | Low | Potential | `utils/bullboard.ts` | Queue-admin routes are gated by the tenant ADMIN role on all-tenant queues; unreachable today (no `authenticate`, shadowed by 404 handler); would be cross-tenant if "fixed" naively. | IDENTIFIED — NOT FIXED |
| APP-09 | Low | Optional | `routes/godDashboard.ts` | Admin list endpoints pass raw `req.query` values to Prisma `where` (operator injection); platform admins only. | RECOMMENDATION ONLY |
| APP-10 | Low | Confirmed | `index.ts` CORS | Scheme-blind origin matching and a database lookup per unknown origin before rate limiting. Scheme now required; negative cache not done. | IMPLEMENTED — AWAITING VERIFICATION |
| APP-11 | Low | Optional | `middleware/sanitize.ts` | Path-traversal filter was not recursive (`....//` became `../`). | FIXED & VERIFIED |
| AUTHN-08 | Low | Confirmed | `routes/auth.ts` | Distinct codes `COMPANY_INACTIVE`, `ACCOUNT_REJECTED`, `ACCOUNT_PENDING` were returned before the password check (account-state oracle). | FIXED & VERIFIED |
| AUTHN-09 | Low | Architectural risk | `docker-compose.prod.yml`, `routes/auth.ts`, `middleware/csrf.ts` | Auth cookies default to `Domain=.neryth.com` (set in production); double-submit CSRF token is unsigned and not rotated at login. | IDENTIFIED — NOT FIXED |
| AUTHN-10 | Low | Architectural risk | `index.ts`, `Caddyfile` | Per-IP limiters are in memory (reset on restart); `req.ip` trusts `CF-Connecting-IP` (safe only behind Caddy); Cloudflare gate is IP-range only (overlaps INF-01). | IDENTIFIED — NOT FIXED |
| AUTHN-11 | Low | Confirmed | `routes/adminAuth.ts` | "Remember device" login mints a fresh step-up with the password only, so impersonation and tenant suspension skip TOTP for 7 days. Design trade-off. | IDENTIFIED — NOT FIXED |
| AUTHN-12 | Low | Confirmed | `routes/auth.ts`, `routes/admin.ts` | Re-authentication endpoints did not feed lockout counters. Tenant change-password and change-email fixed; admin impersonation re-auth (`admin.ts:1076`) is not counted. | IDENTIFIED — NOT FIXED |
| AUTHN-13 | Low | Optional | `socket/socketServer.ts`, `routes/notificationStream.ts` | Socket CORS `*` and `query.token` (fixed under APP-04); no per-user cap on SSE streams (not done). | RECOMMENDATION ONLY |
| AUTHN-14 | Low | Optional | `services/authService.ts` and token services | One `JWT_SECRET` backs five token families; user access JWT has no `iss` or `aud`. No confusion path found. | RECOMMENDATION ONLY |
| AUTHN-15 | Low | Optional | `routes/admin.ts`, `middleware/auth.ts` | Admin deactivate or role change does not revoke sessions or trusted devices; impersonation survives god logout (15 min). | RECOMMENDATION ONLY |
| AUTHN-16 | Low | Potential | `routes/registration.ts` | Self-registration pre-hijack: an attacker-chosen password is bound to a victim's email. Production runs `SELF_REGISTRATION_MODE=evaluation`, so the feature is reachable. | IDENTIFIED — NOT FIXED |
| AUTHN-17 | Low | Optional | `utils/passwordPolicy.ts` | Tenant password policy: 8 characters minimum, no breached or common-password check. | RECOMMENDATION ONLY |
| DEP-03 | Low | Confirmed | Backend npm dependencies | Advisories in `archiver`/`minimatch` and `fast-xml-parser` (via AWS SDK); not reachable. | IDENTIFIED — NOT FIXED |
| DEP-04 | Low | Confirmed | `god-dashboard` `react-router` 6.30.6 | Two advisories; not reachable (static navigation, no SSR); `god-dashboard` is not deployed. | IDENTIFIED — NOT FIXED |
| DEP-05 | Low | Optional | `mobile` npm dependencies | 17 low or moderate advisories, all in build tooling that does not ship in the app. | RECOMMENDATION ONLY |
| DEP-06 | Low | Confirmed | `.github/dependabot.yml`, `ci.yml` | Dependabot covers GitHub Actions only (no npm, no Docker); CI audits only backend, frontend and Zapier; no image scan, gitleaks or CodeQL. | IDENTIFIED — NOT FIXED |
| DEP-07 | Low | Optional | `.mcp.json` | Developer MCP servers run unpinned via `npx -y` and a Postgres MCP is wired to the production database through the tunnel. | RECOMMENDATION ONLY |
| DRILL-04 | Low | Confirmed | Owner Mac recovery key | The recovery private key has no passphrase; anyone with access to the Mac user account can decrypt all backups. FileVault is the only protection. | RECOMMENDATION ONLY |
| DRILL-05 | Low | Confirmed | `scripts/restore-offsite.sh` | The script supports only the Backblaze path; the procedure actually needed (owner-Mac path) is neither scripted nor documented as a runbook. | IDENTIFIED — NOT FIXED |
| INF-03 | Low | Confirmed | `docker-compose.prod.yml` | Secrets delivered as plain environment variables; Redis password on the command line; worker receives secrets it may not need. | REQUIRES APPROVAL |
| INF-04 | Low | Confirmed | `Caddyfile` | No request-body cap, no access log, broad `connect-src` (`wss:`) and `style-src 'unsafe-inline'`. | REQUIRES APPROVAL |
| INF-06 | Low | Potential | Backup and PITR evidence | No signed restore or PITR drill evidence in the repository; WAL archive is a host-local volume. A logical restore drill now exists; PITR and the RPO statement are still open. | IDENTIFIED — NOT FIXED |
| INF-07 | Low | Optional | Ops scripts, Dockerfiles, compose | Unpinned `redis:7-alpine`; unpinned Go modules in the Caddy build; nine ops scripts `source` the `.env` file unsafely; eval-runner image runs as root. | RECOMMENDATION ONLY |
| LIVE-05 | Low | Confirmed | Cloudflare DNS | Dangling staging record pointing at an inactive tunnel (HTTP 530). | REQUIRES APPROVAL |
| LIVE-06 | Low | Confirmed | `security.txt` | The app host and the landing host publish different `security.txt` policies; the app one advertises pages whose existence was not confirmed. | IDENTIFIED — NOT FIXED |
| LIVE-08 | Low | Potential | Cloudflare Bot Fight Mode | Zone-wide Bot Fight Mode may challenge the mobile app and API-key or Zapier clients of `/api`. Needs a check of Cloudflare security events. | IDENTIFIED — NOT FIXED |
| LIVE-14 | Low | Confirmed | PostgreSQL settings | `shared_buffers=128MB` on a 16 GB host and `statement_timeout=0`; a runaway query has no ceiling. | RECOMMENDATION ONLY |
| LIVE-15 | Low | Confirmed | Host UFW, deploy directory | SSH allow-list holds 11 single-address entries, most stale; two older `.env.bak-*` secret copies sit in the deploy directory. | REQUIRES APPROVAL |
| OPS-NEW-01 | Low | Confirmed | GitHub repository settings | Branch `main` has no branch protection. | REQUIRES APPROVAL |
| RBAC-02 | Low | Potential | `routes/workOrders.ts`, `workOrderService.ts` | Any facility-assigned TECHNICIAN can move any work order through its lifecycle (release, cancel, reopen). Product decision (raw audit). | IDENTIFIED — NOT FIXED |
| RBAC-04 | Low | Confirmed | `routes/checklists.ts`, `checklistService.ts` | Checklist templates and responses are readable by REQUESTER and VIEWER, including who submitted them. | IDENTIFIED — NOT FIXED |
| RBAC-06 | Low | Confirmed | `routes/godDashboard.ts` | God routes use an exact `PLATFORM_ADMIN` check that bypasses the permission matrix; SUPER_ADMIN cannot use them. | IDENTIFIED — NOT FIXED |
| RBAC-07 | Low | Confirmed | `config/rbac.ts`, `rbac-matrix.test.ts` | Role-hierarchy helpers and their tests assert constants, not route enforcement; false assurance for rules 6, 7, 8. | IDENTIFIED — NOT FIXED |
| TEN-01 | Low | Confirmed | `routes/facilities.ts` | Cross-tenant foreign-key injection through `facilityTypeId` on facility create and update. | FIXED & VERIFIED |
| TEN-04 | Low | Confirmed | `backend/scripts/check-raw-sql-scope.cjs` | Raw-SQL scope guard matched only the `...Unsafe` variants, so tagged-template queries on tenant tables were not checked. | FIXED & VERIFIED |
| TEN-05 | Low | Confirmed | `routes/index.ts`, certificates, surveys, compliance | Sector feature gate is keyed to the caller-supplied facility, not to the resource: entitlement bypass only. | IDENTIFIED — NOT FIXED |
| TEN-07 | Low | Confirmed | `routes/workOrders.ts` | Work-order create accepted an unvalidated client `id`: non-UUID ids accepted; foreign id collision returned 500 (existence oracle). | FIXED & VERIFIED |
| TEN-10 | Low | Potential | `config/tenantPrisma.ts` | `findUnique` override reads through the base client. Verified: cannot return another tenant's row; inside an interactive transaction it cannot see that transaction's uncommitted rows. | IDENTIFIED — NOT FIXED |
| LIVE-09 | Info | Confirmed | Hostinger plan | VPS plan expires 2026-12-05; auto-renew is on. Confirm the payment method; expiry would take production down. | RECOMMENDATION ONLY |
| LIVE-10 | Info | Confirmed | Git branches | `main` is 686 commits behind the release line; the deployable line is not `main`. (Deployed commit was later confirmed on the host.) | IDENTIFIED — NOT FIXED |

## 4. Finding details

### 4.0 Verification legend

- **Before (fixer-reported)**: the fixer put the pre-fix file back from `git show HEAD:<path>`, ran the new tests, then restored the fix. The lead did not repeat these before-runs.
- **LR-A** (lead-run): backend `npm run test` on the audit branch with isolated local Postgres (`pgvector 0.8.1-pg16`): 6980 passed, 0 failed tests, 160 skipped, 405 files. One lease suite fails at file level because of the disposable database name prefix and passes (together with the mobile attachment suites, 135/135) when given a correctly named database. Baseline before the audit at `53d6ee9f`: 6767 passed, 7 failed (all environmental), 142 skipped. `tsc --noEmit` 0 errors and lint 0 errors (2 pre-existing warnings) before and after.
- **LR-B** (lead-run): the four opt-in Postgres suites (tenant negative HTTP, tenant Prisma operations, scheduler, webhook): 187 passed, 1 expected-fail (TEN-10 transaction visibility). CI now runs these four suites (commit `6d3c15ea`), but that has not yet executed.
- Where a block says "fixer-reported" for a pass-after, the lead did not re-run that specific file outside LR-A or LR-B.
- Commits: `6d3c15ea` CI; `f1f4b8b6` authentication; `9ce0ba3f` application hardening; `04da1da5` tenant isolation and negative suite; `ab4e1779` maintenance, webhook, Turnstile; `2fc11c37` frontend.

### 4.1 High

#### AUTHN-01
- **Finding ID:** AUTHN-01
- **Severity:** High
- **Affected component:** `backend/src/routes/auth.ts` `POST /login`, `!req.tenantId` branch (lines 279-331 at audit time); `backend/src/services/authService.ts` `checkAccountLock`, `recordLoginAttempt`.
- **Evidence and reproduction conditions:** `app.<domain>` skips tenant resolution (`tenantResolver.ts:65-69`) and is the production login host. `workspaceLoginService.prepare` verified the password first; a wrong password ended in a 401 at `auth.ts:287-293` with no `recordLoginAttempt` and no `checkAccountLock` (the lock check at line 309 ran only after a correct password). `auth.test.ts:3353` asserted this on purpose. Preconditions: a pool of source addresses, a Turnstile-solving service, a known or guessed email. Remaining brakes were Turnstile and `tenantLoginLimiter` (20 per 15 min per IP, in memory).
- **Business impact:** unbounded distributed password guessing against any tenant user including ADMIN, which reaches API-key minting (AUTHN-07). Tenant-host and mobile paths already had account ceilings, so the busiest door was the weakest.
- **Root cause:** lockout is keyed by (email, companyId) and the shared host has no company until the password verifies.
- **Implemented remediation:** `f1f4b8b6`: `backend/src/routes/auth.ts`, `backend/src/services/authService.ts` (company parameter widened to `string | null`). Lock check and failure recording under the namespace `shared:<email>` with `companyId = null`; a locked identity gets the same generic 401 after one dummy-hash compare; identifiers that are not valid emails record nothing. Existing lockout policy reused unchanged (5 per 15 min, 10 per 1 h, 20 per 24 h per email and source network; 30 per 1 h and 100 per 24 h account-wide).
- **Verification method:** `routes/auth.test.ts` `describe('shared-host lockout (AUTHN-01)')`, 6 tests (including `locks after five failures from one network using the real lock evaluation order`, `refuses a locked shared identity before any password work, with the same generic 401`, `does not record attempts for identifiers that are not a valid email`); `services/authService.test.ts`, 2 tests (these two pass on old code at runtime; the type change is what `tsc` enforces). Before (fixer-reported): 5 AUTHN-01 tests failed (`expected "vi.fn()" to be called 5 times, but got 0 times`, and similar). After: LR-A. Real-database check by the fixer against a local database: 5 failures from one network locked that network for that email, another network and the tenant namespace were not locked.
- **Remaining risk:** the account-wide ceiling lets an attacker with several source networks and Turnstile solving lock a victim's shared-host login for up to about 24 h (the same exposure exists on the tenant host and mobile). A locked user sees the generic "Invalid credentials" with no retry hint, by design. A failed attempt on any valid email inserts one `login_attempts` row (pruned after 30 days). Limiters stay in memory (AUTHN-10).
- **Status:** FIXED & VERIFIED

#### DRILL-01
- **Finding ID:** DRILL-01
- **Severity:** High (same root cause as LIVE-01)
- **Affected component:** owner-Mac pull of the encrypted backup set (launchd job `com.neryth.owner-backup-pull`); UFW SSH allow-list on the production host.
- **Evidence and reproduction conditions:** the off-site folder holds sets for 4 Oct, 5 Oct, 6 Nov, 7 Nov, 8 Nov and 14 Nov only. Off-site copies are missing from 6 Oct to 5 Nov and from 9 to 13 Nov (`restore-drill.md`). Each gap coincides with the owner's address leaving the UFW SSH allow-list. Occurs whenever the owner's egress address changes.
- **Business impact:** while a gap lasts, every current backup exists only on the production VPS. Loss of the host or of the Hostinger account in that window loses everything newer than the last off-site set.
- **Root cause:** a pull-based backup path that depends on a manually maintained source-address allow-list.
- **Implemented remediation:** none. Interim only: the owner re-allowed the current address on 2026-11-14 and the pull then succeeded (set `scheduled_20261114_003013`, first successful pull since 2026-11-08).
- **Verification method:** directory inventory of the off-site folder and the Mac-side job log (lead, read-only on the owner's Mac).
- **Remaining risk:** recurs at the next address change. Durable fix is a transport that does not depend on an address allow-list (section 7, item 12). Also see DRILL-02.
- **Status:** REQUIRES APPROVAL

#### INT-02
- **Finding ID:** INT-02
- **Severity:** High
- **Affected component:** `backend/src/middleware/csrf.ts` (`CSRF_EXEMPT_ROUTES`); `POST /api/integrations/webhook/receive` and `/api/v1/integrations/webhook/receive` (`routes/integrations.ts:282`).
- **Evidence and reproduction conditions:** the route was not in the exempt list (`csrf.ts:22-42`) and the external-API exemption covers only `/api/external`. A sender with only `X-Neryth-Signature` and no cookie received 403 "CSRF token missing". Reproduce with a signed POST without cookies. A header comment in `integrations.ts` claimed the opposite.
- **Business impact:** the inbound integration could not work; the only authentication that route has (HMAC) was never reached.
- **Root cause:** the path was missing from the exact method-and-path exempt list.
- **Implemented remediation:** `ab4e1779`: `backend/src/middleware/csrf.ts` (two exact entries), `csrf.test.ts`, `routes/integrations.test.ts`; header comment corrected.
- **Verification method:** `csrf.test.ts`: both paths pass with no cookie; `/webhook/receive/extra`, `/api/v1/integrations/webhook` and `/api/v1/integrations/facilities/f1/integrations` still return 403. `integrations.test.ts` runs `csrfProtection` then the real handler: CSRF passes, no signature gives 401, wrong signature gives 401, no work order created. Before (fixer-reported): 4 tests failed (2 per file). After: LR-A.
- **Remaining risk:** one more unauthenticated-by-CSRF path; it is protected by HMAC, a replay guard and a 60 per minute per IP limiter. Not exercised end to end over HTTP.
- **Status:** FIXED & VERIFIED

#### INT-03
- **Finding ID:** INT-03
- **Severity:** High
- **Affected component:** `backend/src/routes/integrations.ts` (HMAC, `:334-337` at audit time); `backend/src/index.ts` body parsing; `backend/src/middleware/sanitize.ts:144-175`.
- **Evidence and reproduction conditions:** the HMAC was computed over `JSON.stringify(req.body)` after `express.json` and `sanitizeInput` had rewritten strings and keys (angle brackets, trimming, `../`). A sender that signs its raw bytes validated only when its payload already equalled the canonical re-serialisation of the sanitised body.
- **Business impact:** legitimate signed deliveries failed unpredictably; the verified content was not the content the sender signed.
- **Root cause:** no raw body was available for this route.
- **Implemented remediation:** `9ce0ba3f`: `backend/src/index.ts` mounts a route-specific `express.json` with a `verify` hook that keeps `rawBody` for the two webhook paths. `ab4e1779`: `backend/src/routes/integrations.ts` computes the HMAC over `rawBody`. The handler still processes the sanitised body.
- **Verification method:** `routes/integrations.test.ts` `verifies the HMAC over the raw request bytes, not the re-serialised body (INT-03)` (handler-level). The lead reports it passes. No before-run is recorded for this test and it was not exercised end to end over HTTP.
- **Remaining risk:** the signing contract changes: senders must sign the exact bytes they send; a sender that signed a compact re-serialisation of the parsed body keeps working only if its serialisation is compact. The handler still falls back to `JSON.stringify(req.body)` when no raw body exists. `timestamp` is still optional, so a captured body is replayable after the 10-minute Redis TTL (now idempotent through the INT-04 mapping). Integrators must be told before deploy.
- **Status:** IMPLEMENTED — AWAITING VERIFICATION

#### INT-04 (= DB-06)
- **Finding ID:** INT-04 = DB-06
- **Severity:** High
- **Affected component:** `backend/src/routes/integrations.ts` (`:374-433` at audit time); `backend/src/services/workOrderService.ts`.
- **Evidence and reproduction conditions:** the replay key was consumed before processing, so a failure after it turned the sender's retry into 409 and lost the work order. Work order and mapping were two statements; the unique `(integrationId, externalWOId)` was only hit after the work order existed, so a retry created a duplicate and then returned 500. Without `externalWOId` the fallback id `EXT-${Date.now()}` was not idempotent. Reproduce with concurrent deliveries of one payload (real-database run before the fix: `[500,500,500,201,500,...]`).
- **Business impact:** duplicated or lost work orders from external systems; orphan records.
- **Root cause:** non-atomic create and consume-before-process ordering.
- **Implemented remediation:** `ab4e1779`: `routes/integrations.ts`, `routes/integrations.test.ts`, `routes/integrations.postgres.test.ts`, `services/workOrderService.ts`. Mapping looked up first; work order and mapping created in one `db.$transaction` inside `retryOnWorkOrderNumberCollision`; a unique violation on the external id returns the winner's work order with the same 201 body; `externalWOId` coerced to a trimmed string of at most 255 characters (guard against operator injection into a Prisma `where`); fallback id `EXT-<signature>`; replay key released when processing fails; invalid priority returns 400 instead of 500.
- **Verification method:** `integrations.test.ts` (8 new: one transaction, re-delivery returns the same work order, 3 concurrent deliveries give one work order, distinct ids stay separate, fallback id, replay key released, priority 400) and real-database `integrations.postgres.test.ts` (3: re-delivery; 8 concurrent deliveries give 8 responses of 201, one distinct work order and one mapping; already-mapped id returns its owner). Before (fixer-reported): 8 unit tests failed; 3 of 3 real-database tests failed (`expected 500 to be 201`). After: LR-A (unit) and LR-B (real database).
- **Remaining risk:** `timestamp` still optional; the attributing ADMIN is the oldest admin without an `isActive` or `deletedAt` filter; facility `isActive` is not checked on this path.
- **Status:** FIXED & VERIFIED

#### INT-05
- **Finding ID:** INT-05
- **Severity:** High
- **Affected component:** `backend/src/services/turnstileService.ts:79`; used by tenant login (`routes/auth.ts:262`), registration and admin login.
- **Evidence and reproduction conditions:** the siteverify `fetch` had no abort signal; a slow or unreachable Cloudflare verification endpoint hangs the login request (reproduced by a test whose hung fetch ran to the 30 s test timeout).
- **Business impact:** login, registration and admin login hang when Cloudflare is slow (availability; the check fails closed).
- **Root cause:** no timeout on an outbound call in the authentication path.
- **Implemented remediation:** `ab4e1779`: `backend/src/services/turnstileService.ts` (`signal: AbortSignal.timeout(5000)`); timeout and network errors return `{ success: false, reason: 'verification-unavailable' }` through the existing catch; there is no fail-open switch.
- **Verification method:** `turnstileService.test.ts`: signal is `AbortSignal.timeout(5000)`; a fetch that settles only on abort resolves to `verification-unavailable`; a network error fails closed. Before (fixer-reported): the hung-fetch test ran to the 30 s timeout. After: 8 of 8 in the file; LR-A.
- **Remaining risk:** while Turnstile is unreachable no one can log in (deliberate, fail-closed); worst-case added latency 5 s.
- **Status:** FIXED & VERIFIED

#### LIVE-01
- **Finding ID:** LIVE-01
- **Severity:** High
- **Affected component:** owner-Mac off-site backup pull; host `neryth-monitor`; UFW SSH allow-list.
- **Evidence and reproduction conditions:** host monitor reported "Owner-Mac off-site backup: stale (500185 s, about 5.8 days)" with state `DATA_PROTECTION_DEGRADED`; the Mac-side log shows the last successful pull at 2026-11-08 22:25 and every run since failing with an SSH connection timeout on port 22; the latest nightly marker has `offsite_provider="owner-mac-pull-pending"` and `offsite_committed=false`. The monitor sent its alert through the local mail transport, but delivery to a mailbox is unconfirmed and nothing was acted on.
- **Business impact:** for about 6 days all current backups lived only on the production VPS (see also the earlier month-long gap in DRILL-01).
- **Root cause:** the only off-site copy is pulled from the owner's Mac over SSH; SSH is allow-listed by source address and the owner's address is dynamic.
- **Implemented remediation:** none in the repository or on the host. The owner re-allowed the current address on 2026-11-14; the next pull succeeded (see DRILL-01).
- **Verification method:** read-only SSH on the host (monitor state, backup markers) and the Mac-side job log.
- **Remaining risk:** breaks again at the next address change. DRILL-02 keeps the host reporting the new set as unacknowledged. LIVE-11 (monitor unit permanently red) hides repeat failures.
- **Status:** REQUIRES APPROVAL

### 4.2 Medium

#### APP-01 = AUTHN-06
- **Finding ID:** APP-01 = AUTHN-06
- **Severity:** Medium (Potential)
- **Affected component:** `backend/prisma/seed.ts` (platform admin `:13-24`, demo tenant users `:64-70` and `:226-270`, password printed at `:31`); `backend/src/routes/adminAuth.ts:925-1069`; `backend/src/middleware/adminBootstrap.ts:22-52`.
- **Evidence and reproduction conditions:** the seed upserts a platform admin and three demo tenant users with hard-coded passwords (not reproduced here) and had no `NODE_ENV` guard (`prisma.seed` is wired at `backend/package.json:125`; present since commit `88abb75b`; `.dockerignore` keeps the file out of images). Escalation: an admin with `totpEnabled=false` can finish TOTP enrolment with the password alone, so whoever knows a never-enrolled admin's password first gets the full control plane. The same applies to any admin created through `POST /admin/users`. Precondition: someone runs the seed against the production database. The owner block of the seed also hard-codes an account identifier (not reproduced).
- **Business impact:** a cross-tenant platform-admin account whose password is known to anyone with repository access.
- **Root cause:** development seed with static credentials and no production guard; trust-on-first-use enrolment.
- **Implemented remediation:** `f1f4b8b6`: `backend/prisma/seed.ts` (top-level guard before the Prisma client is created: refuse and `process.exit(1)` when `NODE_ENV=production`); `scripts/check-ops-security.cjs` (new check that the guard exists and runs before `new PrismaClient()`). Seeded credentials and demo users were not changed.
- **Verification method:** `check-ops-security.cjs` check added first and failed (exit 1); after the guard it passes (exit 0) (fixer-reported). `NODE_ENV=production npx tsx prisma/seed.ts` prints the refusal and exits 1 with no database client created (fixer-reported). Production check by the lead (counts-only, read-only query): seeded platform admin absent; 0 users with a demo domain. No `scripts/check-ops-security*.test.cjs` exists; the script is the regression gate.
- **Remaining risk:** the guard keys on `NODE_ENV`; a shell with `NODE_ENV` unset is not protected. The password-only first-enrolment path is not fixed (it is why LIVE-13 matters). The literals remain in git history. 2 platform admins exist on production; 1 has no TOTP (LIVE-13).
- **Status:** FIXED & VERIFIED

#### AUTHN-02
- **Finding ID:** AUTHN-02
- **Severity:** Medium
- **Affected component:** `backend/src/services/workspaceLoginService.ts:11,122-126`.
- **Evidence and reproduction conditions:** `MAX_PASSWORD_COMPARISONS = 8` and 8 `bcrypt.compare` calls (dummy hash for missing candidates) ran before any branching; bcryptjs is pure JavaScript on the single Node thread and the backend is limited to 1 CPU (`docker-compose.prod.yml:92-98`). Measured offline with bcryptjs 2.4.3 at cost 12: 1 compare 230 ms, 8 in parallel 1869 ms. Needs Turnstile-passing requests from many addresses at the 20 per 15 min limit.
- **Business impact:** the login endpoint is a CPU amplifier; sustained use degrades latency for every tenant on the instance, with no credential knowledge needed.
- **Root cause:** a fixed worst-case number of compares for every request.
- **Implemented remediation:** `f1f4b8b6`: `workspaceLoginService.ts` (`Math.max(1, candidates.length)` compares; the 8-candidate read bound is kept), `workspaceLoginService.test.ts`.
- **Verification method:** four assertions that pinned 8 compares rewritten; new tests `runs exactly one dummy-hash compare when the email has no candidate` and `runs max(1, candidates) compares for every candidate count up to the bound`. Before (fixer-reported): 5 failed (`expected ... 1 times, but got 8`). After: 12 of 12 in the file; LR-A.
- **Remaining risk:** wall time still grows by about 0.23 s per extra membership on 1 CPU, a timing signal that an email has several memberships; no response-time floor was added.
- **Status:** FIXED & VERIFIED

#### AUTHN-03 = TEN-09
- **Finding ID:** AUTHN-03 = TEN-09
- **Severity:** Medium (the authorization file rated TEN-09 Low; resolved to Medium)
- **Affected component:** `backend/src/services/apiKeyScope.ts:42-45`, `middleware/apiKeyAuth.ts:164`, `routes/apiKeys.ts:117,187`.
- **Evidence and reproduction conditions:** key format `gemi_<base64url(companyId)>_<64 hex>`; with a UUID company id the first 54 bytes are fixed, so only the first 18 of 64 secret hex characters fall inside bcrypt's 72-byte window; the first 12 of those are stored in clear as `prefix`. Offline probe on a synthetic key: changing anything after byte 72 still verified, changing byte 72 did not. Precondition: read access to the database (backup, replica, SQL injection elsewhere).
- **Business impact:** from prefix and hash, a working key can be recovered offline in about 2^24 bcrypt-12 evaluations (hours on a GPU); 184 bits of generated entropy were discarded. A key authorises `write:*` scopes on its listed facilities.
- **Root cause:** bcrypt over an input longer than 72 bytes.
- **Implemented remediation:** `9ce0ba3f`: new `backend/src/utils/apiKeyHash.ts` (`hashApiKey` = hex SHA-256; `verifyApiKeyHash` takes the legacy bcrypt branch for stored hashes starting with `$2`, otherwise `timingSafeEqual`), `routes/apiKeys.ts` (create and rotate store the SHA-256), `middleware/apiKeyAuth.ts` (verifies through the helper), `services/apiKeyScope.ts` (comment). A new util file was needed because existing tests mock the two natural homes.
- **Verification method:** new `middleware/apiKeyAuth.test.ts` (5 tests, including an end-to-end test through the real `POST /api-keys` handler: stored hash is 64 hex characters and a key whose last character differs is rejected, and a legacy bcrypt key still authenticates); `routes/apiKeys.test.ts` asserts `keyHash === sha256hex(returned key)`. Before (fixer-reported): `authenticates a new-format (sha256) key` failed and the end-to-end test failed with `expected 200 to be 401`; the stand-alone tail test passed on old code for the wrong reason, which is why the end-to-end test was added. After: LR-A.
- **Remaining risk:** existing keys keep the truncating bcrypt hash and still authenticate until rotated (operator query: active keys whose hash starts with `$2`); keys created before facility scope existed cannot be rotated until an admin assigns permissions and facilities (409 `API_KEY_SCOPE_MIGRATION_REQUIRED`). The number of legacy keys in production was not checked. The `ApiKey.keyHash` comment in `schema.prisma` still says bcrypt (comment only).
- **Status:** FIXED & VERIFIED

#### AUTHN-04
- **Finding ID:** AUTHN-04
- **Severity:** Medium
- **Affected component:** `backend/src/routes/adminAuth.ts` (password `:278-396`, TOTP `:401-509`, recovery `:512-589` and `:632-696`, trusted device `:325-358`).
- **Evidence and reproduction conditions:** none of the admin sign-in paths called the audit helpers; the invalid-credentials branch (`:312-316`) did not even log. Only Redis counters and `lastLoginAt` changed. The prior report's P0-4 asked for a failed-admin-login audit; lockout and TOTP were fixed, the audit was not. Tenant side: no LOGOUT, PASSWORD_CHANGE or PASSWORD_RESET activity rows (old finding 34 still open).
- **Business impact:** recovery-code (break-glass) use and password guessing against platform admins left no forensic trace.
- **Root cause:** the helpers read the actor from `req.adminUser`, which does not exist before login.
- **Implemented remediation:** `f1f4b8b6`: `backend/src/routes/adminAuth.ts` (local `signInActorRequest` so the existing `auditAdminMutation` and `auditAdminMutationFailure` helpers are reused); actions `ADMIN_LOGIN_PASSWORD`, `ADMIN_LOGIN_TRUSTED_DEVICE`, `ADMIN_LOGIN_TOTP`, `ADMIN_LOGIN_RECOVERY`, `ADMIN_LOGIN_PASSKEY`. Success audit is written in the same transaction as the session where one exists; if it cannot be written the session is rolled back with `500 ADMIN_AUDIT_FAILED`. Failure audits are best-effort. No row is written for unknown emails, rate-limited or MFA-locked refusals or Turnstile failures; passwords, codes and tokens are never passed to the helpers.
- **Verification method:** `routes/adminAuth.audit.test.ts` `describe('sign-in audit trail')`, 14 tests (success and failure per path, no row for unknown email, no row when rate-limited, session withheld when the success audit fails, response kept when the failure audit fails, no secrets in audit calls). Before (fixer-reported): 10 of 14 failed; the 4 negative tests pass before and after. After: LR-A.
- **Remaining risk:** the tenant-side half (LOGOUT, PASSWORD_CHANGE, PASSWORD_RESET activity rows in `auth.ts`) was not in scope of the fix and is not implemented; passkey assertion failures and the password step when MFA is required are not audited (the completed second factor is).
- **Status:** FIXED & VERIFIED

#### AUTHN-05
- **Finding ID:** AUTHN-05
- **Severity:** Medium (Architectural risk)
- **Affected component:** tenant authentication (`routes/auth.ts`, `services/mobileAuthService.ts`); `prisma/schema.prisma:767-769`.
- **Evidence and reproduction conditions:** TOTP exists only for `AdminUser` (`schema.prisma:49-52`, `adminTotpService.ts`). `User.twoFactorSecret` and `twoFactorEnabled` are only read into a DTO (`tenantAccessService.ts:89,254,476`); no login, refresh, mobile or API-key path checks them. `CLAUDE.md:9` lists "TOTP 2FA (V7.1)".
- **Business impact:** a tenant ADMIN (full tenant data, API keys, user management) is protected by one factor; the documentation reads as if tenants have TOTP.
- **Root cause:** feature never wired for tenant users.
- **Implemented remediation:** none. Product decision.
- **Verification method:** not applicable (static finding).
- **Remaining risk:** proposal: opt-in, then required for ADMIN, TOTP step reusing `adminTotpService` and the challenge-token pattern of `adminAuth.ts:132-162`, in `routes/auth.ts` and `mobileAuthService.login`. At minimum, correct CLAUDE.md and any marketing or security claims.
- **Status:** IDENTIFIED — NOT FIXED (product decision)

#### AUTHN-07
- **Finding ID:** AUTHN-07
- **Severity:** Medium (Architectural risk)
- **Affected component:** `backend/src/routes/apiKeys.ts:67,104-130,163`; `middleware/apiKeyAuth.ts:193-200`.
- **Evidence and reproduction conditions:** creation and rotation need only `authenticate` and `requireRole('ADMIN')`; `expiresAt` may be null; the synthetic principal is not tied to a user; password change, `logout-all`, user deactivation and admin password reset do not touch `api_keys`.
- **Business impact:** after an account takeover or an insider's departure the key keeps working after every standard remediation step.
- **Root cause:** keys are detached from the human who created them.
- **Implemented remediation:** none (AUTHN-03 changed only how keys are hashed). Product decision.
- **Verification method:** not applicable.
- **Remaining risk:** proposal: require the current password on create and rotate (pattern in `routes/demo.ts:56-103`), default `expiresAt` to 365 days and reject null, store `createdById` and refuse keys of deactivated or logged-out creators. Until then, incident response must list and revoke keys manually.
- **Status:** IDENTIFIED — NOT FIXED (product decision)

#### DEP-01
- **Finding ID:** DEP-01
- **Severity:** Medium (Potential)
- **Affected component:** `Dockerfile.backend:2,32`, `Dockerfile.frontend` builder stage, `.github/workflows/ci.yml:14` (`NODE_VERSION: '22.13.0'`).
- **Evidence and reproduction conditions:** Node 22.13.0 (Dec 2024) pinned by digest; digest pinning is enforced by `scripts/docker-image-base-pinning.test.cjs`, so the image never moves on its own. Node 22.x security releases since 22.13.0 and Alpine, OpenSSL and Chromium patch levels are not picked up. Exact CVE applicability was not confirmed because the Trivy vulnerability database was unavailable.
- **Business impact:** possible known vulnerabilities in the runtime of a directly reachable HTTP server behind Caddy.
- **Root cause:** no automated dependency or base-image update (DEP-06).
- **Implemented remediation:** none; Dockerfiles are protected files.
- **Verification method:** none; the scan did not run.
- **Remaining risk:** unknown until `trivy image` runs outside the sandbox on the built images. Proposed change in section 7.
- **Status:** REQUIRES APPROVAL

#### DEP-02
- **Finding ID:** DEP-02
- **Severity:** Medium (Potential)
- **Affected component:** `.github/workflows/ci.yml:3-7`.
- **Evidence and reproduction conditions:** `pull_request` was limited to `branches: [main]` while the integration line is 686 commits ahead of `main`. Per the commit message of `6d3c15ea`, PRs #20-#27 targeted the release line and merged without checks of their own. Tests, the raw-SQL scope lint, the ops-security contract, npm audit and Trivy did not run for them.
- **Business impact:** regressions and security checks did not gate merges to the line that is deployed.
- **Root cause:** workflow trigger list; `.github/BRANCHING.md` says `main` is the only integration branch, which contradicts the repository.
- **Implemented remediation:** `6d3c15ea`: `.github/workflows/ci.yml`. `pull_request` now has no branch filter; a new step runs the tenant negative HTTP suite, the tenant Prisma operations suite, the scheduler suite and the webhook suite with their opt-in environment against the CI Postgres.
- **Verification method:** proven only when the audit PR's CI runs; not yet run.
- **Remaining risk:** `push` is still limited to `main` and `develop`; no branch protection requires these checks (OPS-NEW-01); CI-NEW-01 (only 2 of 22 older Postgres suites enabled).
- **Status:** IMPLEMENTED — AWAITING VERIFICATION

#### DRILL-02
- **Finding ID:** DRILL-02
- **Severity:** Medium
- **Affected component:** owner-Mac recovery tooling (pinned recovery toolchain).
- **Evidence and reproduction conditions:** after the pull succeeded, the job's own validation step failed with `OWNER_MAC_RECOVERY_REFUSED: ENOENT ... gnupg/S.gpg-agent`; the toolchain expects a running agent socket. Reproduced on the day of the drill.
- **Business impact:** the new set has no `.owner-mac-validation` marker, so the host keeps reporting the off-site copy as unacknowledged and `DATA_PROTECTION_DEGRADED` persists even when the pull works.
- **Root cause:** validation depends on a gpg-agent socket that is not running on the Mac.
- **Implemented remediation:** none.
- **Verification method:** restore drill log (lead).
- **Remaining risk:** persistent false alarms mask real failures (see LIVE-11).
- **Status:** IDENTIFIED — NOT FIXED

#### DRILL-03
- **Finding ID:** DRILL-03
- **Severity:** Medium (Potential, needs verification)
- **Affected component:** backup coverage of uploaded files; object-storage bucket (`STORAGE_PROVIDER=s3`).
- **Evidence and reproduction conditions:** the `uploads_*.tar.gz.gpg` archive has been a constant of about 112 KB for weeks (25 entries) and covers only the legacy local volume. Documents, manuals and photos uploaded since the switch live in the bucket, outside the backup set.
- **Business impact:** accidental deletion, corruption or provider loss of uploaded files cannot be recovered from the backups.
- **Root cause:** the backup job archives the local volume only.
- **Implemented remediation:** none.
- **Verification method:** archive size history and entry count from the drill; bucket settings could not be inspected (no access to the storage account).
- **Remaining risk:** unknown until the storage account is accessible. Proposed change in section 7, item 13.
- **Status:** BLOCKED — ACCESS REQUIRED

#### INF-01 ≈ LIVE-03
- **Finding ID:** INF-01 ≈ LIVE-03
- **Severity:** Medium (Architectural risk)
- **Affected component:** `Caddyfile:150-175` snippet `cloudflare_origin_only` (imported by the apex, `www`, `app.` and wildcard sites; the `:443` on-demand custom-domain site is intentionally open); host firewall (`scripts/bootstrap-host.sh:628-629,654-655`).
- **Evidence and reproduction conditions:** the gate admits any connection whose TCP peer is in the Cloudflare ranges. Any Cloudflare customer can reach the origin from a Cloudflare address with `Host: app.neryth.com` and skip this zone's WAF, rate-limit and Turnstile rules. Verified on the host: UFW allows 80/443 from anywhere; Authenticated Origin Pulls is off (global and zone). Verified from outside: a direct connection to port 443 completes TLS with a valid certificate and then the HTTP/2 stream is reset (the `abort` guard; L7 bypass blocked); port 80 answers 308 to any source. The certificate discloses the hostnames, so the origin address is discoverable.
- **Business impact:** Cloudflare-layer protections are advisory; the origin is exposed to layer 3 and 4 floods that bypass Cloudflare. App-level limiters still apply and Caddy overwrites client-address headers, so spoofing the client address is not possible.
- **Root cause:** an address-range gate without a secret or client certificate; no firewall scope.
- **Implemented remediation:** none; `Caddyfile` and firewall are protected or owner-controlled.
- **Verification method:** `Caddyfile` review; read-only SSH (UFW, DOCKER-USER chain); external TLS and HTTP probes by the lead.
- **Remaining risk:** see section 7, items 2 and 4. The hard-coded Cloudflare range list in the Caddyfile must be refreshed quarterly or legitimate traffic is dropped silently. AUTHN-10 overlaps.
- **Status:** REQUIRES APPROVAL

#### INF-02 = LIVE-16
- **Finding ID:** INF-02 = LIVE-16
- **Severity:** Medium (LIVE-16 rated it Low; resolved to Medium)
- **Affected component:** `docker-compose.prod.yml`, `Dockerfile.frontend`.
- **Evidence and reproduction conditions:** ClamAV has `read_only`, `cap_drop: ALL`, `no-new-privileges` and a non-root user. Verified on the host: backend and worker run as `node` with a 2 GiB memory limit and no read-only rootfs, `cap_drop` or `no-new-privileges`; Caddy, Postgres and Redis run as the image default user with no hardening and no memory limit. All services share one bridge network that is not internal. Caddy runs as root (Trivy DS-0002), faces the internet and holds `DNS_API_TOKEN` (a Cloudflare API token). The worker runs Chromium with `--no-sandbox` (APP-02). No database or Redis port is published.
- **Business impact:** a Caddy or Chromium compromise gets root in the container with default capabilities and layer-3 reach to Postgres, Redis and ClamAV; theft of the DNS token allows certificate issuance for the zone.
- **Root cause:** hardening applied to one service only.
- **Implemented remediation:** none; compose is a protected file. The proposed diff is in section 7, item 8.
- **Verification method:** compose review; `docker inspect` on the host (read-only).
- **Remaining risk:** as above until applied; each change needs staging because the worker health check writes to `/tmp`.
- **Status:** REQUIRES APPROVAL

#### INF-05 = LIVE-04
- **Finding ID:** INF-05 = LIVE-04
- **Severity:** Medium (INF-05 rated it Low; resolved to Medium)
- **Affected component:** `admin.neryth.com` (served by the main SPA bundle through the wildcard Caddy site); Cloudflare zone.
- **Evidence and reproduction conditions:** the host answers HTTP 200 to the internet. Cloudflare Zero Trust and Access are not configured. The zone's single rate-limit rule covers authentication endpoints on the app and admin hosts. `god-dashboard/` is not deployed (verified on the host: Caddy serves only `app` and `landing`). Protection is application-level (WebAuthn, TOTP, Turnstile, `isAdminDomain` at `index.ts:403`).
- **Business impact:** a flaw in admin authentication is exposed to the whole internet and the admin plane is cross-tenant.
- **Root cause:** no network-level restriction in front of the operator plane.
- **Implemented remediation:** none.
- **Verification method:** Cloudflare dashboard and public GET (read-only).
- **Remaining risk:** see section 7, item 3.
- **Status:** REQUIRES APPROVAL

#### LIVE-02
- **Finding ID:** LIVE-02
- **Severity:** Medium
- **Affected component:** Cloudflare DNS: `_dmarc` on the apex and on the invitations sub-domain.
- **Evidence and reproduction conditions:** both records are `p=none`; the dashboard shows a warning for both. SPF and DKIM records exist (Cloudflare Email Routing; SendGrid domain authentication CNAMEs on the sub-domain).
- **Business impact:** mail spoofing Neryth (invitations, password resets) is not rejected or quarantined by receivers.
- **Root cause:** DMARC left in monitoring mode.
- **Implemented remediation:** none (DNS change).
- **Verification method:** Cloudflare dashboard (read-only).
- **Remaining risk:** see section 7, item 1.
- **Status:** REQUIRES APPROVAL

#### LIVE-07
- **Finding ID:** LIVE-07
- **Severity:** Medium (Architectural risk)
- **Affected component:** control plane: Cloudflare account, Hostinger account, single VPS.
- **Evidence and reproduction conditions:** Cloudflare has a single member (Super Admin, 2FA on). The Hostinger account can reset the root password and open a root web console, so it is a root-equivalent credential. One VPS; provider backups are weekly only (daily is a paid add-on, not enabled); hPanel firewall has 0 rules.
- **Business impact:** loss or compromise of one identity or one host takes the service down or hands over root.
- **Root cause:** single-owner, single-host operation.
- **Implemented remediation:** none.
- **Verification method:** dashboards (read-only); host verification showed the repository's own encrypted backup carries the recovery point, and that path was degraded (LIVE-01, DRILL-01).
- **Remaining risk:** accepted risk unless a second administrator, hardware-key protected recovery and provider daily backups are adopted.
- **Status:** RECOMMENDATION ONLY

#### LIVE-11
- **Finding ID:** LIVE-11
- **Severity:** Medium
- **Affected component:** systemd units `neryth-wal-archive`, `neryth-pitr-base`, `neryth-monitor`; `scripts/install-production-schedules.sh`.
- **Evidence and reproduction conditions:** `neryth-wal-archive` (hourly) and `neryth-pitr-base` exit 78 on every run because `BACKUP_OFFSITE_MODE` is not `b2` (provider archival is disabled by the owner-Mac policy while the timers are still installed). `neryth-monitor` (every 5 minutes) has failed since 2026-11-09 because of LIVE-01.
- **Business impact:** permanently red units hide real failures.
- **Root cause:** the schedule installer ignores the backup mode.
- **Implemented remediation:** none; fix is in `scripts/install-production-schedules.sh` and needs approval.
- **Verification method:** `systemctl` state over read-only SSH.
- **Remaining risk:** until fixed, monitoring output cannot be trusted at a glance.
- **Status:** REQUIRES APPROVAL

#### LIVE-12
- **Finding ID:** LIVE-12
- **Severity:** Medium
- **Affected component:** production host OS (Ubuntu 24.04.4, kernel 6.8.0-147).
- **Evidence and reproduction conditions:** `/var/run/reboot-required` present (new kernel 6.8.0-149 and `libc6`); 40 upgradable packages; unattended-upgrades active for security updates, automatic reboot not enabled; uptime 27 days.
- **Business impact:** kernel and libc fixes are installed but not active.
- **Root cause:** automatic reboot disabled.
- **Implemented remediation:** none (reboot means downtime).
- **Verification method:** read-only SSH.
- **Remaining risk:** see section 7, item 5.
- **Status:** REQUIRES APPROVAL

#### LIVE-13
- **Finding ID:** LIVE-13
- **Severity:** Medium
- **Affected component:** platform admin accounts (2 exist).
- **Evidence and reproduction conditions:** counts-only read-only query: one of the two accounts has TOTP not enabled. Per AUTHN-06 a never-enrolled admin can complete enrolment with the password alone.
- **Business impact:** that account is single-factor and controls every tenant.
- **Root cause:** enrolment not completed; trust-on-first-use enrolment.
- **Implemented remediation:** none.
- **Verification method:** database query by the lead (counts only).
- **Remaining risk:** until enrolled or deactivated. Section 7, item 9.
- **Status:** REQUIRES APPROVAL

#### RBAC-01
- **Finding ID:** RBAC-01
- **Severity:** Medium (Potential, specification conflict)
- **Affected component:** `backend/src/routes/facilities.ts:329,344-347,486,509`; `backend/src/config/rbac.ts:60,125`.
- **Evidence and reproduction conditions:** CLAUDE.md rule 6 says only SUPER_ADMIN manages sectors and feature flags; `canManageSectors` is false for ADMIN but nothing enforces it; `requireRole('ADMIN')` lets a tenant ADMIN set `sector` on facility create and update, which drives `checkFacilityFeature` for certificates, surveys, compliance and fleet. Rule 10 (facility creation is ADMIN-only) conflicts with rule 6.
- **Business impact:** if sectors are a commercial entitlement, tenant ADMINs bypass it; if not, the rule text is wrong.
- **Root cause:** rule text and implementation disagree.
- **Implemented remediation:** none. Analysis by the fixer: restricting sector writes to SUPER_ADMIN breaks onboarding (`Onboarding.tsx` sector step; registration creates only an ADMIN), leaves no way to change the sector afterwards (no admin-plane sector endpoint; tenant SUPER_ADMIN cannot be created through tenant APIs), and restricting only `PUT` would not stop anything because ADMIN can create a facility with any sector.
- **Verification method:** code analysis (fixer-reported).
- **Remaining risk:** decision owed by the owner. Lead recommendation: amend rule 6 to "sector is chosen by tenant ADMIN per facility; feature flags and plan limits are platform-only", keep behaviour, and stop `rbac-matrix.test.ts` asserting `canManageSectors` as if it were enforced (RBAC-07). If sector is a commercial entitlement: gate modules by plan (`planService.canUseFeature`), add an audited admin-plane sector endpoint, and block tenant sector changes. Do not ship the PUT-only restriction.
- **Status:** RECOMMENDATION ONLY

#### RBAC-03
- **Finding ID:** RBAC-03
- **Severity:** Medium
- **Affected component:** `backend/src/routes/workOrders.ts` (list `:179-183`, detail `:447-448`); `backend/src/routes/search.ts:50-53`.
- **Evidence and reproduction conditions:** the list filter was `assignedToId = user OR facility assignment` and detail allowed `personallyAssigned || assertFacilityAccess`. Removing a technician from a facility did not unassign their work orders, so they kept `GET /work-orders/:id` (title, description, notes, costs, assignee email, checklist, document metadata, stock movements) and list entries for every open work order of that facility assigned to them. Writes were blocked. Search was not exploitable (the facility `in` filter is ANDed for non-admins).
- **Business impact:** rule 9 (non-admins see only assigned facilities) was violated for reads after revocation.
- **Root cause:** a personal-assignment bypass that does not check facility access.
- **Implemented remediation:** `04da1da5`: `backend/src/routes/workOrders.ts` (list for TECHNICIAN, VIEWER, REQUESTER is facility-assignment only; detail always requires facility access for non-admins), `backend/src/routes/search.ts` (dead branch removed), `backend/src/routes/workOrders.test.ts`. Side effect: an assignee also loses read access when the facility is inactive.
- **Verification method:** HTTP negative suite `RBAC-03` for TECHNICIAN and VIEWER (controls: user reads through detail, list and search while assigned; after revocation detail returns 403 and list and search no longer contain the work order; a still-assigned technician is unaffected) plus a mocked `workOrders.test.ts` case. Before (fixer-reported): detail returned 200 (`expected 200 to be 403`); with the detail fix alone the list still returned the work order. After: LR-B and LR-A.
- **Remaining risk:** none known for the read path; the work order stays assigned to a user who no longer has facility access (workflow clean-up is not done).
- **Status:** FIXED & VERIFIED

#### RBAC-05
- **Finding ID:** RBAC-05
- **Severity:** Medium (Architectural risk)
- **Affected component:** `backend/src/routes/admin.ts:1057-1200`; `services/impersonationHandoffService.ts`; `middleware/auth.ts:225-250`; `middleware/audit.ts:67-91`.
- **Evidence and reproduction conditions:** impersonation requires `tenant.impersonate`, step-up, password re-entry and a 5 per 15 min limit; token lifetime 15 min; the admin row is re-checked each request; activity events carry `isGodSession` and `godAdminId`. Gaps: no tenant opt-in, no reason or ticket field, god audit rows are invisible to tenants, and an impersonated tenant ADMIN can perform every mutation (API keys, webhooks, invitations, ranks) because `isGodSession` is read only by audit and demo code.
- **Business impact:** a compromised platform account or an insider can plant persistent access in any tenant (API key, webhook, invited admin) with no tenant-side trace.
- **Root cause:** impersonation is an unrestricted tenant-ADMIN session.
- **Implemented remediation:** none. Product decision.
- **Verification method:** not applicable.
- **Remaining risk:** proposal: require a reason and optional ticket id stored with the grant; add a guard that refuses god sessions on api-keys, webhooks, integrations, tenant-access, personnel, ranks, branding and demo routes (or default to read-only); expose `isGodSession` activity to the tenant. Related: AUTHN-11, AUTHN-12 (admin re-auth not counted), AUTHN-15.
- **Status:** IDENTIFIED — NOT FIXED (product decision)

#### TEN-02
- **Finding ID:** TEN-02
- **Severity:** Medium (Architectural risk)
- **Affected component:** `backend/prisma/schema.prisma`; write paths in `workOrderService.ts:266-337`, `maintenanceService`, `inventoryService.ts:381-430`, `bom.ts:270-290`, `purchaseOrderService.ts:327-333`, `personnelAuthorizationService.ts:508-578`, `surveyService.ts:235-250`.
- **Evidence and reproduction conditions:** 100 composite `(id, companyId)` foreign keys exist, but about 60 relations are single-column (for example `WorkOrder.assignedTo/facility/system/part/createdBy`, `Document.*`, `FacilityAssignment.*`, `PartAssignment.*`, `MaintenanceRecord.*`, `TimeEntry.*`, `Notification.user`, `WorkOrderComment.*`, `Facility.facilityType`, `User.rank`). Every write path read validates these in code; the only miss found was TEN-01 (fixed).
- **Business impact:** one forgotten check creates a cross-tenant reference, and a relation `include` then reads the foreign row because includes are not scoped.
- **Root cause:** tenant binding of relations enforced in application code only.
- **Implemented remediation:** none. Product decision.
- **Verification method:** schema review; the negative suite exercises foreign references on many write paths (section 5).
- **Remaining risk:** proposal in 5.4 (composite foreign keys on the highest-risk relations first, after a data audit; `scripts/audit-work-order-assignees.ts` exists).
- **Status:** IDENTIFIED — NOT FIXED (product decision)

#### TEN-03
- **Finding ID:** TEN-03
- **Severity:** Medium (class Confirmed after test; Architectural risk and Potential in the audit)
- **Affected component:** `backend/src/config/tenantPrisma.ts`.
- **Evidence and reproduction conditions:** the extension had handlers for 13 of the 16 model operations Prisma 5.22 exposes; `findFirstOrThrow`, `findUniqueOrThrow` and `createManyAndReturn` had none. Test against the real extension before the fix: from tenant A's client, `findFirstOrThrow` and `findUniqueOrThrow` with tenant B's id returned B's row, and `createManyAndReturn` with B's `companyId` created a row in tenant B (run result `4 failed | 2 passed`). Grep showed no production call site uses these operations. Raw SQL, relation `include` and `select`, and 24 models outside the allow-list remain outside the extension and rely on explicit `companyId` (all call sites read pass it).
- **Business impact:** a future use of any of the three operations would silently cross tenants.
- **Root cause:** per-operation handlers with pass-through for anything unlisted.
- **Implemented remediation:** `04da1da5`: `backend/src/config/tenantPrisma.ts` (handlers for the three operations; a `$allOperations` guard that throws `Cross-tenant guard: <model>.<op> is not supported by the tenant client` for any operation without a handler on a tenant-scoped model, so a future Prisma upgrade fails loudly), tests below.
- **Verification method:** `tenant-prisma-operations.postgres.test.ts` (7 tests) and `config/tenantPrisma.failClosed.test.ts` (4 tests: unknown operation refused, known operation continues, non-scoped model passes through, all 16 operations have handlers). Before (fixer-reported): `4 failed | 2 passed`. After: LR-B (and LR-A for the unit file).
- **Remaining risk:** relation `include` and `select`, raw SQL and the 24 models outside the allow-list are still convention-protected. The audit's suggested lint rule banning these methods and removing `godAuditLog` from the allow-list were not implemented.
- **Status:** FIXED & VERIFIED

#### TEN-06
- **Finding ID:** TEN-06
- **Severity:** Medium (Architectural risk)
- **Affected component:** PostgreSQL schema and roles.
- **Evidence and reproduction conditions:** the 76 migrations contain no `ENABLE ROW LEVEL SECURITY`, `CREATE POLICY` or tenant setting; verified on production: 0 RLS policies. Production connects as `neryth_app`, a prerequisite for RLS. Isolation is a single application layer.
- **Business impact:** one forgotten scope, a raw-SQL slip or an injection in any handler can read another tenant; nothing in the database stops it.
- **Root cause:** RLS was never reintroduced after the baseline squash (see 5.4).
- **Implemented remediation:** none. Product decision.
- **Verification method:** migration review; read-only host query.
- **Remaining risk:** plan in 5.4.
- **Status:** IDENTIFIED — NOT FIXED (product decision)

#### TEN-NEW-01
- **Finding ID:** TEN-NEW-01
- **Severity:** Medium (same-tenant cross-facility read; CLAUDE.md calls cross-facility leaks ship-blockers)
- **Affected component:** `backend/src/routes/qrCodes.ts` `resolveEntityName`, case `'facility'`; `getFacilityLabels`.
- **Evidence and reproduction conditions:** `GET /api/v1/qr/labels/<id of facility F2>`, `GET /api/v1/qr/facility/<any id>` and facility entries of `POST /api/v1/qr/batch` as a MANAGER, TECHNICIAN, VIEWER or REQUESTER assigned to F1 only. `where: { id: entityId, ...facilityScope }` let the scope's `id: { in: [...] }` replace `id: entityId`, so the check passed for any facility id; `getFacilityLabels` then returned the facility name, identifier, every system name and every part name and number of the unassigned facility. A foreign-tenant id still returned 404.
- **Business impact:** same-tenant, cross-facility disclosure of asset names and part numbers.
- **Root cause:** object spread overwrote the id selector.
- **Implemented remediation:** `04da1da5`: `backend/src/routes/qrCodes.ts` (AND of the id selector and the scope instead of a spread; fixed by the lead).
- **Verification method:** negative suite test `facility isolation (same tenant): qr-facility-labels > read` failed with `expected [ 400, 403, 404, 409, 422 ] to include 200`. The two pinning tests were `it.fails`; after the fix they turned red and now run as normal passing tests. LR-B: 187 passed, 1 expected-fail (TEN-10). Found by the suite; no earlier detection.
- **Remaining risk:** the `system` and `part` cases nest the scope under `facility:` and were not affected. QR batch creation (`POST /qr/batch` generation) is listed as not covered by the suite.
- **Status:** FIXED & VERIFIED

### 4.3 Low findings that were fixed or implemented

#### AUTHN-08
- **Finding ID:** AUTHN-08
- **Severity:** Low
- **Affected component:** `backend/src/routes/auth.ts:433-463` (`POST /login`, tenant-host path).
- **Evidence and reproduction conditions:** distinct codes `COMPANY_INACTIVE`, `ACCOUNT_REJECTED`, `ACCOUNT_PENDING` were returned once the user row existed, before the password result; unknown users got the generic `INVALID_CREDENTIALS`.
- **Business impact:** unauthenticated enumeration of emails that exist in a suspended tenant or are pending or rejected.
- **Root cause:** state checks before the password check.
- **Implemented remediation:** `f1f4b8b6`: `backend/src/routes/auth.ts` (real `bcrypt.compare` first; wrong password returns the generic response with the failed attempt recorded; the three state codes appear only after a correct password; the dummy compares in the state branches were removed).
- **Verification method:** `routes/auth.test.ts`: `describe.each` over the three codes asserts generic response, failed attempt recorded and no session for a wrong password, and the specific code for a correct password. Before (fixer-reported): 3 tests failed (`expected { code: 'COMPANY_INACTIVE' ... } to deeply equal { code: 'INVALID_CREDENTIALS' ... }`). After: LR-A.
- **Remaining risk:** a user who proved the password but is pending, rejected or in a suspended tenant still adds a failed-attempt row (pre-existing); mobile login is outside this fix.
- **Status:** FIXED & VERIFIED

#### AUTHN-12
- **Finding ID:** AUTHN-12
- **Severity:** Low
- **Affected component:** `backend/src/routes/auth.ts:1005,1174` (change-password, change-email); `backend/src/routes/admin.ts:1076` (god impersonation).
- **Evidence and reproduction conditions:** a wrong `currentPassword` returned 401 without `recordLoginAttempt` or `checkAccountLock`. A holder of a stolen access token (15 min) could use these as a password oracle at the general limit (500 per 15 min).
- **Business impact:** a stolen access token can be used to guess the password beyond the lockout.
- **Root cause:** re-authentication endpoints bypass the lockout counters.
- **Implemented remediation:** `f1f4b8b6`: `backend/src/routes/auth.ts` (`checkAccountLock` before the password is touched, `429 ACCOUNT_LOCKED`; `recordLoginAttempt(false)` on a wrong current password, including the in-transaction race and, for change-email, in the catch after rollback). `routes/admin.ts` impersonation re-auth was not changed (not owned by the fixer).
- **Verification method:** `routes/auth.test.ts`: `records a failed re-authentication attempt for a wrong current password`, `refuses a locked account before comparing the current password`, `records the failed step-up password against the lockout counters (AUTHN-12)`, `refuses a locked account before touching the password (AUTHN-12)`. Before (fixer-reported): 4 failed. After: LR-A. The lead confirms tenant re-auth verified and the admin path open.
- **Remaining risk:** impersonation re-authentication (`admin.ts:1076`) is audited but still not counted by the lockout; it is limited by its own 5 per 15 min limiter. Counters are shared with login, so a stolen token can also feed the account-wide counter (the AUTHN-01 trade-off).
- **Status:** IDENTIFIED — NOT FIXED (tenant re-authentication fixed and verified; admin impersonation re-authentication open)

#### APP-03
- **Finding ID:** APP-03
- **Severity:** Low
- **Affected component:** `backend/src/middleware/validators.ts:755,792-796`; `backend/src/routes/compliance.ts:226`; `frontend/src/pages/CertificateDetail.tsx:406`, `SurveyDetail.tsx:554`.
- **Evidence and reproduction conditions:** validators accepted any string up to 1000 characters and the pages rendered it as `<a href target="_blank" rel="noopener noreferrer">`. `sanitizeInput` strips `javascript:` but is a denylist. A user with certificate create or update permission plants the value and another user clicks it. The nonce-based CSP blocks `javascript:` navigation in current browsers.
- **Business impact:** phishing or arbitrary-link vector inside a tenant.
- **Root cause:** no scheme validation on a value rendered as a link.
- **Implemented remediation:** `9ce0ba3f` (backend): `backend/src/middleware/validators.ts` (`validateDocumentUrl`: empty string, an `http(s)` URL that parses, or a scheme-less `uploads/<name>` without a colon, backslash or control character; the lead corrected the first version, which rejected the `uploads/` value that the certificate form submits and would have broken certificate creation), applied in `routes/certificates.ts` (create, update and `POST /certificates/:id/renew`, which previously had no validation) and `routes/compliance.ts` (`PUT /checks/:id`). Surveys: no API path writes `documentUrl`. `2fc11c37` (frontend): `frontend/src/lib/safeNavigation.ts` (`safeExternalUrl`), `CertificateDetail.tsx`, `SurveyDetail.tsx` render a link only for `http(s)`, otherwise plain text.
- **Verification method:** `routes/documentUrl.validation.test.ts` (72 tests against the real validator chains; rejects `javascript:` in mixed case, with a leading space and with an embedded tab, `data:`, `vbscript:`, `file:`, `ftp:`, `//host`, `uploads/javascript:alert(1)`, `uploads\cert.pdf`, `https://`; accepts https and http URLs, padded URLs, empty, null, absent and `uploads/Safety Equipment Certificate 2026.pdf`). Before (fixer-reported, first version): 47 rejection tests failed. Frontend (fixer-reported): `safeNavigation.test.ts` (+14), `CertificateDetail.test.tsx` (+1), `SurveyDetail.test.tsx` (+1). After: LR-A. The report's earlier statement that `uploads/x.pdf` is rejected is superseded (see 1.5, item 7).
- **Remaining risk:** stored legacy values are not migrated and still render (frontend now shows non-http values as text); `PUT` to compliance now accepts `null`. Whether the file named by an `uploads/<name>` reference is actually uploaded and retrievable was not traced (FUN-NEW-01).
- **Status:** FIXED & VERIFIED

#### APP-04
- **Finding ID:** APP-04
- **Severity:** Low
- **Affected component:** `backend/src/socket/socketServer.ts:470-473,484-485`; `backend/src/index.ts`.
- **Evidence and reproduction conditions:** `cors.origin` was `'*'` with a comment claiming the auth middleware validates the origin (it validates only the JWT), and the handshake accepted `query.token`, which lands in proxy and Cloudflare URL logs. Authentication is a bearer token in the handshake, not a cookie, so cross-site WebSocket hijacking was not directly exploitable.
- **Business impact:** defence in depth; token exposure in logs.
- **Root cause:** permissive configuration and a false comment.
- **Implemented remediation:** `9ce0ba3f`: `backend/src/socket/socketServer.ts` (`initSocketServer(httpServer, originPolicy)` with the policy required; `cors.origin` and an `allowRequest` hook apply the same policy to the `Origin` header on every transport; `query.token` removed), `backend/src/index.ts` (passes the HTTP CORS function). Web client uses `auth.token` and the mobile app uses its own namespace, so nothing used the query token.
- **Verification method:** `socket/socketServer.test.ts`: 5 new tests (origin is the shared policy and not `*`; `allowRequest` allows an allowed origin and a missing origin, rejects a foreign one; handshake with only `query.token` rejected with `No token provided`). Before (fixer-reported): all 5 failed. After: 24 of 24 in the file; LR-A.
- **Remaining risk:** a native client that sends an `Origin` outside the allow-list is now refused (the mobile app sends none); a verified custom-domain origin costs the database lookup twice. The per-user SSE cap from AUTHN-13 is not done.
- **Status:** FIXED & VERIFIED

#### APP-05
- **Finding ID:** APP-05
- **Severity:** Low
- **Affected component:** `backend/src/index.ts:365`; `backend/src/middleware/sanitize.ts`.
- **Evidence and reproduction conditions:** `express.json({ limit: '10mb' })` parsed bodies before authentication, before `validatePayloadStructure` (500 000 characters) and before `sanitizeInput` (which runs `JSON.stringify` and regex scans); Caddy sets no body limit. Lowering the limit exposed a second defect: a body-parser overflow fell through to the generic handler as `500 INTERNAL_ERROR` with a Sentry capture.
- **Business impact:** unauthenticated CPU and memory amplification (up to 10 MB per request).
- **Root cause:** parser limit far above the effective cap.
- **Implemented remediation:** `9ce0ba3f`: `backend/src/index.ts`, `backend/src/middleware/sanitize.ts` (`JSON_BODY_LIMIT = '600kb'`; `rejectOversizedJsonBody` maps `entity.too.large` to `413 PAYLOAD_TOO_LARGE`; the structural 413 now uses the same body), `routes/emailDeliveryWebhook.test.ts` (source-string assertion updated). No route needs more; webhooks use their own parsers, uploads are multipart and mobile has its own parser.
- **Verification method:** `middleware/sanitize.test.ts` (real express app over loopback: 700 kB gives 413 with the contract, 550 kB gives 200, a malformed JSON error is passed on) and `src/index.bodyLimit.test.ts` (source-wiring test: no `10mb`, translator directly after the parser). The test that failed before the fix is the source-wiring test (and `sanitize.test.ts`, because the new exports did not exist); the 413 behaviour tests could not fail for a behavioural reason because the translator is new code. After: sanitize 38 of 38, bodyLimit 2 of 2; LR-A.
- **Remaining risk:** JSON bodies above about 600 KB now get 413 (before: only above 500 000 characters). Caddy still has no body cap (INF-04). The behavioural before/after evidence is weaker than for other fixes; the lead did not override the report's status.
- **Status:** FIXED & VERIFIED

#### APP-06
- **Finding ID:** APP-06
- **Severity:** Low
- **Affected component:** `backend/src/utils/encryption.ts:61-70`; `backend/src/services/mobileAttachmentService.ts:228-232`.
- **Evidence and reproduction conditions:** `createDecipheriv('aes-256-gcm', key, iv)` with the tag taken from the stored string and neither tag nor IV length checked; Node then accepts truncated tags. Forgery needs write access to the stored column (webhook and integration secrets), where an attacker could store a legacy plaintext secret anyway.
- **Business impact:** weaker authenticity guarantee on stored encrypted values.
- **Root cause:** GCM tag length not pinned.
- **Implemented remediation:** `9ce0ba3f`: `backend/src/utils/encryption.ts` (`IV_BYTES = 12`, `AUTH_TAG_BYTES = 16`, `authTagLength: 16` on cipher and decipher, malformed values rejected; format unchanged), `backend/src/utils/encryption.test.ts`; `backend/src/services/mobileAttachmentService.ts` (tag pinned to 16 bytes by the lead; the diff does not add an IV-length check).
- **Verification method:** `encryption.test.ts`: truncated tag (first 4 bytes) rejected; oversized tag, 8-byte IV and a 2-part string rejected; an independently built 12/16 ciphertext still decrypts. Before (fixer-reported): both rejection tests failed (a 4-byte tag decrypted). After: 8 of 8; consumers `webhooks`, `integrations`, `webhookService` and `adminTotpService` tests pass; LR-A. `mobileAttachmentService.ts`: existing 133 tests pass; no dedicated truncated-tag test.
- **Remaining risk:** the mobile attachment path has no test of its own for the pinned tag, and its IV length is not checked.
- **Status:** IMPLEMENTED — AWAITING VERIFICATION (`utils/encryption.ts` is FIXED & VERIFIED; `mobileAttachmentService.ts` is not)

#### APP-07 = TEN-11
- **Finding ID:** APP-07 = TEN-11
- **Severity:** Low
- **Affected component:** `backend/src/routes/qrCodes.ts:122-124,159-161`.
- **Evidence and reproduction conditions:** authenticated routes set `Cache-Control: public, max-age=86400`, overriding the global `no-store` for `/api` (`index.ts:471`). A shared cache (corporate proxy, or a future Cloudflare cache rule) could serve one tenant's image to another user. The QR encodes only a non-secret scan URL.
- **Business impact:** minor; theoretical exposure of tenant-scoped images.
- **Root cause:** explicit public cache header on authenticated responses.
- **Implemented remediation:** `04da1da5`: `backend/src/routes/qrCodes.ts` (PNG and SVG send `private, no-store`; chosen over the audit's `private, max-age=86400` because the response is tenant-scoped and the global policy is `no-store`; cost: browsers refetch), `backend/src/routes/qrCodes.test.ts`.
- **Verification method:** `qrCodes.test.ts` `never lets a shared cache store the authenticated QR ... response` (PNG and SVG). Before (fixer-reported): failed with `"Cache-Control": "public, max-age=86400"`. After: 7 of 7; LR-A.
- **Remaining risk:** none significant.
- **Status:** FIXED & VERIFIED

#### APP-10
- **Finding ID:** APP-10
- **Severity:** Low
- **Affected component:** `backend/src/index.ts:284-287,309-314,326`.
- **Evidence and reproduction conditions:** the wildcard branch used `origin.endsWith('.' + domain)` (accepts `http://x.domain`), any unknown `Origin` triggered `prisma.tenantDomain.findFirst`, and CORS ran before the general limiter. The production allow-list is exact origins, so only the database path is live.
- **Business impact:** an unauthenticated caller can cause one database query per request ahead of rate limiting; custom-domain match accepted `http://`.
- **Root cause:** scheme-blind matching; lookup before throttling.
- **Implemented remediation:** `9ce0ba3f`: `backend/src/index.ts` (wildcard also requires `https://`; the custom-domain lookup runs only for `https:` origins). The 60-second negative-lookup cache from the audit was not done.
- **Verification method:** two source-level assertions in `src/index.bodyLimit.test.ts`; no behavioural test (the origin function is not exported). Lead status: source-level test only.
- **Remaining risk:** the database lookup per unknown `https` origin before rate limiting remains. A custom domain reachable only over plain `http` no longer passes CORS.
- **Status:** IMPLEMENTED — AWAITING VERIFICATION

#### APP-11
- **Finding ID:** APP-11
- **Severity:** Low (Optional)
- **Affected component:** `backend/src/middleware/sanitize.ts` `PATH_TRAVERSAL_PATTERN`.
- **Evidence and reproduction conditions:** a single `replace(/(\.\.[/\\])+/g, '')` turned `....//` into `../`. No file-path sink consumes sanitised request strings (storage keys are server-generated and path-guarded), so this is defence in depth.
- **Business impact:** none known.
- **Root cause:** non-recursive filter.
- **Implemented remediation:** `9ce0ba3f`: `backend/src/middleware/sanitize.ts` (`removePathTraversal`, a single linear pass with an output stack that drops each `..` plus separator as soon as it forms; a loop-until-stable regex would be quadratic on nested input inside the 500 kB body), `sanitize.test.ts`.
- **Verification method:** `sanitize.test.ts`: `....//etc/passwd` gives `etc/passwd`, `....//....//etc`, `..././etc`, `....\\windows`; non-traversal strings (`v1.2..3`, `file...name`, `trailing..`, `dir/..`, `C:\temp\x`) unchanged; 80 000-deep nesting resolves to an empty string in under 1.5 s. Before (fixer-reported): 5 new tests failed. After: 38 of 38; LR-A.
- **Remaining risk:** none significant.
- **Status:** FIXED & VERIFIED

#### TEN-01
- **Finding ID:** TEN-01
- **Severity:** Low
- **Affected component:** `backend/src/routes/facilities.ts` POST (`:341,396`) and PUT (`:498,504`); `middleware/validators.ts:56-59,66-69`.
- **Evidence and reproduction conditions:** `POST /facilities` or `PUT /facilities/:id` with a `facilityTypeId` owned by another tenant: the tenant extension scopes the Facility row, not the nested relation, and the database foreign key is single-column. The response returned the foreign type's name and description; deleting that type later nulled the other tenant's field. Needs a tenant ADMIN who knows the foreign UUID (random v4).
- **Business impact:** minimal read of one foreign label and a cross-tenant side effect; no write to the other tenant's data.
- **Root cause:** foreign key accepted without a tenant lookup.
- **Implemented remediation:** `04da1da5`: `backend/src/routes/facilities.ts` (`assertFacilityTypeInTenant` in the POST and PUT transactions; foreign or non-string id returns `400 INVALID_FACILITY_TYPE`).
- **Verification method:** `tenant-negative-http.postgres.test.ts` `TEN-01`: POST and PUT with a foreign type, the later facility list not containing the foreign type's name, and the own-tenant type still accepted on create and update. Before (fixer-reported): POST returned 201 and PUT 200 (expected 400) and the list leaked the foreign name. After: LR-B.
- **Remaining risk:** other single-column relations rely on application checks (TEN-02).
- **Status:** FIXED & VERIFIED

#### TEN-04
- **Finding ID:** TEN-04
- **Severity:** Low
- **Affected component:** `backend/scripts/check-raw-sql-scope.cjs:34`.
- **Evidence and reproduction conditions:** the pattern matched only `$queryRawUnsafe` and `$executeRawUnsafe`; most of the raw-SQL callsites are tagged templates and were never checked. A fixture with an unscoped tagged template (`SELECT * FROM work_orders`) passed the old guard with exit 0.
- **Business impact:** a future unscoped raw query on a tenant table would pass CI.
- **Root cause:** narrow regular expression.
- **Implemented remediation:** `04da1da5`: `backend/scripts/check-raw-sql-scope.cjs` (matches tagged-template, call and generic forms, the Unsafe variants and `Prisma.sql` and `Prisma.raw` composition; skips comment-only lines and test files; optional `scanRoot`; an in-script allow-list of 14 reviewed callsites in files the fixer did not own, with a warning for stale entries), `backend/src/__tests__/rawSqlScopeGuard.test.ts`. Current tree: 327 files scanned, 336 callsites, 24 exempted, PASS.
- **Verification method:** `rawSqlScopeGuard.test.ts` (11 tests: 7 unscoped forms fail, scoped passes, pragma works, comments and test files ignored, current tree passes with no stale entries). Before (fixer-reported): old guard passed the unscoped fixture. After: LR-A.
- **Remaining risk:** still a window heuristic (40 lines before, 20 after must contain `companyId`), not a per-table check.
- **Status:** FIXED & VERIFIED

#### TEN-07
- **Finding ID:** TEN-07
- **Severity:** Low
- **Affected component:** `backend/src/routes/workOrders.ts:488`; `backend/src/services/workOrderService.ts:14,418`; `middleware/validators.ts:419-459`.
- **Evidence and reproduction conditions:** `req.body` including a client `id` reached `createWorkOrder` as the primary key. A non-UUID id was accepted; an existing id of another tenant produced 500 against 201 for an unused id, an existence oracle that needs the UUID to be known. No overwrite occurred.
- **Business impact:** existence oracle for known UUIDs; unreachable work orders with non-UUID ids.
- **Root cause:** no validation of a client-supplied primary key.
- **Implemented remediation:** `04da1da5`: `backend/src/routes/workOrders.ts` (`validateClientWorkOrderId`: UUID or absent, else 400; a primary-key collision returns `409 WORK_ORDER_ID_CONFLICT`, byte-identical for own-tenant and foreign-tenant collisions). The frontend and mobile do not send an id; valid client UUIDs still work.
- **Verification method:** 3 tests in the HTTP suite (`TEN-07`); the victim row is verified unchanged. Before (fixer-reported): non-UUID id gave 201 (expected 400), a foreign id gave 500 (expected 409). After: LR-B.
- **Remaining risk:** none known.
- **Status:** FIXED & VERIFIED

### 4.4 Low and Info findings that were not fixed

| ID | Description | Recommended fix | Status |
|---|---|---|---|
| APP-02 | Chromium `--no-sandbox` with JavaScript on and no request interception in `pdfGenerator.ts:78-99`; `companyLogo` unescaped (`:147`); `pdfWorker.ts:85-87` renders `custom` HTML verbatim. `schedulePDFGeneration` has no caller; exploitable (SSRF, local file read) only if a future route or a Redis writer enqueues raw HTML. | Disable JavaScript, intercept and abort every non-`data:` request, escape `companyLogo` and require a `data:image/` prefix, drop or restrict the `custom` branch. | IDENTIFIED — NOT FIXED |
| APP-08 = TEN-08 | `utils/bullboard.ts:72-76,348-361` mounts queue admin behind `requireRole('ADMIN')` with no `authenticate`: always 401 today, `/api/*` variants shadowed by the 404 handler, Caddy does not proxy `/admin/queues`. If someone adds `authenticate` to make it work, any tenant ADMIN could pause, clean or read all tenants' jobs. | Delete `mountBullBoardRoutes(app)` (`index.ts:556`) or guard with `authenticateAdmin` and a platform permission; add a test that `/admin/queues` and `/api/admin/queues/*` answer 401 or 404 for a tenant ADMIN token. | IDENTIFIED — NOT FIXED |
| APP-09 | `godDashboard.ts:211-213,554-556,631,960-961` pass raw `req.query` values into Prisma `where` (`?status[not]=x`); platform admins only. | Coerce with `String(...)` or validate with `query().isString()`. | RECOMMENDATION ONLY |
| AUTHN-09 | `COOKIE_DOMAIN=.neryth.com` (verified in production) makes auth cookies visible to every sub-domain; the `csrf-token` cookie is host-only, unsigned, not `__Host-` prefixed and not rotated at login. SameSite=Strict and a two-host origin allow-list keep this theoretical. | Leave `COOKIE_DOMAIN` empty unless a cross-sub-domain flow is proven necessary; sign or rotate the CSRF token at login. | IDENTIFIED — NOT FIXED |
| AUTHN-10 | In-memory limiters reset on restart; `req.ip` trusts `CF-Connecting-IP` (safe while Caddy overwrites it and the backend port is unpublished); Cloudflare gate is address-range only. | Redis store for the auth limiters (pattern in `adminRateLimitService.ts`); Authenticated Origin Pulls or a secret header (section 7, item 4). | IDENTIFIED — NOT FIXED |
| AUTHN-11 | `adminAuth.ts:325-358`: password plus trusted-device cookie sets `stepUpAt` to now, so tenant suspension, impersonation and admin-user changes skip TOTP for 10-minute windows within the 7-day device trust. | Do not set `stepUpAt` on the trusted-device path. | IDENTIFIED — NOT FIXED |
| AUTHN-13 | Socket CORS `*` and `query.token` are fixed under APP-04. `notificationStream.ts:46-50` has no per-user cap on SSE connections. | Cap SSE clients per user (for example 5). | RECOMMENDATION ONLY |
| AUTHN-14 | One `JWT_SECRET` backs five token families; user access JWT has no `iss` or `aud`. Each consumer checks a type claim; no confusion path was found. | Add `iss`/`aud` and per-purpose derived keys (as `mobileTokenService.ts:232-233` does). | RECOMMENDATION ONLY |
| AUTHN-15 | `admin.ts:1794-1860,1972-2025`: admin deactivate or role change does not revoke sessions or trusted devices (access stops immediately because every request re-reads the row; sessions revive on reactivation); impersonation tokens do not check the god session. | Call `revokeAllAdminSessions` in the same transaction; include a session lookup in the impersonation re-check. | RECOMMENDATION ONLY |
| AUTHN-16 | `registration.ts:164-222` stores an attacker-chosen password hash on a PENDING ADMIN for any email before the mailbox owner proves anything. The audit assumed the feature is off; production runs `SELF_REGISTRATION_MODE=evaluation`, so it is reachable. Severity was not re-rated for this document. Gate: the victim must click the verification link, then wait for admin approval. | After email verification force a fresh set-password step (as the invitation path does). | IDENTIFIED — NOT FIXED |
| AUTHN-17 | `passwordPolicy.ts:1-12`: 8 to 72 bytes with upper, lower and digit; no common or breached-password check; platform admins already require 12. | Raise the minimum to 12 for tenant ADMIN roles; reject an embedded top-N list. | RECOMMENDATION ONLY |
| DEP-03 | Backend advisories: `archiver` to `readdir-glob` to `minimatch` (moderate), `fast-xml-parser` via AWS SDK (low). Not reachable (`archive.append(buffer)` only; XML from our own S3 endpoint). | `npm update @aws-sdk/client-s3` and the transitive `minimatch`; do not apply npm's suggested `archiver@7.0.1` (a downgrade). | IDENTIFIED — NOT FIXED |
| DEP-04 | `god-dashboard` `react-router` 6.30.6: open redirect needs a user-controlled `to`; SSR advisory does not apply; app is not deployed. | Bump to a patched release when convenient (owner-edit only tree). | IDENTIFIED — NOT FIXED |
| DEP-05 | 17 low and moderate advisories in Expo CLI, jest, node-forge, glob, minimatch; build tooling only. | Rides the next Expo SDK bump; ignore npm's suggested downgrade. | RECOMMENDATION ONLY |
| DEP-06 | `dependabot.yml` covers GitHub Actions only; CI audits backend, frontend and Zapier only; Trivy `fs` with `ignore-unfixed: true`, no image scan, no gitleaks or CodeQL. | Add npm and Docker ecosystems; audit `god-dashboard` and `shared`; add gitleaks. | IDENTIFIED — NOT FIXED |
| DEP-07 | `.mcp.json` runs `npx -y @modelcontextprotocol/server-*` unpinned and wires a Postgres MCP to the production database over the tunnel. | Pin versions; point the Postgres MCP at a read-only role or a restored copy. | RECOMMENDATION ONLY |
| DRILL-04 | The recovery private key decrypts without a passphrase (enables unattended verification); anyone with access to the Mac user account can decrypt every backup. | Confirm FileVault is on. | RECOMMENDATION ONLY |
| DRILL-05 | `scripts/restore-offsite.sh` supports only the Backblaze path (`B2_BUCKET` required); the owner-Mac restore procedure is not scripted or documented. | Write and test a runbook or script for the owner-Mac path. | IDENTIFIED — NOT FIXED |
| INF-03 | Secrets (JWT, admin JWT, encryption key, signed-URL secret, S3 keys, SMTP, push keys) are plain environment variables visible via `docker inspect` and `/proc`; Redis password on the command line; worker receives secrets it may not need. | Docker secrets or `*_FILE` for the highest-value values; Redis password through a config file; trim worker environment. | REQUIRES APPROVAL |
| INF-04 | `Caddyfile` has no `request_body` cap and no `log` directive in any site; CSP `connect-src` includes bare `wss:`; `style-src 'unsafe-inline'`. | Add `request_body { max_size 60MB }` inside `handle /api/*`; add a JSON access log with `token` and `sig` query values dropped; restrict `wss:` to the app hosts. | REQUIRES APPROVAL |
| INF-06 | No signed restore or PITR drill evidence file in the repository or on the host; WAL archive is a host-local volume (verified: archiver 6075 archived, 0 failed; off-host WAL shipping disabled by policy, so PITR data exists only on the same VPS). The logical restore drill of 2026-11-14 passed (section 6.4). | Produce and keep one signed `pitr-drill` evidence file; state the RPO explicitly. | IDENTIFIED — NOT FIXED |
| INF-07 | `redis:7-alpine` is the only unpinned image; `xcaddy` pulls unpinned transitive Go modules; nine ops scripts `source` the `.env` file (a `$`, backtick or `$(...)` in a value is executed or mangled) while `monitor.sh` uses a safe loader; `ai-eval-runner.Dockerfile` runs as root. | Pin Redis; use the safe loader everywhere; add a non-root user to the eval image. | RECOMMENDATION ONLY |
| LIVE-05 | A staging record points at an inactive Cloudflare tunnel (0 replicas, no routes, HTTP 530). | Delete the record and the tunnel (section 7, item 10). | REQUIRES APPROVAL |
| LIVE-06 | The app host and the landing host publish different `security.txt` policies; the app one lists a mailbox and `/security` pages whose existence was not confirmed. | Publish one policy and confirm the pages exist. | IDENTIFIED — NOT FIXED |
| LIVE-08 | Bot Fight Mode is on for the whole zone and cannot be scoped on the Free plan; it may challenge the mobile app and API-key or Zapier clients of `/api`. Not verified. | Check Cloudflare security events for challenged `/api/` requests; add a skip rule if present. | IDENTIFIED — NOT FIXED |
| LIVE-14 | PostgreSQL 16.12 runs with `shared_buffers=128MB` (default, 16 GB host) and `statement_timeout=0`; `ssl=off` on the private Docker network. No impact at 55 MB. | Set a `statement_timeout` for the application role and size `shared_buffers`. | RECOMMENDATION ONLY |
| LIVE-15 | 11 single-address UFW SSH entries accumulated over time (several now belong to other subscribers); two older `.env.bak-*` copies (mode 0600) in the deploy directory. | Section 7, items 6 and 7. | REQUIRES APPROVAL |
| OPS-NEW-01 | `main` has no branch protection on GitHub. | Section 7, item 11. | REQUIRES APPROVAL |
| RBAC-02 | `workOrders.ts:544-551,571-578,625-632,668-675`: any facility-assigned TECHNICIAN can change status, complete, set waiting reason or update the checklist of any work order; valid transitions include DRAFT to OPEN, to CANCELLED and CANCELLED to DRAFT. Completion creates a pending maintenance record that a MANAGER must review. | If restricted: assignee-or-`WORK_ORDER_MANAGE` check in `lockAuthorizedWorkOrderExecution` for status changes other than completion by the assignee. Product decision. | IDENTIFIED — NOT FIXED |
| RBAC-04 | `routes/checklists.ts:17,31,126-128` are `authenticate`-only although `CHECKLISTS_READ` is ADMIN and personnel-manager only; `getResponses` returns `submittedById` to REQUESTER, contradicting rule 1 and the work-order redaction. | Strip `submittedById` for REQUESTER; gate `GET /checklists*` with the capability or `requireRole('VIEWER')`. | IDENTIFIED — NOT FIXED |
| RBAC-06 | `godDashboard.ts:24-36` allows only exact `PLATFORM_ADMIN`; `SUPER_ADMIN` has a superset in `adminPermissions.ts` yet cannot use these routes; read audit failures are tolerated. | Replace with `requireAdminPermission(...)` per route. | IDENTIFIED — NOT FIXED |
| RBAC-07 | `canAssignRole`, `isSelfRoleElevation` and `canManageSectors`/`canManageFeatureFlags` are unused outside tests; `rbac-matrix.test.ts` verifies constants, not enforcement. Real enforcement of rules 7 and 8 is in `tenantAccessService.ts` and `personnelAuthorizationService.ts`. | Delete dead helpers or call them from the real paths; re-point tests at routes and services. | IDENTIFIED — NOT FIXED |
| TEN-05 | `routes/index.ts:218-220` gate certificates, surveys and compliance by the caller-supplied `facilityId`; `GET /certificates/:id` and the survey and compliance equivalents check only the resource's own facility access. A user assigned to a feature-on facility A and a feature-off facility B can read B's certificates with `?facilityId=A`. Entitlement bypass only. | Assert `resource.facilityId === req.facility.id` in those handlers. | IDENTIFIED — NOT FIXED |
| TEN-10 | `tenantPrisma.ts:207` reads `findUnique` through the base client. Verified by test: it cannot return another tenant's row; inside an interactive transaction it cannot see that transaction's uncommitted write (pinned as `it.fails`, the one expected-fail in LR-B). | Execute through `query(args)` with `{ ...where, companyId }` as `findUniqueOrThrow` does, then drop `.fails`; or ban `findUnique` on scoped models by lint. | IDENTIFIED — NOT FIXED |
| LIVE-09 | VPS plan expires 2026-12-05; auto-renew is on. | Confirm the payment method is valid. | RECOMMENDATION ONLY |
| LIVE-10 | `main` (2026-10-04) is 686 commits behind the release line; the deployable line is not `main`. The deployed commit `7c7cff49` was later confirmed on the host. | Retarget or fast-forward `main`, or document the release line as the integration branch; fix `.github/BRANCHING.md`. | IDENTIFIED — NOT FIXED |

## 5. Multi-tenant isolation assessment

### 5.1 How isolation works

1. Identity to tenant: `authenticate` verifies the HS256 token, checks revocation (Redis, fail-closed 503), then loads the user through the tenant-scoped client, so the user row must belong to the claimed company. `req.user.companyId` comes from the database row, never from body, query, params or headers (no tenant-plane handler reads them). Role, rank and company eligibility are reloaded on each request (10 s cache with pub/sub invalidation); the authorization fingerprint includes role, rank, status, `isActive`, password hash and `securityVersion`, so role change, deactivation, password reset or tenant suspension invalidate tokens, sockets and mobile sessions.
2. Host tenant resolution is defence in depth only; the shared `app` host and localhost skip it. Caddy pins `X-Forwarded-Host` and `X-Forwarded-For`.
3. Query scoping: `getTenantPrisma(companyId)` is a Prisma `$extends` query extension over 86 allow-listed models. Reads add `companyId` last so a caller-supplied value is overridden; `findUnique` is rewritten to a scoped `findFirst`; `update` and `delete` require the id or a selector carrying the exact `companyId` and strip `companyId` from data; create and upsert force `companyId`. Since `04da1da5`, the three previously unhandled operations are scoped and any operation without a handler is refused on scoped models.
4. Facility scoping: `facilityResolver`, `assertFacilityAccess`, `facilityScopeService`; non-admins need a `FacilityAssignment`.
5. Database layer: 100 composite `(id, companyId)` foreign keys bind child rows to the same tenant (for example systems to facility, parts to system). About 60 other relations are single-column (TEN-02). There is no row-level security (TEN-06).
6. Sensitive mutations re-authorise inside the transaction under row locks; raw SQL carries explicit `"companyId"` predicates (207 raw callsites reviewed; 15 without `companyId` in the text, all benign).
7. Background work: BullMQ and pg-boss payloads carry `companyId` and open the scoped client; cross-tenant cron scans use the global client but write explicit `companyId` (verified for the scheduler by a two-tenant real-database test).
8. Sockets: room names derive from verified `companyId`, facility and work-order scope; scope is re-resolved on every event. SSE is keyed by the authenticated user and closed at token expiry.
9. RAG: every vector query filters `companyId` and `facilityId`; the facility is authorised by the route.
10. Files: object keys are `<companyId>/<category>/<uuid>`, re-asserted on read; downloads go through authenticated routes with facility checks and a malware verdict gate; `/uploads` is denied; signed download links are HMAC bearer capabilities with a 24 h cap.
11. API keys: the key embeds the company id; scope is permissions plus an explicit facility list, enforced in every external handler.

### 5.2 What the negative suite covers

`backend/src/__tests__/integration/tenant-negative-http.postgres.test.ts` (with `tenantNegativeResources.ts`, `tenantNegativeHarness.ts`, `tenantNegativeGate.ts`, `tenantNegativeDb.ts`) boots the real app (CSRF, sanitisation, tenant resolver, rate limiters, real routers, real tenant extension, real PostgreSQL); process side effects (listen, queues, Redis revocation lookup, sockets, schedulers) are stubbed. Two tenants, each with two facilities and ADMIN, MANAGER, TECHNICIAN, VIEWER and REQUESTER (non-admins assigned to F1). Every negative has controls: the owner's identical request must succeed, the attacker's own request on its own row must succeed, a refusal means 403 or 404 (400, 409, 422 accepted for writes), the victim marker must not appear in any body or list, and a fingerprint of the victim row and its child counts must be unchanged. Same-tenant facility isolation reuses the table: a facility-1 MANAGER must succeed on an F1 row and be refused the identical request on an F2 row.

Coverage, condensed (all passing; the one same-tenant leak it found is TEN-NEW-01):

| Area | Resources covered (read, list, update, delete, child-create as applicable) | Gaps inside the area |
|---|---|---|
| Work execution | work orders, comments, checklist items, time entries, maintenance records, maintenance photos (read, list, caption) | WO materials update and child create (apply-bom, consume, return); maintenance photo delete and upload (multipart) |
| Assets and stock | systems, parts, inventory items, stock movements, suppliers | part child create (BOM, running hours) |
| Procurement | purchase orders (read, list, update, cancel), material requests (read, list, cancel) | PO and material-request create and other transitions |
| Documents | documents (read, delete), document download, manuals (read, list, delete), certificates, surveys (read, list, update, delete) | document and manual update and upload; certificate and survey child create (findings) |
| Identity and access | users and personnel (read, list, role update, invitation with foreign facility or rank), ranks, API keys (list, update, revoke, rotate, create with foreign facility), devices (list, force-remove), facilities (including `facilityTypeId` and mass assignment of `companyId`), facility types | personnel delete (legacy endpoints retired), API-key usage |
| Integrations and notifications | webhooks (list, update, delete), integrations (list, update, delete, create), notifications | webhook `test` and `replay` (they make outbound requests), inbound `webhook/receive` |
| Reports and QR | reports (read, list, export, delete), QR codes (part, system, facility labels) | report generate; QR batch generation |
| Shifts | shifts (list, update, create) | handover |
| Platform plane | tenant ADMIN and tenant SUPER_ADMIN tokens against 14 platform-admin endpoints (`/admin/tenants` including POST, PATCH and suspend, `/admin/god/*`, analytics, usage, support, activity, `/api/health/detailed`) on both `/api` and `/api/v1`: all 401, nothing planted; global search for all five roles | none listed |
| Mass assignment | `companyId` on facility create and update and on work-order create; foreign facility, system, part or assignee on work-order create and update | other resource types |

The extension itself has two further suites: `tenant-prisma-operations.postgres.test.ts` (7 tests against the real extension) and `config/tenantPrisma.failClosed.test.ts` (4 tests).

### 5.3 What it does not cover

- Not covered at all: maintenance types, PM thresholds, BOM, running hours, SLA, checklist templates and responses, compliance checks and frameworks, fleet, dashboard, predictions, measurements, AI conversations and RAG, notification preferences, support, feedback, the external API (API-key authentication), mobile, socket rooms, multipart uploads (documents, maintenance photos), webhook test and replay, the inbound integration webhook, procurement creation and transitions other than cancel.
- Earlier suites (`hostile-isolation-release-gate.postgres`, `facility-isolation`, RAG and vector tests, `mobile-sync-hostile.postgres`, `externalApi.test`) cover some of these at service or unit level; the audit's heuristic scan found no route test file at all for adminActivity, dashboard, facilityTypes, maintenanceTypes, materialRequests, procurementInbox, procurementReconciliation, purchaseOrders, runningHours and search, and several route test files without any cross-tenant assertion.
- Not tested: a vertical matrix that every ADMIN-only route returns 403 to MANAGER; impersonation tokens against sensitive routes (RBAC-05); behaviour under a restricted database role (no RLS exists to test).
- The suite leaves its synthetic rows in the database it runs against; it must use a disposable database.
- The HTTP suite is opt-in: without `RUN_POSTGRES_INTEGRATION=1` and `NERYTH_TENANT_NEGATIVE_DATABASE_URL` it passes as skipped. CI now sets them (commit `6d3c15ea`), which has not yet run. CI-NEW-01: only 2 of 22 older `*.postgres.test.ts` suites are enabled in CI.
- The raw-SQL guard remains a window heuristic (TEN-04).

### 5.4 Defence-in-depth gap and realistic plan

Facts: no RLS policy exists in the 76 migrations, in `src/`, or on the production database (0 policies, verified). The earlier audit refers to a `20260211100000_add_rls_policies` migration that is not in the tree; a row with that name is among the 25 pre-baseline rows in `_prisma_migrations` on the production copy (DB-NEW-01), so RLS appears to have been lost when the history was squashed into `20260710120000_v76_baseline`; this was not investigated. About 60 relations have single-column foreign keys (TEN-02). Production connects as `neryth_app`, which is a prerequisite for RLS; its grants were not verified.

Value of adding RLS: it would contain the classes behind TEN-02, TEN-03 and TEN-10 (forgotten scope, raw SQL, relation `include`) and SQL injection or RAG poisoning, since a compromised handler could not read another tenant.

Cost and risk: every query must run in a transaction with `SET LOCAL app.tenant_id` (one extra round trip per request, and the non-transactional paths break); cross-tenant jobs and pre-tenant lookups (cron, webhook lookup before the tenant is known, login, registration, admin plane, `planService`, usage metering) need a separate role with `BYPASSRLS` or policy exceptions; the 100 composite keys and `FOR UPDATE` raw SQL must be tested under the restricted role; pgvector plans must be re-benchmarked.

Realistic plan (product decisions, none started):

1. Before any migration work, resolve DB-NEW-01 (pre-baseline migration rows and schema drift on the production copy). `migrate deploy` of the audit's index migration applied in about 0.45 s on that copy, but `migrate diff` is not empty; do not run `migrate dev` or `db push` against anything real.
2. Phase 1: composite foreign keys `(fk, companyId)` to `(id, companyId)` for the highest-risk relations: `work_orders.assignedToId`, `documents.workOrderId/systemId/partId`, `facility_assignments.userId/facilityId`, `part_assignments.*`, `facilities.facilityTypeId`. Pattern already used. Needs a data audit first (`scripts/audit-work-order-assignees.ts` exists). Add a negative test that inserts a cross-tenant reference with the base client and expects a constraint error.
3. Phase 2: RLS in shadow mode on 5 or 6 hot tables (work orders, documents, document embeddings, users, facility assignments, notifications) with `FORCE ROW LEVEL SECURITY`, a `neryth_app` role without `BYPASSRLS` and a second `neryth_platform` role for cross-tenant jobs. Do not start before the HTTP negative suite runs in CI and covers the section 5.3 gaps.
4. Phase 3: expand to the remaining tenant tables.

## 6. Infrastructure and edge

"Verified" means observed in this audit (public request, dashboard in read-only mode, read-only SSH, or a drill). "Declared only" means stated in the repository or runbooks and not confirmed in production.

### 6.1 Cloudflare (zone `neryth.com`, Free plan)

| Item | State | Basis | Finding |
|---|---|---|---|
| DNS | 18 records; apex, `www`, `app` and `admin` proxied; CAA allows only Let's Encrypt; SendGrid CNAMEs DNS-only; MX to Cloudflare Email Routing; SPF and DKIM present | Verified | |
| DMARC | `p=none` on the apex and on the invitations sub-domain; dashboard warning | Verified | LIVE-02 |
| Staging record | points to an inactive tunnel (HTTP 530) | Verified | LIVE-05 |
| TLS | Full (strict); minimum TLS 1.2; TLS 1.3 on; Always Use HTTPS on; Cloudflare-level HSTS off (the origin sends HSTS with preload); Universal certificate valid to 2027-01-16; CT alerts active | Verified | |
| Authenticated Origin Pulls | off, global and zone | Verified | INF-01 ≈ LIVE-03 |
| WAF and rate limits | 1 custom rule ("Block common exploit probes", 542 events in the displayed window); 1 rate-limit rule on authentication endpoints of `app` and `admin` (0 events; the Free plan allows one); managed free ruleset and HTTP DDoS protection on; no IP access rules | Verified | |
| Bot Fight Mode | on for the zone, cannot be scoped | Verified (setting); effect on API clients not verified | LIVE-08 |
| Zero Trust and Access | not configured; `admin` host not behind Access | Verified | INF-05 = LIVE-04 |
| Caching | no cache rules or page rules | Verified | |
| Account | single member (Super Admin), 2FA on, no account API tokens | Verified | LIVE-07 |
| Response headers | apex: strict CSP, HSTS preload, `nosniff`, `X-Frame-Options: DENY`; app and admin: nonce-based CSP (`style-src 'unsafe-inline'` present), HSTS preload, `noindex`; `/api/health` returns `{"status":"ok"}` with no version or commit | Verified | INF-04 (CSP breadth) |
| `security.txt` | two different policies on the app and landing hosts | Verified | LIVE-06 |

### 6.2 Origin exposure

| Item | State | Basis | Finding |
|---|---|---|---|
| Layer-7 guard against direct access | direct TLS connection to the origin with `Host: app.neryth.com` from a non-Cloudflare address completes the handshake and the stream is then reset (`cloudflare_origin_only` abort) | Verified | INF-01 ≈ LIVE-03 |
| Firewall scope | UFW allows 80 and 443 from anywhere (IPv4 and IPv6); port 80 answers 308 to any source | Verified | INF-01 ≈ LIVE-03 |
| Cloudflare-only enforcement by secret or client certificate | absent | Verified | INF-01 ≈ LIVE-03, AUTHN-10 |
| Listeners | 22, 80, 443 (plus loopback); Postgres, Redis and the backend port are not published; unauthenticated Redis `PING` answers `NOAUTH` | Verified | |
| Docker ingress chain | `NERYTH-INGRESS` in `DOCKER-USER` present: on the external interface only established traffic and TCP 80 and 443 pass, all else dropped | Verified | |
| Admin SPA | `god-dashboard` is not deployed; `admin.neryth.com` is served by the main SPA bundle | Verified | INF-05 = LIVE-04 |
| Caddy configuration | no difference between the deployed `Caddyfile` and HEAD; `caddy validate` passes; origin certificate from Let's Encrypt (DNS challenge), valid to 2027-01-04, auto-renewing | Verified | |

### 6.3 Host hardening

| Item | State | Basis | Finding |
|---|---|---|---|
| OS and patching | Ubuntu 24.04.4, kernel 6.8.0-147; reboot pending for a newer kernel and `libc6`; 40 upgradable packages; unattended-upgrades active, automatic reboot off | Verified | LIVE-12 |
| SSH | key-only, `PermitRootLogin no`, password and keyboard-interactive off, `AllowUsers` the deploy user only, `MaxAuthTries 4`, forwarding off; 2 authorised keys for the deploy user, none for root | Verified | |
| UFW | active, default deny; port 22 allowed from 11 single-address entries (several stale) | Verified | LIVE-15 |
| fail2ban, chrony, docker firewall unit | active; sshd jail present, 0 bans; time synchronised | Verified | |
| Privilege | the deploy user has passwordless sudo and Docker group membership (root-equivalent); root has a password usable only through the Hostinger console; the Hostinger account can reset the root password | Verified (no separate finding raised) | LIVE-07 |
| Containers | 6 running and healthy, `restart=always`; backend and worker run as `node` with a 2 GiB limit; Caddy, Postgres and Redis default user, no hardening or memory limit; ClamAV hardened | Verified | INF-02 = LIVE-16 |
| PostgreSQL | 16.12, 23 of 100 connections used, `shared_buffers=128MB`, `statement_timeout=0`, `ssl=off` (private Docker network), 0 RLS policies | Verified | LIVE-14, TEN-06 |
| Secrets at rest | `.env` mode 0600 plus two older `.env.bak-*` copies (mode 0600); contents not read | Verified | LIVE-15 |
| Production flags | `NODE_ENV=production`, `STORAGE_PROVIDER=s3`, `BACKUP_OFFSITE_MODE=owner-mac-pull`, `COOKIE_DOMAIN=.neryth.com`, `SELF_REGISTRATION_MODE=evaluation` | Verified | AUTHN-09, AUTHN-16, DRILL-03 |
| Scheduled jobs | `neryth-backup`, `neryth-pitr-local`, `neryth-host-baseline` OK; `neryth-monitor` failing since 2026-11-09; `neryth-wal-archive` and `neryth-pitr-base` failing (exit 78) | Verified | LIVE-11 |
| Capacity | disk 17 of 193 GB, memory 2.5 of 16 GB, no swap, no OOM kills; log rotation 10 MB by 5 | Verified | |
| Application health | `/api/health/ready` ready; 0 error-level log lines in 24 h; ClamAV signatures fresh | Verified | |
| Release integrity | `7c7cff49` equals HEAD equals image label; no drift in compose, Caddyfile or Dockerfiles | Verified | LIVE-10 |
| Hostinger | KVM 4 plan, Frankfurt; hPanel firewall 0 rules; malware scanner on; provider backups weekly; plan expires 2026-12-05, auto-renew on | Verified | LIVE-07, LIVE-09 |
| Alert mail transport | `msmtp` installed; delivery of degraded-backup alerts not confirmed | Declared only | LIVE-01 |

### 6.4 Backups and restore drill

| Item | State | Basis | Finding |
|---|---|---|---|
| Local nightly encrypted dumps and uploads archive | present for every day to 2026-11-14 00:30 | Verified | |
| Off-site copy | owner-Mac pull every 30 minutes; stale for about 6 days at audit start; earlier gap of about a month; latest nightly marker `offsite_committed=false` | Verified | LIVE-01, DRILL-01 |
| Off-site validation | fails (gpg-agent socket); host keeps reporting unacknowledged | Verified | DRILL-02 |
| Append-only Backblaze B2 with Object Lock, signed and encrypted sets | described in `scripts/backup.sh` and the runbooks; production mode is `owner-mac-pull` and provider archival is disabled by policy | Declared only (not active) | LIVE-11 |
| WAL and PITR | `archive_mode=on`, 6075 archived and 0 failed, local spool 127 files and 609 MB; no off-host copy; PITR never exercised | Verified (local); not tested | INF-06, LIVE-11 |
| Restore drill | newest off-site set `scheduled_20261114_003013` (release `7c7cff49`): manifest signature valid; ciphertext SHA-256 matches the manifest; dump decrypted with the recovery key (4.05 MB to 4.74 MB); `pg_restore --exit-on-error` into an empty database passed in about 2 s; 111 tables, 56 companies, 74 users, 28 work orders, 101 migration rows, extensions `btree_gist`, `pgcrypto`, `vector`, identical to a live read-only dump of the same day; uploads archive decrypted (25 entries). First restore evidence for this system. | Verified | |
| Uploads in object storage | outside the backup set; bucket protection unknown | Verified (gap); bucket not accessible | DRILL-03 |
| Recovery key | no passphrase | Verified | DRILL-04 |
| Restore procedure | repository script supports only the B2 path | Verified | DRILL-05 |
| Not covered by the drill | WAL replay, full restore onto a fresh host with the application started, object-storage content | Not tested | INF-06, DRILL-03 |

## 7. Items that require approval or owner action

Every item is proposed, not applied. Do items marked "stage first" in a staging or maintenance window. Items that change `Caddyfile`, `docker-compose.prod.yml` or `Dockerfile.*` need explicit approval because CLAUDE.md lists them as protected.

### Checklist

- [ ] 1. DMARC (LIVE-02)
- [ ] 2. Firewall scope for 80 and 443 (INF-01 ≈ LIVE-03)
- [ ] 3. Cloudflare Access for the admin host (INF-05 = LIVE-04)
- [ ] 4. Authenticated Origin Pulls or a shared-secret header (INF-01 ≈ LIVE-03, AUTHN-10)
- [ ] 5. Host reboot (LIVE-12)
- [ ] 6. UFW allow-list clean-up (LIVE-15, LIVE-01)
- [ ] 7. Stale `.env.bak-*` files (LIVE-15)
- [ ] 8. Container hardening diff (INF-02 = LIVE-16)
- [ ] 9. TOTP for the second platform admin (LIVE-13, APP-01 = AUTHN-06)
- [ ] 10. Dangling staging DNS record (LIVE-05)
- [ ] 11. Branch protection (OPS-NEW-01, DEP-02)
- [ ] 12. Off-site backup transport (LIVE-01, DRILL-01, DRILL-02, LIVE-11)
- [ ] 13. Object-storage versioning (DRILL-03)

### 7.1 Details

#### 1. DMARC (LIVE-02)
- **Exact change:** on the apex and on the invitations sub-domain, change the `_dmarc` TXT record from `p=none` in stages: first add an aggregate-report address (`rua=mailto:<report mailbox>`) and keep `p=none` for 2 to 4 weeks while reading reports and confirming that SPF or DKIM aligns for every sender (Cloudflare Email Routing, SendGrid on the sub-domain); then `p=quarantine; pct=25`, then `pct=100`, then `p=reject`.
- **Why:** spoofed invitation and password-reset mail is currently not rejected.
- **Risk if not done:** phishing in Neryth's name succeeds against recipients' mail servers.
- **Risk of doing it:** legitimate mail from a sender that is not aligned (a forgotten system, a forwarding path) is quarantined or rejected; invitations and resets could silently fail.
- **Rollback:** set the record back to `p=none` (DNS TTL applies).

#### 2. Firewall scope for 80 and 443 (INF-01 ≈ LIVE-03)
- **Exact change:** replace the UFW rules `allow 80/tcp` and `allow 443/tcp` (IPv4 and IPv6) with allow rules from Cloudflare's published IPv4 and IPv6 ranges only, and make the same change in the `NERYTH-INGRESS` chain in `DOCKER-USER` (published container ports bypass UFW). Persist it in `scripts/bootstrap-host.sh` (`:628-629,654-655`). Do not combine with SSH changes.
- **Why:** removes direct L3 and L4 exposure of the origin and the TLS fingerprint that discloses the origin address.
- **Risk if not done:** floods and scans that bypass Cloudflare reach the origin; the L7 guard is the only barrier.
- **Risk of doing it:** the `:443` on-demand site for non-Cloudflare custom domains stops working; stale range lists drop legitimate traffic; a mistake takes the site down.
- **Rollback:** re-add the two allow-anywhere rules in UFW and the chain (from the hPanel console if SSH is affected).

#### 3. Cloudflare Access for the admin host (INF-05 = LIVE-04)
- **Exact change:** create a Zero Trust Access application for `admin.neryth.com` (including its `/api` paths used by the admin plane) with a policy that allows only named administrator identities through a one-time-PIN or identity-provider login, session duration of a few hours.
- **Why:** puts a second, independent authentication layer in front of the cross-tenant operator plane.
- **Risk if not done:** any flaw in admin authentication is reachable from the whole internet.
- **Risk of doing it:** administrators locked out if the policy or identity provider is wrong; non-browser admin calls (scripts) need a service token; WebAuthn and the impersonation hand-off to tenant hosts must be re-tested.
- **Rollback:** disable or delete the Access application (immediate); keep the Cloudflare dashboard session open while testing.

#### 4. Authenticated Origin Pulls or shared-secret header (INF-01 ≈ LIVE-03, AUTHN-10)
- **Exact change:** option A (preferred): add a Cloudflare Transform Rule that sets a request header `X-Neryth-Origin-Auth` to a secret on all proxied hosts, then change the `cloudflare_origin_only` snippet so that a request without the matching header is aborted (`@no_secret not header X-Neryth-Origin-Auth {$CF_ORIGIN_AUTH_SECRET}`), and add `CF_ORIGIN_AUTH_SECRET` to the `frontend` service environment in compose. Option B: enable Authenticated Origin Pulls with a per-zone client certificate and `client_auth` in Caddy (the shared Cloudflare certificate does not stop other Cloudflare customers). Order: create the rule first (header sent but ignored), then deploy the Caddy check. Add a regression assertion to `scripts/check-ops-security.cjs`.
- **Why:** makes the origin accept only this zone's traffic, so the WAF, rate-limit and Turnstile edge rules cannot be bypassed through another Cloudflare account.
- **Risk if not done:** edge protections remain bypassable by any Cloudflare customer who learns the origin address.
- **Risk of doing it:** a wrong secret or a missed host causes a full outage for the fixed hosts; the custom-domain `:443` site must stay outside the gate.
- **Rollback:** deploy the previous Caddyfile (the rollback compose set exists on the host) or remove the matcher; the Transform Rule can stay.

#### 5. Host reboot (LIVE-12)
- **Exact change:** schedule a maintenance window; before it, take a manual encrypted backup and confirm the off-site pull (item 12); reboot; afterwards check that all 6 containers are healthy, `/api/health/ready`, the systemd timers, UFW and the `NERYTH-INGRESS` chain, fail2ban, and that the kernel is 6.8.0-149 or later. Optionally enable unattended reboot at a fixed hour only after the first manual reboot has gone cleanly.
- **Why:** the installed kernel and `libc6` fixes are not active until a reboot.
- **Risk if not done:** known kernel and libc vulnerabilities stay exploitable.
- **Risk of doing it:** a few minutes of downtime; a failed boot needs the Hostinger console; Docker ingress rules not re-applied would expose or block ports.
- **Rollback:** select the previous kernel in GRUB through the console; no data change is involved.

#### 6. UFW allow-list clean-up (LIVE-15, LIVE-01)
- **Exact change:** list the SSH rules by number, keep the owner's current address and any address that is still needed, delete the stale entries (11 exist), and verify a fresh SSH session before closing the old one. Do this together with item 12; do not delete the only entry the owner-Mac pull depends on before the replacement transport exists.
- **Why:** stale ISP addresses now belong to other subscribers who can reach the SSH port.
- **Risk if not done:** a wider SSH attack surface (key-only authentication and fail2ban remain).
- **Risk of doing it:** locking the owner out of SSH and breaking the backup pull.
- **Rollback:** re-add rules from the Hostinger web console (root-equivalent access path).

#### 7. Stale `.env.bak-*` files (LIVE-15)
- **Exact change:** after confirming the current `.env` and the rollback image set do not need them, securely delete the two older `.env.bak-*` copies in the deploy directory (`shred -u`), and store future backups only in the password manager.
- **Why:** they contain older copies of production secrets next to the live file.
- **Risk if not done:** any read of the deploy directory exposes secret values that may still be valid.
- **Risk of doing it:** losing the ability to revert an environment change.
- **Rollback:** none for the deleted files; take an encrypted copy into the password manager first if a revert path is wanted. Rotate any secret that was identical in a deleted file and is no longer wanted.

#### 8. Container hardening diff (INF-02 = LIVE-16)
- **Exact change** (from `sec-appvuln-infra.md`, to be tested in staging): add `security_opt: ["no-new-privileges:true"]` to backend, worker, frontend, db and redis; `cap_drop: [ALL]` to backend, worker, frontend (plus `cap_add: [NET_BIND_SERVICE]`) and redis; `pids_limit: 512` to backend and worker; `tmpfs: ["/tmp"]` for the worker (consider `read_only: true` with a writable log volume); split the single network into `edge` (Caddy and backend and worker, outbound internet) and `data` (db, redis, clamav, `internal: true`); backend and worker join both. Add an assertion to `scripts/check-ops-security.cjs`.
- **Why:** limits what a Caddy or Chromium compromise can do and separates the public service from the data stores.
- **Risk if not done:** a compromised public-facing container has root and direct network reach to Postgres and Redis; the Cloudflare DNS token in Caddy's environment can be stolen.
- **Risk of doing it:** the worker health check writes to `/tmp`; Caddy needs its data directory and the low-port capability; the backend and worker need outbound access (SMTP, AI provider, storage); a mistake stops the stack.
- **Rollback:** redeploy the previous compose file (the deploy script keeps a rollback compose and image set).

#### 9. TOTP for the second platform admin (LIVE-13, APP-01 = AUTHN-06)
- **Exact change:** the account owner signs in and completes TOTP enrolment (and stores the recovery codes), or the account is deactivated. Recommended code change afterwards (separate decision): require a one-time enrolment token for first TOTP enrolment so the password alone cannot enrol.
- **Why:** one platform admin is single-factor and can enrol with the password only.
- **Risk if not done:** that account controls every tenant with one factor.
- **Risk of doing it:** lock-out of that admin if enrolment fails.
- **Rollback:** another platform admin resets or reactivates the account.

#### 10. Dangling staging DNS record (LIVE-05)
- **Exact change:** note the record's name and target, delete the `neryth-staging-*` CNAME and the inactive tunnel (0 replicas, no routes).
- **Why:** an unused proxied hostname is stale attack surface and a take-over candidate.
- **Risk if not done:** a future tunnel or misconfiguration could serve content under the Neryth zone.
- **Risk of doing it:** a planned staging environment loses its name.
- **Rollback:** re-create the record and tunnel from the noted values.

#### 11. Branch protection (OPS-NEW-01, DEP-02)
- **Exact change:** on GitHub, protect `main` and the release line `codex/security-phase0-20261028`: require a pull request, require the CI jobs from `ci.yml` to pass, block force-pushes and deletions, dismiss stale approvals. Because the repository has one owner, set required approvals to 0 or allow the owner to bypass, otherwise the owner cannot merge.
- **Why:** nothing currently stops a direct push or a merge without checks.
- **Risk if not done:** unreviewed or failing code reaches the deployed line.
- **Risk of doing it:** blocked emergency merges; a required check that is renamed leaves PRs unmergeable.
- **Rollback:** remove or relax the rule in repository settings.

#### 12. Off-site backup transport (LIVE-01, DRILL-01, DRILL-02, LIVE-11)
- **Exact change:** choose one durable path. (a) Re-enable provider off-site (`BACKUP_OFFSITE_MODE=b2`, the append-only Object Lock design already in `scripts/backup.sh`); costs money and departs from the zero-cost owner-Mac policy. (b) Keep the owner-Mac pull but reach the host over a private overlay or VPN so SSH no longer depends on the owner's public address. (c) Push from the host to storage the owner controls. Whichever is chosen: fix the owner-Mac validation so it does not need a gpg-agent socket (DRILL-02); make `scripts/install-production-schedules.sh` install only the timers that match the backup mode (LIVE-11); write the owner-Mac restore runbook (DRILL-05); confirm alert mail delivery.
- **Why:** the current design failed for a month and again for 6 days, each time silently.
- **Risk if not done:** the next address change leaves the only copies on the production host again.
- **Risk of doing it:** (a) cost and a new secret store; (b) a new network dependency and a firewall change; (c) a new credential on the host. Schedule changes can leave the monitor red or hide a real failure if done carelessly.
- **Rollback:** return to the owner-Mac pull with the address allow-list while the replacement is proven.

#### 13. Object-storage versioning (DRILL-03)
- **Exact change:** the owner opens the storage account, enables bucket versioning (and, if supported, a lifecycle rule for non-current versions and optionally object lock), records whether any second copy exists, and adds a periodic bucket inventory or sync to the backup set.
- **Why:** documents, manuals and photos uploaded since the switch to `s3` are not in any backup and the bucket's protection is unknown.
- **Risk if not done:** an accidental or malicious delete, or a provider-side loss, is unrecoverable.
- **Risk of doing it:** storage cost grows with retained versions; delete markers complicate listing.
- **Rollback:** suspend versioning (existing versions remain).

### 7.2 Other items needing approval or an owner decision

| Item | Change proposed | Why and risk if not done | Risk of doing it and rollback |
|---|---|---|---|
| DEP-01 | One PR bumping `Dockerfile.backend`, `Dockerfile.frontend` and `NODE_VERSION` in `ci.yml` to the current 22.x LTS digest; update `docker-image-base-pinning.test.cjs`; run `trivy image` on the built images outside the sandbox. | Unpatched runtime and base layers; vulnerability scan has not run. | Behaviour change from a new Node and Chromium; roll back by redeploying the previous images. |
| INF-03 | Docker secrets or `*_FILE` for the highest-value secrets; Redis password through a config file; trim worker environment. | Secrets visible via `docker inspect`, `/proc` and `ps`. | Compose and entrypoint changes; roll back with the previous compose file. |
| INF-04 | `request_body { max_size 60MB }` inside `handle /api/*`; JSON access log with `token` and `sig` query values dropped; replace bare `wss:` with the app hosts. | No origin-side access trail; body-size abuse relies on the backend. | A too-low body cap breaks uploads (limit is 52 MB); roll back the Caddyfile. |
| LIVE-11 | Install only the timers that match `BACKUP_OFFSITE_MODE` (with item 12). | Permanently red units hide real failures. | Removing a timer by mistake stops a needed job; re-enable with `systemctl`. |
| INT-03 (rollout) | Tell every integration sender that the HMAC is now over the exact bytes sent. Not an approval, but the signing contract changed. | Senders that signed a different serialisation will start to fail. | Revert only the webhook raw-body change (the route-specific parser in `index.ts` and the HMAC line in `routes/integrations.ts`) if senders cannot adapt. |
| AUTHN-03 (rollout) | Find active API keys whose hash starts with `$2` and have each tenant rotate them. | Legacy keys keep the 72-byte weakness until rotated. | Rotation invalidates the old key; clients must be updated. |
| APP-03 (clean-up) | One-off query for stored `documentUrl` values that are not `http(s)` or `uploads/...`; fix or clear them. | Legacy values stay in the database and render as text. | Clearing a value loses the reference. |
| DRILL-04 | Confirm FileVault is enabled on the owner's Mac. | The unprotected recovery key makes disk encryption the only protection. | None. |
| LIVE-09 | Confirm the payment method for the VPS plan that expires 2026-12-05. | Expiry takes production down. | None. |
| DB-NEW-01 (pre-deploy) | Understand the 25 pre-baseline migration rows and the schema drift on a copy of production before the next production deploy; run `migrate deploy` only, never `migrate dev` or `db push`. | The next deploy could behave unexpectedly. | Not a system change; done on a copy. |

## 8. Post-review addendum

The independent security review of the fix commits found no Critical or High defect, 2 Medium and 10 Low. REV-S-01 … REV-S-05 were fixed in commit `9cc84479`; the rest is in the backlog. Findings, responses, statuses and the final verification numbers are in [12_POST_REVIEW_ADDENDUM.md](12_POST_REVIEW_ADDENDUM.md), which supersedes this document where they differ (notably: the `documentUrl` rule, the re-authentication lockout namespace, the 2200 ms failed-login floor, and the test counts).
