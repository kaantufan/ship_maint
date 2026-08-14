# Faz H — staging release rehearsal boundary

- Task 40 implementation base SHA: `18340637be51ffe0053fb82c5c88aebffa2c5fe6`
- Rebound repository HEAD: `c6a72f05110194a409e7abe095027de78276acce`
- Prior local guarded runtime SHA: `533d42cb00ee8fb4e568a82366a7f769af8e1dec`
- Status: `ENGINE_IMPLEMENTED_LOCAL / ADAPTER_EXTERNAL_INPUTS_ABSENT / BLOCKED_EXTERNAL_INPUT`
- Release authorization: `false`
- Receipt produced by this task: `no`
- Real staging or production target touched by this task: `no`

## What Task 40 closes

Task 40 replaces the staging-orchestrator stub boundary with a minimal local,
fail-closed execution engine. It validates an exact approval-v2 -> rehearsal
manifest-v1 -> image-manifest-v1 byte chain; binds the run, source SHA, staging
target, eight adapter executables/configs and Ed25519 signing key; and rejects
ambient target/provider configuration.

Every adapter config now carries the exact manifest target descriptor in a
fixed v1 envelope and a gate-specific exact allowlist of hash-bound,
staging-marked credential files; arbitrary Docker/Compose/account/profile/
cluster/argument selectors are not representable. A mismatched descriptor,
unexpected input key or input hash drift fails before any adapter. The fixed
adapter argv also supplies the bound rehearsal
manifest path, and preflight/execute evidence must state
`targetDescriptorVerified:true` after the adapter independently compares the
manifest/config targets and recomputes their target digest.

Credential files are no longer opaque arbitrary bytes. They use an exact
canonical secret-only schema bound to gate, input key and manifest target SHA.
The only payload is a canonical Base64 encoding of a bounded opaque token;
DSN/URL/hostname/IP/production/account/zone/endpoint/host/Docker/Compose/
cluster/profile/project/database/server selectors, structured values and extra
keys are rejected before adapter preflight. Effective routing must therefore
come from the authoritative manifest target, not credential material.

The engine performs canonical, owner/mode/link/hash-bound reads with no-follow
descriptors and metadata readback. Every bound path's ancestors through `/`
must be root/current-user owned and non-writable by group/other, except a
root-owned sticky temporary ancestor. Adapter executables are re-attested
directly before and after every spawn, closing untrusted ancestor rename/swap
TOCTOU. Execute mode first requires all eight real
bound executables to return read-only `READY` preflight evidence. It then spawns
them with fixed arguments, no shell, a minimal environment, bounded output,
timeouts and owned detached process-group cleanup. Parent
`SIGINT`/`SIGTERM`/`SIGHUP`, timeout, overflow and normal leader exit all use a
bounded TERM/KILL sequence and require group-empty readback before the engine
can continue. An exit code is never treated as evidence.

Both shell entrypoints use fixed `/bin/bash -p`, ignore ambient `BASH_ENV`,
caller `PATH` and Node preload hooks, and reject symlink invocation. They accept
only root-owned, single-link exact Node `22.13.0` at the fixed `/opt/neryth`
path, bound to a root-owned digest; ancestor safety, metadata and digest are
read back around the version probe and immediately before execution.

Each execute adapter must exclusively write exact-mode `0600` canonical JSON
that binds the source, rehearsal/image/config/executable/target digests, carries
the gate-specific exact true assertions, and proves cleanup. Raw URL, hostname,
IP, ID, body, token, DSN, credential, secret and provider-response fields are
rejected recursively.

A receipt is reachable only after eight semantic PASS artifacts, verified
cleanup, post-run Git/file re-attestation and successful signing with the bound
private key. The receipt includes `rehearsalManifestSha256`. The independent
read-only verifier now requires `--rehearsal-manifest` and revalidates the full
approval/rehearsal/image chain before accepting the signature and receipt.
Legacy approval v1/receipt shapes are deliberately rejected.

## What Task 40 does not close

No real adapter executables or configs were supplied, no authorized external
staging target was selected, and no trusted production verification key was
enrolled. Therefore the real workflow remains `BLOCKED_EXTERNAL_INPUT` with
exit 78 before mutation and without a success receipt.

The automated positive path uses real, hash-bound disposable executables in an
isolated temporary Git fixture. Those fixtures exercise the production adapter
protocol without a public test seam, network request or Desktop dependency;
they are test evidence only. They do not prove backup/restore, rollback,
forward-fix, Redis/provider outage, secret rotation, Sentry delivery or
Cloudflare WAF behavior on a production-like target.

The earlier local guarded rehearsal remains separate evidence: focused 5/5,
browser 48/48, PostgreSQL isolation 120/120 and AI/RAG 38/38 with zero skips;
63 migrations, pending-zero, restricted application-role posture and local
cleanup-zero were recorded against that prior isolated runtime. None of those
results is upgraded to external staging PASS by Task 40.

## Remaining external gates

Before a human production decision, an authorized operator must provide and
independently review all of the following outside the repository:

1. Canonical `0600` approval v2, rehearsal manifest v1 and image manifest v1
   bound to one immutable candidate SHA and one run ID.
2. Eight reviewed executable/config pairs, their exact credential-only input
   files and a disposable `0700` staging state directory, all transitively
   bound by SHA-256.
3. Staging-only database, Redis, object-storage, Sentry, Cloudflare and provider
   accounts whose identifiers and credentials never enter receipt evidence.
4. A reviewed Ed25519 receipt key plus a separately enrolled root-owned
   allowed-signers trust root.
5. A dry-run `READY`, followed by an explicitly authorized real execute run,
   eight semantic PASS evidence files, cleanup-zero and a signed receipt.
6. Independent receipt verification immediately before the separate owner
   approval. A valid receipt closes only this gate; it never authorizes deploy.
