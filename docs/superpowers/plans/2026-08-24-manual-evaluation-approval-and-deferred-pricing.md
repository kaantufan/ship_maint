# Manual Evaluation Approval and Deferred Pricing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace automatic self-service trial activation with an email-verified, platform-admin-approved 30-day evaluation; keep paid subscriptions inoperable and public prices hidden while preserving a reviewed internal pricing proposal.

**Architecture:** Registration creates an inactive tenant, pending owner and pending evaluation in one transaction. Email verification moves the request to `PENDING_ADMIN_APPROVAL` and durably queues an operator email, but does not issue an active session or start the 30-day clock. A step-up-protected platform-admin mutation is the only transition to `TRIALING`; the same audited lifecycle service owns rejection and trial-end changes. Public and in-app commercial surfaces consume a price-redacted catalog and route paid actions to a dedicated unavailable page; exact proposed prices stay in a versioned business report only.

**Tech Stack:** PostgreSQL 16, Prisma 5, Express 4, TypeScript, React 18, TanStack Query, i18next (11 locale parity), Vitest 3, Node test runner, generated static landing pages.

## Global Constraints

- Work only in `/Users/kaantufan/Desktop/neryth-pricing-signup-20260823`; preserve all pre-existing tracked and untracked work and do not reset, clean, stage, commit, push, deploy, or mutate live services.
- Paid checkout and public subscription creation remain fail-closed; `PAID_CHECKOUT_ENABLED` stays exactly `false` and every paid `checkoutUrl` stays exactly `null`.
- Public pricing must display the localized equivalent of `Daha sonra duyurulacaktır` / `To be announced`; no USD proposal amount or extra-user amount may appear in generated `landing_page/**` or frontend bundles.
- The internal proposal is: Starter 1 facility, 1 member + 1 administrator, 250 MiB, 100 AI assists/month, USD 45 monthly or USD 450 annually; Team 2 facilities, 5 members + 1 administrator, 1 GiB, 500 AI assists/month, USD 100 monthly or USD 1,000 annually; Pro 3 facilities, 10 members + 1 administrator, 5 GiB, 1,500 AI assists/month, USD 180 monthly or USD 1,800 annually; Enterprise contract-only; extra users USD 15 monthly or USD 150 annually, with Starter max 2, Team max 4, Pro max 4 extras.
- The 30-day evaluation remains cardless and bounded to 1 facility, 2 total users, 250 MiB, and 25 AI assists, but starts only when a platform administrator approves an email-verified request.
- Verification must not make the company or owner authentication-eligible, must not set trial dates, and must not return an active login state.
- Approval, rejection, and remaining-day changes require `tenant.manage`, admin step-up, append-only admin audit, tenant/company binding, CAS/version checks, and idempotent event dedupe.
- Trial review notifications go only to `support.neryth@gmail.com`; the admin queue remains authoritative if email delivery is delayed or fails.
- Platform admin tenant-user operations are limited to listing, suspending, and reactivating tenant users; they cannot create `SUPER_ADMIN`, change tenant roles, cross tenants, bypass quotas, reactivate unverified users, or remove the final active tenant administrator.
- All user-facing strings use i18n and preserve exact key parity across `en,tr,de,es,fr,ja,ko,pt,ru,zh,ar`.
- All API errors use `{ "error": { "code": "...", "message": "..." } }`; public registration and resend responses remain non-enumerating.
- Schema changes use a new forward-only migration; do not rewrite the V7.6 baseline or the existing self-service lifecycle migration.

---

### Task 1: Redacted commercial catalog, package names, limits, and internal proposal

**Files:**
- Modify: `shared/commercial/catalog.mjs`
- Modify: `shared/commercial/catalog.ts`
- Modify: `shared/commercial/catalog.test.ts`
- Modify: `backend/src/services/planDefinitions.ts`
- Modify: `backend/src/services/planService.test.ts`
- Modify: `backend/src/services/commercialPackageAcceptance.test.ts`
- Modify: `frontend/src/config/subscriptionOffers.ts`
- Modify: `scripts/landing/v61-source/pages/pricing.html`
- Modify: `scripts/landing/build.mjs`
- Modify: `scripts/landing/build.test.mjs`
- Modify: `tests/landing/public-site.spec.ts`
- Create: `docs/business/2026-08-24-deferred-subscription-pricing-feasibility.md`

**Interfaces:**
- Produces: commercial offer IDs `evaluation | starter | team | pro | enterprise`; internal plan codes `evaluation | basic | team | pro | enterprise`; `price: null`, `pricingAvailability: 'announced_later'`, fixed entitlement values, and `paidCheckoutEnabled: false` for every paid offer.
- Produces: backend `PLAN_DEFINITIONS.team` without changing legacy `basic`, `pro`, or `enterprise` behavior outside their newly approved public mapping.

- [ ] **Step 1: Write failing catalog and landing tests**

```ts
assert.deepEqual(COMMERCIAL_OFFERS.map(({ id }) => id), [
  'evaluation', 'starter', 'team', 'pro', 'enterprise',
]);
assert.ok(COMMERCIAL_OFFERS.slice(1).every((offer) =>
  offer.price === null
  && offer.pricingAvailability === 'announced_later'
  && offer.paidCheckoutEnabled === false
  && offer.checkoutUrl === null));
```

Assert the generated Turkish/English pricing pages contain `Daha sonra duyurulacaktır` / `To be announced`, contain no `$45`, `$100`, `$180`, `$15`, `USD 45`, `USD 100`, `USD 180`, or previous EUR amounts, and explain that paid subscriptions are not active.

- [ ] **Step 2: Run the focused tests and capture RED**

Run:
```bash
node --test shared/commercial/catalog.test.ts
npx vitest run src/services/planService.test.ts src/services/commercialPackageAcceptance.test.ts
npm run test:landing:unit
```

Expected: failures on old `core/complete/fleet`, visible EUR prices, old limits, and automatic email-only evaluation copy.

- [ ] **Step 3: Implement the catalog and limit mapping**

The runtime catalog must expose only public data. Store no proposed USD amount in `catalog.mjs`:

```js
{
  id: 'starter', publicName: 'Starter', internalPlanCode: 'basic',
  pricingAvailability: 'announced_later', price: null,
  entitlements: { operationalUsers: 2, activeFacilities: 1, protectedStorageMiB: 250, aiAssistsPerRollingMonth: 100 },
  extraUsers: { maximum: 2, publicPrice: null },
  paidCheckoutEnabled: false, checkoutUrl: null,
}
```

Repeat with Team `6/2/1024/500/max4`, Pro `11/3/5120/1500/max4`, and contract-only Enterprise. State that all paid tiers include the same product modules and differ by limits, onboarding, and contracted support—not fabricated feature withholding.

- [ ] **Step 4: Write the internal feasibility report**

Record the exact USD proposal from Global Constraints, ten-month annual pricing, Paddle/payment/FX/tax caveats, infrastructure sensitivity, storage growth, extra-user caps, enterprise anti-arbitrage positioning, and an explicit status of `INTERNAL_PROPOSAL_ONLY — NOT PUBLIC — PAID CHECKOUT DISABLED`.

- [ ] **Step 5: Rebuild and verify the landing**

Run:
```bash
npm run build:landing
npm run test:landing:unit
npm run test:landing -- tests/landing/public-site.spec.ts
npm run check:landing-release
```

Expected: all PASS; generated output contains no proposal price tokens.

---

### Task 2: Approval-state schema and transactional lifecycle

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/20260824160000_manual_evaluation_approval/migration.sql`
- Modify: `backend/src/services/subscriptionLifecycleService.ts`
- Modify: `backend/src/services/subscriptionLifecycleService.test.ts`
- Modify: `backend/src/services/tenantAccessInvitationDelivery.ts`
- Modify: `backend/src/services/tenantAccessInvitationDelivery.test.ts`
- Modify: `backend/src/routes/auth.ts`
- Modify: `backend/src/routes/auth.test.ts`

**Interfaces:**
- Produces: `markEvaluationEmailVerified(tx, { companyId, ownerUserId, now, eventDedupeKey }) -> { transitioned, subscription, enrollment }`.
- Produces: `approveEvaluationRequest(tx, { enrollmentId, adminId, now, trialDays: 30 })`, `rejectEvaluationRequest(...)`, and `setEvaluationRemainingDays(...)`.
- Produces statuses `SelfServiceEnrollmentStatus.PENDING_ADMIN_APPROVAL | APPROVED | REJECTED` and `SubscriptionStatus.PENDING_ADMIN_APPROVAL`.

- [ ] **Step 1: Write lifecycle RED tests**

Cover exact behavior:

```ts
const verified = await markEvaluationEmailVerified(tx, input);
expect(verified.subscription.status).toBe('PENDING_ADMIN_APPROVAL');
expect(companyUpdate).not.toHaveProperty('trialEndsAt');
expect(userUpdate).not.toHaveProperty('status', 'APPROVED');

const approved = await approveEvaluationRequest(tx, {
  enrollmentId: 'enrollment-1', adminId: 'platform-admin-1', now, trialDays: 30,
});
expect(approved.subscription.trialEndsAt).toEqual(new Date(now.getTime() + 30 * DAY_MS));
```

Also assert replay is idempotent, foreign company/enrollment mismatch fails, unverified/rejected/expired requests fail, two concurrent approvals yield one activation, and remaining-day changes update Company and Subscription mirrors together.

- [ ] **Step 2: Run RED**

Run:
```bash
npx vitest run src/services/subscriptionLifecycleService.test.ts src/services/tenantAccessInvitationDelivery.test.ts src/routes/auth.test.ts
```

- [ ] **Step 3: Add the forward-only migration**

Use additive enum values and safe data conversion:

```sql
ALTER TYPE "SubscriptionStatus" ADD VALUE IF NOT EXISTS 'PENDING_ADMIN_APPROVAL';
ALTER TYPE "SelfServiceEnrollmentStatus" ADD VALUE IF NOT EXISTS 'PENDING_ADMIN_APPROVAL';
ALTER TYPE "SelfServiceEnrollmentStatus" ADD VALUE IF NOT EXISTS 'APPROVED';
ALTER TYPE "SelfServiceEnrollmentStatus" ADD VALUE IF NOT EXISTS 'REJECTED';
ALTER TYPE "SubscriptionEventType" ADD VALUE IF NOT EXISTS 'EMAIL_VERIFIED';
ALTER TYPE "SubscriptionEventType" ADD VALUE IF NOT EXISTS 'APPROVAL_REQUESTED';
ALTER TYPE "SubscriptionEventType" ADD VALUE IF NOT EXISTS 'APPROVED';
ALTER TYPE "SubscriptionEventType" ADD VALUE IF NOT EXISTS 'REJECTED';
ALTER TYPE "SubscriptionEventType" ADD VALUE IF NOT EXISTS 'TRIAL_END_CHANGED';
```

Add nullable review timestamps, reviewer ID, decision reason, and approved duration. Preserve already-active legacy trials; convert legacy enrollment `VERIFIED` rows to `APPROVED` in a transaction before the application relies on the new state.

- [ ] **Step 4: Replace verification activation with approval request transition**

The verification transaction must set `emailVerified=true`, keep the owner `PENDING`, move enrollment/subscription to `PENDING_ADMIN_APPROVAL`, set `verifiedAt` and `reviewRequestedAt`, append `EMAIL_VERIFIED` and `APPROVAL_REQUESTED`, and leave `Company.status='pending'`, all trial dates null, and login ineligible.

- [ ] **Step 5: Implement admin-owned transitions**

Lock Company, enrollment, subscription, and owner; validate tenant binding and exact status; use subscription version CAS. Approval sets owner `APPROVED`, Company `trial/isActive=true`, and Subscription `TRIALING` with a clock beginning at approval. Rejection sets owner `REJECTED/isActive=false`, Company `rejected/isActive=false`, Subscription `CANCELED`, and enrollment `REJECTED`. Remaining-day changes accept integer `1..365` and compute a new end from the mutation time.

- [ ] **Step 6: Update the verification response contract**

For self-registration return:

```json
{
  "success": true,
  "active": false,
  "status": "PENDING_ADMIN_APPROVAL",
  "message": "Email verified. Your 30-day evaluation request is awaiting administrator approval."
}
```

Do not return setup tokens or active sessions for this path. Keep invitation flows unchanged.

- [ ] **Step 7: Run GREEN and Prisma validation**

Run:
```bash
npx prisma validate
npx vitest run src/services/subscriptionLifecycleService.test.ts src/services/tenantAccessInvitationDelivery.test.ts src/routes/auth.test.ts
```

---

### Task 3: Durable review email and audited admin API

**Files:**
- Modify: `backend/src/templates/emailTemplates.ts`
- Modify: `backend/src/templates/emailTemplates.security.test.ts`
- Modify: `backend/src/services/notificationOutboxService.ts`
- Modify: `backend/src/services/notificationOutboxService.test.ts`
- Modify: `backend/src/services/subscriptionLifecycleService.ts`
- Modify: `backend/src/routes/admin.ts`
- Modify: `backend/src/routes/admin.test.ts`
- Create: `backend/src/services/adminTenantUserService.ts`
- Create: `backend/src/services/adminTenantUserService.test.ts`

**Interfaces:**
- Produces exact outbox event `EVALUATION_REVIEW_REQUEST`, exact recipient `support.neryth@gmail.com`, and a safe absolute admin URL.
- Produces endpoints `POST /admin/registrations/:id/approve`, `POST /admin/registrations/:id/reject`, `PATCH /admin/registrations/:id/remaining-days`, `GET /admin/tenants/:id/users`, and `PATCH /admin/tenants/:id/users/:userId/access`.

- [ ] **Step 1: Write API/outbox/user-management RED tests**

Assert email is queued only after verification, recipient is exact, duplicate verification does not enqueue twice, and SMTP failure cannot remove the admin request. Assert mutations require `tenant.manage` plus step-up and write audit records. Assert tenant user actions remain company-scoped, reject `SUPER_ADMIN`, reject unverified reactivation, enforce quota, revoke sessions on suspend, and preserve the final active tenant admin.

- [ ] **Step 2: Add the exact review template and outbox policy**

Add `EVALUATION_REVIEW_REQUEST` to `EmailTemplateId`. The email contains company name, workspace code, owner name/email, verification time, and admin review link; it contains no password, bearer token, email HMAC, IP, request fingerprint, or consent secret. The outbox processor recognizes only this exact event/recipient pair and reuses the hardened submission arm/quarantine/retry flow.

- [ ] **Step 3: Implement admin routes**

All mutations use:

```ts
requireAuditedAdminPermission('tenant.manage', 'EVALUATION_APPROVE')
requireAuditedAdminStepUp('EVALUATION_APPROVE')
```

Validate UUID params, exact body keys, reason length `3..500`, `trialDays === 30` on approval, and `daysRemaining` integer `1..365` on adjustment. Return structured error codes such as `EVALUATION_NOT_READY`, `EVALUATION_STATE_CONFLICT`, and `LAST_ACTIVE_ADMIN_REQUIRED`.

- [ ] **Step 4: Implement bounded tenant-user administration**

List with server-side pagination/search. Suspend/reactivate using a company-row lock followed by target-row lock. Reactivation calls `lockAndCheckTenantQuota`; suspension clears pending security tokens and revokes refresh/device sessions. No endpoint changes roles, creates users, resets passwords, or deletes records.

- [ ] **Step 5: Run GREEN**

Run:
```bash
npx vitest run src/templates/emailTemplates.security.test.ts src/services/notificationOutboxService.test.ts src/services/adminTenantUserService.test.ts src/routes/admin.test.ts
```

---

### Task 4: Admin review queue, trial controls, and tenant user controls

**Files:**
- Modify: `frontend/src/services/adminApi.ts`
- Modify: `frontend/src/pages/admin/AdminRegistrations.tsx`
- Modify: `frontend/src/pages/admin/AdminRegistrations.test.tsx`
- Modify: `frontend/src/pages/admin/TenantDetail.tsx`
- Modify: `frontend/src/pages/admin/AdminPages.test.tsx`
- Modify: `frontend/src/i18n/locales/{en,tr,de,es,fr,ja,ko,pt,ru,zh,ar}.json`

**Interfaces:**
- Consumes: Task 3 admin endpoints and `PENDING_ADMIN_APPROVAL | APPROVED | REJECTED` DTOs.
- Produces: responsive queue cards/table, approve/reject confirmation dialogs, remaining-days editor, and tenant-user list with suspend/reactivate controls.

- [ ] **Step 1: Write UI RED tests**

Assert pending requests show verified email, company, requested timestamp, and approve/reject actions. Approval always posts `trialDays:30`; remaining-days input is only shown for active evaluations. Assert tenant detail displays all paged tenant users and protects the last active administrator action.

- [ ] **Step 2: Run RED**

Run:
```bash
npx vitest run src/pages/admin/AdminRegistrations.test.tsx src/pages/admin/AdminPages.test.tsx
```

- [ ] **Step 3: Implement accessible admin controls**

Use existing `AdminDialog`, `Button`, TanStack Query invalidation, localized status labels, disabled/loading states, focus-safe dialogs, and human-readable errors. Never render enum names directly.

- [ ] **Step 4: Add translations and run GREEN**

Run:
```bash
npx vitest run src/pages/admin/AdminRegistrations.test.tsx src/pages/admin/AdminPages.test.tsx
node ../scripts/check-i18n-parity.js --strict
```

---

### Task 5: Pending-approval and paid-subscription-unavailable customer UX

**Files:**
- Modify: `frontend/src/services/api/auth.ts`
- Modify: `frontend/src/services/api/auth.test.ts`
- Modify: `frontend/src/pages/VerifyEmailResult.tsx`
- Modify: `frontend/src/pages/VerifyEmailResult.test.tsx`
- Modify: `frontend/src/pages/Subscription.tsx`
- Modify: `frontend/src/pages/Subscription.test.tsx`
- Modify: `frontend/src/pages/SubscriptionManage.tsx`
- Modify: `frontend/src/pages/SubscriptionManage.test.tsx`
- Modify: `frontend/src/config/routeLabelRegistry.ts`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/i18n/locales/{en,tr,de,es,fr,ja,ko,pt,ru,zh,ar}.json`

**Interfaces:**
- Consumes: verification `{ active:false, status:'PENDING_ADMIN_APPROVAL' }`.
- Produces: `/settings/subscription/unavailable` page and redirects paid upgrade/cancel entry points to it.

- [ ] **Step 1: Write RED tests**

Assert successful email verification renders `E-postanız doğrulandı. 30 günlük deneme başvurunuz yönetici onayı bekliyor.` and provides no login-success claim. Assert upgrade/cancel actions navigate to `/settings/subscription/unavailable`, where the page states that paid subscriptions are inactive and will be activated as soon as possible, with no price or checkout link.

- [ ] **Step 2: Run RED**

Run:
```bash
npx vitest run src/services/api/auth.test.ts src/pages/VerifyEmailResult.test.tsx src/pages/Subscription.test.tsx src/pages/SubscriptionManage.test.tsx
```

- [ ] **Step 3: Implement the state and route**

Add a dedicated `pending-approval` state to `VerifyEmailResult`. Convert `SubscriptionManage` into the inactive paid-subscription notice or create a focused `SubscriptionUnavailable` component and redirect the manage route. Keep active evaluation usage visible on the main Subscription page.

- [ ] **Step 4: Run GREEN and route parity**

Run:
```bash
npx vitest run src/services/api/auth.test.ts src/pages/VerifyEmailResult.test.tsx src/pages/Subscription.test.tsx src/pages/SubscriptionManage.test.tsx src/config/capabilityAppRoutes.test.tsx
node ../scripts/check-i18n-parity.js --strict
```

---

### Task 6: End-to-end approval gate and release evidence

**Files:**
- Create: `backend/src/__tests__/integration/manualEvaluationApproval.postgres.test.ts`
- Modify: `backend/src/__tests__/integration/auth-email-lifecycle.postgres.test.ts`
- Modify: `docs/runbooks/paddle-production-readiness.md`
- Modify: `docs/business/2026-08-24-deferred-subscription-pricing-feasibility.md`

**Interfaces:**
- Consumes all prior tasks.
- Produces release evidence that paid checkout is disabled and only an audited platform-admin approval can create a usable 30-day evaluation.

- [ ] **Step 1: Write the PostgreSQL integration test**

Create a pending registration, confirm that login fails before and after email verification, confirm the review email outbox row exists, approve as a platform admin, confirm exactly one `TRIALING` subscription and matching Company dates, confirm login succeeds, then exercise trial-day change and tenant-user suspend/reactivate. Include concurrent duplicate approval and cross-tenant hostile cases.

- [ ] **Step 2: Run database and focused gates**

Run:
```bash
npx prisma validate
npx vitest run src/__tests__/integration/manualEvaluationApproval.postgres.test.ts src/__tests__/integration/auth-email-lifecycle.postgres.test.ts
npx tsc --noEmit
```

- [ ] **Step 3: Run frontend, landing, and repo gates**

Run:
```bash
npm --prefix frontend test -- --run
npm --prefix frontend run build
npm run test:landing:unit
npm run test:landing
npm run check:landing-release
node scripts/check-i18n-parity.js --strict
npm run check:i18n-leak
npm run check:raw-sql
npm run check:upsert
git diff --check
```

- [ ] **Step 4: Self-review**

Verify no public bundle or generated landing file contains proposal USD amounts; no email-verification path sets a trial date; every admin mutation is step-up/audited; all tenant-user queries carry company binding; and the existing dirty worktree files outside this feature remain untouched.

## Self-Review Result

- Spec coverage: public pricing redaction, versioned internal proposal, manual approval, exact support email, admin queue, 30-day activation, remaining-day changes, tenant-user management, inactive paid-subscription route, security controls, migration, and tests are each assigned to a task.
- Placeholder scan: no placeholder tokens, deferred implementation, or unspecified error-handling step remains.
- Type consistency: statuses, route names, request keys, trial-day bounds, offer IDs, plan codes, and support recipient are identical across tasks.
- Execution decision: the user already requested implementation; use subagent-driven development without another approval pause. Do not commit because the candidate worktree contains preserved user-owned changes.
