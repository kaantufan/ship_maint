# Exact JSON sync persistence integration plan

**Goal:** Preserve accepted canonical operation payload bytes in the existing Prisma5.22/PostgreSQL sync flow.
**Architecture:** Replace only the existing operation-create loop with a parameterized initial INSERT helper that receives the already-authorized tenant transaction and trusted scope. Preserve authority/lease/capability/signature/correction/replay ordering and all immutable/hash guards. Return the complete operation row; translate only operation-INSERT raw unique errors into the existing409 contract.
**Stack:** Existing Node22.13.0, Prisma5.22.0, shared canonical JSON, real isolated PostgreSQL schema and canonical Android tablet harness. No dependency/schema/migration-definition changes.

## Source / authority
- Integration worktree `/var/folders/d9/0g3636pj6wg3ttjg31qwvxbm0000gn/T/opencode/neryth-mobile-sync-exact-json-20260923`, branch `codex/mobile-sync-exact-json-20260923`, based on72053c588ff92b86cbc3fa9f8db651237186fb48.
- Comparison branch/report remains untouched. Experimental Prisma6/7 packages are not included in this branch.
- User approved this isolated production-code integration and previously approved only run-owned local test migrations/fixtures/cleanup. No production deploy, data repair, store action or existing-data migration is authorized.

## Owned changes
1. New `backend/src/services/mobileSyncPersistence.ts` and its unit test; `mobileSyncService.ts` and existing service tests. Helper takes only the passed transaction, trusted company/facility/user/device/batch scope and validated operation/order. It must accept the existing non-UUID idempotency-key contract (up to256 characters), all9 supported types and nullable correction/base-version fields.
2. Real-schema PostgreSQL integration coverage under the existing isolated-owner safety fences. No scalar schema mirror as acceptance evidence. New signed fractional completion and other operation payloads must retain exact DB payload/hash, replay, rollback, FK and immutable behavior.
3. Documentation/evidence only after implementation. Shared test setup/config, core tenant middleware, schema and existing migrations remain untouched.

## Acceptance sequence
- [ ] Add behavioral regression assertions before implementation: exact canonical string binding, no model JSON write, full returned row/receipt, all9 types, scope/hash rejection before I/O, non-UUID idempotency, raw unique409 and non-unique propagation.
- [ ] Implement the initial INSERT within the existing tenant transaction; no UPDATE/rehash repair. Use schema-defined initial defaults and server-owned updatedAt; preserve signed clientTimestamp and explicit nullable values. Verify timestamp semantics with real rows.
- [ ] Run targeted tests, backend typecheck/lint/build/full tests and raw-SQL/upsert scope checks. Resolve independent review findings.
- [ ] Use the existing owned harness to provision/migrate the full disposable schema and run real integration checks. If a historical test fixture is incompatible with current authority contracts, correct the test fixture without loosening the contract.
- [ ] Freeze an immutable candidate, run `scripts/mobile-e2e/run-local.sh --android-emulator --device-profile tablet`, inspect all UI, native DB/audit/evidence verification, receipt and cleanup outcomes. A UI-only pass is insufficient.

## Non-goals
No Prisma7 adoption, numeric rounding/string conversion, post-write rehash, existing-row update, new offline operation, authority bypass or release approval. Other JSON columns/data paths are not silently rewritten by this change.

## Source validation checkpoint — 2026-09-23

See `exact-json-integration-validation.md` for reproduced commands and limitations. Focused tests are 46/46; full backend is 6140 passed / 139 skipped, with clean typecheck, lint, builds, and SQL scope checks. The production implementation is uncommitted and actual-schema/native acceptance remains unproven. The canonical push receipt has a confirmed six-selected-tests versus two-required-tests mismatch; fix that fail-closed evidence contract before the next full run. Do not weaken the clean-source or fixture ownership requirements to make progress.

## Authorized continuation

The user explicitly approved local commits on this isolated branch and continuation through owned DB/native verification; push and deployment remain unauthorized.

- [x] Align `scripts/mobile-e2e/evidence-receipt.mjs` and its tests to the exact six named successful PostgreSQL push tests. Reject duplicate, skipped, missing and unexpected results; preserve all other receipt gates.
- [x] Add `verify-exact-persistence` in `backend/prisma/mobile-e2e-fixture.ts`, using its existing fingerprint, manifest, company ownership and mutation-credential gates. Create synthetic rows only inside transactions that always roll back. Probe all nine types and separate unique/FK/immutable negative controls; check no probe rows survive.
- [x] Wire the probe into `scripts/mobile-e2e/run-local.sh` after fixture validation and before backend/native startup; retain bounded diagnostics in the existing redacted backend log.
- [x] Reproduce fixture/source tests, scope checks and all 347 JavaScript harness tests. These do not execute the new database probe.
- [x] Freeze only intended files into a local candidate commit after final review and source checks.
- [x] Run the canonical Android tablet command and inspect exact-source actual-schema/native/cleanup evidence. Report any new blocker rather than relaxing a verifier.

## Completion

All scoped acceptance steps above were completed on `45c8871a3ff520c179713f7430ce2e30ee26e675`, run `93bbd12c1dd75dfc8bdd39b51932cb94`: actual-schema persistence probe, Android tablet10/10, native DB/hash/audit, push6/6, exact receipt and cleanup passed. See the validation report for the independently rerun `--require-pass` command and failed predecessor attempts. Source totals: backend6142 passed /139 skipped, harness349 passed. Publication remains NO-GO outside this proven local lane.
