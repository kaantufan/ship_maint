# Task 12.2 — Inventory uncertain-command hardening report

Date: 2026-07-14
Scope: CP2 Task 12.2 re-review 2
Branch: `codex/maintenance-inventory-procurement-audit-plan`

## Outcome

The re-review reported P0=0, P1=2, and P2=7. Every P1/P2 finding was reproduced or converted into an executable contract, implemented, and re-verified. Inventory adjustments and legacy facility mappings now survive a hard reload with the exact original payload, optimistic version, UUID idempotency key, and principal scope. Structured backend failures are normalized across both the real Axios interceptor shape and the pre-interceptor shape.

No backend, database, dependency, infrastructure, Prisma baseline, tenant resolver, test-infrastructure, or `god-dashboard/` file changed.

## Findings closed

- Normalize real post-interceptor `errorCode + string error` failures and pre-interceptor structured failures. HTTP 408/425/429, all 5xx responses, no response, and `success: false` transport outcomes cannot become false success.
- Persist unresolved `REMOVE`, `COUNT_CORRECTION`, and legacy-mapping commands in versioned principal-scoped `sessionStorage`. Corrupt, foreign-principal, duplicate, or schema-invalid envelopes are rejected safely.
- Rehydrate the exact original payload, `expectedVersion`, and UUID after a hard reload. A newer recovery fetch is used only for display/current-state context and never silently converts the retry into a new command.
- Rotate the UUID on payload changes; clear it only on success, definitive application rejection, or authenticated session boundary.
- Invalidate only mutable inventory query roots after mutation. Capabilities and legacy reconciliation are not accidentally refreshed; legacy is invalidated explicitly only after mapping.
- Normalize stale facility filters against fresh membership, close facility-bound drafts on live revocation, and reject whitespace-only mapping reasons.
- Lock synchronous delete submissions, expose pending state, and prevent Escape/backdrop/cancel closure while the delete request is in flight.
- Enforce modal autofocus/trapping over enabled visible controls only, including Shift+Tab, one-control dialogs, inert/hidden descendants, and exact trigger restoration.
- Send strict mutation bodies with no `undefined` fields and treat server-side `{ success: false }` as failure.
- Move the one-time PWA offline-ready toast to the mobile safe area, give its localized close action a 44×44 minimum target, and auto-dismiss it after eight seconds.

## Files changed

- `frontend/src/pages/Inventory.tsx` and `Inventory.test.tsx`: hard-reload command recovery, exact command retries, facility revocation, mutation invalidation, delete locking, strict payloads, and 62 page tests.
- `frontend/src/services/inventoryCommandRegistry.ts` and test: versioned, validated, principal-scoped unresolved-command persistence.
- `frontend/src/services/inventoryFailure.ts` and test: transport/application failure normalization and 15 exact-shape tests.
- `frontend/src/services/queryKeys.ts` and test: explicit mutable inventory roots.
- `frontend/src/components/Modal.tsx` and test: visible/enabled focus contract and trigger restoration.
- `frontend/src/components/UpdatePrompt.tsx` and test: mobile safe-area placement, 44px close target, and timed dismissal.

## TDD evidence

- Re-review RED: 5 focused files, 100 tests; 24 failed and 76 passed.
- Re-review GREEN before final browser finding: 9 focused files, 123/123 passed.
- Final toast regression test: 1/1 passed after moving the toast from `bottom-36` to `bottom-48`.
- Final full frontend suite after the last code change: 68 files, 672/672 passed.

## Production-bundle browser validation

Playwright CLI exercised the final production Vite bundle at `http://127.0.0.1:4173/inventory` with deterministic authenticated API routes.

| State | Verified result |
|---|---|
| 360×800 normal | No horizontal overflow; 44px stock actions remain reachable. |
| 360×800 offline-ready toast | Toast and stock action do not overlap; close target is at least 44×44; adjustment modal opens while toast is visible; toast auto-dismisses. |
| 360×800 adjustment modal | Labelled dialog, enabled autofocus target, keyboard close, and 44px actions. |
| 390×844 normal | No horizontal overflow; card actions remain visible. |
| 1440×900 normal | Desktop table, facility context, and mutation controls render cleanly. |
| 1440×900 legacy reconciliation | Quarantined legacy item and facility-assignment affordance render cleanly. |
| Capability 503 | Two expected failed-resource console errors; all mutation controls fail closed. |
| Facility 503 | Two expected failed-resource console errors; explicit retry/blocker state renders. |
| Fault restoration | Capability/facility errors disappear, normal actions return, console errors/warnings are 0/0. |

Tracked semantic evidence is under `.superpowers/sdd/evidence/task-12-2/`. Visually inspected screenshots are under the gitignored `output/playwright/task-12-2-r2/`. The compositor produced black repaint artifacts in two preliminary screenshots; both captures were discarded and re-taken with settled/animation-disabled rendering before this report.

## Final quality gates

- Focused Vitest: 9 files, 123/123 passed.
- Full frontend Vitest: 68 files, 672/672 passed.
- Frontend ESLint with `--max-warnings=0`: passed, 0 warnings.
- Frontend `tsc --noEmit`: passed.
- Frontend production build: passed; 7,189 modules transformed.
- Strict i18n parity: 11 locales at 2,317 keys; missing 0, extra 0, empty 0.
- i18n sector-leak check: passed.
- Final production browser matrix: passed, including injected-fault restore at 0 errors / 0 warnings.
- `git diff --check`: passed.

## Risk and boundaries

- Uncertain commands intentionally remain pending until a success, a definitive application rejection, or a session boundary. This prevents duplicate stock effects at the cost of requiring an explicit same-command retry.
- Principal scope is stable across hard reloads (`companyId:userId`) and is cleared by the existing authenticated session-boundary reset. A different principal cannot consume another principal's unresolved command.
- Browser 503 injection deliberately produces failed-resource console errors while the fault is active; the post-restore clean console is the release condition.
- No live database or production deployment operation was executed in this frontend-owned task.
