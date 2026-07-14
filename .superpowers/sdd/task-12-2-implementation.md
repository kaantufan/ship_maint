# Task 12.2 — Facility-safe inventory UI implementation report

Date: 2026-07-14
Scope: CP2 Task 12.2 only
Implementation branch: `codex/maintenance-inventory-procurement-audit-plan`

## Outcome

The inventory page now treats backend capabilities as the sole authority for mutation controls, scopes inventory discovery and creation by facility, exposes only the three canonical stock commands, and provides an explicit legacy-facility reconciliation workflow. Stock-changing requests use stable idempotency keys across uncertain retries and rotate those keys when the payload changes or the server gives a definitive response.

No database, backend, dependency, infrastructure, Prisma baseline, tenant resolver, test-infrastructure, or `god-dashboard/` file was changed by this task.

## Files changed

- `frontend/src/pages/Inventory.tsx`
  - Replaced local-role mutation guesses with `/inventory/capabilities` query state.
  - Kept mutation controls absent while capabilities are loading and safely disabled on capability-load failure.
  - Added explicit facility filter, facility column, mobile facility context, and facility-bound create input.
  - Removed canonical-stock input from item creation; new items are explained as zero-stock catalog records.
  - Restricted stock operations to `RESTOCK`, `REMOVE`, and `COUNT_CORRECTION` with the exact command shape expected by the API.
  - Required a reason for removal and count correction.
  - Added synchronous double-submit locks and stable request-key state machines for adjustment and legacy mapping.
  - Added separate handling for version conflicts, insufficient stock refreshes, idempotency-key reuse, and uncertain network outcomes.
  - Added capability-gated legacy reconciliation with no default facility guess.
  - Added explicit loading, failure, empty, and retry states.
  - Added responsive mobile cards and desktop table layouts with 44px minimum action targets.
  - Localized interpolated modal/button labels as full natural-language strings instead of concatenating punctuation.
- `frontend/src/pages/Inventory.test.tsx`
  - Added 17 focused tests covering capability authority, facility scoping, zero-stock creation, exact adjustment payloads, reason validation, idempotency transitions, double submit, conflict handling, legacy reconciliation, and error recovery.
- `frontend/src/services/queryKeys.ts`
  - Added stable inventory query keys for capabilities and legacy-unassigned records.
- `frontend/src/i18n/locales/{en,tr,de,es,fr,ja,ko,pt,ru,zh,ar}.json`
  - Added the Task 12.2 inventory copy at full 11-locale parity.
  - Added natural interpolated labels for adjustment title, current stock value, and facility assignment title.
  - Removed the obsolete transfer implication from the inventory help copy.

## TDD evidence

The focused inventory suite was replaced before implementation and initially produced 15 tests with 14 failures and 1 pass. After implementation and edge-case expansion, the final suite contains 17 passing tests.

Final focused result:

- `frontend/src/pages/Inventory.test.tsx`: 17/17 passed
- Test runner warnings: 0

## Browser validation

Browser validation used Playwright CLI against the production Vite preview at `http://127.0.0.1:4173/inventory`. Authentication and API responses were deterministically routed in the CLI session because this task does not own live database/bootstrap state; the rendered application is the real production frontend bundle, not a component harness.

Validated viewports:

| Viewport | Layout/state | Horizontal overflow | Console errors | Console warnings |
|---|---|---:|---:|---:|
| 360×800 | Mobile inventory + adjustment modal | No (`360/360`) | 0 | 0 |
| 390×844 | Mobile inventory list | No (`390/390`) | 0 | 0 |
| 1440×900 | Desktop inventory + legacy mapping | No (`1440/1440`) | 0 | 0 |

Interaction evidence confirmed:

- The adjustment control is announced as `Spark Plug için stok düzelt`.
- The adjustment modal displays `Kullanılabilir stok: 10` with natural spacing.
- Only Stok girişi, Stoktan çıkar, and Sayım düzeltmesi are offered.
- The legacy action and modal are announced as `Legacy Seal için tesis ata`.
- Legacy mapping opens with `Seçiniz`; no facility is guessed.
- The source-verification warning and reason field are visible.
- Mobile and desktop modal layouts are not clipped.

Local evidence paths:

- `output/playwright/task-12-2/inventory-360x800.png`
- `output/playwright/task-12-2/inventory-360x800-adjustment.png`
- `output/playwright/task-12-2/inventory-390x844.png`
- `output/playwright/task-12-2/inventory-1440x900.png`
- `output/playwright/task-12-2/inventory-1440x900-legacy-mapping.png`
- `output/playwright/task-12-2/.playwright-cli/page-2026-07-14T13-50-15-712Z.yml`
- `output/playwright/task-12-2/.playwright-cli/page-2026-07-14T13-50-37-609Z.yml`

The `output/` tree is intentionally gitignored and remains local validation evidence.

## Final quality gates

- `npm test` in `frontend/`: 63 files, 598/598 tests passed.
- `npm run lint -- --max-warnings=0` in `frontend/`: passed with 0 warnings.
- `npm run build` in `frontend/`: TypeScript and Vite production build passed; 7,187 modules transformed.
- `npm run check:i18n-leak`: passed.
- `node scripts/check-i18n-parity.js --strict`: all 11 locales at 2,303 keys; missing 0, extra 0, empty 0.
- `git diff --check`: passed.
- Browser console: 0 errors, 0 warnings at all required viewports.

## Risk and review notes

- The API remains authoritative. The client never derives mutation permission from the authenticated user's role.
- An uncertain transport result intentionally retains the same idempotency key. A payload change or definitive server result rotates it.
- Insufficient-stock recovery refreshes the item before a retry; an unresolved refresh leaves the user with an explicit close-and-retry instruction.
- Legacy reconciliation intentionally requires a human-verified facility and reason; it does not infer from the current facility selector.
- No production database flow was exercised in this frontend-owned task. Backend command-contract and transactional behavior are covered by the preceding CP2 backend tasks and their gates.
