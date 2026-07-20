# Email Deliverability Read-only Evidence Audit

Date: 2026-07-18
Evidence window: 2026-07-18 08:51-09:15 UTC
Mode: read-only; no send, draft, mailbox mutation, DNS change, provider change, production configuration change, deployment, or live database access

## Executive decision

**NO-GO for any claim that production email delivery or Gmail inbox placement is validated.**

The running production containers submit through `smtp.gmail.com:587`, with a
configured `From` domain of `gmail.com`. A safe parsed-mailbox comparison on the
host confirmed that the SMTP authentication mailbox and configured From match
at both exact-address and domain level; neither mailbox value was emitted. The
remaining identity issue is that production uses the provider-controlled
`gmail.com` domain instead of a Neryth-controlled branded sending domain, and
there is no received-message evidence. The deployed email module is also older
than the current branch: it does not implement the branch's explicit reply-to/
envelope sender policy, canonical submission states, provider event adapter,
or redacted logging contract.

Public SPF, MX, and DMARC records exist for `gmail.com` and `neryth.com`, but no
received message was available to prove SPF, DKIM, DMARC, or identifier
alignment. Record presence is therefore not treated as authentication success.
The connected Gmail account returned no recent Neryth candidate in All Mail,
Spam, or Sent and is not proven to be the intended controlled recipient mailbox.

## Scope and safety controls

- Gmail connector operations were limited to `get_profile` and narrowed
  `search_emails` calls. No message body, thread, attachment, or raw MIME was
  read because the shortlist was empty.
- No Gmail send, draft, label, archive, Trash, or delete operation was called.
- Production access used `ssh neryth` and emitted allowlisted configuration
  fields, presence/match booleans, container timestamps, and aggregate log
  counts only.
- No mailbox local-part, recipient, subject, message body, IP address, provider
  message ID, opaque ID, token, or credential is included in this report.
- DKIM selectors were not guessed or scanned. Neither effective configuration
  nor received headers supplied an exact selector candidate.
- DNS and official-document queries were public and read-only.

## Dated evidence and commands

Command inventory (all executed during the evidence window above):

- Gmail: `gmail_get_profile`, then `gmail_search_emails` with the exact public-
  term queries listed in the mailbox section below; maximum 20 results per
  search. No mailbox local-part was used.
- DNS: `dig +time=3 +tries=1 +short TXT|MX` for `gmail.com`,
  `_dmarc.gmail.com`, `_spf.google.com`, `neryth.com`,
  `_dmarc.neryth.com`, and `_spf.mx.cloudflare.net`.
- Production config: `ssh neryth` plus remote `docker inspect` piped into an
  allowlist projector; the remote pipeline emitted only domains, transport
  fields, presence booleans, and equality booleans.
- Production logs: `ssh neryth` plus remote
  `docker logs --since 720h ... | awk` aggregate counters using the exact safe
  match categories listed below. The pipeline never returned matching log
  lines.
- Production static-asset marker scan: remote boolean/count searches inside
  `/srv/app`; no asset content was returned.

### Gmail mailbox surface

At 2026-07-18 08:51 UTC:

- `gmail_get_profile`: connected; account domain `gmail.com`. The connector does
  not establish that this is the team-owned placement-test mailbox.
- Initial exact queries:
  - `in:anywhere newer_than:365d {from:(neryth.com) to:(neryth.com) subject:(Neryth) "Neryth"}`;
  - `in:spam newer_than:365d {from:(neryth.com) subject:(Neryth) "Neryth"}`;
  - `in:sent newer_than:365d {to:(neryth.com) subject:(Neryth) "Neryth"}`.
- Refined public Neryth/support query set:
  - `in:anywhere newer_than:365d {from:(neryth.com) to:(neryth.com) subject:(Neryth) subject:(support)}`:
    0 results.
  - `in:spam newer_than:365d {from:(neryth.com) subject:(Neryth) subject:(support)}`:
    0 results.
  - `in:sent newer_than:365d {to:(neryth.com) subject:(Neryth) subject:(support)}`:
    0 results.
- Every initial query also returned 0 results; no page token was returned.
- Raw MIME reads: 0.

Consequence: Gmail folder placement, `Authentication-Results`, From,
Return-Path, Reply-To, DKIM `d=`/`s=`, Message-ID domain, and received timestamp
remain **UNKNOWN**. This is an evidence gap, not proof of a delivery failure.

### Effective production configuration

At 2026-07-18 08:52-09:15 UTC, safe projections from
`neryth-backend-1` and `neryth-worker-1` showed the same transport configuration:

| Field | Redacted effective evidence |
|---|---|
| SMTP host | `smtp.gmail.com` |
| SMTP port | `587` |
| SMTP secure | `false` (port 587 STARTTLS mode is expected by Google; no live TLS transcript was captured) |
| Provider | Google Gmail SMTP, inferred from the effective hostname |
| Provider account type / region | Unknown |
| Configured From domain | `gmail.com` |
| Configured Reply-To | Unset |
| Configured Envelope-From | Unset |
| SMTP user | Present; mailbox-shaped |
| SMTP password | Present |
| SMTP user equals configured From | `true`, using parsed exact mailbox comparison |
| SMTP user domain equals configured From domain | `true` |
| Delivery webhook env | Absent; effective provider-event monitoring not enabled |

The live backend image contains a legacy email module that passes only `from`
plus caller options to Nodemailer. It does not reference
`EMAIL_ENVELOPE_FROM`, and it logs legacy recipient/subject/message identifiers
on send. No such content was emitted during this audit. Because the live module
does not set an explicit envelope sender, only a received raw header can decide
the actual Return-Path and SPF identity after Google processing.

The current worktree implements a stricter sender policy, explicit envelope
handling, canonical submission states, redacted logging, and a disabled-by-
default webhook. Those are **source-only findings**: the local and production
HEAD revisions differ.

### Production static-asset marker scan

This was a static artifact check, not a rendered UI test. The non-sensitive
acceptance markers searched exactly were:

1. `Inbox or Spam/Junk placement is not confirmed` — SMTP acceptance does not
   establish folder placement.
2. `Resending does not guarantee inbox delivery` — resend is not a delivery
   guarantee.
3. `does not prove inbox placement` — provider delivery remains narrower than
   inbox placement.

The scan also counted the case-insensitive token `spam`. Results were 0/3 exact
markers and 0 `spam` tokens in deployed assets. Current source contains the
corresponding semantics under
`accessManagement.invitation.explanation.smtpAccepted`,
`accessManagement.invitation.noGuarantee`,
`accessManagement.invitation.truthGuidance`, and
`accessManagement.invitation.spamGuidance`. Because no equivalent production
screen was rendered and inspected, absence of these exact static markers is not
proof that every equivalent warning is absent from the rendered product.

### Aggregate runtime log evidence

The backend and worker containers both started at approximately
2026-07-17 12:27:44 UTC. Aggregate searches used a 720-hour query window, but
coverage cannot predate each current container's start.

Safe aggregate match categories and regex strings were:

- accepted: `Email submission accepted by transport|Email sent:`;
- rejected/failed: `Email submission rejected by transport|Email transport submission failed|Email send failed`;
- job completed: `Email submission job completed|Email worker job completed`;
- job failed: `Email submission job failed|Email worker job failed|Email worker submission boundary failed|Email worker runtime error|Email worker job stalled`;
- provider delivered marker: `PROVIDER_DELIVERED|provider reported delivery|email delivery event`;
- complaint/bounce marker: `COMPLAINED|BOUNCED|complaint|bounce`.

Only category counts were returned; matching log lines were not emitted.

| Container | Accepted/sent | Rejected/failed | Provider delivered | Complaint/bounce |
|---|---:|---:|---:|---:|
| backend | 0 | 0 | 0 | 0 |
| worker | 0 | 0 | 0 | 0 |

Zero events mean there is no current-container evidence of submission or
provider delivery. They do not establish a historical zero and do not prove
the transport is broken.

### Public DNS snapshot

Queries were run at 2026-07-18 08:55 UTC with `dig +short`.

#### Effective configured From domain: `gmail.com`

- MX: Google Gmail inbound hosts were present.
- SPF: `v=spf1 redirect=_spf.google.com`; the redirected record currently
  authorizes Google IPv4/IPv6 ranges and ends in softfail. Network ranges are
  intentionally omitted from this report.
- DMARC: `v=DMARC1; p=none; sp=quarantine; rua=mailto:[redacted]@google.com`.
- DKIM: not queried because no exact selector was supplied by config or a
  received header. No blind selector scan was performed.

These records are consistent with the public Gmail domain. The parsed SMTP auth
mailbox and configured From match, but DNS presence still does **not** prove
how Google processes or signs a submitted message. A received header remains
decisive.

#### Organizational domain: `neryth.com`

- MX: `route1.mx.cloudflare.net`, `route2.mx.cloudflare.net`, and
  `route3.mx.cloudflare.net`.
- SPF: `v=spf1 include:_spf.mx.cloudflare.net ~all`; the included record
  authorizes Cloudflare mail-routing networks. Network ranges are omitted.
- DMARC: `v=DMARC1; p=none; rua=mailto:[redacted]@neryth.com; adkim=r; aspf=r; pct=100`.
- DKIM: not queried; no active production provider/header supplied a selector.

The `neryth.com` SPF record authorizes Cloudflare email routing. It does not, by
record presence alone, establish authorization for the current Gmail SMTP
submission path. Production is not currently configured with a `neryth.com`
From domain, so these organizational records cannot validate the observed
sender identity.

## Official current requirements and limits

- Google requires all senders to Gmail to use SPF or DKIM, TLS, valid forward
  and reverse DNS, RFC 5322 formatting, and a low reported spam rate. Bulk
  senders must use SPF and DKIM, publish DMARC, and align the From domain with
  either SPF or DKIM: <https://support.google.com/mail/answer/81126>
- Google's FAQ says non-compliant traffic can be rejected or placed in spam and
  documents authentication/alignment enforcement:
  <https://support.google.com/mail/answer/14229414?hl=en>
- Google's official app configuration identifies `smtp.gmail.com`, TLS on port
  587, and a Google Workspace Gmail SMTP daily limit of 2,000 messages; account
  class and applicable production quota were not visible here:
  <https://support.google.com/a/answer/176600?hl=en>
- For a personal Gmail account, Google separately documents more than 500
  recipients in one email and more than 500 emails in one day as sending-limit
  conditions, with sending generally restored within 1-24 hours:
  <https://support.google.com/mail/answer/22839?hl=en>

## Go/no-go gate matrix

| Gate | Status | Decisive evidence |
|---|---|---|
| SPF pass and aligned | **UNKNOWN** | Parsed SMTP auth and From identities match, and public policies exist, but no received `Authentication-Results` or actual Return-Path exists. |
| DKIM pass and aligned | **UNKNOWN** | No received header and no evidence-backed selector/signing domain. |
| DMARC pass and aligned | **UNKNOWN** | DMARC records exist; no received `dmarc=pass` or aligned identifier. |
| Provider accepted | **UNKNOWN** | Current-container accepted/sent count is zero; no provider event or redacted provider ID. |
| Provider delivered | **UNKNOWN** | Webhook/provider adapter is not active in production and there is no delivery event. |
| Gmail placement sample | **UNKNOWN** | Narrow All Mail/Spam/Sent searches returned zero candidates in an unverified recipient account. |
| Application provider-event callback monitoring | **FAIL** | Production webhook env/provider adapter is absent, so bounce/complaint callbacks are not monitored by the application. |
| External complaint-rate dashboard / Postmaster evidence | **UNKNOWN** | Google Postmaster Tools or an equivalent provider dashboard was not accessed under current authority. |
| Truthful rendered production warning | **UNKNOWN** | Exact required source markers were absent from deployed static assets, but an equivalent production UI was not rendered and verified. Current branch is PASS source-only. |

Overall: **NO-GO**. No deliverability-improvement or inbox-placement claim is
supported.

## Root causes and prioritized remediation

### P0 - Establish a domain-controlled branded production identity

1. The parsed SMTP auth mailbox and configured From already match. Choose the
   contracted transactional provider/account and move the production From
   identity from provider-controlled `gmail.com` to a Neryth-controlled branded
   domain.
2. Prefer a controlled `neryth.com` sender and a dedicated bounce/return-path
   subdomain, with a monitored Reply-To where the workflow requires replies.
3. Obtain the provider's exact domain-authentication instructions and selector
   names before touching DNS. Update the single SPF policy and publish only the
   evidence-backed DKIM/return-path records.

### P0 - Release the hardened email boundary before live testing

1. Reconcile the running image with the reviewed branch implementation.
2. Run release gates, commit an immutable release SHA, deploy that exact SHA in
   an authorized window, and verify the running image.
3. Confirm production logs no longer expose recipient local-parts, subjects, or
   raw provider identifiers.

### P1 - Collect decisive authentication and placement evidence

After sender/provider approval, send a minimal matrix only to team-controlled
Gmail, Microsoft, and optional custom-domain mailboxes. For at most 1-3
shortlisted messages, record a sanitized header projection:

- folder/label and UTC timestamp;
- SPF/DKIM/DMARC results;
- From, Return-Path, Reply-To domains;
- DKIM `d=` and `s=`;
- Message-ID domain;
- provider accepted/delivered state with opaque identifiers redacted.

### P1 - Add complaint/bounce monitoring

Select the provider-native event adapter, independently review its signature
verification and replay controls, then enable the canonical webhook only after
valid/stale/replay/malformed fixture gates pass. Register the approved sending
domain in Google Postmaster Tools and define an owner and alert threshold for
spam/complaint rate. Do not claim compliance from an empty dashboard.

The canonical adapter must relay the Neryth-issued opaque `deliveryId` from the
submitted Message-ID. It must not send a plain tenant identifier. The
server-only `EMAIL_DELIVERY_CORRELATION_SECRET` must remain distinct from the
adapter-facing webhook HMAC key so the adapter cannot mint tenant scope.
Rotate this key with a bounded overlap: mint only with the current key and
temporarily verify with `EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS` for the
provider's documented maximum delayed-event window. Removing the previous key
too early can discard late complaints from already-sent Message-ID tokens.

The forward complaint-suppression migration backfills the durable user marker
from any existing tenant/company-matched `COMPLAINED` invitation history and
cancels only PENDING/PROCESSING siblings as `DROPPED`; historical SENT rows keep
their actual delivery state.

### P2 - Harden DMARC after clean evidence

Keep aggregate reporting active, verify every legitimate sender, then stage
DMARC from monitoring toward quarantine/reject with an explicit rollback plan.
Do not tighten policy while legitimate traffic paths remain unknown.

## Actions requiring explicit user authorization

No action below was performed:

1. Select or change the SMTP/provider account and sender domain.
2. Change any SPF, DKIM, DMARC, MX, return-path, or tracking DNS record.
3. Change production `EMAIL_FROM`, `EMAIL_REPLY_TO`,
   `EMAIL_ENVELOPE_FROM`, SMTP credentials, or webhook configuration.
4. Deploy the hardened branch/image or restart production services.
5. Send controlled placement messages to team-owned mailboxes.
6. Read raw MIME for the resulting 1-3 shortlisted messages.
7. Access or configure provider event dashboards or Google Postmaster Tools.
8. Enable provider events or process a production delivery callback.

## Secret scan

The final report was scanned for private keys, bearer/token assignments,
credential assignments, webhook-secret values, long opaque tokens, email
local-parts, and IP literals. Expected public domains, documentation URLs,
boolean credential-presence statements, and redacted placeholders are the only
matching evidence retained. No secret value is present.

## Final status

**READ-ONLY AUDIT COMPLETE / EXTERNAL VALIDATION NO-GO.** DNS and production
configuration are reachable, but decisive received-header, provider-event,
controlled-placement, and rendered production-UI evidence are not green.
Application callback monitoring is FAIL; external complaint-rate dashboard
evidence is UNKNOWN. Further progress requires explicit authorization for the
actions listed above.
