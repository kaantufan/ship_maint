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
- A device-only provisioning marker now distinguishes a genuine first install
  from biometric/key invalidation. Marker + missing key fails closed and never
  rotates identity; logout zeroes the in-memory signing key.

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
- The plugin targets the exact `AppDelegate` class, fails config generation if
  launch injection is absent, excludes SQLite DB/WAL/SHM plus the configurable
  evidence root, and surfaces exclusion failures instead of using `try?`.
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
- Vault scope metadata stores the full company/principal/vault identity.
  Same-principal opens are mutex-serialized, the previous native handle closes,
  and generation guards invalidate both stale outer and transaction handles.
  Native SQLCipher errors are redacted so a failing PRAGMA cannot expose key
  material through an error cause.
- Crash-safe `STARTED`/`APPLIED` migration journal with checksums, exclusive
  transactions, resumable same-checksum STARTED entries, and future-schema
  downgrade blocking. No silent wipe exists.
- Local schema includes authorization/leases, work/checklist/measurement/evidence
  metadata, immutable operation envelopes, status/dependency/batch/receipt
  state, scoped cursors, and server shadows.

### Auth, API, authorization, and sync

- Single-flight refresh withstands 100 parallel 401 responses. The rotated
  refresh token commits before access-token publication, with a generation
  guard and serialized SecureStore mutations. A stale refresh/logout cannot
  erase a newer login generation.
- The logout coordinator attempts online device-session revocation truthfully,
  then clears access/signing/query memory and locks the vault. Pending batches
  are preserved as frozen/quarantined records instead of being wiped; an
  offline server-revoke failure is reported as unconfirmed.
- Refresh response loss or SecureStore write failure produces
  `SIGN_IN_REQUIRED` while preserving the vault and pending queue.
- `/mobile/me`, bootstrap, lease, batch, batch-poll, and change-feed adapters
  validate canonical/shared schemas. Zod 3 shared schemas are parsed directly
  instead of being unsafely composed into local Zod 4 objects.
- Bootstrap leases are removed before applying the strict `/mobile/me` schema,
  then validated independently.
- Trusted time fails closed after monotonic-clock reboot, excessive wall-clock
  skew, lease expiry, operation mismatch, stale authz, revoked facility, and
  VIEWER writes.
- New authorization snapshots quarantine old leases first; current leases are
  re-enabled only after full scope validation. Role/facility/authz revocation
  quarantines pending operations.
- Batch sealing is topological and deterministic, limited to 50 operations and
  1 MiB aggregate payload, revalidates principal/lease/device/facility/role,
  kill switches, operation allowlist and operation/entity pairing, and commits
  immutable QUEUED envelopes plus the exact wire JSON/hash/order/timestamp
  before returning to any HTTP caller.
- Receipt handling accepts reordered results, quarantines duplicate/missing or
  conflicting receipts, advances monotonically from ACCEPTED/RETRYABLE to a
  terminal state, no-ops exact terminal replay, preserves terminal facts on a
  hostile regression, and is transaction-atomic across process-kill points.
- Change pages are company/principal/facility cursor-scoped, apply entirely in
  one exclusive transaction, quarantine tombstone-over-pending conflicts, and
  advance the cursor only after the whole page. Foreign scope and `SQLITE_FULL`
  do not advance the cursor.
- The engine accepts only durable batch IDs, reloads and verifies the exact wire
  body after restart, rechecks authorization immediately before submit, polls
  durable ACCEPTED batches, and uses keyed flights so independent batches are
  never dropped. Retry/backoff state is transactional, including mandatory
  `Retry-After` handling for 429.
- Backend-internal `PROCESSING` is mapped to public protocol `ACCEPTED` in both
  batch and operation receipts.
- Owned kernel source has no console/logger/Sentry surface for tokens, leases,
  PRAGMAs, DB paths, payloads, or principal data.

### Independent re-review remediation

- Native vault close errors are no longer swallowed. A failed close invalidates
  guarded handles, returns `CLOSE_FAILED`, blocks reopen, and remains retryable
  only until the native layer confirms closure. Logout reports `localClosed`
  false while still clearing access, refresh, signing, and query state.
- Domain receipt terminality is separate from server-shadow convergence.
  `sync_change_convergence` durably tracks `PENDING`, `CONVERGED`, and
  `NEEDS_ACTION`; migration 5 backfills existing terminal batches. Restarted
  workers follow every authoritative cursor page until `hasMore=false`, while
  local apply failures retry without mutating immutable terminal receipts.
- The public N/N-1 change-page wire remains strict and contains no newly
  invented `hasMore` field. The client infers continuation from a full page
  and deliberately fetches one final empty page, avoiding both N-1 rejection
  and partial initial snapshots.
- Logout begins a bounded server revoke concurrently with immediate local
  freeze/clear/lock. A hanging network call cannot keep decrypted local state
  open, and timeout versus unconfirmed revoke remains explicit.
- Serialized refresh-token deletion now performs a generation ownership check
  inside the secret mutation queue. A stale logout cannot delete a newer login
  token even when secret-name resolution and mutations interleave.
- Malformed successful API responses become `MOBILE_PROTOCOL_INVALID` and move
  mutations to `QUARANTINED` or change convergence to `NEEDS_ACTION`; they are
  never misclassified as an infinite transport retry.
- Authenticated device metadata refresh cannot rotate the enrolled Ed25519 key.
  A differing supplied key returns HTTP 409
  `MOBILE_DEVICE_KEY_ROTATION_REQUIRES_REENROLLMENT`; an identical key is a
  metadata-only no-op guarded by the active device session predicate.
- Every mobile API call now has one 15-second end-to-end cancellation boundary
  spanning fetch, body consumption, parsing, and the single 401 refresh/retry.
  It settles even if a hostile fetch or response body ignores AbortSignal,
  keeps caller cancellation distinct from retryable transport loss, and cleans
  timers/listeners only after the whole lifecycle ends. The retry uses the
  exact replacement token returned by the session instead of rereading a
  potentially stale token.
- Protocol negotiation is real rather than parser-only: mobile sends a strict
  protocol header on snapshot/bootstrap/lease/change requests and keeps batch
  body, retry header, poll expectation, and response version unambiguous.
  Backend v1 submit/replay/poll uses the persisted batch version; changes,
  principal, manifest, and lease responses mirror validated request version 1
  or 2. Unsupported versions fail canonically and public v1 pages add no field.
- Full-jitter backoff now starts with the specified 2-second cap. Durable-load
  corruption is quarantined without starving adjacent ready batches; database
  load failures use bounded recovery. An acknowledged receipt survives local
  `SQLITE_FULL` in memory and retries persistence without resubmitting the
  mutation body.
- Logout ownership is generation-checked after every async boundary and before
  signing/query/vault destruction. A login racing native refresh-token removal
  retains its token and cannot be cleared or locked by the old logout. Server
  self-revoke also uses the authenticated device-session ID as a CAS boundary,
  so a late old request cannot revoke a re-enrolled session.

## Files changed

- `shared/types/mobile/signing.ts`, signing tests, and mobile barrel export.
- `backend/src/services/mobileSyncProtocol.ts` and focused golden tests.
- `backend/src/services/mobileSyncService.ts`, `mobileAuthService.ts`, and
  focused receipt/pagination/device-key immutability tests.
- `backend/src/types/neryth-shared-mobile.d.ts`: only the four exact signing
  bridge exports required by the repository's legacy TypeScript resolver.
- `mobile/package.json`, `package-lock.json`, `app.json`, and Jest config.
- `mobile/plugins/withNerythVaultBackupExclusion.cjs` and contract tests.
- `mobile/src/security/**`, `mobile/src/db/**`, `mobile/src/auth/**`,
  `mobile/src/api/**`, and `mobile/src/sync/**`.
- `mobile/tests/kernel/**` and kernel security/backup contract tests.
- `shared/types/mobile/index.ts` change-page pagination contract and tests.

No UI route/component/locale/evidence-camera code, Prisma schema/migrations,
Task 4 attachment backend, PWA, protected infrastructure, tenant resolver, or
god-dashboard file was changed.

## Verification evidence

- Shared: typecheck PASS; build PASS; legacy barrel PASS; **19/19 tests PASS**.
- Backend focused mobile protocol/sync/auth/route negotiation: **33/33 PASS**.
- Backend typecheck, ESLint, build: PASS.
- Full backend: **213 files / 4,193 tests PASS**, 98 existing environment-policy
  skips, 0 failures.
- Mobile typecheck and ESLint: PASS.
- Mobile: **2 unit + 65 hostile kernel + 15 component = 82/82 PASS**.
- Mobile contract: **27/27 PASS**.
- Expo Doctor: **20/20 PASS**.
- Frontend ESLint/build and **123 files / 2,537 tests PASS**.
- Expo public config export: PASS.
- `expo prebuild --clean --no-install`: PASS; generated iOS/Android backup
  controls inspected; generated `AppDelegate.swift` parser PASS.
- Clean-copy mobile install rebuilt absent `shared/node_modules` and ignored
  `shared/dist`; owned contracts, config export and prebuild PASS.
- Root raw-SQL scope, upsert scope, i18n leak, and strict 11-locale parity:
  PASS.
- Root API contract: **315 client calls matched 412 backend routes**.
- Mobile dependency audit: 0 critical, 0 high, 11 moderate transitive findings.
- Backend dependency audit remains inherited at 0 critical, 4 high.
- Diff whitespace check: PASS.

The optional branch-wide `check:no-new-any` diagnostic does not pass against
the immutable pre-mobile base: it reports 263 explicit-any occurrences across
the larger Mobile V1 backend implementation and its test harnesses. Eliminating
that broader debt remains a separate typed-backend hardening task.

## Explicit limits and remaining Task 5B work

- SQLCipher, SecureStore biometric behavior, hardware-backed storage, camera,
  and backup behavior were **not run on a physical iOS/Android device**. Jest
  validates orchestration with test doubles; CNG prebuild validates generated
  configuration only.
- No live PostgreSQL/Redis/mobile API convergence run was performed here.
- The kernel exposes durable ready-batch enumeration/drain, but no OS background
  scheduling, UI state integration, domain-row materialization, photo sandbox
  pipeline, or P0 task-runner screen is wired yet. Those remain Task 5B.
- Fresh-challenge signing-key provisioning/recovery remains to be connected to
  the login UI; post-login public-key rotation is intentionally unavailable.
- Offline logout semantics are preserve-and-lock, not wipe. Lost/corrupt key or
  DB states are explicit and have no false recovery promise.
- No signed AAB/IPA, EAS preview build, APNs/FCM delivery, 25k/5k capacity proof,
  deployment, store submission, or release action occurred.

Task 5 must remain open until Task 5B integration, independent security/spec
review, real-device hostile testing, and the required quality gates complete.
