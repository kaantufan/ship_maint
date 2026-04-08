# /v5-phase7 — Settings + Admin Panel + Final Polish

## Objective
Complete admin interfaces for sector management, webhooks, API keys, and notification preferences.

## Tasks

### 7.1 Sector Change
- Settings page: sector change section
- Backend: update features, terminology from new preset
- Add new facilityTypes/ranks (preserve existing)
- NEVER delete existing data
- Confirmation dialog with warning

### 7.2 Admin Panel
- Tenant list: sector column + filter
- Tenant detail: sector badge

### 7.3 Webhook Management
- Settings → Integrations page
- CRUD webhooks
- Test button (sends test event)
- Event log (last 50 deliveries)

### 7.4 API Key Management
- Settings → API page
- Create/revoke keys
- Last usage display
- Copy-to-clipboard

### 7.5 Notification Preferences
- Settings → Notifications
- Per-channel toggle (in-app / email / off) for each notification type
- User-level preferences

## Acceptance Criteria
- [ ] Sector change: features/terminology update, data preserved
- [ ] Admin panel: sector visible in tenant list
- [ ] Webhook: CRUD + test + event log
- [ ] API key: create + revoke + last usage
- [ ] Notification preferences: save and respect
