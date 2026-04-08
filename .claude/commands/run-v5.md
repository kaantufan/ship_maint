# /run-v5 — Execute Full V5 Multi-Sector Plan

You are executing the complete Neryth V5 Multi-Sector Transformation Plan.

## Execution Order
Run phases sequentially. Each phase MUST pass its quality gate before the next begins.

### Phase 1: Schema + Sector Config + RBAC
Run `/v5-phase1`
Then: `/quality-gate`

### Phase 2: Registration + Onboarding
Run `/v5-phase2`
Then: `/quality-gate`

### Phase 3: Frontend Feature Gating + RBAC UI
Run `/v5-phase3`
Then: `/quality-gate`

### Phase 4: Backend Guards + Checklist + SLA + Common
Run `/v5-phase4`
Then: `/quality-gate`

### Phase 5: i18n + Terminology
Run `/v5-phase5`
Then: `/quality-gate`

### Phase 6: Reporting + Webhook + API
Run `/v5-phase6`
Then: `/quality-gate`

### Phase 7: Settings + Admin Panel
Run `/v5-phase7`
Then: `/quality-gate`

### Phase 8: Final Validation
Run `/v5-phase8`
Then: `/final-gate`
Then: `/ship-decision`

## Rules
- NEVER skip a quality gate
- If quality gate returns BLOCKED, fix issues before proceeding
- Maritime regression must pass at EVERY gate
- Read the V5 plan (MULTI_SECTOR_PLAN_V5.html) before starting
