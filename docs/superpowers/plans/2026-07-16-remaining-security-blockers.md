# Remaining Security Blockers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the immutable-backup migration and the two open AI security findings without touching the user's dirty worktree, then ship one exact, audited production SHA.

**Architecture:** Work starts from production SHA `023ac8f69f700a558bbd97d68e0f4f4d3ac5d568`. Three disjoint task branches run in separate Git worktrees: backup/provider migration, bounded AI admission control, and provider-boundary data minimization. Each task produces focused tests and a handoff report; the integration branch cherry-picks reviewed commits, runs the full release gates, receives a read-only Conductor CIA audit, and is deployed only by immutable SHA. Backblaze Object Lock, credential revocation, lifecycle changes, and plaintext deletion remain explicit irreversible-operation gates.

**Tech Stack:** Bash 5, rclone native B2 backend, Backblaze B2 Native API, GnuPG, Node.js 22.13, TypeScript 5.9, Vitest 3, LangChain, Express, Prisma/PostgreSQL 16, Docker Compose production deployment.

## Global Constraints

- Do not edit `/Users/kaantufan/Desktop/neryth`; it contains unrelated user changes and a stale local branch pointer.
- Base every task worktree on `023ac8f69f700a558bbd97d68e0f4f4d3ac5d568` and record the base SHA in its report.
- Never print API keys, GPG private material, database credentials, or decrypted backup contents.
- Never edit `docker-compose*.yml`, `Dockerfile*`, `Caddyfile*`, `backend/src/middleware/tenantResolver.ts`, `god-dashboard/`, Vitest infrastructure, or the squashed Prisma baseline.
- No plaintext backup may be left on disk after a failed migration step; temporary directories must be owner-only and trap-cleaned.
- Do not enable Object Lock, revoke credentials, alter lifecycle rules, or delete current/hidden plaintext objects until the explicit approval gate in Task 5.
- Every provider-bound prompt/query change must preserve tenant and facility isolation and must fail closed when minimization cannot safely classify input.
- Every implementation task requires focused tests, a self-review, an independent reviewer pass, and zero unresolved P0/P1/P2 findings.
- Production deployment must use `scripts/deploy.sh --expected-sha <full-sha>`; verify `~/.local/state/neryth/deployed-sha`, application health, disk use, backup timer state, and a signed encrypted restore smoke test.

---

## Task 1: Establish isolated execution and evidence ledgers

**Files:**

- Create: `.superpowers/sdd/remaining-security-progress.md`
- Create: `docs/superpowers/sdd/remaining-security-task-contracts.md`
- Verify: `docs/superpowers/plans/2026-07-16-remaining-security-blockers.md`

- [ ] Record production, remote, and deployed-marker SHA equality.
- [ ] Record root disk usage and current open GitHub issues #2 and #3.
- [ ] Create the following branches/worktrees from the exact base SHA:
  - `codex/remaining-backup-cutover` at `/private/tmp/neryth-remaining-backup`
  - `codex/remaining-ai-limiter` at `/private/tmp/neryth-remaining-limiter`
  - `codex/remaining-ai-privacy` at `/private/tmp/neryth-remaining-privacy`
- [ ] Give each implementer a file-level scope, forbidden actions, acceptance tests, and report path.
- [ ] Confirm all four worktrees are clean before implementation.

**Verification:**

```bash
git worktree list --porcelain
git -C /private/tmp/neryth-remaining-security status --short
git -C /private/tmp/neryth-remaining-backup rev-parse HEAD
git -C /private/tmp/neryth-remaining-limiter rev-parse HEAD
git -C /private/tmp/neryth-remaining-privacy rev-parse HEAD
```

Expected: every task begins at `023ac8f69f700a558bbd97d68e0f4f4d3ac5d568`; only the integration worktree contains the plan/ledger edits.

---

## Task 2: Build a fail-closed legacy backup migration command

**Branch/worktree:** `codex/remaining-backup-cutover` / `/private/tmp/neryth-remaining-backup`

**Files:**

- Create: `scripts/migrate-legacy-b2-backups.sh`
- Create: `scripts/migrate-legacy-b2-backups.test.cjs`
- Modify only if required: `scripts/lib/backup-manifest.sh`
- Modify only if required: `scripts/lib/b2-lifecycle.sh`
- Modify: `package.json`
- Create: `docs/superpowers/sdd/task-remaining-backup-report.md`

- [ ] Add an inventory-only default mode that discovers complete plaintext DB/uploads pairs and existing encrypted/manifests without downloading object contents.
- [ ] Require an exact safe set ID for single-set mutation mode; reject traversal, globbing, symlinks, duplicates, orphan pairs, and mixed current/hidden ambiguity.
- [ ] Download one plaintext pair into a `0700` temporary directory with `0600` files; validate the DB archive with `pg_restore --list` and the uploads archive with the same safe-entry policy used by `restore-offsite.sh`.
- [ ] Encrypt both files to the pinned full `BACKUP_GPG_RECIPIENT`, create a canonical manifest, sign it with the exact `BACKUP_SIGNING_FINGERPRINT`, and verify the signature before upload.
- [ ] Upload ciphertext and provenance to temporary remote names, verify remote size and SHA-1/large-file hash semantics supported by native B2, then promote without overwriting an existing destination.
- [ ] Make reruns idempotent: an exact verified encrypted set is skipped; partial, mismatched, duplicate, or unsigned destinations fail closed.
- [ ] Add `--verify-only` and `--all` modes; `--all` processes serially and stops on the first error.
- [ ] Never delete plaintext objects. Print a machine-readable evidence summary that can feed the later approval gate.
- [ ] Trap every exit path and prove no local plaintext survives success, validation failure, upload failure, signal, or remote mismatch.
- [ ] Add tests with fake `rclone`, `gpg`, `pg_restore`, and `tar` covering happy path, idempotency, malformed set IDs, incomplete pairs, hash mismatch, signature failure, concurrent destination appearance, and cleanup.

**Focused verification:**

```bash
node --test scripts/migrate-legacy-b2-backups.test.cjs
node --test scripts/backup-manifest.test.cjs scripts/backup-retention.test.cjs
bash -n scripts/migrate-legacy-b2-backups.sh scripts/backup.sh scripts/restore-offsite.sh scripts/lib/*.sh
```

Expected: all tests pass; no test fixture retains plaintext after the command exits.

---

## Task 3: Replace the AI limiter's recursive unbounded waiter queue

**Branch/worktree:** `codex/remaining-ai-limiter` / `/private/tmp/neryth-remaining-limiter`

**Files:**

- Modify: `backend/src/config/aiConfig.ts`
- Modify: `backend/src/services/ai/aiProviderService.ts`
- Modify: `backend/src/services/ai/aiProviderService.test.ts`
- Review and modify if the same defect is confirmed: `backend/src/services/ai/ollamaService.ts`
- Create: `docs/superpowers/sdd/task-remaining-ai-limiter-report.md`

- [ ] Add validated, bounded configuration for maximum queued requests and maximum queue wait time; invalid/non-positive values fail boot-time configuration validation.
- [ ] Replace recursive reacquisition with a FIFO admission controller that has one explicit wake-up scheduler for both concurrency release and minute-window rollover.
- [ ] Reject immediately with `AIProviderError` / `RATE_LIMITED` when the queue is full.
- [ ] Reject timed-out waiters, remove them from the queue exactly once, and ensure cancelled/timed-out waiters cannot consume a later slot.
- [ ] Ensure request counters never become negative, never exceed `maxConcurrent`, and do not double-count a waiter across minute rollover.
- [ ] Preserve FIFO fairness and ensure every release or window reset wakes as many eligible waiters as capacity permits.
- [ ] Expose only aggregate queue depth/limits in `getRateLimitStatus`; no prompts, identities, or tenant data.
- [ ] Add fake-timer tests for starvation at a saturated minute budget, FIFO order, queue overflow, timeout cleanup, function rejection, simultaneous releases, day rollover, and state reset between tests.
- [ ] If `ollamaService.ts` retains an independent unbounded queue, either route it through the shared controller or apply the same bounded FIFO/timeout contract with tests.

**Focused verification:**

```bash
cd backend
npx vitest run src/services/ai/aiProviderService.test.ts
npx tsc --noEmit
npm run lint -- --quiet
```

Expected: no pending promises after fake-timer drains; focused suite, typecheck, and lint pass.

---

## Task 4: Minimize and fingerprint provider-bound AI data

**Branch/worktree:** `codex/remaining-ai-privacy` / `/private/tmp/neryth-remaining-privacy`

**Files:**

- Create: `backend/src/services/ai/providerDataBoundary.ts`
- Create: `backend/src/services/ai/providerDataBoundary.test.ts`
- Modify: `backend/src/services/ai/chatService.ts`
- Modify: `backend/src/services/ai/ragPipeline.ts`
- Modify: `backend/src/services/ai/embeddingService.ts`
- Modify if needed for structured redaction coverage: `backend/src/config/logger.ts`
- Modify associated focused tests: `backend/src/services/ai/chatService.test.ts`, `backend/src/services/ai/ragPipeline.test.ts`, `backend/src/services/ai/embeddingService.test.ts`
- Create: `docs/superpowers/sdd/task-remaining-ai-privacy-report.md`

- [ ] Inventory every external chat and embedding call site and document its data classes, tenant/facility scope, retention implication, and local-provider exception.
- [ ] Introduce one provider-boundary function that normalizes control characters, caps length, and deterministically masks high-confidence email addresses, phone numbers, bearer/API tokens, JWTs, and credential-shaped values before external transmission.
- [ ] Use stable per-process placeholders that preserve conversational reference without retaining or logging the original value; never persist the reversible mapping.
- [ ] Keep operational asset identifiers required for maintenance answers unless they match a high-confidence secret/PII class; avoid broad regexes that corrupt valid manuals.
- [ ] Apply minimization to current user text, conversation history, RAG query embeddings, and externally embedded document chunks. Local Ollama calls may bypass transmission masking only through an explicit provider policy, while logging rules remain identical.
- [ ] Remove `query.substring(0, 100)` and any other raw prompt/query/content logging. Replace it with length, provider, result count, scope identifiers already permitted by policy, and a keyed/non-reversible diagnostic fingerprint only if necessary.
- [ ] Guarantee errors never echo provider-bound input; logger metadata must remain content-free even if a provider throws the submitted text.
- [ ] Add tests proving secrets/PII never reach mocked external provider calls or logger calls, placeholders remain stable within one request, tenant/facility filters remain unchanged, local-provider policy is explicit, and ordinary maintenance terminology survives.

**Focused verification:**

```bash
cd backend
npx vitest run \
  src/services/ai/providerDataBoundary.test.ts \
  src/services/ai/chatService.test.ts \
  src/services/ai/ragPipeline.test.ts \
  src/services/ai/embeddingService.test.ts \
  src/__tests__/integration/ai-rag-security.test.ts
npx tsc --noEmit
npm run lint -- --quiet
```

Expected: mocked external providers and loggers contain no sentinel PII/secret strings; RAG company/facility scope assertions still pass.

---

## Task 5: Prepare and execute the Backblaze immutable cutover

**Execution owner:** primary agent. Implementation from Task 2 must be integrated and green first.

- [ ] Read the active Backblaze console session without altering state and record the bucket ID/name, Object Lock state, default encryption, lifecycle rules, and current application-key capabilities without exposing secrets.
- [ ] Create a native `type=b2` rclone profile with `hard_delete=false` using a new bucket-restricted key whose exact capabilities are:
  `listBuckets,listFiles,readFiles,writeFiles,readBucketRetentions,readBucketEncryption`.
- [ ] Run `verify_b2_immutable_backup_policy` and prove it fails before the provider controls are enabled.
- [ ] Present one approval packet containing:
  - Object Lock is irreversible once enabled on the existing bucket.
  - Default Governance retention will be 90 days.
  - Default retention is not retroactive; every retained pre-existing encrypted
    file version will receive an explicit 90-day Governance retention update.
  - Prefix lifecycle rules will hide at 90 days and delete hidden versions after 30 additional days.
  - The old broad key will be revoked only after new-key backup/restore succeeds.
  - A temporary bucket-restricted retention-migration key will be revoked after
    all pre-existing encrypted version IDs are locked and independently read back.
  - Plaintext current/hidden deletion will happen only after every migrated set is independently verified.
- [ ] After explicit approval, enable Object Lock and 90-day default Governance retention; install exact lifecycle rules for `db/`, `uploads/`, and `manifests/`.
- [ ] Create a temporary bucket-restricted retention-migration key with only
  `listBuckets,listFiles,readFileRetentions,writeFileRetentions,readBucketRetentions`;
  enumerate the
  exact current version IDs for every retained pre-existing `.gpg` object, apply
  Governance retention until at least 90 days from cutover, read each setting
  back, and fail closed on any missing, duplicate, plaintext, or unexpected path.
- [ ] Prove all pre-existing retained ciphertext versions are protected before
  treating the bucket as immutable; default bucket retention alone is not evidence.
- [ ] Re-run attestation and require exact native-B2 type, `hard_delete=false`, exact unique capability allowlist, private bucket, SSE-B2, Object Lock, default retention, and lifecycle equality.
- [ ] Run one new production signed/encrypted backup and controlled-host restore validation using the new key.
- [ ] Backfill signed provenance for all encrypted sets. On the controlled host, decrypt every one of the 24 same-set-ID encrypted pairs, validate `pg_restore --list` plus uploads archive policy, and byte/hash-compare each result to its plaintext counterpart before any plaintext deletion; also restore-check at least one GPG-only historical set.
- [ ] Prove all retained set IDs have complete ciphertext pairs plus signed manifests and remote hash/size equality.
- [ ] Revoke the temporary retention-migration key after its per-version evidence
  is complete. After a second explicit destructive-phase approval, delete plaintext
  current versions, verify/delete hidden plaintext versions according to retention
  policy, and revoke the old broad key.
- [ ] Verify inventory has zero plaintext objects, zero unexpected hidden plaintext versions, and the reconciled daily backup cron remains installed and green.

**Provider verification:**

```bash
ssh neryth 'cd /home/kaan/neryth && source scripts/lib/b2-lifecycle.sh && verify_b2_immutable_backup_policy "$B2_REMOTE_NAME" "$B2_BUCKET" 90 30'
ssh neryth 'cd /home/kaan/neryth && ./scripts/backup.sh scheduled'
ssh neryth 'crontab -l | grep -F "/home/kaan/neryth/scripts/backup.sh"'
```

Expected: attestation and new backup succeed; ciphertext + signed provenance exist remotely; restore validation passes; no plaintext deletion occurs before the second approval.

---

## Task 6: Integrate task branches and perform independent reviews

**Branch/worktree:** `codex/remaining-security-blockers` / `/private/tmp/neryth-remaining-security`

- [ ] Commit the plan and task ledgers on the integration branch.
- [ ] Review each task report and focused test evidence.
- [ ] Assign a fresh reviewer to each task commit; fix every P0/P1/P2 issue in the originating branch and rerun focused tests.
- [ ] Cherry-pick the reviewed backup, limiter, and privacy commits in that order.
- [ ] Resolve overlap in AI tests by preserving both limiter and privacy assertions; never discard one task wholesale.
- [ ] Run a combined diff self-review for error contracts, queue lifecycle, logging, provider behavior, temporary plaintext cleanup, shell quoting, and secret exposure.
- [ ] Update issues #2 and #3 with commit/test evidence only after their acceptance criteria are actually met.

**Integration verification:**

```bash
git diff 023ac8f69f700a558bbd97d68e0f4f4d3ac5d568...HEAD --check
git status --short
```

Expected: clean tree, no conflict artifacts, all changes traceable to plan tasks.

---

## Task 7: Run full quality and security gates

- [ ] Backend: typecheck, build, full Vitest suite, ESLint, `verify:security`, `npm audit --audit-level=high`.
- [ ] Frontend: build, full Vitest suite, ESLint.
- [ ] Root: strict i18n parity, i18n leak, raw SQL, upsert, API contract, landing release suite, and canonical Playwright E2E.
- [ ] Ops: backup/manifest/migration tests, `bash -n`, ShellCheck where available, gitleaks, and secret grep on the complete diff.
- [ ] Run the `source-command-conductor-sec` skill with `force=true`, write its CIA report under `reports/conductor/sec_auditor_cia/`, and require zero unresolved P0/P1/P2 findings.
- [ ] Run one final independent broad review against OWASP API 2023, OWASP LLM risks, multi-tenant/facility isolation, availability, and backup recovery.

**Commands:**

```bash
cd backend && npm run build && npm test && npm run lint && npm run verify:security && npm audit --audit-level=high
cd ../frontend && npm run build && npm test && npm run lint
cd .. && npm run check:i18n-leak
node scripts/check-i18n-parity.js --strict
npm run check:raw-sql
npm run check:upsert
npm run quality:landing
npm run test:e2e
node --test scripts/backup-manifest.test.cjs scripts/backup-retention.test.cjs scripts/migrate-legacy-b2-backups.test.cjs
git diff 023ac8f69f700a558bbd97d68e0f4f4d3ac5d568...HEAD | gitleaks protect --stdin --redact
```

Expected: every command exits 0 and final CIA verdict is GREEN.

---

## Task 8: Exact-SHA release and live closure

- [ ] Push the integration branch and fast-forward `landing_page_write_sec` only after all gates pass.
- [ ] Record the immutable remote SHA and deploy with `scripts/deploy.sh --branch landing_page_write_sec --expected-sha <sha>`.
- [ ] Verify server HEAD, deployed marker, and remote branch SHA all equal.
- [ ] Verify application/API health, landing asset integrity, root disk use, container health, backup cron/log status, native-B2 attestation, and a post-deploy signed encrypted backup/restore smoke test.
- [ ] Confirm GitHub issues #2 and #3 acceptance criteria; close only when no external or destructive gate remains.
- [ ] Leave `/Users/kaantufan/Desktop/neryth` untouched and report that its local branch pointer remains stale behind the safely deployed remote.

**Live verification:**

```bash
ssh neryth 'cd /home/kaan/neryth && git rev-parse HEAD && cat ~/.local/state/neryth/deployed-sha && docker compose -f docker-compose.prod.yml ps && df -h /'
git ls-remote origin refs/heads/landing_page_write_sec
```

Expected: exact SHA equality, healthy services, stable disk usage, green immutable backup path, and both security issues closed with evidence.
