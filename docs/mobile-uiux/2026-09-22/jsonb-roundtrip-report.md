# Synthetic JSONB roundtrip diagnosis — confirmed engine write-boundary drift

## Decision

**Diagnosis confirmed for the tested stack. Persistence integrity remains FAILED / release NO-GO.** No production fix, dependency upgrade, migration, hash tolerance, or data-model change was applied.

The first observed numeric change occurs **inside the Prisma native query-engine JSON-field write path, after the original JSON request enters the native engine and before its SQL parameters reach PostgreSQL**. Direct PostgreSQL, string-parameter and read-only controls preserve the original value. An independent unhooked client reproduces the write change inside an interactive transaction.

This is a real PostgreSQL experiment using exclusively synthetic data. It is not a mocked database or another full native UI run.

## Source and environment

- Probe/test commit: `b9c65f32eb20ea99383b69244d74aceefdc077a4` on `codex/mobile-uiux-20260922`.
- Source: `backend/scripts/jsonb-roundtrip-probe.cjs`; safety/evidence tests: `backend/scripts/jsonb-roundtrip-probe.test.cjs`.
- Probe SHA256: `f4bf1b59034830a03f16a25a1f2a2a48f94cd43b8edd7bfd9c64086fcc460409`.
- Node22.13.0, darwin/arm64; Prisma Client5.22.0; engine commit `605197351a3c8bdd595af2d2a9bc3025bca48ea2`.
- Actual engine binary SHA256: `e0f4077c48e80b36425e6b0295803593eed753988c5f31adfab966b739d4809d`.
- PostgreSQL16.14 (`Debian 16.14-1.pgdg12+1`), pinned linux/arm64 image `sha256:1d533553fefe4f12e5d80c7b80622ba0c382abb5758856f52983d8789179f0fb`, local Colima.
- The real generated `MobileSyncOperation` Prisma delegate is used. Its scalar-column table is mirrored in a fresh test-only database; production FK/trigger/RBAC/service behavior is intentionally not installed or claimed tested. Production `schema.prisma` is unchanged; hash `2b87ccf8174a88288995cf4d7a400c7172b521c086c84d112c57b168d99864cf`.
- Final repetitions ran with committed executable files. `dirty: true` records only untracked evidence files, not an uncommitted probe; each artifact independently binds its script/schema/engine hashes.

## Exact witness:48 seconds /3600 hours

Synthetic payload:
```json
{"expectedVersion":1,"workDescription":"Synthetic completion","actualHours":0.013333333333333334,"notes":"Synthetic only"}
```

“Accepted” in the probe means the synthetic candidate and its hash computed using the application's shared `canonicalMobileJson` plus SHA256, matching the acceptance formula. HTTP authentication, signatures and authorization are not invoked.

| Boundary | Observed `actualHours` | Canonical payload hash |
|---|---|---|
| Application candidate before write | `0.013333333333333334` | A |
| JSON token entering native `engine.query` | `0.013333333333333334` | A |
| Engine-emitted INSERT SQL parameter | `0.01333333333333333` | B |
| PostgreSQL `payload::text`, read independently with psql | `0.01333333333333333` | B |
| Prisma create result and later read | `0.01333333333333333` | B |
| Stored immutable `payloadHash` column | unchanged | A |

- A: `9bd2345a125f252ec1fa255139dd2e0f47927a8030867a0c07b09876d443110b`
- B: `04b698b3d81e5447f1e4e640ccbf06d0395f565ae37cd8d3a7316b541bf7c8c8`

The JSON field stores **a changed number**, while the separately stored hash remains the hash of the original payload. Sorted-key canonicalization removes the irrelevant JSONB whitespace/key-order differences; those cannot explain A≠B.

## Controls that isolate the boundary

All controls passed in both final fresh-container repetitions:
1. Direct psql `SELECT '<original JSON>'::jsonb::text` preserves A and the exact input number.
2. Prisma `$queryRaw` with the original JSON as a **string parameter**, cast to JSONB text, also preserves A. The same native engine and PostgreSQL instance are traversed, but typed JSON-object numeric conversion is avoided.
3. A second PrismaClient has no private-method hook and no query-event logger. Normal `mobileSyncOperation.create` inside `$transaction` still stores B. The observer is not causing the mutation.
4. A separate synthetic control row is written with exact JSON through psql, then read with the untouched PrismaClient. Prisma reads A correctly. This rules out a read-only projection explanation for these witnesses.
5. The native query wrapper only parses a copy and forwards the original request string unchanged. The final reports retain both `enginePayloadEncoding: object` and the exact incoming numeric token.
6. The original JavaScript payload and stored hash column are checked for mutation; both remain unchanged.

The control-row SQL update is possible only because this is a synthetic mirror without production immutability triggers. **It is not a proposed production repair.** Existing immutable records must never be rewritten to make the verifier green.

## Test vectors and repeatability

| Sample | Shape/input | Model-write stored value | Integrity |
|---|---|---|---|
|0|Completion payload,0|0|Exact|
|1|Completion payload,0.5|0.5|Exact|
|2|Completion payload,101|101|Exact|
|3|Completion payload,0.1|0.1|Exact|
|4|Completion payload,1/3600|`0.0002777777777777778`|Exact|
|5|Completion payload,48/3600|`0.01333333333333333` instead of `0.013333333333333334`|Mismatch|
|6|Completion payload,95/3600|`0.02638888888888889`|Exact|
|7|Completion payload,`1.2345678901234567`|`1.234567890123457`|Mismatch|
|8|Minimal `{actualHours:48/3600}`|`0.01333333333333333`|Mismatch|
|9|String-type diagnostic control|Original decimal string|Exact; not a valid numeric API-payload proposal|

- Initial probe:8 cases,2 mismatches; expected strict exit1, cleanup verified.
- Expanded controls:10 cases,3 mismatches; expected strict exit1, cleanup verified.
- Committed probe, confirmation1 and confirmation2: each10 cases, exactly samples5/7/8 mismatch; expected strict exit1, cleanup verified.
- Both confirmation artifacts passed6/6 safety/evidence assertions with0 skipped. These assertions validate the diagnosis and captured evidence, **not** data-integrity acceptance.
- The vectors deliberately include difficult numeric representations.3/10 is not an estimate of production defect frequency.

## Pinned upstream source corroboration

At engine commit `605197351a3c8bdd595af2d2a9bc3025bca48ea2`:
- [JsonProtocolAdapter::convert_argument](https://github.com/prisma/prisma-engines/blob/605197351a3c8bdd595af2d2a9bc3025bca48ea2/query-engine/request-handlers/src/protocols/json/protocol_adapter.rs): non-integer JSON numbers are converted through `as_f64()` and `BigDecimal::from_f64(...).normalized()`; ordinary objects recurse through this path.
- [ArgumentValue](https://github.com/prisma/prisma-engines/blob/605197351a3c8bdd595af2d2a9bc3025bca48ea2/query-engine/core/src/query_document/argument_value.rs): scalar values carry `PrismaValue`, serialized as an untagged enum.
- [QueryDocumentParser::parse_input_value / to_json](https://github.com/prisma/prisma-engines/blob/605197351a3c8bdd595af2d2a9bc3025bca48ea2/query-engine/core/src/query_document/parser.rs): JSON-field input is serialized back with `serde_json::to_string`.
- [PrismaValue::Float / serialize_decimal](https://github.com/prisma/prisma-engines/blob/605197351a3c8bdd595af2d2a9bc3025bca48ea2/libs/prisma-value/src/lib.rs): the decimal is converted back through `decimal.to_string().parse::<f64>()` for serialization.

These sources corroborate the conversion path. The native engine was not internally instrumented at every Rust function, so the **first internal instruction** that changes the bits is not claimed identified. A universal “16 significant digits” rule is also not claimed. The precise *observed* boundary and numeric transformations above are independently reproduced.

## Reproduction commands

Run from the candidate repository root. Always choose a **new** evidence filename; existing reports are protected by exclusive creation.
```bash
NODE22="$(npx --yes -p node@22.13.0 which node)"
env -i HOME="$HOME" PATH="$PATH" "$NODE22" backend/scripts/jsonb-roundtrip-probe.cjs --output docs/mobile-uiux/2026-09-22/jsonb-roundtrip-confirmation-1.json --require-exact
```
The exact command above produced confirmation1; replace only its output filename for a future run. Expected current result: exit1, `integrityStatus:MISMATCH`,10 cases/3 mismatches, `cleanup:VERIFIED`, `failure:null`.

Evidence verification actually run for each confirmation:
```bash
JSONB_PROBE_EVIDENCE="$PWD/docs/mobile-uiux/2026-09-22/jsonb-roundtrip-confirmation-1.json" "$NODE22" --test backend/scripts/jsonb-roundtrip-probe.test.cjs
JSONB_PROBE_EVIDENCE="$PWD/docs/mobile-uiux/2026-09-22/jsonb-roundtrip-confirmation-2.json" "$NODE22" --test backend/scripts/jsonb-roundtrip-probe.test.cjs
```
Each:6 passed,0 failed,0 skipped. Without `JSONB_PROBE_EVIDENCE`, the evidence-specific test is intentionally skipped and does not attest a live run.

## Safety and residual limits

- Four fresh run-owned containers; cached pinned image only (`--pull=never`), local Unix-socket Colima, loopback-only PostgreSQL, random credentials passed through child environment rather than argv/output.
- No existing database, environment file, production endpoint, model/migration definition or unrelated container was accessed or changed. Only the fresh scalar mirror table was created. No application service was imported.
- Cleanup checks exact container ID, name, nonce label and image before removal. Uncertain ownership fails closed and preserves resources for the owner; no cleanup guarantee under abrupt process termination is claimed. All four actual runs reported verified cleanup; label-scoped inventory was empty afterward.
- Synthetic payload values are safe to retain; no customer payload or credential is in the reports.
- This establishes a mechanism on the recorded stack, strongly consistent with the prior native completion-hash failure. The historical native payload was not read, so its exact value, affected-record population, and other Prisma versions/platforms are not claimed tested.
- Independent read-only review agreed with the observed boundary attribution and required these scope limits.

## Next decision — not applied here

Evaluate a supported Prisma/engine upgrade or an exact canonical-JSON text persistence path in a separate corrective candidate. The latter must use an authorized, parameterized **initial write**, retain tenant/facility checks, transaction/FK/immutable-row rules and original client hash semantics. The successful text control is not an approved production patch. Do not silently change numbers to strings, round values, recompute the hash after corruption, ignore mismatches, or weaken the native verifier. Re-run the strict probe and full native DB gate after any fix. Release remains NO-GO.
