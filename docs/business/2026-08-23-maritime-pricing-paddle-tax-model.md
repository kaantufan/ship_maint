# Neryth Maritime Pricing, Paddle, and Türkiye Tax Model

> **SUPERSEDED (2026-12-01).** The owner chose per-vessel list prices in USD (Starter, Fleet Pro, Enterprise). The source of truth is `shared/commercial/catalog.mjs`; the public pricing page is generated from it and the operator procedure is `docs/runbooks/musteri-paket-ayari.md`. The EUR amounts below are a superseded proposal and must not be published.

**Decision date:** 2026-08-23
**Evidence retrieved:** 2026-08-23
**Market:** Maritime maintenance software
**Decision status:** `FINANCE_INPUT_INCOMPLETE`
**Paid checkout:** `DISABLED`

This document replaces the six-tier public-price proposal in
`docs/business/2026-07-31-fiyatlandirma-ve-finansal-model.md` for the current
maritime market test. It is a decision model, not legal, tax, or accounting
advice. The prices below are willingness-to-pay hypotheses. They are not proof
of a transacted price, signed demand, or contribution margin.

## 1. Frozen commercial offer

The machine-readable source is `shared/commercial/catalog.ts`. Public copy and
future billing adapters must not invent a second set of names, prices, or limits.

| Public offer | Internal compatibility code | Public price | Initial scope | Current activation |
|---|---|---:|---|---|
| Free Evaluation | `evaluation` | EUR 0 for 30 days | 1 active vessel, 2 operational users, 250 MiB protected storage, 25 AI assists per rolling month | Self-service after verified email; no card; no automatic renewal |
| Core | `basic` | EUR 149/active vessel/month on a 12-month commitment; EUR 179 monthly | 1–2 active vessels, 5 operational users per active vessel, 1 GiB protected storage | Contact-only |
| Complete | `pro` | EUR 249/active vessel/month on a 12-month commitment; EUR 299 monthly | 1–2 active vessels, 15 operational users per active vessel, 10 GiB protected storage | Contact-only |
| Fleet | `enterprise` | Quote required | Contract-bound vessel, user, storage, support, migration, and integration limits | Sales-assisted |

All paid prices exclude taxes that may apply to the buyer. A displayed annual
rate is the monthly equivalent of a twelve-month commitment; it is not a
month-to-month price. No public CTA opens Paddle or creates a paid subscription.

## 2. Competitor evidence

### Horizontal CMMS references

The comparison keeps native currencies and public units. It does not imply
feature equivalence.

| Vendor | Current official public list | Five named users/month | Evidence |
|---|---:|---:|---|
| MaintainX Essential | USD 20/user/month annual; USD 25 monthly | USD 100 annual-rate equivalent | [Official pricing](https://www.getmaintainx.com/pricing) |
| MaintainX Premium | USD 65/user/month annual; USD 75 monthly | USD 325 annual-rate equivalent | [Official pricing](https://www.getmaintainx.com/pricing) |
| UpKeep Essential | USD 24/user/month | USD 120 | [Official pricing](https://upkeep.com/pricing/) |
| UpKeep Premium | USD 55/user/month | USD 275 | [Official pricing](https://upkeep.com/pricing/) |
| Fiix Basic | USD 45/user/month | USD 225 | [Official pricing](https://fiixsoftware.com/cmms/pricing/) |
| Fiix Professional | USD 75/user/month | USD 375 | [Official pricing](https://fiixsoftware.com/cmms/pricing/) |

Observed public horizontal band: roughly USD 20–75 per named user/month, or
USD 100–375/month for five named users. Taxes, implementation, integrations,
discounts, and feature differences are excluded.

### Public maritime references

| Vendor | Current official public list | Boundary | Evidence |
|---|---:|---|---|
| SeaVesselManager | USD 169 / 399 / 599 per vessel/month, paid annually | Different support and hosting models; implementation starts separately | [Official pricing](https://seavesselmanager.com/pricing) |
| Matasys | USD 375 / 450 monthly per vessel; discounted annual values shown | Promotional presentation requires confirmation before commercial reliance | [Official pricing](https://www.matasys.com/pricing/) |
| ShipManager.AI | 1–2 vessels: EUR 315 / 450 monthly; EUR 268 / 383 annualized | Adjacent compliance/operations scope, not assumed feature-equivalent | [Official pricing](https://shipmanager.ai/pricing) |

Observed public maritime corridor: USD 169–599 per vessel/month and EUR
268–450 per vessel/month for the sampled public offers. AMOS, CFARER
ShipManager, ABS Nautical Systems, SERTICA, TM Master, and BASSnet are
`QUOTE_REQUIRED`; no price is inferred for them.

Neryth's Core and Complete hypotheses sit below the observed public maritime
corridor. That may reduce purchase friction, but it is not proof that buyers
will pay or that delivery costs are covered.

## 3. Why the metric is active vessel

Named-user pricing can discourage crew participation. Neryth therefore tests
one recurring charge per active vessel with bounded operational users. An
active vessel is a facility enabled for operational use during the billing
period. Archived/export-only vessels are not silently billed. Fleet contracts
must define activation, deactivation, proration, and reconciliation rules.

Status quo alternatives remain the strongest price competitor: spreadsheets,
paper files, messaging, email, an incumbent PMS, internal tools, consultants,
or no change. Their subscription cost may be near zero, so Neryth must win with
usable workflow and trustworthy records rather than an unsupported ROI claim.

## 4. Paddle cost ledger

| Cost or timing item | Model input | Source |
|---|---:|---|
| Paddle Checkout | 5% + USD 0.50 per transaction | [Paddle pricing](https://www.paddle.com/pricing), [Paddle terms section 3.2](https://www.paddle.com/legal/terms) |
| Paddle invoicing paid by bank transfer | 3.5% | [Paddle terms section 3.2](https://www.paddle.com/legal/terms) |
| Supported bank-transfer currencies | USD, EUR, GBP | [Paddle bank transfer](https://developer.paddle.com/concepts/payment-methods/wire-transfer/) |
| Transaction FX exposure | Up to 3% for currencies including TRY when conversion is required | [Paddle terms section 7.1](https://www.paddle.com/legal/terms) |
| Payout FX exposure | Up to 1.5% when payout currency differs | [Payout fees](https://www.paddle.com/help/manage/get-paid/is-there-a-fee-taken-for-payouts) |
| International wire fee | USD/EUR/GBP 15 when applicable, plus possible bank/intermediary fees | [Payout fees](https://www.paddle.com/help/manage/get-paid/is-there-a-fee-taken-for-payouts) |
| Payout cadence | Monthly, subject to minimum balance and provider timing | [Payout schedule](https://www.paddle.com/help/manage/get-paid/when-and-how-do-i-get-paid) |
| Chargeback reserve | 15 in the transaction currency for cards; other method rules may differ | [Chargeback guidance](https://www.paddle.com/help/manage/risk-prevention/understanding-chargebacks-with-paddle) |
| Refund | Buyer amount is reversed and a retained fee may apply | [Retained-fee changelog](https://developer.paddle.com/changelog/2025/retained-fees-payout-totals/) |

Paddle is Merchant of Record for the buyer transaction. That shifts buyer
sales-tax calculation, collection, and remittance to Paddle; it does not remove
Neryth's Türkiye income-tax, social-security, bookkeeping, or document duties.

### Settlement formulas

For card checkout:

```text
buyer_total = base_price + buyer_sales_tax
paddle_fee = buyer_total * 0.05 + USD_0.50_converted_at_settlement
pre_fx_earnings = buyer_total - buyer_sales_tax - paddle_fee
transaction_fx = pre_fx_earnings * applicable_fx_rate
payout_before_Türkiye_tax = pre_fx_earnings - transaction_fx - payout_fees
```

For annual bank-transfer invoicing in an eligible same-balance currency:

```text
paddle_fee = buyer_total * 0.035
payout_before_Türkiye_tax = buyer_total - buyer_sales_tax - paddle_fee - payout_fees
```

The fixed USD 0.50 must not be converted to EUR with a stale exchange rate.
Annual prepayment incurs that fixed item once rather than twelve times, but
introduces refund, recognition, and cash-reserve obligations.

## 5. Infrastructure and delivery cost ledger

| Cost driver | Current sourced or repository input | Model treatment |
|---|---|---|
| Hostinger KVM 4 | Public promotion USD 12.99/month; public renewal USD 28.99/month | Not a Neryth invoice; replace with the paid invoice and renewal date before margin approval. [Hostinger](https://www.hostinger.com/vps-hosting?lang=en) |
| Backblaze B2 | USD 6.95/TB/month; first 10 GB and qualified egress allowances subject to provider terms | Model actual byte-hours. [Backblaze](https://www.backblaze.com/cloud-storage/pricing) |
| Backup retention | Repository lifecycle is approximately 120 days of append-only full-set versions | `steady_state_GB = median_daily_encrypted_full_set_GB * 120`; do not model one rolling backup. |
| AI chat | USD 0.15 input and USD 0.60 output per million tokens for the configured small chat model | Replace with real per-tenant token telemetry. [OpenAI model pricing](https://developers.openai.com/api/docs/models/gpt-4o-mini) |
| Embeddings | USD 0.02 per million tokens for the configured embedding model | Replace with real ingestion/re-ingestion telemetry. [OpenAI model pricing](https://developers.openai.com/api/docs/models/text-embedding-3-small) |
| Email delivery | Invoice and actual sends are missing | `FINANCE_INPUT_MISSING`; include verification, resend, bounce, and support traffic. |
| Support | Ticket rate, handle time, loaded hourly cost, incident reserve are missing | `FINANCE_INPUT_MISSING`; founder time is not free. |
| Customer acquisition | Channel spend, sales time, travel, and conversion are missing | `FINANCE_INPUT_MISSING`; no CAC payback claim. |
| Refund/chargeback | Neryth history is missing | Keep an explicit reserve; do not assume zero. |

At a 10 GB encrypted daily full set, a 120-day footprint is approximately
1.2 TB before compression and provider byte-hour effects. At 50 GB/day it is
approximately 6 TB. This is why the evaluation is capped at 250 MiB of
protected storage and why a permanent zero-price production tier is rejected.

## 6. Türkiye tax and bookkeeping gates

### Individual / sole-trader phase

Selecting “Sole Trader” in Paddle is a provider identity category, not a
Türkiye tax exemption. Before the first paid transaction, a licensed accountant
must determine commencement, bookkeeping, invoicing, social-security, and VAT
treatment.

The 2026 non-wage personal income-tax schedule is progressive from 15% to 40%;
it applies to taxable profit under the applicable rules, not directly to gross
revenue. [GİB 2026 tariff](https://cdn.gib.gov.tr/api/gibportal-file/file/getFileResources?objectKey=arsiv%2Fyardim-kaynaklar%2Fyararli-bilgiler%2Fgelir-vergisi-tarifeleri%2Fgelir-vergisi-tarifesi-2026.pdf)

The 2026 young-entrepreneur exemption may apply only if every statutory
condition is met; it is not assumed in the base model. [GİB guide](https://cdn.gib.gov.tr/api/gibportal-file/file/getFile?objectKey=DUYURU%2FUNIVERSAL%2F2026%2F2026_genc_girisimciler.pdf)

GVK repeated article 20/B treatment is unresolved for a multi-tenant B2B CMMS
sold through a foreign reseller. A written accountant conclusion, and a GİB
ruling if necessary, is required before using the 15% withholding route in any
forecast. [GİB 20/B explanation](https://gib.gov.tr/mevzuat/kanun/435/ozelge/38816)

### Company phase

The general 2026 corporate-income-tax rate is 25%. Dividend withholding and
shareholder taxation are separate and cannot be modeled as a simple additive
rate. [GİB corporate tax](https://www.gib.gov.tr/vergi-konulari/2_isletme_ve_girisimci/19_kurumlar_vergisinin_beyani/19)

### VAT and documents

Paddle's buyer VAT handling does not settle whether the Neryth-to-Paddle supply
qualifies as a Turkish service export when a Turkish office or user benefits
from the service. Türkiye-only, foreign-use, and mixed-fleet scenarios need
separate written treatment. [GİB software/VAT ruling](https://gib.gov.tr/mevzuat/kanun/435/ozelge/38808)

Paddle statements and reverse invoices must be reconciled to the Turkish
bookkeeping and electronic-document route chosen by the accountant. They are
not assumed sufficient by themselves.

## 7. Contribution and go/no-go rules

```text
recognized_recurring_revenue = subscription_revenue_excluding_buyer_tax
variable_COGS = hosting + storage + AI + email + direct_support + payment_cost
contribution = recognized_recurring_revenue - variable_COGS
gross_margin = contribution / recognized_recurring_revenue
CAC_payback_months = fully_loaded_CAC / monthly_contribution
```

No margin result is approved until real invoices and tenant telemetry replace
the missing inputs. The following are release blockers for paid checkout:

1. Accountant-approved Türkiye activity, VAT, invoice, and Paddle-payout route.
2. Real Hostinger, B2, email, AI, support, banking, and payout costs.
3. Paddle sandbox products, price identifiers, webhook signature verification,
   idempotency, refund, chargeback, and payout reconciliation evidence.
4. At least one controlled mailbox proving verification delivery behaviour.
5. Paid willingness-to-pay evidence; public competitor list price is not WTP.
6. Two-owner finance ratification under the V8 governance contract.

Until all six are satisfied, the only enabled commercial action is the bounded,
no-card evaluation. Core, Complete, and Fleet remain contact-only and every
public price is labelled as a test hypothesis.

## 8. Review schedule

Review this model after the first 25 qualified evaluation registrations or by
2026-10-31, whichever occurs first. Minimum review inputs: activation rate,
7/14/30-day active use, user/vessel/storage/AI consumption, support minutes,
verification delivery outcomes, abuse rate, export requests, conversion
conversations, and actual monthly vendor invoices.
