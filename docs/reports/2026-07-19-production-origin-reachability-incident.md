# Production origin reachability incident

Local date: 2026-07-19 (Europe/Istanbul)
Latest evidence time: 2026-07-19T02:13:56Z
Mode: read-only recovery audit; no restart, deploy, DNS change, firewall change, queue mutation, or provider power action

## Status

**ORIGIN RECOVERED — release remains blocked on root-cause uncertainty and credential-rotation completion.**

The origin recovered without a Codex-initiated provider or host action. At `2026-07-19T00:04:55Z`, SSH became reachable and the host reported only about two minutes of uptime, so the recovery coincided with a reboot or equivalent host restart outside this task. The public root and `/api/health` now return HTTP 200, and all five production containers are running; backend, worker, Redis, and PostgreSQL report healthy. The earlier outage root cause is still unknown.

## Evidence

- Public DNS still resolves `neryth.com` to Cloudflare proxy addresses.
- `curl --connect-timeout 10 --max-time 20 https://neryth.com/health`:
  - Cloudflare edge reached at `172.67.134.163`
  - TLS verification result `0`
  - HTTP `522`
  - total time approximately `19.74s`
- Bounded `ssh -o BatchMode=yes -o ConnectTimeout=10 neryth` was attempted twice; both attempts timed out before authentication while connecting to `86.105.4.3:22`.
- Direct bounded HTTP/HTTPS attempts to `86.105.4.3:80` and `:443` timed out before a connection was established.
- A later bounded recheck at `2026-07-18T23:04:15Z` produced the same result: `https://neryth.com/health` returned zero bytes and timed out after 12 seconds, while `ssh -o BatchMode=yes -o ConnectTimeout=8 neryth` timed out before authentication. No provider or host mutation occurred between checks.
- The authenticated DataHost customer panel lists service `#3970` for `86.105.4.3` as commercially `Aktif`. Its asynchronous power badge renders `Online`, but the only visible provider power action is `Başlat` (`power_action: start`). This contradictory provider UI does not safely establish the VM's actual power/network state; action-time confirmation was requested before invoking it.
- No `Başlat`, restart, stop, console, firewall, or network action was invoked. The host recovered independently before any provider action was taken.
- Recovery audit: host `86-105-4-3.datahost.net.tr`, production branch `landing_page_write_sec`, clean working tree, HEAD `5a52853eb41e8d3f01e58e10cf32f4fee42f6b69`; all five Compose containers were Up after the reboot.
- Public recovery probes: `https://neryth.com/` and `https://neryth.com/api/health` both returned HTTP 200 within approximately 0.33 seconds.
- Continuation recheck at `2026-07-19T02:13:56Z`: the public root returned 200; `/api/health` redirected once to `https://app.neryth.com/api/health` and then returned 200. Production remained at `5a52853eb41e8d3f01e58e10cf32f4fee42f6b69`; all five Compose services were running, and backend, database, Redis, and worker reported healthy. Prisma contained zero unresolved failed rows (`finished_at IS NULL AND rolled_back_at IS NULL`) and three historical rows explicitly resolved as rolled back. No service or database mutation occurred.
- A fresh SSH negotiation with multiplexing disabled and password/keyboard-interactive requested reported only `publickey`; password authentication was not offered.
- Read-only production database audit: zero Systems without a Facility, zero Systems whose Facility belongs to another tenant, zero Parts without a System, zero Parts whose System belongs to another tenant, and zero failed Prisma migrations. The production schema currently contains 55 migration records and predates the new email-delivery quarantine fields.
- Production `notification_outbox` currently has zero rows. The retired BullMQ `email-notification` queue has zero waiting, active, paused, delayed, completed, failed, or prioritized jobs; only its `meta` and `stalled-check` infrastructure keys exist. No key or job was deleted, retried, paused, or purged.
- DataHost's public maintenance-announcement page showed no current incident matching this evidence; the visible maintenance item was dated 20 September 2023. Absence of a public notice is not proof that the provider has no current fault.
- Only aggregate/read-only production database and Redis evidence was accessed. No user record, recipient address, row payload, application log line, or secret value is retained in this report.

## Credential exposure discovered during panel inspection

The provider service-detail page renders the VDS root password as plaintext in the DOM. A broad initial accessibility snapshot included that field before the inspection was narrowed. The value is intentionally omitted from this report and must not be reused or repeated. Production SSH was independently verified to offer public-key authentication only. A fresh provider-generated password is prepared in the DataHost password-management form, but browser safety requires the account owner to save the value and perform the final `Şifreyi Güncelle` action. Until that final human action is confirmed, credential rotation remains open.

## What this evidence does and does not prove

The observations prove that the origin did not accept connections during the outage window and that Cloudflare could not establish a timely origin connection. The later low host uptime and full service recovery prove a reboot or equivalent lifecycle event occurred, but not who or what initiated it. They do not identify whether the root cause was host power/state, provider network routing, firewall policy, kernel/host failure, or a provider-side event. A release must not use the outage recovery itself as evidence that the underlying cause is fixed.

## Safe next actions

1. Account owner saves the prepared generated password and performs the final DataHost `Şifreyi Güncelle` action, then confirms completion.
2. Re-run SSH public-key-only negotiation and public/container health after credential rotation.
3. Ask DataHost for the hypervisor/reboot event and root-cause record for the outage window; do not request reinstall, reformat, disk, or credential actions.
4. Preserve the current production SHA/database/queue inventory as the pre-deploy baseline.
5. Keep release deploy and migration blocked until immutable release gates pass and the provider/DNS/email configuration is ready.

## Prepared provider root-cause request (not submitted)

> Service `#3970` / `86.105.4.3` was unreachable on TCP 22, 80, and 443 during the 2026-07-18 UTC outage window, while Cloudflare returned origin error 522. The service later recovered without an action from our account and the guest then reported approximately two minutes of uptime. Please provide the hypervisor power-event/reboot record, host/network incident status, and the root cause/action that restored service. Do not reinstall, reformat, reset credentials, alter disks, restart, or stop the service.

Submitting this support request remains an external side effect and has not been performed. No provider power action is currently indicated.
