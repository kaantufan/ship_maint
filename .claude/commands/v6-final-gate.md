# /v6-final-gate — Production Readiness Gate

Run this comprehensive gate AFTER phase 10 is complete. This is the final verification before shipping to production.

## Pre-Requisites
- ALL phases 6-10 have passed `/v6-quality-gate`
- Test scenarios document (`TEST_RESULTS_V6.md`) shows all tests passing
- No known blocking issues in tracker

## Final Verification (12 Checks)

### 1. Security Clearance
- **Tests:**
  - SQL injection: test all 15 endpoints with `' OR '1'='1` → parameterized queries only
  - XSS: test text inputs with `<script>` → properly sanitized
  - CSRF: POST without token → 403
  - IDOR: access other tenant WO by ID → 403 or empty
  - Authorization: test each role against restricted endpoints → 403 on unauthorized
- **Result:** ZERO vulnerabilities, security audit passes

### 2. Tenant Isolation Clearance
- **Tests:**
  - 10 concurrent companies, no cross-tenant data visible
  - API key cannot create WO in different tenant's facility
  - RAG embeddings strictly filtered by company_id
  - Reports show only own company data
  - Audit logs distinguish tenants clearly
- **Result:** ZERO cross-tenant leaks confirmed

### 3. Facility Isolation Clearance
- **Tests:**
  - Users see only assigned facilities
  - Dashboard metrics per facility
  - Technician workload filtered by facility
  - Equipment queries return only facility-assigned equipment
- **Result:** Facility boundaries enforced

### 4. Load Test Clearance
- **Test:** 100 concurrent users, 1000 WOs, mixed workload
  - P50 response time < 200ms
  - P95 response time < 500ms
  - P99 response time < 1000ms
  - Zero timeout errors
  - Database connection pool not exhausted
  - Memory stable, no leaks
- **Result:** Performance acceptable for production

### 5. Database Integrity
- **Tests:**
  - Backup/restore cycle successful
  - All foreign key constraints enforced
  - Indexes verified with EXPLAIN ANALYZE
  - No orphaned records
  - Data types correct (no implicit coercions)
- **Result:** Database clean, backups tested

### 6. API Contract Compliance
- **Tests:**
  - All error responses follow: `{error: {code, message}}`
  - All success responses have consistent shape
  - Pagination implemented (limit, offset, total_count)
  - Rate limits return 429 with Retry-After header
  - API documentation up-to-date (Swagger/OpenAPI)
- **Result:** API fully specified, contract honored

### 7. Mobile & Responsive Design
- **Tests (on real devices or emulation):**
  - 320px (iPhone SE): hamburger nav, readable text, tappable buttons
  - 768px (iPad): two-column layout, responsive tables
  - 1440px (desktop): full layout intact
  - Touch interactions: no hover-only elements, 48px minimum targets
  - Orientation change: layout reflows correctly
- **Result:** Full user flow works on 320-1440px

### 8. Accessibility Compliance (WCAG 2.1 AA)
- **Tests:**
  - Lighthouse score >= 90
  - axe DevTools: 0 violations
  - Keyboard navigation: Tab reaches all interactive elements
  - Screen reader: NVDA/VoiceOver reads page structure correctly
  - Color contrast: all text >= 4.5:1 (normal)
  - Focus indicator visible on keyboard nav
- **Result:** WCAG 2.1 AA compliant

### 9. i18n Completeness
- **Tests:**
  - All UI keys translated to all 11 languages
  - Turkish translations reviewed by native speaker (project owner)
  - Date/number formatting correct per locale (e.g., Turkish: 1.234,56 ₺)
  - Sector terminology correct for all 15 sectors in all languages
  - RTL layouts tested (Arabic)
- **Result:** All languages complete, zero missing keys

### 10. Browser Compatibility
- **Tests on:**
  - Chrome (latest) ✓
  - Firefox (latest) ✓
  - Safari (latest) ✓
  - Mobile Chrome (Android) ✓
  - Mobile Safari (iOS) ✓
- **Test flow:** register → facility → WO → report → AI chat
- **Result:** No console errors, full flow works in all browsers

### 11. Monitoring & Observability
- **Setup verified:**
  - Error tracking (Sentry/similar): configured, test error logged
  - APM (Application Performance Monitoring): metrics visible
  - Logging: audit trail captures all sensitive operations
  - Alerts: configured for high error rate, slow queries, low disk space
  - Dashboard: operational metrics visible to support team
- **Result:** Production monitoring in place

### 12. Deployment Readiness
- **Checklist:**
  - [ ] Database migration rollback plan documented
  - [ ] Redis cache invalidation strategy defined
  - [ ] Ollama model preloading script ready
  - [ ] Load balancer configuration tested (if multi-instance)
  - [ ] SSL certificates valid (HTTPS only)
  - [ ] Environment variables all set in production
  - [ ] Database backups automated, retention policy defined
  - [ ] Incident response runbook created
  - [ ] On-call rotation established
  - [ ] Marketing/comms prepared for launch

## Verdict Table

| Check | Pass? | Notes |
|-------|-------|-------|
| 1. Security | ✓/✗ | |
| 2. Tenant Isolation | ✓/✗ | |
| 3. Facility Isolation | ✓/✗ | |
| 4. Load Test | ✓/✗ | |
| 5. Database Integrity | ✓/✗ | |
| 6. API Contract | ✓/✗ | |
| 7. Mobile/Responsive | ✓/✗ | |
| 8. Accessibility | ✓/✗ | |
| 9. i18n | ✓/✗ | |
| 10. Browser Compat | ✓/✗ | |
| 11. Monitoring | ✓/✗ | |
| 12. Deployment Ready | ✓/✗ | |

## Final Gate Decision

```
## V6 Final Gate Report
**Date:** [YYYY-MM-DD]
**Overall Verdict:** [APPROVED FOR PRODUCTION / BLOCKED]

### Summary
[1-2 paragraphs on readiness level]

### Blocking Issues (if any)
[list items]

### Recommendations (if any)
[list items]

### Sign-Off
[Role]: [Name/Date]
- A4 (fixer_control): Quality confirmed
- A5 (neryht_tester): Production ready
- A0 (neryth_pm): Ship approved
```

## Escalation Path
If ANY check fails:
1. List blocking issues clearly
2. Send back to implementer (A2/A3) with specific tasks
3. Re-run failing checks after fix
4. Return to final-gate only when all 12 pass
