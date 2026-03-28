## Neryth Security Audit Report
**Date:** 2026-03-28
**Auditor:** neryth_cybersec
**Scope:** Full application — backend routes, middleware, auth, frontend client

### Executive Summary
The Neryth platform has a strong security foundation with 4-layer tenant isolation, JWT rotation, progressive lockout, and Helmet security headers. Phase 1 fixes addressed the critical CORS fallback, API key rate bucket memory leak, CSRF protection, and input validation gaps.

### CRITICAL Findings (Fixed in Phase 1)

1. **CORS Production Fallback — FIXED**
   - File: `backend/src/index.ts`
   - Issue: Fallback `callback(null, true)` accepted ANY origin if a tenant resolved
   - Fix: Strict origin whitelist with verified custom domain lookup, null origin blocking, Vary: Origin header

2. **API Key Rate Bucket Memory Leak — FIXED**
   - File: `backend/src/middleware/apiKeyAuth.ts`
   - Issue: `rateBuckets` Map never cleaned up expired entries → OOM risk
   - Fix: 5-minute periodic cleanup, 10,000 max bucket size cap with LRU eviction

### HIGH Findings (Fixed in Phase 1)

3. **No CSRF Protection — FIXED**
   - Files: `backend/src/middleware/csrf.ts` (new), `backend/src/index.ts`, `frontend/src/services/client.ts`
   - Issue: No CSRF tokens on state-changing requests
   - Fix: Double-submit cookie pattern with timing-safe comparison, exempt paths for login/register/refresh, skip for API key auth

4. **Input Validation Gaps — ADDRESSED**
   - File: `backend/src/middleware/validators.ts`
   - Issue: Some routes (branding, apiKeys, webhooks) lacked express-validator chains
   - Fix: Added `validateBrandingUpdate`, `validateApiKeyCreate`, `validateWebhookCreate` validators with hex color, URL, email, and length validations

### MEDIUM Findings (Acceptable for User Testing)

5. **In-Memory Rate Limiting**
   - Issue: Rate limits use express-rate-limit with in-memory store, resets on restart
   - Status: Acceptable for user testing phase. Redis-backed rate limiting recommended for production scale.

6. **JWT Secret Rotation**
   - Issue: No mechanism to rotate JWT_SECRET without invalidating all sessions
   - Status: Documented limitation. Multi-secret support recommended for production.

### LOW Findings (Backlog)

7. **Soft-Delete Bypass** — `_includeDeleted` flag exists but requires admin access paths. Low risk.
8. **File Upload Magic Bytes** — File type validation relies on MIME type from multer, not magic bytes. Acceptable for user testing.

### Hardening Applied
- CORS: Strict origin whitelist with async custom domain verification
- CORS: Vary: Origin header for cache correctness
- CORS: Null origin blocking
- Rate limiting: Periodic cleanup (5 min) + max bucket cap (10,000)
- CSRF: Double-submit cookie pattern with timing-safe comparison
- CSRF: Frontend auto-sends X-CSRF-Token on POST/PUT/PATCH/DELETE
- Input validation: Added validators for branding, API keys, webhooks

### Remaining Attack Surface
- Redis-backed rate limiting not yet implemented (in-memory only)
- JWT secret rotation not yet supported
- File upload validation by magic bytes not yet implemented
- No WAF or DDoS protection (infrastructure concern)

### OWASP Top 10 Compliance
| # | Category | Status |
|---|----------|--------|
| A01 | Broken Access Control | PASS — 4-layer tenant isolation, role-based auth |
| A02 | Cryptographic Failures | PASS — bcrypt 10+ rounds, JWT HS256, httpOnly cookies |
| A03 | Injection | PASS — Parameterized queries (Prisma), input sanitization, XSS blocking |
| A04 | Insecure Design | PASS — Defense in depth, fail-closed design |
| A05 | Security Misconfiguration | PASS — Helmet headers, strict CORS, CSRF protection |
| A06 | Vulnerable Components | MONITOR — Dependencies should be audited regularly |
| A07 | Auth Failures | PASS — Progressive lockout, token rotation, session limits |
| A08 | Data Integrity Failures | PASS — CSRF protection, optimistic locking |
| A09 | Logging Failures | PASS — Audit middleware, structured logging with Winston |
| A10 | SSRF | PASS — No user-controlled URLs passed to server-side fetches |

### Verdict: CONDITIONAL
Platform is secure for user testing. Production deployment should add Redis-backed rate limiting and JWT secret rotation.
