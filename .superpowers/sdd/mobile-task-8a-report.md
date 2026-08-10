# Mobile Task 8A — Disposable backend E2E foundation report

Date: 2026-08-10
Branch: `codex/mobile-app-v1`
Base at execution: `44e31fdb84d13129822c627fad822920b113083b`

## Outcome

Implemented a fail-closed, disposable backend E2E lane for native mobile auth, bootstrap/My Work projection, HTTPS multipart evidence upload, malware-scan composition, logout, and PostgreSQL push-token revocation serialization. Production attachment composition remains unavailable unless the exact development audit conjunction is present.

## Implemented boundaries

- `scripts/mobile-e2e/run-local.sh` owns exact Docker resources by cryptographic nonce and label, pins cached pgvector PostgreSQL 16 and Redis 7 image IDs/architecture, uses dynamic loopback ports, enforces Node 22.13.0, and tears down exact run-owned processes, containers, and the 0700 run root on EXIT/INT/TERM.
- PostgreSQL readiness waits for the image entrypoint to complete initialization before accepting `pg_isready`; Redis and published ports use bounded readiness checks with container-liveness enforcement.
- `backend/prisma/mobile-e2e-fixture.ts` requires all development/audit/E2E sentinels, a loopback database name prefix, database fingerprint, deterministic run-owned company ID, and an external private manifest. It creates one MARITIME company/facility, technician/requester/manager assignments, Main Engine system/meter, one OPEN assigned work order, and exactly three checklist items.
- Fixture cleanup rechecks the database fingerprint and locks companies/change events in one Serializable transaction. It refuses cleanup unless the database contains exactly the nonce-owned company and no foreign change events. Feed-producing rows emit their production tombstones before the immutable change ledger is truncated in the exclusive disposable database; production triggers are not disabled or changed.
- A hostile foreign-company proof confirms cleanup is rejected before mutation and preserves the owned company, foreign company, and existing change-event count.
- `mobileAttachmentRuntime.ts` activates only under the exact development audit/E2E conjunction with matching 0600 manifest/secret files, 0700 current-user non-symlink external storage, matching nonce, and a clean HTTPS `.local` origin. Partial/non-development configuration throws at startup.
- The disposable attachment provider/gateway binds upload capabilities to method, run nonce, object path, upload ID, part, and expiry using HMAC; it validates path containment, symlinks, allocation ownership, size, MIME magic, ETag/SHA, expiry, replay, and scanner outcome. Upload URLs contain opaque IDs and no secrets other than the expiring capability.
- The HTTPS gateway uses a run-local CA/leaf pair, proxies API/WSS only to the loopback backend, and stores parts only inside the private run root.
- The real PostgreSQL integration lane now covers both registration/revocation serialization orders, including revoke-first rejection with zero active-token resurrection.
- Redacted evidence is written outside the repository. Passwords, JWTs, refresh/access tokens, upload capabilities, vault keys, and evidence bytes are not copied into reports.

## Actual disposable evidence

Latest successful run:

- Evidence: `/private/tmp/neryth-mobile-e2e-reports/44e31fdb84d13129822c627fad822920b113083b/7130c6f68aa4b760dca94f576bb27392`
- Receipt: `PASS / complete`
- Protocol: workspace, Redis-backed challenge, login, `/me`, bootstrap, assigned My Work, attachment init, CA-validated HTTPS PUT, AVAILABLE/CLEAN completion, logout — PASS.
- Real PostgreSQL push revocation: 2/2 PASS.
- Foreign-company cleanup rejection: `rejected=true`; owned/foreign rows and all 12 preexisting change events remained intact before removal of the sentinel.
- Verify-zero: companies, users, facility types, facilities, assignments, systems, parts, work orders, checklist items, devices, push tokens, sync batches/operations, change events, snapshots, attachments, and deletion requests all `0`.
- Residual exact-labeled containers, backend/gateway processes, and run root: none.

Hostile lifecycle evidence:

- `after-fixture` injection returned exit 1, receipt `FAILED / after-fixture`, cleanup counts all zero: `.../056d2aeb5d40af85572645d24184205a`.
- Cleanup-status injection ran the complete protocol, then forced cleanup status 97; process returned exit 1, receipt `FAILED / cleanup-failed`, verify-zero remained all zero, and the artifact recorded the exact failing status: `.../f38d17cab4a63a567dffd91e54abfb72`.
- Earlier false-green cleanup was reproduced and fixed: EXIT trap now propagates cleanup/verify/residual failure to the process status and cannot emit a PASS receipt.

## Verification

- Node `v22.13.0`: PASS.
- Backend TypeScript `tsc --noEmit`: PASS.
- Backend lint: PASS.
- Backend build: PASS.
- Focused Vitest: 12/12 PASS.
- HTTPS gateway Node tests: 2/2 PASS.
- Lifecycle safety test: PASS.
- Raw SQL scope: PASS (438 files, 68 callsites, 10 exemptions).
- Upsert scope: PASS (438 files, 7 callsites).
- Real PostgreSQL push revocation lane: 2/2 PASS in the disposable run.
- Full backend Vitest: 4,287 passed, 100 skipped, 3 failed. All three failures are confined to the existing `materialRequestPurchaseOrderMapping.test.ts` CommonJS/ESM dependency-loader error (`Unexpected token 'export'`); no Task 8A focused test failed.
- `git diff --check`: PASS before final report/commit.

## Explicit boundaries

- This is backend E2E foundation, not native simulator/device E2E, signed IPA/AAB, store readiness, or 25k distributed capacity proof.
- The disposable provider/scanner is development audit infrastructure. It is not production object storage or a commissioned malware scanner; production remains fail-closed/unavailable without those providers.
- No Docker Compose/Caddy/Dockerfile, tenant resolver, baseline migration, frontend, mobile UI/native, production hostname, external store, or deployment state was changed.
- The three unrelated full-suite ESM failures remain a repository-level pre-existing gate failure and are reported, not hidden or patched outside Task 8A scope.
