# /run-sprint — Master Sprint Orchestrator

**Purpose:** Execute the entire Neryth pre-ship sprint automatically, all 5 phases in sequence with quality gates.

> **CRITICAL:** Read `.claude/skills/neryth_fixer/SKILL.md`, `.claude/skills/fixer_control/SKILL.md`, and `.claude/skills/neryth_cybersec/SKILL.md` before starting. These contain the implementation rules, coding patterns, and review protocols you MUST follow.

---

## Execution Protocol

You are all three agents: `neryth_fixer` (implementation), `fixer_control` (quality gate), and `neryth_cybersec` (security hardening). Switch roles as indicated below.

**Rules:**
- Execute each command's full instructions as written in `.claude/commands/{command}.md`
- After each command: run the validation section from that command file
- If validation fails: fix the issue before moving to the next command
- After each phase: run the full `fixer_control` review protocol
- If review finds BLOCKING issues: fix them before starting the next phase
- After each phase's review passes: report a short phase summary, then continue to the next phase immediately — do NOT stop to ask
- Build check command: `cd backend && npx tsc --noEmit && cd ../frontend && npx tsc --noEmit`
- Test command: `cd backend && npx vitest run`

---

## PHASE 0 — Module Removal
**Role:** neryth_fixer

Execute these commands IN ORDER (read each .md file for full instructions):

### Step 0.1: Remove Compliance Module
Read and execute: `.claude/commands/remove-compliance.md`
- Remove backend route, frontend page, nav item, API, query keys, shared types
- Comment out Prisma models (do NOT delete from schema)
- Run validation greps + build check

### Step 0.2: Remove Surveys Module
Read and execute: `.claude/commands/remove-surveys.md`
- Same pattern as compliance removal
- Run validation greps + build check

### Step 0.3: Remove Certificates Module
Read and execute: `.claude/commands/remove-certificates.md`
- Same pattern as compliance removal
- Remove certificate notification types
- Run validation greps + build check

### Step 0.4: Cleanup Orphaned References
Read and execute: `.claude/commands/cleanup-orphans.md`
- Search for ANY remaining references to removed modules across the entire codebase
- Fix broken imports, dead navigation items, stale query keys
- Run full build + test suite

### PHASE 0 QUALITY GATE
**Role:** fixer_control
Read and execute: `.claude/commands/fixer-control-review.md`
- Run the full 10-step review protocol from fixer_control SKILL.md
- Generate review report
- If BLOCKING findings → fix, then re-review
- If PASS → print "✅ Phase 0 PASSED" and continue

---

## PHASE 1 — Security Hardening
**Role:** neryth_cybersec + neryth_fixer

### Step 1.1: Fix CORS
Read and execute: `.claude/commands/fix-cors.md`
- Strict origin whitelist, Vary header, block null origins
- Write test cases
- Run build + tests

### Step 1.2: Fix Rate Limiting
Read and execute: `.claude/commands/fix-rate-limit.md`
- Fix API key rate bucket memory leak
- Add periodic cleanup + size cap
- Run build + tests

### Step 1.3: Fix Input Validation
Read and execute: `.claude/commands/fix-input-validation.md`
- Add express-validator to all unvalidated routes
- Follow the route list in the command file
- Run build + tests

### Step 1.4: Add CSRF Protection
Read and execute: `.claude/commands/add-csrf.md`
- Double-submit cookie pattern
- Apply to all state-changing endpoints
- Run build + tests

### Step 1.5: Audit Auth
Read and execute: `.claude/commands/audit-auth.md`
- Full auth/authorization audit
- Fix any findings
- Run build + tests

### Step 1.6: Security Report
Read and execute: `.claude/commands/security-report.md`
- Generate security audit report documenting all Phase 1 changes

### PHASE 1 QUALITY GATE
**Role:** fixer_control
Read and execute: `.claude/commands/fixer-control-review.md`
- If BLOCKING → fix, re-review
- If PASS → print "✅ Phase 1 PASSED" and continue

---

## PHASE 2 — Feature Implementation
**Role:** neryth_fixer

### Step 2.1: Email Verification
Read and execute: `.claude/commands/add-email-verification.md`
- MX record check for personnel email
- Welcome email sending
- Run build + tests

### Step 2.2: Password Visibility
Read and execute: `.claude/commands/fix-password-visibility.md`
- Show generated password to company owner after creation/reset
- Copy-to-clipboard functionality
- Run build + tests

### Step 2.3: Photo Upload
Read and execute: `.claude/commands/add-photo-upload.md`
- Max 5 photos per maintenance record
- PhotoUploader component with preview + deletion
- Run build + tests

### Step 2.4: Country Select
Read and execute: `.claude/commands/fix-country-select.md`
- Searchable dropdown with flag emojis
- Maritime countries prioritized at top
- Run build + tests

### Step 2.5: Camera Access
Read and execute: `.claude/commands/add-camera-access.md`
- MediaDevices API for mobile web camera
- Permission request flow
- Integration with PhotoUploader
- Run build + tests

### PHASE 2 QUALITY GATE
**Role:** fixer_control
Read and execute: `.claude/commands/fixer-control-review.md`
- If BLOCKING → fix, re-review
- If PASS → print "✅ Phase 2 PASSED" and continue

---

## PHASE 3 — UI/UX Improvements
**Role:** neryth_fixer

### Step 3.1: Fix Dashboard
Read and execute: `.claude/commands/fix-dashboard.md`
- Remove System Health section
- Add LastActions component showing recent facility actions
- Both light and dark theme compatible
- Run build + tests

### Step 3.2: Fix Theme Compatibility
Read and execute: `.claude/commands/fix-theme-compat.md`
- Find all hardcoded colors
- Replace with CSS custom variables (--n-text, --n-bg, etc.)
- Test both light and dark themes visually
- Run build + tests

### PHASE 3 QUALITY GATE
**Role:** fixer_control
Read and execute: `.claude/commands/fixer-control-review.md`
- If BLOCKING → fix, re-review
- If PASS → print "✅ Phase 3 PASSED" and continue

---

## PHASE 4 — Internationalization
**Role:** neryth_fixer

> ⚠️ This phase touches almost every frontend file. Be meticulous.

### Step 4.1: Setup i18n Infrastructure
Read and execute: `.claude/commands/setup-i18n.md`
- Install react-i18next, i18next, i18next-browser-languagedetector
- Configure provider, language detector, RTL support
- Create English base locale file
- Run build

### Step 4.2: Extract Strings
Read and execute: `.claude/commands/extract-i18n-strings.md`
- Extract ALL hardcoded UI strings from every page and component
- Replace with t() calls
- Organize keys by page/component namespace
- Run build

### Step 4.3: Create Language Packs
Read and execute: `.claude/commands/create-language-packs.md`
- Create translation files for 10 languages (TR, ES, FR, DE, PT, ZH, JA, KO, AR, RU)
- Turkish translations are especially important — project owner speaks Turkish
- RTL layout for Arabic
- Run build

### PHASE 4 QUALITY GATE
**Role:** fixer_control
Read and execute: `.claude/commands/fixer-control-review.md`
- Extra check: verify all i18n keys have translations in all 11 languages
- If BLOCKING → fix, re-review
- If PASS → print "✅ Phase 4 PASSED" and continue

---

## PHASE 5 — Final Validation
**Role:** neryth_cybersec + fixer_control

### Step 5.1: Final Security Audit
Read and execute: `.claude/commands/security-final-audit.md`
- Full OWASP Top 10 review of final codebase
- Verify all Phase 1 fixes are still intact
- Check new features for security issues

### Step 5.2: Final Ship Gate
Read and execute: `.claude/commands/fixer-control-final.md`
- Full build verification
- Full test suite
- Tenant isolation verification
- Cross-phase regression check
- Generate SHIP / NO-SHIP verdict

---

## Completion

When all phases pass, output this summary:

```
═══════════════════════════════════════════
  NERYTH PRE-SHIP SPRINT — COMPLETE
═══════════════════════════════════════════
  Phase 0: Module Removal      ✅
  Phase 1: Security Hardening  ✅
  Phase 2: Features            ✅
  Phase 3: UI/UX               ✅
  Phase 4: i18n                ✅
  Phase 5: Final Validation    ✅
═══════════════════════════════════════════
  Verdict: SHIP / NO-SHIP

  Blocking Issues: (list or "None")
  Warnings: (count)
═══════════════════════════════════════════
```
