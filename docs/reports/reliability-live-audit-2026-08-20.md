# Neryth Live Reliability and Cutover Audit — 2026-08-20

> Scope: read-only production inspection, public availability verification,
> provider/free-plan review and candidate-host comparison. No DNS change,
> database write, provider purchase, production deployment or server deletion was
> performed during this audit.

## Executive decision

| Decision | Status | Reason |
|---|---|---|
| Keep the current public DataHost origin online | **GO** | Public API and application containers are healthy; the new independent uptime monitor is returning HTTP 200. |
| Open the current release to new customers | **NO-GO** | The source candidate and local quality/security gates are green, but the real signed OpenAI evaluation, disposable restore, exact-SHA Hostinger rehearsal and deployment receipts must finish first. |
| Move public traffic to Hostinger now | **NO-GO** | Hostinger lacks ClamAV, its database is behind the active database, and backup/WAL/off-site state is stale. |
| Cancel DataHost now | **NO-GO** | DataHost is still the public origin and authoritative write database. Cancellation remains a separate destructive action after cutover, observation and restore proof. |
| Buy or upgrade SendGrid | **FORBIDDEN** | The owner did not authorize a payment. Gmail SMTP remains the pilot delivery path. |
| Keep AI enabled | **GO WITH GATE** | A positive prepaid OpenAI balance is available, but auto-reload is currently ON and must be disabled before pilot release. No new credit purchase is authorized. AI also remains subject to the frozen quality and daily-budget gates. |
| Publish legal/privacy routes | **NO-GO** | The landing build deliberately omits privacy, terms, cookies, security and DPA routes until approved Turkish and English documents exist; no legal copy is fabricated by the build. |

## Why the system appeared to go down repeatedly

Two independent signals were being mixed together:

1. The legacy five-minute cron monitor classified a stale backup/WAL condition
   as an overall monitor failure even while the public API, frontend, landing
   page, TLS and queues were responding normally.
2. With `STORAGE_PROVIDER=local`, the mobile attachment recovery sweep still
   invoked a multipart-provider cleanup path that was not commissioned. This
   produced repeated `MOBILE_ATTACHMENT_PROVIDER_UNAVAILABLE` errors for every
   discovered tenant.

The first issue is a monitoring-semantics defect, not evidence of an HTTP
outage. The second is an avoidable background log storm, not a customer-facing
site failure. The release branch now separates `APPLICATION_UP`,
`APPLICATION_DOWN` and `DATA_PROTECTION_DEGRADED`, and skips multipart cleanup
when no usable provider exists.

The 2026-08-20 14:10 local-time DataHost monitor run reported every container,
release identity, public API, frontend, TLS, queue, ClamAV and owner-Mac backup
check green and recorded `Independent uptime: heartbeat accepted`. In contrast,
the Hostinger candidate monitor failed only because its nightly backup and WAL
archive were stale. The corresponding backup/PITR/WAL journals all report the
same Backblaze `403 storage_cap_exceeded` root cause. That is a real recovery
readiness failure on the candidate, but it is not proof that the public
DataHost application went offline.

A fresh 16:10 local-time readback remained fully green: database, Redis,
backend, worker, frontend, ClamAV, release identity, API, landing, TLS, all four
queues and the encrypted owner-Mac off-site backup passed; the independent
uptime heartbeat was accepted. Concurrent public probes returned HTTP 200 for
`app.neryth.com/api/health`, `app.neryth.com` and `neryth.com` in
0.406–0.445 seconds. This confirms recovery of the legacy monitor after the
zero-cost owner-Mac backup mode was commissioned; it is still not a 30-day SLO.

## Independent public availability evidence

A free Sentry uptime monitor was created for
`https://app.neryth.com/api/health` with a one-minute interval, five-second
timeout, issue creation after three failures and recovery after one success.
Monitor ID: `1670474`.

A monitor-specific free email alert was also created: `Neryth public uptime
down or recovered`, alert ID `772032`. It directly notifies the Sentry owner
account when this monitor creates, resolves, escalates or regresses an issue. A
test notification was submitted from Sentry. The connected Gmail tool belongs
to a different mailbox than the Sentry account, so inbox delivery could not be
verified and remains an observation item rather than a claimed PASS. No paid
integration was enabled.

At the latest readback on 2026-08-20, the recent checks were all HTTP 200 from
Germany, EU West and the Netherlands, with observed durations between 150 ms
and 362 ms. There were no ongoing uptime events. This proves current reachability;
it does not yet prove a rolling 30-day 99% SLO because the new monitor has not
collected 30 days of history.

A separate three-sample public readback later on 2026-08-20 returned HTTP 200
for both `/api/health` and the frontend on every attempt. API durations were
0.249–0.295 seconds and frontend durations were 0.246–0.254 seconds through
Cloudflare; the three health payloads were byte-identical `{"status":"ok"}`.

A later twelve-sample, one-second-interval API readback also returned 12/12
HTTP 200. Observed end-to-end durations were 0.226–0.475 seconds. This adds
short-window evidence that the public origin is currently stable; it still
does not replace the required rolling 30-day availability measurement.

The legacy cron monitor `1606204` remains red. Its ongoing issue is a missed or
failed check-in and its last healthy era predates the current investigation.
It must remain a release-readiness/data-protection monitor rather than the
authoritative public-availability SLI.

## Current public DataHost origin

- Public application source marker: `f9d9f84973f433ae81057b396408dce113006d4b`.
- Backend, frontend, worker, ClamAV, PostgreSQL and Redis containers were
  healthy; no restart or OOM evidence was observed.
- Host readback: 11.7 GiB memory with approximately 9.4 GiB available, 33 GiB
  free on the root filesystem, load averages 0.06/0.16/0.17, and 26 days of
  uptime. All six production containers reported restart count zero and
  `OOMKilled=false`.
- `AI_ENABLED=true`.
- `SENDGRID_INVITATION_SMTP_ENABLED=false`.
- `STORAGE_PROVIDER=local`.
- `BACKUP_OFFSITE_MODE=owner-mac-pull`.
- Public listeners are limited to SSH, HTTP and HTTPS; PostgreSQL, Redis,
  backend, worker and ClamAV have no published host port. The unprivileged
  account cannot read the DataHost UFW policy without an action-time sudo
  handoff. Application-layer origin isolation is independently proven by the
  fixed-host Caddy gate and direct-IP negative HTTP probes.
- Database: PostgreSQL 16.12 with pgvector 0.8.1.
- Migration source inventory: 67 directories; live migration table: 93 rows;
  no failed migration rows.

DataHost remains the source of truth for customer writes until an explicit
write freeze and signed restore to Hostinger succeeds.

## Hostinger candidate

- Backend, frontend, worker, PostgreSQL and Redis containers were healthy with
  no observed restart/OOM event.
- Host readback: 15.6 GiB memory with approximately 14.1 GiB available, 143 GiB
  free on the root filesystem, load averages 0.08/0.05/0.07, and 13 days of
  uptime. All five present application/data containers reported restart count
  zero and `OOMKilled=false`.
- Host hardening readback passed: password SSH and root login disabled,
  forwarding disabled, public-key auth enabled, fail2ban and host firewall
  active, NTP synchronized.
- Hostinger UFW defaults to deny inbound/routed traffic. SSH is allowlisted to
  recorded owner workstation IPs; HTTP and HTTPS are public on IPv4/IPv6.
  PostgreSQL, Redis, backend and worker have no published host port.
- **ClamAV is absent.** Protected document upload readiness cannot pass.
- AI enablement is absent, so the Compose default would leave AI disabled.
- SendGrid invitation SMTP is enabled, contrary to the no-payment pilot policy.
- Object storage is configured as S3 while the release policy is owner-controlled
  local storage plus encrypted owner-Mac backup.
- Backup, monitor, PITR and WAL services are failed or stale.
- Database: PostgreSQL 16.12 with pgvector 0.8.1, but only 46 migration
  directories and 71 migration rows are represented by the candidate source.

Hostinger must be rebuilt from the exact release source and receive a signed,
post-freeze restore from DataHost. Incrementally merging the two databases is
forbidden.

## Database divergence

| Measure | DataHost | Hostinger |
|---|---:|---:|
| Companies | 5 | 5 |
| Facilities | 19 | 19 |
| Users | 23 | 25 |
| Work orders | 26 | 26 |
| Documents | 6 | 6 |
| Latest observed work-order activity | 2026-08-20 | 2026-08-11 |

The counts are not a parity proof and the databases have diverged. A direct
Prisma schema diff also reports a large set of custom foreign keys, indexes and
enum differences; it must not be applied automatically. The only accepted
cutover method is:

1. block writes on the current origin;
2. create and sign a fresh DataHost backup;
3. restore into a clean Hostinger PostgreSQL 16 + pgvector target;
4. apply the exact release migrations;
5. compare tenant-scoped table, sequence, extension and attachment fingerprints;
6. run cross-tenant/facility negative tests;
7. keep DataHost intact for rollback during the observation window.

## External-service and cost policy

| Service | Pilot policy | Current result |
|---|---|---|
| OpenAI | Existing prepaid balance only; AI on; no auto-recharge/new credit | Authenticated billing readback confirmed a positive prepaid balance but also found auto-reload **ON**. Runtime is on at DataHost; the hardened budget/timeout/retry and quality gate are in the release branch. Release remains blocked until auto-reload is explicitly disabled and the real evaluation passes. |
| SendGrid | No payment or upgrade | Must stay disabled. Twilio retired the permanent free Email API plan in 2025; current access is only a 60-day trial followed by a paid plan. Gmail SMTP is the accepted pilot path. |
| Sentry | Developer/free plan | The official $0 Developer tier currently includes one user, 5,000 errors, 5 GB logs, 5 million spans, one uptime monitor and one cron monitor. The free uptime monitor and monitor-specific email alert are active; sampling/quota must remain bounded below those limits. |
| Backblaze B2 | No paid capacity | Backblaze currently keeps only the first 10 GB free. The existing bucket is approximately 9.34 GiB binary / 10.03 GB decimal and returned `403 storage_cap_exceeded`; new application writes are forbidden. Preserve locked evidence and use encrypted owner-Mac pull for new recovery points. |
| Cloudflare | Existing free account only | Authenticated readback proved that `neryth.com`, `www`, `app` and `admin` are proxied A records to the current DataHost IP. TLS is `Full (strict)`, minimum TLS is 1.2, TLS 1.3 and Always Use HTTPS are enabled, and the edge certificate is active. One active exploit-probe block rule and one active authentication rate-limit rule are present on the free plan. Cache level is Standard with a four-hour browser TTL and no custom cache/response rule. A direct-IP HTTPS probe completed the public TLS handshake but received no HTTP response for each fixed hostname, matching the Caddy Cloudflare-range origin gate; direct application/WAF bypass was not observed. The target Hostinger release must reproduce this negative proof. |

## Security changes in the release branch

- Browser refresh credentials are cookie-only and are not returned or persisted
  in frontend state; the web refresh path now requires CSRF protection. Mobile
  refresh behavior remains a separate native contract.
- Authorization revocation lookups fail closed with a stable 503 response when
  Redis state is unavailable or ambiguous.
- Candidate `/health` and `/health/ready` now share the same request-plane
  boundary: both require the database and revocation authority. `/health/live`
  remains process-only. This closes the prior false-UP case where login was
  unavailable but the database-only health probe still returned 200.
- Measurement logging no longer records request bodies or raw exception data.
- External monitor commands have fixed bounds and descendant-process cleanup.
- TLS and deploy/rollback monitor checks have explicit deadlines.

Residual boundary: a Redis revocation-write failure followed by loss of both
the application process and Redis can still lose a short-lived revocation. The
15-minute access-token lifetime limits exposure, but a durable database-backed
revocation generation is recommended before a larger customer rollout.

## Release gates still open

### Source-candidate gate receipt

The integrated candidate snapshot has completed the following local,
provider-free gates without weakening thresholds:

- backend: 319 files passed, 21 skipped; 5,508 tests passed and 126 skipped;
- frontend: 145 files and 2,693 tests passed, followed by typecheck, lint and a
  production build;
- mobile: typecheck, lint, unit 2/2, kernel 257/257, component 57/57 and contract
  69/69 passed; the Swift parser proof used the installed Command Line Tools
  without changing the machine-wide Xcode license state;
- AI/RAG: 590 focused runtime tests passed; the signed release contract passed
  55 Node tests and 136 Vitest tests; TypeScript and lint passed;
- operations: shell syntax, bounded-command, monitor, backup, deploy and
  server-switch suites passed 217/217 in the final full rerun;
- security: the formal scan findings were remediated, followed by an
  independent read-only review; the final review reported no open P0, P1 or P2
  finding in the reviewed source scope;
- repository gates: strict 11-locale parity, i18n leak, raw-SQL tenant scope,
  upsert scope, production dependency audit, diff whitespace and no-new-
  explicit-`any` passed.

This is source-candidate evidence, not production evidence. It does not replace
the signed real-provider AI evaluation, a restore receipt, a Hostinger runtime
rehearsal, real-device mobile evidence or an exact-SHA deployment receipt.

### Remaining action-time gates

1. Commit and push the immutable release candidate, then bind every remaining
   receipt to that exact 40-character SHA.
2. Run the real OpenAI manual-RAG evaluator with the existing prepaid account
   and pass every frozen threshold without lowering it.
3. Disable OpenAI auto-reload with action-time owner approval and read back the
   disabled state; do not buy credits or change the payment method.
4. Produce a fresh encrypted backup and perform a disposable restore proof.
5. Install and verify ClamAV on Hostinger, including safe-file and EICAR tests.
6. Rebuild Hostinger from the exact release SHA and restore the authoritative
   DataHost database after a write freeze.
7. Re-prove the Caddy Cloudflare-range gate on the exact Hostinger release:
   fixed Neryth hostnames must yield no HTTP response when addressed directly,
   while proxied DNS, strict TLS and the auth rate-limit remain healthy.
8. Prove Gmail delivery and outbox state while SendGrid remains disabled.
9. Complete mobile full-suite and signed store-build evidence; publishing is a
   separate store action and contains no in-app payment.
10. Rehearse rollback to DataHost. Only then request action-time approval for
   DNS cutover; request a separate approval for DataHost cancellation after the
   observation/retention window.

## Actions intentionally not performed

- No Cloudflare DNS change.
- No DataHost shutdown or cancellation.
- No production database write, merge, migration or restore.
- No production deploy or container replacement.
- No Backblaze deletion or retention reduction.
- No SendGrid purchase, upgrade or credit action.
- No OpenAI auto-recharge or new credit purchase.
- No App Store or Google Play publication.

## Mobile pilot implementation receipt

The reviewed mobile mainline integration branch is
`codex/mobile-mainline-integration-20260820`, currently at
`e330fccc5b87f788a410325d149d3835807645f2` with exact parent
`3226ebc707b6d3e43894d72ea76e49a4b55ae126`. It contains no payment or
in-app-purchase flow. The following gates passed:

- shared build and TypeScript;
- ESLint;
- unit 2/2;
- kernel 257/257;
- component/UI/accessibility 57/57;
- mobile contract 69/69, including locale, native policy and toolchain checks.

The branch implements nullable non-metered work orders, an end-to-end 120-second
attachment deadline, a 30-second PUT deadline with at most two safe transient
attempts, the canonical `/socket.io` path, and atomic preservation of the
existing encrypted vault on failed login. It is pushed for review but not
published to either store. Real-device evidence, signing, store privacy
metadata and final AAB/IPA inspection remain open.
