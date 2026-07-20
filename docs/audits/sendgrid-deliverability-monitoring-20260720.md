# Security Audit: SendGrid Deliverability Monitoring

Date: 2026-07-20

## Vulnerability

The invitation-only SendGrid stream had verified and idempotent webhook ingestion,
but no durable provider-wide incident state, threshold monitor, acknowledgement
workflow, or runtime sender-disable boundary. A complaint, mixed provider stream,
or sustained delivery failure could therefore continue producing invitation mail
without a fail-closed application response.

Severity: HIGH. CVSS v3.1: 8.1 (`AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:H/A:H`).

The final review also found and closed three recovery/availability races:

- a new immediate P1 signal did not invalidate an earlier acknowledgement;
- monitored webhook event persistence did not serialize with sender recovery;
- partial queue initialization could leave a previously enabled sender without
  an operational monitor.

## Root cause

Delivery events were tenant-scoped correctly, but aggregate provider health and
provider-wide safety state had no durable model. Invitation submission therefore
had no shared database linearization point with incident creation or recovery.
Queue readiness also was not part of the sender authorization decision.

## Patch

- Added platform-wide provider state, incident, and hash-only signal tables in a
  forward-only atomic migration. The sender and monitor both default closed.
- Added UTC five-minute health evaluation, daily escalation, exact half-open
  windows, threshold boundaries, durable routing, deduplication, acknowledgement,
  and separate fresh-step-up recovery.
- Added immediate P1 handling for signed `spam_report` and mixed-stream events.
- Added early and final transactional invitation sender gates. Monitored event
  insertion takes `FOR SHARE`; incident/recovery takes `FOR UPDATE` on the same
  provider state.
- Added durable queue readiness plus a ten-minute heartbeat freshness gate.
- Reserved `sendgrid` provider events for the native verified ingress and kept
  stored incident evidence limited to aggregates and hashed event identities.

## Test proof

- Focused monitoring and email safety tests: 197 passing.
- Final race-delta tests: 92 passing.
- Full backend suite: 3,620 passing, 73 environment-gated skips.
- Disposable PostgreSQL 16: 41 migrations applied; 2/2 real lifecycle and lock
  serialization tests passing; disposable database dropped and residue verified 0.
- Backend TypeScript, build, ESLint, raw-SQL scope, upsert scope, API contract,
  Prisma validation/generation, `git diff --check`, and high-level dependency
  audit all passed. Dependency audit reported 0 vulnerabilities.

## Residual boundary

No real SendGrid account, DNS authentication, mailbox placement, private-roster
paging integration, provider-side sender mutation, deployment, or production
traffic was used. Those remain external go-live evidence, not claims of this
source-level remediation.
