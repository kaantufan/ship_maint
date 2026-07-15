# Task 12.2 — unresolved inventory command recovery report

Date: 2026-07-14
Scope: CP2 Task 12.2 re-review 3
Branch: `codex/maintenance-inventory-procurement-audit-plan`

## Outcome

All remaining P1/P2 findings were converted into executable contracts and closed. Multiple unresolved inventory commands now recover deterministically one at a time; closing a recovered form does not create an automatic reopen loop, and successful or definitive completion advances to the next command. Adjustment recovery fetch failures stay retryable without mutating the original UUID, payload, or optimistic version. Legacy facility mappings use their real list-only recovery contract instead of calling a nonexistent detail endpoint.

The final 2xx response path is fail-closed: only an exact, semantically valid mutation-result envelope can clear the command or show success. Corrupt persistence, unsafe integers, reordered payload fingerprints, overlong reasons, maximum-length reasons, stale facility membership, and mixed capability combinations have regression coverage.

The PWA remains intentionally `registerType: 'autoUpdate'`. The unreachable `needRefresh` prompt/handler branch was removed instead of manufacturing a UI that the generated registration code can never trigger. The actual offline-ready toast remains localized, auto-dismissed, 44px accessible, and clear of the Assistant control.

No backend, database, dependency, infrastructure, Prisma baseline, tenant resolver, test-infrastructure, or `god-dashboard/` file changed.

## Findings closed

- Deterministic queue ordering and user-visible count for multiple unresolved commands.
- Explicit retry/continue recovery; modal close stays closed on the same mount.
- Exact UUID, payload, and `expectedVersion` retention across uncertain outcomes and reload.
- Retryable adjustment recovery when item fetch fails; list-only legacy mapping recovery.
- Canonical persistence fingerprint and strict rejection of reordered/corrupt envelopes.
- Separate generic-string and bounded-reason validation so a valid 1000-character reason survives reload even though its JSON fingerprint is longer.
- Exact success envelope/result validation for both adjustment and facility-mapping commands.
- Fresh facility-membership gating; revoked or failed facility scope cannot leak stale inventory or writes.
- Mixed capability behavior without all-or-nothing action loss.
- Safe-integer backend bounds, trimmed reason contract, and synchronous submit-lock safety.
- Mobile 44px inventory actions with zero Assistant intersection.
- Honest `autoUpdate` service-worker contract with unreachable manual-refresh code removed.

## Files changed

- `frontend/src/pages/Inventory.tsx` and `Inventory.test.tsx`: recovery queue, exact command restoration, facility/legacy gating, strict response semantics, validation, mobile action rail, and 87 page tests.
- `frontend/src/services/inventoryCommandRegistry.ts` and test: canonical persistence, UUID/principal/schema validation, safe bounds, maximum-reason reload, sorting, and lookup.
- `frontend/src/services/inventoryFailure.ts` and test: exact success-envelope/result validation and normalized backend error preservation.
- `frontend/src/components/UpdatePrompt.tsx` and test: actual offline-ready-only presentation and accessible dismissal.
- `frontend/src/hooks/useServiceWorkerUpdate.ts` and test: removed unreachable refresh state and locked the `autoUpdate` source contract.
- Eleven locale JSON files: seven recovery/validation messages at full parity.
- `.superpowers/sdd/evidence/task-12-2/`: final bundle-bound semantic captures, raw console transcript, image integrity scan, and manifest.

## TDD and quality evidence

- Re-review RED: 4 files, 132 tests; 34 failed, 98 passed.
- Final focused Vitest: 5 files, 134/134 passed.
- Final full frontend Vitest: 68 files, 719/719 passed.
- Frontend ESLint with `--max-warnings=0`: passed, 0 warnings.
- Frontend `tsc --noEmit`: passed.
- Frontend production build: passed; 7,189 modules transformed.
- Strict i18n parity: 11 locales at 2,324 keys; missing 0, extra 0, empty 0.
- i18n sector-leak check: passed with 0 violations.
- `git diff --check`: passed.
- Protected-file scan: no matches.

## Final production-bundle browser validation

Playwright exercised the final Vite bundle through a deterministic same-origin QA server at `http://127.0.0.1:4180`.

| State | Verified result |
|---|---|
| 360×800 inventory | No horizontal overflow; three 44×44 actions; zero Assistant intersection. |
| 360×800 adjustment | Full-screen labelled dialog; close/cancel/save are 44px high; numeric max/step and reason max length present. |
| 390×844 inventory | No horizontal overflow; actions and Assistant remain independently reachable. |
| 360×800 offline-ready | Final `index-DRDVRfMJ.js`; 44×44 close; 64px Assistant gap; no horizontal overflow. |
| 1440×900 normal | Final `Inventory-BynCfdhw.js`; inventory, facilities, legacy entry point, and mutation controls visible. |
| 1440×900 legacy | Quarantined legacy item and verified-facility assignment affordance visible. |
| Capability 503 | Two expected retry-network errors; mutation affordances fail closed while read-only inventory remains visible. |
| Facility 503 | Two expected retry-network errors; New Item/filter disabled and stale inventory hidden. |
| Restored | Alerts disappear, inventory/facilities/actions return, console is 0 errors / 0 warnings. |

All eight final PNGs were visually inspected and machine-scanned: expected dimensions, full opacity, exact-black 0, near-black 0. Asset and evidence hashes are recorded in `evidence/task-12-2/manifest.md`.

## Risk and boundaries

- Session storage is intentionally the persistence boundary. It survives hard reloads in the same authenticated tab but is not a cross-device or cross-tab durable queue.
- An uncertain command remains pending until semantically valid success or definitive application rejection. This trades a visible retry requirement for protection against duplicate inventory effects.
- Deterministic 503 injection naturally creates failed-resource console errors during the fault; the release condition is a clean restored phase, which passed at 0/0.
- No live database, production API, deployment, migration, or dependency operation was executed in this frontend-owned task.
