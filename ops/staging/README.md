# Neryth staging stack (combined release candidate f5727a20)

Isolated copy of the application next to the live stack on the Hostinger VPS, for testing the candidate
(`release/aday-1217`, `f5727a2024301c79f0208b06e0b08eda0531b6e6` = the old candidate `7ee7435e` + 17 live-test fixes + landing site;
Terms/Privacy version `2026-12-17`) with empty data + test users. Nothing here was run
by its author: every assumption that could not be checked offline is a run-time check in `up.sh` (they stop loudly).

Address: `https://staging.neryth.com:8443`, **no public DNS record, no Cloudflare**. The client resolves the name itself.

## 1. First run (root shell in the Hostinger console, in this order)

```bash
# 1. clone the ops branch (candidate + ops/staging/ only) as the deploy user. The origin URL is reused, not printed.
# (env HOME=...: runuser keeps root's HOME, so git would look for root's config and credentials)
ORIGIN="$(runuser -u nerythdeploy -- env HOME=/home/nerythdeploy git -C /home/nerythdeploy/neryth remote get-url origin)"
runuser -u nerythdeploy -- env HOME=/home/nerythdeploy git clone --quiet --branch ops/staging-20261217 "$ORIGIN" /home/nerythdeploy/neryth-staging
git -C /home/nerythdeploy/neryth-staging rev-parse HEAD     # compare with the ops-branch SHA you were given before you continue
# 2. build + start (20-30 min the first time: full image builds, ClamAV signatures). Safe to close the console.
nohup bash /home/nerythdeploy/neryth-staging/ops/staging/up.sh ALLOW_IP=<YOUR_IP> >/dev/null 2>&1 &
tail -f /home/nerythdeploy/neryth-staging-logs/up-*.log          # progress; the last block is the summary
# 3. add the firewall rule printed at the end of the summary (section 3), then test from the allowed IP.
```
Run `up.sh` when the host is quiet: it first WAITS (max 10 min, then stops with a message) while the live `deploy.sh` holds
`/tmp/neryth-deploy.lock` or one of `neryth-backup`, `neryth-pitr-local`, `neryth-pitr-base`, `neryth-wal-archive` is active
(`IGNORE_LIVE_BUSY=1` skips that), warns if the live monitor's last lines are not "All checks passed", and refuses to start above
load 2.5, below 6.5 GB available memory or 20 GB free disk. It builds only the tree whose ancestor is the expected candidate
(`EXPECTED_CANDIDATE` in `lib.sh`; it logs the full HEAD SHA it builds) and stops otherwise. **Nothing restarts by itself**: every
service has `restart: "no"`, so after a reboot staging stays down (run `up.sh` again; data is kept) and remember `down.sh` when finished.

## 2. Scripts (all `set -Eeuo pipefail`, non-interactive, idempotent, log to `~/neryth-staging-logs/`, never print secrets)

| Script | Purpose |
|---|---|
| `up.sh ALLOW_IP=<ip[,ip]>` | wait for a quiet live host; verify clone = expected candidate + ops only (log the SHA built); generate `.env` (0600); compose isolation audit; build; DB roles + `prisma migrate deploy` + seed; start; gate check from the server; smoke test; live-stack before/after comparison; summary + firewall rule text |
| `status.sh` | staging + live containers, memory, host load, live backend health (docker + its own `/api/health/live`) |
| `allow-ip.sh <ip[,ip]>` | change the allowed client peers: regenerates `generated/allow.caddy`, `caddy validate`, `caddy reload`; prints (never applies) the firewall rules to swap |
| `mail.sh list|show <n>|link <n>|clear` | read the captured e-mail |
| `browse.sh [script.mjs]` | headless Chromium **inside the stack** (candidate backend image has `/usr/bin/chromium` + `puppeteer-core`; nothing to download). Text output only |
| `browse.sh pano.mjs` | dashboard asset view audit (`systems-status` API, system `kind`, 3D room or 2D plan fallback, waiting list, work order opens at the top, kind select, type chips and stable system order on the facility page); PASS/FAIL/SKIP per step, exit 1 on any FAIL; rewrites the kinds of one facility's systems (staging test data) |
| `rehearse-migrate.sh` | migration rehearsal on a throwaway copy of the live DB (section 7) |
| `dbtests.sh [--all-postgres]` | repo Postgres tests against a throwaway Postgres+Redis in containers (section 8) |
| `linuxgates.sh` | the gates a Windows workstation cannot measure (root `check:*`, ops script tests, 17 backend vitest files), in one throwaway container without network; needs the test image from `dbtests.sh` and downloads Alpine's bash/jq/git once |
| `down.sh` | remove everything staging (section 9) |

## 3. Host firewall (approved by Kaan: only his current IP, only 8443; the scripts never touch ufw/iptables)

The live host runs `neryth-docker-firewall`: `DOCKER-USER -> NERYTH-INGRESS` = established, tcp 80/443, **DROP**
everything else on the public interface. The chain sees packets **after DNAT**, so `--dport` would be the container
port; the rule must match the original destination port with conntrack. The staging Caddy listens on **8443 inside the
container too** and is published `0.0.0.0:8443:8443` (IPv4 only); `up.sh` aborts if the rendered compose has any other
published port or a container port other than 8443 (a container port 80/443 would be reachable by everyone through the
existing RETURN rule).

```bash
IF=<public interface>   # the -i value shown by: iptables -S NERYTH-INGRESS
iptables -I NERYTH-INGRESS 1 -i $IF -p tcp -s <YOUR_IP> -m conntrack --ctorigdstport 8443 -j RETURN   # add
iptables -D NERYTH-INGRESS   -i $IF -p tcp -s <YOUR_IP> -m conntrack --ctorigdstport 8443 -j RETURN   # remove
```
IPv6: no rule (ip6tables chain stays DROP). Findings from `scripts/bootstrap-host.sh`:
* `neryth-host-baseline` (daily timer) only runs `iptables -C DOCKER-USER -j NERYTH-INGRESS`, `-C FORWARD -j DOCKER-USER`
  and the service/sshd checks. It does **not** compare chain contents, so the extra rule raises no deviation.
* The rule is **not persistent**: `neryth-docker-firewall` does `iptables -F NERYTH-INGRESS` and rebuilds the chain
  at every run (boot, `systemctl restart neryth-docker-firewall`). After a reboot staging is closed again (fail-safe).
  If it must survive, the clean place is a separate oneshot unit `After=neryth-docker-firewall.service` that runs the
  `-C ... || -I ...` line (and `ExecStop` with `-D`); not installed by these scripts.
* A hairpin test from the server proves nothing about NERYTH-INGRESS, so `up.sh` prints the `docker compose port` mapping
  and the chain counters instead. After you add the rule, the packet counter of the new rule must increase when you connect.

Second layer (always on): Caddy aborts every connection whose TCP peer is not in `generated/allow.caddy`
(`not remote_ip <ALLOW_IP> <tools container>` -> `abort`, a route ordered first). `up.sh` checks it in three separate parts:
(a) Caddy listens on 8443 and the TLS handshake completes (`curl` `time_appconnect` > 0), otherwise it stops with "no handshake";
(b) from the server (127.0.0.1 and its own address, also with a forged `X-Forwarded-For: <allowed ip>`) the non-allowed source is
refused after the handshake (HTTP code 000); if it gets any answer, `up.sh` stops the frontend and fails;
(c) the in-stack tools container (always allowed) must get HTTP 200, otherwise `up.sh` fails (the stack would be unusable).
The frontend healthcheck also verifies that 8443 is listening. Allowed entries are single addresses only (IPv4, or IPv6 with a
prefix of 64 or longer): `0.0.0.0/0`, `/0`..`/31` of IPv4, hostnames, newlines and malformed values are rejected, every entry is checked,
and `allow-ip.sh` restores the previous list if Caddy rejects the new one.

## 4. Using it

* Browser/Playwright from the allowed IP, without DNS or hosts-file edits:
  `chromium --host-resolver-rules="MAP staging.neryth.com <SERVER_PUBLIC_IP>" --ignore-certificate-errors https://staging.neryth.com:8443`
  (Playwright: `launch({args:['--host-resolver-rules=MAP staging.neryth.com <SERVER_PUBLIC_IP>']})` + `ignoreHTTPSErrors:true`).
  TLS is Caddy's internal CA (`tls internal`), hence the certificate flag. Use a private/incognito profile or log out of
  live first: live cookies are `Domain=.neryth.com` and are sent to staging too (same names), staging's own are host-only.
* Terms/Privacy: the combined candidate has **no per-user acceptance field and no login gate** (checked in `schema.prisma`, auth
  routes and `Login.tsx`); the version `2026-12-17` (`SELF_REGISTRATION_LEGAL_VERSIONS`) is only sent and stored at self-registration
  (`SelfServiceEnrollment`). So the seeded users need no acceptance flag, and a "re-accept" user cannot be built (nothing to re-accept
  in this candidate). `flows.mjs` sends `2026-12-17`; if the backend constant changes, change `LEGAL_VERSION` in `browse/flows.mjs`.
* Users (`test-users.json`, e-mail verified, 2FA off, tenant `staging`, plan `pro`):

| Role | E-mail | Password |
|---|---|---|
| SUPER_ADMIN | stg-super-admin@staging.neryth.test | Stg-SuperAdmin-2026-a1 |
| ADMIN | stg-admin@staging.neryth.test | Stg-Admin-2026-b2 |
| MANAGER | stg-manager@staging.neryth.test | Stg-Manager-2026-c3 |
| TECHNICIAN | stg-technician@staging.neryth.test | Stg-Technician-2026-d4 |
| VIEWER | stg-viewer@staging.neryth.test | Stg-Viewer-2026-e5 |
| REQUESTER | stg-requester@staging.neryth.test | Stg-Requester-2026-f6 |

  Data (`demoSeedService`, MARITIME template): facility "MV Demo Star" (MARITIME) + "Main Workshop" (DEFAULT), systems,
  equipment, supplier, inventory, maintenance records, work orders with checklists, certificates. Non-admin roles are
  assigned to both facilities. The platform `AdminUser` (admin console) is not seeded, see limitations.
* Captured mail (nothing leaves the stack): `mail.sh list`, `mail.sh link <n>`, or from the allowed IP
  `https://staging.neryth.com:8443/__stg_mail/list[?to=fragment]` and `/__stg_mail/msg/<n>` (JSON / raw .eml, read-only,
  behind the same gate). All app mail (verification, invitation, reset) goes there.
* `browse.sh flows.mjs`: six roles UI login -> dashboard -> logout (+ console/API error counts, screenshots in volume
  `neryth-staging_shots`), password reset through the captured mail (twice, restores the fixed password), self-registration
  -> verification mail -> link opens. Not covered: invitation join, new-tenant login (see limitations).
  `tests/e2e` is **not** reused: its fixtures require the guarded audit runtime (loopback-only, attested environment).
* Turnstile: frontend is built with Cloudflare's public test site key `1x00000000000000000000AA`, backend uses the test
  secret `1x0000000000000000000000000000000AA`. Source check (`turnstileService.ts`): production only requires a non-empty
  secret + expected hostname(s) + action, it does not reject test keys, **but** it requires the siteverify answer to carry
  `hostname` = expected and `action` = the route's action, which Cloudflare's test secret does not return (documented behaviour,
  not tested here). So `shim/staging-shim.cjs` (loaded with `node --require`, only when `STAGING_SHIM=1`) accepts the documented
  dummy token `XXXX.DUMMY.TOKEN.XXXX` locally; every other token still goes to the real verifier and fails closed. Smoke test
  asserts both.

## 5. Isolation and resources (checked at run time by `audit_compose.py` against `docker compose config`, secrets never printed)

* project `neryth-staging`, clone `/home/nerythdeploy/neryth-staging`, network `neryth-staging_net` (a free 172.29.x.0/24), images
  `neryth-staging-{app,spa,frontend,test}:<sha12>` (live `neryth-app`, `neryth-frontend`, `neryth-rollback-*` untouched),
  volumes all explicitly named `neryth-staging_*` (no `${VAR:-neryth_*}` defaults exist in this file, so no variable can
  bind a live volume), no `container_name`, no docker.sock, no host network, `pull_policy: never` everywhere.
  db/redis/clamav reuse the **images the live containers run** via extra local tags `neryth-staging-db|redis|clamav:<sha12>` (no pull; `docker tag` only
  adds a name; the Postgres/pgvector version is whatever the live db container runs, check it with the `docker inspect` line in the review report).
* `up.sh` snapshots live container IDs, image IDs, start times, restart counts, volumes, networks before and re-compares
  after the build and at the end; any difference stops the run with a diff.
* Memory limits (MiB): db 512, redis 128, clamav 2000, backend 576, worker 768, frontend 96, mailcatch 64 = 4144; the `browser`
  tool container adds 640 while it runs = 4784, under the 5120 MiB budget (`audit_compose.py` fails the run above it). `migrate`/`seed`
  (512 each) run before backend/worker exist. Every service: `restart: "no"` and `oom_score_adj: 500` (the kernel kills staging
  before live when memory runs out); every `docker run` of the rehearsal/test scripts gets `--oom-score-adj 500` too. Live had ~12 GB available.
* Build impact: sequential `docker build` (never parallel from our side) under `ionice -c3 nice -n 19`, which **only lowers the priority
  of the `docker` CLI process: BuildKit runs inside dockerd and is NOT throttled**, so the build does take CPU and disk from the live
  host. What limits the damage is the pre-check (quiet host, monitor green) and the load/memory lines printed before and after the build;
  the goal is not to turn the live monitor red. `--pull=false`, no `--no-cache`, no prune of any kind. The frontend
  uses stock `caddy:2.11.4-alpine` (Dockerfile.frontend.staging) instead of the xcaddy compile. BuildKit cache is shared with
  live but only added to; `down.sh` leaves it (removing it would need `docker builder prune`, which could hit live rollback layers).

## 6. Decisions

* **TLS**: `tls internal` (Caddy local CA). No ACME, no `DNS_API_TOKEN`, nothing from Let's Encrypt/Cloudflare. Cost: clients must
  accept the certificate. Rejected: DNS-01 (needs a Cloudflare zone token + a public record), origin CA (needs the zone).
* **ClamAV**: kept, bounded copy (2400M, 1 CPU, own volume; `up.sh` fills it with a read-only `docker cp` of the live clamav's signature database, because the image's own signatures are older than the product's 72 h limit). Uploads are
  malware-scanned and downloads stay blocked until a clean verdict; the worker waits for ClamAV healthy. Disabling it would
  break the upload/manual flow. Risk: clamd can spike (~2x) while reloading signatures and get OOM-killed (it restarts).
* **Storage**: `STORAGE_PROVIDER=local` + `LOCAL_STORAGE_PRODUCTION_ENABLED=true` + `UPLOAD_DIR=/app/uploads`; no S3_*/B2_*
  variable is set, so nothing can write to live object storage. Live Cloudflare cache purge is only in `deploy.sh`, not run.
* **Admin console: none** (yok). It is the same SPA on host `admin.<APP_DOMAIN>` (backend `isAdminDomain`, required in production);
  that would be `admin.neryth.com` (live name) or `admin.staging.neryth.com` (two labels, no certificate/DNS). SUPER_ADMIN-level
  platform flows (AdminUser, TOTP, passkeys) are therefore untestable here; `SUPER_ADMIN` in the table is a tenant role.
* **Tenant host model**: `APP_DOMAIN=neryth.com` and the test tenant has `subdomain=staging`, so host `staging.neryth.com`
  resolves to it exactly like a production tenant subdomain. Consequence: only this tenant can log in here.
* **E-mail**: `ops/staging/mailcatch` (Node `net`, ~100 lines, runs from the candidate image) accepts any SMTP session and stores `.eml`.
  Source check (`config/email.ts`): production needs `SMTP_HOST`, `SMTP_PASS`, `EMAIL_FROM`; transport is nodemailer, plain
  587-style opportunistic STARTTLS (no `requireTLS`, no certificate pinning on the default profile), so plain port 2525 with AUTH is
  accepted; no sender-domain DNS check. The recipient gate (`emailDeliverability.ts`) drops domains without MX/A records, so the
  preload shim answers MX for `*.test` with the capture server (real DNS for everything else). `TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE=default`
  (startup throws otherwise). Live `SMTP_*`/Resend values are never read.
* **Cookies/CORS on :8443**: cookies are `Secure; HttpOnly; SameSite=Strict`, host-only (`COOKIE_DOMAIN` empty, ports are not part of
  cookie scope); `ALLOWED_ORIGINS=https://staging.neryth.com:8443` is an exact string match against the browser's Origin (which includes
  the port); the SPA calls the API same-origin. `Host`/`X-Forwarded-Host` reach the backend without the port, which is what the tenant
  resolver expects. HSTS is `max-age=3600` (HSTS ignores ports; live's 2 years + preload would pin the whole host). `CUTOVER_WRITE_MODE=enabled`
  is set because production defaults to `blocked` (all writes refused). `up.sh`' smoke test asserts the cookie attributes.

## 7. rehearse-migrate.sh
Streams `pg_dump | pg_restore` (no file on disk) from the live DB container into a throwaway Postgres on an `--internal`
network (no egress, no published port), runs the real `prisma migrate deploy` with the candidate image, prints counts only
(tenants per plan with min/max `maxUsers`, `_prisma_migrations` total/finished/unfinished/rolled_back, pending list, duration),
then boots the image the live backend runs now against the migrated copy (throwaway secrets/Redis, unresolvable SMTP, no
worker) and checks `/api/health/live` + `/ready` + a Prisma read; finally deletes everything and compares the live stack.
Refuses above `REHEARSE_MAX_DB_MB` (4096). Cost on live: one full read of the database through `pg_dump` (a snapshot
transaction with ACCESS SHARE locks, `--lock-wait-timeout=10s`). The `nice` on it is **client-side only**: the live postgres server
does the reading at normal priority, so expect CPU and I/O load on the live database for the whole copy. Waits for deploy/backup/PITR jobs first.

## 8. dbtests.sh
Builds the `builder` stage of `Dockerfile.backend` (cached after `up.sh`; the build itself is not throttled, see section 5),
Postgres without network, Redis and the runner in its namespace (loopback only; Postgres and the runner each `--cpus 1 --cpu-shares 128`,
`--oom-score-adj 500`, runner with `--init` and `timeout -k 30 3000`; leftover containers are removed by label), migrates, grants, then runs the 21-file isolation suite (or all 27 `*.postgres.test.ts` with
`--all-postgres`) serially. Nine files check their own disposable-database contract (sentinels, database-name prefix, role, run nonce, manifest, marked tenants):
they run one by one, each in its own database cut from a migrated template inside the same no-network Postgres, with exactly the
environment its guard asks for (`dbtests/sync-prep.cjs` builds the manifest/tenants for the three mobile-sync suites; the attachment-trigger
suite needs `psql`, so it runs in the test image plus `postgresql16-client`, one small apk download). Output: PASS/FAIL per package.
`rehearse-release.sh` was not wrapped: it needs host Node/npm/prisma and a clean worktree.

## 9. Teardown
`bash /home/nerythdeploy/neryth-staging/ops/staging/down.sh` (`KEEP_CLONE=1` keeps the clone/.env). Removes containers, volumes
(all staging data), network, `neryth-staging-*` images, then the clone; verifies nothing staging-named remains and the live
snapshot is unchanged. Then delete the firewall rule (section 3). Logs stay in `~/neryth-staging-logs` (mode 0600, no secrets are
printed; migrate error output is filtered of `DETAIL`/`Key (` lines, which could carry row values).

## 10. Known limitations / not verified
* Passkeys/WebAuthn exist only for the admin console (none here). Cookie clash with live `.neryth.com` cookies if the same browser
  profile is used. QR/scan links are built as `https://{subdomain}.neryth.com/...` (no port, unresolvable) so QR deep links do not work.
* Self-registration works up to the verification mail; the new tenant cannot log in on this host (its subdomain differs).
* Mobile app: its API origin is a build-time `EXPO_PUBLIC_NERYTH_API_ORIGIN`; not examined or supported by this stack.
* Not run anywhere: no Docker on the authoring machine. `bash -n` and Python/Node syntax were checked; `shellcheck` was not installed.
  `caddy validate` of `Caddyfile.staging`, `docker compose config` and the whole `up.sh` flow are first exercised on the server.
  The `client`-less `remote_ip` gate relies on Docker preserving the source IP for published ports (it does with iptables DNAT; with
  the userland proxy, local sources appear as the bridge gateway, which is not allowed either).
* `up.sh` copies the live ClamAV signatures into the staging volume (`status.sh` prints their age; above 72 h the product refuses scans, which would mean the live database is stale too); it waits up to 7 min for it and starts the `worker` afterwards (if ClamAV is still
  not healthy it warns and leaves the worker stopped: login and dashboards work, uploads/queued mail wait).
* Known limits, deliberately not fixed (cost more than the risk): (K11) the clone contains the live deploy tooling
  (`scripts/deploy.sh`, `docker-compose.prod.yml` with `neryth_*` volume defaults): **never run a deploy or `docker compose -f docker-compose.prod.yml`
  command inside this clone**. (K12) the scripts follow the tip of branch `ops/staging-20261217`, only the application tree is pinned to the
  expected candidate SHA; compare `git rev-parse HEAD` with the SHA you were given. (K7) live cookies (`Domain=.neryth.com`) are sent to
  staging too: use a private window. (K10) every `down.sh` + `up.sh` cycle copies ~300 MB of ClamAV signatures on the host (no download). (K8) `lib.sh` reads `iptables -L NERYTH-INGRESS` (read-only, takes the xtables lock, may use `sudo -n`);
  nothing is ever added or deleted. Staging containers reach the internet through NAT (the app's Turnstile call is
  shimmed for the dummy token only). Base images: the host's image store lists node/caddy but
  their content is not local (the live deploy prunes it), so BuildKit fetches the base layers from the registry exactly as every live
  deploy build does. `up.sh` refuses to build unless every registry `FROM` in the Dockerfiles it uses is pinned by digest.

## 11. Later, optional: Cloudflare proxied path (when Kaan is in the right account)
Not used by default. Steps, each with its revert: (1) DNS: proxied `A staging -> <server IP>` (revert: delete the record);
(2) Configuration Rule for host `staging.neryth.com`, SSL = Full (Caddy's internal cert is not publicly trusted; revert: delete the rule);
(3) WAF custom rule `http.host eq "staging.neryth.com" and ip.src ne <ALLOW_IP>` -> Block (revert: delete); (4) add the hostname to the
Turnstile widget (revert: remove it) and rebuild with that site key; (5) Cache Rule: bypass for the host. In `Caddyfile.staging` add the
`servers { trusted_proxies static <Cloudflare ranges from the live Caddyfile> ; trusted_proxies_strict ; client_ip_headers CF-Connecting-IP }`
block, change the gate to `client_ip`, and add the host rule `not remote_ip <Cloudflare ranges>` -> abort. The firewall rule would then
allow Cloudflare ranges instead of one IP. Cloudflare must also be configured to proxy port 8443 (it is on its supported list).
