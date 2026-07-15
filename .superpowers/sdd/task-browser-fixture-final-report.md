# CP4-F Hostile Browser Fixture Report

Date: 2026-07-15
Worktree: `codex/maintenance-cp2-cp4`
Scope: disposable local PostgreSQL/Redis/frontend/backend only

## Delivered

- Added `backend/scripts/seed-cp4-hostile-fixture.ts`.
- Added `npm run test:fixture:cp4` in `backend/package.json`.
- The fixture is fail-closed:
  - `NODE_ENV=development` is required.
  - `CP4_FIXTURE_CONFIRM=NERYTH_DISPOSABLE_CP4` is required.
  - a 24-character run nonce is required.
  - nonce rotation requires an explicit, separately supplied previous nonce that
    matches the existing owned marker; a new nonce cannot silently delete an old run.
  - only `127.0.0.1:55440/neryth_cp4` or `localhost:55440/neryth_cp4` is accepted.
  - cleanup is allowed only when the tenant ownership marker and nonce match.
  - cleanup is explicit and ordered around the procurement/stock RESTRICT foreign keys.
- The disposable tenant contains four roles, two assigned facilities, facility-scoped
  inventory, a pending material request, a manager notification, a SENT PO with a
  fractional authoritative quantity (`1.500`), explicit STOCK mapping, and enabled/
  disabled SLA facilities.
- Updated the CP4 browser helper to handle the real asynchronous onboarding portal,
  stable `aria-haspopup="listbox"` facility selection, already-selected facilities,
  and principal-scoped storage (without relying on the removed `facility-storage` key).
- Strengthened the Playwright login helper to wait for hydrated controls and assert the
  real `/api/auth/login` response before asserting navigation.

## Evidence

Fixture creation succeeded repeatedly on the disposable stack. The seed script itself
passed backend ESLint. The following isolated browser flows passed against a single
fixture generation:

- manager approval inbox/deep-link flow
- technician material-request creation
- requester self-approval denial
- durable fractional partial receipt with explicit inventory mapping
- capability denial and facility-switch request scoping
- SLA disabled/enabled A/B contract

The focused runs were real browser sessions against `http://localhost:5173` and API
`http://localhost:3001`, backed by PostgreSQL `127.0.0.1:55440/neryth_cp4` and Redis
`127.0.0.1:6379`. No production endpoint or outer `codex/landing-page` worktree was
modified.

### Final frozen-fixture aggregate

After the fixture identity was frozen and all concurrent browser/seed processes were
stopped, the complete serial suite was rerun once against the newly rotated emitted
IDs. The guarded seed used run nonce
`cp4-run-20260715-final-0415-7f9a2c1e` and accepted the previous owned nonce only via
the explicit `CP4_FIXTURE_PREVIOUS_NONCE` rotation input:

```text
NODE_OPTIONS=--no-warnings FORCE_COLOR= \
  npx playwright test tests/e2e/07-cp4-hostile-browser.spec.ts --reporter=line
→ 9 passed, 0 failed, 0 skipped (56.7s)
```

The run covered manager approval notification/deep-linking, technician material
request creation, requester self-approval denial, durable fractional receipt with
idempotency, capability denial and facility switching, SLA disabled/enabled A/B,
offline mutation/Electron bridge isolation, responsive keyboard/semantic checks,
and notification Escape/focus restoration. The four complete-document axe artifacts
(`dashboard-360`, `dashboard-390`, `dashboard-768`, `dashboard-1440`) each contain
`violations: []` and `incomplete: []` (38 passes, 51 inapplicable each).

The responsive run also verified that the onboarding tour is dismissed before the
shell audit, the mobile fixed navigation is opaque, quick-action cards remain readable
at 768px, and the weekly day targets retain 44x44px minimum geometry without page
overflow. The CP4 suite now fails closed on serious axe `incomplete` results and on
non-loopback hostile `E2E_BASE_URL` values.

The Playwright login helper performs one real login per fixture user and reuses only
the resulting httpOnly cookies plus the sanitized persisted principal snapshot in
later fresh contexts. It does not synthesize tokens, mock routes, or intercept API
responses; this avoids turning the suite's intentional login rate limit into a
false failure while retaining the real authentication boundary.

## Previously observed and fixed test-contract issues

The earlier aggregate exposed and fixed the asynchronous onboarding overlay, duplicate
SLA heading locator, login hydration/response guard, and the authenticated Device Reset
copy assertion. The P1 review wave additionally fixed the capability-hydration race
that hid the NotificationBell pending-approvals CTA, the missing 44px WeekAgenda day
targets, the translucent mobile-nav/gradient axe ambiguity, and the hostile suite's
fallback-account/arbitrary-host safety gap. The final frozen-fixture aggregate above
reran all nine flows after those corrections.

## Checkpoint decision

- P0: 0 observed.
- P1: 0 in the bounded CP4-F browser scope; the frozen aggregate and strict axe gate
  are green.
- P2: full focus-trap, field-error association, and offline stock/approval/receipt
  permutations remain broader CP3/CP4 release evidence rather than claims made by
  this nine-flow file. Maintenance system-part visibility remains CP2 scope.

Keep the emitted fixture IDs and the four `output/playwright/cp4/*.axe.json` files
with the release artifacts; do not reseed while a browser aggregate is active.

No production deploy, migration apply, or database recovery action was performed.
