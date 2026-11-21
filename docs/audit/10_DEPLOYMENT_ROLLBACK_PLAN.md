# 10 — Deployment and rollback plan (audit branch to production)

> **NOT DEPLOYED.** Production is unchanged and runs commit `7c7cff49` (`7c7cff491b6fa319dab9077076f2dfd04accb27d`), verified on the host on 2026-11-14 (release marker, git HEAD and the frontend image label agree).
> This plan is to be executed **only after explicit owner approval**. Nothing in it has been rehearsed on a staging environment: none exists (ARCH-11).

| | |
|---|---|
| Release candidate | `audit/full-system-audit-20261114` @ `8bd9ec41`, 7 commits on top of `53d6ee9f` (tip of `codex/security-phase0-20261028`). `7c7cff49` is an ancestor of the candidate (`git merge-base --is-ancestor` confirmed), so the deploy script's ancestry guard accepts it. |
| Difference to production | `7c7cff49..53d6ee9f`: `mobile/` only, one backend smoke test, one mobile e2e JSON (no web or API runtime change). `53d6ee9f..8bd9ec41`: the audit fixes (see `08_IMPLEMENTATION_LOG.md`). One database migration: `20261114120000_work_order_child_indexes`. No change to `docker-compose.prod.yml`, `Caddyfile`, `Dockerfile.*`, `.env` variables, or `scripts/deploy.sh`. |
| Deploy tool | `scripts/deploy.sh` (2,956 lines), run on the host by the deploy user. Everything in section 2 is read from that script. `DEPLOYMENT_CHECKLIST.md` (V6 / Ollama era) and `docs/DEPLOYMENT.md` (cron at 03:00, old host) are stale and are **not** used. |
| Approval gate | `deploy.sh` runs its external approval, evidence and image-manifest verification only when the branch is literally `codex/Neryth_prod_12Aug` (`RELEASE_APPROVAL_BRANCH`). No such branch exists, so for `codex/security-phase0-20261028` that gate is skipped (ARCH-12). The owner's sign-off on this plan is therefore the only release control. |
| Companion documents | `08_IMPLEMENTATION_LOG.md` (what changed, contract changes), `09_TEST_RESULTS.md` (what was and was not tested), `11_REMAINING_BACKLOG.md`, `INFRASTRUCTURE.md` section 12 (host facts). |

---

## 1. Preconditions and gates

Every gate must be green or explicitly accepted by the owner in writing before the deploy command is typed. Section 6 summarises them as a go/no-go table.

### 1.1 Source and CI

1. **Audit PR CI green.** The audit PR targets `codex/security-phase0-20261028`. `ci.yml` was changed in `6d3c15ea` to run on every PR and to execute four opt-in Postgres suites; this is the first time CI runs on this line with those steps (DEP-02 stays IMPLEMENTED — AWAITING VERIFICATION until then). A red step is a no-go until explained; do not assume a CI failure is "environmental" (all local runs used Node 24, CI uses Node 22.13.0).
2. **Deploy exactly the tested tree.** `deploy.sh` requires the checked-out branch to equal `--branch`, runs `git fetch --prune origin <branch>`, requires `origin/<branch>` to equal `--expected-sha`, requires the running release to be an ancestor, and merges `--ff-only`. After the PR is merged into `codex/security-phase0-20261028`, `--expected-sha` is the full 40-character tip of that branch. Merge only when the PR is up to date with its base, so the tree CI tested is the tree that is deployed. A push to the release branch does not trigger CI (push triggers are `main` and `develop`).
3. **Governance check `check:no-new-any` fails on this branch.** `node scripts/check-no-new-explicit-any.cjs --base 53d6ee9f` reports 47 new explicit `any` occurrences (13 in production source, 34 in test files; `09_TEST_RESULTS.md`). The script is not run by `ci.yml`, so CI will not catch it, but it is a repository rule. Either type the occurrences before merging, or the owner accepts the exception in writing.
4. **Owner review of behaviour and contract changes.** The 15 rows in `08_IMPLEMENTATION_LOG.md` ("Behaviour and contract changes a deployer or integrator must know") are accepted: shared-host lockout, API-key storage format, 600 kB JSON limit, webhook signing over raw bytes, webhook idempotency response, CSRF exemption, Socket.IO origin policy, SUPER_ADMIN-only deletion of approved records, account-state codes after a correct password, seed refusal, report locale default, Kanban requests, single-language landing pages, amber colour.

### 1.2 DB-NEW-01 — migration-history drift on the production copy

On a copy of the production database, `prisma migrate status` does not report a clean history: 25 pre-baseline rows exist in `_prisma_migrations` with no directory in the repository (101 rows, 98 finished, 3 rolled back; last = `20261003202000_mobile_attachment_pending_scan_rescan`), and `prisma migrate diff` proposes dropping hand-written foreign keys and rebuilding the `DataSource` and `Sector` enums. `migrate deploy` still applied the new migration in about 0.45 s. The deploy script classifies its quiescence migrations by exact name and checksum, so extra old rows should not change the path taken, but this was only observed on a copy, never through `deploy.sh`. Understand it before the deploy by running these **read-only** commands on the host (deploy user, from the checkout; no `docker compose config`, no `docker inspect` without `--format`):

```bash
cd ~/neryth
export $(grep -E '^(POSTGRES_USER|POSTGRES_DB)=' .env | xargs)      # names only, no secrets printed
PSQL() { docker compose -f docker-compose.prod.yml exec -T db psql -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" -At "$@"; }

# 1. history shape: total rows, finished rows, rolled-back rows, newest finished migration
PSQL -c "select count(*), count(*) filter (where finished_at is not null and rolled_back_at is null), count(*) filter (where rolled_back_at is not null) from _prisma_migrations;"
PSQL -c "select migration_name from _prisma_migrations where finished_at is not null and rolled_back_at is null order by finished_at desc limit 1;"

# 2. migrations in the database that have no directory in the repository (expect the pre-baseline names from DB-NEW-01; anything else is new drift)
comm -23 <(PSQL -c "select distinct migration_name from _prisma_migrations order by 1;" | sort -u) \
         <(ls backend/prisma/migrations | grep -v '^migration_lock.toml$' | sort -u)

# 3. migrations in the repository that the database has not applied (expect exactly 20261114120000_work_order_child_indexes after the merge)
comm -13 <(PSQL -c "select distinct migration_name from _prisma_migrations where finished_at is not null and rolled_back_at is null;" | sort -u) \
         <(ls backend/prisma/migrations | grep -v '^migration_lock.toml$' | sort -u)

# 4. the exact names the deploy script classifies, with their state (each must appear once, finished, not rolled back)
PSQL -c "select migration_name, finished_at is not null as finished, rolled_back_at is not null as rolled_back from _prisma_migrations where migration_name in ('20260719120000_email_submission_quarantine','20260719123000_email_submission_quarantine_hardening','20260824160000_manual_evaluation_approval','20260827010000_mobile_attachment_evidence_manifest','20260827020000_mobile_sync_append_only_recovery','20260827030000_mobile_work_order_review_receipts','20261003202000_mobile_attachment_pending_scan_rescan') order by started_at;"
```

Go criteria: (2) matches the DB-NEW-01 list and nothing else; (3) lists only the new index migration; (4) shows all seven names, once each, finished. Do **not** run `prisma migrate dev`, `db push`, or `migrate resolve` to "clean up" the history. If this is not understood, the deploy is a no-go.

### 1.3 Backup, monitor and the deploy's own backup gate

The deploy takes its own pre-deploy backup, and in `BACKUP_OFFSITE_MODE=owner-mac-pull` the script then waits up to 15 minutes (180 checks, 5 s apart) for the owner's Mac to pull the set and write the signed acknowledgement; if the acknowledgement does not arrive the script fails before touching code or containers. `--skip-backup` is not a bypass: it requires a predeploy marker no older than 30 minutes for the running SHA that is already committed off-site with the same signed acknowledgement. At audit time this gate cannot pass:

- LIVE-01 / DRILL-01: off-site pulls failed from 2026-11-08 22:25 until 2026-11-14 12:26 because SSH is allowlisted by source IP and the owner's IP is dynamic. The 2026-11-14 pull succeeded after the IP was re-allowed; it will break again at the next IP change.
- DRILL-02: after that successful pull the owner-Mac validation step still failed (`OWNER_MAC_RECOVERY_REFUSED: ENOENT … gnupg/S.gpg-agent`), so the set has no `.owner-mac-validation` marker and the host keeps reporting the off-site copy as unacknowledged.
- `monitor.sh` (run by the deploy's health check) includes `check_owner_mac_backup_freshness`; a stale or unacknowledged off-site marker makes it exit 1. The `neryth-monitor` unit has failed since 2026-11-09 for this reason. A deploy with this still failing would fail its health check and roll back.

Required before the deploy, all read-only on the host unless noted:

```bash
jq '{offsite_provider, offsite_committed, completed_epoch, kind, set_id}' ~/.local/state/neryth/last-backup.json
ls -l ~/.local/state/neryth/last-offsite-backup.json
systemctl show neryth-monitor.service -p Result -p ExecMainStatus -p ExecMainExitTimestamp   # want Result=success
tail -n 30 logs/monitor.log
for t in neryth-monitor neryth-wal-archive neryth-backup neryth-pitr-local neryth-pitr-base; do systemctl is-enabled $t.timer; systemctl is-active $t.timer; done
df -h / ; docker system df
```

- The off-site marker is fresh (inside `BACKUP_MAX_AGE_SECONDS`, set to 25,200 s in the pilot runbook) and carries the signed owner-Mac acknowledgement. This requires the DRILL-02 repair on the owner Mac, or a manually verified pull (signature, SHA-256, decrypt, `pg_restore --list`) that the owner accepts as a substitute for the gate. The script itself accepts no substitute.
- `neryth-monitor` last result is success. The two other failed units (`neryth-wal-archive`, `neryth-pitr-base`, exit 78, LIVE-11) are known and are not deploy regressions, but all five **timers** must be enabled and active: with `NERYTH_SCHEDULE_OWNER=systemd`, `reconcile_cron` aborts the deploy (after the backup and the fast-forward, before any container change) if any of the five is not.
- At least `DEPLOY_MIN_FREE_GB` (default 20) free after build-cache pruning. At audit time 17 of 193 GB were used.

### 1.4 Host reboot (LIVE-12) — owner decision

A reboot is pending for a kernel and `libc6` security update (27 days uptime, 40 upgradable packages, automatic reboot disabled). Recommended: reboot **before** the deploy in its own window, so that the deploy changes only the application. The owner decides; a reboot is downtime.

After the reboot and before the deploy: `docker compose -f docker-compose.prod.yml ps -a` (all six services up, `restart=always`), `systemctl is-active neryth-docker-firewall.service` and `sudo iptables -S NERYTH-INGRESS` (the ingress chain must be back), `sudo ufw status verbose`, `curl -sf https://app.<APP_DOMAIN>/api/health`, and the timers from 1.3. If the previous kernel entry must be used, boot it from the provider console; the old kernel's presence on disk was not checked.

### 1.5 Data conditions that change what a rollback means

- **Legacy API keys.** New keys are stored as sha256 and old bcrypt rows keep working. The lead's count on the production copy was **0 rows** in `api_keys` at audit time; re-check immediately before deploying:
  `PSQL -c "select count(*) filter (where \"keyHash\" like '\$2%'), count(*) from api_keys;"` (legacy rows, all rows). A non-zero first number means those keys keep their weak hash until rotated (`POST /api/api-keys/:id/rotate`); they still work.
- **Integration senders.** The signing contract for `POST /integrations/webhook/receive` changes (HMAC over the exact bytes sent). Per the owner there are no active customers, so no sender should depend on the old behaviour. Confirm: `PSQL -c "select count(*) from external_integrations;"` and ask the owner whether any of those rows belongs to a live sender.
- **Stored `documentUrl` values (optional).** Values that the new validator would reject on the next edit: `PSQL -c "select count(*) from certificates where \"documentUrl\" is not null and \"documentUrl\" !~* '^(https?://|uploads/)';"`. The frontend renders non-http(s) values as plain text, so a non-zero count is not a security exposure; it is a cleanup item.

### 1.6 Pre-deploy baselines to record (for comparison afterwards)

Record the output of: section 1.2 commands (1) and (4); `docker compose -f docker-compose.prod.yml ps -a --format 'table {{.Service}}\t{{.State}}\t{{.Health}}\t{{.Image}}'`; `cat ~/.local/state/neryth/deployed-sha`; `docker image ls --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.CreatedSince}}' 'neryth-rollback-*'` (the current rollback set, which the deploy will replace); `PSQL -c "select count(*) from work_orders where type='PLANNED' and \"deletedAt\" is null;"`; `PSQL -c "select count(*) from work_order_audit;"` (table name is `work_order_audit`, model `WorkOrderAudit`); and, because production uses `STORAGE_PROVIDER=s3` while INT-17 says the CSP has no bucket host (not verified), open one existing document and one photo in a browser **now** and note whether they load. If they do not load today, that is a pre-existing defect, not a regression of this deploy.

---

## 2. Deploy procedure, as `scripts/deploy.sh` implements it

Command, run on the host as the deploy user, from a clean checkout of the release branch, with no `COMPOSE_*` or `DOCKER_*` variables exported (the script refuses inherited routing variables):

```bash
cd ~/neryth
git status --porcelain        # must be empty (a dirty compose file from an earlier rollback blocks the deploy)
./scripts/deploy.sh --expected-sha <full 40-hex SHA of origin/codex/security-phase0-20261028> --branch codex/security-phase0-20261028
```

Flags in the script: `--expected-sha` (required, full SHA), `--branch`, `--skip-backup`, `--reapply-env`, `--resume-forward`, `--bootstrap-empty-host`, `--approval`, `--evidence`, `--image-manifest`. For this deploy only `--expected-sha` and `--branch` are used. `--reapply-env` (recreate backend, worker and frontend of the already-deployed SHA with the current `.env`, no build, no migration) and `--resume-forward` (after a failure past a quiescence-migration boundary) are not part of this plan.

| # | Step | What the script does | Downtime | Failure behaviour |
|---|---|---|---|---|
| 0 | Pre-flight, no mutation | Refuses inherited Docker/Compose variables. `.env` must exist, not be a symlink, be owned by the deploy user, mode `0600`, and parse with the strict loader; its sha256 is re-checked later (a change aborts). Requires a full 40-hex SHA, a named branch (no detached HEAD), `--branch` equal to the checked-out branch, a clean working tree, `flock` on `/tmp/neryth-deploy.lock`, an owner-only state directory, a valid `deployed-sha` marker that agrees with `release-image-digests.json`, no pending forward-recovery manifest, the local-storage migration receipt, the WAL-archive compose contract and the PG16 WAL-archive runtime. If the marker already equals the expected SHA it only finalises state and exits. | none | exits before any change |
| 1 | Pre-deploy backup | `BACKUP_KIND=predeploy BACKUP_SOURCE_RELEASE_SHA=<running SHA> scripts/backup.sh`. In `owner-mac-pull` mode then waits up to 15 min for the owner Mac to pull and acknowledge the exact set (`scripts/pull-encrypted-backup.sh` on the Mac). `--skip-backup` instead requires a committed off-site predeploy marker for the running SHA, no older than 30 min. | none (online `pg_dump`) | exits; the local set exists but is unacknowledged |
| 2 | Source | `git fetch --prune origin <branch>`; `origin/<branch>` must equal `--expected-sha`; running release must be an ancestor; `git merge --ff-only`; the checkout must then equal the expected SHA. Loads the exact checksums of the email, manual-approval and mobile quiescence migrations from the new tree. | none | exits; checkout may already be at the new SHA while containers and marker are still old |
| 3 | Schedule owner | `reconcile_cron`: with `NERYTH_SCHEDULE_OWNER=systemd`, all five `neryth-*` timers must be enabled and active and legacy cron entries are retired; otherwise abort. Mixed ownership is refused. | none | exits |
| 4 | Snapshot and rollback tags | Records container ids, image ids, config hashes and image refs of backend, worker and frontend; tags the three running images `neryth-rollback-backend:<sha12>`, `neryth-rollback-worker:<sha12>`, `neryth-rollback-frontend:<sha12>` where `<sha12>` is the first 12 characters of the **running** SHA (`7c7cff491b6f`); verifies each tag resolves to the snapshotted image id. | none | exits |
| 5 | Build | `docker builder prune --all --force`, requires at least `DEPLOY_MIN_FREE_GB` (default 20) free, then `docker compose build --no-cache`. Images are built on the production host (no registry). | none for users; high CPU, memory and disk load on the single host (16 GB RAM, no swap) | exits; old containers untouched |
| 6 | Data tier | `docker compose up -d db redis`; waits for `pg_isready` up to 12 x 5 s; re-validates the WAL-archive runtime. | none | exits |
| 7 | Classify quiescence migrations | Reads `_prisma_migrations` through the owner connection and classifies the email-quarantine, manual-approval and the four mobile migrations by exact name and checksum. All are already applied in production, so none is pending: the script takes the normal path ("zero-downtime migration/app replacement path and normal image rollback"). It does not stop the old writers, does not enter maintenance mode and writes no forward-recovery manifest. A malformed, duplicated, out-of-order or checksum-invalid history aborts here. | none | exits |
| 8 | Migrate | `DIRECT_URL=<owner URL> docker compose run --rm --no-deps -e DIRECT_URL backend npx prisma migrate deploy`. Applies `20261114120000_work_order_child_indexes`: three `CREATE INDEX IF NOT EXISTS` (`work_order_checklists`, `documents`, `stock_movements`), one transaction, plain (non-concurrent) builds taking a SHARE lock on tables holding dozens of rows (24, 6 and 12 at rehearsal). 0.45 s for the whole command on the production copy. | writes to those three tables blocked for milliseconds | A failed statement rolls the migration back; Prisma records a failed migration row, and `migrate deploy` then refuses until it is resolved by the book (owner decision, do not improvise). Old containers are still running at this point. |
| 9 | Grants | `provision_app_database_roles`: reapplies the least-privilege application-role grants after the migration. | none | exits |
| 10 | Start | `docker compose up -d --remove-orphans`: recreates only services whose image or configuration changed (backend, worker, frontend). No blue/green; the API and Caddy are unavailable while they restart. From here a failure triggers the automatic image rollback (section 3). | **brief outage of API, web and landing; not measured in this audit** | automatic image rollback |
| 11 | Edge | `purge_cloudflare_service_worker_cache`: Cloudflare purge of the known service-worker and landing URLs; fail-closed by default (`CLOUDFLARE_PURGE_REQUIRED`), needs `DNS_API_TOKEN` with purge scope. | none | rollback, because the purge runs before the commit |
| 12 | Health | `wait_for_health "Application" 12 true true true <sha> <image ids>`: `monitor.sh` up to 12 times, 5 s apart, within a total of 180 s (`DEPLOY_HEALTH_TOTAL_TIMEOUT_SECONDS`), each run capped at 120 s. `monitor.sh` checks containers and ClamAV, release identity (SHA label and exact image ids of backend, worker and frontend), API, frontend, landing, service-worker cache policy, disk, memory, TLS validity, queue lag, ClamAV signature age, SendGrid monitor freshness, owner-Mac off-site backup freshness and acknowledgement, and the Sentry probe. Local PITR rotation is skipped during the transition. | none | automatic image rollback |
| 13 | Image identity | `verify_new_runtime_images`: running container image ids must equal the built ids. | none | automatic image rollback |
| 14 | Commit | Prunes build cache and all older `neryth-rollback-*` tags (**exactly one rollback set is kept**), writes `release-image-digests.json` and the `deployed-sha` marker (`DEPLOY_COMMITTED=true`), then runs the bounded monitor once more (120 s). | none | **After the marker is written there is no automatic runtime rollback**: a failing final monitor prints an error and the script exits non-zero, the new release stays. |

**What the script verifies:** release identity (git SHA, image labels, image ids), container health, API, frontend, landing, service-worker policy, TLS, queues, ClamAV freshness, backup freshness. **What it does not verify:** any application behaviour (no login, no work-order flow, no webhook, no socket, no landing content). Section 4 covers that.

---

## 3. Rollback

### 3.1 What `deploy.sh` does by itself

`deployment_failed` (the ERR, INT, TERM and HUP trap) acts according to how far the deploy got:

| Failure point | Result |
|---|---|
| Before step 4 (pre-flight, backup, fetch, schedule owner) | Nothing was replaced. The script prints the failure and restores the previous release-image manifest. The checkout may be at the new SHA while the marker and containers are old. |
| Steps 5 to 9 (build, data tier, classification, migration, grants) | Containers are untouched (`APP_REPLACEMENT_ATTEMPTED` is still false). The migration is one transaction. |
| Steps 10 to 13 (after the in-place recreate, before the commit marker) | **Image-only rollback.** The script restores the running release's tracked `docker-compose.prod.yml` from git (`restore_release_compose_file`), writes an owner-only rollback override under the state directory pointing backend, worker and frontend at the `neryth-rollback-*:<sha12>` tags, runs `docker compose -f docker-compose.prod.yml -f <override> up -d --no-build --force-recreate backend worker frontend` with `WORKER_READINESS_REQUIRED=false`, checks that the running image ids equal the snapshotted ids, and waits for health with the service-worker, landing and release-identity checks off. The checkout can be left with a dirty compose file (it is unchanged by this release, so normally it is not); the next deploy refuses a dirty tree until `git checkout -- docker-compose.prod.yml`. |
| After step 14 (marker written) | `Deployment was already committed before interruption; runtime rollback is skipped.` |

**Database changes are never rolled back automatically.** The "fail-forward after the migration boundary" mode (`MIGRATION_STARTED`: old writers stay stopped, a forward-recovery manifest is kept, only `--resume-forward --expected-sha <SHA>` is allowed) applies only when an email-quarantine, manual-approval or mobile migration is pending. None is pending in production, so for this release a failure after step 8 takes the normal image-only rollback above.

Only **one** previous image set is kept. A second consecutive failed deploy has no image to return to.

### 3.2 After the commit marker (manual, owner decision)

`deploy.sh` has no rollback flag, and it refuses to "deploy" the previous SHA (the running release must be an ancestor of the expected SHA). After the marker is written the supported path is **fail-forward**: fix the problem, merge, and deploy a new SHA with the same script. If the owner decides to return to the previous images anyway, the script's own rollback command (above) can be repeated by hand with the retained `neryth-rollback-*:7c7cff491b6f` tags and an override file of the same shape, but this is **not scripted for a committed release and was not tested**: the `deployed-sha` marker and `release-image-digests.json` would then describe the new release while the old images run, `monitor.sh` release-identity checks would fail, and the next `deploy.sh` run would believe the new SHA is live. Do it only with a rehearsed procedure for resetting that state.

### 3.3 Why an image rollback is safe for this release

- **The index migration is backward compatible.** Old code runs unchanged with three extra indexes; nothing drops or alters a column. Optional cleanup after a rollback (not required):

  ```sql
  DROP INDEX IF EXISTS "work_order_checklists_workOrderId_sortOrder_idx";
  DROP INDEX IF EXISTS "documents_companyId_workOrderId_idx";
  DROP INDEX IF EXISTS "stock_movements_companyId_workOrderId_createdAt_idx";
  ```

  (`_prisma_migrations` would still list the migration as applied; a later deploy of the new code would find the migration applied and the indexes absent. Leave the indexes in place unless there is a reason.)
- **Data written by the new code that the old code tolerates:**
  - `work_order_audit` rows (new writer): the table exists in the old schema; the old code never reads or writes it. Ignored.
  - `login_attempts` rows with `email` starting `shared:` and `companyId` NULL: the old code locks by real email and company, so these rows never match. Ignored (pruned after the normal retention).
  - Work orders created by the new generator or webhook (including `EXT-<signature>` external ids): ordinary rows.
  - `documentUrl` values `uploads/<name>`: unchanged format.
- **Data that the old code does NOT tolerate: API-key hashes.** A key created or rotated after the deploy is stored as a 64-character sha256. The old code only runs `bcrypt.compare`, which is false for such a value, so **keys created after the deploy stop working after a rollback** (`401 API_KEY_INVALID`). Keys that were bcrypt before the deploy keep working in both versions. If a rollback is needed after any key was created, the owner must tell those key holders; there is no automatic conversion back. Revoke any key created for the post-deploy test.
- **Behaviour the old code restores:** the daily duplicate planned work orders (FUN-02), the shared-host login without lockout, the 10 MB pre-auth JSON limit, the Socket.IO `*` origin, `Cache-Control: public` QR images, the compliance headline bug, the Kanban from the first 20 rows. A rollback re-opens every fixed finding.

### 3.4 Last resort: restore from backup

Only for data loss or corruption that a code rollback cannot repair. It loses every write made after the backup (the pre-deploy set is minutes old; the nightly set up to a day). The procedure **proven on 2026-11-14** (`_raw/restore-drill.md`, isolated local PostgreSQL, production untouched), on the owner Mac:

1. Take the newest acknowledged off-site set (the drill used the nightly set `scheduled_20261114_003013`). Verify the manifest signature (`backup_*.manifest.json.asc`, expect `GOODSIG` and `VALIDSIG` against the recovery keyring).
2. Verify the SHA-256 of `db_*.dump.gpg` against the manifest.
3. Decrypt the dump with the recovery key (4.05 MB ciphertext to a 4.74 MB custom-format dump; no passphrase prompt).
4. `pg_restore --exit-on-error` into an **empty** database (exit 0, about 2 s).
5. Check content: 111 tables; 56 companies, 74 users, 28 work orders, 101 migration rows; extensions `btree_gist`, `pgcrypto`, `vector`.
6. Decrypt the uploads archive (25 entries).

**Not proven:** restoring onto a production host and starting the application against the restored database; recovery of object-storage content (production uses `STORAGE_PROVIDER=s3`; the uploads archive covers only the legacy local volume, DRILL-03); point-in-time recovery (WAL data exists only on the same VPS). The repository's `scripts/restore.sh` handles plaintext sets only (interactive, `pg_restore --clean --if-exists` into the live database, no pre-restore snapshot) and `scripts/restore-offsite.sh` supports only the Backblaze path, so no script covers the owner-Mac restore on the host (DRILL-05). The documented transfer path for owner-Mac sets is `scripts/server-switch-db-transfer.sh` with the owner-Mac toolchain (`docs/runbooks/server-switch-runbook.md`); it was not exercised. Do not run `restore.sh` on production without a pre-restore dump of the current state.

---

## 4. Post-deploy verification

Use test accounts (the owner states that all 56 companies and 74 users are test accounts). Record each result. A failure in rows 1 to 9 is a candidate for rollback; the owner decides.

| # | Check | How | Pass |
|---|---|---|---|
| 1 | Health endpoints | `curl -sf https://app.<APP_DOMAIN>/api/health` and, on the host, `docker compose -f docker-compose.prod.yml exec -T backend wget -qO- http://localhost:3001/api/health/ready` and `.../live` | `{"status":"ok"}`, `{"status":"ready"}`, `alive`; all six services healthy in `docker compose ps` |
| 2 | Shared-host login | On the shared app host: **one** deliberate wrong password for a test user, then the correct password. Do not repeat the wrong attempt (5 failures per 15 min locks the identity). | Wrong password: generic invalid-credentials message. Correct password: normal login. `PSQL -c "select success, \"companyId\" is null from login_attempts where email like 'shared:%' order by \"createdAt\" desc limit 3;"` shows a failed `shared:` row (AUTHN-01). |
| 3 | Work-order history | Create a work order, assign, start and complete it in a test tenant. | `PSQL -c "select action, \"oldValue\", \"newValue\" from work_order_audit where \"workOrderId\" = '<id>' order by \"createdAt\";"` returns STATUS_CHANGE and ASSIGNMENT rows (DB-01). |
| 4 | Kanban | Open the work-order board in the web app. | Five columns including Draft; headers show true totals; "Showing N of M" only above 100 (FUN-07). |
| 5 | Compliance percentage | Open the Compliance page of a tenant with frameworks. | Percentage consistent with `compliantChecks / totalChecks` (not 0 or 1) (FUN-06). |
| 6 | Certificate with a file | Create a certificate and attach a file; open its detail page. | Creation succeeds (the `uploads/<name>` reference is accepted); the detail shows the reference as text. Note whether the file itself is retrievable: this answers FUN-NEW-01. |
| 7 | QR labels, facility scope | As a MANAGER or TECHNICIAN assigned to one facility: request QR labels for an assigned facility and for an unassigned facility of the same tenant. Inspect response headers of a QR image. | Assigned: 200. Unassigned: 403 or 404 (TEN-NEW-01). Image response `Cache-Control: private, no-store`. |
| 8 | Landing pages | Load `https://<APP_DOMAIN>/en/` and `/tr/` and one inner page of each, with the browser console open. | Page renders in one language only; exactly one `application/ld+json` block; no console CSP violations; `x-default` and `canonical` as in `08`; sitemap has `lastmod` and alternates. |
| 9 | Socket.IO | Web: log in and trigger a live update (for example a work-order status change from a second session). Mobile: log in on a device and receive a live update. | Web socket connects (WebSocket 101 on `/ws`) and updates arrive; mobile connects. No origin-rejection errors in `docker compose -f docker-compose.prod.yml logs --tail 200 backend`. A browser origin outside the HTTP CORS allow-list must now be refused (APP-04). |
| 10 | API key (optional, creates a key) | Create a test API key, call one external-API endpoint with it, then revoke it. | 200 with the key; `PSQL -c "select length(\"keyHash\") from api_keys order by \"createdAt\" desc limit 1;"` returns 64. Revoke afterwards: this key would not work after a rollback. |
| 11 | Inbound webhook (optional, closes INT-03 verification) | For a test integration, send a signed `CREATE_WORK_ORDER` request: HMAC-SHA256 over the exact bytes of the body, header `x-neryth-signature`. Send it again unchanged, then with the same `externalWOId` and a new signature. | First: 201 with a `workOrderId`. Identical resend: 409 `Duplicate webhook delivery`. Same `externalWOId`, new signature: 201 with the **same** `workOrderId`. Creates one work order in a test tenant. |
| 12 | Documents and photos | Open an existing document and a photo in the browser. | Loads, or fails exactly as in the pre-deploy baseline (INT-17). |
| 13 | Scheduler, next day | The day after the deploy, and again after the first run following a completed and approved record: `PSQL -c "select \"partId\", \"scheduledDate\", count(*) from work_orders where type='PLANNED' and \"deletedAt\" is null and \"partId\" is not null group by 1,2 having count(*) > 1;"` | Zero rows (FUN-02). Backend log shows the scheduler running without errors. |
| 14 | Monitor and timers | `systemctl show neryth-monitor.service -p Result -p ExecMainStatus`; `tail -n 30 logs/monitor.log`; `systemctl list-timers 'neryth-*' --all --no-pager`; `cat ~/.local/state/neryth/deployed-sha` | Marker equals the deployed SHA; monitor `Result=success`. `neryth-wal-archive` and `neryth-pitr-base` still fail with exit 78 (LIVE-11): known, not a regression. |
| 15 | Rollback set | `docker image ls --format '{{.Repository}}:{{.Tag}} {{.ID}}' 'neryth-rollback-*'` | Exactly three tags `neryth-rollback-{backend,worker,frontend}:7c7cff491b6f`. |
| 16 | Errors | `docker compose -f docker-compose.prod.yml logs --since 1h backend worker \| grep -ci error` and the in-app error log | No new error pattern. Backend and worker logged 0 error-level lines in the 24 h before the audit. |

Observe for 24 to 48 hours: monitor results, error log, `login_attempts` growth, notification volume.

---

## 5. Risks and downtime per step

| Step | Risk | Downtime expectation |
|---|---|---|
| Reboot (optional, before) | Containers must come back by `restart=always`; ingress firewall chain and UFW rules must re-establish. | Host unavailable for the reboot; not measured. |
| Backup and owner-Mac acknowledgement | Fails today (DRILL-02, LIVE-01). Waits up to 15 min. | None. |
| Source and schedule owner | Aborts after the fast-forward if a timer is inactive; the checkout is then ahead of the containers. | None. |
| Build on the host | CPU, memory and disk pressure on the only server (no swap, builds Chromium into the backend image); a build failure appears for the first time here because Docker builds were never run in the audit. Old containers keep serving. | None. |
| Classification | A malformed history aborts before any change (DB-NEW-01). | None. |
| Migration | Three tiny index builds. The only data-dependent step. | Sub-second write block on three tables. |
| In-place recreate | API, web and landing unavailable while backend, worker and Caddy restart; WebSocket clients reconnect; BullMQ worker restarts. | **Brief, not measured.** The script waits up to 180 s for health before rolling back. |
| Health, cache purge | Purge failure or any failing `monitor.sh` check (including the off-site backup freshness) triggers the rollback although the application itself may be fine. | Rollback adds a second in-place recreate. |
| Commit | A failing final monitor after the marker is written does not roll back. | None. |
| First day of new code | Shared-host lockout, Socket.IO origin policy, 413 limit, raw-body webhook signing, RBAC-03 and the scheduler rewrite are behaviour changes on the main paths; web and mobile realtime need an explicit check (row 9). | None. |

---

## 6. Go / no-go

| Gate | Evidence required | State at audit time |
|---|---|---|
| G1 PR CI green on the audit PR; `check:no-new-any` cleaned or accepted | Green run including the new Postgres step; written decision on the 47 new explicit `any` | CI not run yet; `check:no-new-any` fails (not in CI) |
| G2 Owner accepts the contract changes | Written acceptance of the 15 rows in `08` | Pending |
| G3 DB-NEW-01 understood | Section 1.2 outputs reviewed and as expected | Open (observed on a copy only) |
| G4 Off-site backup fresh and acknowledged | Section 1.3: signed acknowledgement present, or an owner-accepted manual verification (the script accepts no substitute) | **Not met**: stale since 2026-11-08; the 2026-11-14 pull was unacknowledged (DRILL-02) |
| G5 `neryth-monitor` green, five timers active | `Result=success`; timers enabled and active | **Not met**: failing since 2026-11-09 |
| G6 Host reboot decision | Reboot done before the deploy, or deferral accepted (LIVE-12) | Owner decision pending |
| G7 No legacy API keys | `api_keys` legacy count re-checked | 0 at audit time; re-check |
| G8 No integration sender depends on the old signing | `external_integrations` reviewed with the owner | No active customers per owner; re-check |
| G9 Free disk | At least 20 GB after pruning | 17 of 193 GB used at audit time |
| G10 Pre-deploy baselines recorded | Section 1.6 | Pending |
| G11 Rollback understood | Owner has read section 3: image rollback is automatic only before the marker; keys created after the deploy break on rollback; no staging rehearsal exists | Pending |
| G12 Operator available for the verification in section 4 and for 24 to 48 h of observation | Named person and window | Pending |

**Go** only when G1 to G12 are met or consciously accepted by the owner. **No-go** on any red gate in G1, G3, G4, G5 without owner override; G4 and G5 cannot be overridden through the script.

Approval record (to be completed by the owner): approver, date, accepted exceptions.

---

## 7. Infrastructure changes that are NOT part of this deploy

Each needs its own approval and none is performed by `deploy.sh` for this release. Rollback is stated per item. IDs refer to `_raw/live-infra.md`, `_raw/restore-drill.md`, `_raw/sec-appvuln-infra.md`, `_raw/seo-marketing.md` and `11_REMAINING_BACKLOG.md`.

| Change | Finding | Rollback |
|---|---|---|
| Durable off-site backup path that does not depend on a manually maintained SSH IP allowlist (provider off-site mode, or a VPN or overlay for the pull) | LIVE-01, DRILL-01, ARCH-03 | Return `BACKUP_OFFSITE_MODE` to `owner-mac-pull` and the previous schedule; keep every existing encrypted set. |
| Repair of the owner-Mac recovery tooling so the validation marker and signed acknowledgement are written (gpg-agent socket) | DRILL-02 | Reinstall the previous pinned toolchain; the pull job itself is unchanged. |
| Host reboot for kernel and `libc6` updates | LIVE-12 | Boot the previous kernel from the provider console (old kernel presence not verified). |
| Change to `scripts/install-production-schedules.sh` so permanently failing timers are not installed in owner-Mac mode | LIVE-11 | Reinstall the previous unit files; the timers then fail again as before. |
| Enrol TOTP for, or deactivate, the second platform-admin account | LIVE-13 | Re-enrol or reactivate. |
| Clean up UFW SSH allowlist (11 single-IP entries, most stale) and remove the two stale `.env.bak-*` secret copies | LIVE-15 | Record `ufw status numbered` first and re-add rules; move the `.env.bak-*` files to a secured store before deleting. |
| DMARC from `p=none` to `quarantine` and then `reject` on `neryth.com` and the invitations subdomain | LIVE-02 | Set the DNS record back to `p=none`. Stage it, watch aggregate reports first. |
| Origin lock-down: Authenticated Origin Pulls or a secret header in the Caddy gate, optionally UFW 80/443 restricted to Cloudflare ranges (breaks non-Cloudflare custom domains) | LIVE-03, INF-01 | Remove the firewall rule or disable Authenticated Origin Pulls; `Caddyfile` back from git. |
| Cloudflare Access or an IP allow-list in front of the admin host | LIVE-04, INF-05 | Delete the Access application and policy. |
| Remove the dangling staging DNS record and inactive tunnel | LIVE-05 | Recreate the record (note its content before deleting). |
| Postgres tuning (`pg_stat_statements`, `log_min_duration_statement`, role-level `statement_timeout`, `idle_in_transaction_session_timeout`, memory limit on `db`, explicit `connection_limit`) | LIVE-14, DB-16 | Revert the compose or role settings from git and recreate `db` (a restart). |
| Container hardening (`cap_drop`, `no-new-privileges`, separate edge and data networks, memory limits on Caddy, `db`, `redis`) | LIVE-16, INF-02 | Previous compose file from git, `up -d`. Protected file; needs staging. |
| `Caddyfile` changes: HTML compression and cache policy, 404 page, 301 redirects for legacy `.html` stubs, access log, request-body cap; Cloudflare settings that interfere (Rocket Loader, Email Obfuscation, Auto Minify) | SEO-03, SEO-04, SEO-10, SEO-11, INF-04 | Previous `Caddyfile` from git, `up -d frontend`, Cloudflare cache purge; toggle the Cloudflare settings back. |
| Node base-image bump in both Dockerfiles and `NODE_VERSION` | DEP-01 | Its own deploy; automatic image rollback as in section 3, or fail-forward. |
| Withdraw UPDATE and delete privileges on audit tables from the application role (and reorder the grant block in `deploy.sh`) | DB-02 | Re-grant the privileges. |
| Bot Fight Mode scoping or an exception for `/api/` clients (mobile app, API keys, Zapier) | LIVE-08 | Toggle the Cloudflare setting back. |
| Object-storage versioning, object lock or a second copy of the bucket | DRILL-03 | Suspend versioning (existing versions cannot be removed by that action). |
| GitHub branch protection on `main` and on the release branch | OPS-NEW-01 | Remove the rule. |
| Align the two `security.txt` files; correct the contact policy | LIVE-06 | Revert the file in the landing source or the app route. |
| VPS plan renewal and payment method check (expires 2026-12-05, auto-renew on) | LIVE-09 | None. |
