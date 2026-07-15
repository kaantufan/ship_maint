# CP4-D offline exposure hardening report

Date: 2026-07-15
Worktree: `/Users/kaantufan/Desktop/neryth/neryth-maintenance-cp2-cp4`
Branch: `codex/maintenance-cp2-cp4`
Scope: CP4-D offline exposure findings only. No production database, infrastructure, CP3 backend, or commit was touched.

## Findings closed

### P1 — general sync APIs leaked quarantine counts

- `quarantineLegacyActions()` now returns `Promise<void>` and never returns an
  action/cache aggregate.
- `syncOfflineActions()` returns only `{ code: 'SYNC_COMPLETE' }`.
- `triggerManualSync()` returns only a stable `{ code }` status for
  `OFFLINE_READ_ONLY`, `SYNC_COMPLETE`, or `SYNC_FAILED`.
- `useOfflineSync().syncNow()` follows the same code-only contract.
- Legacy payloads are still deleted/quarantined; no stale mutation is replayed.
- The pre-authenticated DeviceReset controller remains the only count-bearing
  reader and re-checks authentication at every invocation.

### P1 — exported singleton exposed `quarantineSummaries`

- `offlineDB` is now a frozen production facade exposing only `actions` and
  `cache`; it has no `quarantineSummaries` property or transaction method.
- The summary table reference is held in a module-private `WeakMap` and is
  reachable only by internal quarantine/reset code.
- V1 to V2 migration still creates and populates the redacted summary store,
  clears legacy action payloads, and removes ownerless cache keys.
- Existing pre-auth reset clear and authentication-race protections remain.

### P2 — malformed principal keys

- `isPrincipalStorageKey()` now requires exactly three non-empty canonical
  encoded segments: namespace, company, and user.
- Missing segments, extra segments, empty values, invalid percent escapes, and
  non-canonical encodings are rejected.
- Rejected principal-looking keys are treated as ownerless by the quarantine
  pass and deleted rather than retained.

### P2 — hostile Electron bridge matrix

- The offline bridge fixture now includes `apiVersion: 2`, arbitrary tenant/user
  and authz metadata, and `principalBinding: 'immutable'`.
- Both `VITE_ENABLE_ELECTRON_OFFLINE=false` and `true` are exercised.
- Facility/part/dashboard read entry points all fail with
  `OFFLINE_ADAPTER_DISABLED`; the bridge receives zero `query`, `getAll`, or
  `getById` calls.
- SSR/worker behavior remains covered by the existing
  `OFFLINE_ADAPTER_DISABLED` test.

## Files changed

- `frontend/src/db/offlineDatabase.ts`
- `frontend/src/db/syncEngine.ts`
- `frontend/src/lib/principalStorage.ts`
- `frontend/src/db/offlineDatabase.test.ts`
- `frontend/src/db/syncEngine.test.ts`
- `frontend/src/lib/principalStorage.test.ts`
- `frontend/src/services/offlineAPI.test.ts`

## Verification evidence

All commands were run from the nested implementation worktree.

| Check | Result |
|---|---|
| CP4-D focused suite (17 test files) | **17 passed, 177 tests passed** |
| `npm run build` in `frontend/` | **TypeScript + Vite build passed** |
| `npx eslint src/db/offlineDatabase.ts src/db/syncEngine.ts src/lib/principalStorage.ts --max-warnings=0` | **Passed with zero warnings** |
| `node scripts/check-i18n-parity.js --strict` | **Passed: 2431 keys; missing/extra/empty = 0 in all 11 locales** |
| `npm run check:i18n-leak` | **Passed: no sector leaks** |
| `git diff --check` | **Passed** |

The regression tests were first made red against the old count/table/key
behavior, then passed after the implementation changes. No commit was created;
the parent agent must include these files in the final checkpoint review.
