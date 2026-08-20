# AI quality release runner

The production AI/RAG release gate is fail-closed. Its only supported execution
locus is the owner's **Darwin arm64** Mac and the dedicated Colima profile
`neryth-staging` / Docker context `colima-neryth-staging`. Evaluation containers
run as `linux/arm64`; the host controller never uses Docker's ambient context.
The interactive owner account is not a Docker authority. Root invokes the
reviewed wrapper, which drops permanently to the non-login
`_neryth_ai_eval` UID/GID before Node starts. The wrapper rejects an inherited
supplementary group list; both the root entry identity and the final service
identity must have zero supplementary groups.

## Immutable host authority

The existing staging host installer publishes the reviewed
`scripts/ai-eval-host-installer-v1.cjs` into the root-owned staging engine. The
AI installer then provides four commands: `plan`, `apply`, `verify`, and
`rollback`. Root `apply` never imports or executes JavaScript from a user-owned
checkout. It accepts only an owner-reviewed, root-staged mode `0700` handoff,
and compares the controller and wrapper bytes with the exact root-owned staging
source at `/opt/neryth/source` before publishing anything.

The authority is pinned to:

- `/opt/neryth/bin/node-22.13.0` — Darwin arm64 Node 22.13.0.
- `/opt/neryth/bin/docker-29.6.1` — Darwin arm64 Docker CLI 29.6.1.
- `/usr/bin/clang` — Apple compiler SHA-256
  `179301dcb41ea78accc3fa0048a7e6f6710d891945a751a34addd622020c1818`.
- `/opt/neryth/bin/neryth-ai-eval-release-v1` — thin Mach-O arm64 wrapper.
- `/opt/neryth/libexec/neryth-ai-eval-release-v1.cjs` — controller from the exact candidate.
- `/private/etc/neryth/ai-quality/allowed_signers` — the single external
  Ed25519 principal `neryth-ai-quality-release`.
- `/private/etc/neryth/ai-quality/{egress-policy.json,docker-authority.json}` —
  exact egress and Colima daemon authority.
- `/private/etc/neryth/ai-quality/docker-config` — create-if-absent root-owned
  Docker client/context store. Its `config.json`, hashed context directory and
  `meta.json` are exact receipt-bound files; the endpoint is copied from the
  approved daemon policy. The endpoint is exactly
  `/private/var/lib/neryth-ai-eval/.colima/neryth-staging/docker.sock`, owned
  mode `0600` by the dedicated non-login service UID/GID. Its service tree is
  writable only by that identity and its outer ancestors are root-owned. The
  interactive owner cannot replace the socket during Docker CLI connection.
  The wrapper and every Docker child use this fixed `DOCKER_CONFIG`, never a
  context or Colima socket under the interactive user's `HOME`.

The wrapper may be entered only with real/effective root identity. It clears
supplementary groups, drops to the exact receipt-bound service UID/GID, and
starts pinned Node with `env -i`; direct interactive execution, `NODE_OPTIONS`,
ambient credentials, package scripts and host `node_modules` are rejected
before the controller. The installer publishes create-if-absent targets only,
records every object intent in a fsynced mode `0600` journal, activates last,
and rolls back only receipt-bound inode/hash matches. It does not claim secure
erasure on SSD storage.

## Plan and action-time installation

First create the handoff outside the checkout. The three policy inputs are
independently reviewed public authority files; no provider secret or signing
private key belongs in this package.

```sh
/opt/neryth/bin/node-22.13.0 scripts/ai-eval-host-installer-v1.cjs plan \
  --expected-sha <40-lowercase-hex-candidate> \
  --repo <canonical-clean-checkout> \
  --output <canonical-external-handoff-directory> \
  --allowed-signers <external-allowed-signers> \
  --egress-policy <external-egress-policy-json> \
  --docker-authority <external-docker-authority-json>
```

The operator reviews the manifest, moves it to a root-owned directory without
overwriting an existing path, applies owner `root`, directory mode `0700` and
file mode `0600`, then invokes the already installed engine copy with an exact
environment. This is intentionally an action-time `sudo` step and is never run
by CI or by the evaluator.

```sh
cd /opt/neryth/source/backend
sudo env -i \
  PATH=/usr/bin:/bin LANG=C LC_ALL=C TZ=UTC HOME=/var/empty \
  DEVELOPER_DIR=/Library/Developer/CommandLineTools \
  GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \
  GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 \
  /opt/neryth/bin/node-22.13.0 \
  /opt/neryth/staging-gate/ai-eval-host-installer-v1.cjs apply \
  --expected-sha <same-candidate-sha> \
  --package <root-owned-handoff-directory>
```

Verification and an explicit receipt-bound rollback use the same exact `env -i`
prefix:

```sh
... ai-eval-host-installer-v1.cjs verify --expected-sha <candidate-sha>
... ai-eval-host-installer-v1.cjs rollback --expected-sha <candidate-sha>
```

No-overwrite is absolute: if any target exists, `apply` fails before
publication. A pending crash journal is recovered before a later apply.

## Dedicated Colima service identity

The authority policy contains the reviewed numeric UID/GID for the existing
non-login `_neryth_ai_eval` user and group. `apply` and `verify` read that
mapping through fixed `/usr/bin/dscl` calls and require:

- UID and primary GID are integers from 1 through 499 and match the policy.
- The UID resolves globally to exactly `_neryth_ai_eval`; the GID resolves
  globally to exactly the dedicated `_neryth_ai_eval` group and is not a
  shared system group such as `staff`.
- Neither `GroupMembership` nor UUID-based `GroupMembers` lookup returns any
  supplementary membership for the service user.
- Shell is `/usr/bin/false`.
- Home is `/private/var/lib/neryth-ai-eval`, owned by the service identity and
  mode `0700`; its outer ancestors are root-owned and non-writable.
- Pinned `/opt/neryth/bin/colima-0.10.3` has SHA-256
  `55278419bd4288e4ab11eb30be13f5e655f3886c0979b68e435df910dbc9bbdf`.

Account creation is an explicit one-time root action and must refuse an
existing name, UID, GID or home with different metadata. There is no setuid
binary and no persistent passwordless sudo rule. Root starts pinned Colima as
the service identity, not as the interactive owner:

The root process that invokes the installed evaluator wrapper must itself have
real/effective UID and GID zero and an empty supplementary-group list. The
wrapper refuses inherited groups instead of silently normalizing an ambiguous
root launch. The action-time root executor must verify that precondition before
using the evaluation commands below.

```sh
sudo -u _neryth_ai_eval env -i \
  PATH=/opt/neryth/bin:/usr/bin:/bin \
  HOME=/private/var/lib/neryth-ai-eval \
  LANG=C LC_ALL=C TZ=UTC \
  /opt/neryth/bin/colima-0.10.3 start \
  --foreground --profile neryth-staging --arch aarch64 \
  --runtime docker --vm-type vz --activate=false --ssh-agent=false \
  --mount /private/var/lib/neryth-ai-eval:w
```

The service tree contains the evaluator temp/artifact/state/input roots so the
VM does not need an interactive-user mount. Root stages provider and seed input
under this tree, then changes ownership to the service UID/GID before invoking
the release wrapper.

## Runner isolation and supply-chain evidence

The image is pinned to Node 22.13 Alpine for `linux/arm64` at digest
`9090fa64b73b14ab658d907e7916afcb1633e4bdd5134f9b1be4a21a6c56f0b8`.
Every APK is an exact version and SHA-256 from the Alpine v3.21 aarch64
repository and is installed with `--no-network`. The signed artifact set binds
the image ID, platform, source and lock manifests, npm inventory, CycloneDX
SBOM, APK inventory and build receipt. The standalone gate independently copies
and re-hashes those bytes from the exact image.

Prisma 5.22.0 native engines are independently pinned to engine commit
`605197351a3c8bdd595af2d2a9bc3025bca48ea2` and target
`linux-musl-arm64-openssl-3.0.x` in
`backend/scripts/ai-eval-prisma-engine-lock.json`. BuildKit downloads only the
two checksum-addressed compressed artifacts, expands them under a networkless
build step, verifies their expanded hashes and sizes, and runs `prisma generate`
with exact local engine paths and `--network=none`. The image entrypoint hashes
the installed query and schema engines into
`runner-prisma-engine-inventory.json`; that inventory, its lock hash and the
image build receipt are copied out, signed, and independently revalidated by
the standalone gate.

The controller reattests the root-owned Docker CLI, canonical Colima socket,
root-owned Docker config/context bytes, context endpoint and daemon identity
before and after every Docker operation.
The identity binds daemon ID/name/version, Linux arm64 platform, security
options and data-root. Each receipt binds the observed socket instance and
daemon identity as `transportSessionIdentitySha256`. This detects endpoint or
observed identity drift during a run; it deliberately does **not** claim to
detect an otherwise invisible inner-daemon restart that preserves both the
supervisor socket and Docker's reported identity. A context-store inode swap,
service-socket replacement or image-platform drift fails closed.

After the runtime journal or provider-key copy exists, Docker build, pull,
create, inspect, copy, exec, service wait, worker, gate and cleanup operations
all run as detached asynchronous process groups. `SIGINT`/`SIGTERM` propagates
through `AbortSignal`, performs bounded `TERM` then `KILL`, awaits child exit,
and only then drains journal-bound key/runtime bytes. No ten-minute synchronous
Docker call can block the signal loop.

Startup recovery treats host-private residue and Docker objects as separate
authorities. It first verifies the journal-bound inode, owner, mode, size and
SHA-256 of each private runtime file, overwrites and unlinks those exact files,
and fsyncs their parent directories. This local cleanup does not require the
old Docker daemon. If the observed daemon identity differs from the journal,
container and network cleanup is not attempted: the journal and its exact
unresolved Docker object records remain in place and every later evaluation
continues to fail closed. An operator must restore and reattest the original
daemon authority for automatic receipt-bound cleanup; deleting or editing the
journal is not a recovery procedure and cannot produce cleanup-zero evidence.

The worker, PostgreSQL and Redis join only a per-run `--internal` network. A
bounded CONNECT proxy joins that network and the separately attested egress
network; it permits only `api.openai.com:443`, rejects private/reserved DNS
answers, and pins the resolved public address for connect. The worker never
receives a direct external interface or the Docker socket.

Provider, database-owner and public configuration runtime roots are separate.
PostgreSQL never sees the OpenAI key path or bytes. The application DB role is
created with bounded `docker exec -i psql` stdin and then connection-probed.
Seed manuals are checksum-bound and mounted read-only at the evaluator's exact
`/workspace/tmp/pdfs` path.

## Evaluation and external signature

The OpenAI credential must be staged by root as an external service-UID-owned
mode `0600` file. The five checksum-pinned manuals must be in an external
service-UID-owned mode `0700` directory containing no extra paths. Do not place
either input in the interactive owner's writable checkout.

```sh
cd /opt/neryth/source/backend
sudo env -i \
  PATH=/usr/bin:/bin LANG=C LC_ALL=C TZ=UTC HOME=/var/empty \
  /opt/neryth/bin/neryth-ai-eval-release-v1 evaluate \
  --expected-sha <candidate-sha> \
  --ack NERYTH_DISPOSABLE_RAG_EVAL \
  --openai-key-file <external-service-owned-mode-0600-key-file> \
  --seed-pdf-directory <external-service-owned-mode-0700-seed-directory>
```

The evaluator returns `awaiting-external-signature`; it never receives the
release private key. The external authority signs the attestation:

```sh
ssh-keygen -Y sign \
  -f <external-release-private-key> \
  -n neryth-ai-quality-release-v1 \
  < <artifact-dir>/ai-quality-release-attestation.json \
  > <external-signature-path>
```

Root then copies that detached signature, without overwrite, into the dedicated
service input tree and applies the service UID/GID with mode `0600`. The private
signing key never enters that tree.

The externally staged OpenAI key file is an input, not evaluator-owned runtime
state. After either success or abort, the operator removes that exact staged
file and fsyncs its parent directory; if its custody is uncertain, the operator
rotates the provider credential. The evaluator makes no secure-erasure claim
for SSD storage.

Then run the standalone gate:

```sh
cd /opt/neryth/source/backend
sudo env -i \
  PATH=/usr/bin:/bin LANG=C LC_ALL=C TZ=UTC HOME=/var/empty \
  /opt/neryth/bin/neryth-ai-eval-release-v1 quality-gate \
  --expected-sha <same-candidate-sha> \
  --artifact <canonical-external-artifact-dir> \
  --signature <canonical-external-signature-path>
```

The gate repeats exact HEAD and all-untracked cleanliness checks before and
after, reattests host/runner authority, verifies the detached signature and
requires cleanup-zero evidence. It cannot pass from a handwritten local
artifact.

## Current external prerequisite

The local readback on 2026-08-20 found the pinned Node, Docker, wrapper and
allowed-signers targets absent. Source and hostile tests can therefore be green,
but a real provider evaluation remains correctly **BLOCKED** until the host
owner performs the reviewed staging-host install and AI `apply` above,
provisions the approved public trust files, supplies an external key file, and
provisions the `_neryth_ai_eval` non-login UID/GID and its mode `0700` service
home, then starts pinned Colima 0.10.3 with that exact service identity and
`HOME=/private/var/lib/neryth-ai-eval`. The ordinary owner account must not own
or start this profile. No purchase is required by this workflow.
