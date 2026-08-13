# Mobile Task 1 — Shared Runtime-Valid Mobile Contracts

Date: 2026-08-04
Worktree: `/Users/kaantufan/Desktop/neryth-mobile-v1`
Branch: `codex/mobile-app-v1`

## Implementation

- Created the buildable `@neryth/shared` ESM runtime package with deterministic
  `package-lock.json`, TypeScript build/typecheck scripts, Vitest, Zod, and stable
  `@neryth/shared/mobile` exports.
- Added strict runtime schemas and inferred types under `shared/types/mobile/`:
  `MobilePrincipalSnapshot`, `FacilityCapabilityManifest`,
  `OfflineAuthorizationLease`, `MobileOperationEnvelope`,
  `MobileSyncBatchRequest`, `MobileOperationResult`, `MobileChangePage`,
  `MobileAttachmentDescriptor`, `MobilePushRegistration`, and
  `CanonicalApiError`.
- Added UUID, lowercase SHA-256, RFC 3339 timestamp, positive protocol/schema
  version, non-empty idempotency/dependency, enum-state, strict outer-envelope,
  UTF-8 payload-size, duplicate-op, in-batch dependency, and cycle validation.
- Intentionally isolated runtime contracts behind `@neryth/shared/mobile`; the
  legacy `@shared/types` source barrel remains unchanged and does not resolve Zod.

## Files

- `shared/package.json` — runtime export map and reproducible package scripts.
- `shared/package-lock.json` — npm lockfile.
- `shared/tsconfig.json` — ESM declaration build configuration.
- `shared/types/mobile/index.ts` — schemas, constants, states, and inferred types.
- `shared/types/mobile/contracts.test.ts` — contract and hostile-boundary tests.
- `shared/types/index.ts` — unchanged legacy source barrel; not part of the
  final Task 1 diff.

## TDD evidence

### RED

```text
$ npm test
FAIL  types/mobile/contracts.test.ts
Error: Cannot find module './index.js'
Test Files  1 failed
```

The test was introduced before `shared/types/mobile/index.ts` existed.

### GREEN

```text
$ npm --prefix shared test
Test Files  1 passed (1)
Tests       6 passed (6)
```

The suite covers valid round trips for every schema, 50/51-operation limits,
exact/over UTF-8 payload boundaries, aggregate batch payload limit, duplicate and
cyclic dependencies, malformed UUID/hash/timestamp/version/idempotency/state,
strict-envelope rejection, canonical error shape, and attachment descriptor
boundaries.

## Verification

```text
$ npm --prefix shared ci
added 103 packages, audited 104 packages, 0 vulnerabilities

$ npm --prefix shared run typecheck
PASS (tsc --noEmit -p tsconfig.json)

$ npm --prefix shared test
PASS (1 file, 6 tests)

$ npm --prefix shared run build
PASS (tsc -p tsconfig.json)

$ node --input-type=module --eval "import('@neryth/shared/mobile')..."
PASS when executed from shared/; verifies the built package self-reference export.

$ git diff --check
PASS
```

## Sync-ingress review corrections

Date: 2026-08-05

- `MobileChangeSequenceSchema` now performs its lexical and 19-digit boundary
  checks before invoking `BigInt`. Full `MobileChangeEventSchema.safeParse`
  hostile tests prove malformed `abc` and `1x` values return `success: false`
  without throwing.
- Device signatures now accept canonical padded standard base64 or canonical
  unpadded base64url only. Impossible `length % 4 === 1` base64url values,
  invalid/misplaced padding, mixed alphabets, whitespace, and out-of-bound
  lengths are rejected before backend cryptographic verification.

RED evidence:

```text
$ npm --prefix shared test -- --run types/mobile/sync-requests.test.ts
Test Files  1 failed (1)
Tests       2 failed | 6 passed (8)
```

The failures reproduced both the thrown `SyntaxError` and the over-permissive
signature acceptance. Final verification:

```text
$ npm --prefix shared run typecheck
PASS

$ npm --prefix shared test
Test Files  2 passed (2)
Tests       15 passed (15)

$ npm --prefix shared run build
PASS

$ npm --prefix shared run test:legacy-barrel
Legacy @shared/types source-barrel resolution passed without zod resolution.

$ node --input-type=module --eval "import('@neryth/shared/mobile')..."
PASS from `shared/`.

$ git diff --check
PASS
```

No backend or mobile source was opened, modified, or staged for this correction.

## Task 4 sync-ingress amendment

Date: 2026-08-05

The shared runtime contract was amended before Task 4 implementation so the
wire validator, durable sync ledger, and native client have one exact ingress
shape:

- `MobileOperationEnvelopeSchema` now carries batch/device/principal/company/
  facility scope, nullable bounded `baseVersion`, `dependencyIds`, bounded
  base64/base64url device signature, idempotency key, hash, payload, and only
  the `QUEUED` ingress state. Legacy `dependsOn` and operation-level `leaseId`
  are rejected as unknown keys.
- `MobileSyncBatchRequestSchema` now carries the complete outer authorization
  assertions and opaque signed offline-lease token. Every operation must match
  the outer protocol, schema, batch, device, principal, company, facility, and
  authorization version. The existing exact 50-operation and aggregate 1 MiB
  payload limits remain enforced.
- Change sequences are positive decimal strings bounded to PostgreSQL `BIGINT`;
  values beyond JavaScript's safe integer range round-trip without numeric
  coercion.
- Added strict sync status/change query, attachment init/multipart completion,
  and privacy deletion creation/current-query request schemas and inferred
  types. Multipart parts are unique and strictly increasing; clients cannot
  assert scanner-clean state or provide arbitrary URLs.
- Attachment state now includes honest `PENDING_SCAN` and `QUARANTINED` states.
  The existing offline lease claim schema remains separate from the opaque
  signed batch token.

### Amendment TDD evidence

RED was captured before implementation:

```text
$ npm --prefix shared test -- --run types/mobile/sync-requests.test.ts
Test Files  1 failed (1)
Tests       8 failed (8)
```

The failures covered the legacy envelope shape, numeric change sequence,
missing strict request exports, and missing honest attachment states.

Final GREEN and package gates:

```text
$ npm --prefix shared ci
added 103 packages, audited 104 packages, 0 vulnerabilities

$ npm --prefix shared run typecheck
PASS (tsc --noEmit -p tsconfig.json)

$ npm --prefix shared test
Test Files  2 passed (2)
Tests       15 passed (15)

$ npm --prefix shared run build
PASS (tsc -p tsconfig.json)

$ npm --prefix shared run test:legacy-barrel
Legacy @shared/types source-barrel resolution passed without zod resolution.

$ node --input-type=module --eval "import('@neryth/shared/mobile')..."
PASS from `shared/`; new runtime schemas resolve through the stable subpath.

$ git diff --check
PASS
```

No backend, mobile application, protected infrastructure, or legacy shared
source-barrel file was changed by this amendment.

## Self-review

- Security-sensitive root envelopes use `.strict()`; arbitrary payload content is
  allowed only as JSON data, bounded by UTF-8 encoded size.
- The dependency check rejects self references, duplicate dependencies, missing
  in-batch references, duplicate operation IDs, and graph cycles.
- Timestamps require an explicit-offset RFC 3339 date-time with a real calendar
  date; locale strings and normalized impossible dates are rejected.
- The 1 MiB protocol payload cap applies to operation and aggregate batch payloads,
  not attachment file bytes: a descriptor may describe a larger private upload.
- `@neryth/shared/mobile` resolves after the package build. A root-level Node
  import was intentionally not used as a validity assertion because the root is
  not an npm workspace and does not install `@neryth/shared` as a dependency.

## Concerns

None within Task 1 scope. Downstream backend/mobile tasks must consume these
schemas rather than duplicate their wire validation, and decide supported
protocol-version negotiation at their request boundary.

## Fixes after Task 1 review

### 1. Exact aggregate batch payload boundary

`MobileSyncBatchRequestSchema` now sums the UTF-8 byte length of each payload
object directly. It does not count JSON array brackets or commas. The contract
test proves an aggregate of exactly `1,048,576` bytes is accepted, while
`1,048,577` is rejected; the existing exact per-operation boundary remains
covered.

### 2. Legacy source barrel dependency isolation

The legacy `shared/types/index.ts` barrel no longer re-exports the runtime Zod
module. The supported runtime contract stays at `@neryth/shared/mobile` through
the package export map. Added `npm --prefix shared run test:legacy-barrel`, an
in-memory frontend-style Bundler/`@shared/types` TypeScript resolution check
that blocks `zod` resolution and verifies an existing legacy type import still
compiles.

### 3. Batch-only 50-operation limit

Removed the 50-item cap from principal assigned facilities, lease allowed
operation types, and change pages. `MobileSyncBatchRequest.operations` remains
the sole collection limited to exactly 50. The regression test validates 51
valid values in all three non-batch collections.

### Fix verification

```text
$ npm --prefix shared run typecheck
PASS (tsc --noEmit -p tsconfig.json)

$ npm --prefix shared test
Test Files  1 passed (1)
Tests       7 passed (7)

$ npm --prefix shared run build
PASS (tsc -p tsconfig.json)

$ npm --prefix shared run test:legacy-barrel
Legacy @shared/types source-barrel resolution passed without zod resolution.

$ git diff --check
PASS
```

## Canonical signature pad-bit correction

Date: 2026-08-05

The device-signature validator now performs portable canonical validation with
alphabet lookup and final-sextet bit masks only; it has no Node `Buffer`, browser
`atob`, or decode/re-encode dependency.

The accepted policy is explicit:

- standard base64 requires correct padding for short final quanta; complete
  four-character quanta may be unpadded;
- base64url is always unpadded;
- both forms require zero unused final pad bits.

The tests inline the canonical unpadded base64url representation of a
deterministic 64-byte Ed25519 fixture (86 `A` characters). Canonical standard
forms with one or two padding characters and a complete unpadded standard
quantum are also accepted. Noncanonical `...B==`, 85 `A` plus `B`, repeated
`b` 86-character signatures, impossible length, bad padding, mixed alphabets,
and invalid characters are rejected without throwing.

RED evidence:

```text
$ npm --prefix shared test -- --run types/mobile/sync-requests.test.ts types/mobile/contracts.test.ts
Test Files  1 failed | 1 passed (2)
Tests       1 failed | 14 passed (15)
```

Final verification:

```text
$ npm --prefix shared ci
added 103 packages, audited 104 packages, 0 vulnerabilities

$ npm --prefix shared run typecheck
PASS

$ npm --prefix shared test
Test Files  2 passed (2)
Tests       15 passed (15)

$ npm --prefix shared run build
PASS

$ npm --prefix shared run test:legacy-barrel
Legacy @shared/types source-barrel resolution passed without zod resolution.

$ node --input-type=module --eval "import('@neryth/shared/mobile')..."
PASS from `shared/`.

$ git diff --check
PASS
```

No backend or mobile source was modified or staged.
