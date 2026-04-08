# /v5-phase3 — Frontend Feature Gating + RBAC UI

## Objective
Implement frontend feature visibility and role-based UI controls.

## Tasks

### 3.1 useCompanyFeatures Hook
- New: `frontend/src/hooks/useCompanyFeatures.ts`
- Fetch company.features from API, cache in TanStack Query
- `canUse(featureKey)` → boolean
- Support all feature keys: certificates, surveys, fleet, compliance, ranks, runningHours, bom, checklistBuilder, sla

### 3.2 useTerminology Hook
- New: `frontend/src/hooks/useTerminology.ts`
- Fetch company.terminology from API
- `t('facility')` → "Vessel" / "Plant" / "Building" etc.
- Fallback to default terminology

### 3.3 Sidebar Feature Gating
- `Layout.tsx`: Each nav item gets `requiredFeature` prop
- Hidden (not disabled) when feature OFF

### 3.4 BottomNav Feature Gating
- `BottomNav.tsx`: Conditional items based on features

### 3.5 Route Guards
- Feature-gated routes redirect to dashboard when feature OFF
- Role-gated routes redirect to dashboard when role insufficient
- checkFeature BEFORE checkRole (same order as backend)

### 3.6 Dashboard Widget Gating
- Fleet widget: only when fleet ON
- Certificate widget: only when certificates ON
- SLA widget: only when sla ON

### 3.7 Role-Based UI
- Admin-only elements: user management, settings, webhook config
- Manager+: WO assign, PM create, checklist template
- Technician: only assigned WOs, checklist fill, counter input
- Viewer: read-only everywhere, no action buttons
- Requester: only request form + own request status

## Acceptance Criteria
- [ ] Default sector: Certificate, Survey, Compliance NOT in sidebar
- [ ] Maritime sector: everything visible (regression)
- [ ] TECHNICIAN role: no "User Management" in menu
- [ ] VIEWER role: no "New Work Order" button
- [ ] Direct URL to gated page → redirect to dashboard
- [ ] Frontend build: 0 errors
