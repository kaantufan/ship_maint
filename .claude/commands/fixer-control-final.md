# /fixer-control-final — Final Ship Gate

**Agent:** fixer_control
**When:** Run once before shipping for user testing

## Objective
Complete final validation of the entire project across all phases.

## Procedure
Follow the Final Review Protocol in the `fixer_control` skill:

1. All standard review checks (Steps 1-10)
2. Cross-Phase Consistency verification
3. Full Project Health checks
4. Ship Readiness Checklist

## Ship Gate Criteria (ALL must pass)
- [ ] `npm run build` succeeds (backend + frontend)
- [ ] `npx tsc --noEmit` succeeds (backend + frontend)
- [ ] `npx vitest run` all tests pass
- [ ] No BLOCKING security findings
- [ ] i18n English coverage = 100%
- [ ] Navigation consistent (no dead links)
- [ ] Both themes render correctly
- [ ] Error contract format unchanged
- [ ] Tenant isolation intact
- [ ] No orphaned code from removed modules

## Output
Final ship/no-ship verdict with detailed report.
