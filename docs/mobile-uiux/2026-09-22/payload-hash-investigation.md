# Native operation hash investigation — confirmed blocker, no bypass

## 2026-09-23 synthetic roundtrip follow-up

The previously unknown transformation stage is now reproduced and isolated in [jsonb-roundtrip-report.md](jsonb-roundtrip-report.md). With Prisma5.22.0 on the recorded darwin/arm64 engine, the numeric JSON request reaches the native engine unchanged, but its emitted SQL parameter and stored JSONB contain a rounded value. Example: `0.013333333333333334` becomes `0.01333333333333333`; the stored hash remains the original hash. Direct PostgreSQL, string-parameter, independent unhooked transaction and direct-SQL-write/read controls isolate the change to the native engine JSON-field write boundary. Two committed-probe repetitions agree (10 cases,3 mismatches each). This is synthetic-stack proof, not a read of historical native payloads or a production fix; release stays NO-GO.

## Confirmed
Three test-only diagnostic commits narrow the failing final database gate while preserving its failure:
- `8c21000c6b79638f28710aae6b93e34b8988e311`: distinguish invalid stored hash format, failed canonicalization and actual hash mismatch. Native result: `OPERATION_PAYLOAD_HASH_MISMATCH`.
- `5627b8ff24d7a95108421c85feb8d487554c5896`: append only an allowlisted operation category. Native result: `OPERATION_PAYLOAD_HASH_MISMATCH:WORK_ORDER_COMPLETION_SUBMIT`.
- `e85e6ad0b6688a5b55325abef0e3c0eab073451b`: diagnostic-only comparison with `payload::text`, selected by exact company/facility/principal/device/operation identity. Native result: `OPERATION_PAYLOAD_HASH_MISMATCH:WORK_ORDER_COMPLETION_SUBMIT:STORED_PAYLOAD_MISMATCH`.

Each Android tablet run completed all10 UI stages, then failed the database gate. The last result shows that parsing the stored JSONB text also fails the canonical hash comparison: this is not explained solely by Prisma's object projection on read. No identifiers, payload keys/values, hashes or SQL exceptions were emitted by the diagnostic. The original failed gate is always rethrown.

## Source trace
- `backend/src/services/mobileSyncService.ts:564–569`: request payload hash equality is required before acceptance.
- Same service `:749–769`: stores the operation payload and provided hash together.
- `shared/types/mobile/signing.ts:15–25`, `mobileSyncProtocol.ts:67–69`: sorted-key canonical JSON and UTF-8 SHA256.
- `backend/prisma/mobile-e2e-fixture.ts`: final full operation hash check, plus bounded raw-JSONB readback on mismatch only.
- Existing migration guard makes operation payload/hash immutable after insertion and terminal rows immutable; no migration was changed.

## Remaining limits after the roundtrip diagnosis
The engine JSON-number write boundary is now confirmed for synthetic witnesses. The exact first internal Rust instruction, historical native payload value and affected production population are not claimed identified. No tolerance, rounding rule, hash-shape-only acceptance, modified signature contract or production persistence patch was applied. A corrective candidate must preserve exact canonical content and pass the strict roundtrip and full native database gates; a data/wire-model change requires a separate decision.

## Tests
Tests were written RED before each diagnostic patch. Final targeted fixture contract:24/24 passed; unknown/prototype/private category strings collapse to `OTHER`; malformed/oversized JSON yields `READBACK_UNAVAILABLE`; private test values never enter error text. Backend lint/typecheck passed. Full Node22 suite at e85e6ad:6,119 passed/139 skipped; skips are not DB acceptance.

Latest native receipt: `/private/tmp/neryth-mobile-e2e-reports/e85e6ad0b6688a5b55325abef0e3c0eab073451b/f3fd620175fc90de90f1107a85be03ec/receipt.json`. Source/redaction and cleanup verified; overall FAILED/NO-GO. No production backend behavior was changed by these diagnostics.
