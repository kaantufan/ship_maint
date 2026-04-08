# /ship-decision — Final Ship/No-Ship Verdict

Review ALL quality gate results and make the final decision.

## Required Input
- All phase quality gate results (Phase 1-8)
- Final gate result
- Maritime regression status
- Security audit summary

## Decision Criteria
- ALL quality gates PASSED
- Final gate: PASS or CONDITIONAL_PASS
- Maritime regression: 100%
- 0 BLOCKING issues remaining

## Output
```
## Ship Decision — Neryth V5

**Decision: [SHIP / NO-SHIP / SHIP-WITH-CONDITIONS]**

**Summary:**
[1-2 sentence summary]

**Quality Gates:** [X/8 passed]
**Final Gate:** [PASS/CONDITIONAL/FAIL]
**Maritime Regression:** [PASS/FAIL]
**Blocking Issues:** [count]

[If NO-SHIP: list what must be fixed]
[If SHIP-WITH-CONDITIONS: list conditions]
```
