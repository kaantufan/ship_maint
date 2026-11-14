# 13 — Open sign-up, Free tier and e-mail readiness: design

Date: 2026-11-14. Owner request: open public registration with a permanent Free tier (no paywall yet), make e-mail sending production-ready, do not send to addresses that do not exist, check every connected service, then deploy. This document is the agreed design; implementers follow it and report deviations.

## 1. Facts found (production, read-only)

| Fact | Evidence |
|---|---|
| Registration is in `evaluation` mode: sign-up → e-mail verification → **manual platform-admin approval** → 30-day trial that expires and locks the tenant. | `config/selfRegistration.ts:9,33-54`; `subscriptionLifecycleService.ts:311-337,530-656,1089`; `routes/admin.ts:452` |
| There is no free tier. Plans are free-text codes (`evaluation`, `basic`, `team`, `pro`, `enterprise`), limits in one table. No enum, so no enum migration. | `services/planDefinitions.ts:14-50`; `shared/commercial/catalog.*`; `schema.prisma` (`Company.plan`, `Subscription.planCode`) |
| All mail is nodemailer SMTP through one function, `sendMail()`. Two transports: `default` (`SMTP_*`) and `sendgrid_invitation`. Registration verification and invitations use the invitation profile. | `config/email.ts:171-211,407` |
| **The SendGrid account rejects authentication: `451 Authentication failed: Maximum credits exceeded`.** Verification and invitation mail therefore cannot be delivered today: 139 of 141 invitation rows are dead-lettered (135 `EMAIL_SUBMISSION_EXHAUSTED`). | SMTP `verify()` from the API container; `notification_outbox` counts |
| The `default` transport is Gmail SMTP with a `@gmail.com` sender; authentication works. Password-reset and procurement mail go out this way. | SMTP `verify()`; outbox `SENT` rows |
| No SendGrid delivery event has ever been stored (`email_delivery_events` is empty) → no bounce feedback exists. | row count |
| Outbound TCP 25 from the host is open. | banner from two Google MX hosts |
| Address checks at input are syntax/normalisation only; an MX helper and a 362-domain disposable list exist but are dead code. | `utils/emailCanonicalization.ts`, `utils/emailValidation.ts`, `utils/emailVerifier.ts` |
| A repeated e-mail with a different workspace returns 500 (`EVALUATION_ALREADY_CLAIMED` uncaught) — an enumeration oracle. Rate limits are in-memory; no global sign-up cap. | `subscriptionLifecycleService.ts:127`; `registration.ts:224-234`; `middleware/registrationRateLimit.ts` |

## 2. Decisions

### 2.1 Registration mode `open`
- `SELF_REGISTRATION_MODE` gains the value `open`. `disabled` and `evaluation` keep their exact current behaviour.
- In `open` mode a sign-up creates the tenant on plan **`free`**; clicking the verification link **activates** it (company `status:'active'`, `isActive:true`, owner active, subscription `ACTIVE`, `trialEndsAt = null`, `subscriptionEndDate = null`) with no admin approval and no review e-mail to the operator. The hourly lifecycle job, `tenantResolver`, `userAuthorizationVersion` and `mobileAccountAccessService` must treat a `free` tenant as non-expiring.
- New public endpoint `GET /api/v1/register/config` → `{ "success": true, "data": { "mode": "disabled" | "evaluation" | "open", "plan": "evaluation" | "free" | null } }` so the sign-up page shows the right copy. No other information.
- The verification response tells the client whether the account is ready (`open`) or waiting for approval (`evaluation`); the SPA shows "your workspace is ready — sign in" in the first case.
- `EVALUATION_ALREADY_CLAIMED` (and its `open` equivalent) maps to the same generic 202 as every other duplicate.
- A global ceiling on new sign-ups per hour (database count, so it holds across processes and restarts), env `SELF_REGISTRATION_MAX_PER_HOUR`, default 30; over the ceiling the endpoint answers with a clear "try again later" error. This is the one new knob: it bounds mail volume and tenant creation during an abuse burst.

### 2.2 Plan `free`
| | free | (for comparison) evaluation |
|---|---|---|
| Users | 3 | 2 |
| Facilities / vessels | 1 | 1 |
| Storage | 250 MB | 250 MB |
| AI assists / month | 25 | 25 |
| API access | no | no |
| Expiry | never | 30 days after approval |

Present in `planDefinitions`, the commercial catalog (id `free`, internal code `free`), the admin validators (which must also accept `evaluation`), the plan labels in all 11 locales, the admin tenant pages, and the landing pricing page. A pilot company that needs more seats or vessels is moved to a higher plan from the admin panel — no payment flow is involved. Paid checkout stays off (`PAID_CHECKOUT_ENABLED=false`).

### 2.3 E-mail deliverability gate (do not send to addresses that cannot receive)
One module, `backend/src/utils/emailDeliverability.ts`:

```ts
export type EmailDeliverabilityReason = 'INVALID_SYNTAX' | 'DISPOSABLE_DOMAIN' | 'DOMAIN_NOT_FOUND' | 'DOMAIN_NO_MAIL' | 'MAILBOX_NOT_FOUND' | 'PREVIOUSLY_BOUNCED';
export async function checkEmailDeliverability(address: string): Promise<{ ok: true } | { ok: false; reason: EmailDeliverabilityReason }>;
```

Checks, in order, each fail-open on anything that is not a definitive negative:
1. Syntax (existing canonicaliser).
2. Disposable domain (existing list).
3. Domain can receive mail: MX lookup; no MX → A/AAAA fallback (RFC 5321); null MX (`.`) or NXDOMAIN → reject. DNS timeout / SERVFAIL → allow. Results cached in memory with a bound and TTL.
4. Previously hard-bounced: an earlier `bounce`/`dropped` delivery event for the same address → reject (use the existing delivery-event data if an indexed lookup is possible; otherwise a small suppression table + migration).
5. Mailbox probe (SMTP `RCPT TO`, no message is sent) — **only when the MX host belongs to an allow-list of large providers** (Google, Microsoft, Yahoo, Apple iCloud, Yandex, Zoho, Proton, Mail.ru, GMX/Web.de). Reason: probing an arbitrary MX from the application server would disclose the origin IP to anyone who registers with a domain they control, defeating the Cloudflare front. Only a definitive `550 5.1.1`-class "no such user" rejects; timeouts, greylisting, 4xx, catch-all and policy blocks allow. Behind `EMAIL_MAILBOX_PROBE_ENABLED` (default off; on in production), 8 s total budget, cached.

Used in two places: at input (registration, invitation, e-mail change → immediate, specific validation error; this reveals nothing about Neryth accounts) and inside `sendMail()` as the last line of defence (non-retryable rejection → the outbox row is dropped, not retried).

Researched alternative: `reacherhq/check-if-email-exists` (Rust service; AGPL-3.0 or commercial licence; needs outbound port 25; cannot classify catch-all domains). Not adopted now: it adds a service to operate, and run on the application host it has the same origin-IP disclosure problem without the allow-list. It remains an option as an off-host service if mailbox-level checks for arbitrary domains are wanted later.

### 2.4 Transport
- The code never silently "sends" through the JSON no-op transport in production: missing SMTP configuration fails at boot.
- Which transport production uses is an environment decision (section 3), not a code change. The invitation profile already supports `default`.

## 3. Production environment changes required at deploy (owner approval)

| Variable | Now | Proposed | Why |
|---|---|---|---|
| `SELF_REGISTRATION_MODE` | `evaluation` | `open` | open sign-up on the Free tier |
| `TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE` | unset → `sendgrid_invitation` | `default` | SendGrid has no credits; verification and invitation mail go through the working SMTP until a paid provider is in place |
| `SENDGRID_INVITATION_SMTP_ENABLED`, `SENDGRID_EVENT_WEBHOOK_ENABLED` | `true` | `false` | consistent with the above (re-enable together with a funded SendGrid account) |
| `EMAIL_MAILBOX_PROBE_ENABLED` | — | `true` | mailbox existence check for large providers |
| `SELF_REGISTRATION_MAX_PER_HOUR` | — | `30` | sign-up flood ceiling |

Known limit of the interim transport: Gmail SMTP sends from a `@gmail.com` address, is capped at roughly 500 recipients a day, and gives no bounce feedback. It is adequate for a single-company pilot, not for marketing-driven sign-up volume. The durable fix is a funded transactional provider with `neryth.com` domain authentication (the SendGrid domain authentication for `invites.neryth.com` already exists in DNS).

## 4. Out of scope (unchanged decisions)
Paywall/checkout; welcome and approval e-mails; wiring the 25 dead operational e-mail functions; Redis-backed rate limits; purge of expired pending tenants; outbox drain scaling. These stay in the backlog (11).
