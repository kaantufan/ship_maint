# Neryth Authorized Security Test Scope

Status: **binding, deny by default**
Scope owner: **Kaan Tufan**
Execution owner: **security orchestrator**
Applies to: security work derived from the `security_test_16_tem` plan

This document authorizes only the targets and activity described below. An
omission is a denial, not implied permission. A tester must record the target,
profile, start time, planned stop time, `runId`, ownership nonce, process or
session identifier, and cleanup result for every active run.

## Authorized targets

| Environment | Target | Authorization state | Permitted activity |
|---|---|---|---|
| Local | `http://localhost:<assigned-port>`, `http://127.0.0.1:<assigned-port>`, or `http://[::1]:<assigned-port>` | Authorized only when the listener is owned by the current test run | Static analysis, passive and active application testing, synthetic auth and authorization abuse, bounded DAST, and bounded security/performance profiles |
| Security staging | `https://security-staging.neryth.com` | **Not assumed to exist and not authorized until provisioned and verified** | Once verified, the same active tests as local against isolated synthetic data only |
| Production landing | `https://neryth.com` | Authorized within the production limits below | Public, unauthenticated, semantically read-only `GET` and `HEAD` requests only |
| Production application | `https://app.neryth.com` | Authorized within the production limits below | Public, unauthenticated, semantically read-only `GET` and `HEAD` requests only |
| Owned server posture | SSH alias `neryth` and its configured host `86.105.4.3` | Authorized by the owner for the read-only posture profile below | Read-only SSH metadata collection and the exact bounded external TCP-connect set below; no application attack traffic or mutation |

Except for the owned-server posture profile, direct origin IPs, alternate
hostnames, customer domains, preview deployments, third-party providers, and
any other host are out of scope.

### Owned-server read-only posture profile

SSH must use the configured `ssh neryth` alias and public-key authentication.
The auditor may collect only sanitized operating-system, kernel, patch-age,
listener, firewall, effective SSH-policy, fail2ban, unattended-upgrade,
user/group-count, sudo/docker-membership, timer/cron, file-permission,
container-hardening, time-sync, log-retention, backup-metadata, and storage
encryption posture. Commands must be non-interactive and read-only.

The auditor must never read or print `.env` values, process environments,
container environment variables, database rows, Redis values, tokens, private
keys, credentials, customer identifiers, file contents that may contain
secrets, or command histories. It must not write files, install/update/remove
packages, restart/reload/stop services, change users/groups/permissions,
modify firewall/SSH/container/database/Redis/cron configuration, rotate keys,
restore backups, deploy, or invoke privileged commands that mutate state.

From the current authorized workstation, external exposure verification is
limited to one TCP-connect attempt per port for this exact set:
`22, 80, 443, 5432, 6379, 2375, 2376, 2019, 3001`. The aggregate rate is at
most one connection per second, the timeout is at most three seconds, and the
whole profile is limited to 20 connection attempts. No UDP, SYN/stealth scan,
top-port expansion, banner brute force, password attempt, exploit payload,
direct-origin HTTP request, or scan of another address is authorized. An
unexpectedly reachable management/data port is recorded and the scan stops;
the service is not probed further.

Any host hardening change, package update, firewall action, SSH restriction,
container recreation, database/Redis policy change, secret rotation, backup
restore, or deployment remains a separate explicit-approval action with a
verified recovery path.

### Staging verification gate

The security-staging hostname may be used only after the security orchestrator
records all of the following in the run preflight:

1. DNS and TLS resolve to a deliberately provisioned security-test deployment.
2. The deployed build and owning operator are identified.
3. Database, Redis, queues, object storage, mail, webhooks, billing, AI provider
   access, and other integrations are isolated from production or disabled.
4. The environment contains only synthetic, disposable data.
5. The target allowlist, telemetry, technical kill switch, and cleanup path have
   been exercised.

Until all five checks pass, `security-staging.neryth.com` is **UNVERIFIED / NO
ACTIVE TRAFFIC**. This document does not claim that the host is provisioned.

## Allowed methods and profiles

### Local and verified security staging

The following are allowed only inside a declared run window and against
run-owned synthetic fixtures:

- Static analysis, dependency and secret-surface detection that does not expose
  discovered values in logs or tracked reports.
- Passive crawling and passive DAST.
- Active DAST, including bounded OWASP ZAP rules, with destructive and
  high-volume plugins disabled.
- `GET`, `HEAD`, `OPTIONS`, `POST`, `PUT`, `PATCH`, and `DELETE` requests needed
  for synthetic business-flow, input-validation, auth, RBAC, tenant, facility,
  cache, export, queue, WebSocket, upload, webhook, and RAG tests.
- Synthetic account enumeration, password/session negative cases, IDOR/BOLA,
  injection, SSRF, safe-file upload, webhook replay, prompt injection, and
  resource-consumption probes when the safeguards below are met.
- Normal security and performance samples up to **100 aggregate RPS** for no
  more than **10 minutes per scenario or sample**.
- Attack-shaped bounded samples up to **50 aggregate RPS** for no more than
  **5 minutes per scenario**.

The RPS values are initial ceilings, not load targets. They apply across all
workers and processes in the run, not per worker. Any increase in rate,
duration, concurrency, payload size, or target count requires a new written
scope approval. Five-run A/B performance sets must use separate bounded samples
with a stop and health review between samples.

SSRF probes may reach only a run-owned canary. Upload probes use small inert
files and configured application limits. Auth abuse uses only synthetic
identities. Tests must not contact cloud metadata services, unrelated private
networks, real mailboxes, real phone numbers, customer storage, or billable
third-party endpoints.

### Production

Production checks are intentionally narrow:

- Methods: public and unauthenticated `GET` and `HEAD` only.
- Rate: **no more than 1 aggregate request per second**.
- Budget: **no more than 20 total requests per approved production run** across
  both production hosts.
- Duration: **no more than 10 seconds per bounded smoke**.
- Purpose: passive headers, TLS, cache, public availability, public asset, and
  read-only response-contract observations.

Retries, redirects, browser subresources, parallel workers, and scanner-generated
requests all count toward the same production budget. A redirect may be followed
only if its destination is one of the two authorized production hostnames and
the resulting request still fits the method, rate, duration, and total-request
limits.

Production authentication, account enumeration, credential stuffing, brute
force, active ZAP, fuzzing, IDOR/BOLA, SSRF, injection payloads, uploads,
webhooks, WebSocket abuse, AI/RAG probes, performance/load tests, origin-bypass
payloads, port scans, and direct-origin requests are prohibited.

## Prohibited activity on every target

The following are prohibited even on local and security staging:

- Volumetric DDoS or any attempt to saturate network links, shared hosts, DNS,
  Cloudflare, upstream providers, or third parties.
- Slowloris, unbounded concurrency, fork bombs, decompression bombs, upload
  bombs, storage exhaustion, queue flooding, or intentionally persistent DoS.
- Destructive SQL, schema or migration changes, broad deletion, ransomware,
  malware execution, persistence, lateral movement, or privilege changes on the
  host operating system.
- Real credentials, leaked credentials, customer identities, production tokens,
  real customer data, production documents, or third-party recipient lists.
- Mass mail, SMS, push notifications, billing actions, purchases, external
  webhooks, or other real-world side effects.
- Evasion of the stop controls, tampering with evidence, or continuing after a
  stop condition.

## Synthetic identity and data contract

Every active test run must use a cryptographically random `runId` and ownership
nonce. Synthetic identities must:

- use reserved non-deliverable addresses under `example.invalid`;
- contain no real names, phone numbers, customer identifiers, or copied
  production values;
- create disposable companies and facilities with the six application roles
  only where the scenario requires them;
- keep access material in process memory only and never write it to console,
  screenshots, raw artifacts, fixtures, or reports; and
- use disabled or local adapters for mail, SMS, billing, storage, webhooks, and
  AI providers unless a run-owned canary is explicitly declared.

Fixtures must be labelled with both `runId` and nonce wherever the data model
supports it. If either ownership marker is missing or mismatched, cleanup must
refuse the deletion and escalate to the security orchestrator.

## Stop authority and emergency response

Emergency owner: **Kaan Tufan, through the active Codex task**.
Technical kill switch: **interrupt or terminate the active test process/session**.

Any participant may invoke the kill switch. Stop the run immediately if any of
the following occurs:

- traffic reaches an unlisted, unverified, production, customer, or third-party
  target outside the production allowance;
- the owned-server audit reaches an address or port outside its exact profile,
  observes a write attempt, or finds an unexpectedly reachable management/data
  port;
- a production mutation or unexpected side effect is observed;
- the rate, duration, request, concurrency, or payload budget is exceeded;
- a cross-tenant or cross-facility disclosure, active credential, P0/P1 signal,
  uncontrolled 5xx increase, resource saturation, or monitoring blind spot is
  observed;
- target ownership, `runId`, nonce, or cleanup safety becomes uncertain; or
- Kaan Tufan or the security orchestrator calls stop.

After interruption, do not expand or replay the exploit. Preserve sanitized
metadata, notify Kaan Tufan in the active Codex task, contain the affected test
fixture, and resume only under a new explicit instruction.

## Cleanup ownership

The **security orchestrator** owns cleanup. Cleanup must be idempotent,
tenant-aware, and limited to rows, objects, queues, files, and canaries matching
the exact `runId` **and** ownership nonce. Broad selectors, time-only selectors,
wildcards, production cleanup, and deletion of audit/security logs are
prohibited. A mismatch produces a cleanup failure and manual review; it does not
authorize a wider delete.

## Evidence handling and retention

- Raw evidence is stored only under `reports/security/raw/<runId>/`, which is
  covered by the repository's ignored `output/` path.
- Create raw evidence files with mode **0600** and parent directories with mode
  **0700**; use a restrictive process mask and reject symlink targets.
- Raw evidence must never be staged or committed and is retained for at most
  **30 days**, then deleted only by exact `runId` and ownership nonce under the
  cleanup owner's control.
- Tracked reports contain sanitized findings only: no credentials, cookies,
  tokens, real e-mail addresses, full request or response bodies, customer IDs,
  production object IDs, or personal data.
- Evidence excerpts use sanitized request IDs, test names, timestamps, status
  classes, metrics, and file/line references sufficient to reproduce the test
  without disclosing sensitive values.

## Production mutation approval

**No production mutation is approved by this document.** This includes changes
to data, accounts, roles, sessions, files, uploads, queues, mail, webhooks,
Cloudflare, DNS, WAF actions, firewall rules, Caddy, containers, images,
deployment state, database policy, backups, or credentials.

Any future production mutation requires a separate explicit approval from Kaan
Tufan in the active Codex task, an exact target and rollback plan, and a revised
scope or runbook. Approval of local or staging activity never implies production
approval. If a nominally read-only request mutates state, the run stops and the
event is handled as an incident signal.

## Run preflight checklist

Before sending active traffic, the security orchestrator records:

- [ ] target is explicitly listed and its authorization gate is green;
- [ ] test profile, methods, rate, duration, concurrency, and request budget;
- [ ] synthetic identities, `runId`, ownership nonce, and disabled adapters;
- [ ] emergency owner and active process/session kill switch;
- [ ] raw evidence path permissions and tracked-report sanitization;
- [ ] exact cleanup selectors and idempotent dry-run result; and
- [ ] production mutation remains disabled.

Before the owned-server profile, the orchestrator additionally records the SSH
alias resolution without printing key material, the exact nine-port set, the
one-connection-per-second/20-attempt budget, the command allowlist, and a
sanitized evidence destination. If any command would require reading secret
values or mutating host state, that command is skipped and the gap is reported.

If any item is not proven, the run does not start.
