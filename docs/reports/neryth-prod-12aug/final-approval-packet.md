# Neryth_prod_12Aug — final approval packet

**Scope:** `Neryth_prod_12Aug`

**Tested implementation checkpoint:** `c84c0123085705a8ef90cc7b15d7924be7dd1a26`

**Branch:** `codex/Neryth_prod_12Aug-final-candidate`

**Current product worktree:** clean `017c5cab88fe43e9338c72baceb30d7d68dcbc32`

**Decision:** `NOT_PROD_READY` / `APPROVAL_FORBIDDEN`
**Approval artifact:** not created.

## What is proven

- Exact diff security scan `a6e9ad24..53aa1b31` covered 101/101 worklist
  files. It produced one Medium workspace-login lockout finding, fixed by
  `12ff91b` and independently re-gated PASS.
- Compliance browser fixture, app-role PostgreSQL harness, 2×2×6 hostile test,
  mobile/pgvector seams, 63-migration count, pending-zero check, cleanup journal,
  secret argv boundary and invitation scratch-schema gate are implemented.
- Node 22.13 exact-candidate backend typecheck/lint, frontend build/lint,
  raw-SQL, upsert, API contract, immutable scope, i18n leak and strict 11-locale
  parity passed.
- Frontend full suite passed 142 files / 2,678 tests. Immutable plan-base
  coverage passed at 1,771/1,875 changed lines (94.45%); every per-file
  threshold and the anti-gaming gate passed.
- Manifest collection is 43 groups / 210 titles: focused 5, browser full 47,
  isolation 120 and AI/RAG 38; expected skips are zero.
- Bootstrap security tests passed 23/23. Owner and app database passwords are
  absent from command argv; the app role is designed as non-owner,
  non-superuser and non-BYPASSRLS.
- Protected `tenantResolver.ts` was restored to the immutable baseline; the
  guarded loopback attestation now lives immediately before it in the normal
  middleware chain. All new browser gates fail fast instead of conditionally
  skipping, root lint is clean and the explicit-any delta is zero.
- Exact root, backend and frontend dependency audits reported zero
  vulnerabilities.
- Puppeteer is pinned to `25.3.0`; the locked `@puppeteer/browsers@3.0.6`
  graph contains no `extract-zip`. The offline clean install and production
  audit reported zero vulnerabilities, and PDF/security tests passed 33/33.

## What is not proven

1. Exact-final backend full coverage outside the listener-restricted sandbox;
   the restricted run passed 4,542 tests, skipped 121 and produced 51
   listener-`EPERM`/timeout failures.
2. Exact-final mobile/Zapier dependency audits with registry access.
3. Real Docker PostgreSQL 63 migrations, app-role attestation, all 120
   isolation titles, 38 AI/RAG titles and global-zero cleanup.
4. Exact-final 47/47 Chromium run with zero skips and cleanup zero.
5. Mobile emulator/physical-device convergence, signed artifacts and stores.
6. 100-VU capacity/fault evidence and a production-like staging
   backup/restore/rollback/provider/Sentry/WAF rehearsal.
7. A containerized Chromium/PDF smoke proving Puppeteer 25 against the pinned
   Sparticuz Chromium artifact.

## Human Owner no-cost closure runbook

Run this only on a trusted workstation with Docker, network access and Node
22.13. It does not deploy or touch production.

### 1. Materialize the candidate in the normal product worktree

```bash
cd /Users/kaantufan/Desktop/neryth-prod-12aug
test -z "$(git status --porcelain --untracked-files=all)"
git fetch /Users/kaantufan/Desktop/neryth/node_modules/.codex-final-candidate \
  codex/Neryth_prod_12Aug-final-candidate
git merge --ff-only FETCH_HEAD
SHA="$(git rev-parse HEAD)"
test -z "$(git status --porcelain --untracked-files=all)"
```

### 2. Fresh Node22 dependency, build, test and coverage gates

```bash
export PATH=/Users/kaantufan/.npm/_npx/1bd81ab945294a66/node_modules/node/bin:$PATH
node --version                         # must be v22.13.x
npm ci
npm ci --prefix backend
npm ci --prefix frontend
npm ci --prefix shared
npm ci --prefix mobile

npm run build --prefix backend
npm run build --prefix frontend
npm test --prefix backend
npm test --prefix frontend
npm run test:coverage --prefix backend
npm run test:coverage --prefix frontend
node scripts/check-coverage.cjs \
  --base a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054 --head "$SHA"

npm run lint --prefix backend
npm run lint --prefix frontend
npm run check:raw-sql
npm run check:upsert
npm run check:api-contract
npm run check:i18n-leak
node scripts/check-i18n-parity.js --strict
node scripts/check-neryth-prod-12aug-scope.cjs \
  --base a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054
```

### 3. Dependency and operational security

```bash
npm audit --audit-level=high
npm audit --prefix backend --audit-level=high
npm audit --prefix frontend --audit-level=high
npm audit --prefix mobile --omit=dev --audit-level=high
npm audit --prefix zapier-integration --omit=dev --audit-level=high
npm run check:ops-security
```

Required: no HIGH/CRITICAL production advisory; any remaining dev-tool finding
must have an explicit owner and expiry.

### 4. Guarded exact-SHA database/browser/AI gate

```bash
npm run test:release:rehearsal -- \
  --expected-sha "$SHA" --suite all --load-profile none
```

Required terminal markers:

- focused `5/5`, full browser `47/47`, isolation `120/120`, AI/RAG `38/38`;
- `skipped=0` in every verifier receipt;
- app role: superuser/bypassRLS/create/owner flags all false;
- 63 migrations and second deploy `pending0`;
- `RELEASE_REHEARSAL_PASS sha=$SHA suite=all load_profile=none`;
- `GUARDED_CLEANUP original_exit=0 ... global_zero ... sha_unchanged=1 tree_clean=1`.

### 5. Performance and recovery

```bash
npm run test:release:rehearsal -- \
  --expected-sha "$SHA" --suite all --load-profile release-100vu
node --test scripts/release-lifecycle-fault-matrix.test.cjs
```

This is a local regression envelope, not production capacity evidence. Record
p95/p99, error/drop/429, DB pool, Redis/queue lag, CPU/memory and every recovery
timestamp on a production-like non-prod host before making an SLA claim.

### 6. External staging and mobile gates

- Build immutable backend/worker/frontend image digests and read them back.
- Run signed backup/isolated restore, failed-deploy rollback, migration
  forward-fix, queue drain, provider outage, secret rotation, Sentry and WAF
  readbacks on a non-production target.
- Run Android/iOS emulator and physical camera/QR/biometric/offline/reconnect
  scenarios; attest signed AAB/IPA. Do not submit to stores in this closure.

## Task 42 boundary

Do not create approval now. After every blocker above is green, the human owner
must use repository-external owner-only `0600` approval, signature and image
manifest paths, plus the root-owned allowed-signers file. The in-repository
default approval path conflicts with the clean-tree requirement and must not be
used. Task 42 verification and any deploy belong to a separate authorized
session.

No production deploy, DNS change, provider publish, store submit or real-user
data mutation was performed.
