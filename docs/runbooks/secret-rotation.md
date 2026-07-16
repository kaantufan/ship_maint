# Secret rotation and leak response runbook

Purpose: rotate Neryth credentials without exposing values, locking out operators, breaking rollback, or leaving the old credential usable. Production rotation is a protected mutation and requires the system owner's explicit approval.

## Inventory by dependency order

| Class | Typical consumers | Rotation pattern | Proof |
|---|---|---|---|
| Cloudflare/origin credentials | DNS, WAF, cache purge, Caddy DNS challenge | Create least-privilege replacement, validate zone/resource scope, deploy consumer, then revoke old | scoped API check; TLS/health; old token denied |
| Database owner/migration/app credentials | deploy one-off, backend, workers, backups | Create separate new role/password, grant minimum privileges, update one consumer class at a time, terminate old sessions after health | login/permission tests; migrations; app health; old login denied |
| Redis credentials | backend, queues, rate limits | Add replacement ACL user, migrate clients, verify queues/counters, disable old user | PING/queue smoke; old user denied |
| JWT/admin JWT/session encryption | API and active sessions | Version keys; accept old+new only for a bounded migration window; issue new only; revoke/expire old version | old token denied after window; new login/refresh/logout tests |
| Application envelope-encryption key | integration/webhook/TOTP ciphertext | Introduce key ID/keyring, encrypt new writes with new key, re-encrypt in bounded batches, verify decrypt counts, remove old only after backup and rollback window | zero legacy key IDs; sampled decrypt; old key removal test |
| OpenAI/SMTP/S3/Sentry/Turnstile/webhook providers | backend/workers | Create scoped replacement, canary consumer, revoke old, inspect provider audit/usage | functional smoke; provider audit; old key denied |
| GitHub/deploy/SSH | CI, release operator, server | Replace with least-privilege identity/key, validate exact repo/host scope, remove old authorized entry | CI/repo/SSH check; old identity denied |
| Backup encryption key | backup and restore operators | Dual-key restore window; create new backups with new key; complete isolated restore before retiring old | encrypted backup metadata; restore checksum; old-only path removed |

Keep the real inventory in the restricted secret manager, not this repository. Record only secret identifier, owner, systems, created/rotated/expiry timestamps, key version and status.

## Standard rotation sequence

1. Open a change/incident record; state reason, affected secret ID, owner, consumers, maintenance window, stop conditions and rollback owner.
2. Search configuration references and runtime consumers without printing values. Inventory cron jobs, workers, CI environments, provider integrations and disaster-recovery copies.
3. Create the replacement with minimum scope, short expiry where supported and a distinct version/key ID.
4. Validate the replacement directly against its intended resource. Never paste it into argv, source, chat, screenshots, test fixtures or logs.
5. Deploy consumers in dependency order with dual-read/single-new-write only when the protocol supports it. For database/Redis/provider credentials, canary one process before fleet rollout.
6. Verify application health, auth/tenant isolation, worker queues, provider operations and security telemetry.
7. Revoke or disable the old credential. Prove the old credential fails using a non-destructive call; do not leave it active as an undocumented rollback.
8. Inspect the provider/audit window for unexpected use and expand blast-radius review if found.
9. Remove the old value from secret stores, CI, host configuration, backups of configuration and operator machines according to retention policy.
10. Close only after owner sign-off, evidence timestamps and the next rotation/expiry date are recorded.

## Application encryption-key migration

The source now fails closed in production when the encryption key contract is invalid. Deployment therefore requires preparation, not “set a random value and pray”:

1. Inventory encrypted columns and current plaintext/legacy-format counts using aggregate-only queries.
2. Back up and validate the backup before changing rows.
3. Add a versioned keyring contract if legacy ciphertext must remain readable during migration.
4. Re-encrypt in small idempotent batches with transaction boundaries, retry markers and tenant scope.
5. Compare row counts and decrypt success without logging plaintext.
6. Stop on any mismatch; preserve the old key and rollback marker until an isolated restore/decrypt drill passes.
7. Remove old-key access only after zero legacy rows and the documented recovery window.

## If a secret reached Git, logs or an artifact

1. Treat it as compromised; revoke/rotate before cleanup.
2. Capture only provider identifier, file/path, commit or artifact ID, rule ID and scanner fingerprint. Never quote the secret.
3. Scan reachable Git history, working tree, CI artifacts, container layers, release bundles, log stores and backups with redaction enabled.
4. Add an exact scanner exception only for demonstrably synthetic fixtures. Broad directory/regex allowlists are forbidden.
5. Git history rewrite, force push and downstream clone cleanup require explicit repository-owner approval and a coordinated freeze.
6. Re-run scans after rotation/cleanup and verify the old credential is denied.

## Stop and rollback conditions

Stop rollout if health checks fail, worker backlog grows, tenant/auth negative tests fail, decrypt error count is non-zero, provider audit scope is wrong, or the replacement cannot be independently verified. Roll back the consumer configuration—not the revoked compromised credential—unless the incident commander explicitly accepts that risk.
