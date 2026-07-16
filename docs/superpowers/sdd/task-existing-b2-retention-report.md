# Existing Backblaze Ciphertext Retention Cutover

Date: 2026-07-17

Branch: `codex/remaining-b2-retention`

Base: `023ac8f69f700a558bbd97d68e0f4f4d3ac5d568`

## Outcome

Added a standalone, fail-closed Native B2 cutover tool for applying Governance
retention to the current encrypted database/uploads backup pairs that predate
the bucket's default-retention configuration.

The tool is inventory-only by default. It cannot mutate provider state unless
the operator supplies both the exact `--apply` flag and
`B2_RETENTION_CUTOVER_APPROVED=true`, plus a validated durable `--evidence`
destination. It does not contain upload, copy, hide, delete, key-management, or
governance-bypass operations.

No production, Backblaze, Git remote, package manifest, or shared library was
changed while implementing and testing this task.

## Files

- `scripts/lock-existing-b2-ciphertext.sh`
  - safely parses only `B2_BUCKET` from `.env` without sourcing or evaluating it;
  - accepts temporary credentials only from environment variables or an
    owner-only, non-symlink JSON credential file;
  - requires the same exact retention-capable key even in read-only inventory
    mode. Inventory does not call the write endpoint, but the key preflight
    intentionally proves that the approved apply credential has no drift;
  - uses a `0600` netrc file and header file so neither application credentials
    nor authorization tokens enter process arguments;
  - starts every curl invocation with `-q`, preventing user-level `.curlrc`
    trace, proxy, or transport directives from changing the audited request;
  - authorizes through Native API v4 and requires one exact allowed bucket,
    explicit null/empty prefix, and the unique capability set
    `listBuckets,listFiles,readBucketRetentions,readFileRetentions,writeFileRetentions`;
  - requires the exact bucket lookup to be private, Object Lock-enabled, and
    configured with default Governance retention of exactly 90 days;
  - enumerates `b2_list_file_versions` to exhaustion with paired-cursor,
    repeated-cursor, page-shape, and safety-bound checks;
  - rejects hide markers, non-upload actions, malformed IDs/names, unreadable or
    unsupported retention metadata, duplicate ciphertext names/IDs, incomplete
    pairs, and ciphertext-looking paths outside the exact allowlist;
  - accepts retention metadata only as the coherent pairs `null/null` or
    `governance/integer timestamp`, preventing malformed metadata from being
    promoted into an unintended long-lived lock;
  - selects only
    `db/db_<safeSet>.dump.gpg` and
    `uploads/uploads_<safeSet>.tar.gz.gpg`, where `<safeSet>` matches the
    existing scheduled, predeploy, or legacy timestamp-only contract;
  - leaves known non-ciphertext legacy objects visible in the complete
    inventory but never selects them for mutation. This is required for the
    current mixed bucket: the explicit production target is 76 ciphertext
    objects, not every historical object in the bucket;
  - requires an explicit expected target count and exact DB/uploads pair
    completeness before the first update;
  - processes each set's database and uploads objects adjacently, limiting a
    partial provider failure to at most one newly split pair;
  - takes the same `backups/.backup.lock` used by `backup.sh` before apply mode;
  - submits only `b2_update_file_retention` requests with Governance mode and a
    timestamp at least invocation time plus 90 days, preserving any longer
    existing Governance timestamp;
  - skips an update when an exact target already has sufficient Governance
    retention, then includes the no-op in the same exact-ID readback gate;
  - never sends `bypassGovernance`;
  - stops on the first update anomaly, re-lists all versions, and verifies every
    exact file name, file ID, mode, and timestamp after a complete apply;
  - emits owner-only machine-readable evidence with timestamps, counts,
    mutation/skip state, and target paths but no raw file IDs or secrets;
  - emits a separate machine-readable failure record if an apply becomes
    partial or unverified, including attempted/succeeded/verified counts and the
    failed path without credential or token material;
  - converts `HUP`, `INT`, and `TERM` received after mutation starts into the
    same partial/unverified failure evidence before exiting with the
    signal-specific status;
  - publishes an optional evidence file only beneath a current-user-owned,
    owner-writable, non-group/other-writable real directory; reserves the
    `0600` staged inode before credentials or provider access, then uses an
    atomic no-clobber hard link so a raced path or symlink is never followed or
    overwritten;
  - uses a `0700` temporary directory, `0600` files, and cleanup traps for
    `EXIT`, `HUP`, `INT`, and `TERM`.
- `scripts/lock-existing-b2-ciphertext.test.cjs`
  - exercises the script against a stateful fake Native B2 API and fake lock
    primitive without contacting production.

## Security decisions

### Native API v4 bucket scoping

Native API v4 represents a bucket restriction as a one-element
`allowed.buckets` collection rather than the legacy top-level `bucketId` field.
The tool therefore requires exactly one `{id,name}` bucket entry, performs the
documented `b2_list_buckets` request with `accountId` plus `bucketName`, uses the
authorized ID for every version request, and verifies the same ID and name in
the bucket-policy response.

### Existing versions

Backblaze documents bucket default retention as an upload-time default, not a
retroactive lock for existing objects. The cutover consequently updates each
specific current ciphertext version through `b2_update_file_retention`; it does
not copy or re-upload objects.

### Current version selection

`b2_list_file_versions` returns current and historical versions. The cutover
rejects any hide marker and any duplicate target file name or ID. Consequently,
each accepted target name has exactly one unambiguous current upload version,
and only that exact ID is updated. A bucket with target-version ambiguity must
be inspected manually rather than guessed through automation.

### Partial apply behavior

Provider retention updates are irreversible for their active window and cannot
be transactionally rolled back. If an API call fails after earlier updates, the
tool stops immediately and explicitly warns that a partial lock may exist. A
machine-readable failure record is emitted before temporary credentials are
cleaned up. A rerun is safe because it never shortens Governance retention: it
preserves the later of the current timestamp and the newly requested 90-day
timestamp and skips already-sufficient IDs.

## Verification

The isolated test suite covers:

- default read-only inventory;
- multi-page enumeration and cursor forwarding;
- repeated pagination cursor failure;
- exact capability mismatch;
- wrong allowed bucket name and wrong bucket-policy ID;
- documented bucket lookup request shape;
- missing explicit name prefix restriction;
- missing Object Lock and incorrect default retention;
- explicit count mismatch and incomplete pair mismatch;
- hide markers, duplicate targets, malformed IDs/names, and unexpected GPG paths;
- missing apply approval;
- approved apply without a durable evidence destination;
- partial API failure and update-response/readback mismatch;
- malformed retention mode/timestamp tuples;
- partial-failure evidence, `SIGTERM` interruption evidence, and
  temporary-directory cleanup;
- preflight-reserved atomic owner-only evidence publication plus read-only,
  unsafe-parent, and symlink rejection;
- shared-lock contention;
- secret non-disclosure in stdout, stderr, and curl arguments;
- `.curlrc` isolation through a first-argument `-q` assertion on every request;
- `0700` temporary-directory and `0600` API-file modes;
- owner-only credential-file operation and permissive-mode rejection;
- non-executable dotenv parsing;
- complete apply success without `bypassGovernance`;
- adjacent pair ordering across multiple sets;
- already-sufficient Governance no-op verification.

Commands run before commit:

```text
bash -n scripts/lock-existing-b2-ciphertext.sh
node scripts/lock-existing-b2-ciphertext.test.cjs
npm run check:ops-security
git diff --check
gitleaks detect --no-banner --redact --pipe < <each changed file>
```

The focused suite passed 34/34 tests. The existing operational security suite
also passed 23/23 tests and its static contract check. All three changed files
passed individual Gitleaks pipe scans with no findings. A full repository-history
Gitleaks scan still reports 56 pre-existing findings; this task neither modifies
nor suppresses that historical baseline.

`shellcheck` was not installed in the local macOS environment, so it could not
be run. The script is nevertheless syntax-checked by Bash and exercised through
all mutation and failure branches listed above.

## Official API references

- [b2_authorize_account](https://www.backblaze.com/apidocs/b2-authorize-account)
- [b2_list_buckets](https://www.backblaze.com/apidocs/b2-list-buckets)
- [b2_list_file_versions](https://www.backblaze.com/apidocs/b2-list-file-versions)
- [b2_update_file_retention](https://www.backblaze.com/apidocs/b2-update-file-retention)

## Remaining operational gates

This commit deliberately does not perform the cutover. Before production apply:

1. the irreversible Object Lock/default-retention configuration must already be
   approved and verified;
2. a temporary bucket-only key with the exact five capabilities must be created
   and delivered out-of-band;
3. the live inventory count must be independently confirmed as 76 immediately
   before apply;
4. the user must provide action-time approval;
5. the generated evidence must be preserved before the temporary key is revoked.

If live inventory no longer matches 76, the tool will refuse mutation. Do not
change the expected count merely to make the gate pass; investigate the drift.
