# Admin TOTP and Trusted Device Implementation Plan

> **For Codex:** REQUIRED SUB-SKILL: Use executing-plans to implement this plan task-by-task.

**Goal:** Replace password-only platform-admin access with a free authenticator-app second factor, 16 one-time recovery codes, and revocable seven-day trusted-device tokens.

**Architecture:** Password and Turnstile verification issue a five-minute, purpose-bound MFA challenge instead of an admin session. A 6-digit RFC 6238 TOTP or one recovery code completes login. Admins without TOTP receive a restricted password bootstrap session that can only enroll an authenticator and save the 16 recovery codes. Trusted-device cookies contain a random bearer token; PostgreSQL stores only its SHA-256 hash, binds it to the admin security version, rotates it on every use, and never extends its seven-day absolute expiry.

**Tech Stack:** Express, TypeScript, Prisma/PostgreSQL 16, otplib, qrcode, React 18, TanStack Query, Zustand, Vitest, Testing Library.

---

### Task 1: Freeze the security contract with failing tests

**Files:**
- Create: `backend/src/services/adminTotpService.test.ts`
- Create: `backend/src/services/adminTrustedDeviceService.test.ts`
- Modify: `backend/src/routes/adminAuth.test.ts`
- Modify: `backend/src/routes/adminAuth.audit.test.ts`
- Modify: `backend/src/routes/adminBootstrap.test.ts`
- Modify: `backend/src/middleware/adminAuthorization.test.ts`
- Modify: `frontend/src/pages/admin/AdminPages.test.tsx`
- Modify: `frontend/src/pages/admin/AdminSecurity.test.tsx`

**Step 1: Write failing backend service tests**

Assert 30-second/6-digit TOTP compatibility, encrypted secret persistence, accepted-step replay rejection, exactly 16 unique recovery codes, trusted-token hashing, seven-day absolute expiry, rotation without extension, security-version binding, and atomic one-use consumption.

**Step 2: Write failing route and authorization tests**

Assert password login returns a short-lived MFA challenge, TOTP completion creates `PASSWORD_TOTP`, remembered-device completion skips TOTP only for a valid rotating cookie, bootstrap `PASSWORD` sessions cannot enter the control plane, recovery sessions remain restricted, and password-only sessions cannot satisfy privileged step-up.

**Step 3: Write failing frontend tests**

Assert the login state machine renders authenticator/recovery stages and the seven-day checkbox, while Security renders QR/manual setup, 16 one-time codes, recovery regeneration, and trusted-device revocation.

**Step 4: Run the focused RED gate**

Run the new backend and frontend test files and record that they fail only because the new contract is not implemented.

### Task 2: Add durable TOTP and trusted-device data

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/20260825113000_admin_totp_trusted_devices/migration.sql`
- Modify: `backend/src/config/index.ts`
- Modify: `backend/src/config/secretIsolation.ts`
- Modify: `backend/src/config/secretIsolation.test.ts`
- Modify: `backend/.env.example`
- Modify: `.env.production.example`

**Step 1: Extend the schema**

Add pending encrypted TOTP secret, last accepted TOTP time step, and `AdminTrustedDevice` with token hash, security-version binding, user-agent label/hash, last-used, absolute expiry, revocation, and tenant-independent admin relation/indexes.

**Step 2: Add the forward-only migration**

Create the table/indexes/FK and reset legacy unencrypted TOTP/recovery material so the owner must perform one clean enrollment under the new encrypted contract.

**Step 3: Require a dedicated production encryption key**

Require `SECRET_ENCRYPTION_KEY` in production, ensure it is 32+ bytes and distinct from other credential roles, and document generation in both environment examples.

**Step 4: Validate schema and configuration tests**

Run Prisma validation and the focused config tests.

### Task 3: Implement TOTP, recovery, and trusted-device services

**Files:**
- Create: `backend/src/services/adminTotpService.ts`
- Create: `backend/src/services/adminTrustedDeviceService.ts`
- Modify: `backend/src/services/adminTotpService.test.ts`
- Modify: `backend/src/services/adminTrustedDeviceService.test.ts`

**Step 1: Implement TOTP enrollment and verification**

Generate a 160-bit Base32 secret, build a Neryth Admin `otpauth://` URI, encrypt the stored secret, accept only 6 digits with a 30-second period and bounded past-only tolerance, and return the exact accepted time step for compare-and-set replay protection.

**Step 2: Implement 16 recovery codes**

Generate 16 independently random, human-readable codes, hash each with bcrypt cost 12, normalize user input, show plaintext only in the creation response, and consume via `usedAt IS NULL` compare-and-set.

**Step 3: Implement trusted-device rotation**

Issue 32-byte random tokens, persist SHA-256 hashes only, bind to admin/security version, rotate on every accepted use, preserve the original absolute expiry, and fail closed on expiry/revocation/concurrent reuse.

**Step 4: Run service GREEN tests**

Run both service suites including concurrency/replay cases.

### Task 4: Bind MFA to admin login and authorization

**Files:**
- Modify: `backend/src/routes/adminAuth.ts`
- Modify: `backend/src/routes/adminAuth.test.ts`
- Modify: `backend/src/routes/adminAuth.audit.test.ts`
- Modify: `backend/src/routes/adminBootstrap.ts`
- Modify: `backend/src/routes/adminBootstrap.test.ts`
- Modify: `backend/src/middleware/adminAuthorization.ts`
- Modify: `backend/src/middleware/adminAuthorization.test.ts`
- Modify: `backend/src/index.ts`
- Modify: `backend/src/routes/auth.ts`

**Step 1: Implement the two-stage login**

Make password+Turnstile return a five-minute purpose-bound MFA challenge when TOTP is enabled. Complete it with `/admin/login/totp`; use a valid trusted-device cookie only after password verification and rotate the cookie on success. Accounts without TOTP receive a restricted `PASSWORD` bootstrap session.

**Step 2: Bind recovery login to the password challenge**

Allow one unused recovery code to consume the MFA challenge, issue only a restricted `RECOVERY` session, never issue a trusted-device token, and preserve the legacy password+recovery contract only if it remains equally rate-limited and second-factor protected.

**Step 3: Implement enrollment and security inventory**

Add status/setup/enable/step-up endpoints. Enabling TOTP atomically installs the pending secret, records replay state, generates 16 recovery codes, revokes trusted devices and other sessions, upgrades the current session, increments security version, and returns a replacement access token plus codes once.

**Step 4: Implement recovery-code and trusted-device management**

Regeneration requires a fresh TOTP; listing never returns hashes; revocation is admin-bound and audited; current-cookie revocation clears the cookie.

**Step 5: Close authorization bypasses**

Reject `PASSWORD` and `RECOVERY` sessions from all control-plane routes, accept only completed MFA for privileged operations, remove the legacy plaintext TOTP endpoints, and attach the existing brute-force limiter to every new verification route.

**Step 6: Run route/middleware GREEN tests**

Run login, audit, bootstrap, authorization, rate-limit, and auth-router regression suites.

### Task 5: Implement the admin login and Security UX

**Files:**
- Modify: `frontend/src/pages/admin/AdminLogin.tsx`
- Modify: `frontend/src/pages/admin/AdminPages.test.tsx`
- Modify: `frontend/src/pages/admin/AdminSecurity.tsx`
- Modify: `frontend/src/pages/admin/AdminSecurity.test.tsx`
- Create: `frontend/src/components/admin/AdminTotpEnrollment.tsx`
- Create: `frontend/src/components/admin/AdminRecoveryCodes.tsx`
- Create: `frontend/src/components/admin/AdminTrustedDevices.tsx`
- Modify: `frontend/src/services/adminApi.ts`
- Modify: `frontend/src/store/adminStore.ts`
- Modify: `frontend/src/pages/admin/AdminLayout.tsx`
- Modify: `frontend/src/components/admin/AdminSessions.tsx`
- Modify: `frontend/src/i18n/locales/{en,tr,de,es,fr,ja,ko,pt,ru,zh,ar}.json`

**Step 1: Build the login state machine**

Keep email/password as the first screen, render a six-digit authenticator screen only when challenged, offer recovery-code mode, expose an explicit “trust this device for 7 days” checkbox, and keep all challenge/session tokens in memory.

**Step 2: Build enrollment and recovery UX**

Render QR and manual secret, require a live code before activation, display all 16 recovery codes once with copy/download affordances, and lock other admin navigation until setup is complete.

**Step 3: Build trusted-device management**

List recognizable device labels, first/last use and absolute expiry; support individual revocation and explain that critical actions can still require a fresh authenticator code.

**Step 4: Update all 11 locales**

Replace passkey-facing copy with authenticator-app language and maintain strict key parity without leaking internal enum/database names.

**Step 5: Run frontend GREEN tests**

Run focused UI/service/store tests, strict i18n parity, i18n leak, TypeScript, lint, and production build.

### Task 6: Verify migrations, regressions, and the original security finding

**Files:**
- Modify only if a verified defect is found in files above.

**Step 1: Test migration on disposable PostgreSQL 16**

Apply the complete migration chain, verify exact columns/indexes/FKs, legacy factor invalidation, trusted-token uniqueness, and rollback-free startup compatibility; remove the disposable database/container.

**Step 2: Run backend quality gates**

Run focused suites, full backend tests, typecheck, build, lint, raw-SQL and upsert tenant-scope checks, Prisma validation, and diff check.

**Step 3: Run frontend quality gates**

Run focused and full frontend tests, build/typecheck/lint, strict 11-locale parity, i18n leak, and diff check.

**Step 4: Perform an adversarial bypass review**

Verify no password-only, stale TOTP, reused recovery code, expired/rotated trusted token, security-version mismatch, legacy TOTP endpoint, or bootstrap route can mint/use a full control-plane session.

**Step 5: Re-run the exact security diff scan**

Confirm the prior missing-second-factor High is closed on the final byte set, report any residual findings, and do not claim deployment readiness without the production encryption key and a real authenticator enrollment rehearsal.

