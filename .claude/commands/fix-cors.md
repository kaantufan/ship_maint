# /fix-cors — Phase 1.1

**Agent:** neryth_cybersec
**Phase:** 1 (Security Hardening)
**Estimated Time:** 2h

## Objective
Fix the CORS production fallback that accepts any origin if a tenant resolves.

## Current Problem
In `backend/src/index.ts`, the CORS config has a fallback that calls `callback(null, true)` if the origin matches a tenant subdomain pattern — but this is too permissive. Any origin targeting a valid tenant gets CORS approval.

## Implementation

### 1. Strict Origin Whitelist
Replace the current CORS callback with:
```typescript
// Only allow:
// 1. Exact match: https://{slug}.{APP_DOMAIN}
// 2. Exact match: custom domains from TenantDomain table (verified only)
// 3. Development: localhost origins if NODE_ENV === 'development'
// 4. Admin panel: https://admin.{APP_DOMAIN}
```

### 2. Add `Vary: Origin` Header
Ensure `Vary: Origin` is set so CDN/proxy caches don't serve wrong CORS headers.

### 3. Block Null Origins
Never allow `Origin: null` — this is used in data: URLs and sandboxed iframes.

### 4. Validate Referer as Backup
For cookie-based auth, also check `Referer` header matches allowed origins.

### Files to Modify
- `backend/src/index.ts` — CORS configuration
- Optionally create `backend/src/middleware/cors.ts` for cleaner separation

### Test Cases to Write
```typescript
describe('CORS Security', () => {
  it('should allow requests from valid tenant subdomain', () => {});
  it('should reject requests from unknown origins', () => {});
  it('should reject null origin', () => {});
  it('should allow custom verified domains', () => {});
  it('should allow localhost in development', () => {});
  it('should set Vary: Origin header', () => {});
});
```

## Validation
- Build passes
- Existing auth tests still pass
- New CORS tests pass
