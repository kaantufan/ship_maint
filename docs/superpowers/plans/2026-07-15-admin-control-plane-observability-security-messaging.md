# Neryth Admin Control Plane Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` (recommended) or `executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a secure platform-admin control plane where authorized admins can understand tenant activity in plain language, inspect tenant/user-attributable load, monitor and enforce AI budgets, act on configurable thresholds, and exchange in-app support messages with every tenant user.

**Architecture:** Deliver five independently releasable slices in this order: privileged-access security, canonical activity events, attributable request-load metering and alerts, durable AI metering/quotas, then support messaging/feedback. Cross-tenant read models remain isolated behind explicit platform-admin permissions; tenant writes are resolved to a company and executed with the tenant-scoped Prisma client. High-volume API telemetry is aggregated in Redis and flushed to PostgreSQL buckets, while AI usage and support messages are durable event records.

**Tech Stack:** Node 22.13, TypeScript 5.9, Express 4.18, Prisma/PostgreSQL 16, Redis/ioredis, BullMQ, React 18, TanStack Query 5, Zustand 4.5, i18next (11 locale files), Vitest 3, Playwright, `@simplewebauthn/server@13.3.2`, `@simplewebauthn/browser@13.3.0`.

## Global Constraints

- Main admin target is `frontend/src/pages/admin/*`; `god-dashboard/` is out of scope and must not be edited.
- Do not edit `backend/src/middleware/tenantResolver.ts`, Docker/Compose files, `Caddyfile*`, Vitest infrastructure, or the squashed baseline migration `20260710120000_v76_baseline`.
- Start implementation in a clean dedicated branch named `codex/admin-control-plane-v1`; do not mix the current `codex/landing-page-upgrade-15-07` dirty worktree into this program.
- Every tenant-data mutation must resolve `companyId` server-side and use `getTenantPrisma(companyId)`; request-supplied company/user relationships are never trusted.
- Cross-tenant reads require an explicit admin permission and an audit record; `PLATFORM_SUPPORT` is deny-by-default for PII, exports, impersonation, admin-user management, quota changes, and tenant lifecycle mutations.
- Access tokens remain memory-only. A stateful, rotating, HttpOnly refresh cookie may restore an active admin session after refresh; no bearer or refresh token may enter localStorage/sessionStorage.
- Admin login requires password plus phishing-resistant WebAuthn user verification. TOTP is a transitional/break-glass fallback, not the production primary factor.
- “Hack-proof” is not an acceptance claim. Residual XSS, email compromise, database compromise, signing-key compromise, endpoint compromise, and malicious-insider risks must remain documented.
- Per-tenant/user “load” means attributable application work: request count, error rate, latency percentiles, transferred bytes, queue work, and AI usage. Process CPU/RAM are platform-wide metrics and must not be falsely attributed to a tenant.
- Activity UI never exposes raw API routes as the primary label. Backend emits stable event codes and safe variables; frontend localizes the sentence.
- AI usage records contain no prompt, completion, document text, email address, raw IP, or raw provider error. Unknown pricing is shown as unknown, never silently as zero.
- User-to-platform support threads are private to the author and platform admins. A tenant ADMIN cannot read another employee's support thread by default.
- System-load thresholds may alert and recommend action but must not automatically block core CMMS workflows. Only explicit AI quota policies may throttle/block AI requests.
- Every new user-facing string must exist in `en`, `tr`, `de`, `es`, `fr`, `ja`, `ko`, `pt`, `ru`, `zh`, and `ar`; strict i18n parity remains green.
- Each release slice must pass targeted tests plus backend/frontend typecheck, lint, build, security scope checks, and relevant Playwright flows before the next slice begins.

## Product Decisions Locked by This Plan

| Decision | Choice | Reason |
|---|---|---|
| Admin IA | Overview, Activity, System Load, AI Usage, Tenants, Platform Users, Feedback & Messages, Security | Mirrors operator jobs instead of backend modules. |
| Company selection | Shared URL-backed `companyId` filter per operational page | Refreshable/shareable; avoids hidden Zustand filter state. |
| Activity language | Stable backend event code + frontend i18n template | Keeps API locale-neutral and all 11 locales consistent. |
| Request telemetry | One-minute Redis aggregates flushed to PostgreSQL buckets | Avoids one database row per request and still supports drill-down. |
| AI telemetry | One durable event per provider attempt with logical request correlation | Billing/quota data cannot be best-effort. |
| Threshold action | Open alert, acknowledge/mute/resolve, then optionally message user | Avoids surprise suspension of business-critical workflows. |
| Messaging | Dedicated support thread/message models; notification is delivery signal only | Notifications are not a conversation history. |
| MFA | Password + WebAuthn UV required; two passkeys enrolled before enforcement | Phishing-resistant and recoverable without weakening normal login. |
| Session | 5-minute access JWT + rotating refresh session, 30-minute idle, 8-hour absolute | Revocable, short-lived bearer exposure, manageable operator UX. |
| High-risk action | WebAuthn step-up valid for 10 minutes | Fresh proof for tenant/admin/security mutations. |

## Security Standards Basis

- [NIST SP 800-63B Authentication Assurance Levels](https://pages.nist.gov/800-63-4/sp800-63b/aal/) requires an offered phishing-resistant option at AAL2 and encourages its use.
- [OWASP Multifactor Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html) treats FIDO2 passkeys as phishing-resistant MFA and warns that recovery must not be weaker than normal authentication.
- [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) supports absolute/renewal timeouts and reauthentication after risk events.
- [W3C WebAuthn Level 3](https://www.w3.org/TR/webauthn-3/) defines RP-ID/origin checks and requires verification of the UV flag when user verification is required.

## Permission Matrix

Create `backend/src/config/adminPermissions.ts` with these exact permissions:

```ts
export type AdminPermission =
  | 'tenant.read'
  | 'tenant.manage'
  | 'tenant.impersonate'
  | 'activity.read'
  | 'usage.read'
  | 'threshold.manage'
  | 'aiUsage.read'
  | 'aiQuota.manage'
  | 'support.read'
  | 'support.reply'
  | 'support.message'
  | 'adminUser.read'
  | 'adminUser.manage'
  | 'security.read'
  | 'security.manage';

export const ADMIN_ROLE_PERMISSIONS: Record<AdminRole, readonly AdminPermission[]> = {
  SUPER_ADMIN: [
    'tenant.read', 'tenant.manage', 'tenant.impersonate', 'activity.read',
    'usage.read', 'threshold.manage', 'aiUsage.read', 'aiQuota.manage',
    'support.read', 'support.reply', 'support.message', 'adminUser.read',
    'adminUser.manage', 'security.read', 'security.manage',
  ],
  PLATFORM_ADMIN: [
    'tenant.read', 'tenant.manage', 'tenant.impersonate', 'activity.read',
    'usage.read', 'threshold.manage', 'aiUsage.read', 'aiQuota.manage',
    'support.read', 'support.reply', 'support.message', 'adminUser.read',
    'security.read',
  ],
  PLATFORM_SUPPORT: [
    'tenant.read', 'activity.read', 'usage.read', 'aiUsage.read',
    'support.read', 'support.reply', 'adminUser.read',
  ],
};
```

`PLATFORM_SUPPORT` responses must redact tenant billing fields, user email unless required by an assigned support thread, raw IP, admin email lists, audit metadata, and AI provider error details.

---

## Release Slice A — Privileged Admin Security

### Task 1: Establish a clean branch and permission contract

**Files:**
- Create: `backend/src/config/adminPermissions.ts`
- Create: `backend/src/config/adminPermissions.test.ts`
- Modify: `backend/src/types/express.d.ts`

**Interfaces:**
- Produces: `AdminPermission`, `ADMIN_ROLE_PERMISSIONS`, `hasAdminPermission(role, permission)`.
- Produces request context fields: `adminSessionId`, `adminAuthLevel`, `adminStepUpAt`, `requestId`.

- [ ] **Step 1: Create the execution branch from the approved clean base**

Run:

```bash
git fetch origin
git worktree add ../neryth-admin-control-plane -b codex/admin-control-plane-v1 origin/main
```

Expected: a clean worktree on `codex/admin-control-plane-v1`. If `origin/main` is not the approved V7.6 base, stop and choose the approved immutable commit before editing.

- [ ] **Step 2: Write failing permission tests**

The test matrix must assert:

```ts
expect(hasAdminPermission('SUPER_ADMIN', 'security.manage')).toBe(true);
expect(hasAdminPermission('PLATFORM_ADMIN', 'adminUser.manage')).toBe(false);
expect(hasAdminPermission('PLATFORM_SUPPORT', 'tenant.impersonate')).toBe(false);
expect(hasAdminPermission('PLATFORM_SUPPORT', 'support.reply')).toBe(true);
```

- [ ] **Step 3: Implement the explicit permission map and Express request types**

Use the permission matrix above. Extend the request declaration with:

```ts
adminSessionId?: string;
adminAuthLevel?: 'PASSWORD_TOTP' | 'PASSWORD_WEBAUTHN' | 'RECOVERY';
adminStepUpAt?: Date;
requestId?: string;
```

- [ ] **Step 4: Run targeted tests**

Run:

```bash
cd backend
npx vitest run src/config/adminPermissions.test.ts
npx tsc --noEmit
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/config/adminPermissions.ts backend/src/config/adminPermissions.test.ts backend/src/types/express.d.ts
git commit -m "test(admin): define privileged access contract"
```

### Task 2: Add passkey, recovery, and revocable admin-session storage

**Files:**
- Modify: `backend/package.json`
- Modify: `backend/package-lock.json`
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/20260715120000_admin_auth_sessions/migration.sql`
- Create: `backend/src/services/adminSessionService.ts`
- Create: `backend/src/services/adminSessionService.test.ts`

**Interfaces:**
- Produces models: `AdminWebAuthnCredential`, `AdminRecoveryCode`, `AdminSession`.
- Adds `AdminUser.securityVersion`, `AdminUser.passwordChangedAt`, and relations.

- [ ] **Step 1: Install WebAuthn server dependency**

Run:

```bash
cd backend
npm install @simplewebauthn/server@13.3.2
```

Expected: package and lockfile include version `13.3.2`; Node engine remains compatible with Node 22.13.

- [ ] **Step 2: Write failing session persistence tests**

Tests must cover:

```ts
expect(session.refreshTokenHash).not.toContain(rawRefreshToken);
expect(session.idleExpiresAt.getTime()).toBe(now + 30 * 60_000);
expect(session.absoluteExpiresAt.getTime()).toBe(now + 8 * 60 * 60_000);
expect(await rotateRefreshToken(session.id, reusedOldToken)).toMatchObject({ reused: true });
expect(await isSessionActive(revokedSession.id)).toBe(false);
```

- [ ] **Step 3: Add the Prisma models**

Add these fields and equivalent relations/indexes without altering the V7.6 baseline:

```prisma
enum AdminAuthLevel {
  PASSWORD_TOTP
  PASSWORD_WEBAUTHN
  RECOVERY
}

model AdminWebAuthnCredential {
  id           String   @id @default(uuid())
  adminUserId  String
  credentialId Bytes    @unique
  publicKey    Bytes
  counter      BigInt   @default(0)
  transports   String[]
  deviceType   String
  backedUp     Boolean  @default(false)
  name         String
  lastUsedAt   DateTime?
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt
  adminUser    AdminUser @relation(fields: [adminUserId], references: [id], onDelete: Cascade)

  @@index([adminUserId])
  @@map("admin_webauthn_credentials")
}

model AdminRecoveryCode {
  id          String   @id @default(uuid())
  adminUserId String
  codeHash    String   @unique
  usedAt      DateTime?
  createdAt   DateTime @default(now())
  adminUser   AdminUser @relation(fields: [adminUserId], references: [id], onDelete: Cascade)

  @@index([adminUserId, usedAt])
  @@map("admin_recovery_codes")
}

model AdminSession {
  id                    String         @id @default(uuid())
  adminUserId           String
  refreshTokenHash      String         @unique
  previousTokenHash     String?
  authLevel             AdminAuthLevel
  userAgent             String?
  ipHash                String?
  lastSeenAt            DateTime       @default(now())
  stepUpAt              DateTime?
  idleExpiresAt         DateTime
  absoluteExpiresAt     DateTime
  revokedAt             DateTime?
  revokeReason          String?
  refreshReuseDetectedAt DateTime?
  createdAt             DateTime       @default(now())
  updatedAt             DateTime       @updatedAt
  adminUser             AdminUser      @relation(fields: [adminUserId], references: [id], onDelete: Cascade)

  @@index([adminUserId, revokedAt])
  @@index([idleExpiresAt])
  @@index([absoluteExpiresAt])
  @@map("admin_sessions")
}
```

Add to `AdminUser`:

```prisma
securityVersion Int                       @default(1)
passwordChangedAt DateTime?
webauthnCredentials AdminWebAuthnCredential[]
recoveryCodes       AdminRecoveryCode[]
sessions            AdminSession[]
```

- [ ] **Step 4: Create and inspect the additive migration**

Run:

```bash
cd backend
npx prisma format
npx prisma migrate dev --name admin_auth_sessions --create-only
npx prisma validate
npm run db:generate
```

Expected: only a new migration is created; no baseline file changes; foreign keys use `ON DELETE CASCADE`; secrets are represented only as hashes or public-key material.

- [ ] **Step 5: Implement session persistence primitives**

Implement `createAdminSession`, `rotateRefreshToken`, `revokeSession`, `revokeAllAdminSessions`, and `isSessionActive`. Hash refresh tokens with an HMAC key separate from the JWT key, compare hashes with timing-safe equality, and update rotation/reuse state transactionally.

- [ ] **Step 6: Run schema and session tests**

Run:

```bash
cd backend
npx vitest run src/services/adminSessionService.test.ts
npx tsc --noEmit
```

Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add backend/package.json backend/package-lock.json backend/prisma/schema.prisma backend/prisma/migrations/20260715120000_admin_auth_sessions backend/src/services/adminSessionService.ts backend/src/services/adminSessionService.test.ts
git commit -m "feat(admin-auth): add passkey and revocable session storage"
```

### Task 3: Implement password-plus-WebAuthn login and safe recovery

**Files:**
- Create: `backend/src/routes/adminAuth.ts`
- Create: `backend/src/routes/adminAuth.test.ts`
- Create: `backend/src/services/adminPasskeyService.ts`
- Create: `backend/src/services/adminPasskeyService.test.ts`
- Modify: `backend/src/services/adminSessionService.ts`
- Create: `backend/src/services/adminRateLimitService.ts`
- Modify: `backend/src/routes/auth.ts`
- Modify: `backend/src/routes/index.ts`
- Modify: `backend/src/config/index.ts`
- Modify: `backend/src/services/turnstileService.ts`
- Modify: `backend/src/services/turnstileService.test.ts`

**Interfaces:**
- `POST /api/auth/admin/login` → validates password/Turnstile, returns a 5-minute `loginId` plus WebAuthn request options; never returns an access token.
- `POST /api/auth/admin/login/passkey/verify` → verifies UV-required assertion, creates session, sets refresh cookie, returns 5-minute access JWT.
- `POST /api/auth/admin/login/recovery` → password + one-time recovery code; creates `RECOVERY` session that may only enroll a new passkey or revoke sessions.
- `POST /api/auth/admin/session/refresh`, `/logout`, `/logout-all`.
- `POST /api/auth/admin/passkeys/options`, `/passkeys/verify`, `DELETE /passkeys/:credentialId`.
- `POST /api/auth/admin/recovery-codes/regenerate` returns plaintext codes once and stores only hashes.

- [ ] **Step 1: Write failing route tests for the two-step login**

Cover all of these cases:

```ts
expect(passwordStep.body.data).toMatchObject({ requiresPasskey: true });
expect(passwordStep.body.data).not.toHaveProperty('token');
expect(passkeyVerify.body.data.accessToken).toEqual(expect.any(String));
expect(setCookie).toContain('HttpOnly');
expect(setCookie).toContain('Secure');
expect(setCookie).toContain('SameSite=Strict');
expect(badOrigin.status).toBe(401);
expect(missingUserVerification.status).toBe(401);
expect(reusedRecoveryCode.status).toBe(401);
```

- [ ] **Step 2: Implement strict Turnstile behavior**

Production startup must fail if `TURNSTILE_SECRET_KEY`, expected hostname, or expected action is missing. `verifyTurnstile()` must reject API timeout/error, mismatched hostname, and mismatched action. Development may disable Turnstile only with an explicit non-production setting.

- [ ] **Step 3: Implement passkey options and verification**

Use:

```ts
generateAuthenticationOptions({
  rpID: config.adminWebAuthnRpId,
  userVerification: 'required',
  allowCredentials: credentials.map((credential) => ({
    id: credential.credentialId,
    transports: credential.transports as AuthenticatorTransportFuture[],
  })),
});
```

Store challenges in Redis under a random `loginId` with a five-minute TTL and one-time `GETDEL` semantics. Verify expected RP ID and exact admin origin. Update the WebAuthn signature counter transactionally.

- [ ] **Step 4: Implement short access JWT and rotating refresh session**

The access token must contain:

```ts
{
  adminId,
  role,
  type: 'admin',
  sid: session.id,
  jti: crypto.randomUUID(),
  authLevel: session.authLevel,
  securityVersion: admin.securityVersion,
  iss: 'neryth-admin',
  aud: 'neryth-admin-api',
}
```

Sign with a dedicated `ADMIN_JWT_SECRET`, explicit `HS256`, and `expiresIn: '5m'`. The refresh token is 32 random bytes, stored only as an HMAC-SHA-256 hash. Rotation must revoke the entire session family on reuse.

- [ ] **Step 5: Implement recovery restrictions**

A `RECOVERY` session may call only passkey enrollment, recovery-code regeneration, session listing/revocation, `/admin/me`, and logout. All tenant/activity/usage/support endpoints return `403 ADMIN_RECOVERY_RESTRICTED` until a WebAuthn step-up completes.

- [ ] **Step 6: Remove legacy token issuance from `auth.ts` while preserving the URL**

Mount `adminAuth.ts` so `/api/auth/admin/login` remains the public contract. Remove the old 12-hour admin JWT branch and delegate admin 2FA transition endpoints to the new router. Do not change normal tenant-user auth behavior.

- [ ] **Step 7: Run targeted tests**

Run:

```bash
cd backend
npx vitest run src/routes/adminAuth.test.ts src/services/adminPasskeyService.test.ts src/services/adminSessionService.test.ts src/services/turnstileService.test.ts
npx tsc --noEmit
```

Expected: PASS; no route returns a 12-hour admin token.

- [ ] **Step 8: Commit**

```bash
git add backend/src/routes/adminAuth.ts backend/src/routes/adminAuth.test.ts backend/src/services/adminPasskeyService.ts backend/src/services/adminPasskeyService.test.ts backend/src/services/adminSessionService.ts backend/src/services/adminRateLimitService.ts backend/src/routes/auth.ts backend/src/routes/index.ts backend/src/config/index.ts backend/src/services/turnstileService.ts backend/src/services/turnstileService.test.ts
git commit -m "feat(admin-auth): require passkey and rotating sessions"
```

### Task 4: Enforce admin host, permission, step-up, and security audit

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/20260715123000_admin_audit_context/migration.sql`
- Create: `backend/src/middleware/adminAuthorization.ts`
- Create: `backend/src/middleware/adminAuthorization.test.ts`
- Create: `backend/src/services/adminAuditService.ts`
- Create: `backend/src/services/adminAuditService.test.ts`
- Modify: `backend/src/middleware/auth.ts`
- Modify: `backend/src/routes/admin.ts`
- Modify: `backend/src/routes/adminAnalytics.ts`
- Modify: `backend/src/index.ts`

**Interfaces:**
- `requireAdminPermission(permission: AdminPermission)`.
- `requireAdminStepUp({ maxAgeMs: 600_000 })`.
- `writeAdminAudit({ actor, sessionId, requestId, action, target, before, after, result })`.

- [ ] **Step 1: Write a failing negative authorization matrix**

Assert at minimum:

```ts
expect(await requestAsSupport('POST', '/api/admin/tenants/00000000-0000-4000-8000-000000000001/suspend')).toHaveStatus(403);
expect(await requestAsSupport('GET', '/api/admin/audit-logs')).toHaveStatus(403);
expect(await requestWithRevokedSession('/api/admin/me')).toHaveStatus(401);
expect(await requestFromTenantHost('/api/admin/me')).toHaveStatus(403);
expect(await requestWithStaleStepUp('POST', '/api/admin/users')).toHaveStatus(403);
```

- [ ] **Step 2: Extend `AdminAuditLog`**

Add `requestId`, `sessionId`, `userAgent`, `authLevel`, `result`, and `beforeAfter` JSON fields plus indexes on `(sessionId, createdAt)` and `(targetCompanyId, createdAt)`. Store only allowlisted before/after fields; password hashes, secrets, tokens, recovery codes, prompt content, and raw stack traces are forbidden.

- [ ] **Step 3: Harden `authenticateAdmin`**

It must verify explicit JWT algorithm/issuer/audience, admin host in production, live session state, `securityVersion`, idle and absolute expiry, recovery restriction, and active admin status. Update `lastSeenAt` at most once per five minutes to avoid a write per request.

- [ ] **Step 4: Apply permission and step-up middleware**

Require fresh WebAuthn step-up for:

- tenant suspend/activate/delete and domain changes;
- impersonation;
- admin-user create, role change, password reset, deactivate;
- passkey deletion and recovery-code regeneration;
- threshold changes with enforcement action;
- AI quota changes;
- cross-tenant outbound message initiation;
- session revoke-all.

Read routes require their matching permission. Do not treat `authenticateAdmin` alone as authorization.

- [ ] **Step 5: Use trusted proxy IP rules**

Replace unconditional forwarding-header trust with an Express `trust proxy` function limited to the known reverse-proxy network. `getClientIp()` must use `req.ip` after trust-proxy evaluation and must not parse arbitrary `X-Forwarded-For` itself.

- [ ] **Step 6: Run authorization and audit tests**

Run:

```bash
cd backend
npx vitest run src/middleware/adminAuthorization.test.ts src/services/adminAuditService.test.ts src/routes/admin.test.ts src/routes/adminAnalytics.test.ts src/middleware/auth.test.ts
npm run verify:security
```

Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add backend/prisma/schema.prisma backend/prisma/migrations/20260715123000_admin_audit_context backend/src/middleware/adminAuthorization.ts backend/src/middleware/adminAuthorization.test.ts backend/src/services/adminAuditService.ts backend/src/services/adminAuditService.test.ts backend/src/middleware/auth.ts backend/src/routes/admin.ts backend/src/routes/adminAnalytics.ts backend/src/index.ts
git commit -m "feat(admin-auth): enforce step-up and deny-by-default permissions"
```

### Task 5: Build passkey enrollment, session management, and staged enforcement UI

**Files:**
- Modify: `frontend/package.json`
- Modify: `frontend/package-lock.json`
- Modify: `frontend/src/pages/admin/AdminLogin.tsx`
- Create: `frontend/src/pages/admin/AdminSecurity.tsx`
- Create: `frontend/src/pages/admin/AdminSecurity.test.tsx`
- Create: `frontend/src/components/admin/PasskeyEnrollment.tsx`
- Create: `frontend/src/components/admin/AdminSessions.tsx`
- Modify: `frontend/src/services/adminApi.ts`
- Modify: `frontend/src/store/adminStore.ts`
- Modify: `frontend/src/pages/admin/AdminLayout.tsx`
- Modify: `frontend/src/App.tsx`

**Interfaces:**
- `adminAuthAPI.passwordLogin()`, `verifyPasskey()`, `refreshSession()`, `logout()`, `logoutAll()`.
- `adminSecurityAPI.listPasskeys()`, `enrollPasskey()`, `deletePasskey()`, `listSessions()`, `revokeSession()`, `regenerateRecoveryCodes()`.

- [ ] **Step 1: Install WebAuthn browser dependency**

Run:

```bash
cd frontend
npm install @simplewebauthn/browser@13.3.0
```

- [ ] **Step 2: Write failing login and security-page tests**

Tests must assert password success advances to passkey verification, no access token is persisted, cancelled browser passkey prompts are recoverable, recovery codes render once with copy/download confirmation, active session cannot be silently deleted without step-up, and permission-denied states are explicit.

- [ ] **Step 3: Implement the two-step login UI**

The states are exactly `credentials → passkey → authenticated`, with `recovery` available behind an explicit “Use recovery method” action. Never ask for password and TOTP/passkey in one giant form. Preserve generic credential errors to avoid account enumeration.

- [ ] **Step 4: Keep access token memory-only and refresh via HttpOnly cookie**

`adminStore` persists no auth data. On admin shell mount, call `refreshSession()` once; if the cookie session is active, store only the returned short access token in memory. Logout must call the backend before clearing state.

- [ ] **Step 5: Implement `/admin/security`**

Show passkeys, recovery-code status, active sessions, last-used times, auth level, and revoke controls. Require two passkeys before the page reports “ready for enforcement.” A staged config value has these exact modes:

```ts
type PasskeyEnforcementMode = 'observe' | 'required';
```

`observe` allows existing TOTP admins to sign in only to enroll passkeys and reports readiness. `required` refuses normal admin access without WebAuthn. Promotion to `required` is an operational gate after every active admin has two verified passkeys.

- [ ] **Step 6: Run frontend tests and build**

Run:

```bash
cd frontend
npx vitest run src/pages/admin/AdminSecurity.test.tsx src/pages/admin/AdminPages.test.tsx
npm run lint
npm run build
```

Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add frontend/package.json frontend/package-lock.json frontend/src/pages/admin/AdminLogin.tsx frontend/src/pages/admin/AdminSecurity.tsx frontend/src/pages/admin/AdminSecurity.test.tsx frontend/src/components/admin/PasskeyEnrollment.tsx frontend/src/components/admin/AdminSessions.tsx frontend/src/services/adminApi.ts frontend/src/store/adminStore.ts frontend/src/pages/admin/AdminLayout.tsx frontend/src/App.tsx
git commit -m "feat(admin-ui): add passkey and session security center"
```

---

## Release Slice B — Human-Readable Tenant Activity

### Task 6: Add canonical event context to tenant activity logs

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/20260715130000_activity_event_context/migration.sql`
- Create: `backend/src/services/activityEventService.ts`
- Create: `backend/src/services/activityEventService.test.ts`
- Create: `backend/src/config/activityEventRegistry.ts`
- Modify: `backend/src/middleware/audit.ts`
- Modify: `backend/src/types/express.d.ts`

**Interfaces:**
- `setActivityContext(req, context: ActivityContext): void`.
- `ActivityContext = { eventCode; category; entityType; entityId?; entityLabel?; facilityId?; safeMetadata? }`.
- `writeActivityEvent(req, outcome): Promise<void>`.

- [ ] **Step 1: Write failing event-code and metadata-redaction tests**

Cover:

```ts
expect(event.eventCode).toBe('WORK_ORDER_COMPLETED');
expect(event.entityLabel).toBe('WO-1042');
expect(event.safeMetadata).not.toHaveProperty('password');
expect(event.safeMetadata).not.toHaveProperty('token');
expect(event.safeMetadata).not.toHaveProperty('descriptionBody');
expect(unknownMutation.eventCode).toBe('GENERIC_MUTATION');
```

- [ ] **Step 2: Extend `ActivityLog` additively**

Add nullable `eventCode`, `category`, `entityLabel`, `facilityId`, `requestId`, and `outcome` fields. Add indexes `(companyId, createdAt)`, `(companyId, userId, createdAt)`, `(companyId, eventCode, createdAt)`, and `(facilityId, createdAt)`. Existing rows remain valid.

- [ ] **Step 3: Define stable event codes**

The initial registry must include tenant user/session, facility, system, part, work order, maintenance, inventory, document, feedback, and AI events. Examples:

```ts
export const ACTIVITY_EVENT_CODES = [
  'USER_LOGIN', 'USER_LOGOUT', 'USER_CREATED', 'USER_UPDATED',
  'FACILITY_CREATED', 'FACILITY_UPDATED',
  'WORK_ORDER_CREATED', 'WORK_ORDER_ASSIGNED', 'WORK_ORDER_COMPLETED',
  'MAINTENANCE_RECORDED', 'MAINTENANCE_APPROVED',
  'INVENTORY_ADJUSTED', 'DOCUMENT_UPLOADED',
  'FEEDBACK_SUBMITTED', 'AI_CHAT_COMPLETED', 'GENERIC_MUTATION',
] as const;
```

- [ ] **Step 4: Replace route text logging with structured context**

The middleware may keep raw route/method only in restricted debug metadata, not `description`. Route handlers or services set the semantic context before success. Unknown successful mutations use `GENERIC_MUTATION`; they do not expose `POST /api/...` to the UI.

- [ ] **Step 5: Run migration and tests**

Run:

```bash
cd backend
npx prisma migrate dev --name activity_event_context --create-only
npx prisma validate
npx vitest run src/services/activityEventService.test.ts src/middleware/remaining.test.ts
npx tsc --noEmit
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add backend/prisma/schema.prisma backend/prisma/migrations/20260715130000_activity_event_context backend/src/services/activityEventService.ts backend/src/services/activityEventService.test.ts backend/src/config/activityEventRegistry.ts backend/src/middleware/audit.ts backend/src/types/express.d.ts
git commit -m "feat(activity): add canonical tenant event context"
```

### Task 7: Expose a tenant-filtered activity API with cursor pagination

**Files:**
- Create: `backend/src/routes/adminActivity.ts`
- Create: `backend/src/routes/adminActivity.test.ts`
- Create: `backend/src/services/adminActivityService.ts`
- Create: `backend/src/types/adminActivity.ts`
- Modify: `backend/src/routes/index.ts`
- Modify: `backend/src/routes/adminAnalytics.ts`

**Interfaces:**
- `GET /api/admin/activity?companyId&userId&facilityId&eventCode&category&startDate&endDate&cursor&pageSize`.
- Produces `AdminActivityPage = { items: AdminActivityEvent[]; nextCursor: string | null }`.

- [ ] **Step 1: Write failing filter, cursor, and redaction tests**

Assert combined filters, stable descending `(createdAt,id)` cursor ordering, invalid company/user relationships returning `400`, support-role redaction, and page size clamped to `1..100`.

- [ ] **Step 2: Implement the DTO**

```ts
export interface AdminActivityEvent {
  id: string;
  eventCode: string;
  category: string;
  occurredAt: string;
  outcome: 'SUCCESS' | 'FAILURE';
  actor: { id: string | null; name: string; role: string | null };
  company: { id: string; name: string };
  facility: { id: string; name: string } | null;
  entity: { type: string; id: string | null; label: string | null };
  variables: Record<string, string | number | boolean | null>;
}
```

Do not return raw `description`, IP, endpoint, token, stack trace, or unrestricted metadata. Historical rows derive a safe event code from the registry and fall back to `GENERIC_MUTATION`.

- [ ] **Step 3: Require `activity.read` and audit cross-tenant reads**

Record selected company, filters, item count, request/session IDs, and result. Do not copy returned event payload into `AdminAuditLog`.

- [ ] **Step 4: Deprecate the duplicate analytics activity endpoint**

Keep `/api/admin/analytics/activity-logs` for one release but implement it through `adminActivityService` and add a response deprecation header. New UI uses only `/api/admin/activity`.

- [ ] **Step 5: Run tests**

Run:

```bash
cd backend
npx vitest run src/routes/adminActivity.test.ts src/routes/adminAnalytics.test.ts
npx tsc --noEmit
cd ..
npm run check:raw-sql
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add backend/src/routes/adminActivity.ts backend/src/routes/adminActivity.test.ts backend/src/services/adminActivityService.ts backend/src/types/adminActivity.ts backend/src/routes/index.ts backend/src/routes/adminAnalytics.ts
git commit -m "feat(admin): add tenant-filtered activity timeline API"
```

### Task 8: Build the localized Activity page and shared company scope selector

**Files:**
- Create: `frontend/src/pages/admin/AdminActivity.tsx`
- Create: `frontend/src/pages/admin/AdminActivity.test.tsx`
- Create: `frontend/src/components/admin/AdminScopeSelector.tsx`
- Create: `frontend/src/components/admin/AdminActivityTimeline.tsx`
- Create: `frontend/src/components/admin/AdminActivityFilters.tsx`
- Create: `frontend/src/lib/activityEventLabels.ts`
- Create: `frontend/src/lib/activityEventLabels.test.ts`
- Modify: `frontend/src/services/adminApi.ts`
- Modify: `frontend/src/pages/admin/AdminLayout.tsx`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/i18n/locales/en.json`, `tr.json`, `de.json`, `es.json`, `fr.json`, `ja.json`, `ko.json`, `pt.json`, `ru.json`, `zh.json`, `ar.json`

**Interfaces:**
- `adminActivityAPI.list(params)` consumes the Task 7 endpoint.
- `formatActivityEvent(t, event)` returns localized primary and secondary text.

- [ ] **Step 1: Write failing sentence and filter tests**

Required examples:

```ts
expect(formatActivityEvent(t, workOrderCompleted).primary)
  .toBe('Ayşe Yılmaz completed work order WO-1042.');
expect(formatActivityEvent(t, unknownEvent).primary)
  .toBe('A platform activity occurred.');
expect(screen.queryByText(/POST \/api\//)).not.toBeInTheDocument();
```

Tests must also prove `companyId`, `userId`, date range, event type, and cursor live in the URL and survive remount.

- [ ] **Step 2: Implement safe i18n templates**

Use event-code-to-key mapping such as:

```ts
const EVENT_KEYS: Record<string, string> = {
  USER_LOGIN: 'admin.activity.events.userLogin',
  WORK_ORDER_COMPLETED: 'admin.activity.events.workOrderCompleted',
  FEEDBACK_SUBMITTED: 'admin.activity.events.feedbackSubmitted',
};
```

Unknown values always use `admin.activity.events.fallback`. Technical event code appears only in an explicit details disclosure visible to privileged roles.

- [ ] **Step 3: Build page states and semantics**

Use `<ol>` for the timeline, buttons/links for interactive rows, URL-backed filters, loading skeleton, empty vs filtered-empty, section retry, last-updated indicator, and cursor “load more.” The company selector supports “All companies” and server-side search; selecting a company narrows the user selector.

- [ ] **Step 4: Add route and navigation**

Register `/admin/activity` in both admin route trees in `App.tsx`. Add it under Operations in `AdminLayout`. Do not duplicate route definitions with divergent component lists.

- [ ] **Step 5: Run frontend and i18n gates**

Run:

```bash
cd frontend
npx vitest run src/pages/admin/AdminActivity.test.tsx src/lib/activityEventLabels.test.ts
npm run lint
npm run build
cd ..
node scripts/check-i18n-parity.js --strict
npm run check:i18n-leak
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/pages/admin/AdminActivity.tsx frontend/src/pages/admin/AdminActivity.test.tsx frontend/src/components/admin/AdminScopeSelector.tsx frontend/src/components/admin/AdminActivityTimeline.tsx frontend/src/components/admin/AdminActivityFilters.tsx frontend/src/lib/activityEventLabels.ts frontend/src/lib/activityEventLabels.test.ts frontend/src/services/adminApi.ts frontend/src/pages/admin/AdminLayout.tsx frontend/src/App.tsx frontend/src/i18n/locales
git commit -m "feat(admin-ui): add human-readable tenant activity timeline"
```

---

## Release Slice C — Tenant/User Attributable System Load and Thresholds

### Task 9: Add aggregated API usage, threshold, and alert models

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/20260715140000_usage_metering_thresholds/migration.sql`
- Create: `backend/src/services/usageMetricsService.test.ts`
- Create: `backend/src/services/usageThresholdService.test.ts`

**Interfaces:**
- Produces `ApiUsageBucket`, `UsageThreshold`, and `UsageAlert` models.
- Produces enums `UsageScopeType`, `UsageMetric`, `UsageWindow`, `UsageAlertSeverity`, and `UsageAlertStatus`.

- [ ] **Step 1: Write failing model/service contract tests**

The test contract must prove deterministic bucket keys, no duplicate bucket under concurrent updates, warning/critical threshold evaluation, cooldown deduplication, and alert state transitions.

```ts
expect(bucketKey({ bucketStart, companyId, userId, routeKey, method }))
  .toBe(bucketKey({ bucketStart, companyId, userId, routeKey, method }));
expect(alert.status).toBe('OPEN');
expect(await acknowledgeAlert(alert.id, admin.id)).toMatchObject({ status: 'ACKNOWLEDGED' });
```

- [ ] **Step 2: Add the aggregate bucket**

```prisma
model ApiUsageBucket {
  id               String   @id
  bucketStart      DateTime
  bucketMinutes    Int      @default(1)
  companyId        String
  facilityId       String?
  userId           String?
  routeKey         String
  method           String
  requestCount     Int      @default(0)
  errorCount       Int      @default(0)
  blockedCount     Int      @default(0)
  latencyTotalMs   BigInt   @default(0)
  latencyMaxMs     Int      @default(0)
  latencySamplesMs Json     @default("[]")
  requestBytes     BigInt   @default(0)
  responseBytes    BigInt   @default(0)
  createdAt        DateTime @default(now())
  updatedAt        DateTime @updatedAt

  @@index([companyId, bucketStart])
  @@index([companyId, userId, bucketStart])
  @@index([routeKey, bucketStart])
  @@map("api_usage_buckets")
}
```

`latencySamplesMs` is a bounded reservoir of at most 128 values per bucket, used to approximate p50/p95/p99. It must never grow without bound.

- [ ] **Step 3: Add threshold and alert models**

Use these supported metric codes:

```ts
type UsageMetricCode =
  | 'API_REQUESTS'
  | 'API_ERROR_RATE'
  | 'API_P95_LATENCY_MS'
  | 'API_RESPONSE_BYTES'
  | 'AI_REQUESTS'
  | 'AI_TOKENS'
  | 'AI_COST_USD';
```

`UsageThreshold` stores scope (`PLATFORM`, `COMPANY`, `USER`), `companyId`, optional `userId`, metric, window (`MINUTE`, `HOUR`, `DAY`, `MONTH`), warning/critical decimal values, cooldown minutes, enabled flag, and creator/updater admin IDs. `UsageAlert` stores a unique dedupe key, measured value, threshold value, severity, status, first/last trigger, mute-until, acknowledgement/resolution actor/time, and source window.

Database checks or service validation must enforce:

- `USER` scope requires matching `companyId` and `userId`;
- `COMPANY` scope requires `companyId` and no `userId`;
- critical value is greater than or equal to warning value;
- percentages are between 0 and 100;
- non-AI thresholds cannot use a blocking enforcement action.

- [ ] **Step 4: Create and inspect the migration**

Run:

```bash
cd backend
npx prisma migrate dev --name usage_metering_thresholds --create-only
npx prisma validate
npm run db:generate
```

Expected: additive migration only; baseline untouched.

- [ ] **Step 5: Commit**

```bash
git add backend/prisma/schema.prisma backend/prisma/migrations/20260715140000_usage_metering_thresholds backend/src/services/usageMetricsService.test.ts backend/src/services/usageThresholdService.test.ts
git commit -m "feat(usage): add metering bucket and threshold storage"
```

### Task 10: Meter API work through Redis and flush durable buckets

**Files:**
- Create: `backend/src/middleware/usageMetering.ts`
- Create: `backend/src/middleware/usageMetering.test.ts`
- Create: `backend/src/services/usageMetricsService.ts`
- Create: `backend/src/services/usageMetricsService.test.ts`
- Create: `backend/src/services/usageThresholdService.ts`
- Create: `backend/src/services/usageThresholdService.test.ts`
- Create: `backend/src/workers/usageMetricsWorker.ts`
- Modify: `backend/src/queues/index.ts`
- Modify: `backend/src/index.ts`

**Interfaces:**
- `recordRequestMetric(input: RequestMetricInput): Promise<void>`.
- `flushUsageBuckets(bucketStart: Date): Promise<FlushResult>`.
- `evaluateUsageThresholds(bucketStart: Date): Promise<UsageAlert[]>`.

- [ ] **Step 1: Write failing metering tests**

Cover templated routes, company/user scope from authenticated server context, response finish/close, 2xx/4xx/5xx counts, request/response bytes, bounded latency samples, Redis failure behavior, and exclusion rules.

```ts
expect(metric.routeKey).toBe('/api/work-orders/:id');
expect(metric.routeKey).not.toContain(workOrderId);
expect(metric.companyId).toBe(req.user.companyId);
expect(metric.userId).toBe(req.user.id);
```

- [ ] **Step 2: Implement safe route normalization**

Use `req.baseUrl + req.route.path` after route resolution. If Express does not expose a route template, map to a fixed `UNMATCHED` key. Never store raw URLs, query strings, UUIDs, subdomains, emails, or free-form path segments.

- [ ] **Step 3: Implement Redis aggregation**

Use one-minute keys and an atomic Lua script to increment counters and maintain a 128-sample bounded latency reservoir. Keys expire after 48 hours. API response is never failed because operational telemetry is unavailable; instead emit one rate-limited platform health alert `USAGE_METERING_DEGRADED`.

- [ ] **Step 4: Flush with deterministic database upserts**

The worker reads completed minute buckets, upserts by deterministic `id`, marks the Redis bucket flushed, and retries safely. `id` is SHA-256 over bucket start, company, optional facility/user, route key, and method. The same minute may be flushed repeatedly without double counting.

- [ ] **Step 5: Evaluate thresholds after a successful flush**

Create/update one alert per `thresholdId + scope + windowStart`. A trigger inside cooldown updates `lastTriggeredAt/currentValue`; it does not create alert spam. Muting suppresses notifications but continues measurement. Resolution is automatic after two consecutive clean windows or manual by an authorized admin.

- [ ] **Step 6: Register middleware without touching tenant resolution**

Attach the finish listener after request ID setup and before routes. It reads the final `req.user`, `req.tenantId`, and `req.route` after the request completes. Exclude `/health`, `/api/health`, static assets, auth challenge/refresh endpoints, and the telemetry flush endpoint. Admin API traffic is tracked as platform scope but excluded from tenant/user rankings.

- [ ] **Step 7: Run tests and scope gates**

Run:

```bash
cd backend
npx vitest run src/middleware/usageMetering.test.ts src/services/usageMetricsService.test.ts src/services/usageThresholdService.test.ts
npx tsc --noEmit
cd ..
npm run check:raw-sql
npm run check:upsert
```

Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add backend/src/middleware/usageMetering.ts backend/src/middleware/usageMetering.test.ts backend/src/services/usageMetricsService.ts backend/src/services/usageMetricsService.test.ts backend/src/services/usageThresholdService.ts backend/src/services/usageThresholdService.test.ts backend/src/workers/usageMetricsWorker.ts backend/src/queues/index.ts backend/src/index.ts
git commit -m "feat(usage): meter tenant and user API load"
```

### Task 11: Expose usage, thresholds, and alert actions to platform admins

**Files:**
- Create: `backend/src/routes/adminUsage.ts`
- Create: `backend/src/routes/adminUsage.test.ts`
- Create: `backend/src/types/adminUsage.ts`
- Modify: `backend/src/routes/index.ts`

**Interfaces:**
- `GET /api/admin/usage/overview?period&companyId`.
- `GET /api/admin/usage/tenants?period&sort&cursor&pageSize`.
- `GET /api/admin/usage/users?companyId&period&sort&cursor&pageSize`.
- `GET /api/admin/usage/users/:userId?period`.
- CRUD `/api/admin/usage/thresholds`.
- `GET /api/admin/usage/alerts`.
- `POST /api/admin/usage/alerts/:id/acknowledge`, `/mute`, `/resolve`.

- [ ] **Step 1: Write failing API tests**

Assert required company selection for user rankings, server-side user/company validation, percentage math with zero requests, cursor ordering, period allowlist (`24h`, `7d`, `30d`, `90d`), permission matrix, step-up on threshold mutation, and complete audit records.

- [ ] **Step 2: Return honest load dimensions**

```ts
export interface UsageSummary {
  requests: number;
  errors: number;
  errorRate: number;
  latencyMs: { p50: number; p95: number; p99: number; max: number };
  transferBytes: { request: number; response: number };
  topRoutes: Array<{ routeKey: string; requests: number; p95Ms: number; errors: number }>;
  platform: { cpuPercent: number | null; rssBytes: number; dbLatencyMs: number; uptimeSeconds: number };
  attributionNote: 'PROCESS_METRICS_ARE_PLATFORM_WIDE';
}
```

Do not divide process CPU/RAM by request count and label it tenant consumption. Queue metrics may be added when jobs already carry verified company/user IDs.

- [ ] **Step 3: Implement threshold validation and alert actions**

Only `threshold.manage` may create/update/delete. Acknowledgement and mute record actor/session/request. Threshold deletion is soft-disable if alerts reference it. Alert “message user” is not a direct alert mutation; it opens the support message flow in Slice E.

- [ ] **Step 4: Run tests**

Run:

```bash
cd backend
npx vitest run src/routes/adminUsage.test.ts
npx tsc --noEmit
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/routes/adminUsage.ts backend/src/routes/adminUsage.test.ts backend/src/types/adminUsage.ts backend/src/routes/index.ts
git commit -m "feat(admin): expose usage thresholds and alerts"
```

### Task 12: Build the System Load dashboard and threshold workflow

**Files:**
- Create: `frontend/src/pages/admin/AdminSystemLoad.tsx`
- Create: `frontend/src/pages/admin/AdminSystemLoad.test.tsx`
- Create: `frontend/src/components/admin/SystemLoadChart.tsx`
- Create: `frontend/src/components/admin/UsageRankingTable.tsx`
- Create: `frontend/src/components/admin/ThresholdEditor.tsx`
- Create: `frontend/src/components/admin/UsageAlertDrawer.tsx`
- Modify: `frontend/src/services/adminApi.ts`
- Modify: `frontend/src/pages/admin/AdminLayout.tsx`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/i18n/locales/en.json`, `tr.json`, `de.json`, `es.json`, `fr.json`, `ja.json`, `ko.json`, `pt.json`, `ru.json`, `zh.json`, `ar.json`

**Interfaces:**
- Route: `/admin/system` with tabs `platform`, `companies`, `users`, `alerts`, `thresholds`.
- Company/user selections live in URL query parameters.

- [ ] **Step 1: Write failing dashboard tests**

Tests must cover all tabs, company-to-user drill-down, sortable rankings, platform attribution warning, threshold validation, alert acknowledge/mute/resolve, permission-disabled controls, retry states, and 360px layout.

- [ ] **Step 2: Build platform and attributable-load sections**

Platform cards: CPU, RSS memory, DB latency, uptime, failed logins, queue status. Tenant/user cards: requests, errors, error rate, p95 latency, request/response bytes, top routes, AI summary link. Every chart states its period and last update time.

- [ ] **Step 3: Build threshold/alert actions**

Alert drawer shows current value, warning/critical limit, first/last detected time, source window, state, acknowledgement history, mute choices (`15m`, `1h`, `24h`), and “Message user” when a user scope exists. Mutation errors keep the drawer and input state open.

- [ ] **Step 4: Add route, nav, i18n, and accessibility**

Register `/admin/system` under Operations. Status uses text + icon + color. Tables become cards on mobile. Keyboard users can reach every filter and action; drawers restore focus to the trigger.

- [ ] **Step 5: Run tests and gates**

Run:

```bash
cd frontend
npx vitest run src/pages/admin/AdminSystemLoad.test.tsx
npm run lint
npm run build
cd ..
node scripts/check-i18n-parity.js --strict
npm run check:i18n-leak
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/pages/admin/AdminSystemLoad.tsx frontend/src/pages/admin/AdminSystemLoad.test.tsx frontend/src/components/admin/SystemLoadChart.tsx frontend/src/components/admin/UsageRankingTable.tsx frontend/src/components/admin/ThresholdEditor.tsx frontend/src/components/admin/UsageAlertDrawer.tsx frontend/src/services/adminApi.ts frontend/src/pages/admin/AdminLayout.tsx frontend/src/App.tsx frontend/src/i18n/locales
git commit -m "feat(admin-ui): add tenant and user load control center"
```

---

## Release Slice D — Durable AI Usage, Pricing, and Quotas

### Task 13: Add canonical AI usage, price catalog, and quota policy storage

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/20260715150000_ai_usage_quotas/migration.sql`
- Create: `backend/src/services/ai/aiPricingService.test.ts`
- Create: `backend/src/services/ai/aiQuotaService.test.ts`

**Interfaces:**
- Produces `AiUsageEvent`, `AiPriceCatalog`, `AiQuotaPolicy`.
- Existing `AiCostLog` becomes legacy-read-only after backfill.

- [ ] **Step 1: Write failing pricing and quota tests**

Assert actual provider tokens beat estimates, unknown model pricing remains `UNKNOWN`, local Ollama pricing is `LOCAL_UNPRICED`, historical cost snapshots do not change when catalog rows change, and company/user policies resolve most-specific-first.

- [ ] **Step 2: Add `AiUsageEvent`**

Minimum fields:

```prisma
model AiUsageEvent {
  id                    String   @id @default(uuid())
  requestId             String
  attemptId             String   @unique
  attemptNumber         Int      @default(1)
  companyId             String
  facilityId            String?
  userId                String?
  endpoint               String
  operation              String
  chatbotType            String?
  provider               String
  model                  String
  inputTokensEstimated   Int      @default(0)
  outputTokensEstimated  Int      @default(0)
  inputTokensActual      Int?
  outputTokensActual     Int?
  tokenSource            String
  latencyMs              Int?
  providerLatencyMs      Int?
  retrievalLatencyMs     Int?
  ttftMs                 Int?
  status                 String
  httpStatus              Int?
  errorCode              String?
  calculatedCostUsd      Decimal? @db.Decimal(12, 6)
  providerBilledCostUsd  Decimal? @db.Decimal(12, 6)
  pricingStatus          String
  priceCatalogVersion    String?
  createdAt              DateTime @default(now())
  completedAt            DateTime?

  @@index([companyId, createdAt])
  @@index([companyId, userId, createdAt])
  @@index([companyId, facilityId, createdAt])
  @@index([provider, model, createdAt])
  @@index([requestId])
  @@map("ai_usage_events")
}
```

Do not add prompt/completion/document/error-message columns.

- [ ] **Step 3: Add versioned prices and quota policy**

`AiPriceCatalog` stores provider/model, input/output/cached/batch price per million, currency, effective interval, source URL, version, and active flag. `AiQuotaPolicy` stores scope (`PLATFORM`, `COMPANY`, `USER`), verified company/user IDs, per-minute requests, daily requests, daily tokens, monthly calculated cost, warning percentages `[70,85]`, hard-block flag, and creator/updater admin IDs.

- [ ] **Step 4: Backfill legacy rows in the new migration**

Insert each `ai_cost_logs` row into `ai_usage_events` with:

- `requestId = 'legacy:' || id`;
- `attemptId = 'legacy:' || id`;
- endpoint `legacy-unknown`;
- token source `ESTIMATE`;
- pricing status `LEGACY_ESTIMATE`;
- calculated cost copied from `costUsd`;
- no provider-billed cost.

The migration must be additive and safe to execute once through `prisma migrate deploy`.

- [ ] **Step 5: Create and inspect migration**

Run:

```bash
cd backend
npx prisma migrate dev --name ai_usage_quotas --create-only
npx prisma validate
npm run db:generate
```

Expected: PASS; baseline unchanged.

- [ ] **Step 6: Commit**

```bash
git add backend/prisma/schema.prisma backend/prisma/migrations/20260715150000_ai_usage_quotas backend/src/services/ai/aiPricingService.test.ts backend/src/services/ai/aiQuotaService.test.ts
git commit -m "feat(ai): add durable usage and quota ledger"
```

### Task 14: Route every AI provider call through a metered executor

**Files:**
- Create: `backend/src/services/ai/meteredAiExecutor.ts`
- Create: `backend/src/services/ai/meteredAiExecutor.test.ts`
- Create: `backend/src/services/ai/aiPricingService.ts`
- Create: `backend/src/services/ai/aiQuotaService.ts`
- Modify: `backend/src/services/ai/chatService.ts`
- Modify: `backend/src/services/ai/chatService.test.ts`
- Modify: `backend/src/services/ai/embeddingService.ts`
- Modify: `backend/src/services/ai/embeddingService.test.ts`
- Modify: `backend/src/services/ai/costTracker.ts`
- Modify: `backend/src/routes/ai.ts`
- Modify: `backend/src/workers/documentWorker.ts`
- Modify: `backend/src/queues/index.ts`

**Interfaces:**
- `executeMeteredAI<T>(context, operation): Promise<T>`.
- `reserveQuota(context, estimate): Promise<QuotaReservation>`.
- `settleQuota(reservation, actual): Promise<void>`.

- [ ] **Step 1: Write failing coverage tests for every provider path**

The matrix includes non-stream chat, stream success, stream error, stream client disconnect, query embedding, document embedding, worker retry, provider timeout, provider rate limit, unknown pricing, and usage-event write retry.

- [ ] **Step 2: Implement quota reservation with Redis Lua**

Reserve estimated request/token/cost atomically before provider work. Settle against actual usage and release surplus. Keys include verified company, optional facility/user, window, and policy ID. Two backend instances and process restarts must share the same counters. When Redis is unavailable, AI requests fail closed with `AI_QUOTA_UNAVAILABLE`; core CMMS remains available.

- [ ] **Step 3: Implement provider attempt metering**

Each attempt uses the server request ID plus a unique attempt ID. Persist `SUCCESS`, `ERROR`, `TIMEOUT`, `CANCELLED`, or `RATE_LIMITED` in `finally`. Read actual provider usage metadata when available; otherwise mark estimates. Sanitize errors to stable codes such as `PROVIDER_TIMEOUT`, `PROVIDER_RATE_LIMIT`, `CLIENT_DISCONNECTED`, `METERING_WRITE_FAILED`.

- [ ] **Step 4: Add bounded timeout/retry behavior**

Provider calls use a 30-second abort signal and at most three attempts with jittered exponential backoff for retryable failures. Client disconnect aborts stream work. BullMQ retry remains job-level; attempt IDs prevent double counting and logical request IDs correlate retries.

- [ ] **Step 5: Route chat, stream, embedding, and worker calls through the executor**

Remove direct `logAiCost()` calls after parity tests pass. `AiCostLog` receives no new writes. Worker job payload carries `requestId`, verified `companyId`, `facilityId`, and `userId/uploadedById`.

- [ ] **Step 6: Protect facility scope**

AI request context derives facility from authenticated server state, not the body. RAG search must enforce company and facility; company-wide documents require an explicit shared-scope policy. Add negative tests for Company A→B and Facility A→B access before shipping.

- [ ] **Step 7: Run tests and security gates**

Run:

```bash
cd backend
npx vitest run src/services/ai/meteredAiExecutor.test.ts src/services/ai/chatService.test.ts src/services/ai/embeddingService.test.ts src/__tests__/integration/ai-rag-security.test.ts
npx tsc --noEmit
cd ..
npm run check:raw-sql
npm run check:upsert
```

Expected: PASS; stream and embedding produce usage events.

- [ ] **Step 8: Commit**

```bash
git add backend/src/services/ai/meteredAiExecutor.ts backend/src/services/ai/meteredAiExecutor.test.ts backend/src/services/ai/aiPricingService.ts backend/src/services/ai/aiQuotaService.ts backend/src/services/ai/chatService.ts backend/src/services/ai/chatService.test.ts backend/src/services/ai/embeddingService.ts backend/src/services/ai/embeddingService.test.ts backend/src/services/ai/costTracker.ts backend/src/routes/ai.ts backend/src/workers/documentWorker.ts backend/src/queues/index.ts
git commit -m "feat(ai): meter and enforce every provider operation"
```

### Task 15: Build AI usage APIs and the admin AI control page

**Files:**
- Create: `backend/src/routes/adminAiUsage.ts`
- Create: `backend/src/routes/adminAiUsage.test.ts`
- Create: `frontend/src/pages/admin/AdminAiUsage.tsx`
- Create: `frontend/src/pages/admin/AdminAiUsage.test.tsx`
- Create: `frontend/src/components/admin/AiQuotaEditor.tsx`
- Create: `frontend/src/components/admin/AiUsageBreakdown.tsx`
- Modify: `backend/src/routes/index.ts`
- Modify: `backend/src/routes/adminAnalytics.ts`
- Modify: `frontend/src/services/adminApi.ts`
- Modify: `frontend/src/pages/admin/AdminLayout.tsx`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/i18n/locales/en.json`, `tr.json`, `de.json`, `es.json`, `fr.json`, `ja.json`, `ko.json`, `pt.json`, `ru.json`, `zh.json`, `ar.json`

**Interfaces:**
- `GET /api/admin/ai-usage/overview?period&companyId&userId`.
- `GET /api/admin/ai-usage/companies`, `/users`, `/models`, `/events`.
- CRUD `/api/admin/ai-usage/quotas` and read-only `/pricing`.
- Route: `/admin/ai-usage`.

- [ ] **Step 1: Write failing backend and frontend tests**

Cover company→user drill-down, actual vs estimated token labels, unknown pricing display, model/provider/operation filters, quota percentages, support-role read-only behavior, step-up for quota mutation, cursor pagination, error redaction, and mobile layout.

- [ ] **Step 2: Implement admin APIs**

Return requests, successes/errors, actual/estimated tokens, calculated cost, provider-billed cost when reconciled, p50/p95 latency, TTFT, top users/companies/models, quota consumption, and pricing coverage. Never return prompts, completions, document IDs/chunks, raw provider errors, or raw IPs.

- [ ] **Step 3: Deprecate the old aggregate endpoint**

Keep `/api/admin/analytics/ai-usage` for one release, implement it from the new service, and add a deprecation header. New UI consumes `/api/admin/ai-usage/*` only.

- [ ] **Step 4: Implement AI Usage UI**

Page sections: cost/tokens/requests/latency summary, company ranking, user ranking after company selection, model/provider breakdown, quota progress, quota editor, and event diagnostics. `UNKNOWN` cost is visibly excluded from totals and counted in “pricing coverage.”

- [ ] **Step 5: Run tests and gates**

Run:

```bash
cd backend
npx vitest run src/routes/adminAiUsage.test.ts src/routes/adminAnalytics.test.ts
cd ../frontend
npx vitest run src/pages/admin/AdminAiUsage.test.tsx
npm run lint
npm run build
cd ..
node scripts/check-i18n-parity.js --strict
npm run check:i18n-leak
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add backend/src/routes/adminAiUsage.ts backend/src/routes/adminAiUsage.test.ts backend/src/routes/index.ts backend/src/routes/adminAnalytics.ts frontend/src/pages/admin/AdminAiUsage.tsx frontend/src/pages/admin/AdminAiUsage.test.tsx frontend/src/components/admin/AiQuotaEditor.tsx frontend/src/components/admin/AiUsageBreakdown.tsx frontend/src/services/adminApi.ts frontend/src/pages/admin/AdminLayout.tsx frontend/src/App.tsx frontend/src/i18n/locales
git commit -m "feat(admin): add AI usage and quota control center"
```

---

## Release Slice E — Platform Support Messaging and Feedback Inbox

### Task 16: Add private support thread and message storage

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/20260715160000_support_messaging/migration.sql`
- Create: `backend/src/services/supportService.test.ts`

**Interfaces:**
- Produces `SupportThread`, `SupportMessage`, thread category/status/priority/sender enums.
- Adds optional `Feedback.supportThreadId`.
- Adds notification types `ADMIN_MESSAGE` and `SUPPORT_REPLY`.

- [ ] **Step 1: Write failing privacy and message-integrity tests**

Assert author-only tenant reads, company/user relationship validation, platform-admin access by permission, plain-text length validation, idempotency-key deduplication, unread state, and deleted-user snapshots.

- [ ] **Step 2: Add thread/message models**

`SupportThread` fields: `companyId`, optional `openedByUserId`, user-name snapshot, category (`FEEDBACK`, `SUPPORT`, `USAGE_ALERT`, `ADMIN_MESSAGE`), subject, status (`OPEN`, `AWAITING_ADMIN`, `AWAITING_USER`, `RESOLVED`), priority, optional assigned admin, optional usage-alert ID, `lastMessageAt`, timestamps. Index company/status/last-message and author/last-message.

`SupportMessage` fields: thread ID, sender type (`USER`, `ADMIN`, `SYSTEM`), optional tenant-user/admin IDs, sender-name snapshot, plain-text body (1..5000), unique idempotency key, user/admin read times, created time. No HTML or attachments in v1.

- [ ] **Step 3: Link feedback without losing history**

New feedback creation transactionally creates a support thread and first user message, then sets `Feedback.supportThreadId`. Existing feedback rows are backfilled in the migration with one thread and one message using stored snapshots; `adminNote` remains an internal note and is not exposed as a user-visible reply.

- [ ] **Step 4: Create and inspect the migration**

Run:

```bash
cd backend
npx prisma migrate dev --name support_messaging --create-only
npx prisma validate
npm run db:generate
```

Expected: additive migration, baseline unchanged, legacy feedback preserved.

- [ ] **Step 5: Commit**

```bash
git add backend/prisma/schema.prisma backend/prisma/migrations/20260715160000_support_messaging backend/src/services/supportService.test.ts
git commit -m "feat(support): add private support conversations"
```

### Task 17: Implement tenant support and platform-admin messaging APIs

**Files:**
- Create: `backend/src/services/supportService.ts`
- Create: `backend/src/routes/support.ts`
- Create: `backend/src/routes/support.test.ts`
- Create: `backend/src/routes/adminSupport.ts`
- Create: `backend/src/routes/adminSupport.test.ts`
- Create: `backend/src/routes/feedback.test.ts`
- Modify: `backend/src/routes/feedback.ts`
- Modify: `backend/src/routes/index.ts`
- Modify: `backend/src/services/notificationDispatcher.ts`
- Modify: `backend/src/routes/notificationStream.ts`

**Interfaces:**
- Tenant: `POST /api/support/threads`, `GET /api/support/threads`, `GET /api/support/threads/:id`, `POST /api/support/threads/:id/messages`, `POST /api/support/threads/:id/read`.
- Admin: `GET /api/admin/support/threads`, `GET /api/admin/support/threads/:id`, `POST /api/admin/support/threads`, `POST /api/admin/support/threads/:id/messages`, `PATCH /api/admin/support/threads/:id`, `POST /api/admin/support/threads/:id/read`.

- [ ] **Step 1: Write failing tenant-isolation and authorization tests**

Required negative cases:

```ts
expect(await userAGet(userBThread)).toHaveStatus(404);
expect(await companyAdminGet(employeeThread)).toHaveStatus(404);
expect(await adminMessageWithMismatchedCompanyUser()).toHaveStatus(400);
expect(await supportRoleInitiateCrossTenantMessage()).toHaveStatus(403);
expect(await duplicateIdempotencyKey()).toReturnSameMessage();
```

- [ ] **Step 2: Implement tenant routes with tenant Prisma**

Every tenant route derives company/user from `req.user`, uses `getTenantPrisma(req.user.companyId)`, and adds `openedByUserId = req.user.id` to reads. Tenant ADMIN status does not widen support-thread visibility.

- [ ] **Step 3: Implement platform admin reads and tenant-scoped writes**

Admin list/read uses the platform client under `support.read` with role-based redaction. `PLATFORM_SUPPORT` may list/read only threads assigned to that admin; `SUPER_ADMIN` and `PLATFORM_ADMIN` may read all threads. For a new outbound message, resolve the target user globally, take `companyId` from that record, then write thread/message/notification through `getTenantPrisma(companyId)` in one transaction. Ignore any request body `companyId` that conflicts with the user record.

- [ ] **Step 4: Enforce messaging controls**

Individual in-app messages only; no bulk/broadcast in v1. Require WebAuthn step-up to initiate a new cross-tenant thread, `support.message`, per-admin and per-recipient rate limits, plain text, idempotency key, and admin audit. Replies to an existing assigned thread require `support.reply` and no new step-up if the current session was stepped up within 10 minutes.

- [ ] **Step 5: Deliver notifications without using them as history**

Create `Notification` rows with thread/message IDs and safe preview. Emit the existing authenticated notification stream event. Marking a notification read does not mark the support thread read; each API explicitly updates message/thread read state.

- [ ] **Step 6: Integrate feedback creation**

`POST /api/feedback` creates feedback/thread/message transactionally. Replace hardcoded error shapes with `{ error: { code, message } }`. Tenant company-admin email notification may remain best-effort, but platform inbox notification is durable.

- [ ] **Step 7: Run tests and tenant scope gates**

Run:

```bash
cd backend
npx vitest run src/routes/support.test.ts src/routes/adminSupport.test.ts src/services/supportService.test.ts src/routes/feedback.test.ts
npx tsc --noEmit
cd ..
npm run check:raw-sql
npm run check:upsert
```

Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add backend/src/services/supportService.ts backend/src/routes/support.ts backend/src/routes/support.test.ts backend/src/routes/adminSupport.ts backend/src/routes/adminSupport.test.ts backend/src/routes/feedback.ts backend/src/routes/feedback.test.ts backend/src/routes/index.ts backend/src/services/notificationDispatcher.ts backend/src/routes/notificationStream.ts
git commit -m "feat(support): add tenant to platform messaging APIs"
```

### Task 18: Build tenant Support Center and platform Feedback & Messages inbox

**Files:**
- Create: `frontend/src/pages/SupportCenter.tsx`
- Create: `frontend/src/pages/SupportCenter.test.tsx`
- Create: `frontend/src/pages/admin/AdminSupportInbox.tsx`
- Create: `frontend/src/pages/admin/AdminSupportInbox.test.tsx`
- Create: `frontend/src/components/admin/AdminMessageComposer.tsx`
- Create: `frontend/src/components/admin/AdminUserDetailDrawer.tsx`
- Create: `frontend/src/components/support/SupportThreadList.tsx`
- Create: `frontend/src/components/support/SupportConversation.tsx`
- Create: `frontend/src/services/api/support.ts`
- Modify: `frontend/src/components/FeedbackWidget.tsx`
- Modify: `frontend/src/components/AssistantDock.tsx`
- Modify: `frontend/src/pages/admin/AdminLayout.tsx`
- Modify: `frontend/src/pages/admin/AdminUsers.tsx`
- Modify: `frontend/src/services/adminApi.ts`
- Modify: `frontend/src/services/api/index.ts`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/i18n/locales/en.json`, `tr.json`, `de.json`, `es.json`, `fr.json`, `ja.json`, `ko.json`, `pt.json`, `ru.json`, `zh.json`, `ar.json`

**Interfaces:**
- Tenant route `/support` lists only the signed-in user's threads.
- Admin route `/admin/feedback` provides feedback/message inbox.
- `AdminMessageComposer` can receive `userId`, `companyId`, optional `usageAlertId`, and optional existing `threadId`.

- [ ] **Step 1: Write failing inbox and conversation tests**

Cover new ticket, reply, unread state, tenant privacy, admin company/user/status/type/date/search filters, status transitions, internal note separation, new outbound message confirmation, alert-to-message prefill, mutation error preservation, notification deep link, and keyboard-only operation.

- [ ] **Step 2: Implement tenant Support Center**

Every authenticated user can create a problem/feedback thread, view their own history, reply, mark read, and see resolution state. Preserve the quick `FeedbackWidget`, but submit into the same support service and link to the resulting conversation.

- [ ] **Step 3: Implement platform inbox**

Desktop uses list + detail split view; mobile uses list then drawer/page. Filters are URL-backed. Detail shows tenant, user, feedback type, messages, internal note, status, priority, assignment, audit timestamps, and reply composer. Internal notes are visually and semantically distinct from user-visible messages.

- [ ] **Step 4: Add user-detail messaging and threshold handoff**

`AdminUsers` opens `AdminUserDetailDrawer`, which shows verified tenant identity, usage summary, message history, and “Send message.” `UsageAlertDrawer` links to the same composer with alert context; the admin confirms recipient and body before sending.

- [ ] **Step 5: Add routes, navigation, i18n, and accessible states**

Add `/support` to tenant routes and `/admin/feedback` under Management. Interactive rows are buttons/links, not clickable `div`s. Dialog/drawer focus is trapped, Escape works, and focus returns to the trigger. Status never relies on color alone. Touch targets are at least 44×44 CSS pixels.

- [ ] **Step 6: Run tests and gates**

Run:

```bash
cd frontend
npx vitest run src/pages/SupportCenter.test.tsx src/pages/admin/AdminSupportInbox.test.tsx
npm run lint
npm run build
cd ..
node scripts/check-i18n-parity.js --strict
npm run check:i18n-leak
```

Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add frontend/src/pages/SupportCenter.tsx frontend/src/pages/SupportCenter.test.tsx frontend/src/pages/admin/AdminSupportInbox.tsx frontend/src/pages/admin/AdminSupportInbox.test.tsx frontend/src/components/admin/AdminMessageComposer.tsx frontend/src/components/admin/AdminUserDetailDrawer.tsx frontend/src/components/support/SupportThreadList.tsx frontend/src/components/support/SupportConversation.tsx frontend/src/services/api/support.ts frontend/src/components/FeedbackWidget.tsx frontend/src/components/AssistantDock.tsx frontend/src/pages/admin/AdminLayout.tsx frontend/src/pages/admin/AdminUsers.tsx frontend/src/services/adminApi.ts frontend/src/services/api/index.ts frontend/src/App.tsx frontend/src/i18n/locales
git commit -m "feat(ui): add support center and platform inbox"
```

---

## Release Slice F — Integration, Quality Gates, and Safe Rollout

### Task 19: Add end-to-end security, isolation, and operator journeys

**Files:**
- Create: `tests/e2e/admin-security.spec.ts`
- Create: `tests/e2e/admin-activity-usage.spec.ts`
- Create: `tests/e2e/admin-ai-usage.spec.ts`
- Create: `tests/e2e/support-messaging.spec.ts`
- Create: `stress-test/07-usage-metering-thresholds.js`
- Modify: `stress-test/run-all.sh`

**Interfaces:**
- Browser flows use same-session navigation because access tokens are memory-only.
- Test fixtures use two companies, two facilities per company, at least two users per company, and three admin roles.

- [ ] **Step 1: Write E2E scenarios**

The canonical flow set is:

1. Password step cannot enter admin app without passkey.
2. WebAuthn success creates session; revoked session becomes `401` on next request.
3. `PLATFORM_SUPPORT` cannot manage tenant/admin/quota but can read assigned support threads.
4. Company A activity/user selector never exposes Company B users.
5. Human activity text contains no raw API path.
6. Company/user load drill-down matches seeded request buckets.
7. Threshold breach opens one deduplicated alert and manual message reaches only the target user.
8. AI stream and embedding appear in company/user usage, and quota block prevents provider call.
9. Tenant user opens a support thread; platform admin replies; another tenant/user receives `404`.
10. Admin security, activity, system, AI, tenants, users, feedback routes render without console errors.

- [ ] **Step 2: Add load tests**

Generate concurrent request aggregation and threshold evaluation. Acceptance:

- 20 simultaneous requests do not lose/double-count buckets;
- Redis quota does not permit more than configured concurrent AI reservations;
- usage metering adds less than 5 ms p95 application overhead when Redis is healthy;
- one-minute flush is idempotent;
- alert dedupe produces one open alert per threshold/window/scope.

- [ ] **Step 3: Run canonical E2E and stress tests**

Run:

```bash
npm run test:e2e
cd stress-test
./run-all.sh
```

Expected: PASS. If external provider credentials are absent, AI provider calls use the existing test adapter; quota/metering logic still runs end-to-end.

- [ ] **Step 4: Commit**

```bash
git add tests/e2e/admin-security.spec.ts tests/e2e/admin-activity-usage.spec.ts tests/e2e/admin-ai-usage.spec.ts tests/e2e/support-messaging.spec.ts stress-test/07-usage-metering-thresholds.js stress-test/run-all.sh
git commit -m "test(admin): cover security usage and support journeys"
```

### Task 20: Run the full release gate and perform self-review

**Files:**
- Modify only files required by failures introduced by this branch.
- Create: `docs/reports/admin-control-plane-v1-release-evidence.md`

- [ ] **Step 1: Run backend gate**

```bash
cd backend
npx tsc --noEmit
npm run lint
npm test
npm run build
npm run verify:security
```

Expected: all commands exit `0`.

- [ ] **Step 2: Run frontend gate**

```bash
cd frontend
npm run lint
npm test
npm run build
```

Expected: all commands exit `0`.

- [ ] **Step 3: Run repository invariants**

```bash
cd ..
npm run check:i18n-leak
node scripts/check-i18n-parity.js --strict
npm run check:raw-sql
npm run check:upsert
npm run test:e2e
```

Expected: all commands exit `0`.

- [ ] **Step 4: Perform adversarial self-review**

Verify manually:

- every admin route has permission middleware beyond authentication;
- every high-risk mutation has fresh step-up and audit;
- admin tokens are absent from browser storage, URLs, logs, and error payloads;
- every tenant message mutation uses tenant Prisma after server-side target resolution;
- every activity/usage/AI query filters only allowlisted fields and page sizes;
- AI events contain no content/PII and unknown prices are not zeroed;
- request metering cannot create cardinality from IDs/query strings;
- support thread author isolation has negative tests;
- all new migrations are additive and the baseline is untouched;
- no files in `god-dashboard/` or protected infrastructure changed.

- [ ] **Step 5: Record evidence**

The release evidence document records exact commit SHA, migration names, test counts/results, E2E coverage, stress numbers, known residual risks, and rollout flags. It must distinguish current evidence from assumptions.

- [ ] **Step 6: Commit**

```bash
git add docs/reports/admin-control-plane-v1-release-evidence.md
git commit -m "docs(admin): record control plane release evidence"
```

### Task 21: Stage production rollout with explicit stop gates

**Files:**
- Modify: `backend/.env.example`
- Modify: `.env.production.example`
- Modify: `docs/reports/admin-control-plane-v1-release-evidence.md`

- [ ] **Step 1: Document required configuration without secrets**

Add names and validation rules for dedicated admin JWT secret, WebAuthn RP ID/origin, admin session durations, Turnstile hostname/action, passkey enforcement mode, Redis quota prefixes, and metering/flush settings. Example files contain no real keys or recovery codes.

- [ ] **Step 2: Deploy Slice A in observe mode after explicit approval**

Push the reviewed branch and immutable SHA. On `ssh neryth`, run the existing deploy script with the exact branch and SHA. Do not edit Compose/Caddy. Verify migrations, health, admin password→passkey enrollment, session revoke, and console output. Keep passkey enforcement `observe` until every active admin has two credentials.

- [ ] **Step 3: Stop for admin enrollment confirmation**

Obtain explicit confirmation that all active admin accounts have two working passkeys and recovery codes stored offline. Test one recovery session and immediately revoke it. Only then promote enforcement to `required` in a separately approved deployment.

- [ ] **Step 4: Deploy Slices B–E behind read-first rollout**

Enable activity and usage read paths first. Keep thresholds notification-only. Enable AI quota warning at 70%/85%; do not hard-block until seven days of measured data show expected baselines. Enable individual support messaging after privacy/isolation E2E passes in production smoke.

- [ ] **Step 5: Verify production**

Verify in one authenticated browser session:

- `/admin/security`, `/admin/activity`, `/admin/system`, `/admin/ai-usage`, `/admin/feedback`;
- company selector and user drill-down with two known tenants;
- no raw API labels in activity;
- one controlled threshold alert and one controlled message to a test user;
- AI usage event for one chat and one embedding;
- revoked admin session rejected;
- browser console zero errors/warnings relevant to Neryth;
- `scripts/monitor.sh` and service health pass.

- [ ] **Step 6: Roll back on hard failures**

Hard rollback triggers: admin lockout, cross-tenant data exposure, duplicate/missing usage ledger entries, quota bypass, message privacy breach, migration failure, health failure, or relevant browser console security error. Use the existing deploy script rollback path; never rewrite migrations or force-reset production.

---

## Acceptance Matrix

| User requirement | Implemented by | Ship evidence |
|---|---|---|
| Human-readable user movement | Tasks 6–8 | Event-code tests; no raw API labels; 11-locale parity |
| Select a company and inspect activity | Tasks 7–8 | Combined company/user/date/event filters with cursor pagination |
| Detailed company/user system load | Tasks 9–12 | Request/error/latency/bytes drill-down; honest platform metrics label |
| Thresholds and message overloaded users | Tasks 9–12, 17–18 | Alert dedupe/state tests; explicit message confirmation and tenant validation |
| Strong admin security and leak resistance | Tasks 1–5, 19–21 | WebAuthn, revocable sessions, host/RBAC/step-up tests, staged enforcement |
| AI API usage and limits | Tasks 13–15 | Stream/chat/embedding ledger; company/user quota tests; unknown pricing handling |
| Every user can contact platform admin | Tasks 16–18 | Author-only support threads, platform inbox, reply notifications |

## Explicit Non-Goals for V1

- Bulk or broadcast admin messaging.
- Automatic suspension of a tenant/user because of general API load.
- Pretending process CPU/RAM can be accurately allocated to a tenant without full tracing.
- Storing or displaying AI prompt/completion/document content in usage analytics.
- Email as the source of truth for support conversations; in-app thread history is canonical.
- Replacing the tenant auth system or migrating to an external identity provider.
- Editing `god-dashboard/`, reverse-proxy configuration, Docker/Compose, or the V7.6 baseline migration.

## Residual Risks After Completion

- A privileged browser XSS can act inside an active session; CSP, dependency hygiene, and step-up reduce but do not eliminate this.
- Database or dedicated admin signing-secret compromise remains catastrophic; key rotation and offline incident procedures are still required.
- WebAuthn synced passkeys depend on the security of the admin's platform account; hardware security keys should be recommended for SUPER_ADMIN.
- Operational request buckets are highly reliable but not billing-grade. AI quota decisions use the durable AI ledger plus atomic Redis reservations instead.
- Provider-billed AI cost may lag or differ from token-derived calculated cost; UI must label both and reconciliation remains separate.
- A malicious platform admin can access cross-tenant data within granted permissions; immutable external audit export would be an additional defense.

## Plan Self-Review Checklist

- [ ] Every requirement in the acceptance matrix maps to at least one backend task, frontend task, and verification step.
- [ ] No task modifies protected infrastructure, `tenantResolver.ts`, `god-dashboard/`, or the squashed baseline migration.
- [ ] All interfaces named in later tasks are defined in an earlier or same task.
- [ ] All cross-tenant writes resolve target scope server-side and then use tenant Prisma.
- [ ] All new admin powers are sequenced after privileged-access security.
- [ ] The plan contains no unbounded telemetry cardinality, content logging, silent zero pricing, or false CPU attribution.
- [ ] Production rollout includes explicit human approval before passkey enforcement and each deploy.
