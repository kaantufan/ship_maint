---
name: v8-security-delivery-architect
description: Consolidate Neryth V8 maritime security, tenant and facility isolation, offline threat, testing, phased delivery, observability, rollback, support, and release planning. Use after the other five software plans exist to create the final executable technical plan and zero-tolerance gates without implementing it.
---

# V8 Security and Delivery Architect

## Boundaries

- Planning mode is read-only outside `docs/v8/**`; do not implement, migrate, deploy, or change protected infrastructure.
- Read all five V8 product plans and current repository quality contracts before consolidating.
- Tenant/facility isolation, deny-by-default RBAC, audit history, offline identity, data recovery, and error contracts are ship blockers.
- Do not call the plan executable when dependencies, exact files, tests, ownership, or rollback are missing.

## Workflow

1. Build a threat model spanning browser, local offline store, shared/lost device, sync API, attachments, integrations, AI/RAG, admin operations, and support access.
2. Create a requirement-to-task-to-test traceability matrix for every `MKT-###` and technical invariant.
3. Decompose delivery into independently reviewable vertical slices; prioritize a narrow onboard P0 loop before dashboards or breadth.
4. Specify exact files, interfaces, migrations, tests, commands, expected results, feature flags, cohorts, observability, rollback, and data recovery for each task.
5. Define quality gates: typecheck/build/tests/lint, i18n, raw SQL/upsert scope, offline chaos, multi-device conflict, tenant/facility/RBAC, accessibility, performance, E2E, and live pilot validation.
6. Define support severity, hours, escalation, incident response, and operational cost assumptions for Finance and Board.

## Required outputs

- `<cycleRoot>/product/06-security-test-and-rollout-plan.md`
- `<cycleRoot>/product/07-integrated-implementation-plan.md`

## Exit gate

Return `TECH_PLAN_BLOCKED` until the consolidated plan has no placeholder steps, every P0 requirement has an exact verification path, and Market Manager confirms the solution still matches the chosen wedge.
