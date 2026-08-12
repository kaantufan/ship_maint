# Phase D — Offline support matrix and claims audit

- Status: **BLOCKED_UNVERIFIED_CLAIMS / STATIC_MATRIX_COMPLETE**
- Source HEAD observed at audit time: `e96a4c345ead370cac10b6795a1c55134ee5f206`
- External runtime: **NOT_RUN**
- External mutations: **false**
- Scope: matrix/checker/test/report only; web/mobile product files were not modified.

## Frozen product boundary

The matrix in `docs/specs/OFFLINE_SUPPORT_MATRIX_12AUG.md` freezes the required
split:

| Surface | Mutation contract |
| --- | --- |
| Web PWA | **No** offline work-order/checklist/photo mutation; request-time `ONLINE_REQUIRED` and no replay |
| Native mobile | **Yes** local work-order/comment/photo mutation with connectivity-triggered sync |

Browser reads remain limited to a principal-bound, TTL-bound snapshot. Browser
draft/command intent is restricted to bounded non-sensitive fields and does not
authorize a server write. Native local storage/sync exists, but encryption,
device reset fencing, and the full versioned conflict protocol are not proven by
this static audit.

## Static evidence

`node scripts/check-offline-claims.cjs` found all browser and native mutation
anchors:

- Web: `ONLINE_REQUIRED` policy, request-time axios guard, API `NetworkOnly`,
  navigation TTL, principal-scoped cache, legacy queue quarantine, disabled
  Electron adapter, and read-only offline banner.
- Native: WatermelonDB work-order/photo tables, local creation/capture, API sync
  calls, NetInfo reconnect trigger, and SecureStore auth-token storage.

The checker emitted **11 `UNVERIFIED_WEB_PUBLIC_CLAIM` findings**: each active
locale still contains `updatePrompt.offlineBody` wording equivalent to “the app
can work without internet.” That broad claim is not safe for a web PWA whose
mutations are explicitly online-only. The source locale/help changes belong to a
later approved UI scope, so this task records the finding and does not silently
rewrite those files.

Warnings (non-green evidence, not silently promoted to claims):

1. `mobile/src/database/schema.ts` shows WatermelonDB but no at-rest encryption
   configuration.
2. `mobile/src/services/sync.ts` shows legacy last-write-wins behavior, not the
   full versioned conflict protocol.
3. No device/emulator, encrypted-storage, network transition, or production sync
   runtime was run.

## Verification

- `node --test scripts/check-offline-claims.test.cjs`: **4 passed**.
- `node scripts/check-offline-claims.cjs`: **exit 1 by design** with
  `BLOCKED_UNVERIFIED_CLAIMS`; all findings are machine-readable and secret-free.
- `git diff --check`: passed for the Task15 patch.
- No browser/device/provider/deploy/DNS/store/live-data operation was performed.

## Release implication

Do not advertise generic “works offline,” offline work-order/checklist/photo
mutation, automatic browser sync, or native encrypted/full-conflict guarantees
until the corresponding help/UI wording and runtime/device gates are closed.
