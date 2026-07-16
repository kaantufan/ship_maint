# Remaining Backup Migration Task Report

## Commit identity

- Base SHA: `023ac8f69f700a558bbd97d68e0f4f4d3ac5d568`
- Branch: `codex/remaining-backup-cutover`
- Final task commit SHA: this report is committed with the implementation; the exact immutable SHA is recorded in the agent handoff because a Git commit cannot embed its own hash.

## Files changed

- `scripts/migrate-legacy-b2-backups.sh`
  - Adds read-only inventory, single-set migration, serial `--all`, signed-set `--verify-only`, and controlled-host `--verify-decrypted-equivalence` modes.
  - Supports provenance backfill for an existing exact ciphertext pair without re-encrypting or overwriting either ciphertext object.
  - Emits machine-readable evidence and explicitly inventories retained encrypted staging objects.
- `scripts/migrate-legacy-b2-backups.test.cjs`
  - Adds a fake native-B2/rclone, GPG, pg_restore, and tar harness covering success and fail-closed behavior without any provider access.
- `package.json`
  - Adds migration syntax and tests to `check:ops-security`.
- `docs/superpowers/sdd/task-remaining-backup-report.md`
  - Records design, verification, self-review, and residual risks.

No changes were required in `scripts/lib/backup-manifest.sh` or `scripts/lib/b2-lifecycle.sh`; the migration command consumes their canonical manifest, exact-signature, and immutable-provider attestation contracts unchanged.

## Design decisions

1. **Inventory remains the default and downloads no object contents.** It lists current and B2 version views, groups only exact safe set IDs, reports pair/provenance completeness, and reports encrypted staging paths/counts plus `unexpected_staging_count`.
2. **Every non-inventory mode requires the full immutable provider contract.** Before any `rclone copyto`, `verify_b2_immutable_backup_policy` must prove native B2, `hard_delete=false`, the exact bucket-scoped capability allowlist, private bucket, SSE-B2, Object Lock, at least 90-day default retention, and exact 90+30 lifecycle rules.
3. **Cryptographic roles are exact and separated.** Mutation/backfill proves the exact pinned signing public and secret key before any content download. `--verify-only` requires only the exact signing public key. Controlled-host equivalence requires the exact signing public key plus the exact `BACKUP_GPG_RECIPIENT` decryption secret key before plaintext download; it never requires the server-side signing secret. Encryption forces the exact recipient with the GPG `!` selector. The canonical manifest is signed and verified before upload.
4. **Existing ciphertext is immutable.** A complete GPG pair with no provenance enters `backfill` mode. The pair is downloaded and hash/size verified, then only a canonical manifest and detached signature are staged and promoted. If the same set also has plaintext, the plaintext archives are validated, but evidence explicitly makes no plaintext-to-ciphertext equivalence claim.
5. **Equivalence is a separate destructive-gate proof.** `--verify-decrypted-equivalence SET_ID` requires one unambiguous plaintext pair and one exact signed encrypted set. On a controlled host holding the decryption key, it verifies the manifest, decrypts both artifacts, applies `pg_restore --list` and the restore-safe tar policy to original and decrypted artifacts, then requires both byte equality and SHA-256 equality. This mode must succeed for every plaintext set before any later deletion approval.
6. **Promotion is append-safe and fail-closed.** Ciphertext/provenance uploads first use unique remote staging names and native B2 size/SHA-1 metadata verification. Final promotion uses `--immutable`, verifies size/hash again, and refreshes current/version inventory. Partial, duplicate, mismatched, unsigned, hidden-version-ambiguous, or concurrently appeared destinations abort.
7. **Encrypted staging is intentionally retained.** The approved runtime key has no `deleteFiles` capability, so the command has no remote cleanup/delete path. Staging names live below `db/`, `uploads/`, or `manifests/`, contain only ciphertext or signed provenance, and remain covered by the configured lifecycle. Evidence lists newly retained paths, while inventory reports all retained staging objects and distinguishes expected encrypted/provenance artifacts from unexpected staging. Acceptance should require `unexpected_staging_count: 0`, not a zero total staging count.
8. **Local plaintext is short-lived and owner-only.** `umask 077`, a `0700` `mktemp` directory, `0600` downloaded files, early plaintext removal after encryption/validation, and EXIT/HUP/INT/TERM trap cleanup cover success, command failure, provider failure, validation failure, and signals.

## Failure modes handled

- Traversal, globbing, malformed set IDs, unsafe remote/bucket identifiers, symlinked libraries/temp parents, and unsafe uploads archive paths/types.
- Orphan or duplicate plaintext objects; partial/duplicate/unsigned provenance; mixed current/hidden versions; manifest/ciphertext substitution.
- Non-native or destructive rclone configuration and full immutable-provider policy drift.
- Missing or abbreviated fingerprints, wrong public recipient, wrong signing secret key, signing failure, and signature verification failure.
- Provider inventory/stat/download/upload/promotion errors, including the observed `download_cap_exceeded`/HTTP 403 class, missing native B2 SHA-1 metadata, remote hash/size mismatch, and concurrent destination appearance.
- GPG encryption/decryption failure, invalid PostgreSQL dump, unsafe uploads archive, and decrypted/plaintext byte or hash mismatch.
- `--all` candidate enumeration failure and first-set failure; processing is serial and stops immediately.
- Local cleanup after success, validation failure, upload failure, hash mismatch, download-cap failure, and signal.

There is no plaintext-object deletion, hidden-version deletion, lifecycle mutation, Object Lock mutation, credential rotation/revocation, remote purge, or production/deploy path in the command.

## Verification evidence

All acceptance tests used local fake tools and a local fake remote. No live provider or production command was run.

| Command | Result |
|---|---|
| `node --test scripts/migrate-legacy-b2-backups.test.cjs` | exit 0; 16/16 migration tests passed |
| `node --test scripts/backup-manifest.test.cjs scripts/backup-retention.test.cjs` | exit 0; 21/21 existing backup tests passed |
| `bash -n scripts/migrate-legacy-b2-backups.sh scripts/backup.sh scripts/restore-offsite.sh scripts/lib/*.sh` | exit 0 |
| `npm run check:ops-security` | exit 0; 39/39 tests passed; operational security contract passed |
| `node --check scripts/migrate-legacy-b2-backups.test.cjs` | exit 0 |
| `gitleaks protect --staged --redact --no-banner` | exit 0; no leaks found in staged changes |
| `npx eslint scripts/migrate-legacy-b2-backups.test.cjs --config scripts/eslint.config.cjs --max-warnings 0` | not runnable in this isolated worktree; exit 2 before lint because `@eslint/js` is not installed |

Focused coverage includes inventory-only behavior, new migration, idempotent public-key-only verification, ciphertext+plaintext provenance backfill, ciphertext-only provenance backfill, controlled-host equivalence without a signing secret, missing/wrong decryption-secret rejection before plaintext download, equivalence mismatch, malformed IDs, orphan/duplicate/hidden ambiguity, unsafe symlink archive, immutable policy rejection, wrong signing secret preflight, remote SHA-1 mismatch, signature failure, staging upload failure, partial/duplicate/mismatched signed destination, concurrent destination appearance, provider download-cap failure, signal cleanup, and serial `--all` stop-on-first-error.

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

Final self-review found zero unresolved P0/P1/P2 issues in the task diff.

## Controlled-host passphrase handling

The command deliberately accepts no passphrase through arguments or environment variables. On the controlled recovery host, use a dedicated owner-only `GNUPGHOME`, refresh the agent TTY with `gpg-connect-agent updatestartuptty /bye`, and unlock the pinned decryption key through normal GPG pinentry by decrypting an owner-only canary encrypted to the same `BACKUP_GPG_RECIPIENT` immediately before the equivalence run. Discard the canary output. Then run `--verify-decrypted-equivalence` while the gpg-agent cache is valid.

The passphrase therefore travels only through pinentry into gpg-agent; it is absent from shell history, process arguments, environment variables, evidence JSON, and logs. If the agent cache is unavailable or expires, batch decryption fails with a content-free error and the trap removes every downloaded/decrypted local artifact. Operators must not add a passphrase environment variable or command-line flag around this workflow.

## Remaining risks and operational gates

1. **Provider read capability is an external blocker until corrected.** The parent agent reported an existing one-byte S3 read probe returning HTTP 403 `download_cap_exceeded`. This worktree did not repeat that live probe. Migration/backfill will stop before upload and clean local files until native B2 reads succeed.
2. **Real-provider semantics still require Task 5 execution evidence.** Fake tests model native B2 current/version/hash behavior, but the integration owner must run inventory first, review every set state, and execute migration only after the provider attestation is green.
3. **No cross-host atomic create primitive exists.** `--immutable`, pre-promotion refresh, and post-promotion version refresh minimize and detect races. A sufficiently tight concurrent writer can still leave a partial/version-ambiguous destination; the command then fails closed and requires explicit operator review rather than deleting or repairing remotely.
4. **Encrypted staging consumes storage until lifecycle expiry.** This is deliberate because the least-privilege runtime key cannot delete. It does not contain plaintext. Operators must accept expected staging entries while requiring `unexpected_staging_count: 0`.
5. **Plaintext deletion remains forbidden.** Before the later destructive approval, a controlled host with the decryption private key must run `--verify-decrypted-equivalence` successfully for each of the 24 reported plaintext pairs. Manifest backfill alone is insufficient.
6. **Lint environment limitation.** The isolated worktree lacks the root ESLint dependency installation. The test file passed Node syntax checks and the full operational test contract; integration should run normal lint after dependencies are available.
7. **Independent review remains an integration gate.** This implementer completed the required full-diff self-review. The fresh independent reviewer pass required by Task 6 is intentionally not self-certified here and must be recorded by the integration owner before cherry-pick/release approval.

## Forbidden-action confirmation

- `/Users/kaantufan/Desktop/neryth` was not touched.
- No real B2/S3 object was listed, read, written, copied, hidden, or deleted.
- No production, SSH, deploy, Object Lock, lifecycle, credential, key-revocation, or plaintext-deletion command was run.
- No secret, private-key material, database credential, or decrypted backup content was printed.
