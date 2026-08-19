# Customer Pilot Operating Envelope

This envelope applies to the first 3–5 Neryth customers.

## Included

- Production web/PWA at the deployed exact SHA.
- Tenant and facility scoped CMMS workflows.
- Document malware scanning and RAG quarantine.
- OpenAI-backed chat and embeddings.
- Six-hour encrypted backup, 30-minute owner-Mac pull/acknowledgement and five-minute production monitoring.

## Excluded

- Mobile app release claims.
- SendGrid or any paid email provider.
- Automated email delivery, password-reset delivery or invitation-delivery SLA.
- Hardware, sensors or Neryth-owned telemetry gateways.
- Sentry as a required availability control.
- General-availability, formal class approval or guaranteed prediction claims.

## Before each customer is activated

1. Execute the approved commercial/privacy/DPA paperwork outside the application.
2. Create the tenant and initial administrator through the controlled owner procedure.
3. Confirm facility assignments and deny-by-default roles.
4. Run a tenant-specific login, work-order and document/AI smoke without exposing another tenant.
5. Record support contact, backup freshness and production monitor receipt.
6. Explain that email workflows are disabled and credential recovery is owner-supported.

## Stop conditions

- monitor receipt missing or stale;
- encrypted off-site backup not committed;
- unhealthy database/Redis/ClamAV/backend/worker;
- non-zero failed queue above configured threshold;
- AI provider errors that make AI claims untrue;
- any tenant/facility isolation anomaly;
- missing customer legal/privacy approval.
