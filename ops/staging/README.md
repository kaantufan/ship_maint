# Neryth staging stack (release candidate 7ee7435e)

Isolated copy of the application next to the live stack on the Hostinger VPS, for testing the candidate
(`feat/paket-fiyat`, `7ee7435eeccf6f0263e6e09887dfd2c88e0ca31f`) with empty data + test users. Nothing here was run
by its author: every assumption that could not be checked offline is a run-time check in `up.sh` (they stop loudly).

Address: `https://staging.neryth.com:8443`, **no public DNS record, no Cloudflare**. The client resolves the name itself.

## 1. First run (root shell in the Hostinger console, in this order)

```bash
# 1. clone the ops branch (candidate + ops/staging/ only) as the deploy user. The origin URL is reused, not printed.
ORIGIN="$(runuser -u nerythdeploy -- git -C /home/nerythdeploy/neryth remote get-url origin)"
runuser -u nerythdeploy -- git clone --quiet --branch ops/staging-20261217 "$ORIGIN" /home/nerythdeploy/neryth-staging
# 2. build + start (20-30 min the first time: full image builds, ClamAV signatures). Safe to close the console.
nohup bash /home/nerythdeploy/neryth-staging/ops/staging/up.sh ALLOW_IP=<YOUR_IP> >/dev/null 2>&1 &
tail -f /home/nerythdeploy/neryth-staging-logs/up-*.log          # progress; the last block is the summary
# 3. add the firewall rule printed at the end of the summary (section 3), then test from the allowed IP.
```
Run `up.sh` when the host is quiet: it refuses to start above load 2.5, below 6.5 GB available memory or 20 GB free disk.

## 2. Scripts (all `set -Eeuo pipefail`, non-interactive, idempotent, log to `~/neryth-staging-logs/`, never print secrets)

| Script | Purpose |
|---|---|
| `up.sh ALLOW_IP=<ip[,ip]>` | verify clone = candidate + ops only; generate `.env` (0600); compose isolation audit; build; DB roles + `prisma migrate deploy` + seed; start; gate check from the server; smoke test; live-stack before/after comparison; summary + firewall rule text |
| `status.sh` | staging + live containers, memory, host load, live backend health (docker + its own `/api/health/live`) |
| `allow-ip.sh <ip[,ip]>` | change the allowed client peers: regenerates `generated/allow.caddy`, `caddy validate`, `caddy reload`; prints (never applies) the firewall rules to swap |
| `mail.sh list|show <n>|link <n>|clear` | read the captured e-mail |
| `browse.sh [script.mjs]` | headless Chromium **inside the stack** (candidate backend image has `/usr/bin/chromium` + `puppeteer-core`; nothing to download). Text output only |
| `rehearse-migrate.sh` | migration rehearsal on a throwaway copy of the live DB (section 7) |
| `dbtests.sh [--all-postgres]` | repo Postgres tests against a throwaway Postgres+Redis in containers (section 8) |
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
(`not remote_ip <ALLOW_IP> <tools container>` -> `abort`, a route ordered first). `up.sh` verifies from the server
(127.0.0.1 and its own public address) that such a peer gets no HTTP answer; if it does, it stops the frontend and fails.

## 4. Using it

* Browser/Playwright from the allowed IP, without DNS or hosts-file edits:
  `chromium --host-resolver-rules="MAP staging.neryth.com <SERVER_PUBLIC_IP>" --ignore-certificate-errors https://staging.neryth.com:8443`
  (Playwright: `launch({args:['--host-resolver-rules=MAP staging.neryth.com <SERVER_PUBLIC_IP>']})` + `ignoreHTTPSErrors:true`).
  TLS is Caddy's internal CA (`tls internal`), hence the certificate flag. Use a private/incognito profile or log out of
  live first: live cookies are `Domain=.neryth.com` and are sent to staging too (same names), staging's own are host-only.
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
  db/redis/clamav reuse the **images the live containers run** via extra local tags `neryth-staging-db|redis|clamav:<sha12>` (no pull, same pgvector 0.8.1 build as live; `docker tag` only adds a name).
* `up.sh` snapshots live container IDs, image IDs, start times, restart counts, volumes, networks before and re-compares
  after the build and at the end; any difference stops the run with a diff.
* Memory limits (MiB): db 640, redis 128, clamav 2400, backend 640, worker 1024, frontend 128, mailcatch 64 = 5024 (about
  4.9 GiB); the `browser` tool container adds up to 768 while running. Live had ~12 GB available.
* Build impact: sequential `docker build` under `ionice -c3 nice -n 19` (this only lowers the CLI's own priority, dockerd's
  work is not throttled: expect the live host to feel it), `--pull=false`, no `--no-cache`, no prune of any kind. The frontend
  uses stock `caddy:2.11.4-alpine` (Dockerfile.frontend.staging) instead of the xcaddy compile. BuildKit cache is shared with
  live but only added to; `down.sh` leaves it (removing it would need `docker builder prune`, which could hit live rollback layers).

## 6. Decisions

* **TLS**: `tls internal` (Caddy local CA). No ACME, no `DNS_API_TOKEN`, nothing from Let's Encrypt/Cloudflare. Cost: clients must
  accept the certificate. Rejected: DNS-01 (needs a Cloudflare zone token + a public record), origin CA (needs the zone).
* **ClamAV**: kept, bounded copy (2400M, 1 CPU, own volume, own signature download ~300 MB on first start). Uploads are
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
Refuses above `REHEARSE_MAX_DB_MB` (4096). Cost on live: one niced snapshot read of the database.

## 8. dbtests.sh
Builds the `builder` stage of `Dockerfile.backend` (cached after `up.sh`), Postgres without network, Redis and the runner in
its namespace (loopback only), migrates, grants, then runs the 21-file isolation suite (or all 27 `*.postgres.test.ts` with
`--all-postgres`) serially. Tests that need extra sentinel variables may skip or fail; the summary lists files only.
`rehearse-release.sh` was not wrapped: it needs host Node/npm/prisma and a clean worktree.

## 9. Teardown
`bash /home/nerythdeploy/neryth-staging/ops/staging/down.sh` (`KEEP_CLONE=1` keeps the clone/.env). Removes containers, volumes
(all staging data), network, `neryth-staging-*` images, then the clone; verifies nothing staging-named remains and the live
snapshot is unchanged. Then delete the firewall rule (section 3). Logs stay in `~/neryth-staging-logs` (no secrets).

## 10. Known limitations / not verified
* Passkeys/WebAuthn exist only for the admin console (none here). Cookie clash with live `.neryth.com` cookies if the same browser
  profile is used. QR/scan links are built as `https://{subdomain}.neryth.com/...` (no port, unresolvable) so QR deep links do not work.
* Self-registration works up to the verification mail; the new tenant cannot log in on this host (its subdomain differs).
* Mobile app: its API origin is a build-time `EXPO_PUBLIC_NERYTH_API_ORIGIN`; not examined or supported by this stack.
* Not run anywhere: no Docker on the authoring machine. `bash -n` and Python/Node syntax were checked; `shellcheck` was not installed.
  `caddy validate` of `Caddyfile.staging`, `docker compose config` and the whole `up.sh` flow are first exercised on the server.
  The `client`-less `remote_ip` gate relies on Docker preserving the source IP for published ports (it does with iptables DNAT; with
  the userland proxy, local sources appear as the bridge gateway, which is not allowed either).
* First start downloads ClamAV signatures; `worker` stays unhealthy until then (login, dashboards work; uploads/mail jobs wait).

## 11. Later, optional: Cloudflare proxied path (when Kaan is in the right account)
Not used by default. Steps, each with its revert: (1) DNS: proxied `A staging -> <server IP>` (revert: delete the record);
(2) Configuration Rule for host `staging.neryth.com`, SSL = Full (Caddy's internal cert is not publicly trusted; revert: delete the rule);
(3) WAF custom rule `http.host eq "staging.neryth.com" and ip.src ne <ALLOW_IP>` -> Block (revert: delete); (4) add the hostname to the
Turnstile widget (revert: remove it) and rebuild with that site key; (5) Cache Rule: bypass for the host. In `Caddyfile.staging` add the
`servers { trusted_proxies static <Cloudflare ranges from the live Caddyfile> ; trusted_proxies_strict ; client_ip_headers CF-Connecting-IP }`
block, change the gate to `client_ip`, and add the host rule `not remote_ip <Cloudflare ranges>` -> abort. The firewall rule would then
allow Cloudflare ranges instead of one IP. Cloudflare must also be configured to proxy port 8443 (it is on its supported list).
