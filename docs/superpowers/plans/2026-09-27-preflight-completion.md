# Preflight completion implementation plan

**Goal:** Complete candidate-specific secret review, remove the remaining vulnerable dependency resolution, and produce current-source local quality/native evidence without publishing or deploying.

**Architecture:** Preserve historical findings and evidence. Bind review to immutable commit/file/span metadata, install the actual official fixed parser rather than relabeling a fork, and run native acceptance only from an explicitly approved clean commit. Local attestation contracts are not signed release provenance.

**Tech stack:** Node 22.13.0, npm 10.9.2, Expo 57.0.25, Prisma 5.22, Gitleaks 8.30.1, Trivy 0.72.0, existing simulator/emulator acceptance harness.

## Global constraints and approvals

- No push, deploy, main merge, live credential use, credential rotation, history rewrite, blanket finding exemption, or fabricated attestation.
- The user explicitly authorized lossless restoration of missing checkout files, preserving every existing file and the intentional old screen-capture patch deletion.
- The user explicitly authorized reviewed local commits on the current test branch and fresh native acceptance. GitHub-signed release attestation remains outside the local-only proof boundary.
- All historical failed/native reports remain immutable. Native PASS receipts for the older commit do not cover dependency changes.

## Completed source and recovery work

- [x] Restore 3,001 missing tracked baseline files from the verified private Git object store. Verify every blob, restore 125 executable modes omitted in the initial recovery, and independently confirm 115,697 preexisting path hashes unchanged. Preserve all previously dirty security changes. Private recovery inventory and verifier remain outside the checkout.
- [x] Replace active `image-size@2.0.3-neryth.0` with official registry `image-size@2.0.3`; preserve `$image-size`, Metro compatibility, adversarial parser tests, and zero audit exceptions. Retain the former vendor source only as an unused historical archive.
- [x] Preserve strict audit policy schema, owner/scope/advisories/control list, dependency edges, exact registry integrity, and explicit zero severity counts. Missing/malformed audit metadata must fail closed.
- [x] Independently rerun Trivy production-lock HIGH/CRITICAL scanning: zero findings. No suppressions were added.
- [x] Repair narrow lint defects without changing assertion semantics or disabling lint rules. A worker's two mistaken edits in the Desktop native-gates checkout were individually reversed; that checkout's status and diff returned clean.

## Secret review outcome (baseline full history)

- [x] Re-scan all 1,845 baseline commits: 76 findings retained. A private exact-span AST helper rejects unrelated assertions and config reads and emits only metadata/booleans, never values. Review ledger: `neryth-exact-review-g70WLT/ledger.json` in the approved private temporary evidence directory.
- [x] Record candidate-specific static non-secret/test/documentation evidence for 74 findings. These are semantic review outcomes, not a claim of zero raw Gitleaks findings or live-provider verification.
- [x] Identify the historical seeded password at `backend/prisma/seed.ts:634`, commit `bde4a5a212727ca1577e0a8d42f05f7e47dd57a8`. It is no longer used by current seed code. Remove its remaining literal occurrence in current `START_HERE.md` with an exact in-memory replacement; preserve every other byte and never print the deleted value.
- [ ] Obtain owner evidence for historical use/retirement of that seeded credential. No account or provider was contacted or rotated.
- [ ] Resolve the opaque historical key at `docs/runbooks/production-like-staging-gates.md:111`, commit `7436da48471c359bf49dbee170419220908f1b05`. It has no current-source references; static inspection does not establish whether it was ever used. Retain `REVIEW_REQUIRED`, with no exclusion or history rewrite.

## Remaining verification sequence

- [ ] Reproduce current-source backend/frontend/mobile test, build, typecheck, lint, tenant-scope, i18n, dependency/SBOM, security, and harness gates. Report skipped integration tests separately.
- [ ] Review/stage only intended changes, then make the authorized local test-branch commit. Do not expose the removed historical value in diff output.
- [ ] Run `scripts/mobile-e2e/run-local.sh --ios-simulator --device-profile phone`, then the Android emulator phone and tablet profiles on the same immutable SHA. Require receipt validation and owned-resource cleanup; never repin output hashes solely because a run fails.
- [ ] Generate native privacy metadata through the actual native generation path and run `node scripts/mobile-security/test-artifact-attestation.mjs SBOM_FILE`. Label its fixture-based unsigned draft assertions as local contract evidence, not verified signed provenance.
- [ ] Verify final source/receipt consistency and report every remaining publication blocker. GitHub-signed artifact/SBOM provenance requires an authorized published CI artifact and cannot be manufactured locally.

**Publication decision remains NO-GO until the two historical credential questions and required external proof are resolved.** Local testing can continue without clearing those findings.

## Native checkpoint and CNG consumer correction

Candidate `ad0589b354fd4d1c08c3150d656da4b22713e862` was committed after the authorized local checks. iOS phone run `a7cdecf6fbd175097a86dad5c0354979` passed, including independent receipt validation with `--require-pass`.

Android phone run `82586dfcb2e228746ae4339a747bd908` completed its native scenario summary but failed final evidence redaction/receipt production. Both fixed CNG consumer records in `redact-evidence.mjs` and `evidence-receipt.mjs` still expected Expo 57.0.19, although the independently bound template producer correctly emitted 57.0.25. Its fixture repeated the old value, masking the integration gap.

The new `current locked CNG producer round-trips through redaction and receipt validation` regression test ran red on the exact native failure. The correction changes only the two Expo version expectations and the current receipt fixture. The unmodified/patched byte counts and SHA-256 bounds remain unchanged. The regression also requires rejection of the stale 57.0.19 record. The failed run and its existing evidence are not rewritten or reclassified as PASS. All three native profiles must use the resulting new commit before claiming same-source acceptance.

## Additional authorized preflight work

The user stated that historical credential usage is **unknown**. Both historical findings remain open; no provider request, live login, rotation, or history rewrite is authorized or performed.

The user separately authorized fixing the 73 preexisting candidate-wide explicit-any findings and creating the isolated `neryth-preflight-pg15-20260927` Docker/Colima profile without changing existing Docker networks or daemon configuration.

- The no-new-explicit-any gate against `3226ebc707b6d3e43894d72ea76e49a4b55ae126` now reports zero findings. Production ports use explicit Prisma/transaction/result capabilities; test mocks and frontend persisted-user fixtures carry concrete types. No checker exclusions or lint-rule changes were added.
- Quota resource overloads bind `user` and `facility` calls to their corresponding DB capability. The admin transaction callback retains its generic result type instead of narrowing to an untyped `Function`. The mobile attachment adapter now explicitly forwards existing tenant-scoped company/document/photo/storage-deletion capabilities required by storage quota validation; tenant predicates and quota algorithms are unchanged.
- A private AST/transpile comparison found all matched assertion/matcher expressions unchanged across the 16 modified test files. Production emitted JavaScript is unchanged for the quota, plan, admin-tenant-user, self-service-verification, subscription-usage and frontend admin-login typing changes. Runtime diffs are limited to explicit property/delegate guards and the mobile adapter's tenant-scoped forwarding surface; these require the new candidate's tests and native acceptance, not an assumption of type-only equivalence.
- The isolated Colima profile was created with `--activate=false --ssh-config=false --ssh-agent=false --template=false --mount none`; the shared Docker context remained `colima`. The migration script correctly rejected inherited `DOCKER_CONTEXT`. The successful test therefore used a private temporary HOME with its own Docker client context and Compose plugin configuration, no inherited routing variables, and the authorized isolated Unix socket. The production routing guard was not modified.
- `npm run test:postgres-major-upgrade:docker` then passed its real PG15 SIGKILL recovery, isolated PG16 migration, and PG15 rollback test (1/1, zero skips). Metadata evidence: `neryth-isolated-pg15-KGGPv0/result.json` outside the checkout. The new profile was stopped afterward; existing Docker networks and the shared default context were preserved.

These additional changes need a new reviewed local commit and fresh final-SHA preflight/native evidence. The earlier `1db01d17` native receipts remain valid only for their own source.

## Logout delivery diagnostic checkpoint

`3b194f7f8460264188fca06168118cb308b11ea1` passed all 29 local quality commands, including the coverage/type ratchets and the isolated real PG15→16 test. Its first iOS run `7c99f0d77e2ed33e5a1e025e66cb26e5` failed while the upstream Hermes podspec selected its source-build fallback and could not locate CMake. Official debug/release artifact HEAD probes subsequently returned HTTP 200. No source-build override or package/hash change was made.

The next clean run `1a5e5d0df4988c0a08a32058fba4e29c` built successfully but failed the account flow's sign-in assertion after the read-only login. Sanitized gateway metadata shows the login/bootstrap requests and no later logout request; it does not prove whether the UI tap was cancelled or logout stalled locally. Both failed reports remain intact.

The diagnostic-only change adds five fixed enums at the sign-out press-in, delivered press, invocation, resolution, and rejection boundaries. It uses the existing bounded private E2E journal and catches diagnostic errors. Production and every uninstrumented action retain the original promise path; the diagnostic callback is supplied only when disposable E2E is enabled. The production-disabled regression ran red before that guard was added. No actor reset, logout bypass, tap coordinate, retry-until-pass, or deadline change was added. A new canonical probe is required; instrumentation itself is not a root-cause fix or native acceptance.

## Final-suite asynchronous fixture correction

The three native profiles subsequently passed on `fddc3baafaa0bebd7c351bdf10d9fd250cf868de`; the retained account journal showed `MOUNT`, `LOGOUT_PRESS_IN`, `LOGOUT_PRESS`, `LOGOUT_INVOKED`, `LOGOUT_RESOLVED` in order. This proves delivery in that run, not the root cause of the earlier uninstrumented failure.

The next whole preflight run exposed one frontend test failure. Vitest's retained result cache identified `src/pages/ShiftHandover.test.tsx`. Its translation mock returned a fresh `t` function on every render, continuously retriggering the component's `[facilityId, t]` data-loading effect. A new regression requiring a completed load and exactly one request failed deterministically before correction. The mock now retains one translation function, as the real hook does between language changes. Existing assertions now wait for loaded row content rather than the immediately available page heading; the other-actor negative assertion also waits for the other actor's row instead of accepting an initially empty loading state. No production page code, assertions about access, or timeout limits were relaxed. The four targeted tests passed five consecutive executions after the correction; a new source commit and final evidence are still required.

## Fully visible actor-boundary logout

On `c3d678ad`, Android phone run `099bdd9de6b28af0ec5f175a3e5fbb01` failed a multipart-start sign-in assertion. A separate unchanged-source run and tablet run passed; this does not establish that the intermittent readiness failure was fixed.

iOS run `2d77f58514b3b0a39d3b7c332a7a18f9` failed the reconnect actor boundary with `sign-out` still visible and the diagnostic journal containing only `MOUNT`: neither press-in nor delivered-press reached the instrumented sign-out boundary. Inspection showed that four iOS actor transitions accepted the scroll command's partial-visibility default, unlike the already stricter read-only transition. Those four now require full visibility, centering, and an enabled element-aware tap. All five boundary contracts are tested; four failed before the change. Existing 30-second deadlines, post-logout assertions, state preservation, and no-coordinate policy remain unchanged. This strengthens a missing tap precondition; it does not claim that every platform timing failure is understood.

The full frontend suite also recorded an intermittent `Facilities.test.tsx` failure. Ten targeted diagnostic runs and an independent complete coverage run passed without changing that file, and the coverage ratchet passed. The failed aggregate report remains preserved and the cause remains unproven; no assertion, timeout, or retry policy was relaxed for it.

## Android translated-layout reacquisition

On `55d0f460`, iOS phone passed. Android phone run `72d456e6ca96d9e93bc6815f272659a0` reached the accessibility stage but failed the post-Arabic selected-radio assertion. Its validated retained screenshot shows that Arabic was applied and large translated content moved the lower language choices below the viewport. Unlike the existing iOS branch, Android did not reacquire the radio after that layout change.

The Android branch now scrolls the enabled Arabic radio fully into view before the unchanged 10-second checked-state assertion. It does not tap again or change locale, deadlines, or application state. The exact command-sequence regression failed before this correction and preserves both the full-visibility condition and the mandatory selected-state assertion. The original failed evidence remains intact.
