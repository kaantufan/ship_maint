# Legacy Plan Runtime Reconciliation

**Date:** 2026-08-19

Three broad V7 plans contain 202 open checkboxes, but their checkbox state is not a trustworthy backlog. They predate the current production tree and mix implementation, provider, evidence and superseded UX work. Re-running them would regress or duplicate current behavior.

| Plan | Recorded checkbox state | Runtime disposition |
|---|---:|---|
| `2026-07-14-cp2-component-inventory-foundation.md` | 22/86 | `SUPERSEDED_AS_EXECUTION_AUTHORITY`; current inventory/procurement/facility capabilities and isolation suites govern. |
| `2026-07-18-local-runtime-and-external-validation.md` | 41/135 | `SUPERSEDED_AS_EXECUTION_AUTHORITY`; current guarded rehearsal, browser manifest and live monitor govern. External provider resources remain explicit prerequisites, not unchecked code tasks. |
| `2026-07-19-production-functionality-completion.md` | 13/57 | `SUPERSEDED_AS_EXECUTION_AUTHORITY`; current exact-SHA production closure packet governs. |

Every unchecked item in those three snapshots is therefore classified as one of:

- `SUPERSEDED_BY_CURRENT_RUNTIME` when the current source/test/live receipt covers the behavior;
- `EXTERNAL_PREREQUISITE` for provider credentials, legal approval or real-device evidence;
- `NOT_APPLICABLE` when the old design conflicts with the current software-only, provider-disabled or bounded-static product decision.

No unchecked item is silently promoted to an active engineering task. New work must be opened as a small plan with an owner, current baseline SHA, acceptance test and rollback boundary.
