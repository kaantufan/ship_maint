# /audit-auth — Phase 1.5

**Agent:** neryth_cybersec
**Phase:** 1 (Security Hardening)
**Estimated Time:** 2h

## Objective
Comprehensive audit of all authentication and authorization flows.

## Audit Checklist

### JWT Token Security
- [ ] Verify access token expiry is enforced (not configurable to infinite)
- [ ] Verify refresh token stored in DB with revocation tracking
- [ ] Verify token family revocation on replay attack detection
- [ ] Verify JWT secret minimum length validation at startup
- [ ] Verify no token information leakage in error messages

### Password Security
- [ ] Verify bcrypt salt rounds >= 10
- [ ] Verify password minimum length/complexity requirements
- [ ] Verify password not returned in any API response (including user profile)
- [ ] Verify password reset tokens are single-use and time-limited
- [ ] Verify old password required for password change

### Session Management
- [ ] Verify device session limits enforced
- [ ] Verify logout invalidates both access and refresh tokens
- [ ] Verify logout-all revokes entire token family
- [ ] Verify inactive sessions cleaned up

### Authorization
- [ ] Every route has `authenticate` middleware (except public routes)
- [ ] Admin routes use `authenticateAdmin` (separate from user auth)
- [ ] Role checks use proper middleware (not inline string comparison)
- [ ] Permission checks use rank-based permission system
- [ ] ID enumeration returns consistent 404 (no information leakage)

### Brute Force Protection
- [ ] Login rate limiting per account
- [ ] Progressive lockout implemented
- [ ] Lockout state persisted (not in-memory only)
- [ ] Lockout notification to user

## Fix any issues found during audit. Document all findings in security report.
