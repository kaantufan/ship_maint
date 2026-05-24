# /final-gate — Production Readiness Gate

Comprehensive production readiness check. Delegates to neryht_tester agent.

## Scope
ALL enforcement areas from neryht_tester skill:
1. Performance contract
2. Tenant isolation
3. RBAC enforcement
4. Feature gating
5. Security
6. Data integrity
7. Maritime regression

## Plus V5-Specific
8. All 15 sectors E2E tested
9. Webhook SSRF prevention verified
10. API key tenant scoping verified
11. SLA escalation chain tested
12. Checklist all field types tested

## Output
Production Gate verdict: PASS / CONDITIONAL_PASS / FAIL
Ship-Ready: YES / NO
