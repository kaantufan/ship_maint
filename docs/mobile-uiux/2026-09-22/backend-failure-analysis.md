# Backend API-key test failure analysis — 2026-09-22

> Historical diagnosis retained below. Follow-up: `b124f40412aff8b4b023b4739cd76be0f2babd77` freezes/restores only the test Date; focused4/4 and full6,117 tests passed afterward. Final backend at e85e6ad passed6,119/139 skipped after adding two diagnostic tests. No API validation or permission behavior changed. See final-report.md for current status.

## Result

The API-key creation test fails reproducibly under the repository's pinned Node 22 runtime, so Node 24 is not required to trigger the regression. The cause is a stale fixed expiration timestamp in the test, not an API-key schema/route regression attributable to the mobile UI patch. This report is diagnostic only; no source, test, config, database, or environment files were changed.

## Evidence

- The focused test is `backend/src/routes/apiKeys.test.ts:82-104`. Its success-case request sets `expiresAt: '2026-09-01T00:00:00Z'` (`:89`) while the test date is 2026-09-22. The test expects HTTP 201 at `:95`.
- `backend/src/routes/apiKeys.ts:106-110` parses the expiration and rejects it when `expiresAt.getTime() <= Date.now()`, returning HTTP 400. This exactly explains the observed status.
- `backend/src/middleware/validators.ts:645-664` validates presence/ISO date format, not future-ness. `backend/prisma/schema.prisma:3458-3477` allows nullable `DateTime expiresAt`; neither causes this 400.
- The bounded existing log records `src/routes/apiKeys.test.ts` as 4 tests with 1 failure, `expected 400 to be 201` at test line 95, and overall 340 passed / 1 failed / 23 skipped test files; 6116 passed / 1 failed / 139 skipped tests (`web-backend-test-final.log:114-116, 768-803`). No unrelated log contents are reproduced here.
- Git baseline: `git diff a8a8e8f9034efe26abd7c3128cb9c54fdafeb36d -- backend frontend shared` was empty. The focused route/test files are unchanged in the worktree. This supports separating this source-baseline failure from the UI patch; it does not establish that every possible failure has been investigated.

## Focused reproduction

Ran from `backend/` with inherited environment removed, offline npm resolution requested, and only `PATH`, `HOME`, and `npm_config_offline=true` restored:

```sh
env -i PATH="$PATH" HOME="$HOME" npm_config_offline=true npx --yes --package=node@22.13.0 node --version
# v22.13.0
env -i PATH="$PATH" HOME="$HOME" npm_config_offline=true npx --yes --package=node@22.13.0 node ./node_modules/vitest/vitest.mjs run src/routes/apiKeys.test.ts --reporter=verbose
```

Outcome: **1 test file; 3 passed, 1 failed**. The creation case received 400 instead of 201 at `src/routes/apiKeys.test.ts:95`; the other three cases passed. Vitest reported start time `23:10:25` and duration `516ms`. No DB or external-service opt-in was supplied. This is a focused failure reproduction, not a full backend test run or full backend green.

## Minimal recommended fix (not applied)

Make the test clock deterministic rather than relying on a date that expires with calendar time. For example, use Vitest fake timers and `vi.setSystemTime(new Date('2026-08-12T10:00:00Z'))` in this describe's setup (restore real timers after each test), keeping the existing September 1 expiration. Alternatively, make the request expiration relative to the current test time (`new Date(Date.now() + ...)` serialized to ISO). A fixed clock better documents and stabilizes the contract; ensure cleanup restores timers even if a test fails.

## Scope and residuals

No source changes were made. The failure is an existing backend test defect at the examined baseline, not evidence of a mobile UI change causing it. Full-backend results remain as recorded in the pre-existing log; only the focused test was rerun here. Existing ignored/untracked material was preserved.
