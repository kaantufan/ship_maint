# SendGrid invitation provider runbook

## Scope and safety boundary

This integration is restricted to tenant-access invitations. Use a dedicated
SendGrid subuser and authenticated domain/stream whose Event Webhook contains
only that invitation traffic. Account-wide or mixed-stream event delivery is
not approved because it would expose unrelated provider events to this adapter.
The adapter also enforces this boundary in code: a correctly signed callback
for any non-`TENANT_ACCESS_INVITATION` outbox row is rejected without a ledger
or delivery-state mutation.

The native callback is exactly
`POST /api/v1/email-delivery/providers/sendgrid`. It accepts signed raw JSON
only. `processed` is SMTP acceptance evidence, not inbox delivery. `delivered`
is provider delivery evidence and still does not prove Inbox versus Spam/Junk.

## Configuration and activation

1. Create the dedicated subuser, verified sender domain, invitation API key,
   and signed Event Webhook in SendGrid.
2. Configure the callback URL and obtain its base64 DER SPKI P-256 public key.
3. Set the `SENDGRID_INVITATION_SMTP_*` and `SENDGRID_EVENT_WEBHOOK_*` variables
   documented in `.env.production.example`. Use a dedicated 32+ byte
   `EMAIL_DELIVERY_CORRELATION_SECRET` that is not any provider or auth key.
4. Keep both enable flags false while DNS, sender authentication, and the
   credential-gated live acceptance/callback test are incomplete.
5. New environment variables are not forwarded by production Compose yet.
   Changing `docker-compose.prod.yml` requires explicit human approval. Release
   remains blocked until that approval and exact variable-forwarding review.
6. Enable the SMTP profile and webhook together. Startup validation rejects a
   one-sided or incomplete configuration.
7. Before enabling, record the activation UTC timestamp, dedicated subuser,
   authenticated domain, Event Webhook ID, current verification-key
   fingerprint, and the fact that `PREVIOUS` is empty in the private release
   evidence. Never record the raw key, API key, correlation token, or address.

When credentials are unavailable, the real-provider release test is `SKIP /
BLOCKED_EXTERNAL_CREDENTIALS`; local fixture tests remain authoritative only for
signature and adapter behavior, not live provider delivery.

## Key rotation

For a verification-key rotation, first record the rotation start UTC and old
current-key fingerprint. Install the new key as `CURRENT`, move the old key to
`PREVIOUS`, deploy, then activate the new key at SendGrid. Record the provider
activation UTC and new fingerprint. Monitor previous-key matches during the
documented provider overlap. Remove `PREVIOUS` only after the provider overlap
has ended, the last previous-key callback UTC plus that overlap has passed, and
no legitimate callbacks use it; record the retirement UTC. If either verifier
key is suspected compromised, disable both the dedicated SMTP profile and
webhook, rotate the provider key, and investigate before reactivation.

Correlation-secret rotation is frozen for this release: mint with one fixed
current secret and keep `EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS` empty.
If a separately approved one-time transition is unavoidable, record the exact
UTC of the last token minted by the old secret and retain it as `PREVIOUS` until
that timestamp plus 180 days. A second rotation is forbidden before that
retirement timestamp. Do not remove or rotate both correlation secrets at once;
doing so makes legitimate delayed callbacks unresolvable. Recurring rotation
requires a future token `kid` plus bounded keyring design; it is not an operator
shortcut in this release.

## Rollback and drain

Disable dedicated invitation SMTP first so no new invitations enter the stream.
Allow already-submitted events to drain, then disable the webhook. Invitations
remain pending/deferred with `SENDGRID_INVITATION_SMTP_UNAVAILABLE`; there is no
fallback to the global SMTP profile. Never disable the webhook first while the
dedicated SMTP path is still submitting mail.

Record the sender-disable UTC. SendGrid currently retries each failing event at
increasing intervals for a rolling **24 hours**; use that full interval from
the last possible invitation event as the minimum drain window, and re-check
the [official retry documentation](https://www.twilio.com/docs/sendgrid/for-developers/tracking-events/getting-started-event-webhook)
before every production rotation. Drain is complete only after that provider
retry window has elapsed, there are no callbacks or previous-key matches during
the window, and every accepted callback still within the 180-day Neryth horizon is
either applied, permanently rejected with non-sensitive evidence, or explicitly
carried as an incident. Record the drain-complete UTC before disabling the
webhook. A verifier-compromise emergency stop is the only exception and must
create an incident record because callbacks may be sacrificed.

Observe only aggregate counts and hashed event identifiers. Do not log/store raw
payloads, recipient addresses, reasons, categories, unique arguments, SendGrid
IDs, correlation tokens, or full SMTP Message-IDs.
