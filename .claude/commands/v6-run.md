# /v6-run — Master Command (Execute All 10 Phases with Gates)

Execute the full V6 multi-phase transformation with quality gates and production readiness verification.

## Prerequisites
- V5 completed and passing
- Maritime regression tests from V5 passing
- Team ready for 40-50 hour V6 sprint
- Kaan (project owner) available for Turkish i18n QA (Phase 9)

## Execution Plan

### Phase 6: AI & RAG Infrastructure (4-5 hours)
```
/v6-phase6
↓
/v6-quality-gate (14 checks)
  ✓ PASS → proceed to Phase 7
  ✗ FAIL → fix, re-run gate
```

### Phase 7: AI Chatbots (5-6 hours)
```
/v6-phase7
↓
/v6-quality-gate (14 checks)
  ✓ PASS → proceed to Phase 8
  ✗ FAIL → fix, re-run gate
```

### Phase 8: Predictive AI (6-7 hours)
```
/v6-phase8
↓
/v6-quality-gate (14 checks)
  ✓ PASS → proceed to Phase 9
  ✗ FAIL → fix, re-run gate
```

### Phase 9: Reporting + API Gateway + i18n (6-7 hours)
```
/v6-phase9
↓
/v6-quality-gate (14 checks)
  ✓ PASS → proceed to Phase 10
  ✗ FAIL → fix, re-run gate
```

### Phase 10: Final Validation & Polish (8-10 hours)
```
/v6-phase10
↓
/v6-quality-gate (14 checks)
  ✓ PASS → proceed to final-gate
  ✗ FAIL → fix, re-run gate
↓
/v6-final-gate (12 production checks)
  ✓ APPROVED FOR PRODUCTION → proceed to ship-decision
  ✗ BLOCKED → remediate blocking issues, re-run final-gate
```

### Ship Decision
```
/v6-ship-decision
  SHIP: Deploy to production
  NO-SHIP: Document blockers, reschedule
```

## Estimated Total Duration
- Phase work: 30-35 hours
- Quality gates: 5-7 hours
- Final validation + ship decision: 5 hours
- **Total: 40-47 hours (1 week sprint)**

## Team Assignments
- **A2 (neryth_fixer):** Phases 6-10 implementation
- **A3 (neryth_cybersec):** Security testing throughout, Phase 10 security section
- **A4 (fixer_control):** Run quality gates after each phase
- **A5 (neryht_tester):** Final gate + load testing
- **A0 (neryth_pm):** Ship decision authority
- **Kaan (project owner):** Turkish i18n QA (Phase 9)

## Quality Gate Transition Rules
- **NEVER skip a gate.** All phases → quality-gate before next phase
- **GATE FAIL = stop.** Fix blocking issues, re-run gate only after fixes
- **PASS_WITH_WARNINGS = proceed.** Track warnings, address in Phase 10 polish
- **MARITIME REGRESSION = blocking.** If maritime tests fail, fix before proceeding

## Documentation Outputs
After each phase:
- Phase work log: what was done, decisions made, time spent
- Test results: which tests passed/failed, coverage %
- Known issues: outstanding bugs or tech debt from this phase

After Phase 10:
- `TEST_RESULTS_V6.md`: comprehensive test results all 15 sectors
- `DEPLOYMENT_CHECKLIST.md`: pre-production verification items
- `SHIPPING_READINESS_REPORT.md`: final PM sign-off document

## Risk Mitigation
1. **Ollama Integration Risk:** Test Ollama response times early in Phase 6; have fallback to mock embeddings
2. **Load Test Risk:** Phase 10 load test may reveal slow queries; fix before final-gate
3. **Turkish i18n Risk:** Review early (by end Phase 9) to allow fixes before Phase 10
4. **Cross-tenant Isolation Risk:** Test heavily in Phase 6 (RAG) and Phase 10; zero tolerance for leaks

## Rollback Plan
If production deployment fails:
1. Rollback database migrations to V5 state
2. Redeploy V5 backend code
3. Investigate root cause
4. Schedule remediation phase

---

## Quick Start

Run this sequence in order:

```bash
# Phase 6
/v6-phase6
/v6-quality-gate

# Phase 7
/v6-phase7
/v6-quality-gate

# Phase 8
/v6-phase8
/v6-quality-gate

# Phase 9
/v6-phase9
/v6-quality-gate

# Phase 10
/v6-phase10
/v6-quality-gate
/v6-final-gate

# Ship Decision
/v6-ship-decision
```

## Status Tracking

After each phase, update this checklist:

- [ ] Phase 6: RAG Infrastructure complete + gate passed
- [ ] Phase 7: AI Chatbots complete + gate passed
- [ ] Phase 8: Predictive AI complete + gate passed
- [ ] Phase 9: Reporting + API + i18n complete + gate passed
- [ ] Phase 10: Final validation complete + gate passed
- [ ] Final gate: All 12 checks pass
- [ ] Ship decision: APPROVED FOR PRODUCTION

**Current Status:** Not started

---

## Timeline (Estimated)

| Phase | Start | Duration | Gate | End |
|-------|-------|----------|------|-----|
| 6 | Day 1 | 4-5h | 1-2h | Day 1 |
| 7 | Day 2 | 5-6h | 1-2h | Day 2 |
| 8 | Day 3-4 | 6-7h | 1-2h | Day 4 |
| 9 | Day 5 | 6-7h | 1-2h | Day 5 |
| 10 | Day 6-7 | 8-10h | Final: 2-3h | Day 7 |

**Ship Window:** End of Day 7 (after final-gate + PM approval)
