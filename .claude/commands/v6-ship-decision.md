# /v6-ship-decision — Ship/No-Ship Verdict

**Authority:** A0 (neryth_pm) - PM Orchestrator

Run this command ONLY after:
1. All phases 6-10 complete
2. `/v6-final-gate` passes all 12 checks
3. `TEST_RESULTS_V6.md` shows comprehensive testing across all 15 sectors
4. No blocking issues in tracker

## Pre-Ship Checklist (PM Responsibility)

### Business Readiness
- [ ] Product owner (Kaan) approved feature scope
- [ ] Marketing prepared launch announcement
- [ ] Sales briefed on new AI features
- [ ] Customer support trained on new features
- [ ] Help documentation updated (help chatbot seeded)
- [ ] Terms of service updated (for AI data usage if applicable)

### Technical Readiness
- [ ] All phases 6-10 passed quality gates
- [ ] Final gate: 12/12 checks pass
- [ ] Maritime regression: 100% intact
- [ ] Load test: P95 <500ms confirmed
- [ ] Security audit: 0 high/critical vulnerabilities
- [ ] Database backups: automated + tested restore
- [ ] Monitoring: APM + error tracking + alerts configured
- [ ] On-call rotation: established for launch week

### Deployment Readiness
- [ ] Deployment checklist completed
- [ ] Rollback plan documented + tested
- [ ] Environment variables all set in production
- [ ] SSL certificates valid (HTTPS only)
- [ ] Database migration script tested on production-like environment
- [ ] Ollama models preloaded + tested
- [ ] Redis cache strategy confirmed

### Documentation Readiness
- [ ] `TEST_RESULTS_V6.md`: comprehensive test results
- [ ] `DEPLOYMENT_CHECKLIST.md`: all items verified
- [ ] `SHIPPING_READINESS_REPORT.md`: signed off
- [ ] API documentation updated (Swagger/OpenAPI)
- [ ] Runbooks: incident response + troubleshooting

## Ship/No-Ship Decision Matrix

### SHIP Conditions (All Must Be True)
- Final gate: 12/12 PASS ✓
- No blocking issues in tracker ✓
- Maritime regression: 100% passing ✓
- Load test: P95 <500ms ✓
- Security audit: 0 high/critical ✓
- Business ready ✓
- Deployment ready ✓

**Decision:** `SHIP_APPROVED`

### NO-SHIP Conditions (Any One True)
- Final gate: <12/12 pass (any FAIL)
- Blocking issue(s) found in tracker
- Maritime regression: >1 failure
- Load test: P95 ≥500ms
- Security audit: ≥1 high/critical
- Business not ready (e.g., launch announcement not prepared)
- Deployment not ready (e.g., monitoring not configured)

**Decision:** `NO_SHIP_RESCHEDULE` → fix issues → re-run final-gate + ship-decision

## Decision Criteria

### Critical Issues (Automatic NO-SHIP)
1. **Cross-tenant data leak** (ANY tenant can see another's data)
2. **SQL injection vulnerability** (unparameterized queries found)
3. **Maritime regression failure** (core maritime feature broken)
4. **Database integrity issue** (corruption, orphaned records)
5. **Monitoring not operational** (cannot observe production health)

### Major Issues (NO-SHIP Unless Acceptable)
- Load test P95 >500ms
- Security audit high vulnerability (with mitigation plan acceptable)
- <80% test coverage
- Accessibility <90 Lighthouse score

### Minor Issues (Ship, Track for v6.1)
- Warnings in quality gates
- Performance improvements opportunity (not blocking)
- UX enhancement ideas from testing
- Documentation cleanup needed

## Ship Decision Format

```
## V6 Ship Decision
**Date:** [YYYY-MM-DD]
**Decision:** [SHIP_APPROVED / NO_SHIP_RESCHEDULE]

### Final Gate Results
- [✓/✗] Check 1: Security Clearance
- [✓/✗] Check 2: Tenant Isolation
- [✓/✗] Check 3: Facility Isolation
- [✓/✗] Check 4: Load Test
- [✓/✗] Check 5: Database Integrity
- [✓/✗] Check 6: API Contract
- [✓/✗] Check 7: Mobile & Responsive
- [✓/✗] Check 8: Accessibility
- [✓/✗] Check 9: i18n
- [✓/✗] Check 10: Browser Compatibility
- [✓/✗] Check 11: Monitoring
- [✓/✗] Check 12: Deployment Ready

### Test Results Summary
- E2E: 15 sectors × full flow PASS
- Maritime regression: PASS
- Load test: 100 concurrent, P95 <500ms
- Security: 0 vulnerabilities
- Tenant isolation: 0 leaks verified
- Mobile: all viewports responsive
- Accessibility: Lighthouse >90
- i18n: all 11 languages complete

### Critical Issues (if any)
[list items - if any present, decision = NO_SHIP]

### Risk Assessment
[Overall risk level: LOW / MEDIUM / HIGH]
[Specific mitigations in place: list items]

### Deployment Plan
- Deployment date: [date]
- Maintenance window: [time window]
- Rollback plan: [summary]
- Support on-call: [names]

### Stakeholder Sign-Off
- **Product:** [name] ✓
- **Engineering (A0):** [name] ✓
- **Quality (A4/A5):** [names] ✓
- **Operations:** [name] ✓

---

## Deployment Sequence (Post-Approval)

1. **Pre-deployment (30 min before)**
   - Verify all systems healthy
   - Notify support team
   - Standby on-call engineer

2. **Database Migration (5-10 min)**
   - Run migrations (pgvector setup, new tables)
   - Verify schema correct
   - Backup created before migration

3. **Backend Deployment (2-3 min)**
   - Deploy new backend code
   - Verify health checks passing
   - Monitor error rates

4. **Frontend Deployment (1-2 min)**
   - Deploy new frontend code
   - Clear CDN cache
   - Verify CSS/JS loading

5. **Ollama Setup (if first time)**
   - Pull models: `ollama pull qwen3-embedding-8b` + `ollama pull llama3.3:8b`
   - Test embedding request
   - Warm up model cache

6. **Post-deployment (30 min)**
   - Monitor error rates + performance
   - Test critical flows (registration, WO, PM, AI chat)
   - Verify all sectors load correctly

7. **Launch Communication**
   - Announcement to users (email + in-app banner)
   - Help documentation updated
   - FAQ published

---

## If NO-SHIP Decision

1. **Document Blockers**
   ```
   ## Blockers — V6 No-Ship
   1. [Issue]: SQL injection in /api/ai/chat endpoint
      Severity: CRITICAL
      Fix by: [agent]
      Estimated time: 2 hours
   2. [Issue]: ...
   ```

2. **Create Remediation Plan**
   - Assign fixes to agents (A2/A3)
   - Re-run failing tests
   - Return to final-gate

3. **Reschedule Ship**
   - Estimated date: [new date after fixes]
   - Keep team informed

---

## Post-Launch Monitoring (First Week)

- [ ] Monitor error rates: <0.1% target
- [ ] Monitor performance: P95 <500ms
- [ ] Monitor AI: embedding success rate >99%
- [ ] Monitor load: scale up if needed
- [ ] Monitor users: onboard new sectors, fix issues
- [ ] Daily stand-up: discuss issues, fast-track fixes

---

**Authority:** A0 (neryth_pm)
**Can be overridden by:** Board-level decision with documented reasoning
