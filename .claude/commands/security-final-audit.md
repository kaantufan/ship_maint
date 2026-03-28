# /security-final-audit — Phase 5.1

**Agent:** neryth_cybersec
**When:** Run once before shipping for user testing

## Objective
Final comprehensive security audit of the entire codebase after all changes.

## Procedure
Run the complete audit as defined in `neryth_cybersec` skill:
1. Static Analysis (grep for vulnerabilities)
2. Configuration Review
3. Authentication Review
4. Authorization Review
5. Data Protection Review

## Additional Post-Change Checks
- [ ] New photo upload endpoint is secure (file validation, UUID names, tenant isolation)
- [ ] Email verification endpoint not exploitable for email enumeration
- [ ] Country select data doesn't create injection vectors
- [ ] Camera access permissions properly scoped
- [ ] i18n strings don't contain executable code
- [ ] Removed modules left no security gaps

## Output
Updated `SECURITY_REPORT.md` with final findings and OWASP Top 10 matrix.
