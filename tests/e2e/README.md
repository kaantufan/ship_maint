# Neryth E2E Tests (Playwright)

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
- `E2E_ADMIN_EMAIL` / `E2E_ADMIN_PASSWORD` — test admin
- `E2E_TECH_EMAIL` / `E2E_TECH_PASSWORD` — test technician

## Coverage
1. `01-login.spec.ts` — auth flows, protected redirect
2. `02-work-order.spec.ts` — WO list/navigation
3. `03-sla.spec.ts` — A-07 SLA page rendering
4. `04-checklists.spec.ts` — A-08 Checklist page rendering
5. `05-tenant-isolation.spec.ts` — A-05 X-Facility-ID header

## Adding new tests
Follow `01-login.spec.ts` pattern. Use `loggedInAdmin` fixture for
pre-authenticated pages. Keep tests serial — tenant state is shared.
