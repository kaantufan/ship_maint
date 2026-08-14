# Production-like staging evidence gates

This runbook defines the local execution and evidence boundary for the eight
production-like staging rehearsals. It does **not** authorize production, and a
successful receipt does not authorize a deploy, DNS change, provider publish,
store submission or production-data mutation.

The repository provides the fail-closed engine and verifier. Real adapters,
staging-only credentials, a staging target, a reviewed signing key and a
root-owned verifier trust root are external operator inputs. Until those inputs
exist and all eight real adapters pass, the release state remains
`BLOCKED_EXTERNAL_INPUT`.

## Trust and filesystem boundary

Create an owner-only external directory; never place target details,
credentials, adapter configuration or signing material in the repository.

```bash
umask 077
mkdir -m 700 /absolute/owner-only/neryth-staging-run
mkdir -m 700 /absolute/owner-only/neryth-staging-state
```

The approval, rehearsal manifest, image manifest, eight adapter configs, 12
credential-only input files, forbidden-production-secret digest policy and
private signing key must be canonical absolute
regular files owned by the current user, have one link, and use exact mode
`0600`. Every adapter executable
must be a canonical absolute regular file owned by the current user, have one
link, be owner-executable and not be group/world writable. The evidence and
target state directories must be canonical, symlink-free, current-user-owned
and exact mode `0700`.

Reads are size-bounded and use no-follow file descriptors plus bigint metadata.
Device, inode, owner, group, mode, link count, size and nanosecond timestamps
are compared before, during and after the read. All bound bytes and the exact
Git HEAD/clean-worktree state are re-attested after adapter preflight, after the
eight executions and before receipt publication.

Every bound path also validates its complete ancestor chain through `/`.
Ancestors must be canonical real directories owned by root or the current user
and must not be group/world writable; the only exception is a root-owned sticky
temporary ancestor. This prevents an untrusted rename/swap between file
attestation and path-based adapter spawn. Each executable is additionally
re-attested immediately before and after every preflight and execute spawn.

Unset ambient variables whose name contains a standalone `STAGING`, `DOCKER`,
`COMPOSE`, `DATABASE`, `PROVIDER`, `CREDENTIAL` or `CREDENTIALS` segment. The
engine rejects them; target and credential selection must come only from the
hash-bound manifest/config files. Git is selected only from reviewed absolute
system locations, not caller `PATH`. The public shell entrypoints use fixed
`/bin/bash -p` so ambient `BASH_ENV` and imported shell state cannot preload
code. They accept Node only at `/opt/neryth/bin/node-22.13.0`, with a root-owned
single-link digest at `/opt/neryth/bin/node-22.13.0.sha256`. Every ancestor,
owner, mode, link count, metadata snapshot and SHA-256 is checked before and
after the version probe and immediately before execution, then Node is launched
through an empty environment. Caller
`PATH`, `NODE_OPTIONS`, preloads and symlinked entrypoint paths are not trusted.

## Immutable input chain

All JSON artifacts use UTF-8, compact `JSON.stringify` form and exactly one
trailing newline. Key order is part of the contract and additional fields are
rejected.

The image manifest remains v1 and binds the exact candidate SHA to three image
digests:

```json
{"version":1,"sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","images":{"backend":"sha256:1111111111111111111111111111111111111111111111111111111111111111","frontend":"sha256:2222222222222222222222222222222222222222222222222222222222222222","worker":"sha256:3333333333333333333333333333333333333333333333333333333333333333"}}
```

The rehearsal manifest is v3. It is the only accepted source for image path,
raw staging target/provider identity, adapter/config bindings, credential policy
and the signing key:

```json
{"schemaVersion":3,"scope":"neryth-production-like-staging-rehearsal","run":{"id":"20260814T120000Z-example"},"source":{"sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},"image":{"manifestPath":"/absolute/owner-only/neryth-staging-run/images.json","manifestSha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"},"target":{"environment":"staging","hostname":"staging.neryth.com","targetIp":"127.0.0.1","stateDirectory":"/absolute/owner-only/neryth-staging-state","composeProject":"neryth-staging-example","cloudflareParentZone":"neryth.com","cloudflareAccountId":"11111111111111111111111111111111","sentryOrganization":"neryth","sentryProject":"neryth-staging","sentryProjectId":"4501234567890123","externalProviders":{"mail":{"provider":"cloudflare-email","accountId":"11111111111111111111111111111111","senderAddress":"gate@staging.neryth.com","testRecipientAddress":"receipt@staging.example.invalid"},"ai":{"provider":"openai","projectId":"proj_aaaaaaaaaaaaaaaaaaaaaaaa","projectName":"neryth-staging","chatModel":"gpt-4o-mini","embeddingModel":"text-embedding-3-small"},"storage":{"provider":"cloudflare-r2","accountId":"11111111111111111111111111111111","accessKeyId":"22222222222222222222222222222222","bucket":"neryth-staging-gate","region":"auto"},"scanner":{"provider":"clamav","imageDigest":"sha256:c730bead5fe766dc0edbac5e389b71fc1403a5d3a35c6af9397ad79a52fdc27a","definitionsDigest":"sha256:2be7c3812c81f4f0f9577f718d3bb644e0fd6e021d74b3289fe203bcbdc2ece1","writerContract":"document-malware-scan-v1"}}},"adapters":{"backupRestore":{"executablePath":"/absolute/adapters/backup-restore","executableSha256":"1111111111111111111111111111111111111111111111111111111111111111","configPath":"/absolute/config/backup-restore.json","configSha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},"failedDeploy":{"executablePath":"/absolute/adapters/failed-deploy","executableSha256":"2222222222222222222222222222222222222222222222222222222222222222","configPath":"/absolute/config/failed-deploy.json","configSha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"},"forwardFix":{"executablePath":"/absolute/adapters/forward-fix","executableSha256":"3333333333333333333333333333333333333333333333333333333333333333","configPath":"/absolute/config/forward-fix.json","configSha256":"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"},"redisOutage":{"executablePath":"/absolute/adapters/redis-outage","executableSha256":"4444444444444444444444444444444444444444444444444444444444444444","configPath":"/absolute/config/redis-outage.json","configSha256":"dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"},"providerOutage":{"executablePath":"/absolute/adapters/provider-outage","executableSha256":"5555555555555555555555555555555555555555555555555555555555555555","configPath":"/absolute/config/provider-outage.json","configSha256":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"},"secretRotation":{"executablePath":"/absolute/adapters/secret-rotation","executableSha256":"6666666666666666666666666666666666666666666666666666666666666666","configPath":"/absolute/config/secret-rotation.json","configSha256":"ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"},"sentry":{"executablePath":"/absolute/adapters/sentry","executableSha256":"7777777777777777777777777777777777777777777777777777777777777777","configPath":"/absolute/config/sentry.json","configSha256":"1111111111111111111111111111111111111111111111111111111111111111"},"cloudflareWaf":{"executablePath":"/absolute/adapters/cloudflare-waf","executableSha256":"8888888888888888888888888888888888888888888888888888888888888888","configPath":"/absolute/config/cloudflare-waf.json","configSha256":"2222222222222222222222222222222222222222222222222222222222222222"}},"credentialPolicy":{"forbiddenSecretDigestsPath":"/absolute/owner-only/neryth-staging-run/forbidden-secret-digests.json","forbiddenSecretDigestsSha256":"dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"},"signing":{"privateKeyPath":"/absolute/owner-only/keys/staging-gate-ed25519","privateKeySha256":"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"}}
```

The target keys are ordered and exact: `environment`, `hostname`, `targetIp`,
`stateDirectory`, `composeProject`, `cloudflareParentZone`,
`cloudflareAccountId`, `sentryOrganization`, `sentryProject`,
`sentryProjectId`, `externalProviders`. `targetIp` must be the exact string
`127.0.0.1`; public, private, adjacent loopback, IPv6 loopback, IPv4-mapped
IPv6 and alternate numeric spellings are rejected. Every adapter config must
repeat that exact target descriptor. The hostname must be a strict
staging-marked child of the canonical Cloudflare parent zone. The Sentry
organization/project are canonical, the Sentry project is staging-marked, and
the numeric project ID is explicit. `externalProviders` is exact and ordered as
`mail`, `ai`, `storage`, `scanner`; nested objects cannot add an endpoint, URL
or alternate selector. The mail and R2 account IDs must equal
`cloudflareAccountId`. Both mail addresses must be distinct and staging-only;
`example.invalid` addresses in this runbook are non-deliverable contract
fixtures, not live mail targets. A live rehearsal must bind a reviewed,
deliverable staging-only sink such as
`support.neryth+staging-gate@gmail.com`; `billing@customer.com` is invalid.
The OpenAI project name, Sentry project and R2 bucket must also be staging-only.
Models are fixed to `gpt-4o-mini` and
`text-embedding-3-small`; R2 region is `auto`; the scanner binds the exact image
and definitions digests plus `document-malware-scan-v1`. The isolated-VM
fixture currently pins ClamAV `1.4.5/28080/Sun Aug 2 2026`, image digest
`sha256:c730bead5fe766dc0edbac5e389b71fc1403a5d3a35c6af9397ad79a52fdc27a`,
and the separate sorted-definitions aggregate
`sha256:2be7c3812c81f4f0f9577f718d3bb644e0fd6e021d74b3289fe203bcbdc2ece1`.
Legacy rehearsal
manifest/config v2 and v1 inputs are rejected. Approval remains v2 and the
final receipt remains v1 because both bind the complete manifest bytes/hash.

The approval is v2 and binds its decision to the exact rehearsal-manifest
bytes. Legacy approval v1 is rejected deliberately.

```json
{"schemaVersion":2,"decision":"STAGING_REHEARSAL_APPROVED","scope":"neryth-production-like-staging","target":"staging","sourceSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","runId":"20260814T120000Z-example","rehearsalManifestSha256":"dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd","gates":["backup-restore","failed-deploy","forward-fix","redis-outage","provider-outage","secret-rotation","sentry","cloudflare-waf"]}
```

Each of the eight `0600` adapter configs uses this exact common envelope. Its
`target` object must byte-for-byte repeat the manifest target after canonical
validation. `inputs` has a gate-specific exact allowlist and may contain only
canonical staging-marked `0600` credential file path/hash bindings—never a
Docker context, Compose file, host, endpoint, account, profile, cluster,
argument vector or other resource selector. Gate-specific inputs therefore
cannot silently redirect execution.

```json
{"schemaVersion":3,"scope":"neryth-production-like-staging-adapter-config","gate":"backup-restore","target":{"environment":"staging","hostname":"staging.neryth.com","targetIp":"127.0.0.1","stateDirectory":"/absolute/owner-only/neryth-staging-state","composeProject":"neryth-staging-example","cloudflareParentZone":"neryth.com","cloudflareAccountId":"11111111111111111111111111111111","sentryOrganization":"neryth","sentryProject":"neryth-staging","sentryProjectId":"4501234567890123","externalProviders":{"mail":{"provider":"cloudflare-email","accountId":"11111111111111111111111111111111","senderAddress":"gate@staging.neryth.com","testRecipientAddress":"receipt@staging.example.invalid"},"ai":{"provider":"openai","projectId":"proj_aaaaaaaaaaaaaaaaaaaaaaaa","projectName":"neryth-staging","chatModel":"gpt-4o-mini","embeddingModel":"text-embedding-3-small"},"storage":{"provider":"cloudflare-r2","accountId":"11111111111111111111111111111111","accessKeyId":"22222222222222222222222222222222","bucket":"neryth-staging-gate","region":"auto"},"scanner":{"provider":"clamav","imageDigest":"sha256:c730bead5fe766dc0edbac5e389b71fc1403a5d3a35c6af9397ad79a52fdc27a","definitionsDigest":"sha256:2be7c3812c81f4f0f9577f718d3bb644e0fd6e021d74b3289fe203bcbdc2ece1","writerContract":"document-malware-scan-v1"}}},"inputs":{"databaseCredential":{"path":"/absolute/owner-only/neryth-staging-config/backup-restore.credential","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}}
```

The exact credential input keys are: `databaseCredential` (backup/restore),
`deploymentCredential` (failed deploy), `migrationCredential` (forward fix),
`redisCredential`; `mailApiCredential`, `aiApiCredential`,
`storageSecretCredential`, `scannerWriterCredential` (provider gate);
`currentCredential` plus `replacementCredential` (secret rotation),
`sentryApiCredential`, and `cloudflareApiCredential`. These are 12 exact roles.
The engine safely reads, hash-checks and post-run
re-attests each referenced file; each adapter independently verifies its own
declared input hashes during preflight.

Each referenced credential file is itself canonical JSON with this exact
secret-only schema:

```json
{"schemaVersion":1,"scope":"neryth-production-like-staging-credential-secret","gate":"backup-restore","input":"databaseCredential","targetSha256":"ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff","credentialClass":"staging-only-opaque-token","secretMaterialBase64":"Zml4dHVyZS1zZWNyZXQtdG9rZW4tMDEyMzQ1Njc4OWFiY2RlZg=="}
```

`secretMaterialBase64` must canonically decode to a 32–512 byte opaque token
using the default token alphabet `A-Z a-z 0-9 . _ ~ -`. Only
`storageSecretCredential` additionally permits base64-style `+` and `/`, plus
at most two trailing `=` padding characters. Other roles do not accept those
characters. A 513-byte value, whitespace, `:`, `@`, URL/DSN, hostname, IP
address, production marker or a resource-selector word such as account, zone,
endpoint, host, Docker, Compose, cluster, profile, project, database or server
is rejected. Extra keys, nested objects, arrays and raw strings are invalid.
The `targetSha256` must equal the sole
manifest target digest, so the credential is not a second target descriptor.
This format deliberately cannot carry connection strings, account IDs,
Compose files, provider endpoints or other routing data; reviewed adapters must
derive all effective routing from the manifest target.

The manifest also binds one canonical exact-mode `0600` production-secret
digest policy. Its keys are the same 12 credential roles in the canonical gate
order, and every value is the lowercase SHA-256 of decoded forbidden secret
bytes (never the secret itself):

```json
{"databaseCredential":"1111111111111111111111111111111111111111111111111111111111111111","deploymentCredential":"2222222222222222222222222222222222222222222222222222222222222222","migrationCredential":"3333333333333333333333333333333333333333333333333333333333333333","redisCredential":"4444444444444444444444444444444444444444444444444444444444444444","mailApiCredential":"5555555555555555555555555555555555555555555555555555555555555555","aiApiCredential":"6666666666666666666666666666666666666666666666666666666666666666","storageSecretCredential":"7777777777777777777777777777777777777777777777777777777777777777","scannerWriterCredential":"8888888888888888888888888888888888888888888888888888888888888888","currentCredential":"9999999999999999999999999999999999999999999999999999999999999999","replacementCredential":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","sentryApiCredential":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","cloudflareApiCredential":"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"}
```

After decoding all 12 credential files, the engine hashes their decoded bytes,
requires pairwise global uniqueness, and rejects a digest that matches **any**
policy value. Missing, extra or reordered policy roles, non-canonical bytes,
hash drift, non-`0600` mode, shared staging secrets and production-secret reuse
all fail before any adapter starts.

The complete byte chain is:

```text
approval v2 -> SHA-256(rehearsal manifest v3)
rehearsal manifest v3 -> source SHA + SHA-256(image manifest v1)
rehearsal manifest v3 -> SHA-256(each adapter, config, credential policy and signing key)
each adapter config v3 -> exact rehearsal target descriptor parity
each adapter config -> SHA-256(exact credential-only input files)
each credential file -> exact gate/input + manifest target SHA + opaque secret token
credential policy -> exact 12-role map of forbidden decoded production-secret digests
image manifest v1 -> source SHA + immutable backend/frontend/worker digests
```

## Adapter protocol

The engine spawns each bound executable directly with `shell:false`, a fixed
argument vector, `/` as its working directory, a minimal locale/timezone/PATH
environment, a 15-minute ceiling and process-group `SIGTERM`/`SIGKILL` cleanup.
The adapter leader PID is the owned detached process-group ID. Normal exit,
timeout, output overflow and parent `SIGINT`/`SIGTERM`/`SIGHUP` all trigger
bounded group cleanup; the engine requires a negative-PGID existence readback
to report an empty group before it can proceed. There is no shell, `eval`,
caller-provided argument or public test mode.

Every adapter receives, in fixed order:

```text
--phase <preflight|execute>
--gate <canonical-gate>
--run-id <run-id>
--source-sha <40hex>
--rehearsal-manifest-sha256 <64hex>
--image-manifest-sha256 <64hex>
--adapter-executable-sha256 <64hex>
--adapter-config-sha256 <64hex>
--target-sha256 <64hex>
--rehearsal-manifest <bound-0600-path>
--config <bound-0600-path>
--output <exclusive-evidence-path>
```

Before any mutation, all eight adapters must return exactly one canonical
preflight object on stdout with scope
`neryth-production-like-staging-adapter-preflight`, all supplied bindings,
`targetDescriptorVerified:true`, `status:"READY"` and
`mutationPerformed:false`. Each adapter must independently read the supplied
manifest and config bytes, verify their hashes, compare their exact target
descriptors and recompute `targetSha256`. An exit code alone never proves
readiness. A preflight failure means no execute adapter runs.

During execute, each adapter exclusively creates its own exact-mode `0600`
evidence file. The common schema is:

```json
{"schemaVersion":1,"scope":"neryth-production-like-staging-adapter-evidence","gate":"backup-restore","runId":"20260814T120000Z-example","sourceSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","rehearsalManifestSha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","imageManifestSha256":"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc","adapterExecutableSha256":"dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd","adapterConfigSha256":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","targetSha256":"ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff","targetDescriptorVerified":true,"status":"PASS","assertions":{"backupSigned":true,"isolatedRestoreVerified":true,"integrityReadbackVerified":true,"restoredFixturesRemoved":true},"cleanupVerified":true}
```

Each gate has an exact assertion set:

| Gate | Required true assertions |
|---|---|
| `backup-restore` | `backupSigned`, `isolatedRestoreVerified`, `integrityReadbackVerified`, `restoredFixturesRemoved` |
| `failed-deploy` | `failureInjected`, `automaticRollbackVerified`, `previousImageVerified`, `previousSourceVerified`, `healthReadbackVerified` |
| `forward-fix` | `failedMigrationObserved`, `forwardOnlyRecoveryVerified`, `migrationStateVerified`, `writerStateVerified` |
| `redis-outage` | `boundedFailureVerified`, `recoveryVerified`, `queueDrainVerified`, `durableWorkLossZero`, `durableWorkDuplicationZero` |
| `provider-outage` | `mailScopeVerified`, `mailRouteVerified`, `mailOutageVerified`, `mailRecoveryVerified`, `mailCleanupVerified`, `aiScopeVerified`, `aiChatModelVerified`, `aiEmbeddingModelVerified`, `aiOutageVerified`, `aiRecoveryVerified`, `aiCleanupVerified`, `storageScopeVerified`, `storageWriteReadDeleteVerified`, `storageOutageVerified`, `storageRecoveryVerified`, `storageCleanupVerified`, `scannerImageDigestVerified`, `scannerDefinitionsDigestVerified`, `scannerCleanVerdictVerified`, `scannerInfectedVerdictVerified`, `scannerFailedVerdictVerified`, `scannerRagExclusionVerified`, `scannerCleanupVerified`, `productionCredentialsExcluded` |
| `secret-rotation` | `rotationVerified`, `oldCredentialRejected`, `newCredentialAccepted`, `revokedFixtureCleanupVerified` |
| `sentry` | `eventDelivered`, `releaseCorrelated`, `environmentCorrelated`, `hashedEvidenceOnly`, `projectIdentityVerified`, `sourceMapReadbackVerified`, `productionProjectExcluded` |
| `cloudflare-waf` | `hostnameScopedWafVerified`, `accountZoneVerified`, `tunnelHostnameRouteVerified`, `challengeVerified`, `blockVerified`, `allowVerified`, `productionRulesUnchanged`, `temporaryRulesRemoved`, `rawResponseExcluded` |

Additional or missing fields, false assertions, missing cleanup, wrong hashes,
non-canonical bytes or raw fields named like URL, hostname, IP, ID, body, token,
DSN, credential, secret or provider response fail closed. Exit zero without this
semantic artifact is failure.

## Dry-run and execution

Use the pinned root-owned Node `22.13.0` installation and digest described
above. Their absence or identity drift is `BLOCKED_EXTERNAL_INPUT`. A dry run
is the default and is read-only: it validates Git state, every manifest/file
binding, target/evidence directories, output absence and the Ed25519 key, but it
does not invoke adapters or publish evidence.

```bash
SHA="$(git rev-parse HEAD)"
RUN_ID="20260814T120000Z-example"
GATES="backup-restore,failed-deploy,forward-fix,redis-outage,provider-outage,secret-rotation,sentry,cloudflare-waf"

./scripts/staging-gate-orchestrator.sh \
  --dry-run \
  --target staging \
  --expected-sha "$SHA" \
  --run-id "$RUN_ID" \
  --approval /absolute/owner-only/neryth-staging-run/approval.json \
  --rehearsal-manifest /absolute/owner-only/neryth-staging-run/rehearsal.json \
  --evidence-dir /absolute/owner-only/neryth-staging-run/evidence \
  --gates "$GATES"
```

Only an operator who has separately authorized the disposable staging target
may replace `--dry-run` with `--execute`. Missing external input returns 78 and
`BLOCKED_EXTERNAL_INPUT` before adapter execution or receipt publication.
Contract, adapter or attestation failures return non-zero and never publish a
receipt. Pre-existing evidence/receipt paths are rejected rather than
overwritten.

## Receipt and signature

After all eight semantic evidence artifacts pass, cleanup is true, and every
binding plus Git state still matches, the engine signs the exact receipt bytes
with the bound Ed25519 private key and `neryth-staging-gate` namespace. It then
exclusively publishes `staging-gate.json` and `staging-gate.json.sig` as `0600`.
If a trusted key or `/usr/bin/ssh-keygen` is unavailable, it publishes neither.

The exact receipt schema now includes the rehearsal manifest hash:

```json
{"schemaVersion":1,"scope":"neryth-production-like-staging","runId":"20260814T120000Z-example","target":{"environment":"staging","hostnameSha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","composeProject":"neryth-staging-example"},"sourceSha":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","imageManifestSha256":"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc","rehearsalManifestSha256":"dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd","approvalSha256":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","startedAt":"2026-08-14T12:00:00Z","completedAt":"2026-08-14T13:00:00Z","gates":{"backupRestore":{"status":"PASS","evidenceSha256":"1111111111111111111111111111111111111111111111111111111111111111"},"failedDeploy":{"status":"PASS","evidenceSha256":"2222222222222222222222222222222222222222222222222222222222222222"},"forwardFix":{"status":"PASS","evidenceSha256":"3333333333333333333333333333333333333333333333333333333333333333"},"redisOutage":{"status":"PASS","evidenceSha256":"4444444444444444444444444444444444444444444444444444444444444444"},"providerOutage":{"status":"PASS","evidenceSha256":"5555555555555555555555555555555555555555555555555555555555555555"},"secretRotation":{"status":"PASS","evidenceSha256":"6666666666666666666666666666666666666666666666666666666666666666"},"sentry":{"status":"PASS","evidenceSha256":"7777777777777777777777777777777777777777777777777777777777777777"},"cloudflareWaf":{"status":"PASS","evidenceSha256":"8888888888888888888888888888888888888888888888888888888888888888"}},"cleanup":{"ephemeralResourcesZero":true,"stagingTestDataRemoved":true,"providerFixturesRevoked":true},"overall":"PASS"}
```

## Independent read-only verification

The verifier trust root must be a canonical regular one-link file owned by root
and not writable by group or other. Active lines may contain only the principal
`neryth-staging-gate` and Ed25519 public keys. Enrollment and rotation are
separate root-authorized operations.

```text
neryth-staging-gate ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA... staging-gate-owner
```

Verify immediately before the separate human release decision:

```bash
./scripts/verify-staging-gate-receipt.sh \
  --expected-sha "$SHA" \
  --receipt /absolute/owner-only/neryth-staging-run/evidence/staging-gate.json \
  --signature /absolute/owner-only/neryth-staging-run/evidence/staging-gate.json.sig \
  --approval /absolute/owner-only/neryth-staging-run/approval.json \
  --rehearsal-manifest /absolute/owner-only/neryth-staging-run/rehearsal.json \
  --image-manifest /absolute/owner-only/neryth-staging-run/images.json \
  --allowed-signers /etc/neryth/staging-gate/allowed_signers
```

The verifier is read-only: it runs no adapter and performs no external request.
It independently reads the supplied bytes with no-follow/bound-read checks,
verifies the detached signature through fixed `/usr/bin/ssh-keygen`, then
validates the full approval-v2 -> rehearsal-v3 -> image-v1 chain, target/source
bindings, eight PASS digests, cleanup and the receipt time window.

The only success marker is:

```text
STAGING_GATE_RECEIPT_VALID sourceSha=<40hex> runId=<run-id> ageSeconds=<seconds>
```

Absence of that marker leaves the release `APPROVAL_FORBIDDEN`. Its presence
closes only this evidence gate; `releaseAllowed` remains false until the
separate owner approval and every other external release gate are complete.

## Current implementation limit

Repository tests use real, hash-bound disposable executable fixtures to prove
the engine protocol without a public test branch. They make no network calls
and are not production-like staging evidence. No real backup/restore, rollback,
migration recovery, Redis/provider outage, secret rotation, Sentry delivery or
Cloudflare WAF rehearsal has been run by this implementation task.
