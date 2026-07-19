# SendGrid invitation provider runbook

## Scope and safety boundary

This integration is restricted to tenant-access invitations. Use a dedicated
SendGrid isolation boundary: preferably a Subuser, or an entire invitation-only
account when the selected plan has no Subusers. Its authenticated domain/stream
and Event Webhook must contain only invitation traffic. Mixed-stream event
delivery is not approved because it would expose unrelated provider events to
this adapter.
The adapter also enforces this boundary in code: a correctly signed callback
for any non-`TENANT_ACCESS_INVITATION` outbox row is rejected without a ledger
or delivery-state mutation.

The native callback is exactly
`POST /api/v1/email-delivery/providers/sendgrid`. It accepts signed raw JSON
only. `processed` is SMTP acceptance evidence, not inbox delivery. `delivered`
is provider delivery evidence and still does not prove Inbox versus Spam/Junk.

## Configuration and activation

1. Choose the isolation model before purchasing a plan. SendGrid documents
   Subusers as a Pro/Premier feature. Prefer a dedicated invitation Subuser on
   those plans. If the selected plan has no Subusers, the entire Neryth-owned
   SendGrid account must be reserved for invitation traffic; do not attach an
   account-wide webhook to an account that carries any other mailstream.
2. Create the dedicated Subuser/account stream, verified sender domain,
   invitation SMTP API key, and signed Event Webhook in SendGrid. The runtime
   key must use Custom Access with only the permission needed to send mail; do
   not store a Full Access setup key in Neryth. SendGrid displays a new API key
   only once, so place it directly in the approved production secret store.
   Never paste it into source, reports, chat, or shell history.
3. Authenticate a dedicated transactional subdomain. With SendGrid Automated
   Security enabled, copy the exact three provider-generated CNAME records;
   never invent, merge, or normalize those values. Keep the sending From domain
   aligned with the authenticated domain. Validate the provider resource after
   DNS propagation before enabling any application sender.
4. Configure the callback URL and obtain its base64 DER SPKI P-256 public key.
   Enable Signed Event Webhook and test the exact production callback while
   mail submission remains disabled. SendGrid places the signature in
   `X-Twilio-Email-Event-Webhook-Signature`; Neryth also requires the signed
   timestamp header and raw request bytes.
5. Set the `SENDGRID_INVITATION_SMTP_*` and `SENDGRID_EVENT_WEBHOOK_*` variables
   documented in `.env.production.example`. Use a dedicated 32+ byte
   `EMAIL_DELIVERY_CORRELATION_SECRET` that is not any provider or auth key.
6. Keep both enable flags false while DNS, sender authentication, and the
   credential-gated live acceptance/callback test are incomplete.
7. Production Compose forwarding is implemented and explicitly approved:
   all 11 SendGrid variables plus current/previous correlation secrets are
   forwarded to the backend service only. Defaults remain disabled/empty, and
   no credential is stored in Compose. Do not add provider variables to the
   frontend or any public build-time environment.
8. Enable the SMTP profile and webhook together. Startup validation rejects a
   one-sided or incomplete configuration.
9. Before enabling, record the activation UTC timestamp, the dedicated Subuser
   or invitation-only account decision, authenticated domain, Event Webhook ID,
   current verification-key
   fingerprint, and the fact that `PREVIOUS` is empty in the private release
   evidence. Never record the raw key, API key, correlation token, or address.

Official references, rechecked 2026-07-19:

- [Domain authentication](https://www.twilio.com/docs/sendgrid/api-reference/domain-authentication/authenticate-a-domain)
- [API keys and one-time display](https://www.twilio.com/docs/sendgrid/ui/account-and-settings/api-keys)
- [Signed Event Webhook security](https://www.twilio.com/docs/sendgrid/for-developers/tracking-events/getting-started-event-webhook-security-features)
- [Event Webhook setup and rolling 24-hour retry](https://www.twilio.com/docs/sendgrid/for-developers/tracking-events/getting-started-event-webhook)
- [Subuser plan availability](https://www.twilio.com/docs/sendgrid/api-reference/account-provisioning-api)

## Initial plan decision

For Neryth's current low-volume invitation stream, start with SendGrid's
60-day trial and reserve the whole account for invitations. The current trial
allows 100 messages per day, requires no card, includes one Event Webhook, and
uses a shared IP. Shared pools have third-party reputation risk, but SendGrid
also notes that they are advantageous at low volume because the IPs are already
warm. This gives the controlled placement matrix real provider evidence without
buying a cold dedicated IP prematurely.

Before the trial expires, the default recommendation is Essentials, currently
starting at USD 19.95/month, while keeping the whole account invitation-only.
Use Pro, currently starting at USD 89.95/month, only when a separately isolated
Subuser, EU regional sending, a dedicated IP, or another independently approved
mailstream makes that architecture necessary. A dedicated IP requires an
explicit warm-up and reputation-monitoring plan; Pro is not an automatic
deliverability upgrade for a sparse invitation stream.

The retired perpetual Free Plan and the newer pay-as-you-go Twilio Email product
are not substitutes for this release. Twilio Email is a separate API and does
not satisfy the implemented SendGrid SMTP plus signed Event Webhook contract.
Any paid upgrade remains a billing action requiring the owner's action-time
approval.

Current commercial references:

- [SendGrid Email API pricing and trial](https://www.twilio.com/en-us/products/email-api/pricing)
- [Shared versus dedicated IP guidance](https://help.twilio.com/articles/47358989916315)
- [Dedicated IP allocation and warm-up](https://www.twilio.com/docs/sendgrid/ui/account-and-settings/dedicated-ip-addresses)
- [Free Plan retirement](https://www.twilio.com/en-us/changelog/sendgrid-free-plan)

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
