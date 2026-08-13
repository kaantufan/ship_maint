# Production-like staging evidence gates

This runbook defines the external evidence contract required before a Neryth
release can be considered for human production approval. Passing this gate is
not production approval and does not authorize a deploy, DNS change, provider
publish, store submission, or production-data mutation.

## Safety boundary

Run rehearsals only on a disposable target whose environment and Compose
project are visibly staging-only. Use staging-specific database, Redis, object
storage, Sentry, Cloudflare and provider accounts. Production hostnames, zone
IDs, credentials, tenant identifiers and raw provider responses must never be
placed in the receipt.

Keep the receipt, detached signature, approval, image manifest and individual
gate evidence outside the repository in an owner-only `0700` directory. The
receipt and signature must be regular, non-symlink files owned by the verifier
user with exact mode `0600`. The verifier does not contact a host, provider or
Neryth service and does not alter the supplied evidence.

The production verifier trust root is a regular, non-symlink allowed-signers
file owned by root and not writable by group or other. Its active entries must
use only the principal `neryth-staging-gate` and Ed25519 public keys. A minimal
entry is:

```text
neryth-staging-gate ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA... staging-gate-owner
```

Install the reviewed file at `/etc/neryth/staging-gate/allowed_signers`. Protect
its parent directory from non-root writes. Key enrollment, rotation and removal
are separate root-authorized operations; this runbook does not perform them.

## Required rehearsal gates

Every gate is mandatory. `SKIPPED`, partial evidence, a dry run or an
unconfigured adapter is a failure.

| Receipt key | Minimum production-like evidence |
|---|---|
| `backupRestore` | Signed backup, isolated restore, integrity readback and removal of restored staging fixtures |
| `failedDeploy` | Deliberately failed exact-image deploy, automatic rollback and old image/SHA health readback |
| `forwardFix` | Failed migration recovery through the documented forward-only path, with migration and writer-state readback |
| `redisOutage` | Queue/cache outage, bounded failure behavior, recovery, queue drain and no lost or duplicated durable work |
| `providerOutage` | Staging-provider outage and recovery with no production account or raw provider response in evidence |
| `secretRotation` | Staging-only rotation, old credential rejection, new credential success and revoked fixture cleanup |
| `sentry` | Staging event delivery and release/environment correlation using hashed evidence only |
| `cloudflareWaf` | Staging-zone WAF challenge/block/allow readbacks without recording hostname, zone ID or response body |

For each gate, retain the detailed raw evidence in the protected external
evidence directory. Put only its lowercase SHA-256 digest in the receipt. An
evidence digest proves byte binding, not that the evidence is semantically
correct; the owner must review each artifact before signing.

Cleanup is part of the gate rather than a best-effort epilogue. Before signing,
prove all three receipt booleans are true: ephemeral resources are zero,
staging test data is removed, and provider fixtures are revoked. If cleanup is
uncertain, emit no PASS receipt and record `BLOCKED_EXTERNAL_INPUT` in the
operator log instead.

## Receipt contract

The receipt is UTF-8 JSON serialized on one line with exactly one trailing
newline. Fields and nested fields must appear in the order below. No additional
fields are allowed.

```json
{"schemaVersion":1,"scope":"neryth-production-like-staging","runId":"20260813T120000Z-example","target":{"environment":"staging","hostnameSha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","composeProject":"neryth-staging-example"},"sourceSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","imageManifestSha256":"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc","approvalSha256":"dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd","startedAt":"2026-08-13T12:00:00Z","completedAt":"2026-08-13T13:00:00Z","gates":{"backupRestore":{"status":"PASS","evidenceSha256":"1111111111111111111111111111111111111111111111111111111111111111"},"failedDeploy":{"status":"PASS","evidenceSha256":"2222222222222222222222222222222222222222222222222222222222222222"},"forwardFix":{"status":"PASS","evidenceSha256":"3333333333333333333333333333333333333333333333333333333333333333"},"redisOutage":{"status":"PASS","evidenceSha256":"4444444444444444444444444444444444444444444444444444444444444444"},"providerOutage":{"status":"PASS","evidenceSha256":"5555555555555555555555555555555555555555555555555555555555555555"},"secretRotation":{"status":"PASS","evidenceSha256":"6666666666666666666666666666666666666666666666666666666666666666"},"sentry":{"status":"PASS","evidenceSha256":"7777777777777777777777777777777777777777777777777777777777777777"},"cloudflareWaf":{"status":"PASS","evidenceSha256":"8888888888888888888888888888888888888888888888888888888888888888"}},"cleanup":{"ephemeralResourcesZero":true,"stagingTestDataRemoved":true,"providerFixturesRevoked":true},"overall":"PASS"}
```

Contract constraints:

- `sourceSha` is the full lowercase 40-hex candidate SHA.
- `hostnameSha256`, the manifest/approval hashes and every evidence hash are
  lowercase 64-hex SHA-256 digests.
- `runId` is a UTC compact timestamp, a hyphen and a safe run label.
- `composeProject` starts with `neryth-staging-` and cannot contain a production
  marker.
- Times are whole-second UTC. Completion cannot precede start, the run cannot
  exceed 12 hours, future skew is at most five minutes and completion must be
  no older than 24 hours when verified.
- Field names for URLs, credentials/tokens/secrets, DSNs/database strings,
  tenant/company/facility IDs, zone IDs and raw provider responses are rejected
  recursively. Store only the prescribed hashes and aggregate PASS values.

The verifier requires both `--approval` and `--image-manifest`. It reads their
exact external bytes and binds them to `approvalSha256` and
`imageManifestSha256`. Both inputs must be regular, non-symlink files owned by
the verifier user with exact mode `0600`; they remain outside the repository.
Missing inputs or hash drift fail before any success marker.

## Canonical signing

Set a restrictive umask and sign the receipt bytes, not a textual SHA-256
digest. The signature namespace is fixed:

```bash
umask 077
RECEIPT=/absolute/owner-only/staging/staging-gate.json
SIGNING_KEY=/absolute/owner-only/keys/staging-gate-ed25519

test -f "$RECEIPT" && test ! -L "$RECEIPT"
test "$(stat -f '%Lp' "$RECEIPT" 2>/dev/null || stat -c '%a' "$RECEIPT")" = 600
ssh-keygen -Y sign -f "$SIGNING_KEY" -n neryth-staging-gate \
  < "$RECEIPT" > "${RECEIPT}.sig"
chmod 600 "${RECEIPT}.sig"
```

Do not run `sha256sum "$RECEIPT" | ssh-keygen ...`; that signs the printable
hash string and is intentionally rejected when the verifier supplies the
receipt bytes to `ssh-keygen -Y verify`.

## Read-only verification

Run immediately before the separate owner approval decision:

```bash
SHA="$(git rev-parse HEAD)"
test -z "$(git status --porcelain --untracked-files=all)"

./scripts/verify-staging-gate-receipt.sh \
  --expected-sha "$SHA" \
  --receipt "$RECEIPT" \
  --signature "${RECEIPT}.sig" \
  --approval /absolute/owner-only/staging/APPROVAL.json \
  --image-manifest /absolute/owner-only/staging/images.json \
  --allowed-signers /etc/neryth/staging-gate/allowed_signers
```

The only success marker is:

```text
STAGING_GATE_RECEIPT_VALID sourceSha=<40hex> runId=<run-id> ageSeconds=<seconds>
```

The verifier reads the receipt, signature, approval, image manifest and trust
root with no-follow semantics and compares device, inode, owner, group, link
count, mode, size and timestamps before and after each read. The allowed-signers
trust root is always required to be root-owned and non-writable by group or
other; there is no test or environment override in the production CLI. It
verifies private copies of the already-read receipt signature and allowed-signers
bytes in an owner-only temporary directory, then deletes that directory. Any
readback drift, signature failure, schema deviation, stale or future time,
missing gate, incomplete cleanup or approval/manifest hash mismatch fails
closed.

Absence of the success marker leaves the release `APPROVAL_FORBIDDEN`. A valid
marker closes only this staging-evidence gate; it never upgrades the candidate
to production-ready by itself.
