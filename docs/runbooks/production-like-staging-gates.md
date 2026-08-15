# Production-like staging gate runbook

Status: **IMPLEMENTED, FAIL-CLOSED, LIVE REHEARSAL NOT YET EXECUTED**

Scope: non-mobile, isolated staging only. Production permission: **none**.

This is the operator contract for the eight release gates. It does not authorize
a deploy or any production request. `--dry-run` is read-only. `--execute` is a
real staging mutation and may be used only after every external prerequisite in
section 9 has been provisioned and independently reviewed.

## 1. Accepted contract chain

Only the following exact chain is accepted:

1. approval v2
2. rehearsal manifest v6
3. application config v1
4. execution config v2
5. image manifest v2
6. scanner definitions manifest v1 plus exact definitions artifact
7. source-map manifest v3 plus canonical source-map artifact v2
8. infrastructure config v1
9. lifecycle config v3
10. credential policy v4
11. twenty-five credential secret v2 files
12. adapter config v3 and evidence v2 for all eight gates
13. cleanup evidence v1
14. receipt v2 and detached SSH signature

Rehearsal v5 and earlier, credential policy v3 and earlier, lifecycle v2 and
earlier, source-map artifact v1, and receipt v1 are rejected. JSON artifacts are
canonical with one trailing newline. Private files are canonical absolute paths,
owner-owned, mode `0600`, single-link, non-symlink, and opened without following
links. Private directories are mode `0700`. Executables are single-link,
non-symlink, executable only by an accepted owner, and have no unsafe writable
ancestor.

Every source, executable, dependency, config, credential, image, definitions and
source-map input is SHA-256 bound and re-attested around use. Secret bytes appear
only in credential v2 files or run-owned private container tmpfs files. They are
not selectors and cannot appear in argv, environment, logs, evidence, receipts or
the durable journal.

## 2. Immutable execution identity

One run binds one lowercase 40-hex source SHA and one run ID:

```text
YYYYMMDDTHHMMSSZ-safe-label
```

The v6 target is exactly:

- environment `staging`, target IP `127.0.0.1`
- Colima profile `neryth-staging`, Docker context `colima-neryth-staging`
- execution locus `host-controller`
- a run-owned `0700` state directory and Compose project
- a single-label staging child of the exact Cloudflare parent zone; the same
  left label is the company fixture subdomain
- exact Cloudflare account, zone, tunnel, DNS route and WAF entrypoint identities
- exact Sentry region, organization, staging project and numeric project ID
- exact SendGrid parent username, staging subuser ID/name, sender, safe sink,
  signed Event Webhook ID, settings and P-256 public-key digest
- exact OpenAI organization project ID/name and allowed chat/embedding models
- exact R2 account, access-key ID, staging bucket and `auto` region
- exact ClamAV image digest, definitions artifact digest and writer identity
- a hash-bound persistent baseline inventory separate from run-owned cleanup

Cloudflare handles DNS, tunnel, WAF and R2. Product outbound mail is SendGrid.
Cloudflare Email Routing is not an outbound-mail substitute.

## 3. Non-secret application and execution selectors

Application config v1 binds only non-secret selectors:

- PostgreSQL loopback port, staging database, distinct owner/app/migration/
  provider usernames
- Redis loopback port, DB number and ACL username
- API/frontend loopback origins
- deterministic run-owned company, facility, admin, system, part, work-order,
  maintenance-record and document fixture IDs
- scanner writer identity, SendGrid identity and deterministic authorization
  claims
- Turnstile site identity, expected hostname/action, fixture timestamps and
  exact admin-user claims

Execution config v2 binds the host-controller locus, persistent baseline,
runtime mounts, fault-proxy routes and supply chain, cloudflared supervision and
all gate capabilities. It contains no secret bytes. The four fault routes are:

- SendGrid SMTP STARTTLS on internal port `587`
- OpenAI HTTPS and R2 HTTPS through one SNI-multiplexed internal port `443`
- ClamAV TCP on internal port `3310`
- admin control only inside the Docker network on port `8474`

External upstream DNS uses the exact `1.1.1.1:53` resolver and rejects private,
loopback, link-local, multicast and unspecified answers. The scanner route alone
uses Docker-internal DNS. Fault mutation uses canonical faultctl v1 responses,
terminates existing route sockets, and requires route-state readback.

## 4. Credentials

Credential policy v4 contains exactly these twenty-five roles, in order:

1. `databaseOwnerCredential`
2. `databaseAppCredential`
3. `deploymentCredential`
4. `defaultSmtpCredential`
5. `migrationOwnerCredential`
6. `redisAclCredential`
7. `workloadAuthorizationCredential`
8. `sendgridControlPlaneCredential`
9. `sendgridInvitationSmtpCredential`
10. `openaiAdminReadCredential`
11. `openaiProjectServiceAccountCredential`
12. `r2SecretAccessKeyCredential`
13. `scannerWriterCredential`
14. `providerWorkloadAuthorizationCredential`
15. `providerDatabaseAppCredential`
16. `rotationCurrentCredential`
17. `rotationReplacementCredential`
18. `adminJwtCredential`
19. `adminSessionHmacCredential`
20. `signedUrlCredential`
21. `turnstileCredential`
22. `sentryApiCredential`
23. `sentryIngestCredential`
24. `cloudflareApiCredential`
25. `cloudflareTunnelConnectorCredential`

Decoded secrets are pairwise distinct and cannot match any active, previous or
overlap production digest. JWT workload credentials are verified against the
bound deployment secret and exact deterministic admin claims. The Sentry ingest
credential is only the project public key, not a DSN. R2 access-key ID and
SendGrid/Sentry public keys are identities, not secret material.

PostgreSQL bootstrap, app, migration and provider PGPASS targets are separate.
The provider role receives only the allowlisted cleanup/readback tables and no
DDL or role-management authority. Authentication failure is not accepted as a
permission-denial proof.

## 5. Read-only provider preflight

Provider identity is proved before mutation:

- SendGrid: parent username readback; exact subuser; exact sender; Event Webhook
  settings, enabled signature verification, destination, event set, webhook ID
  and public key. Subuser calls carry the exact `on-behalf-of` header.
- OpenAI: the admin read credential calls
  `/v1/organization/projects/{project_id}` and proves ID, name and active status.
  The separate project service credential calls `/v1/models` with the exact
  `OpenAI-Project` header and must receive the same project identity header.
- R2: SigV4 identity uses the exact account, access-key ID, bucket and region.
- Sentry: the US management origin is `https://sentry.io`; DE is
  `https://de.sentry.io`. Project keys are read back, the supplied public key
  selects one DSN, and the derived ingest host/path is region/project checked.
- Cloudflare: exact single zone/account result, UUID tunnel, tunnel ingress,
  DNS route, WAF phase and `entry_point_ruleset` readback.
- ClamAV: exact image and definitions digests plus a safe scan and EICAR verdict.

A successful HTTP status by itself is never identity evidence.

## 6. Composition and lifecycle

The primary stack runs the exact candidate images. The failed-deploy gate uses a
separate, internal-only rollback-probe container: previous release, injected
candidate failure, then exact previous release restoration. It never replaces
the primary candidate stack.

The composition is one run-labelled network, persistent volumes and the
PostgreSQL, Redis, ClamAV, fault-proxy, API, worker and frontend containers.
Only API and frontend publish exact loopback ports. Database, Redis, ClamAV,
fault proxy and its admin port remain internal. Containers use exact service
users, read-only root filesystems where compatible, `cap-drop ALL`,
`no-new-privileges`, and bounded tmpfs/write volumes. ClamAV bypasses `/init` and
runs `clamd --foreground` as UID 1000 against the preloaded read-only definition
volume; freshclam is not active during rehearsal.

Lifecycle provision registers mutation intent before every object, injects
private bytes through fixed `docker exec -i` stdin into role-owned tmpfs, applies
migrations, verifies DB grants/denials, creates the deterministic fixture set in
one transaction, proves API/frontend/worker/ClamAV/fault-proxy readiness and
produces the baseline-app signed-URL receipt.

Cloudflared is a host-controller managed process group. Its connector token is a
private file, not argv/env. Readiness binds tunnel, hostname, origin, metrics and
public-health digests. TERM has a bounded grace period, followed by
identity-checked KILL; unresolved process identity remains journaled.

Recovery and finalize share one idempotent dispatcher. Remote resources are
cleared first, then product fixtures, local transient state, supervised process
groups, containers, volumes and network. Entries are removed from the durable
journal only after exact absence/readback. Non-run-owned inventory must equal
the bound persistent baseline. All five cleanup counts must be zero.

## 7. Eight gates

The fixed adapters are:

```text
backup-restore
failed-deploy
forward-fix
redis-outage
provider-outage
secret-rotation
sentry
cloudflare-waf
```

Each child receives the fixed 26-token argv and a minimal environment. No hidden
selector, product control API or arbitrary SQL surface exists. Direct operations
use fixed Docker/psql/Redis/faultctl/provider calls and allowlisted query IDs.

- Backup/restore verifies a deterministic catalog/fixture hash, SSH signature
  against the bound trust root, isolated restore DB, and post-drop absence.
- Failed deploy proves exact previous-to-candidate failure-to-previous rollback
  in the rollback probe and exact health/image/source readback.
- Forward fix uses an absent-before disposable clone, proves partial failed
  schema state, repair migration, migration-table counts, tenant writer, cleanup.
- Redis outage records durable intent during the cut, restores authenticated
  PING, drains unique terminal work, and cleans queue/product state.
- Provider outage cuts real mail, AI, R2 and ClamAV routes, proves recovery and
  tenant-scoped cleanup. A baseline-app signed URL is waited through its bound
  TTL and must then be denied.
- Secret rotation recreates the backend container across current-only,
  overlap and replacement-only phases and proves old rejection/new acceptance.
- Sentry uploads every exact minified/map pair, proves API readback and one real
  symbolicated frame, and removes only the exact project-bound event issue and
  source-plus-128-bit-run release. An ambiguous release create keeps its journal
  entry unless three `404` readbacks span the fixed 30-second consistency window.
- Cloudflare WAF creates only run-described temporary rules, probes challenge/
  block/allow, deletes its own rules and preserves concurrent baseline changes.
  The target is exactly one staging-only label below the reviewed `neryth.com`
  parent zone; alternate and production-marked parent zones are rejected.

Exit zero is not PASS. Every assertion, computed observation, journal transition,
absence readback and cleanup count must match the exact exported schema.

## 8. Operator commands

Run all contract, adapter, lifecycle and hostile tests with Node 22.13:

```bash
npm run test:staging-gate
```

Run read-only preflight explicitly:

```bash
/bin/bash -p /opt/neryth/staging-gate/staging-gate-orchestrator.sh \
  --dry-run \
  --target staging \
  --expected-sha "$EXPECTED_SHA" \
  --run-id "$RUN_ID" \
  --approval "$APPROVAL" \
  --rehearsal-manifest "$REHEARSAL_MANIFEST" \
  --evidence-dir "$EVIDENCE_DIR" \
  --gates 'backup-restore,failed-deploy,forward-fix,redis-outage,provider-outage,secret-rotation,sentry,cloudflare-waf'
```

After an explicitly authorized staging run, independently verify the signed
receipt and the full v6 chain:

```bash
/bin/bash -p /opt/neryth/staging-gate/verify-staging-gate-receipt.sh \
  --expected-sha "$EXPECTED_SHA" \
  --receipt "$RECEIPT" \
  --signature "$RECEIPT.sig" \
  --approval "$APPROVAL" \
  --rehearsal-manifest "$REHEARSAL_MANIFEST" \
  --application-config "$APPLICATION_CONFIG" \
  --image-manifest "$IMAGE_MANIFEST" \
  --definitions-manifest "$DEFINITIONS_MANIFEST" \
  --definitions-artifact "$DEFINITIONS_ARTIFACT" \
  --cleanup-evidence "$CLEANUP_EVIDENCE" \
  --allowed-signers /private/etc/neryth/staging-gate/allowed_signers
```

The verifier re-loads and re-attests the exact v6 execution contract after
detached-signature verification. A valid receipt closes only this staging gate;
it never authorizes deployment.

## 9. External prerequisites still required

Before the first real `--execute`, an authorized operator must supply:

1. root-owned pinned Node, Docker, cloudflared, git, ssh-keygen and ps binaries;
   the exact root-owned staging engine under `/opt/neryth/staging-gate`; and the
   sole trust root `/private/etc/neryth/staging-gate/allowed_signers`
2. an exact immutable candidate SHA plus candidate and previous image digests
3. the reviewed ClamAV definitions manifest for the exact definitions artifact
4. production-Vite hidden source-map artifact v2/manifest v3 generated from that
   exact SHA, with maps absent from the served image
5. the pinned linux/arm64 fault-proxy image manifest produced from the reviewed
   source and digest-pinned Dockerfile
6. all twenty-five staging-only credentials and exact provider identities
7. the isolated Colima context, private state/evidence directories and an owner
   approval explicitly authorizing staging mutations

No repository test substitutes for these external identities. No provider,
Docker or production action has been performed by the implementation task.
Repository scripts are test/build inputs only: production dry-run, execution
and receipt verification deliberately reject a user-owned engine path. This
prevents a same-UID rename/ABA swap between hash re-attestation and process
startup.
