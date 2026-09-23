# Exact JSON integration — source validation checkpoint

Date: 2026-09-23

## Decision

**PARTIAL / release NO-GO.** The working-tree implementation passes the source checks below. Actual migrated PostgreSQL and canonical native acceptance have **not** run for this implementation. Mocked unit success is not database, device, signing, store, or production evidence.

Branch: `codex/mobile-sync-exact-json-20260923`. Base HEAD: `72053c588ff92b86cbc3fa9f8db651237186fb48`. Changes remain uncommitted; these results do not describe that immutable HEAD or any deployed candidate.

## Changes reviewed

- `backend/src/services/mobileSyncPersistence.ts`: canonical JSON text parameters in a single initial INSERT through the passed transaction; complete initial-row validation; operation-local raw unique-error translation.
- `backend/src/services/mobileSyncService.ts`: replaces only the operation model-create loop. Existing acceptance authority, signatures, lineage, replay, transaction, audit, receipt, and outer P2002 handling remain in place.
- Helper and service tests cover exact fractional JSON binding, all nine initial operation types, bounded malformed readback errors, full scalar row shape, signed completion receipts, and operation-only raw unique-error translation. No dependency or schema changes.

## Reproduced validation

Backend commands used Node 22.13.0:

```sh
NODE22="$(npx --yes -p node@22.13.0 which node)"
"$NODE22" --version
"$NODE22" node_modules/vitest/vitest.mjs run src/services/mobileSyncPersistence.test.ts src/services/mobileSyncService.test.ts
"$NODE22" node_modules/typescript/bin/tsc --noEmit
"$NODE22" node_modules/eslint/bin/eslint.js src --ext .ts
"$NODE22" node_modules/typescript/bin/tsc -p ../shared/tsconfig.json
"$NODE22" node_modules/typescript/bin/tsc
"$NODE22" node_modules/vitest/vitest.mjs run --silent
```

- Focused tests: **46 passed** (19 persistence, 27 service).
- Typecheck, lint, shared build, backend build: **exit 0**.
- Full backend: **6140 passed, 139 skipped**; 342 test files passed, 23 skipped. PostgreSQL opt-in skips are not acceptance evidence. The run emitted existing `punycode` deprecation warnings.
- Repository root `npm run check:raw-sql`: **PASS**, 73 callsites / 12 exempted.
- Repository root `npm run check:upsert`: **PASS**, nine callsites / zero exempted.
- Repository root `git diff --check`: **exit 0**.
- Independent read-only review found no confirmed production-helper correctness blocker. Static review is not proof of actual database behavior.

## Confirmed next-stage blockers

1. `scripts/mobile-e2e/run-local.sh` requires clean committed source. No commit was made at this checkpoint; obtain explicit commit authorization rather than bypassing this guard.
2. The runner invokes the entire `mobile-push-revocation.postgres.test.ts` file without a name filter (runner lines 874–879). That file has **six** tests, independently confirmed by Vitest collection and source declarations at lines 242, 385, 413, 461, 578, and 698. `writePostgresRaceSummary` currently requires exactly **two** tests (`evidence-receipt.mjs:693–700`). Correct this evidence contract with fail-closed regression tests before treating a future full run as accepted. A prior read-only discovery response incorrectly described this suite as having two tests; direct inspection and executed collection supersede that claim.
3. The legacy hostile PostgreSQL suite expects two owned companies, whereas the current canonical fixture creates four tenant roles. Do not wire it unchanged or relax ownership checks. A narrow rollback-only persistence check inside the existing fingerprint/manifest-validated fixture CLI is a candidate seam; it is **not implemented or executed** at this checkpoint.

## Next acceptance work

Add actual-schema regression coverage under the existing owner guards, including exact fractional readback/hash, initial defaults, rollback, uniqueness and immutable/FK behavior. Preserve the full native service path and its original hash verifier. Then freeze an authorized clean candidate and run `scripts/mobile-e2e/run-local.sh --android-emulator --device-profile tablet`; inspect UI, DB/hash/audit/receipt evidence and owned cleanup independently. Do not promote UI-only success to a full pass. No production deployment, existing-row repair, or Prisma upgrade is included.

## Continuation before candidate freeze

The user subsequently authorized local commits and continuation (no push/deploy). The receipt mismatch is now fixed with exact six-name PASS validation and fail-closed tests. The new owner-validated fixture CLI probe covers nine initial payload types and unique409/FK23503/immutable23514 negative controls in four rollback-only transactions. It is mandatory before backend startup in the canonical runner. It tests the persistence primitive, not signed service acceptance.

Reproduced on Node22.13.0: helper/service/fixture/sync-state tests **96/96**; all `scripts/mobile-e2e/*.test.mjs` **347/347**; backend typecheck/lint, shell syntax, SQL scope checks, and `git diff --check` clean. The actual database probe remains unexecuted until the authorized immutable candidate run. Historical checkpoint blockers above describe the earlier state, not a claim that these new tests have already run against PostgreSQL.

Final pre-freeze rerun: backend `tsc` and `vitest run --silent --reporter=dot` completed with **6141 passed / 139 skipped**. Mobile `npm run typecheck`, `npm run lint`, `npm run test:unit`, `npm run test:contract`, `npm run test:kernel -- --silent`, and `npm run test:component -- --silent` completed with clean typecheck/lint and **6 / 182 / 1375 / 443** passing tests respectively, under Node22.13.0. These results do not cover physical devices or production.

The second static review confirmed the rollback-sentinel and exact-six receipt structure. Its FK-control concern does not establish a false-green defect: the FK control uses a distinct operation/key specifically to avoid the existing unique row and accepts only raw `23503`; a colliding unique constraint would fail the probe, not pass it. Runtime confirmation remains required. The probe is not a foreign-tenant authorization test; existing signed-service/native scope gates remain authoritative for that boundary.
