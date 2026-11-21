# Exact JSON integration — verified Android tablet result

Date: 2026-09-23

## Decision

**Scoped integration PASS / general release NO-GO.** The final canonical Android tablet run passed actual migrated PostgreSQL, all ten UI scenarios, DB/hash/audit checks, six push-race tests, receipt validation and owned cleanup on `45c8871a3ff520c179713f7430ce2e30ee26e675`. The earlier checkpoints below remain chronological evidence, not the current verdict. iOS, physical-device, store-signing and production approval are not implied.

Branch: `codex/mobile-sync-exact-json-20260923`. Base HEAD: `72053c588ff92b86cbc3fa9f8db651237186fb48`. Final tested source: `45c8871a3ff520c179713f7430ce2e30ee26e675`; any subsequent documentation-only commit is not the native-tested SHA. No push or deployment occurred.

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

## Final immutable acceptance

```sh
scripts/mobile-e2e/run-local.sh --android-emulator --device-profile tablet
```

Output: **`mobile E2E PASS`**.

- Source: `45c8871a3ff520c179713f7430ce2e30ee26e675`.
- Tree: `3605f328017bc361685143d665e04796f99852a1`.
- Run: `93bbd12c1dd75dfc8bdd39b51932cb94`.
- Evidence directory: `/private/tmp/neryth-mobile-e2e-reports/45c8871a3ff520c179713f7430ce2e30ee26e675/93bbd12c1dd75dfc8bdd39b51932cb94/`.
- Actual PostgreSQL: 74 existing migrations; persistence probe **nine types / three negative controls / four verified rolled-back transactions** (`backend.redacted.log:253–254`). No schema definition changes, existing-row repair, or post-write hash replacement.
- Native: **10/10 Maestro stages**; baseline, multipart-conflict and approval DB verification passed, including original exact payload-hash and audit/change-event checks.
- Push registration/revocation PostgreSQL tests: **6/6**.
- `receipt.json`: **PASS**. `run-metadata.json`: source/redaction verified; all 13 cleanup status codes zero. The artifact-level receipt was independently revalidated, not inferred from metadata.

Independent validator command (Node22.13.0):

```sh
node scripts/mobile-e2e/evidence-receipt.mjs validate-receipt \
  --receipt /private/tmp/neryth-mobile-e2e-reports/45c8871a3ff520c179713f7430ce2e30ee26e675/93bbd12c1dd75dfc8bdd39b51932cb94/receipt.json \
  --artifact-dir /private/tmp/neryth-mobile-e2e-reports/45c8871a3ff520c179713f7430ce2e30ee26e675/93bbd12c1dd75dfc8bdd39b51932cb94 \
  --expected-commit 45c8871a3ff520c179713f7430ce2e30ee26e675 --require-pass
```

Result: **exit 0**. `git status --short` was empty after the run. `docker ps` showed only the two pre-existing unrelated containers, left untouched.

Final source rerun on this candidate: backend **6142 passed / 139 skipped**, typecheck/lint clean; harness **349/349**, raw-SQL/upsert checks clean. Backend build also completed inside the canonical run. Earlier mobile gates apply to unchanged mobile code (6 unit / 182 contract / 1375 kernel / 443 component; clean typecheck/lint).

## Attempts retained without retrospective promotion

All evidence directories use the prefix above with their own source SHA/run nonce. Existing reports were never rewritten to manufacture a newer-code receipt.

| Source | Run | Result |
|---|---|---|
| `5b4799ca37b54d3b05c620750bb1ee49f0ecefe9` | `fa6c1d5455ad8643961009f87971ea25` | Failed before native: probe bootstrap; no final receipt because the scope-before artifact was not yet captured. Retained zero fixture counts and redacted logs are partial evidence only. |
| `dc23a47b315d59da1696ba7299dceb3de839922a` | `76f21583a3b8981bc6e8a5e7842ddb63` | Failed at helper load; bounded diagnosis localized TS2307/TS7006. Cleanup metadata all zero, but no final receipt because an empty gateway log violated the artifact-size gate. |
| `ad387207f8dab7853a8fdbf6bf351f57396c4993` | `222a98641ac52c83ec41221639e9bfe9` | Actual DB probe, UI, DB/hash/audit and push6/6 passed; final receipt rejected pseudonym-induced audit ordering drift. Overall failed, regardless of pre-validation metadata saying PASS. |
| `586621296db8702ffaf0c4b8706f036f6a6eef5e` | `d098d0fc9bb30f972b7d50fce92957c0` | Same operational gates passed; final receipt rejected the redacted Android template-provenance digest. Overall failed. |
| `45c8871a3ff520c179713f7430ce2e30ee26e675` | `93bbd12c1dd75dfc8bdd39b51932cb94` | Full canonical PASS, independently revalidated. |

Bootstrap was reproduced outside the DB with a minimal test environment: ordinary ts-node import failed TS2307/TS7006; enabling `--files` loaded the ambient shared declarations successfully. The audit ordering regression failed through real `redactEvidenceFile` → `createReceipt` before the fix, then passed with exact identity membership and multiplicity checks unchanged. The template digest regression likewise failed before its exact schema field was added to the redactor allowlist. No arbitrary hashes, malformed sets, skips, or reduced test counts were accepted.

During delegated redactor work, a worker mistakenly placed two added hunks in the separate Desktop `mobile-uiux-20260922-native-gates` worktree. Those exact worker-only hunks were reversed without reset/clean or unrelated edits; direct `git status --short` there was empty afterwards. The reviewed implementation and executed acceptance remain exclusively in the intended integration worktree.

## Remaining boundaries

The original completion-payload precision blocker is closed for this integration and canonical Android tablet lane. Full UI/UX completion, Android phone, iOS phone/tablet, physical accessibility/performance, production database behavior, signing and store acceptance remain separate gates. Legacy hostile PostgreSQL suites and other opt-in tests skipped by the source suite are not silently promoted to PASS. The next action is a separate platform-validation or integration review decision, not deployment.
