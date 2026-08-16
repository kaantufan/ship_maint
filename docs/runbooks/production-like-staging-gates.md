# Production-like staging gate runbook

Status: **IMPLEMENTED, FAIL-CLOSED, LIVE REHEARSAL NOT YET EXECUTED**

Scope: non-mobile, isolated staging only. Production permission: **none**.

This is the operator contract for the eight release gates. It does not authorize
a deploy or any production request. `--dry-run` is read-only. `--execute` is a
real staging mutation and may be used only after every external prerequisite in
section 10 has been provisioned and independently reviewed.

## 1. Accepted contract chain

Only the following exact chain is accepted:

1. approval v2
2. rehearsal manifest v6
3. application config v1
4. execution config v2
5. image manifest v3 plus signed image-provenance receipt v2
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

## 8. Production trust installation and input-package generator

### 8.1 Root-owned host installation

`scripts/staging-gate-host-installer.cjs` is the sole supported installer. Its
non-root `export` phase freezes candidate and rollback source into two
self-contained, inode- and digest-bound Git bundles. `plan` is read-only.
`apply` must run from a root-owned bootstrap copy of
both the reviewed installer and the pinned Node 22.13.0 binary; running the
repository copy directly through `sudo node` is forbidden because it would
execute user-writable bytes before attestation.

The bootstrap sequence is fixed:

1. as the repository owner, run `export` against the exact clean checkout and
   produce a private `0700` handoff containing two `0600` bundles plus its
   canonical manifest;
2. copy the pinned Node and the exact committed installer into a new root-owned
   `0700` directory with `/usr/bin/install`;
3. verify both copied SHA-256 values, root ownership, single-link identity and
   modes before execution;
4. invoke the copied installer with `sudo env -i`, `PATH=/usr/bin:/bin`, an
   empty preload environment and the exact fixed argument vector below;
5. remove only that exact bootstrap directory and the user-owned handoff after
   `verify` succeeds.

The two digests below are the independent bootstrap authority for this exact
reviewed release. Do not recompute either expected value from the mutable source
checkout. A different byte requires a new reviewed release and a new literal:

```text
NODE_22_13_0_SHA256=5c79f8e198fd2456ea6660aaa6be218f9f44747f2306c7d0f5f97b087b2f2dfc
HOST_INSTALLER_SHA256=758a8d867d90706d10f892532306d8bc14f1e64fb9427e571fe950e1e26b7c0c
```

On the reviewed macOS host, the bootstrap copy and pre-execution checks are
exactly:

```bash
set -eu
candidate_sha='<exact-40-hex-candidate-sha>'
rollback_sha='<exact-40-hex-production-sha>'
handoff_manifest='<absolute-source-handoff-manifest>'
node_source='/Users/kaantufan/.cache/neryth-staging-bootstrap/extracted/node-v22.13.0-darwin-arm64/bin/node'
installer_source='/Users/kaantufan/Desktop/neryth/neryth-prod-12aug/scripts/staging-gate-host-installer.cjs'
bootstrap="/private/var/db/neryth-staging-bootstrap-${candidate_sha}"
expected_node_sha='5c79f8e198fd2456ea6660aaa6be218f9f44747f2306c7d0f5f97b087b2f2dfc'
expected_installer_sha='758a8d867d90706d10f892532306d8bc14f1e64fb9427e571fe950e1e26b7c0c'

test "$(id -u)" -ne 0
test ! -L "$node_source" && test ! -L "$installer_source"
test "$(/usr/bin/stat -f '%l' "$node_source")" = 1
test "$(/usr/bin/stat -f '%l' "$installer_source")" = 1
test "$(/usr/bin/env -i PATH=/usr/bin:/bin LANG=C LC_ALL=C /usr/bin/openssl dgst -sha256 -r "$node_source" | /usr/bin/awk '{print $1}')" = "$expected_node_sha"
test "$(/usr/bin/env -i PATH=/usr/bin:/bin LANG=C LC_ALL=C /usr/bin/openssl dgst -sha256 -r "$installer_source" | /usr/bin/awk '{print $1}')" = "$expected_installer_sha"
test "$(/usr/bin/stat -f '%u:%g:%Lp' /private)" = '0:0:755'
test "$(/usr/bin/stat -f '%u:%g:%Lp' /private/var)" = '0:0:755'
test "$(/usr/bin/stat -f '%u:%g:%Lp' /private/var/db)" = '0:0:755'
sudo /bin/mkdir -m 0700 "$bootstrap"
test "$(sudo /usr/bin/stat -f '%u:%g:%Lp' "$bootstrap")" = '0:0:700'
sudo /usr/bin/test ! -L "$bootstrap"
sudo /usr/bin/install -o root -g wheel -m 0555 "$node_source" "$bootstrap/node-22.13.0"
sudo /usr/bin/install -o root -g wheel -m 0444 "$installer_source" "$bootstrap/staging-gate-host-installer.cjs"
test "$(sudo /usr/bin/stat -f '%u:%l:%Lp' "$bootstrap/node-22.13.0")" = '0:1:555'
test "$(sudo /usr/bin/stat -f '%u:%l:%Lp' "$bootstrap/staging-gate-host-installer.cjs")" = '0:1:444'
test "$(sudo /usr/bin/env -i PATH=/usr/bin:/bin LANG=C LC_ALL=C /usr/bin/openssl dgst -sha256 -r "$bootstrap/node-22.13.0" | /usr/bin/awk '{print $1}')" = "$expected_node_sha"
test "$(sudo /usr/bin/env -i PATH=/usr/bin:/bin LANG=C LC_ALL=C /usr/bin/openssl dgst -sha256 -r "$bootstrap/staging-gate-host-installer.cjs" | /usr/bin/awk '{print $1}')" = "$expected_installer_sha"

sudo /usr/bin/env -i PATH=/usr/bin:/bin LANG=C LC_ALL=C \
  "$bootstrap/node-22.13.0" "$bootstrap/staging-gate-host-installer.cjs" plan \
  --handoff-manifest "$handoff_manifest" \
  --expected-sha "$candidate_sha" --rollback-sha "$rollback_sha" \
  --node-source "$node_source" \
  --docker-source '/Users/kaantufan/.cache/neryth-staging-bootstrap/extracted/docker-29.6.1/docker/docker' \
  --cloudflared-source '/Users/kaantufan/.cache/neryth-staging-bootstrap/extracted/cloudflared-2026.7.3/cloudflared'
```

Repeat the destination metadata and digest checks immediately before replacing
`plan` with `apply`. A mismatch is terminal; ownership changes never substitute
for the literal digest authority.

```text
export
  --repo <absolute-clean-source-checkout>
  --expected-sha <exact-40-hex-candidate-sha>
  --rollback-sha <exact-40-hex-production-sha>
  --handoff-dir <new-absolute-private-handoff-directory>

plan|apply
  --handoff-manifest <absolute-source-handoff-manifest>
  --expected-sha <exact-40-hex-candidate-sha>
  --rollback-sha <exact-40-hex-production-sha>
  --node-source <absolute-node-22.13.0-source>
  --docker-source <absolute-docker-29.6.1-source>
  --cloudflared-source <absolute-cloudflared-2026.7.3-source>

verify
  --expected-sha <exact-40-hex-candidate-sha>
  --rollback-sha <exact-40-hex-production-sha>
```

The installer transactionally publishes all five trust roots and refuses any
pre-existing destination. A root-only durable journal binds every unpublished
and published tree by inode and complete content inventory; ordinary failure,
process death and interrupted rollback recover only those exact owned trees.
Root `apply` never passes the user-owned repository to Git and forbids local,
shared or alternate-object cloning. It opens each exported artifact once with
`O_NOFOLLOW`, verifies its source-owner inode, metadata, size and SHA-256,
copies it `O_EXCL` into root-owned unpublished state, imports only that copy,
checks its exact ref/commit/tree, runs strict Git fsck and rejects alternates.
It installs the exact engine allowlist, separate clean candidate and rollback
source checkouts,
Node, Docker, cloudflared, Colima, Git, `ssh-keygen` and `ps`, plus five distinct
namespace-scoped Ed25519 key pairs. The installed binary and engine inventories
must match their manifest exactly; unlisted files, symlinks, hard links, digest
drift, unsafe ancestors or dirty Git state fail closed.

macOS kills a byte-for-byte copy of the platform-signed system `ssh-keygen`.
The installer therefore binds the exact root-owned `/usr/bin/codesign`, ad-hoc
signs only the unpublished `ssh-keygen` copy, and requires the reviewed
post-signing SHA-256 before that executable can enter the manifest.

### 8.2 Production marker reconciliation and image provenance

Production state reconciliation is deliberately separate from deployment. The
read-only audit command proves the exact live Git SHA, release manifest,
resolved Compose bytes, backend/worker/frontend images and source labels,
linux/amd64 platform, health and cutover quiescence:

```bash
/opt/neryth/bin/node-22.13.0 \
  /opt/neryth/staging-gate/staging-production-state-reconcile.cjs \
  audit '<exact-production-40-hex-sha>'
```

`apply <absolute-plan-path>` is a production mutation and is forbidden without
an action-time owner decision encoded in the exact fresh `0600` action-token
file beside the plan. It reattests the same live state under the pre-existing
deploy-lock inode and can only publish the missing deployed-SHA marker with an
atomic no-replace rename. It never deploys, restarts or unquiesces a service.

After production identity is unambiguous, the installed image workflow owns the
three fixed phases below. Production, candidate, rollback and final receipt
namespaces use four cryptographically distinct keys. Candidate and rollback
builds run only in the isolated arm64 Colima profile and a loopback-only,
run-owned ephemeral registry; crash recovery cleans only journaled label-owned
objects.

```bash
IMAGE_WORKFLOW=/opt/neryth/staging-gate/staging-image-provenance-workflow.cjs
PINNED_NODE=/opt/neryth/bin/node-22.13.0

"$PINNED_NODE" "$IMAGE_WORKFLOW" collect-production \
  '<exact-production-40-hex-sha>'
"$PINNED_NODE" "$IMAGE_WORKFLOW" build-staging \
  '20260816T120000Z-release' \
  '<exact-candidate-40-hex-sha>' \
  '<exact-production-40-hex-sha>'
"$PINNED_NODE" "$IMAGE_WORKFLOW" finalize \
  '20260816T120000Z-release' \
  '<exact-candidate-40-hex-sha>'
```

### 8.3 Input-package generator

`scripts/staging-gate-input-package.cjs` is the only supported producer for the
v6 input chain. It never creates provider identities, calls provider APIs, builds
images or supplies substitute digests. Provider resources, candidate/baseline
image digests, fresh definitions, production-Vite source maps and the
fault-proxy image manifest must already exist as independently reviewed inputs.

The two trusted trees are deliberately separate:

- `/opt/neryth/staging-gate` is the root-owned engine tree. Runtime, lifecycle,
  adapters and their dependency bindings come only from this tree.
- `/opt/neryth/source` is a separate root-owned, clean Git checkout at the exact
  requested SHA. It is the project root used by the orchestrator. `init` proves
  its exact `HEAD`, empty tracked/untracked status and root-owned, non-writable
  tracked inventory before creating anything.

The pinned Node, Docker and cloudflared binaries remain under `/opt/neryth/bin`.
The allowed-signers trust root remains
`/private/etc/neryth/staging-gate/allowed_signers`. Installing a source checkout
inside the engine tree, binding repository-owned adapter paths, or using a dirty
checkout is rejected.

Public trust artifacts (`allowed_signers`, the hashed production credential
policy, its authority receipt and detached signature) are root-owned, single-link
and exact `0644`: the rehearsal user may read but cannot replace them. Private
signing keys and every credential remain exact `0600`. The policy is accepted
only with a fresh, root-authority signed receipt over its canonical SHA-256,
ordered 25-role inventory, source identity and snapshot timestamp.

The production credential policy is never operator-authored. The root authority
accepts only the output of the fixed read-only production collector, which
proves the exact production Git SHA, deployed-SHA marker, fresh capture time and
canonical allowlisted secret-name digest inventory over the `ssh neryth` route.
The CLI has no raw `produce` command:

```bash
/opt/neryth/bin/node-22.13.0 \
  /opt/neryth/staging-gate/staging-credential-policy-authority.cjs \
  collect-production '<exact-production-40-hex-sha>'
```

Missing or mismatched production deployment markers block authority creation;
the collector never sources the remote `.env` and never returns secret bytes.

Every operator-supplied JSON/file is a canonical, absolute, owner-owned `0600`
file under a `0700` staging-only tree. Output roots containing a `prod` or
`production` path marker are rejected. No phase overwrites an existing file.
Partial local-generation and seal transactions remove only their own
identity-checked unpublished files.

The provider descriptor v1 is non-secret and uses this exact ordered shape:

```text
schemaVersion, scope,
cloudflare(accountId,parentZone,zoneId,dnsRecordId,tunnelId,tunnelConfigurationSha256,rulesetId),
sentry(organization,region,project,projectId,ingestHost),
mail(provider,parentUsername,subuser,subuserId,senderAddress,testRecipientAddress,eventWebhookPublicKeySha256,eventWebhookId),
ai(provider,projectId,projectName,chatModel,embeddingModel),
storage(provider,accountId,accessKeyId,bucket,region),
scanner(provider,imageDigest,definitionsDigest,writerContract,writerUsername),
turnstile(siteKey), signing(signerIdentity)
```

The image input descriptor v2 is non-secret, but operator-authored digest lists
are not image provenance. Seal emits image manifest v3 and accepts only the
signed image-provenance chain: authoritative
production deployment readback, exact-source arm64 candidate build, exact
production-source arm64 rollback build, and live Docker inspections immediately
before use. Credential policy v4 contains only canonical sorted SHA-256 digest
lists for the exact 25 roles; secret bytes are forbidden in that file.

Run the six fixed phases with pinned Node 22.13.0. Arguments are positional and
ordered exactly as shown:

```bash
INPUT_LAUNCHER=/opt/neryth/staging-gate/staging-gate-input-package.sh
PACKAGE_ROOT=/private/var/tmp/neryth-staging-gate/20260816T120000Z-release

"$INPUT_LAUNCHER" init \
  --output-root "$PACKAGE_ROOT" \
  --run-id '20260816T120000Z-release' \
  --source-sha '<lowercase-40-hex>' \
  --provider-descriptor '/absolute/0600/provider-descriptor.json'
```

Import only the eleven external roles below. Secret material is read exclusively
from stdin: never place it in argv, an exported environment variable, a command
log or a durable provider descriptor. The interactive shell variable below is
not exported and is cleared immediately:

```bash
IFS= read -r -s GATE_SECRET
printf '%s' "$GATE_SECRET" | "$INPUT_LAUNCHER" import-credential \
  --output-root "$PACKAGE_ROOT" \
  --role 'cloudflareApiCredential'
unset GATE_SECRET
```

Repeat the stdin import for
`defaultSmtpCredential`, `sendgridControlPlaneCredential`,
`sendgridInvitationSmtpCredential`, `openaiAdminReadCredential`,
`openaiProjectServiceAccountCredential`, `r2SecretAccessKeyCredential`,
`turnstileCredential`, `sentryApiCredential`, `sentryIngestCredential` and
`cloudflareTunnelConnectorCredential`. Then create
the remaining pairwise-distinct local secrets and the two exact HS256 workload
JWTs:

```bash
"$INPUT_LAUNCHER" generate-local --output-root "$PACKAGE_ROOT"
```

Seal consumes only real producer outputs. The definitions and source-map
manifests must point to their exact artifacts. The fault-proxy manifest must bind
the installed reviewed source, digest-pinned Dockerfile, pinned Docker client and
candidate image digest. The signing key is proved against the exact root-owned
allowed-signers identity. The Colima VM hash is not an argument: seal derives it
with the trusted engine's `deriveColimaVmIdentitySha256` using fixed read-only
Docker context-inspect/info readbacks.

```bash
"$INPUT_LAUNCHER" seal \
  --output-root "$PACKAGE_ROOT" \
  --image-descriptor '/absolute/0600/image-input.json' \
  --definitions-manifest '/absolute/0600/definitions-manifest.json' \
  --source-map-manifest '/absolute/0600/source-map-manifest.json' \
  --fault-proxy-image-manifest '/absolute/0600/fault-proxy-image.json' \
  --credential-policy '/private/etc/neryth/staging-gate/production-credential-policy.json' \
  --sendgrid-webhook-public-key '/absolute/0600/sendgrid-webhook-public-key.txt' \
  --signing-private-key '/absolute/0600/receipt-signing-key'
```

Approval is a separate owner action and binds the immutable rehearsal hash. It
does not authorize production or deployment:

```bash
"$INPUT_LAUNCHER" approve \
  --output-root "$PACKAGE_ROOT" \
  --decision 'STAGING_REHEARSAL_APPROVED'

"$INPUT_LAUNCHER" verify --output-root "$PACKAGE_ROOT"
```

`verify` calls `loadExecutionContract` over the published approval/rehearsal
chain. A successful generator exit proves only that the package is structurally
and cryptographically loadable; live provider preflight and every semantic gate
still have to pass.

## 9. Operator commands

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

## 10. External prerequisites still required

Before the first real `--execute`, an authorized operator must supply:

1. root-owned pinned Node, Docker, cloudflared, git, ssh-keygen and ps binaries;
   the exact root-owned staging engine under `/opt/neryth/staging-gate`; the
   separate exact-SHA, clean, root-owned Git checkout under `/opt/neryth/source`;
   and the sole trust root
   `/private/etc/neryth/staging-gate/allowed_signers`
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
