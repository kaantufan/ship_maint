# NERYTH Sprint Plan — Pre-Ship User Testing

> **Created:** 2026-03-28
> **Target:** Ship for user testing within 3-5 days
> **Approach:** Agent-driven development with quality control gates

---

## Agent Team Structure

```
ORCHESTRATION
=============

  [fixer_control]  <-- Quality gate, reviews all changes, blocks regressions
       |
       +-- [neryth_fixer]       <-- Implements feature changes & bug fixes
       +-- [neryth_cybersec]    <-- Security hardening specialist
```

### Agent Responsibilities

| Agent | Role | Scope |
|-------|------|-------|
| `neryth_fixer` | Implementation Lead | All feature work, bug fixes, module removal, i18n, UI changes |
| `fixer_control` | Quality Gatekeeper | Reviews every change for regression, type safety, test integrity, project coherence |
| `neryth_cybersec` | Security Engineer | CORS fix, rate limiting, input validation, CSRF, auth hardening, penetration testing mindset |

### Workflow Per Task

```
1. Developer runs command (e.g., /fix-cors)
2. neryth_fixer OR neryth_cybersec executes the implementation
3. Agent self-checks: build passes, types pass, tests pass
4. Developer runs /fixer-control-review
5. fixer_control reviews the diff, flags regressions or missed spots
6. If PASS → commit. If FAIL → agent fixes and re-reviews.
```

---

## Phase Map

### Phase 0: Cleanup & Removal (Day 1 Morning)
Remove unused modules to reduce surface area before fixing anything.

| # | Task | Command | Agent | Effort |
|---|------|---------|-------|--------|
| 0.1 | Remove Compliance module (frontend + backend + DB) | `/remove-compliance` | neryth_fixer | 2h |
| 0.2 | Remove Survey module (frontend + backend + DB) | `/remove-surveys` | neryth_fixer | 1h |
| 0.3 | Remove Certificates module (frontend + backend + DB) | `/remove-certificates` | neryth_fixer | 1h |
| 0.4 | Clean up orphaned imports, routes, nav items, types | `/cleanup-orphans` | neryth_fixer | 30m |
| 0.5 | Fixer Control: validate removal integrity | `/fixer-control-review` | fixer_control | 30m |

**Gate:** `npm run build` and `npx tsc --noEmit` must pass. No dangling references.

---

### Phase 1: Security Hardening (Day 1 Afternoon)
All security fixes before any feature work.

| # | Task | Command | Agent | Effort |
|---|------|---------|-------|--------|
| 1.1 | Fix CORS production fallback (whitelist per tenant) | `/fix-cors` | neryth_cybersec | 2h |
| 1.2 | Fix API key rate bucket memory leak | `/fix-rate-limit` | neryth_cybersec | 1h |
| 1.3 | Add input validation to all remaining routes | `/fix-input-validation` | neryth_cybersec | 4h |
| 1.4 | Add CSRF protection for state-changing requests | `/add-csrf` | neryth_cybersec | 2h |
| 1.5 | Audit & harden all auth flows | `/audit-auth` | neryth_cybersec | 2h |
| 1.6 | Fix soft-delete bypass (_includeDeleted) | `/fix-soft-delete` | neryth_cybersec | 1h |
| 1.7 | Full security review & report | `/security-report` | neryth_cybersec | 2h |
| 1.8 | Fixer Control: validate security changes | `/fixer-control-review` | fixer_control | 1h |

**Gate:** All security tests pass. No new `any` types introduced. Error contracts unchanged.

---

### Phase 2: Core Feature Changes (Day 2)
Business logic changes ordered by dependency.

| # | Task | Command | Agent | Effort |
|---|------|---------|-------|--------|
| 2.1 | Email verification for personnel creation | `/add-email-verification` | neryth_fixer | 3h |
| 2.2 | Password visibility for company owner | `/fix-password-visibility` | neryth_fixer | 1h |
| 2.3 | Photo upload (max 5) for maintenance records | `/add-photo-upload` | neryth_fixer | 3h |
| 2.4 | Country selection dropdown (replace manual input) | `/fix-country-select` | neryth_fixer | 2h |
| 2.5 | Camera access permission for web/PWA | `/add-camera-access` | neryth_fixer | 1.5h |
| 2.6 | Fixer Control: validate feature changes | `/fixer-control-review` | fixer_control | 1h |

**Gate:** All new features have input validation. API contracts documented. Build clean.

---

### Phase 3: Dashboard & UI Overhaul (Day 3 Morning)
UI changes that affect user-facing experience.

| # | Task | Command | Agent | Effort |
|---|------|---------|-------|--------|
| 3.1 | Dashboard: replace System Health with Last Actions | `/fix-dashboard` | neryth_fixer | 3h |
| 3.2 | Fix light/dark theme text compatibility | `/fix-theme-compat` | neryth_fixer | 2h |
| 3.3 | Fixer Control: validate UI changes | `/fixer-control-review` | fixer_control | 30m |

**Gate:** Both light and dark modes visually verified. No broken layouts.

---

### Phase 4: Internationalization (Day 3 Afternoon - Day 4)
i18n is last because it touches every file.

| # | Task | Command | Agent | Effort |
|---|------|---------|-------|--------|
| 4.1 | Setup i18n infrastructure (react-i18next) | `/setup-i18n` | neryth_fixer | 2h |
| 4.2 | Extract all hardcoded strings to translation keys | `/extract-i18n-strings` | neryth_fixer | 4h |
| 4.3 | Create language files (EN default + 10 languages) | `/create-language-packs` | neryth_fixer | 3h |
| 4.4 | Add language selector to Settings & Login | `/add-language-selector` | neryth_fixer | 1.5h |
| 4.5 | Fixer Control: validate i18n completeness | `/fixer-control-review` | fixer_control | 1h |

**Languages:** English (default), Turkish, Spanish, French, German, Portuguese, Arabic, Chinese (Simplified), Japanese, Russian, Korean

**Gate:** No hardcoded user-facing strings remaining. Language switcher works. RTL support for Arabic.

---

### Phase 5: Final Validation (Day 4-5)

| # | Task | Command | Agent | Effort |
|---|------|---------|-------|--------|
| 5.1 | Full cybersecurity final audit | `/security-final-audit` | neryth_cybersec | 2h |
| 5.2 | Full project coherence check | `/fixer-control-final` | fixer_control | 2h |
| 5.3 | Build & type check | manual | developer | 30m |
| 5.4 | Test suite run | manual | developer | 30m |

**Ship Gate:** ALL of the following must pass:
- [ ] `npm run build` succeeds (backend + frontend)
- [ ] `npx tsc --noEmit` succeeds (backend + frontend)
- [ ] `npx vitest run` all tests pass
- [ ] Security report shows 0 CRITICAL findings
- [ ] fixer_control final review shows 0 BLOCKING issues
- [ ] i18n completeness check shows 100% key coverage for EN

---

## Task Dependency Graph

```
Phase 0 (Removal)
    |
    v
Phase 1 (Security)
    |
    v
Phase 2 (Features)  ----+
    |                    |
    v                    v
Phase 3 (UI)        Phase 4 (i18n) -- depends on Phase 2 + 3
    |                    |
    +--------------------+
    |
    v
Phase 5 (Final Validation)
    |
    v
  SHIP
```

---

## Risk Register

| Risk | Likelihood | Impact | Mitigation |
|------|-----------|--------|------------|
| Module removal breaks related tests | HIGH | MEDIUM | fixer_control validates test suite after each removal |
| i18n string extraction misses dynamic strings | MEDIUM | LOW | Grep for remaining hardcoded text patterns |
| Photo upload increases API surface for attacks | MEDIUM | HIGH | neryth_cybersec reviews upload endpoint specifically |
| Email verification needs SMTP in dev | LOW | MEDIUM | Use ethereal.email for dev testing |
| RTL layout breaks for Arabic | MEDIUM | LOW | Test with Arabic locale specifically |
| Compliance removal leaves orphaned DB data | LOW | LOW | Migration handles cleanup |

---

## File Change Impact Map

### Files Deleted (Phase 0)
```
backend/src/routes/compliance.ts
backend/src/routes/certificates.ts
backend/src/routes/surveys.ts
frontend/src/pages/Compliance.tsx
frontend/src/pages/Certificates.tsx
frontend/src/pages/Surveys.tsx
frontend/src/services/ (compliance, certificates, surveys sections)
```

### Files Created (Phase 2-4)
```
frontend/src/i18n/                     (i18n infrastructure)
frontend/src/i18n/locales/en.json      (and 10 more)
frontend/src/i18n/index.ts             (i18n config)
frontend/src/components/LanguageSelector.tsx
frontend/src/components/PhotoUploader.tsx
frontend/src/components/CountrySelect.tsx
frontend/src/components/CameraCapture.tsx
frontend/src/components/LastActions.tsx
backend/src/utils/emailVerifier.ts
backend/src/routes/emailVerification.ts (or extend personnel.ts)
```

### Files Modified (All Phases)
```
backend/src/routes/index.ts            (remove compliance/cert/survey routes)
backend/src/routes/personnel.ts        (email verification, password visibility)
backend/src/routes/maintenance.ts      (photo upload)
backend/src/middleware/sanitize.ts      (CORS fix)
backend/src/middleware/apiKeyAuth.ts    (rate limit fix)
backend/src/index.ts                   (CORS, routes, middleware)
frontend/src/App.tsx                   (remove routes, add i18n provider)
frontend/src/components/Layout.tsx     (remove nav items, add language)
frontend/src/pages/Dashboard.tsx       (replace health with actions)
frontend/src/pages/Maintenance.tsx     (photo upload)
frontend/src/pages/Personnel.tsx       (email verify, password show)
frontend/src/pages/Login.tsx           (language selector)
frontend/src/pages/Settings.tsx        (language selector)
frontend/src/services/api.ts           (remove modules, add new)
frontend/src/store/authStore.ts        (language preference)
shared/types/index.ts                  (remove compliance types)
backend/prisma/schema.prisma           (remove compliance models)
```
