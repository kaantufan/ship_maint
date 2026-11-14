# Neryth authentication audit (slice: AUTHN)

Branch `audit/full-system-audit-20261114` @ 53d6ee9f. Static analysis only, nothing sent to production. Read-only except this file.
Two local, offline micro-checks were run with the repo's own `bcryptjs@2.4.3` (details in AUTHN-02 and AUTHN-03). No secrets are reproduced here.

## 1. Flows map

| Client | Login | Credentials after login | Lifetime / rotation | Storage | CSRF |
|---|---|---|---|---|---|
| Tenant web (app.neryth.com shared host, or tenant host) | `POST /api/(v1/)auth/login` `routes/auth.ts:236`. Turnstile -> (shared host) `workspaceLoginService.prepare` -> optional `/select-workspace`; (tenant host) lock check -> bcrypt -> `generateLoginSession` | `access_token` JWT HS256 (claims: userId, companyId, role, authzVersion, securityVersion, type=user) + opaque 64-byte `refresh_token` (SHA-256 stored) | access 15 m (`config/index.ts:71`), refresh 7 d, rotated on every use under user-row lock, reuse revokes all (`authService.ts:633-813`). Device cap 3 (ADMIN 5) | cookies `HttpOnly; SameSite=Strict; Secure(prod); Domain=COOKIE_DOMAIN` (`auth.ts:138-162`); access token also returned in body and kept in memory by the SPA (`frontend/src/store/authStore.ts:399` partialize drops tokens) | double-submit `csrf-token` cookie, exact method+path exempt list (`middleware/csrf.ts:22`) |
| Platform admin (admin.neryth.com, god-dashboard) | `POST /auth/admin/login` (`adminAuth.ts:278`) -> password + Turnstile -> TOTP challenge (5 m JWT, aud/iss) -> `/admin/login/totp`, or recovery code, or trusted-device cookie | admin JWT HS256 (separate secret, iss/aud pinned, 5 m) + server-side `AdminSession` (idle 30 m, absolute 8 h) + refresh cookie, rotated with reuse detection (`adminSessionService.ts:60-185`) | access token in JS memory (`god-dashboard/src/stores/authStore.ts:25`); refresh/session cookies host-only, path `/api` | CSRF required on everything except `/admin/login` |
| Mobile (Expo) | workspace -> challenge -> login (`routes/mobile.ts:289-345`, `mobileAuthService.ts:368`) | opaque-envelope challenge, JWT access (15 m, iss/aud `neryth-api`/`neryth-mobile`), JWT refresh (30 d, generation counter + hash in `mobile_devices`) | refresh rotation with CAS; replay -> device revoked (`mobileAuthService.ts:711-775`) | `expo-secure-store`, `WHEN_UNLOCKED_THIS_DEVICE_ONLY` (`mobile/src/security/secureStore.ts:36`) | exempt only for 4 public mobile POSTs; every other `/api/v1/mobile/*` mutation must pass `resolveMobileAuth` (`csrf.ts:122-139`) |
| API key (`/api/external`) | `Authorization: Bearer gemi_<b64(companyId)>_<64 hex>` (`apiKeyAuth.ts:99`) | none (per-request) | optional `expiresAt`, per-key in-memory hourly bucket | bcrypt hash + plaintext 12-hex prefix | exempt by route tree |
| Socket.IO `/ws` | handshake `auth.token` (or `query.token`) = the user access JWT (`socketServer.ts:482`) | n/a | closed at JWT expiry, on revocation, authz change (`socketAuth.ts:205-243`) | n/a | n/a (token, no cookie) |
| SSE (`/notifications/stream`, AI stream) | `authenticate` at open (`notificationStream.ts:36`) | n/a | stream ended at access-token expiry and by `closeSSEForUser` | n/a | GET |
| God impersonation | admin `POST /admin/tenants/:id/impersonate` (MFA step-up + password re-confirm) -> one-time code in URL fragment -> `/auth/impersonation/exchange` (Redis GETDEL, 60 s) | impersonation JWT 15 m, re-checked against god admin row on each request (`middleware/auth.ts:225-250`) | | | |

Edge: Cloudflare -> Caddy -> backend (single container, port not published). Caddy rewrites `CF-Connecting-IP/X-Real-IP/X-Forwarded-For/X-Forwarded-Host` from `{client_ip}`/`{host}` (`Caddyfile:140-145`), accepts client-IP headers only from Cloudflare ranges, and aborts non-Cloudflare peers on the fixed hosts (`Caddyfile:164-180`). Express `trust proxy 1` plus a middleware that promotes `CF-Connecting-IP` to `req.ip` (`index.ts:64-77`).

## 2. Findings summary

| ID | Sev | Class | Component | One line |
|---|---|---|---|---|
| AUTHN-01 | High | Architectural risk (confirmed in code, asserted by a test) | `routes/auth.ts:279-331` | Shared-host login (the canonical prod host) has no per-account lockout; failures are never recorded |
| AUTHN-02 | Medium | Confirmed | `workspaceLoginService.ts:11,122-126` | Every shared-host login does 8 bcrypt-12 compares (~1.9 s CPU on the single JS thread) for any email |
| AUTHN-03 | Medium | Confirmed | `apiKeyScope.ts:44`, `apiKeyAuth.ts:164`, `apiKeys.ts:117,187` | bcrypt 72-byte truncation: only 18 of 64 secret hex chars are verified; 12 of them sit in plaintext in the DB |
| AUTHN-04 | Medium | Confirmed | `adminAuth.ts:278-396,632-696`; `auth.ts` | No durable audit record for platform-admin sign-in, failure or recovery-code use; tenant side has attempts only |
| AUTHN-05 | Medium | Architectural risk | tenant auth (whole) | No MFA for any tenant user incl. ADMIN/SUPER_ADMIN; `User.twoFactor*` columns are dead; CLAUDE.md claims TOTP |
| AUTHN-06 | Medium | Potential, needs verification | `backend/prisma/seed.ts:12-20,226-270`; `adminAuth.ts:925-1069` | Seed ships known platform-admin and demo credentials with no prod guard; admin TOTP enrolment is password-only trust-on-first-use |
| AUTHN-07 | Medium | Architectural risk | `routes/apiKeys.ts:67,104-130`, `apiKeyAuth.ts:193-200` | API keys outlive password change/logout/user deactivation, may never expire, and need no re-auth to mint |
| AUTHN-08 | Low | Confirmed | `auth.ts:433-463` | Account-state oracle before password check (COMPANY_INACTIVE / ACCOUNT_REJECTED / ACCOUNT_PENDING) |
| AUTHN-09 | Low | Architectural risk | `docker-compose.prod.yml:133`, `auth.ts:138`, `csrf.ts:86` | Auth cookies default to `Domain=.neryth.com`; double-submit CSRF is unsigned and not rotated at login |
| AUTHN-10 | Low | Architectural risk | `index.ts:64-77,232-268,433-460`, `Caddyfile:164-180` | Per-IP limiters are in-memory; `req.ip` trusts `CF-Connecting-IP` unconditionally; Cloudflare gate is IP-range only |
| AUTHN-11 | Low | Confirmed (design trade-off) | `adminAuth.ts:325-358` | "Remember device" login mints a fresh step-up with password only, so impersonation and tenant suspension skip TOTP for 7 days |
| AUTHN-12 | Low | Confirmed | `auth.ts:1005,1174`, `admin.ts:1076` | Re-auth endpoints (change-password/email, impersonate) do not feed the lockout counters |
| AUTHN-13 | Low | Optional improvement | `socketServer.ts:469-486`, `notificationStream.ts:36-50` | Socket CORS `*` with a misleading "validated in middleware" comment, `query.token` fallback, unbounded SSE streams per user |
| AUTHN-14 | Low | Optional improvement | `authService.ts:344`, `securityEventOutboxService.ts:131`, `tenantAccessInvitationDelivery.ts:129`, `mobileAuthService.ts:1146` | One `JWT_SECRET` backs five token families; user access JWT has no iss/aud |
| AUTHN-15 | Low | Optional improvement | `admin.ts:1794-1860`, `middleware/auth.ts:225-250` | Admin deactivate/role change does not revoke sessions or trusted devices; impersonation survives god logout (15 m) |
| AUTHN-16 | Low | Potential | `registration.ts:164-222` | Self-registration "pre-hijack": attacker-chosen password bound to a victim's email (feature is off by default) |
| AUTHN-17 | Low | Optional improvement | `utils/passwordPolicy.ts:1-12` | 8-char minimum, no breached/common-password check on tenant accounts |

Counts: Critical 0, High 1, Medium 6, Low 10.

## 3. Finding detail

### AUTHN-01 High - shared-host login has no per-account throttle
- Evidence: `auth.ts:279-331` (`if (!req.tenantId)` branch). It calls `workspaceLoginService.prepare(identifier, password, nonce)` which checks the password first. A wrong password ends in `res.status(401)` at lines 287-293 with no `recordLoginAttempt` and no `checkAccountLock`. The lock check at 309 only runs after the password was already correct. The tenant-host branch (345, 410-416, 467) does record. `auth.test.ts:3353` ("does not persist tenant lockout failures ... on the shared host") asserts this on purpose.
- Why it matters: `resolveTenant` deliberately skips tenant resolution for `app.<domain>` (`tenantResolver.ts:65-69`) and the SPRINT-C1 note says the wildcard is not configured, so app.neryth.com is the production login. The only brakes are Turnstile per attempt and `tenantLoginLimiter` (20 / 15 min per `global:<ip>`, in-memory, `index.ts:208-216,473`).
- Preconditions: attacker with a pool of source IPs and a Turnstile solving service; target email known (emails are guessable and enumerable via AUTHN-08 on tenant hosts).
- Impact: unbounded distributed password guessing against any tenant user, including ADMIN, which then reaches API-key minting (AUTHN-07). Mobile and tenant-host paths do have the 5/15 min and 100/day account ceilings (`authService.ts:118-128`), so the weakest door is the busiest one.
- Root cause: lockout is keyed `(email, companyId)` and the shared host has no company until the password verifies.
- Smallest fix: `LoginAttempt.companyId` is already nullable (`schema.prisma:199`). In the shared-host branch of `routes/auth.ts`: before `prepare`, call `authService.checkAccountLock('shared:'+identifier, null, ipAddress)` (widen the `companyId` parameter to `string | null` in `checkAccountLock`/`recordLoginAttempt`); on `!workspaceLogin` or `kind === 'invalid'` call `recordLoginAttempt('shared:'+identifier, ip, false, null, ua)`; return the same generic 401 for locked. The `shared:` namespace avoids cross-tenant lock coupling, which is presumably why failures were not recorded.
- Regression test: rewrite the test at `routes/auth.test.ts:3353` to expect recording, add a "locked after 5 failures from one /24" case; `services/authService.test.ts` for the null-company query.

### AUTHN-02 Medium - 8 bcrypt compares per shared-host login
- Evidence: `workspaceLoginService.ts:11` `MAX_PASSWORD_COMPARISONS = 8`; `122-126` runs `bcrypt.compare` 8 times (dummy hash for missing candidates) before any branching. bcryptjs is pure JS, so it runs on the one Node thread; `docker-compose.prod.yml:92-98` limits the backend to 1 CPU.
- Measured locally (bcryptjs 2.4.3, cost 12): 1 compare = 230 ms; 8 parallel = 1869 ms. The tenant-host path does 1 compare.
- Preconditions: Turnstile-passing requests, ~25-50 source IPs at the 20/15 min limit (see AUTHN-10 on the limiter).
- Impact: login endpoint becomes a CPU amplifier; sustained use degrades latency for every tenant on the instance. No credential knowledge needed.
- Smallest fix: in `workspaceLoginService.prepare`, compare `Math.max(1, candidates.length)` hashes and pad the response to a fixed floor (the `forgot-password` handler already does this at `auth.ts:1686-1692`), or reduce `MAX_PASSWORD_COMPARISONS` to 3. Longer term, move bcrypt to the native `bcrypt` package so hashing uses the libuv pool.
- Regression test: `services/workspaceLoginService.test.ts` (assert compare count equals `max(1, n)`); add a timing-envelope assertion if kept.

### AUTHN-03 Medium - API key hash covers 72 bytes only
- Evidence: key = `gemi_` + base64url(companyId) + `_` + 64 hex (`apiKeyScope.ts:42-45`). With a UUID company id the tenant token is 48 chars, so bytes 1-54 are fixed and only the first 18 hex chars of the secret fall inside bcrypt's 72-byte window. Verification `bcrypt.compare(rawKey, apiKey.keyHash)` is at `apiKeyAuth.ts:164`; hashing at `apiKeys.ts:117,187`. The plaintext `prefix` column stores the first 12 hex chars (`apiKeyScope.ts:45`).
- Verified locally: for a synthetic key, replacing everything after byte 72 still verifies (`true`), changing byte 72 does not (`false`).
- Impact: effective key strength is 72 bits online (infeasible), but a read of the DB (backup, SQL injection elsewhere, replica) gives prefix (48 bits) + hash, leaving 24 unknown bits (16.7 M bcrypt-12 evaluations, hours on a GPU) to recover a working key. 184 bits of generated entropy are discarded.
- Root cause: bcrypt over a >72-byte input.
- Smallest fix: store and compare `sha256(rawKey)` with `crypto.timingSafeEqual` (keys are high entropy; no slow hash needed), or `bcrypt(sha256hex(rawKey))`. Change `createApiKeyMaterial` consumers in `routes/apiKeys.ts` (POST, rotate) and the verifier in `middleware/apiKeyAuth.ts:163-168`; keep a legacy branch (hash-version marker) so existing keys still verify, then force rotation via the existing `/:id/rotate`.
- Regression test: `services/apiKeyScope.test.ts` (new: "tail after 72 bytes must change the digest"), `routes/apiKeys.test.ts`, `routes/externalApi.test.ts`.

### AUTHN-04 Medium - no durable audit trail for admin authentication
- Evidence: the whole admin login family (`adminAuth.ts:278-396` password, `401-509` TOTP, `512-589` challenge recovery, `632-696` password+recovery, trusted-device branch `325-358`) never calls `writeAdminAudit`/`auditAdminSecurityMutation`; the invalid-credentials branch (`312-316`) does not even log. Only Redis counters and `lastLoginAt` change. Audit is wired for authenticated mutations (logout, TOTP enable, step-up, passkeys).
- Prior report (`docs/audits/NERYTH_SECURITY_AUDIT_FULL_6MAY.md` P0-4) asked for a FAILED_ADMIN_LOGIN audit; the lockout and TOTP parts were fixed, the audit part was not.
- Tenant side: `auth.ts` has login attempts (`login_attempts`) and `trackError`, but no LOGOUT, PASSWORD_CHANGE or PASSWORD_RESET row in the activity log (only the mobile flow writes `LogAction.LOGIN`, `mobileAuthService.ts:206,438`). Old finding #34 is therefore still open.
- Impact: break-glass events (recovery-code login) and password-guessing against platform admins leave no forensic trace.
- Smallest fix: in `adminAuth.ts` call the existing `auditAdminSecurityMutation`/`auditAdminSecurityFailure` (`services/adminMutationAudit.ts`) from the success and failure branches with safe paths `/admin/login`, `/admin/login/totp`, `/admin/login/recovery*`; no new tables. For tenant, `writeAudit`-style rows for logout/password change/reset in `auth.ts`.
- Regression test: extend `routes/adminAuth.audit.test.ts`.

### AUTHN-05 Medium - no MFA for tenant users
- Evidence: TOTP exists only for `AdminUser` (`schema.prisma:49-52`, `adminTotpService.ts`). `User.twoFactorSecret/twoFactorEnabled` (`schema.prisma:767-769`) are only read into a DTO (`tenantAccessService.ts:89,254,476`); no login, refresh, mobile or API-key path checks them. `CLAUDE.md:9` ("TOTP 2FA (V7.1)") reads as if tenants have it.
- Impact: a tenant ADMIN account (full tenant data, API keys, user management) is password-only; combined with AUTHN-01 and AUTHN-17 the primary tenant control is one weak factor.
- Smallest fix (product decision first): reuse `adminTotpService`/`adminRateLimitService` primitives for an opt-in then required-for-ADMIN TOTP step in `routes/auth.ts` login (challenge-token pattern from `adminAuth.ts:132-162`) and in `mobileAuthService.login`. At minimum correct CLAUDE.md and the marketing/security claims.
- Regression test: new cases in `routes/auth.test.ts` and `services/mobileAuthService.test.ts`.

### AUTHN-06 Medium (Potential) - seeded known credentials and password-only TOTP enrolment
- Evidence: `prisma/seed.ts:12-20` upserts `platform.admin@neryth.com` (PLATFORM_ADMIN) with a hardcoded 16-char literal password (not reproduced here); `:226-270` creates tenant users (`ops.admin@demo.com`, `chief.eng@demo.com`, `second.eng@demo.com`) with hardcoded passwords; no `NODE_ENV` guard. `scripts/check-ops-security.cjs:329,850-853` only proves the production deploy script does not run the seed and that the *owner* block reads an env var; the first block is untested. The owner block also hardcodes a personal email address as the account id (seed.ts:~598).
- Why it escalates: an admin with `totpEnabled=false` may complete enrolment with the password alone: `/admin/totp/setup` and `/admin/totp/enable` accept `authLevel=PASSWORD` sessions (`adminAuth.ts:925-1069`), and enabling upgrades the session to `PASSWORD_TOTP` and mints 16 recovery codes, which is exactly what `requireAdminBootstrapEnrollment` (`adminBootstrap.ts:22-52`) looks for. So whoever knows a never-enrolled admin password first gets the full control plane. The same applies to any admin created through `POST /admin/users` (password chosen by the creating SUPER_ADMIN and shared out of band).
- Could not confirm: whether the seed was ever run against the production DB. Verify (read-only, by the owner): `SELECT email, "totpEnabled", "lastLoginAt" FROM admin_users;` and `SELECT email FROM users WHERE email LIKE '%@demo.com';` on prod; any hit on `platform.admin@neryth.com` or the demo users with `totpEnabled=false` is a Critical until removed/rotated.
- Smallest fix: guard `seed.ts` (`if (process.env.NODE_ENV === 'production') throw`), move all seeded passwords to env like the owner block, and extend `check-ops-security.cjs` to forbid `bcrypt.hash('<literal>'` anywhere in `seed.ts`. For the enrolment race: require the first TOTP enrolment to present a one-time enrolment token issued at provisioning (or deactivate an admin that has not enrolled within N hours).
- Regression test: `scripts/check-ops-security.cjs` assertions; `routes/adminAuth.hardening.test.ts` for "enrolment without invite token rejected".

### AUTHN-07 Medium - API keys are long-lived credentials detached from the human
- Evidence: creation/rotation need only `authenticate` + `requireRole('ADMIN')` (`apiKeys.ts:67`), no password or step-up; `expiresAt` may be null (`apiKeys.ts:108-111,163`); the synthetic principal is not tied to a user (`apiKeyAuth.ts:193-200`). Password change, `logout-all`, user deactivation and tenant-admin password reset do not touch `api_keys`. The key authorises `write:*` scopes on listed facilities.
- Impact: after an account takeover or insider exit, the attacker's key keeps working after every standard remediation step; the listing UI is the only place to notice.
- Smallest fix: require the current password (as `routes/demo.ts:56-103` does) on POST and rotate; default `expiresAt` to 365 d and reject null; revoke the creator's keys on `bumpUserAuthorizationUpdatedAt`-style events (`logout-all`, deactivation) by storing `createdById` and filtering in `authenticateApiKey`.
- Regression test: `routes/apiKeys.test.ts` plus a deactivation case in `routes/externalApi.test.ts`.

### AUTHN-08 Low - account-state oracle at login
- Evidence: `auth.ts:433-463` return distinct codes `COMPANY_INACTIVE`, `ACCOUNT_REJECTED`, `ACCOUNT_PENDING` once the user row exists, before the bcrypt result. Unknown or inactive users get the generic `INVALID_CREDENTIALS` (405-431). Timing is equalised with the dummy hash.
- Impact: unauthenticated enumeration of emails that exist in a suspended tenant, or are pending/rejected, on tenant hosts.
- Smallest fix: run the bcrypt compare first and return `INVALID_CREDENTIALS` unless the password matched; only then reveal the state.
- Regression test: `routes/auth.test.ts` (existing cases near 540-740).

### AUTHN-09 Low - cookie scope and CSRF design
- Evidence: `docker-compose.prod.yml:133` defaults `COOKIE_DOMAIN` to `.${APP_DOMAIN}`; `.env.production.example:71` sets `.neryth.com`; `auth.ts:138-162` applies it to `access_token` and `refresh_token` (path `/api`). Browsers send these to every `*.neryth.com` host (landing, admin, any dangling or future tenant subdomain); a Set-Cookie with `Domain=.neryth.com` from a custom domain host is rejected, so custom domains cannot hold a cookie session at all. The `csrf-token` cookie is host-only, unsigned, not `__Host-` prefixed, and only set when absent (`csrf.ts:86-99`), so it is not rotated at login (old report item "CSRF token rotate post-login" still open). Cookie tossing from a sibling subdomain can plant a known token, but SameSite=Strict plus a single origin allowlist (`ALLOWED_ORIGINS` default two hosts, `docker-compose.prod.yml:130`) keeps this theoretical today.
- Smallest fix: leave `COOKIE_DOMAIN` empty in prod (host-only cookies) unless a cross-subdomain flow is proven necessary; sign the CSRF token (HMAC of session id) or rotate it in `sendAuthenticatedLoginResponse`.
- Regression test: `middleware/csrf.test.ts`; `config/config.test.ts` for the compose default.

### AUTHN-10 Low - edge-trust assumptions and in-memory limiters
- Evidence: all `express-rate-limit` instances use the default memory store (`index.ts:192-246,433-460`; `routes/mobile.ts` limiters; `registrationRateLimit.ts`); counters reset on every deploy/restart and are per process. `index.ts:71-77` trusts `CF-Connecting-IP` from any peer; it is safe only because Caddy overwrites it (`Caddyfile:140-145`) and the backend port is unpublished. The fixed hosts accept any request whose TCP peer is in Cloudflare ranges (`Caddyfile:164-180`); there is no Authenticated Origin Pulls / shared-secret header, so a request relayed through any other Cloudflare account is admitted and bypasses this zone's WAF/Turnstile edge rules (client IP is still Cloudflare's view of the sender). Overlaps the infra slice.
- Impact: today a single container and Caddy make this sound; scale-out or exposing the backend would silently reopen IP-limit evasion.
- Smallest fix: Redis store for the auth limiters (the admin limiter already shows the pattern: `adminRateLimitService.ts`), and enable Cloudflare Authenticated Origin Pulls (`client_auth` in Caddy) or a secret `header_up` check.
- Regression test: `index.authRateLimiters.test.ts`.

### AUTHN-11 Low - trusted device yields fresh step-up
- Evidence: `adminAuth.ts:325-358`: valid `admin_trusted_device` cookie + password creates a `PASSWORD_TOTP` session with `stepUpAt: new Date()`. `requireAuditedAdminStepUp` then accepts it for TENANT_CREATE/SUSPEND/IMPERSONATE/ADMIN_USER_* for 10 minutes. Cookie is HttpOnly, UA-bound, rotated per use, 7 d, tied to `securityVersion` (`adminTrustedDeviceService.ts`).
- Impact: password + device cookie (e.g. malware on an admin laptop) reaches destructive operations without TOTP.
- Smallest fix: do not set `stepUpAt` on the trusted-device path (leave null) so destructive routes require `/admin/totp/step-up`.
- Regression test: `routes/adminAuth.hardening.test.ts`.

### AUTHN-12 Low - re-auth endpoints do not count failures
- Evidence: wrong `currentPassword` returns 401 without `recordLoginAttempt` in change-password (`auth.ts:1005-1012`), change-email (`1174-1176`), admin impersonate (`admin.ts:1076-1090`, only a GodAuditLog row). `routes/demo.ts:56-103` shows the correct pattern.
- Impact: holder of a stolen access token (15 min) can use these as a password oracle at the general limit (500 / 15 min).
- Smallest fix: call `checkAccountLock` before and `recordLoginAttempt(false)` after a failed compare, as in `demo.ts`.
- Regression test: `routes/auth.test.ts`.

### AUTHN-13 Low - realtime channel hygiene
- Evidence: `socketServer.ts:469-476` sets `cors.origin '*'` with the comment "validated in auth middleware"; the middleware (482-531) validates only the JWT, no Origin. `484-485` accepts `socket.handshake.query.token` (URL-borne bearer, visible to Cloudflare logs); the SPA uses `auth.token` (`useSocket.ts:67-69`). `notificationStream.ts:46-50` has no per-user SSE connection cap (`sseClients` array grows per request).
- Impact: no cookie auth, so no CSWSH; this is defence-in-depth and a small per-user resource exhaustion.
- Fix: drop `query.token`, replace `'*'` with the same allowlist as `corsOptions`, cap SSE clients per user (e.g. 5, as `MAX_USER_CONNECTIONS` for sockets).
- Regression test: `socket/middleware/socketAuth.test.ts`, `routes/notificationStream.test.ts`.

### AUTHN-14 Low - token-family separation relies on claims only
- Evidence: one `JWT_SECRET` signs user access JWTs (`authService.ts:344-356`, no iss/aud), set-password challenge (`auth.ts:1521`), invitation JWTs (`tenantAccessInvitationDelivery.ts:139-158`), security-action HMACs (`securityEventOutboxService.ts:131-172`, context-prefixed), impersonation tokens (`impersonationHandoffService.ts:117`) and the mobile token service (`mobileAuthService.ts:1146`, own iss/aud and derived keys). I traced each consumer (`authenticate` requires `type`, `set-password` requires `scope`, invitation requires `purpose`, mobile requires aud/type) and found no confusion path today.
- Fix: add `iss/aud` to the user access JWT and derive per-purpose subkeys (as `mobileTokenService.ts:232-233` already does); `validateProductionSecretIsolation` (`secretIsolation.ts`) already enforces distinct env secrets.
- Regression test: `middleware/auth.test.ts` ("invitation and set-password tokens are rejected").

### AUTHN-15 Low - admin lifecycle gaps
- Evidence: `PATCH /admin/users/:id` (`admin.ts:1794-1860`) and the soft delete (`1972-2025`) change `isActive`/`role` without revoking `admin_sessions` or trusted devices; only password reset does (`1930-1950`). `authenticateAdmin` re-reads `isActive`, `role`, `securityVersion` on every request (`auth.ts:418-444`) so access stops immediately; sessions revive if the admin is later reactivated. God impersonation tokens (15 m) check the god admin row but not the god's session (`auth.ts:225-250`), so logout does not end them.
- Fix: in the same transaction call `revokeAllAdminSessions` (`adminSessionService.ts`) when deactivating or changing role; include a session lookup in the impersonation re-check.
- Regression test: `routes/admin.test.ts`, `routes/impersonationHandoff.test.ts`.

### AUTHN-16 Low (Potential) - self-registration pre-hijack
- Evidence: `registration.ts:164-222` stores the attacker-supplied password hash on a PENDING ADMIN user for any email, before the mailbox owner proves anything; the only gate is the victim clicking the verification link (then waiting for admin approval). `SELF_REGISTRATION_MODE` defaults to `disabled` (`docker-compose.prod.yml:143`), so not reachable by default; confirm prod setting.
- Fix if enabled: after email verification force a fresh `set-password` step (the invitation path already does this) instead of keeping the pre-set hash.
- Regression test: `routes/registration.security.test.ts`.

### AUTHN-17 Low - password policy
- Evidence: `passwordPolicy.ts:1-12`: 8-72 bytes with upper, lower, digit; no common/breached-password check, no length minimum above 8 for tenant ADMINs (platform admins require 12, `adminAuth.ts:71`; recovery/initial admin 16).
- Fix: raise tenant minimum to 12 for ADMIN roles and reject a small embedded top-N list in `satisfiesPasswordPolicy`.
- Regression test: `routes/auth.test.ts` password cases.

## 4. Verified OK (with evidence)

Prior-audit sample, re-checked against current code:
- P0-3 verify-email GET auto-trigger: now a pure redirect (`auth.ts:1381-1390`); mutation is POST-only with consumed-once token (`1402-1548`).
- P0-4 admin lockout and 2FA: Redis-backed, fail-closed limiter (`adminRateLimitService.ts:1-20,210-228`), TOTP + MFA enrolment gate on all admin mounts (`routes/index.ts:159-166`, `adminBootstrap.ts:22-52`). Audit part still open (AUTHN-04).
- P0-10 refresh rotation race: row lock + CAS (`authService.ts:645-773`); concurrent tab handled by 45 s grace without minting (`667-691`).
- Plaintext reset/verify tokens: HMAC-signed action tokens, only SHA-256 digest persisted (`securityEventOutboxService.ts:131-225`, `auth.ts:1855-1916`).
- In-memory revocation map: replaced by Redis with fail-closed 503 (`cacheInvalidator.ts:142-206`, `middleware/auth.ts:348-358`).
- P0-1 `authorize()` exact match: unused; routes use hierarchy-aware `requireRole` (`middleware/requireRole.ts`).
- bcrypt cost 12 on every new hash (`auth.ts:1054,1603,1879`, `registration.ts:172`, `admin.ts:839,1756,1930`); dummy-hash timing equalisation (`auth.ts:102-103`, `adminAuth.ts:77,229-235`).
- Cross-tenant login fallback on `app.*`: replaced by opaque, nonce-bound, one-use workspace challenge (`workspaceLoginService.ts:176-221`, `auth.ts:525-577`).

Other controls found sound:
- JWT: `algorithms:['HS256']` pinned in every verify (`middleware/auth.ts:187,392`, `socketAuth.ts:38`, `auth.ts:671,1575`, `mobileTokenService.ts:297`); admin tokens also pin issuer and audience (`middleware/auth.ts:392-396`); `none`/wrong-alg tokens fail with `JsonWebTokenError` -> 401.
- Boot secrets: JWT_SECRET >= 32 chars, ADMIN_JWT_SECRET / ADMIN_SESSION_HMAC_SECRET / SECRET_ENCRYPTION_KEY / SIGNED_URL_SECRET required and pairwise distinct in production, Turnstile contract required (`config/index.ts:141-213`, `secretIsolation.ts`).
- Role/company never taken from the request: `authenticate` reloads user, role, rank and company eligibility from the DB (cache 10 s with pub/sub invalidation, `middleware/auth.ts:252-311`); `authzVersion` fingerprint includes role, rank, status, isActive, passwordHash and `securityVersion` (`userAuthorizationVersion.ts:101-129`), so role change, deactivation, password reset or tenant suspension invalidate tokens, sockets and mobile sessions.
- Password change/reset: bumps `securityVersion`, revokes refresh tokens and device sessions, disconnects sockets (`auth.ts:1054-1104,1918-1965`); admin-initiated reset revokes sessions (`tenantAccessService.ts:1007`).
- Reset links built from `config.appUrl`, never from Host/X-Forwarded-Host (`securityEventOutboxService.ts:570,604,698`); `forgot-password` is enumeration-safe with an 800 ms floor (`auth.ts:1685-1692`); token 1 h, single use, supersedes earlier ones.
- Invitations: HS256 JWT bound to company/user/invitation id, 24 h, digest stored, atomic consume under user lock, setup token 30 m and `authzVersion`-bound so it is single-use (`tenantAccessInvitationDelivery.ts:37,139-217`, `auth.ts:1553-1650`).
- Cookies: HttpOnly, Secure (prod), SameSite=Strict, scoped path; refresh is cookie-only and CSRF-protected (`auth.ts:586`, `csrf.ts`); no tokens in localStorage (`authStore.ts:399`, `god-dashboard authStore.ts:25`).
- CSRF: exact `METHOD path` allowlist, timing-safe compare, mobile exemption only after a verified device-bound bearer (`csrf.ts:104-139`), JSON content-type enforced (`sanitize.ts:259`) so login CSRF is closed. Webhook/capability routes mounted before CSRF authenticate by signature (`index.ts:157-163`).
- Registration and resend: uniform 202 responses, constant-time pad, Turnstile, per-IP and per-email limits (`registration.ts:94-116,237-282`, `registrationRateLimit.ts`).
- Admin: TOTP secret AES-256-GCM, replay CAS on `totpLastUsedStep`, single-use challenge, recovery codes bcrypt-12 and constant-set comparison, step-up on every mutation, passkeys require user verification, refresh reuse revokes the session, server-side session idle/absolute expiry (`adminTotpService.ts`, `adminAuth.ts:401-510`, `adminSessionService.ts`, `adminPasskeyService.ts:115,160`). Admin login is host-gated in production (`adminAuth.ts:204-210`).
- Mobile: generic failures with response padding, lockout shared with web counters, challenge single use, device-bound access check on every request, replay revokes the device, authz fingerprint drift revokes (`mobileAuthService.ts:368-419,650-775`); secrets in SecureStore.
- Sockets/SSE: signature-only preverify, per-principal handshake budget, concurrent-auth cap, Redis revocation fail-closed, expiry sweep; SSE ends at token expiry (`socketServer.ts:482-531`, `notificationStream.ts:36-60`).
- Impersonation: one-time 256-bit code in URL fragment, Redis GETDEL, 60 s, refuses admin host, MFA step-up + password re-confirm + 5/15 min limiter (`impersonationHandoffService.ts`, `admin.ts:1046-1090`).
- Demo/bootstrap/rehearsal: `routes/demo.ts` is ADMIN-only data seeding with re-auth on clear; `initialAdminBootstrap*` is a TTY-only CLI that refuses a non-empty control plane (`initialAdminBootstrapService.ts:62-98`, CLI lines 6,26); `isAttestedReleaseRehearsalAdminLoopback` needs localhost Host, a sentinel env var, a frozen global symbol and a 40-hex SHA, none of which the prod compose sets (`releaseRehearsalAdmin.ts`, grep of `docker-compose.prod.yml`); Host cannot be forged because Caddy pins `X-Forwarded-Host`.
- Self-registration defaults off; backend port not published (`docker-compose.prod.yml` ports only on Caddy).

## 5. Not checked, and why

- Production data and config (admin_users contents, whether seed ran, actual `.env`, `SELF_REGISTRATION_MODE`, Cloudflare Access/WAF rules): forbidden to touch production; AUTHN-06 and AUTHN-16 need the owner to confirm.
- Dynamic behaviour (actual headers, cookie attributes on the wire, Turnstile verdicts, Redis outage behaviour): static review only; no server was started and no tests were executed (another agent is installing dependencies).
- Frontend/god-dashboard flows beyond token storage (route guards, Cloudflare Access in front of admin host): out of slice.
- `RAG`/AI authorisation, tenant isolation of data queries, `requireRole` coverage per route: other agents' slices.
- Email delivery of reset/invitation links (SendGrid webhook and outbox workers): only token creation/validation reviewed.
- Mobile native app integrity (attestation is `METADATA_ONLY`, `mobileAuthService.ts:365`): noted as architectural, not scored.
- Dependency CVEs (`jsonwebtoken`, `bcryptjs`, `otplib`, `socket.io`): `npm audit` not run (offline rule).
