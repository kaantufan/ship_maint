# Legal, Pricing, and Verified Signup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Publish detailed, bilingual, evidence-bounded legal templates and honest package copy while proving that a self-service workspace cannot become active before its owner verifies the registration e-mail.

**Architecture:** Keep public legal content as validated, immutable data rendered by the existing landing generator; keep prices and entitlements sourced from the canonical commercial catalog; keep registration, invitation consumption, and evaluation activation in one tenant-scoped transactional lifecycle. Validate delivery with a disposable PostgreSQL/Redis/Mailpit environment and exercise the public HTTP contract without using production systems.

**Tech Stack:** Node.js 22+, TypeScript, Express, Prisma/PostgreSQL 16, Vitest, static landing generator, Playwright, Mailpit SMTP/API.

## Global Constraints

- Work only in the isolated `codex/pricing-signup-paddle-20260823` worktree and preserve unrelated dirty files.
- Do not enable paid checkout, create a production subscription, deploy, or mutate DNS/provider state.
- Do not invent a company, registered address, tax number, DPO, certification, uptime, encryption, refund timing, or regulator approval.
- Legal text is an operational template, not a promise that litigation cannot occur. Independent Turkish/EU privacy and commercial counsel review remains a release gate.
- Registration returns no session, token, active company, or active subscription until the verification bearer is validly consumed.
- Every public claim must remain testable and must not use `unlimited`, guaranteed outcomes, fake scarcity, fake discounts, or automatic paid-conversion wording.

---

## Task 1: Lock the bilingual legal-template contract

**Files:**
- Modify: `scripts/landing/content/legal/tr.mjs`
- Modify: `scripts/landing/content/legal/en.mjs`
- Modify: `scripts/landing/claims-check.mjs`
- Modify: `scripts/landing/claims-check.test.mjs`
- Modify: `scripts/landing/build.test.mjs`

- [ ] Add failing tests that require complete section inventories for Privacy, Terms, Cookies, Refunds, and Security in both languages.
- [ ] Require consistent operator, version, effective-date, contact, review, and evidence metadata.
- [ ] Reject unsupported guarantees, certification claims, unconditional liability waivers, and policy text that silently enables paid checkout.
- [ ] Expand Privacy with controller/processor roles, data categories and sources, purpose/legal-basis matrix, recipients/transfers, retention, rights, AI, children, security, and contact/change rules.
- [ ] Expand Terms with eligibility, verified-account activation, evaluation limits, acceptable use, customer data, AI/human review, suspension/export/deletion, paid-order boundary, IP, third parties, warranties/liability, mandatory rights, law/disputes, and change rules.
- [ ] Expand Cookies with a concrete storage inventory, necessary/optional classification, consent/withdrawal, browser controls, service-worker/IndexedDB/local-storage boundaries, and change/contact rules.
- [ ] Expand Refunds with no-charge evaluation, paid-checkout-disabled boundary, Paddle/Merchant-of-Record conditional language, statutory rights, request evidence, cancellation-versus-refund, effects, taxes/currency, and abuse/chargeback handling.
- [ ] Expand Security with responsible disclosure scope, safe-conduct conditions, prohibited testing, report contents, non-binding response targets, customer responsibility, incident boundary, third parties, and no-bounty/no-certification caveats.
- [ ] Run the focused legal validation and build tests.

## Task 2: Rewrite public package copy without hype

**Files:**
- Modify: `shared/commercial/catalog.mjs`
- Modify: `shared/commercial/catalog.test.ts`
- Modify: `scripts/landing/v61-source/pages/pricing.html`
- Modify: `scripts/landing/build.test.mjs`
- Modify: `tests/landing/public-site.spec.ts`

- [ ] Add failing assertions for e-mail-verified activation, exact limits, tax/checkout boundaries, multi-sector operational-site terminology, and forbidden hype.
- [ ] Keep Evaluation, Core, Complete, and Enterprise names where they are clearer than forced translations.
- [ ] Explain features and limits directly, without “best”, “guaranteed”, “unlimited”, artificial urgency, or unsupported savings claims.
- [ ] Preserve the exact canonical prices and entitlements; keep all paid checkout URLs null and contact-only.
- [ ] Regenerate `landing_page/**` and verify source-to-generated hash parity.

## Task 3: Prove e-mail verification is the activation boundary

**Files:**
- Modify if required: `backend/src/routes/registration.ts`
- Modify if required: `backend/src/routes/registration.test.ts`
- Modify if required: `backend/src/routes/registration.security.test.ts`
- Modify if required: `backend/src/routes/auth.ts`
- Modify if required: `backend/src/routes/auth.test.ts`
- Modify if required: `backend/src/services/tenantAccessInvitationDelivery.ts`
- Modify if required: `backend/src/services/tenantAccessInvitationDelivery.test.ts`
- Modify if required: `backend/src/services/subscriptionLifecycleService.ts`
- Modify if required: `backend/src/services/subscriptionLifecycleService.test.ts`

- [ ] Add/confirm tests showing registration creates only pending user/company/enrollment/subscription state and returns generic `202` with no identity or session material.
- [ ] Add/confirm tests showing login fails before verification and no access/refresh cookie is issued.
- [ ] Add/confirm verification tests for invalid, expired, mismatched, consumed, and replayed tokens.
- [ ] Confirm the valid verification transaction atomically marks the owner verified/approved and starts one 30-day Evaluation subscription.
- [ ] Confirm duplicate workspace/e-mail attempts do not reveal account existence or create a second active evaluation.
- [ ] Keep resend public responses target-independent and rate-limited.

## Task 4: Run disposable end-to-end verification trials

**Environment:**
- Disposable PostgreSQL 16 + pgvector
- Disposable Redis 7
- Disposable Mailpit SMTP/API
- Local backend and frontend only

- [ ] Start Mailpit on loopback-only ports and restart the local backend against it.
- [ ] Create at least three unique registrations through the public HTTP route.
- [ ] Read their messages through the Mailpit API without exposing verification tokens in logs or the final report.
- [ ] Prove pre-verification login denial and database pending state.
- [ ] Prove wrong-token and expired-token rejection.
- [ ] Consume valid links, prove exactly one activation per owner, prove login success, then prove replay cannot create a second subscription or extend the evaluation.
- [ ] Record only redacted identifiers and counts; remove disposable trial records or destroy the disposable database/container after evidence capture.

## Task 5: Final quality and preview gate

- [ ] Run focused legal, catalog, registration, invitation, lifecycle, and auth tests.
- [ ] Run landing unit tests, release check, SEO check, performance budget, and public-site browser tests.
- [ ] Run backend TypeScript, relevant lint, Prisma validation, `git diff --check`, and tenant-scope checks.
- [ ] Refresh the already-open local pricing, legal, register, login, and verify-email preview pages.
- [ ] Report source changes, evidence, remaining legal/operational gates, and explicitly state that no production deployment or paid checkout activation occurred.
