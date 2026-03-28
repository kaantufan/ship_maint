# /cleanup-orphans — Phase 0.4

**Agent:** neryth_fixer
**Phase:** 0 (Cleanup & Removal)
**Estimated Time:** 30m

## Objective
After module removals (compliance, surveys, certificates), find and clean up all orphaned imports, references, and dead code.

## Steps

1. Run comprehensive search for any remaining references:
```bash
grep -ri "compliance\|survey\|certificate" frontend/src/ backend/src/ shared/ --include="*.ts" --include="*.tsx" | grep -v node_modules | grep -v ".test." | grep -v "prisma/schema" | grep -v "// @deprecated"
```

2. Fix any found references:
   - Remove unused imports
   - Remove orphaned navigation items
   - Remove orphaned route definitions
   - Remove orphaned API calls
   - Remove orphaned type references

3. Check for dashboard widgets that reference removed modules:
   - Fleet health scores that include cert/survey counts
   - Dashboard summary cards for compliance/survey/cert
   - Remove or replace with relevant remaining data

4. Check notification types enum — remove types related to removed modules

5. Full build verification:
```bash
cd backend && npx tsc --noEmit
cd frontend && npx tsc --noEmit
npm run build
```

6. Run backend tests to check for broken tests:
```bash
cd backend && npx vitest run 2>&1 | grep -E "FAIL|PASS|Tests"
```
Fix or remove tests that reference removed modules.

## Success Criteria
- Zero references to removed modules in active code
- Build passes cleanly
- All remaining tests pass
