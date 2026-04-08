# /quality-gate — Phase Quality Gate

Run the 8-point quality check protocol after each phase.

## Protocol
1. **TypeScript Build**: `cd backend && npx tsc --noEmit` → 0 errors
2. **Frontend Build**: `cd frontend && npx tsc --noEmit && npm run build` → 0 errors
3. **Unit Tests**: `cd backend && npx vitest run` → all pass, coverage > 80%
4. **Lint**: `npx eslint . --max-warnings 0` → 0 errors
5. **Security Audit**: `npm audit --audit-level=high` → 0 high/critical
6. **Tenant Isolation**: Cross-tenant data access test → BLOCKED
7. **RBAC**: Unauthorized endpoint access test → 403
8. **Maritime Regression**: Full maritime flow test → 100%

## Verdict
- ALL 8 PASS → **GATE PASSED** → proceed to next phase
- ANY BLOCKED → **GATE FAILED** → list issues, send back to fixer
- WARNINGS only → **PASS WITH WARNINGS** → proceed but track

## Output Format
```
## Quality Gate — Phase [X]
**Date:** [date]
**Verdict:** [PASSED / FAILED / PASS_WITH_WARNINGS]

| # | Check | Result | Details |
|---|-------|--------|---------|
| 1 | TS Build | PASS/FAIL | error count |
| 2 | FE Build | PASS/FAIL | error count |
| 3 | Unit Tests | PASS/FAIL | pass count / coverage % |
| 4 | Lint | PASS/FAIL | error count |
| 5 | Security Audit | PASS/FAIL | vuln count |
| 6 | Tenant Isolation | PASS/FAIL | access attempts blocked |
| 7 | RBAC | PASS/FAIL | 403 responses confirmed |
| 8 | Maritime Regression | PASS/FAIL | features tested |

### Blocking Issues
[if any]

### Warnings
[if any]
```
