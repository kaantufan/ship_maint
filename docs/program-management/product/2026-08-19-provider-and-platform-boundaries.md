# Provider and Platform Boundary Matrix

**Date:** 2026-08-19

| Area | Status | Binding decision |
|---|---|---|
| OpenAI chat | `ENABLED` | Production `gpt-4o-mini`; synthetic live smoke must remain green. |
| OpenAI embeddings | `ENABLED` | Production `text-embedding-3-small`, 1536 dimensions; RAG remains tenant+facility scoped. |
| AI spend | `BOUNDED` | Existing owner-funded OpenAI balance may be used; keep rate limits and usage visibility. No unrelated paid provider activation. |
| SendGrid | `DEFERRED_BY_OWNER_NO_PAYMENT` | No deposit, subscription, DNS onboarding or activation. Product must truthfully show provider-disabled delivery state. |
| Sentry | `OPTIONAL_UNCONFIGURED` | May use a free plan later only through a separate explicit activation decision. It is not a pilot blocker. |
| Off-site backup | `ENABLED_ZERO_COST` | Encrypted, signed production set every six hours; owner-Mac checks every 30 minutes and preserves the latest committed recovery marker. No paid B2/WAL requirement. |
| Web production | `IN_SCOPE` | Exact-SHA pilot release and monitor evidence govern readiness. |
| Mobile release | `SEPARATE_NOT_READY` | Requires its own build, real device/provider and store evidence. |
| V8 planning | `WAITING_G0` | Planning-only; implementation and external writes remain unauthorized. |
