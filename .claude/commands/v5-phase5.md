# /v5-phase5 — i18n + Terminology + UI Polish

## Objective
Complete internationalization for 15 sectors across 11 languages.

## Tasks

### 5.1 Sector i18n Keys
- Add sectors.* keys to all 11 language files
- 15 sector names + descriptions

### 5.2 New Module i18n Keys
- checklist.builder.* keys
- sla.* keys
- onboarding.* keys
- reports.* keys
- webhook.* keys
- audit.* keys

### 5.3 Terminology Integration
- Replace ALL hardcoded "Vessel", "Ship" etc. with useTerminology hook
- Facilities.tsx: dynamic facilityTypes from API
- FleetDashboard.tsx: dynamic titles

### 5.4 Turkish QA (Priority)
- Project owner speaks Turkish
- Review ALL Turkish translations for accuracy
- Maritime terms: use industry-standard Turkish terms

### 5.5 Missing Key Detection
- Script/test to verify all keys exist in all 11 languages
- Flag missing keys as build warning

## Acceptance Criteria
- [ ] All 11 language files have all new keys
- [ ] No hardcoded UI strings (grep for quotes in TSX)
- [ ] Turkish translations reviewed for accuracy
- [ ] Manufacturing sector shows "Tesis" not "Gemi" in Turkish
- [ ] Missing key test passes
