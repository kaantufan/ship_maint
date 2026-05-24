# Production Test Data Cleanup Memo

**Date:** 2026-05-24
**Severity:** P2 — Operational (not a code blocker for V7.2 ship)
**Status:** DECISION PENDING — requires Kaan review before any action
**Raised by:** neryth-ux (Phase 1.5 live UX audit via Chrome MCP)

---

## Findings

Two records in the production database appear to be leftover internal demo/QA
data that were not cleaned up before go-live.

### Record 1 — FacilityType

| Field | Value |
|-------|-------|
| Type | `FacilityType` |
| Name | `Modal Auto-Close Test` |
| Description | `-` |
| State | Active (visible in dropdowns) |

**Suspected cause:** Created during pre-launch internal QA testing of the Modal
auto-close behaviour (the exact bug that Phase 1.5 fixes). The name makes clear
this was a test record.

**Impact:** Appears in the Facility Type selector in the UI. Tenants may
unknowingly assign facilities to a type named "Modal Auto-Close Test".

---

### Record 2 — Facility

| Field | Value |
|-------|-------|
| Type | `Facility` |
| Name | `gemi değil` |
| Translation | "not a ship" (Turkish) |
| State | Active, in an active tenant |

**Suspected cause:** Created during pre-launch internal testing — the Turkish
name "not a ship" strongly suggests this was a humorous placeholder by the
development team during the maritime sector QA session.

**Impact:** Appears as a real facility in the tenant's facility list and in
all facility-scoped dropdowns and reports.

---

## Suspected Root Cause

Pre-launch internal demo and QA records that survived the go-live transition.
No automated test-data teardown was run at launch time, or these records were
created after the teardown ran.

---

## Resolution Path

**These records MUST NOT be deleted automatically.** A tenant's production data
requires human coordination.

1. **Confirm tenant ownership** — Query god-dashboard: which `companyId` owns
   these records? Is it the internal Neryth demo tenant or a real paying customer?

2. **Coordinate with tenant owner** — If the records belong to a real tenant
   (possibly Semih's company based on the Turkish name), contact them before
   any modification. If internal Neryth demo tenant, proceed directly.

3. **Soft-delete via admin UI** — Use the standard admin soft-delete path (not
   raw SQL). This ensures the audit log captures the deletion with actor/reason.

4. **Document in audit log** — Add a note in the god-dashboard audit log:
   "Pre-launch test data cleanup — 2026-05-24".

---

## Non-actions for V7.2

- No code change required or planned.
- No automated migration.
- No data export needed (records have no real operational history).

---

## Assigned to

**Kaan Tufan** — owner decision required before any data modification.

**Deadline:** Before V7.2 public release (to avoid confusing new tenants who
see these names in shared dropdowns if FacilityTypes are ever exposed globally).
