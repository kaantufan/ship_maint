# Open sign-up (Free plan) — client contract

Backend is implemented; this is what the SPA and landing page may rely on.
Base path: `/api/v1` (the unversioned `/api/...` alias behaves identically).
All errors use the standard envelope `{ "success": false, "error": { "code", "message" } }`
(plus an optional top-level `details`). Every endpoint below is public (no auth).

## 1. `GET /register/config`

Which sign-up copy to show. Never cached (`Cache-Control: no-store`), not counted against
the sign-up rate limits, reveals nothing else.

```json
{ "success": true, "data": { "mode": "open", "plan": "free" } }
```

| `mode`       | `plan`         | Meaning                                                              |
|--------------|----------------|----------------------------------------------------------------------|
| `disabled`   | `null`         | No public sign-up. `POST /register` answers 403 `REGISTRATION_DISABLED`. |
| `evaluation` | `"evaluation"` | Sign-up, verify e-mail, **wait for admin approval**, 30-day trial.   |
| `open`       | `"free"`       | Sign-up, verify e-mail, workspace is **active at once**, permanent Free plan (3 users, 1 facility, 250 MiB, 25 AI assists/month). |

If the call fails, treat it as `evaluation` (the conservative copy) or hide the form.

## 2. `POST /register`

Request body (exact keys only; any other key → 400 `INVALID_REGISTRATION`):

```json
{
  "companyName": "North Star Shipping",
  "name": "Owner Name",
  "subdomain": "north-star-shipping",
  "email": "owner@example.com",
  "turnstileToken": "…",
  "acceptedTerms": true,  "termsVersion": "2026-08-24",
  "acceptedPrivacy": true, "privacyVersion": "2026-08-24",
  "marketingConsent": false
}
```

No `plan` field is accepted: the server picks the plan from its mode.

No password is collected at sign-up (2026-12-15). A `password` key from an older client is
still accepted and ignored (no policy check, never stored); the owner sets the password
from the verification link (section 4).

### Outcomes

| HTTP | `error.code` | When | Client action |
|------|--------------|------|---------------|
| 202 | — | Accepted. **Also returned for every duplicate** (workspace code taken, e-mail already used, any race). | Show "check your e-mail". |
| 400 | `EMAIL_UNDELIVERABLE` | The address cannot receive mail. Nothing was created. | Inline error on the e-mail field; user can correct and resubmit. |
| 400 | `INVALID_REGISTRATION` | Bad shape, unknown key, name/company length. | Generic form error. |
| 400 | `INVALID_ORGANIZATION_CODE` | Workspace code invalid or reserved. | Field error. |
| 400 | `LEGAL_CONSENT_REQUIRED` | Missing/stale terms or privacy acceptance. | Re-show consent. |
| 400 | `TURNSTILE_FAILED` | Bot check failed. | Re-run the widget. |
| 403 | `REGISTRATION_DISABLED` | Mode is `disabled`. | Hide the form. |
| 429 | `REGISTRATION_RATE_LIMITED` | Per-IP / per-e-mail limiter (20 per 15 min per IP, 5 per 15 min per e-mail). | "Too many attempts, try later." |
| 429 | `REGISTRATION_TEMPORARILY_LIMITED` | **Global** hourly sign-up ceiling reached (`SELF_REGISTRATION_MAX_PER_HOUR`, default 30). Nothing was created. | "Registration is temporarily limited, please try again later." Not the user's fault. |
| 500 | `REGISTRATION_FAILED` | Unexpected failure. | Generic retry message. |

202 body (identical for first sign-up and every duplicate; never contains ids):

```json
{
  "success": true,
  "data": {
    "status": "PENDING_EMAIL_VERIFICATION",
    "delivery": { "status": "QUEUED", "accepted": false, "delivered": false, "inboxPlacement": "UNKNOWN" }
  },
  "message": "Registration received. Check your email to verify the account."
}
```

`EMAIL_UNDELIVERABLE` body. The reason is specific on purpose (it says nothing about
Neryth accounts); it sits in the top-level `details`:

```json
{
  "success": false,
  "error": { "code": "EMAIL_UNDELIVERABLE", "message": "This email address cannot receive mail. Check it and try again." },
  "details": { "reason": "DOMAIN_NOT_FOUND" }
}
```

`details.reason` is one of (from `backend/src/utils/emailDeliverability.ts`):

| reason | Suggested copy |
|--------|----------------|
| `INVALID_SYNTAX` | The address is not valid. (Mostly pre-empted by `INVALID_REGISTRATION`.) |
| `DISPOSABLE_DOMAIN` | Temporary/disposable addresses are not accepted; use a work address. |
| `DOMAIN_NOT_FOUND` | That domain does not exist; check for a typo. |
| `DOMAIN_NO_MAIL` | That domain does not accept e-mail. |
| `MAILBOX_NOT_FOUND` | That mailbox does not exist at the provider. |
| `PREVIOUSLY_BOUNCED` | Mail to this address bounced before; use another address. |

Unknown future reasons must fall back to the generic `message`.

## 3. `POST /register/resend-verification`

Body (exact keys): `{ "email", "subdomain", "turnstileToken" }`. Always answers the same,
whether or not a pending registration exists (the work is queued asynchronously):

```json
{ "success": true, "data": { "status": "QUEUED_IF_ELIGIBLE" },
  "message": "If a pending registration is eligible, a verification email will be queued." }
```
HTTP 202. Errors: 400 `INVALID_REGISTRATION` / `TURNSTILE_FAILED`, 403 `REGISTRATION_DISABLED`,
429 `REGISTRATION_RATE_LIMITED`. Works in both `evaluation` and `open` mode.

## 4. `POST /auth/verify-email` (the page the e-mail link opens)

Request `{ "token": "<token from the link>" }`. Since 2026-12-15 every self-registered owner
gets a one-time `setupToken` and sets the password with `POST /auth/set-password`
(`{ "setupToken", "password" }`), exactly like an invited user. `registrationOutcome: "ACTIVE"`
is no longer sent.

**Open mode — workspace is live; show the set-password form, then sign in:**
```json
{ "success": true, "message": "Email verified. Please set your password to complete registration.",
  "setupToken": "…", "expiresIn": 1800 }
```

**Evaluation mode — set the password now; approval is still pending:**
```json
{ "success": true, "active": false, "status": "PENDING_ADMIN_APPROVAL",
  "registrationOutcome": "PENDING_ADMIN_APPROVAL",
  "message": "Email verified. Your 30-day evaluation request is awaiting administrator approval.",
  "setupToken": "…", "expiresIn": 1800 }
```

**An invited user who already had a password** still gets
`{ "success": true, "active": true, "message": "…" }` and signs in.

**Invalid / expired / already used link** (HTTP 400, same body for all three, deliberately):
```json
{ "success": false, "error": { "code": "VERIFICATION_TOKEN_INVALID_OR_EXPIRED",
  "message": "Invalid or expired verification token" } }
```
A second click on a link that already worked is harmless (no state change) and lands here;
the SPA should word this as "This link was already used or has expired — try signing in,
or request a new link", not as a hard failure. Decide on `registrationOutcome`/`status`
first, then `active`, then `setupToken`, never on message text.

After setting the password, an open-mode owner signs in through the normal login (web and
mobile). There is no trial end and no expiry for the Free plan.

## 5. Plan codes and where the display data lives

A client may now see `free` anywhere a plan code appears (`company.plan`,
`subscription.planCode`, admin tenant list/filters). Full set: `free`, `evaluation`,
`basic`, `team`, `pro`, `enterprise`.

Display data is the shared commercial catalog, `shared/commercial/catalog.mjs` (runtime) /
`catalog.ts` (types), consumed by `frontend/src/config/subscriptionOffers.ts` and
`scripts/landing/build.mjs`. Offers are in this order; the new first entry is:

| offer `id` | `internalPlanCode` | `publicName` | users / facilities / storage / AI per month | `durationDays` | card |
|------------|--------------------|--------------|----------------------------------------------|----------------|------|
| `free`     | `free`             | Free         | 3 / 1 / 250 MiB / 25                         | `null` (never expires) | no |
| `evaluation` | `evaluation`     | Free Evaluation | 2 / 1 / 250 MiB / 25                      | 30             | no |
| `starter`  | `basic`            | Starter      | 2 / 1 / 250 MiB / 100                        | `null`         | yes |
| `team`, `pro`, `enterprise` | same | Team, Pro, Enterprise | unchanged                       |                |     |

Notes for the frontend/landing work:
- **Array order changed**: `free` is now index 0, `evaluation` index 1. Anything that uses
  positional access (`COMMERCIAL_OFFERS[0]` meaning evaluation) must look up by `id`.
  `build.mjs` already does. `subscriptionOffers.ts#availableUpgradeOffers` filters
  `id !== 'evaluation'` and `index > currentIndex`: that is correct for `free`, `evaluation`
  and every paid plan, but for an **unknown** plan code (`currentIndex = -1`) it would now
  list `free` as an upgrade, so also exclude `id === 'free'` there.
- `price` is `null` and `pricingAvailability` is `'announced_later'` for every offer
  including `free`; `PAID_CHECKOUT_ENABLED` stays `false`.
- i18n: `planNameKey('free')` resolves to `subscription.plan.free` — that key must exist in
  all 11 locales (`planNameKey` falls back to `subscription.plan.unknown` otherwise).
- Free `publicClaims` (English, ≤180 chars): "Free plan with no card and no time limit; verify
  your email and start right away." / "Larger teams and more facilities move to a paid plan;
  paid checkout is not active yet."
- Plan limits are enforced server-side: the 4th user returns 403 `USER_LIMIT_REACHED`, a
  2nd facility 403 `FACILITY_LIMIT_REACHED`. An admin can move a tenant to a higher plan.
