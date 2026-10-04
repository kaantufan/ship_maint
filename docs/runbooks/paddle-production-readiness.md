# Paddle Production Readiness

## Current decision

Paid checkout is disabled. The public release may advertise reviewed price
hypotheses and accept a no-card 30-day evaluation, but it must not create a
Paddle transaction or paid subscription until every gate below is evidenced.

## Required finance evidence

- A Türkiye-qualified accountant provides a written decision for the current
  sole-trader activity, income tax, VAT/KDV treatment, invoice/e-Arşiv duty,
  payout booking, refunds, chargebacks, and later company conversion.
- Finance ratifies Paddle's `5% + USD 0.50` checkout fee, possible `3%` FX
  margin, payout currency, bank costs, and contribution-margin floors.
- `PADDLE_FINANCE_DECISION=APPROVED` is set only after that signed decision is
  stored outside the application repository.

## Required public evidence

- `https://neryth.com/en/terms/`
- `https://neryth.com/en/privacy/`
- `https://neryth.com/en/refunds/`
- Equivalent Turkish documents and working footer/sitemap links.
- Operator identity, support contact, versions, and effective dates match the
  documents submitted to Paddle.

## Provider commissioning

1. Complete Paddle website verification with the live homepage, pricing,
   Terms, Privacy, and Refund URLs.
2. Create Core and Complete monthly/annual prices in Paddle. Record only their
   public `pri_...` identifiers in the runtime secret store.
3. Create a dedicated webhook destination and secret. Verify signature,
   timestamp/freshness, event ID idempotency, product-price allowlists, and
   tenant ownership in sandbox before production.
4. Rehearse completed, failed, refunded, disputed, canceled, past-due, and
   out-of-order webhook events against a disposable tenant.
5. Verify that no Paddle API key or webhook secret enters the frontend bundle,
   logs, error responses, analytics, or source control.

## Runtime configuration

The source defaults are intentionally closed:

```dotenv
PADDLE_ENVIRONMENT=disabled
PADDLE_PAID_CHECKOUT_ENABLED=false
```

Production enablement additionally requires exact HTTPS legal URLs, a 32+
character dedicated webhook secret, four production `pri_...` identifiers,
and the approved finance decision. `paddleReadinessFromEnvironment()` must
return `ready: true` before any future checkout route is mounted.

## Release and rollback

- Run focused webhook/idempotency tests, full backend/frontend gates, security
  diff review, and a sandbox browser checkout before enabling production.
- Deploy one immutable exact SHA after a verified backup.
- Start with an allowlisted internal tenant, monitor webhook lag/failures,
  subscription mismatches, refunds, disputes, payout reconciliation, and FX.
- Rollback disables checkout first; it never deletes subscriptions or event
  history. Provider events continue to be authenticated and safely recorded
  during an application rollback.
