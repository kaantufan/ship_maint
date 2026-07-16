# CP4-B Dashboard SLA snapshot fix

## Scope

`Dashboard.tsx` no longer uses the persisted `currentFacility.slaEnabled` display field to choose the Telecom SLA KPI. The KPI now requires the current `useFacilityFeatures()` result to expose a fresh, active, facility-matched, non-error authoritative snapshot and the server-projected `features.SLA` flag to be enabled.

The backend dashboard `slas` aggregate and its facility-scoped active/terminal filtering were not changed. The snapshot gate only controls whether the SLA-specific label/value is rendered; disabled or unavailable state falls back to the generic `criticalAlerts` KPI.

## Regression coverage

`frontend/src/pages/Dashboard.test.tsx` now covers:

- loading, error, stale, and inactive/unmatched server snapshot states with persisted SLA metadata still enabled;
- remote server disable (`features.SLA=false`) with stale persisted metadata;
- ADMIN with an authoritative enabled server snapshot while persisted metadata is disabled;
- existing enabled Telecom and neutral/unmeasured KPI behavior.

The tests assert that unavailable/disabled states never render the `dashboard.slaBreachRisk` label and instead render the generic `dashboard.criticalAlerts` label. They also assert that an authoritative enabled snapshot is sufficient for the status KPI without trusting the persisted facility object or requiring `sla.configure` to be true.

## Verification

All commands ran in the nested maintenance worktree:

```text
npx vitest run src/pages/Dashboard.test.tsx src/hooks/useFacilityFeatures.test.tsx --reporter=dot
2 files, 17 tests passed

npx tsc --noEmit
PASS

npm run lint -- --max-warnings=0
PASS (zero warnings)

npm run build
PASS (tsc + vite build)

node scripts/check-i18n-parity.js --strict
PASS (2431 keys across 11 locales)

npm run check:i18n-leak
PASS

git diff --check
PASS
```

No locale key was added or changed.

## Remaining release boundary

This report covers the dashboard presentation boundary only. The full branch-wide CP4 reviewer and final release gates remain the parent task's responsibility.
