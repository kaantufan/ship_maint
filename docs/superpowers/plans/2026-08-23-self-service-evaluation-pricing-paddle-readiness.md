# Self-Service Evaluation, Pricing, and Paddle Readiness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let maritime customers create and activate their own Neryth workspace through verified email, enforce and track the full subscription lifecycle and usage in PostgreSQL, publish evidence-bounded pricing and legal pages, and deploy the free-evaluation path while keeping paid Paddle checkout fail-closed until finance and provider gates are complete.

**Architecture:** Extend the existing pending-company/pending-admin invitation flow instead of creating a second authentication system. Registration creates a tenant-scoped subscription in `PENDING_EMAIL_VERIFICATION`; the existing one-time email-verification transaction activates the company, admin, and 30-day `TRIALING` subscription together. Public verification resends persist only email/workspace HMAC digests and perform all target lookup, eligibility, cooldown, and invitation work in a leased asynchronous command worker, keeping HTTP latency independent of account existence. A canonical subscription service owns lifecycle transitions, append-only events, current entitlements, quota checks, daily usage snapshots, and expiry reconciliation. Public pricing and bilingual legal routes are generated from reviewed source data. Paddle remains a future Merchant-of-Record adapter behind an explicit readiness gate; no paid product or checkout is enabled by this change.

**Tech Stack:** Node 22.13, TypeScript 5.9, Express 4, Prisma 5/PostgreSQL 16, pg-boss, Redis-backed rate limiting, existing invitation outbox/SendGrid delivery, Cloudflare Turnstile, React 18/Vite 7, i18next (11 locales), static ESM landing generator, Vitest, Node test runner, Playwright, Docker Compose, exact-SHA deployment.

## Global Constraints

- Work only in `/Users/kaantufan/Desktop/neryth-pricing-signup-20260823` on `codex/pricing-signup-paddle-20260823`, based on `aa32e12895ff81f00903be57d000a0b775c7ddc9`.
- Do not modify, stage, clean, reset, or deploy the user's dirty `/Users/kaantufan/Desktop/neryth` checkout.
- Do not edit the squashed Prisma baseline. Add one forward-only migration and rehearse it against disposable PostgreSQL 16 with pgvector.
- Do not edit `backend/src/middleware/tenantResolver.ts`, protected Compose files, Dockerfiles, Caddy, test infrastructure, or `god-dashboard/` unless a later independent review proves no safer boundary exists and the owner separately approves that protected file.
- Preserve tenant/facility isolation and deny-by-default RBAC. Subscription reads and writes must always bind the authenticated `companyId`; only platform administration may aggregate across tenants.
- The public free offer is a **30-day, no-card evaluation**, not a permanent free/lifetime plan. Default entitlements: 2 users, 1 facility/vessel, 250 MiB protected storage, 25 AI assists per rolling month.
- Existing paid tenants remain compatible: internal `basic`, `pro`, and `enterprise` codes continue to work and map publicly to Core, Complete, and Fleet. No destructive plan-code rewrite occurs in this release.
- Public price hypotheses: Core EUR 149/vessel/month annualized or EUR 179 monthly; Complete EUR 249 annualized or EUR 299 monthly; Fleet is sales-assisted. Taxes may apply. No Paddle checkout link is emitted until real product/price IDs, Turkish tax treatment, payout currency, and refunds are approved.
- Registration must be server-authoritative, Turnstile-protected in production, rate-limited, non-enumerating for email identity, idempotent across retries, and restricted to one evaluation per canonical email hash.
- Registration must reject reserved/system workspace names and persist the exact Terms/Privacy versions and consent timestamp accepted by the owner; marketing consent is separate and optional.
- A company and its first ADMIN remain non-login-capable until the one-time email link is verified. Activation, subscription transition, and audit event commit in one database transaction.
- Store no raw client IP in registration/subscription tables. Any abuse-control network identifier is a rotating, server-secret HMAC digest with bounded retention.
- Never claim payment, tax, class approval, offline capability, backup recovery, or email inbox placement without direct evidence.
- Deployment requires a clean immutable commit, independent security diff review with zero unresolved P0/P1/P2, all repository gates, a successful pre-deploy backup, exact-SHA deployment, and public post-deploy verification.

---

### Task 1: Freeze the commercial decision and finance ledger

**Files:**
- Create: `docs/business/2026-08-23-maritime-pricing-paddle-tax-model.md`
- Create: `shared/commercial/catalog.ts`
- Create: `shared/commercial/catalog.test.ts`
- Modify: `docs/v8/V8_BOARD_AND_FINANCE_GOVERNANCE.md`

**Interfaces:**
- `COMMERCIAL_OFFERS`: immutable evaluation/core/complete/fleet catalog.
- `internalPlanCode`: `evaluation | basic | pro | enterprise` compatibility mapping.
- `paidCheckoutEnabled`: fixed `false` until a later ratified release.

- [ ] **Step 1: Write RED catalog tests**

Test exact offer order, EUR monthly/annualized prices, evaluation duration and quotas, unique internal mappings, no unlimited/free-forever offer, no paid checkout URL, and bounded public claims.

```bash
node --test shared/commercial/catalog.test.ts
```

Expected: FAIL because the canonical catalog does not exist.

- [ ] **Step 2: Write the evidence-backed business memo**

Include official-source competitor tables, normalized five-user and per-vessel bands, Paddle `5% + USD 0.50`, optional `3%` FX exposure, refund/chargeback/payout risks, 2026 Türkiye tax scenarios, B2 retention cost exposure, contribution-margin formulas, and decision gates. Mark all prices as willingness-to-pay hypotheses and the paid decision as `FINANCE_INPUT_INCOMPLETE`.

- [ ] **Step 3: Implement and test the canonical catalog**

```bash
node --test shared/commercial/catalog.test.ts
```

Expected: PASS; no consumer invents plan names, limits, or prices independently.

- [ ] **Step 4: Record the owner decision without weakening board controls**

Add a dated ratification entry for the bounded evaluation and public price test. Preserve the prohibition on permanent free/lifetime plans and require separate finance ratification for paid checkout.

### Task 2: Add the subscription lifecycle and self-service enrollment schema

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/<timestamp>_self_service_subscription_lifecycle/migration.sql`
- Create: `backend/src/services/subscriptionLifecycleService.test.ts`
- Modify: `backend/src/__tests__/helpers/factories.ts`

**Interfaces:**
- `Subscription`: one canonical row per company.
- `SubscriptionEvent`: append-only lifecycle ledger scoped by `companyId`.
- `SubscriptionUsageSnapshot`: one daily entitlement/usage snapshot per company.
- `SelfServiceEnrollment`: one evaluation claim per canonical email HMAC with expiry and terminal status.
- `SelfServiceVerificationCommand`: short-lived target-independent resend command containing only keyed email/workspace digests, lease/retry state, and bounded retention.

- [ ] **Step 1: Write RED schema/service contract tests**

Lock exact lifecycle states: `PENDING_EMAIL_VERIFICATION`, `TRIALING`, `ACTIVE`, `PAST_DUE`, `SUSPENDED`, `CANCELED`, `EXPIRED`. Lock provider/source values, company relations, tenant indexes, event actor fields, daily snapshot uniqueness, and enrollment-email hash uniqueness.

- [ ] **Step 2: Add the forward-only Prisma model and SQL migration**

The migration must backfill existing companies idempotently from `Company.plan/status/trialEndsAt/subscriptionEndDate` without changing existing authorization behavior. New self-service rows use internal plan `evaluation`; legacy rows retain `basic/pro/enterprise`.

- [ ] **Step 3: Rehearse migration on disposable PostgreSQL 16/pgvector**

```bash
cd backend
npm run db:generate
npx prisma validate
DATABASE_URL="$DISPOSABLE_DATABASE_URL" npx prisma migrate deploy
```

Expected: all migrations apply, legacy companies receive one subscription, duplicate enrollment/email claims fail, and zero migration rows are failed.

### Task 3: Implement one authoritative subscription and usage service

**Files:**
- Create: `backend/src/services/subscriptionLifecycleService.ts`
- Create: `backend/src/services/subscriptionUsageService.ts`
- Create: `backend/src/services/subscriptionUsageService.test.ts`
- Modify: `backend/src/services/planDefinitions.ts`
- Modify: `backend/src/services/planService.ts`
- Modify: `backend/src/services/tenantQuotaService.ts`
- Modify: `shared/types/index.ts`

**Interfaces:**
- `createPendingEvaluation(tx, input)`
- `activateVerifiedEvaluation(tx, input)`
- `transitionSubscription(tx, input)` with compare-and-set versioning.
- `getSubscriptionSummary(companyId)`
- `measureSubscriptionUsage(companyId, measuredAt)`
- `assertEntitlement(companyId, resource)`

- [ ] **Step 1: Write RED transition and tenant-isolation tests**

Cover valid/invalid state edges, idempotent email activation, expired verification, replay, cross-tenant IDs, concurrent activation, one evaluation per email hash, exact legal-consent versions, and append-only event integrity.

- [ ] **Step 2: Add the evaluation plan without breaking legacy plans**

`evaluation` gets exact 2-user/1-facility/250-MiB/25-AI limits. Existing `basic/pro/enterprise` limits remain source-compatible and receive public labels only through the commercial catalog.

- [ ] **Step 3: Reconcile duplicate quota paths**

Make `planService` the canonical entitlement reader and update `tenantQuotaService` callers to consume it. Count only tenant-scoped, non-deleted resources. Storage includes protected attachments; AI usage consumes existing `AiUsageQuota`; activity uses `UsageMeteringBucket` without adding a write on every request.

- [ ] **Step 4: Implement daily usage snapshots**

Persist users, facilities, systems/assets, protected storage bytes, AI usage, API requests, active user count, and last activity. The snapshot key is `companyId + UTC day`; updates are idempotent and never aggregate a second tenant.

### Task 4: Make public self-registration secure and email-gated

**Files:**
- Modify: `backend/src/routes/registration.ts`
- Modify: `backend/src/routes/registration.test.ts`
- Modify: `backend/src/routes/registration.beta.test.ts`
- Create: `backend/src/routes/registration.security.test.ts`
- Modify: `backend/src/routes/auth.ts`
- Modify: `backend/src/routes/auth.test.ts`
- Modify: `backend/src/index.ts`
- Modify: `backend/src/config/envValidation.ts`
- Modify: `backend/.env.example`
- Modify: `.env.production.example`

**Interfaces:**
- `SELF_REGISTRATION_MODE=disabled|evaluation` (default `disabled`).
- `POST /api/v1/register` accepts exact company/name/workspace/email/password/Turnstile fields.
- `POST /api/v1/register/resend-verification` accepts only canonical email/workspace/Turnstile fields and returns a generic `202`.
- Turnstile action: `self-registration`.
- Success: generic `202` with no internal company/user/outbox IDs.

- [ ] **Step 1: Replace allowlist behavior with RED public-mode tests**

Prove disabled mode fails closed; evaluation mode accepts any valid canonical email; client flags cannot enable the endpoint; unknown body keys, disposable/invalid addresses, malformed or reserved workspace codes, missing/stale legal-consent versions, weak passwords, missing/wrong Turnstile action, and oversized bodies fail before database mutation.

- [ ] **Step 2: Add dedicated abuse controls**

Apply separate IP and canonical-email-HMAC limits, bounded retry windows, request-body cap, one pending/used evaluation per email hash, and generic duplicate responses. Do not log email, password, Turnstile token, verification token, or raw IP.

- [ ] **Step 3: Create pending tenant and subscription atomically**

In one transaction create Company `pending`, ADMIN `PENDING`, enrollment, subscription `PENDING_EMAIL_VERIFICATION`, event, and invitation outbox intent. On any failure, commit nothing.

- [ ] **Step 4: Bind activation to email verification**

Extend the existing verification transaction so the first valid one-time link activates Company and ADMIN, sets exact 30-day UTC trial dates, transitions the subscription to `TRIALING`, marks enrollment verified, and appends the event. Replay is idempotent; expired/foreign/wrong-company tokens make no state change.

- [ ] **Step 5: Return enumeration-safe public responses**

The endpoint may explain invalid user-entered syntax, but must not disclose whether a canonical email is already registered. Delivery status remains truthful: queued is not delivered and provider acceptance is not inbox placement. A bounded resend endpoint reuses the existing invitation cooldown/idempotency machinery and never creates a second tenant.

### Task 5: Reconcile expiry, track active use, and expose tenant-safe subscription APIs

**Files:**
- Create: `backend/src/routes/subscription.ts`
- Create: `backend/src/routes/subscription.test.ts`
- Modify: `backend/src/routes/index.ts`
- Modify: `backend/src/services/jobQueue.ts`
- Modify: `backend/src/services/jobQueue.test.ts`
- Create: `backend/src/services/selfServiceVerificationCommandService.ts`
- Create: `backend/src/services/selfServiceVerificationCommandService.test.ts`
- Create: `backend/src/workers/subscriptionLifecycleWorker.ts`
- Create: `backend/src/workers/subscriptionLifecycleWorker.test.ts`
- Modify: `backend/src/workers/index.ts`

**Interfaces:**
- `GET /api/v1/subscription` for authenticated tenant ADMIN/MANAGER read access.
- `GET /api/v1/subscription/usage` for tenant ADMIN/MANAGER.
- Recurring job `subscription-lifecycle-reconcile` hourly, UTC.
- Recurring job `self-service-verification-commands` every minute, with a two-minute lease, bounded retries, 15-minute command expiry, and seven-day terminal retention.

- [ ] **Step 1: Write RED API/RBAC/isolation tests**

Reject unauthenticated, wrong-company, REQUESTER, VIEWER, and forged facility/company headers. Responses expose no Paddle secrets, email hashes, raw event metadata, or other tenant data.

- [ ] **Step 2: Implement lifecycle summary and usage DTOs**

Return public offer name, internal state, period/trial dates, exact entitlements, current usage, percentage thresholds, last activity, and actionable expiry copy. Keep provider identifiers server-only.

- [ ] **Step 3: Add idempotent expiry reconciliation**

Hourly reconciliation moves elapsed trials to `EXPIRED`, records exactly one event, invalidates authorization versions, and disables new writes/login through existing company status/trial gates. It also expires abandoned pending enrollments and records cleanup intent without deleting tenant data automatically.

- [ ] **Step 4: Add quota-warning events**

At 80% and 100%, append a deduplicated event and surface the status; never silently raise limits. Paid upgrade remains contact-only in this release.

### Task 6: Build the public registration, verification, and membership UI

**Files:**
- Modify: `frontend/src/pages/Register.tsx`
- Modify: `frontend/src/pages/Register.test.tsx`
- Create: `frontend/src/pages/VerifyEmailResult.tsx`
- Create: `frontend/src/pages/VerifyEmailResult.test.tsx`
- Create: `frontend/src/pages/Subscription.tsx`
- Create: `frontend/src/pages/Subscription.test.tsx`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/services/api/auth.ts`
- Create: `frontend/src/services/api/subscription.ts`
- Create: `frontend/src/hooks/useSubscription.ts`
- Modify: `frontend/src/components/layout/Sidebar.tsx`
- Modify: `frontend/src/i18n/locales/{en,tr,de,es,fr,ja,ko,pt,ru,zh,ar}.json`

**Interfaces:**
- `/register`: always-rendered public evaluation form; backend remains enable/disable authority.
- `/verify-email`: truthful success/expired/already-used states.
- `/settings/subscription`: lifecycle, limits, usage, expiry, and contact-upgrade view.

- [ ] **Step 1: Write RED form and accessibility tests**

Cover password manager/autocomplete semantics, keyboard flow, labels, error summary, focus restoration, reduced motion, responsive layout, RTL-safe structure, double-submit suppression, slow/offline state, and no user-existence disclosure.

- [ ] **Step 2: Add Turnstile and safe retry behavior**

Use the existing widget/service pattern with exact `self-registration` action. Reset the challenge after a failed attempt, never persist the token, and never send registration through the offline queue.

- [ ] **Step 3: Add verification and subscription views**

Show queued-vs-delivered truth, Spam/Junk guidance, expiry date, current usage, limits, and contact-only upgrades. Hide platform-only data and payment claims.

- [ ] **Step 4: Add all 11 locale keys and quality checks**

```bash
node scripts/check-i18n-parity.js --strict
npm run check:i18n-leak
```

Expected: exact key parity and zero sector leakage.

### Task 7: Publish pricing, comparison, refund, and legal pages

**Files:**
- Modify: `scripts/landing/config.mjs`
- Modify: `scripts/landing/contract.mjs`
- Modify: `scripts/landing/content/claims.mjs`
- Modify: `scripts/landing/build.mjs`
- Modify: `scripts/landing/templates/v61-layout.mjs`
- Modify: `scripts/landing/templates/legal.mjs`
- Modify: `scripts/landing/v61-source/pages/pricing.html`
- Modify: `scripts/landing/v61-source/assets/css/pages.css`
- Modify: `scripts/landing/release-check.test.mjs`
- Create or modify: bilingual legal source documents for privacy, terms, cookies, refunds, security, and DPA.

**Interfaces:**
- Public `/en|tr/pricing/` pages use the canonical catalog.
- Public `/en|tr/{privacy,terms,cookies,refunds,security,dpa}/` routes.
- Free CTA: `https://app.neryth.com/register`.
- Paid CTA: contact/waitlist only; no checkout URL.

- [ ] **Step 1: Write RED landing contract tests**

Require exact offer order/prices/limits, annual-vs-monthly clarity, tax wording, source-dated comparison copy, no permanent-free/unlimited claims, no Paddle checkout, six bilingual legal documents, footer links, canonical URLs, sitemap coverage, and no broken internal links.

- [ ] **Step 2: Replace the hardcoded legal HOLD with evidence-gated rendering**

Render legal pages only when every bilingual document has reviewed owner/operator identity, version, effective date, contact, evidence, and approval metadata. Missing one item fails the build; it never silently omits legal routes.

- [ ] **Step 3: Implement the maritime pricing page**

Explain the active-vessel metric, included users/limits, evaluation expiry, monthly/annual prices, Fleet contact path, and honest comparison boundaries. Do not claim that quote-only competitors cost more.

- [ ] **Step 4: Run landing unit, content, link, SEO, and accessibility gates**

```bash
npm run landing:build
npm run landing:test
```

Expected: bilingual pricing/legal output, sitemap/canonical parity, no console errors, and WCAG 2.1 AA automated checks green.

### Task 8: Prepare Paddle without enabling paid checkout

**Files:**
- Create: `backend/src/services/billing/paddleReadiness.ts`
- Create: `backend/src/services/billing/paddleReadiness.test.ts`
- Modify: `.env.production.example`
- Create: `docs/runbooks/paddle-production-readiness.md`

**Interfaces:**
- `PADDLE_ENVIRONMENT=disabled|sandbox|production` default `disabled`.
- `PADDLE_PAID_CHECKOUT_ENABLED=false` default and hard production gate.
- Future product/price/webhook identifiers are validated but not populated in source.

- [ ] **Step 1: Write RED fail-closed configuration tests**

Production checkout must refuse missing accountant approval, missing refund/legal URLs, missing verified webhook secret, absent product/price IDs, wrong environment IDs, or `FINANCE_INPUT_INCOMPLETE`.

- [ ] **Step 2: Implement the readiness evaluator and runbook**

No network calls or checkout creation. Document Merchant-of-Record boundaries, Turkish income/VAT/invoicing decision, payout/FX/chargeback costs, refund handling, webhook idempotency, and sandbox-to-production promotion.

- [ ] **Step 3: Keep all paid UI paths closed**

Automated scans must prove no public client bundle contains Paddle secret keys, no pricing CTA opens checkout, and no route can create a paid subscription.

### Task 9: Run adversarial security and product acceptance

**Files:**
- All files changed in Tasks 1-8
- Create: `docs/reports/2026-08-23-self-service-pricing-release-evidence.md`

**Interfaces:**
- Produces: immutable release-evidence matrix and zero-open-P0/P1/P2 review verdict.

- [ ] **Step 1: Run focused hostile tests**

Cover cross-tenant subscription reads, self-role elevation, email/tenant enumeration, Turnstile replay/action confusion, request races, duplicate workspace/email, verification replay/expiry, forged lifecycle transition, quota bypass, job double-run, stale usage, paid-checkout bypass, and sensitive-data logging.

- [ ] **Step 2: Run canonical quality gates**

```bash
cd backend && npm run db:generate && npx prisma validate && npx tsc --noEmit && npm run build && npm test && npm run lint
cd ../frontend && npm run build && npm test && npm run lint
cd ..
node scripts/check-i18n-parity.js --strict
npm run check:i18n-leak
npm run check:raw-sql
npm run check:upsert
npm run landing:build
npm run landing:test
npm run test:e2e
npm run check:ops-security
git diff --check
```

Expected: zero failures. Environment-gated tests are listed, not hidden.

- [ ] **Step 3: Run independent security diff review**

Review the exact final diff for authentication, verification token handling, tenant/facility isolation, RBAC, registration abuse, subscription state races, webhook/payment dead code, legal claim truth, privacy, and deployment rollback. Fix and rerun until no P0/P1/P2 remains.

- [ ] **Step 4: Review the real browser flow locally**

Verify desktop/mobile registration, error handling, verification-result states, subscription dashboard, pricing/legal pages, keyboard navigation, contrast, focus, links, console, and network failures against a disposable tenant/database only.

### Task 10: Commit, deploy the exact SHA, and finish Paddle website verification

**Files:**
- Exact implementation scope from Tasks 1-9
- Live host `/home/nerythdeploy/neryth`

**Interfaces:**
- Produces: one reviewed exact commit, remote branch, exact-SHA Hostinger deployment, and verified public website URLs in Paddle onboarding.

- [ ] **Step 1: Freeze and commit exact scope**

```bash
git status --short
git diff --stat
git add -- <explicit reviewed paths only>
git commit -m "feat(billing): add self-service evaluation and pricing"
git rev-parse HEAD
git push -u origin codex/pricing-signup-paddle-20260823
```

Expected: the dirty original checkout is unchanged; the release SHA is full 40 hex and all source/tests/docs needed by runtime are committed.

- [ ] **Step 2: Take the mandatory pre-deploy backup and deploy**

```bash
scripts/deploy.sh \
  --expected-sha <FULL_RELEASE_SHA> \
  --branch codex/pricing-signup-paddle-20260823
```

Do not use `--skip-backup`. Abort and roll back on backup, migration, image, health, marker, worker, or schedule failure.

- [ ] **Step 3: Verify exact live state**

Confirm deployed marker and backend/worker/frontend OCI revisions equal the release SHA; PostgreSQL migrations have zero failed rows; containers are healthy; public `/api/health/live`, `/en/pricing/`, all 12 legal routes, `/register`, and subscription API protection behave correctly. Do not create a real production tenant without a controlled test mailbox.

- [ ] **Step 4: Complete only Paddle's public website fields**

Enter the live homepage, pricing, Terms, Privacy, and Refund URLs in the authenticated Paddle onboarding. Stop before tax identity, bank payout, product price creation, or paid checkout activation unless the owner supplies the missing finance approvals and real provider values.

- [ ] **Step 5: Publish the release evidence and remaining external gates**

Record exact SHA, backup receipt, migration output, health/marker/OCI readbacks, public-page checks, and Paddle website-field status. Keep these explicit release blockers open: accountant-approved Turkish tax/invoice route, real Paddle catalog/webhook rehearsal, controlled mailbox delivery evidence, real paid willingness-to-pay evidence, and post-launch usage/cost review.
