# Email Deliverability External Validation Packet

Date: 2026-07-17

## Purpose and current boundary

The local implementation can prove that an email submission was queued,
accepted or rejected by the configured transport, and later updated through a
verified delivery event. It cannot prove inbox placement, message reading, or
sender reputation by itself.

No production mailbox, DNS zone, SMTP provider, provider webhook, seed message,
or live database was accessed while preparing this packet. The delivery webhook
must remain disabled until the provider-specific adapter and the external
evidence below are approved.

## Evidence still required

### 1. Redacted Gmail `Show original` evidence

Collect one message that reached Spam/Junk and, if available, one comparable
message that reached Inbox. Preserve the field names and domains but redact
mailbox local-parts, IP addresses, opaque IDs, tokens, and message contents.

Required fields:

- `From`, `Reply-To`, `Return-Path`, and the domain portion of `Message-ID`
- Gmail's SPF, DKIM, and DMARC results from `Authentication-Results`
- DKIM `d=` signing domain and `s=` selector
- the aligned envelope/return-path domain used by SPF
- the visible sending domain and the provider name
- the ordered `Received` hop domains, with IP addresses redacted
- Gmail's displayed delivery classification and timestamp

Do not attach the complete raw message until secrets, recipient addresses,
tokens, and message body content have been removed.

### 2. Effective production sender configuration

Capture the effective values from the running backend and email worker without
printing credentials:

| Setting | Evidence | Required property |
|---|---|---|
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` | provider hostname and transport mode | matches the contracted provider |
| `SMTP_USER` / `SMTP_PASS` | presence only | non-empty; values remain secret |
| `EMAIL_FROM` | full sender mailbox | organizational domain controlled by Neryth |
| `EMAIL_FROM_NAME` | display name | stable and non-deceptive |
| `EMAIL_REPLY_TO` | mailbox or intentionally empty | monitored when configured |
| `EMAIL_ENVELOPE_FROM` | envelope domain | SPF/DMARC alignment is documented |
| provider region/account | redacted account reference | approved production account |

The application now fails closed on an invalid sender policy. That does not
replace proof that the effective production values are aligned with DNS and the
provider account.

### 3. DNS authentication snapshot

For the actual `EMAIL_FROM` and envelope domains, collect dated authoritative
DNS output for:

- the single effective SPF policy and every included sender
- every active DKIM selector published by the chosen provider
- the `_dmarc` policy, alignment modes, reporting addresses, and percentage
- MX records for any monitored reply or bounce mailbox
- provider-required return-path or tracking CNAME records

Record whether a test message reports `spf=pass`, `dkim=pass`, and `dmarc=pass`
with identifier alignment. DNS presence alone is not sufficient; the received
header result is the decisive evidence.

### 4. Provider event adapter evidence

No provider-native adapter is selected in this branch. The internal endpoint is
disabled by default and accepts only Neryth's canonical signed event contract:

- endpoint: `POST /api/v1/email-delivery/events`
- content type: `application/json`; no content encoding; maximum 64 KiB
- timestamp header: `x-neryth-email-timestamp` as ten Unix-second digits
- signature header: `x-neryth-email-signature` as `v1=<64 lowercase hex>`
- HMAC input: `neryth-email-event-v1\n` + timestamp + `\n` + exact raw body
- HMAC algorithm: SHA-256 with a dedicated 32+ byte secret
- accepted clock window: 300 seconds old to 60 seconds in the future
- `deliveryId`: Neryth-issued 87-character opaque correlation token copied
  from the submitted Message-ID; plain `companyId` is not accepted
- correlation authenticity: a second server-only
  `EMAIL_DELIVERY_CORRELATION_SECRET` signs the encoded tenant/outbox scope;
  it must never be disclosed to or reused by the provider adapter
- rotation overlap: new submissions use the current correlation key while
  `EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS`, when set, verifies already-sent
  Message-ID tokens. Keep the previous key only for the documented maximum
  callback/complaint window, then remove it; it must be distinct from every
  webhook, JWT, admin, and current correlation key

Before enabling it, provide:

- the chosen provider and its official event/signature documentation
- an adapter mapping provider events to delivered, deferred, bounced, dropped,
  and complained without accepting tenant identity from the provider payload
- proof that the adapter only relays the Neryth-issued opaque delivery token
  and cannot mint one with its canonical-webhook signing key
- proof that the adapter verifies the provider's native signature before it
  signs the canonical Neryth event
- redacted signed fixtures for valid, stale, replayed, malformed, and invalid
  transition cases
- an idempotency/replay test using the provider event ID
- a current-to-previous correlation-key rotation rehearsal proving old delayed
  callbacks remain verifiable and new tokens cannot be minted with the old key
- a rollback procedure that sets `EMAIL_DELIVERY_WEBHOOK_ENABLED=false`
- an audited re-consent policy and product workflow for clearing recipient
  complaint suppression; manual SQL and unaudited marker clearing are forbidden

Do not send a provider-native payload directly to the canonical endpoint unless
its signature and schema exactly match this contract.

### 5. Controlled placement test

After the sender, DNS, and provider adapter are approved, send a small controlled
test matrix to mailboxes owned by the team:

- Gmail consumer mailbox
- Microsoft consumer or Microsoft 365 mailbox
- one custom-domain mailbox, if that is part of the target customer profile

For each message record submission state, provider state, final mailbox folder,
authentication results, and whether the recipient marked it as Spam. Do not use
customer addresses for this validation.

## Approval gates

All of the following must be true before enabling provider events or claiming
deliverability improvement:

- production sender and envelope configuration is captured and aligned
- received headers show SPF, DKIM, and DMARC passing with the intended identity
- the provider-native adapter has an independent security review
- signed event fixtures pass and replay/invalid transitions fail closed
- the controlled mailbox matrix is recorded with Inbox and Spam/Junk outcomes
- UI and support language continues to say that resend/submission is not an
  inbox-delivery guarantee
- an explicit production change authorization and rollback window exist

Passing these gates improves authentication and observability; it still cannot
guarantee that every future message avoids Spam/Junk. Inbox placement remains a
mailbox-provider decision influenced by authentication, domain/IP reputation,
recipient engagement, complaint rate, sending volume, and message content.
