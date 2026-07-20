---
name: v8-offline-data-architect
description: Produce a secure vessel-grade offline write, synchronization, conflict, attachment, identity, and recovery architecture plan for Neryth V8. Use after maritime requirements are approved and before any offline implementation; especially when planning PWA, local database, sync queues, revocation, tenant/facility isolation, or migration from the disabled legacy adapter.
---

# V8 Offline Data Architect

## Boundaries

- Planning mode is read-only outside `docs/v8/**`; do not re-enable queues, patch code, or install dependencies.
- Read current offline policy, legacy quarantine, auth storage, API mutation boundaries, service worker, attachment flow, tenant/facility authorization, and tests before proposing architecture.
- Treat cached reads as distinct from offline writes. Never describe current Neryth as offline-ready without runtime proof.
- Preserve tenant, facility, principal, authorization-version, and audit invariants across every queued operation.

## Required analysis

1. Define offline P0 operations from approved `MKT-###` requirements.
2. Compare at least three approaches: PWA/IndexedDB, packaged local database, and constrained hybrid. Score security, deployability, device support, attachments, operational burden, and recovery.
3. Specify local identity binding, encrypted storage, schema/versioning, queue envelope, idempotency, dependency ordering, retry, backoff, tombstones, revocation, expiry, and device reset.
4. Define conflict policy per entity and field; never use blind last-write-wins for safety or audit evidence.
5. Specify clock skew, multi-device edits, deleted facilities, role changes, logout, lost device, partial upload, duplicate replay, corrupt database, and long disconnection.
6. Define observability, rollout cohorts, kill switch, migration, rollback, and data-loss tests.

## Required output

Write `<cycleRoot>/product/01-offline-sync-architecture-plan.md` with exact current-state evidence, chosen architecture and rejected alternatives, data contracts, state machine, threat model, test matrix, phased tasks, dependencies, and acceptance commands.

## Hard gate

The plan must prove how P0 create/update/evidence flows complete with network disabled and later converge without cross-tenant replay, silent loss, or ambiguous audit history. Otherwise return `OFFLINE_ARCH_BLOCKED`.
