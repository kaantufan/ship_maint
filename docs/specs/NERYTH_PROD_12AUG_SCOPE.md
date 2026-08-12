# Neryth_prod_12Aug Scope Contract

This delivery is deliberately narrow. It may improve the approved production
path, but it must not become a vehicle for a new commercial, data-ingestion, or
device-runtime programme.

## Excluded features (machine-readable, exact)

```json
[
  "whatsapp-integration",
  "billing-provider-integration",
  "invoice-automation",
  "paywall",
  "telemetry-ingest",
  "ocr-model",
  "edge-or-sensor-runtime"
]
```

The checker at `scripts/check-neryth-prod-12aug-scope.cjs` rejects new paths,
imports, configuration, and added source lines that introduce an excluded
feature. Historical implementation/configuration is retained only in the
legacy allowlist below; it is not permission to add another use.

## Legacy allowlist

- `backend/prisma/schema.prisma` — existing invoice-domain data model.
- `docker-compose.prod.yml` — existing dormant WhatsApp environment variables.

The allowlist applies only to the file path itself. New matching lines in an
allowlisted file remain blocked.

## Public-claim evidence policy

New literal marketing and UI claims that mention the following terms are
fail-closed for this delivery. The guard reports the evidence level that must
be independently recorded before a future scope change can permit the claim.

| Claim term | Required evidence level |
| --- | --- |
| offline | `RUNTIME_DEVICE_SYNC` |
| AI | `RUNTIME_MODEL_EVALUATION` |
| predictive | `VALIDATED_PREDICTIVE_EVALUATION` |
| custom domain | `PRODUCTION_DNS_VALIDATION` |
| mobile | `DEVICE_VALIDATION` |

A passing static check is not evidence that one of these capabilities is live.
It merely proves this delivery did not add the claim. Evidence must be current,
owner-approved, and tied to the exact public wording before this contract is
changed.
