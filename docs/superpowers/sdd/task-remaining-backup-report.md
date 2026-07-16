# Remaining Backup Migration Task Report

## Commit identity

- Base SHA: `023ac8f69f700a558bbd97d68e0f4f4d3ac5d568`
- Branch: `codex/remaining-backup-cutover`
- Final task commit SHA: this report is committed with the implementation; the exact immutable SHA is recorded in the agent handoff because a Git commit cannot embed its own hash.

## Files changed

- `.env.production.example`
  - Documents the optional explicit encryption-subkey fingerprint used only when a primary has multiple usable encryption subkeys.
- `scripts/migrate-legacy-b2-backups.sh`
  - Adds read-only inventory, single-set migration, serial `--all`, signed-set `--verify-only`, and controlled-host `--verify-decrypted-equivalence` modes.
  - Supports provenance backfill for an existing exact ciphertext pair without re-encrypting or overwriting either ciphertext object.
  - Classifies every object/version in the backup namespaces, emits machine-readable evidence, pins the effective rclone contract, and shares the backup writer lock.
- `scripts/migrate-legacy-b2-backups.test.cjs`
  - Adds a fake native-B2/rclone, GPG, lock, pg_restore, and tar harness covering success, races, and fail-closed behavior without any provider access.
- `scripts/backup.sh`
  - Resolves one actual encryption-capable recipient subkey and pins one owner-only rclone config snapshot across attestation and every upload.
- `scripts/lib/backup-manifest.sh`
  - Adds the shared primary/subkey capability resolver used by both regular backups and migration.
- `scripts/lib/b2-lifecycle.sh`
  - Rejects effective B2/named-remote overrides and provides the owner-only rclone contract snapshot used by attestation and transfer callers.
- `scripts/backup-retention.test.cjs`
  - Aligns the existing backup/lifecycle harness with strict GPG capability records and override diagnostics.
- `scripts/check-ops-security.cjs`
  - Keeps the static upload-order/final-signature contract while requiring the pinned-config rclone call shape.
- `package.json`
  - Adds migration syntax and tests to `check:ops-security`.
- `docs/superpowers/sdd/task-remaining-backup-report.md`
  - Records design, verification, self-review, and residual risks.

## Design decisions

1. **Inventory remains the default and downloads no object contents.** It lists current and B2 version views and classifies every entry under `db/`, `uploads/`, and `manifests/` as a strict canonical artifact, an expected encrypted/provenance staging artifact, or unexpected. Current/historical unexpected plaintext and other counts/paths are explicit. Mutation, `--all`, and decrypted-equivalence evidence require `unexpected_total_count: 0`.
2. **Attestation and transfers use one effective rclone contract.** Policy-relevant backend-generic, B2, and named-remote environment suffixes are rejected without printing names or values, including type/identity, endpoint, version, test, checksum, filename encoding, and SSE-C. Global rclone options that can suppress, redirect, filter, falsely succeed, weaken TLS, or expose request data are also rejected. Unrelated observability/performance tuning remains allowed. The exact named remote is copied into an atomically created owner-only config snapshot; immutable-policy attestation and every inventory/stat/copy call use that same snapshot with `--config`.
3. **Every mutation requires the full immutable provider contract.** Before any `copyto`, `verify_b2_immutable_backup_policy` must prove native B2, `hard_delete=false`, the exact bucket-scoped capability allowlist, private bucket, SSE-B2, Object Lock, at least 90-day default retention, and exact 90+30 lifecycle rules.
4. **Cryptographic roles and selected keys are exact.** GPG colon capability data resolves the configured primary to one usable encryption subkey; ambiguity requires `BACKUP_GPG_ENCRYPTION_SUBKEY_FINGERPRINT`. Regular backup and migration both encrypt to the selected full fingerprint with `!`. Controlled-host equivalence captures owner-only `--status-fd` output for both decryptions and requires exactly one `DECRYPTION_KEY` record matching both selected subkey and primary. Signing-public, signing-secret, and decryption-secret preflights remain separated.
5. **Existing ciphertext is immutable.** A complete GPG pair with no provenance enters `backfill` mode. The pair is downloaded and hash/size verified, then only a canonical manifest and detached signature are staged and promoted. If the same set also has plaintext, the plaintext archives are validated, but evidence explicitly makes no plaintext-to-ciphertext equivalence claim.
6. **Equivalence is a separate destructive-gate proof.** `--verify-decrypted-equivalence SET_ID` requires one unambiguous plaintext pair and one exact signed encrypted set. On a controlled host holding the selected decryption key, it verifies the manifest, proves the actual decryption key twice, validates original/decrypted artifacts, then requires byte and SHA-256 equality.
7. **Promotion shares the production writer lock and remains fail-closed.** Migration/all/equivalence hold the same `${PROJECT_DIR}/backups/.backup.lock` FD/flock contract as `backup.sh`, excluding sanctioned backup writers through promotion. Unique staging, `--immutable`, native B2 size/SHA-1 verification, pre-promotion inventory, and post-promotion version inventory still detect external writers and inner races.
8. **Encrypted staging is intentionally retained.** The approved runtime key has no `deleteFiles` capability, so the command has no remote cleanup/delete path. Strictly shaped staging names contain only ciphertext or signed provenance and remain covered by lifecycle. All malformed staging is unexpected and blocks mutation/equivalence evidence.
9. **Local sensitive material is short-lived and owner-only.** `umask 077`, `0700` temporary directories, `0600` downloads/status/config snapshots, early plaintext removal, and signal/EXIT cleanup cover success and failure. The credential-bearing rclone snapshot is atomically created at `0600`; there is no transient permissive window.

## Failure modes handled

- Traversal, globbing, malformed set IDs, unsafe remote/bucket identifiers, symlinked libraries/temp parents, and unsafe uploads archive paths/types.
- Orphan or duplicate plaintext objects; partial/duplicate/unsigned provenance; mixed current/hidden versions; manifest/ciphertext substitution.
- Non-native/destructive rclone configuration, backend/identity/endpoint/SSE/encoding overrides, per-remote unsafe global config, filter/alternate-destination/false-success/TLS environment overrides, mid-run source-config drift, and full immutable-provider policy drift.
- Missing or abbreviated fingerprints, wrong public recipient, wrong signing secret key, signing failure, and signature verification failure.
- Provider inventory/stat/download/upload/promotion errors, including the observed `download_cap_exceeded`/HTTP 403 class, missing native B2 SHA-1 metadata, remote hash/size mismatch, and concurrent destination appearance.
- Missing/ambiguous encryption subkeys, wrong actual decryption key/primary, duplicate decryption status, GPG failure, invalid PostgreSQL dump, unsafe uploads archive, and decrypted/plaintext mismatch.
- `--all` candidate enumeration failure and first-set failure; processing is serial and stops immediately.
- Local cleanup after success, validation failure, upload failure, hash mismatch, download-cap failure, and signal.

There is no plaintext-object deletion, hidden-version deletion, lifecycle mutation, Object Lock mutation, credential rotation/revocation, remote purge, or production/deploy path in the command.

## Verification evidence

All acceptance tests used local fake tools and a local fake remote. No live provider or production command was run.

| Command | Result |
|---|---|
| `node --test scripts/migrate-legacy-b2-backups.test.cjs` | exit 0; 30/30 migration tests passed |
| `node --test scripts/backup-retention.test.cjs` | exit 0; 16/16 backup/retention tests passed |
| `bash -n scripts/migrate-legacy-b2-backups.sh scripts/backup.sh scripts/restore-offsite.sh scripts/lib/*.sh` | exit 0 |
| `npm run check:ops-security` | exit 0; 56/56 tests passed; operational security contract passed |
| `node --check scripts/migrate-legacy-b2-backups.test.cjs scripts/backup-retention.test.cjs scripts/check-ops-security.cjs` | exit 0 |
| `gitleaks protect --staged --redact --no-banner` | exit 0; no leaks found in staged changes |
| `npx --no-install eslint scripts/migrate-legacy-b2-backups.test.cjs scripts/backup-retention.test.cjs scripts/check-ops-security.cjs --config scripts/eslint.config.cjs --max-warnings 0` | not runnable in this isolated worktree; exit 2 before lint because `@eslint/js` is not installed |

Focused coverage additionally includes every policy-relevant backend-generic/B2/named-remote suffix, global transfer/filter/TLS/debug environment overrides, positive global/B2/named tuning cases, unsafe pinned encoding/global config, one pinned config across inventory/attestation/transfers, malformed current and historical plaintext, encryption-subkey capability/ambiguity/explicit-pin paths, wrong and duplicate `DECRYPTION_KEY` status, shared-lock contention, inner promotion race, multi-set `--all` success, candidate-enumeration failure, and missing native B2 SHA-1.

## Self-review findings and fixes

- **P1 fixed:** Initial mutation preflight checked only native B2/hard-delete state. It now requires the existing full private/SSE/Object Lock/least-privilege/90+30 attestation before any copy operation; inventory remains usable before provider cutover.
- **P1 fixed:** Initial signer validation could be deferred to manifest signing after plaintext download. The exact pinned secret key is now proven before any plaintext download.
- **P1 fixed:** The first controlled-host implementation incorrectly required the signing secret key for signature verification. Public verification, mutation signing-secret preflight, and recovery-host decryption-secret preflight are now separate; equivalence succeeds with signing public + decryption secret only.
- **P1 fixed:** Existing complete GPG pairs without manifests initially failed as partial destinations. They now receive provenance-only backfill without ciphertext overwrite.
- **P1 fixed:** Manifest backfill initially risked being interpreted as plaintext equivalence. Evidence now denies that claim, and a separate controlled-host decrypt/validate/byte+hash equivalence mode is required.
- **P2 fixed:** Encrypted remote staging retention was implicit. Evidence and inventory now expose staging paths/counts and an explicit unexpected-stage count.
- **P2 fixed:** Process-substitution failure during `--all` enumeration could look like an empty inventory. Candidate enumeration now writes and validates an owner-only file before processing.
- **P2 fixed:** Staging/final writes now use `--immutable`; unique staging nonces include the local secure-temp random suffix; provider failures have explicit safe messages.
- **P2 fixed:** Bucket length validation was tightened to native B2's 50-character maximum, and pg_restore/GPG failures now have explicit content-free diagnostics.
- **P1 fixed:** Effective rclone environment overrides could redirect attestation/transfers. They are now rejected, and both paths use one owner-only pinned config snapshot.
- **P1 fixed:** Namespace inventory ignored malformed non-staging objects and some historical names. Every backup-namespace object/version is classified; any unexpected entry blocks mutation, `--all`, and equivalence evidence.
- **P1 fixed:** Secret-key presence did not prove which key decrypted ciphertext. Both decryptions now require exactly one matching GPG `DECRYPTION_KEY` status record.
- **P1 fixed:** Encryption used the configured fingerprint blindly. A shared capability resolver now selects one actual encryption-capable subkey or requires an explicit subkey pin.
- **P1 fixed:** Backup and migration writers could overlap. Both now hold the same exclusive lock through promotion, while post-version checks retain defense against external writers.
- **P1 fixed:** Global rclone options could make a copy a dry run, skip/filter/redirect objects, bypass destination comparison, weaken TLS, or dump sensitive request data while the pinned backend config still appeared valid. A normalized global suffix policy now rejects those options before the first rclone/provider call on both backup and migration paths.
- **P1 fixed:** Backend-generic `RCLONE_ENCODING` could change B2 path mapping outside the pinned snapshot. Encoding is now rejected across generic/B2/named environment surfaces, and pinned config accepts only omission or the exact native B2 default.
- **P2 fixed:** Blanket B2/named-remote rejection also blocked harmless performance tuning. The parser now matches only exact policy suffixes; `STATS`, `BWLIMIT`, `TRANSFERS`, `CHECKERS`, B2 `CHUNK_SIZE`/`UPLOAD_CONCURRENCY`, and both literal/normalized named equivalents pass dedicated backup and migration tests.
- **P3 fixed:** Multi-set `--all` success/enumeration failure, missing SHA-1, realistic colon capability records, duplicate key status, and lock/race paths have dedicated regression tests.

Final self-review found zero unresolved P0/P1/P2 issues in the task diff.

## Controlled-host passphrase handling

The command deliberately accepts no passphrase through arguments or environment variables. On the controlled recovery host, use a dedicated owner-only `GNUPGHOME`, refresh the agent TTY with `gpg-connect-agent updatestartuptty /bye`, and unlock the pinned decryption key through normal GPG pinentry by decrypting an owner-only canary encrypted to the same `BACKUP_GPG_RECIPIENT` immediately before the equivalence run. Discard the canary output. Then run `--verify-decrypted-equivalence` while the gpg-agent cache is valid.

The passphrase therefore travels only through pinentry into gpg-agent; it is absent from shell history, process arguments, environment variables, evidence JSON, and logs. If the agent cache is unavailable or expires, batch decryption fails with a content-free error and the trap removes every downloaded/decrypted local artifact. Operators must not add a passphrase environment variable or command-line flag around this workflow.

## Remaining risks and operational gates

1. **Provider read capability is an external blocker until corrected.** The parent agent reported an existing one-byte S3 read probe returning HTTP 403 `download_cap_exceeded`. This worktree did not repeat that live probe. Migration/backfill will stop before upload and clean local files until native B2 reads succeed.
2. **Real-provider semantics still require Task 5 execution evidence.** Fake tests model native B2 current/version/hash behavior, but the integration owner must run inventory first, review every set state, and execute migration only after the provider attestation is green.
3. **No cross-host atomic multi-object commit exists.** The shared lock excludes `backup.sh` and migration writers on this host, while `--immutable`, pre-promotion refresh, and post-promotion version refresh detect external writers. An unsanctioned host can still leave a partial/version-ambiguous destination; the command fails closed for operator review rather than deleting remotely.
4. **Encrypted staging consumes storage until lifecycle expiry.** This is deliberate because the least-privilege runtime key cannot delete. Operators may accept strict expected staging entries only while requiring all four unexpected category counts and `unexpected_total_count` to be zero.
5. **Plaintext deletion remains forbidden.** Before the later destructive approval, a controlled host with the decryption private key must run `--verify-decrypted-equivalence` successfully for each of the 24 reported plaintext pairs. Manifest backfill alone is insufficient.
6. **Lint environment limitation.** The isolated worktree lacks the root ESLint dependency installation. The test file passed Node syntax checks and the full operational test contract; integration should run normal lint after dependencies are available.
7. **Independent review remains an integration gate.** This implementer completed the required full-diff self-review. The fresh independent reviewer pass required by Task 6 is intentionally not self-certified here and must be recorded by the integration owner before cherry-pick/release approval.

## Forbidden-action confirmation

- `/Users/kaantufan/Desktop/neryth` was not touched.
- No real B2/S3 object was listed, read, written, copied, hidden, or deleted.
- No production, SSH, deploy, Object Lock, lifecycle, credential, key-revocation, or plaintext-deletion command was run.
- No secret, private-key material, database credential, or decrypted backup content was printed.
