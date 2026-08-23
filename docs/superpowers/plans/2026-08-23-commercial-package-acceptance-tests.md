# Commercial Package Acceptance Tests Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove that every public Neryth offer follows its intended enrollment path and that fixed user, facility, storage, and AI limits are enforced at the exact boundary.

**Architecture:** The immutable public catalog remains the commercial authority. A backend contract test reads that catalog and checks the internal plan mapping without introducing a second pricing source. Evaluation is exercised as the sole self-service plan; Core and Complete are exercised as controlled paid-plan assignments while checkout remains disabled; Fleet is verified as contract-only and must not acquire invented public limits.

**Tech Stack:** Node.js 22.13+, TypeScript 5.9, Vitest 3, Express, Prisma 5.22.

## Global Constraints

- Preserve tenant and facility isolation and keep quota checks fail-closed.
- Keep paid checkout disabled; no test may simulate an unavailable Paddle activation path.
- The evaluation remains 30 days, 2 users, 1 facility, 250 MiB, and 25 AI assists per rolling month.
- Core is 5 operational users per active facility, 2 active facilities, and 1,024 MiB; its backend total-user ceiling is 10.
- Complete is 15 operational users per active facility, 2 active facilities, and 10,240 MiB; its backend total-user ceiling is 30.
- Core and Complete AI are fair-use (`null` backend ceiling), not falsely unlimited marketing claims.
- Fleet/Enterprise stays sales-assisted and contract-limited; tests must reject direct self-service/checkout activation rather than invent numeric public limits.
- Do not touch `god-dashboard/`, protected infrastructure, or production.

---

### Task 1: Freeze the catalog-to-backend package contract

**Files:**
- Create: `backend/src/services/commercialPackageAcceptance.test.ts`
- Modify: `backend/src/services/planDefinitions.ts`
- Modify: `backend/src/services/planService.test.ts`

**Interfaces:**
- Consumes: `COMMERCIAL_OFFERS` from `shared/commercial/catalog.mjs` and `PLAN_DEFINITIONS` from `backend/src/services/planDefinitions.ts`.
- Produces: a table-driven acceptance suite for `evaluation`, `core/basic`, `complete/pro`, and `fleet/enterprise`.

- [ ] **Step 1: Write the failing catalog parity test**

  Dynamically import the canonical MJS catalog, derive total fixed users as `operationalUsersPerActiveFacility * activeFacilities`, and assert backend user/facility/storage/AI limits for Evaluation, Core, and Complete. Assert Fleet is sales-assisted, has contract markers, no checkout URL, and no enabled paid checkout.

- [ ] **Step 2: Run the focused test and capture RED**

  Run: `npm exec --prefix backend vitest -- run src/services/commercialPackageAcceptance.test.ts`

  Expected: FAIL because Core currently exposes five facilities and Complete exposes fifty users/twenty facilities.

- [ ] **Step 3: Align fixed backend plan definitions**

  Set `basic` to 10 total users / 2 facilities / 1,024 MiB and `pro` to 30 total users / 2 facilities / 10,240 MiB. Keep fair-use AI represented by the absent definition and `null` effective limit. Mark Enterprise contract-only in the acceptance test rather than accepting its legacy numeric fallback as a public promise.

- [ ] **Step 4: Update existing exact plan-definition assertions**

  Replace the stale Core and Complete expectations in `planService.test.ts` and add a boundary assertion that company overrides still win for controlled contracts.

- [ ] **Step 5: Run the focused tests to GREEN**

  Run: `npm exec --prefix backend vitest -- run src/services/commercialPackageAcceptance.test.ts src/services/planService.test.ts`

  Expected: all tests pass.

### Task 2: Align controlled tenant provisioning with public fixed plans

**Files:**
- Modify: `backend/src/routes/admin.ts`
- Modify: `backend/src/routes/admin.test.ts`
- Modify: `backend/src/services/planDefinitions.ts`

**Interfaces:**
- Consumes: `getDefaultCompanyLimits(planCode)` from `planDefinitions.ts`.
- Produces: exact Company `maxUsers` and `maxFacilities` defaults for new Core and Complete tenants.

- [ ] **Step 1: Add failing provisioning assertions**

  Exercise POST `/tenants` once for `basic` and once for `pro`; inspect `tx.company.create` and assert Core receives `{maxUsers: 10, maxFacilities: 2}` and Complete receives `{maxUsers: 30, maxFacilities: 2}`.

- [ ] **Step 2: Run the admin route tests and capture RED**

  Run: `npm exec --prefix backend vitest -- run src/routes/admin.test.ts`

  Expected: FAIL on the stale 5/20 facility defaults and 50-user Complete default.

- [ ] **Step 3: Centralize fixed defaults**

  Add `getDefaultCompanyLimits(planCode)` beside `PLAN_DEFINITIONS` and call it from the admin provisioning transaction. Keep explicit positive `maxUsers`/`maxFacilities` overrides working for manually negotiated Enterprise contracts.

- [ ] **Step 4: Run the admin route tests to GREEN**

  Run: `npm exec --prefix backend vitest -- run src/routes/admin.test.ts`

  Expected: all tests pass and audit assertions remain unchanged.

### Task 3: Prove enrollment and entitlement boundaries for every offer

**Files:**
- Modify: `backend/src/services/commercialPackageAcceptance.test.ts`
- Modify: `backend/src/routes/registration.test.ts`
- Modify: `backend/src/services/subscriptionLifecycleService.test.ts`
- Modify: `backend/src/services/subscriptionUsageService.test.ts`
- Modify: `backend/package.json`
- Modify: `package.json`

**Interfaces:**
- Consumes: registration evaluation creation, verified evaluation activation, `PlanService.getEffectiveLimits`, `assertEntitlement`, and canonical catalog metadata.
- Produces: `npm run test:commercial-packages` as a repeatable release gate.

- [ ] **Step 1: Add enrollment-mode tests**

  Assert a registration request cannot select Core, Complete, or Fleet; the server always creates an Evaluation subscription pending email verification. Reuse the existing activation test to prove verification starts exactly one 30-day trial.

- [ ] **Step 2: Add boundary matrix tests**

  For Evaluation, Core, and Complete, assert user/facility/storage succeeds one unit below the ceiling and fails when the requested amount crosses it. Assert Evaluation rejects the 26th monthly AI assist; Core and Complete return fair-use `null`. For Fleet, assert contact-only/no-checkout and contract-valued public entitlements.

- [ ] **Step 3: Add the focused package gate command**

  Backend script: run the package acceptance, plan, lifecycle, usage, quota, registration, and admin route suites. Root script: delegate to the backend command.

- [ ] **Step 4: Run the package gate**

  Run: `npm run test:commercial-packages`

  Expected: all package enrollment and limit tests pass.

### Task 4: Regression and release-quality verification

**Files:**
- Modify only if a verified regression requires a scoped fix.

**Interfaces:**
- Consumes: final source snapshot from Tasks 1–3.
- Produces: evidence for build, type, lint, tenant-scope, and full backend regression status.

- [ ] **Step 1: Run focused static checks**

  Run backend TypeScript, ESLint on changed TypeScript files, `git diff --check`, raw-SQL scope, and upsert scope checks.

- [ ] **Step 2: Run the full backend suite**

  Run: `npm test --prefix backend`

  Expected: no new failures.

- [ ] **Step 3: Run backend build**

  Run: `npm run build --prefix backend`

  Expected: TypeScript build succeeds.

- [ ] **Step 4: Self-review the exact diff**

  Confirm no paid checkout was enabled, no Enterprise numeric promise was added, and no tenant data query lost its `companyId` binding.

- [ ] **Step 5: Commit and push the verified package-test change**

  Commit only the files in this plan using a conventional commit and push the existing feature branch/PR. Do not deploy without a separate exact-SHA production approval.
