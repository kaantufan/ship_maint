# Neryth E2E Tests (Playwright)

The repository already uses the root `@playwright/test` runner (`playwright.config.ts`),
so CP4-F keeps that runner and uses the CLI-first workflow from the Playwright skill.
The accessibility gate uses `@axe-core/playwright@4.12.1` and intentionally does not
configure `exclude`, `include`, or `disableRules`.

## Setup
```bash
cd tests/e2e
npm install -D @playwright/test
npx playwright install chromium
```

## Run
```bash
# Local — against `npm run dev` stack
npx playwright test

# Against prod-like docker compose
E2E_BASE_URL=http://localhost:80 npx playwright test

# Headed (watch it run)
npx playwright test --headed

# Single test
npx playwright test 01-login
```

## Environment
- `E2E_BASE_URL` — frontend URL (default: http://localhost:5173)
- `E2E_ORGANIZATION` — disposable tenant subdomain required when the base URL uses the shared application host
- `E2E_ADMIN_EMAIL` / `E2E_ADMIN_PASSWORD` — test admin
- `E2E_TECH_EMAIL` / `E2E_TECH_PASSWORD` — test technician

### CP4-F hostile-browser rehearsal

The CP4-F suite is opt-in so an ordinary test run cannot mutate a shared database or
pretend that an unavailable local stack is healthy. It must run against a disposable
local backend/frontend with real credentials and fixture ids:

```bash
E2E_ENABLE_CP4_HOSTILE=1 \
E2E_MANAGER_EMAIL=manager@example.test \
E2E_MANAGER_PASSWORD='local-only-password' \
E2E_CP4_EXPECT_PENDING_APPROVALS=1 \
E2E_CP4_MATERIAL_CREATE=1 \
E2E_CP4_REQUEST_ID=<request-owned-by-requester> \
E2E_REQUESTER_EMAIL=requester@example.test \
E2E_REQUESTER_PASSWORD='local-only-password' \
E2E_CP4_PURCHASE_ORDER_ID=<sent-po> \
E2E_CP4_DENIED_EMAIL=requester@example.test \
E2E_CP4_DENIED_PASSWORD='local-only-password' \
E2E_CP4_SECOND_FACILITY_ID=<second-assigned-facility> \
E2E_CP4_SLA_DISABLED_ID=<sla-disabled-facility> \
E2E_CP4_SLA_ENABLED_ID=<sla-enabled-facility> \
npx playwright test tests/e2e/07-cp4-hostile-browser.spec.ts
```

Only variables actually needed by a test are required. Missing variables skip that
flow with an explicit reason; no fallback account, token, API mock, or storage-state
file is accepted. `E2E_CP4_MATERIAL_CREATE=1` and the partial-receipt flow perform
real mutations, so their fixtures must be disposable and isolated from production.

The suite writes screenshots and complete axe JSON under `output/playwright/cp4/`.
It exercises approval notification/deep-links, self-approval denial, explicit
receipt-to-inventory mapping, capability direct URLs and facility switching, SLA
disabled/enabled A/B behavior, offline mutation rejection, injected Electron bridge
fail-closed behavior, keyboard focus/Escape, semantic links, 44px target dimensions,
reduced motion, and 360/390/768/1440 responsive widths.

## Coverage
1. `01-login.spec.ts` — auth flows, protected redirect
2. `02-work-order.spec.ts` — WO list/navigation
3. `03-sla.spec.ts` — A-07 SLA page rendering
4. `04-checklists.spec.ts` — A-08 Checklist page rendering
5. `05-tenant-isolation.spec.ts` — A-05 X-Facility-ID header
6. `06-quick-action-deep-links.spec.ts` — create modal query/history behavior
7. `07-cp4-hostile-browser.spec.ts` — opt-in CP4-F workflow, accessibility and hostile browser gate

## Adding new tests
Follow `01-login.spec.ts` pattern. Use `loggedInAdmin` fixture for
pre-authenticated pages. Keep tests serial — tenant state is shared.
