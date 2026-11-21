# Live infrastructure observations — 2026-11-14 (read-only)

Collected by the lead auditor. Sources: public HTTP GETs, Cloudflare dashboard (read-only), Hostinger hPanel (read-only).
No setting was changed. SSH was blocked at first (UFW source allowlist) and became available after the owner allowed the current IP; host-verified facts are in their own section.

## Access obtained

| Surface | Access | Result |
|---|---|---|
| GitHub repo `kaantufan/ship_maint` | git over HTTPS (read) | OK. Private repo (unauthenticated API → 404). `gh` CLI authenticated (scopes `repo`, `workflow`). |
| Production host SSH (`neryth-hostinger`, port 22) | key auth | Initially blocked (TCP timeout: UFW allowlists SSH by source IP and the owner's egress IP is dynamic); OK after the owner added the IP. Read-only use. |
| Cloudflare dashboard | owner's Chrome session | OK, read-only inspection. |
| Hostinger hPanel | owner's Chrome session | OK, read-only inspection. Root "Web konsolu" deliberately not used. |

## Hostinger VPS (hPanel)

- Plan KVM 4: 4 vCPU, 16 GB RAM, 200 GB disk, Frankfurt (DE). Ubuntu 24.04 LTS. Uptime 27 d 17 h.
- Last 24 h: CPU 3 %, memory 16 %, disk 17 / 200 GB, traffic in 10 MB / out 4.6 MB. Month bandwidth 14 GB / 16 TB.
- hPanel firewall rules: **0** (host protection is UFW only).
- Snapshots & backups: 2 objects; provider backup schedule **weekly** (daily auto-backup is a paid add-on, not enabled).
- Malware scanner: on.
- Plan expiry **2026-12-05**, auto-renew **on**.
- hPanel exposes "reset root password" and a root web console → the Hostinger account is a root-equivalent credential.

## Cloudflare zone `neryth.com` (Free plan)

DNS (18 records):
- `A` apex, `www`, `app`, `admin` → origin IP, all **proxied**.
- `CAA 0 issue "letsencrypt.org"` (comment: Caddy origin cert issuance).
- SendGrid domain authentication CNAMEs under `invites.neryth.com`, DNS-only.
- `MX` → Cloudflare Email Routing, SPF TXT includes `_spf.mx.cloudflare.net`, DKIM `cf2024-1._domainkey`.
- `_dmarc.neryth.com` and `_dmarc.invites.neryth.com`: **`p=none`** (dashboard shows a warning on both).
- `neryth-staging-c5a28a25e410.neryth.com` → Cloudflare Tunnel (proxied). Tunnel status **Inactive, 0 replicas, no routes**; hostname returns HTTP 530.

SSL/TLS: mode **Full (strict)**; Universal cert `*.neryth.com, neryth.com` active (expires 2027-01-16) + backup cert; minimum TLS **1.2**; TLS 1.3 on; Always Use HTTPS on; Cloudflare-level HSTS not enabled (origin sends HSTS itself); CT monitoring alerts active (1 recipient). Origin certificates: none (origin uses Let's Encrypt via Caddy DNS challenge). **Authenticated Origin Pulls: off** (global and zone).

Security: 1 custom rule "Block common exploit probes" (Block; 542 events in the displayed window); 1 rate-limiting rule "Protect authentication endpoints" (hosts `app`, `admin`; Block; 0 events) — the Free plan allows only this one; Cloudflare managed (free) ruleset and HTTP DDoS protection always on; **Bot Fight Mode on**; Browser Integrity Check on; Email obfuscation on; AI Labyrinth off; Hotlink protection off. No IP access rules seen.

Zero Trust / Access: **not configured** for the zone (`admin.neryth.com` is not behind Cloudflare Access).

Caching: no Cache Rules, no Cache Response Rules. Rules: no redirect/page rules observed (overview shows templates only).

Account: single member, Super Admin, **2FA on**. No account API tokens.

## Public HTTP observations

| Host | Result |
|---|---|
| `https://neryth.com/` | 200 via Cloudflare. CSP `default-src 'none'` + self-only sources, `frame-ancestors 'none'`, HSTS `max-age=63072000; includeSubDomains; preload`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, Referrer-Policy, Permissions-Policy. `Cache-Control: no-store…` on HTML. `robots.txt`: `Allow: /` + sitemap. |
| `https://www.neryth.com/` | 301 → apex. |
| `https://app.neryth.com/` | 200. Nonce-based CSP (`script-src 'self' 'nonce-…'` + Cloudflare Insights/Turnstile), `style-src 'self' 'unsafe-inline'`, HSTS preload, `X-Frame-Options: DENY`, `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet`. `robots.txt`: `Disallow: /`. `/api/health` → `{"status":"ok"}` (no version/commit disclosed). |
| `https://admin.neryth.com/` | 200. Same header set as app, `X-Robots-Tag: noindex, nofollow`. |
| `admin.neyth.com` (address given in the brief) | TLS "unrecognized name" — **not a Neryth host**; the correct admin host is `admin.neryth.com`. `neyth.com` is a different domain. |
| `api.neryth.com` | No DNS record (API is served under `app.neryth.com/api`). |
| Direct origin `:443` with `Host: app.neryth.com` from a non-Cloudflare IP | TLS handshake completes with a valid certificate, then the HTTP/2 stream is reset (`INTERNAL_ERROR`) — consistent with the Caddy `cloudflare_origin_only` → `abort` guard (`Caddyfile:166-177`). **L7 origin bypass is blocked.** |
| Direct origin `:80` | 308 redirect (served to any source). |
| `security.txt` | The `app.neryth.com` version lists a `security@` mailbox, `https://neryth.com/security` and `/security/hall-of-fame`; the `neryth.com` version lists a different contact. The two files disagree. |

## Host verification over SSH (added later the same day, read-only)

The owner added the current egress IP to UFW, after which key-based SSH as the deploy user worked. Only read-only commands were run; no file, service, firewall rule or database row was changed, and no secret/env value was read.

| Fact | Declared in repo | Verified on host |
|---|---|---|
| OS / kernel | Ubuntu 24.04 | Ubuntu 24.04.4 LTS, kernel 6.8.0-147; uptime 27 d. **`/var/run/reboot-required` present** (new kernel 6.8.0-149, `libc6`); 40 upgradable packages. Unattended-upgrades active for `-security`, `Automatic-Reboot` not enabled. |
| Deployed code | `scripts/deploy.sh` from the release branch | `~/neryth` is a clean checkout of `codex/security-phase0-20261028` at **`7c7cff49`** (merge of PR #24, 2026-11-08). Frontend image label `org.opencontainers.image.revision` = same commit. Branch tip `53d6ee9f` is 6 commits ahead; the difference is 67 `mobile/` files, one backend smoke **test** and one mobile e2e JSON → **no runtime drift for web/API**. |
| Containers | 6 services in `docker-compose.prod.yml` | 6 running, all healthy: frontend (Caddy), backend, worker, db (`pgvector 0.8.1-pg16`), redis 7-alpine, clamav 1.4.5. `restart=always` on all. Compose project lists `.rollback-e1f9533e.compose.yml` + override among its config files (left from the last deploy's rollback wiring). |
| Published ports | 80, 443 only | Listeners: 22, 80, 443 (+ loopback). Postgres 5432 / Redis 6379 / backend 3001 are **not** published. |
| Container hardening | — | backend/worker: `user=node`, memory limit 2 GiB, **no** read-only rootfs / `cap_drop` / `no-new-privileges`. frontend(Caddy), db, redis: default user, no hardening options, no memory limit. clamav: uid 1000, read-only rootfs, `cap_drop=ALL`, `no-new-privileges`, 3 GiB. |
| UFW | deny incoming; 22 from `sshAllowedCidrs`; 80/443 open | Active, default deny incoming. 22/tcp allowed from **11 individual IPs** accumulated over time (several stale). 80/443 allowed from anywhere (v4+v6). |
| sshd | key-only, no root | `permitrootlogin no`, `passwordauthentication no`, `kbdinteractiveauthentication no`, `allowusers` = deploy user only, `maxauthtries 4`, no X11/TCP forwarding. 2 authorized keys for the deploy user, none for root. Root has a password set (usable only via the hPanel console). Deploy user has **passwordless sudo + docker group** (root-equivalent). |
| fail2ban / chrony / docker firewall unit | enabled | all active; sshd jail present, 0 bans. |
| TLS at origin | Caddy + Let's Encrypt (DNS challenge) | Let's Encrypt cert, expires 2027-01-04 (auto-renew by Caddy). |
| PostgreSQL | 16 + pgvector | 16.12; `max_connections=100` (23 in use); **`shared_buffers=128MB`** (default, on a 16 GB host); **`statement_timeout=0`**; `ssl=off` (private Docker network only); DB size 55 MB; extensions `btree_gist`, `pgcrypto`, `vector 0.8.1`; **0 RLS policies**. |
| Redis | password required | unauthenticated `PING` → `NOAUTH`. |
| Scheduled jobs | systemd timers | `neryth-backup` (daily 00:30, **OK**), `neryth-pitr-local` (daily, **OK**), `neryth-host-baseline` (**OK**), `neryth-monitor` (5 min, **failing since 2026-11-09**), `neryth-wal-archive` (hourly, **failing — exit 78**), `neryth-pitr-base` (**failing — exit 78**). No user crontab. |
| Local backups | encrypted daily dumps | `db_scheduled_*.dump.gpg` (≈4 MB) and `uploads_scheduled_*.tar.gz.gpg` present for every day up to 2026-11-14 00:30. |
| Off-site backup | owner-Mac pull every 30 min (launchd) | **STALE.** Host monitor: "Owner-Mac off-site backup: stale (500185 s ≈ 5.8 days)", state `DATA_PROTECTION_DEGRADED`. Mac-side log: last successful pull 2026-11-08 22:25; every run since then fails with `ssh: connect … port 22: Operation timed out`. |
| Secrets at rest on host | `.env` 0600 | `.env` 0600 plus two older `.env.bak-*` copies (0600) in the deploy dir. Contents not read. |
| Seeded accounts (AUTHN-06 / APP-01) | seed not run by deploy script | Verified with a counts-only query: seeded platform-admin account **absent**; `@demo.com` users **0**. 2 platform admins exist, **1 has TOTP not enabled**. 56 companies / 74 users (owner states all are test accounts). |
| Disk / memory | — | 17 GB of 193 GB used; 2.5 GB of 16 GB RAM used; **no swap**. Docker json-file logs 25 MB (rotation `10m × 5` as declared). Container memory: backend 184 MiB / 2 GiB, worker 82 MiB / 2 GiB, clamav 982 MiB / 3 GiB, db 344 MiB, redis 15 MiB, Caddy 21 MiB. 0 OOM kills in `dmesg`. |
| Release marker | `~/.local/state/neryth/deployed-sha` | `7c7cff49…` = `git rev-parse HEAD` = frontend image label. No diff in `docker-compose.prod.yml`, `Caddyfile`, Dockerfiles vs HEAD; `caddy validate` → valid. Rollback image set present (3 tags, `3447563401cb`). Docker 29.1.3, Compose 2.40.3. |
| Docker ingress chain | `NERYTH-INGRESS` in `DOCKER-USER` | Present: on `eth0` only established + tcp 80/443 return, everything else DROP. |
| Time sync | chrony | `NTPSynchronized=yes`. |
| Non-secret runtime flags | `.env` | `NODE_ENV=production`, `CUTOVER_WRITE_MODE=enabled`, `NERYTH_SCHEDULE_OWNER=systemd`, `BACKUP_OFFSITE_MODE=owner-mac-pull`, `STORAGE_PROVIDER=s3`, `AI_PROVIDER=openai`, `SELF_REGISTRATION_MODE=evaluation`, `COOKIE_DOMAIN=.neryth.com`. `.env` is `0600`, owned by the deploy user. |
| WAL / PITR | `archive_mode=on` | `wal_level=replica`, `archive_mode=on`, archiver 6075 archived / 0 failed; local WAL spool 127 files / 609 MB (local rotation healthy). Provider (off-host) WAL shipping is disabled by policy → **PITR data exists only on the same VPS**. |
| Backup markers | `last-backup.json` | Latest nightly backup marker: `offsite_provider="owner-mac-pull-pending"`, `offsite_committed=false`. Last acknowledged off-site set: `predeploy` of 2026-11-08 14:58Z (acknowledged 15:06Z). |
| Restore evidence | none in repo | No `reports/pitr-drill-*.json` on host either → **no restore drill evidence anywhere**. |
| Health | `/api/health/ready` | `{"status":"ready"}`. Backend and worker logged 0 error-level lines in the last 24 h. |
| ClamAV signatures | < 72 h | `daily.cld` dated 2026-11-13 (fresh). |
| Alert mail transport | msmtp | `msmtp` and `mail` installed; no `/var/log/msmtp.log` → delivery of the degraded-backup alerts to a mailbox could not be confirmed. |
| Admin SPA | `god-dashboard/` | Caddy `/srv` contains only `app` and `landing` → `god-dashboard` is **not deployed**; `admin.neryth.com` is served by the main SPA bundle. |

## Findings from live inspection

| ID | Severity | Class | Finding | Status |
|---|---|---|---|---|
| LIVE-01 | **High** | Confirmed | **Off-site backups have been stale since 2026-11-08 22:25 (~6 days).** The only off-site copy is pulled by the owner's Mac over SSH; SSH is allowlisted by source IP in UFW and the owner's IP is dynamic, so every pull since then timed out. During that window all current backups lived only on the production VPS itself. The monitor detected it (`DATA_PROTECTION_DEGRADED`) and mailed through the local transport, but nothing was acted on. Root cause is architectural: a backup path that depends on a manually maintained IP allowlist. The owner re-allowed the current IP on 2026-11-14, which should let the next pull succeed — it will break again at the next IP change. | IDENTIFIED — durable fix REQUIRES APPROVAL (provider off-site mode or a VPN/overlay for the pull) |
| LIVE-11 | Medium | Confirmed | Three systemd units are permanently failed: `neryth-wal-archive` and `neryth-pitr-base` exit 78 every run because `BACKUP_OFFSITE_MODE` is not `b2` (provider archival intentionally disabled by the "zero-cost owner-Mac" policy, but the timers are still installed), and `neryth-monitor` exits 1 because of LIVE-01. Permanent red units hide real failures. | IDENTIFIED — fix in `scripts/install-production-schedules.sh` REQUIRES APPROVAL |
| LIVE-12 | Medium | Confirmed | Pending reboot for a kernel + `libc6` security update (27 days uptime, 40 upgradable packages); automatic reboot is disabled, so kernel fixes never become active without a manual maintenance window. | REQUIRES APPROVAL (reboot = downtime) |
| LIVE-13 | Medium | Confirmed | One of the two platform-admin accounts has TOTP not enabled. Per AUTHN-06, a never-enrolled admin can complete TOTP enrolment with the password alone, so that account is single-factor today. | IDENTIFIED — owner to enrol or deactivate |
| LIVE-14 | Low | Confirmed | PostgreSQL runs with default `shared_buffers=128MB` on a 16 GB host and `statement_timeout=0`. No impact at 55 MB, but a runaway query has no ceiling. | RECOMMENDATION ONLY |
| LIVE-15 | Low | Confirmed | UFW SSH allowlist holds 11 single-IP entries, most of them stale ISP addresses that now belong to other subscribers; two stale `.env.bak-*` secret copies sit in the deploy directory. | REQUIRES APPROVAL (cleanup on host) |
| LIVE-16 | Low | Confirmed | Only ClamAV is container-hardened; backend, worker, Caddy, Postgres and Redis run without read-only rootfs, `cap_drop` or `no-new-privileges`, and Caddy/db/redis have no memory limit (matches INF-02). | REQUIRES APPROVAL (compose is a protected file) |
| LIVE-02 | Medium | Confirmed | DMARC policy is `p=none` on `neryth.com` and `invites.neryth.com`: spoofed mail claiming to be Neryth (invitations, password resets) is not rejected by receivers. | REQUIRES APPROVAL (DNS change) |
| LIVE-03 | Medium | Architectural risk | Origin accepts TCP 80/443 from any source (UFW `allow 80/tcp`, `allow 443/tcp`; `scripts/bootstrap-host.sh:628-629`); Cloudflare-only is enforced at L7 by Caddy `abort`, and Authenticated Origin Pulls is off. The origin still completes TLS for anyone (the certificate discloses the hostnames → origin IP is discoverable) and is exposed to L3/L4 floods that bypass Cloudflare. | REQUIRES APPROVAL (firewall = owner action) |
| LIVE-04 | Medium | Architectural risk | `admin.neryth.com` (platform operator plane) is reachable by the whole internet; no Cloudflare Access / IP restriction in front of it. Protection is application login only. | REQUIRES APPROVAL |
| LIVE-05 | Low | Confirmed | Dangling staging DNS record `neryth-staging-c5a28a25e410.neryth.com` → inactive tunnel (HTTP 530). Stale attack surface. | REQUIRES APPROVAL (DNS change) |
| LIVE-06 | Low | Confirmed | Two different `security.txt` policies (app vs landing); the app one advertises a mailbox and `/security` pages whose existence was not confirmed. | IDENTIFIED |
| LIVE-07 | Medium | Architectural risk | Single points of failure in the control plane: one Cloudflare super-admin identity (a consumer mailbox), one Hostinger account with root-reset/console power, one VPS. Provider backups are weekly only (the repo's own encrypted offsite backup design must carry the RPO — unverified without SSH). | RECOMMENDATION ONLY |
| LIVE-08 | Low | Potential | Bot Fight Mode is on for the whole zone and cannot be scoped on the Free plan; it can challenge non-browser clients of `app.neryth.com/api` (mobile app, API-key/Zapier integrations). Needs a check of Cloudflare security events for challenged `/api/` requests. | IDENTIFIED — needs verification |
| LIVE-09 | Info | Confirmed | VPS plan expires 2026-12-05; auto-renew is on. Confirm the payment method is valid — expiry would take production down. | RECOMMENDATION ONLY |
| LIVE-10 | Info | Confirmed | `main` (ee017840, 2026-10-04) is 686 commits behind `codex/security-phase0-20261028` (53d6ee9f, 2026-11-08), which contains PRs #19–#27. The deployable line is not `main`. The deployed commit could not be confirmed without SSH (`/api/health` discloses no version — good for security, but drift can only be checked on the host). | IDENTIFIED |
