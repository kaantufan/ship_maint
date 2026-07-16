# Server Disk Retention Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep production disk usage bounded during frequent exact-SHA deploys without deleting active services, named volumes, the current rollback set, or the daily backup safety net.

**Architecture:** Build the backend runtime image once and reuse it for the worker, remove an overlay-expensive recursive ownership layer, and make successful deploys clear all unused BuildKit cache plus dangling images. Split scheduled and pre-deploy backup namespaces, retain bounded counts for each, and delete local encrypted upload copies only after off-site upload succeeds.

**Tech Stack:** Bash, Docker Compose, Docker BuildKit, Node.js contract tests, Backblaze B2 via rclone.

## Global Constraints

- Never delete or prune running containers, named volumes, active images, or the one rollback image set tagged by the current deployed SHA.
- Production deploys remain exact-SHA, fast-forward-only, backup-first, migration-gated, health-gated, and automatically rollback-capable.
- Backend and worker must run the same built image while keeping their existing commands, environments, health checks, and runtime `DIRECT_URL` declarations.
- Build cleanup may remove only unused BuildKit cache and dangling images; `docker image prune -a` is forbidden.
- Local backup retention defaults: 3 pre-deploy sets, 7 scheduled sets, 3 legacy untyped sets, and 30 days maximum age.
- A configured B2 upload must succeed before local encrypted `.gpg` upload copies or older local backup sets are removed.
- Existing unrelated working-tree changes are out of scope.
- No new production dependency may be added.

---

### Task 1: Bound Docker build and image growth

**Files:**
- Modify: `docker-compose.prod.yml`
- Modify: `Dockerfile.backend`
- Modify: `scripts/deploy.sh`
- Modify: `scripts/check-ops-security.cjs`

**Interfaces:**
- Consumes: existing exact-SHA deploy flow and rollback tags.
- Produces: one `neryth-app` image shared by backend and worker; `prune_unused_build_cache`; immediate dangling-image cleanup after a healthy deploy.

- [ ] **Step 1: Add failing operational contract checks**

Add assertions to `scripts/check-ops-security.cjs` that require:

```js
requireMatch((compose.match(/dockerfile:\s*Dockerfile\.backend/g) || []).length === 1,
  'Production must build Dockerfile.backend exactly once');
requireMatch((compose.match(/^\s+image:\s+neryth-app\s*$/gm) || []).length === 2,
  'Backend and worker must reuse the same neryth-app image');
requireMatch(deploy.includes('docker builder prune --all --force'),
  'Deploy must remove all unused BuildKit cache around no-cache builds');
requireMatch(!deploy.includes('until=168h'),
  'Deploy cleanup must not retain seven days of no-cache build waste');
requireMatch(deploy.includes('DEPLOY_MIN_FREE_GB:-20'),
  'Deploy must reserve at least 20 GB before a no-cache build by default');
requireMatch(deploy.includes('docker image prune --force') && !deploy.includes('docker image prune -a'),
  'Deploy may prune dangling images but must never prune all inactive tagged images');

const backendDockerfile = read('Dockerfile.backend');
requireMatch(!/chown -R node:node[^\n]*node_modules/.test(backendDockerfile),
  'Backend image must not duplicate node_modules in a recursive chown layer');
```

- [ ] **Step 2: Run the contract and confirm RED**

Run: `npm run check:ops-security`

Expected: FAIL for the new single-image, cache-retention, disk-floor, and recursive-chown requirements.

- [ ] **Step 3: Reuse one backend runtime image**

In `docker-compose.prod.yml`, add `image: neryth-app` to `backend`. Remove the `worker.build` block and add `image: neryth-app` to `worker`. Do not change either service's environment, command, volumes, dependencies, or health check.

- [ ] **Step 4: Remove the overlay-expensive ownership rewrite**

Replace the final ownership command in `Dockerfile.backend` with:

```dockerfile
RUN mkdir -p /app/uploads /app/logs \
    && chown -R node:node /app/uploads /app/logs
```

Production dependencies, Prisma files, and compiled output remain root-owned and world-readable; only runtime-writable directories become node-owned.

- [ ] **Step 5: Make deploy cleanup capacity-safe**

Add this function near the existing image cleanup function:

```bash
prune_unused_build_cache() {
    echo "🧹 Pruning all unused BuildKit cache..."
    docker builder prune --all --force
}
```

Change the default disk floor and pre-build cleanup to:

```bash
MIN_FREE_DISK_GB="${DEPLOY_MIN_FREE_GB:-20}"
prune_unused_build_cache
```

Remove the `until=168h` filter from the dangling-image prune inside `prune_old_rollback_images`. After the new release passes health and after the current rollback tags are preserved, call `prune_unused_build_cache` and then `prune_old_rollback_images` before committing the deployed SHA marker. Never introduce `docker image prune -a`.

- [ ] **Step 6: Run focused verification**

Run:

```bash
bash -n scripts/deploy.sh
npm run check:ops-security
```

Expected: syntax clean and operational security contract passed.

- [ ] **Step 7: Commit Task 1**

```bash
git add Dockerfile.backend docker-compose.prod.yml scripts/deploy.sh scripts/check-ops-security.cjs
git commit -m "fix(ops): bound docker deploy disk growth"
```

---

### Task 2: Bound local backups without weakening recovery

**Files:**
- Create: `scripts/lib/backup-retention.sh`
- Create: `scripts/backup-retention.test.cjs`
- Modify: `scripts/backup.sh`
- Modify: `scripts/deploy.sh`
- Modify: `scripts/check-ops-security.cjs`
- Modify: `.env.production.example`

**Interfaces:**
- Consumes: `BACKUP_KIND=scheduled|predeploy` and the existing DB/uploads archive pair.
- Produces: `prune_local_backup_sets BACKUP_DIR RETAIN_DAYS SCHEDULED_MAX PREDEPLOY_MAX LEGACY_MAX`.

- [ ] **Step 1: Write a failing behavioral retention test**

Create `scripts/backup-retention.test.cjs`. In a temporary directory, create complete DB/uploads/plain/GPG fixtures for five `predeploy` sets, four `scheduled` sets, three legacy timestamp-only sets, and one unrelated `pre-v76` archive. Source `scripts/lib/backup-retention.sh`, invoke:

```bash
prune_local_backup_sets "$FIXTURE_DIR" 30 2 3 1
```

Assert that only the newest 3 pre-deploy sets, newest 2 scheduled sets, newest 1 legacy set, and the unrelated archive remain. Assert that every deleted set loses all four paired names and every retained set keeps all four.

- [ ] **Step 2: Run the test and confirm RED**

Run: `node --test scripts/backup-retention.test.cjs`

Expected: FAIL because `scripts/lib/backup-retention.sh` does not exist.

- [ ] **Step 3: Implement the retention library**

Create `scripts/lib/backup-retention.sh` with these public functions and behavior:

```bash
require_positive_integer() {
    local name="$1"
    local value="$2"
    if [[ ! "$value" =~ ^[1-9][0-9]*$ ]]; then
        echo "❌ ${name} must be a positive integer." >&2
        return 2
    fi
}

remove_backup_set() {
    local backup_dir="$1"
    local set_id="$2"
    if [[ ! "$set_id" =~ ^(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6}$ ]]; then
        echo "❌ Refusing unsafe backup set id: ${set_id}" >&2
        return 2
    fi
    rm -f -- \
        "${backup_dir}/db_${set_id}.dump" \
        "${backup_dir}/db_${set_id}.dump.gpg" \
        "${backup_dir}/uploads_${set_id}.tar.gz" \
        "${backup_dir}/uploads_${set_id}.tar.gz.gpg"
}
```

Implement private pattern pruning by sorting DB archive filenames descending, retaining `max_sets`, deriving the safe set id, and calling `remove_backup_set`. Implement age pruning by finding `db_*.dump` older than `retain_days` and deleting the complete matching set. `prune_local_backup_sets` must call the pattern pruner for:

```text
db_scheduled_[0-9]*.dump
db_predeploy_[0-9]*.dump
db_[0-9]*.dump
```

The library must never match or delete `pre-v76_*` files.

- [ ] **Step 4: Integrate backup kinds and bounded defaults**

In `scripts/backup.sh`:

```bash
source "${SCRIPT_DIR}/lib/backup-retention.sh"
BACKUP_KIND="${BACKUP_KIND:-scheduled}"
case "$BACKUP_KIND" in
    scheduled|predeploy) ;;
    *) echo "❌ BACKUP_KIND must be scheduled or predeploy."; exit 2 ;;
esac
BACKUP_SCHEDULED_MAX_SETS="${BACKUP_SCHEDULED_MAX_SETS:-7}"
BACKUP_PREDEPLOY_MAX_SETS="${BACKUP_PREDEPLOY_MAX_SETS:-3}"
BACKUP_LEGACY_MAX_SETS="${BACKUP_LEGACY_MAX_SETS:-3}"
```

Validate all numeric settings with `require_positive_integer`. Name new archives with `${BACKUP_KIND}_${DATE}`, so scheduled and pre-deploy retention are independent. Remove the current age-only cleanup before off-site upload.

After both `rclone copy` operations and optional remote retention succeed, remove local `.gpg` upload copies only when `UPLOAD_DB` and `UPLOAD_UPLOADS` differ from the accepted plaintext local archives. Finally call:

```bash
prune_local_backup_sets \
    "$BACKUP_DIR" "$RETAIN_DAYS" \
    "$BACKUP_SCHEDULED_MAX_SETS" \
    "$BACKUP_PREDEPLOY_MAX_SETS" \
    "$BACKUP_LEGACY_MAX_SETS"
```

If B2 is configured and upload fails, `set -e` must stop execution before encrypted-copy removal and local retention.

- [ ] **Step 5: Mark deploy backups and document configuration**

Change the deploy invocation to:

```bash
BACKUP_KIND=predeploy "${SCRIPT_DIR}/backup.sh"
```

Add these defaults under the backup section of `.env.production.example`:

```dotenv
BACKUP_SCHEDULED_MAX_SETS=7
BACKUP_PREDEPLOY_MAX_SETS=3
BACKUP_LEGACY_MAX_SETS=3
```

Extend `scripts/check-ops-security.cjs` to require the pre-deploy marker, bounded settings, retention library source, post-upload encrypted-copy cleanup, and absence of the old pre-upload age-only deletion block.

- [ ] **Step 6: Run focused and integration verification**

Run:

```bash
node --test scripts/backup-retention.test.cjs
bash -n scripts/backup.sh scripts/lib/backup-retention.sh scripts/deploy.sh
npm run check:ops-security
```

Expected: all retention tests pass, Bash syntax is clean, and operational security contract passes.

- [ ] **Step 7: Commit Task 2**

```bash
git add .env.production.example scripts/backup.sh scripts/deploy.sh scripts/check-ops-security.cjs scripts/lib/backup-retention.sh scripts/backup-retention.test.cjs
git commit -m "fix(ops): bound local backup retention"
```

---

### Task 3: Release validation

**Files:**
- Modify only if a verification finding requires a correction in Task 1 or Task 2 files.

**Interfaces:**
- Consumes: Task 1 and Task 2 commits.
- Produces: a reviewed bootstrap SHA that activates the hardened deploy runner, followed by a reviewed final SHA that changes the production image topology.

- [ ] **Step 1: Run the full relevant gate**

Run the deploy/rollback gates at the bootstrap commit, before the shared-image Compose change exists:

```bash
node --test scripts/deploy-rollback.test.cjs
bash -n scripts/deploy.sh scripts/lib/deploy-rollback.sh
npm run check:ops-security
git diff --check <bootstrap-sha>^..<bootstrap-sha>
```

Then run the final release gates at the descendant shared-image commit:

```bash
npm run check:ops-security
node --test scripts/deploy-rollback.test.cjs
node --test scripts/backup-retention.test.cjs
bash -n scripts/deploy.sh scripts/backup.sh scripts/lib/deploy-rollback.sh scripts/lib/backup-retention.sh scripts/monitor.sh
git diff --check <bootstrap-sha>..<final-sha>
```

- [ ] **Step 2: Review failure and rollback paths**

Confirm from the final diff that active images, named volumes, the current rollback set, exact-SHA checks, pre-deploy backup, migration gate, Cloudflare purge, and health-gated marker update remain intact.

- [ ] **Step 3: Build and inspect production images**

Run a production Compose build in the clean release environment. Confirm backend and worker resolve to the same image ID, backend/worker start healthy, migration tooling remains readable as the `node` user, and the backend image no longer contains the 607 MB recursive ownership layer.

- [ ] **Step 4: Push and deploy the two exact SHAs in order**

Push `codex/server-disk-retention-hardening`. First deploy `<bootstrap-sha>` with the currently installed deploy runner and run `scripts/monitor.sh`. The bootstrap commit must keep the existing two-image Compose topology, so this first transition does not depend on rollback behavior that is only becoming available in that commit.

After the bootstrap SHA is healthy and its deployed marker is confirmed, start a new deploy command so the hardened `scripts/deploy.sh` is the active runner. Deploy its descendant `<final-sha>`, which introduces the shared `neryth-app` topology, then run `scripts/monitor.sh` again. Never skip directly from the pre-bootstrap release to the final SHA.

- [ ] **Step 5: Verify live disk invariants**

Confirm deployed branch/HEAD/marker equality, `Build Cache = 0`, dangling image count `0`, rollback tags still form one complete set, all services are healthy, and root disk remains below 50% after post-deploy cleanup.
