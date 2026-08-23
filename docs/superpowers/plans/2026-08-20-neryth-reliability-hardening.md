# Neryth Reliability, AI and Hostinger Cutover Implementation Plan

> Status: ACTIVE — implementation branch `codex/reliability-hardening-20260820`
> Canonical base: `3226ebc707b6d3e43894d72ea76e49a4b55ae126`
> Owner constraints: AI remains enabled; no SendGrid or other new paid-plan purchase; mobile has no in-app payment; destructive production actions require an action-time approval after evidence is complete.

## Goal

Make Neryth safe for the first 3–5 maritime customers while preserving tenant/facility isolation, keeping AI enabled, sustaining at least 99% measured monthly availability, and moving the public workload to Hostinger only after backup, malware scanning, observability, Cloudflare and rollback gates are proven.

## Current evidence and hard boundaries

- The public Cloudflare record still targets DataHost. Hostinger is a candidate, not the public origin.
- DataHost application containers are healthy. Hostinger application containers are healthy, but backup/WAL/PITR systemd units are red because Backblaze rejects uploads with `403 storage_cap_exceeded`.
- The Backblaze bucket is approximately 9.34 GiB binary / 10.03 GB decimal. Its current daily full-upload policy cannot stay inside the free 10 GB allowance.
- Hostinger has no ClamAV container. A Hostinger cutover is therefore blocked for protected document uploads.
- AI is enabled in the current public production environment. OpenAI credentials and the configured chat/embedding models are present.
- RAG safety isolation passed, but the last real-provider evaluation is below the existing release thresholds: Recall@5 0.619, fact evidence recall 0.483, citation precision 0.543 and conservative p95 4.324s.
- GitHub hosted checks currently fail before executing any step with the exact account-level annotation `recent account payments have failed or your spending limit needs to be increased`. No new payment is authorized. Required gates must therefore have a locally reproducible exact-SHA receipt; branch protection must not require a check that cannot run. A zero-new-payment self-hosted fallback may run only in a disposable, repository-scoped Colima VM with no production credentials, never on DataHost or Hostinger.
- The old `server_switch` worktree is dirty, has no upstream and is far behind `main`. It is evidence to preserve, not a deploy source.
- The formal Codex Security scan completed against the frozen source snapshot,
  its validated findings were remediated, and an independent terminal
  read-only review reported no open P0, P1 or P2 in the reviewed source scope.
  This remains source evidence, not a substitute for live Hostinger, restore or
  real-provider release evidence.

## Non-negotiable release gates

1. **Source authority**
   - One clean, reviewed branch based on current `origin/main`.
   - Exact 40-character SHA in build, deployment receipt and production marker.
   - No deploy from a dirty or detached historical worktree.

2. **Availability**
   - Public frontend and `/api/health` measured independently from the application host.
   - Rolling 30-day availability at least 99%.
   - Application availability separated from backup/data-protection health. Backup failure is critical degradation, not proof that the application is HTTP-down.
   - Error budget: at most 432 minutes unavailable per 30 days.

3. **AI/RAG**
   - AI remains enabled and fails closed when the provider is unavailable.
   - Existing quality thresholds are not reduced.
   - Per sector: at least 30 answerable questions, 10 abstention cases and 10 cross-scope negative probes for Maritime, Manufacturing and Energy.
   - Recall@5 >= 0.90, fact evidence recall >= 0.85, first-fact MRR >= 0.80, fact coverage >= 0.85, citation precision/coverage >= 0.85, harmful contradiction = 0, isolation/abstention = 100%, p95 < 3000 ms.
   - The quality report is verified by an executable release gate, not only stored as documentation.

4. **Security and isolation**
   - Tenant and facility negative tests pass for API, RAG, queues and storage.
   - Refresh, CSRF, logging and monitor command-bounding findings are closed.
   - No raw access/refresh token, request body, provider key or customer document content in logs.
   - Authentication and role checks remain deny-by-default.

5. **Data protection and database**
   - Migrations apply cleanly to a disposable PostgreSQL 16 + pgvector database.
   - Live schema drift has a reviewed manifest or migration; `migrate status` alone is insufficient.
   - A new backup is restored successfully before cutover.
   - WAL/PITR freshness, retention and restore point are proven.
   - Backblaze policy stays inside the free allowance without deleting locked evidence unsafely.

6. **Hostinger cutover**
   - ClamAV safe-file and EICAR behavior passes on the candidate.
   - Candidate matches the release SHA and has healthy backend, worker, frontend, DB, Redis and scanner.
   - Cloudflare zone, DNS, TLS, WAF/rate limiting and origin restrictions are read back.
   - Controlled rollback to DataHost is rehearsed.
   - DataHost is retained until the observation window and restore proof complete. Cancellation is a separate destructive action.

7. **External services and cost**
   - No SendGrid purchase or paid upgrade.
   - SendGrid is removed as a hard dependency before trial/free access stops; SMTP fallback is tested without exposing credentials.
   - Sentry stays within the Developer/free-plan quota and is configured for bounded sampling/retention.
   - Backblaze remains free-compatible through retention and backup-shape changes, not by weakening restore coverage.

8. **Mobile**
   - No in-app purchase or checkout flow.
   - Non-metered assigned work orders remain visible and completable.
   - Proof requirements come from the backend contract, not hard-coded meter/photo/checklist requirements.
   - Live same-SHA API/TLS/upload/two-tenant evidence, signed AAB/IPA and store metadata/privacy checks pass.

## Execution plan

### Phase 1 — Repository and GitHub authority

- [x] Inventory local worktrees, untracked evidence and remote branches.
- [x] Preserve every dirty worktree and every branch with commits not reachable from `main`.
- [x] Remove only 22 fully merged, unattached, remote-less local references with safe `branch -d`; no worktree/object/remote deletion.
- [x] Record the canonical clean release source and hygiene receipt.
- [x] Produce a merge/archival sequence that cannot overwrite dirty work.
- [x] Verify hosted Actions fail before executing steps; retain an exact-SHA local release gate until account-level Actions availability is restored.
- [ ] If hosted Actions is still unavailable at release freeze, register a one-shot repository runner only inside a fresh dedicated Colima profile, restrict it to the reviewed workflow and immutable owner branch, export the signed exact-SHA receipt, then remove the runner registration and destroy the profile. Never expose deployment/provider secrets or a production Docker socket.

Rollback: documentation/verifier changes only; revert the implementation commit. No repository object deletion is authorized in this phase.

### Phase 2 — AI/RAG threshold closure

- [x] Add RED tests for fail-closed AI numeric config validation and exact 1536 embedding dimension.
- [x] Add bounded provider timeout, retry policy and output-token limits with retry/non-retry tests.
- [x] Enforce a Unicode-safe aggregate input-token budget across user input, history and retrieved context, including hidden provider retry exposure and bounded stream deadlines.
- [ ] Ground Help Bot by default against system knowledge; abstain when evidence is insufficient.
- [ ] Prevent concurrent conversation append loss with a transaction/CAS or row-lock design.
- [ ] Replace legacy delete-before-provider ingestion with atomic embedding replacement.
- [x] Bind the evaluator report to an executable, exact-source-attested release gate with external Ed25519 trust, immutable Darwin/arm64 launcher, dedicated Colima authority, APK/SBOM provenance and crash-safe cleanup.
- [x] Add a create-if-absent `plan|apply|verify|rollback` host installer and integrate its exact file allowlist into the root staging installer; keep live root installation as an action-time prerequisite.
- [ ] Build a representative evaluation corpus and run ablations for chunk size, overlap, top-K and reranking.
- [ ] Re-run the real OpenAI evaluation using runtime-injected credentials; do not print or persist the key.
- [ ] Continue tuning until all frozen thresholds pass; do not lower thresholds to obtain green.

Rollback: AI runtime changes remain behind explicit configuration. Preserve the previously working evidence-bound MANUAL/MAINTENANCE path and existing embeddings until atomic replacement passes.

### Phase 3 — Authentication and server security

- [x] Close refresh-token response exposure and refresh CSRF exemption without breaking native clients.
- [x] Redact measurement request bodies and raw exception data from the logger boundary.
- [x] Make authorization revocation reads fail closed when Redis is unavailable or ambiguous.
- [x] Bind `/health` and `/health/ready` to both database and revocation-store readiness so login failure cannot be reported as application UP; keep `/health/live` process-only.
- [x] Bound external monitor commands with fixed argv, timeouts, descendant cleanup and deploy-level deadlines.
- [x] Run focused auth/CSRF/session/revocation tests and dependency audit against the release lockfile.
- [x] Run the formal security scan, remediate validated findings and complete an independent terminal re-review with no open P0/P1/P2 in scope.
- [x] Make logout fail closed on every revocation infrastructure error; preserve browser auth state and retry UX until the server confirms success.
- [x] Recheck facility authorization on RAG conversation deletion and preserve 404 parity for revoked non-admin users.
- [x] Protect server-switch Docker/preflight control variables from dotenv injection before any mutation-capable phase.

Rollback: feature-compatible API error contracts and token rotation preserved; authentication changes require focused session/refresh tests before deploy.

### Phase 4 — Availability and backup recovery

- [x] Split the monitor result into `APPLICATION_UP`, `APPLICATION_DOWN` and `DATA_PROTECTION_DEGRADED`.
- [x] Add a free independent one-minute Sentry availability probe and a direct owner email alert.
- [x] Preserve non-zero release readiness when backups are stale, while avoiding false “site down” classification.
- [ ] Redesign free-tier backup shape: frequent DB/WAL, bounded incremental uploads, and less frequent full upload snapshots.
- [ ] Inventory object-lock retention and compute the first safe recovery date under 10 GB; do not delete locked evidence blindly.
- [x] Preserve explicit readiness alarms for storage-cap rejection, stale latest-backup and stale WAL without calling the site HTTP-down.
- [ ] Perform a disposable restore and verify checksums, migrations and tenant counts.

Rollback: retain local backups and the existing DataHost origin. Retention changes must never shorten the only recoverable copy before a successful restore test.

### Phase 5 — External-service free-plan consistency

- [x] Make the owner policy explicit: no SendGrid purchase or upgrade.
- [ ] Disable OpenAI auto-reload and read back the disabled state; the authenticated 2026-08-20 billing view found it still ON, so no-spend release policy is not yet satisfied.
- [ ] Keep SendGrid disabled on the release target and verify Gmail SMTP invitation/outbox delivery.
- [x] Create and verify the free Sentry uptime monitor and connected owner alert.
- [x] Read back Cloudflare DNS, TLS mode, HTTPS enforcement, WAF custom rules and the active free-plan authentication rate-limit rule from the authenticated account.
- [x] Read back cache policy: Standard cache level, four-hour browser TTL and zero custom cache/response rules.
- [x] Prove fixed-host DataHost origin isolation: direct-IP HTTPS completes only the public TLS handshake and then returns no HTTP response, consistent with the checked-in Cloudflare-range Caddy gate.
- [ ] Reproduce and capture the same direct-origin negative proof on the exact Hostinger release before DNS cutover; keep custom-domain/on-demand TLS scope separate.
- [x] Stop treating Backblaze as a writable application/backup target after the verified free-cap rejection; preserve existing locked evidence.
- [x] Complete the owner-Mac encrypted recovery-point pull/signature authority setup and prove current off-site acknowledgement freshness.
- [ ] Complete a disposable restore from the owner-Mac encrypted recovery point and bind its receipt to the release SHA.

Rollback: all provider changes have captured before/after state. No paid upgrade, billing action or provider deletion is authorized.

### Phase 6 — Database parity and performance

- [x] Record live source/migration/count divergence and the single-authority restore-only decision.
- [x] Add an exact server-version plus extension/enum/table/column/sequence/index/constraint fingerprint to the signed source checkpoint and require restore parity after migrations; live source syntax/readback is proven, while the target restore comparison remains a Phase 8 gate.
- [ ] Add a composite company/facility FK for RAG conversation scope if migration rehearsal passes.
- [ ] Add/document ANN indexing for document embeddings only after dataset/load evidence justifies it.
- [ ] Run migration, rollback/forward-fix, raw SQL and upsert isolation gates on a disposable pgvector DB.
- [ ] Verify production queue snapshots and no stale/failed malware or RAG jobs before cutover.

Rollback: migrations are additive and rehearsed. No production DDL runs before backup/restore proof and exact-SHA approval.

### Phase 7 — Mobile release closure

- [x] Fix non-metered work-order projection and proof-policy contract using RED tests.
- [x] Add end-to-end attachment abort/deadline behavior and bounded safe retries.
- [x] Preserve a valid offline vault after a failed new login.
- [ ] Improve accessible login validation and require genuinely fresh re-authentication for destructive local vault deletion.
- [x] Align Socket.IO endpoint configuration and preserve 11-locale parity for the new UI state.
- [x] Integrate the reviewed mobile hardening commit onto the reliability candidate and pass typecheck, lint, unit 2/2, kernel 257/257, component 57/57 and contract 69/69.
- [ ] Produce live same-SHA API evidence and signed store artifacts; run UI/UX, accessibility and privacy review.

Rollback: mobile changes remain on an isolated branch and are not published until backend compatibility and store signing are proven.

### Phase 8 — Full release rehearsal and cutover decision

- [ ] Run backend/frontend typecheck, lint, full Vitest, build, i18n, raw SQL, upsert, API-contract and dependency gates.
- [ ] Run Playwright E2E, malware scan, mobile-backend contract, restore, load and 99% SLO checks.
- [ ] Build immutable images and bind them to the exact release SHA.
- [ ] Deploy/rehearse Hostinger candidate without moving public DNS.
- [ ] Observe candidate health, queues, logs and external services.
- [ ] Present a GO/NO-GO packet with exact rollback commands.
- [ ] Only after action-time approval: move Cloudflare origin, observe, then separately approve DataHost cancellation after the retention window.

## Immediate implementation order

1. Fix monitoring classification and backup-cap observability because this explains the recurring “down” signal.
2. Close auth/logging/monitor security P1s.
3. Add AI runtime bounds and executable quality gate, then improve retrieval/evaluation until thresholds pass.
4. Close DB drift manifest and migration rehearsal.
5. Fix mobile non-metered/proof-policy P0s in an isolated mobile branch.
6. Prove Hostinger scanner, backup restore and Cloudflare controls.
7. Run the full exact-SHA release rehearsal.

## Completion definition

This program is complete only when every non-external checkbox above is green, the latest exact-SHA evidence is stored in the repository, the candidate sustains the availability and restore gates, AI quality passes without lowering thresholds, and the remaining external action list contains only a reviewed Cloudflare cutover and later DataHost cancellation.
