# INFRASTRUCTURE — as declared in the repository

| | |
|---|---|
| Audit date | 2026-11-14 |
| Checkout | `audit/full-system-audit-20261114` @ `53d6ee9f` |
| Scope | `docker-compose.prod.yml`, `Caddyfile`, `Dockerfile.*`, `.env.production.example`, `scripts/{bootstrap-host,deploy,backup,restore*,monitor,install-production-schedules,wal-archive,pitr-*}.sh`, `ops/`, runbooks |
| Rule | Everything here is **"Declared in repo — not yet verified on host"** unless stated otherwise. The live server was not contacted. Secrets and real IPs are intentionally omitted; env vars are listed by NAME only. |
| Production host (per `AGENTS.md` §12) | Hostinger VPS (KVM 4, Germany, Ubuntu 24.04 LTS per `docs/runbooks/server-switch-runbook.md`), deploy user `nerythdeploy`, repo at `/home/nerythdeploy/neryth`, key-only SSH. CPU/RAM/disk sizes are **unknown — not determinable from repo** (runbook L164 states the plan has no numeric floor). |

---

## 1. Services and images

All services are in `docker-compose.prod.yml`, one project (name = checkout directory name lowercased, i.e. `neryth`), one user-defined bridge network `internal`.

| Service | Image | Pinned? | Restart | Notes |
|---|---|---|---|---|
| `wal-archive-init` | `pgvector/pgvector:0.8.1-pg16@sha256:33198da2…` | digest | `no` | One-shot: creates `/var/lib/postgresql/wal-archive` mode 0700 owned by `postgres`; runs as uid 0. |
| `db` | `pgvector/pgvector:0.8.1-pg16@sha256:33198da2…` | digest | `always` | `-c archive_mode=on`, `archive_command` = copy to spool if absent, `archive_timeout=3600s`. No other Postgres tuning. |
| `redis` | `redis:7-alpine` | **tag only (mutable)** | `always` | `--appendonly yes --appendfsync everysec --requirepass --maxmemory 512mb --maxmemory-policy noeviction`. |
| `clamav` | `clamav/clamav:1.4.5-debian13-slim@sha256:c730bead…` | digest | `always` | uid 1000, read-only rootfs, `cap_drop: ALL`, `no-new-privileges`, tmpfs for `/tmp`, `/run/clamav`, `/var/lock`, `/var/log/clamav`; `expose 3310`. |
| `backend` | built from `Dockerfile.backend`, tagged `neryth-app` | base `node:22.13.0-alpine@sha256:f2dc6eea…` | `always` | Non-root `node`; `RUN_BULLMQ_WORKERS=false`; `CUTOVER_WRITE_MODE` default `blocked`. System packages: `dumb-init openssl chromium nss freetype freetype-dev harfbuzz ca-certificates ttf-freefont`. |
| `worker` | `neryth-app` (same image) | | `always` | `node dist/workers/index.js`; `RUN_BULLMQ_WORKERS=true`; depends on db, redis, clamav healthy. |
| `frontend` (Caddy + SPA + landing) | built from `Dockerfile.frontend` | bases `node:22.13.0-alpine@sha256:f2dc6eea…`, `caddy:2.11.4-builder@sha256:c7ae8024…`, `caddy:2.11.4-alpine@sha256:5f5c8640…`; plugin `caddy-dns/cloudflare@v0.2.4` | `always` | Runs as the image default user (root in the stock Caddy image — not overridden). |

Images are **built on the host** (`deploy.sh` → `docker compose build --no-cache`); there is no registry. Both Dockerfiles stamp `org.opencontainers.image.revision=$NERYTH_RELEASE_SHA`. The deploy snapshots old image IDs as `neryth-rollback-{backend,worker,frontend}:<sha12>` and keeps exactly one rollback set.

Dev-only `docker-compose.yml` is not used in production (and is stale — see `01_SYSTEM_ARCHITECTURE.md` ARCH-14).

## 2. Networks and published ports

* Single bridge network `internal`; service discovery by name (`db`, `redis`, `clamav`, `backend`).
* **Only `frontend` publishes ports: `80:80` and `443:443`.** `db`, `redis`, `backend`, `worker`, `clamav` publish nothing (`clamav` uses `expose`).
* Docker's published ports bypass UFW; `bootstrap-host.sh` therefore installs `neryth-docker-firewall.service`, which creates iptables/ip6tables chain `NERYTH-INGRESS` inserted at the top of `DOCKER-USER`: on the public interface allow ESTABLISHED/RELATED and tcp 80/443, **drop everything else**.
* Caddy additionally aborts any TCP peer outside Cloudflare's published ranges on the four fixed-host blocks (apex, `www`, `app`, wildcard); the on-demand custom-domain block (`:443`) accepts direct traffic. Client IP is derived only from `CF-Connecting-IP` when the peer is a Cloudflare range (`trusted_proxies_strict`), then rewritten for the backend (`backend_proxy_headers`).
* Internal `/api/internal/*` is answered 404 on every public site block; Caddy's own `ask` call goes straight to `backend:3001`.

Hostnames served (from `Caddyfile`): `{$APP_DOMAIN}` (landing), `www.{$APP_DOMAIN}` (301 → apex), `app.{$APP_DOMAIN}` (SPA + API + `/ws`), `*.{$APP_DOMAIN}` (same as app; covers `admin.` and tenant subdomains), any verified tenant custom domain via `:443 { tls on_demand }`. Compose defaults pin `ADMIN_WEBAUTHN_RP_ID`/`ADMIN_WEBAUTHN_ORIGIN` to the `admin.` host of the production domain (not derived from `APP_DOMAIN`).

## 3. Volumes and where data lives

| Volume (compose key → name) | Mounted in | Content | Backed up by |
|---|---|---|---|
| `pgdata` → `${POSTGRES_DATA_VOLUME:-neryth_pgdata}` | db `/var/lib/postgresql/data` | PostgreSQL 16 cluster | `backup.sh` logical dump; `pitr-base-backup.sh` physical base (timer mode) |
| `postgres_wal_archive` → `${POSTGRES_WAL_ARCHIVE_VOLUME:-neryth_postgres_wal_archive}` | db `/var/lib/postgresql/wal-archive` | Completed WAL segment spool (written by `archive_command`) | `wal-archive.sh` (timer mode, B2 only); pruned by `pitr-local-rotate.sh` |
| `redis_data` | redis `/data` | AOF | not backed up (queues are reconstructible; verify) |
| `clamav_db` | clamav `/var/lib/clamav` | Signature DB | no |
| `uploads` → `${UPLOADS_VOLUME:-neryth_uploads}` | backend + worker `/app/uploads` | Manuals, photos, mobile attachments (local provider), branding | `backup.sh` (tar of `/app/uploads`, run through the backend image) |
| `caddy_data`, `caddy_config` | frontend `/data`, `/config` | ACME account, issued certificates (incl. on-demand), Caddy config autosave | **not backed up** |

Outside Docker volumes (host paths under the checkout, `.gitignore`d): `backups/` (encrypted sets, `backups/wal`, `backups/pitr-local`, `backups/pitr-base`), `logs/` (`monitor.log`, `backup.log`), `.env`. Per-user state/evidence: `~/.local/state/neryth/` (`NERYTH_STATE_DIR`): `deployed-sha`, `release-image-digests.json`, `approval-receipt.json`, `email-quarantine-forward-recovery.json` (only mid-deploy), `last-backup.json`, `last-offsite-backup.json`, `last-wal-archive.json`, `last-pitr-local.json`, `last-pitr-base.json`, `last-monitor-success.json`, `last-alert-delivery-test.json`.

Not persisted anywhere: backend `LOG_DIR=/app/logs` (container filesystem), `/tmp/neryth-worker-ready`.

## 4. Resource limits and healthchecks

| Service | Memory | CPU | Healthcheck |
|---|---|---|---|
| backend | limit 2 G | none | `wget --spider http://localhost:3001/api/health/live` every 30 s, 3 retries, 30 s start |
| worker | limit 2 G | none | node one-liner: `/tmp/neryth-worker-ready` age < 120 s (heartbeat every 30 s) |
| clamav | limit 3 G, reserve 512 M | limit 1.0, reserve 0.25 | `clamdscan --ping=1 --wait` every 30 s, 120 s start |
| db | **none** | **none** | `pg_isready` every 10 s |
| redis | none (app-level 512 mb) | none | `redis-cli -a $REDIS_PASSWORD ping` every 10 s |
| frontend (Caddy) | **none** | none | **none** |

`depends_on`: backend → db, redis healthy; worker → db, redis, clamav healthy; frontend → backend started (no health condition). Docker daemon log driver `json-file` 10 MB × 5 (set by `bootstrap-host.sh`).

## 5. TLS and certificate management

* Caddy obtains Let's Encrypt certificates automatically using **ACME DNS-01 through the Cloudflare plugin** (`tls { dns cloudflare {$DNS_API_TOKEN} }`) because the Cloudflare orange-cloud proxy breaks HTTP-01. Contact `ACME_EMAIL`. State in volume `caddy_data`.
* Custom tenant domains: `on_demand_tls { ask http://backend:3001/api/internal/check-domain }`; issuance only for domains the backend reports as verified.
* The same `DNS_API_TOKEN` is used by `deploy.sh` for the Cloudflare cache purge (`CLOUDFLARE_PURGE_REQUIRED=true` makes an unusable token block the deploy). It therefore needs both DNS-edit and cache-purge scope and sits in the internet-facing Caddy container's environment.
* HSTS `max-age=63072000; includeSubDomains; preload` on apex/app/wildcard; CSP, nosniff, frame-deny, no `Server`/`Via`. 
* Expiry monitoring: `monitor.sh` `check_tls_certificate` (fails below `TLS_MIN_VALID_SECONDS`, default 7 days) using `scripts/lib/tls-certificate-probe.sh`. No external certificate-expiry monitor is declared.

## 6. Host hardening as scripted (`scripts/bootstrap-host.sh`)

Inputs: `ops/host-bootstrap.inventory.example.json` (schema: `hostname`, `deployUser`, `publicInterface`, `sshPort`, `sshAllowedCidrs`, `deploySshPublicKeys`). Phased and idempotent; requires a root session, the pinned SSH host-key fingerprint from the provider console, and a confirmation that descends from a successful public-key sshd login (`bootstrap-ssh-confirmation.sh`).

| Area | Declared configuration |
|---|---|
| Packages | `ca-certificates curl gnupg jq git openssl dnsutils util-linux fail2ban unattended-upgrades chrony ufw rclone msmtp-mta bsd-mailx docker.io docker-compose-v2 sudo` (Ubuntu repository Docker, not Docker CE). |
| SSH (`/etc/ssh/sshd_config.d/00-neryth-hardening.conf`) | `PasswordAuthentication no`, `KbdInteractiveAuthentication no`, `PermitRootLogin no`, `PubkeyAuthentication yes`, `DisableForwarding yes`, `AllowTcpForwarding no`, `AllowAgentForwarding no`, `X11Forwarding no`, `PermitTunnel no`, `GatewayPorts no`, `Port <inventory>`, `AllowUsers <deployUser>`, `ClientAliveInterval 300`, `ClientAliveCountMax 2`, `MaxAuthTries 4`. Verified with `sshd -T`. (Note: forbids `ssh -L`, which `CLAUDE.md` still documents for DB access.) |
| UFW | `default deny incoming`, `default allow outgoing`, SSH only from `sshAllowedCidrs`, `80/tcp` and `443/tcp` from anywhere. |
| fail2ban | `[sshd]` jail: `bantime 1h`, `findtime 10m`, `maxretry 5`. |
| Updates | `unattended-upgrades` enabled with `APT::Periodic::Update-Package-Lists "1"` and `Unattended-Upgrade "1"` (default Ubuntu origin policy; automatic reboot not configured). |
| Time | `chrony`; baseline requires `NTPSynchronized=yes`. |
| Docker | `json-file` logging 10m × 5; `DOCKER-USER` ingress chain (see §2); deploy user in `docker` group (root-equivalent). |
| Drift check | `neryth-host-baseline.service` + `.timer` (10 min after boot, then daily) re-asserts: services active, `sshd -T` values, `sudo -n true` for the deploy user, iptables chain presence, NTP sync. |

Not scripted/unknown: kernel/sysctl hardening, disk encryption, swap, auditd, automatic-reboot policy, SSH CA, provider firewall (Hostinger) rules, snapshots.

## 7. Monitoring and alerting design

* `scripts/monitor.sh` (5-minute cadence, `flock`ed, 934 lines) — checks listed in `01_SYSTEM_ARCHITECTURE.md` §10. Availability failures ⇒ `APPLICATION_DOWN`; readiness/data-protection failures ⇒ `DATA_PROTECTION_DEGRADED` and exit 1. Thresholds (env-tunable): disk >80 % warn / >90 % fail on `/`; available memory <20 % warn / <10 % fail; queue waiting >200, failed >10, oldest >900 s; backup age >93 600 s (nightly) or `BACKUP_MAX_AGE_SECONDS`; WAL archive age >3 900 s; local PITR age >93 600 s; WAL spool >10 GiB; ClamAV signatures >72 h; TLS <7 d.
* Failure alert: local `mail`/`sendmail` (msmtp) to `ALERT_EMAIL_TO` (a single mailbox). Success path: heartbeat GET to `INDEPENDENT_UPTIME_HEARTBEAT_URL` (external uptime service) only when public checks pass; `SENTRY_PROBE_URL` is called to prove Sentry ingestion. In production the installer refuses to enable schedules unless `ALERT_EMAIL_REQUIRED=true`, `SENTRY_PROBE_REQUIRED=true`, `INDEPENDENT_UPTIME_REQUIRED=true` are set and an operator-confirmed alert-delivery receipt (<24 h) exists (`record-monitor-alert-evidence.sh`).
* Application telemetry: Sentry (optional DSN), in-DB error log, health endpoints. No metrics stack.

## 8. Scheduled tasks

Exactly one schedule owner must be active (`NERYTH_SCHEDULE_OWNER`, enforced by `deploy.sh reconcile_cron`; mixing is refused). `.env.production.example` ships `legacy-cron`; the server-switch design and `--bootstrap-empty-host` require `systemd`. **Which one is active on the host is unknown.**

| Task | `legacy-cron` mode | `systemd` mode (`install-production-schedules.sh`) |
|---|---|---|
| Monitor | `*/5 * * * *` `monitor.sh` | `neryth-monitor.timer` `*:0/5`, RandomizedDelay 10 s |
| Logical backup (`backup.sh`) | `15 */6 * * *` (every 6 h) | `neryth-backup.timer` `*-*-* 00:30:00 UTC`, ±120 s (nightly) |
| WAL archive upload | not scheduled | `neryth-wal-archive.timer` hourly at :05 UTC, ±30 s (B2 only) |
| Local PITR rotation | not scheduled | `neryth-pitr-local.timer` daily 23:30 UTC, ±120 s |
| PITR base backup (B2) | not scheduled | `neryth-pitr-base.timer` Sat 22:30 UTC, ±300 s |
| Host baseline check | n/a | `neryth-host-baseline.timer` daily (installed by bootstrap) |
| Owner-Mac pull (owner workstation) | LaunchAgent, at load and every 30 min (`zero-cost-customer-pilot.md`) | same in `owner-mac-pull` mode |
| In-app jobs | pg-boss cron inside the backend process — see `01_SYSTEM_ARCHITECTURE.md` §4.1 | same |

Timer services run as the deploy user with `UMask=0077`, `NoNewPrivileges=true`, `PrivateTmp=true`, `Type=oneshot`; installer validates fresh commissioning evidence (monitor <10 min, nightly backup <26 h and off-site committed, WAL <65 min, local PITR <26 h, PITR base <8 d, alert delivery <24 h) before enabling anything. `docs/DEPLOYMENT.md` still says "daily at 03:00 via cron" — stale.

## 9. Backup design

| Aspect | Declared design | Source |
|---|---|---|
| What | (1) `pg_dump --format=custom` of the app DB via `docker compose exec db`, verified with `pg_restore --list`; (2) tar.gz of `/app/uploads` (run in a one-off backend container); (3) timer mode only: hourly encrypted WAL segments and weekly physical base backups for PITR. Redis, ClamAV DB and Caddy state are not backed up. | `scripts/backup.sh` L300–330; `wal-archive.sh`; `pitr-base-backup.sh` |
| Encryption/integrity | Each artefact GPG-encrypted to a pinned full-fingerprint recipient (private key kept off the host); a manifest of hashes is detached-signed with a dedicated signing key held on the host. | `backup.sh` L278–350, `lib/backup-manifest.sh` |
| Frequency | Cron mode every 6 h; systemd mode nightly 00:30 UTC; pre-deploy set on every deploy (`BACKUP_KIND=predeploy`, `--skip-backup` only with fresh off-site evidence). Planning target in `neryth_server_switch_plan.md` L7: **RPO ≤ 1 h, RTO ≤ 4 h** (only achievable with the WAL/PITR timers + B2). | |
| Local retention | `BACKUP_RETAIN_DAYS=30`, max 28 scheduled + 3 pre-deploy + 3 legacy sets; local PITR keeps 2 verified bases, WAL spool capped at 10 GiB (`PITR_LOCAL_WAL_LIMIT_BYTES`). | `backup.sh` L51–54; `pitr-local-rotate.sh` L14–18 |
| Off-site (a) `b2` | rclone to a private, SSE-B2, **Object-Locked** Backblaze bucket (`db/`, `uploads/`, `manifests/`); capability-bounded app key without `deleteFiles`; provider lifecycle hides objects after `B2_REMOTE_RETAIN_DAYS=90` and deletes hidden versions after 30 days; account-wide ceiling `B2_ACCOUNT_STORAGE_BUDGET_BYTES=9.5 GB`; lifecycle verified before upload (`lib/b2-lifecycle.sh`). | `.env.production.example`, `backup.sh` L375–410 |
| Off-site (b) `owner-mac-pull` ("zero-cost pilot", the template default) | Production writes only encrypted, signed **local** sets and never calls B2; a LaunchAgent on the owner's FileVault Mac pulls them (`pull-encrypted-backup.sh`), verifies signature + hashes, stores under `~/NerythOffsiteBackups`, and writes back an acknowledgement that creates `last-offsite-backup.json`. WAL/PITR providers are disabled in this mode (`monitor.sh`: "WAL provider archive: disabled by zero-cost owner-Mac recovery policy"). The decryption (recovery) key lives only in the owner Mac's dedicated keyring (Keychain-held passphrase). | `docs/runbooks/zero-cost-customer-pilot.md` L20–130; `monitor.sh` L890–892 |
| Restore | `scripts/restore.sh <db.dump> [uploads.tar.gz]` — **plaintext/legacy only**: interactive y/N, `pg_restore --clean --if-exists` into the live DB, `tar xzf` into the running backend, restart; no write freeze, no pre-restore snapshot, no `.gpg` handling. `scripts/restore-offsite.sh SET_ID` — downloads from B2, GPG-decrypts, restores (B2 mode only). Owner-Mac sets are verified/decrypted with the owner-Mac toolchain (`install-owner-mac-recovery-toolchain.sh`) and transferred by `server-switch-db-transfer.sh`. PITR: `pitr-drill.sh --set-id base_YYYYMMDD_HHMMSS --target-utc … [--evidence PATH]` restores base + signed WAL into a disposable PG16 container and enforces `PITR_RTO_MAX_SECONDS=14400`. | scripts as named |
| **Last documented restore drill** | **None found in the repository.** `README.md` L45 lists "signed backup/restore rehearsal" as not complete (2026-08-20); `docs/reports/reliability-live-audit-2026-08-20.md` lists "perform a disposable restore proof" as open; `docs/reports/database-authority-and-cutover-2026-08-20.md` L40: "implementation evidence, not restore evidence"; `docs/reports/evidence/` contains only a mobile-security preflight JSON; no `pitr-drill-*.json`. Host may hold `reports/pitr-drill-*.json` (runbook L358–361) — check. | |

## 10. Deploy and rollback procedure (as scripted)

Run on the server, as the deploy user, from a **clean** checkout on the branch to deploy, with no inherited `COMPOSE_*`/`DOCKER_*` variables:

```bash
./scripts/deploy.sh --expected-sha <full 40-hex SHA> [--branch <branch>] [--skip-backup]
./scripts/deploy.sh --reapply-env --expected-sha <currently deployed SHA>     # .env-only change; no build/migration
./scripts/deploy.sh --resume-forward --expected-sha <SHA>                      # after a failure past the migration boundary
./scripts/deploy.sh --bootstrap-empty-host --expected-sha <SHA>                # first install; needs CUTOVER_WRITE_MODE=blocked, NERYTH_SCHEDULE_OWNER=systemd
```

Order of operations (`scripts/deploy.sh`, 2 956 lines):

1. **Pre-flight (no mutation):** refuse ambient Docker routing variables; `.env` must exist, be owned by the deploy user, mode `0600`, parse with a strict loader (no duplicate keys, no overrides of deploy-control variables); digest of `.env` is re-checked later (TOCTOU). Require a full SHA, not a detached HEAD, clean tree, `flock`. If branch literal = `codex/Neryth_prod_12Aug`: external approval + evidence + image-manifest verification (`verify-neryth-prod-12aug-approval.sh`); otherwise skipped. Validate compose WAL-archive contract and local-storage migration receipt.
2. **State:** state dir must be an owner-only non-symlink; deployed-sha marker and `release-image-digests.json` must agree with each other; a pending forward-recovery manifest blocks normal deploys.
3. **Backup:** unless skipped, `BACKUP_KIND=predeploy backup.sh` (owner-Mac acknowledgement awaited in owner-mac mode).
4. **Source:** `git fetch --prune origin <branch>`; remote SHA must equal `--expected-sha`; running release must be an ancestor of it; `git merge --ff-only`.
5. **Snapshot & rollback tags:** record container ids/image ids/config hashes for backend, worker, frontend; tag `neryth-rollback-*:<sha12>`.
6. **Disk:** `docker builder prune --all`, require ≥ `DEPLOY_MIN_FREE_GB` (20) free.
7. **Build:** `docker compose build --no-cache` (or consume a pre-approved image set), verify image IDs against the approved manifest if present.
8. **Data tier:** `up -d db redis`, wait for `pg_isready` (≤ 60 s); `provision_app_database_roles` creates/updates least-privilege `APP_DB_USER`.
9. **Migrations:** one-off `docker compose run --rm --no-deps backend npx prisma migrate deploy` with the **owner** DB URL injected only into that container. For "quiescence" migrations (email-submission quarantine, manual-approval) the old backend/worker are stopped first, queue/lease emptiness is proven, and a forward-recovery manifest is written; after this boundary the deploy is **fail-forward**. Then reapply DB grants.
10. **Start:** `docker compose up -d --remove-orphans` (in-place recreate; no blue/green, brief outage of API and Caddy).
11. **Health:** loop `monitor.sh` (≤ 12 attempts / 180 s total) with release-identity checks (SHA label and image IDs), API, frontend, landing, service worker, TLS, queues, ClamAV, backup markers; verify running container image IDs equal built IDs.
12. **Edge:** Cloudflare cache purge for landing/app URLs (required by default).
13. **Commit:** prune build cache and older rollback images; `reconcile_cron`; write `release-image-digests.json` and `deployed-sha`; final bounded monitor run.

**Rollback:** on failure *before* the migration boundary, the trap restores the running release's tracked compose file from git into the checkout (`restore_release_compose_file`, since 2026-11-08), recreates backend/worker/frontend from the `neryth-rollback-*` tags with `--no-build --no-deps`, and re-verifies image IDs. The checkout is then dirty on purpose; the next deploy refuses until `git checkout -- docker-compose.prod.yml`. **Database changes are never rolled back automatically**; after the boundary only `--resume-forward` is permitted. Manual DB recovery = restore procedure in §9. Only one previous image set is retained, so a second consecutive bad deploy has no image to return to.

## 11. Environment variable catalogue

Legend: **R** = compose fails or the app refuses to start without it; **S** = secret (never log/commit); defaults are only quoted when they are safe flags. Source: `docker-compose.prod.yml`, `.env.production.example`, `deploy.sh`, `monitor.sh`, `backup.sh`. `.env` must be `0600` and owned by the deploy user.

### Core & cutover
| NAME | Purpose | R | S |
|---|---|---|---|
| `NODE_ENV` | `production` switches fail-closed behaviours in monitor/backup/installer | R (installer) | |
| `APP_DOMAIN` | Apex domain; drives Caddy site names, cookies, origins | R | |
| `APP_URL`, `FRONTEND_URL`, `ALLOWED_ORIGINS`, `COOKIE_DOMAIN`, `CORS_CREDENTIALS` | Public URLs/CORS/cookie scope (defaults derive from `APP_DOMAIN`) | | |
| `CUTOVER_WRITE_MODE` | `blocked` (default) freezes business writes, sockets, schedulers, consumers; `enabled` opens them (`set-cutover-write-mode.sh`) | | |
| `CUTOVER_CONTROL_PLANE_COMMISSIONING` | Admin control-plane commissioning gate (default false) | | |
| `NERYTH_RELEASE_SHA` | Set by `deploy.sh` from `--expected-sha`; bound into images, Sentry release, monitor | (set by script) | |
| `NERYTH_SCHEDULE_OWNER` | `systemd` or `legacy-cron` | R (deploy) | |
| `NERYTH_STATE_DIR` | Evidence/state directory (default `~/.local/state/neryth`) | | |
| `SELF_REGISTRATION_MODE` (default `disabled`), `SELF_REGISTRATION_HMAC_SECRET` | Public self-service evaluation signup | | HMAC: S |

### Database / Redis
| NAME | Purpose | R | S |
|---|---|---|---|
| `POSTGRES_DB`, `POSTGRES_USER` | DB name / owner role | | |
| `POSTGRES_PASSWORD`, `POSTGRES_PASSWORD_URL` | Owner password (+ URL-encoded form for migration `DIRECT_URL`); never given to long-running services | R | S |
| `APP_DB_USER`, `APP_DB_PASSWORD`, `APP_DB_PASSWORD_URL` | Least-privilege runtime role used in `DATABASE_URL`/`DIRECT_URL` | R (password) | S |
| `POSTGRES_DATA_VOLUME`, `POSTGRES_WAL_ARCHIVE_VOLUME` | Volume names (PG15→16 transition uses SHA-suffixed names; `deploy.sh` refuses them from the ambient environment) | | |
| `REDIS_PASSWORD`, `REDIS_PASSWORD_URL` | Redis auth (+ URL-encoded) | R | S |

### Authentication & crypto
| NAME | Purpose | R | S |
|---|---|---|---|
| `JWT_SECRET` | Tenant access-token signing; also decrypts mobile push tokens | R | S |
| `JWT_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_IN`, `BCRYPT_ROUNDS` | Token lifetimes (15m/7d) and bcrypt cost (12) | | |
| `ADMIN_JWT_SECRET`, `ADMIN_SESSION_HMAC_SECRET` | Platform-admin tokens/sessions | R | S |
| `SECRET_ENCRYPTION_KEY` | AES-256-GCM key for TOTP seeds and recoverable secrets | R | S |
| `SIGNED_URL_SECRET` | HMAC for signed file URLs | R | S |
| `ADMIN_WEBAUTHN_RP_ID`, `ADMIN_WEBAUTHN_ORIGIN` | WebAuthn relying party for admin passkeys | | |
| `TURNSTILE_SECRET_KEY`, `TURNSTILE_EXPECTED_HOSTNAME(S)`, `TURNSTILE_EXPECTED_ACTION`, `VITE_TURNSTILE_SITE_KEY` | Cloudflare Turnstile bot protection (optional; site key is public build-time) | | secret key: S |

### Email
| NAME | Purpose | R | S |
|---|---|---|---|
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` | Primary mail transport (pilot: Gmail + app password) | R (host, user, pass) | pass: S |
| `EMAIL_FROM` (R), `EMAIL_FROM_NAME`, `EMAIL_REPLY_TO`, `EMAIL_ENVELOPE_FROM` | Sender identity | | |
| `EMAIL_DELIVERY_CORRELATION_SECRET`, `…_PREVIOUS` | HMAC correlating delivery events (rotation overlap) | | S |
| `SENDGRID_EVENT_WEBHOOK_ENABLED`, `…_PUBLIC_KEY_CURRENT/PREVIOUS`, `…_MAX_AGE_SECONDS` | Signed SendGrid event webhook (disabled; public verification keys) | | |
| `SENDGRID_INVITATION_SMTP_ENABLED/HOST/PORT/USER/API_KEY`, `SENDGRID_INVITATION_FROM_EMAIL/NAME`, `TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE` | Invitation-only SendGrid SMTP path (disabled) | | API key: S |

### AI
| NAME | Purpose | R | S |
|---|---|---|---|
| `AI_ENABLED`, `VITE_AI_ENABLED`, `AI_PROVIDER` | Master switch (compose default false, template true) and provider (`openai`/`anthropic`/`ollama`) | | |
| `OPENAI_API_KEY` | Provider credential | if AI on | S |
| `OPENAI_CHAT_MODEL`, `OPENAI_EMBEDDING_MODEL`, `OPENAI_BASE_URL`, `EMBEDDING_DIMENSIONS`, `EMBEDDING_BATCH_SIZE`, `CHUNK_SIZE`, `CHUNK_OVERLAP` | Model and RAG chunking parameters | | |
| `AI_MAX_CONCURRENT`, `AI_MAX_REQUESTS_PER_MINUTE`, `AI_TOKEN_BUDGET_PER_DAY` | Cost/abuse ceilings | | |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_CHAT_MODEL`, `ANTHROPIC_BASE_URL`, `OLLAMA_BASE_URL`, `OLLAMA_CHAT_MODEL`, `OLLAMA_EMBEDDING_MODEL` | Alternate providers | | key: S |

### Storage, uploads, malware scan
| NAME | Purpose | R | S |
|---|---|---|---|
| `STORAGE_PROVIDER` | `local` or `s3` | R | |
| `LOCAL_STORAGE_PRODUCTION_ENABLED` | Explicit opt-in for local storage in production | | |
| `UPLOAD_DIR` | Fixed `/app/uploads` | | |
| `MAX_FILE_SIZE_MB`, `STORAGE_BUDGET_HARD_LIMIT_BYTES` | Upload limits/budget | | |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION` | App object-storage credentials (must differ from backup credentials) | if `s3` | secret: S |
| `STORAGE_MIGRATION_SOURCE_RELEASE_SHA`, `STORAGE_MIGRATION_SOURCE_BUCKET_SHA256` | First-cutover storage migration receipt identities | | |
| `CLAMAV_CONNECT_TIMEOUT_MS`, `CLAMAV_SCAN_TIMEOUT_MS`, `CLAMAV_MAX_OUTPUT_BYTES`, `CLAMAV_MAX_SIGNATURE_AGE_HOURS`, `DOCUMENT_MALWARE_MAX_BYTES`, `DOCUMENT_MALWARE_STALE_AFTER_MS`, `DOCUMENT_MALWARE_RECONCILIATION_*` | Scanner tuning (`CLAMAV_HOST/PORT` pinned in compose) | | |
| `MOBILE_ATTACHMENT_PROVIDER`, `…_UPLOAD_ORIGIN`, `…_UPLOAD_HOSTS`, `MOBILE_ATTACHMENT_CAPABILITY_SECRET` | Mobile attachments (all four or none) | | secret: S |

### Mobile push
`MOBILE_PUSH_ENABLED`, `MOBILE_PUSH_CONNECT_TIMEOUT_MS`, `MOBILE_PUSH_REQUEST_TIMEOUT_MS`, `MOBILE_PUSH_APNS_ORIGIN/TEAM_ID/KEY_ID/BUNDLE_ID`, `MOBILE_PUSH_APNS_PRIVATE_KEY` (S), `MOBILE_PUSH_FCM_ORIGIN/TOKEN_URI/PROJECT_ID/CLIENT_EMAIL/PACKAGE_NAME`, `MOBILE_PUSH_FCM_PRIVATE_KEY` (S). Optional; a provider is considered only if any of its variables is non-empty, then all must be valid.

### WhatsApp
`WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN` (S), `WHATSAPP_VERIFY_TOKEN` (S), `WHATSAPP_BUSINESS_ACCOUNT_ID` — optional, passed to backend only.

### Billing
`PADDLE_ENVIRONMENT` (`disabled`), `PADDLE_PAID_CHECKOUT_ENABLED` (`false`), `PADDLE_FINANCE_DECISION`, `PADDLE_TERMS_URL/PRIVACY_URL/REFUND_URL`, `PADDLE_WEBHOOK_SECRET` (S), `PADDLE_{CORE,COMPLETE}_{MONTHLY,ANNUAL}_PRICE_ID` — template only; not in compose environment blocks (consumed by landing/readiness checks).

### Backup / PITR / monitoring
| NAME | Purpose | S |
|---|---|---|
| `BACKUP_OFFSITE_MODE` (`b2` / `owner-mac-pull`), `B2_BUCKET` (R), `B2_REMOTE_NAME`, `B2_ACCOUNT_STORAGE_BUDGET_BYTES`, `B2_REMOTE_RETAIN_DAYS`, `B2_HIDDEN_VERSION_GRACE_DAYS` | Off-site mode and B2 policy (rclone credentials live in an owner-only rclone config, not `.env`) | |
| `BACKUP_GPG_RECIPIENT`, `BACKUP_GPG_ENCRYPTION_SUBKEY_FINGERPRINT`, `BACKUP_SIGNING_FINGERPRINT`, `BACKUP_LOCAL_ENCRYPTION_REQUIRED`, `BACKUP_SIGNED_MANIFEST_REQUIRED` | Pinned fingerprints (public identifiers) | |
| `BACKUP_RETAIN_DAYS`, `BACKUP_SCHEDULED_MAX_SETS`, `BACKUP_PREDEPLOY_MAX_SETS`, `BACKUP_LEGACY_MAX_SETS` | Local retention | |
| `WAL_CONTAINER_DIR`, `WAL_ARCHIVE_MAX_AGE_SECONDS`, `PITR_LOCAL_MAX_AGE_SECONDS`, `WAL_SPOOL_MAX_BYTES`, `PITR_POSTGRES_IMAGE`, `PITR_APP_IMAGE`, `PITR_RTO_MAX_SECONDS` | WAL/PITR parameters (drill images must be `@sha256` pinned) | |
| `SENTRY_DSN`, `VITE_SENTRY_DSN`, `SENTRY_PROBE_URL`, `INDEPENDENT_UPTIME_HEARTBEAT_URL` | Telemetry endpoints (URLs contain tokens) | DSN/probe/heartbeat: S-ish |
| `ALERT_EMAIL_TO`, `ALERT_EMAIL_REQUIRED`, `SENTRY_PROBE_REQUIRED`, `INDEPENDENT_UPTIME_REQUIRED` | Alerting; the three `*_REQUIRED` must be `true` for the schedule installer | |
| `ALERT_REPEAT_INTERVAL_SECONDS` | Minimum seconds between failure mails for the same failure signature (default 21600); a new or changed signature mails at once | |
| `SERVICE_WORKER_PATH`, `CHECK_*`, `BACKUP_MAX_AGE_SECONDS`, `QUEUE_*`, `SENDGRID_MONITOR_MAX_AGE_SECONDS`, `TLS_*`, `LOG_LEVEL`, `LOG_TO_FILE` | Monitor tuning/logging | |

### Edge / build / rate limit / workers
`ACME_EMAIL`, `DNS_PROVIDER`, `DNS_API_TOKEN` (S; Cloudflare), `CLOUDFLARE_PURGE_REQUIRED`; build args `VITE_API_URL`, `VITE_SOCKET_URL`, `VITE_ENABLE_BRANDING`, `VITE_ENABLE_CUSTOM_DOMAINS`; `RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX_GENERAL|AUTH|SENSITIVE` (**dead configuration**: no backend source file reads these names; `index.ts` hard-codes 500 / 20 / 5 per 15 min); `WORKER_{DOCUMENT,DOCUMENT_MALWARE,EMAIL,PDF,PREDICTION}_CONCURRENCY`, `WORKER_READINESS_REQUIRED`; deploy-time `DEPLOY_MIN_FREE_GB`, `DEPLOY_BRANCH`, `DEPLOY_EXPECTED_SHA`, `DEPLOY_APPROVAL_PATH`, `DEPLOY_EVIDENCE_PATH`, `DEPLOY_IMAGE_MANIFEST_PATH` (only the first is meant for `.env`; others are operator inputs and are forbidden in `.env`).

---

## 12. Host verification checklist (read-only commands)

Verified read-only on 2026-11-14; see `_raw/live-infra.md`.

Run as the deploy user on the host, from `/home/nerythdeploy/neryth`, with no `COMPOSE_*`/`DOCKER_*` variables exported. Commands are read-only (queries, status, `stat`, `cat` of non-secret state). **Do not** run `docker inspect <container>` without `--format` or `docker compose config`: both print secrets. Fill the last column; mark any DRIFT.

| # | Fact to verify | Declared in repo | Command | Expect | Verified on host |
|---|---|---|---|---|---|
| 1 | Deployed release SHA marker | `deploy.sh` L100–101 | `cat ~/.local/state/neryth/deployed-sha` | 40-hex; compare with `git rev-parse HEAD` below and with the branch you believe is deployed | `7c7cff49…`; equals `git rev-parse HEAD` and the frontend image label. ✔ matches |
| 2 | Checkout state | clean, on deploy branch | `git -C /home/nerythdeploy/neryth rev-parse HEAD; git -C /home/nerythdeploy/neryth branch --show-current; git -C /home/nerythdeploy/neryth status --porcelain; git -C /home/nerythdeploy/neryth remote -v` | HEAD = marker; empty status (a dirty compose file means a rolled-back deploy); `origin` = the GitHub repo, no DataHost remote | Clean checkout of `codex/security-phase0-20261028` at `7c7cff49` (merge of PR #24, 2026-11-08); HEAD = marker. ✔ matches. Remotes not checked |
| 3 | Is the SHA on which line? | ARCH-01 | `git -C /home/nerythdeploy/neryth merge-base --is-ancestor $(cat ~/.local/state/neryth/deployed-sha) origin/codex/security-phase0-20261028 && echo on-security-phase0; git -C /home/nerythdeploy/neryth merge-base --is-ancestor $(cat ~/.local/state/neryth/deployed-sha) origin/main && echo on-main` (after `git fetch`) | Records whether prod is on `main`, the HEAD line, `ddf6b543`, or none | On the `codex/security-phase0-20261028` line ✔. `main` (`ee017840`) is 686 commits behind that line, so the deployed SHA is not on `main` ✖ differs (ARCH-01, LIVE-10); `merge-base` against `main` was not run, derived from the branch comparison |
| 4 | Running containers and compose conformance | 7 services, restart `always` | `docker compose -f docker-compose.prod.yml ps -a --format 'table {{.Service}}\t{{.State}}\t{{.Health}}\t{{.Image}}\t{{.Ports}}'` | db/redis/clamav/backend/worker/frontend up and healthy (frontend: no health); `wal-archive-init` exited 0; only `frontend` shows `0.0.0.0:80->80, 0.0.0.0:443->443` | 6 services running, all healthy (frontend has no health check by design), `restart=always`; only 80 and 443 listen externally. ✔ matches. The one-shot `wal-archive-init` state was not reported |
| 5 | Image digests vs compose pins | digests in compose | `for i in pgvector/pgvector:0.8.1-pg16 clamav/clamav:1.4.5-debian13-slim redis:7-alpine; do docker image inspect "$i" --format '{{.RepoTags}} {{.RepoDigests}}'; done` ; `docker inspect $(docker compose -f docker-compose.prod.yml ps -q db) --format '{{.Config.Image}} {{.Image}}'` | pgvector digest `33198da2…`, clamav `c730bead…`; note Redis digest (unpinned) | `pgvector 0.8.1-pg16` image in use; digests not compared. not checked |
| 6 | App image identity | label = release SHA | `for s in backend worker frontend; do docker inspect $(docker compose -f docker-compose.prod.yml ps -q $s) --format '{{.Name}} {{.Image}} {{index .Config.Labels "org.opencontainers.image.revision"}}'; done; jq -r '.sha' ~/.local/state/neryth/release-image-digests.json` | label = marker SHA; image IDs match `release-image-digests.json` | Frontend image label = release commit ✔. Backend and worker labels and `release-image-digests.json` not reported. partly checked |
| 7 | Rollback images present | one set `<sha12>` | `docker image ls --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.CreatedSince}}' 'neryth-rollback-*'` | exactly 3 tags | Rollback set present: 3 tags (suffix `3447563401cb`). ✔ matches |
| 8 | Docker/Compose versions | commit msg: Compose 2.40 | `docker --version; docker compose version; lsb_release -ds; uname -r` | Ubuntu 24.04; Compose 2.40.x | Ubuntu 24.04.4 LTS, kernel 6.8.0-147, Docker 29.1.3, Compose 2.40.3. ✔ matches |
| 9 | Listening sockets | only 22 (allowlisted), 80, 443 externally | `sudo ss -tlnp` | 0.0.0.0:80/443 (docker-proxy), sshd on the configured port; nothing on 5432/6379/3001/3310 on a public address | Listeners: 22, 80, 443 (+ loopback); Postgres 5432, Redis 6379 and backend 3001 not published. ✔ matches |
| 10 | UFW | deny incoming; SSH from CIDR list; 80/443 | `sudo ufw status verbose; sudo ufw status numbered` | `Status: active`; default deny (incoming); SSH rule limited to the owner CIDR(s); 80,443 | Active, default deny incoming; 80/443 open to all (v4 and v6) ✔. SSH allowed from 11 individual IPs accumulated over time, several stale ✖ differs from "owner CIDR(s)" (LIVE-15). Origin 80/443 open to any source (LIVE-03) |
| 11 | Docker ingress chain | `NERYTH-INGRESS` in `DOCKER-USER` | `sudo iptables -S DOCKER-USER; sudo iptables -S NERYTH-INGRESS; sudo ip6tables -S NERYTH-INGRESS; systemctl is-active neryth-docker-firewall.service` | jump present; accepts 80/443 + established, drops rest on public interface | `NERYTH-INGRESS` present in `DOCKER-USER`; on `eth0` only established and tcp 80/443 return, everything else DROP; docker firewall unit active. ✔ matches |
| 12 | sshd effective config | `00-neryth-hardening.conf` | `sudo sshd -T \| grep -E '^(port\|passwordauthentication\|kbdinteractiveauthentication\|permitrootlogin\|pubkeyauthentication\|disableforwarding\|allowtcpforwarding\|allowagentforwarding\|x11forwarding\|permittunnel\|gatewayports\|allowusers\|maxauthtries\|clientaliveinterval\|clientalivecountmax) '; ls -l /etc/ssh/sshd_config.d/` | values in §6; no stray `90-neryth-hardening.conf` | `permitrootlogin no`, `passwordauthentication no`, `kbdinteractiveauthentication no`, `allowusers` = deploy user only, `maxauthtries 4`, no X11 or TCP forwarding; 2 authorized keys for the deploy user, none for root. ✔ matches. Other keys and the file listing not reported |
| 13 | fail2ban / baseline timer | jail sshd 1h/10m/5 | `sudo fail2ban-client status sshd; systemctl list-timers neryth-host-baseline.timer --no-pager; systemctl status neryth-host-baseline.service --no-pager \| tail -5` | jail active; baseline last result success | fail2ban `sshd` jail active, 0 bans; `neryth-host-baseline` OK. ✔ matches |
| 14 | Pending security updates / auto-update | unattended-upgrades | `apt list --upgradable 2>/dev/null; cat /etc/apt/apt.conf.d/20auto-upgrades; systemctl is-active unattended-upgrades; ls -l /var/run/reboot-required 2>&1; tail -20 /var/log/unattended-upgrades/unattended-upgrades.log` | no long-pending `-security` items; reboot-required absent or scheduled | `/var/run/reboot-required` present (kernel 6.8.0-149, `libc6`); 40 upgradable packages; unattended-upgrades active for `-security`, `Automatic-Reboot` off. ✖ differs (LIVE-12) |
| 15 | Time sync | chrony | `timedatectl show -p NTPSynchronized --value; chronyc tracking \| head -3` | `yes` | `NTPSynchronized=yes` (chrony). ✔ matches |
| 16 | Disk | monitor warns >80 % | `df -h / /var/lib/docker; docker system df; docker volume ls; sudo du -sh /var/lib/docker/volumes/* 2>/dev/null \| sort -h \| tail; du -sh backups backups/* logs 2>/dev/null` | headroom ≥ 20 GB for builds; sizes of `pgdata`, WAL spool, uploads, backups | 17 of 193 GB used; DB 55 MB; local WAL spool 609 MB; Docker json logs 25 MB. ✔ matches |
| 17 | Memory/CPU/swap | limits 2G/2G/3G | `nproc; free -m; swapon --show; docker stats --no-stream --format 'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}'` | record actual host size; any container near limit; OOM kills: `sudo dmesg -T \| grep -i 'killed process' \| tail` | 4 vCPU, 16 GB RAM (provider panel), 2.5 GB used, no swap; backend 184 MiB of 2 GiB, worker 82 MiB of 2 GiB, clamav 982 MiB of 3 GiB, db 344 MiB, redis 15 MiB, Caddy 21 MiB; 0 OOM kills. ✔ matches. No swap is a note, not drift |
| 18 | Schedule owner | `NERYTH_SCHEDULE_OWNER` | `grep -E '^NERYTH_SCHEDULE_OWNER=' .env; crontab -l; systemctl list-timers 'neryth-*' --all --no-pager` | exactly one of: cron lines for backup/monitor **or** 5 neryth timers (not both) | `NERYTH_SCHEDULE_OWNER=systemd`; no user crontab; `neryth-*` timers present. ✔ matches |
| 19 | Timer/cron last results | §8 | `for u in neryth-monitor neryth-backup neryth-wal-archive neryth-pitr-local neryth-pitr-base; do systemctl show $u.service -p Result -p ExecMainStatus -p ExecMainExitTimestamp; done 2>/dev/null; tail -n 30 logs/monitor.log; tail -n 20 logs/backup.log` | Result=success, recent timestamps | `neryth-backup` OK, `neryth-pitr-local` OK, `neryth-host-baseline` OK ✔. `neryth-monitor` failing since 2026-11-09 (LIVE-01), `neryth-wal-archive` and `neryth-pitr-base` exit 78 every run (LIVE-11). ✖ differs |
| 20 | Evidence markers | §3 | `ls -l --time-style=full-iso ~/.local/state/neryth/; for f in last-backup last-offsite-backup last-wal-archive last-pitr-local last-pitr-base last-monitor-success last-alert-delivery-test; do echo "== $f"; jq -c '.' ~/.local/state/neryth/$f.json 2>/dev/null \| cut -c1-300; done` | `completed_epoch` within freshness budgets (§7) | Latest nightly marker: `offsite_provider="owner-mac-pull-pending"`, `offsite_committed=false`; last acknowledged off-site set is the pre-deploy set of 2026-11-08 14:58Z (acknowledged 15:06Z). ✖ differs (LIVE-01). Other markers not reported |
| 21 | Last backup timestamp and size | nightly/6 h | `ls -lh --time-style=full-iso backups/ \| tail -15; ls backups \| sed -E 's/_[0-9]{8}_[0-9]{6}.*//' \| sort \| uniq -c` | newest set < 7 h (cron) / < 26 h (timer); `.gpg` + `.manifest.json` + `.asc` triplets; plausible size trend | `db_scheduled_*.dump.gpg` (about 4 MB) and `uploads_scheduled_*.tar.gz.gpg` present for every day up to 2026-11-14 00:30. ✔ matches. Manifest and signature triplets not itemised; the uploads archive has stayed about 112 KB (DRILL-03) |
| 22 | Off-site acknowledgement / owner Mac | `owner-mac-pull` | `jq '{offsite_provider, offsite_committed, completed_epoch}' ~/.local/state/neryth/last-backup.json`; on the Mac: `launchctl list \| grep -i neryth; ls -lt ~/NerythOffsiteBackups \| head` | provider `owner-mac-encrypted-pull` and committed true **or** B2 evidence | Host monitor: "Owner-Mac off-site backup: stale (500185 s)", `DATA_PROTECTION_DEGRADED`. Mac log: every pull failed from 2026-11-08 22:25 until a successful pull on 2026-11-14 12:26; after that pull the validation step still failed, so no acknowledgement. ✖ differs (LIVE-01, DRILL-01, DRILL-02) |
| 23 | Restore evidence | none in repo | `ls -l reports/pitr-drill-*.json 2>&1; ls -l ~/NerythOffsiteBackups 2>&1 \| tail -3; grep -ril 'pitr-drill\|restore' logs 2>/dev/null` | any drill receipt and its date (repo has none) | None on the host (no `reports/pitr-drill-*.json`). A logical restore drill was run on the owner Mac on 2026-11-14: signature valid, SHA-256 matches, decrypt OK, `pg_restore` exit 0, 111 tables (`_raw/restore-drill.md`). ✔ new evidence; PITR not drilled (INF-06) |
| 24 | `.env` hygiene (no values printed) | 0600, owner deploy user | `stat -c '%U:%G %a %s %y' .env; ls -la .env* ; grep -E '^(NODE_ENV\|CUTOVER_WRITE_MODE\|CUTOVER_CONTROL_PLANE_COMMISSIONING\|BACKUP_OFFSITE_MODE\|NERYTH_SCHEDULE_OWNER\|STORAGE_PROVIDER\|LOCAL_STORAGE_PRODUCTION_ENABLED\|AI_ENABLED\|AI_PROVIDER\|SELF_REGISTRATION_MODE\|MOBILE_PUSH_ENABLED\|SENDGRID_INVITATION_SMTP_ENABLED\|PADDLE_ENVIRONMENT\|CLOUDFLARE_PURGE_REQUIRED\|ALERT_EMAIL_REQUIRED)=' .env; for k in SENTRY_DSN OPENAI_API_KEY DNS_API_TOKEN TURNSTILE_SECRET_KEY; do grep -q "^$k=." .env && echo "$k set" \|\| echo "$k EMPTY"; done` | `deploy:deploy 600`; flags as intended; presence only for secrets | `.env` mode 0600, owned by the deploy user ✔; two older `.env.bak-*` copies (0600) also present ✖ (LIVE-15). Flags: `NODE_ENV=production`, `CUTOVER_WRITE_MODE=enabled`, `NERYTH_SCHEDULE_OWNER=systemd`, `BACKUP_OFFSITE_MODE=owner-mac-pull`, `STORAGE_PROVIDER=s3`, `AI_PROVIDER=openai`, `SELF_REGISTRATION_MODE=evaluation`, `COOKIE_DOMAIN=.neryth.com`. Presence of secrets not reported |
| 25 | Cutover write gate | default blocked | `docker compose -f docker-compose.prod.yml logs --tail 200 backend \| grep -i 'cutover write mode'` ; `docker compose -f docker-compose.prod.yml exec -T backend printenv CUTOVER_WRITE_MODE` | `enabled` in production use (if `blocked`, sockets/pg-boss/workers are quiesced) | `CUTOVER_WRITE_MODE=enabled` in `.env`. ✔ matches. Backend log line not checked |
| 26 | TLS certificates | Caddy DNS-01 | `echo \| openssl s_client -connect 127.0.0.1:443 -servername app.<domain> 2>/dev/null \| openssl x509 -noout -subject -issuer -dates -ext subjectAltName; docker compose -f docker-compose.prod.yml exec -T frontend sh -c 'find /data/caddy/certificates -name "*.crt" -exec sh -c "echo {}; openssl x509 -noout -enddate -in {}" \;'` | ≥ 7 days validity (ideally ≥ 30); issuer Let's Encrypt; wildcard + app + custom-domain certs | Let's Encrypt certificate at the origin, expires 2027-01-04 (Caddy auto-renew). ✔ matches. Wildcard and custom-domain certificates not itemised |
| 27 | DNS/edge (from any machine) | Cloudflare proxied | `dig +short NS <domain>; dig +short A app.<domain>; dig +short A admin.<domain>; curl -sI https://neryth.com \| grep -i '^cf-ray\|^server'` | Cloudflare anycast addresses, `cf-ray` present, no origin IP exposed | Apex, `www`, `app`, `admin` records proxied by Cloudflare; public responses come through Cloudflare. ✔ matches. `dig` and `cf-ray` output not itemised |
| 28 | Origin lock | non-Cloudflare peers aborted | From a **non-Cloudflare** host you control, only with owner approval: `curl -sk --resolve app.<domain>:443:<origin-ip> https://app.<domain>/api/health -o /dev/null -w '%{http_code}\n'` | connection reset / empty reply (abort) | From a non-Cloudflare IP the TLS handshake completes with a valid certificate, then the HTTP/2 stream is reset (`INTERNAL_ERROR`): L7 bypass blocked. ✔ matches. Port 80 answers 308 to any source and the certificate discloses hostnames (LIVE-03) |
| 29 | PostgreSQL version & settings | PG 16 + pgvector 0.8.1 | `docker compose -f docker-compose.prod.yml exec -T db psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "select version(); select extname\|\|' '\|\|extversion from pg_extension; show max_connections; show shared_buffers; show wal_level; show archive_mode; show archive_command; show archive_timeout; show data_directory;"` (source `POSTGRES_USER`/`POSTGRES_DB` names from `.env` without printing the password) | `PostgreSQL 16.x`; `vector 0.8.1`; archive settings as compose; default `max_connections`/`shared_buffers` (untuned) | PostgreSQL 16.12; extensions `btree_gist`, `pgcrypto`, `vector 0.8.1`; `max_connections=100`, `shared_buffers=128MB` (default), `statement_timeout=0`, `ssl=off`, `wal_level=replica`, `archive_mode=on`. ✔ matches (untuned as declared; LIVE-14, DB-16) |
| 30 | Connections / roles / archiver | least-privilege app role | `… psql … -Atc "select usename, state, count(*) from pg_stat_activity group by 1,2 order by 3 desc; select rolname, rolsuper, rolcreatedb, rolcreaterole from pg_roles where rolname !~ '^pg_'; select archived_count, failed_count, last_archived_time, last_failed_time from pg_stat_archiver; select pg_size_pretty(pg_database_size(current_database()));"` | app role not superuser; `failed_count` 0/stable; connections well below max | 23 of 100 connections in use; archiver 6075 archived, 0 failed; DB size 55 MB; 0 RLS policies. ✔ matches. Role privileges (superuser flags) not reported |
| 31 | WAL spool | ≤ 10 GiB | `docker compose -f docker-compose.prod.yml exec -T db sh -c 'ls /var/lib/postgresql/wal-archive \| wc -l; du -sh /var/lib/postgresql/wal-archive'` ; `scripts/pitr-local-rotate.sh --status` | bounded; if no PITR timer is installed, check growth | 127 WAL files, 609 MB (limit 10 GiB), local rotation healthy; provider shipping disabled by policy, so PITR data exists only on this VPS. ✔ matches (ARCH-03) |
| 32 | Redis auth & persistence | requirepass, AOF | `docker compose -f docker-compose.prod.yml exec -T redis redis-cli ping` (expect `NOAUTH`) ; `docker compose -f docker-compose.prod.yml exec -T redis sh -c 'redis-cli -a "$REDIS_PASSWORD" --no-auth-warning info persistence \| grep -E "aof_enabled\|aof_last_write_status\|loading"; redis-cli -a "$REDIS_PASSWORD" --no-auth-warning info memory \| grep -E "used_memory_human\|maxmemory_human\|maxmemory_policy"'` | unauthenticated ping rejected; `aof_enabled:1`; `noeviction`, 512 MB; do **not** run `CONFIG GET requirepass` | Unauthenticated `PING` returns `NOAUTH`. ✔ matches. AOF and memory settings not reported |
| 33 | Queue state | thresholds §7 | `docker compose -f docker-compose.prod.yml exec -T redis sh -c 'redis-cli -a "$REDIS_PASSWORD" --no-auth-warning --scan --pattern "bull:*:id" '` ; `docker compose -f docker-compose.prod.yml logs --tail 100 worker \| grep -iE 'error\|failed' \| tail` | 4 queues present; low failed counts | Worker and backend logged 0 error-level lines in 24 h ✔. Queue keys and counts not checked |
| 34 | Health endpoints | §10 of architecture doc | `docker compose -f docker-compose.prod.yml exec -T backend wget -qO- http://localhost:3001/api/health/ready; docker compose -f docker-compose.prod.yml exec -T backend wget -qO- http://localhost:3001/api/health/live` | `{"status":"ready"}` / `alive` | `/api/health/ready` returns `{"status":"ready"}`; public `/api/health` returns `{"status":"ok"}`. ✔ matches. `/live` not reported |
| 35 | ClamAV | signatures < 72 h | `docker compose -f docker-compose.prod.yml exec -T clamav clamdscan --version; docker compose -f docker-compose.prod.yml exec -T clamav sh -c 'ls -l --time-style=full-iso /var/lib/clamav/*.c[lv]d'` | recent `daily.c?d` | `daily.cld` dated 2026-11-13. ✔ matches |
| 36 | Docker log volume & rotation | json-file 10m×5 | `cat /etc/docker/daemon.json; docker inspect $(docker compose -f docker-compose.prod.yml ps -q backend) --format '{{.HostConfig.LogConfig}}'` | as declared | json-file rotation `10m × 5` as declared; logs 25 MB. ✔ matches |
| 37 | Backend in-container logs | ephemeral | `docker compose -f docker-compose.prod.yml exec -T backend sh -c 'ls -lh /app/logs; df -h /app/logs'` | confirms logs live in the writable layer | not checked |
| 38 | Mail transport | msmtp configured | `command -v mail sendmail msmtp; ls -l /etc/msmtprc 2>&1; tail -n 5 /var/log/msmtp.log 2>&1` (no content of rc file) | transport present; recent successful alert test (`last-alert-delivery-test.json`) | `msmtp` and `mail` installed ✔; no `/var/log/msmtp.log`, so delivery of degraded-backup alerts to a mailbox could not be confirmed ✖ (the monitor attempts to mail; receipt unverified) |
| 39 | `god-dashboard` served? | no path in repo | `docker compose -f docker-compose.prod.yml exec -T frontend ls /srv; curl -sI https://admin.<domain>/ \| head -5` | `/srv` has only `landing`, `app` | Caddy `/srv` contains only `app` and `landing`; `god-dashboard` not deployed; `admin.` is served by the main SPA bundle. ✔ matches (ARCH-07) |
| 40 | Compose/Caddy drift | repo files | `git -C /home/nerythdeploy/neryth diff --stat HEAD -- docker-compose.prod.yml Caddyfile Dockerfile.backend Dockerfile.frontend; docker compose -f docker-compose.prod.yml exec -T frontend caddy validate --config /etc/caddy/Caddyfile` | no diff; valid | No diff in `docker-compose.prod.yml`, `Caddyfile` or the Dockerfiles against HEAD; `caddy validate` reports valid. ✔ matches |

If any row differs from the "Expect" column, record the actual value and open a drift item against `01_SYSTEM_ARCHITECTURE.md` ARCH-01/02/03.
