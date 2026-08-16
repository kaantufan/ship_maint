# Phase H — production-like staging rehearsal implementation

- Implementation base SHA: `4a6509ecf4f9e8e519ffb929e9249e97917f9979`
- Scope: non-mobile production-like staging gates
- Contract: approval v2 / rehearsal v6 / image v3 / provenance receipt v2 / application v1 /
  execution v2 / lifecycle v3 / credential policy v4 / evidence v2 / receipt v2
- Release authorization: `false`
- Live staging receipt produced: `no`
- Docker, provider or production mutation performed by this implementation: `no`

## Implemented boundary

Phase H replaces the old protocol-only adapter surface with a hash-bound direct
execution model. The manifest now binds the candidate and previous image sets,
non-secret runtime selectors, exact execution capabilities, twenty-five external
credential roles, the five trusted host tools, lifecycle/source dependencies,
fault-proxy supply chain, supervised cloudflared connector, scanner definitions,
source maps and receipt trust root.

The primary stack runs the candidate images in the exact
`colima-neryth-staging` Docker context. Local gates use fixed Docker, PostgreSQL,
Redis and faultctl operations. Provider gates use bounded request/Docker/database
primitives; no nonexistent product control API or caller-supplied SQL/URL surface
remains. Every mutation has durable intent, exact ownership readback and
absence-before-unregister cleanup.

Implemented semantic gates:

1. deterministic signed PostgreSQL backup and isolated restore
2. previous-release rollback probe with failure-injected candidate
3. disposable partial migration plus forward repair
4. durable work during Redis outage and unique terminal drain
5. SendGrid/OpenAI/R2/ClamAV outage, recovery and tenant cleanup
6. real container/env recreation through current/overlap/replacement rotation
7. per-file Sentry source-map upload, real frame symbolication and issue cleanup
8. hostname-scoped Cloudflare WAF mutation with concurrent-change preservation

## Lifecycle and recovery

Composition binds one run-owned internal network, persistent volumes, seven
candidate services and an internal-only rollback probe. Only API and frontend
publish loopback ports. Secrets/configs are injected over stdin into role-owned
tmpfs. Containers use reviewed service UIDs, bounded writable surfaces,
capability drop and no-new-privileges. ClamAV starts clamd directly against an
exact preloaded read-only definitions volume and proves safe/EICAR scanning.

The database bootstrap creates distinct owner/app/migration/provider roles,
default privileges and scoped post-migration grants. The provider role is
restricted to the fixed cleanup/readback surface. Lifecycle creates all eight
deterministic fixture identities in one transaction and proves API, frontend,
worker, database, Redis, scanner and fault-proxy readiness.

Cloudflared is kept alive by a process-group lease owned by the parent runtime.
Its secret token is file-mounted, readiness is digest-bound, unexpected exit
aborts active gates, and bounded TERM/KILL cleanup is identity checked.
The connector lease is published before readiness polling; malformed readiness
or early connector exit cancels and drains the active adapter before lifecycle
finalization, so no tunnel or late gate mutation can outlive cleanup.

Recovery handles local Docker/file/database/Redis transactions plus provider
fault routes, provider fixture discovery, Sentry event issue/release removal and
Cloudflare temporary-rule removal. Journal resources are removed only after
exact readback; no cleanup count is hardcoded.
Run-owned provider markers are fixed hexadecimal hashes rather than SQL `LIKE`
wildcard-bearing labels. Sentry release versions bind both source SHA and run
identity with the full 128-bit run marker and exact Sentry project. Ambiguous
creation keeps its durable journal entry unless three `404` readbacks span the
fixed 30-second provider-consistency window, so stale recovery cannot delete or
silently lose another run/project release at the same source SHA.

## Supply-chain artifacts

The source-map producer performs a clean exact-SHA Vite hidden-map build,
selects real trace-mapping probes, emits canonical source-map artifact v2 and
manifest v3, exports the exact frontend image and proves that served artifacts
contain neither `.map` files nor `sourceMappingURL`. A real local build produced
101 exact JS/map pairs, 100 named probes and one valid sourceless null-probe
chunk; this is build evidence only, not Sentry delivery evidence.

The fault-proxy producer pins Node 22.13 Alpine to the reviewed linux/arm64
manifest digest, passes `--platform linux/arm64`, binds Docker/source/Dockerfile
hashes, checks OS/architecture/user/entrypoint, and self-attests the daemon plus
`/neryth-faultctl` inside the image. No image build was run during this task.

The staged ClamAV definitions artifact is:

```text
/Users/kaantufan/.cache/neryth-staging-bootstrap/clamav-definitions-20260816.tar
sha256 c4f13acd8efdfb09b2724186cf7a01f553fff765adc061aacfc461e6709aadaa
```

It still requires its canonical definitions manifest before a live v6 contract
can load.

## Verification evidence

The final verification set covers:

- exact v6 contract/receipt linkage and deliberate v5 rejection
- all twenty-five credential roles and production-digest exclusion
- fixed argv/minimal environment and process-group crash recovery
- all eight adapter evidence schemas and cleanup-zero requirements
- direct local/provider gate hostile cases
- lifecycle, composition, cloudflared and fault-proxy failure paths
- source-map artifact v2 real-build compatibility
- root-owned host installation, exact binary/engine inventory and five distinct
  namespace-scoped signing identities
- read-only production secret inventory, signed policy authority and exact
  production marker reconciliation with atomic no-replace publication
- separately signed production/candidate/rollback image authorities and the
  final live-inspected provenance receipt
- reviewed digest-pinned Redis, PostgreSQL and ClamAV upstream images; mutable
  registry tags are rejected before Docker execution
- crash-recoverable host publication with distinct exact candidate and rollback
  source checkouts, non-root self-contained source handoff, root-only bundle
  import, a durable pre-mutation journal and real child-SIGKILL recovery after
  private signing-key generation
- macOS ad-hoc re-signing of the unpublished copied `ssh-keygen`, bound to the
  exact system `codesign` input and reviewed post-signing digest
- literal independent Node/installer bootstrap digests plus atomic creation
  below the root-only canonical `/private/var/db` ancestor
- a disposable v6 orchestrator execution fixture that runs lifecycle provision,
  all eight executable adapters, finalize and signed receipt verification

The complete Node 22.13 staging command passed **246/246** tests with zero
failures, skips or cancellations. The adapter-only wildcard slice passed
**50/50**; the full orchestrator slice passed **17/17**, including SIGINT,
SIGTERM, SIGHUP, parent-SIGKILL recovery and the eight-gate signed-receipt path.
These tests exercise deterministic fake tools and isolated fixture state; they
are not a live provider or Docker rehearsal.

## Remaining external prerequisites

The implementation is ready for reviewed input binding, but a real rehearsal
cannot be claimed until all of the following exist:

1. root-owned pinned host binaries under `/opt/neryth/bin`
2. an exact root-owned staging engine tree under `/opt/neryth/staging-gate`;
   repo-local scripts are intentionally rejected for production execution
3. root-owned `/private/etc/neryth/staging-gate/allowed_signers`, which is the
   only accepted standalone-verifier trust root
4. canonical approval/rehearsal/application/execution/image/lifecycle/config
   artifacts for one exact immutable candidate SHA
5. exact candidate and previous image digests, including produced fault-proxy
   and frontend/source-map artifacts
6. a canonical ClamAV definitions manifest for the staged definitions bytes
7. all twenty-five staging-only credentials and independently reviewed
   SendGrid, OpenAI, R2, Sentry and Cloudflare identities
8. explicit authorization to mutate only the isolated staging context

The current host has no noninteractive sudo path for installing the trust root,
and the external credentials were not supplied. Those are genuine operator and
provider prerequisites, not conditions that repository code can manufacture.

Mobile remains outside this phase and frozen as a separate external release
gate. Even a valid signed Phase H receipt sets `releaseAllowed:false`; deployment
still requires a later explicit owner decision.
