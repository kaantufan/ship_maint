# Hostinger Bounded WAL Retention Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep Hostinger's local PostgreSQL recovery storage bounded, reclaim the verified-obsolete WAL backlog, and preserve two locally verified recovery points without rebuilding the Neryth application images.

**Architecture:** Add a separate local PITR rotation path that produces encrypted, signed, standalone PostgreSQL 16 base backups with `pg_basebackup --wal-method=fetch`. Only after the new base and its signature are committed does the rotation retain the newest two bases and delete exact, validated WAL segment names older than the oldest retained base boundary. Keep the existing immutable Backblaze uploader fail-closed and visibly stale until its external storage cap is repaired; local rotation never claims off-site success.

**Tech Stack:** Bash, PostgreSQL 16 (`pg_basebackup`, `pg_verifybackup` contract), Docker Compose, GPG detached signatures, jq canonical JSON, systemd timers, Node.js test runner.

## Global Constraints

- Work only in `/Users/kaantufan/Desktop/neryth-wal-retention-20260823`, based on live host source commit `5872e3126ad11ac993ed2b06b170a774cf98fd37`.
- Do not modify or stage the user's dirty `/Users/kaantufan/Desktop/neryth` worktree.
- Do not rebuild or replace backend, worker, frontend, Redis, or ClamAV images.
- Preserve the PostgreSQL cluster system identifier, database OID, five-table row counts, and application health across the DB-only configuration restart.
- Keep immutable B2 upload semantics unchanged: uncommitted off-site evidence must remain stale and monitoring must continue to alert.
- Never use wildcard volume deletion, `docker system prune --volumes`, or recursive deletion against a computed/broad path.
- WAL deletion may target only exact `^[A-F0-9]{24}$` regular files that are at or before a signed, current-cluster local-base cutoff.
- Preserve the current application images and one known rollback backend/frontend pair before exact old-image removal.
- Live rollback artifacts must be root-owned, mode `0700/0600`, hashed, and stored outside the project tree before mutation.

---

### Task 1: Freeze the live baseline and failure conditions

**Files:**
- Create: `docs/superpowers/plans/2026-08-23-hostinger-bounded-wal-retention.md`
- No production mutations

**Interfaces:**
- Consumes: Hostinger SSH authority and live compose project `/home/nerythdeploy/neryth`.
- Produces: exact pre-change SHA, cluster identity, service health, disk, WAL inventory, and rollback target list.

- [ ] **Step 1: Record exact live identities**

```bash
git -C /home/nerythdeploy/neryth rev-parse HEAD
docker image inspect neryth-app:latest --format '{{json .Config.Labels}}'
docker exec -u postgres neryth-db-1 psql -X -A -t -d postgres \
  -c "SELECT system_identifier FROM pg_control_system();"
```

Expected: clean host source `5872e312...`, application revision `3e892b76...`, and one numeric PostgreSQL system identifier.

- [ ] **Step 2: Record exact storage and recovery state**

```bash
df -hT /
docker system df -v
find /var/lib/docker/volumes/neryth_postgres_wal_archive/_data \
  -maxdepth 1 -type f -printf '%s|%f\n'
```

Expected: approximately 53.5 GB in 16 MiB WAL segments and no volume deletion candidate.

- [ ] **Step 3: Record the known external failure**

```bash
systemctl show neryth-wal-archive.service -p Result -p ExecMainStatus
journalctl -u neryth-wal-archive.service -n 20 --no-pager
```

Expected: Backblaze `403 storage_cap_exceeded`; this remains an external off-site-backup blocker after local rotation.

### Task 2: Add the local PITR rotation contract with hostile tests

**Files:**
- Create: `scripts/pitr-local-rotate.sh`
- Create: `scripts/pitr-local-rotate.test.cjs`
- Modify: `package.json`

**Interfaces:**
- Consumes: `.env` pinned GPG recipient/signer, Docker Compose `db`, `scripts/lib/backup-manifest.sh`, current WAL spool.
- Produces: `backups/pitr-local/base_<UTC>.tar.gpg`, signed `.manifest.json{,.asc}`, and `last-pitr-local.json` version 1.

- [ ] **Step 1: Write failing contract tests**

```js
test('rotation refuses to prune before a signed current-cluster base commits', () => {
  assert.equal(run({ corruptSignature: true }).status, 1);
  assert.deepEqual(spoolNames(), originalSpoolNames);
});

test('rotation keeps two bases and prunes only exact WAL names through the oldest retained cutoff', () => {
  const result = run({ completedSets: 3 });
  assert.equal(result.status, 0);
  assert.deepEqual(retainedSets(), ['base_20260822_233000', 'base_20260823_233000']);
  assert.deepEqual(spoolNames(), ['000000010000000E0000004D']);
});
```

- [ ] **Step 2: Run RED tests**

```bash
node --test scripts/pitr-local-rotate.test.cjs
```

Expected: FAIL because `scripts/pitr-local-rotate.sh` does not exist.

- [ ] **Step 3: Implement the fail-closed local rotation**

```bash
docker compose -f "$COMPOSE_FILE" exec -T db \
  pg_basebackup -U "$POSTGRES_USER" -D - --format=tar \
  --wal-method=fetch --checkpoint=fast --manifest-checksums=SHA256 > "$plain_temp"
tar -tf "$plain_temp" >/dev/null
backup_manifest=$(tar -xOf "$plain_temp" backup_manifest)
```

The implementation must validate exactly one WAL range, current cluster/timeline, GPG detached signature, ciphertext digest/bytes, owner-only non-symlink/non-hardlink files, and atomic no-replace publication. It must acquire `backups/.backup.lock` then `backups/wal/.wal-archive.lock`, retain the newest two complete signed sets, derive the oldest retained `end_wal`, and remove only exact validated spool entries through that boundary in bounded batches.

- [ ] **Step 4: Run GREEN and syntax gates**

```bash
node --test scripts/pitr-local-rotate.test.cjs
bash -n scripts/pitr-local-rotate.sh
```

Expected: all tests PASS and syntax exit 0.

### Task 3: Bound WAL generation and expose local recovery health

**Files:**
- Modify: `docker-compose.prod.yml`
- Modify: `scripts/deploy.sh`
- Modify: `scripts/check-ops-security.cjs`
- Modify: `scripts/deploy-bootstrap-empty-host.test.cjs`
- Modify: `scripts/deploy-email-quiesce.test.cjs`
- Modify: `scripts/monitor.sh`
- Modify: `scripts/monitor-extended.test.cjs`

**Interfaces:**
- Consumes: local PITR marker and WAL spool byte count.
- Produces: `archive_timeout=3600s`, local recovery freshness check, and 10 GiB WAL-spool alert threshold.

- [ ] **Step 1: Change all source-of-truth archive-timeout assertions**

```yaml
command:
  - postgres
  - -c
  - archive_mode=on
  - -c
  - archive_command=test ! -f /var/lib/postgresql/wal-archive/%f && cp %p /var/lib/postgresql/wal-archive/%f
  - -c
  - archive_timeout=3600s
```

Expected runtime readback: `archive_mode=on`, exact archive command, `archive_timeout=3600`.

- [ ] **Step 2: Add monitor bounds**

```bash
PITR_LOCAL_MAX_AGE_SECONDS="${PITR_LOCAL_MAX_AGE_SECONDS:-93600}"
WAL_SPOOL_MAX_BYTES="${WAL_SPOOL_MAX_BYTES:-10737418240}"
```

The monitor must fail if `last-pitr-local.json` is older than 26 hours, belongs to another cluster, or if the exact WAL volume exceeds 10 GiB. It must not convert a stale B2 marker into success.

- [ ] **Step 3: Run focused tests**

```bash
node --test scripts/deploy-bootstrap-empty-host.test.cjs \
  scripts/monitor-extended.test.cjs
node scripts/deploy-email-quiesce.test.cjs
node scripts/check-ops-security.cjs
```

Expected: all PASS.

### Task 4: Install the daily local rotation schedule

**Files:**
- Modify: `scripts/install-production-schedules.sh`
- Modify: `scripts/install-production-schedules.test.cjs`

**Interfaces:**
- Consumes: executable `pitr-local-rotate.sh` and its fresh signed local marker.
- Produces: `neryth-pitr-local.service` and `neryth-pitr-local.timer` scheduled daily at `23:30 UTC`.

- [ ] **Step 1: Add the service and timer to transactional installation**

```bash
write_service neryth-pitr-local.service \
  'Neryth bounded local PITR rotation' 'pitr-local-rotate.sh --rotate'
write_timer neryth-pitr-local.timer \
  'Rotate local Neryth PITR daily' '*-*-* 23:30:00 UTC' \
  neryth-pitr-local.service 120
```

Include both units in staging, backup, rollback, enablement, and post-install state checks.

- [ ] **Step 2: Test transactional unit generation**

```bash
node --test scripts/install-production-schedules.test.cjs
bash -n scripts/install-production-schedules.sh
```

Expected: PASS, including simulated installation rollback.

### Task 5: Run source quality gates and publish an exact ops commit

**Files:**
- All files from Tasks 2–4

**Interfaces:**
- Consumes: the complete source patch.
- Produces: one conventional commit on `codex/wal-retention-20260823` and its exact 40-character SHA.

- [ ] **Step 1: Run focused and canonical gates**

```bash
node --test scripts/pitr-local-rotate.test.cjs scripts/pitr-base-backup.test.cjs \
  scripts/wal-archive.test.cjs scripts/install-production-schedules.test.cjs \
  scripts/monitor-extended.test.cjs
npm run check:server-switch
npm run check:ops-security
git diff --check
```

Expected: zero failures.

- [ ] **Step 2: Review exact scope and commit**

```bash
git status --short
git diff --stat
git add package.json docker-compose.prod.yml scripts/deploy.sh \
  scripts/check-ops-security.cjs scripts/deploy-bootstrap-empty-host.test.cjs \
  scripts/deploy-email-quiesce.test.cjs scripts/monitor.sh \
  scripts/monitor-extended.test.cjs scripts/install-production-schedules.sh \
  scripts/install-production-schedules.test.cjs scripts/pitr-local-rotate.sh \
  scripts/pitr-local-rotate.test.cjs \
  docs/superpowers/plans/2026-08-23-hostinger-bounded-wal-retention.md
git commit -m "fix(ops): bound local WAL retention"
```

Expected: only enumerated paths committed; exact SHA recorded before live mutation.

### Task 6: Apply the ops-only live update with rollback artifacts

**Files:**
- Live host `/home/nerythdeploy/neryth` exact branch update
- Live root backup `/var/lib/neryth/wal-retention/<UTC>/`

**Interfaces:**
- Consumes: exact tested commit and clean host checkout.
- Produces: updated scripts/compose, daily timer, and a DB-only archive-timeout restart.

- [ ] **Step 1: Freeze root-owned rollback copies and hashes**

```bash
install -d -m 0700 -o root -g root "$ROLLBACK_DIR"
install -m 0600 -o root -g root docker-compose.prod.yml "$ROLLBACK_DIR/"
install -m 0600 -o root -g root scripts/monitor.sh "$ROLLBACK_DIR/"
sha256sum "$ROLLBACK_DIR"/* > "$ROLLBACK_DIR/SHA256SUMS"
```

- [ ] **Step 2: Stop overlapping WAL work, fetch, and fast-forward exact commit**

```bash
systemctl stop neryth-wal-archive.timer
systemctl is-active --quiet neryth-wal-archive.service && exit 1 || true
git fetch origin codex/wal-retention-20260823
git switch --track origin/codex/wal-retention-20260823
test "$(git rev-parse HEAD)" = "$EXPECTED_SHA"
test -z "$(git status --porcelain)"
```

- [ ] **Step 3: Produce the first local base before deletion**

```bash
NERYTH_STATE_DIR=/home/nerythdeploy/.local/state/neryth \
  ./scripts/pitr-local-rotate.sh --rotate
./scripts/pitr-local-rotate.sh --status
```

Expected: signed current-cluster local marker and approximately 50 GiB obsolete WAL reclaimed.

- [ ] **Step 4: Apply the compose timeout with DB-only restart**

```bash
docker compose -f docker-compose.prod.yml config --quiet
docker compose -f docker-compose.prod.yml up -d --no-deps db
```

Wait for healthy, then require the pre-change system identifier, DB OID, and exact five-table counts to match; require `archive_timeout=3600`.

- [ ] **Step 5: Install and enable schedules**

Run the transactional installer under root after creating fresh local evidence. Verify all five timers enabled/active. Re-enable the existing WAL uploader timer even though it remains externally blocked; monitoring must retain the B2 failure.

### Task 7: Remove only proven-unused Docker images and verify final state

**Files:**
- No source files

**Interfaces:**
- Consumes: active container image IDs and preserved rollback IDs.
- Produces: exact removal receipt, disk delta, and live health evidence.

- [ ] **Step 1: Resolve the immutable keep set**

```bash
docker ps -a --no-trunc --format '{{.Image}}'
docker image inspect neryth-app:latest neryth-frontend:latest \
  neryth-rollback-backend:953616c26f18 \
  neryth-rollback-frontend:953616c26f18
```

Never delete an ID in the active or rollback keep set.

- [ ] **Step 2: Remove exact old cutover/dangling images**

Use `docker image rm` with an explicit, revalidated list of old cutover tags/IDs. Do not use `docker system prune -a` and do not remove volumes.

- [ ] **Step 3: Verify the complete outcome**

```bash
df -hT /
docker system df
docker ps --format '{{.Names}}|{{.Status}}'
curl -fsS https://app.neryth.com/api/health
systemctl list-timers --all --no-pager | grep neryth
```

Expected: approximately 50–65 GB total disk use, all application services healthy, current and rollback images present, local PITR fresh, WAL spool below 10 GiB, and B2 off-site status still honestly failing until the provider cap is repaired.

## Self-Review

- Spec coverage: bounded local disk, two recovery points, safe WAL cutoff, one-hour archive generation, monitoring, systemd automation, exact live rollback, and image cleanup are each mapped to a task.
- Placeholder scan: no deferred implementation placeholders remain; external B2 repair is explicitly a separate provider prerequisite rather than hidden work.
- Type/contract consistency: `last-pitr-local.json`, `PITR_LOCAL_MAX_AGE_SECONDS`, `WAL_SPOOL_MAX_BYTES`, and `neryth-pitr-local.{service,timer}` use the same names in producer, monitor, tests, installer, and live runbook.
