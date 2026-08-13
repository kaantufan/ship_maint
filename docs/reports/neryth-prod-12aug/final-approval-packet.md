# Neryth_prod_12Aug — final approval packet

**Scope:** `Neryth_prod_12Aug`

**Final implementation checkpoint:** `14efdd674b57d282a1585b3059f91cc2099481d2`

**Guarded all-suite checkpoint:** `14efdd674b57d282a1585b3059f91cc2099481d2`

**Local 100-VU regression checkpoint:** `ca07aa3b67e625966ee2808167aef20c9862ac7d`

**Final backend/frontend coverage checkpoint:** `6cd5a89f1c2424f5ebd74b2cb47a7f7f20d1c6e2`

**Branch:** `codex/Neryth_prod_12Aug`

**Candidate worktree:** clean `14efdd674b57d282a1585b3059f91cc2099481d2`

**Decision:** `NOT_PROD_READY` / `APPROVAL_FORBIDDEN`
**Approval artifact:** not created.

## What is proven

- The corrected, sealed exact-diff security scan `a6e9ad24..53aa1b31`
  reconciled all 160/160 changed paths, six candidates and six complete
  discovery/validation/attack-path ledgers. It produced two reportable
  findings: the Medium/P2 shared-host lockout fan-out, fixed by `12ff91b`, and
  the Low/P3 self-asserted release approval boundary, closed by the signed
  manifest/signer chain plus the final time-bound hardening in `1356eb9`.
  Both remediations received independent SPEC/SECURITY/QUALITY PASS verdicts.
- Compliance browser fixture, app-role PostgreSQL harness, 2×2×6 hostile test,
  mobile/pgvector seams, 63-migration count, pending-zero check, cleanup journal,
  secret argv boundary and invitation scratch-schema gate are implemented.
- Node 22.13 exact-candidate backend typecheck/lint, frontend build/lint,
  raw-SQL, upsert, API contract, immutable scope, i18n leak and strict 11-locale
  parity passed.
- The final backend coverage run passed its immutable plan-base policy at
  60,330/72,761 lines (82.92%) and 11,283/12,387 changed lines (91.09%). The
  final frontend run passed 144 files / 2,680 tests and its policy at
  27,554/43,724 lines (63.02%) and 1,806/1,909 changed lines (94.60%). Every
  per-file threshold and both anti-gaming gates passed. The machine-readable
  receipt is `docs/reports/neryth-prod-12aug/final-coverage-evidence.json`.
- Manifest collection is 43 groups / 211 titles: focused 5, browser full 48,
  isolation 120 and AI/RAG 38; expected skips are zero.
- Bootstrap security tests passed 23/23. Owner and app database passwords are
  absent from command argv; the app role is designed as non-owner,
  non-superuser and non-BYPASSRLS.
- Protected `tenantResolver.ts` was restored to the immutable baseline; the
  guarded loopback attestation now lives immediately before it in the normal
  middleware chain. All new browser gates fail fast instead of conditionally
  skipping, and root lint is clean.
- Exact root, backend and frontend dependency audits reported zero
  vulnerabilities.
- Puppeteer is pinned to `25.3.0`; the locked `@puppeteer/browsers@3.0.6`
  graph contains no `extract-zip`. The offline clean install and production
  audit reported zero vulnerabilities. `eaa2dbb` repaired the backend image's
  shared-package and production Prisma CLI layout; `14efdd6` added the Alpine
  Chromium crashpad boundary. The exact production Dockerfile built as a
  non-root image and the network-disabled/read-only container generated a
  33,413-byte, one-page PDF with `%PDF-` magic and a Turkish text readback.
  Image ID was
  `sha256:3096058966e17aebb34f1eaf24ab14ac2abf00aa55613927ea81304907928f37`;
  the 0600 local artifact is
  `/private/tmp/neryth-pdf-smoke.G3cWwH/smoke.pdf`, SHA-256
  `f8a31a20ded6d6c181936d7d7044ebef29059357367a22774638961444b41578`.
- At final implementation content, the approval/deploy regression matrix passed
  14/14 and the operational security matrix passed 176/176. Approvals issued
  more than five minutes in the future or valid for more than one hour are
  rejected; the prepared-image mismatch test now crosses the real signed
  verifier boundary and accepts only the exact digest-mismatch error.
- Exact `14efdd6` guarded acceptance passed focused 5/5, browser 48/48,
  PostgreSQL isolation 120/120 and AI/RAG 38/38 with zero skips. It applied all
  63 migrations, proved pending-zero and a non-owner/non-super/non-BYPASSRLS
  app role, and ended with global fixture zero plus zero owned
  containers/volumes/ports/PIDs/temp files.
- The `ca07aa3` local release-100vu envelope completed 30,000 scheduled reads at
  100 RPS for five minutes across 100 identities and 11 facilities: dropped=0,
  failure rate=0, HTTP 429=0 and p95=11.978 ms. This is regression evidence,
  not a production capacity or SLA result.

## What is not proven

1. The plan-base explicit-any checker reports 185 additions, including test
   fixtures and production typing debt. Typecheck is clean, but this debt is
   not represented as a zero-delta gate.
2. Exact-final mobile/Zapier dependency audits with registry access.
3. Mobile emulator/physical-device convergence, signed artifacts and stores.
4. Production capacity/fault evidence and a production-like staging
   backup/restore/rollback/provider/Sentry/WAF rehearsal.
5. Live provider delivery/outage recovery and an approved malware-scanner
   state writer. The local AI gate uses a deterministic guarded provider.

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
export PATH=/absolute/path/to/node-v22.13.x/bin:$PATH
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

- focused `5/5`, full browser `48/48`, isolation `120/120`, AI/RAG `38/38`;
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
used. The signed approval must be current (at most five minutes of positive
clock skew) and expire no later than one hour after `approvedAt`. Task 42
verification and any deploy belong to a separate authorized session.

No production deploy, DNS change, provider publish, store submit or real-user
data mutation was performed.
