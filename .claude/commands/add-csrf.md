# /add-csrf — Phase 1.4

**Agent:** neryth_cybersec
**Phase:** 1 (Security Hardening)
**Estimated Time:** 2h

## Objective
Add CSRF protection using the double-submit cookie pattern.

## Implementation

### Backend: Create CSRF Middleware
File: `backend/src/middleware/csrf.ts`

1. On every response, set a `csrf-token` cookie (NOT httpOnly, so frontend can read it)
2. On every POST/PUT/PATCH/DELETE, validate that `X-CSRF-Token` header matches the cookie
3. Skip CSRF check for API key authenticated requests (they use Bearer tokens, not cookies)
4. Skip CSRF check for public endpoints (login, register, health)

### Frontend: Add CSRF Token to Requests
File: `frontend/src/services/client.ts`

1. In the Axios request interceptor, read `csrf-token` cookie
2. Add it as `X-CSRF-Token` header on all mutating requests

### Files to Modify
- Create: `backend/src/middleware/csrf.ts`
- Modify: `backend/src/index.ts` (register csrf middleware)
- Modify: `frontend/src/services/client.ts` (add header)

### Test Cases
```typescript
describe('CSRF Protection', () => {
  it('should reject POST without CSRF token', () => {});
  it('should accept POST with valid CSRF token', () => {});
  it('should skip CSRF for API key auth', () => {});
  it('should skip CSRF for GET requests', () => {});
});
```
