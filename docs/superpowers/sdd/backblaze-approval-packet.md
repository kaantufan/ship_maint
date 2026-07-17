# Backblaze Immutable Cutover Approval Packet

Status: Stage A bucket policy is active; credential rotation and per-version
retention cutover remain pending.

Provider contract references:

- Backblaze Object Lock documentation states that updated default retention does
  not affect existing files: https://www.backblaze.com/docs/cloud-storage-object-lock
- Existing file versions require `b2_update_file_retention`, authorized by
  `writeFileRetentions`: https://www.backblaze.com/apidocs/b2-update-file-retention

## Current verified state

- Bucket: `neryth-prod-backups` (`f052f4bffd95b6b991de0116`).
- Access: `allPrivate`; CORS rule count `0`.
- Default encryption: SSE-B2 / AES256.
- Object Lock: enabled with default Governance retention of 90 days.
- Lifecycle: exact `db/`, `uploads/`, and `manifests/` rules hide current
  versions after 90 days and delete hidden versions after 30 more days.
- Production rclone remote: `type=s3`, provider `Other`; immutable-policy verifier rejects it.
- Current credential is bucket-restricted but overprivileged. It includes file deletion, sharing, bucket writes, encryption writes, lifecycle writes, logging/notification/replication writes, and other capabilities outside backup runtime needs.
- Provider download cap remains 1 GB/day. A new encrypted pre-deploy pair was
  uploaded successfully, but restore verification is still pending.
- Native API version inventory after that pre-deploy backup: 126 upload
  versions, zero hide markers, and no next page.
- Current remote classes: 38 complete encrypted DB/uploads pairs in the strict
  namespaces, one exact encrypted legacy-root pair (`20260717_101949`), 24
  additional plaintext DB/uploads pairs, zero signed manifests, and zero
  manifest signatures.
- Current server-local inventory: 5 plaintext pairs, 2 encrypted pairs, 1 signed manifest/signature pair.
- Scheduled execution uses the reconciled user crontab (`0 3 * * * /home/kaan/neryth/scripts/backup.sh`), not a systemd timer.

## Stage A — provider hardening

Approval authorizes these exact external changes:

1. Enable Object Lock on the existing bucket. Backblaze documents this as irreversible for the bucket.
2. Set default Object Lock retention to Governance mode for 90 days.
   Default retention is not retroactive; existing encrypted versions remain
   mutable until they receive an explicit per-file retention update.
3. Install exactly three prefix lifecycle rules for `db/`, `uploads/`, and `manifests/`: hide current versions after 90 days, then delete hidden versions after 30 additional days.
4. Create a bucket-scoped runtime key with only:
   `listBuckets,listFiles,readFiles,writeFiles,readBucketRetentions,readBucketEncryption`.
5. Create a temporary bucket-scoped retention-migration key with only:
   `listBuckets,listFiles,readFileRetentions,writeFileRetentions,readBucketRetentions`.
6. Apply 90-day Governance retention to every exact current version ID for all
   78 `.gpg` objects and read every setting back: 76 pre-existing strict-path
   objects plus the exact legacy-root pair `20260717_101949`. The cutover must
   invoke the explicit `--legacy-root-set 20260717_101949` gate; all other
   ciphertext outside strict paths remains fail-closed. Plaintext versions are
   deliberately excluded so the later approved cleanup remains possible.
7. Revoke the temporary retention-migration key immediately after complete
   per-version evidence is recorded.
8. Configure production rclone as native `type=b2` with explicit `hard_delete=false`.
9. Clear or raise the provider download cap only as needed to run the bounded migration and restore verification; do not remove spend alerts unrelated to this transfer.

Stage A does **not** authorize plaintext deletion or old-key revocation. The new key must first pass policy attestation, signed encrypted backup, remote integrity, and controlled-host restore checks.

## Stage B — destructive cleanup

Stage B may run only after all 38 strict-path retained set IDs have complete
encrypted pairs and exact signed manifests, the legacy-root set is separately
bound to signed provenance, every one of the 24 plaintext set IDs is
byte/hash-equivalent to its controlled-host-decrypted ciphertext pair after
`pg_restore --list` and uploads-archive validation, at least one GPG-only
historical set also passes a controlled-host restore check, and new-key
backup/restore is green.

Approval authorizes:

1. Delete the 24 plaintext DB objects and 24 plaintext uploads objects.
2. Verify and remove any hidden plaintext versions consistent with Object Lock/retention rules; do not bypass Governance retention.
3. Revoke the old broad application key after production and restore smoke tests succeed with the new key.

The destructive command must stop on any inventory mismatch, unsigned set, restore failure, unexpected hidden version, or policy-attestation failure.

## Rollback boundary

- Native rclone configuration and the new runtime credential can be rolled back before old-key revocation.
- Lifecycle rules can be changed prospectively, but versions already expired/deleted by lifecycle cannot be recovered.
- Object Lock cannot be disabled on this bucket.
- Default bucket retention protected the later legacy-root pre-deploy pair;
  the 76 earlier ciphertext versions are immutable only after the explicit
  per-version update succeeds.
- Governance-retained objects cannot be deleted before expiry without a separately privileged bypass capability; the runtime key intentionally does not have it.
