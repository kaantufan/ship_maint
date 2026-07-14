# Task 12.2 — Facility-safe inventory UI implementation report

Date: 2026-07-14
Scope: CP2 Task 12.2 only
Implementation branch: `codex/maintenance-inventory-procurement-audit-plan`

## Outcome

The inventory page now treats fresh backend capabilities as the sole authority for mutation controls, requires a usable facility prerequisite for facility-bound commands, and persists idempotency keys across the entire uncertain-command lifecycle. The review round reported P0=0, P1=2, and P2=7; every P1/P2 finding was reproduced by focused tests and closed in this fix.

No database, backend, dependency, infrastructure, Prisma baseline, tenant resolver, test-infrastructure, or `god-dashboard/` file was changed.

## Review findings closed

- Persisted adjustment and legacy-mapping UUIDs in a principal + item + payload-fingerprint registry outside modal lifecycle state. Cancel, Escape, backdrop close, route close, and reopen reuse the same UUID; payload changes rotate it; success or definitive application rejection clears it; logout/session/principal changes clear the entire registry.
- Classified no-response, timeout/abort, HTTP 408/425/429, and every 5xx response as uncertain. Only success or a structured non-retryable backend application rejection is definitive. Focused tests include 502/503/504 after-commit-style outcomes.
- Made capabilities usable only after a fresh successful query. Fetching, error, and live revocation fail closed and close/guard catalog, adjustment, mapping, and delete workflows.
- Added explicit facility loading, error/retry, and empty states. Creation and legacy mapping stay closed until at least one accessible facility is freshly available.
- Replaced raw backend messages with localized error-code mappings for `PART_NUMBER_CONFLICT`, `INVENTORY_ITEM_IN_USE`, `INVENTORY_FACILITY_IMMUTABLE`, `INVENTORY_FACILITY_UNASSIGNED`, `FACILITY_ACCESS_DENIED`, and `INVENTORY_STOCK_OVERFLOW`.
- Hardened update/delete exact-version payloads, conflict refresh/close behavior, and item-in-use recovery.
- Completed the legacy mapping state-machine coverage for double-submit, uncertain retry, payload rotation, definitive rejection, immutable mapping, and all close/reopen paths.
- Localized shared modal/confirmation/search accessibility copy and enforced 44px minimum dialog targets.
- Widened the desktop facility filter column to 280px so the full Turkish option is visible.

## Files changed in the review fix

- `frontend/src/pages/Inventory.tsx` and `Inventory.test.tsx`: fail-closed capability/facility state machines, localized application errors, exact command/version behavior, persistent command keys, and 51 focused page tests.
- `frontend/src/services/inventoryCommandRegistry.ts` and test: principal-scoped stable command-key registry.
- `frontend/src/services/sessionBoundary.ts`: clears command keys at every authenticated-session boundary.
- `frontend/src/components/Modal.tsx`, `SearchInput.tsx`, `ConfirmDialog.tsx`, and tests: localized accessible names/defaults, focus behavior, and 44px targets.
- `frontend/src/i18n/locales/{en,tr,de,es,fr,ja,ko,pt,ru,zh,ar}.json`: 14 additional inventory strings with real translations at full parity.

## TDD evidence

The strengthened focused suite was run before the fix and produced 29 failures / 24 passes. The final focused command covers the inventory page, command registry, API/query-key contracts, and shared modal/search/confirmation components:

- 7 files passed
- 88/88 tests passed
- `Inventory.test.tsx`: 51/51 passed
- Runner warnings: 0

## Browser validation

Playwright CLI exercised the production Vite bundle at `http://127.0.0.1:4173/inventory` with deterministic authenticated API routes. This was the real production frontend bundle, not a component harness.

Validated states and viewports:

| Viewport/state | Result |
|---|---|
| 360×800 normal + adjustment modal | No horizontal overflow; close/cancel/save targets at least 44px |
| 390×844 normal | No horizontal overflow |
| 1440×900 normal | No horizontal overflow; facility selector 280px and full label visible |
| 1440×900 legacy mapping | No default facility; close/cancel/submit targets at least 44px |
| Capability revoked/error | Every mutation control fails closed; explicit retry state on error |
| Facility error | Create/filter/stock adjustment fail closed; explicit retry and mapping blocker |

Final evidence paths:

- `output/playwright/task-12-2/inventory-fix-360x800.png`
- `output/playwright/task-12-2/inventory-fix-360x800-adjustment.png`
- `output/playwright/task-12-2/inventory-fix-390x844.png`
- `output/playwright/task-12-2/inventory-fix-1440x900.png`
- `output/playwright/task-12-2/inventory-fix-1440x900-legacy.png`
- `output/playwright/task-12-2/inventory-fix-1440-capability-revoked.png`
- `output/playwright/task-12-2/inventory-fix-1440-capability-error.png`
- `output/playwright/task-12-2/inventory-fix-1440-facility-error.png`

The capability-error and facility-error captures were re-taken after an 8.8-second settled-state wait and compositor repaint, then visually inspected at original resolution; neither contains missing/black repaint artifacts. The local `output/` evidence remains gitignored.

## Final quality gates

- Focused Vitest: 7 files, 88/88 passed.
- Full frontend Vitest: 66 files, 637/637 passed.
- Frontend ESLint with `--max-warnings=0`: passed, 0 warnings.
- Frontend `tsc --noEmit`: passed.
- Frontend production build: passed; 7,188 modules transformed.
- Strict i18n parity: all 11 locales at 2,317 keys; missing 0, extra 0, empty 0.
- i18n sector-leak check: passed.
- Browser required-state validation: passed; 44px targets and zero horizontal overflow confirmed.
- `git diff --check`: passed.

## Risk and boundary notes

- The client intentionally retains a command UUID whenever delivery/application outcome is uncertain. This prevents duplicate stock effects but means the same principal and unchanged payload will continue to reuse that key until a definitive result or session boundary.
- Capability and facility queries deliberately fail closed during refreshes. This can temporarily hide/disable mutation controls on slow networks, which is safer than authorizing from stale state.
- Injected 503 browser scenarios naturally emit failed-resource entries while the fault is active; the rendered settled states were checked separately and the final screenshots are clean.
- No live production database command was executed by this frontend-owned task. Backend transaction/idempotency contracts remain covered by the preceding CP2 backend tasks.
