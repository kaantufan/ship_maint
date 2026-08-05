# Mobile incident, kill-switch and recovery runbook

Status: commissioning draft. Operator actions that change production state need
an authorized incident commander and the existing Neryth change/audit process.
This document does not authorize database edits, deployment or store actions.

## Roles

| Role | Responsibility |
| --- | --- |
| Incident Commander (IC) | Severity, scope, decisions, timeline and closure |
| Security Lead | Threat containment, evidence, credential/session response |
| Mobile Lead | Client/version behavior, local-data and device guidance |
| Backend Lead | Tenant/facility isolation, sync/attachment/deletion recovery |
| SRE/Operations | Service health, Redis/Postgres/object-store/load balancer evidence |
| Privacy/Legal | Notification, retention, store-disclosure and data-subject decisions |
| Customer Owner | Tenant contact and operational workaround |

One person may hold multiple roles in a small team, but IC and the person
executing a destructive or production change should use a second-person check.

## Severity and mandatory halt triggers

| Severity | Examples | Default release/service posture |
| --- | --- | --- |
| `SEV-0` | Confirmed cross-tenant or cross-facility disclosure; malicious signed artifact; signing-key compromise; plaintext evidence in public storage | Halt store rollout and mobile write path immediately; isolate affected tenants; preserve evidence |
| `SEV-1` | Refresh replay not revoking; foreign deep link/push opens data; scanner bypass; widespread unrecoverable corruption | Halt affected capability, usually mobile access or offline writes; no rollout expansion |
| `SEV-2` | Elevated 5xx/429, reconnect storm, delayed sync, partial push outage, object-store recovery backlog | Freeze rollout; enable scoped backpressure/feature halt if SLO or integrity threshold crosses matrix |
| `SEV-3` | Cosmetic/localization/store metadata issue with no security/data impact | Pause metadata/creative change; runtime can continue after review |

The following are automatic stop conditions regardless of aggregate error rate:

- any foreign `companyId` or `facilityId` in a signed client response;
- any duplicated domain mutation for one canonical operation/idempotency key;
- any `QUEUED` status displayed as server received/applied;
- any token, credential, private upload URL or request body in logs/results;
- any unscanned/quarantined object shown as available;
- any release artifact SHA/commit/signature mismatch.

## Available kill-switch semantics

The backend currently derives per-company switches from the company feature
state in `backend/src/services/mobileAuthorizationService.ts` and enforces them
again in mobile auth/sync services. The runbook names the flags, not a raw SQL
procedure.

| Switch | Intended containment | Expected client/server behavior | Does not do |
| --- | --- | --- | --- |
| `mobileAccessDisabled` | Stop all mobile access for one company | Mobile auth/API rejects; clients require sign-in/incident guidance; active sessions must be explicitly revoked/disconnected | Does not delete local ciphertext or prove every already-open socket closed |
| `mobileOfflineWritesDisabled` | Stop accepting offline mutations while preserving read/recovery | No new lease/writes; queued work remains local/quarantined and must not be discarded | Does not prove reads are safe during a confidentiality incident |
| `mobilePushRegistrationDisabled` | Stop token registration/rotation and new push delivery work | Registration rejects; app remains usable without push | Does not remove already delivered notifications from device UI |

At this evidence cut there is no source-evidenced, audited **global fleet**
switch or commissioned operator UI for these flags. That is a release blocker,
not permission to improvise a production database update. Before pilot, provide
an authenticated, audited, tenant-scoped operator action; for a fleet halt add a
separately reviewed global policy with two-person approval and rollback.

## First 15 minutes

1. Open an incident record with UTC time, reporter, environment, immutable app
   build/version, tenant(s), facility(s), request/correlation IDs and symptom.
   Never paste access/refresh tokens, raw photos, comments or full bodies.
2. Classify whether confidentiality, integrity, availability, privacy or store
   supply chain is affected. Assume confidentiality for an unknown scope leak.
3. Freeze rollout. Do not upload a replacement build until the affected commit,
   artifact and signing identity are known.
4. Choose the narrowest safe switch. If tenant isolation may be broken, a narrow
   tenant-only halt is not enough; escalate to fleet containment.
5. Revoke affected device/session credentials and push tokens through audited
   services. Disconnect realtime sessions after the durable revoke commits.
6. Preserve sanitized evidence: exact commit, artifact SHA, attestation, store
   build ID, server deployed SHA, feature states, log query, metric snapshots,
   object metadata/hash and last durable receipt IDs.
7. Assign owner and next update time. Silence is how incidents grow teeth.

## Evidence handling

- Store only allowlisted identifiers: incident ID, request ID, hashed
  tenant/principal/device identity, build number, event/receipt IDs, timestamps,
  status/error codes and artifact/object hashes.
- Never copy refresh/access tokens, biometric material, signing/private keys,
  presigned URLs, raw push payloads with user data, photo content or full request
  bodies into chat, tickets or dashboards.
- For tenant/facility leak suspicion, record both expected and observed scope as
  salted incident-only hashes. Keep the salt in the restricted evidence vault.
- Compute SHA-256 before moving artifacts. Preserve original read-only; analysis
  happens on a copy with chain-of-custody timestamps.
- Capture store-console/audit screenshots only after redacting account emails,
  reviewer credentials and customer identifiers.

## Incident-specific containment

### Cross-tenant or cross-facility exposure

1. Set `mobileAccessDisabled` for affected tenants and, if the shared boundary is
   uncertain, invoke the commissioned fleet halt.
2. Revoke affected device/session credentials and realtime connections.
3. Disable public/private object access for implicated attachment IDs without
   deleting provider evidence; quarantine ledger rows through the audited path.
4. Identify earliest/latest affected server sequence, change ID, request ID and
   artifact version. Do not infer scope only from access logs.
5. Run hostile two-tenant/two-facility reproduction against an isolated clone.
6. Privacy/Legal owns notification decisions. Engineering does not downgrade a
   privacy incident because a link was short-lived.

### Lost/stolen device or credential replay

Follow [device-loss RPO](device-loss-rpo.md). Revoke the exact device, refresh
family and push tokens; bump authorization state where required; preserve local
work truth. Never tell the customer that unsynced ciphertext can be recovered.

### Attachment/scanner/object-storage incident

1. Set `mobileOfflineWritesDisabled` if uploads cannot be safely classified;
   keep existing local ciphertext intact.
2. Stop transition to `AVAILABLE`; quarantine ambiguous objects and receipts.
3. Use provider lifecycle and cleanup-lease evidence. Do not release quota or
   mark absent until provider absence and ledger update commit together.
4. Resume only after clean/malicious/absent outcomes reconcile with zero orphan,
   duplicate or foreign-object rows.

### Reconnect/availability incident

1. Freeze rollout and compare mobile handshake, HTTP 429, Redis, PgBouncer,
   PostgreSQL, object storage and load-generator saturation.
2. Confirm every 429 has a valid bounded `Retry-After`, and Socket.IO
   `Too many attempts`/`Server busy` responses do not cause a tight loop.
3. Prefer reducing admission and disabling push/offline writes over allowing
   unbounded Redis/DB queues. Durable work remains in PostgreSQL/client vault.
4. Do not call recovery complete while only one API replica or one Redis node is
   healthy; rerun replica/failover probes from the infrastructure plan.

### Malicious or wrong-commit store artifact

1. Halt App Store phased release / Play staged rollout; existing recipients
   remain exposed and require an emergency fixed build or server-side denial.
2. Compare store build ID, signed binary SHA, attestation subject and commit.
3. Revoke signing/store sessions if account compromise is suspected; rotate
   through the provider process, not repository commits.
4. Raise minimum accepted build only after a fixed signed build is available and
   offline-recovery consequences are approved.

## Recovery criteria

Recovery requires all of the following, not merely falling error rate:

- root cause and affected boundary identified with an immutable source/artifact;
- original hostile case fails safely and regression tests pass;
- tenant/facility/role/device negative matrix returns zero leaks;
- operation/change/attachment reconciliation reports zero duplicates, orphans
  and cross-scope records;
- pending client work remains classified accurately (`QUEUED`, `QUARANTINED`,
  `CONFLICT`, `REJECTED`) and no local ciphertext was silently purged;
- Redis/PgBouncer/Postgres/object-storage failover and backlog drain are within
  the approved pilot thresholds;
- Privacy/Legal/store declarations are updated if behavior or processors changed;
- rollback and re-disable steps are rehearsed before removing the switch.

Re-enable in this order: read/bootstrap for an internal test tenant, read for a
pilot tenant, offline writes for one pilot tenant, push registration, then wider
traffic. Hold each stage for the observation window in the rollout matrix.

## Post-incident

- Publish a blameless UTC timeline, scope, customer impact, source/artifact IDs,
  containment, recovery proof, residual risks and owners.
- Add the exact hostile case to automated and device commissioning suites.
- Update threat model, privacy/data safety and store review notes when behavior
  or providers changed.
- Verify all temporary access, feature flags and evidence copies are closed under
  the retention policy. Do not delete material evidence before Legal approval.
