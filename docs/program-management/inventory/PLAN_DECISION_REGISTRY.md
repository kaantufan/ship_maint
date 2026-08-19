# Plan Decision Registry

**Decision date:** 2026-08-19

**Evidence baseline:** production `1a0ff96574da53c4a78f268377e821fc3bcb2fdc`; closure branch `codex/program-closure-20260819`

**Authority:** this registry supplies status metadata without rewriting or deleting historical source documents.

| Source | Decision | Evidence / successor | closedAt |
|---|---|---|---|
| `CONDUCTOR_PLAN.md` | `HISTORICAL` | `.conductor/state.json` is explicitly paused; exact-SHA CI, guarded rehearsal and production monitor are the active release authorities. | 2026-08-19 |
| `docs/notes/roles_plan.md` | `HISTORICAL` | Current six-role deny-by-default RBAC and release isolation suites supersede the proposal. | 2026-08-19 |
| `docs/plans/INSPECTION_PLAN.md` | `HISTORICAL` | Superseded by the 2026-08-19 production closure packet and current CI/rehearsal gates. | 2026-08-19 |
| `docs/plans/MULTI_SECTOR_PLAN_V6.html` | `HISTORICAL` | Facility-level multi-sector architecture is implemented; current `AGENTS.md` and source contracts are authoritative. | 2026-08-19 |
| `docs/plans/NERYTH_TELEMETRY_MASTER_PLAN_V8.html` | `CANCELLED` | Hardware ownership conflicts with Neryth's software-only contract; see the telemetry decision record. | 2026-08-19 |
| `docs/plans/Neryth_Telemetry_Master_Plan.html` | `CANCELLED` | Duplicate HTML presentation of the cancelled hardware-first plan. | 2026-08-19 |
| `docs/plans/Neryth_Telemetry_Master_Plan.md` | `CANCELLED` | Hardware/sensor product scope rejected; future work is limited to manual input and bounded software connectors. | 2026-08-19 |
| `docs/plans/V76_USER_TEST_UX_MASTER_PLAN.md` | `HISTORICAL` | Superseded by current production UX, accessibility and browser gates. | 2026-08-19 |
| `docs/reports/Neryth_Implementation_Plan.docx` | `HISTORICAL` | Non-executable office snapshot; current Markdown plans and exact-SHA receipts are authoritative. | 2026-08-19 |
| `docs/reports/V7_LANDING_RELEASE_CHECKLIST.md` | `HISTORICAL` | Superseded by `quality:landing`, the live monitor and current landing release checks. | 2026-08-19 |
| `docs/specs/GOD_DASHBOARD_PLAN.md` | `HISTORICAL` | `god-dashboard/` remains an isolated off-limits package; no work is authorized from this plan. | 2026-08-19 |
| `docs/superpowers/plans/2026-07-29-rag-dashboard-residual-remediation.md` | `HISTORICAL` | Superseded by document malware/RAG authority, current AI/RAG gates and the live OpenAI pilot. | 2026-08-19 |
| `docs/superpowers/plans/2026-07-30-landing-scroll-effects-all-pages.md` | `HISTORICAL` | Current landing intentionally favors bounded static content, reduced motion and performance budgets. | 2026-08-19 |
| `docs/superpowers/plans/2026-08-04-neryth-mobile-v1-implementation.md` | `NOT_STARTED` | Mobile release remains a separate evidence boundary; web production readiness does not authorize it. | — |
| `docs/superpowers/plans/2026-08-14-neryth-non-mobile-external-gates-closure.md` | `IN_PROGRESS` | Repository gates are implemented; real provider staging credentials/resources remain external prerequisites. | — |
| `docs/v8/known-issues/01-facility-local-assets-scope-plan.md` | `NOT_STARTED` | V8 remains `G0_REAUDIT_REQUIRED` and planning-only. | — |
| `docs/v8/known-issues/02-email-deliverability-and-status-truth-plan.md` | `CANCELLED` | SendGrid onboarding/payment is explicitly declined; provider-disabled product truth remains active. | 2026-08-19 |
| `neryth_server_switch_plan.html` | `COMPLETED` | Live server HEAD, deployed marker, container identities and monitor receipt bind the completed switch. | 2026-08-19 |
| `reports/conductor/feature/SHIFT_TRACKING_PLAN.md` | `COMPLETED` | Live migrations, service/routes/UI/API and real PostgreSQL handover tests supersede the original plan. | 2026-08-19 |
| `scripts/landing/preview-lab/PLAN.md` | `HISTORICAL` | Preview lab is superseded by the current deterministic landing build and 132-browser-test matrix. | 2026-08-19 |

## Binding rules

- `CANCELLED` records are stored in the historical index; they are not future work unless the owner explicitly reopens them.
- Source documents are retained byte-for-byte to preserve links and history.
- V8 and mobile stay outside the web customer-pilot release claim.
- Provider staging work cannot override the owner's no-SendGrid-payment decision.
