# 05 - Performance Report

Neryth (multi-tenant maintenance SaaS for ship operators). Audit branch `audit/full-system-audit-20261114`, cut from `53d6ee9f`. Date 2026-11-14. Linked from `docs/audit/00_EXECUTIVE_SUMMARY.md`.

Precedence: `docs/audit/_raw/lead-decisions.md` overrides every other input.

Status vocabulary (exactly one per finding): `FIXED & VERIFIED`, `IMPLEMENTED — AWAITING VERIFICATION`, `IDENTIFIED — NOT FIXED`, `BLOCKED — ACCESS REQUIRED`, `REQUIRES APPROVAL`, `RECOMMENDATION ONLY`.

---

## 1. Scope, method and limits

This report separates three kinds of statement and never mixes them:

- **Measured**: a number produced by a tool run in this audit (build, test, bundle tables, budget script, `curl` on public URLs, host readings over read-only SSH, PostgreSQL settings). The source is named.
- **Static**: an argument from code or schema. No timing, no plan. Labelled "static".
- **Expected**: a predicted effect of a change in this audit. Labelled "expected, not measured".

**Measured in this audit**
- Build, typecheck and test durations and counts (before and after).
- Frontend and god-dashboard bundle tables from the Vite build logs (before and after).
- Landing page weights against the budget script (before and after, like for like).
- Production host resource usage and container memory, as a single point-in-time reading (`live-infra.md`).
- PostgreSQL settings as verified on the host.
- Public HTML wire size of the landing page (`curl`, before the fixes).

**Not measured, and why** (full table in section 6)
- API p50/p95/p99 latency, database query latency and plans, Core Web Vitals in a browser, behaviour under load.
- Reasons: production has no representative load (all 56 companies and 74 users are test accounts, owner statement of 2026-11-14); no disruptive load testing was run against production; the full local stack (backend, worker, Redis, ClamAV, frontend) was not started for performance runs; the database used for tests is tiny (tens of rows in the core tables).
- No static finding in this report is presented as a measurement.

**Post-fix bundle sizes** come from the post-fix verification run logs (`fe-build.log`, `gd-build.log`; both complete, with the Vite chunk tables). They are not yet transcribed into `09_TEST_RESULTS.md`.

**Environment caveat.** The baseline ran in a macOS sandbox that blocks loopback sockets and `/tmp` writes (`baseline.md` section 1); several baseline test failures and durations are artefacts of that. The post-fix runs were made outside that restriction for the backend (lead-run) and under unrecorded conditions for the frontend. Durations are therefore not like-for-like and are shown for orientation only.

---

## 2. Summary

Register rows: 6 (findings owned by this report). Performance findings owned by the other reports (DB-09, DB-10, DB-11, DB-13, DB-16, DB-22, DB-23, DB-24 and others) are listed in section 8 with a pointer and are counted in `03_DATABASE_AUDIT.md` and `04_FUNCTIONAL_AUDIT.md`, not here.

| Severity | FIXED & VERIFIED | IMPLEMENTED — AWAITING VERIFICATION | IDENTIFIED — NOT FIXED | BLOCKED — ACCESS REQUIRED | REQUIRES APPROVAL | RECOMMENDATION ONLY | Total |
|---|---|---|---|---|---|---|---|
| High | 0 | 0 | 0 | 0 | 1 | 0 | 1 |
| Medium | 0 | 0 | 0 | 0 | 1 | 0 | 1 |
| Low | 0 | 0 | 1 | 0 | 0 | 1 | 2 |
| Not rated in the source | 0 | 0 | 2 | 0 | 0 | 0 | 2 |
| **Total** | **0** | **0** | **3** | **0** | **2** | **1** | **6** |

- PERF-01 and PERF-02 are two baseline observations (`baseline.md` section 8) that carry no ID or severity in the source. They are given IDs here so they can be tracked; no severity is invented.
- PERF-02 is also a product decision (the god dashboard is deployed nowhere): `IDENTIFIED — NOT FIXED (product decision)`.
- No performance finding of this report was fixed. The performance-relevant fixes of this audit sit in other findings and are listed in section 7 with their expected, unmeasured effect.

---

## 3. Findings register

| ID | Severity | Class | Area | One-line description | Status |
|---|---|---|---|---|---|
| PERF-01 | Not rated | Confirmed (measured bundle) | Frontend bundle | Eager `phosphor-vendor` icon chunk of 459.61 kB (102.05 kB gzip) inside an initial JS of about 1,536 kB (441 kB gzip); after the audit the app entry chunk (601.74 kB) also crossed the 600 kB Vite warning limit | IDENTIFIED — NOT FIXED |
| PERF-02 | Not rated | Confirmed (measured bundle) | God dashboard | Single 860.72 kB JS chunk (238.10 kB gzip), no route splitting; the package is deployed nowhere | IDENTIFIED — NOT FIXED (product decision) |
| SEO-03 | High | Confirmed (measured on the wire) | Landing HTML | HTML served uncompressed: 53,900 B on the wire for `/en/` against about 9,900 B gzip; needs a Caddyfile and Cloudflare change | REQUIRES APPROVAL |
| SEO-04 | Medium | Confirmed (headers) | Landing HTML | Every HTML response is `no-store` at browser and CDN; every view pays the full origin round trip | REQUIRES APPROVAL |
| LIVE-14 | Low | Confirmed | PostgreSQL | Default `shared_buffers=128MB` on a 16 GB host and `statement_timeout=0` (same subject as DB-16) | RECOMMENDATION ONLY |
| PERF-NEW-01 | Low | Confirmed | Test governance | Frontend coverage ratchet baseline is 14.07 % lines while measured coverage is 64.2 % | IDENTIFIED — NOT FIXED |

---

## 4. Detail blocks: High, Medium and fixed findings

Format: Problem · Impact · Root cause · Proposed change · Tests / verification · Before/after evidence · Risk · Status. Nothing in this section was changed in code or infrastructure.

### SEO-03 - High - Landing HTML served uncompressed
- **Problem.** `curl -H "Accept-Encoding: br, gzip" https://neryth.com/en/` returned `content-length: 53900` with no `content-encoding`; `/en/solutions/` returned 67,563 B; a local `gzip -9` of the live `/en/` bytes is 9,893 B. CSS, ICO, sitemap and manifest are compressed. (Measured on public URLs before the fixes.)
- **Impact.** About 44 KB more HTML on the wire per first view than necessary. The audit expects the effect on largest contentful paint to be greatest on mobile; that is an expectation, not a measurement.
- **Root cause.** The HTML `Cache-Control` contains `no-transform` (`Caddyfile:241`); Caddy's `encode gzip zstd` honours it by skipping compression, and Cloudflare also leaves the body untouched. The comment at `Caddyfile:238-240` says `no-transform` stops Cloudflare rewriting HTML (e-mail decoder, script injection).
- **Proposed change.** In the Cloudflare zone turn off Email Address Obfuscation, Rocket Loader and Auto Minify, then remove `no-transform` from the HTML `Cache-Control` at `Caddyfile:241`. `Caddyfile` is a protected file in `CLAUDE.md`, so this needs owner approval.
- **Verification.** Repeat the `curl` above and check `content-encoding` and `content-length`; compare to 53,900 B.
- **Before/after.** Before: 53,900 B on the wire. After: not measured, not changed. The single-language landing pages (SEO-05, `8bd9ec41`) reduce the raw home HTML from 54,003 B to 50,908 B (measured on the build output), so the uncompressed wire size shrinks by about the same amount until compression is enabled (expected, not measured on the wire).
- **Risk.** Medium: if the Cloudflare toggles are not switched off first, Cloudflare may rewrite the HTML or inject scripts; the site's CSP is `default-src 'none'`-based and would block injected scripts.
- **Status.** `REQUIRES APPROVAL`.

### SEO-04 - Medium - Every HTML response is `no-store`
- **Problem.** HTML responses carry `cache-control: no-store, no-cache, must-revalidate, no-transform, max-age=0` and `cdn-cache-control: no-store`; `cf-cache-status: DYNAMIC`. An ETag is emitted but revalidation is impossible.
- **Impact.** Every visitor and every crawler fetch goes to the origin (a single rented server in Frankfurt); time to first byte equals the full origin round trip. The probe edge was AMS. Only the performance and SEO implication is judged here, not the security trade-off.
- **Root cause.** The repository rationale is freshness after a release.
- **Proposed change.** After SEO-03: `Cache-Control: public, max-age=0, must-revalidate` for browsers and `CDN-Cache-Control: public, max-age=300, stale-while-revalidate=60` for Cloudflare, with a Cloudflare purge step in the release script.
- **Verification.** `cf-cache-status` (expect `HIT` after the first request), time to first byte from a Turkish and a European vantage point, before and after.
- **Before/after.** Not measured.
- **Risk.** Medium: a release can be invisible for up to 300 s unless the purge runs.
- **Status.** `REQUIRES APPROVAL`.

### Low and unrated findings not fixed

| ID | Evidence | Smallest next step | How to measure the gain | Status |
|---|---|---|---|---|
| PERF-01 | Measured: `phosphor-vendor` 459.61 kB raw / 102.05 kB gzip is preloaded eagerly; it is forced by `manualChunks` in `frontend/vite.config.ts`; 157 source files import `@phosphor-icons/react` through the barrel. Initial JS (entry + 6 preloaded vendor chunks) is about 1,536 kB raw / 441 kB gzip after the audit (1,533 kB / 440 kB before). The entry chunk went from 599.07 kB to 601.74 kB and so crossed the `chunkSizeWarningLimit` of 600 kB: the Vite warning that was absent in the baseline is now printed | Inspect whether the forced chunk pulls the whole icon set into the eager path; try per-icon imports or dropping the forced chunk; rebuild and compare the chunk table. Decide whether to raise the 600 kB limit or split the entry chunk | Rebuild and compare the chunk table and the `index.html` preload list; then mobile Lighthouse (LCP, TBT) on a staging stack before and after | IDENTIFIED — NOT FIXED |
| PERF-02 | Measured: `god-dashboard` builds to one JS chunk of 860.72 kB (238.10 kB gzip) and one CSS of 55.02 kB; no `lazy` or dynamic imports; Vite warns above 500 kB; `recharts` and `lucide-react` are in the entry. Identical before and after the audit (same file hash). Not deployed: Caddy serves only `app` and `landing`; `admin.neryth.com` is served by the main SPA | Decide first: adopt or delete (lead-decisions: product decision). If adopted, route-level lazy imports | Rebuild and compare the chunk table | IDENTIFIED — NOT FIXED (product decision) |
| LIVE-14 | Measured on the host: `shared_buffers=128MB` (default) on a 16 GB host; `statement_timeout=0`. The database is 55 MB, so it fits inside `shared_buffers` and nothing is affected today | Decide values only after capturing real workload data (section 9); see DB-16 for the role-level timeout proposal | `pg_stat_statements`, buffer cache hit ratio, `pg_stat_activity` on staging under the k6 load profile | RECOMMENDATION ONLY |
| PERF-NEW-01 | Measured: `coverage-governance.json` records frontend lines 14.07 %; a v8 coverage run measured 64.20 % lines, 55.47 % functions, 58.99 % branches (8,488 of 13,222 lines, 318 files). Only `lines` is ratcheted, so lines could fall from 64 % to 14 % and the gate would still pass | Raise the recorded frontend baseline to the measured value in its own change (check that the coverage checker accepts a raise) | `npm run test:coverage` in `frontend/`, then `npm run check:coverage` | IDENTIFIED — NOT FIXED |

---

## 5. Measured results

### 5.1 Baseline versus after: build, typecheck, test

Baseline: `baseline.md`, sandboxed run at `53d6ee9f`. After: post-fix logs and `lead-decisions.md` (lead-run, sandbox disabled, isolated local Postgres `pgvector 0.8.1-pg16`). "n/r" = not recorded in the logs.

| Step | Baseline | After | Comparable |
|---|---|---|---|
| shared build / test | PASS 5 s; 70/70 tests, 12 s | PASS; 70/70 tests, 2.67 s (Vitest-reported) | No: wall time versus framework time |
| backend `tsc --noEmit` | 0 errors, 19 s | 0 errors, time n/r | Counts only |
| backend lint | 0 errors, 2 warnings, 4 s | 0 errors, the same 2 warnings, time n/r | Counts only |
| backend unit tests | Sandboxed: 396 files, 6,915 tests: 6,585 passed, 158 failed (all `listen EPERM` or `mkdir EPERM`), 172 skipped, 846 s. Lead-run clean worktree `53d6ee9f`: 6,767 passed, 7 failed (all environmental), 142 skipped, 396 files, duration n/r | 405 files: 6,980 passed, 0 failed tests, 160 skipped, **42.89 s**; one file fails at suite level (the lease suite, disposable-database name prefix) and passes when given a correctly named database | No: different environments; the 846 s is dominated by 30 s sandbox timeouts |
| opt-in Postgres suites (tenant negative HTTP, tenant Prisma operations, scheduler, webhook) | did not exist | 187 passed + 1 expected fail | n/a |
| backend build | PASS 15 s | n/r | n/a |
| frontend `tsc` / lint | 0 errors, 13 s / 0 errors 0 warnings, 3 s | 0 errors / 0 errors 0 warnings; times n/r | Counts only |
| frontend unit tests | 166 files, 2,872 tests (2,871 passed, 1 skipped), 52 s | 172 files, 2,935 tests (2,934 passed, 1 skipped), 42.61 s (Vitest-reported) | Approximately; +6 files, +63 tests |
| frontend build | PASS; whole script 20 s (tsc, Vite, font-precache test) | PASS; Vite step 4.50 s; font-precache contract 3/3; whole script n/r | No |
| god-dashboard `tsc` / test / build | 0 errors, 3 s / 4 files 32/32, 2 s / PASS, 11 s | 0 errors / 4 files 32/32, 1.30 s / PASS, Vite step 1.86 s | No |
| landing unit tests | 195 tests: 194 passed, 1 failed (`listen EPERM`), 23 s | 205 tests, 205 passed, 17.3 s | No (10 new tests) |
| landing build, release, SEO, budget | all PASS | all PASS (`LANDING BUILD: GO`, `LANDING RELEASE: GO`, `Landing SEO: PASS (26 pages, 26 sitemap URLs)`, budget PASS) | Yes |
| landing Playwright e2e | could not run (sandbox blocks port 4176) | 146 passed, 4 skipped, 2.0 min | n/a |

### 5.2 Frontend bundle (`frontend/dist`, Vite 7.3.7, PWA v1.3.0)

Baseline: `baseline.md` section 4 (byte-based script). After: sums and values from the Vite chunk table in `fe-build.log` (rounded to 0.01 kB per file). Sizes are decimal kB, raw / gzip.

| Metric | Baseline | After | Change |
|---|---|---|---|
| JS chunks in `assets/` | 105 | 106 | +1 (`usePageClamp`, 0.18 kB) |
| JS total | 3,004 kB / 891 kB | 3,054.15 kB / 904.47 kB | +50 kB (+1.7 %) raw, +13.5 kB gzip. Method differs (bytes versus rounded table), difference is beyond rounding |
| CSS | 1 file, 112.6 kB / 18.8 kB | 1 file, 118.06 kB / 19.65 kB | +5.5 kB raw, +0.85 kB gzip |
| Initial (eager) JS: entry + 6 preloaded vendor chunks | 1,533,283 B / 440,378 B | about 1,536.29 kB / 441.13 kB | +3.0 kB / +0.75 kB. Derived by summing the same 7 chunks from the new table; the `index.html` preload list was not re-read |
| PWA precache | 157 entries, 3,829 KiB | 158 entries, 3,844.53 KiB | +1 entry, +15 KiB |
| Vite chunk warning | none (largest chunk 599.07 kB, 1 kB under the 600 kB limit) | **printed** (entry chunk 601.74 kB) | Warning only; build passes |
| Whole `dist` | 169 files, 5.74 MB | n/r | n/a |
| Source maps | none | none (no `sourcemap` setting) | |
| Route-level splitting | 58 `lazy()` imports in `App.tsx` | unchanged | |

Chunks present in both tables (raw / gzip, kB):

| Chunk | Baseline | After |
|---|---|---|
| app entry `index-*.js` | 599.07 / 180.98 | 601.74 / 181.63 |
| `phosphor-vendor` | 459.61 / 102.04 | 459.61 / 102.05 |
| `@sentry/react` lazy chunk | 458.27 / 151.61 | 458.27 / 151.61 |
| `react-vendor` | 172.15 / 56.78 | 172.15 / 56.78 |
| `motion-vendor` (framer-motion) | 121.60 / 40.08 | 121.94 / 40.18 |
| `DeviceReset` (offline database code) | 99.04 / 33.49 | 99.04 / 33.48 |
| `WorkOrderDetail` | 87.75 / 25.46 | 88.97 / 25.77 |
| `utils-vendor` | 77.23 / 26.88 | 77.23 / 26.88 |
| `i18n-vendor` | 57.52 / 19.47 | 57.52 / 19.46 |
| `Settings` | 53.11 / 11.09 | 54.31 / 11.23 |
| `query-vendor` | 46.10 / 14.15 | 46.10 / 14.15 |
| `FacilityDetail` | 44.92 / 11.22 | 46.47 / 11.57 |
| `Dashboard` | 42.57 / 11.33 | 42.68 / 11.35 |
| `AccessManagement` | 39.82 / 9.56 | 39.82 / 9.55 |
| `Maintenance` | 33.30 / 8.04 | 34.08 / 8.27 |
| `Inventory` | 30.64 / 7.93 | 30.72 / 7.93 |
| `Facilities` | 27.34 / 8.16 | 27.38 / 8.17 |
| `WorkOrders` | 27.01 / 7.17 | 28.53 / 7.67 |
| `browser` | 25.78 / 10.02 | 25.78 / 10.02 |

Locale JSON (fetched on language switch, not in JS; `en.json` is inlined in the entry chunk). Raw kB, baseline then after: ru 227 then 228.91, ar 197 then 198.45, ja 185 then 186.13, fr 175 then 176.69, ko 172 then 172.96, de 171 then 171.86, es 170 then 171.06, pt 168 then 169.43, tr 162 then 163.77, zh 147 then 148.51. Sum of the 10 remote locales: 1,774 kB baseline (per-file figures), 1,787.77 kB / 489.45 kB gzip after. The 27 keys added by the frontend fixes explain the small growth. Per-chunk attribution of the +50 kB JS total was not analysed beyond the chunks above; most touched pages grew by 0.1 to 1.6 kB (accessibility attributes, confirm dialogs, i18n usage).

### 5.3 God-dashboard bundle (`god-dashboard/dist`, Vite 6.4.3)

| File | Baseline | After |
|---|---|---|
| `assets/index-*.js` | 860.72 kB / 238.10 kB gzip | 860.72 kB / 238.10 kB gzip (same hash `Csb5925O`) |
| `assets/index-*.css` | 55.02 kB / 10.09 kB gzip | 55.02 kB / 10.09 kB gzip |
| `index.html` | 0.93 kB / 0.48 kB | 0.93 kB / 0.48 kB |

Unchanged: the package was not touched. Vite warns above 500 kB.

### 5.4 Landing page (`landing_page/`, static)

Budget script `scripts/landing/performance-budget.mjs`. The audit corrected the script (it reported a hero gate of 0 B and counted lazy images as first viewport), so the baseline column is the old tree measured by the new script, like for like.

| Metric | Before | After | Budget |
|---|---|---|---|
| HTML Brotli, largest page | 8,417 B | 7,847 B | 30,000 |
| CSS Brotli, total | 19,716 B | 19,830 B | 35,000 |
| JS Brotli, total | 3,422 B | 3,422 B | 50,000 |
| Fonts raw (3 woff2) | 91,284 B | 91,284 B | 120,000 |
| Eager hero image, largest | 115,932 B (`hero.jpg`) | 108,676 B (`denizcilik.jpg`) | 120,000 |
| First viewport raw (non-lazy files plus HTML) | 461,314 B | 343,576 B | 750,000 |
| Whole home page incl. lazy images, raw | 576,663 B | 574,857 B | none |
| Home HTML raw | 54,003 B | 50,908 B | none |

Budget result before and after: PASS (`LANDING QUALITY: GO`). The `baseline.md` first-viewport figure of 576,663 B used the old definition; on the corrected definition the same tree is 461,314 B.
Unchanged by this audit and not re-measured: four JPEG images over 200 kB (`tarim` 254,771 B, `product-engineering` 235,781 B, `product-strategy` 220,713 B, `genel` 201,740 B; no AVIF/WebP or `srcset`, SEO-15). The sitemap grew from 1,609 B to 9,958 B (lastmod and alternates). The wire size after the fixes was not measured (not deployed; SEO-03).
The largest-contentful-paint element was identified on a local server with an observer (the first depth-card photo on desktop); no timing was recorded and this is not a Core Web Vitals measurement.

### 5.5 Production host resources (`live-infra.md`, read-only, 2026-11-14)

Single point-in-time readings plus 24-hour provider aggregates, taken with no representative load.

| Item | Value |
|---|---|
| Plan | 4 vCPU, 16 GB RAM, 200 GB disk, Frankfurt; uptime 27 d 17 h |
| Provider panel, last 24 h | CPU 3 %, memory 16 %, disk 17 of 200 GB, traffic in 10 MB / out 4.6 MB; month bandwidth 14 GB of 16 TB |
| Host (SSH) | 17 GB of 193 GB disk used; 2.5 GB of 16 GB RAM used; no swap; Docker json-file logs 25 MB (rotation 10 MB x 5); 0 OOM kills in `dmesg` |
| Container memory | backend 184 MiB of 2 GiB limit; worker 82 MiB of 2 GiB; ClamAV 982 MiB of 3 GiB; db 344 MiB (no limit); redis 15 MiB (no limit); Caddy 21 MiB (no limit) |
| Health | `/api/health/ready` ready; backend and worker logged 0 error-level lines in the last 24 h |
| Data size | PostgreSQL 55 MB; 56 companies, 74 users, 28 work orders (all test accounts) |
| Pending | A kernel and `libc6` update waits for a reboot (LIVE-12); not a performance item |

### 5.6 PostgreSQL settings as verified (LIVE-14)

PostgreSQL 16.12; `max_connections=100` (23 in use at the reading); `shared_buffers=128MB` (default); `statement_timeout=0`; `ssl=off` (private Docker network); extensions `btree_gist`, `pgcrypto`, `vector 0.8.1`; 0 RLS policies; `wal_level=replica`, `archive_mode=on`, archiver 6,075 archived and 0 failed, local WAL spool 127 files / 609 MB. Not captured: `work_mem`, `lock_timeout`, `idle_in_transaction_session_timeout`, `log_min_duration_statement`, whether `pg_stat_statements` is preloaded, `TimeZone`, effective pool sizes.

### 5.7 Coverage ratchet (PERF-NEW-01)

| Project | Recorded baseline (lines / functions / branches %) | Measured (lines / functions / branches %) | After the audit |
|---|---|---|---|
| frontend | 14.07 / 37.97 / 64.56 | 64.20 / 55.47 / 58.99 (318 files, 8,488 of 13,222 lines) | not re-measured (63 tests added) |
| god-dashboard | 24.55 / 20.17 / 18.64 | 24.55 / 20.17 / 18.64 (68 files; exact match, so the method is the one the repo uses) | unchanged |
| backend | 49.99 / 64.15 / 78.58 | not measured (needs Postgres) | not measured |

---

## 6. Not measured

| Item | Why not measured | How to obtain it |
|---|---|---|
| API p50/p95/p99 latency per route | Production holds test accounts only, so there is no representative load; no disruptive load test against production; the local full stack was not started; the k6 harness was not run | Section 9 on a staging or production-like stack |
| Database query latency and plans | No database during the audit; later only a tiny copy (tens of rows in core tables); `pg_stat_statements` not confirmed as loaded | `03_DATABASE_AUDIT.md` section 10 (E1 to E10) on a grown restore |
| Core Web Vitals (LCP, INP, CLS) in a browser | Not run; the landing release checklist records them as HOLD; no field data exists for a low-traffic site (SEO-17) | Lighthouse mobile on staging and on the landing pages; later real-user monitoring |
| Behaviour under load, capacity, saturation | Not run | k6 scripts, section 9 |
| Memory and event-loop effect of batching the cron scanners | Not measured; the bound on rows in memory (500 parts per batch) is argued from the code | Backend RSS and event-loop delay during a scan over a synthetic N tenants x parts |
| Insert latency cost of the three new indexes | Not measured | Insert benchmark on `stock_movements`, `documents`, `work_order_checklists` before and after |
| Request cost of the Kanban (5 list requests) | Not measured | Browser network trace plus server timings on staging |
| Landing wire size after the fixes | Not deployed; Caddy unchanged | `curl` on the deployed landing, see SEO-03 |
| Backend and frontend typecheck, lint and build durations after the fixes | Not recorded in the logs | Re-run with timing on a stable machine |
| Whole `dist` size after the fixes | Not recorded | `du` on `frontend/dist` after a build |
| Backend coverage | Needs Postgres | `npm run test:coverage` in `backend/` |
| Mobile app performance | Out of scope | n/a |

---

## 7. Changes in this audit that affect performance (expected, not measured)

Everything in the "Expected effect" column is an expectation from reading the change. None was measured, except where a build-output figure is given and labelled as such.

| Change | Commit | Expected effect | Not measured because |
|---|---|---|---|
| **Batched scheduler scans** (DB-11, FUN-03): `take 500` keyset batches, `select` instead of `include company`, dedupe query bounded by `createdAt >= start of day`, per-part transaction with an advisory lock | `ab4e1779` | Lower peak memory and shorter event-loop and database occupancy at boot (30 s after start), at the 6-hour and daily runs; the dedupe query can use the `notifications.createdAt` index. More round trips (one query per batch, plus one transaction and lock per candidate part). The scanners still run in the API process and at boot | No scan was timed or memory-sampled |
| **Three indexes** on `work_order_checklists (workOrderId, sortOrder)`, `documents (companyId, workOrderId)`, `stock_movements (companyId, workOrderId, createdAt)` (DB-09) | `ab4e1779` | Index scans instead of table scans for the work-order list checklist include and the detail lookups as the tables grow; no difference at today's 24, 6 and 12 rows. Three more indexes to maintain on writes. Migration takes about 7 ms on the production copy | Plans are sequential scans at current volumes; insert latency not measured |
| **Kanban issues one query per status column** (FUN-07): 5 list requests (`DRAFT`, `OPEN`, `IN_PROGRESS`, `ON_HOLD`, `COMPLETED`), each `limit=100`, instead of one request of 20 rows | `2fc11c37` | **More requests and larger payloads on that page** (up to 500 work orders instead of 20) when the board view is shown; the list view is unchanged. Each request carries the checklist include and the `_count` aggregate (DB-10), so the server cost on that page is multiplied by about five until DB-10 is fixed | No timing or network trace |
| **JSON body limit** 10 MB to 600 kB (APP-05; `JSON_BODY_LIMIT` in `middleware/sanitize.ts`, oversized bodies answered 413) | `9ce0ba3f` | Lower worst-case memory and parse time per request; any client sending a JSON body above 600 kB now fails with 413 (uploads are multipart) | Not measured |
| **Single-language landing pages** (SEO-05): the other language's spans are dropped from each page | `8bd9ec41` | Measured on build output: home HTML 54,003 B to 50,908 B raw (-3,095 B), largest page HTML Brotli 8,417 B to 7,847 B; first viewport raw 461,314 B to 343,576 B (also from lazy images and a different LCP image). Expected on the wire: about 3 kB less per home view while HTML stays uncompressed (SEO-03) | No wire or browser measurement |
| **Work-order audit rows** (DB-01) | `ab4e1779` | One extra insert inside each status, assign, complete and approve transaction; the `work_order_audit` table grows with no retention (DB-13) | Not measured |
| **Webhook mapping lookup and one transaction** (DB-06, INT-04) | `ab4e1779` | One extra read per delivery; re-deliveries no longer create duplicates or 500s | Not measured |
| **Turnstile timeout** 5 s (INT-05) | `ab4e1779` | Login latency is bounded when Cloudflare is slow instead of hanging | Not measured |
| **API keys hashed with SHA-256** (AUTHN-03) | `9ce0ba3f` | New keys avoid bcrypt on each API-key request, so less CPU per authenticated API call; legacy bcrypt rows still verify until rotated | Not measured |
| **Frontend accessibility and dialogs** | `2fc11c37` | Measured on build output: +50 kB JS raw (+13.5 kB gzip), +5.5 kB CSS raw, +1 precache entry; entry chunk now above the 600 kB warning limit (PERF-01) | Runtime effect not measured |

---

## 8. Open performance findings

IDs owned by this report are in section 3. IDs owned by `03_DATABASE_AUDIT.md` and `04_FUNCTIONAL_AUDIT.md` are listed with their status as registered there. Every database finding here is static.

| ID | Finding | Status | Smallest next step | How to measure the gain |
|---|---|---|---|---|
| PERF-01 | Eager 459.61 kB icon vendor chunk; initial JS about 1,536 kB (441 kB gzip) | IDENTIFIED — NOT FIXED | Investigate the forced chunk and the barrel imports; see section 4 | Chunk table and `index.html` preload list; mobile Lighthouse before and after |
| PERF-02 | God dashboard single 860.72 kB chunk | IDENTIFIED — NOT FIXED (product decision) | Decide adopt or delete; if adopted, lazy routes | Chunk table |
| SEO-03 | Landing HTML uncompressed, 53,900 B on the wire | REQUIRES APPROVAL | Caddyfile `no-transform` and Cloudflare toggles, section 4 | `curl` wire size and `content-encoding` |
| SEO-04 | Landing HTML `no-store` everywhere | REQUIRES APPROVAL | Cache headers plus purge on release | `cf-cache-status`, time to first byte |
| LIVE-14, DB-16 | Default `shared_buffers`, `statement_timeout=0`, implicit pool, no `pg_stat_statements` (DB-16: REQUIRES APPROVAL) | RECOMMENDATION ONLY, REQUIRES APPROVAL | Enable `pg_stat_statements` and slow-query logging; role-level `statement_timeout` and `idle_in_transaction_session_timeout` (`03` section 9, item 8) | `pg_stat_statements` and cache hit ratio under load; connection count versus `max_connections` |
| DB-13, DB-24 (03) | Unbounded growth tables with no retention; unbounded `findMany` on growing tables (stock-movement ledger, inventory list) | both IDENTIFIED — NOT FIXED | Retention jobs for notifications, outbox, usage buckets, email events; `take` and a keyset cursor on the ledger and inventory list | Table size and growth queries and E10 (`03` section 10); list endpoint latency at synthetic volume |
| DB-11, DB-22 (03) | Cron scanners in the API process; mobile recovery sweep over every active tenant every 15 s (DB-11: IMPLEMENTED — AWAITING VERIFICATION, partial; DB-22: IDENTIFIED — NOT FIXED) | as stated | Move the scans to the worker container; remove or gate the 30 s startup run (`index.ts:714-736`); restrict mobile recovery discovery | Backend RSS and event-loop delay during a scan; API p95 during the scan window; statements per 15 s per tenant |
| DB-09 (03) | Missing child-table indexes | IMPLEMENTED — AWAITING VERIFICATION | Deploy after DB-NEW-01 is understood | E1 and E4 plans before and after on a grown restore; insert latency |
| DB-10 (03) | WO list `_count` aggregates scan whole child tables | IDENTIFIED — NOT FIXED | Replace `_count` with a grouped count on the page's ids | E3 plan; list latency before and after, with the Kanban's 5 requests |
| DB-23, DB-18, DB-25 (03) | N+1 loops; exact vector scan; offset pagination | IDENTIFIED — NOT FIXED, RECOMMENDATION ONLY, RECOMMENDATION ONLY | Single queries with bounds (DB-23); nothing until E8 and E2 show cost | E2, E8, query counts per request |
| FUN-23d (04) | Unbounded lists without pagination (inventory, material requests, personnel, surveys, manuals, suppliers) | IDENTIFIED — NOT FIXED | `take` and a cursor | Response size and latency at synthetic volume |
| INT-21 (04) | SSE, Socket.IO and the dashboard cache are per process: single replica only | IDENTIFIED — NOT FIXED | Redis adapter before a second replica | Not applicable until scaling out |
| PERF-NEW-01 | Coverage ratchet baseline stale by about 50 points | IDENTIFIED — NOT FIXED | Raise the frontend baseline in its own change | `npm run check:coverage` |
| SEO-15 (landing images) | Four JPEGs above 200 kB, no AVIF/WebP or `srcset`; markup and the gate were fixed, asset choice is an owner decision | partly fixed per `fix-landing-seo.md`; not registered here | Owner chooses formats; then `srcset` | Budget script and mobile Lighthouse |

---

## 9. How to measure properly

**Principle.** Never load-test production. Use a staging or production-like stack, a grown dataset and the same hardware class (4 vCPU, 16 GB) for before and after.

1. **Stack.** Staging with the production compose configuration, the same image build, the same PostgreSQL settings (128 MB `shared_buffers` and the rest as verified), a restore of a recent backup grown with synthetic tenants, work orders, checklist rows, stock movements and documents until the three tables of DB-09 and the list endpoints have realistic sizes. Agree the target volume with the owner (not decided here). Use `NERYTH_RATE_LIMIT_MODE=isolated` so a shared limiter is not mistaken for capacity.
2. **A/B.** Build `53d6ee9f` and the audit tip on identical data. Run each profile several times (number to be agreed) and compare medians and spread.
3. **k6 scripts (already in `stress-test/`)**, per its README. `run-all.sh` runs a bounded smoke test and Lighthouse when available; `NERYTH_STRESS_PROFILE=load` or `full` adds load, spike and stress runs. `NERYTH_TEST_TOKEN` enables authenticated reads and RAG; `NERYTH_TENANT_TOKENS` enables the multi-tenant scenario. The production load gate (`NERYTH_ALLOW_PRODUCTION_LOAD=I_UNDERSTAND`) is not to be used for this plan.

| Script | Use |
|---|---|
| `01-smoke.js` | Bounded smoke on every run |
| `02-load.js` | Steady load on the main read and write paths |
| `03-stress.js` | Find the saturation point |
| `04-spike.js` | Spike recovery |
| `05-rag-chat.js` | RAG chat (AI quota applies; run only with a test key and budget) |
| `06-multi-tenant.js` | Cross-tenant fairness (needs tenant tokens) |
| `07-release-100vu.js`, `08-server-switch-candidate-100vu.js` | 100-virtual-user release and server-switch gates |

   Validate the harness first: `node --test stress-test/tests/*.test.mjs` and `bash stress-test/tests/run-all.test.sh`. Add scenarios where missing: the work-order list and the Kanban's 5-request burst, work-order detail, dashboard, notifications, and a scheduler run overlapping traffic.
4. **Metrics to capture.**
   - API: p50, p95, p99 per route, error rate, 429 rate, requests per second.
   - Database: `pg_stat_statements` top statements by total time, `EXPLAIN (ANALYZE, BUFFERS)` E1 to E10 before and after the indexes, buffer cache hit ratio, connections by role, lock waits, table and index sizes and growth.
   - Process and host: backend and worker RSS, Node event-loop delay (especially during `generatePlannedWorkOrders` and `checkMaintenanceNotifications` over N tenants x parts), container CPU and memory, Redis memory against the 512 MB `noeviction` cap.
   - Frontend: Lighthouse mobile (LCP, INP or TBT, CLS) for login, work-order list, Kanban, dashboard; initial JS bytes from the chunk table; request count and payload size on the Kanban.
   - Landing: wire size and `content-encoding`, `cf-cache-status`, time to first byte from a Turkish and a European vantage point, Lighthouse mobile on `/en/`, `/tr/`, `/en/solutions/` after SEO-03.
5. **Acceptance thresholds to agree.** None is decided. Candidate references that already exist:

| Metric | Existing reference | Status |
|---|---|---|
| Smoke: failure rate, p95, health p99 | below 1 %, below 2,000 ms, below 800 ms (encoded in `01-smoke.js`) | To be agreed |
| Load: failure rate, p95, p99, health p95 | below 2 %, below 1,500 ms, below 3,000 ms, below 300 ms (`02-load.js`) | To be agreed |
| Stress: failure rate, p95 | below 10 %, below 3,000 ms (`03-stress.js`) | To be agreed |
| 100-VU release: failure rate, p95 | below 0.1 %, below 400 ms (`07-release-100vu.js`) | To be agreed |
| Landing budget | HTML Brotli 30,000 B, CSS Brotli 35,000 B, JS Brotli 50,000 B, fonts 120,000 B, hero 120,000 B, first viewport 750,000 B (`performance-budget.mjs`) | Already enforced |
| Core Web Vitals | Commonly used "good" thresholds: LCP 2.5 s, INP 200 ms, CLS 0.1 (an external convention, not a repo value) | To be agreed |
| App initial JS, memory during scans, database statement time, `statement_timeout` value, retention windows | No existing reference | Agree after the first measurement |

6. **Order of work.** (a) Harness validation; (b) baseline run on `53d6ee9f`; (c) audit-tip run; (d) `pg_stat_statements` and plans on the grown restore; (e) landing after SEO-03 and SEO-04 are approved; (f) record every result with the commit hash, dataset size and hardware in `09_TEST_RESULTS.md`, and keep this report's "measured" and "expected" columns separate.

---

## 10. Reconciliation notes (contradictions between inputs and how they were resolved)

1. **Frontend JS total.** `fix-frontend.md` quotes "JS in `dist/assets` = 3212 KB total"; the Vite chunk table in `fe-build.log` sums to 3,054.15 kB over 106 JS chunks, and the baseline quoted 3,004 kB. The unit and scope of the 3,212 figure are unknown (it may include the service-worker and workbox files or use another unit). The log table is used; the 3,212 figure is not used.
2. **Locale JSON total.** `baseline.md` states 1.57 MB raw for the 10 locale files, but its own per-file figures sum to 1,774 kB. The per-file figures are used.
3. **Landing first viewport.** `baseline.md` records 576,663 B; `fix-landing-seo.md` shows that figure used the old definition (counting lazy images) and gives 461,314 B for the same tree under the corrected script. The corrected, like-for-like numbers are used.
4. **Backend test numbers.** `baseline.md`: sandboxed run, 6,585 passed, 158 failed, 172 skipped, 846 s. `lead-decisions.md`: lead-run clean worktree 6,767 passed, 7 failed, 142 skipped, and 6,980 passed, 0 failed, 160 skipped after. Different environments; the lead's numbers are the official before and after, and the durations are not compared.
5. **Entry chunk.** `baseline.md` records no Vite chunk warning (largest chunk 599.07 kB, 1 kB under the limit). After the audit the entry chunk is 601.74 kB and the warning is printed. This is a measured side effect of the frontend fixes; it is reported under PERF-01.
6. **`database.md` versus the host.** `database.md` could not state `shared_buffers`, `statement_timeout` or connection counts; `live-infra.md` verified them. Verified values are used.
7. **PERF-NEW-01** is classed under performance by the lead although it concerns test governance; it is kept here as the lead classified it.
