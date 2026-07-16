# Security incident response runbook

This runbook covers suspected tenant leakage, account takeover, secret exposure, malicious uploads/webhooks/documents, server compromise and backup/ransomware events. Never paste tokens, cookies, private customer data, full payloads or secret values into chat, tickets or reports.

## Severity and authority

| Level | Examples | Immediate rule |
|---|---|---|
| P0 | Confirmed cross-tenant disclosure/write, active production compromise, broad secret theft, destructive data loss | Page incident commander and system owner; stop releases; contain the affected boundary immediately using approved reversible actions |
| P1 | Exploitable privilege escalation, origin/WAF bypass, account takeover path, exposed production credential without proven abuse | Same-day containment plan; release HOLD; rotate/revoke after dependency order is known |
| P2 | Defense-in-depth gap with no demonstrated high-impact exploit | Ticket with owner, due date and compensating control |

Only the incident commander authorizes production firewall, DNS/WAF, secret rotation, account suspension, database recovery, image replacement or deploy actions. Preserve availability where possible, but confidentiality and integrity take priority for P0.

## First 15 minutes

1. Open an incident record with UTC timestamps, reporter, affected boundary and a random incident ID.
2. Assign incident commander, technical lead, communications owner and evidence custodian. One person may hold multiple roles for a small event, but the commander should not alter evidence.
3. Classify `suspected` versus `confirmed`; state what is known, unknown and explicitly untested.
4. Stop new releases and automation that could overwrite evidence. Do not stop production merely to make investigation easier.
5. Preserve sanitized identifiers: request ID, event ID, tenant-safe hashed actor ID, host/service name, image digest, commit SHA and log time range. Do not collect payload bodies by default.
6. Choose the narrowest reversible containment: revoke one session/key, disable one integration, quarantine one upload, pause one worker queue, or restrict one origin path.

## Evidence handling

- Record who collected each item, UTC time, source, command/tool version and SHA-256 digest.
- Export only the minimum log interval. Redact authorization headers, cookies, query secrets, emails and private document content before sharing.
- Keep raw evidence in the restricted incident store, never the Git repository or CI artifacts. Sanitized summaries may be committed.
- Do not run exploit amplification, password guessing, destructive SQL, malware execution or bulk downloads during triage.

## Incident-specific containment

### Cross-tenant or facility leak

1. Disable the exact route/feature or tenant integration if a narrow kill switch exists.
2. Preserve request IDs, actor/session identifiers and affected object-type/time window.
3. Revoke implicated sessions and API keys; do not mass-rotate unrelated tenants without evidence.
4. Determine read versus write impact, list/export/cache/job/socket/RAG propagation and whether backups/logs replicated the data.
5. Add a minimal failing negative test before the fix; independently replay with synthetic tenants after remediation.

### Account takeover or privilege escalation

1. Revoke the session family, refresh chain, access-token JTI entries and relevant API keys.
2. Lock or step-up the affected account without deleting it; preserve role/audit history.
3. Review password/TOTP/passkey/reset changes, role/permission mutations and data export activity.
4. Restore role/state from an independently verified source; require credential reset and fresh MFA enrollment if compromise is confirmed.

### Secret exposure

Follow `secret-rotation.md`. Revoke first when safe, identify consumers, rotate in dependency order, search logs/artifacts/history using fingerprints, and verify the old credential fails. Git history rewrite needs separate owner approval.

### Malicious upload, webhook or document prompt injection

1. Quarantine the object/integration and pause automatic processing for that exact source.
2. Preserve content hash and metadata; do not open or render the object on an analyst workstation.
3. Revoke derived signed URLs and outbound credentials; inspect worker queue and downstream notifications for propagation.
4. Retest with inert synthetic fixtures in the disposable/staging lab.

### Server compromise or ransomware

1. Isolate the host through approved provider/firewall controls; do not power it off unless continued execution is actively destructive.
2. Preserve provider snapshots and volatile evidence where authorized.
3. Rebuild from trusted digest-pinned images and clean secrets; do not “clean in place” and call it trusted.
4. Restore into an isolated network, validate migrations/integrity/tenant counts, then cut over through the deploy rollback procedure.

## Recovery gates

- Root cause and blast radius are documented with confidence level.
- The exploit path has a named regression test and an independent replay result.
- Affected secrets/sessions are revoked; old credentials demonstrably fail.
- Data integrity and tenant isolation checks pass on the recovery candidate.
- Monitoring detects the original signal and has an owner/on-call route.
- Exact build/image/database versions and rollback points are recorded.
- Legal/privacy notification decisions are owned and timestamped; engineering does not improvise disclosure obligations.

## Closure and drills

Within five business days, publish a sanitized post-incident review: timeline, detection gap, containment time, root cause, affected boundaries, corrective actions, owners and due dates. Run quarterly table-tops for cross-tenant leak, admin takeover, leaked provider/database secret, malicious document, direct-origin bypass and ransomware/restore. A tabletop without measured detection/containment time and missing-evidence actions is not PASS.
