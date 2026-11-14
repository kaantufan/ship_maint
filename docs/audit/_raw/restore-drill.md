# Restore drill — 2026-11-14

Run by the lead auditor on the owner's Mac, into an isolated local PostgreSQL container
(`pgvector/pgvector:0.8.1-pg16`, loopback only). Production was not touched; the only
production-side action was the routine encrypted pull performed by the existing launchd job.

## What was tested

| Step | Result |
|---|---|
| Off-site set used | `scheduled_20261114_003013` (nightly backup of 2026-11-14 00:30 UTC, release `7c7cff49`), pulled to the owner Mac by `com.neryth.owner-backup-pull` at 12:26 local time — the first successful pull since 2026-11-08. |
| Manifest signature (`backup_*.manifest.json.asc`) | **Valid** (`GOODSIG` + `VALIDSIG`) against the key in the recovery keyring. |
| Ciphertext integrity | SHA-256 of `db_*.dump.gpg` **matches** the manifest. |
| Decrypt database dump with the recovery key | **OK** — 4.05 MB ciphertext → 4.74 MB custom-format dump. No passphrase prompt. |
| `pg_restore --exit-on-error` into an empty database | **OK** — exit 0, about 2 s. |
| Restored content | 111 tables; 56 companies, 74 users, 28 work orders, 101 migration rows; extensions `btree_gist`, `pgcrypto`, `vector` — identical to a live read-only dump taken the same day. |
| Decrypt uploads archive | **OK** — 25 entries. |

Conclusion: **the newest off-site database backup is restorable.** This is the first restore evidence for this system (none exists in the repo or on the host).

## What the drill also showed

| ID | Severity | Finding | Status |
|---|---|---|---|
| DRILL-01 | High (same root cause as LIVE-01) | The off-site folder holds sets for Oct 4, Oct 5, Nov 6, Nov 7, Nov 8 and Nov 14 only. Off-site copies were missing for **about a month (Oct 6 → Nov 5)** and again Nov 9 → 13. Every gap coincides with the owner's IP leaving the UFW SSH allowlist. | IDENTIFIED — durable fix REQUIRES APPROVAL |
| DRILL-02 | Medium | After the pull succeeded, the job's own validation step still failed: `OWNER_MAC_RECOVERY_REFUSED: ENOENT … gnupg/S.gpg-agent` (the pinned recovery toolchain expects a running agent socket). The set therefore has no `.owner-mac-validation` marker and the host will keep reporting the off-site copy as unacknowledged. | IDENTIFIED — needs a fix in the owner-Mac recovery tooling |
| DRILL-03 | Medium — needs verification | Production runs with `STORAGE_PROVIDER=s3`. The `uploads_*.tar.gz.gpg` archive has been a constant ~112 KB for weeks, i.e. it covers only the legacy local volume. Documents, manuals and photos uploaded since the switch live in the object-storage bucket, **outside this backup set**. Whether the bucket has versioning / object lock / a second copy could not be checked (no access to the storage account). | BLOCKED — ACCESS REQUIRED |
| DRILL-04 | Low | The recovery private key decrypts without a passphrase. That is what makes unattended verification possible, but anyone with access to the Mac user account can decrypt every backup. Disk encryption (FileVault) is then the only protection — confirm it is on. | RECOMMENDATION ONLY |
| DRILL-05 | Low | The repo's `scripts/restore-offsite.sh` only supports the Backblaze path (`B2_BUCKET` required) while production uses the owner-Mac path; the procedure actually needed today (decrypt on the Mac, restore) is not scripted or documented as a runbook. | IDENTIFIED |

## Not covered

- Point-in-time recovery (WAL replay) — PITR data exists only on the production host.
- Restoring onto a fresh production host end to end (application start against the restored DB).
- Object-storage content.
