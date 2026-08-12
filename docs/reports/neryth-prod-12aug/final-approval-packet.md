# Neryth_prod_12Aug — final approval packet

**Scope:** `Neryth_prod_12Aug`
**Implementation source checkpoint:** `6c423db7af124986560ed8f62983bde99fb4b2f6`
**Branch:** `codex/Neryth_prod_12Aug`
**Terminal status:** `READY_FOR_APPROVAL_NOT_DEPLOYED`
**Approval state:** `NOT SUPPLIED`

## What this packet proves

- The requested web/backend slices were implemented in an exact-SHA isolated
  worktree with conventional commits and focused TDD evidence.
- Tenant/facility isolation, deny-by-default role checks, auth replay/lockout,
  AI citation/abstention and web offline mutation boundaries have local guards.
- The protected mobile scanner lifecycle was fixed on the exact mobile commit
  `d77d1a242014c0ab76dcab5fffce242cfd13a26a`; the original scanner files and
  untracked `android-build-control 2.mjs` remain protected in the mobile tree.
- Full local backend/frontend suites, typecheck, lint, build, raw SQL/upsert and
  strict i18n checks were run and recorded in `phase-i-quality-gates.md`.
- The machine-readable approval verifier is present and rejects missing,
  expired, wrong-SHA, dirty-tree and evidence-drift approval artifacts.

## What this packet does not prove

The following are deliberately **not** claimed as complete:

1. Disposable PostgreSQL tenant/facility/RBAC and mobile sync hostile readback.
2. Real browser/WebAuthn, provider/inbox, custom-domain DNS/TLS, or live API
   callback acceptance.
3. Native emulator/physical-device offline convergence, supported Node 22
   clean mobile build, signed AAB/IPA, App Store/Play Console review or submit.
4. Staging image/migration/backup/rollback, Sentry/provider and WAF readback.
5. Live k6 capacity/recovery metrics, queue lag, DB pool, p95/p99 or outage
   recovery evidence.
6. Dependency advisory remediation, complete ops-security suite, or Prisma
   validation without the required `DIRECT_URL`.

## Evidence index

| Evidence | Exact source / result | Status |
|---|---|---|
| Baseline and protected hashes | `phase-00-baseline.md`, `baseline-files.sha256`, `mobile-baseline-files.sha256` | PASS |
| Scope guard | `368a247` and follow-up scope commits; `node --test scripts/check-neryth-prod-12aug-scope.test.cjs` 40/40 | PASS |
| Backend full suite | 225 files, 4,361 passed, 78 opt-in skipped | PASS WITH EXPLICIT SKIPS |
| Frontend full suite | 134 files, 2,593 passed | PASS |
| Build/type/lint | Backend and frontend typecheck/lint; frontend Vite/PWA build | PASS |
| Tenant scope checks | Raw SQL 68/68 scoped; upsert 7/7 scoped; strict i18n 2,849 keys; leak check | PASS |
| Auth/mail/admin/branding/AI | Task reports and commits listed in `final-feature-matrix.md` | PARTIAL_STATIC_AND_UNIT |
| Offline/PWA | `phase-d-offline-matrix.md`, `phase-d-offline-pwa.md` | WEB SAFE SLICE; NATIVE BLOCKED |
| Mobile protocol/runtime | `phase-e-mobile-protocol-boundary.md`, `phase-g-mobile-runtime-boundary.md` | BLOCKED / NOT RELEASE READY |
| Browser/E2E | `task-37-e2e-manifest.md`, accessibility 1 pass / 1 guarded skip | PARTIAL_STATIC_ONLY |
| Security/dependency | `phase-i-quality-gates.md`: backend 1 high + 1 moderate, frontend 2 moderate; ops interrupted | BLOCKED |
| Load/recovery | `task-39-performance-recovery.md`, contract 13/13 | STATIC_CONTRACT_ONLY |
| Staging | `phase-h-staging-rehearsal.md` | BLOCKED_EXTERNAL_NOT_RUN |

## Excluded and must-remain-disabled scope

The following are explicit `OUT_OF_SCOPE` and must not be enabled, migrated,
published or added to marketing claims by this candidate:

- automatic payment,
- automatic billing,
- paywall or payment-based plan enforcement,
- WhatsApp Business,
- sensors/edge device management,
- external telemetry integration or telemetry processing,
- OCR or automatic value extraction from meter/gauge photographs.

## Approval artifact contract

The human owner must create `docs/reports/neryth-prod-12aug/APPROVAL.json`
outside this implementation step, after independently reading the final clean
HEAD and evidence hash. Its `releaseSha` must equal the final branch HEAD, its
`evidenceIndexSha256` must equal the SHA-256 of this file, and its scope must be
`Neryth_prod_12Aug`. The implementation session does not create or simulate
that file.

Validation command (still non-deploying):

```bash
node --test scripts/verify-neryth-prod-12aug-approval.test.cjs
./scripts/verify-neryth-prod-12aug-approval.sh --dry-run --expected-sha "$(git rev-parse HEAD)"
```

Without the human artifact the second command must fail with
`READY_FOR_APPROVAL_NOT_DEPLOYED`.

## Next approval step

1. Review `final-feature-matrix.md`, `final-risk-register.md` and every phase
   report against the exact clean branch HEAD.
2. Resolve or explicitly accept the P0/P1 risks with a named human owner and
   expiry date; supply the image manifest and evidence hashes.
3. In a separate approved session, run the verifier with the human-owned
   `APPROVAL.json`. Only then may a separately authorized deploy session consider
   backup, staging readback and `scripts/deploy.sh`.

No deploy, DNS mutation, write-enable, provider publish, store submit or real
   user-data mutation was performed for this packet.
