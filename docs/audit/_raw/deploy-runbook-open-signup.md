# Deploy runbook — audit branch + open Free sign-up (2026-11-14)

Prepared read-only against production on 2026-11-14 (host clock UTC; the Mac is UTC+2). **Nothing in this file has been executed on production.**
Release: PR #29 `audit/full-system-audit-20261114` (head `b58b06429d8e…`, 21 commits on top of `53d6ee9f`) into `codex/security-phase0-20261028`. Host runs `7c7cff49` (`7c7cff491b6fa319dab9077076f2dfd04accb27d`), clean checkout.

Legend. **[MUTATES PROD]** changes the host, a container, the database or the release branch. **[READ-ONLY]** observation only. **[MAC]** runs on the owner Mac. **[UNVERIFIED]** the precondition could not be checked from here; the text says what to check.

---

## 0. Findings that change the plan (read first)

| # | Finding | Consequence |
|---|---|---|
| F1 | **`SELF_REGISTRATION_MODE=open` makes the previous release crash at boot** (`7c7cff49` validates the value as `disabled` or `evaluation` only: "SELF_REGISTRATION_MODE must be disabled or evaluation"). `deploy.sh`'s automatic rollback recreates the OLD image with the CURRENT `.env`. | Do **not** put `open` in `.env` before the deploy. Deploy with `evaluation`, verify, then switch to `open` with `--reapply-env` (step 8). The other five variables are accepted by the old code (checked in `git show 7c7cff49:backend/src/config/{selfRegistration,email,sendgrid}.ts`). |
| F2 | The `.env` SHA-256 is pinned at the start of `deploy.sh` and re-checked before the migration/start boundary; any edit while it runs aborts it. | All `.env` edits happen **before** the script starts (step 3) or afterwards with `--reapply-env` (step 8). |
| F3 | The APK must be uploaded **after** the deploy. The host's `.gitignore` does not ignore `downloads/` yet (the ignore rule arrives with this release), so an earlier upload leaves an untracked file and `deploy.sh` refuses a dirty tree. The `downloads/` directory does not exist on the host today; the fast-forward creates it via the tracked `downloads/.gitkeep` before `docker compose up`. | Upload in step 7. |
| F4 | The deploy's predeploy backup waits 15 min for the Mac. launchd only runs the pull every 30 min. | Kick the job by hand while the script waits (step 5). The Mac must be awake and its current IP in the UFW SSH allowlist [UNVERIFIED until the day]. |
| F5 | The owner-Mac freshness the monitor accepts today (`BACKUP_MAX_AGE_SECONDS=93600`) is anchored to the 2026-11-14 00:30:17Z nightly set and expires **2026-11-15 02:30:17Z**. The next nightly set (00:31 UTC) must be pulled before then or the monitor fails again, and a deploy health check would fail with it. | Deploy before 02:30Z, or confirm the 00:30Z set was pulled and acknowledged first. |
| F6 | Compose pass-through is complete for the backend (all six variables). The **worker** receives only `TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE`; it does not get `EMAIL_MAILBOX_PROBE_ENABLED`, the SendGrid flags or the registration variables. The notification outbox is drained by the backend (pg-boss job in `services/jobQueue.ts`), the worker does not call `validateConfig`, and with the SendGrid flags absent it defaults to disabled, which equals the planned state. | No compose fix needed. Mailbox probing runs in the backend only. |
| F7 | Two migrations are pending, not one: `20261114120000_work_order_child_indexes` and `20261114130000_email_suppressions`. `docs/audit/10_DEPLOYMENT_ROLLBACK_PLAN.md` still says one. `prisma migrate status` exits 1 on production data even before and after (23 migration names exist only in the database). | Use the go/no-go queries in step 1; do not use `migrate status` as a gate. |
| F8 | After a deploy the tenants created by open sign-up carry `planCode='free'`. Whether the old code behaves correctly with such rows [UNVERIFIED]: its `getDefaultCompanyLimits` falls back for unknown plan codes, its subscription lifecycle was written for `evaluation`. | Once real sign-ups exist, prefer fail-forward over an image rollback. |

---

## 1. Pre-checks (T-1 day to T-0)

1. **[READ-ONLY]** PR #29 checks are green. At preparation time `Lint & Type Check` and `i18n Parity` were SUCCESS and five jobs (Backend Tests, Frontend Tests, Mobile Quality, Landing Quality, Security Scan) had no conclusion yet.
   ```bash
   gh pr checks 29            # all must be pass; red or pending is a no-go
   gh pr view 29 --json mergeStateStatus,mergeable,headRefOid
   ```
2. **[READ-ONLY]** Host state (all verified at 14:10Z on 2026-11-14; repeat on the day).
   ```bash
   ssh neryth-hostinger '
   cd ~/neryth
   git status --porcelain; git branch --show-current; git rev-parse HEAD     # empty / codex/security-phase0-20261028 / 7c7cff49…
   cat ~/.local/state/neryth/deployed-sha; jq -r .sha ~/.local/state/neryth/release-image-digests.json   # both 7c7cff49…
   df -h / | tail -1                                                          # 176 GB free (need >= 20 after prune)
   for t in neryth-monitor neryth-wal-archive neryth-backup neryth-pitr-local neryth-pitr-base; do echo $t $(systemctl is-enabled $t.timer) $(systemctl is-active $t.timer); done   # all enabled active
   sudo -n systemctl show neryth-monitor.service -p Result -p ExecMainStatus                         # Result=success
   tail -n 15 logs/monitor.log                                                # "All checks passed", Owner-Mac fresh
   jq "{offsite_provider,offsite_committed,completed_at,set_id}" ~/.local/state/neryth/last-backup.json
   docker image ls --format "{{.Repository}}:{{.Tag}} {{.ID}}" "neryth-rollback-*"   # current set is :3447563401cb; the deploy replaces it
   ls /var/run/reboot-required                                                 # present: pending kernel/libc6 reboot (informational, see 1.5)
   '
   ```
3. **[READ-ONLY]** Migration history (replaces the shape checks of plan 10 §1.2). Expected today: `101|98|3`; repo-not-applied = exactly the two new names; all seven quiescence names `|t|f`.
   ```bash
   ssh neryth-hostinger 'docker exec neryth-db-1 sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -At -c \"select count(*), count(*) filter (where finished_at is not null and rolled_back_at is null), count(*) filter (where rolled_back_at is not null) from _prisma_migrations;\""'
   # repo vs database (run in a checkout of the merged branch):
   ssh neryth-hostinger 'docker exec neryth-db-1 sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -At -c \"select distinct migration_name from _prisma_migrations where finished_at is not null and rolled_back_at is null order by 1;\""' | sort -u > /tmp/prod_applied.txt
   ls backend/prisma/migrations | grep -v '^migration_lock.toml$' | sort -u > /tmp/repo_migs.txt
   comm -13 /tmp/prod_applied.txt /tmp/repo_migs.txt     # exactly: 20261114120000_work_order_child_indexes, 20261114130000_email_suppressions
   comm -23 /tmp/prod_applied.txt /tmp/repo_migs.txt | wc -l   # 23 pre-baseline names (known drift DB-NEW-01); any other number is new drift: no-go
   ```
   Rehearsal on a fresh production dump (2026-11-14, local PG 16.12, dump deleted afterwards): `prisma migrate deploy` applied both migrations in **0.41 s** wall (each statement block 3-4 ms); `migrate status` before: exit 1, "last common migration is 20261003202000_mobile_attachment_pending_scan_rescan", the two pending names, plus the 23 database-only names; after: "Database schema is up to date!", exit 0. `email_suppressions`: `addressHash text PK`, `reason text`, `firstSeenAt timestamp(3) default now`, `lastSeenAt timestamp(3) default now`, no other index.
4. **[MAC] [READ-ONLY]** Owner-Mac recovery tooling is healthy (DRILL-02 repaired on 2026-11-14; installed generation `0ef058b7…`).
   ```bash
   launchctl print gui/$(id -u)/com.neryth.owner-backup-pull | grep -E 'last exit code|runs'    # last exit code = 0
   tail -n 3 ~/Library/Logs/Neryth/backup-pull.log; wc -l ~/Library/Logs/Neryth/backup-pull.error.log   # no new error lines
   ps -axo pid,comm | grep gpg-agent | grep -v grep       # comm must be /opt/neryth/owner-mac-recovery/toolchains/v1/bin/gpg-agent
   ```
   **Never run Homebrew `gpg`/`gpg-agent` with the recovery keyring** (`GNUPGHOME=~/Library/Application Support/NerythBackupRecovery/gnupg`): gpg autostarts a Homebrew agent there and every later pull is refused until it is killed (`/opt/neryth/owner-mac-recovery/toolchains/v1/bin/gpgconf --homedir "<that dir>" --kill gpg-agent`; the next pull restarts the pinned agent itself).
5. **Owner decisions** (written yes): (a) 47 new explicit `any` (`check:no-new-any`) accepted or fixed (plan 10 §1.1.3); (b) the 15 behaviour changes in `08_IMPLEMENTATION_LOG.md`; (c) reboot: recommended **before** the deploy, in its own window (plan 10 §1.4), not as part of this runbook; (d) Gmail SMTP as interim mail transport (about 500 recipients/day, `@gmail.com` sender, no bounce feedback).
6. **[UNVERIFIED]** Things only the day can show: the Mac's current public IP is in the UFW allowlist (`ssh neryth-hostinger true` from the Mac works); host RAM during the no-cache build (16 GB, no swap, 6.6 GB free now); Cloudflare purge token scope (`DNS_API_TOKEN` is set, `CLOUDFLARE_PURGE_REQUIRED=true` makes a purge failure roll the deploy back); that Gmail SMTP login still works with the stored credentials; whether outbound TCP/25 from the VPS is open (the mailbox probe fails open to "unknown" if not).

## 2. Merge PR #29 — **[MUTATES PROD: release branch]**

`deploy.sh` merges `origin/<branch>` with `--ff-only` and requires the running SHA to be an ancestor. `7c7cff49` is an ancestor of `53d6ee9f` (current tip of the base), so **any** GitHub merge method keeps the host fast-forward valid; the base has not moved since the PR was opened (`git ls-remote` showed `53d6ee9f` at 14:09Z). Use a merge commit so the deployed tree is byte-identical to the tested PR head.

```bash
gh pr checks 29                                  # green
git ls-remote origin refs/heads/codex/security-phase0-20261028     # still 53d6ee9f37d9f300b5ef5a5a38a3ccefee7b1907? If not, update the PR branch and wait for CI again
gh pr merge 29 --merge                           # merge commit; do NOT delete the base branch
SHA=$(git ls-remote origin refs/heads/codex/security-phase0-20261028 | cut -f1)   # the full 40-hex --expected-sha
echo "$SHA"
git fetch origin && git merge-base --is-ancestor 7c7cff491b6fa319dab9077076f2dfd04accb27d "$SHA" && echo ancestor-ok
test "$(git rev-parse b58b06429d8ed6b76a0bced6d3e498c11893f1ee^{tree})" = "$(git rev-parse "$SHA"^{tree})" && echo tree-identical-to-tested-PR-head
```
A push to the release branch does not trigger CI. If the tree check fails, stop: something other than the PR was merged.

## 3. Pre-deploy `.env` edits — **[MUTATES PROD: `.env`; no container is touched]**

Five variables only. `SELF_REGISTRATION_MODE` stays `evaluation` until step 8 (finding F1). Current values on the host: `SENDGRID_INVITATION_SMTP_ENABLED=true`, `SENDGRID_EVENT_WEBHOOK_ENABLED=true`, `SELF_REGISTRATION_MODE=evaluation`; `TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE`, `EMAIL_MAILBOX_PROBE_ENABLED`, `SELF_REGISTRATION_MAX_PER_HOUR` are absent. `.env` is mode 600, owner deploy user, 7547 bytes. Boot validation was run locally against exactly this set (planned values plus the host's variable set with dummy secrets): it passes; with the profile `default` the SendGrid webhook public key and API key may stay in `.env` (the key is only parsed, and it is valid today); the SendGrid flags must go `false` **together** (one `true` without the other throws); `SELF_REGISTRATION_HMAC_SECRET` and `SMTP_HOST/USER/PASS/EMAIL_FROM` are already set on the host (names checked, values not read).

```bash
ssh neryth-hostinger
cd ~/neryth && umask 077
TS=$(date -u +%Y%m%dT%H%M%SZ); BAK=".env.bak-${TS}-open-signup"
cp -p .env "$BAK" && stat -c '%a %U %n' "$BAK"            # 600 nerythdeploy …  (git-ignored by .env.*)
set_env() {                                                # set_env KEY VALUE : replace the single line or append; never prints other lines
  local k=$1 v=$2
  if grep -q "^${k}=" .env; then
    awk -v k="$k" -v v="$v" 'BEGIN{FS="="} $1==k {print k "=" v; next} {print}' .env > .env.new
  else
    { cat .env; [ -n "$(tail -c1 .env)" ] && echo; printf '%s=%s\n' "$k" "$v"; } > .env.new
  fi
  chmod 600 .env.new && mv .env.new .env
}
set_env TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE default
set_env SENDGRID_INVITATION_SMTP_ENABLED false
set_env SENDGRID_EVENT_WEBHOOK_ENABLED false
set_env EMAIL_MAILBOX_PROBE_ENABLED true
set_env SELF_REGISTRATION_MAX_PER_HOUR 30
# --- verification, names and non-secret values only ---
stat -c '%a %U %s' .env                                    # 600 nerythdeploy <size>
diff <(sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p' "$BAK" | sort) <(sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p' .env | sort)   # expect only: + EMAIL_MAILBOX_PROBE_ENABLED, + SELF_REGISTRATION_MAX_PER_HOUR, + TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE
sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p' .env | sort | uniq -d     # no output: no duplicate key (the strict loader rejects duplicates)
grep -E '^(SELF_REGISTRATION_MODE|TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE|SENDGRID_INVITATION_SMTP_ENABLED|SENDGRID_EVENT_WEBHOOK_ENABLED|EMAIL_MAILBOX_PROBE_ENABLED|SELF_REGISTRATION_MAX_PER_HOUR)=' .env
#   SELF_REGISTRATION_MODE=evaluation  (unchanged here)  the other five as set above
git status --porcelain                                      # still empty
tail -n 14 logs/monitor.log                                 # after the next 5-minute tick: "SendGrid monitor: provider disabled" (skipped, passes), rest green
```
Why this is safe before the deploy: running containers keep their baked environment; only `monitor.sh` and the next `deploy.sh` read `.env`. `monitor.sh` skips the SendGrid freshness check when both flags are not `true` (`scripts/monitor.sh:763-768`), so the check neither fails nor rolls the deploy back. The old image accepts all five values, so an automatic rollback still boots.
Revert: `cp -p ".env.bak-<TS>-open-signup" .env` (no restart needed; containers pick it up at the next recreate).

## 4. Final go check (T-0) — **[READ-ONLY]**

`git status --porcelain` empty; marker = `7c7cff49`; monitor `Result=success`; disk free; timers active; no `COMPOSE_*`/`DOCKER_*` variables exported in the SSH session (`env | grep -E '^(COMPOSE|DOCKER)_'` empty); `.env` stat 600 `nerythdeploy`; the Mac is awake with the lid open, on a network whose IP is allowlisted.

## 5. Deploy — **[MUTATES PROD]**

Open two terminals. `deploy.sh` treats SIGHUP as a failure, so run it inside tmux, not a bare SSH session.

Terminal A (host):
```bash
ssh neryth-hostinger
tmux new -s deploy
cd ~/neryth
./scripts/deploy.sh --expected-sha <SHA from step 2> --branch codex/security-phase0-20261028 2>&1 | tee ~/deploy-$(date -u +%Y%m%dT%H%M%SZ).log
```
(the log lands in `~`, outside the checkout, so the tree stays clean; detach with `Ctrl-b d`).

Terminal B (Mac), **as soon as terminal A prints "Waiting up to 15 minutes for the encrypted pre-deploy set"** (DRILL-02 repaired: this is the exact path launchd uses):
```bash
launchctl kickstart gui/$(id -u)/com.neryth.owner-backup-pull
tail -f ~/Library/Logs/Neryth/backup-pull.log       # expect "ACKNOWLEDGED: predeploy_<timestamp>"; the error log must stay unchanged
```
If the Mac times out on SSH, the IP is not allowlisted: the owner runs the usual `ufw allow from <ip> to any port 22` on the host console; the script's 15-minute window may need a second run of the kickstart.

What to watch in terminal A, in order (plan 10 §2 table): pre-flight, predeploy backup and acknowledgement, fetch/ff to `<SHA>`, timers, rollback tags `neryth-rollback-*:7c7cff491b6f`, no-cache build (high CPU and RAM; old containers keep serving), data tier, migration classification ("normal path"), `prisma migrate deploy` applying **two** migrations, grants, `up -d` (brief API/web/landing outage), Cloudflare purge, `wait_for_health` (up to 180 s), image identity, commit marker. Also in another tmux window: `watch -n5 'docker compose -f docker-compose.prod.yml ps --format "table {{.Service}}\t{{.State}}\t{{.Health}}"'` and `docker compose -f docker-compose.prod.yml logs -f --tail 50 backend`. Expected backend boot lines: no `SELF_REGISTRATION_*`, `SMTP_HOST` or `SendGrid` configuration error; "Email transport configured" with `transport: smtp`.

Success = "Deployment ... committed". Then: `cat ~/.local/state/neryth/deployed-sha` equals `<SHA>`; `docker image ls 'neryth-rollback-*'` shows exactly three tags `:7c7cff491b6f`; `git -C ~/neryth status --porcelain` empty; `ls -ld ~/neryth/downloads ~/neryth/downloads/.gitkeep` exists (created by the fast-forward; mode 755 expected, check).

## 6. Post-deploy checks that do not depend on open mode — **[READ-ONLY]**

```bash
curl -sf https://app.neryth.com/api/health                   # {"status":"ok"}
curl -s  https://app.neryth.com/api/v1/register/config       # now: {"success":true,"data":{"mode":"evaluation","plan":"evaluation"}} (before the deploy it is 404 NOT_FOUND)
for p in /en/ /tr/ /en/mobile/ /tr/mobil/; do printf '%s ' $p; curl -s -o /dev/null -w '%{http_code}\n' https://neryth.com$p; done   # all 200 (the mobile pages are 404 before the deploy)
ssh neryth-hostinger 'sudo -n systemctl show neryth-monitor.service -p Result; tail -n 8 ~/neryth/logs/monitor.log'
psql_prod() { ssh neryth-hostinger 'docker exec -i neryth-db-1 sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -X"'; }   # reads SQL from stdin
psql_prod <<'SQL'
select migration_name, finished_at is not null as finished from _prisma_migrations where migration_name like '20261114%' order by 1;
\d email_suppressions
SQL
```
Then the application checks of plan 10 §4 rows 1-9, 12, 14-16 on test accounts (shared-host login, work-order history, Kanban, compliance, QR scope, Socket.IO, documents). Section 4 row 15 expects three rollback tags `:7c7cff491b6f`.

## 7. Publish the APK — **[MUTATES PROD: host files]** (after the deploy only; finding F3)

```bash
# Mac
F=/Users/kaantufan/Desktop/Projects/Neryth/30-deliverables/mobile/android/neryth-cmms-1.0.0-1.apk
shasum -a 256 "$F"     # 92d5c78a7873b41bd5faa7c9161ab9daaa807630cb45a858220aa13e039ca0ae  (verified 14:08Z); size 124264271
ssh neryth-hostinger 'mkdir -p ~/neryth/downloads/android'
scp "$F" neryth-hostinger:neryth/downloads/android/neryth-cmms-1.0.0-1.apk.part
# host
ssh neryth-hostinger
cd ~/neryth/downloads/android
echo "92d5c78a7873b41bd5faa7c9161ab9daaa807630cb45a858220aa13e039ca0ae  neryth-cmms-1.0.0-1.apk.part" | sha256sum -c -     # OK
stat -c '%s' neryth-cmms-1.0.0-1.apk.part                                                                                      # 124264271
chmod 644 neryth-cmms-1.0.0-1.apk.part && chmod 755 ~/neryth/downloads ~/neryth/downloads/android
mv neryth-cmms-1.0.0-1.apk.part neryth-cmms-1.0.0-1.apk
cd ~/neryth && git status --porcelain                                         # still empty (/downloads/* is ignored)
docker compose -f docker-compose.prod.yml exec frontend ls -l /srv/downloads/android
docker compose -f docker-compose.prod.yml exec frontend sh -c 'touch /srv/downloads/android/x'     # must fail: Read-only file system
```
Through Cloudflare (from the Mac):
```bash
U=https://neryth.com/downloads/android/neryth-cmms-1.0.0-1.apk
curl -sI "$U"        # 200; content-type application/vnd.android.package-archive; content-disposition attachment; content-length 124264271; accept-ranges bytes; cache-control public, max-age=86400; x-content-type-options nosniff; HSTS; cf-cache-status MISS/DYNAMIC (HIT on repeat)
curl -sI -r 0-99 "$U" | head -3                          # 206, content-range bytes 0-99/124264271
for p in /downloads/ /downloads /downloads/android/ /downloads/android/notes.txt /downloads/android/missing.apk; do printf '%s -> ' $p; curl -s -o /dev/null -w '%{http_code}\n' https://neryth.com$p; done   # all 404
curl -s -o /dev/null -w 'POST %{http_code}\n' -X POST "$U"   # 404
curl -s "$U" | shasum -a 256                             # 92d5c78a…ca0ae
```
Open `https://neryth.com/en/mobile/` on an Android phone: the button downloads, the checksum on the page matches. [UNVERIFIED: the route was validated only in a local Caddy, never through the real Cloudflare edge.]

## 8. Switch to open sign-up — **[MUTATES PROD: `.env`, backend container]**

Only after steps 5-7 pass and the owner confirms.
```bash
ssh neryth-hostinger
cd ~/neryth && umask 077
TS=$(date -u +%Y%m%dT%H%M%SZ); cp -p .env ".env.bak-${TS}-mode-open"
awk 'BEGIN{FS="="} $1=="SELF_REGISTRATION_MODE" {print "SELF_REGISTRATION_MODE=open"; next} {print}' .env > .env.new && chmod 600 .env.new && mv .env.new .env
grep -E '^SELF_REGISTRATION_MODE=' .env ; stat -c '%a %U' .env ; sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p' .env | sort | uniq -d
tmux new -s reapply
./scripts/deploy.sh --reapply-env --expected-sha <SHA from step 2> 2>&1 | tee ~/reapply-$(date -u +%Y%m%dT%H%M%SZ).log
```
`--reapply-env` takes another predeploy backup (source SHA is now `<SHA>`; `--skip-backup` cannot be used because the committed predeploy marker names the old SHA) and waits for the Mac: kick `launchctl kickstart gui/$(id -u)/com.neryth.owner-backup-pull` again. It recreates the services whose config hash changed (backend), no build, no migration, then runs the health check. Brief API restart.
Verify: `curl -s https://app.neryth.com/api/v1/register/config` returns `{"success":true,"data":{"mode":"open","plan":"free"}}`.

## 9. End-to-end verification of open sign-up

1. **Sign-up**: on `https://app.neryth.com/` use the sign-up page with an address the owner controls (a real mailbox on a provider with MX; disposable domains and unresolvable domains are rejected by the deliverability gate). Expect HTTP 202 `PENDING_EMAIL_VERIFICATION`, delivery `QUEUED`.
2. **Outbox reaches SENT via the default transport** (host, read-only; no addresses printed):
   ```bash
echo 'select "eventType", channel, status, "attemptCount", "deliveryStatus", "lastError", "processedAt" from notification_outbox order by "createdAt" desc limit 3;' | psql_prod
   ```
   Expect the newest EMAIL row `SENT` within a minute or two, `lastError` empty. `docker compose -f docker-compose.prod.yml logs --since 10m backend | grep -i -E "deliverab|smtp|email"` shows no `EMAIL_FROM_REQUIRED`, `EmailConfigurationError` or authentication failure. The mail arrives from the Gmail sender; click the link and complete the verification.
3. **New tenant is on the Free plan**: with `psql_prod` (step 6) run `select c.plan, s."planCode", s.status from companies c join subscriptions s on s."companyId"=c.id order by c."createdAt" desc limit 1;` and expect `free`.
4. **Admin plan change** (commit `99704fe4`): sign in to `https://admin.neryth.com`, change that tenant's plan, then re-run the query: both `companies.plan` and `subscriptions.planCode` follow, limits update; change it back or leave as the owner decides.
5. **Flood ceiling** is configured (`SELF_REGISTRATION_MAX_PER_HOUR=30`, global per rolling hour); do not test it on production.
6. Watch for 24-48 h: monitor log, `docker compose ... logs backend | grep -ci error`, `notification_outbox` rows stuck in `PENDING/FAILED/DEAD_LETTER`, Gmail SMTP daily-limit errors, `email_suppressions` row growth.

## 10. Rollback

**What `deploy.sh` does by itself** (plan 10 §3.1): failure before the build or during build/data tier/migration/grants leaves the containers untouched; failure between the recreate and the commit marker does an image-only rollback to `neryth-rollback-*:7c7cff491b6f` (restores the tracked compose file, recreates backend, worker, frontend from those tags, checks image ids, waits for health with release-identity/landing/service-worker checks off). After the marker is written there is no automatic rollback. The database is never rolled back; both new migrations are additive (3 indexes; one new table), so the old code runs on the new schema unchanged.

**Why the staged `.env` matters** (F1): the automatic rollback recreates the old image with the then-current `.env`. At that point `.env` holds the five step-3 values and `SELF_REGISTRATION_MODE=evaluation`, all accepted by the old code, so it boots. This is the reason `open` is applied last.

If a rollback happened (or is wanted manually):
1. After an automatic image rollback: `git -C ~/neryth status --porcelain`; if `docker-compose.prod.yml` is dirty, `git checkout -- docker-compose.prod.yml` before any new deploy. The tree stays on the new SHA while the marker and containers describe `7c7cff49` until the next deploy.
2. **If step 8 was done, set `SELF_REGISTRATION_MODE=evaluation` BEFORE recreating anything with old images** (the old image refuses `open`): `cp -p .env.bak-<TS>-mode-open .env` (or the awk line with `evaluation`) and `./scripts/deploy.sh --reapply-env --expected-sha <SHA>` while the new release is still the committed one. There is no script for returning to old images after the commit marker (plan 10 §3.2); prefer fail-forward (fix, merge, deploy a new SHA).
3. Reverting the other five variables is optional: old and new code both accept them, and keeping the SendGrid flags `false` is the consistent state while SendGrid has no credits. To revert anyway: `cp -p .env.bak-<TS>-open-signup .env`, then `--reapply-env` (needs a backup + Mac pull).
4. **Data written by the new release**: `work_order_audit`, `login_attempts` rows `shared:*`, `email_suppressions` (new table, ignored by old code), `documents` references `uploads/<name>`, work orders from the new generator/webhook: tolerated by the old code (plan 10 §3.3). **Not tolerated**: API keys created or rotated after the deploy (sha256) stop working on the old code (`401 API_KEY_INVALID`); revoke any test key. **Unverified**: free-plan tenants created by open sign-up (`planCode='free'`) on the old code (F8); after real sign-ups exist, an image rollback needs a plan for them.
5. Optional index cleanup after a rollback is in plan 10 §3.3; `DROP TABLE email_suppressions` is not needed (old code does not read it).
6. Last resort (data loss only): restore from the owner-Mac set as in plan 10 §3.4 (proven 2026-11-14; not proven on the production host).

## 11. Evidence behind this runbook (2026-11-14)

- **DRILL-02, root cause**: the installed LaunchAgent ran generation `c81942bb…` (2026-08-26), whose `pull-encrypted-backup.sh` and contract predate `ensure-local-agent`; the recovery verifier never starts an agent, so with no `S.gpg-agent` socket (agent gone since the install) it refused with `ENOENT … gnupg/S.gpg-agent`. At 12:31 local the restore drill ran Homebrew gpg 2.5.21 against the recovery keyring, which autostarted a non-pinned `gpg-agent` (pid 30221, `/opt/homebrew/Cellar/gnupg/2.5.21/bin/gpg-agent`); from then on every pull failed with `process identity is not the pinned executable` (8 lines in the error log). The repo and the host (`7c7cff49`) already contain the fix (`ensure-local-agent` in `scripts/pull-encrypted-backup.sh` and the installer). Repair: stopped the foreign agent with the pinned `gpgconf --kill gpg-agent`, then re-ran the project's own `scripts/install-owner-mac-backup-pull.sh --signer-fingerprint <fingerprint from the installed authority file>` with `NERYTH_OWNER_OFFSITE_BACKUP_ROOT` as in the plist. It installed generation `0ef058b7…`, started the pinned agent (`/opt/neryth/owner-mac-recovery/toolchains/v1/bin/gpg-agent`), ran its full commissioning probe (`ACKNOWLEDGED: scheduled_20261114_003013`) and re-bootstrapped the job. No script, key, keyring or validation was edited; the acknowledgement key and `private-keys-v1.d` are untouched (mtime Aug 26). A `launchctl kickstart` afterwards exited 0 with no new error lines.
- **Host after the repair** (14:10Z): `last-backup.json` and `last-offsite-backup.json`: `offsite_provider=owner-mac-encrypted-pull`, `offsite_committed=true`, `set_id=scheduled_20261114_003013`, acknowledged 14:06:55Z; `neryth-monitor.service` `Result=success`, `ExecMainStatus=0`, exit 14:10:15Z; log line "Owner-Mac off-site backup: fresh (49198s)", "All checks passed".
- **Migration rehearsal**: see step 1.3. The local database `neryth_deploy_rehearsal` was dropped and the dump file deleted; only the status text remained in `$TMPDIR`.
- **Boot validation** (run locally with the production variable set and dummy secrets): planned set passes; HMAC secret missing, profile `sendgrid_invitation` with disabled flags, one SendGrid flag `true` without the other, a non-boolean probe flag and `SELF_REGISTRATION_MAX_PER_HOUR=0` each throw with the messages quoted in `config/index.ts`, `sendgrid.ts` and `selfRegistration.ts`.
