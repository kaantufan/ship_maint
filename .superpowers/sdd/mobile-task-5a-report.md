# Mobile Task 5A — Offline Kernel Implementation Report

Date: 2026-08-05

Branch: `codex/mobile-app-v1`

Status: **IMPLEMENTED / TASK 5 REMAINS OPEN**

Task 5A delivers the platform-neutral signing contract, encrypted local-vault
kernel, native authentication/token boundary, authorization lease checks, and
durable sync journal. It does not claim Task 5B UI/evidence integration, real
device proof, pilot readiness, or store readiness.

## Implemented

### Shared signing G0

- Added `shared/types/mobile/signing.ts`, a Node-free canonical JSON and exact
  unsigned-operation byte contract.
- The backend now consumes the shared canonicalizer without changing its hash
  or Ed25519 verification behavior.
- The mobile signer uses pinned `@noble/ed25519@2.3.0` and
  `@noble/hashes@1.8.0`, produces lowercase SHA-256, raw 64-byte Ed25519
  signatures, and canonical unpadded base64url.
- Golden vectors cover recursive key ordering, Unicode including U+2028,
  negative zero, exponent spellings, signature length, and SPKI verification.
- Device signing-key creation is explicitly gated by `allowCreate`; the API
  adapter contains no device/public-key update endpoint. A key replacement must
  be wired only to a future fresh login/challenge provisioning boundary.

### Expo-native security and backup boundary

- Installed Expo 57-compatible `expo-secure-store`, `expo-crypto`,
  `expo-file-system`, and `@react-native-community/netinfo` with
  `npx expo install`.
- Added the local `@neryth/shared` file dependency and pinned noble libraries.
- Vault and signing secrets use `WHEN_UNLOCKED_THIS_DEVICE_ONLY` with
  authenticated reads; refresh tokens use device-only storage without a
  biometric requirement; access tokens exist only in memory.
- Added a CNG config plugin that excludes the iOS SQLite directory from backup
  before app startup and disables Android cloud/device-transfer backup. The
  stricter Neryth policy owns Android backup configuration, avoiding competing
  Expo SecureStore rules.
- CNG prebuild generated and was inspected for the Swift exclusion hook,
  Android `allowBackup=false`, and explicit backup-rule resources.

### SQLCipher vault and migrations

- One deterministic hashed database and secret namespace per
  `(companyId, principalId)`.
- Exact open sequence: open handle, first SQL statement `PRAGMA key`,
  `sqlite_master` probe, non-empty `cipher_version`, optional cipher integrity,
  foreign keys, WAL, synchronous FULL, busy timeout, then migrations.
- Existing DB + missing key => `KEY_MISSING` / recovery `KEY_LOST`; biometric or
  key invalidation => `KEY_INVALIDATED`; wrong key/integrity/database-missing
  ambiguity => explicit `CORRUPT`. No path auto-creates, resets, deletes, or
  replaces an existing vault.
- Vault scope metadata stores the full company/principal/vault identity. A
  generation-guarded handle becomes unusable after lock/reopen.
- Crash-safe `STARTED`/`APPLIED` migration journal with checksums, exclusive
  transactions, resumable same-checksum STARTED entries, and future-schema
  downgrade blocking. No silent wipe exists.
- Local schema includes authorization/leases, work/checklist/measurement/evidence
  metadata, immutable operation envelopes, status/dependency/batch/receipt
  state, scoped cursors, and server shadows.

### Auth, API, authorization, and sync

- Single-flight refresh withstands 100 parallel 401 responses. The rotated
  refresh token commits before access-token publication, with a generation
  guard and serialized SecureStore mutations.
- Refresh response loss or SecureStore write failure produces
  `SIGN_IN_REQUIRED` while preserving the vault and pending queue.
- `/mobile/me`, bootstrap, lease, batch, batch-poll, and change-feed adapters
  validate canonical/shared schemas. Zod 3 shared schemas are parsed directly
  instead of being unsafely composed into local Zod 4 objects.
- Trusted time fails closed after monotonic-clock reboot, excessive wall-clock
  skew, lease expiry, operation mismatch, stale authz, revoked facility, and
  VIEWER writes.
- New authorization snapshots quarantine old leases first; current leases are
  re-enabled only after full scope validation. Role/facility/authz revocation
  quarantines pending operations.
- Batch sealing is topological and deterministic, limited to 50 operations and
  1 MiB aggregate payload, and commits immutable QUEUED envelopes and the batch
  before returning to any HTTP caller.
- Receipt handling accepts reordered results, quarantines duplicate/missing or
  conflicting receipts, and is transaction-atomic across process-kill points.
- Change pages are company/principal/facility cursor-scoped, apply entirely in
  one exclusive transaction, quarantine tombstone-over-pending conflicts, and
  advance the cursor only after the whole page. Foreign scope and `SQLITE_FULL`
  do not advance the cursor.
- The engine is single-flight and persists RETRYABLE attempt/backoff state in a
  transaction, including mandatory `Retry-After` handling for 429.
- Owned kernel source has no console/logger/Sentry surface for tokens, leases,
  PRAGMAs, DB paths, payloads, or principal data.

## Files changed

- `shared/types/mobile/signing.ts`, signing tests, and mobile barrel export.
- `backend/src/services/mobileSyncProtocol.ts` and focused golden tests.
- `backend/src/types/neryth-shared-mobile.d.ts`: only the four exact signing
  bridge exports required by the repository's legacy TypeScript resolver.
- `mobile/package.json`, `package-lock.json`, `app.json`, and Jest config.
- `mobile/plugins/withNerythVaultBackupExclusion.cjs` and contract tests.
- `mobile/src/security/**`, `mobile/src/db/**`, `mobile/src/auth/**`,
  `mobile/src/api/**`, and `mobile/src/sync/**`.
- `mobile/tests/kernel/**` and kernel security/backup contract tests.

No UI route/component/locale/evidence-camera code, Prisma schema/migrations,
Task 4 attachment backend, PWA, protected infrastructure, tenant resolver, or
god-dashboard file was changed.

## Verification evidence

- Shared: typecheck PASS; build PASS; legacy barrel PASS; **18/18 tests PASS**.
- Backend focused mobile protocol/sync: **23/23 PASS**.
- Backend typecheck, ESLint, build: PASS.
- Full backend: **213 files / 4,183 tests PASS**, 98 existing environment-policy
  skips, 0 failures.
- Mobile typecheck and ESLint: PASS.
- Mobile: **2 unit + 22 hostile kernel + 15 component = 39/39 PASS**.
- Mobile contract: **20/20 PASS**.
- Expo Doctor: **20/20 PASS**.
- Expo public config export: PASS.
- `expo prebuild --clean --no-install`: PASS; generated iOS/Android backup
  controls inspected.
- Root raw-SQL scope, upsert scope, i18n leak, and strict 11-locale parity:
  PASS.
- Mobile dependency audit: 0 critical, 0 high, 11 moderate transitive findings.
- Backend dependency audit remains inherited at 0 critical, 4 high.
- Diff whitespace check: PASS.

## Explicit limits and remaining Task 5B work

- SQLCipher, SecureStore biometric behavior, hardware-backed storage, camera,
  and backup behavior were **not run on a physical iOS/Android device**. Jest
  validates orchestration with test doubles; CNG prebuild validates generated
  configuration only.
- No live PostgreSQL/Redis/mobile API convergence run was performed here.
- No automatic background queue enumeration/scheduler, UI state integration,
  domain-row materialization, photo sandbox pipeline, or P0 task-runner screen
  is wired yet. Those remain Task 5B.
- Fresh-challenge signing-key provisioning/recovery remains to be connected to
  the login UI; post-login public-key rotation is intentionally unavailable.
- Offline logout semantics are preserve-and-lock, not wipe. Lost/corrupt key or
  DB states are explicit and have no false recovery promise.
- No signed AAB/IPA, EAS preview build, APNs/FCM delivery, 25k/5k capacity proof,
  deployment, store submission, or release action occurred.

Task 5 must remain open until Task 5B integration, independent security/spec
review, real-device hostile testing, and the required quality gates complete.
