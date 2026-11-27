# Deferred Subscription Pricing Feasibility

**Status:** `LIST PRICES PUBLISHED (2026-11-27) — PAID CHECKOUT DISABLED` (originally `INTERNAL_PROPOSAL_ONLY — NOT PUBLIC — PAID CHECKOUT DISABLED`)

**Update 2026-11-27:** The owner approved publishing the Starter, Team and Pro list prices and the extra-user price from this proposal (USD 45/450, 100/1,000, 180/1,800 and 15/150; Enterprise stays contract-only). The public catalog, landing site and in-app plan list now show them, excluding taxes. Paid checkout remains disabled: `PAID_CHECKOUT_ENABLED` is `false`, every `checkoutUrl` is `null`, and paid plans start with a sales conversation. The paragraphs below describe the original 24 August boundary and are kept for the record; the preconditions for enabling checkout are unchanged. The owner also raised Starter's included users from 2 to 4 on the same day; the capacity table below is the original proposal.

**Decision boundary:** This document is an internal commercial proposal, not a customer quote, order form, tax invoice, payment configuration, or authorization to enable checkout. Public catalog, frontend, and generated landing artifacts intentionally contain no proposed currency amounts. `PAID_CHECKOUT_ENABLED` remains `false` and every paid-offer `checkoutUrl` remains `null`.

## Proposed commercial model

| Package | Included operational capacity | Proposed monthly price | Proposed annual price | Annual basis |
| --- | --- | ---: | ---: | --- |
| Starter | 1 facility; 1 member + 1 administrator; 250 MiB protected storage; 100 AI assists per rolling month | USD 45 | USD 450 | Ten monthly payments for a twelve-month commitment |
| Team | 2 facilities; 5 members + 1 administrator; 1 GiB protected storage; 500 AI assists per rolling month | USD 100 | USD 1,000 | Ten monthly payments for a twelve-month commitment |
| Pro | 3 facilities; 10 members + 1 administrator; 5 GiB protected storage; 1,500 AI assists per rolling month | USD 180 | USD 1,800 | Ten monthly payments for a twelve-month commitment |
| Enterprise | Contract-defined capacity, implementation, support, and terms | Contract only | Contract only | Contract only |

The public entitlement catalog uses total operational-user limits of 2, 6, and 11 respectively. This expresses the member plus administrator capacity without exposing a commercial amount. The cardless 30-day Evaluation remains bounded to 1 facility, 2 total users, 250 MiB, and 25 AI assists; it begins only after an email-verified request receives platform-administrator approval.

## Extra users and enterprise guardrails

The internal add-on proposal is USD 15 monthly or USD 150 annually per extra user. Starter is capped at two extras; Team and Pro are each capped at four. These caps preserve a meaningful step-up path: a customer that repeatedly needs capacity beyond the included and capped extra-user model should move to the next package or a contract review instead of building an arbitrage-prone custom bundle.

Enterprise is intentionally contract-only. Its price must account for deployment scope, onboarding, migration, support commitments, data volume, integration work, payment terms, and risk. It must not be used to undercut the published package economics by granting equivalent self-service capacity or extras at a lower effective rate.

All paid tiers are planned to include the same product modules. Package differentiation is limited to operational limits, onboarding, and contracted support; artificial feature withholding is not part of this proposal.

## Payment, tax, and foreign-exchange conditions

Before any payment activation, confirm the merchant of record, legal entity, supported countries, settlement currency, payout account, invoice requirements, refund policy, and reconciliation owner with Paddle. Do not infer tax handling from a product page: the payment provider and merchant-of-record configuration must determine location-based tax calculation, collection, invoicing, and remittance responsibilities.

The proposal is denominated in USD. Customer-facing local-currency display, payment conversion, provider conversion fees, bank fees, chargebacks, and settlement FX gains or losses need an explicit policy and accounting treatment before launch. Annual prepayment and discount recognition also need finance approval; this document's ten-month annual calculation is a commercial hypothesis, not a recognized-revenue schedule.

## Infrastructure and storage sensitivity

The package limits are viable only while cost and abuse controls are observed in production. Monitor tenant-scoped PostgreSQL, Redis, object-storage, document-processing, email, observability, and AI-provider costs. AI limits require enforceable rolling-window metering; a null or failed meter must fail closed for paid entitlement decisions rather than silently producing unbounded use.

Storage limits need quota enforcement at upload and lifecycle accounting for originals, generated thumbnails, derivatives, backups, retained exports, deletion grace periods, and object-storage retrieval/egress. A tenant that consumes the included storage quickly can turn a superficially profitable plan negative, especially when document processing or retrieval is involved. Capacity, support load, and provider pricing should be reviewed before any public price or checkout enablement.

## Preconditions for changing status

Only after legal, finance, merchant, tax, payment, FX, abuse-control, quota-metering, support, security, and release gates have documented evidence may a separate approved change expose prices or enable checkout. That change must update the public catalog, landing output, product UX, payment configuration, and customer terms together; this report alone authorizes none of those actions.
