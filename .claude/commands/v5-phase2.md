# /v5-phase2 — Registration + Onboarding + Sector Selection

## Objective
Update registration flow to support sector selection and implement onboarding wizard.

## Tasks

### 2.1 Registration Route Update
- `backend/src/routes/registration.ts`: Accept `sector` parameter
- Validate sector key against SectorKey type (Zod)
- Default to "default" if not provided
- company.create(): set sector, features, terminology from preset
- seedCompanyDefaults(companyId, sector): seed facilityTypes, ranks, maintenanceTypes, checklistTemplates, slaDefaults

### 2.2 Admin Tenant Creation
- `backend/src/routes/admin.ts`: Add sector parameter to tenant create
- SUPER_ADMIN only

### 2.3 Frontend Sector Selection
- `frontend/src/pages/Register.tsx`: Add sector selection step
- Icon cards grid (15 sectors), each with label + short description
- Selected sector highlighted, stored in form state

### 2.4 Onboarding Wizard
- New component: `frontend/src/components/OnboardingWizard.tsx`
- Step 1: Create first facility/vehicle/building (sector terminology)
- Step 2: Add first equipment
- Step 3: Create first PM plan (preset template)
- Skippable but encouraged

### 2.5 Email Verification
- 6-digit code, 10 minute expiry
- Rate limit: 3 resend attempts per 15 minutes
- Verify before allowing login

### 2.6 Validators
- `backend/src/middleware/validators.ts`: Add sector validation
- Valid SectorKey check, reject unknown sectors

## Acceptance Criteria
- [ ] Register with sector=default → core + universal modules ON, cert/survey/compliance OFF
- [ ] Register with sector=maritime → ALL modules ON (regression)
- [ ] Register with sector=manufacturing → correct feature set
- [ ] Invalid sector key → 400 error
- [ ] Email verification flow works end-to-end
- [ ] Onboarding wizard shows sector-specific terminology
- [ ] Frontend + backend build: 0 errors
