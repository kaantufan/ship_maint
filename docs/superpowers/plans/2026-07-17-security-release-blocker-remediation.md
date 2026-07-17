# Security Release Blocker Remediation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close every source-controlled P1/P2 security blocker, prepare protected infrastructure changes with rollback evidence, and move the Neryth release decision from HOLD to GO only after the full security and performance gates prove it.

**Architecture:** Authentication, authorization, rate limiting, AI egress, WebSocket and upload controls remain deny-by-default at the Express boundary and are backed by Redis/PostgreSQL where cross-process durability matters. Edge, container, server, backup and deployment changes use separate canary/rollback checkpoints because they touch protected production infrastructure.

**Tech Stack:** Node.js 22.13+, TypeScript 5.9, Express 4.18, jsonwebtoken, Prisma/PostgreSQL 16, Redis/ioredis, Socket.IO 4, React 18, Vitest 3, Playwright, k6, Cloudflare, Caddy and Docker Compose.

## Global Constraints

- Work only in `/Users/kaantufan/Desktop/neryth-security-test-16-tem` on `security_test_16_tem`; never mutate the dirty primary checkout.
- Every tenant query uses `companyId`; facility-bound data and RAG use both `companyId` and `facilityId`.
- Browser auth is cookie-only. Bearer authentication remains an explicit non-browser contract and never receives refresh tokens in JSON.
- User access JWTs use HS256, issuer `neryth-user`, audience `neryth-api`, and type `user` or reviewed `impersonation`.
- Cross-tenant object access is 404; same-tenant insufficient privilege is 403.
- Route inventory reaches zero `FAIL` and zero `UNKNOWN`; no broad allowlist, prefix exemption or parser-ignore path is accepted.
- Security counters are shared across processes and have an explicit fail-closed/fail-limited policy; auth and AI limits never silently fall back to process-local counters in production.
- No secret, token, cookie, real customer identifier or payload body enters Git, reports, argv or logs.
- Caddyfile, Dockerfiles, Compose, firewall, Cloudflare, production secrets, backup restore and deploy require explicit human approval immediately before mutation.
- Production receives no fuzzing, credential stuffing, upload bomb, DDoS or destructive test.
- Each source task uses a failing test first, focused green evidence, an independent read-only review and a separate commit.

---

### Task 1: Eliminate QR batch-print stored XSS

**Files:**
- Modify: `frontend/src/lib/qrPrint.ts`
- Modify: `frontend/src/lib/qrPrint.test.ts`
- Modify: `frontend/src/components/QRPrintSheet.tsx`

**Interfaces:**
- Produces: `renderQrPrintSheetDocument(document, options): readonly HTMLImageElement[]`.
- Enforces: PNG data URLs only; all stored strings enter the print DOM through `textContent`.

- [x] **Step 1: Add hostile facility/name/subtitle regression and invalid-image tests**
- [x] **Step 2: Confirm RED with missing `renderQrPrintSheetDocument`**
- [x] **Step 3: Replace `document.write` with DOM construction, clear `window.opener`, and print after images settle**
- [x] **Step 4: Run `npm test -- --run src/lib/qrPrint.test.ts`, `npx tsc --noEmit`, focused ESLint and `rg 'document\.write'`**
- [x] **Step 5: Commit as `fix(security): eliminate QR print HTML injection`**
- [x] **Step 6: Preserve synchronous popup activation, add the component regression, and obtain independent approval**

### Task 2: Bind every user access token to one cryptographic context

**Files:**
- Create: `backend/src/config/userAccessTokenContract.ts`
- Create: `backend/src/config/userAccessTokenContract.test.ts`
- Modify: `backend/src/services/authService.ts`
- Modify: `backend/src/middleware/auth.ts`
- Modify: `backend/src/socket/middleware/socketAuth.ts`
- Modify: `backend/src/routes/auth.ts`
- Modify: `backend/src/routes/admin.ts`
- Test: `backend/src/middleware/auth.test.ts`
- Test: `backend/src/socket/middleware/socketAuth.test.ts`

**Interfaces:**
- Produces: `USER_ACCESS_TOKEN_VERIFY_OPTIONS`, `userAccessTokenSignOptions(expiresIn)`.
- Contract:

```ts
export const USER_ACCESS_TOKEN_VERIFY_OPTIONS = Object.freeze({
    algorithms: ['HS256'] as const,
    issuer: 'neryth-user',
    audience: 'neryth-api',
});
```

- [x] **Step 1: Add tests that reject missing issuer, wrong audience and non-HS256 user/impersonation tokens**

Run:

```bash
npm --prefix backend test -- --run src/config/userAccessTokenContract.test.ts src/middleware/auth.test.ts src/socket/middleware/socketAuth.test.ts
```

Expected before implementation: wrong-audience and missing-issuer tokens are accepted or sign helpers are missing.

- [x] **Step 2: Centralize sign/verify options and apply them to login, refresh, logout, socket and impersonation paths**

Every access-token sign call uses:

```ts
jwt.sign(payload, config.jwtSecret, userAccessTokenSignOptions(expiresIn));
```

Every access-token verification uses:

```ts
jwt.verify(token, config.jwtSecret, USER_ACCESS_TOKEN_VERIFY_OPTIONS);
```

- [x] **Step 3: Run focused suites, backend typecheck and lint**

```bash
npm --prefix backend test -- --run src/config/userAccessTokenContract.test.ts src/middleware/auth.test.ts src/socket/middleware/socketAuth.test.ts src/routes/auth.test.ts
npm --prefix backend exec -- tsc --noEmit
npm --prefix backend run lint
```

- [x] **Step 4: Commit `fix(security): enforce user access token contract`**

### Task 3: Migrate browser sessions to cookie-only transport

**Files:**
- Modify: `backend/src/routes/auth.ts`
- Modify: `backend/src/routes/auth.test.ts`
- Modify: `frontend/src/store/authStore.ts`
- Modify: `frontend/src/store/authStore.test.ts`
- Modify: `frontend/src/services/client.ts`
- Modify: `frontend/src/services/sessionRefresh.ts`
- Modify: `frontend/src/services/sessionRefresh.test.ts`
- Modify: `frontend/src/pages/Login.tsx`
- Modify: `frontend/src/services/api/auth.ts`
- Modify: `frontend/src/hooks/useAIChat.ts`
- Modify: `frontend/src/hooks/useSocket.ts`
- Modify: `frontend/src/store/adminStore.ts`
- Modify: `frontend/src/pages/admin/TenantDetail.tsx`
- Modify: `backend/src/socket/socketServer.ts`
- Modify: `backend/src/routes/admin.ts`

**Interfaces:**
- Login response: `{ success: true, data: { user } }`; refresh response: `{ success: true, data: null }`.
- `authenticate` may still accept `Authorization: Bearer` for explicit API clients, but the SPA never reads or sends it.
- `refreshAndHydrateSession(): Promise<void>` rotates cookies and hydrates `/auth/me` using cookies.
- Socket.IO browser handshakes read the `access_token` cookie; query-string and browser `auth.token` credentials are removed. An explicit reviewed non-browser bearer handshake may remain separate.
- Admin impersonation writes a short-lived user access cookie without exposing the impersonation JWT to JavaScript; stopping impersonation clears that cookie before returning to the admin surface.

- [x] **Step 1: Change route tests to assert `accessToken` and `refreshToken` are absent from login/refresh bodies and body refresh fallback is rejected**
- [x] **Step 2: Change frontend tests so auth state contains no token fields and retry requests rely on `withCredentials`**
- [x] **Step 3: Remove body tokens and body/header refresh fallback; retain HttpOnly `Secure` `SameSite=Strict` cookies and CSRF header**
- [x] **Step 4: Refactor login, hydration, retry queue, raw AI streaming and Socket.IO recovery to use cookie state plus `/auth/me`**
- [x] **Step 5: Make browser impersonation cookie-bound and prove stop/failure paths clear the tenant cookie without disturbing the admin session**
- [x] **Step 6: Run backend auth/socket/admin, frontend authStore/sessionRefresh/client/Login/socket/AI/impersonation tests, both typechecks and builds**
- [x] **Step 7: Commit `fix(auth): make browser sessions cookie only`**

### Task 4: Close the route-security inventory without exemptions that hide controls

**Files:**
- Modify: `scripts/security/route-security-inventory.cjs`
- Modify: `scripts/security/route-security-inventory.test.cjs`
- Modify: exact files under `backend/src/routes/` reported by each generated wave
- Test: `backend/src/__tests__/security/routeGuardInventory.test.ts`

**Interfaces:**
- Custom guard semantics are declared in an exact name-to-capability registry containing `auth`, `role`, `facility`, `validation`, `audit` and `stepUp` booleans.
- Any undeclared custom guard remains `UNKNOWN`.
- The first admin/auth wave currently contains 77 routes: 9 PASS, 17 FAIL and 51 UNKNOWN. Its 51 UNKNOWN rows are exact reviewed admin-guard parser gaps; its validation and audit gaps remain real failures.
- A validator middleware counts only when its error result is consumed or the exact middleware is registered as self-terminating; merely naming an `express-validator` chain does not prove rejection.

- [x] **Step 1: Export current JSON and split findings into parser-semantic UNKNOWN, real missing validation and real missing audit**
- [x] **Step 2: Add exact parser tests/registry for `requireAdminPermission`, both admin step-up guards, non-recovery and privileged-analytics restrictions; keep lookalike guards UNKNOWN**
- [x] **Step 3: Recognize only exact successful audit calls (`adminAuditLog`, `godAuditLog`, `writeAdminAudit`, `recordLoginAttempt`) and reject logger/name-only lookalikes**
- [x] **Step 4: Harden the parser so validator presence without error consumption cannot produce a false PASS**
- [x] **Step 5: Add malformed-input negative tests and exact validators to the seven real `admin.ts` mutation gaps; make PATCH/suspend consume validation errors**
- [x] **Step 6: Process real audit gaps in order: `adminAuth → adminUsage → adminAiUsage → adminSupport → auth`; preserve denied-attempt and successful-mutation evidence**
- [ ] **Step 7: Continue deterministic waves: personnel/facility, work-order/maintenance, inventory/procurement, reports/AI/integrations**
- [x] **Step 8: After every completed wave run parser tests plus affected route tests and regenerate counts**
- [ ] **Step 9: Finish only when `npm run check:route-security` and `routeGuardInventory.test.ts` pass at zero findings**
- [ ] **Step 10: Commit one conventional commit per parser/route wave**

### Task 5: Move auth, API-key and AI limits to shared Redis counters

**Files:**
- Create: `backend/src/middleware/redisRateLimitStore.ts`
- Create: `backend/src/middleware/redisRateLimitStore.test.ts`
- Modify: `backend/src/index.ts`
- Modify: `backend/src/routes/ai.ts`
- Modify: `backend/src/middleware/apiKeyAuth.ts`
- Modify: `backend/src/config/cache.ts`

**Interfaces:**
- Redis keys include environment, limiter name and hashed client/user/tenant identifier; values never contain raw tokens or emails.
- Production auth/AI limiter store failure rejects with normalized 503; general read traffic uses a bounded local emergency ceiling and emits `SECURITY_RATE_STORE_DEGRADED`.

- [x] **Step 1: Add atomic increment/expiry, multi-instance sharing, reset and Redis-failure tests**
- [x] **Step 2: Implement the `express-rate-limit` Store interface using the dedicated Redis connection**
- [x] **Step 3: Attach named stores to general/auth/sensitive/refresh/API-key/AI limiters**
- [x] **Step 4: Add production config checks for a distinct no-eviction standalone-master Redis contract**
- [x] **Step 5: Run store, index, AI, API-key, cache and auth-abuse suites and commit source changes**

Production provisioning, ACL/secret installation and the two-instance canary are `SKIPPED_PROTECTED`; source intentionally refuses production startup until they exist.

### Task 6: Bound AI egress, ingestion provenance and provider admission

**Files:**
- Create: `backend/src/services/ai/providerEgressPolicy.ts`
- Create: `backend/src/services/ai/providerEgressPolicy.test.ts`
- Create: `backend/src/services/ai/documentProvenance.ts`
- Create: `backend/src/services/ai/documentProvenance.test.ts`
- Modify: `backend/src/services/ai/aiProviderService.ts`
- Modify: `backend/src/services/ai/aiProviderService.test.ts`
- Modify: `backend/src/services/ai/chatService.ts`
- Modify: `backend/src/services/ai/ragPipeline.ts`

**Interfaces:**
- `classifyProviderEgress(input)` returns detected classes and a redacted payload; secret patterns always block, configured PII classes redact or require tenant consent.
- `withProviderSlot` has maximum queue depth, queue timeout and abort propagation.
- Every ingested document stores/compares a SHA-256 content digest before replacing vectors.

- [x] **Step 1: Add hostile prompt, PII, provider-secret, Unicode bypass, queue saturation, timeout and digest-change tests**
- [x] **Step 2: Implement provider egress classification immediately before provider calls**
- [x] **Step 3: Add queue depth/timeout/cancellation and bounded health/stream telemetry**
- [x] **Step 4: Add content digest/provenance and serialized row-locked facility replacement without logging content**
- [x] **Step 5: Run AI/RAG/vector suites and commit egress, admission, provenance and race follow-ups**

### Task 7: Prove the WebSocket auth/proxy contract

**Files:**
- Modify: `backend/src/socket/middleware/socketAuth.ts`
- Modify: `backend/src/socket/socketServer.test.ts`
- Create: `tests/security/websocket-isolation.spec.ts`
- Protected after approval: `Caddyfile`

**Interfaces:**
- One canonical path `/ws`; cookie authentication and explicit non-browser bearer authentication use the same strict token contract.
- Room joins recheck `companyId` and facility assignment; foreign rooms fail without room-existence leakage.

- [x] **Step 1: Run local path/origin, expired/revoked token and foreign-room source tests (18/18)**
- [x] **Step 2: Align source-side socket path and cookie/token auth contract**
- [ ] **Step 3: After explicit approval, change protected Caddy matchers from `/socket.io/*` to `/ws*` with rollback copy**
- [ ] **Step 4: Run staging 101 and cross-tenant negative replay; commit source and protected infrastructure separately**

### Task 8: Close origin, container and runtime-image blockers

**Execution status: `SKIPPED_PROTECTED`.** The steps remain acceptance gates; no protected infrastructure was mutated.

**Files:**
- Existing runbook: `docs/runbooks/origin-lockdown.md`
- Protected after approval: `Caddyfile`, `docker-compose.prod.yml`, `Dockerfile.frontend`, host firewall and Cloudflare rules

- [ ] **Step 1: Capture current Cloudflare rules, origin listeners, image digests and exact rollback state without secret values**
- [ ] **Step 2: Build patched digest-pinned images; run Trivy and SBOM; require zero fixed HIGH/CRITICAL findings**
- [ ] **Step 3: Add non-root frontend, read-only rootfs, capability drop, `no-new-privileges`, PID/memory limits and explicit writable mounts**
- [ ] **Step 4: Canary Cloudflare authenticated-origin or Cloudflare-only firewall policy; verify health/upload/WebSocket then block direct origin**
- [ ] **Step 5: Independently prove forged `CF-Connecting-IP` cannot control application attribution**
- [ ] **Step 6: Commit protected files only after explicit approval and never combine them with application changes**

### Task 9: Prove encrypted backup recovery and production secret migration

**Execution status: `SKIPPED_PROTECTED`.** No production secret, backup payload or restore environment was mutated.

**Files:**
- Existing runbook: `docs/runbooks/secret-rotation.md`
- Modify after approval: `scripts/backup.sh`, production secret store and isolated restore environment

- [ ] **Step 1: Inventory backup formats/counts and encrypted coverage without reading payloads**
- [ ] **Step 2: Make production backup creation fail closed when encryption or off-site immutable upload is unavailable**
- [ ] **Step 3: Inventory legacy plaintext/encryption versions with aggregate-only SQL**
- [ ] **Step 4: Provision versioned keys, re-encrypt in tenant-scoped idempotent batches and prove zero legacy rows**
- [ ] **Step 5: Restore an encrypted backup into isolated infrastructure, validate tenant counts/checksums and destroy the restore environment**
- [ ] **Step 6: Record actual RPO/RTO and old-key denial evidence**

### Task 10: Final staging, performance, deploy and external verification

**Execution status: `HOLD_EVIDENCE` / `SKIPPED_PROTECTED`.** Local source gates were run; staging, DAST, performance comparison, external pentest and deploy were not authorized.

**Files:**
- Modify: `docs/security/FINDINGS_LEDGER.md`
- Modify: `docs/audits/SECURITY_TEST_REPORT_2026-07.md`
- Modify: `docs/audits/SECURITY_PERFORMANCE_REPORT_2026-07.md`

- [ ] **Step 1: Deploy the exact branch SHA to signed `security-staging.neryth.com`**
- [ ] **Step 2: Run authenticated Playwright/ZAP, bot/auth/resource corpus and complete tenant/RBAC/LLM/WebSocket matrices**
- [ ] **Step 3: Run five alternating control/candidate samples on one SHA/dataset and require the documented G8/G9/G10 budgets**
- [ ] **Step 4: Run `npm run test:security`, full build/lint/i18n/scope gates, Gitleaks history, Trivy image/fs and CycloneDX SBOM**
- [ ] **Step 5: Obtain independent external pentest retest of tenant, RBAC, auth, upload/webhook, WebSocket and LLM boundaries**
- [ ] **Step 6: Deploy exact immutable SHA only when every P0/P1 is closed and every evidence HOLD is PASS; otherwise retain HOLD**

## Self-review

- Every open ledger item maps to a task and explicit closure evidence.
- Source tasks precede protected infrastructure mutations.
- No task weakens a control merely to make performance or tests green.
- Route closure forbids broad exceptions and requires named negative tests.
- Performance, backup restore, secret migration and external pentest remain evidence gates rather than paper attestations.
