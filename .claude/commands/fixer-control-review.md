# /fixer-control-review — Quality Gate

**Agent:** fixer_control
**When:** Run after each implementation phase

## Objective
Review all changes made in the current phase for regressions, type safety, and project coherence.

## Procedure
Follow the complete Review Protocol defined in the `fixer_control` skill file:

1. Diff Analysis
2. Build Verification (backend + frontend tsc)
3. Test Suite (vitest)
4. Tenant Isolation Check
5. Error Contract Check
6. Type Safety Check
7. Import Integrity
8. Navigation Consistency
9. Schema Consistency
10. i18n Completeness (if applicable)

## Output
Generate structured review report with BLOCKING/WARNING/INFO findings and final verdict.
